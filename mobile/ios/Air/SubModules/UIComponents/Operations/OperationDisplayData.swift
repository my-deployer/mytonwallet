import Foundation
import Perception
import WalletContext
import WalletCore

private let PERPS_ORDER_KIND = "perpsOrder"
private let PERPS_WITHDRAW_KIND = "withdraw"

/// How a long operation reads on its toast and its card, whatever its kind
public struct OperationDisplayData: Equatable, Identifiable {
    public enum Phase: Equatable {
        case inProgress
        /// Waits for the user, who continues it with the action
        case needsAction
        case completed
        /// Stopped; the status says where the funds it moved are
        case failed
    }

    /// A step of the operation's plan, which its banner shows as a dot on a rail and its screen as a row of a list
    public struct Step: Equatable, Identifiable {
        public enum State: Equatable {
            case pending
            /// The step the operation is at while it runs or waits for something outside the app
            case active
            /// The step that waits for the user
            case needsAction
            case done
            /// The step where the operation stopped
            case failed
            /// The step where the operation stopped without knowing whether what it did went through
            case unknown
        }

        public var id: String
        /// The kind's name of the step; empty when the kind names none
        public var title: String
        /// What the kind tells of the step under its name on the operation's screen, such as what it swaps and where
        public var detail: String?
        public var state: State

        public init(id: String, title: String, detail: String? = nil, state: State) {
            self.id = id
            self.title = title
            self.detail = detail
            self.state = state
        }
    }

    public var id: String
    public var phase: Phase
    public var title: String
    /// What the operation is about, such as the market a buy is in
    public var subtitle: String
    /// What is happening now, or how it ended
    public var status: String
    /// The share of its steps done, from 0 to 1
    public var progress: Double
    public var image: URL?
    /// The card's button, which `AppActions.continueOperation` performs
    public var actionTitle: String?
    /// Whether the operation stopped where what it did may have gone through. Its banner then reads as while it ran, tells
    /// where to look, and offers no Retry, as a retry could repeat what already went through, and no surface offers Hide,
    /// as the backend may still follow it.
    public var isOutcomeUnknown: Bool
    /// A Futures close filled in part, which left the rest of the position open. Its banner stays until the user closes
    /// it, and its button, `actionTitle`, closes the rest as `AppActions.retryOperation`.
    public var leavesPositionOpen: Bool
    /// The operation's plan, in order
    public var steps: [Step]

    /// The phase its status glyph and color show: one whose outcome is unknown neither runs nor failed, and the rest of a
    /// position left open waits for a look, so they show as waiting for the user
    public var shownPhase: Phase { isOutcomeUnknown || leavesPositionOpen ? .needsAction : phase }

    /// Whether its banner stays until the user closes it: one that stopped, or a close that left the rest open
    public var isClosable: Bool { phase == .failed || leavesPositionOpen }

    public init(id: String, phase: Phase, title: String, subtitle: String, status: String, progress: Double, image: URL? = nil,
                actionTitle: String? = nil, isOutcomeUnknown: Bool = false, leavesPositionOpen: Bool = false,
                steps: [Step] = []) {
        self.id = id
        self.phase = phase
        self.title = title
        self.subtitle = subtitle
        self.status = status
        self.progress = progress
        self.image = image
        self.actionTitle = actionTitle
        self.isOutcomeUnknown = isOutcomeUnknown
        self.leavesPositionOpen = leavesPositionOpen
        self.steps = steps
    }
}

/// A screen that shows one operation to its end, so no toast tells that end while it is on top
@MainActor public protocol OperationFollowingScreen: AnyObject {
    var followedOperationId: String? { get }
}

@MainActor public enum OperationDisplayAdapter {
    public struct AddonKind: Sendable {
        public let kind: String
        /// The name of a step of the kind's plan, by the step's ID; nil for a step it names none
        public let makeStepTitle: @MainActor @Sendable (String) -> String?
        /// Nil while the add-on is off. The adapter adds the steps.
        public let make: @MainActor @Sendable (ApiOperation) -> OperationDisplayData?

