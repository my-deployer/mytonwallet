import UIComponents
import UIEarn
import WalletContext
import WalletCore

private let DATA_WAIT_LIMIT: Duration = .seconds(10)
private let DATA_WAIT_INTERVAL: Duration = .milliseconds(100)

/// Opens the links that name a token: its screen, or what a button of that screen opens. A link can come before the data
/// it needs, so it waits for it, and opens nothing if the wallet changes or the app locks meanwhile.
@MainActor final class TokenLinkRouter {
    @MainActor private final class Link {
        let deadline = ContinuousClock.now + DATA_WAIT_LIMIT
        let isWalletCurrent = AccountStore.trackAccountSelection()
        let accountContext = AccountContext(source: .current)
        var isCatalogLoaded = false

        var account: MAccount { accountContext.account }
    }

    @MainActor private final class Answer<Value> {
        var value: Value?
        var hasCome = false
    }

    private var newestLink: Link?

    func open(_ action: Deeplink.TokenAction, identifier: String, source: DeeplinkOpenSource) {
        start(from: source) { [self] link in
            switch action {
            case .send:
                await openSend(identifier, link)
            case .receive, .fund:
                await openReceive(identifier, link)
            case .buy, .sell, .swap:
                await openTrade(action, identifier, link)
            case .stake:
                await openStaking(identifier, link)
            case .long:
                await openFutures(.long, identifier, link)
            case .short:
                await openFutures(.short, identifier, link)
            }
        }
    }

    /// Coins sent to the contract of a token are lost, so the address of a token's contract names the token
    func openSend(chain: ApiChain, address: String, source: DeeplinkOpenSource) {
        start(from: source) { [self] link in
            guard checkSendSupport(link) else { return }

            let token = await loadToken("\(chain.rawValue):\(address)", link)
            guard isCurrent(link) else { return }

            if let token {
                showSend(token, link)
            } else {
                AppActions.showSend(accountContext: link.accountContext, prefilledValues: .init(address: address))
            }
        }
    }

    /// `reference` is a token ID, also a legacy one, or names a token as `LinkTokenName` reads it
    func openToken(_ reference: String, source: DeeplinkOpenSource) {
        start(from: source) { [self] link in
            let identifier = await normalizeAddress(in: reference, link)
            let token = await lookUp(link) { isCatalogLoaded in
                TokenStore.getToken(tokenId: TokenStore.resolveTokenLink(identifier))
                    ?? findToken(identifier, link, isCatalogLoaded: isCatalogLoaded)
            }
            showToken(token, link)
        }
    }

    func openToken(chain: ApiChain, address: String, source: DeeplinkOpenSource) {
        start(from: source) { [self] link in
            var token: ApiToken?
            if chain.isSupported, let tokenId = await buildTokenId(chain: chain, address: address, link) {
                token = await lookUp(link) { _ in TokenStore.getToken(tokenId: tokenId) }
            }
            showToken(token, link)
        }
    }

    /// Any newer link of the app takes the place of one that waits
    func cancelWaitingLink() {
        newestLink = nil
    }

    // MARK: - Actions

    private func openSend(_ identifier: String, _ link: Link) async {
        guard checkSendSupport(link) else { return }

        if let chain = LinkTokenName(identifier).chain, !chain.isSupported {
            showError(lang("$unsupported_chain"))
            return
        }

        let token = await loadToken(identifier, link)
        guard isCurrent(link) else { return }

        guard let token else {
            showError(lang("$unknown_token_address"))
            return
        }
        showSend(token, link)
    }

    private func checkSendSupport(_ link: Link) -> Bool {
        guard link.account.supportsSend else {
            showError(lang("Read-only account"))
            return false
        }
        return true
    }

    private func showSend(_ token: ApiToken, _ link: Link) {
        let accountContext = link.accountContext
        // Until the balances of its chain load, the wallet can hold the token
        let isHeld = accountContext.balances[token.tokenId] != nil || !accountContext.hasLoadedBalances(on: token.chain)
        guard isHeld, link.account.supports(chain: token.chain) else {
            showError(lang("$dont_have_required_token"))
            return
        }
        AppActions.showSend(accountContext: accountContext, prefilledValues: .init(token: token.tokenId))
    }

