
import Foundation
import WalletContext
import OrderedCollections

func mergeActivityIdsToMaxTime(_ array1: [String], _ array2: [String], byId: [String: ApiActivity]) -> [String] {
    if array1.isEmpty && array2.isEmpty {
        return []
    } else if array1.isEmpty && !array2.isEmpty {
        return Set(array2) // TODO: workaround for backend bug: normally ids should be unique
            .sorted { idA, idB in
                compareActivityIds(idA, idB, byId: byId)
            }
    } else if array2.isEmpty && !array1.isEmpty {
        return Set(array1) // TODO: workaround for backend bug: normally ids should be unique
            .sorted { idA, idB in
                compareActivityIds(idA, idB, byId: byId)
            }
    }
    
    let timestamp1 = byId[array1.last!]?.timestamp ?? 0
    let timestamp2 = byId[array2.last!]?.timestamp ?? 0
    let fromTimestamp = max(timestamp1, timestamp2)
    
    let filteredIds = Set(array1 + array2)
        .filter { id in
            (byId[id]?.timestamp ?? 0) >= fromTimestamp
        }
        .sorted { idA, idB in
            compareActivityIds(idA, idB, byId: byId)
        }
    return filteredIds
}

func mergeSortedActivityIds(_ ids0: [String], _ ids1: [String], byId: [String: ApiActivity]) -> [String] {
    // Not the best performance, but ok for now
    return Set(ids0 + ids1)
        .sorted { id0, id1 in
            compareActivityIds(id0, id1, byId: byId)
        }
}

func _getNewestActivitiesByTokenId(
    byId: [String: ApiActivity],
    idsByTokenId: [String: [String]],
    newestActivitiesByTokenId: [String: ApiActivity]?,
    tokenIds: any Sequence<String>
) -> [String: ApiActivity] {
    var newestActivitiesByTokenId = newestActivitiesByTokenId ?? [:]
    
    for tokenId in tokenIds {
        // The `idsByTokenId` arrays must be sorted from the newest to the oldest
        let ids = idsByTokenId[tokenId] ?? [];
        let newestActivityId = ids.first { id in
            getIsIdSuitableForFetchingTimestamp(activity: byId[id])
        }
        if let newestActivityId {
            newestActivitiesByTokenId[tokenId] = byId[newestActivityId]
        } else {
            newestActivitiesByTokenId[tokenId] = nil
        }
    }
    
    return newestActivitiesByTokenId;
}

func getIsIdSuitableForFetchingTimestamp(activity: ApiActivity?) -> Bool {
    guard let activity else { return false }
    return !getIsIdLocal(activity.id)
        && !getIsBackendSwapId(activity.id)
        && !getIsBackendPerpsId(activity.id)
        && !getIsActivityPending(activity)
}

public func getIsActivityPending(_ activity: ApiActivity) -> Bool {
    switch activity {
    case .transaction(let tx):
        return tx.status == .pending || tx.status == .pendingTrusted
    case .swap(let swap):
        // "Pending" is a blockchain term.
        // CEX activities are never considered pending, because they are originated by the backend instead of the blockchains.
        return (swap.status == .pending || swap.status == .pendingTrusted) && !getIsBackendSwapId(swap.id)
    case .perps(let perps):
        // A row of the backend journal is no activity of a chain, as a backend swap is none
        return perps.isPending && !getIsBackendPerpsId(perps.id)
    }
}

/// Whether the user is still waiting for the activity. A Futures deposit paid through NEAR Intents is waited for
/// after the chain has confirmed its transfer, until the exchange credits the Futures balance or gives it up.
public func getIsActivityPendingForUser(_ activity: ApiActivity) -> Bool {
    switch activity {
    case .transaction(let tx):
        return tx.status == .pending || tx.status == .pendingTrusted || tx.extra?.perpsDeposit?.isPending == true
    case .swap(let swap):
        return swap.status == .pending || swap.status == .pendingTrusted
    case .perps(let perps):
        return perps.isPending
    }
}

