import SwiftUI
import AppKit
import Combine
import AVFoundation
import CoreGraphics
import CubiqoRuntimeCore

@main
struct CubiqoRuntimeApp: App {
    var body: some Scene {
        Window("Cubiqo Phase 0", id: "main") {
            RuntimeView()
                .frame(minWidth: 550, minHeight: 650)
        }
    }
}

struct RuntimeView: View {
    @StateObject private var state = DemoViewModel()
    @State private var proofStarted = false
    @State private var proofCounter = 0
    private var deviceProof: Bool { ProcessInfo.processInfo.arguments.contains("--cubiqo-device-proof") }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Image(systemName: "cube.fill")
                    .font(.system(size: 40)).foregroundStyle(.red.opacity(0.75))
                VStack(alignment: .leading) {
                    Text("Cubiqo").font(.title.weight(.semibold))
                    Text("Phase 0 · local synthetic fixture").foregroundStyle(.secondary)
                }
                Spacer()
                Button("STOP") { state.stop() }
                    .keyboardShortcut(.escape, modifiers: [])
                    .buttonStyle(.borderedProminent).tint(.red)
            }
            if deviceProof {
                Text("LOCAL DEVICE CHECK").font(.headline)
                Text("Microphone and Cubiqo window only. This check never saves or uploads media.")
                Text("SYNTHETIC CARD \(proofCounter)").font(.title2)
                    .foregroundStyle(proofCounter.isMultiple(of: 2) ? .red : .blue)
                Text(state.micProof.status)
                Text(state.streamProof.status)
                Spacer()
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 15) {
                        GroupBox("GPT-Live · test connection") {
                            VStack(alignment: .leading, spacing: 8) {
                                HStack {
                                    Button("Open local Live test") { state.livePanel.open() }
                                        .disabled(state.micProof.running || state.livePanel.active || state.liveScreen.running)
                                    Button("Disconnect") { state.livePanel.close() }.disabled(!state.livePanel.active)
                                }
                                Text(state.livePanel.message).font(.callout)
                                HStack {
                                    Button("Share test window for 15s") { state.liveScreen.start(panel:state.livePanel) }
                                        .disabled(!state.livePanel.canShare || state.liveScreen.running || state.streamProof.running)
                                    Button("Stop sharing") { state.liveScreen.stop() }.disabled(!state.liveScreen.running)
                                }
                                Text(state.liveScreen.status).font(.caption).foregroundStyle(.secondary)
                            }.frame(maxWidth: .infinity, alignment: .leading).padding(4)
                        }
                        GroupBox("Conversation lane — simulated text") {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(state.response).foregroundStyle(.secondary)
                                HStack {
                                    TextField("Ask for task status", text: $state.question)
                                        .textFieldStyle(.roundedBorder)
                                        .onSubmit { state.ask() }
                                    Button("Ask") { state.ask() }
                                }
                                HStack {
                                    Button("Start simulated task") { state.startTask() }
                                    Text(state.workStatus).foregroundStyle(.secondary)
                                }
                            }.padding(4)
                        }
                        GroupBox("Local execution — in-memory fixture only") {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("Fixture note: \(state.fixtureValue)")
                                TextField("Synthetic note value", text: $state.newValue)
                                    .textFieldStyle(.roundedBorder)
                                HStack {
                                    Button("Grant fixture lease") { state.authorize() }.disabled(state.busy)
                                    Button("Apply and verify") { state.apply() }.disabled(state.busy || !state.authorized)
                                }
                                Text(state.actionStatus).foregroundStyle(.secondary)
                            }.padding(4)
                        }
                        GroupBox("Manual OS accessibility proof") {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("Own-app test field only; no external desktop control.")
                                AXFixtureField().frame(height: 24)
                                Button("Run one AX fixture trial") { state.axTrial.run() }.disabled(state.axTrial.running)
                                Text(state.axTrial.status).font(.caption).foregroundStyle(.secondary)
                            }.padding(4)
                        }
                        GroupBox("Read-only perception") {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(state.preview.status).foregroundStyle(.secondary)
                                HStack {
                                    Button("Request screen permission") { state.preview.requestScreenPermission() }
                                    Button("Preview this fixture window") { state.preview.captureFixtureWindow() }
                                    Button("Clear") { state.preview.stop() }
                                }
                                HStack {
                                    Button("Run 15s local stream proof") { state.streamProof.start() }.disabled(state.liveScreen.running || state.streamProof.running || state.streamProof.lockedOut)
                                    Button("Stop stream") { state.streamProof.stop() }.disabled(!state.streamProof.running)
                                }
                                Text(state.streamProof.status).font(.caption).foregroundStyle(.secondary)
                                Button("Check microphone permission") { state.preview.requestMicrophonePermission() }
                                Text(state.preview.microphoneStatus).font(.caption).foregroundStyle(.secondary)
                                HStack {
                                    Button("Run 15s local mic proof") { state.micProof.start() }.disabled(state.micProof.running || state.livePanel.active)
                                    Button("Stop mic") { state.micProof.stop() }.disabled(!state.micProof.running)
                                }
                                Text(state.micProof.status).font(.caption).foregroundStyle(.secondary)
                                if let image = state.preview.image {
                                    Image(nsImage: image).resizable().scaledToFit().frame(maxHeight: 120)
                                }
                            }.padding(4)
                        }
                    }
                }
            }
        }.padding(20)
        .onDisappear { state.stop() }
        .task { if deviceProof, !proofStarted { proofStarted = true; await runDeviceProof() } }
    }
    @MainActor private func runDeviceProof() async {
        func report(_ line: String) { print("CUBIQO_DEVICE_PROOF " + line); fflush(stdout) }
        let run = state.generation
        func interrupted() -> Bool {
            if Task.isCancelled || state.generation != run {
                report("INTERRUPTED — permission wait or trial cancelled. No restart.")
                return true
            }
            return false
        }
        func cancelledBeforeCapture() -> Bool {
            guard interrupted() else { return false }
            report("RESULT=INTERRUPTED microphone=idle screen=idle")
            NSApplication.shared.terminate(nil)
            return true
        }
        report("started: local microphone buffer and synthetic window counts only")
        NSApplication.shared.activate(ignoringOtherApps: true)
        try? await Task.sleep(for: .seconds(1))
        guard !cancelledBeforeCapture() else { return }
        if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
            report("waiting for user microphone permission")
            _ = await AVCaptureDevice.requestAccess(for: .audio)
        }
        guard !cancelledBeforeCapture() else { return }
        report("microphone authorized=\(AVCaptureDevice.authorizationStatus(for: .audio) == .authorized)")
        if !CGPreflightScreenCaptureAccess() {
            report("requesting screen access for the test window")
            _ = CGRequestScreenCaptureAccess()
        }
        guard !cancelledBeforeCapture() else { return }
        report("screen authorized=\(CGPreflightScreenCaptureAccess())")
        state.micProof.start()
        state.streamProof.start()
        let deadline = ContinuousClock.now.advanced(by: .seconds(22))
        while (state.micProof.running || state.streamProof.running) && ContinuousClock.now < deadline {
            guard !Task.isCancelled else { state.stop(); return }
            proofCounter += 1
            try? await Task.sleep(for: .milliseconds(270))
        }
        let timeout = state.micProof.running || state.streamProof.running
        if timeout {
            report("timeout: requesting stop")
            state.micProof.stop()
            state.streamProof.stop()
            try? await Task.sleep(for: .seconds(2))
        }
        let mic = state.micProof.outcome
        let screen = state.streamProof.outcome
        let result = timeout ? "TIMEOUT" : (interrupted() ? "INTERRUPTED" :
            (mic == .passed && screen == .passed ? "PASS" :
                (mic == .blocked || screen == .blocked ? "BLOCKED" : "FAIL")))
        report("RESULT=\(result) microphone=\(mic.rawValue) screen=\(screen.rawValue)")
        report("microphone: \(state.micProof.status)")
        report("screen: \(state.streamProof.status)")
        report("finished; mic_running=\(state.micProof.running) screen_running=\(state.streamProof.running)")
        NSApplication.shared.terminate(nil)
    }
}

