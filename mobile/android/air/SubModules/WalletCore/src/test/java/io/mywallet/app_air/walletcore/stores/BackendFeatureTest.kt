package io.mywallet.app_air.walletcore.stores

import android.content.Context
import android.content.ContextWrapper
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class BackendFeatureTest {
    private val contextField =
        ApplicationContextHolder::class.java.getDeclaredField("applicationContext")
            .apply { isAccessible = true }
    private val previousContext = contextField.get(null)

    @Before
    fun setUp() {
        contextField.set(
            null,
            object : ContextWrapper(null) {
                override fun getPackageName() = "org.mytonwallet.app"
            }
        )
    }

    @After
    fun tearDown() {
        apply(null)
        contextField.set(null, previousContext as Context?)
    }

    @Test
    fun onlyNamedFeaturesAreOn() {
        apply(listOf("unknown"))
        assertFalse(ConfigStore.isEnabled(BackendFeature.LEDGER_CHAINS))
        apply(listOf("unknown", "ledgerChains"))
        assertTrue(ConfigStore.isEnabled(BackendFeature.LEDGER_CHAINS))
    }

    @Test
    fun absentAndMalformedListsTurnEverythingOff() {
        for (value in listOf(null, "ledgerChains", emptyList<String>(), listOf(1))) {
            apply(listOf("ledgerChains"))
            apply(value)
            assertFalse("$value", ConfigStore.isEnabled(BackendFeature.LEDGER_CHAINS))
        }
    }

    @Test
    fun ledgerOffersTonAloneUntilItsChainsAreOn() {
        apply(null)
        assertEquals(listOf(MBlockchain.ton), MBlockchain.ledgerChains)
        apply(listOf("ledgerChains"))
        assertTrue(MBlockchain.ledgerChains.size > 1)
    }

    private fun apply(enabledFeatures: Any?) =
        ConfigStore.init(ApiUpdate.ApiUpdateConfig(enabledFeatures = enabledFeatures))
}