        public init(kind: String, makeStepTitle: @escaping @MainActor @Sendable (String) -> String? = { _ in nil },
                    make: @escaping @MainActor @Sendable (ApiOperation) -> OperationDisplayData?) {
            self.kind = kind
            self.makeStepTitle = makeStepTitle
            self.make = make
        }
    }

    public static let addonKinds = AddonHooks<AddonKind>()

    /// Nil for a kind this version can't show, or one of a feature the backend config leaves out. With
    /// `hidesAmounts`, a Futures order and a swap route show their amounts as `***`, as a lock screen does while sensitive
    /// data is hidden.
    public static func make(_ operation: ApiOperation, hidesAmounts: Bool = false) -> OperationDisplayData? {
        let addonKind = addonKinds.all.first { $0.kind == operation.kind }
        var data: OperationDisplayData? = switch operation.kind {
        case PERPS_ORDER_KIND:
            // An order paid by a Futures route order shows as that operation
            ConfigStore.shared.config?.isFuturesEnabled == true && operation.order?.route == nil
                ? makePerpsOrder(operation, hidesAmounts: hidesAmounts) : nil
        case FUTURES_ROUTE_ORDER_OPERATION_KIND:
            ConfigStore.shared.config?.isFuturesEnabled == true ? makeFuturesRouteOrder(operation, hidesAmounts: hidesAmounts) : nil
        case SWAP_ROUTE_OPERATION_KIND:
            makeSwapRoute(operation, hidesAmounts: hidesAmounts)
        default:
            addonKind?.make(operation)
        }
        if let routedSwap = operation.routedSwap {
            data?.steps = makeSteps(operation, makeTitle: { makeSwapRouteStepTitle(routedSwap, stepId: $0, of: operation) },
                                    makeDetail: { makeSwapRouteStepDetail(routedSwap, stepId: $0, of: operation, hidesAmounts: hidesAmounts) })
        } else if operation.futuresRouteOrder == nil {
            // Futures orders name none of their steps
            data?.steps = makeSteps(operation) { addonKind?.makeStepTitle($0) }
        }
        // No surface offers Retry or Hide for what may have gone through, as the backend may still follow it
        if isOutcomeUnknown(operation) { data?.actionTitle = nil }
        return data
    }

    /// Whether the operation is a Futures order or withdrawal, which the Futures screens show too
    public nonisolated static func isPerpsOrder(_ operation: ApiOperation) -> Bool {
        operation.kind == PERPS_ORDER_KIND
    }

    /// A Futures close that completed filled in part, which traded as a reduce and left the rest of the position open
    public nonisolated static func isPartialClose(_ operation: ApiOperation) -> Bool {
        isPerpsOrder(operation) && operation.state == .completed && operation.order?.kind == "close"
            && operation.order?.result?.isPartialFill == true
    }

