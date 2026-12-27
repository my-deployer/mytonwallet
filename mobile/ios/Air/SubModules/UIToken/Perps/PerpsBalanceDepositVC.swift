import Perception
import SwiftUI
import UIComponents
import UIKit
import WalletContext
import WalletCore

/// The amount is always the USDC credit. The SDK quotes the wallet debit in the selected asset.
@MainActor public final class PerpsBalanceDepositVC: WViewController, TokenSelectionVCDelegate {
    private let account: MAccount
    private let canDeposit: () -> Bool
    private let store: PerpsStore
    private let authorize: (ApiPerpsBalanceDepositQuote, UIViewController) async throws -> Void
    private var input = TradeAmountInput()
    private var token = PerpsSDKAdapter.usdc
    private var quote: ApiPerpsBalanceDepositQuote?
    private var quoteTask: Task<Void, Never>?
    private var message: String?
    private var isWaitingForEligibility = false
    private var isPreparing = false
    private lazy var entry = PerpsAmountEntryView(onContinue: { [weak self] in self?.review() })

    public init(account: MAccount, store: PerpsStore, canDeposit: @escaping () -> Bool,
                authorize: @escaping (ApiPerpsBalanceDepositQuote, UIViewController) async throws -> Void) {
        self.account = account
        self.canDeposit = canDeposit
        self.store = store
        self.authorize = authorize
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    public override func viewDidLoad() {
        super.viewDidLoad()
        title = lang("PerpsDeposit")
        view.backgroundColor = .air.headerBackground
        configureNavigationItemWithTransparentBackground()
        navigationItem.backButtonDisplayMode = .minimal
        navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .close, primaryAction: UIAction { [weak self] _ in
            self?.dismiss(animated: true)
        })
        entry.install(in: view)
        entry.amountField.onChange = { [weak self] input in
            guard let self, self.input != input else { return }
            self.input = input
            estimate()
        }
        entry.method.addAction(UIAction { [weak self] _ in self?.chooseToken() }, for: .touchUpInside)
        observe { [weak self] in
            guard let self else { return }
            if isWaitingForEligibility && canDeposit() {
                estimate()
            } else {
                render()
            }
        }
        Task { [store, account] in await store.loadDepositAssets(accountId: account.id) }
    }

    private var tokens: [ApiToken] {
        // A token that pays through a route pays for orders alone
        let assets = store.depositAssets(accountId: account.id).filter { !$0.isRoute }
        return [PerpsSDKAdapter.usdc] + assets.compactMap(PerpsSDKAdapter.walletToken).filter {
            $0.tokenId != PerpsSDKAdapter.usdc.tokenId && account.byChain[$0.chain.rawValue] != nil
        }
    }

    private func chooseToken() {
        guard !isPreparing, tokens.count > 1, presentedViewController == nil else { return }
        let picker = TokenSelectionVC(showOnlyMyAssets: true, myAssetsDisplayMode: .swap, title: lang("Pay With"), delegate: self,
                                      isModal: true, onlySupportedChains: false, allowedTokenIds: Set(tokens.map(\.tokenId)), isTokenTrade: true)
        present(WNavigationController(rootViewController: picker), animated: true)
    }

    public func didSelect(token: MTokenBalance) { select(token.tokenId) }
    public func didSelect(token: ApiToken) { select(token.tokenId) }

    private func select(_ id: String) {
        dismiss(animated: true)
        guard let next = tokens.first(where: { $0.tokenId == id }), token.tokenId != id else { return }
        token = next
        estimate()
    }

    private var amount: String {
        bigIntToDoubleString(input.amount(decimals: 6), decimals: 6)
    }

    private func estimate() {
        quoteTask?.cancel()
        quote = nil
        message = nil
        let hasAmount = input.amount(decimals: 6) > 0
        isWaitingForEligibility = hasAmount && !canDeposit()
        render()
        guard hasAmount, !isWaitingForEligibility else { return }
        quoteTask = Task { [weak self] in
            do {
                try await Task.sleep(for: .milliseconds(300))
                guard let self else { return }
                let next = try await store.client.prepareBalanceDeposit(account.id, amount, token, false)
                try Task.checkCancellation()
                quote = next
                render()
            } catch {
                guard !Task.isCancelled, let self else { return }
                message = PerpsFormatting.error(error)
                render()
            }
        }
    }

