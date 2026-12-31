import Foundation
import WalletContext

/// The kind of a swap made as hops through native coins, which the app itself starts
public let SWAP_ROUTE_OPERATION_KIND = "swapRoute"

/// The kind of a Futures order paid by a token that first swaps to the native coin of its chain
public let FUTURES_ROUTE_ORDER_OPERATION_KIND = "futuresRouteOrder"

/// A multi-step operation the SDK records, so the app can show it after a restart and resume it from the step that stopped
public struct ApiOperation: Decodable, Sendable, Identifiable, Equatable {
    public enum State: String, Decodable, Sendable {
        case running
        /// Waiting for something outside the app, such as a deposit to arrive
        case waiting
        /// The next step signs, so resuming needs a fresh authorization
        case needsAuthorization
        /// Stopped; `error` says why
        case needsAttention
        case completed
        /// Stopped before anything was spent
        case failed
        case cancelled
        case unknown

        public init(from decoder: Decoder) throws {
            self = State(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
        }
    }

    public struct Step: Decodable, Sendable, Equatable {
        public var id: String
        /// `pending`, `running`, `done` or `failed`
        public var state: String
    }

    public struct Failure: Decodable, Sendable, Equatable {
        public var code: String
        public var message: String
    }

    public struct Wake: Decodable, Sendable, Equatable {
        public var step: String
    }

    /// A Futures order or withdrawal that moves funds between the wallet and the Futures balance
    public struct PerpsOrder: Codable, Sendable, Equatable {
        public struct Deposit: Codable, Sendable, Equatable {
            /// The wallet's ID of the token that left the wallet
            public var tokenId: String
            public var symbol: String
            /// In units of the token
            public var amount: String
            public var txHash: String?
        }

        public struct Result: Codable, Sendable, Equatable {
            public var orderId: Int?
            public var filledSize: String?
            public var averagePrice: String?
            /// Filled less than it asked for, so only its trade tells what it did
            public var isPartialFill: Bool?
        }

        /// The Futures route order that paid this one, which shows in its place
        public struct Route: Codable, Sendable, Equatable {
            public var operationId: String
        }

        public var kind: String
        public var isMarginChange: Bool { kind == "marginTopUp" || kind == "marginRemoval" }
        public var assetId: String
        /// `long` or `short`
        public var side: String?
        public var leverage: Int?
        /// The backend activity that places a deposit-funded order once the deposit is credited, which its trade carries
        public var activityId: String?
        /// USDC the order puts in the position, or that the review expects to reach the wallet
        public var amount: String
        public var spendBudget: String?
        public var deposit: Deposit?
        /// USDC sent to the wallet
        public var withdrawalAmount: String?
        /// The margin in USDC a `reduce` frees, with its share of the profit or loss, before the fees
        public var withdrawalRequestedAmount: String?
        /// The collateral in USDC a `reduce` asked to take out of the position. Orders of older versions lack it.
        public var reducedCollateral: String?
        public var result: Result?
        public var route: Route?
    }

    /// A swap no provider quotes as a pair, made as hops through native coins, one step per hop. The funds of one that
    /// stopped are where the last hop that delivered left them, or in `from` when none did.
    public struct RoutedSwap: Codable, Sendable, Equatable {
        public struct Token: Codable, Sendable, Equatable {
            /// The wallet's ID of the token
            public var tokenId: String
            /// Empty for a token the app does not know
            public var symbol: String
        }

        public struct Hop: Codable, Sendable, Equatable {
            public var from: Token
            public var to: Token
            /// What the hop swaps, once the hop before it delivered
            public var fromAmount: String?
            /// What the hop delivered
            public var toAmount: String?
            /// `dex` or `cex`, the venue the hop was built for
            public var route: String?
            public var label: String?

            public var routeKind: SwapRouteKind? {
                switch route {
                case "dex": .dex
                case "cex": .cex
                default: nil
                }
            }
        }

