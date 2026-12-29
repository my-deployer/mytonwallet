package io.mywallet.uihome.yearRecap

import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.moshi.ApiPromotion
import io.mywallet.app_air.walletcore.moshi.ApiYearRecap
import io.mywallet.app_air.walletcore.stores.BackendFeature
import io.mywallet.app_air.walletcore.stores.ConfigStore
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

/**
 * What Home shows of a recap: the banner, or the capsule that stays in its place once the user closes it, if the backend
 * turns the capsule on.
 */
internal enum class YearRecapInvitation { BANNER, CAPSULE }

/**
 * The recap the wallet has to show. A wallet without swaps and transfers this year has none, and neither has any once
 * the season is over, when there is no [year] to look back on.
 */
internal fun getShownYearRecap(recap: ApiYearRecap?, year: Int?): ApiYearRecap? =
    recap?.takeIf { it.year == year && it.swapCount + it.sentCount + it.receivedCount > 0 }

internal fun getYearRecapInvitation(
    recap: ApiYearRecap?,
    year: Int?,
    closedBannerIds: Set<String>,
    isCapsuleEnabled: Boolean
): YearRecapInvitation? {
    val shown = getShownYearRecap(recap, year) ?: return null
    return when {
        getBannerId(shown.year) !in closedBannerIds -> YearRecapInvitation.BANNER
        isCapsuleEnabled -> YearRecapInvitation.CAPSULE
        else -> null
    }
}

/** The wallet keeps the id with the banners the user has closed in it. */
private fun getBannerId(year: Int) = "year-recap-banner-$year"

internal fun getYearRecapTitle(recap: ApiYearRecap) = LocaleController.getStringWithKeyValues(
    "\$year_recap_banner_title",
    listOf("%year%" to recap.year.toString())
)

internal fun buildYearRecapBanner(recap: ApiYearRecap) = ApiPromotion(
    id = getBannerId(recap.year),
    kind = "infoBanner",
    infoBanner = ApiPromotion.InfoBanner(
        title = getYearRecapTitle(recap),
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
        WGlobalStorage.getDismissedHomeBannerIds(accountId),
        ConfigStore.isEnabled(BackendFeature.YEAR_RECAP_CAPSULE)
    )

/**
 * The recap whose stories the wallet can open, from Explore and the push once its banner is closed. It stays for another
 * look once the wallet has seen them.
 */
internal val MAccount.yearRecap: YearRecapStore.Entry?
    get() = YearRecapStore.getEntry(this)
        ?.takeIf { getShownYearRecap(it.recap, yearRecapYear) != null }

internal fun buildYearRecapInvitation(account: MAccount): ApiPromotion? =
    account.getRecap(YearRecapInvitation.BANNER)?.let(::buildYearRecapBanner)

internal fun getYearRecapCapsuleTitle(account: MAccount): String? =
    account.getRecap(YearRecapInvitation.CAPSULE)?.let(::getYearRecapTitle)

private fun MAccount.getRecap(invitation: YearRecapInvitation): ApiYearRecap? =
    YearRecapStore.getEntry(this)?.recap?.takeIf { yearRecapInvitation == invitation }
