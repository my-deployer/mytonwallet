//
//  AccountStore.swift
//  MyWalletAir
//
//  Created by Sina on 10/30/24.
//

import Foundation
import NativeEnclave
import WalletContext
import UIKit
import Kingfisher
import OrderedCollections
import GRDB
import Dependencies
import Perception
import WalletCoreTypes

private let log = Log("AccountStore")
private let NOTIFICATIONS_RESET_TIMEOUT: Duration = .seconds(3)
private let _popularWalletVersionTitles: Set<String> = ["v3R1", "v3R2", "v4R2", "W5", "telegram"]

/// Sends account activation to the SDK: redirects polling and updates the SDK-side current account
private func sendSdkActivation(accountId: String) async throws {
    let timestamps = await ActivityStore.getNewestActivityTimestamps(accountId: accountId)
    if timestamps?.nilIfEmpty == nil {
        Log.api.info("No newestTransactionsByTokenId for \(accountId, .public), loading will be slow")
    }
    try await Api.activateAccount(accountId: accountId, newestActivityTimestamps: timestamps)
}

public var AccountStore: _AccountStore { _AccountStore.shared }

@Perceptible
public final class _AccountStore: @unchecked Sendable, WalletCoreData.EventsObserver {

    public static let shared = _AccountStore()

    private init() {}

    init(db: any DatabaseWriter) {
        self._db = db
    }

    private var _accountsById: UnfairLock<[String: MAccount]> = .init(initialState: [:])
    private let _accountSelection: UnfairLock<(id: String?, revision: Int)> = .init(initialState: (nil, 0))
    private let _walletVersionsData: UnfairLock<MWalletVersionsData?> = .init(initialState: nil)
    private let _updatingActivitiesAccountIds: UnfairLock<Set<String>> = .init(initialState: [])
    private let _updatingBalanceAccountIds: UnfairLock<Set<String>> = .init(initialState: [])
    private let _orderedAccountIds: UnfairLock<OrderedSet<String>> = .init(initialState: [])
    /// The latest token's way to the SDK, which goes after the one before so that the SDK keeps the latest token
    private let _sdkPushTokenSend: UnfairLock<Task<Void, Never>?> = .init(initialState: nil)
    /// The latest change to the wallets the backend holds for the device. Each change goes after the one before, so the
    /// backend applies them in order, and reads the token, the selection and the wallets when it runs.
    private let _notificationsUpdate: UnfairLock<Task<Void, Never>?> = .init(initialState: nil)
    @MainActor private var notificationRevision = 0
    private let sdkActivationRelay = SdkActivationRelay { accountId in
        try await sendSdkActivation(accountId: accountId)
    }
    private let interactiveCommitDebouncer = Debouncer(delay: .seconds(0.45))
    
    public var activeNetwork: ApiNetwork {
        if let account {
            return account.id.contains("mainnet") ? .mainnet  : .testnet
        }
        return .mainnet
    }

    public private(set) var accountsById: [String: MAccount] {
        get {
            access(keyPath: \._accountsById)
            return _accountsById.withLock { $0 }
        }
        set {
            withMutation(keyPath: \._accountsById) {
                _accountsById.withLock { $0 = newValue }
            }
        }
    }

    public var account: MAccount? {
        if let accountId {
            return accountsById[accountId]
        }
        return nil
    }

    public private(set) var accountId: String? {
        get { _accountSelection.withLock { $0.id } }
        set {
            withMutation(keyPath: \._accountSelection) {
                _accountSelection.withLock { selection in
                    if selection.id != newValue {
                        selection = (newValue, selection.revision + 1)
                    }
                }
            }
        }
    }

    /// Tests whether the wallet has stayed selected, including during debounced interactive switches.
    public func trackAccountSelection() -> @Sendable () -> Bool {
        let revision = _accountSelection.withLock { $0.revision }
        return { self._accountSelection.withLock { $0.revision == revision } }
    }

    public internal(set) var walletVersionsData: MWalletVersionsData? {
        get { _walletVersionsData.withLock { $0 } }
        set { _walletVersionsData.withLock { $0 = newValue } }
    }
    
    // MARK: Observable
    
    public var currentAccountId: String {
        access(keyPath: \._accountSelection)
        return accountId ?? DUMMY_ACCOUNT.id
    }
    
    /// Excludes temporary view accounts
    public private(set) var orderedAccountIds: OrderedSet<String> {
        get {
            access(keyPath: \._orderedAccountIds)
            return _orderedAccountIds.withLock { $0 }
        }
        set {
            withMutation(keyPath: \._orderedAccountIds) {
                _orderedAccountIds.withLock { $0 = newValue }
            }
        }
    }
    
    public var orderedAccountIdsWithTemporary: OrderedSet<String> {
        orderedAccountIds.union(accountsById.keys)
    }
        
    /// Excludes temporary view accounts
    public var orderedAccounts: [MAccount] {
        access(keyPath: \._accountsById)
        let accountsById = accountsById
        return orderedAccountIds.compactMap { accountsById[$0] }
    }
    
    public func get(accountId: String) -> MAccount {
        access(keyPath: \._accountsById)
        return accountsById[accountId] ?? DUMMY_ACCOUNT
    }
    
    public func get(accountIdOrCurrent: String?) -> MAccount {
        get(accountId: accountIdOrCurrent ?? currentAccountId)
    }

    // MARK: - Database

    private var _db: (any DatabaseWriter)?
    private var db: any DatabaseWriter {
        get throws {
            try _db.orThrow("database not ready")
        }
    }

    private var currentAccountIdObservation: Task<Void, Never>?
    private var accountsObservation: Task<Void, Never>?

    func use(db: any DatabaseWriter) throws {
        self._db = db
        loadOrderedAccountIds()

        let accounts = try db.read { db in
            try MAccount.fetchAll(db)
        }
        let currentAccountId: String?
        do {
            currentAccountId = try db.read { db in
                try String.fetchOne(db, sql: "SELECT current_account_id FROM common")
            }
        } catch {
            log.fault("failed to load current_account_id during startup: \(error, .public). will continue with account fallback if possible")
            currentAccountId = nil
        }
        updateFromDb(accounts: accounts)
        updateFromDb(currentAccountId: currentAccountId)
        persistFallbackCurrentAccountIdIfNeeded(preferredAccountId: currentAccountId, db: db)

        let currentAccountObservation = ValueObservation.tracking { db in
            try String.fetchOne(db, sql: "SELECT current_account_id FROM common")
        }
        currentAccountIdObservation = Task { [weak self] in
            do {
                for try await accountId in currentAccountObservation.values(in: db) {
                    try Task.checkCancellation()
                    self?.updateFromDb(currentAccountId: accountId)
                }
            } catch {
                log.error("\(error)")
            }
        }

        let accountsValueObservation = ValueObservation.tracking { db in
            try MAccount.fetchAll(db)
        }
        accountsObservation = Task { [weak self] in
            do {
                for try await accounts in accountsValueObservation.values(in: db) {
                    try Task.checkCancellation()
                    self?.updateFromDb(accounts: accounts)
                }
            } catch {
                log.error("\(error)")
            }
        }
        
        WalletCoreData.add(eventObserver: self)
    }

    private func updateFromDb(currentAccountId: String?) {
        let resolvedAccountId = resolveCurrentAccountId(preferredAccountId: currentAccountId)
        if currentAccountId == nil, let resolvedAccountId {
            log.fault("current_account_id missing, using fallback account \(resolvedAccountId, .public)")
        } else if let currentAccountId, let resolvedAccountId, currentAccountId != resolvedAccountId {
            log.fault("current_account_id is invalid, using fallback account \(resolvedAccountId, .public) instead of \(currentAccountId, .public)")
        }
        // The observation also echoes values `activateAccount` just wrote; skipping same-value sets keeps observers from re-firing
        if self.accountId != resolvedAccountId {
            self.accountId = resolvedAccountId
        }
    }