        public var from: Token
        public var to: Token
        public var fromAmount: String
        /// The quoted output
        public var toAmount: String
        /// The least the route may deliver
        public var toMinAmount: String
        /// What reached the wallet once it completed
        public var receivedAmount: String?
        /// The operation's `hops`, which come beside its `route`
        public var hops: [Hop] = []

        private enum CodingKeys: String, CodingKey {
            case from, to, fromAmount, toAmount, toMinAmount, receivedAmount
        }
    }

    /// A Futures order paid by a token that first swaps to the native coin of its chain: one operation from the swap to
    /// the position. The funds of one that stopped are in `from` when nothing moved, in `to` when the order was not sent,
    /// and in the Futures balance when the deposit arrived.
    public struct FuturesRouteOrder: Sendable, Equatable {
        public struct Order: Codable, Sendable, Equatable {
            /// `open` or `increase`
            public var kind: String
            public var assetId: String
            /// `long` or `short`
            public var side: String?
            public var leverage: Int?
            /// What the order spends of the native coin, once the swap delivered
            public var fromAmount: String?
            /// USDC the order puts in the position, once its deposit is quoted
            public var amount: String?
            public var result: PerpsOrder.Result?

            /// What a completed order put in. One filled in part put in less than `amount`, and only its trade tells how much
            public var filledAmount: String? { result?.isPartialFill == true ? nil : amount }
        }

        public var from: RoutedSwap.Token
        public var to: RoutedSwap.Token
        public var fromAmount: String
        /// The quoted delivery of the swap
        public var toAmount: String?
        /// What the swap delivered
        public var receivedAmount: String?
        public var order: Order

        /// The order as one paid by a wallet token reads
        public var perpsOrder: PerpsOrder {
            PerpsOrder(kind: order.kind, assetId: order.assetId, side: order.side, leverage: order.leverage, amount: order.amount ?? "0")
        }

        fileprivate struct Route: Decodable {
            var from: RoutedSwap.Token
            var to: RoutedSwap.Token
            var fromAmount: String
            var toAmount: String?
            var receivedAmount: String?
        }

        fileprivate init(route: Route, order: Order) {
            from = route.from
            to = route.to
            fromAmount = route.fromAmount
            toAmount = route.toAmount
            receivedAmount = route.receivedAmount
            self.order = order
        }
    }

    public var id: String
    public var kind: String
    public var accountId: String
    public var state: State
    public var steps: [Step]
    public var createdAt: Int64
    public var updatedAt: Int64
    public var error: Failure?
    /// Shown as stopped by a warning while the backend still follows it, so how it ends is not known yet
    public var isOutcomePending = false
    public var order: PerpsOrder?
    /// Set for a `swapRoute` operation
    public var routedSwap: RoutedSwap?
    /// Set for a `futuresRouteOrder` operation, whose `order` stays nil
    public var futuresRouteOrder: FuturesRouteOrder?
    /// Of an operation the backend follows, the step that signs after a wait. When it stalls, the backend pushes to the
    /// app that started the operation: first to wake it, then to ask the user to finish the operation.
    public var wake: Wake?
    /// The fields add-ons declared in `addonFieldDecoders`, decoded once into their own types
    public var addonFields: [String: AddonField] = [:]

    public static let addonFieldDecoders = AddonHooks<AddonFieldDecoder>()

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case id, kind, accountId, state, steps, createdAt, updatedAt, error, isOutcomePending, order, wake, route, hops
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        kind = try container.decode(String.self, forKey: .kind)
        accountId = try container.decode(String.self, forKey: .accountId)
        state = try container.decode(State.self, forKey: .state)
        steps = try container.decode([Step].self, forKey: .steps)
        createdAt = try container.decode(Int64.self, forKey: .createdAt)
        updatedAt = try container.decode(Int64.self, forKey: .updatedAt)
        error = try container.decodeIfPresent(Failure.self, forKey: .error)
        isOutcomePending = try container.decodeIfPresent(Bool.self, forKey: .isOutcomePending) ?? false
        wake = try container.decodeIfPresent(Wake.self, forKey: .wake)
        // Other kinds may use these keys for something else
        if kind == SWAP_ROUTE_OPERATION_KIND, var routedSwap = try container.decodeIfPresent(RoutedSwap.self, forKey: .route) {
            routedSwap.hops = try container.decodeIfPresent([RoutedSwap.Hop].self, forKey: .hops) ?? []
            self.routedSwap = routedSwap
        }
        if kind == FUTURES_ROUTE_ORDER_OPERATION_KIND {
            futuresRouteOrder = try FuturesRouteOrder(
                route: container.decode(FuturesRouteOrder.Route.self, forKey: .route),
                order: container.decode(FuturesRouteOrder.Order.self, forKey: .order)
            )
        } else {
            order = try container.decodeIfPresent(PerpsOrder.self, forKey: .order)
        }
        let others = try decoder.container(keyedBy: AnyCodingKey.self)
        for field in Self.addonFieldDecoders.all {
            if let value = try field.decode(others) { addonFields[field.key] = value }
        }
    }