/// Whether `candidate` is the row of the chain for the local transfer `local`: a row of its message that moves the same
/// amount of the same token, as the transfers of one message share its hash. Whoever missed the replacement of the
/// local row, such as the sheet the send opened after it, follows the transfer by this.
public func getIsChainRowOfLocalTransfer(_ candidate: ApiActivity, local: ApiActivity) -> Bool {
    guard local.isLocal, !candidate.isLocal,
          case .transaction(let localTransfer) = local,
          case .transaction(let transfer) = candidate,
          let messageHash = localTransfer.externalMsgHashNorm else {
        return false
    }
    return transfer.externalMsgHashNorm == messageHash
        && transfer.tokenId == localTransfer.tokenId
        && transfer.amount == localTransfer.amount
        && transfer.type == localTransfer.type
}

/// The held row of `activity`, or the one that took its place, which whoever kept a copy may have missed: a replacement
/// is reported once. `replacedIds` holds the row that replaced each id.
func selectCurrentVersion(
    of activity: ApiActivity,
    in byId: [String: ApiActivity],
    replacedIds: [String: String]
) -> ApiActivity? {
    if let held = byId[activity.id] { return held }

    var id = activity.id
    var passedIds: Set<String> = []
    while byId[id] == nil, passedIds.insert(id).inserted, let nextId = replacedIds[id] { id = nextId }
    if let row = byId[id], getCanStandFor(row, activity: activity) { return row }

    // The SDK pairs no row with a transfer whose message made several
    guard activity.isLocal || getIsActivityPending(activity),
          let transfer = activity.transaction, let messageHash = transfer.externalMsgHashNorm else { return nil }
    let rows = byId.values.filter {
        !$0.isLocal && $0.transaction?.externalMsgHashNorm == messageHash
            && $0.transaction?.tokenId == transfer.tokenId && getCanStandFor($0, activity: activity)
    }
    return rows.count == 1 ? rows[0] : nil
}

/// Whether the details of `activity` may show `row` in its place. The SDK pairs rows by their hash alone, which other
/// transfers of the message and the fee of a gasless one share.
private func getCanStandFor(_ row: ApiActivity, activity: ApiActivity) -> Bool {
    guard row.shouldHide != true else { return false }
    switch (row, activity) {
    case (.transaction(let row), .transaction(let activity)):
        // The id of a row that is not final may still change, which a screen opened on it would miss
        guard row.status == .completed || row.status == .failed,
              row.nft?.address == activity.nft?.address else { return false }
        // A request may go to another contract than the pool its row names, and may be paid out at once
        if activity.type == .unstakeRequest { return row.type == .unstakeRequest || row.type == .unstake }
        // A pool may report another amount than the one sent to it
        if activity.isStaking { return row.type == activity.type && getIsSamePeer(row, activity) }
        return row.type == activity.type && getIsSameTransfer(row, activity)
    case (.swap(let rowSwap), .swap(let swap)):
        // The backend keeps the id of its swap
        if getIsBackendSwapId(rowSwap.id), row.parsedTxId.hash == activity.parsedTxId.hash { return true }
        return (rowSwap.status == .completed || rowSwap.status == .failed)
            && rowSwap.from == swap.from && rowSwap.to == swap.to && rowSwap.fromAmount == swap.fromAmount
    case (.perps, .perps):
        return row.parsedTxId.hash == activity.parsedTxId.hash
    default:
        return false
    }
}

private func getIsSameTransfer(_ row: ApiTransactionActivity, _ sent: ApiTransactionActivity) -> Bool {
    let isSameComment = row.encryptedComment == nil && sent.encryptedComment == nil
        ? row.comment?.nilIfEmpty == sent.comment?.nilIfEmpty
        : row.encryptedComment == sent.encryptedComment
    // TON takes the fee out of the amount when the whole balance is sent
    let withheldAmount = abs(sent.amount) - abs(row.amount)
    let isSameAmount = withheldAmount == 0
        || (sent.tokenId == TONCOIN_TOKEN_ID && withheldAmount > 0 && withheldAmount <= abs(sent.fee))
    return getIsSamePeer(row, sent) && isSameAmount && isSameComment
}