    /// The two lines of the toast that tells how a Futures order or withdrawal ended, as the toast after a confirmation
    /// has them: what happened, and what it was about, as "Position Opened" over "BTC 2x Long · $10". A close tells the
    /// profit or loss of its trade, or until the history has the trade the one its review expected, and a withdrawal its
    /// USDC. Nil for one that hasn't ended.
    public static func makePerpsResultLines(_ operation: ApiOperation, hidesAmounts: Bool,
                                            perps: PerpsStore = .shared) -> (message: String, detail: String)? {
        guard let order = operation.order, !order.isMarginChange else { return nil }
        let phase = makePhase(operation.state)
        guard phase == .completed || phase == .failed else { return nil }
        let asset = perps.asset(id: order.assetId)
        let label = positionLabel(order, symbol: asset?.symbol)
        if order.kind == PERPS_WITHDRAW_KIND || (phase == .failed && operation.stepState("trade") == "done") {
            let sent = order.withdrawalAmount ?? (order.kind == PERPS_WITHDRAW_KIND ? order.amount : nil)
            let amount = hidesAmounts ? hiddenAmount : sent.map { PerpsFormatting.payment($0, symbol: "USDC") }
            if phase == .completed {
                return (lang("PerpsWithdrawalCompleted"), amount ?? lang("Futures Withdrawal"))
            }
            // A failed withdrawal names no hidden amount, as on Android and Classic
            let title = (hidesAmounts ? nil : amount).map { L10n.operationWithdrawalFailedTitle(amount: $0) }
                ?? lang("PerpsWithdrawalFailedTitle")
            return (title, order.kind == PERPS_WITHDRAW_KIND ? lang("Futures Withdrawal") : label)
        }
        // A close filled in part says so, as its banner does, as on Android and Classic
        let titles: (done: String, failed: String) = switch tradedKind(order) {
        case "open": ("Position Opened", "Position Didn't Open")
        case "close": ("Position Closed", "Position Didn't Close")
        case "reduce" where isPartialClose(operation): ("Position Partially Closed", "Position Didn't Reduce")
        case "reduce": ("Position Reduced", "Position Didn't Reduce")
        default: ("Position Increased", "Position Didn't Increase")
        }
        guard phase == .completed else { return (lang(titles.failed), label) }
        let quote = perps.operations[operation.id]?.reviewedQuote
        let isClose = order.kind == "close"
        let isPartialFill = order.result?.isPartialFill == true
        let value: String? = if isClose {
            // Its trade, found as Activity finds it, tells what it realized after fees. The review expected the whole
            // close, so a close filled in part shows no estimate.
            perps.fill(accountId: operation.accountId, activityId: order.activityId, orderId: order.result?.orderId.map(Int64.init),
                       assetId: order.assetId)?.realizedPnl
                ?? (isPartialFill ? nil : quote?.profitLoss)
        } else if isPartialFill {
            // The review expected the whole order
            nil
        } else {
            // What it put in, as Activity names it Invested and as its banner tells it while it runs
            quote?.expectedInvested ?? quote?.estimatedCollateral ?? quote?.collateral ?? order.amount
        }
        let amount: String? = if hidesAmounts {
            hiddenAmount
        } else if let value {
            (isClose && (Double(value) ?? 0) > 0 ? "+" : "") + PerpsFormatting.positionMoney(value)
        } else {
            nil
        }
        return (lang(titles.done), amount.map { "\(label) · \($0.leftToRightIsolated)" } ?? label)
    }

    /// What the order did to its position: a close filled in part left the position open, as a reduce does, as Activity
    /// reads it
    private static func tradedKind(_ order: ApiOperation.PerpsOrder) -> String {
        order.kind == "close" && order.result?.isPartialFill == true ? "reduce" : order.kind
    }

    /// The market, the leverage and the side of an order, as in "BTC 2x Long"
    static func positionLabel(_ order: ApiOperation.PerpsOrder, symbol: String?) -> String {
        // An isolated ticker leaves the direction of the line to the translated words after it
        let ticker = (symbol ?? order.assetId.components(separatedBy: ":").last ?? order.assetId).leftToRightIsolated
        guard let side = order.side else { return ticker }
        let direction = lang(side == "short" ? "Short" : "Long")
        guard let leverage = order.leverage, leverage > 0 else { return ticker + " " + direction }
        return ticker + " " + L10n.perpsLeverageDirection(leverage: leverage.formatted(.number.locale(.forNumberFormatters)),
                                                           direction: direction)
    }

    /// Whether the operation takes the token from the wallet or pays it in, as a Futures withdrawal or the exit of a
    /// position pays USDC, so the token's page shows it too
    public static func movesToken(_ operation: ApiOperation, tokenId: String) -> Bool {
        if let routedSwap = operation.routedSwap {
            return routedSwap.from.tokenId == tokenId || routedSwap.to.tokenId == tokenId
        }
        if let routeOrder = operation.futuresRouteOrder {
            return routeOrder.from.tokenId == tokenId || routeOrder.to.tokenId == tokenId
        }
        guard let order = operation.order else { return operation.addonDeposit?.tokenId == tokenId }
        if order.isMarginChange { return false }
        return order.deposit.map { $0.tokenId == tokenId } ?? (tokenId == PerpsFormatting.usdc.tokenId)
    }