    public func addonField<T>(_ key: String, as type: T.Type) -> T? {
        addonFields[key]?.value as? T
    }

    public struct AddonField: Sendable, Equatable {
        public let value: any Sendable
        public let encode: @Sendable (Encoder) throws -> Void
        private let isEqual: @Sendable (any Sendable) -> Bool

        init<T: Codable & Sendable & Equatable>(_ value: T) {
            self.value = value
            self.encode = { try value.encode(to: $0) }
            self.isEqual = { ($0 as? T) == value }
        }

        public static func == (lhs: Self, rhs: Self) -> Bool {
            lhs.isEqual(rhs.value)
        }
    }

    public struct AddonFieldDecoder: Sendable {
        public let key: String
        fileprivate let decode: @Sendable (KeyedDecodingContainer<AnyCodingKey>) throws -> AddonField?

        public init<T: Codable & Sendable & Equatable>(_ key: String, as type: T.Type) {
            self.key = key
            self.decode = { try $0.decodeIfPresent(T.self, forKey: AnyCodingKey(stringValue: key)).map(AddonField.init) }
        }
    }

    fileprivate struct AnyCodingKey: CodingKey {
        var stringValue: String
        var intValue: Int? { nil }
        init(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }

    public var isFinished: Bool { state == .completed || state == .failed || state == .cancelled }

    /// Stopped short of its end; one that only looks stopped while its outcome is pending goes on
    public var isStopped: Bool { !isOutcomePending && (state == .needsAttention || state == .failed) }

    /// The app continues it on its own until a step needs to sign
    public var canContinueUnattended: Bool { state == .running || state == .waiting }

    /// The Futures market of an order, whichever way it is paid
    public var perpsAssetId: String? { order?.assetId ?? futuresRouteOrder?.order.assetId }

    public func stepState(_ id: String) -> String? {
        steps.first { $0.id == id }?.state
    }

    /// How a close or a reduce stopped at sending its proceeds to the wallet, once its trade went through. Nil for any
    /// other operation, and while the backend still decides how it ends.
    public var perpsWithdrawalStop: PerpsWithdrawalStop? {
        guard let order, order.kind == "close" || order.kind == "reduce", isStopped || state == .cancelled,
              stepState("trade") == "done" else { return nil }
        return error?.code == "withdrawal_uncertain" ? .uncertain : .failed
    }

    /// The step its `wake` names is still ahead, so a push asking the user to finish the operation still applies: it
    /// waits for an authorization, or goes on before that step is done
    public var needsWakeAction: Bool {
        guard let step = wake?.step else { return false }
        return state == .needsAuthorization || (canContinueUnattended && stepState(step) != "done")
    }

    /// How the operation ended or stopped; nil while it goes on, waits for the user, or the backend still decides how it
    /// ends
    public var outcome: OperationOutcome? {
        switch state {
        case .completed: .completed
        case .needsAttention: isOutcomePending ? nil : .stopped
        case .failed: .stopped
        case .cancelled: .cancelled
        case .running, .waiting, .needsAuthorization, .unknown: nil
        }
    }

    /// Whether a push asking to finish an operation that changed from `previous` to `current` no longer applies: the
    /// user took it on by leaving `needsAuthorization`, or the app learned it ended or no longer needs the user. Nil
    /// stands for an operation the app did not know, or no longer keeps.
    public static func isWakeActionResolved(previous: ApiOperation?, current: ApiOperation?) -> Bool {
        guard let current else { return previous?.needsWakeAction == true }
        guard current.wake != nil else { return false }
        if previous?.state == .needsAuthorization, current.state != .needsAuthorization { return true }
        return !current.needsWakeAction && previous?.needsWakeAction != false
    }

    /// The transfer from the wallet that pays an operation an add-on started
    public var addonDeposit: (any ApiOperationAddonDeposit)? {
        addonFields.values.lazy.compactMap { $0.value as? any ApiOperationAddonDeposit }.first
    }

    /// The hash of the transfer that left the wallet for the operation, which the transfer's activity carries
    public var depositHash: String? {
        if let activityId = addonDeposit?.activityId { return getParsedTxId(id: activityId).hash }
        return order?.deposit?.txHash
    }
}

/// How a Futures close or reduce whose trade went through stopped at sending its proceeds to the wallet
public enum PerpsWithdrawalStop: Sendable, Equatable {
    case failed
    /// The withdrawal may have gone through, so the wallet's activity tells
    case uncertain
}

/// An add-on's operation field that names the transfer from the wallet its operation starts with
public protocol ApiOperationAddonDeposit {
    /// The wallet's ID of the token that leaves the wallet
    var tokenId: String { get }
    var activityId: String? { get }
}

extension ApiUpdate {
    public struct UpdateOperations: Decodable, Sendable {
        public let accountId: String
        public let operations: [ApiOperation]
    }
}

extension Api {
    public static func operationsGetAll(accountId: String) async throws -> [ApiOperation] {
        try await bridge.callApi("operationsGetAll", accountId, decoding: [ApiOperation].self)
    }

