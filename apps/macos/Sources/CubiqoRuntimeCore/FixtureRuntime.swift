import Foundation

/// P0 synthetic scope only. These identifiers are not actual OS targets.
public struct FixtureTarget: Codable, Hashable, Sendable {
    public let bundleID: String
    public let windowID: String
    public let elementID: String

    public init(bundleID: String, windowID: String, elementID: String) {
        self.bundleID = bundleID
        self.windowID = windowID
        self.elementID = elementID
    }

    public static let note = Self(bundleID: "com.cubiqo.fixture", windowID: "synthetic-note", elementID: "note-title")
}

public struct FixtureObservation: Codable, Equatable, Sendable {
    public let id: UUID
    public let target: FixtureTarget
    public let value: String
    public let capturedAt: Date
}

public struct FixtureLease: Codable, Equatable, Sendable {
    public let sessionID: UUID
    public let deviceID: UUID
    public let epoch: UInt64
    public let target: FixtureTarget
    public let expiresAt: Date
}

public struct FixtureAction: Codable, Sendable {
    public let actionID: UUID
    public let idempotencyKey: String
    public let sessionID: UUID
    public let deviceID: UUID
    public let leaseEpoch: UInt64
    public let observationID: UUID
    public let target: FixtureTarget
    public let operation: String
    public let value: String
    public let expectedValue: String
    public let expiresAt: Date

    public init(actionID: UUID = UUID(), idempotencyKey: String = UUID().uuidString,
                sessionID: UUID, deviceID: UUID, leaseEpoch: UInt64, observationID: UUID,
                target: FixtureTarget, operation: String = "set_fixture_value",
                value: String, expectedValue: String, expiresAt: Date) {
        self.actionID = actionID
        self.idempotencyKey = idempotencyKey
        self.sessionID = sessionID
        self.deviceID = deviceID
        self.leaseEpoch = leaseEpoch
        self.observationID = observationID
        self.target = target
        self.operation = operation
        self.value = value
        self.expectedValue = expectedValue
        self.expiresAt = expiresAt
    }
}

public enum FixtureStatus: String, Codable, Sendable {
    case rejected, verified, unknown
}

public enum FixtureReason: String, Codable, Sendable {
    case ok, noLease, expiredLease, badIdentity, wrongEpoch, outsideScope, unsupportedOperation,
         invalidPayload, expiredCommand, staleObservation, duplicate, unverified, stopped
}

public struct FixtureReceipt: Codable, Equatable, Sendable {
    public let actionID: UUID
    public let status: FixtureStatus
    public let reason: FixtureReason
    public let observedAfterID: UUID?
}

/// A pure in-memory driver, deliberately incapable of real desktop operation.
/// A future real driver requires separate explicit enablement and verification.
public protocol SyntheticFixtureDriver: Sendable {
    mutating func setValue(_ value: String) throws
    func readValue() throws -> String
}

public struct InMemoryFixtureDriver: SyntheticFixtureDriver {
    private var value: String
    public init(initialValue: String = "") { value = initialValue }
    public mutating func setValue(_ value: String) throws { self.value = value }
    public func readValue() throws -> String { value }
}

/// Device-local stop fence. Its generation is independent of network and actor
/// scheduling. Lock is held only for the short synchronous synthetic mutation.
public final class LocalStopFence: @unchecked Sendable {
    private let lock = NSLock()
    private var generation: UInt64 = 0
    public init() {}
    public func snapshot() -> UInt64 {
        lock.lock(); defer { lock.unlock() }
        return generation
    }
    public func invalidate() {
        lock.lock(); defer { lock.unlock() }
        generation &+= 1
    }
    fileprivate func withPermit<T>(_ expected: UInt64, _ body: () throws -> T) rethrows -> T? {
        lock.lock(); defer { lock.unlock() }
        guard expected == generation else { return nil }
        return try body()
    }
}