    private func openReceive(_ identifier: String, _ link: Link) async {
        let token = await loadToken(identifier, link)
        guard isCurrent(link) else { return }

        guard let token else {
            showError(lang("$unknown_token_address"))
            return
        }
        guard link.account.supports(chain: token.chain) else {
            showError(lang("$unsupported_chain"))
            return
        }
        AppActions.showReceive(accountContext: link.accountContext, chain: token.chain, buyingToken: token.tokenId)
    }

    private func openTrade(_ action: Deeplink.TokenAction, _ identifier: String, _ link: Link) async {
        guard link.account.supportsSwap else {
            showError(lang("Swap is not supported on this account."))
            return
        }

        let identifier = await normalizeAddress(in: identifier, link)
        let swapAsset = await lookUp(link) { isCatalogLoaded in
            findToken(identifier, link, isCatalogLoaded: isCatalogLoaded, isTradable: true)
        }
        guard isCurrent(link) else { return }

        guard let swapAsset else {
            let hasSwapCatalog = link.isCatalogLoaded && TokenStore.swapAssets != nil
            showError(hasSwapCatalog ? lang("$unknown_token_address") : lang("$swap_service_unavailable"))
            return
        }
        let token = TokenStore.getToken(tokenId: swapAsset.tokenId) ?? swapAsset
        guard token.type != .lp_token else {
            showError(lang("$unknown_token_address"))
            return
        }

        if action == .swap {
            await AppActions.showSwap(
                accountContext: link.accountContext,
                defaultSellingToken: token.tokenId,
                defaultBuyingToken: nil,
                defaultSellingAmount: nil,
                push: nil
            )
        } else {
            await AppActions.showTokenTrade(accountContext: link.accountContext, token: token, isBuying: action == .buy)
        }
    }

    private func openStaking(_ identifier: String, _ link: Link) async {
        guard !link.account.isView else {
            showError(lang("$action_not_available_view_mode"))
            return
        }
        guard link.account.network == .mainnet else {
            showError(lang("Staking is not supported in Testnet."))
            return
        }
        guard link.account.supportsEarn else {
            showError(lang("Earn is not supported on this account."))
            return
        }

        let name = LinkTokenName(await normalizeAddress(in: identifier, link))
        let config = [StakingConfig.ton, .mycoin, .ethena].first {
            $0.canAddStake && name.matches($0.baseToken) && link.account.supports(chain: $0.baseToken.chain)
        }
        if config != nil {
            await waitForData(link) { link.accountContext.stakingData != nil }
        }
        guard isCurrent(link) else { return }

        guard let config, config.stakingState(stakingData: link.accountContext.stakingData) != nil else {
            showError(lang("$unsupported_deeplink_parameter"))
            return
        }
        AppActions.showAddStake(accountContext: link.accountContext, tokenId: config.baseTokenId)
    }

    private func openFutures(_ side: ApiPerpsPositionSide, _ identifier: String, _ link: Link) async {
        let account = link.account
        // Until the backend config comes, the app does not know whether it has Futures
        let store = PerpsStore.shared
        await waitForData(link) { store.isSupported || ConfigStore.shared.config?.isFuturesEnabled == false }
        guard isCurrent(link), ConfigStore.shared.config?.isFuturesEnabled != false else { return }

        guard !account.isView else {
            showError(lang("$action_not_available_view_mode"))
            return
        }
        guard PerpsAvailability.canRead(account) else {
            let needsMultichainWallet = PerpsAvailability.requiresMultichainAccount(account)
            showError(lang(needsMultichainWallet ? "PerpsRequiresMultichainWallet" : "PerpsUnsupportedAccount"))
            return
        }

        var ticker: String? = identifier
        if LinkTokenName(identifier).chain != nil {
            ticker = await loadToken(identifier, link)?.symbol
        }

        Task { await store.refresh(accountId: account.id, includesHistory: false) }
        await waitForData(link) { store.market != nil }
        guard isCurrent(link) else { return }

        guard let assets = store.market?.assets else {
            showError(lang("PerpsUnavailable"))
            return
        }
        guard let market = ticker.flatMap({ LinkTokenName.findMarket(ticker: $0, in: assets) }) else {
            showError(lang("$unsupported_deeplink_parameter"))
            return
        }

        await waitForData(link) { !store.isSnapshotStale(accountId: account.id, dex: market.dex) }
        guard isCurrent(link), let presenter = topViewController() else { return }

        do {
            try PerpsCoordinator(accountId: account.id).showOrder(marketId: market.id, side: side, from: presenter)
        } catch {
            AppActions.showError(error: error)
        }
    }

