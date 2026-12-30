import AppKit
import WebKit
import Combine
import CubiqoRuntimeCore

/// Own the local WebKit transport. A loaded page alone cannot authorize sharing.
@MainActor
final class LiveTestPanel: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
    private let entry = URL(string: "http://127.0.0.1:8765/")!
    private var firstNavigation = true
    private var panel: NSWindow?
    private var view: WKWebView?
    private var monitor: Task<Void, Never>?
    private var watchdog: Task<Void, Never>?
    @Published private(set) var active = false
    @Published private(set) var canShare = false
    @Published private(set) var message = "Live disconnected."
    var onDisconnect: (() -> Void)?

    func pushFixtureFrame(_ encoded: String) async -> Bool {
        guard active, canShare, let web = view, web.url == entry,
              encoded.utf8.count < 350_000 else { return false }
        let value = try? await web.callAsyncJavaScript(
            "return window.cubiqoAcceptNativeFrame?.(frame) === true",
            arguments: ["frame": encoded], in: nil, contentWorld: .page)
        return web === view && canShare && value as? Bool == true
    }

    func endFixtureFrames() { view?.evaluateJavaScript("window.cubiqoEndNativeFrames?.()") }

    func open() {
        if let panel { panel.makeKeyAndOrderFront(nil); return }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 720, height: 600),
                              styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.title = "Cubiqo • local GPT-Live test"
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.contentView = web
        panel = window
        view = web
        active = true
        message = "Connecting to the local test server…"
        firstNavigation = true
        web.load(URLRequest(url: entry, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8))
        window.center()
        window.makeKeyAndOrderFront(nil)
    }

    func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
        guard web === view, active, web.url == entry else { return }
        monitor?.cancel()
        monitor = Task { [weak self, weak web] in
            while !Task.isCancelled, let self, let web, web === self.view, self.active {
                let snapshot = try? await web.evaluateJavaScript(
                    "({state:window.cubiqoLiveState?.(), video:window.cubiqoLiveCanShare?.() === true,limit:window.cubiqoLiveLimitSeconds?.()})")
                guard !Task.isCancelled, web === self.view else { return }
                let data = snapshot as? [String:Any]
                let live = LiveConnection(reported: data?["state"] as? String, hasVideo: data?["video"] as? Bool == true)
                if self.canShare && !live.canShare { self.onDisconnect?() }
                if self.canShare != live.canShare { self.canShare = live.canShare }
                let limit = (data?["limit"] as? Int == 300) ? 300 : 60
                switch live.state {
                case .idle: self.message = "Test server ready. Select Start in the Live panel."
                case .connecting:
                    self.armTimeout(seconds: limit)
                    self.message = "Waiting for the Live session to start…"
                case .active:
                    self.armTimeout(seconds: limit)
                    self.message = live.canShare ? "Live connected. Video is available." : "Live connected. Native video is unavailable."
                case .stopped, .failed:
                    self.message = live.state == .stopped ? "Live stopped. Disconnect before restarting." : "Live failed. Check the test panel."
                    self.onDisconnect?()
                    self.watchdog?.cancel()
                    self.watchdog = nil
                    return
                }
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
    }

    private func armTimeout(seconds: Int) {
        guard watchdog == nil else { return }
        watchdog = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(seconds + 1)) } catch { return }
            self?.close()
        }
    }

    func close() { tearDown(closeWindow: true) }
    private func tearDown(closeWindow: Bool) {
        monitor?.cancel()
        monitor = nil
        watchdog?.cancel()
        watchdog = nil
        canShare = false
        active = false
        message = "Live disconnected."
        onDisconnect?()
        if let web = view {
            // The page may be stalled or about to navigate. Revoke WebKit's
            // capture directly in addition to asking its JS to end the call.
            web.setMicrophoneCaptureState(.none, completionHandler: nil)
            web.evaluateJavaScript("window.cubiqoStop?.()")
            web.stopLoading()
            web.uiDelegate = nil
            web.navigationDelegate = nil
            web.loadHTMLString("<html><body>Disconnected.</body></html>", baseURL: nil)
        }
        view = nil
        let old = panel
        panel = nil
        old?.delegate = nil
        old?.contentView = nil
        if closeWindow { old?.close() }
    }
    func windowWillClose(_ notification: Notification) { tearDown(closeWindow: false) }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let ok = webView === view && active && firstNavigation && action.targetFrame?.isMainFrame == true && action.request.url == entry
        if ok { firstNavigation = false }
        decisionHandler(ok ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let ok = active && webView === view && response.isForMainFrame && response.response.url == entry &&
            (response.response as? HTTPURLResponse)?.statusCode == 200 && response.response.mimeType == "text/html"
        decisionHandler(ok ? .allow : .cancel)
        if !ok { failed(webView) }
    }
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let permitted = active && webView === view && webView.url == entry && origin.protocol == "http" &&
            origin.host == "127.0.0.1" && origin.port == 8765 && frame.isMainFrame && type == .microphone
        decisionHandler(permitted ? .prompt : .deny)
    }
    private func failed(_ web: WKWebView) {
        guard web === view else { return }
        close()
        message = "Live unavailable. Start the local test server on port 8765 and reopen."
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(webView) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(webView) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { failed(webView) }
}
