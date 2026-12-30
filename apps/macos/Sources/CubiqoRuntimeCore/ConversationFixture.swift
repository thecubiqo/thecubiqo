import Foundation

public enum DemoTaskState: String, Codable, Sendable { case idle, running, succeeded, cancelled }

/// Deterministic simulator only. No model, network or inference is invoked.
/// Task state is independent of the text conversation lane.
public actor ConversationFixture {
    private var taskState: DemoTaskState = .idle
    private var generation: UInt64 = 0
    private var task: Task<Void, Never>?
    public init() {}

    public func start(duration: Duration = .seconds(5)) -> DemoTaskState {
        guard taskState != .running else { return taskState }
        generation &+= 1
        let run = generation
        taskState = .running
        task = Task { [weak self] in
            do { try await Task.sleep(for: duration) } catch { return }
            await self?.finish(run)
        }
        return taskState
    }

    private func finish(_ run: UInt64) {
        guard generation == run, taskState == .running else { return }
        taskState = .succeeded
        task = nil
    }

    public func status() -> DemoTaskState { taskState }

    public func respond(to input: String) -> String {
        // Free text is never interpreted as an executable command.
        if input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return "Fixture: enter a question to test the conversation lane."
        }
        return "Fixture response (not AI): task is \(taskState.rawValue)."
    }

    public func cancel() {
        generation &+= 1
        task?.cancel()
        task = nil
        if taskState == .running { taskState = .cancelled }
    }
}
