package io.mywallet.app_air.uifutures.viewControllers.futures.helpers

import android.content.Context
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.widgets.stories.StoriesView
import io.mywallet.app_air.uicomponents.widgets.stories.StoryPage
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.FuturesStoryChoices
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.FuturesStoryPage
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.FuturesStorySceneView
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.STORY_DURATION
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.STORY_LEVERAGE
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.leverageStoryBody
import io.mywallet.app_air.walletbasecontext.R as BaseR
import io.mywallet.app_air.walletbasecontext.localization.LocaleController

object FuturesOnboarding {
    const val BANNER_ID = "perps-onboarding"

    /** [onOpenMarket] opens a market's Futures screen once a tap on its tile closed the stories. */
    fun makeStoriesView(window: WWindow, onOpenMarket: (coin: String) -> Unit) =
        StoriesView(window, pages(window, onOpenMarket))

    private fun pages(context: Context, onOpenMarket: (coin: String) -> Unit): List<StoryPage> {
        val appName = context.getString(BaseR.string.app_locale_name_key)
        val choices = FuturesStoryChoices()
        return FuturesStoryPage.entries.map { page ->
            val key = "PerpsStory" + page.id.replaceFirstChar(Char::uppercase)
            val isFinale = page == FuturesStoryPage.FINALE
            val body = when (page) {
                FuturesStoryPage.FINALE -> LocaleController.getStringWithKeyValues(
                    "${key}Body",
                    listOf("%app_name%" to appName)
                )

                // It follows the slider when the user moves it
                FuturesStoryPage.LEVERAGE -> leverageStoryBody(STORY_LEVERAGE)

                else -> LocaleController.getString("${key}Body")
            }
            StoryPage(
                id = page.id,
                title = LocaleController.getString("${key}Title"),
                body = body,
                buttonTitle = if (isFinale) {
                    LocaleController.getString("PerpsStoryViewMarkets")
                } else {
                    null
                },
                duration = STORY_DURATION,
                makeScene = { FuturesStorySceneView(it, page, choices, onOpenMarket) }
            )
        }
    }
}
