package io.mywallet.app_air.uifutures.viewControllers.futuresEdit

import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class FuturesErrorTextTest {
    @Test
    fun anOrderTheExchangeRefusedSaysSoUnlessItsCodeTellsMore() {
        val refusal = "[HL_EXCHANGE_ERROR] Insufficient margin to place order. asset=0"

        assertEquals("PerpsOrderRejected", futuresErrorText(refusal))
        assertEquals(
            "PerpsWithdrawalRejected",
            futuresErrorText("PerpsWithdrawalRejected: $refusal")
        )
        assertEquals("PerpsOrderNotPlaced", futuresErrorText("PerpsOrderNotPlaced: $refusal"))
        assertEquals("PerpsOrderNotSigned", futuresErrorText("PerpsOrderNotSigned: Invalid build"))
        assertEquals("PerpsUnavailable", futuresErrorText("Bad request"))
    }

    @Test
    fun aPaymentTokenNoProviderQuotesIsNamedWhereItIsKnown() {
        val dictionary = LocaleController::class.java.getDeclaredField("dictionary")
            .apply { isAccessible = true }
        val previous = dictionary.get(null)
        dictionary.set(null, mapOf("\$perps_payment_token_unavailable" to "No %token% now."))
        try {
            assertEquals(
                "No USD₮ TON now.",
                errorText("""{"symbol":"USD₮","network":"TON"}""")
            )
            assertEquals("No BNB now.", errorText("""{"symbol":"BNB"}"""))
            assertEquals("PerpsRouteUnavailable", errorText("{}"))
            assertEquals("PerpsRouteUnavailable", futuresErrorText("PerpsRouteUnavailable"))
        } finally {
            dictionary.set(null, previous)
        }
    }

    private fun errorText(details: String) =
        futuresErrorText("PerpsRouteUnavailable", JSONObject(details))
}