    private func updateFromDb(accounts: [MAccount]) {
        var accountsById: [String: MAccount] = [:]
        for account in accounts {
            accountsById[account.id] = account
        }
        let accountIds = accountsById.compactMap { $1.isTemporaryView ? nil : $0 }
        // The observation also echoes values this store just wrote; skipping same-value sets keeps observers from re-firing
        if accountsById != self.accountsById {
            self.accountsById = accountsById
        }

        let orderedAccountIds = orderedAccountIds.intersection(accountIds).union(accountIds)
        if orderedAccountIds != self.orderedAccountIds {
            self.orderedAccountIds = orderedAccountIds
            saveOrderedAccountIds()
        }
        if accountId == nil || accountId.flatMap({ accountsById[$0] }) == nil {
            accountId = resolveCurrentAccountId(preferredAccountId: nil)
        }
    }

    private func resolveCurrentAccountId(preferredAccountId: String?) -> String? {
        if let preferredAccountId,
           let preferredAccount = accountsById[preferredAccountId],
           !preferredAccount.isTemporaryView
        {
            return preferredAccountId
        }
        for accountId in orderedAccountIds where accountsById[accountId]?.isTemporaryView != true {
            return accountId
        }
        return accountsById.values
            .filter { !$0.isTemporaryView }
            .map(\.id)
            .sorted()
            .first
    }

    private func persistFallbackCurrentAccountIdIfNeeded(preferredAccountId: String?, db: any DatabaseWriter) {
        guard let fallbackAccountId = resolveCurrentAccountId(preferredAccountId: preferredAccountId),
              shouldPersistFallbackCurrentAccountId(preferredAccountId: preferredAccountId, fallbackAccountId: fallbackAccountId)
        else {
            return
        }
        Task {
            do {
                try await db.write { db in
                    try db.execute(
                        sql: "UPDATE common SET current_account_id = ?",
                        arguments: [fallbackAccountId]
                    )
                }
            } catch {
                log.error("failed to persist fallback current_account_id: \(error, .public)")
            }
        }
    }

    private func shouldPersistFallbackCurrentAccountId(preferredAccountId: String?, fallbackAccountId: String) -> Bool {
        guard let preferredAccountId else {
            return true
        }
        guard preferredAccountId != fallbackAccountId else {
            return false
        }
        guard let preferredAccount = accountsById[preferredAccountId] else {
            return true
        }
        return preferredAccount.isTemporaryView
    }
    
    // MARK: - Current account

    /// Makes the account current, persists the choice, and notifies observers without waiting for
    /// the SDK. The SDK-side activation — which redirects polling and the SDK's own current account —
    /// is forwarded through `sdkActivationRelay` in the background and retried on failure, so the
    /// switch itself never waits on the bridge and can only fail locally.
    @discardableResult
    public func activateAccount(accountId: String, isNew: Bool = false) async throws -> MAccount {
        displayLog("activateAccount \(accountId)")
        let account = try await accountForActivation(accountId: accountId)

        interactiveCommitDebouncer.cancel()
        let previousAccountId = self.accountId
        self.accountId = accountId
        sdkActivationRelay.requestActivation(accountId: accountId)
        do {
            try await db.write { db in
                try db.execute(sql: "UPDATE common SET current_account_id = ?", arguments: [accountId])
            }
        } catch {
            // Roll back the unpersisted switch so observers, the SDK, and persistence agree on the
            // previous account again — unless a newer switch already took over
            if self.accountId == accountId {
                self.accountId = previousAccountId
                if let previousAccountId {
                    sdkActivationRelay.requestActivation(accountId: previousAccountId)
                }
            }
            throw error
        }
        Task.detached {
            WalletCoreData.notifyAccountChanged(to: account, isNew: isNew)
        }
        return account
    }

    func accountForActivation(accountId: String) async throws -> MAccount {
        if let account = accountsById[accountId] {
            return account
        }

        // A completed import write can precede delivery of the accounts observation.
        guard let account = try await db.read({ db in
            try MAccount.fetchOne(db, key: accountId)
        }) else {
            throw SdkError.unexpected(message: "Account to activate is missing from account store", context: ["accountId": accountId])
        }

        let resolvedAccount = withMutation(keyPath: \._accountsById) {
            _accountsById.withLock { accounts in
                if let observedAccount = accounts[accountId] {
                    return observedAccount
                }
                accounts[accountId] = account
                return account
            }
        }
        if !resolvedAccount.isTemporaryView {
            _appendOrderedAccountIdIfNeeded(accountId)
        }
        return resolvedAccount
    }

    /// Immediately makes the account current in memory — Perception observers of `currentAccountId`
    /// update right away — and commits the switch (persistence, `.accountChanged`, SDK activation)
    /// after a short debounce, so a swipe passing several accounts commits only the one it settles
    /// on. A direct `activateAccount` call supersedes a pending commit.
    public func activateAccountInteractively(accountId: String) {
        displayLog("activateAccountInteractively \(accountId)")
        guard accountsById[accountId] != nil else {
            log.error("cannot interactively activate missing account \(accountId, .public)")
            return
        }
        self.accountId = accountId
        interactiveCommitDebouncer.schedule { [weak self] in
            await self?.commitInteractiveActivation(accountId: accountId)
        }
    }

    private func commitInteractiveActivation(accountId: String) async {
        guard self.accountId == accountId, let account = accountsById[accountId] else { return }
        sdkActivationRelay.requestActivation(accountId: accountId)
        do {
            try await db.write { db in
                try db.execute(sql: "UPDATE common SET current_account_id = ?", arguments: [accountId])
            }
        } catch {
            log.error("failed to persist current_account_id: \(error, .public)")
        }
        Task.detached {
            WalletCoreData.notifyAccountChanged(to: account, isNew: false)
        }
    }

    public func reactivateCurrentAccount() async throws {
        if let accountId = self.accountId {
            log.info("reactivateCurrentAccount: \(accountId, .public)")
            sdkActivationRelay.requestActivation(accountId: accountId)
        }
    }
    
    public func resolveAccountId(source: AccountSource) -> String {
        switch source {
        case .accountId(let accountId):
            accountId
        case .current:
            self.currentAccountId
        case .constant(let account):
            account.id
        }
    }

    // MARK: - Account management

    public func importMnemonic(network: ApiNetwork, words: [String], enclaveToken: EnclaveToken, shouldSkipDiscovery: Bool = false) async throws -> [MAccount] {
        let results = try await _addAccountsWithEnclaveSecret(
            words.joined(separator: " "),
            token: enclaveToken,
            add: { try await Api.importMnemonic(networks: [network], mnemonic: words, shouldSkipDiscovery: shouldSkipDiscovery) }
        )
        var accountsById = self.accountsById
        let accounts = try results.map { result in
            let account = MAccount(
                id: result.accountId,
                title: _defaultTitle(accountsById: accountsById),
                type: .mnemonic,
                byChain: result.byChain,
            )
            accountsById[account.id] = account
            return account
        }.nilIfEmpty.orThrow()

        let nextOrderedAccountIds = _orderedAccountIds(appending: accounts.map(\.id))
        try await _storeAccounts(accounts: accounts, orderedAccountIds: nextOrderedAccountIds)
        self.accountsById = accountsById
        self.orderedAccountIds = nextOrderedAccountIds

        let primaryAccount = accounts[0]
        _ = try await self.activateAccount(accountId: primaryAccount.id, isNew: true)
        await subscribeNotificationsIfAvailable(account: primaryAccount)
        return accounts.map { self.accountsById[$0.id] ?? $0 }
    }
    
    public func importPrivateKey(network: ApiNetwork, privateKey: String, enclaveToken: EnclaveToken) async throws -> MAccount {
        let result = try await _addAccountsWithEnclaveSecret(
            privateKey,
            token: enclaveToken,
            add: { try await Api.importPrivateKey(chain: .ton, networks: [network], privateKey: privateKey) }
        ).first.orThrow()
        let account = MAccount(
            id: result.accountId,
            title: _defaultTitle(),
            type: .mnemonic,
            byChain: result.byChain,
        )
        try await _storeAccount(account: account)
        _ = try await self.activateAccount(accountId: result.accountId, isNew: true)
        await subscribeNotificationsIfAvailable(account: account)
        return self.accountsById[account.id] ?? account
    }

