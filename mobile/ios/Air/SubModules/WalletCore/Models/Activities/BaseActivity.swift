//
//  BaseActivity.swift
//  WalletCore
//
//  Created by nikstar on 10.08.2025.
//

import Foundation

public protocol BaseActivity: Identifiable {
    var id: String { get }
    var shouldHide: Bool? { get }
    /** Trace external message hash normalized. Not unique but doesn't change in pending activities. Only for TON. */
    var externalMsgHashNorm: String? { get }
    /** Whether the activity data should be re-loaded to get the necessary data before showing in the activity list */
    var shouldReload: Bool? { get }
    /// Whether more details should be loaded by calling the `fetchTonActivityDetails` action. Undefined means "no".
    var shouldLoadDetails: Bool? { get }
    var extra: BaseActivityExtra? { get }
}

public struct BaseActivityExtra: Equatable, Hashable, Codable, Sendable {
    /// Only for TON
    public var withW5Gasless: Bool?
    /// The local id holds a hash that is not a transaction yet, such as an EVM user operation's
    public var isHashPending: Bool?
    /// The fee is paid in the transferred token, or the sold token of a swap
    public var isGasless: Bool?
    /// Only for TON liquidity deposit and withdrawal
    public var dex: ApiSwapDexLabel? // Only for TON liquidity deposit and withdrawal
    public var marketplace: ApiNftMarketplace?
    /// Where a Teleitem auction the wallet started pays its proceeds, set only when that is not the wallet (TON only)
    public var auctionBeneficiary: String?
    public var queryId: String?
    public var isOurSwapFee: Bool?
    public var mtwAggregator: ApiMyWalletAggregator?
    /// SDK-owned source/projection metadata. Optional for backwards compatibility.
    public var reconciliation: ApiActivityReconciliation?
    /// Set on the transfer of a Futures deposit paid through NEAR Intents
    public var perpsDeposit: ApiActivityPerpsDeposit?
    // TODO Move other extra fields here (externalMsgHash, ...)
}

public struct ApiMyWalletAggregator: Equatable, Hashable, Codable, Sendable {
    public let traceId: String
    public let swapIds: [String]
    public let from: String
    public let to: String
}

/// The NEAR Intents or Relay exchange that carries a Futures deposit to the Futures balance, on the transfer that pays
/// for it.
/// The transfer keeps the exchange status after its chain confirms it. Standalone deposits follow the provider
/// reference directly. Position deposits can also carry the backend swap ID.
public struct ApiActivityPerpsDeposit: Equatable, Hashable, Codable, Sendable {
    /// The swap the backend keeps for the deposit. That swap is hidden and may be gone from the store, so a pending
    /// deposit is refreshed by this ID.
    public let backendSwapId: String?
    /// The exchange's ID, as a swap of the wallet shows its Swap ID
    public let swapId: String
    /// The address the transfer was sent to. The NEAR Intents explorer finds the exchange by it.
    public let depositAddress: String
    /// The memo the transfer was sent with. The explorer has no documented link for an exchange that has one.
    public let depositMemo: String?
    /// The exchange's source, `nearIntents` or `relay`. The Relay explorer finds a Relay exchange by `swapId`.
    public let source: String?
    /// `pending` until the exchange credits the Futures balance or gives the deposit up; then `completed`,
    /// `failed` or `refunded`. Kept as the SDK spells it, so a status this build does not know decodes too.
    public let status: String?

    /// The user still waits for the exchange, whatever the chain says about the transfer
    public var isPending: Bool {
        status == "pending"
    }

    private var isRelay: Bool {
        source == "relay"
    }

    /// The exchange, as the Swap ID row names it
    public var providerName: String {
        isRelay ? "Relay" : ApiSwapCexLabel.nearIntents.providerName
    }

    /// The page of the swap in the explorer of its exchange
    public var explorerUrl: URL? {
        if isRelay {
            guard let encodedId = swapId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else { return nil }
            return URL(string: "https://relay.link/transaction/\(encodedId)")
        }
        guard depositMemo == nil,
              let encodedAddress = depositAddress.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else {
            return nil
        }
        return URL(string: "https://explorer.near-intents.org/transactions/\(encodedAddress)")
    }
}

public struct ApiActivityReconciliation: Equatable, Hashable, Codable, Sendable {
    public let operationId: String?
    public let sourceActionIds: [String]
    public let hiddenSourceActionIds: [String]
    public let reason: String
}