    static func makePhase(_ state: ApiOperation.State) -> OperationDisplayData.Phase {
        switch state {
        case .running, .waiting, .unknown: .inProgress
        case .needsAuthorization: .needsAction
        case .completed: .completed
        case .needsAttention, .failed, .cancelled: .failed
        }
    }

    /// Whether an operation stopped without knowing its result, as when its funds may have moved and its status tells
    /// where to check, or while the backend still follows it
    public nonisolated static func isOutcomeUnknown(_ operation: ApiOperation) -> Bool {
        operation.isOutcomePending || operation.error?.code.hasSuffix("_uncertain") == true
    }

    /// A running step counts as half done, so the progress moves when a step starts
    static func makeProgress(_ operation: ApiOperation) -> Double {
        guard operation.state != .completed, !operation.steps.isEmpty else { return 1 }
        let done = operation.steps.reduce(0.0) { sum, step in
            sum + (step.state == "done" ? 1 : step.state == "running" ? 0.5 : 0)
        }
        return done / Double(operation.steps.count)
    }

    /// The steps before the first one not done are done and those after it are to come; that step shows where the
    /// operation stands. A completed operation has every step done.
    static func makeSteps(_ operation: ApiOperation, makeTitle: (String) -> String?,
                          makeDetail: (String) -> String? = { _ in nil }) -> [OperationDisplayData.Step] {
        let stopIndex = operation.state == .completed ? nil : operation.steps.firstIndex { $0.state != "done" }
        let stopState: OperationDisplayData.Step.State = switch operation.state {
        case .needsAuthorization: .needsAction
        case .needsAttention, .failed, .cancelled: isOutcomeUnknown(operation) ? .unknown : .failed
        case .running, .waiting, .completed, .unknown: .active
        }
        return operation.steps.enumerated().map { index, step in
            let state: OperationDisplayData.Step.State
            if let stopIndex, index >= stopIndex {
                state = index == stopIndex ? stopState : .pending
            } else {
                state = .done
            }
            return OperationDisplayData.Step(id: step.id, title: makeTitle(step.id) ?? "", detail: makeDetail(step.id), state: state)
        }
    }
}

extension OperationDisplayAdapter {
    private static func makePerpsOrder(_ operation: ApiOperation, hidesAmounts: Bool) -> OperationDisplayData? {
        guard let order = operation.order else { return nil }
        let phase = makePhase(operation.state)
        let asset = PerpsStore.shared.asset(id: order.assetId)
        let actionTitle: String? = switch phase {
        case .needsAction: lang("$perps_operation_finish")
        case .failed: lang("Hide")
        case .inProgress, .completed: nil
        }
        let subtitle = order.deposit.map { formatQuantity($0.amount, symbol: $0.symbol, hidesAmounts: hidesAmounts) }
            ?? lang(order.kind == "marginRemoval" ? "PerpsBalance" : order.kind == "marginTopUp" ? "PerpsFromBalance" : "PerpsWithdrawalToWallet")
        let image = order.kind == PERPS_WITHDRAW_KIND ? PerpsFormatting.usdc.image : asset?.image
        // The USDC the order sends or returns, in USDC to the cent of the venue, as Android's and Classic's banners show it
        let money: (String?) -> String = { amount in
            hidesAmounts ? hiddenAmount : PerpsFormatting.payment(amount, symbol: "USDC")
        }
        let title: String
        if phase == .failed, operation.stepState("trade") == "done" {
            // A filled reduce or close stopped at sending its proceeds. A withdrawal that may have gone ends as the exit it
            // is, and one that failed names the sum it couldn't send, when that is known and amounts aren't hidden.
            if operation.error?.code == "withdrawal_failed" {
                let sum = hidesAmounts ? nil : order.withdrawalAmount
                title = sum.map { L10n.operationWithdrawalFailedTitle(amount: money($0)) } ?? lang("PerpsWithdrawalFailedTitle")
            } else {
                title = makePerpsOrderTitle(order, phase: .completed, symbol: asset?.symbol, hidesAmounts: hidesAmounts, money: money)
            }
        } else {
            title = makePerpsOrderTitle(order, phase: phase, symbol: asset?.symbol, hidesAmounts: hidesAmounts, money: money)
        }
        // The rest of a position a close left open, as on Classic and Android
        if isPartialClose(operation) {
            return .init(id: operation.id, phase: phase, title: lang("Position Partially Closed"), subtitle: subtitle,
                         status: lang("$perps_partial_close_rest_open"), progress: makeProgress(operation),
                         image: image.flatMap(URL.init(string:)), actionTitle: lang("Close the Rest"), leavesPositionOpen: true)
        }
        // What may have gone through reads as it did while it ran, and its status tells where to look
        let isOutcomeUnknown = Self.isOutcomeUnknown(operation)
        let shownTitle = isOutcomeUnknown
            ? makePerpsOrderTitle(order, phase: .inProgress, symbol: asset?.symbol, hidesAmounts: hidesAmounts, money: money)
            : title
        return .init(id: operation.id, phase: phase, title: shownTitle,
                     subtitle: subtitle, status: makePerpsOrderStatus(operation, order: order, money: money),
                     progress: makeProgress(operation), image: image.flatMap(URL.init(string:)), actionTitle: actionTitle,
                     isOutcomeUnknown: isOutcomeUnknown)
    }