    public func importLedgerAccount(network: ApiNetwork, accountInfo: ApiLedgerAccountInfo) async throws -> String {
        let title = _defaultLedgerTitle(network: network)
        let result = try await Api.importLedgerAccount(network: network, accountInfo: accountInfo)
        let account = MAccount(
            id: result.accountId,
            title: title,
            type: .hardware,
            byChain: result.byChain,
        )
        try await _storeAccount(account: account)
        await subscribeNotificationsIfAvailable(account: account)
        return result.accountId
    }

    /// Adds the wallet of the chain, which the user has picked from the device's wallets, to a Ledger account that lacks
    /// the chain. The account has the chain once this returns; the SDK reports the other chains of the chain's standard.
    @MainActor
    public func addLedgerAccountChain(accountId: String, chain: ApiChain, wallet: ApiAnyChainWallet) async throws {
        let result = try await Api.addLedgerAccountChain(accountId: accountId, chain: chain, wallet: wallet)
        await handleUpdateAccount(update: ApiUpdate.UpdateAccount(
            accountId: accountId,
            chain: chain,
            address: result.address,
            derivation: wallet.derivation,
            ledgerIndex: wallet.index
        ))
    }

    /// The index of a Ledger account's wallets on the device. The app's copy of the account may lack it, and then it
    /// comes from the SDK, which keeps it.
    public func ledgerIndex(accountId: String) async -> Int? {
        if let index = accountsById[accountId]?.byChain.values.lazy.compactMap(\.ledgerIndex).first {
            return index
        }
        let summary = try? await Api.fetchStoredAccountSummary(accountId: accountId)
        return summary?.byChain.values.lazy.compactMap(\.ledgerIndex).first
    }

    public func importNewWalletVersion(accountId: String, version: ApiTonWalletVersion, isTestnetSubwalletId: Bool? = nil) async throws -> MAccount {

        let originalAccount = try accountsById[accountId].orThrow("Can't find the original account")

        let result = try await Api.importNewWalletVersion(accountId: accountId, version: version, isTestnetSubwalletId: isTestnetSubwalletId)
        if let error = result.error {
            throw error
        }
        let resultAccountId = try result.accountId.orThrow("Missing account id for imported wallet version")
        let isNew = try result.isNew.orThrow("Missing isNew for imported wallet version")

        if isNew {
            let byChain = try result.byChain.orThrow("Missing chain data for new wallet version")
            try await _duplicateEnclaveSecretIfNeeded(
                from: originalAccount,
                to: [resultAccountId]
            )
            let account = MAccount(
                id: resultAccountId,
                title: walletVersionTitle(originalTitle: originalAccount.title, version: version),
                type: originalAccount.type,
                byChain: byChain,
            )
            try await _storeAccount(account: account)
            await refreshStoredMfaIfPossible(accountIds: [account.id], enclaveToken: nil)
            _ = try await self.activateAccount(accountId: resultAccountId, isNew: true)
            await subscribeNotificationsIfAvailable(account: account)
            return self.accountsById[account.id] ?? account
            
        } else {
            if accountsById[resultAccountId] == nil {
                try await _duplicateEnclaveSecretIfNeeded(
                    from: originalAccount,
                    to: [resultAccountId]
                )
                let summary = try await Api.fetchStoredAccountSummary(accountId: resultAccountId)
                let recoveredAccount = MAccount(
                    id: resultAccountId,
                    title: walletVersionTitle(originalTitle: originalAccount.title, version: version),
                    type: originalAccount.type,
                    byChain: summary.byChain
                )
                try await _storeAccount(account: recoveredAccount)
                await refreshStoredMfaIfPossible(accountIds: [recoveredAccount.id], enclaveToken: nil)
                await subscribeNotificationsIfAvailable(account: recoveredAccount)
            }
            let account = try await self.activateAccount(accountId: resultAccountId)
            return account
        }
    }

    public struct SubWalletActivationResult: Sendable {
        public let account: MAccount
        public let isNew: Bool

        public init(account: MAccount, isNew: Bool) {
            self.account = account
            self.isNew = isNew
        }
    }

    @discardableResult
    public func createSubWallet(enclaveToken: EnclaveToken) async throws -> MAccount {
        let currentAccountId = try self.accountId.orThrow("Can't find current account id")
        let originalAccount = try accountsById[currentAccountId].orThrow("Can't find the original account")
        let result = try await Api.createSubWallet(
            accountId: currentAccountId,
            enclaveToken: enclaveToken
        )

        if result.isNew {
            let byChain = try result.byChain.orThrow("Missing subwallet account data")
            try await _duplicateEnclaveSecretIfNeeded(
                from: originalAccount,
                to: [result.accountId]
            )
            return try await _storeAndActivateSubwalletAccount(
                accountId: result.accountId,
                originalAccount: originalAccount,
                byChain: byChain,
                shouldNumberTitle: true
            )
        }

        return try await activateAccount(accountId: result.accountId)
    }

    @discardableResult
    public func addSubWallet(group: ApiGroupedWalletVariant) async throws -> SubWalletActivationResult {
        let currentAccountId = try self.accountId.orThrow("Can't find current account id")
        let originalAccount = try accountsById[currentAccountId].orThrow("Can't find the original account")
        let byChain = group.byChain.mapValues(\.wallet)
        let result = try await Api.addSubWallet(accountId: currentAccountId, byChain: byChain)

        if result.isNew {
            let byChain = try result.byChain.orThrow("Missing subwallet account data")
            try await _duplicateEnclaveSecretIfNeeded(
                from: originalAccount,
                to: [result.accountId]
            )
            let account = try await _storeAndActivateSubwalletAccount(
                accountId: result.accountId,
                originalAccount: originalAccount,
                byChain: byChain,
                shouldNumberTitle: true
            )
            return SubWalletActivationResult(account: account, isNew: true)
        }

        if result.accountId != currentAccountId {
            let account = try await activateAccount(accountId: result.accountId)
            return SubWalletActivationResult(account: account, isNew: false)
        }

        let account = try accountsById[currentAccountId].orThrow("Can't find current account")
        return SubWalletActivationResult(account: account, isNew: false)
    }

    @discardableResult
    public func addAllFoundSubwallets(groups: [ApiGroupedWalletVariant]) async throws -> SubWalletActivationResult {
        let currentAccountId = try self.accountId.orThrow("Can't find current account id")
        let originalAccount = try accountsById[currentAccountId].orThrow("Can't find the original account")
        let foundWallets = groups
            .map { $0.byChain.mapValues(\.wallet) }
            .filter { !$0.isEmpty }

        guard !foundWallets.isEmpty else {
            throw DisplayError(text: "Unexpected error")
        }

        let result = try await Api.addAllFoundSubwallets(accountId: currentAccountId, foundWallets: foundWallets)
        guard !result.results.isEmpty else {
            throw DisplayError(text: "Unexpected error")
        }
        for item in result.results where item.isNew {
            _ = try item.byChain.orThrow("Missing subwallet account data")
        }
        try await _duplicateEnclaveSecretIfNeeded(
            from: originalAccount,
            to: result.results.compactMap { $0.isNew ? $0.accountId : nil }
        )

        var addedNewAccount = false
        var lastAccount: MAccount?

        for (offset, item) in result.results.enumerated() {
            let isLast = offset == result.results.count - 1

            if item.isNew {
                let byChain = try item.byChain.orThrow("Missing subwallet account data")
                let account = try await _storeSubwalletAccount(
                    accountId: item.accountId,
                    originalAccount: originalAccount,
                    byChain: byChain,
                    shouldNumberTitle: true,
                    shouldActivate: isLast
                )
                addedNewAccount = true
                lastAccount = account
            } else if isLast {
                if item.accountId != currentAccountId {
                    lastAccount = try await activateAccount(accountId: item.accountId)
                } else {
                    lastAccount = try accountsById[currentAccountId].orThrow("Can't find current account")
                }
            }
        }

        let account = try lastAccount.orThrow("Can't find current account")
        return SubWalletActivationResult(account: account, isNew: addedNewAccount)
    }

