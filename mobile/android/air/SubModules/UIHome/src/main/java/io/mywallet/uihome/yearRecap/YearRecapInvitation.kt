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

private fun getBannerId(year: Int) = "year-recap-$year"

internal fun buildYearRecapBanner(recap: ApiYearRecap) = ApiPromotion(
    id = getBannerId(recap.year),
    kind = "infoBanner",
    infoBanner = ApiPromotion.InfoBanner(
        title = LocaleController.getStringWithKeyValues(
            "\$year_recap_banner_title",
            listOf("%year%" to recap.year.toString())
        ),
        description = LocaleController.getString("\$year_recap_banner_text"),
        actionButton = ApiPromotion.InfoBanner.ActionButton(
            LocaleController.getString("\$year_recap_banner_button"),
            YEAR_RECAP_ACTION
        )
    )
)

/**
 * The year this wallet may ask for a recap of now. A wallet whose recap has been shown or turned down asks no more:
 * the id of the recap's banner is kept with the banners the wallet has closed.
 */
internal val MAccount.yearRecapYear: Int?
    get() = YearRecapStore.year?.takeIf {
        isMainnet && getBannerId(it) !in WGlobalStorage.getDismissedHomeBannerIds(accountId)
    }

/**
 * The recap of a wallet that has one to show: a wallet without swaps and transfers this year is not invited. It stays
 * through its one show, which begins after the wallet is noted as shown.
 */
internal val MAccount.yearRecap: YearRecapStore.Entry?
    get() {
        if (yearRecapYear == null && !YearRecapStore.isShowing(accountId)) return null
        return YearRecapStore.getEntry(this)?.takeIf {
            it.recap.swapCount + it.recap.sentCount + it.recap.receivedCount > 0
        }
    }

/** Notes for good that the wallet's recap has been shown, so that it is neither asked for nor shown again. */
internal fun MAccount.closeYearRecapForGood() {
    val year = YearRecapStore.year ?: return
    WGlobalStorage.dismissHomeBanner(accountId, getBannerId(year))
}

/** Asks for the wallet's recap at once: the backend's push says it is counted. Home opens its stories by itself. */
fun hurryYearRecap(accountId: String) = YearRecapStore.hurry(accountId)

internal fun buildYearRecapInvitation(account: MAccount): ApiPromotion? =
    account.yearRecap?.let { buildYearRecapBanner(it.recap) }