    private static let hiddenAmount = "***"

    /// An amount of a token with its symbol, or `***` before the symbol while amounts are hidden
    static func formatQuantity(_ amount: String?, symbol: String, hidesAmounts: Bool) -> String {
        hidesAmounts ? "\(hiddenAmount) \(symbol)" : PerpsFormatting.quantity(amount, symbol: symbol)
    }

    /// Whether a Futures order that stopped left its funds in the Futures balance, as its status then says
    static func leavesFundsInBalance(_ operation: ApiOperation) -> Bool {
        guard let order = operation.order else { return false }
        return switch operation.error?.code {
        case "not_sent", "deposit_uncertain", "withdrawal_uncertain", "order_uncertain": false
        case "order_failed": order.deposit != nil
        default: true
        }
    }

    /// The titles of the order feedback the Futures screens show elsewhere. A failed withdrawal names no hidden amount, as
    /// on Android and Classic.
    static func makePerpsOrderTitle(_ order: ApiOperation.PerpsOrder, phase: OperationDisplayData.Phase, symbol: String?,
                                            hidesAmounts: Bool, money: (String?) -> String) -> String {
        if order.kind == PERPS_WITHDRAW_KIND {
            let amount = money(order.amount)
            return switch phase {
            case .inProgress, .needsAction: L10n.operationWithdrawingTitle(amount: amount)
            case .completed: L10n.operationWithdrawnTitle(amount: amount)
            // What left the Futures balance, before the costs of sending it, as its toast names it
            case .failed: hidesAmounts ? lang("PerpsWithdrawalFailedTitle")
                : L10n.operationWithdrawalFailedTitle(amount: money(order.withdrawalAmount ?? order.amount))
            }
        }
        // A catalogue not read yet leaves the venue's name, the last part of the ID
        let asset = symbol ?? order.assetId.components(separatedBy: ":").last ?? ""
        let side = order.side == "short" ? lang("$perps_feedback_short") : order.side == "long" ? lang("$perps_feedback_long") : ""
        let leverage = order.leverage.map { "\($0)x" } ?? ""
        let title: String = switch (tradedKind(order), phase) {
        case ("marginTopUp", .completed): lang("Margin Added")
        case ("marginRemoval", .completed): lang("Margin Removed")
        case ("marginTopUp", .failed), ("marginRemoval", .failed): lang("Failed")
        case ("marginRemoval", _): lang("Remove Margin")
        case ("marginTopUp", _): lang("Add Margin")
        case ("open", .inProgress), ("open", .needsAction): L10n.openingLeverageSideAsset(leverage: leverage, side: side, asset: asset)
        case ("open", .completed): L10n.leverageSideAssetOpened(leverage: leverage, side: side, asset: asset)
        case ("open", .failed): lang("Position Didn't Open")
        case ("close", .inProgress), ("close", .needsAction): L10n.closingLeverageSideAsset(leverage: leverage, side: side, asset: asset)
        case ("close", .completed): lang("Position Closed")
        case ("close", .failed): lang("Position Didn't Close")
        case ("reduce", .inProgress), ("reduce", .needsAction): L10n.reducingLeverageSideAsset(leverage: leverage, side: side, asset: asset)
        case ("reduce", .completed): lang("Position Reduced")
        case ("reduce", .failed): lang("Position Didn't Reduce")
        case (_, .inProgress), (_, .needsAction): L10n.increasingLeverageSideAsset(leverage: leverage, side: side, asset: asset)
        case (_, .completed): lang("Position Increased")
        case (_, .failed): lang("Position Didn't Increase")
        }
        return title.split(separator: " ", omittingEmptySubsequences: true).joined(separator: " ")
    }

