import Foundation
import WalletContext

enum SDKStorageMigration {
    /// Whether the SDK storage still waits for a migration that needs the secrets, judged from the raw JSON values the
    /// SDK keeps under `accounts` and `stateVersion`. Until `Api.runSecretMigrations` runs after the unlock,
    /// the SDK holds every backend request. A value that cannot be read counts as pending, which costs a password
    /// prompt at most.
    static func isPending(storedAccountsJSON: String?, storedStateVersionJSON: String?) -> Bool {
        if let stateVersion = parseStateVersion(storedStateVersionJSON),
           stateVersion >= MIN_STORAGE_VERSION_FOR_AUTH_BYPASS {
            return false
        }
        guard let storedAccountsJSON else {
            return false
        }
        guard let data = storedAccountsJSON.data(using: .utf8),
              let accounts = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return true
        }
        return accounts.values.contains { account in
            let type = (account as? [String: Any])?["type"] as? String
            return type == "bip39" || type == "ton"
        }
    }

    /// The SDK writes the version as a JSON number and reads it with `Number()`, which also accepts a numeric string
    private static func parseStateVersion(_ json: String?) -> Int? {
        guard let data = json?.data(using: .utf8),
              let value = try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed) else {
            return nil
        }
        if let string = value as? String {
            return Int(string.trimmingCharacters(in: .whitespaces))
        }
        return value as? Int
    }
}
