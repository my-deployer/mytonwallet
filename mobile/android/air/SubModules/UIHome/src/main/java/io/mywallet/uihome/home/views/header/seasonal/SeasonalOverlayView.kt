package io.mywallet.uihome.home.views.header.seasonal

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Outline
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.ViewOutlineProvider
import android.widget.FrameLayout
import androidx.core.view.isVisible
import io.mywallet.app_air.uicomponents.R as UIComponentsR
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.stores.ConfigStore

class SeasonalOverlayView(context: Context) : FrameLayout(context) {

    var isTestViewIdEnabled = false
        set(value) {
            field = value
            updateTestViewId()
        }

    /** Whether the card under the decoration is light, for the garland's light */
    var isOnLightCard = false
        set(value) {
            field = value
            garlandView?.isOnLightCard = value
        }

    /** Captures the card under the decoration, see [NewYearGarlandView.captureCard] */
    var captureCard: (((Bitmap?) -> Unit) -> Unit)? = null
        set(value) {
            field = value
            garlandView?.captureCard = value
        }

    /** Whether the garland stops where it is, see [NewYearGarlandView.isPaused] */
    var isGarlandPaused = false
        set(value) {
            field = value
            garlandView?.isPaused = value
        }

    /** The card's corner radius, which clips every decoration but the garland */
    var cornerRadius = 0f
        set(value) {
            if (field == value) return
            field = value
            invalidateOutline()
        }

    /** Whether the garland holds the current touch, see [NewYearGarlandView.isTouched] */
    val isGarlandTouched: Boolean get() = garlandView?.isTouched == true

    /** Whether the decoration shows over the top edge of the card, as a bulb thrown up does */
    val isOverTopEdge: Boolean get() = isVisible && garlandView?.isHangingDown == false

    /** The garland, when the decoration is the New Year one */
    val garlandView: NewYearGarlandView? get() = getChildAt(0) as? NewYearGarlandView

    private var cardTiltX = 0f
    private var cardTiltY = 0f

    init {
        clipChildren = false
        outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(view: View, outline: Outline) {
                outline.setRoundRect(0, 0, view.width, view.height, cornerRadius)
            }
        }
    }

    /** The side of the card that a press takes away from the viewer, see [NewYearGarlandView.setCardTilt] */
    fun setCardTilt(x: Float, y: Float) {
        cardTiltX = x
        cardTiltY = y
        garlandView?.setCardTilt(x, y)
    }

    fun updateSeasonalTheme() {
        removeAllViews()

        if (WGlobalStorage.getIsSeasonalThemingDisabled()) {
            visibility = GONE
            return
        }

        val theme = ConfigStore.getEffectiveSeasonalTheme()
        if (theme == null) {
            visibility = GONE
            return
        }

        visibility = VISIBLE
        // The garland hangs out over the card's edges, the other decorations stay inside its corners
        clipToOutline = theme != ConfigStore.SeasonalTheme.NEW_YEAR
        // The garland's light adds to the card under it. While the card fades the overlay, an
        // overlay with overlapping rendering draws into a layer of its own, where the light adds
        // to nothing, so the glow blinks as the layer goes at full alpha. Without it the alpha
        // applies to each drawing.
        forceHasOverlappingRendering(theme != ConfigStore.SeasonalTheme.NEW_YEAR)
        when (theme) {
            ConfigStore.SeasonalTheme.NEW_YEAR -> {
                val garland = NewYearGarlandView(context).apply {
                    isOnLightCard = this@SeasonalOverlayView.isOnLightCard
                    captureCard = this@SeasonalOverlayView.captureCard
                    isPaused = isGarlandPaused
                    setCardTilt(cardTiltX, cardTiltY)
                }
                addView(
                    garland,
                    LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                        gravity = Gravity.TOP
                    }
                )
            }

            ConfigStore.SeasonalTheme.VALENTINE -> {
                addView(
                    ValentineDecorationView(context),
                    LayoutParams(70.dp, 48.dp).apply {
                        gravity = Gravity.TOP or Gravity.START
                        topMargin = 5.dp
                        leftMargin = 2.dp
                    }
                )
            }
        }
        updateTestViewId()
    }

    private fun updateTestViewId() {
        val decoration = getChildAt(0) ?: return
        decoration.id = when {
            !isTestViewIdEnabled -> NO_ID
            decoration is NewYearGarlandView -> UIComponentsR.id.home_card_seasonal_new_year
            decoration is ValentineDecorationView -> UIComponentsR.id.home_card_seasonal_valentine
            else -> NO_ID
        }
    }
}