    private static func makePerpsOrderStatus(_ operation: ApiOperation, order: ApiOperation.PerpsOrder,
                                             money: (String?) -> String) -> String {
        let isExit = order.deposit == nil && !order.isMarginChange
        switch operation.state {
        case .completed:
            guard isExit, order.kind != PERPS_WITHDRAW_KIND else { return money(order.amount) }
            // A reduce or close whose proceeds the venue did not offer to withdraw leaves them in the balance
            return order.withdrawalAmount.map { money($0) } ?? lang("$perps_operation_in_balance")
        case .needsAuthorization:
            return lang("$operation_step_authorize")
        case .needsAttention, .failed, .cancelled:
            return switch operation.error?.code {
            case "not_sent": lang("$operation_nothing_spent")
            case "deposit_uncertain", "withdrawal_uncertain": lang("$operation_check_activity")
            case "order_uncertain": lang("$operation_check_positions")
            case "order_failed" where order.deposit == nil:
                PerpsRegionAccess.allCases.first { $0.refusalCode == operation.error?.message }?.notice
                    ?? lang("$perps_operation_nothing_changed")
            default: lang("$perps_operation_in_balance")
            }
        case .running, .waiting, .unknown:
            if operation.stepState("deposit") == "running" { return lang("$operation_step_deposit") }
            // The backend places the order once the deposit arrives
            if operation.stepState("deposit") == "done", operation.stepState("trade") != "done" { return lang("$operation_step_arrival") }
            if operation.stepState("withdrawal") == "running" { return lang("$operation_step_withdraw") }
            return lang("$operation_step_order")
        }
    }
}

/// What the toasts and the in-progress sections show of the operations, so each operation shows in one of them at a time
@Perceptible @MainActor public final class OperationsPresentation {
    public static let shared = OperationsPresentation()
    /// How many toasts on screen, or waiting for their turn, tell of each operation. Its card and banner wait until none
    /// does.
    private(set) var toastCounts: [String: Int] = [:]
    /// While a confirmation starts an operation for the toast, when it began, per account. The sections leave out what
    /// starts meanwhile and the banners leave its place empty, so a screen under the confirmation shows no card that the
    /// toast is about to take.
    private var startTimes: [String: Int64] = [:]
    /// Operations whose end the toast showed
    @PerceptionIgnored private var toastEndedIds: Set<String> = []

    /// Call before the confirmation that starts an operation the toast will follow, and `endStart` once it closes
    public func beginStart(accountId: String) {
        startTimes[accountId] = Int64(Date().timeIntervalSince1970 * 1000)
    }

    public func endStart(accountId: String) {
        startTimes[accountId] = nil
    }

    /// Call as a toast that tells of the operation comes, or starts waiting for its turn, and `endToast` once that toast
    /// has gone, once for each call
    public func beginToast(operationId: String) {
        toastCounts[operationId, default: 0] += 1
    }

    public func endToast(operationId: String) {
        guard let count = toastCounts[operationId] else { return }
        toastCounts[operationId] = count > 1 ? count - 1 : nil
    }

