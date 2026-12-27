import Foundation
import WalletContext

public enum Deeplink {
    case tonConnect2(requestLink: String)
    case walletConnect(requestLink: String)
    case agent
    case agentNews(eventId: Int)
    case agentDigest(id: String)
    case invoice(address: String, amount: BigInt?, comment: String?, binaryPayload: String?, token: String?, jetton: String?, stateInit: String?)
    case send(chain: ApiChain, address: String, amount: BigInt?, comment: String?, binaryPayload: String?, tokenId: String?, stateInit: String?)
    case swap(from: String?, to: String?, amountIn: Double?)
    case buyWithCard
    case sellOnCard
    case sell(Sell)
    case stake
    case multisend
    case portfolio
    case market
    case futures
    case mintCard
    case url(url: URL, title: String?, injectDappConnect: Bool)
    case transfer
    case receive
    case explore(siteHost: String?)
    case tokenId(tokenId: String)
    case tokenAddress(chain: ApiChain, tokenAddress: String)
    case transaction(chain: ApiChain, txId: String)
    /// What a button of a token's screen opens. `identifier` names the token as `LinkTokenName` reads it.
    case tokenAction(action: TokenAction, identifier: String)
    case nftAddress(nftAddress: String)
    case view(network: ApiNetwork, addressOrDomainByChain: [String: String])
    case settings(section: AppSettingsSection?)
    /// UI tests: `mtw://e2e-unlock?passcode=…&next=…`, parsed in DEBUG builds only.
    /// `next` is a link opened once the app is unlocked.
    case e2eUnlock(passcode: String, next: URL?)
    /// UI tests: `mtw://e2e-reset-provider-terms`, parsed in DEBUG builds only.
    case e2eResetProviderTerms
    /// UI tests: `mtw://e2e-scan-result?data=…`, parsed in DEBUG builds only.
    /// The next QR scanner that opens returns `data` as its scan.
    case e2eScanResult(data: String)
    /// UI tests: `mtw://e2e-send-token?account=…&token=…&amount=…&recipient=…&comment=…`, parsed in DEBUG builds only.
    /// Runs the Send Token shortcut; `account` is an account id or a 0-based index in the account order.
    case e2eSendToken(account: String?, tokenId: String?, amount: Double?, recipient: String?, comment: String?)
    /// UI tests: `mtw://e2e-fake-ledger`, parsed in DEBUG builds only.
    /// Until the app stops, Ledger screens connect to the fake Ledger of `tests/fakeLedger` instead of Bluetooth.
    case e2eFakeLedger
    /// UI tests: `mtw://e2e-year-recap-date?date=2026-12-26`, parsed in DEBUG builds only.
    /// The year recap takes this day of the device's time zone for today, after a relaunch too.
    case e2eYearRecapDate(Date)
}

public extension Deeplink {
    enum TokenAction: String, Sendable {
        case send
        case receive
        case fund
        case buy
        case sell
        case swap
        case stake
        case long
        case short
    }

    var isAllowedFromExploreSearchBar: Bool {
        switch self {
        case .url, .e2eUnlock, .e2eResetProviderTerms, .e2eScanResult, .e2eSendToken, .e2eFakeLedger, .e2eYearRecapDate:
            false
        default:
            true
        }
    }
}
