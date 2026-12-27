package io.mywallet.uihome.yearRecap

import io.mywallet.app_air.walletcore.moshi.ApiYearRecap
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class YearRecapInvitationTest {
    @Test
    fun recapIsInvitedToByItsBannerUntilTheUserClosesIt() {
        assertEquals(YearRecapInvitation.BANNER, invitation())
    }

    @Test
    fun closedBannerLeavesTheCapsule() {
        assertEquals(
            YearRecapInvitation.CAPSULE,
            invitation(closedBannerIds = setOf("quantum-protection", "year-recap-banner-2026"))
        )
    }

    @Test
    fun bannerClosedAYearAgoComesBack() {
        assertEquals(
            YearRecapInvitation.BANNER,
            invitation(closedBannerIds = setOf("year-recap-banner-2025"))
        )
    }

    @Test
    fun closedBannerLeavesNothingWithoutARecapToShow() {
        val closed = setOf("year-recap-banner-2026")
        assertNull(invitation(recap = null, closedBannerIds = closed))
        assertNull(invitation(recap = makeRecap(receivedCount = 0), closedBannerIds = closed))
    }

    @Test
    fun closedBannerLeavesNothingOnceTheSeasonIsOver() {
        assertNull(invitation(year = null, closedBannerIds = setOf("year-recap-banner-2026")))
    }

    private fun invitation(
        recap: ApiYearRecap? = makeRecap(),
        year: Int? = 2026,
        closedBannerIds: Set<String> = emptySet()
    ) = getYearRecapInvitation(recap, year, closedBannerIds)

    private fun makeRecap(receivedCount: Int = 1) = ApiYearRecap(
        year = 2026,
        swapCount = 0,
        topSwapTokenIds = emptyList(),
        sentCount = 0,
        receivedCount = receivedCount,
        favoriteChain = null,
        boughtStarCount = 0,
        giftCount = 5,
        balanceHistory = emptyList()
    )
}
