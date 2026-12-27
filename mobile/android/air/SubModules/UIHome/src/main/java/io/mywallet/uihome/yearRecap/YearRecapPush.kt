package io.mywallet.uihome.yearRecap

import android.os.SystemClock
import androidx.lifecycle.lifecycleScope
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.helpers.PopupHelpers
import io.mywallet.app_air.uicomponents.widgets.hideKeyboard
import io.mywallet.app_air.walletcontext.WalletContextManager
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.uihome.home.openYearRecap
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** In milliseconds. How often a recap a push asked for is looked at to tell whether its stories can open by now. */
private const val CHECK_PERIOD = 500L

/** In milliseconds. The stories that take longer do not open: the user may be busy with something else by then. */
private const val PATIENCE = 15_000L

enum class YearRecapPushRoute { OVER_SCREEN, HOME }

/** [switchedAccountId] is the wallet that the push made active in place of another one. */
fun getYearRecapPushRoute(accountId: String, switchedAccountId: String?): YearRecapPushRoute =
    if (accountId == switchedAccountId) YearRecapPushRoute.HOME else YearRecapPushRoute.OVER_SCREEN

internal enum class YearRecapPushStep { OPEN, WAIT, DROP }

/**
 * What a tapped push does about the stories now. [isDue] is whether its wallet is still the active one, is invited to
 * them and has none on the screen, and [isScreenFree] whether the screen in front can have them over it.
 */
internal fun getYearRecapPushStep(
    isDue: Boolean,
    isCounted: Boolean,
    isScreenFree: Boolean,
    elapsed: Long
): YearRecapPushStep = when {
    !isDue || elapsed > PATIENCE -> YearRecapPushStep.DROP
    isCounted && isScreenFree -> YearRecapPushStep.OPEN
    else -> YearRecapPushStep.WAIT
}

/**
 * A tap on the push about the recap of the active wallet: asks for it at once and opens its stories over the screen in
 * front, which stays as it is under them, a filled form included. A closed banner does not stop it.
 */
fun openYearRecapFromPush(window: WWindow, accountId: String) {
    YearRecapStore.hurry(accountId)
    val start = SystemClock.elapsedRealtime()
    window.lifecycleScope.launch {
        while (true) {
            delay(CHECK_PERIOD)
            val account = AccountStore.accountById(accountId) ?: return@launch
            val step = getYearRecapPushStep(
                isDue = accountId == AccountStore.activeAccountId &&
                    account.yearRecapYear != null && !YearRecapStore.isShowing(accountId),
                isCounted = account.yearRecap != null,
                isScreenFree = isScreenFree(window),
                elapsed = SystemClock.elapsedRealtime() - start
            )
            when (step) {
                YearRecapPushStep.WAIT -> continue

                YearRecapPushStep.DROP -> return@launch

                YearRecapPushStep.OPEN -> {
                    window.windowView.hideKeyboard()
                    openYearRecap(window, account, storiesSource = null)
                    return@launch
                }
            }
        }
    }
}

private fun isScreenFree(window: WWindow): Boolean = YearRecapStore.isAppInForeground &&
    WalletContextManager.delegate?.get()?.isAppUnlocked() == true && !window.isAppLocked &&
    !window.isAnimating && !PopupHelpers.isPopupShown && window.hasWindowFocus()
