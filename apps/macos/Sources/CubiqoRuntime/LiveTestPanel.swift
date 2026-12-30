import AppKit
import WebKit
import Combine

/// Explicitly loaded local diagnostic. No general navigation, shared cookies,
/// camera, desktop capture, application credentials, or native JS bridge.
@MainActor
final class LiveTestPanel: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
    private let entry = URL(string:"http://127.0.0.1:8765/")!
    private var panel: NSWindow?
    private var view: WKWebView?
    @Published private(set) var active = false
    var onDisconnect: (() -> Void)?
    func pushFixtureFrame(_ encoded: String) async -> Bool {
        guard active, let web=view, encoded.utf8.count < 350_000, encoded.utf8.allSatisfy({ ($0>=65 && $0<=90)||($0>=97 && $0<=122)||($0>=48 && $0<=57)||[43,47,61].contains($0) }) else { return false }
        return (try? await web.evaluateJavaScript("window.cubiqoAcceptNativeFrame?.('" + encoded + "') === true")) as? Bool == true
    }
    func endFixtureFrames() { view?.evaluateJavaScript("window.cubiqoEndNativeFrames?.()") }

    func open() {
        if let panel { panel.makeKeyAndOrderFront(nil); return }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let web = WKWebView(frame:.zero, configuration:config)
        web.navigationDelegate = self; web.uiDelegate = self
        let window = NSWindow(contentRect:NSRect(x:0,y:0,width:720,height:600),styleMask:[.titled,.closable,.resizable],backing:.buffered,defer:false)
        window.title = "Cubiqo • local GPT-Live test"
        window.isReleasedWhenClosed = false
        window.delegate = self; window.contentView = web
        panel = window; view = web; active = true
        web.load(URLRequest(url:entry,cachePolicy:.reloadIgnoringLocalCacheData))
        window.center(); window.makeKeyAndOrderFront(nil)
    }
    func close() { tearDown(closeWindow: true) }
    private func tearDown(closeWindow: Bool) {
        active = false
        onDisconnect?()
        if let web = view {
            // Ask the harness to stop, and unload the page to tear down media.
            web.evaluateJavaScript("document.getElementById('stop')?.click()")
            web.stopLoading()
            web.loadHTMLString("<html><body>Disconnected.</body></html>",baseURL:nil)
            web.uiDelegate=nil; web.navigationDelegate=nil
        }
        view=nil
        let old=panel; panel=nil
        old?.delegate=nil; old?.contentView=nil; if closeWindow { old?.close() }
    }
    func windowWillClose(_ notification: Notification) { tearDown(closeWindow:false) }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy)->Void) {
        decisionHandler(active && action.targetFrame?.isMainFrame == true && action.request.url == entry ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy)->Void) {
        decisionHandler(active && response.isForMainFrame && response.response.url == entry ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision)->Void) {
        let permitted=active && origin.protocol == "http" && origin.host == "127.0.0.1" && origin.port == 8765 && frame.isMainFrame && type == .microphone
        decisionHandler(permitted ? .prompt : .deny)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { close() }
}
