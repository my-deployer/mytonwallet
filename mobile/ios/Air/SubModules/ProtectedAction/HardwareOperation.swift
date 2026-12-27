import WalletCore

@MainActor
public struct HardwareOperationContext {
    private let progressHandler: @MainActor (_ completedUnitCount: Int, _ totalUnitCount: Int) -> Void

    public init(
        progressHandler: @escaping @MainActor (_ completedUnitCount: Int, _ totalUnitCount: Int) -> Void
    ) {
        self.progressHandler = progressHandler
    }

    public func updateProgress(completedUnitCount: Int, totalUnitCount: Int) {
        progressHandler(completedUnitCount, totalUnitCount)
    }
}

@MainActor
public struct HardwareOperation<Payload: Sendable> {
    /// The chain whose Ledger app signs the operation, which the device must have open
    public let chain: ApiChain
    private let performOperation: @MainActor (
        HardwareOperationContext
    ) async -> ActionSubmissionResult<Payload>

    public static func single(
        chain: ApiChain,
        _ submit: @escaping @MainActor () async throws -> ActionSubmissionReceipt<Payload>
    ) -> Self {
        Self(chain: chain) { _ in
            do {
                return .committed(try await submit())
            } catch {
                return actionSubmissionFailure(for: error)
            }
        }
    }

    public static func custom(
        chain: ApiChain,
        _ perform: @escaping @MainActor (
            HardwareOperationContext
        ) async -> ActionSubmissionResult<Payload>
    ) -> Self {
        Self(chain: chain, perform: perform)
    }

    private init(
        chain: ApiChain,
        perform: @escaping @MainActor (
            HardwareOperationContext
        ) async -> ActionSubmissionResult<Payload>
    ) {
        self.chain = chain
        self.performOperation = perform
    }

    public func perform(
        context: HardwareOperationContext
    ) async -> ActionSubmissionResult<Payload> {
        await performOperation(context)
    }
}
