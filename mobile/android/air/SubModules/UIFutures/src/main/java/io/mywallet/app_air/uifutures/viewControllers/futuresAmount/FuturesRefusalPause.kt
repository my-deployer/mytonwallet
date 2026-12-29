package io.mywallet.app_air.uifutures.viewControllers.futuresAmount

import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesQuoteResult
import kotlin.math.min

/**
 * How long the form keeps an answer without a quote before it asks again by itself, as on iOS. Every form shares the few
 * quotes a minute the providers allow, so each refusal in a row waits longer. What the user changes asks at once.
 */
internal class FuturesRefusalPause(private val now: () -> Long) {
    private var failures = 0
    private var endsAt = 0L

    val isActive: Boolean
        get() = now() < endsAt

    /** The last answer was a refusal, whether its pause is over or not */
    val isAfterRefusal: Boolean
        get() = failures > 0

    /**
     * A missing price or missing funds have their own signal to ask again by, so neither starts a pause. A refusal the
     * form could not take, as the price of its coins moved meanwhile, only counts: the form still waits for an answer.
     */
    fun follow(result: FuturesQuoteResult, isShown: Boolean) {
        if (result.quote != null || result.needsBook || result.funding != null ||
            result.isDepositShortfall
        ) {
            reset()
            return
        }
        failures = min(failures + 1, MAX_FAILURES)
        endsAt = if (isShown) now() + min(BASE_PAUSE_MS shl failures, MAX_PAUSE_MS) else 0L
    }

    fun reset() {
        failures = 0
        endsAt = 0L
    }

    private companion object {
        const val BASE_PAUSE_MS = 10_000L
        const val MAX_PAUSE_MS = 60_000L
        const val MAX_FAILURES = 3
    }
}