    public func importViewWallet(network: ApiNetwork, addressByChain: [String: String]) async throws -> MAccount {
        if addressByChain.isEmpty { throw DisplayError(text: lang("No matching chains")) }

        let result = try await Api.importViewAccount(network: network, addressByChain: addressByChain, isTemporary: nil)
        let viewCount = AccountStore.accountsById.values.filter { $0.type == .view }.count
        let account = MAccount(
            id: result.accountId,
            title: result.title ?? "\(lang("Wallet")) \(viewCount + 1)",
            type: .view,
            byChain: result.byChain,
        )

        try await _storeAccount(account: account)
        _ = try await self.activateAccount(accountId: result.accountId, isNew: true)
        await subscribeNotificationsIfAvailable(account: account)
        return account
    }

    private func walletVersionTitle(originalTitle: String?, version: ApiTonWalletVersion) -> String {
        let title = originalTitle?.nilIfEmpty ?? _defaultTitle()
        let parts = title.split(whereSeparator: \.isWhitespace)
        let filteredTitle = parts
            .filter { !_popularWalletVersionTitles.contains(String($0)) }
            .map(String.init)
            .joined(separator: " ")

        return "\(filteredTitle.nilIfEmpty ?? title) \(version.rawValue)"
    }

    private func _defaultTitle() -> String {
        _defaultTitle(accountsById: accountsById)
    }

    private func _addAccountsWithEnclaveSecret(
        _ secret: String,
        token: EnclaveToken,
        add: () async throws -> [ApiAddWalletResult]
    ) async throws -> [ApiAddWalletResult] {
        let manager = EnclaveManager.shared
        return try await EnclaveSecretReplication.addAccounts(
            seal: { try await manager.sealSecret(secret, token: token) },
            add: add,
            accountIds: { $0.map(\.accountId) },
            store: { accountIds, sealed in
                try await EnclaveSecretReplication.importSecret(
                    accountIds: accountIds,
                    importPrimary: { accountId in
                        try await manager.storeSealedSecret(id: accountId, sealed: sealed)
                    },
                    duplicate: { sourceId, targetId in
                        try await manager.duplicateSecret(fromId: sourceId, toId: targetId)
                    },
                    existingIds: { accountIds in
                        try await manager.existingSecretIds(in: accountIds)
                    }
                )
            },
            settle: { sealed, spend in await manager.settleSealedSecret(sealed, spend: spend) },
            rollback: { accountIds, sealed in await _removeAccountsWithoutSecret(accountIds, sealed: sealed) }
        )
    }

    /// A secret is dropped only after the SDK confirms its account is gone, or a failed removal strips one it kept.
    /// A reset since sealing has wiped these accounts already, and their ids may now belong to a later wallet.
    private func _removeAccountsWithoutSecret(_ accountIds: [String], sealed: SealedSecret) async -> Bool {
        // Runs apart from the import's task, which may be the very thing that was cancelled.
        await Task {
            let manager = EnclaveManager.shared
            var cleared = true
            for accountId in accountIds {
                guard await manager.isSealedWithCurrentKey(sealed) else { break }
                do {
                    try await Api.removeAccount(accountId: accountId)
                    await manager.removeSealedSecret(id: accountId, sealed: sealed)
                } catch {
                    cleared = false
                    log.error("failed to roll back an account without its secret: \(error, .public)")
                }
            }
            return cleared
        }.value
    }

    private func _duplicateEnclaveSecretIfNeeded(
        from sourceAccount: MAccount,
        to targetIds: [String]
    ) async throws {
        guard sourceAccount.type.isStoredEncrypted, !targetIds.isEmpty else {
            return
        }

        let manager = EnclaveManager.shared
        try await EnclaveSecretReplication.duplicateSecret(
            from: sourceAccount.id,
            to: targetIds,
            duplicate: { sourceId, targetId in
                try await manager.duplicateSecret(fromId: sourceId, toId: targetId)
            },
            existingIds: { accountIds in
                try await manager.existingSecretIds(in: accountIds)
            }
        )
    }

    /// The app's name for the first account of the network, then the number of the network's Ledger accounts
    private func _defaultLedgerTitle(network: ApiNetwork) -> String {
        let accounts = accountsById.values.filter { $0.network == network && !$0.isTemporaryView }
        let prefix = network == .mainnet ? "" : "Testnet "
        guard !accounts.isEmpty else { return prefix + APP_NAME }
        let ledgerCount = accounts.filter { $0.type == .hardware }.count
        return "\(prefix)Ledger \(ledgerCount + 1)"
    }

    private func _defaultTitle(accountsById: [String: MAccount]) -> String {
        let totalCount = accountsById.count
        if totalCount == 0 {
            return APP_NAME
        }
        let mnemonicCount = accountsById.values.filter { $0.type == .mnemonic }.count
        let title = IS_GRAMWALLET ? "Wallet" : "My Wallet"
        return "\(title) \(mnemonicCount + 1)"
    }

    private func _baseSubwalletTitle(from title: String) -> String {
        SubwalletTitleNaming.baseTitle(from: title)
    }

    private func _nextSubwalletTitle(baseTitle: String, network: ApiNetwork) -> String {
        let existingTitles = accountsById.values
            .filter { $0.network == network }
            .compactMap { $0.title?.nilIfEmpty }
        return SubwalletTitleNaming.nextTitle(baseTitle: baseTitle, existingTitles: existingTitles)
    }

    private func _subwalletAccountTitle(originalAccount: MAccount, shouldNumberTitle: Bool) -> String? {
        guard shouldNumberTitle else {
            return originalAccount.title
        }

        return _nextSubwalletTitle(
            baseTitle: _baseSubwalletTitle(from: originalAccount.title?.nilIfEmpty ?? APP_NAME),
            network: originalAccount.network
        )
    }

    @discardableResult
    private func _storeAndActivateSubwalletAccount(
        accountId: String,
        originalAccount: MAccount,
        byChain: [String: AccountChain],
        shouldNumberTitle: Bool
    ) async throws -> MAccount {
        try await _storeSubwalletAccount(
            accountId: accountId,
            originalAccount: originalAccount,
            byChain: byChain,
            shouldNumberTitle: shouldNumberTitle,
            shouldActivate: true
        )
    }

    @discardableResult
    private func _storeSubwalletAccount(
        accountId: String,
        originalAccount: MAccount,
        byChain: [String: AccountChain],
        shouldNumberTitle: Bool,
        shouldActivate: Bool
    ) async throws -> MAccount {
        let account = MAccount(
            id: accountId,
            title: _subwalletAccountTitle(originalAccount: originalAccount, shouldNumberTitle: shouldNumberTitle),
            type: originalAccount.type,
            byChain: byChain
        )

        accountsById[account.id] = account
        try await _storeAccount(account: account)
        _appendOrderedAccountIdIfNeeded(account.id)
        if shouldActivate {
            try await _activateStoredAccountLocally(account: account, isNew: true)
        }
        await subscribeNotificationsIfAvailable(account: account)
        return account
    }

    private func _appendOrderedAccountIdIfNeeded(_ accountId: String) {
        _appendOrderedAccountIdsIfNeeded([accountId])
    }

    private func _appendOrderedAccountIdsIfNeeded(_ accountIds: [String]) {
        let orderedAccountIds = _orderedAccountIds(appending: accountIds)
        guard orderedAccountIds != self.orderedAccountIds else {
            return
        }
        self.orderedAccountIds = orderedAccountIds
        saveOrderedAccountIds()
    }

    private func _orderedAccountIds(appending accountIds: [String]) -> OrderedSet<String> {
        var orderedAccountIds = self.orderedAccountIds
        for accountId in accountIds where !orderedAccountIds.contains(accountId) {
            orderedAccountIds.append(accountId)
        }
        return orderedAccountIds
    }

    private func _activateStoredAccountLocally(account: MAccount, isNew: Bool) async throws {
        self.accountId = account.id
        try await db.write { db in
            try db.execute(sql: "UPDATE common SET current_account_id = ?", arguments: [account.id])
        }
        Task.detached {
            WalletCoreData.notifyAccountChanged(to: account, isNew: isNew)
        }
    }

    private func _storeAccount(account: MAccount) async throws {
        try await db.write { db in
            try account.upsert(db)
        }
    }

    private func _storeAccounts(accounts: [MAccount], orderedAccountIds: OrderedSet<String>) async throws {
        try await db.write { db in
            for account in accounts {
                try account.upsert(db)
            }
            try MOrderedAccountIds(orderedAccountIds: Array(orderedAccountIds)).upsert(db)
        }
    }

