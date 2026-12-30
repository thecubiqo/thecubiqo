import SwiftUI
import AppKit
import ScreenCaptureKit
import CoreGraphics
import AVFoundation

/// Read-only *one-shot local preview*, not video streaming. Only this app's
/// explicitly selected fixture window is eligible. Nothing is uploaded/saved.
@MainActor
final class PreviewController: ObservableObject {
    @Published var status = "Screen preview off."
    @Published var microphoneStatus = "Microphone not captured; permission unchecked."
    @Published var image: NSImage?
    private var generation: UInt64 = 0
    private var capture: Task<Void, Never>?

    func requestScreenPermission() {
        guard !CGPreflightScreenCaptureAccess() else {
            status = "Screen permission granted; preview still off."
            return
        }
        let granted = CGRequestScreenCaptureAccess()
        status = granted ? "Screen permission granted; preview still off." : "Permission denied or requires app restart; no capture."
    }

    func requestMicrophonePermission() {
        Task {
            let allowed = await AVCaptureDevice.requestAccess(for: .audio)
            microphoneStatus = allowed
                ? "Microphone permission granted; no capture started by this permission check."
                : "Microphone permission denied; no audio capture."
        }
    }

    func captureFixtureWindow() {
        guard CGPreflightScreenCaptureAccess() else {
            stop()
            status = "Screen permission unavailable; no capture."
            return
        }
        generation &+= 1
        let epoch = generation
        capture?.cancel()
        image = nil
        status = "Selecting only this app's fixture window..."
        capture = Task {
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
                let pid = ProcessInfo.processInfo.processIdentifier
                guard epoch == generation, !Task.isCancelled else { return }
                // Explicit button means only our own uniquely titled fixture.
                let matches = content.windows.filter {
                    $0.owningApplication?.processID == pid && $0.title == "Cubiqo Phase 0"
                }
                guard matches.count == 1, let selected = matches.first else {
                    status = "Fixture window not uniquely found; no capture."
                    return
                }
                let filter = SCContentFilter(desktopIndependentWindow: selected)
                let configuration = SCStreamConfiguration()
                configuration.width = 960
                configuration.height = 720
                configuration.showsCursor = false
                guard CGPreflightScreenCaptureAccess(), epoch == generation else { return }
                let result = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
                guard epoch == generation, !Task.isCancelled, CGPreflightScreenCaptureAccess() else { return }
                image = NSImage(cgImage: result, size: .zero)
                status = "Local one-shot fixture preview; never sent to network."
            } catch {
                guard epoch == generation, !Task.isCancelled else { return }
                image = nil
                status = "Preview unavailable; no provider connection."
            }
        }
    }

    func stop() {
        generation &+= 1
        capture?.cancel()
        capture = nil
        image = nil
        status = "Screen preview off."
    }
}
