import XCTest
@testable import CubiqoRuntimeCore

final class ConversationFixtureTests: XCTestCase {
    func testFiveIndependentResponsesWhileTaskRuns() async throws {
        let demo = ConversationFixture()
        let initial = await demo.start(duration: .seconds(2))
        XCTAssertEqual(initial, .running)
        for _ in 0..<5 {
            let reply = await demo.respond(to: "progress?")
            XCTAssertTrue(reply.contains("running"))
            XCTAssertTrue(reply.contains("not AI"))
        }
        await demo.cancel()
        let state = await demo.status()
        XCTAssertEqual(state, .cancelled)
    }

    func testTaskFinishesAndReportsTruthfulState() async throws {
        let demo = ConversationFixture()
        _ = await demo.start(duration: .milliseconds(30))
        try await Task.sleep(for: .milliseconds(120))
        let state = await demo.status()
        XCTAssertEqual(state, .succeeded)
        let reply = await demo.respond(to: "progress?")
        XCTAssertTrue(reply.contains("succeeded"))
    }

    func testCancelledTaskCannotMarkNewRunComplete() async throws {
        let demo = ConversationFixture()
        _ = await demo.start(duration: .milliseconds(30))
        await demo.cancel()
        _ = await demo.start(duration: .seconds(2))
        try await Task.sleep(for: .milliseconds(100))
        let state = await demo.status()
        XCTAssertEqual(state, .running)
        await demo.cancel()
    }
}
