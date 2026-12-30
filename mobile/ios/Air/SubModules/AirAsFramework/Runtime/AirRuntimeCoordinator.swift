import UIKit
import SwiftUI
import UserNotifications
import UIDapp
import UIHome
import UIInAppBrowser
import UIComponents
import UIAgent
#if DEBUG
import Ledger
import UIQRScan
#endif
import UniversalSearchFeature
import WalletContext
import WalletCore

private let log = Log("AirRuntimeCoordinator")
/// How long a futures link or notification waits for the live config from when the app could first open it. When the
/// config request fails, the next one comes minutes later, and Futures would then open over whatever the user went on
/// to do.
private let futuresConfigWait: Duration = .seconds(15)

@MainActor
final class AirRuntimeCoordinator: NSObject {
    private lazy var deeplinkHandler = DeeplinkHandler(deeplinkNavigator: self)
    private let lockCoordinator = AirAppLockCoordinator()
    private lazy var startupCoordinator = AirStartupCoordinator(lockCoordinator: lockCoordinator)
    private let tokenLinkRouter = TokenLinkRouter()
    private var universalSearchIndexService: UniversalSearchIndexService?

    private var nextDeeplink: (deeplink: Deeplink, source: DeeplinkOpenSource)?
    /// Until when the futures link waiting in `nextDeeplink` may open once the tabs take the live config. Set when the
    /// app could first open it, and kept by a later unlock.
    private var futuresLinkConfigDeadline: ContinuousClock.Instant?
    private weak var futuresLinkBrowserSheet: UIPresentationController?
    private var isDismissingFuturesBrowser = false
    private var nextNotification: UNNotification?
    /// A Futures notification whose wallet is already current. It waits for the live config until `configDeadline`, which
    /// is nil once the config came in time and only the unlock is left.
    private var nextFuturesPush: (accountId: String, coin: String?, configDeadline: ContinuousClock.Instant?)?
    private var nextSystemActions: [AirSystemAction] = []
    private var _isWalletReady = false
    private var didSchedulePushPermissionRequest = false
    private var startupImportError: Error?

    #if DEBUG
    private var isProviderTermsResetPending = false
    @AppStorage("debug_displayLogOverlay") private var displayLogOverlayEnabled = false
    #endif

    override init() {
        super.init()
        lockCoordinator.onUnlock = { [weak self] in
            TonConnectTrace.record("app unlocked")
            self?.startupCoordinator.resolveInitialRouteIfPossible()
            self?.flushPendingActionsIfPossible()
            self?.presentStartupImportErrorIfNeeded()
            RootStateCoordinator.shared.rootHostViewController
                .descendantViewController(of: AdaptiveRootViewController.self)?
                .offerRequiredUpdate()
        }
        WalletCoreData.addImmediately(eventObserver: self)
    }

