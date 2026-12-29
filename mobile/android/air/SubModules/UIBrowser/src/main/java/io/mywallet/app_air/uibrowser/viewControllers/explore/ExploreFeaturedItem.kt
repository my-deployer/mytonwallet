package io.mywallet.app_air.uibrowser.viewControllers.explore

import androidx.annotation.DrawableRes
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.widgets.stories.StoriesPresentationSource
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.MExploreSite

/** A card of the app itself, which stands before the featured sites. */
data class ExploreFeaturedCard(
    val title: String,
    val description: String,
    @DrawableRes val picture: Int
)

/** Gives Explore the card of a module that depends on this one. */
interface ExploreFeaturedCardProvider {
    /** Explore is opening. A card that comes later is told of by [WalletEvent.ByChainUpdated]. */
    fun start()

    /** The card for the active wallet now. */
    fun getCard(): ExploreFeaturedCard?

    /** After a tap on the card, which is the [source] of the stories. */
    fun open(window: WWindow, source: StoriesPresentationSource)
}

sealed interface ExploreFeaturedItem {
    /** Two columns wide, with a picture made for it. */
    val isWide: Boolean

    data class Card(val card: ExploreFeaturedCard) : ExploreFeaturedItem {
        override val isWide = true
    }

    data class Site(val site: MExploreSite) : ExploreFeaturedItem {
        override val isWide get() = site.extendedIcon.isNotBlank()
    }
}
