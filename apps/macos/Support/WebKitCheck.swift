import AppKit
import WebKit

// Standalone QA binary. The server refuses provider calls, and this view never
// presses Start, requests a device, or connects a real peer.
@MainActor
final class Check: NSObject, WKNavigationDelegate {
    let view: WKWebView
    override init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        view = WKWebView(frame: NSRect(x: 0, y: 0, width: 640, height: 480), configuration: config)
        super.init()
        view.navigationDelegate = self
    }
    func run() {
        view.load(URLRequest(url: URL(string: "http://127.0.0.1:8765/")!))
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) {
            print("FAIL: WebKit load or JavaScript timed out")
            exit(1)
        }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        print("FAIL: WebKit navigation code " + String((error as NSError).code))
        exit(1)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let script = """
        if (!isSecureContext || !navigator.mediaDevices?.getUserMedia) return 'no secure media context';
        if (typeof window.cubiqoLiveState !== 'function' || window.cubiqoLiveState() !== 'idle'
            || window.cubiqoLiveCanShare() || window.cubiqoAcceptNativeFrame('AAAA')) return 'idle guard unavailable';
        const stream = document.getElementById('card').captureStream(5);
        const video = stream.getVideoTracks()[0];
        if (video?.readyState !== 'live') return 'no canvas track';
        const pc = new RTCPeerConnection({iceServers: []});
        try {
            pc.addTransceiver('audio', {direction:'sendrecv'});
            pc.addTransceiver(video, {direction:'sendonly', streams:[stream]});
            pc.createDataChannel('oai-events');
            const offer = await pc.createOffer();
            if (!['m=audio ', 'm=video ', 'm=application ', 'H264/90000'].every(s => offer.sdp.includes(s))) return 'incomplete offer';
            window.cubiqoStop();
            return window.cubiqoLiveState() === 'stopped' ? 'pass' : 'STOP failed';
        } finally { video.stop(); pc.close(); }
        """
        Task { @MainActor in
            do {
                let response = try await webView.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page)
                guard response as? String == "pass" else {
                    print("FAIL: WebKit capability check", response as? String ?? "unknown")
                    exit(1)
                }
                print("PASS: WebKit loopback page, idle sharing guard, canvas, H.264/audio/control offer and STOP")
                exit(0)
            } catch {
                print("FAIL: WebKit JavaScript code", (error as NSError).code)
                exit(1)
            }
        }
    }
}
@main
struct WebKitCheck {
    @MainActor static func main() {
        let app = NSApplication.shared
        let check = Check()
        check.run()
        withExtendedLifetime(check) { app.run() }
    }
}