    func start() {
        PushNotificationCategoryRegistry.register()
        WalletContextManager.delegate = self
        if #available(iOS 18.4, *) {
            TokenSpotlightIndexer.shared.start()
        }
        TonConnect.shared.start()
        StartupTrace.mark("splash.tonConnect.start")
        WalletConnect.shared.start()
        StartupTrace.mark("splash.walletConnect.start")
        InAppBrowserSupport.shared.start()
        StartupTrace.mark("splash.inAppBrowserSupport.start")
        Api.prepare(on: RootStateCoordinator.shared.rootHostViewController)
        StartupTrace.mark("splash.api.prepare")
        OperationsActivityController.shared.start()
        OperationResultToasts.shared.start()
        OperationPushController.shared.start()
        #if DEBUG
        setDisplayLogOverlayEnabled(displayLogOverlayEnabled)
        DemoBubble.start()
        #endif
    }

    func beginLaunch() {
        startupCoordinator.beginLaunch()
    }

    func walletCoreBootstrapDidFinish() async {
        #if DEBUG && targetEnvironment(simulator)
        startupImportError = await AppWalletsExport.runStartupImportIfConfigured()
        #endif
        
        #if HOME_FRAME_PROBE
        await AccountStore.loadViewFixture()
        #endif
        AgentNewsNotificationSettings.shared.start()
        await RootStateCoordinator.shared.prepareActiveRoot()
        startupCoordinator.walletCoreBootstrapDidFinish()
        presentStartupImportErrorIfNeeded()
    }

    func lockApp(animated: Bool) {
        lockCoordinator.lockApp(animated: animated)
    }

    // Queued deeplinks/notifications/system actions are intentionally kept: events may arrive
    // before `soarIntoAir` resets the coordinator (e.g. a cold-start deeplink) and must survive
    // until the wallet is ready and unlocked.
    func reset() {
        AgentNewsNotificationSettings.shared.stop()
        TonConnect.shared.suspendRequests(discardingQueued: true)
        _isWalletReady = false
        if #available(iOS 18.4, *) {
            TokenSpotlightIndexer.shared.setWalletReady(false)
        }
        AgentEntryPoint.setWalletReady(false)
        universalSearchIndexService?.setWalletReady(false)
        didSchedulePushPermissionRequest = false
        startupImportError = nil
        lockCoordinator.reset()
    }

    private func presentStartupImportErrorIfNeeded() {
        guard let error = startupImportError else { return }
        guard lockCoordinator.isAppUnlocked else { return }
        guard topViewController() != nil else { return }
        startupImportError = nil
        AppActions.showError(error: error)
    }

    func handle(url: URL, source: DeeplinkOpenSource = .generic) -> Bool {
        handleUrl(url, source: source)
    }

    private func handleUrl(_ url: URL, source: DeeplinkOpenSource) -> Bool {
        TonConnectTrace.record("url received \(url.scheme ?? "?")://\(url.host ?? "") source=\(source)")
        let isHandled = deeplinkHandler.handle(url, source: source)
        if !isHandled {
            TonConnectTrace.record("url not handled")
        }
        return isHandled
    }

    func handle(notification: UNNotification) {
        handleNotification(notification)
    }

    func handle(systemAction: AirSystemAction) {
        nextFuturesPush = nil
        if isWalletReady, lockCoordinator.isAppUnlocked {
            perform(systemAction)
        } else {
            nextSystemActions.append(systemAction)
        }
    }

    private func flushPendingActionsIfPossible() {
        guard _isWalletReady, lockCoordinator.isAppUnlocked else { return }

        // Before the queued deeplink, so a request that arrived while locked is shown before its wake placeholder
        TonConnect.shared.resumeRequests()

        if let nextDeeplink {
            if nextDeeplink.deeplink.tonConnectRequestLink != nil {
                TonConnectTrace.record("dispatches the queued TON Connect deeplink")
            }
            DispatchQueue.main.async {
                self.openNextDeeplink()
            }
        }
        if nextFuturesPush != nil {
            DispatchQueue.main.async {
                self.openNextFuturesPush()
            }
        }
        if let nextNotification {
            self.nextNotification = nil
            DispatchQueue.main.async {
                self.handleNotification(nextNotification)
            }
        }
        if !nextSystemActions.isEmpty {
            let actions = nextSystemActions
            nextSystemActions.removeAll()
            DispatchQueue.main.async {
                for action in actions {
                    self.perform(action)
                }
            }
        }
    }

    private func perform(_ systemAction: AirSystemAction) {
        guard AccountStore.account != nil else { return }

        switch systemAction {
        case let .search(query):
            AppActions.showSearch(query: query)
        case .scanQR:
            AppActions.scanAndHandleQR(accountContext: AccountContext(source: .current))
        case let .openReceive(accountId, chain):
            Task {
                await openReceive(accountId: accountId, chain: chain)
            }
        case let .openToken(accountId, tokenId):
            Task {
                await openToken(accountId: accountId, tokenId: tokenId)
            }
        case let .sendToken(accountId, recipient, tokenId, amount, comment):
            Task {
                await sendToken(
                    accountId: accountId,
                    recipient: recipient,
                    tokenId: tokenId,
                    amount: amount,
                    comment: comment
                )
            }
        }
    }

    private func openReceive(accountId: String?, chain chainRawValue: String?) async {
        let account: MAccount

        if let accountId, accountId != AccountStore.accountId {
            do {
                account = try await AccountStore.activateAccount(accountId: accountId)
            } catch {
                return
            }
        } else if let currentAccount = AccountStore.account {
            account = currentAccount
        } else {
            return
        }

        let requestedChain = chainRawValue.flatMap(ApiChain.init(rawValue:))
        let chain = account.supports(chain: requestedChain) ? requestedChain : nil
        AppActions.showReceive(accountContext: AccountContext(source: .current), chain: chain)
    }

    private func openToken(accountId: String?, tokenId: String) async {
        guard await activateAccountIfNeeded(accountId: accountId) != nil else { return }
        var token = TokenStore.getToken(tokenId: tokenId) ?? ApiChain.allCases.first(where: { $0.nativeToken.tokenId == tokenId })?.nativeToken
        if token == nil, #available(iOS 18.4, *) {
            token = await TokenSpotlightStore.shared.entities().first { $0.id == tokenId }?.apiTokenFallback
        }
        guard let token else { return }
        AppActions.showToken(accountSource: .current, token: token, isInModal: false)
    }

    private func sendToken(
        accountId: String?,
        recipient: AirSendTokenRecipient?,
        tokenId: String?,
        amount: Double?,
        comment: String?
    ) async {
        guard let account = await activateAccountIfNeeded(accountId: accountId) else { return }

        let accountContext = accountId == nil
            ? AccountContext(source: .current)
            : AccountContext(accountId: account.id)
        let selectedToken = tokenId
            .flatMap(TokenStore.getToken(tokenId:))
            .flatMap { account.supports(chain: $0.chain) ? $0 : nil }
        let recipientToken = tokenForRecipient(recipient, senderAccount: account, selectedToken: selectedToken, accountContext: accountContext)
        let amountToken = selectedToken ?? amount.flatMap { _ in bestToken(accountContext: accountContext) }
        let amountValue = amount
            .flatMap { $0 > 0 ? $0 : nil }
            .flatMap { amount in amountToken.map { doubleToBigInt(amount, decimals: $0.decimals) } }
        let prefilledToken = selectedToken ?? (amountValue == nil ? recipientToken : amountToken)
        let address = addressOrDomain(for: recipient, token: prefilledToken)

        AppActions.showSend(
            accountContext: accountContext,
            prefilledValues: SendPrefilledValues(
                address: address,
                amount: amountValue,
                token: prefilledToken?.tokenId,
                commentOrMemo: comment?.nilIfEmpty, requiresPasscode: true
            )
        )
    }

    private func tokenForRecipient(
        _ recipient: AirSendTokenRecipient?,
        senderAccount: MAccount,
        selectedToken: ApiToken?,
        accountContext: AccountContext
    ) -> ApiToken? {
        guard let recipient else { return nil }

        if let selectedToken {
            return selectedToken
        }

        switch recipient.kind {
        case .account:
            guard let accountId = recipient.accountId, let recipientAccount = AccountStore.accountsById[accountId] else {
                return nil
            }
            if let bestToken = bestToken(accountContext: accountContext), recipientAccount.supports(chain: bestToken.chain) {
                return bestToken
            }
            return senderAccount.supportedChains
                .first { recipientAccount.supports(chain: $0) }
                .map(TokenStore.getNativeToken(chain:))
        case .savedAddress:
            guard let chain = recipient.chain.flatMap(ApiChain.init(rawValue:)), senderAccount.supports(chain: chain) else {
                return nil
            }
            return TokenStore.getNativeToken(chain: chain)
        case .rawAddressOrDomain:
            return nil
        }
    }

    private func addressOrDomain(for recipient: AirSendTokenRecipient?, token: ApiToken?) -> String? {
        guard let recipient else { return nil }

        switch recipient.kind {
        case .account:
            guard
                let accountId = recipient.accountId,
                let token,
                let account = AccountStore.accountsById[accountId],
                account.supports(chain: token.chain)
            else {
                return nil
            }
            return account.getAddress(chain: token.chain)?.nilIfEmpty
        case .savedAddress:
            guard
                let addressOrDomain = recipient.addressOrDomain?.nilIfEmpty,
                let chain = recipient.chain.flatMap(ApiChain.init(rawValue:))
            else {
                return nil
            }
            if let token, token.chain != chain {
                return nil
            }
            return addressOrDomain
        case .rawAddressOrDomain:
            return recipient.addressOrDomain?.nilIfEmpty
        }
    }

    private func activateAccountIfNeeded(accountId: String?) async -> MAccount? {
        guard let accountId, accountId != AccountStore.accountId else {
            return AccountStore.account
        }

        do {
            return try await AccountStore.activateAccount(accountId: accountId)
        } catch {
            return nil
        }
    }

    private func bestToken(accountContext: AccountContext) -> ApiToken? {
        let account = accountContext.account
        let tokenId = accountContext.walletTokenPresentation.visible
            .first(where: { !$0.isStaking })?
            .tokenId
            ?? ApiToken.defaultTokenIds(forNetwork: account.network, account: account).first
            ?? TONCOIN_TOKEN_ID
        return TokenStore.getToken(tokenId: tokenId)
    }
}