    private func render() {
        let hasAmount = input.amount(decimals: 6) > 0
        entry.amountField.configure(input: input, decimals: 6, prefix: "", suffix: " USDC", hasAmount: hasAmount)
        entry.amountField.showsClearButton = true
        entry.keypad.updateDelete(isEnabled: !input.text.isEmpty)
        entry.conversion.update(text: lang("You Receive"), isTokenAmount: false, isStale: false, isEnabled: true, animated: false)
        entry.method.setTitle(lang("You Pay"), color: .label, selectable: tokens.count > 1, animated: false)
        entry.method.update(token: token, currency: nil, amountText: quote?.source.amount ?? "—",
                            symbolText: token.symbol, isStale: hasAmount && quote == nil && message == nil, animated: false)
        let destination = quote.map { " · " + formatStartEndAddress($0.address) } ?? ""
        let eligible = canDeposit()
        entry.notice.text = eligible ? message ?? (account.displayName + " · Hyperliquid" + destination) : lang("PerpsUnavailable")
        entry.button.update(configuration: .init(title: .text(lang(message == nil ? "Continue" : "Retry")),
                                                  isEnabled: eligible && hasAmount && !isPreparing && (quote != nil || message != nil),
                                                  showLoading: eligible && hasAmount && message == nil && (quote == nil || isPreparing)),
                            tintColor: AirTintColor, animated: false)
        entry.setNeedsLayout()
    }

    private func review() {
        guard !isPreparing, canDeposit() else { return }
        guard let preview = quote, message == nil else { estimate(); return }
        isPreparing = true
        entry.isUserInteractionEnabled = false
        render()
        Task {
            defer {
                isPreparing = false
                entry.isUserInteractionEnabled = true
                render()
            }
            do {
                let final = try await firmQuote()
                guard canDeposit(), viewIfLoaded?.window != nil, navigationController?.topViewController === self else { return }
                quote = final
                let data = DepositReviewData(quote: final, isUpdated: preview.source.amount != final.source.amount)
                let review = DepositReviewVC(data: data, accountName: account.displayName, onConfirm: confirm)
                navigationController?.pushViewController(review, animated: true)
            } catch {
                message = PerpsFormatting.error(error)
                quote = nil
            }
        }
    }

    private func firmQuote() async throws -> ApiPerpsBalanceDepositQuote {
        let final: ApiPerpsBalanceDepositQuote
        if let quote, quote.id != nil, !quote.isExpired {
            final = quote
        } else {
            final = try await store.client.prepareBalanceDeposit(account.id, amount, token, true)
        }
        guard final.id?.isEmpty == false, !final.isExpired, final.networkFee != nil,
              final.credit.optionalAmount == input.amount(decimals: 6),
              account.byChain["arbitrum"]?.address.caseInsensitiveCompare(final.address) == .orderedSame,
              final.source.tokenId == token.tokenId, final.source.chain == token.chain,
              token.tokenId == PerpsSDKAdapter.usdc.tokenId || final.depositAddress?.isEmpty == false else {
            throw PerpsError.invalidResponse
        }
        return final
    }

    private func confirm(on screen: DepositReviewVC, request: PerpsOrderReviewRequest) async {
        var data = screen.state.data
        data.status = .ready
        data.isUpdated = false
        do {
            guard canDeposit() else { throw PerpsError.unavailable }
            if data.quote.isExpired {
                data.quote = try await firmQuote()
                data.isUpdated = true
            } else {
                try await authorize(data.quote, screen)
            }
        } catch {
            data.status = .unavailable(PerpsFormatting.error(error))
            // The SDK consumes a quote on submission, including a rejected payment.
            if quote?.id == data.quote.id { estimate() }
        }
        if screen.state.update(data: data, for: request), data.isUpdated, screen.navigationController?.topViewController === screen {
            quote = data.quote
            render()
        }
    }
}

final class PerpsAmountEntryView: NativeTradeEntryView {
    let button: NativeTradeContinueButton
    let notice = UILabel()

    init(prefix: String = "futures_deposit", onContinue: @escaping () -> Void) {
        button = NativeTradeContinueButton(action: onContinue)
        super.init(method: TradePaymentControl(isBuying: true), controls: button, keypadAccessibilityPrefix: prefix)
        amountField.accessibilityLabel = lang("You Receive") + ", USDC"
        amountField.accessibilityIdentifier = prefix + "_amount"
        button.button.accessibilityIdentifier = prefix + "_continue"
        method.accessibilityIdentifier = prefix + "_payment"
        conversion.isSelectable = false
        notice.numberOfLines = 0
        notice.font = WTypography.uiFont(.footnote)
        notice.textColor = .air.secondaryLabel
        amountCard.addSubview(notice)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func layoutSubviews() {
        super.layoutSubviews()
        let width = max(1, bounds.width - 48)
        let height = notice.text == nil ? 0 : notice.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        let layout = NativeTradeLayout(size: bounds.size, bottomSafeArea: safeAreaInsets.bottom, navigationBarSpace: 64,
                                      feeHeight: 0, impactHeight: 0, hintHeight: height)
        layoutEntry(layout)
        placeInCard(notice, CGRect(x: 24, y: layout.footerTop, width: width, height: height))
    }
}

private extension ApiPerpsBalanceDepositQuote {
    var isExpired: Bool { (expiresAt ?? 0) <= Int64(Date().timeIntervalSince1970 * 1_000) }