private func getIsSamePeer(_ row: ApiTransactionActivity, _ sent: ApiTransactionActivity) -> Bool {
    guard row.tokenId == sent.tokenId, row.isIncoming == sent.isIncoming else { return false }
    // The recipient of every incoming transfer is the wallet itself
    if sent.isIncoming { return row.fromAddress == sent.fromAddress }
    return !getRecipientForms(row).isDisjoint(with: getRecipientForms(sent))
}

/// TON writes one address in several forms and normalizes the recipient, while other chains normalize the wallet itself
private func getRecipientForms(_ transfer: ApiTransactionActivity) -> Set<String> {
    let normalizedAddress = transfer.normalizedAddress == transfer.fromAddress ? nil : transfer.normalizedAddress
    return Set([transfer.toAddress, normalizedAddress].compactMap { $0?.nilIfEmpty })
}

func getIsIdLocal(_ id: String) -> Bool {
    id.hasSuffix(":local")
}

func getIsBackendSwapId(_ id: String) -> Bool {
    id.hasSuffix(":backend-swap")
}

/// A perps row the backend built from its journal (`<journalId>::backend-perps`)
func getIsBackendPerpsId(_ id: String) -> Bool {
    id.hasSuffix(":backend-perps")
}

/// Whether the activity stays in the presentation, local and pending indexes. A hidden one does not, except the
/// transfer a perps row hides: the lists hold it beside the row, and show whichever the wallet has a screen for
/// (`getIsActivityHiddenFromList`). The local transfer of the SDK stays among the local ones the same way, so that
/// it is given back when its operation stops short and replaced when the chain reports the transfer.
func getIsActivityIndexed(_ activity: ApiActivity) -> Bool {
    activity.shouldHide != true || activity.isHiddenUnderFutures
}

/// Whether the lists leave the activity out. The backend sends a perps operation both ways, as its row and as the
/// transfer of the wallet hidden under that row, and the wallet lists the one it has a screen for: without Futures
/// there is no perps row, and the transfer is listed as the plain transfer it is.
func getIsActivityHiddenFromList(_ activity: ApiActivity, isFuturesDisabled: Bool) -> Bool {
    guard isFuturesDisabled else { return activity.shouldHide == true }
    if case .perps = activity { return true }
    return activity.shouldHide == true && !activity.isHiddenUnderFutures
}

/// Whether Futures is known to be off. Until the backend config arrives the wallet does not know, and lists a perps
/// operation as its row meanwhile.
func getIsFuturesDisabled() -> Bool {
    ConfigStore.shared.config?.isFuturesEnabled == false
}

/// The pending rows the backend owns among the activities held beyond a snapshot: the swaps and the perps
/// operations, and the local rows that stand for them until their backend rows come, which only those replace. A
/// pending activity of a chain is no row of the backend's, and the snapshot handling drops it.
func getHeldBackendActivityIds(byId: [String: ApiActivity], snapshotIds: Set<String>) -> [String] {
    byId.values
        .filter { activity in
            !snapshotIds.contains(activity.id)
                && getIsOfBackend(activity)
                && getIsActivityPendingForUser(activity)
        }
        .map(\.id)
        .sorted()
}

/// Whether the row is the backend's: a swap or perps row of the backend, or the local one of the SDK that stands for it
/// until it comes (`getBackendRowId` in the SDK, which names such a row by that of the backend)
func getIsOfBackend(_ activity: ApiActivity) -> Bool {
    if getIsBackendSwapId(activity.id) || getIsBackendPerpsId(activity.id) { return true }
    switch activity {
    case .swap, .perps:
        return getIsIdLocal(activity.id)
    case .transaction:
        return false
    }
}

