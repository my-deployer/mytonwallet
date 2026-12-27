package io.mywallet.app_air.uicomponents.helpers

import android.animation.ValueAnimator
import android.view.View
import android.view.animation.DecelerateInterpolator
import androidx.constraintlayout.widget.Guideline
import androidx.core.view.updatePadding
import io.mywallet.app_air.uicomponents.AnimationConstants
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.commonViews.ReversedCornerViewUpsideDown
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.widgets.WScrollView
import io.mywallet.app_air.uicomponents.widgets.updateLayoutParamsIfExists
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import kotlin.math.max
import kotlin.math.roundToInt

// Keeps a bottom action area above the system bars / keyboard: guideline, corner view, scroll padding.
class BottomActionAreaController(
    private val viewController: WViewController,
    private val scrollView: WScrollView,
    private val contentView: View,
    private val cornerView: ReversedCornerViewUpsideDown,
    private val gradientSolidHeight: Int,
    private val actionAreaHeight: () -> Int
) {
    val guideline = Guideline(viewController.context).apply {
        id = View.generateViewId()
    }

    init {
        cornerView.isGradientOpaque = true
    }

    private var systemOffset: Int? = null
    private var systemOffsetAnimator: ValueAnimator? = null
    private var isAreaVisible = true
    private var extraSize = 0

    private val systemBarsBottom: Int
        get() = viewController.navigationController?.getSystemBars()?.bottom ?: 0

    private val targetSystemOffset: Int
        get() = max(systemBarsBottom, viewController.navigationController?.imeInsetBottom ?: 0)

    private val currentSystemOffset: Int
        get() = systemOffset ?: targetSystemOffset

    // Above the keyboard in a short window, such as a phone in landscape, the area would cover the focused field, so
    // there it stays under the keyboard
    private val areaOffset: Int
        get() = if (viewController.navigationController?.isShortWindow == true) {
            systemBarsBottom
        } else {
            currentSystemOffset
        }

    val cornerViewDiff: Int
        get() = getCornerViewHeight(true) - getCornerViewHeight(false)

    fun getCornerViewHeight(areaVisible: Boolean = true): Int {
        if (areaVisible && cornerView.isGradientMode) {
            return areaOffset + actionAreaHeight() - ViewConstants.GAP.dp +
                cornerView.extraTopHeight
        }
        val area = if (areaVisible) actionAreaHeight() else ViewConstants.GAP.dp
        return areaOffset + area + ViewConstants.BLOCK_RADIUS.dp.roundToInt()
    }

    fun update(areaVisible: Boolean, extraSize: Int = 0) {
        isAreaVisible = areaVisible
        this.extraSize = extraSize
        cornerView.gradientFadeEndY = if (areaVisible) {
            (areaOffset + gradientSolidHeight).toFloat()
        } else {
            areaOffset - systemBarsBottom / 2f
        }
        cornerView.updateLayoutParamsIfExists {
            height = getCornerViewHeight(areaVisible) + extraSize
        }
        val bottomMargin = max(
            currentSystemOffset,
            areaOffset + (if (areaVisible) actionAreaHeight() else 0) + extraSize
        )
        contentView.updatePadding(bottom = bottomMargin)
        scrollView.bottomObscuredInset = bottomMargin
    }

    fun insetsUpdated() {
        val from = systemOffset
        val target = targetSystemOffset
        systemOffsetAnimator?.cancel()
        if (from == null || from == target || !WGlobalStorage.getAreAnimationsActive()) {
            applySystemOffset(target)
            return
        }
        systemOffsetAnimator = ValueAnimator.ofInt(from, target).apply {
            duration = AnimationConstants.VERY_QUICK_ANIMATION
            interpolator = DecelerateInterpolator()
            addUpdateListener { applySystemOffset(it.animatedValue as Int) }
            start()
        }
    }

    fun onDestroy() {
        systemOffsetAnimator?.cancel()
    }

    private fun applySystemOffset(offset: Int) {
        systemOffset = offset
        update(isAreaVisible, extraSize)
        guideline.setGuidelineEnd(areaOffset)
    }
}
