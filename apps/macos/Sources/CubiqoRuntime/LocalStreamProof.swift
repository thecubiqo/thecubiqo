import CubiqoRuntimeCore
import SwiftUI
import ScreenCaptureKit
import CoreMedia
import CoreGraphics

/// Manual, bounded screen-stream diagnostic. Never reads pixel values or retains
/// buffers. The only consumed output is a count of complete local frames.
private final class FrameCounter: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var accepting = true
    private var count = 0
    private var failed = false
    func stop() { lock.lock(); accepting = false; lock.unlock() }
    func snapshot() -> (accepting: Bool, count: Int, failed: Bool) {
        lock.lock(); defer { lock.unlock() }
        return (accepting, count, failed)
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        lock.lock(); accepting = false; failed = true; lock.unlock()
    }
    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, CMSampleBufferIsValid(sampleBuffer),
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = attachments.first?[.status] as? Int,
              SCFrameStatus(rawValue: status) == .complete,
              CMSampleBufferGetImageBuffer(sampleBuffer) != nil else { return }
        lock.lock(); defer { lock.unlock() }
        if accepting { count += 1 }
    }
}

@MainActor
final class LocalStreamProof: ObservableObject {
    @Published private(set) var status = "Local frame counter off."
    @Published private(set) var running = false
    @Published private(set) var lockedOut = false
    private var current: FrameCounter?
    private(set) var outcome: MediaTrial = .idle
    private var stopped = false
    private var task: Task<Void, Never>?

    func start() {
        guard !running, !lockedOut else { return }
        guard Bundle.main.bundleIdentifier == "ai.cubiqo.runtime.phase0",
              CGPreflightScreenCaptureAccess() else {
            outcome = .blocked
            status = "Blocked: use the bundled app with explicit screen permission."
            return
        }
        let counter = FrameCounter()
        current = counter
        stopped = false
        outcome = .running
        running = true
        status = "Selecting only the own-app fixture window..."
        task = Task {
            var stream: SCStream?
            var startAttempted = false
            var final = "Stopped before capture."
            defer {
                counter.stop()
                current = nil
                task = nil
                running = false
                if outcome == .running {
                    outcome = stopped ? .interrupted : (CGPreflightScreenCaptureAccess() ? .failed : .blocked)
                }
                status = "Screen · \(outcome.rawValue) · " + final
            }
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
                guard counter.snapshot().accepting, CGPreflightScreenCaptureAccess() else { return }
                let pid = ProcessInfo.processInfo.processIdentifier
                let matches = content.windows.filter {
                    $0.owningApplication?.processID == pid &&
                    $0.owningApplication?.bundleIdentifier == "ai.cubiqo.runtime.phase0" &&
                    $0.title == "Cubiqo Phase 0"
                }
                guard matches.count == 1, let ownWindow = matches.first else {
                    final = "Rejected: own-app fixture window was not unique."
                    return
                }
                let config = SCStreamConfiguration()
                config.width = 640
                config.height = 480
                config.minimumFrameInterval = CMTime(value: 1, timescale: 5)
                config.queueDepth = 3
                config.showsCursor = false
                config.capturesAudio = false
                let localStream = SCStream(filter: SCContentFilter(desktopIndependentWindow: ownWindow),
                                           configuration: config, delegate: counter)
                stream = localStream
                try localStream.addStreamOutput(counter, type: .screen, sampleHandlerQueue: DispatchQueue(label: "ai.cubiqo.fixture.frame-count"))
                guard counter.snapshot().accepting, CGPreflightScreenCaptureAccess() else {
                    try? localStream.removeStreamOutput(counter, type: .screen); return
                }
                startAttempted = true
                try await localStream.startCapture()
                let deadline = ContinuousClock.now.advanced(by: .seconds(15))
                while counter.snapshot().accepting && CGPreflightScreenCaptureAccess() && ContinuousClock.now < deadline {
                    status = "Local stream: \(counter.snapshot().count) complete frames · no upload/recording"
                    try await Task.sleep(for: .milliseconds(150))
                }
                let finished = ContinuousClock.now >= deadline
                let wasFailed = counter.snapshot().failed
                counter.stop()
                try await localStream.stopCapture()
                try localStream.removeStreamOutput(counter, type: .screen)
                outcome = .result(authorized: CGPreflightScreenCaptureAccess(), started: true,
                                  samples: counter.snapshot().count, stopped: stopped,
                                  finished: finished, error: wasFailed)
                final = wasFailed ? "Stream interrupted; frame counter stopped." : "Stopped · \(counter.snapshot().count) complete frames received locally."
            } catch {
                counter.stop()
                if let stream {
                    if startAttempted { try? await stream.stopCapture() }
                    try? stream.removeStreamOutput(counter, type: .screen)
                }
                if startAttempted { lockedOut = true }
                final = startAttempted ? "Stream state uncertain. No frames consumed; restart app before retrying and inspect macOS screen indicator." : "Stream unavailable; no frames retained."
            }
        }
    }

    func stop() {
        guard running else { return }
        stopped = true
        current?.stop()
        status = "Stopping local frame consumption; awaiting OS stream shutdown."
    }
}
