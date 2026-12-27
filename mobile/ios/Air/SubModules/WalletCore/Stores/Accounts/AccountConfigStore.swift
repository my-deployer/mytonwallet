import Dependencies
import Foundation
import Perception
import WalletContext

public actor AccountConfigStore: WalletCoreData.EventsObserver {
    @MainActor private var byAccountId: MainActorByAccountIdStore<AccountConfig> = .init(initialValue: AccountConfig.init(accountId:))

    init() {
    }

    func use() async {
        WalletCoreData.add(eventObserver: self)
    }

    @MainActor func clean() {
        byAccountId.removeAll()
    }

    @MainActor public func `for`(accountId: String) -> AccountConfig {
        let value = byAccountId.for(accountId: accountId)
        if DebugPromotionPreset.isEnabled || isMfaEnabledOverrideActive {
            value.refreshDebugOverrides()
        }
        return value
    }

    @MainActor public func refreshDebugOverrides() {
        for accountId in byAccountId.accountIds() {
            byAccountId.for(accountId: accountId).refreshDebugOverrides()
        }
    }

    @MainActor public func walletCore(event: WalletCoreData.Event) {
        switch event {
        case .updateAccountConfig(let update):
            `for`(accountId: update.accountId).replace(config: update.accountConfig)
        case .updateAccountBanners(let update):
            `for`(accountId: update.accountId).banners.replace(home: update.homeBanners, staking: update.stakingBanners)
        case .configChanged:
            for accountId in byAccountId.accountIds() {
                byAccountId.for(accountId: accountId).banners.restrictionsChanged()
            }
        case .accountDeleted(let accountId):
            byAccountId.remove(accountId: accountId)
        case .accountsReset:
            byAccountId.removeAll()
        default:
            break
        }
    }
}

extension AccountConfigStore: DependencyKey {
    public static let liveValue: AccountConfigStore = AccountConfigStore()
}

extension DependencyValues {
    public var accountConfig: AccountConfigStore {
        self[AccountConfigStore.self]
    }
}

/// Card data exactly as the server sent it, in a type nothing outside WalletCore can build.
/// The debug promo preset has the same shape and reaches `AccountConfig.cardsInfo`, so a money
/// path that reads whichever card property is nearest to hand takes the transfer's price and token
/// from invented data and the backend refunds the mismatch minus the fee. Keeping the server copy in its own
/// type means the preset does not compile where an amount is computed, instead of being ruled out
/// by a comment a later refactor is free to ignore.
public struct FundableCardsInfo: Equatable, Sendable {
    public let cards: ApiCardsInfo?

    init(_ cards: ApiCardsInfo?) {
        self.cards = cards
    }

    public subscript(_ type: ApiMyWalletCardType) -> ApiCardInfo? {
        cards?[type]
    }
}

@MainActor
@Perceptible
public final class AccountConfig: Sendable {
    public let accountId: String
    /// When the SDK last sent this wallet's config, which it does only while the wallet is the current one
    public private(set) var receivedAt: Date?
    public private(set) var cardsInfo: ApiCardsInfo?
    private var testCardReturns: ApiTestCardReturns?
    /// What may fund a transfer. `cardsInfo` is what the screen renders and may be the debug
    /// preset instead; see `FundableCardsInfo` for why the two are different types.
    public private(set) var fundableCardsInfo = FundableCardsInfo(nil)
    public private(set) var activePromotion: ApiPromotion?
    public let banners: AccountBanners
    public private(set) var isMfaEnabled: Bool = false
    /// Whether a wallet short of TON may pay for a card gaslessly. See `ApiAccountConfig.isMintGaslessEnabled`.
    public private(set) var isMintGaslessEnabled: Bool = false

    @PerceptionIgnored
    private var serverActivePromotion: ApiPromotion?
    @PerceptionIgnored
    private var serverIsMfaEnabled: Bool = false

    nonisolated init(accountId: String) {
        self.accountId = accountId
        self.banners = AccountBanners(accountId: accountId)
    }

    fileprivate func replace(config: ApiAccountConfig?) {
        fundableCardsInfo = FundableCardsInfo(config?.cardsInfo)
        testCardReturns = config?.testCardReturns
        serverActivePromotion = config?.activePromotion
        serverIsMfaEnabled = config?.isMfaEnabled ?? false
        isMintGaslessEnabled = config?.isMintGaslessEnabled == true
        receivedAt = .now
        applyResolvedConfig()
    }

    func testCardReturn(nft: ApiNft, currentAccount: MAccount, now: Date = .now) -> SendPrefilledValues? {
        guard let testCardReturns, testCardReturns.expiresAt > Int64(now.timeIntervalSince1970 * 1_000),
              currentAccount.id == accountId, currentAccount.network == .mainnet,
              currentAccount.supportsSend, currentAccount.supports(chain: .ton),
              currentAccount.secretState?.isRecoveryRequired != true,
              let ton = currentAccount.getChainInfo(chain: .ton), ton.isMultisig != true,
              !ton.address.isEmpty, ton.address == testCardReturns.ownerAddress, nft.ownerAddress == ton.address,
              nft.chain == .ton, nft.collectionAddress == MYWALLET_CARDS_COLLECTION, !nft.isOnSale,
              !nft.address.isEmpty, testCardReturns.nftAddresses.contains(nft.address) else { return nil }

        if let state = ton.extensionState, state.hasUnknownExtension, !state.isSignatureAllowed { return nil }

        return SendPrefilledValues(
            mode: .returnTestCard,
            address: "EQBZ_a1Jzr-HQCXsMN1JTSzdrh0aGHJ1V5BchkSq5a9kYol2",
            nfts: [nft]
        )
    }

    fileprivate func refreshDebugOverrides() {
        applyResolvedConfig()
    }

    private func applyResolvedConfig() {
        isMfaEnabled = serverIsMfaEnabled || isMfaEnabledOverrideActive
        cardsInfo = DebugPromotionPreset.cardsInfoOverride ?? fundableCardsInfo.cards
        activePromotion = DebugPromotionPreset.activePromotion ?? serverActivePromotion
    }
}

private var isMfaEnabledOverrideActive: Bool {
    IS_DEBUG_OR_TESTFLIGHT && DebugMfaEnabledOverride.isEnabled
}
