import CubiqoRuntimeCore
import SwiftUI
import AVFoundation

private final class MicCounter: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var active = true
    private var count = 0
    func stop() { lock.lock(); active = false; lock.unlock() }
    func snapshot() -> (Bool, Int) { lock.lock(); defer { lock.unlock() }; return (active,count) }
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard CMSampleBufferIsValid(sampleBuffer), CMSampleBufferGetNumSamples(sampleBuffer) > 0 else { return }
        lock.lock(); defer { lock.unlock() }
        if active { count += 1 }
    }
}

/// The entire session is isolated on one serial worker. No audio samples are
/// copied, played, recorded, sent or retained; only buffer counts are read.
private final class MicSession: @unchecked Sendable {
    let counter = MicCounter()
    private let queue = DispatchQueue(label: "ai.cubiqo.mic-proof.session")
    private let session = AVCaptureSession()
    func start() async -> Bool {
        await withCheckedContinuation { done in
            queue.async {
                guard self.counter.snapshot().0, AVCaptureDevice.authorizationStatus(for: .audio) == .authorized,
                      let device = AVCaptureDevice.default(for: .audio),
                      let input = try? AVCaptureDeviceInput(device: device) else { done.resume(returning:false); return }
                let output = AVCaptureAudioDataOutput()
                output.setSampleBufferDelegate(self.counter, queue: DispatchQueue(label:"ai.cubiqo.mic-proof.buffer"))
                guard self.session.canAddInput(input), self.session.canAddOutput(output) else { done.resume(returning:false); return }
                self.session.beginConfiguration()
                self.session.addInput(input); self.session.addOutput(output)
                self.session.commitConfiguration()
                guard self.counter.snapshot().0, AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else { done.resume(returning:false); return }
                self.session.startRunning()
                done.resume(returning:self.session.isRunning)
            }
        }
    }
    func healthy() async -> Bool {
        await withCheckedContinuation { done in
            queue.async { done.resume(returning: self.session.isRunning) }
        }
    }
    func stop() async {
        counter.stop()
        await withCheckedContinuation { (done: CheckedContinuation<Void,Never>) in
            queue.async {
                if self.session.isRunning { self.session.stopRunning() }
                self.session.outputs.forEach { output in
                    (output as? AVCaptureAudioDataOutput)?.setSampleBufferDelegate(nil, queue:nil)
                    self.session.removeOutput(output)
                }
                self.session.inputs.forEach { self.session.removeInput($0) }
                done.resume()
            }
        }
    }
}

@MainActor
final class LocalMicProof: ObservableObject {
    @Published private(set) var status = "Mic proof off. No recording."
    @Published private(set) var running = false
    private var current: MicSession?
    private(set) var outcome: MediaTrial = .idle
    private var stopped = false
    func start() {
        guard !running else { return }
        guard Bundle.main.bundleIdentifier == "ai.cubiqo.runtime.phase0",
              AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
            outcome = .blocked
            status = "Blocked: explicit microphone permission required in bundled test app."
            return
        }
        let trial = MicSession()
        stopped = false
        outcome = .running
        current = trial; running = true
        status = "Starting local microphone buffer counter..."
        Task {
            let started = await trial.start()
            let deadline = ContinuousClock.now.advanced(by: .seconds(15))
            if started {
                while trial.counter.snapshot().0 && AVCaptureDevice.authorizationStatus(for: .audio) == .authorized && ContinuousClock.now < deadline {
                    guard await trial.healthy(), !stopped else { break }
                    status = "Local microphone: \(trial.counter.snapshot().1) buffers · no recording/upload"
                    try? await Task.sleep(for:.milliseconds(150))
                }
            }
            let healthy = await trial.healthy()
            let finished = ContinuousClock.now >= deadline
            await trial.stop()
            let samples = trial.counter.snapshot().1
            outcome = .result(authorized: AVCaptureDevice.authorizationStatus(for: .audio) == .authorized,
                              started: started, samples: samples, stopped: stopped, finished: finished && healthy)
            status = "Microphone · \(outcome.rawValue) · \(samples) audio buffers. Capture off."
            current = nil; running = false
        }
    }
    func stop() {
        guard running else { return }
        stopped = true
        current?.counter.stop()
        status = "Stopping: local buffer acceptance disabled."
    }
}
