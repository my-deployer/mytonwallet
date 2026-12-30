import Dependencies
import GRDB
import UIComponents
import UIEarn
import UIKit
import WalletResources
import XCTest
@testable import UIHome
@testable import WalletCore

@MainActor
final class HomeKeyWarningTests: XCTestCase {
    override func invokeTest() {
        withDependencies { $0.context = .live } operation: { super.invokeTest() }
    }

    func testWarningFollowsUpdatesOfTheDisplayedAccount() async throws {
        let account = makeAccount("19842-mainnet")
        try await withHome(accounts: [account], source: .accountId(account.id)) { home in
            try await expectWarning(nil, in: home)

            try await update(account, "\"isMultisig\":false,\"canOthersSpend\":true")
            try await expectWarning("other-key-wallet-warning", in: home)

            try await update(account, "\"isMultisig\":true")
            try await expectWarning("multisig-wallet-warning", in: home)

            try await update(account, "\"isMultisig\":false")
            try await expectWarning("other-key-wallet-warning", in: home)

            try await update(account, "\"canOthersSpend\":false")
            try await expectWarning(nil, in: home)
        }
    }

    func testWarningFollowsTheSelectedWallet() async throws {
        let otherKey = makeAccount("19843-mainnet", canOthersSpend: true)
        let multisig = makeAccount("19844-mainnet", isMultisig: true)
        let regular = makeAccount("19845-mainnet")
        try await withHome(accounts: [otherKey, multisig, regular], source: .current) { home in
            for (account, warning) in [
                (otherKey, "other-key-wallet-warning"),
                (multisig, "multisig-wallet-warning"),
                (regular, nil),
                (otherKey, "other-key-wallet-warning"),
            ] as [(MAccount, String?)] {
                AccountStore.activateAccountInteractively(accountId: account.id)
                try await waitForWallet(account, in: home)
                // The snapshot of the switch itself, before anything could correct it
                XCTAssertEqual(home.activeCustomSectionIDs.filter { $0.hasSuffix("-wallet-warning") }, [warning].compactMap { $0 })
                try await expectWarning(warning, in: home)
            }
        }
    }

    func testRapidCardChangesKeepTheLatestWarningAndFollowSubsequentSelections() async throws {
        let first = makeAccount("19846-mainnet")
        let second = makeAccount("19847-mainnet", isMultisig: true)
        let third = makeAccount("19848-mainnet", canOthersSpend: true)
        try await withHome(accounts: [first, second, third], source: .current) { home in
            AccountStore.activateAccountInteractively(accountId: first.id)
            try await waitForWallet(first, in: home)
            home.interactivelySwitchAccountTo(accountId: second.id)
            home.interactivelySwitchAccountTo(accountId: third.id)
            try await waitForWallet(third, in: home)
            try await expectWarning("other-key-wallet-warning", in: home)

            AccountStore.activateAccountInteractively(accountId: second.id)
            try await waitForWallet(second, in: home)
            try await expectWarning("multisig-wallet-warning", in: home)
        }
    }

    private func waitForWallet(_ account: MAccount, in home: HomeVC) async throws {
        for _ in 0..<200 where home.activityAccountContext?.accountId != account.id || home.isCommittingAccount {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertFalse(home.isCommittingAccount)
        XCTAssertEqual(home.activityAccountContext?.accountId, account.id)
        XCTAssertEqual(AccountStore.currentAccountId, account.id)
    }

    private func makeAccount(_ id: String, isMultisig: Bool = false, canOthersSpend: Bool = false) -> MAccount {
        var tron = AccountChain(address: "key-warning-\(id)", isMultisig: isMultisig)
        tron.canOthersSpend = canOthersSpend
        return MAccount(id: id, title: "Key warning", type: .mnemonic, byChain: [.tron: tron])
    }

    private func withHome(
        accounts: [MAccount], source: AccountSource, _ body: (HomeVC) async throws -> Void
    ) async throws {
        _ = WalletResourcesBundle.bundle.load()
        let database = try DatabaseQueue()
        try makeMigrator().migrate(database)
        try await database.write { db in
            for account in accounts {
                try account.insert(db)
                try _ActivityStore.AccountState(accountId: account.id, byId: [:], idsMain: [],
                    idsByTokenId: [:], isMainHistoryEndReached: true, isHistoryEndReachedByTokenId: [:]).insert(db)
            }
        }
        SettingsStore.liveValue.use(db: database)
        await _ActivityStore.shared.use(db: database)
        // Home reads accounts from the shared store
        try AccountStore.use(db: database)
        defer {
            AccountStore.clean()
            SettingsStore.liveValue.clean()
        }

        _ = EarnVM.sharedTon
        let home = HomeVC(accountSource: source)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        window.rootViewController = WNavigationController(rootViewController: home)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        for _ in 0..<200 where home.activityAccountContext == nil || home.isCommittingAccount {
            try await Task.sleep(for: .milliseconds(10))
        }
        try await body(home)
    }

    private func update(_ account: MAccount, _ fields: String) async throws {
        let update = try JSONDecoder().decode(ApiUpdate.UpdateAccount.self, from: Data(
            "{\"type\":\"updateAccount\",\"accountId\":\"\(account.id)\",\"chain\":\"tron\",\(fields)}".utf8
        ))
        await AccountStore.handleUpdateAccount(update: update)
    }

    private func expectWarning(_ expected: String?, in home: HomeVC, line: UInt = #line) async throws {
        try await Task.sleep(for: .milliseconds(500))
        let shown = ["multisig-wallet-warning", "other-key-wallet-warning"].filter {
            home.firstItemFrame(inCustomSection: $0) != nil
        }
        XCTAssertEqual(shown, [expected].compactMap { $0 }, line: line)
    }
}