extension AirRuntimeCoordinator: WalletContextDelegate {
    func bridgeIsReady() {
        startupCoordinator.bridgeDidBecomeReady()
    }

    func walletIsReady(isReady: Bool) {
        TonConnectTrace.record("wallet ready=\(isReady)")
        _isWalletReady = isReady
        if #available(iOS 18.4, *) {
            TokenSpotlightIndexer.shared.setWalletReady(isReady)
        }
        if !isReady {
            TonConnect.shared.suspendRequests()
        }
        AgentEntryPoint.setWalletReady(isReady)
        if isReady {
            let indexService = universalSearchIndexService
                ?? UniversalSearchFeatureFactory.sharedIndexService
            universalSearchIndexService = indexService
            indexService.start()
            indexService.setWalletReady(true)
        } else {
            universalSearchIndexService?.setWalletReady(false)
        }
        if isReady {
            StartupTrace.markOnce("wallet.ready", details: "source=AirRuntimeCoordinator")
            #if DEBUG
            if isProviderTermsResetPending {
                isProviderTermsResetPending = false
                AppStorageHelper.resetProviderTerms()
            }
            #endif
            flushPendingActionsIfPossible()
            presentStartupImportErrorIfNeeded()
            if !didSchedulePushPermissionRequest {
                didSchedulePushPermissionRequest = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
                    self?.requestPushNotificationsPermission()
                }
            }
            UNUserNotificationCenter.current().delegate = self
        }
    }

    func restartApp() {
        // Restart lifecycle subscriptions with WalletCore rather than carrying
        // pending work from the previous wallet session into the next one.
        universalSearchIndexService?.stop()
        if #available(iOS 18.4, *) {
            TokenSpotlightIndexer.shared.stop()
        }
        AgentEntryPoint.setWalletReady(false)
        WalletCoreData.removeObservers()
        TonConnect.shared.suspendRequests()
        _isWalletReady = false
        StartupTrace.reset(flow: "restart-app")
        startupCoordinator.restart()
    }

    func handleDeeplink(url: URL, source: DeeplinkOpenSource) -> Bool {
        handleUrl(url, source: source)
    }

    var isWalletReady: Bool {
        _isWalletReady
    }

    var isAppUnlocked: Bool {
        lockCoordinator.isAppUnlocked
    }
}

