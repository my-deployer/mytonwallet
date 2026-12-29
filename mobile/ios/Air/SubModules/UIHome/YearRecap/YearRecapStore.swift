import Foundation
import Perception
import UIKit
import WalletContext
import WalletCore

/// In seconds. The app's launch and a swipe through the wallets go first.
private let FIRST_PAUSE: TimeInterval = 2
/// After a request that failed, and each failure makes the next pause longer
private let FAILURE_PAUSE: TimeInterval = 5
private let LONGEST_PAUSE: TimeInterval = 10 * 60
/// The shortest pause before a recap that is being counted is asked about again. The backend counts one in seconds.
private let SHORTEST_PENDING_PAUSE: TimeInterval = 5

/// The recaps the backend has counted for the wallets that were current since the launch. The backend counts a recap ahead of the request,
/// and all that the stories show comes in its one answer, so nothing here reads what a wallet did. A recap that is not counted yet is counted after the request, and is asked about again while
/// the wallet stays current, when the app comes back to the screen and on the backend's push about it.
@MainActor @Perceptible
final class YearRecapStore: WalletCoreData.EventsObserver {
    struct Entry {
        let recap: ApiYearRecap
        /// What the wallet showed amounts in when the recap came
        let baseCurrency: MBaseCurrency
        /// The wallet's addresses by chain, as its account id can come back for another wallet
        let addresses: [String: String]
    }

    private struct OpenedStories {
        let accountId: String
        weak var controller: UIViewController?
    }

    static let shared = YearRecapStore()

    /// The year to look back on now, or nil when there is none
    private(set) var year = yearRecapYear()
    /// Kept here as a change of the config is not observed by itself
    private(set) var isCapsuleEnabled = ConfigStore.shared.isEnabled(.yearRecapCapsule)
    private var entries: [String: Entry] = [:]
    @PerceptionIgnored private var loadingAccountIds: Set<String> = []
    /// The wallets with no recap to show until the next launch, as the backend gives them none
    @PerceptionIgnored private var closedAccountIds: Set<String> = []
    /// The stories opened last, which do not open a second time over themselves
    private var opened: OpenedStories?
    /// The wallets whose next request is not to wait out its pause
    @PerceptionIgnored private var hurriedAccountIds: Set<String> = []

    private init() {
        WalletCoreData.add(eventObserver: self)
        let center = NotificationCenter.default
        center.addObserver(forName: UIApplication.significantTimeChangeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.year = yearRecapYear()
                self?.settleCurrentAccount()
            }
        }
        // A recap that was being counted when the app left the screen may be counted by now
        center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                if let accountId = AccountStore.accountId { self?.hurry(accountId) }
                self?.settleCurrentAccount()
            }
        }
    }

    func entry(of account: MAccount) -> Entry? {
        entries[account.id].flatMap { $0.recap.year == year && $0.addresses == account.addressByChain ? $0 : nil }
    }

    /// Asks the backend for the recap of the context's wallet until it is counted. A failure is tried again while the wallet is current.
    func load(_ context: AccountContext) async {
        let id = context.accountId
        guard entry(of: context.account) == nil, !closedAccountIds.contains(id), loadingAccountIds.insert(id).inserted else { return }
        defer { loadingAccountIds.remove(id) }

        var pause = FIRST_PAUSE, failurePause = FAILURE_PAUSE
        while true {
            await wait(pause, accountId: id)
            guard context.isCurrent, let year = context.yearRecapYear else { return }
            let addresses = context.account.addressByChain
            let answer = try? await Api.fetchYearRecap(accountId: id, year: year)
            // The answer goes by the account id, which can hold another wallet by now. That wallet is asked about anew, and no
            // answer about the one before it is taken for its own.
            guard let account = AccountStore.accountsById[id], account.addressByChain == addresses else {
                pause = FIRST_PAUSE
                failurePause = FAILURE_PAUSE
                continue
            }
            guard let answer else {
                pause = failurePause
                failurePause = min(failurePause * 4, LONGEST_PAUSE)
                continue
            }
            switch answer.status {
            case .ready:
                guard let recap = answer.recap else { return }
                keep(recap, of: account)
                return
            case .pending:
                pause = max((answer.retryAfterMs ?? 0) / 1000, SHORTEST_PENDING_PAUSE)
                failurePause = FAILURE_PAUSE
            case .disabled:
                closedAccountIds.insert(id)
                return
            }
        }
    }

    func keep(_ recap: ApiYearRecap, of account: MAccount) {
        entries[account.id] = Entry(recap: recap, baseCurrency: TokenStore.baseCurrency, addresses: account.addressByChain)
    }

    /// Asks about the wallet's recap now where it was to be asked about after a pause: the backend's push says it is counted, or the app
    /// is back on the screen
    func hurry(_ accountId: String) {
        if loadingAccountIds.contains(accountId) { hurriedAccountIds.insert(accountId) }
    }

    /// Whether the stories of the wallet are on the screen
    func isShowing(_ accountId: String) -> Bool {
        opened?.accountId == accountId && opened?.controller?.presentingViewController != nil
    }

    func didOpen(_ stories: UIViewController, of accountId: String) {
        opened = OpenedStories(accountId: accountId, controller: stories)
    }

    /// The stories opened after these stay
    func didClose(_ stories: UIViewController) {
        if opened?.controller === stories { opened = nil }
    }

    func walletCore(event: WalletCoreData.Event) {
        switch event {
        case .configChanged:
            isCapsuleEnabled = ConfigStore.shared.isEnabled(.yearRecapCapsule)
        case .accountDeleted(let accountId):
            entries[accountId] = nil
            closedAccountIds.remove(accountId)
            hurriedAccountIds.remove(accountId)
            if opened?.accountId == accountId { opened = nil }
        case .accountsReset:
            entries = [:]
            closedAccountIds = []
            hurriedAccountIds = []
            opened = nil
        default:
            break
        }
    }

    /// Waits out the pause, or less of it when the wallet is hurried
    private func wait(_ pause: TimeInterval, accountId: String) async {
        let end = Date().addingTimeInterval(pause)
        while Date() < end, !hurriedAccountIds.contains(accountId) {
            try? await Task.sleep(for: .seconds(min(1, end.timeIntervalSinceNow)))
        }
        hurriedAccountIds.remove(accountId)
    }

    private func settleCurrentAccount() {
        guard let accountId = AccountStore.accountId else { return }
        Task { await AccountContext(source: .accountId(accountId)).settleYearRecap() }
    }
}

private extension MAccount {
    var addressByChain: [String: String] { byChain.mapValues(\.address) }
}
