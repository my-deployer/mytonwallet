package io.mywallet.uihome.yearRecap

import androidx.annotation.DrawableRes
import io.mywallet.app_air.uibrowser.viewControllers.explore.ExploreFeaturedCard
import io.mywallet.app_air.uibrowser.viewControllers.explore.ExploreFeaturedCardProvider
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.widgets.stories.StoriesPresentationSource
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.moshi.ApiYearRecap
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.uihome.R
import io.mywallet.uihome.home.openYearRecap

/** The year is drawn on its picture, so a year without a picture has no card. */
@DrawableRes
internal fun getYearRecapPicture(recap: ApiYearRecap?, year: Int?): Int? =
    when (getShownYearRecap(recap, year)?.year) {
        2026 -> R.drawable.img_year_recap_explore_2026
        else -> null
    }

/** The recap of the active wallet as the first featured card of Explore, whether its banner on Home is closed or not. */
internal object YearRecapExploreCard : ExploreFeaturedCardProvider {
    override fun start() = YearRecapStore.start()

    override fun getCard(): ExploreFeaturedCard? {
        val account = AccountStore.accountById(AccountStore.activeAccountId) ?: return null
        val recap = YearRecapStore.getEntry(account)?.recap ?: return null
        val picture = getYearRecapPicture(recap, account.yearRecapYear) ?: return null
        return ExploreFeaturedCard(
            getYearRecapTitle(recap),
            LocaleController.getString("\$year_recap_banner_text"),
            picture
        )
    }

    override fun open(window: WWindow, source: StoriesPresentationSource) {
        AccountStore.accountById(AccountStore.activeAccountId)
            ?.let { openYearRecap(window, it, source) }
    }
}