    func reconcileSecretStates(
        availableAccountIds: Set<String>,
        recoveryRequiredAccountIds: Set<String>
    ) async throws -> Set<String> {
        let overlappingAccountIds = availableAccountIds.intersection(recoveryRequiredAccountIds)
        if !overlappingAccountIds.isEmpty {
            log.fault(
                "skipping conflicting secret state reconciliation ids=\(overlappingAccountIds.sorted(), .public)"
            )
        }

        let targetStates: [(accountId: String, state: AccountSecretState?)] =
            availableAccountIds.subtracting(overlappingAccountIds).map { ($0, nil) }
            + recoveryRequiredAccountIds.subtracting(overlappingAccountIds).map { ($0, .recoveryRequired) }
        guard !targetStates.isEmpty else {
            return []
        }

        let persistedUpdates = try await db.write { db in
            var updates: [(accountId: String, state: AccountSecretState?, didChange: Bool)] = []
            for (accountId, state) in targetStates {
                guard var account = try MAccount.fetchOne(db, key: accountId),
                      account.type.isStoredEncrypted else {
                    continue
                }
                let didChange = try account.updateChanges(db) {
                    $0.secretState = state
                }
                updates.append((accountId, state, didChange))
            }
            return updates
        }
        guard !persistedUpdates.isEmpty else {
            return []
        }

        let accountsById = self.accountsById
        let memoryUpdates = persistedUpdates.filter { accountId, state, _ in
            guard let account = accountsById[accountId],
                  account.type.isStoredEncrypted else {
                return false
            }
            return account.secretState != state
        }
        let changedAccountIds = Set(
            persistedUpdates.compactMap { $0.didChange ? $0.accountId : nil }
        ).union(memoryUpdates.map(\.accountId))
        guard !memoryUpdates.isEmpty else {
            return changedAccountIds
        }

        withMutation(keyPath: \._accountsById) {
            _accountsById.withLock { accountsById in
                for (accountId, state, _) in memoryUpdates {
                    guard var account = accountsById[accountId],
                          account.type.isStoredEncrypted,
                          account.secretState != state else {
                        continue
                    }
                    account.secretState = state
                    accountsById[accountId] = account
                }
            }
        }
        return changedAccountIds
    }

    public func updateAccountTitle(accountId: String, newTitle: String?) async throws {
        if var account = accountsById[accountId] {
            account.title = AccountTitle.normalized(newTitle)
            accountsById[accountId] = account
            try await _storeAccount(account: account)
            WalletCoreData.notify(event: .accountNameChanged)
            await refreshNotificationTitle(accountId: accountId)
        }
    }

    public func updateMfa(accountId: String, mfa: AccountMfa?) async throws {
        guard var account = accountsById[accountId] else {
            return
        }
        guard var tonChain = account.byChain[ApiChain.ton.rawValue] else {
            return
        }
        if tonChain.mfa == mfa {
            return
        }
        log.info("[mfa] change due to updateMfa: \(mfa != nil ? "set" : "delete", .public)")
        tonChain.mfa = mfa
        account.byChain[ApiChain.ton.rawValue] = tonChain
        accountsById[accountId] = account
        try await _storeAccount(account: account)
    }

    public func updateMfaRecovery(accountId: String, recovery: ApiMfaRecoveryState) async throws {
        guard var account = accountsById[accountId], var tonChain = account.byChain[ApiChain.ton.rawValue] else { return }
        let isRemoved = recovery.phase == .removed
        guard tonChain.mfaRecovery != recovery || (isRemoved && tonChain.mfa != nil) else { return }
        tonChain.mfaRecovery = recovery
        if isRemoved { tonChain.mfa = nil }
        account.byChain[ApiChain.ton.rawValue] = tonChain
        accountsById[accountId] = account
        try await _storeAccount(account: account)
    }

    public func refreshStoredMfa(accountId: String, enclaveToken: EnclaveToken? = nil) async throws {
        let result = try await Api.refreshMfaState(accountId: accountId, enclaveToken: enclaveToken)
        if result.changed || result.mfa != nil {
            try await updateMfa(accountId: accountId, mfa: result.mfa)
        }
    }

    private func refreshStoredMfaIfPossible(accountIds: [String], enclaveToken: EnclaveToken?) async {
        for accountId in accountIds {
            do {
                try await refreshStoredMfa(accountId: accountId, enclaveToken: enclaveToken)
            } catch {
                log.error("refreshStoredMfa failed for imported account \(accountId, .public): \(error, .public)")
            }
        }
    }
    
    // MARK: - Temporary wallets
    
    public func importTemporaryViewAccountOrActivateFirstMatching(network: ApiNetwork, addressOrDomainByChain: [String: String]) async throws -> MAccount {
        if let account = firstAccountContainingChainAddresses(addressOrDomainByChain, network: network) {
            // Points SDK polling at the account without making it current in the app; going through
            // the relay keeps it serialized with pending switch activations and their retries
            sdkActivationRelay.requestActivation(accountId: account.id)
            return account
        } else {
            return try await importTemporaryViewAccount(network: network, addressOrDomainByChain: addressOrDomainByChain)
        }
    }
    
    private func importTemporaryViewAccount(network: ApiNetwork, addressOrDomainByChain: [String: String]) async throws -> MAccount {
        let result = try await Api.importViewAccount(network: network, addressByChain: addressOrDomainByChain, isTemporary: true)
        let account = MAccount(
            id: result.accountId,
            title: result.title ?? lang("Wallet"),
            type: .view,
            byChain: result.byChain,
            isTemporary: true,
        )
        accountsById[account.id] = account
        try await _storeAccount(account: account)
        return account
    }

    public func saveTemporaryViewAccount(accountId: String) async throws {
        if var account = accountsById[accountId] {
            account.isTemporary = nil
            var nameChanged = false
            if account.title == lang("Wallet") {
                let viewCount = AccountStore.accountsById.values.filter { $0.type == .view }.count
                account.title = "\(lang("Wallet")) \(viewCount + 1)"
                nameChanged = true
            }
            try await _storeAccount(account: account)
            accountsById[accountId] = account
            _ = try await self.activateAccount(accountId: accountId, isNew: false)
            await subscribeNotificationsIfAvailable(account: account)
            if nameChanged {
                WalletCoreData.notify(event: .accountNameChanged)
            }
        }
    }
    
    private func firstAccountContainingChainAddresses(_ addressOrDomainByChain: [String: String], network: ApiNetwork) -> MAccount? {
        accountLoop: for account in orderedAccounts {
            guard account.network == network else {
                continue
            }
            for (chain, addressOrDomain) in addressOrDomainByChain {
                if account.byChain[chain]?.address != addressOrDomain && account.byChain[chain]?.domain != addressOrDomain {
                    continue accountLoop
                }
            }
            return account
        }
        return nil
    }
    
    public func removeAccountIfTemporary(accountId: String) async throws {
        guard get(accountId: accountId).isTemporaryView else { return }
        try await removeAccountData(accountId: accountId, nextAccountId: currentAccountId, onlySwitchIfActive: true)
    }
    
    public func removeAllTemporaryAccounts() async throws {
        for account in accountsById.values {
            try await removeAccountIfTemporary(accountId: account.id)
        }
    }

    // MARK: - Remove methods

    private var notificationsRemovalContext: ApiNotificationRemovalContext {
        ApiNotificationRemovalContext(
            userToken: AppStorageHelper.pushNotifications?.userToken,
            temporaryAccountIds: accountsById.values.filter(\.isTemporaryView).map(\.id)
        )
    }