/// The perps rows and the transfers hidden under them, wherever in the history they are. A reconciliation has to see
/// them: a local row is replaced by the backend row of its journal id, and a hidden transfer is given back when its
/// operation stops short.
func getFuturesReconciliationActivities(_ byId: [String: ApiActivity]) -> [ApiActivity] {
    byId.values.filter { activity in
        activity.kind == .perps || activity.extra?.reconciliation?.reason == "perps-transfer"
    }
}

/// The transfers the given perps rows hide, as the history shows them once the rows are gone
func releaseFuturesLegs(_ activities: [ApiActivity], rows: [ApiFuturesActivity]) -> [ApiActivity] {
    let rowByOperationId = Dictionary(
        rows.map { ("perps:\(getParsedTxId(id: $0.id).hash)", $0) },
        uniquingKeysWith: { first, _ in first }
    )
    return activities.compactMap { activity in
        guard activity.isHiddenUnderFutures,
              case .transaction(var leg) = activity,
              let row = leg.extra?.reconciliation?.operationId.flatMap({ rowByOperationId[$0] })
        else {
            return nil
        }
        leg.shouldHide = nil
        leg.extra?.reconciliation = nil
        if leg.extra == BaseActivityExtra() {
            leg.extra = nil
        }
        // A CCTP burn is typed by the chain parser; the origin transfer of a NEAR Intents deposit is typed here
        if row.direction == "deposit" && leg.type != .perpsDeposit {
            leg.type = .perpsDeposit
        }
        return .transaction(leg)
    }
}

/// Backend settlement can follow the last chain activity, including for same-chain swaps
func getShouldPollSwap(_ activity: ApiActivity) -> Bool {
    guard case .swap(let swap) = activity, getIsActivityPendingForUser(activity) else {
        return false
    }
    return swap.cex != nil || getIsBackendSwapId(swap.id)
}

/// A standalone conversion has no backend swap. Its transfer carries the provider reference until settlement.
func getShouldPollBalanceDeposit(_ activity: ApiActivity) -> Bool {
    guard case .transaction = activity, let deposit = activity.extra?.perpsDeposit else { return false }
    return deposit.isPending && deposit.backendSwapId == nil
}

/// The backend swaps to ask about again: the pending swap rows, and the swaps of the Futures deposits still on their
/// way. A deposit names its swap itself, because that swap is hidden and may be gone from the store.
func getPolledBackendSwapIds(_ activities: some Sequence<ApiActivity>) -> [String] {
    var ids: [String] = []
    for activity in activities {
        if getShouldPollSwap(activity) {
            ids.append(activity.parsedTxId.hash)
        }
        if let deposit = activity.extra?.perpsDeposit, deposit.isPending, let backendSwapId = deposit.backendSwapId {
            ids.append(backendSwapId)
        }
    }
    return unique(ids)
}

func compareActivityIds(_ idA: String, _ idB: String, byId: [String: ApiActivity]) -> Bool {
    if let activityA = byId[idA], let activityB = byId[idB] {
        return activityA < activityB
    }
    assertionFailure("logic error")
    return idA > idB
}

/// The reconciliation reason of a TON route summary the SDK split into its actions after a part of it failed
private let partialFailureDeaggregatedReason = "ton-partial-failure-deaggregated"