extension AirRuntimeCoordinator: WalletCoreData.EventsObserver {
    /// `ConfigStore` posts the change of Futures availability, which the tabs and `PerpsStore` take, before this event
    func walletCore(event: WalletCoreData.Event) {
        guard case .configChanged = event else { return }
        // `WalletCoreData` drops observers added while it delivers an event, as the screens opened here add theirs
        DispatchQueue.main.async {
            if case .futures = self.nextDeeplink?.deeplink {
                self.openNextDeeplink()
            }
            self.openNextFuturesPush()
        }
    }

    /// Whether the Futures tab and `PerpsStore` took the Futures availability of the config the store holds. The cached
    /// config leaves it out, and the store holds a new config before they take it on the main queue.
    private var isFuturesAvailabilityApplied: Bool {
        guard let isEnabled = ConfigStore.shared.config?.isFuturesEnabled else { return false }
        return AppTabManager.shared.isFuturesEnabled == isEnabled && PerpsStore.shared.isSupported == isEnabled
    }

    /// Opens the link in `nextDeeplink` as it is when this runs, since a newer link may have taken its place
    private func openNextDeeplink() {
        guard let nextDeeplink else { return }
        if case .futures = nextDeeplink.deeplink, let deadline = futuresLinkConfigDeadline {
            guard deadline >= .now else {
                self.nextDeeplink = nil
                return
            }
            // The config came in time, so the link waits for the unlock alone
            if isFuturesAvailabilityApplied {
                futuresLinkConfigDeadline = nil
            }
        }
        // A link that comes before the lock screen is gone waits for `onUnlock`
        guard isWalletReady, isAppUnlocked else { return }
        if case .futures = nextDeeplink.deeplink {
            guard isFuturesAvailabilityApplied else {
                if futuresLinkConfigDeadline == nil {
                    futuresLinkConfigDeadline = .now + futuresConfigWait
                }
                return
            }
            guard !isDismissingFuturesBrowser else { return }
            guard AccountStore.account != nil, PerpsStore.shared.isSupported else {
                self.nextDeeplink = nil
                return
            }
            if let sheet = futuresLinkBrowserSheet, sheet === InAppBrowserSupport.shared.systemSheetPresentationController {
                dismissFuturesBrowser(sheet)
                return
            }
        }
        // Cleared here, as not every link clears it when it opens
        self.nextDeeplink = nil
        route(deeplink: nextDeeplink.deeplink, source: nextDeeplink.source)
    }

