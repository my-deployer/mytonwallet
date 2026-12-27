import Foundation

/// A request for a query that has its own placeholder and deadline
public enum SearchLookup: Hashable, Sendable {
    case wallet
    case token
    case matches(SearchSectionID)
}

public enum SearchLookupState: Hashable, Sendable {
    case loading
    /// The check gave no answer and can be repeated
    case failed
}

/// Everything a query source has found so far and the state of its requests. A lookup without a state is finished.
public struct UniversalSearchQueryUpdate: Sendable {
    public let snapshot: UniversalSearchSourceSnapshot
    public let lookups: [SearchLookup: SearchLookupState]
    /// Repeats a failed lookup alone, whose updates follow in the same stream
    public let retry: @Sendable (SearchLookup) -> Void

    public init(
        snapshot: UniversalSearchSourceSnapshot,
        lookups: [SearchLookup: SearchLookupState] = [:],
        retry: @escaping @Sendable (SearchLookup) -> Void = { _ in }
    ) {
        self.snapshot = snapshot
        self.lookups = lookups
        self.retry = retry
    }
}

/// Finds documents for one query, usually with requests, that augment the persistent local corpus.
///
/// The source emits its complete state each time it changes. Consumers replace the preceding snapshot from the same
/// source, cancel the stream when the query changes, and remove its contribution before starting a different query.
public protocol UniversalSearchQuerySource: Sendable {
    var sourceID: SearchSourceID { get }

    /// The requests the query needs, known before any of them starts, or nil when the source has nothing to look for
    @MainActor func lookups(for query: UniversalSearchQuery, context: UniversalSearchContext) -> Set<SearchLookup>?

    func updates(
        for query: UniversalSearchQuery,
        context: UniversalSearchContext
    ) -> AsyncStream<UniversalSearchQueryUpdate>
}

public enum SearchDeadline {
    public static let `default`: Duration = .seconds(5)

    private struct ExceededError: Error {}

    /// Returns by the deadline even when the operation ignores cancellation, as SDK calls do
    public static func run<T: Sendable>(
        _ duration: Duration = `default`,
        operation: @escaping @Sendable () async throws -> T
    ) async throws -> T {
        let (results, continuation) = AsyncThrowingStream<T, any Error>.makeStream()
        let work = Task {
            do {
                continuation.yield(try await operation())
                continuation.finish()
            } catch {
                continuation.finish(throwing: error)
            }
        }
        let timer = Task {
            try await Task.sleep(for: duration)
            continuation.finish(throwing: ExceededError())
        }
        defer {
            work.cancel()
            timer.cancel()
        }

        for try await result in results { return result }

        throw CancellationError()
    }
}