    @MainActor
    public func resetAccounts() async throws {
        log.info("resetAccounts")
        interactiveCommitDebouncer.cancel()
        sdkActivationRelay.cancel()
        let resetNewsNotifications = AgentNewsNotificationSettings.shared.reset()
        try await Api.resetAccounts(notifications: notificationsRemovalContext)
        // The timeout below stops waiting, not this task: its bridge call retains the old SDK page until HTTP settles.
        let clearNotifications = Task {
            do {
                try await Api.waitForResetNotifications()
            } catch {
                log.error("Failed to complete reset notifications: \(error, .public)")
            }
        }
        await AuthSupportImpl.clearAllAuth()
        accountId = nil
        accountsById = [:]
        notificationRevision += 1
        if var info = AppStorageHelper.pushNotifications {
            info.removeAllAccounts()
            AppStorageHelper.pushNotifications = info
        }
        orderedAccountIds = []
        walletVersionsData = nil
        clearUpdatingStatuses()
        try await db.write { db in
            _ = try MAccount.deleteAll(db)
            try db.execute(sql: "UPDATE common SET current_account_id = NULL")
            try MOrderedAccountIds(orderedAccountIds: []).upsert(db)
        }

        let migrationGlobalStorage = GlobalStorage()
        try await migrationGlobalStorage.deleteAll()
        migrationGlobalStorage.update {
            $0["stateVersion"] = STATE_VERSION
        }
        try await migrationGlobalStorage.syncronize()

        await ActivityStore.clean()
        await BalanceDataStore.clean()
        NftStore.clean()
        try KeychainHelper.resetWallets()
        async let newsNotificationsReset = AgentNewsNotificationSettings.shared.waitForReset(resetNewsNotifications, timeout: NOTIFICATIONS_RESET_TIMEOUT)
        async let notificationsClearing: Void? = clearNotifications.value(timeout: NOTIFICATIONS_RESET_TIMEOUT)
        if await newsNotificationsReset != .ok {
            log.error("Failed to disable MyPulse notifications before resetting the bridge")
        }
        _ = await notificationsClearing
        Api.shared?.webViewBridge.recreateWebView()
        WalletCoreData.notify(event: .accountsReset)
    }

    @discardableResult
    public func removeAccount(accountId: String, nextAccountId: String) async throws -> MAccount {
        try await removeAccountData(accountId: accountId, nextAccountId: nextAccountId, onlySwitchIfActive: false)
        if let currentAccount = self.account, currentAccount.id == nextAccountId, self.accountId == nextAccountId {
            return currentAccount
        } else {
            return try await activateAccount(accountId: nextAccountId)
        }
    }

    private func removeAccountData(accountId: String, nextAccountId: String, onlySwitchIfActive: Bool) async throws {
        let removedAccount = accountsById[accountId]
        let timestamps = await ActivityStore.getNewestActivityTimestamps(accountId: nextAccountId)
        try await Api.removeAccount(
            accountId: accountId, nextAccountId: nextAccountId, newestActivityTimestamps: timestamps,
            onlySwitchIfActive: onlySwitchIfActive, notifications: notificationsRemovalContext
        )
        await removeNotificationAccount(accountId)
        await cleanupAuthAfterRemovingAccount(accountId: accountId, removedAccount: removedAccount)
        setUpdatingActivities(accountId: accountId, isUpdating: false)
        setUpdatingBalance(accountId: accountId, isUpdating: false)
        try await db.write { db in
            _ = try MAccount.deleteOne(db, key: accountId)
        }
        WalletCoreData.notify(event: .accountDeleted(accountId: accountId))
    }

    private func cleanupAuthAfterRemovingAccount(accountId: String, removedAccount: MAccount?) async {
        guard let removedAccount, removedAccount.type.isStoredEncrypted else {
            return
        }

        let hasOtherEncryptedAccounts = accountsById.values.contains {
            $0.id != accountId && $0.type.isStoredEncrypted
        }

        if hasOtherEncryptedAccounts {
            await EnclaveManager.shared.removeSecret(id: accountId)
        } else {
            await AuthSupportImpl.clearAllAuth()
        }
    }
    
    // MARK: - Reordering accounts
    
    public func reorderAccounts(newOrderHint: OrderedSet<String>) {
        withMutation(keyPath: \._orderedAccountIds) {
            _orderedAccountIds.withLock {
                let oldItems = $0
                let hintedOrder = OrderedSet(newOrderHint.filter { oldItems.contains($0) })
                $0 = hintedOrder.union(oldItems)
            }
        }
        saveOrderedAccountIds()
    }
    
    private func loadOrderedAccountIds() {
        do {
            guard let db = _db else {
                assertionFailure("database not ready")
                return
            }
            let row = try db.read { db in
                try MOrderedAccountIds.fetchOne(db, key: SINGLETON_TABLE_ROW_ID)
            }
            orderedAccountIds = OrderedSet(row?.orderedAccountIds ?? [])
        } catch {
            log.error("loadOrderedAccountIds failed: \(error, .public)")
        }
    }
    
    private func saveOrderedAccountIds() {
        do {
            guard let db = _db else {
                assertionFailure("database not ready")
                return
            }
            let row = MOrderedAccountIds(orderedAccountIds: Array(orderedAccountIds))
            try db.write { db in
                try row.upsert(db)
            }
        } catch {
            log.error("saveOrderedAccountIds failed: \(error, .public)")
        }
    }
    
    // MARK: - Domains
    
    public func walletCore(event: WalletCoreData.Event) {
        switch event {
        case .updateAccount(let update):
            Task {
                await handleUpdateAccount(update: update)
            }
        default:
            break
        }
    }
    
    func handleUpdateAccount(update: ApiUpdate.UpdateAccount) async {
        guard var account = accountsById[update.accountId] else {
            return
        }

        var didChange = false

        if let accountType = update.accountType, account.type != accountType {
            account.type = accountType
            didChange = true
        }

        guard let chain = update.chain?.rawValue else {
            if didChange {
                accountsById[update.accountId] = account
                try? await _storeAccount(account: account)
            }
            return
        }

        if let address = update.address {
            if account.byChain[chain] == nil {
                account.byChain[chain] = AccountChain(address: address)
                didChange = true
            } else if account.byChain[chain]?.address != address {
                account.byChain[chain]?.address = address
                didChange = true
            }
        }

        switch update.domain {
        case .unchanged:
            break
        case .changed(let domain):
            if account.byChain[chain]?.domain != domain {
                account.byChain[chain]?.domain = domain
                didChange = true
            }
        case .removed:
            if account.byChain[chain]?.domain != nil {
                account.byChain[chain]?.domain = nil
                didChange = true
            }
        }
        if let isMultisig = update.isMultisig {
            if account.byChain[chain]?.isMultisig != isMultisig {
                account.byChain[chain]?.isMultisig = isMultisig
                didChange = true
            }
        }
        if let derivation = update.derivation {
            if account.byChain[chain]?.derivation != derivation {
                account.byChain[chain]?.derivation = derivation
                didChange = true
            }
        }
        if let ledgerIndex = update.ledgerIndex, account.byChain[chain]?.ledgerIndex != ledgerIndex {
            account.byChain[chain]?.ledgerIndex = ledgerIndex
            didChange = true
        }
        if let state = update.extensionState, account.byChain[chain]?.extensionState != state {
            account.byChain[chain]?.extensionState = state
            didChange = true
        }
        if let recovery = update.mfaRecovery, account.byChain[chain]?.mfaRecovery != recovery {
            account.byChain[chain]?.mfaRecovery = recovery
            didChange = true
        } else if update.isMfaRecoveryCleared, account.byChain[chain]?.mfaRecovery != nil {
            account.byChain[chain]?.mfaRecovery = nil
            didChange = true
        }
        switch update.mfa {
        case .unchanged:
            log.info("[mfa] no change due to updateAccount")
            break
        case .changed(let mfa):
            log.info("[mfa] change due to updateAccount")
            if account.byChain[chain]?.mfa != mfa {
                account.byChain[chain]?.mfa = mfa
                didChange = true
            }
        case .removed:
            log.info("[mfa] remove due to updateAccount")
            if account.byChain[chain]?.mfa != nil {
                account.byChain[chain]?.mfa = nil
                didChange = true
            }
        }

        if didChange {
            accountsById[update.accountId] = account
            try? await _storeAccount(account: account)
        }
    }


    // MARK: - Notifications

    public var notificationsEnabledAccountIds: Set<String> {
        Set(AppStorageHelper.pushNotifications?.enabledAccounts ?? [])
    }

    public var notificationAccounts: [MAccount] {
        orderedAccounts.filter { !$0.isTemporaryView && !$0.notificationCategories.isEmpty }
    }