    var credit: TokenAmount { PerpsFormatting.parseAmount(receiveAmount, in: PerpsFormatting.hyperliquidUsdc) }
}

public extension PerpsWithdrawalConfirmationHeader {
    init(deposit: ApiPerpsBalanceDepositQuote) {
        self.init(amount: deposit.credit, title: lang("PerpsToFuturesBalance"), accessibilityPrefix: "futures_deposit_authentication")
    }
}

private struct DepositReviewData: PerpsReviewData {
    var quote: ApiPerpsBalanceDepositQuote
    var status: PerpsOrderReviewDisplayData.Status = .ready
    var isUpdated = false
}

private final class DepositReviewVC: WViewController {
    let state: PerpsReviewState<DepositReviewData>
    private let accountName: String

    init(data: DepositReviewData, accountName: String,
         onConfirm: @escaping (DepositReviewVC, PerpsOrderReviewRequest) async -> Void) {
        self.accountName = accountName
        weak var screen: DepositReviewVC?
        state = PerpsReviewState(data: data) { request in
            guard let screen else { return }
            Task { await onConfirm(screen, request) }
        }
        super.init(nibName: nil, bundle: nil)
        screen = self
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = lang("PerpsDeposit")
        view.backgroundColor = .air.headerBackground
        configureNavigationItemWithTransparentBackground()
        navigationItem.backButtonDisplayMode = .minimal
        navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .close, primaryAction: UIAction { [weak self] _ in
            self?.navigationController?.dismiss(animated: true)
        })
        let content = addHostingController(DepositReviewView(state: state, accountName: accountName))
        let footer = addHostingController(PerpsReviewFooter(state: state, accessibilityIdentifier: "futures_deposit_confirm"))
        AssetDetailsView.prepare(content)
        AssetDetailsView.prepare(footer)
        AssetDetailsView(sections: [content.view], footer: footer.view, background: .air.headerBackground).install(in: view)
        addCustomNavigationBarBackground(color: .air.headerBackground)
    }
}

private struct DepositReviewView: View {
    let state: PerpsReviewState<DepositReviewData>
    let accountName: String

    var body: some View {
        WithPerceptionTracking {
            let quote = state.data.quote
            VStack(spacing: 20) {
                PerpsWithdrawalSummaryView(amount: quote.credit, caption: lang("You Receive"), format: .init(maxDecimals: 6),
                                           accessibilityPrefix: "futures_deposit_review")
                if case .unavailable(let message) = state.data.status {
                    TradeNoticeView(title: "", message: message, isWarning: true)
                } else if state.data.isUpdated {
                    TradeNoticeView(title: "", message: lang("PerpsBalanceDepositUpdated"), isWarning: false)
                }
                InsetSection(dividersTrailingInset: 16, horizontalPadding: 0) {
                    row("You Pay", quote.source.amount + " " + quote.source.symbol)
                    if let fee = quote.bridgeFee {
                        row("PerpsBridgeFee", fee + " USDC")
                    }
                    if let fee = quote.networkFee {
                        let amount = fee.amount + " " + fee.symbol
                        row("Network Fee", fee.isMaximum == true ? L10n.upToAmount(amount: amount) : amount)
                    }
                    row("PerpsBalance", accountName + " · Hyperliquid", address: quote.address)
                }
                if let address = quote.depositAddress {
                    InsetSection(dividersTrailingInset: 16, horizontalPadding: 0) {
                        row("Network", quote.source.chain.title)
                        if let contract = quote.source.tokenAddress { row("Contract Address", contract) }
                        row("Receiving Address", address)
                        if let memo = quote.depositMemo { row("Memo", memo) }
                    }
                }
            }
            .padding(.bottom, 4)
        }
    }

    private func row(_ label: String, _ value: String, address: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: lang(label)).textStyle(.footnote).foregroundStyle(Color.air.secondaryLabel)
            Text(verbatim: value).textStyle(.body, content: .technical).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            if let address {
                Text(verbatim: address).textStyle(.footnote, content: .technical).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }
}