    private func openNextFuturesPush() {
        guard let push = nextFuturesPush else { return }
        let isExpired = push.configDeadline.map { $0 < .now } ?? false
        guard !isExpired, AccountStore.accountId == push.accountId else {
            nextFuturesPush = nil
            return
        }
        guard isFuturesAvailabilityApplied else { return }
        nextFuturesPush?.configDeadline = nil
        guard isWalletReady, isAppUnlocked else { return }
        nextFuturesPush = nil
        // The position may have closed since the notification was sent.
        let store = PerpsStore.shared
        let positionId = push.coin.flatMap { store.asset(named: $0) }.flatMap { asset in
            store.snapshots[push.accountId]?.positions.first { $0.assetId == asset.id }?.id
        }
        AppActions.showPerps(accountId: push.accountId, positionId: positionId)
    }

    private func dismissFuturesBrowser(_ sheet: UIPresentationController) {
        isDismissingFuturesBrowser = true
        // The app may lock or receive a newer link before UIKit finishes. Resume only the current pending link.
        let resume = { [weak self] in
            guard let self else { return }
            self.isDismissingFuturesBrowser = false
            if let next = self.nextDeeplink, case .futures = next.deeplink {
                self.openNextDeeplink()
            }
        }
        // A web page can already be dismissing the browser when the config arrives. The window:open bridge leaves it open.
        let browser = sheet.presentedViewController
        if browser.isBeingPresented || browser.isBeingDismissed,
           let transition = browser.transitionCoordinator,
           transition.animate(alongsideTransition: nil, completion: { _ in
               DispatchQueue.main.async { resume() }
           }) {
            return
        }
        futuresLinkBrowserSheet = nil
        sheet.presentingViewController.dismiss(animated: true, completion: resume)
    }
}

extension AirRuntimeCoordinator: DeeplinkNavigator {
    func handle(deeplink: Deeplink, source: DeeplinkOpenSource) {
        nextFuturesPush = nil
        if case .futures = deeplink {
            nextDeeplink = (deeplink, source)
            futuresLinkConfigDeadline = nil
            futuresLinkBrowserSheet = source == .inAppBrowser ? InAppBrowserSupport.shared.systemSheetPresentationController : nil
            openNextDeeplink()
            return
        }
        route(deeplink: deeplink, source: source)
    }

