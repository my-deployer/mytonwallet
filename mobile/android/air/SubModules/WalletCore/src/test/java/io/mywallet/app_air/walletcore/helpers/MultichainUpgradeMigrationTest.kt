package io.mywallet.app_air.walletcore.helpers

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MultichainUpgradeMigrationTest {
    @Test
    fun `accounts with a secret keep the migration pending below the bypass version`() {
        assertTrue(MultichainUpgradeMigration.isPending(accountsJSON("bip39"), "23"))
        assertTrue(MultichainUpgradeMigration.isPending(accountsJSON("view", "ton"), "23"))
    }

    @Test
    fun `missing storage version keeps the migration pending`() {
        assertTrue(MultichainUpgradeMigration.isPending(accountsJSON("bip39"), ""))
    }

    @Test
    fun `bypass version finishes the migration`() {
        assertFalse(MultichainUpgradeMigration.isPending(accountsJSON("bip39"), "24"))
        assertFalse(MultichainUpgradeMigration.isPending(accountsJSON("bip39"), "25"))
    }

    @Test
    fun `accounts without a secret need no migration`() {
        assertFalse(MultichainUpgradeMigration.isPending(accountsJSON("ledger", "view"), "23"))
        assertFalse(MultichainUpgradeMigration.isPending("", ""))
    }

    @Test
    fun `unreadable accounts keep the migration pending`() {
        assertTrue(MultichainUpgradeMigration.isPending("not-json", "23"))
    }

    private fun accountsJSON(vararg types: String): String = types
        .mapIndexed { index, type -> "\"account-$index\":{\"type\":\"$type\",\"byChain\":{}}" }
        .joinToString(",", "{", "}")
}