    /// Returns at once; progress arrives through `updateOperations`
    public static func operationsResume(id: String, enclaveToken: EnclaveToken?) async throws -> ApiOperation {
        try await bridge.callApi("operationsResume", id, enclaveToken, decoding: ApiOperation.self)
    }

    public static func operationsDismiss(id: String) async throws {
        try await bridge.callApiVoid("operationsDismiss", id)
    }

    /// The device's push token, where the backend wakes the app for the operations that start from now on. The SDK holds
    /// it in memory only, so every SDK start needs it again.
    public static func setOperationWakeTarget(token: String) async throws {
        try await bridge.callApiVoid("setOperationWakeTarget", ApiOperationWakeTarget(token: token, platform: .ios))
    }

    /// Handles the push that woke the app for an operation: the SDK takes its ready step if it holds what that takes, and
    /// tells the backend whether it does. No step starts past `deadline`, when the wake's window ends.
    public static func operationsWake(id: String, deadline: Date) async throws -> ApiOperationWakeResult {
        let deadlineAt = Int((deadline.timeIntervalSince1970 * 1000).rounded())
        return try await bridge.callApi("operationsWake", id, deadlineAt, decoding: ApiOperationWakeResult.self)
    }

    /// Tells the backend what became of the push that should have woken the app for an operation, so the backend asks the
    /// user at once. The SDK never rejects it, though the bridge may.
    public static func operationsWakeReport(id: String, event: ApiOperationWakeReportEvent) async throws {
        try await bridge.callApiVoid("operationsWakeReport", id, event)
    }
}

struct ApiOperationWakeTarget: Encodable, Sendable {
    let token: String
    let platform: NativePlatform
}

public enum ApiOperationWakeReportEvent: String, Encodable, Sendable {
    /// The app skipped the wake, as when it is locked or has to lock
    case unable
}

/// What `operationsWake` found once the operation a push woke took the step it can
public struct ApiOperationWakeResult: Decodable, Sendable {
    /// A step of the operation is being taken
    public let isRunning: Bool
    /// The SDK holds the authorization the operation's signing step needs
    public let hasAuthorization: Bool
}
