package io.mywallet.app_air.uifutures.viewControllers.operations

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.text.TextUtils
import android.view.Gravity
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.core.animation.doOnEnd
import androidx.core.view.isGone
import androidx.core.view.updateLayoutParams
import io.mywallet.app_air.uicomponents.commonViews.toast.ToastChevron
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.glass.GlassFlavor
import io.mywallet.app_air.uicomponents.glass.GlassProviders
import io.mywallet.app_air.uicomponents.glass.WGlassView
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.image.WCustomImageView
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WProtectedView
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * The toast at the bottom of the window that tells how one operation ended, or that it waits for the user, on the dark
 * glass of iOS's overlay toast: its status, its title in bold, and what it was about or, once it failed, where its funds
 * are, or, while it waits, what it waits for, with a chevron at the end of these two. A swipe down puts it away; a tap
 * opens the operation.
 */
@SuppressLint("ViewConstructor")
class OperationToastView(
    context: Context,
    private val onTap: () -> Unit,
    private val onSwipeAway: () -> Unit,
    private val onDragChanged: (isDragging: Boolean) -> Unit,
    // What it shows now, read again once amounts are hidden or shown
    private val currentData: () -> OperationDisplayData?
) : LinearLayout(context),
    WThemedView,
    WProtectedView {
    // In its phase's color, as iOS's toast draws the check, the cross and the exclamation mark
    private val statusView = OperationStatusView(context, STATUS_SIZE)

    // In place of the status once a Futures order or withdrawal went through, as large as the picture of the toast after
    // a confirmation
    private val tokenView = WCustomImageView(context).apply { isGone = true }
    private val statusSlot = FrameLayout(context).apply {
        addView(statusView, FrameLayout.LayoutParams(STATUS_SIZE.dp, STATUS_SIZE.dp))
        addView(tokenView, FrameLayout.LayoutParams(TOKEN_SIZE.dp, TOKEN_SIZE.dp, Gravity.CENTER))
    }

    private val chevron = ToastChevron.makeView(context)

    // Whether it shows the token in place of the status, which a toggle of hidden amounts keeps
    private var showsToken = false
    private val titleLabel = WLabel(context).apply {
        setStyle(TEXT_SIZE, WFont.Bold)
        setSingleLine()
        ellipsize = TextUtils.TruncateAt.END
    }
    private val lineLabel = WLabel(context).apply {
        setStyle(TEXT_SIZE)
        setSingleLine()
        ellipsize = TextUtils.TruncateAt.END
    }
    private val textColumn = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        addView(titleLabel, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        addView(lineLabel, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
    }
    private var glassView: WGlassView? = null

    // While the size springs to fit new lines, the size it started from and how far it has come
    private var resizeAnimator: ValueAnimator? = null
    private var resizeFromWidth = 0
    private var resizeFromHeight = 0
    private var resizeFraction = 1f

    /** The widest the toast grows; it takes all the width it has up to this */
    var maxWidth = Int.MAX_VALUE
    private var data: OperationDisplayData? = null
    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    private var downY = 0f
    private var isDragging = false
    private var velocityTracker: VelocityTracker? = null

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = MINIMUM_HEIGHT.dp
        // The status stands in the middle of the first 50 dp and the text starts after them, as the icon and the text
        // of the app's toast
        setPaddingRelative(
            STATUS_INSET.dp,
            VERTICAL_PADDING.dp,
            ToastChevron.TRAILING_INSET_DP.dp,
            VERTICAL_PADDING.dp
        )
        addView(statusSlot, LayoutParams(STATUS_SIZE.dp, STATUS_SIZE.dp))
        addView(
            textColumn,
            LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = STATUS_INSET.dp
            }
        )
        addView(
            chevron,
            LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
                marginStart = ToastChevron.SPACING_DP.dp
            }
        )
        isClickable = true
        updateTheme()
    }

    /**
     * The second line says what a completed operation was about, where the funds of a failed one are, and what one that
     * waits for the user waits for; one that may have gone through reads as its banner does, as while it ran with where
     * to look. Animated, as on iOS, changed lines cross-fade and the toast springs to its new size. When [showsToken],
     * one that went through shows the token it was about in place of its status.
     */
    fun configure(data: OperationDisplayData, animated: Boolean, showsToken: Boolean = false) {
        val previous = this.data
        if (data == previous) return
        this.data = data
        this.showsToken = showsToken
        val line =
            if (data.phase == OperationDisplayData.Phase.COMPLETED) data.subtitle else data.status
        val isAnimated = animated && previous != null && isLaidOut && isOperationMotionAllowed
        val isTextChanged =
            titleLabel.text.toString() != data.title || lineLabel.text.toString() != line
        if (isAnimated && isTextChanged) {
            resizeFromCurrentSize()
            crossFadeText(this, titleLabel, data.title)
            crossFadeText(this, lineLabel, line)
        } else {
            titleLabel.text = data.title
            lineLabel.text = line
        }
        statusView.configure(data.shownPhase, data.progress, isAnimated)
        val isDone = data.phase == OperationDisplayData.Phase.COMPLETED
        val token = data.image?.takeIf { showsToken && isDone }
        token?.let { tokenView.set(Content.ofIcon(it)) }
        tokenView.isGone = token == null
        statusView.isGone = token != null
        val slotSize = (if (token == null) STATUS_SIZE else TOKEN_SIZE).dp
        statusSlot.updateLayoutParams<LayoutParams> {
            width = slotSize
            height = slotSize
        }
        // Only a toast of something that went wrong, may have, or needs the user points on
        val hasChevron = data.phase == OperationDisplayData.Phase.FAILED ||
            data.phase == OperationDisplayData.Phase.NEEDS_ACTION || data.isOutcomeUnknown
        chevron.isGone = !hasChevron
        setPaddingRelative(
            paddingStart,
            paddingTop,
            if (hasChevron) ToastChevron.TRAILING_INSET_DP.dp else END_INSET.dp,
            paddingBottom
        )
        contentDescription = listOf(data.title, line).joinToString(", ")
        updateTheme()
    }

    // Springs from the size shown now, which may be midway through an earlier change, to the one the lines need
    private fun resizeFromCurrentSize() {
        resizeFromWidth = width
        resizeFromHeight = height
        resizeFraction = 0f
        val running = resizeAnimator
        resizeAnimator = null
        running?.cancel()
        resizeAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = RESIZE_MS
            interpolator = SpringInterpolator(0.8)
            addUpdateListener {
                resizeFraction = it.animatedValue as Float
                requestLayout()
            }
            doOnEnd { animation ->
                if (resizeAnimator === animation) {
                    resizeAnimator = null
                    resizeFraction = 1f
                    requestLayout()
                }
            }
            start()
        }
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val available = MeasureSpec.getSize(widthMeasureSpec)
        val width = if (MeasureSpec.getMode(widthMeasureSpec) == MeasureSpec.UNSPECIFIED) {
            maxWidth
        } else {
            minOf(available, maxWidth)
        }
        super.onMeasure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), heightMeasureSpec)
        if (resizeAnimator == null) return
        // The lines are measured for the new size, and the toast's outline clips them on the way
        setMeasuredDimension(
            resizeFromWidth + ((measuredWidth - resizeFromWidth) * resizeFraction).roundToInt(),
            resizeFromHeight + ((measuredHeight - resizeFromHeight) * resizeFraction).roundToInt()
        )
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (glassView == null) {
            glassView = WGlassView.attachTo(
                this,
                CORNER_RADIUS.dp.toFloat(),
                GlassProviders.overlayToast(),
                null,
                flavor = GlassFlavor.FROSTED
            ).apply { liquidGlass = false }
        }
    }

    // The glass is the toast's sibling, so it leaves with the toast; after the parent finishes removing the toast,
    // whose index the glass's removal would shift
    override fun onDetachedFromWindow() {
        resizeAnimator?.cancel()
        val glass = glassView
        glassView = null
        (glass?.parent as? ViewGroup)?.let { host -> host.post { host.removeView(glass) } }
        super.onDetachedFromWindow()
    }

    // Accessibility opens the operation through here, as a tap does
    override fun performClick(): Boolean {
        super.performClick()
        onTap()
        return true
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downY = event.rawY
                isDragging = false
                velocityTracker = VelocityTracker.obtain().apply { addMovement(event) }
            }

            MotionEvent.ACTION_MOVE -> {
                velocityTracker?.addMovement(event)
                val delta = event.rawY - downY
                if (!isDragging && abs(delta) > touchSlop) {
                    isDragging = true
                    onDragChanged(true)
                }
                // Up only gives a little
                if (isDragging) translationY = if (delta > 0) delta else delta * 0.2f
            }

            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                velocityTracker?.addMovement(event)
                velocityTracker?.computeCurrentVelocity(1000)
                val velocity = velocityTracker?.yVelocity ?: 0f
                velocityTracker?.recycle()
                velocityTracker = null
                if (isDragging) {
                    isDragging = false
                    onDragChanged(false)
                    if (translationY > SWIPE_DISTANCE.dp || velocity > SWIPE_VELOCITY.dp) {
                        onSwipeAway()
                    } else {
                        animate().translationY(0f).setInterpolator(SpringInterpolator(0.75))
                            .setDuration(SETTLE_MS).start()
                    }
                } else if (event.actionMasked == MotionEvent.ACTION_UP) {
                    performClick()
                }
            }
        }
        return true
    }

    override fun updateProtectedView() {
        currentData()?.let { configure(it, animated = false, showsToken) }
    }

    override fun updateTheme() {
        titleLabel.setTextColor(WColor.White.color)
        lineLabel.setTextColor(WColor.White.color)
        statusView.updateColors()
        setBackgroundColor(Color.TRANSPARENT, CORNER_RADIUS.dp.toFloat(), clipToBounds = true)
        glassView?.updateTheme()
    }

    companion object {
        const val VERTICAL_PADDING = 8
        const val CORNER_RADIUS = 25
        private const val MINIMUM_HEIGHT = 50
        private const val STATUS_SIZE = 22
        private const val TOKEN_SIZE = 26
        private const val STATUS_INSET = (50 - STATUS_SIZE) / 2

        // The room at the end without the chevron, as on the toast after a confirmation
        private const val END_INSET = 24
        private const val TEXT_SIZE = 14f
        private const val SWIPE_DISTANCE = 24
        private const val SWIPE_VELOCITY = 400
        private const val RESIZE_MS = 400L
        private const val SETTLE_MS = 450L
    }
}