@MainActor
final class DemoViewModel: ObservableObject {
    private let runtime = FixtureRuntime()
    private let conversation = ConversationFixture()
    private var lease: FixtureLease?
    private var work: Task<Void, Never>?
    private var actionWork: Task<Void, Never>?
    private(set) var generation: UInt64 = 0
    private var leaseExpiry: Task<Void, Never>?
    private var escapeMonitor: Any?
    let preview = PreviewController()
    let axTrial = AXTrialController()
    let streamProof = LocalStreamProof()
    let micProof = LocalMicProof()
    let livePanel = LiveTestPanel()
    let liveScreen = LiveFixtureScreenBridge()
    private var liveScreenSubscription: AnyCancellable?
    private var micSubscription: AnyCancellable?
    private var liveSubscription: AnyCancellable?
    private var streamSubscription: AnyCancellable?
    private var axSubscription: AnyCancellable?
    private var previewSubscription: AnyCancellable?

    @Published var question = ""
    @Published var response = "Ask a question while the simulated task runs."
    @Published var workStatus = "idle"
    @Published var fixtureValue = "(empty)"
    @Published var newValue = "Meeting notes"
    @Published var actionStatus = "No lease granted."
    @Published var authorized = false
    @Published var busy = false

    init() {
        escapeMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            if event.keyCode == 53 && !event.isARepeat {
                self?.stop()
                return nil
            }
            return event
        }
        livePanel.onDisconnect = { [weak self] in self?.liveScreen.stop() }
        liveScreenSubscription = liveScreen.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }
        liveSubscription = livePanel.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }
        micSubscription = micProof.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }
        streamSubscription = streamProof.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }
        axSubscription = axTrial.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }
        previewSubscription = preview.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }
    }

    func ask() {
        let question = self.question
        let epoch = generation
        self.question = ""
        Task {
            let message = await conversation.respond(to: question)
            guard epoch == generation else { return }
            response = message
        }
    }

    func startTask() {
        let epoch = generation
        work?.cancel()
        work = Task {
            guard !Task.isCancelled, epoch == generation else { return }
            let initial = await conversation.start()
            guard epoch == generation, !Task.isCancelled else { return }
            workStatus = initial.rawValue
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(200))
                guard epoch == generation, !Task.isCancelled else { return }
                let value = await conversation.status()
                guard epoch == generation else { return }
                workStatus = value.rawValue
                if value != .running { break }
            }
        }
    }

    func authorize() {
        guard !busy else { return }
        busy = true
        let epoch = generation
        actionWork = Task {
            guard !Task.isCancelled, epoch == generation else { return }
            let newLease = await runtime.authorizeSyntheticFixture()
            guard epoch == generation, !Task.isCancelled else { await runtime.revoke(); return }
            leaseExpiry?.cancel()
            lease = newLease
            leaseExpiry = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(max(0, newLease.expiresAt.timeIntervalSinceNow))) }
                catch { return }
                guard let self, self.generation == epoch, self.lease?.epoch == newLease.epoch else { return }
                self.authorized = false
                self.lease = nil
                self.actionStatus = "Lease expired. Grant again to continue."
            }
            authorized = true
            actionStatus = "Fixture-only lease · expires in 30 seconds"
            busy = false
        }
    }

    func apply() {
        guard let lease, !busy else { return }
        busy = true
        let value = newValue
        let epoch = generation
        actionWork = Task {
            do {
                let observation = try await runtime.observe()
                guard epoch == generation, !Task.isCancelled else { return }
                let request = FixtureAction(sessionID: lease.sessionID, deviceID: lease.deviceID,
                    leaseEpoch: lease.epoch, observationID: observation.id, target: lease.target,
                    value: value, expectedValue: value,
                    expiresAt: min(lease.expiresAt, Date().addingTimeInterval(4)))
                let receipt = await runtime.apply(request)
                guard epoch == generation, !Task.isCancelled else { return }
                actionStatus = "\(receipt.status.rawValue): \(receipt.reason.rawValue)"
                let readback = try await runtime.observe().value
                guard epoch == generation else { return }
                fixtureValue = readback
                if receipt.status != .verified { authorized = false; self.lease = nil; await runtime.revoke() }
            } catch {
                guard epoch == generation else { return }
                actionStatus = "Unknown fixture result."
                authorized = false
                self.lease = nil
                await runtime.revoke()
            }
            if epoch == generation { busy = false }
        }
    }

    func stop() {
        runtime.requestStop()
        generation &+= 1
        leaseExpiry?.cancel()
        liveScreen.stop()
        livePanel.close()
        micProof.stop()
        streamProof.stop()
        axTrial.stop()
        work?.cancel()
        actionWork?.cancel()
        preview.stop()
        lease = nil
        authorized = false
        busy = true
        let epoch = generation
        workStatus = "Stopped"
        actionStatus = "Stopped · local fixture lease revoked"
        Task {
            await runtime.revoke()
            await conversation.cancel()
            if epoch == generation { busy = false }
        }
    }
}
