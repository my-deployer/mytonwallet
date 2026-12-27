import Testing
@testable import WalletCore

@Suite("SDK Storage Migration")
struct SDKStorageMigrationTests {
    private static let mnemonicAccounts = #"{"0-mainnet":{"type":"view","byChain":{}},"1-mainnet":{"type":"bip39","byChain":{}}}"#
    private static let tonAccounts = #"{"0-mainnet":{"type":"ton","byChain":{}}}"#
    private static let accountsWithoutSecrets = #"{"0-mainnet":{"type":"view","byChain":{}},"1-mainnet":{"type":"ledger","byChain":{}}}"#

    @Test
    func `a missing version is pending for mnemonic accounts`() {
        #expect(SDKStorageMigration.isPending(storedAccountsJSON: Self.mnemonicAccounts, storedStateVersionJSON: nil))
    }

    @Test
    func `version 23 is pending for mnemonic accounts`() {
        #expect(SDKStorageMigration.isPending(storedAccountsJSON: Self.mnemonicAccounts, storedStateVersionJSON: "23"))
    }

    @Test
    func `version 23 is pending for legacy TON accounts`() {
        #expect(SDKStorageMigration.isPending(storedAccountsJSON: Self.tonAccounts, storedStateVersionJSON: "23"))
    }

    @Test
    func `version 24 is not pending`() {
        #expect(!SDKStorageMigration.isPending(storedAccountsJSON: Self.mnemonicAccounts, storedStateVersionJSON: "24"))
    }

    @Test
    func `a later version is not pending`() {
        #expect(!SDKStorageMigration.isPending(storedAccountsJSON: Self.mnemonicAccounts, storedStateVersionJSON: "25"))
    }

    @Test
    func `a version stored as a numeric string is read like a number`() {
        #expect(!SDKStorageMigration.isPending(storedAccountsJSON: Self.mnemonicAccounts, storedStateVersionJSON: #""24""#))
        #expect(SDKStorageMigration.isPending(storedAccountsJSON: Self.mnemonicAccounts, storedStateVersionJSON: #""23""#))
    }

    @Test
    func `accounts without secrets are not pending`() {
        #expect(!SDKStorageMigration.isPending(storedAccountsJSON: Self.accountsWithoutSecrets, storedStateVersionJSON: "23"))
        #expect(!SDKStorageMigration.isPending(storedAccountsJSON: Self.accountsWithoutSecrets, storedStateVersionJSON: nil))
    }

    @Test
    func `no stored accounts are not pending`() {
        #expect(!SDKStorageMigration.isPending(storedAccountsJSON: nil, storedStateVersionJSON: "23"))
        #expect(!SDKStorageMigration.isPending(storedAccountsJSON: "{}", storedStateVersionJSON: nil))
    }

    @Test(arguments: ["", "abc", "null", "{}", "[24]", #""v24""#])
    func `a malformed version is pending for mnemonic accounts`(storedStateVersionJSON: String) {
        #expect(SDKStorageMigration.isPending(
            storedAccountsJSON: Self.mnemonicAccounts,
            storedStateVersionJSON: storedStateVersionJSON
        ))
    }

    @Test(arguments: ["", "not json", "[]", "42"])
    func `malformed accounts are pending below the version`(storedAccountsJSON: String) {
        #expect(SDKStorageMigration.isPending(storedAccountsJSON: storedAccountsJSON, storedStateVersionJSON: "23"))
    }

    @Test
    func `malformed accounts are not pending from the version`() {
        #expect(!SDKStorageMigration.isPending(storedAccountsJSON: "not json", storedStateVersionJSON: "24"))
    }
}