    /// The toast leaves an operation it followed to its end out of the sections
    public func releaseToast(_ operation: ApiOperation) {
        // The store forgets finished operations a day later, and they can't show again
        toastEndedIds = toastEndedIds.filter { OperationsStore.shared.operation(id: $0) != nil }
        // A close that left the rest of the position open keeps its banner after the toast
        if (operation.state == .completed && !OperationDisplayAdapter.isPartialClose(operation)) || operation.state == .cancelled {
            toastEndedIds.insert(operation.id)
        }
    }

    /// The account's operations in progress, those waiting for the user, those that stopped until the user hides them,
    /// and those that just completed, newest first, but none while a toast tells of it
    public func makeCards(accountId: String, where isIncluded: (ApiOperation) -> Bool = { _ in true }) -> [OperationDisplayData] {
        makeCardsIncludingHeld(accountId: accountId) { isIncluded($0) && !isHeld($0) }
    }

    /// The account's banners: the newest operation in progress, and the newest that stopped or waits for the user. A
    /// completed operation has none, and a stopped one has none once a later operation of its kind starts. A Futures order
    /// keeps its banner through operations and trades in other markets, unless it left its funds in the Futures balance,
    /// which every market spends from: the position of a close that stopped, or a result nobody knows, still needs a look.
    public func makeBanners(accountId: String, where isIncluded: (ApiOperation) -> Bool = { _ in true }) -> [OperationDisplayData] {
        let operations = OperationsStore.shared.operations[accountId] ?? []
        let cards = makeCardsIncludingHeld(accountId: accountId) { operation in
            guard isIncluded(operation) else { return false }
            guard operation.isStopped || OperationDisplayAdapter.isPartialClose(operation) else { return true }
            let isPerpsOrder = OperationDisplayAdapter.isPerpsOrder(operation)
            let isAnyMarket = operation.perpsAssetId == nil || OperationDisplayAdapter.leavesFundsInBalance(operation)
            let hasLaterOperation = operations.contains {
                $0.kind == operation.kind && $0.createdAt > operation.createdAt
                    && (isAnyMarket || $0.perpsAssetId == operation.perpsAssetId)
            }
            let hasLaterTrade = isPerpsOrder && PerpsStore.shared.operations.values.contains {
                $0.accountId == accountId && $0.id != operation.id && $0.createdAt > operation.updatedAt
                    && (isAnyMarket || $0.assetId == operation.order?.assetId)
            }
            return !hasLaterOperation && !hasLaterTrade
        }
        // A banner held back for a toast leaves its place empty rather than to an older operation
        let heldIds = Set(operations.filter { isHeld($0) }.map(\.id))
        return [
            cards.first { $0.phase == .inProgress },
            cards.first { $0.phase == .failed || $0.phase == .needsAction || $0.leavesPositionOpen },
        ].compactMap { $0 }.filter { !heldIds.contains($0.id) }
    }

    /// What a toast tells of, or what starts under a confirmation for the toast
    private func isHeld(_ operation: ApiOperation) -> Bool {
        if toastCounts[operation.id] != nil { return true }
        guard let startTime = startTimes[operation.accountId] else { return false }
        return operation.createdAt >= startTime
    }

    private func makeCardsIncludingHeld(accountId: String, where isIncluded: (ApiOperation) -> Bool) -> [OperationDisplayData] {
        let store = OperationsStore.shared
        // Amounts hide as the rest of the app's do, and the banners follow at once when they're shown or hidden
        let hidesAmounts = SensitiveData.isHidden
        return (store.operations[accountId] ?? []).filter { operation in
            guard isIncluded(operation), !toastEndedIds.contains(operation.id) else { return false }
            return switch operation.state {
            // A close that left the rest of the position open stays, as one that stopped does, until the user hides it
            case .completed: store.recentlyCompletedIds.contains(operation.id) || OperationDisplayAdapter.isPartialClose(operation)
            case .cancelled: false
            default: true
            }
        }
        .sorted { $0.createdAt > $1.createdAt }
        .compactMap { OperationDisplayAdapter.make($0, hidesAmounts: hidesAmounts) }
    }
}
