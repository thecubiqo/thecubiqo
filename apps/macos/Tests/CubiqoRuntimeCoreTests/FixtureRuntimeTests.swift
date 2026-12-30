import XCTest
@testable import CubiqoRuntimeCore

final class FixtureRuntimeTests: XCTestCase {
    private func request(_ lease: FixtureLease, _ observation: FixtureObservation,
                         actionID: UUID = UUID(), key: String = UUID().uuidString,
                         target: FixtureTarget = .note, operation: String = "set_fixture_value",
                         sessionID: UUID? = nil, deviceID: UUID? = nil, epoch: UInt64? = nil,
                         value: String = "hello", expected: String? = nil,
                         expiry: Date = Date().addingTimeInterval(3)) -> FixtureAction {
        FixtureAction(actionID: actionID, idempotencyKey: key, sessionID: sessionID ?? lease.sessionID,
          deviceID: deviceID ?? lease.deviceID, leaseEpoch: epoch ?? lease.epoch, observationID: observation.id,
          target: target, operation: operation, value: value, expectedValue: expected ?? value,
          expiresAt: min(lease.expiresAt, expiry))
    }

    func testTwentyVerifiedSyntheticActions() async throws {
        let runtime = FixtureRuntime()
        let lease = await runtime.authorizeSyntheticFixture()
        for index in 0..<20 {
            let obs = try await runtime.observe()
            let value = "note \(index)"
            let result = await runtime.apply(request(lease, obs, value: value))
            XCTAssertEqual(result.status, .verified)
            let verified = try await runtime.observe()
            XCTAssertEqual(verified.value, value)
        }
    }

    func testRevokedLeaseDeniesAction() async throws {
        let runtime = FixtureRuntime()
        let lease = await runtime.authorizeSyntheticFixture()
        let obs = try await runtime.observe()
        await runtime.revoke()
        let result = await runtime.apply(request(lease, obs))
        XCTAssertEqual(result.reason, .noLease)
        let value = try await runtime.observe()
        XCTAssertEqual(value.value, "")
    }

    func testIdentityScopeOperationAndInvalidPayloadDenied() async throws {
        let runtime = FixtureRuntime()
        let lease = await runtime.authorizeSyntheticFixture()
        let obs = try await runtime.observe()
        let wrong = FixtureTarget(bundleID: "other", windowID: "other", elementID: "other")
        let cases: [(FixtureAction, FixtureReason)] = [
            (request(lease, obs, target: wrong), .outsideScope),
            (request(lease, obs, operation: "shell"), .unsupportedOperation),
            (request(lease, obs, sessionID: UUID()), .badIdentity),
            (request(lease, obs, deviceID: UUID()), .badIdentity),
            (request(lease, obs, epoch: lease.epoch + 1), .wrongEpoch),
            (request(lease, obs, value: "one", expected: "two"), .invalidPayload),
            (request(lease, obs, expiry: Date().addingTimeInterval(-1)), .expiredCommand),
            (request(lease, obs, expiry: Date().addingTimeInterval(20)), .expiredCommand)
        ]
        for (action, reason) in cases {
            let actual = await runtime.apply(action)
            XCTAssertEqual(actual.reason, reason)
            XCTAssertEqual(actual.status, .rejected)
        }
        let result = try await runtime.observe()
        XCTAssertEqual(result.value, "")
    }

    func testStaleObservationAndDuplicate() async throws {
        let runtime = FixtureRuntime()
        let lease = await runtime.authorizeSyntheticFixture()
        let stale = try await runtime.observe()
        let current = try await runtime.observe()
        let staleResult = await runtime.apply(request(lease, stale))
        XCTAssertEqual(staleResult.reason, .staleObservation)
        let action = request(lease, current)
        let first = await runtime.apply(action)
        XCTAssertEqual(first.status, .verified)
        let duplicate = await runtime.apply(action)
        XCTAssertEqual(duplicate.reason, .duplicate)
        let fresh = try await runtime.observe()
        let repeatedKey = await runtime.apply(request(lease, fresh, key: action.idempotencyKey))
        XCTAssertEqual(repeatedKey.reason, .duplicate)
    }

    func testExpiredLeaseAndObservation() async throws {
        let runtime = FixtureRuntime(freshness: .milliseconds(5), leaseDuration: .seconds(1))
        let lease = await runtime.authorizeSyntheticFixture()
        let obs = try await runtime.observe()
        try await Task.sleep(for: .milliseconds(20))
        let result = await runtime.apply(request(lease, obs))
        XCTAssertEqual(result.reason, .staleObservation)
        let short = FixtureRuntime(leaseDuration: .milliseconds(10))
        let shortLease = await short.authorizeSyntheticFixture()
        let snapshot = try await short.observe()
        try await Task.sleep(for: .milliseconds(30))
        let expired = await short.apply(request(shortLease, snapshot))
        XCTAssertEqual(expired.reason, .expiredLease)
    }

    func testConcurrentCommandsOneWriter() async throws {
        let runtime = FixtureRuntime()
        let lease = await runtime.authorizeSyntheticFixture()
        let obs = try await runtime.observe()
        let a = request(lease, obs, value: "A")
        let b = request(lease, obs, value: "B")
        async let first = runtime.apply(a)
        async let second = runtime.apply(b)
        let results = await [first, second]
        XCTAssertEqual(results.filter { $0.status == .verified }.count, 1)
        XCTAssertEqual(results.filter { $0.reason == .staleObservation }.count, 1)
    }

    func testWrongResultIsUnknownAndRevokes() async throws {
        struct Mismatch: SyntheticFixtureDriver {
            mutating func setValue(_ value: String) throws {}
            func readValue() throws -> String { "unchanged" }
        }
        let runtime = FixtureRuntime(driver: Mismatch())
        let lease = await runtime.authorizeSyntheticFixture()
        let obs = try await runtime.observe()
        let result = await runtime.apply(request(lease, obs))
        XCTAssertEqual(result.status, .unknown)
        let fresh = try await runtime.observe()
        let next = await runtime.apply(request(lease, fresh))
        XCTAssertEqual(next.reason, .noLease)
    }

    func testImmediateStopBeforeAsyncRevocation() async throws {
        let runtime = FixtureRuntime()
        let lease = await runtime.authorizeSyntheticFixture()
        let obs = try await runtime.observe()
        runtime.requestStop()
        let result = await runtime.apply(request(lease, obs))
        XCTAssertEqual(result.reason, .stopped)
    }

    func testStopThenNewLeaseRejectsOldGeneration() async throws {
        let runtime = FixtureRuntime()
        let old = await runtime.authorizeSyntheticFixture()
        await runtime.revoke()
        _ = await runtime.authorizeSyntheticFixture()
        let obs = try await runtime.observe()
        let result = await runtime.apply(request(old, obs))
        XCTAssertEqual(result.reason, .wrongEpoch)
    }
}