func preserveActivityStatusProgress(existingActivity: ApiActivity?, incomingActivity: ApiActivity) -> ApiActivity {
    guard let existingActivity,
          existingActivity.kind == incomingActivity.kind else {
        return incomingActivity
    }

    // An exchange moves its swap through the statuses in order, so a row with an earlier status is an earlier view
    // of it: its amounts and transaction IDs are the quote's.
    if case .swap(let existing) = existingActivity, case .swap(let incoming) = incomingActivity,
       existing.cex != nil, incoming.cex != nil,
       activityStatusRank(existingActivity) > activityStatusRank(incomingActivity) {
        return existingActivity
    }

    // The SDK settled this summary from chain legs. A history reload of the same ID must not erase its evidence
    // or replace loaded amounts/fees with the backend's earlier estimate.
    if case .swap(let existing) = existingActivity, case .swap(let incoming) = incomingActivity,
       existing.id == incoming.id, existing.status == .completed,
       existing.cex == nil, existing.lifi == nil, existing.layerzero == nil,
       incoming.cex == nil, incoming.lifi == nil, incoming.layerzero == nil,
       existing.extra?.mtwAggregator != nil,
       incoming.extra?.reconciliation?.reason != partialFailureDeaggregatedReason {
        let knownLegs = Set(existing.extra?.reconciliation?.hiddenSourceActionIds ?? [])
        let incomingLegs = incoming.extra?.reconciliation?.hiddenSourceActionIds ?? []
        if !knownLegs.isEmpty && (
            activityStatusRank(existingActivity) > activityStatusRank(incomingActivity)
            || (incomingLegs.allSatisfy(knownLegs.contains) && (
                incomingLegs.count < knownLegs.count
                || (existing.shouldLoadDetails != true && incoming.shouldLoadDetails == true)
            ))
        ) {
            return existingActivity
        }
    }

    let shouldPreserveStatus = activityStatusRank(existingActivity) > activityStatusRank(incomingActivity)

    switch (existingActivity, incomingActivity) {
    case (.transaction(let existingTransaction), .transaction(var incomingTransaction)):
        incomingTransaction.etaSeconds = incomingTransaction.etaSeconds ?? existingTransaction.etaSeconds
        if shouldPreserveStatus {
            incomingTransaction.status = existingTransaction.status
        }
        // A chain snapshot knows the transfer, but only the provider knows the standalone conversion.
        if let deposit = existingTransaction.extra?.perpsDeposit, deposit.backendSwapId == nil,
           incomingTransaction.extra?.perpsDeposit == nil {
            if incomingTransaction.extra == nil { incomingTransaction.extra = .init() }
            incomingTransaction.extra?.perpsDeposit = deposit
            incomingTransaction.type = .perpsDeposit
            if deposit.status == "failed" || deposit.status == "refunded" { incomingTransaction.status = .failed }
        }
        return .transaction(incomingTransaction)
    case (.perps(let existingFutures), .perps(var incomingFutures)):
        // A perps row that replaces another is the backend's, which tells how the operation went. The local row it
        // replaces is the SDK's guess, and may say the operation ended while the backend still follows it.
        guard existingFutures.id == incomingFutures.id, shouldPreserveStatus else { return incomingActivity }
        incomingFutures.status = existingFutures.status
        return .perps(incomingFutures)
    case (.swap(let existingSwap), .swap(var incomingSwap)):
        // The fee paid in the sold token is read from the chain activity that paid it. A row projected without that
        // activity, such as a polled backend row whose leg is hidden, cannot tell.
        if existingSwap.extra?.isGasless == true, incomingSwap.extra?.isGasless != true {
            incomingSwap.networkFee = existingSwap.networkFee
            if incomingSwap.extra == nil { incomingSwap.extra = .init() }
            incomingSwap.extra?.isGasless = true
        }
        // Native history merges use the SDK's provider settlement rules
        if incomingSwap.lifi != nil, getIsBackendSwapId(incomingSwap.id) {
            if existingSwap.lifi?.outcome != nil, incomingSwap.lifi?.outcome == nil {
                incomingSwap.status = existingSwap.status
                incomingSwap.to = existingSwap.to
                incomingSwap.toAmount = existingSwap.toAmount
                incomingSwap.lifi = existingSwap.lifi
            }
            return .swap(incomingSwap)
        }
        if incomingSwap.layerzero != nil, existingSwap.layerzero == nil, getIsBackendSwapId(incomingSwap.id) {
            return .swap(incomingSwap)
        }
        guard shouldPreserveStatus else { return .swap(incomingSwap) }
        incomingSwap.status = existingSwap.status
        if existingSwap.layerzero != nil, incomingSwap.layerzero != nil {
            incomingSwap.toAmount = existingSwap.toAmount
            incomingSwap.layerzero = existingSwap.layerzero
        }
        return .swap(incomingSwap)
    default:
        return incomingActivity
    }
}

