import Foundation
import CubiqoRuntimeCore

struct SmokeFailure: Error, CustomStringConvertible {
    let description: String
}
func require(_ condition: Bool, _ message: String) throws {
    if !condition { throw SmokeFailure(description: message) }
}

private struct SlowFixture: SyntheticFixtureDriver {
    private var value = ""
    func readValue() throws -> String {
        Thread.sleep(forTimeInterval: 0.15)
        return value
    }
    mutating func setValue(_ value: String) throws { self.value = value }
}

@main
struct Smoke {
    static func action(_ lease: FixtureLease, _ observation: FixtureObservation,
                       key: String = UUID().uuidString, value: String = "synthetic",
                       target: FixtureTarget = .note, operation: String = "set_fixture_value",
                       ttl: TimeInterval = 3) -> FixtureAction {
        FixtureAction(idempotencyKey: key, sessionID: lease.sessionID, deviceID: lease.deviceID,
                      leaseEpoch: lease.epoch, observationID: observation.id, target: target,
                      operation: operation, value: value, expectedValue: value,
                      expiresAt: min(lease.expiresAt, Date().addingTimeInterval(ttl)))
    }

    static func main() async throws {
        try require(MediaTrial.result(authorized: false, started: false, samples: 0, stopped: false, finished: false) == .blocked, "permission denial")
        try require(MediaTrial.result(authorized: true, started: true, samples: 0, stopped: false, finished: true) == .noData, "empty stream")
        try require(MediaTrial.result(authorized: true, started: true, samples: 4, stopped: true, finished: true) == .interrupted, "STOP invalidation")
        try require(!LiveConnection(reported: "connecting", hasVideo: true).canShare, "premature sharing")
        try require(!LiveConnection(reported: "active", hasVideo: false).canShare, "absent video")
        try require(LiveConnection(reported: "active", hasVideo: true).canShare, "negotiated video")
        print("PASS: device proof and Live video gates (synthetic)")
        let runtime = FixtureRuntime()
        let lease = await runtime.authorizeSyntheticFixture()
        for i in 0..<20 {
            let pre = try await runtime.observe()
            let value = "synthetic-\(i)"
            let result = await runtime.apply(action(lease, pre, value: value))
            try require(result.status == .verified, "expected verified fixture action number \(i)")
            let actual = try await runtime.observe()
            try require(actual.value == value, "postcondition mismatch")
        }
        print("PASS: 20/20 verified in-memory fixture operations")
        let snapshot = try await runtime.observe()
        let denied = await runtime.apply(action(lease, snapshot,
            target: FixtureTarget(bundleID: "other", windowID: "other", elementID: "other")))
        try require(denied.reason == .outsideScope, "wrong target was not rejected")
        let unsupported = await runtime.apply(action(lease, snapshot, operation: "unrecognized"))
        try require(unsupported.reason == .unsupportedOperation, "invalid op not rejected")
        let current = try await runtime.observe()
        let stale = await runtime.apply(action(lease, snapshot))
        try require(stale.reason == .staleObservation, "stale observation not rejected")
        let first = action(lease, current, key: "smoke-idempotency")
        let applied = await runtime.apply(first)
        try require(applied.status == .verified, "first action failed")
        let duplicate = await runtime.apply(first)
        try require(duplicate.reason == .duplicate, "duplicate not rejected")
        let latest = try await runtime.observe()
        let repeatedKey = await runtime.apply(action(lease, latest, key: "smoke-idempotency"))
        try require(repeatedKey.reason == .duplicate, "repeated key not rejected")
        print("PASS: target, unsupported operation, stale observation, duplicate and idempotency-key denies")
        let concurrentObs = try await runtime.observe()
        async let one = runtime.apply(action(lease, concurrentObs, value: "one"))
        async let two = runtime.apply(action(lease, concurrentObs, value: "two"))
        let results = await [one, two]
        try require(results.filter { $0.status == .verified }.count == 1, "writer uniqueness failed")
        try require(results.filter { $0.status == .rejected && $0.reason == .staleObservation }.count == 1,
                    "second writer did not fail closed")
        print("PASS: one concurrent writer and one stale observation denial")
        let slow = FixtureRuntime(driver: SlowFixture())
        let slowLease = await slow.authorizeSyntheticFixture()
        let slowObs = try await slow.observe()
        let expired = await slow.apply(action(slowLease, slowObs, ttl: 0.1))
        try require(expired.status == .rejected && expired.reason == .expiredCommand,
                    "command outlived its TTL during the preflight read")
        let unchanged = try await slow.observe()
        try require(unchanged.value == slowObs.value, "expired write changed the fixture")
        print("PASS: preflight expiry denied before mutation")
        let beforeRevoke = try await runtime.observe()
        let stopBegin = ContinuousClock.now
        runtime.requestStop()
        let stoppedAfter = stopBegin.duration(to: .now)
        let stopped = await runtime.apply(action(lease, beforeRevoke))
        try require(stopped.reason == .stopped, "synchronous stop fence did not deny")
        print("PASS: no command after immediate fixture stop fence (local requestStop took \(stoppedAfter))")
        let conversation = ConversationFixture()
        _ = await conversation.start(duration: .seconds(2))
        for _ in 0..<5 {
            let reply = await conversation.respond(to: "status?")
            try require(reply.contains("running") && reply.contains("not AI"), "conversation lane blocked or misreported")
        }
        await conversation.cancel()
        let cancelled = await conversation.status()
        try require(cancelled == .cancelled, "task cancellation failed")
        print("PASS: 5 independent simulated text responses while simulated task running")
        print("RESULT: synthetic runtime smoke passed. No real screen, mic, model API or desktop actions tested.")
    }
}
