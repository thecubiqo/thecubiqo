import XCTest
import CubiqoRuntimeCore

final class MediaTrialTests: XCTestCase {
    func testMediaEvidence() {
        XCTAssertEqual(MediaTrial.result(authorized: false, started: false, samples: 0, stopped: false, finished: false), .blocked)
        XCTAssertEqual(MediaTrial.result(authorized: false, started: true, samples: 1, stopped: false, finished: true), .interrupted)
        XCTAssertEqual(MediaTrial.result(authorized: true, started: true, samples: 0, stopped: false, finished: true), .noData)
        XCTAssertEqual(MediaTrial.result(authorized: true, started: true, samples: 1, stopped: true, finished: true), .interrupted)
        XCTAssertEqual(MediaTrial.result(authorized: true, started: true, samples: 1, stopped: false, finished: true, error: true), .failed)
        XCTAssertEqual(MediaTrial.result(authorized: true, started: true, samples: 1, stopped: false, finished: true), .passed)
    }
    func testSharingRequiresBothSessionAndNegotiatedVideo() {
        for value in ["idle","connecting","stopped","failed","","unknown"] {
            XCTAssertFalse(LiveConnection(reported: value, hasVideo: true).canShare)
        }
        XCTAssertFalse(LiveConnection(reported: nil, hasVideo: true).canShare)
        XCTAssertFalse(LiveConnection(reported: "active", hasVideo: false).canShare)
        XCTAssertTrue(LiveConnection(reported: "active", hasVideo: true).canShare)
    }
}
