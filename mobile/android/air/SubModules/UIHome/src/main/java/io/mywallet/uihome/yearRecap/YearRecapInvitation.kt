package io.mywallet.uihome.yearRecap

import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.moshi.ApiPromotion
import io.mywallet.app_air.walletcore.moshi.ApiYearRecap
import java.util.Calendar
import java.util.Date
import java.util.GregorianCalendar
import java.util.TimeZone

/** What the banner's button does. */
internal const val YEAR_RECAP_ACTION = "yearRecap"

private const val FIRST_DECEMBER_DAY = 20

/**
 * The app asks for a recap over the holidays: from December 20 for the year that ends, through January for the one
 * that ended. The backend decides within these days when the recaps are given out.
 */
internal fun getYearRecapYear(
    date: Date = Date(),
    timeZone: TimeZone = TimeZone.getDefault()
): Int? {
    val calendar = GregorianCalendar(timeZone).apply { time = date }
    val year = calendar.get(Calendar.YEAR)
    val day = calendar.get(Calendar.DAY_OF_MONTH)
    return when (calendar.get(Calendar.MONTH)) {
        Calendar.DECEMBER -> year.takeIf { day >= FIRST_DECEMBER_DAY }
        Calendar.JANUARY -> year - 1
        else -> null
    }
}

/** What Home shows of a recap: the banner, or the capsule that stays in its place once the user closes it. */
internal enum class YearRecapInvitation { BANNER, CAPSULE }

/**
 * A wallet without swaps and transfers this year is not invited to its stories, and none is once the season is over,
 * when there is no [year] to look back on.
 */
internal fun getYearRecapInvitation(
    recap: ApiYearRecap?,
    year: Int?,
    closedBannerIds: Set<String>
): YearRecapInvitation? = when {
    recap == null || recap.year != year -> null
    recap.swapCount + recap.sentCount + recap.receivedCount == 0 -> null
    getBannerId(recap.year) in closedBannerIds -> YearRecapInvitation.CAPSULE
    else -> YearRecapInvitation.BANNER
}

/** The wallet keeps the id with the banners the user has closed in it. */
private fun getBannerId(year: Int) = "year-recap-banner-$year"

private fun getTitle(recap: ApiYearRecap) = LocaleController.getStringWithKeyValues(
    "\$year_recap_banner_title",
    listOf("%year%" to recap.year.toString())
)

internal fun buildYearRecapBanner(recap: ApiYearRecap) = ApiPromotion(
    id = getBannerId(recap.year),
    kind = "infoBanner",
    infoBanner = ApiPromotion.InfoBanner(
        title = getTitle(recap),
        description = LocaleController.getString("\$year_recap_banner_text"),
        actionButton = ApiPromotion.InfoBanner.ActionButton(
            LocaleController.getString("\$year_recap_banner_button"),
            YEAR_RECAP_ACTION
        )
    )
)

/** The year this wallet may ask for a recap of now. */
internal val MAccount.yearRecapYear: Int?
    get() = YearRecapStore.year?.takeIf { isMainnet }

private val MAccount.yearRecapInvitation: YearRecapInvitation?
    get() = getYearRecapInvitation(
        YearRecapStore.getEntry(this)?.recap,
        yearRecapYear,
        WGlobalStorage.getDismissedHomeBannerIds(accountId)
    )

/** The recap that Home invites the wallet to. It stays for another look once the wallet has seen its stories. */
internal val MAccount.yearRecap: YearRecapStore.Entry?
    get() = YearRecapStore.getEntry(this)?.takeIf { yearRecapInvitation != null }

internal fun buildYearRecapInvitation(account: MAccount): ApiPromotion? =
    account.getRecap(YearRecapInvitation.BANNER)?.let(::buildYearRecapBanner)

internal fun getYearRecapCapsuleTitle(account: MAccount): String? =
    account.getRecap(YearRecapInvitation.CAPSULE)?.let(::getTitle)

private fun MAccount.getRecap(invitation: YearRecapInvitation): ApiYearRecap? =
    YearRecapStore.getEntry(this)?.recap?.takeIf { yearRecapInvitation == invitation }
