package io.mywallet.app_air.uifutures.viewControllers.futures.onboarding

import io.mywallet.app_air.walletbasecontext.localization.LocaleController

/** The leverage page's body for [leverage], with the position $10 makes at it. */
internal fun leverageStoryBody(leverage: Int): String = LocaleController
    .getPluralOrFormat("PerpsStoryLeverageBody", leverage, placeholder = "%leverage%")
    .replace("%position%", "$" + STORY_AMOUNT * leverage)
