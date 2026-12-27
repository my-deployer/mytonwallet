package io.mywallet.app_air.uifutures.viewControllers.futures.helpers

import io.mywallet.app_air.uifutures.R
import io.mywallet.app_air.uifutures.viewControllers.statusRow.StatusRow
import io.mywallet.app_air.uifutures.viewControllers.statusRow.savedTimeText
import io.mywallet.app_air.walletbasecontext.localization.LocaleController

/** The row over positions kept after failed reads: when they were saved, and a Retry, as on iOS */
internal fun dataStatus(savedAt: Long, isRetrying: Boolean) = StatusRow(
    R.drawable.ic_futures_status_outdated,
    LocaleController.getString("PerpsDataOutdated"),
    LocaleController.getStringWithKeyValues(
        "\$perps_saved_at",
        listOf("%date%" to savedTimeText(savedAt))
    ),
    isWarning = true,
    action = LocaleController.getString("Retry"),
    isBusy = isRetrying
)
