package io.mywallet.app_air.walletcore.stores

import android.content.ContextWrapper
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcore.TON_USDT_TOKEN_ID
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

class DefaultTokensTest {
    private val contextField =
        ApplicationContextHolder::class.java.getDeclaredField("applicationContext")
            .apply { isAccessible = true }
    private val previousContext = contextField.get(null)

    @Before
    fun setUp() = contextField.set(
        null,
        object : ContextWrapper(null) {
            override fun getPackageName() = "org.mytonwallet.app"
        }
    )

    @After
    fun tearDown() = contextField.set(null, previousContext)

    // Without the address a transfer of the token goes out as the native coin
    @Test
    fun `every token of the fallback list that is not a native coin has its contract address`() {
        val withoutAddress = DefaultTokens.tokens.values
            .filter { !it.isBlockchainNative && it.tokenAddress.isNullOrBlank() }
            .map { it.tokenId }

        assertEquals(emptyList<String>(), withoutAddress)
        assertEquals(
            "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs",
            DefaultTokens.tokens[TON_USDT_TOKEN_ID]?.tokenAddress
        )
    }
}
