package io.mywallet.app_air.walletcore.helpers

import io.mywallet.app_air.walletcontext.secureStorage.WSecureStorage
import org.json.JSONException
import org.json.JSONObject

/**
 * The SDK storage migration that upgrades the accounts with a secret to every chain. It is pending
 * below [WSecureStorage.MIN_STORAGE_VERSION_FOR_AUTH_BYPASS], and the SDK holds every backend request
 * until the app unlock hands its token to a run, which finishes the migration once no account needs it.
 */
internal object MultichainUpgradeMigration {
    private val SECRET_ACCOUNT_TYPES = setOf("bip39", "ton")

    fun isPending(): Boolean =
        isPending(WSecureStorage.allAccounts(), WSecureStorage.getStateVersion())

    // Unreadable accounts count as pending: that costs one upgrade run, while the opposite leaves the backend held
    fun isPending(storedAccountsJSON: String, storedStateVersion: String): Boolean {
        val stateVersion = storedStateVersion.toIntOrNull()
        if (stateVersion != null &&
            stateVersion >= WSecureStorage.MIN_STORAGE_VERSION_FOR_AUTH_BYPASS
        ) {
            return false
        }
        if (storedAccountsJSON.isEmpty()) {
            return false
        }

        val accounts = try {
            JSONObject(storedAccountsJSON)
        } catch (_: JSONException) {
            return true
        }
        return accounts.keys().asSequence().any { accountId ->
            accounts.optJSONObject(accountId)?.optString("type") in SECRET_ACCOUNT_TYPES
        }
    }
}
