package io.mywallet.uihome.yearRecap

import io.mywallet.app_air.walletcore.moshi.ApiYearRecap
import io.mywallet.uihome.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class YearRecapInvitationTest {
    @Test
    fun recapIsInvitedToByItsBannerUntilTheUserClosesIt() {
        assertEquals(YearRecapInvitation.BANNER, invitation())
    }

    @Test
    fun closedBannerLeavesNothingOnHomeUnlessTheBackendTurnsTheCapsuleOn() {
        val closed = setOf("quantum-protection", "year-recap-banner-2026")
        assertNull(invitation(closedBannerIds = closed, isCapsuleEnabled = false))
        assertEquals(YearRecapInvitation.CAPSULE, invitation(closedBannerIds = closed))
    }

    @Test
    fun recapStaysInExploreOnceItsBannerIsClosed() {
        val closed = setOf("year-recap-banner-2026")
        assertNull(invitation(closedBannerIds = closed, isCapsuleEnabled = false))
        assertEquals(
            R.drawable.img_year_recap_explore_2026,
            getYearRecapPicture(makeRecap(), year = 2026)
        )
    }

    @Test
    fun exploreHasNoCardWithoutARecapToShow() {
        assertNull(getYearRecapPicture(null, year = 2026))
        assertNull(getYearRecapPicture(makeRecap(receivedCount = 0), year = 2026))
        assertNull(getYearRecapPicture(makeRecap(), year = null))
    }

    @Test
    fun exploreHasNoCardForAYearWithoutAPicture() {
        assertNull(getYearRecapPicture(makeRecap(year = 2027), year = 2027))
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
        closedBannerIds: Set<String> = emptySet(),
        isCapsuleEnabled: Boolean = true
    ) = getYearRecapInvitation(recap, year, closedBannerIds, isCapsuleEnabled)

    private fun makeRecap(receivedCount: Int = 1, year: Int = 2026) = ApiYearRecap(
        year = year,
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