    private func route(deeplink: Deeplink, source: DeeplinkOpenSource) {
        // Exists to unlock the app, so it cannot wait for the unlock like other links.
        if case .e2eUnlock(let passcode, let next) = deeplink {
            // Only from outside the app: not from a QR scan or the in-app browser.
            if source == .generic {
                // Queued first, so the unlock opens it
                if let next, next.host != "e2e-unlock" {
                    _ = handleUrl(next, source: source)
                }
                lockCoordinator.e2eUnlock(passcode: passcode)
            }
            return
        }
        #if DEBUG
        if case .e2eResetProviderTerms = deeplink {
            if source == .generic {
                // The settings store has no database until the wallet is ready on a cold start.
                if isWalletReady {
                    AppStorageHelper.resetProviderTerms()
                } else {
                    isProviderTermsResetPending = true
                }
            }
            return
        }
        if case .e2eScanResult(let data) = deeplink {
            if source == .generic {
                E2EScanInjection.pendingText = data
            }
            return
        }
        if case .e2eFakeLedger = deeplink {
            if source == .generic {
                FakeLedger.enable()
            }
            return
        }
        if case .e2eYearRecapDate(let date) = deeplink {
            if source == .generic {
                E2EYearRecapDate.set(date)
            }
            return
        }
        if case .e2eSendToken(let accountReference, let tokenId, let amount, let recipient, let comment) = deeplink {
            guard source == .generic else { return }
            // Waits in the queue below until the accounts it may name by index are loaded
            if isWalletReady, isAppUnlocked {
                handle(systemAction: .sendToken(
                    accountId: accountReference.map { resolveE2EAccountId($0) },
                    recipient: recipient.map {
                        AirSendTokenRecipient(kind: .rawAddressOrDomain, addressOrDomain: $0, chain: nil, accountId: nil)
                    },
                    tokenId: tokenId,
                    amount: amount,
                    comment: comment
                ))
                return
            }
        }
        #endif
        if let requestLink = deeplink.tonConnectRequestLink {
            TonConnectTrace.record("deeplink \(TonConnectTrace.describeLink(requestLink)) walletReady=\(isWalletReady) unlocked=\(isAppUnlocked)")
        }
        tokenLinkRouter.cancelWaitingLink()
        if isWalletReady, isAppUnlocked {
            guard AccountStore.account != nil else {
                if deeplink.tonConnectRequestLink != nil {
                    TonConnectTrace.record("drops the TON Connect deeplink: no current account")
                }
                nextDeeplink = nil
                return
            }
            let accountContext = AccountContext(source: .current)
            defer { nextDeeplink = nil }

            switch deeplink {
            case .agent:
                AppActions.showAgent()
            case .agentNews(let eventId):
                AppActions.showAgentNewsChat(eventId: eventId)
            case .agentDigest(let id):
                AppActions.showAgentNewsFeed(digestId: id)

            case .invoice(address: let address, amount: let amount, comment: let comment, binaryPayload: let binaryPayload, token: let token, jetton: let jetton, stateInit: let stateInit):
                AppActions.showSend(accountContext: accountContext, prefilledValues: SendPrefilledValues(
                    address: address,
                    amount: amount,
                    token: token.map(TokenStore.resolveTokenLink),
                    jetton: jetton,
                    commentOrMemo: comment,
                    binaryPayload: binaryPayload,
                    stateInit: stateInit, requiresPasscode: true
                ))

            case .tonConnect2(requestLink: let requestLink):
                TonConnect.shared.handleDeeplink(requestLink)

            case .walletConnect(requestLink: let requestLink):
                WalletConnect.shared.handleDeeplink(requestLink, source: source)

            case .swap(from: let from, to: let to, amountIn: let amountIn):
                Task {
                    await AppActions.showSwap(
                        accountContext: accountContext,
                        defaultSellingToken: from.map(TokenStore.resolveTokenLink),
                        defaultBuyingToken: to.map(TokenStore.resolveTokenLink),
                        defaultSellingAmount: amountIn,
                        push: nil
                    )
                }

            case .buyWithCard:
                AppActions.showBuyWithCard(accountContext: accountContext, chain: nil, push: nil)

            case .sellOnCard:
                AppActions.showSell(accountContext: accountContext, tokenId: nil)

            case .sell(let cell):
                handleSell(cell)

            case .stake:
                AppActions.showEarn(accountContext: accountContext, tokenId: nil)

            case .multisend:
                AppActions.showMultisend()

            case .portfolio:
                AppActions.showPortfolio(accountContext: accountContext)

            case .market:
                AppActions.showMarket()

            case .futures:
                AppActions.showFutures()

            case .mintCard:
                AppActions.showMintCard(accountContext: accountContext)

            case .url(let url, let title, let injectDappConnect):
                AppActions.openInBrowser(url, title: title, injectDappConnect: injectDappConnect)

            case .send(chain: let chain, address: let address, amount: nil, comment: nil, binaryPayload: nil, tokenId: nil, stateInit: nil)
                where chain.isValidAddress(address):
                tokenLinkRouter.openSend(chain: chain, address: address, source: source)

            case .send(chain: _, address: let address, amount: let amount, comment: let comment, binaryPayload: let binaryPayload, tokenId: let tokenId, stateInit: let stateInit):
                AppActions.showSend(accountContext: accountContext, prefilledValues: SendPrefilledValues(
                    address: address,
                    amount: amount,
                    token: tokenId.map(TokenStore.resolveTokenLink),
                    commentOrMemo: comment,
                    binaryPayload: binaryPayload,
                    stateInit: stateInit, requiresPasscode: true
                ))

            case .transfer:
                AppActions.showSend(accountContext: accountContext, prefilledValues: .init(requiresPasscode: true))

            case .receive:
                AppActions.showReceive(accountContext: accountContext, chain: nil)

            case .explore(siteHost: let siteHost):
                if let siteHost {
                    AppActions.showExploreSite(siteHost: siteHost)
                } else {
                    AppActions.showExplore()
                }

            case .tokenId(tokenId: let tokenId):
                tokenLinkRouter.openToken(tokenId, source: source)

            case .tokenAddress(chain: let chain, tokenAddress: let tokenAddress):
                tokenLinkRouter.openToken(chain: chain, address: tokenAddress, source: source)

            case .tokenAction(action: let action, identifier: let identifier):
                tokenLinkRouter.open(action, identifier: identifier, source: source)

            case .transaction(let chain, let txId):
                AppActions.showActivityDetailsById(chain: chain, txId: txId, showError: true)

            case .nftAddress(let nftAddress):
                AppActions.showNftByAddress(nftAddress)

            case .view(let network, let addressOrDomainByChain):
                AppActions.showTemporaryViewAccount(network: network, addressOrDomainByChain: addressOrDomainByChain)

            case .settings(let section):
                AppActions.showSettings(section: section)

            case .e2eUnlock, .e2eResetProviderTerms, .e2eScanResult, .e2eSendToken, .e2eFakeLedger, .e2eYearRecapDate:
                break
            }
        } else {
            if nextDeeplink?.deeplink.tonConnectRequestLink != nil {
                TonConnectTrace.record("the queued TON Connect deeplink is replaced by a newer deeplink")
            }
            if deeplink.tonConnectRequestLink != nil {
                TonConnectTrace.record("queues the TON Connect deeplink until the wallet is ready and unlocked")
            }
            nextDeeplink = (deeplink, source)
        }
    }

