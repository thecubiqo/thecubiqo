import SwiftUI
import AppKit
import Combine
import CubiqoRuntimeCore

@main
struct CubiqoRuntimeApp: App {
    var body: some Scene {
        WindowGroup("Cubiqo Phase 0") {
            RuntimeView()
                .frame(minWidth: 550, minHeight: 650)
        }
    }
}

struct RuntimeView: View {
    @StateObject private var state = DemoViewModel()

    var body: some View {
        ScrollView {
        VStack(alignment: .leading, spacing: 18) {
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
            Text("Local diagnostics only. Live test connection is separate and explicitly started.").font(.callout)
            GroupBox("GPT-Live test transport") {
                HStack {
                    Button("Open local Live test") { state.livePanel.open() }.disabled(state.micProof.running || state.livePanel.active)
                    Button("Disconnect Live test") { state.livePanel.close() }
                }.padding(4)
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
                        Button("Run 15s local stream proof") { state.streamProof.start() }.disabled(state.streamProof.running || state.streamProof.lockedOut)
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
            Spacer()
        }
        .padding(24)
        }
        .onDisappear { state.stop() }
    }
}

@MainActor
final class DemoViewModel: ObservableObject {
    private let runtime = FixtureRuntime()
    private let conversation = ConversationFixture()
    private var lease: FixtureLease?
    private var work: Task<Void, Never>?
    private var actionWork: Task<Void, Never>?
    private var generation: UInt64 = 0
    let preview = PreviewController()
    let axTrial = AXTrialController()
    let streamProof = LocalStreamProof()
    let micProof = LocalMicProof()
    let livePanel = LiveTestPanel()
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
            let newLease = await runtime.authorizeSyntheticFixture()
            guard epoch == generation, !Task.isCancelled else { await runtime.revoke(); return }
            lease = newLease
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
                fixtureValue = try await runtime.observe().value
                guard epoch == generation else { return }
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
        livePanel.close()
        micProof.stop()
        streamProof.stop()
        axTrial.stop()
        runtime.requestStop()
        generation &+= 1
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
