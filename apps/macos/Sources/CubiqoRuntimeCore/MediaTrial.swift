/// Classification of a bounded diagnostic at shutdown. No pixels, audio or IDs.
public enum MediaTrial: String, Sendable {
    case idle, running, passed, blocked, interrupted, noData, failed, timeout

    public static func result(authorized: Bool, started: Bool, samples: Int,
                              stopped: Bool, finished: Bool, error: Bool = false) -> Self {
        if stopped { return .interrupted }
        if error { return .failed }
        if !authorized { return started ? .interrupted : .blocked }
        if !started { return .failed }
        if !finished { return .interrupted }
        return samples > 0 ? .passed : .noData
    }
}

public struct LiveConnection: Equatable, Sendable {
    public enum State: String, Sendable { case idle, connecting, active, stopped, failed }
    public let state: State
    public let canShare: Bool

    public init(reported: String?, hasVideo: Bool) {
        state = reported.flatMap(State.init(rawValue:)) ?? .failed
        canShare = state == .active && hasVideo
    }
}