    #if DEBUG
    private func resolveE2EAccountId(_ reference: String) -> String {
        let orderedAccountIds = Array(AccountStore.orderedAccountIds)
        if AccountStore.accountsById[reference] == nil, let index = Int(reference), orderedAccountIds.indices.contains(index) {
            return orderedAccountIds[index]
        }
        return reference
    }
    #endif

    func handleNotification(_ notification: UNNotification) {
        nextFuturesPush = nil
        guard isWalletReady, isAppUnlocked else {
            nextNotification = notification
            return
        }
        nextNotification = nil
        guard AccountStore.account != nil else { return }
        Task {
            try await _handleNotification(notification)
        }
    }

    private func handleSell(_ deeplinkSellData: Deeplink.Sell) {
        guard let address = deeplinkSellData.depositWalletAddress?.nilIfEmpty else {
            AppActions.showError(error: DisplayError(text: lang("$missing_offramp_deposit_address")))
            return
        }

        var tokenId: String?
        var chain: ApiChain?
        if let normalizedCode = deeplinkSellData.baseCurrencyCode?.lowercased() {
            if normalizedCode == "gram" || normalizedCode == "ton" || normalizedCode == "toncoin" {
                tokenId = TONCOIN_TOKEN_ID
                chain = .ton
            } else if let token = TokenStore.getToken(tokenId: LegacyTokenReference.resolve(normalizedCode)) {
                tokenId = token.tokenId
                chain = token.chain
            }
        }
        guard let tokenId, let chain else {
            AppActions.showError(error: DisplayError(text: lang("$unsupported_deeplink_parameter")))
            return
        }

        var amount: BigInt?
        if let baseCurrencyAmount = deeplinkSellData.baseCurrencyAmount?.nilIfEmpty,
           let token = TokenStore.getToken(tokenId: tokenId) {
            let parsedAmount = amountValue(baseCurrencyAmount, digits: token.decimals)
            if parsedAmount == 0 {
                log.error("Unable to parse amount '\(baseCurrencyAmount)'")
            } else {
                amount = parsedAmount
            }
        }

        let depositWalletAddressTag = deeplinkSellData.depositWalletAddressTag?.nilIfEmpty
        assert(depositWalletAddressTag != nil)

        let savedAddress = SavedAddress(name: "MoonPay Off-Ramp", address: address, chain: chain)
        AccountContext(source: .current).savedAddresses.save(savedAddress, addOnly: true)

        AppActions.showSend(accountContext: AccountContext(source: .current), prefilledValues: .init(
            mode: .sellToMoonpay,
            address: address,
            amount: amount,
            token: tokenId,
            commentOrMemo: depositWalletAddressTag, requiresPasscode: true
        ))
    }

