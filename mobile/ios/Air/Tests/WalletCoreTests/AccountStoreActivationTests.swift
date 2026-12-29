import Foundation
import GRDB
import Testing
import WalletContext
@testable import WalletCore

@Suite("Account Store Activation")
struct AccountStoreActivationTests {
    @Test
    func extensionWarningsSurviveRestartClearAndStayAccountScoped() async throws {
        let db = try makeDatabase()
        for id in ["risk-mainnet", "other-mainnet"] {
            let account = MAccount(id: id, title: id, type: .mnemonic,
                                   byChain: [.ton: AccountChain(address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c")])
            try await db.write { try account.insert($0) }
        }
        for state in [(true, true), (true, false), (false, true)] {
            let store = _AccountStore(db: db)
            _ = try await store.accountForActivation(accountId: "risk-mainnet")
            let update = try JSONDecoder().decode(ApiUpdate.UpdateAccount.self, from: Data(
                "{\"type\":\"updateAccount\",\"accountId\":\"risk-mainnet\",\"chain\":\"ton\",\"extensionState\":{\"hasUnknownExtension\":\(state.0),\"isSignatureAllowed\":\(state.1)}}".utf8
            ))
            await store.handleUpdateAccount(update: update)
            let restarted = _AccountStore(db: db)
            let cached = try await restarted.accountForActivation(accountId: "risk-mainnet")
            #expect(cached.getChainInfo(chain: .ton)?.extensionState?.hasUnknownExtension == state.0)
            #expect(cached.getChainInfo(chain: .ton)?.extensionState?.isSignatureAllowed == state.1)
            let other = try await restarted.accountForActivation(accountId: "other-mainnet")
            #expect(other.getChainInfo(chain: .ton)?.extensionState == nil)
        }
    }

    @Test(arguments: [ApiMfaRecoveryState.Phase.inProgress, .readyToFinish])
    func cachedRecoverySurvivesRelaunchAndAcceptsCancellation(phase: ApiMfaRecoveryState.Phase) async throws {
        let db = try makeDatabase()
        let account = MAccount(
            id: "recovery-mainnet", title: "Recovery", type: .mnemonic,
            byChain: [.ton: AccountChain(address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c")]
        )
        try await db.write { try account.insert($0) }
        func update(_ recovery: String) throws -> ApiUpdate.UpdateAccount {
            try JSONDecoder().decode(ApiUpdate.UpdateAccount.self, from: Data(
                "{\"type\":\"updateAccount\",\"accountId\":\"recovery-mainnet\",\"chain\":\"ton\",\"mfaRecovery\":\(recovery)}".utf8
            ))
        }
        let first = _AccountStore(db: db)
        _ = try await first.accountForActivation(accountId: account.id)
        await first.handleUpdateAccount(update: try update(
            "{\"phase\":\"\(phase.rawValue)\",\"blockedUntil\":4000000000}"
        ))

        let reopened = _AccountStore(db: db)
        let cached = try await reopened.accountForActivation(accountId: account.id)
        #expect(cached.getChainInfo(chain: .ton)?.mfaRecovery?.isRunning == true)
        #expect(!cached.supportsSend)

        await reopened.handleUpdateAccount(update: try update(
            "{\"phase\":\"cooldown\",\"blockedUntil\":4000000000}"
        ))
        #expect(reopened.accountsById[account.id]?.supportsSend == true)
        let restarted = try await _AccountStore(db: db).accountForActivation(accountId: account.id)
        #expect(restarted.getChainInfo(chain: .ton)?.mfaRecovery?.phase == .cooldown)
        #expect(restarted.getChainInfo(chain: .ton)?.mfaRecovery?.isRunning == false)
        #expect(restarted.supportsSend)
    }

    @Test
    func `Ledger wallets imported together and again have distinct names before observation`() async throws {
        let db = try makeDatabase()
        let store = _AccountStore(db: db)
        let first = ApiAddWalletResult(accountId: "0-mainnet", byChain: ["ton": AccountChain(address: "first")])
        let second = ApiAddWalletResult(accountId: "1-mainnet", byChain: ["ton": AccountChain(address: "second")])
        _ = try await store.storeLedgerAccount(first, network: .mainnet)
        _ = try await store.storeLedgerAccount(second, network: .mainnet)

        let reopened = _AccountStore(db: db)
        let repeated = ApiAddWalletResult(accountId: "2-mainnet", byChain: first.byChain)
        _ = try await reopened.storeLedgerAccount(repeated, network: .mainnet)

        let names = try await db.read { db in
            try MAccount.order(Column("id")).fetchAll(db).map(\.displayName)
        }
        #expect(names == [APP_NAME, "Ledger 2", "Ledger 3"])
    }

    @Test
    func `Ledger names skip existing titles on the same network and ignore temporary wallets`() async throws {
        let db = try makeDatabase()
        let store = _AccountStore(db: db)
        let existing = MAccount(
            id: "0-mainnet", title: "Ledger 2", type: .mnemonic,
            byChain: [.ton: AccountChain(address: "existing")]
        )
        try await db.write { db in
            try existing.insert(db)
            try viewAccount(id: "0-testnet", isTemporary: true).insert(db)
        }

        let first = try await store.storeLedgerAccount(.init(accountId: "1-mainnet", byChain: [:]), network: .mainnet)
        let second = try await store.storeLedgerAccount(.init(accountId: "2-mainnet", byChain: [:]), network: .mainnet)
        #expect(first.displayName == "Ledger 1")
        #expect(second.displayName == "Ledger 3")

        let testnet = try await store.storeLedgerAccount(.init(accountId: "1-testnet", byChain: [:]), network: .testnet)
        let nextTestnet = try await store.storeLedgerAccount(.init(accountId: "2-testnet", byChain: [:]), network: .testnet)
        #expect(testnet.displayName == "Testnet \(APP_NAME)")
        #expect(nextTestnet.displayName == "Testnet Ledger 2")
    }

    /// Adding a chain from Receive preselects the device's wallet at the account's Ledger index, so a rewrite of the
    /// account's chains must not drop it
    @Test
    func `Ledger index of an added chain survives later updates of the chain and a relaunch`() async throws {
        let db = try makeDatabase()
        let account = MAccount(
            id: "ledger-mainnet", title: "Ledger", type: .hardware,
            byChain: [.ton: AccountChain(address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c")]
        )
        try await db.write { try account.insert($0) }
        func update(_ fields: String) throws -> ApiUpdate.UpdateAccount {
            try JSONDecoder().decode(ApiUpdate.UpdateAccount.self, from: Data(
                "{\"type\":\"updateAccount\",\"accountId\":\"ledger-mainnet\",\"chain\":\"solana\",\(fields)}".utf8
            ))
        }
        let store = _AccountStore(db: db)
        _ = try await store.accountForActivation(accountId: account.id)
        await store.handleUpdateAccount(update: try update(
            "\"address\":\"6uNmWh4xDP2iPCeQpvYmMMmx5Xjpi9zJsvcKyftLy8ri\",\"ledgerIndex\":3"
        ))
        // A later update of the chain carries no Ledger index
        await store.handleUpdateAccount(update: try update("\"domain\":\"ledger.sol\""))

        let restarted = try await _AccountStore(db: db).accountForActivation(accountId: account.id)
        #expect(restarted.getChainInfo(chain: .solana)?.ledgerIndex == 3)
        #expect(restarted.getChainInfo(chain: .solana)?.domain == "ledger.sol")
        #expect(restarted.getChainInfo(chain: .ton)?.ledgerIndex == nil)
    }

    @Test
    func `the other key flag survives a relaunch and updates without it until false clears it`() async throws {
        let db = try makeDatabase()
        let account = MAccount(
            id: "other-key-mainnet", title: "Other key", type: .mnemonic,
            byChain: [.tron: AccountChain(address: "TUQf7abcd1234efgh5678ijkl9012mnop3")]
        )
        try await db.write { try account.insert($0) }
        func update(_ fields: String) throws -> ApiUpdate.UpdateAccount {
            try JSONDecoder().decode(ApiUpdate.UpdateAccount.self, from: Data(
                "{\"type\":\"updateAccount\",\"accountId\":\"other-key-mainnet\",\"chain\":\"tron\",\(fields)}".utf8
            ))
        }
        let store = _AccountStore(db: db)
        _ = try await store.accountForActivation(accountId: account.id)
        await store.handleUpdateAccount(update: try update("\"isMultisig\":false,\"canOthersSpend\":true"))
        #expect(store.accountsById[account.id]?.keyWarning == .otherKey(.tron))
        await store.handleUpdateAccount(update: try update("\"isMultisig\":true"))

        let reopened = _AccountStore(db: db)
        let cached = try await reopened.accountForActivation(accountId: account.id)
        #expect(cached.getChainInfo(chain: .tron)?.isMultisig == true)
        #expect(cached.getChainInfo(chain: .tron)?.canOthersSpend == true)

        await reopened.handleUpdateAccount(update: try update("\"isMultisig\":false,\"canOthersSpend\":false"))
        let restarted = try await _AccountStore(db: db).accountForActivation(accountId: account.id)
        #expect(restarted.getChainInfo(chain: .tron)?.canOthersSpend == false)
        #expect(restarted.keyWarning == nil)
    }

    @Test
    func `the multisig warning wins over the other key warning and view wallets never show the latter`() {
        func warning(type: AccountType, isMultisig: Bool, canOthersSpend: Bool) -> AccountKeyWarning? {
            var tron = AccountChain(address: "tron-address")
            tron.canOthersSpend = canOthersSpend
            return MAccount(id: "key-warning-mainnet", title: nil, type: type, byChain: [
                .ton: AccountChain(address: "ton-address", isMultisig: isMultisig),
                .tron: tron,
            ]).keyWarning
        }

        #expect(warning(type: .mnemonic, isMultisig: false, canOthersSpend: false) == nil)
        #expect(warning(type: .mnemonic, isMultisig: false, canOthersSpend: true) == .otherKey(.tron))
        #expect(warning(type: .hardware, isMultisig: false, canOthersSpend: true) == .otherKey(.tron))
        #expect(warning(type: .mnemonic, isMultisig: true, canOthersSpend: true) == .multisig)
        #expect(warning(type: .view, isMultisig: false, canOthersSpend: true) == nil)
        #expect(warning(type: .view, isMultisig: true, canOthersSpend: true) == .multisig)
    }

    @Test(arguments: [ApiMfaRecoveryState.Phase.inProgress, .removed])
    func recoveryReadUpdatesHomeCapabilitiesAndSecurityState(phase: ApiMfaRecoveryState.Phase) async throws {
        let db = try makeDatabase()
        var chain = AccountChain(address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c")
        chain.mfa = AccountMfa(address: "test-extension")
        let account = MAccount(id: "1-mainnet", title: "Recovery", type: .mnemonic, byChain: [.ton: chain])
        try await db.write { try account.insert($0) }
        let store = _AccountStore(db: db)
        _ = try await store.accountForActivation(accountId: account.id)
        let recovery = try JSONDecoder().decode(ApiMfaRecoveryState.self, from: Data(
            "{\"phase\":\"\(phase.rawValue)\",\"blockedUntil\":4000000000}".utf8
        ))

        try await store.updateMfaRecovery(accountId: account.id, recovery: recovery)

        let updated = try #require(store.accountsById[account.id])
        #expect(updated.supportsSend == (phase == .removed))
        #expect((updated.getChainInfo(chain: .ton)?.mfa == nil) == (phase == .removed))
        let restored = try await _AccountStore(db: db).accountForActivation(accountId: account.id)
        #expect(restored.getChainInfo(chain: .ton)?.mfaRecovery == recovery)
        #expect(restored.getChainInfo(chain: .ton)?.mfa == updated.getChainInfo(chain: .ton)?.mfa)
    }

    @Test
    func `bootstrap restores a missing common row without inventing a migration date or replacing a saved wallet`() async throws {
        let db = try makeDatabase()
        try await db.write { db in
            try viewAccount(id: "first").insert(db)
            try db.execute(sql: "DELETE FROM common")
        }

        await DatabaseBootstrap.restoreCommonRowIfMissing(db: db)
        try await db.write { db in
            let count = try Int.fetchOne(
                db,
                sql: "SELECT COUNT(*) FROM common WHERE id = 0 AND current_account_id IS NULL AND switched_from_capacitor_dt IS NULL"
            )
            #expect(count == 1)
            try db.execute(sql: "UPDATE common SET current_account_id = 'first', switched_from_capacitor_dt = '2020-03-01'")
        }

        await DatabaseBootstrap.restoreCommonRowIfMissing(db: db)
        try await db.read { db in
            let count = try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM common")
            let saved = try String.fetchOne(db, sql: "SELECT current_account_id FROM common")
            let date = try String.fetchOne(db, sql: "SELECT switched_from_capacitor_dt FROM common")
            #expect(count == 1)
            #expect(saved == "first")
            #expect(date == "2020-03-01")
        }
    }

    @Test(arguments: [nil, "temporary", "first"] as [String?])
    @MainActor
    func `startup restores the saved selection or persists the first ordered wallet before returning`(saved: String?) async throws {
        let db = try makeDatabase()
        try await db.write { db in
            try viewAccount(id: "first").insert(db)
            try viewAccount(id: "second").insert(db)
            try viewAccount(id: "temporary", isTemporary: true).insert(db)
            try MOrderedAccountIds(orderedAccountIds: ["second", "first"]).upsert(db)
            try db.execute(
                sql: "UPDATE common SET current_account_id = ?, switched_from_capacitor_dt = '2020-03-01'",
                arguments: [saved]
            )
        }

        try await withStartupStore(db: db) { store, sent in
            let expected = saved == "first" ? "first" : "second"
            #expect(!store.needsStartupSelectionRetry)
            #expect(store.accountId == expected)
            #expect(store.activateStartupAccount()?.id == expected)
            try await waitForSelection { !sent.withLock { $0.isEmpty } }
            #expect(sent.withLock { $0 } == [expected])
            try await db.read { db in
                let saved = try String.fetchOne(db, sql: "SELECT current_account_id FROM common")
                let date = try String.fetchOne(db, sql: "SELECT switched_from_capacitor_dt FROM common")
                #expect(saved == expected)
                #expect(date == "2020-03-01")
            }
        }
    }

    @Test(arguments: [false, true])
    @MainActor
    func `a newer swipe survives a delayed bridge and persists after the debounce`(retry: Bool) async throws {
        let db = try makeDatabase()
        try await db.write { db in
            try viewAccount(id: "first").insert(db)
            try viewAccount(id: "second").insert(db)
            try MOrderedAccountIds(orderedAccountIds: ["first", "second"]).upsert(db)
            try db.execute(sql: "UPDATE common SET current_account_id = 'first'")
            if retry { try db.execute(sql: "ALTER TABLE common RENAME TO unavailable_common") }
        }
        try await withStartupStore(db: db) { store, sent in
            if retry {
                try await db.write { try $0.execute(sql: "ALTER TABLE unavailable_common RENAME TO common") }
                await store.retryStartupSelection()
            }
            #expect(store.accountId == "first")
            store.activateAccountInteractively(accountId: "second")
            #expect(store.activateStartupAccount()?.id == "second")

            try await waitForSelection {
                let saved = try await db.read { try String.fetchOne($0, sql: "SELECT current_account_id FROM common") }
                return saved == "second" && sent.withLock { $0.last } == "second"
            }
            #expect(store.accountId == "second")
            #expect(Set(sent.withLock { $0 }) == ["second"])
        }
    }

    @Test
    @MainActor
    func `a failed read leaves wallets available for recovery and Retry activates only the saved wallet`() async throws {
        let db = try makeDatabase()
        try await db.write { db in
            try viewAccount(id: "first").insert(db)
            try viewAccount(id: "second").insert(db)
            try MOrderedAccountIds(orderedAccountIds: ["first", "second"]).upsert(db)
            try db.execute(sql: "UPDATE common SET current_account_id = 'second'")
            try db.execute(sql: "ALTER TABLE common RENAME TO unavailable_common")
        }

        try await withStartupStore(db: db) { store, sent in
            #expect(store.needsStartupSelectionRetry)
            #expect(store.orderedAccounts.map(\.id) == ["first", "second"])
            #expect(store.activateStartupAccount() == nil)
            await store.retryStartupSelection()
            #expect(store.needsStartupSelectionRetry)
            try await db.write { db in
                try db.execute(sql: "UPDATE accounts SET title = 'Updated' WHERE id = 'first'")
            }
            try await waitForSelection { store.accountsById["first"]?.title == "Updated" }
            #expect(store.account == nil)
            #expect(store.accountId == nil)
            try await store.reactivateCurrentAccount()

            try await db.write { try $0.execute(sql: "ALTER TABLE unavailable_common RENAME TO common") }
            await store.retryStartupSelection()
            #expect(!store.needsStartupSelectionRetry)
            #expect(store.accountId == "second")
            #expect(store.activateStartupAccount()?.id == "second")
            try await waitForSelection { !sent.withLock { $0.isEmpty } }
            #expect(sent.withLock { $0 } == ["second"])
            let persisted = try await db.read { try String.fetchOne($0, sql: "SELECT current_account_id FROM common") }
            #expect(persisted == "second")
        }
    }

    @Test
    @MainActor
    func `a still missing singleton blocks activation even after a repair attempt`() async throws {
        let db = try makeDatabase()
        try await db.write { db in
            try viewAccount(id: "first").insert(db)
            try db.execute(sql: "DELETE FROM common")
            try db.execute(sql: "CREATE TRIGGER refuse_insert BEFORE INSERT ON common BEGIN SELECT RAISE(IGNORE); END")
        }
        await DatabaseBootstrap.restoreCommonRowIfMissing(db: db)
        let store = _AccountStore(db: db)
        defer { store.clean() }
        try store.use(db: db)
        await store.retryStartupSelection()

        #expect(store.needsStartupSelectionRetry)
        #expect(store.accountId == nil)
        #expect(store.activateStartupAccount() == nil)
        let count = try await db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM common") }
        #expect(count == 0)
    }

    @Test
    @MainActor
    func `Retry honors the wallet chosen during a conditional repair`() async throws {
        let db = try makeDatabase()
        try await db.write { db in
            try viewAccount(id: "first").insert(db)
            try viewAccount(id: "second").insert(db)
            try MOrderedAccountIds(orderedAccountIds: ["first", "second"]).upsert(db)
            try db.execute(sql: "CREATE TRIGGER refuse_update BEFORE UPDATE ON common BEGIN SELECT RAISE(IGNORE); END")
        }
        try await withStartupStore(db: db) { store, sent in
            #expect(store.needsStartupSelectionRetry)
            #expect(store.accountId == nil)
            #expect(store.activateStartupAccount() == nil)

            try await db.write { db in
                try db.execute(sql: "DROP TRIGGER refuse_update")
                try db.execute(sql: """
                    CREATE TRIGGER choose_second BEFORE UPDATE OF current_account_id ON common
                    WHEN NEW.current_account_id = 'first' BEGIN
                        UPDATE common SET current_account_id = 'second';
                        SELECT RAISE(IGNORE);
                    END
                    """)
            }
            await store.retryStartupSelection()
            #expect(!store.needsStartupSelectionRetry)
            #expect(store.activateStartupAccount()?.id == "second")
            try await waitForSelection { !sent.withLock { $0.isEmpty } }
            #expect(sent.withLock { $0 } == ["second"])
            let reopened = _AccountStore(db: db)
            defer { reopened.clean() }
            try reopened.use(db: db)
            #expect(reopened.accountId == "second")
        }
    }

    @Test(arguments: [false, true])
    @MainActor
    func `a swipe during a committed switch rolls back only to the last saved wallet`(refuseSwipe: Bool) async throws {
        let db = try makeDatabase()
        try await db.write { db in
            for id in ["first", "second", "third"] {
                try viewAccount(id: id).insert(db)
            }
            try MOrderedAccountIds(orderedAccountIds: ["first", "second", "third"]).upsert(db)
            try db.execute(sql: "UPDATE common SET current_account_id = 'first'")
            if refuseSwipe {
                try db.execute(sql: """
                    CREATE TRIGGER refuse_third BEFORE UPDATE OF current_account_id ON common
                    WHEN NEW.current_account_id = 'third' BEGIN SELECT RAISE(IGNORE); END
                    """)
            }
        }
        try await withStartupStore(db: db) { store, sent in
            let send = _AccountStore.sendActivation
            try await db.writeWithoutTransaction { db in
                // Swipe after the second wallet is durable, before the writer resumes its caller.
                db.afterNextTransaction { _ in
                    DispatchQueue.main.sync {
                        MainActor.assumeIsolated {
                            _AccountStore.$sendActivation.withValue(send) {
                                store.activateAccountInteractively(accountId: "third")
                            }
                        }
                    }
                }
            }

            await #expect(throws: CancellationError.self) {
                try await store.activateAccount(accountId: "second")
            }
            #expect(store.accountId == "third")
            try await waitForSelection { !sent.withLock { $0.isEmpty } }

            let expected = refuseSwipe ? "second" : "third"
            let saved = try await db.read { try String.fetchOne($0, sql: "SELECT current_account_id FROM common") }
            #expect(saved == expected)
            #expect(store.accountId == expected)
            #expect(sent.withLock { $0 } == [expected])
        }
    }

    @Test(arguments: [false, true])
    @MainActor
    func `a zero row switch keeps the previous wallet in the store and SDK`(interactive: Bool) async throws {
        let db = try makeDatabase()
        try await db.write { db in
            try viewAccount(id: "first").insert(db)
            try viewAccount(id: "second").insert(db)
            try db.execute(sql: "UPDATE common SET current_account_id = 'first'")
        }
        try await withStartupStore(db: db) { store, sent in
            try await db.write { try $0.execute(sql: "DELETE FROM common") }

            if interactive {
                store.activateAccountInteractively(accountId: "second")
                #expect(store.accountId == "second")
            } else {
                await #expect(throws: AccountSelectionError.self) {
                    try await store.activateAccount(accountId: "second")
                }
            }
            try await waitForSelection { !sent.withLock { $0.isEmpty } }
            #expect(store.accountId == "first")
            #expect(sent.withLock { $0 } == ["first"])
        }
    }

    @Test
    @MainActor
    func `a fresh install can activate an imported wallet and follows removal of that wallet`() async throws {
        let db = try makeDatabase()
        try await withStartupStore(db: db) { store, sent in
            #expect(!store.needsStartupSelectionRetry)
            #expect(store.accountId == nil)
            try await db.write { db in
                try viewAccount(id: "first").insert(db)
                try viewAccount(id: "second").insert(db)
            }
            try await store.activateAccount(accountId: "second", isNew: true)
            try await waitForSelection { sent.withLock { $0.last } == "second" && store.orderedAccounts.count == 2 }
            #expect(store.account?.id == "second")
            try await db.write { try $0.execute(sql: "DELETE FROM accounts WHERE id = 'second'") }
            try await waitForSelection { store.account?.id == "first" }
            #expect(!store.needsStartupSelectionRetry)
            let persisted = try await db.read { try String.fetchOne($0, sql: "SELECT current_account_id FROM common") }
            #expect(persisted == nil)
        }
    }

    @Test
    func `saved view wallet can activate before database observation arrives`() async throws {
        let db = try makeDatabase()
        let store = _AccountStore(db: db)
        let account = viewAccount(id: "1-mainnet")
        try await db.write { db in
            try account.insert(db)
        }
        #expect(store.accountsById[account.id] == nil)

        let resolved = try await store.accountForActivation(accountId: account.id)

        #expect(resolved == account)
        #expect(store.accountsById[account.id] == account)
        #expect(Array(store.orderedAccountIds) == [account.id])
        #expect(store.orderedAccounts == [account])
        let persistedOrder = try await db.read { db in
            try MOrderedAccountIds.fetchOne(db, key: SINGLETON_TABLE_ROW_ID)?.orderedAccountIds
        }
        #expect(persistedOrder == [account.id])
    }

    @Test
    func `resolving another saved wallet preserves custom order without duplicates`() async throws {
        let db = try makeDatabase()
        let store = _AccountStore(db: db)
        let first = viewAccount(id: "1-mainnet")
        let second = viewAccount(id: "2-mainnet")
        let third = viewAccount(id: "3-mainnet")
        try await db.write { db in
            try first.insert(db)
            try second.insert(db)
            try third.insert(db)
        }

        _ = try await store.accountForActivation(accountId: first.id)
        _ = try await store.accountForActivation(accountId: second.id)
        store.reorderAccounts(newOrderHint: [second.id, first.id])
        _ = try await store.accountForActivation(accountId: third.id)
        _ = try await store.accountForActivation(accountId: second.id)

        #expect(store.accountsById == [first.id: first, second.id: second, third.id: third])
        #expect(store.orderedAccounts == [second, first, third])
        let persistedOrder = try await db.read { db in
            try MOrderedAccountIds.fetchOne(db, key: SINGLETON_TABLE_ROW_ID)?.orderedAccountIds
        }
        #expect(persistedOrder == [second.id, first.id, third.id])
    }

    @Test
    func `temporary view wallet stays outside the saved wallet order`() async throws {
        let db = try makeDatabase()
        let store = _AccountStore(db: db)
        let saved = viewAccount(id: "1-mainnet")
        let temporaryAccount = viewAccount(id: "2-mainnet", isTemporary: true)
        try await db.write { db in
            try saved.insert(db)
            try temporaryAccount.insert(db)
        }
        _ = try await store.accountForActivation(accountId: saved.id)

        let resolved = try await store.accountForActivation(accountId: temporaryAccount.id)

        #expect(resolved == temporaryAccount)
        #expect(store.accountsById[temporaryAccount.id] == temporaryAccount)
        #expect(store.orderedAccounts == [saved])
        let persistedOrder = try await db.read { db in
            try MOrderedAccountIds.fetchOne(db, key: SINGLETON_TABLE_ROW_ID)?.orderedAccountIds
        }
        #expect(persistedOrder == [saved.id])
    }

    @Test
    func `cached wallet activation does not need a database read`() async throws {
        let db = try makeDatabase()
        let store = _AccountStore(db: db)
        let account = viewAccount(id: "1-mainnet")
        try await db.write { db in
            try account.insert(db)
        }
        _ = try await store.accountForActivation(accountId: account.id)
        try db.close()

        let resolved = try await store.accountForActivation(accountId: account.id)

        #expect(resolved == account)
    }

    @Test
    func `unknown wallet still fails activation without changing the store`() async throws {
        let db = try makeDatabase()
        let store = _AccountStore(db: db)

        await #expect(throws: SdkError.self) {
            try await store.activateAccount(accountId: "missing-mainnet")
        }

        #expect(store.accountsById.isEmpty)
        #expect(store.orderedAccountIds.isEmpty)
        #expect(store.accountId == nil)
        let persistedAccountId = try await db.read { db in
            try String.fetchOne(db, sql: "SELECT current_account_id FROM common")
        }
        #expect(persistedAccountId == nil)
    }
}

@MainActor
private func withStartupStore(
    db: DatabaseQueue,
    test: (_AccountStore, UnfairLock<[String]>) async throws -> Void
) async throws {
    let sent = UnfairLock<[String]>(initialState: [])
    try await _AccountStore.$sendActivation.withValue({ id in sent.withLock { $0.append(id) } }) {
        let store = _AccountStore(db: db)
        defer { store.clean() }
        try store.use(db: db)
        try await test(store, sent)
    }
}

@MainActor
private func waitForSelection(_ condition: () async throws -> Bool) async throws {
    for _ in 0..<300 {
        if try await condition() { return }
        try await Task.sleep(for: .milliseconds(10))
    }
    Issue.record("Timed out waiting for wallet selection")
}

private func makeDatabase() throws -> DatabaseQueue {
    let db = try DatabaseQueue()
    try makeMigrator().migrate(db)
    return db
}

private func viewAccount(id: String, isTemporary: Bool? = nil) -> MAccount {
    MAccount(
        id: id,
        title: "wolf.t.me",
        type: .view,
        byChain: [.ton: AccountChain(address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c")],
        isTemporary: isTemporary
    )
}