    private var firstNotificationAccountIds: [String] {
        notificationAccounts.prefix(MAX_PUSH_NOTIFICATIONS_ACCOUNT_COUNT).map(\.id)
    }

    private var notificationSettings: GlobalPushNotifications {
        AppStorageHelper.pushNotifications ?? GlobalPushNotifications(
            isAvailable: nil, userToken: nil, platform: .ios, enabledAccounts: []
        )
    }

    @MainActor public func didRegisterForPushNotifications(userToken: String) {
        guard SettingsStore.liveValue.hasLoadedSettings else { return }
        var info = notificationSettings
        if info.userToken == nil && info.enabledAccounts.isEmpty && info.pausedAccounts == nil {
            info.enabledAccounts = firstNotificationAccountIds
        }
        let eligibleIds = Set(notificationAccounts.map(\.id))
        info.enabledAccounts.removeAll { !eligibleIds.contains($0) }
        let previousToken = info.userToken
        info.userToken = userToken
        info.platform = .ios
        info.isAvailable = true
        saveAndSyncNotifications(info, previousToken: previousToken)

        Task { _ = await AgentNewsNotificationSettings.shared.reapplyIfNeeded() }
        sendSupportPushToken()
        enqueueSdkPushTokenSend { [self] in
            await sendOperationWakeTarget(userToken: userToken)
        }
    }

    @MainActor public func setSupportRepliesEnabled(_ enabled: Bool) {
        var info = notificationSettings
        info.areSupportRepliesEnabled = enabled
        info.isSupportSyncPending = true
        AppStorageHelper.pushNotifications = info
        WalletCoreData.notify(event: .notificationAccountsChanged)
        sendSupportPushToken()
    }

    private func sendSupportPushToken() {
        enqueueSdkPushTokenSend { @MainActor in
            guard let info = AppStorageHelper.pushNotifications else { return }
            let enabled = info.areSupportRepliesEnabled != false
            if enabled && info.userToken == nil {
                await registerForPushNotificationsIfPermitted()
                return
            }
            do {
                try await Api.setAgentV2SupportPushToken(enabled ? info.userToken : nil)
            } catch {
                log.info("Could not sync support notification settings")
                return
            }
            guard var latest = AppStorageHelper.pushNotifications, latest.isSupportSyncPending == true,
                  latest.userToken == info.userToken, latest.areSupportRepliesEnabled == info.areSupportRepliesEnabled else { return }
            latest.isSupportSyncPending = nil
            AppStorageHelper.pushNotifications = latest
            WalletCoreData.notify(event: .notificationAccountsChanged)
        }
    }

    /// FCM replaced the device's token while the app runs, so the wallets and the SDK move to the new one. A device that
    /// has no token yet gets one once the user allows notifications.
    @MainActor public func didRefreshPushToken(_ userToken: String) {
        guard SettingsStore.liveValue.hasLoadedSettings,
              let previousToken = AppStorageHelper.pushNotifications?.userToken,
              previousToken != userToken else { return }
        didRegisterForPushNotifications(userToken: userToken)
    }

    /// A fresh SDK has no wake target, which it holds in memory only
    public func bridgeDidBecomeReady() {
        guard SettingsStore.liveValue.hasLoadedSettings,
              let userToken = AppStorageHelper.pushNotifications?.userToken else { return }
        enqueueSdkPushTokenSend { [self] in
            await sendOperationWakeTarget(userToken: userToken)
        }
    }

    /// Whether a return to the app registers for push notifications: the device has no token yet
    public var shouldRegisterForPushNotifications: Bool {
        AppStorageHelper.pushNotifications?.userToken == nil
    }

    private func enqueueSdkPushTokenSend(_ send: @escaping @Sendable () async -> Void) {
        _sdkPushTokenSend.withLock { task in
            task = Task { [previous = task] in
                await previous?.value
                await send()
            }
        }
    }

    private func sendOperationWakeTarget(userToken: String) async {
        do {
            try await Api.setOperationWakeTarget(token: userToken)
        } catch {
            log.info("setOperationWakeTarget: \(error, .public)")
        }
    }

    /// Retain the user's selection across permission changes, including an explicit pause.
    @MainActor func didGrantPushNotificationPermission() {
        guard var info = AppStorageHelper.pushNotifications, info.enabledAccounts.isEmpty, info.pausedAccounts == nil else { return }
        info.enabledAccounts = firstNotificationAccountIds
        AppStorageHelper.pushNotifications = info
        WalletCoreData.notify(event: .notificationAccountsChanged)
    }

    @MainActor public func setWalletNotificationsEnabled(_ enabled: Bool) {
        let info = notificationSettings
        let available = Set(notificationAccounts.map(\.id))
        let previous = info.pausedAccounts?.filter { available.contains($0) } ?? []
        selectNotificationAccounts(enabled ? (previous.isEmpty ? firstNotificationAccountIds : previous) : [])
    }

    @MainActor public func selectNotificationAccounts(_ ids: [String]) {
        let available = Set(notificationAccounts.map(\.id))
        guard ids.count <= MAX_PUSH_NOTIFICATIONS_ACCOUNT_COUNT, Set(ids).count == ids.count,
              available.isSuperset(of: ids) else { return }
        var info = notificationSettings
        info.select(ids)
        saveAndSyncNotifications(info)
    }

    @MainActor public func setNotificationEnabled(_ enabled: Bool, group: WalletNotificationGroup, for accountId: String) {
        var info = notificationSettings
        guard info.enabledAccounts.contains(accountId), accountsById[accountId]?.notificationGroups.contains(group) == true else { return }
        info.setEnabled(enabled, group: group, for: accountId)
        saveAndSyncNotifications(info)
    }

    @MainActor public func setMarketingNotificationsEnabled(_ enabled: Bool) {
        var info = notificationSettings
        info.isMarketingEnabled = enabled
        saveAndSyncNotifications(info)
    }

    @MainActor private func subscribeNotificationsIfAvailable(account: MAccount) async {
        guard !account.isTemporaryView, !account.notificationCategories.isEmpty,
              await isPushNotificationPermissionGranted(),
              var info = AppStorageHelper.pushNotifications, info.pausedAccounts == nil,
              info.enabledAccounts.count < MAX_PUSH_NOTIFICATIONS_ACCOUNT_COUNT,
              !info.enabledAccounts.contains(account.id), accountsById[account.id] != nil else { return }
        info.enabledAccounts.append(account.id)
        saveAndSyncNotifications(info)
    }

    @MainActor private func refreshNotificationTitle(accountId: String) {
        guard let info = AppStorageHelper.pushNotifications, info.enabledAccounts.contains(accountId) else { return }
        saveAndSyncNotifications(info)
    }

    @MainActor private func removeNotificationAccount(_ accountId: String) {
        guard var info = AppStorageHelper.pushNotifications else { return }
        let wasEnabled = info.enabledAccounts.contains(accountId)
        info.removeAccount(accountId)
        if wasEnabled {
            // The SDK unsubscribes the removed addresses. Restore any shared with a remaining wallet.
            info.isClearingPending = true
            saveAndSyncNotifications(info)
        } else {
            AppStorageHelper.pushNotifications = info
        }
    }

    /// Save intent before starting network work. Each queued update reads the latest snapshot so a burst of
    /// edits needs at most one more request after the in-flight one succeeds.
    @MainActor private func saveAndSyncNotifications(_ settings: GlobalPushNotifications, previousToken: String? = nil) {
        notificationRevision += 1
        var info = settings
        info.isSyncPending = true
        AppStorageHelper.pushNotifications = info
        WalletCoreData.notify(event: .notificationAccountsChanged)
        enqueueNotificationsUpdate { [self] in
            await replaceNotificationSubscriptions(previousToken: previousToken)
        }
    }

    public func retryPendingNotifications() {
        guard let info = AppStorageHelper.pushNotifications else { return }
        if info.isSupportSyncPending == true { sendSupportPushToken() }
        if info.isSyncPending == true || info.isClearingPending == true {
            enqueueNotificationsUpdate { [self] in
                await replaceNotificationSubscriptions()
            }
        }
    }

