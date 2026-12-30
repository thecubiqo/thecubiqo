import SwiftUI
import AppKit
import ScreenCaptureKit
import CoreMedia
import CoreGraphics
import CoreImage

/// Latest-only, bounded, synthetic-window frame bridge. No files, background
/// recording, arbitrary window selection, or general-purpose JS command path.
private final class LiveImageSink: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private let context = CIContext()
    private var active = true
    private var latest: String?
    private var failed = false
    func stop() { lock.lock(); active = false; latest = nil; lock.unlock() }
    func state() -> (Bool, Bool) { lock.lock(); defer { lock.unlock() }; return (active,failed) }
    func take() -> String? { lock.lock(); defer { lock.unlock() }; let v=latest; latest=nil; return active ? v : nil }
    func stream(_ stream: SCStream, didStopWithError error: Error) { lock.lock(); failed=true; active=false; latest=nil; lock.unlock() }
    func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard state().0, type == .screen, CMSampleBufferIsValid(buffer),
              let metadata=CMSampleBufferGetSampleAttachmentsArray(buffer,createIfNecessary:false) as? [[SCStreamFrameInfo:Any]],
              let status=metadata.first?[.status] as? Int, SCFrameStatus(rawValue:status) == .complete,
              let pixels=CMSampleBufferGetImageBuffer(buffer) else { return }
        let image=CIImage(cvPixelBuffer:pixels)
        let space=CGColorSpace(name:CGColorSpace.sRGB)!
        guard let jpg=context.jpegRepresentation(of:image,colorSpace:space,options:[:]), jpg.count<250_000 else { return }
        let encoded=jpg.base64EncodedString()
        lock.lock(); defer { lock.unlock() }
        if active { latest=encoded }
    }
}

@MainActor
final class LiveFixtureScreenBridge: NSObject, ObservableObject, NSWindowDelegate {
    @Published private(set) var running=false
    @Published private(set) var status="Native visual fixture not shared."
    private var sink: LiveImageSink?
    private var window: NSWindow?
    private var activePanel: LiveTestPanel?
    private var lockedOut=false

    func start(panel:LiveTestPanel) {
        guard !running, !lockedOut, panel.canShare, Bundle.main.bundleIdentifier == "ai.cubiqo.runtime.phase0",
              CGPreflightScreenCaptureAccess() else { status="Blocked: active Live panel, screen permission, and fresh app required."; return }
        let title="Cubiqo Live Visual Fixture"
        let w=NSWindow(contentRect:NSRect(x:0,y:0,width:420,height:300),styleMask:[.titled,.closable],backing:.buffered,defer:false)
        w.title=title; w.isReleasedWhenClosed=false; w.delegate=self
        let label=NSTextField(labelWithString:"CUBIQO FIXTURE A")
        label.font = .systemFont(ofSize:36,weight:.bold); label.alignment = .center
        label.frame=NSRect(x:10,y:100,width:400,height:80)
        w.contentView?.addSubview(label); w.center(); w.orderFront(nil)
        window=w; activePanel=panel
        let output=LiveImageSink(); sink=output; running=true
        status="Preparing only the dedicated synthetic window. No other screen content."
        Task {
            var stream:SCStream?
            var attempted=false
            var final="Stopped before native frames were sent."
            defer {
                output.stop(); panel.endFixtureFrames()
                self.sink=nil; self.activePanel=nil; self.running=false
                let old=self.window; self.window=nil; old?.delegate=nil; old?.close()
                self.status=final
            }
            do {
                try await Task.sleep(for:.milliseconds(300))
                let listed=try await SCShareableContent.excludingDesktopWindows(true,onScreenWindowsOnly:true)
                let pid=getpid()
                let matches=listed.windows.filter{$0.owningApplication?.processID==pid && $0.owningApplication?.bundleIdentifier=="ai.cubiqo.runtime.phase0" && $0.title==title}
                guard output.state().0, panel.canShare, CGPreflightScreenCaptureAccess(), matches.count==1, let own=matches.first, own.windowID == CGWindowID(w.windowNumber) else { final="Rejected: dedicated fixture window not uniquely available.";return }
                let config=SCStreamConfiguration()
                config.width=420;config.height=300;config.minimumFrameInterval=CMTime(value:1,timescale:2)
                config.queueDepth=3;config.showsCursor=false;config.capturesAudio=false
                let local=SCStream(filter:SCContentFilter(desktopIndependentWindow:own),configuration:config,delegate:output)
                stream=local;try local.addStreamOutput(output,type:.screen,sampleHandlerQueue:DispatchQueue(label:"ai.cubiqo.live.fixture.frames"))
                guard output.state().0,panel.canShare,CGPreflightScreenCaptureAccess() else {try? local.removeStreamOutput(output,type:.screen);return}
                attempted=true;try await local.startCapture()
                let deadline=ContinuousClock.now.advanced(by:.seconds(15))
                var count=0;var delivered=0
                while output.state().0 && panel.canShare && CGPreflightScreenCaptureAccess() && ContinuousClock.now<deadline {
                    count += 1
                    label.stringValue=count.isMultiple(of:2) ? "CUBIQO FIXTURE B" : "CUBIQO FIXTURE A"
                    if let encoded=output.take(), output.state().0, panel.canShare {
                        guard await panel.pushFixtureFrame(encoded) else { output.stop(); break }
                        delivered += 1
                    }
                    status="Native fixture frames accepted by Live canvas: \(delivered). Provider receipt not verified."
                    try await Task.sleep(for:.milliseconds(500))
                }
                output.stop();panel.endFixtureFrames();try await local.stopCapture();attempted=false;try local.removeStreamOutput(output,type:.screen)
                final="Stopped; Live canvas accepted \(delivered) native fixture frames. Provider interpretation unverified."
            } catch {
                output.stop()
                if let stream { if attempted {try? await stream.stopCapture()};try? stream.removeStreamOutput(output,type:.screen) }
                if attempted { lockedOut=true }
                final="Native sharing stopped or uncertain. Inspect screen indicator; restart app before retry."
            }
        }
    }
    func stop() { sink?.stop();activePanel?.endFixtureFrames();if running {status="Stopping synthetic window sharing."} }
    func windowWillClose(_ notification:Notification) {window=nil;stop()}
}