    @MainActor private func _handleNotification(_ notification: UNNotification) async throws {
        if let operationId = OperationPush.action.operationId(in: notification.request.content.userInfo) {
            try await OperationPushController.shared.open(operationId: operationId)
            return
        }
        let payload = PushNotificationPayload(userInfo: notification.request.content.userInfo)
        if let threadId = payload.agentSupportThreadId {
            AppActions.showAgentThread(threadId: threadId)
            return
        }
        let accountId = payload.address.flatMap { address in
            let isFutures = payload.action?.isFutures == true
            let chain: ApiChain = isFutures ? .arbitrum : payload.chain
            return AccountStore.orderedAccounts.first { account in
                if chain.isEvm && account.network != .mainnet { return false }
                guard let accountAddress = account.getAddress(chain: chain) else { return false }
                // EVM addresses are hex and arrive in pushes lowercased, as the backend keys them
                return chain.isEvm
                    ? accountAddress.caseInsensitiveCompare(address) == .orderedSame
                    : accountAddress == address
            }?.id
        }

        if payload.action == .openUrl {
            try await handleOpenUrlNotification(payload, accountId: accountId)
            return
        }

        guard let accountId else { return }
        switch payload.action {
        case .nativeTx, .swap:
            if payload.chain.isSupported, let txId = payload.txId {
                AppActions.showAnyAccountTx(accountId: accountId, chain: payload.chain, txId: txId, showError: false)
            }
        case .jettonTx:
            if payload.chain.isSupported, let txId = payload.txId {
                AppActions.showAnyAccountTx(accountId: accountId, chain: payload.chain, txId: txId, showError: false)
            } else if let tokenId = payload.tokenId {
                try await AccountStore.activateAccount(accountId: accountId)
                AppActions.showTokenByTokenId(tokenId)
            }
        case .staking:
            if let stakingId = payload.stakingId {
                try await AccountStore.activateAccount(accountId: accountId)
                AppActions.showEarn(accountContext: AccountContext(accountId: accountId), tokenId: stakingId)
            }
        case .mfaRecovery:
            let context = AccountContext(accountId: accountId)
            guard context.account.type == .mnemonic else { return }
            try await AccountStore.activateAccount(accountId: accountId)
            AppActions.showMfaRecovery(accountContext: context)
        case .expiringDns:
            try await AccountStore.activateAccount(accountId: accountId)
            if let domainAddress = payload.domainAddress {
                AppActions.showRenewDomain(accountSource: .accountId(accountId), nftsToRenew: [domainAddress])
            }
        case .perpsLiquidation, .perpsLiquidationWarning:
            try await AccountStore.activateAccount(accountId: accountId)
            // Both would open Futures on the same config
            if case .futures = nextDeeplink?.deeplink {
                nextDeeplink = nil
            }
            nextFuturesPush = (accountId, payload.coin, .now + futuresConfigWait)
            openNextFuturesPush()
        case .yearRecap:
            let route = YearRecapPushRoute(pushAccountId: accountId, currentAccountId: AccountStore.accountId)
            try await AccountStore.activateAccount(accountId: accountId)
            if route == .home {
                // A form of the wallet before must not stay open to send from this one
                currentRootContainerRouter().discardSearch()
                AppActions.showHome(popToRoot: true)
            }
            await AccountContext(accountId: accountId).openYearRecapFromPush()
        default:
            break
        }
    }

    private func handleOpenUrlNotification(_ payload: PushNotificationPayload, accountId: String?) async throws {
        guard let url = payload.url else { return }
        if let accountId {
            try await AccountStore.activateAccount(accountId: accountId)
        }
        if deeplinkHandler.handle(url) {
            return
        }
        if payload.isExternal || url.isTelegramURL {
            await UIApplication.shared.open(url)
        } else {
            AppActions.openInBrowser(url, title: payload.title, injectDappConnect: true)
        }
    }
}

extension AirRuntimeCoordinator: UNUserNotificationCenterDelegate {
    private func requestPushNotificationsPermission() {
        Task { _ = try? await requestPushNotificationPermission() }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        handleNotification(response.notification)
    }

    /// Only a push asking to finish an operation that may still wait for the user shows while the app is in the
    /// foreground
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        guard let operationId = OperationPush.action.operationId(in: notification.request.content.userInfo),
              OperationPushController.shared.shouldPresentActionPush(operationId: operationId) else { return [] }
        return [.banner, .list, .sound]
    }
}

private extension Deeplink {
    var tonConnectRequestLink: String? {
        if case .tonConnect2(let requestLink) = self {
            return requestLink
        }
        return nil
    }
}