    @MainActor private func replaceNotificationSubscriptions(previousToken: String? = nil) async {
        let isPermitted = await isPushNotificationPermissionGranted()
        guard let info = AppStorageHelper.pushNotifications,
              info.isSyncPending == true || info.isClearingPending == true,
              isPermitted || info.isClearingPending == true else { return }
        guard let userToken = info.userToken else {
            await registerForPushNotificationsIfPermitted()
            return
        }
        let accounts = isPermitted ? info.enabledAccounts.compactMap { accountsById[$0] } : []
        let revision = notificationRevision
        let ids = accounts.map(\.id)
        var props = ApiSubscribeNotificationsProps(
            userToken: userToken, platform: .ios, langCode: LocalizationSupport.shared.langCode,
            accountIds: ids, accountTitles: Dictionary(uniqueKeysWithValues: accounts.map { ($0.id, $0.displayName) }),
            replaceAll: true
        )
        props.preferencesByAccountId = info.preferences(for: ids)
        props.isMarketingEnabled = info.isMarketingEnabled ?? false

        do {
            if let previousToken, previousToken != userToken {
                // A rotated token may still hold wallets that the user has since deselected.
                _ = try? await Api.subscribeNotifications(props: .init(
                    userToken: previousToken, platform: .ios, langCode: props.langCode,
                    accountIds: [], accountTitles: [:], replaceAll: true
                ))
            }
            let result = try await Api.subscribeNotifications(props: props)
            guard revision == notificationRevision, result.ok, result.arePreferencesApplied == true,
                  var latest = AppStorageHelper.pushNotifications else { return }
            if isPermitted {
                latest.enabledAccounts = ids.filter(result.accountIds.contains)
            }
            latest.isClearingPending = nil
            if isPermitted || latest.enabledAccounts.isEmpty { latest.isSyncPending = nil }
            AppStorageHelper.pushNotifications = latest
            WalletCoreData.notify(event: .notificationAccountsChanged)
        } catch {
            log.info("Could not sync wallet notification settings")
        }
    }

    /// Runs the change after the ones before it
    @discardableResult
    private func enqueueNotificationsUpdate(_ update: @escaping @Sendable () async -> Void) -> Task<Void, Never> {
        _notificationsUpdate.withLock { last in
            let task = Task { [previous = last] in
                await previous?.value
                await update()
            }
            last = task
            return task
        }
    }

    // MARK: - Misc
    
    /// Whether activities are being updated for the current account
    public var updatingActivities: Bool {
        accountId.map { accountId in
            _updatingActivitiesAccountIds.withLock { $0.contains(accountId) }
        } ?? false
    }

    /// Whether balances are being updated for the current account
    public var updatingBalance: Bool {
        accountId.map { accountId in
            _updatingBalanceAccountIds.withLock { $0.contains(accountId) }
        } ?? false
    }

    func setUpdatingActivities(accountId: String, isUpdating: Bool) {
        _updatingActivitiesAccountIds.withLock {
            if isUpdating { $0.insert(accountId) } else { $0.remove(accountId) }
        }
    }

    func setUpdatingBalance(accountId: String, isUpdating: Bool) {
        _updatingBalanceAccountIds.withLock {
            if isUpdating { $0.insert(accountId) } else { $0.remove(accountId) }
        }
    }

    private func clearUpdatingStatuses() {
        _updatingActivitiesAccountIds.withLock { $0 = [] }
        _updatingBalanceAccountIds.withLock { $0 = [] }
    }

    public func clean() {
        interactiveCommitDebouncer.cancel()
        sdkActivationRelay.cancel()
        currentAccountIdObservation?.cancel()
        currentAccountIdObservation = nil
        accountsObservation?.cancel()
        accountsObservation = nil
        _db = nil
        accountId = nil
        accountsById = [:]
        orderedAccountIds = []
        self.walletVersionsData = nil
        clearUpdatingStatuses()
    }
}

extension _AccountStore: DependencyKey {
    static public let liveValue: _AccountStore = .shared
    static public let previewValue: _AccountStore = {
        let accountStore = _AccountStore()
        accountStore.accountsById = [
            MAccount(
                id: "0-mainnet",
                title: "My Wallet",
                type: .mnemonic,
                byChain: [
                    .ton: AccountChain(address: "UQf7abcd1234efgh5678ijkl9012mnop34Aef3dsdaQ8N", domain: nil),
                    .tron: AccountChain(address: "TUQf7abcd1234efgh5678ijkl9012mnop34ef3dsdaPqh", domain: nil),
                ]
            ),
            MAccount(
                id: "1-mainnet",
                title: "Personal Wallet",
                type: .mnemonic,
                byChain: [
                    .ton: AccountChain(address: "UQf7abcd1234efgh5678ijkl9012mnop34ef3dsdaQ8N", domain: "tema.ton"),
                    .tron: AccountChain(address: "TUQf7abcd1234efgh5678ijkl9012mnop34ef3dsdacC9", domain: "screamingseagull.tron"),
                ]
            ),
            MAccount(
                id: "2-mainnet",
                title: "My Saved",
                type: .view,
                byChain: [
                    .ton: AccountChain(address: "UQf7abcd1234efgh5678ijkl9012mnop3456qrst7890d0Gh", domain: nil),
                ]
            ),
            MAccount(
                id: "3-testnet",
                title: "Just for Test",
                type: .view,
                byChain: [
                    .ton: AccountChain(address: "UQdk9876zyxw5432vuts2109rqpo8765nmlk4321jihg7654z7-d", domain: nil),
                ]
            ),
            MAccount(
                id: "4-mainnet",
                title: "Yet Another Walleeeeeeeeeeeeeeeeeeet",
                type: .mnemonic,
                byChain: [
                    .ton: AccountChain(address: "UQ2c1234abcd5678efgh9012ijkl3456mnop7890qrst2345Kd9A", domain: nil),
                ]
            ),
            MAccount(
                id: "5-mainnet",
                title: "Family Wallet",
                type: .hardware,
                byChain: [
                    .ton: AccountChain(address: "EQ9876abcd5432efgh2109ijkl8765mnop4321qrst7890klmn9-d", domain: nil),
                    .tron: AccountChain(address: "T9876543210abcdefghijklmnopqrstuvwxyz01234567890Va", domain: nil),
                ]
            ),
            MAccount(
                id: "6-mainnet",
                title: "Durov's Wallet",
                type: .view,
                byChain: [
                    .ton: AccountChain(address: "EQabcdef1234567890ghijklmnopqrstuvwxyzABCDEFGHIJKLMNOP", domain: "wolf.t.me"),
                ]
            ),
            MAccount(
                id: "7-mainnet",
                title: "Old Wallet",
                type: .mnemonic,
                byChain: [
                    .ton: AccountChain(address: "EQ1234abcd5678efgh9012ijkl3456mnop7890qrst2345uvwxwQ9", domain: nil),
                    .tron: AccountChain(address: "Tabcdef1234567890ghijklmnopqrstuvwxyzABCDEFGHIJKLMN0cH", domain: nil),
                ]
            ),
            MAccount(
                id: "8-mainnet",
                title: "Super Secret",
                type: .mnemonic,
                byChain: [
                    .ton: AccountChain(address: "UQc81234abcd5678efgh9012ijkl3456mnop7890qrst2345uvwxc4Zs", domain: nil),
                ]
            ),
            
        ].dictionaryByKey(\.id)
        accountStore.accountId = "0-mainnet"
        accountStore.orderedAccountIds = OrderedSet(accountStore.accountsById.keys.sorted())
        return accountStore
    }()
}

#if DEBUG
extension _AccountStore {
    public static func makePreview(accounts: [MAccount], selectedAccountId: String) -> _AccountStore {
        precondition(accounts.contains { $0.id == selectedAccountId })
        let store = _AccountStore()
        store.accountsById = accounts.dictionaryByKey(\.id)
        store.accountId = selectedAccountId
        store.orderedAccountIds = OrderedSet(accounts.map(\.id))
        return store
    }
}
#endif

extension DependencyValues {
    public var accountStore: _AccountStore {
        get { self[_AccountStore.self] }
        set { self[_AccountStore.self] = newValue }
    }
}

public enum ValueFetchingState<T: Sendable>: Sendable {
    case notSet
    case data(T)
}
