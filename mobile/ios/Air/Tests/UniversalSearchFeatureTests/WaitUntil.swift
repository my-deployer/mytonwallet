import Testing

/// Counts the timeout in samples rather than wall time, as on a loaded machine the search's tasks and this wait share a
/// starved pool. Ten times the timeout in wall time still ends a wait whose samples keep stalling.
@MainActor
func waitUntil(
    timeout: Duration = .seconds(3),
    sourceLocation: SourceLocation = #_sourceLocation,
    _ condition: () async -> Bool
) async throws {
    let sampleInterval = Duration.milliseconds(10)
    var remainingSamples = Int((timeout / sampleInterval).rounded(.up))
    let deadline = ContinuousClock.now + timeout * 10
    while !(await condition()), remainingSamples > 0, ContinuousClock.now < deadline {
        remainingSamples -= 1
        try await Task.sleep(for: sampleInterval)
    }
    #expect(await condition(), "Timed out waiting for the condition", sourceLocation: sourceLocation)
}