/// Other updates can settle a polled swap while its `fetchSwaps` request is in flight. A TON route the SDK split into
/// its actions after a part of it failed stays split: a late response would list its summary again and hide those
/// actions.
func mergePolledSwapActivities(_ upsert: [ApiActivity], byId: [String: ApiActivity]) -> [ApiActivity] {
    let splitOperationIds = Set(upsert.compactMap { activity in
        byId[activity.id].flatMap { isSplitRouteSummary($0) ? $0.extra?.reconciliation?.operationId : nil }
    })
    return upsert.compactMap { activity in
        let existingActivity = byId[activity.id]
        if isSplitRouteSummary(existingActivity) { return nil }
        if let operationId = activity.extra?.reconciliation?.operationId, splitOperationIds.contains(operationId) {
            return nil
        }
        guard case .swap(let swap) = activity, swap.cex != nil || getIsBackendSwapId(swap.id) else {
            return activity
        }
        let merged = preserveActivityStatusProgress(existingActivity: existingActivity, incomingActivity: activity)
        // A response that left before another update moved the swap on knows less than the stored row: its amounts
        // and transaction IDs are the quote's. A provider row that corrects a source-chain verdict still applies.
        if let existingActivity, case .swap = existingActivity,
           activityStatusRank(existingActivity) > activityStatusRank(activity),
           activityStatusRank(merged) == activityStatusRank(existingActivity) {
            return existingActivity
        }
        return merged
    }
}

private func isSplitRouteSummary(_ activity: ApiActivity?) -> Bool {
    activity?.extra?.reconciliation?.reason == partialFailureDeaggregatedReason
}

private func activityStatusRank(_ activity: ApiActivity) -> Int {
    switch activity {
    case .transaction(let transaction):
        switch transaction.status {
        case .pending:
            return 1
        case .pendingTrusted:
            return 2
        case .confirmed:
            return 3
        case .completed, .failed:
            return 4
        }
    case .swap(let swap):
        switch swap.status {
        case .pending:
            return 1
        case .pendingTrusted:
            return 2
        case .confirmed:
            return 3
        case .completed, .failed, .expired:
            return 4
        }
    case .perps(let perps):
        switch perps.status {
        case "pending":
            return 1
        case "pendingTrusted":
            return 2
        case "confirmed":
            return 3
        case "completed", "failed", "expired":
            return 4
        default:
            return 0
        }
    }
}

func buildActivityIdsByTokenId(_ activities: [ApiActivity]) -> [String: [String]] {
    return activities.reduce(into: [:]) { acc, activity in
        for tokenId in getActivityTokenIds(activity) {
            acc[tokenId, default: []].append(activity.id)
        }
    }
}

func getActivityTokenIds(_ activity: ApiActivity) -> [String] {
    switch activity {
    case .transaction(let tx):
        if tx.nft != nil {
            return [] // We don't want NFT activities to get into any token activity list
        }
        return [tx.tokenId]
    case .swap(let swap):
        // The credit of a Futures deposit is no token of the wallet
        if swap.isPerpsDeposit {
            return [swap.fromTokenId]
        }
        return Array(OrderedSet([swap.fromTokenId, swap.toTokenId]))
    case .perps(let perps):
        // An order whose withdrawal never reached the wallet is no part of the token's history
        return perps.hasWalletLeg || perps.shouldHide == true ? [perps.tokenId] : []
    }
}