/// One serialized writer. All gate checks and the synthetic side effect happen in
/// a single actor turn without suspension. A stop revokes the generation and clears
/// the current observation. This is not a claim of preempting an in-flight OS call.
public actor FixtureRuntime {
    public nonisolated let sessionID: UUID
    public nonisolated let deviceID: UUID
    public nonisolated let stopFence = LocalStopFence()
    private var authorizedFence: UInt64?
    private let clock = ContinuousClock()
    private let freshness: Duration
    private let leaseDuration: Duration
    private var driver: any SyntheticFixtureDriver
    private var generation: UInt64 = 0
    private var grant: FixtureLease?
    private var deadline: ContinuousClock.Instant?
    private var latest: FixtureObservation?
    private var observedAt: ContinuousClock.Instant?
    private var seenActions = Set<UUID>()
    private var seenKeys = Set<String>()

    public init(sessionID: UUID = UUID(), deviceID: UUID = UUID(),
                driver: any SyntheticFixtureDriver = InMemoryFixtureDriver(),
                freshness: Duration = .seconds(1), leaseDuration: Duration = .seconds(30)) {
        self.sessionID = sessionID
        self.deviceID = deviceID
        self.driver = driver
        self.freshness = freshness
        self.leaseDuration = leaseDuration
    }

    /// Invoke only from a direct local user action. P0 intentionally grants
    /// one hard-coded synthetic target, never accepts an app/window from a model.
    public nonisolated func requestStop() { stopFence.invalidate() }

    public func authorizeSyntheticFixture() -> FixtureLease {
        authorizedFence = stopFence.snapshot()
        generation &+= 1
        latest = nil
        observedAt = nil
        let now = clock.now
        deadline = now.advanced(by: leaseDuration)
        let seconds = Double(leaseDuration.components.seconds) + Double(leaseDuration.components.attoseconds) / 1e18
        let lease = FixtureLease(sessionID: sessionID, deviceID: deviceID, epoch: generation,
                                 target: .note, expiresAt: Date().addingTimeInterval(seconds))
        grant = lease
        return lease
    }

    public func revoke() {
        stopFence.invalidate()
        authorizedFence = nil
        generation &+= 1
        grant = nil
        deadline = nil
        latest = nil
        observedAt = nil
    }

    public func observe() throws -> FixtureObservation {
        let value = try driver.readValue()
        let obs = FixtureObservation(id: UUID(), target: .note, value: value, capturedAt: Date())
        latest = obs
        observedAt = clock.now
        return obs
    }

    public func apply(_ request: FixtureAction) -> FixtureReceipt {
        func reject(_ reason: FixtureReason) -> FixtureReceipt {
            FixtureReceipt(actionID: request.actionID, status: .rejected, reason: reason, observedAfterID: nil)
        }
        guard let grant, let deadline, let authorizedFence else { return reject(.noLease) }
        guard stopFence.snapshot() == authorizedFence else { revoke(); return reject(.stopped) }
        guard clock.now < deadline, Date() < grant.expiresAt else {
            revoke()
            return reject(.expiredLease)
        }
        guard request.sessionID == sessionID, request.deviceID == deviceID else { return reject(.badIdentity) }
        guard request.leaseEpoch == grant.epoch else { return reject(.wrongEpoch) }
        guard request.target == grant.target, request.target == .note else { return reject(.outsideScope) }
        guard request.operation == "set_fixture_value" else { return reject(.unsupportedOperation) }
        guard !request.idempotencyKey.isEmpty, request.idempotencyKey.utf8.count <= 128,
              request.value.utf8.count <= 500, request.expectedValue == request.value else {
            return reject(.invalidPayload)
        }
        let commandStart = clock.now
        let wallTime = Date()
        guard request.expiresAt > wallTime, request.expiresAt <= min(grant.expiresAt, wallTime.addingTimeInterval(5)) else {
            return reject(.expiredCommand)
        }
        // Bound the remaining TTL on both clocks so a wall-clock rollback
        // during the driver's preflight read cannot extend this command.
        let commandDeadline = commandStart.advanced(by: .seconds(request.expiresAt.timeIntervalSince(wallTime)))
        guard !seenActions.contains(request.actionID), !seenKeys.contains(request.idempotencyKey) else {
            return reject(.duplicate)
        }
        guard let latest, let observedAt, request.observationID == latest.id,
              latest.target == request.target, observedAt.duration(to: clock.now) <= freshness else {
            return reject(.staleObservation)
        }
        // Reserve before attempting to mutate. Unexpected/unknown attempts may
        // not be replayed, even after a new grant.
        guard seenActions.count < 10_000 else { revoke(); return reject(.stopped) }
        seenActions.insert(request.actionID)
        seenKeys.insert(request.idempotencyKey)
        self.latest = nil
        self.observedAt = nil
        do {
            // Compare independent current value with observation, before write.
            guard try driver.readValue() == latest.value else { return reject(.staleObservation) }
            // A slow read or lock acquisition can outlive the original checks.
            // Admit the write under the stop fence and revoke only after unlocking.
            let admission = try stopFence.withPermit(authorizedFence) { () throws -> FixtureReason in
                let wallNow = Date()
                let now = clock.now
                guard now < deadline, wallNow < grant.expiresAt else { return .expiredLease }
                guard now < commandDeadline, wallNow < request.expiresAt else { return .expiredCommand }
                guard observedAt.duration(to: now) <= freshness else { return .staleObservation }
                try driver.setValue(request.value)
                return .ok
            }
            guard let admission else { revoke(); return reject(.stopped) }
            guard admission == .ok else {
                if admission == .expiredLease { revoke() }
                return reject(admission)
            }
            let verified = try observe()
            guard verified.value == request.expectedValue else {
                revoke()
                return FixtureReceipt(actionID: request.actionID, status: .unknown, reason: .unverified, observedAfterID: verified.id)
            }
            return FixtureReceipt(actionID: request.actionID, status: .verified, reason: .ok, observedAfterID: verified.id)
        } catch {
            revoke()
            return FixtureReceipt(actionID: request.actionID, status: .unknown, reason: .unverified, observedAfterID: nil)
        }
    }
}