    private func showToken(_ token: ApiToken?, _ link: Link) {
        guard isCurrent(link) else { return }

        guard let token else {
            showError(lang("$unknown_token_address"))
            return
        }
        showLinkedToken(token)
    }

    private func showError(_ message: String) {
        AppActions.showError(error: DisplayError(text: message))
    }

    // MARK: - Lookup

    private func loadToken(_ identifier: String, _ link: Link) async -> ApiToken? {
        let identifier = await normalizeAddress(in: identifier, link)
        return await lookUp(link) { isCatalogLoaded in
            findToken(identifier, link, isCatalogLoaded: isCatalogLoaded)
        }
    }

    private func lookUp(_ link: Link, _ find: @MainActor (_ isCatalogLoaded: Bool) -> ApiToken?) async -> ApiToken? {
        if let token = find(false) { return token }

        link.isCatalogLoaded = await waitForAnswer(link) { try await Api.waitDataPreload() } != nil
        return find(link.isCatalogLoaded)
    }

    private func findToken(_ identifier: String, _ link: Link, isCatalogLoaded: Bool, isTradable: Bool = false) -> ApiToken? {
        let swapAssetsById = (TokenStore.swapAssets ?? []).dictionaryByKey(\.tokenId)
        let tokensById = isTradable ? swapAssetsById : swapAssetsById.merging(TokenStore.tokens) { _, token in token }

        return LinkTokenResolver(
            tokensById: tokensById,
            swapTokenIds: Set(swapAssetsById.keys),
            isCatalogLoaded: isCatalogLoaded,
            network: link.account.network,
            accountChains: link.account.supportedChains,
            balances: link.accountContext.balances
        ).findToken(identifier)
    }

    /// Token IDs spell an address one way, while a link can spell it another, such as an EVM address in lower case
    private func normalizeAddress(in identifier: String, _ link: Link) async -> String {
        let name = LinkTokenName(identifier)
        guard TokenStore.getToken(tokenId: identifier) == nil, let chain = name.chain, chain.isValidAddress(name.value) else {
            return identifier
        }
        return await buildTokenId(chain: chain, address: name.value, link) ?? identifier
    }

    private func buildTokenId(chain: ApiChain, address: String, _ link: Link) async -> String? {
        await waitForAnswer(link) { try await Api.buildTokenId(chain: chain, tokenAddress: address) }
    }

    // MARK: - Waiting

    private func start(from source: DeeplinkOpenSource, _ open: @escaping @MainActor (Link) async -> Void) {
        let link = Link()
        newestLink = link
        let browser = source == .inAppBrowser ? topViewController() : nil

        Task {
            // The browser closes once its link is handled, and would close a screen over it as well
            await waitForData(link) { browser?.presentingViewController == nil }
            guard isCurrent(link) else { return }

            await open(link)
        }
    }

    private func isCurrent(_ link: Link) -> Bool {
        link === newestLink && link.isWalletCurrent() && AirLauncher.isAppUnlocked
    }

    /// What the SDK answers, or nil if it fails or the time of the link is up first
    private func waitForAnswer<Value: Sendable>(
        _ link: Link, to request: @escaping @Sendable () async throws -> Value
    ) async -> Value? {
        let answer = Answer<Value>()
        Task {
            answer.value = try? await request()
            answer.hasCome = true
        }
        await waitForData(link) { answer.hasCome }

        return answer.value
    }

    private func waitForData(_ link: Link, until isReady: @MainActor () -> Bool) async {
        while !isReady(), isCurrent(link), ContinuousClock.now < link.deadline {
            try? await Task.sleep(for: DATA_WAIT_INTERVAL)
        }
    }
}
