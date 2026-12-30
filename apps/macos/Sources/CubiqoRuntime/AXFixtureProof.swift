import SwiftUI
import AppKit
import ApplicationServices

/// A deliberately separate, manual OS-level proof. It has no network,
/// provider, agent, arbitrary target, or free-form payload interface.
struct AXFixtureField: NSViewRepresentable {
    func makeNSView(context: Context) -> NSTextField {
        let field = NSTextField(string: "CUBIQO FIXTURE A")
        field.setAccessibilityIdentifier("cubiqo-p0-ax-fixture")
        field.setAccessibilityLabel("Synthetic AX test field")
        field.isEditable = true
        return field
    }
    func updateNSView(_ nsView: NSTextField, context: Context) {}
}

private final class AXTrialFence: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelled = false
    private var admitted = false
    func stop() { lock.lock(); cancelled = true; lock.unlock() }
    var isStopped: Bool { lock.lock(); defer { lock.unlock() }; return cancelled }
    // No lock is held during AX IPC. An admitted in-flight system call
    // cannot be preempted; further calls to mutate are never admitted.
    func admitOnce() -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard !cancelled, !admitted else { return false }
        admitted = true
        return true
    }
}

private enum AXFixtureProof {
    static let bundleID = "ai.cubiqo.runtime.phase0"
    static let windowTitle = "Cubiqo Phase 0"
    static let identifier = "cubiqo-p0-ax-fixture"
    static let valueA = "CUBIQO FIXTURE A"
    static let valueB = "CUBIQO FIXTURE B"

    private static func copy(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        guard AXUIElementSetMessagingTimeout(element, 0.25) == .success else { return nil }
        var result: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success else { return nil }
        return result
    }
    private static func belongs(_ element: AXUIElement, _ pid: pid_t) -> Bool {
        var actual: pid_t = 0
        return AXUIElementGetPid(element, &actual) == .success && actual == pid
    }
    private static func locate(pid: pid_t, fence: AXTrialFence, deadline: ContinuousClock.Instant) -> AXUIElement? {
        guard !fence.isStopped, ContinuousClock.now < deadline, AXIsProcessTrusted(), pid == getpid() else { return nil }
        let app = AXUIElementCreateApplication(pid)
        guard belongs(app, pid), let windows = copy(app, kAXWindowsAttribute) as? [AXUIElement] else { return nil }
        let matches = windows.filter { belongs($0, pid) && copy($0, kAXTitleAttribute) as? String == windowTitle }
        guard matches.count == 1, let window = matches.first else { return nil }
        var queue = [window]
        var visited = Set<AXUIElement>()
        var found: [AXUIElement] = []
        while !queue.isEmpty {
            guard !fence.isStopped, ContinuousClock.now < deadline, visited.count < 100, queue.count < 200 else { return nil }
            let node = queue.removeFirst()
            guard belongs(node, pid) else { return nil }
            if !visited.insert(node).inserted { continue }
            if copy(node, kAXIdentifierAttribute) as? String == identifier {
                guard copy(node, kAXRoleAttribute) as? String == kAXTextFieldRole else { return nil }
                found.append(node)
            }
            if let children = copy(node, kAXChildrenAttribute) as? [AXUIElement] { queue.append(contentsOf: children) }
        }
        return found.count == 1 ? found.first : nil
    }

    static func run(fence: AXTrialFence) -> String {
        guard Bundle.main.bundleIdentifier == bundleID else { return "Rejected: run the bundled test app." }
        guard AXIsProcessTrusted() else { return "Blocked: Accessibility permission has not been granted. No write." }
        let pid = getpid()
        let deadline = ContinuousClock.now.advanced(by: .seconds(5))
        guard let element = locate(pid: pid, fence: fence, deadline: deadline),
              let prior = copy(element, kAXValueAttribute) as? String,
              prior == valueA || prior == valueB else { return "Rejected: unique synthetic target/value not found." }
        let next = prior == valueA ? valueB : valueA
        var settable: DarwinBoolean = false
        guard AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &settable) == .success,
              settable.boolValue,
              let fresh = locate(pid: pid, fence: fence, deadline: deadline),
              CFEqual(fresh, element),
              copy(fresh, kAXValueAttribute) as? String == prior,
              AXIsProcessTrusted(), ContinuousClock.now < deadline, fence.admitOnce() else { return "Rejected: scope, freshness, permission or stop check failed." }
        let status = AXUIElementSetAttributeValue(fresh, kAXValueAttribute as CFString, next as CFString)
        // Never retry an ambiguous write. Rediscover independently for receipt.
        guard status == .success else { return "Unknown: system write returned an error; inspect fixture manually." }
        guard let after = locate(pid: pid, fence: fence, deadline: deadline),
              CFEqual(after, element),
              copy(after, kAXValueAttribute) as? String == next else { return "Unknown: write issued but independent readback unverified." }
        return "Verified: one real AX fixture write and independent readback."
    }
}

@MainActor
final class AXTrialController: ObservableObject {
    @Published private(set) var status = "Not run. Only the fixed synthetic field is eligible."
    @Published private(set) var running = false
    private var fence: AXTrialFence?
    func run() {
        guard !running else { return }
        let trial = AXTrialFence()
        fence = trial
        running = true
        status = "Checking own-app fixture scope and permission..."
        Task {
            let result = await Task.detached(priority: .userInitiated) { AXFixtureProof.run(fence: trial) }.value
            running = false
            status = trial.isStopped ? "Stopped. Any admitted OS call may have finished; inspect the field." : result
        }
    }
    func stop() {
        guard running else { return }
        fence?.stop()
        status = "Stop requested; no later write is admitted. Awaiting any in-flight call."
    }
}
