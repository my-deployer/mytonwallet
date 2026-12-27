package io.mywallet.app_air.uifutures.viewControllers.futures.cells

import android.animation.TimeAnimator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import android.text.Layout
import android.text.TextPaint
import android.text.TextUtils
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.ViewOutlineProvider
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.core.view.ViewCompat
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.icons.R as IconsR
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.uicomponents.widgets.WButton
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WImageButton
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.stories.StoriesMorphSource
import io.mywallet.app_air.uicomponents.widgets.stories.StoriesPresentationSource
import io.mywallet.app_air.uicomponents.widgets.stories.StoryMorphCard
import io.mywallet.app_air.uicomponents.widgets.stories.StoryMorphPicture
import io.mywallet.app_air.uicomponents.widgets.stories.StoryPartName
import io.mywallet.app_air.uicomponents.widgets.stories.storyTextRect
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.IntroCardPreview
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.StoryEase
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.StoryField
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.StoryIcon
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.StoryPainter
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.alternateSoftly
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.makeStoryMesh
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import kotlin.math.ceil
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round
import kotlin.math.roundToInt

@SuppressLint("ViewConstructor")
class FuturesOnboardingBannerCell(
    context: Context,
    private val onOpen: (StoriesPresentationSource) -> Unit,
    private val onDismiss: () -> Unit
) : WCell(context, RecyclerView.LayoutParams(MATCH_PARENT, WRAP_CONTENT)) {

    private val cardView = BannerCardView(context)

    init {
        addView(cardView, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        setConstraints {
            allEdges(cardView)
        }
        cardView.button.setOnClickListener { open() }
        cardView.closeButton.setOnClickListener { onDismiss() }
        cardView.onTap = ::open
    }

    fun configure() {
        setCardPadding(ViewConstants.GAP.dp)
    }

    private fun open() {
        onOpen(
            StoriesPresentationSource(
                cardView,
                cornerRadius = cardView.cornerRadius,
                prepareForPresentation = cardView::resetPress,
                isValid = { cardView.isAttachedToWindow }
            ).apply {
                // The banner turns into the intro story part by part
                morph = cardView
            }
        )
    }

    private class BannerCardView(context: Context) :
        FrameLayout(context),
        StoriesMorphSource {
        var onTap: (() -> Unit)? = null
        var cornerRadius = CORNER_RADIUS.dp.toFloat()
            private set

        private val painter = StoryPainter(context, LocaleController.isRTL)
        private val card = IntroCardPreview(painter)
        private var mesh: Bitmap? = null
        private val meshTarget = RectF()
        private val meshPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        private val iconPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            color = Color.WHITE
        }
        private var meshWidth = 0
        private var meshHeight = 0
        private var metrics = Metrics(0f)
        private var clock = 0.0
        private var motion: TimeAnimator? = null

        private val titleLabel = WLabel(context).apply {
            setStyle(22f, WFont.Bold)
            setLineHeight(28f)
            setTextColor(Color.WHITE)
            breakStrategy = Layout.BREAK_STRATEGY_BALANCED
            text = LocaleController.getString("PerpsOnboardingTitle")
            ViewCompat.setAccessibilityHeading(this, true)
        }
        private val descriptionLabel = WLabel(context).apply {
            setStyle(15f)
            setLineHeight(20f)
            setTextColor(Color.WHITE)
            breakStrategy = Layout.BREAK_STRATEGY_BALANCED
            text = LocaleController.getString("PerpsOnboardingDescription")
        }
        val button = WButton(context, WButton.Type.PRIMARY).apply {
            customTint = BUTTON_COLOR
            customTextColor = Color.WHITE
            buttonHeight = BUTTON_HEIGHT.dp
            textSize = BUTTON_TEXT_SIZE.dp
            setText(LocaleController.getString("PerpsOnboardingOpen"), false)
        }

        // The cross of the home banners: a 12 dp cross in a 44 dp touch area, white on the blue
        val closeButton = WImageButton(context).apply {
            setImageResource(IconsR.drawable.ic_qr_close_12)
            scaleType = ImageView.ScaleType.FIT_CENTER
            val inset = (CLOSE_SIZE - CLOSE_GLYPH_SIZE).dp / 2
            setPadding(inset, inset, inset, inset)
            updateTintColor(CLOSE_COLOR)
            contentDescription = LocaleController.getString("Close")
        }

        private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
        private var downX = 0f
        private var downY = 0f
        private var isTracking = false
        private var isPressed = false
        private val pressRunnable = Runnable { setPressedScale(true) }

        init {
            id = generateViewId()
            setWillNotDraw(false)
            clipToOutline = true
            outlineProvider = object : ViewOutlineProvider() {
                override fun getOutline(view: View, outline: Outline) {
                    outline.setRoundRect(0, 0, view.width, view.height, cornerRadius)
                }
            }
            for (child in listOf(titleLabel, descriptionLabel, button, closeButton)) {
                addView(child, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
            }
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }

        /**
         * The approved boards' layout: on a phone the text 20 in from the top and the start, the
         * button 20 above the bottom, the card from 206 of 370 and 54 down; on a tablet the text
         * block centered and the card from the middle, at most 328 of it in view.
         */
        private class Metrics(width: Float) {
            val isWide = width >= WIDE_WIDTH
            val textX = if (isWide) 28f else 20f
            val cardX = if (isWide) max(width / 2, width - 328f) else round(width * 206f / 370f)
            val textWidth = max(
                1f,
                if (isWide) min(300f, cardX - textX - 64f) else cardX - textX - 12f
            )
            val cardTop = if (isWide) 52f else 54f

            // On a phone the title runs on over the card's side up to the close button, as the
            // card starts under it
            val titleWidth = if (isWide) textWidth else max(textWidth, width - textX - 49f)
            val cardOverhang = if (isWide) 32f else 26f
            val cardScale = if (isWide) 0.85f else 0.75f
            val minimumHeight = if (isWide) 204f else 182f
            val padding = if (isWide) 82f else 40f
        }

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val width = MeasureSpec.getSize(widthMeasureSpec)
            metrics = Metrics(width / density)
            val unspecified = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
            titleLabel.measure(exactly(metrics.titleWidth.dp.roundToInt()), unspecified)
            descriptionLabel.measure(exactly(metrics.textWidth.dp.roundToInt()), unspecified)
            val block = textHeight() + BUTTON_GAP.dp + BUTTON_HEIGHT.dp
            val height = max(
                metrics.minimumHeight.dp.roundToInt(),
                block + metrics.padding.dp.roundToInt()
            )
            val buttonWidth = fitButtonTitle(metrics.textWidth.dp.roundToInt())
            button.measure(exactly(buttonWidth), exactly(BUTTON_HEIGHT.dp))
            closeButton.measure(exactly(CLOSE_SIZE.dp), exactly(CLOSE_SIZE.dp))
            setMeasuredDimension(width, height)
        }

        private fun textHeight() =
            titleLabel.measuredHeight + TITLE_GAP.dp + descriptionLabel.measuredHeight

        private val buttonTitlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = WFont.Medium.typeface
        }
        private var shownButtonTitle: String? = null

        /**
         * Gives the button its title cut short with an ellipsis where the text's column, which the button keeps
         * to beside the card, can't hold it whole, as a long translation or a large font needs, and returns the
         * button's width. The button doesn't cut its title itself, so the title would run past its edges.
         */
        private fun fitButtonTitle(maxWidth: Int): Int {
            val title = LocaleController.getString("PerpsOnboardingOpen")
            buttonTitlePaint.textSize = button.textSize
            val shown = TextUtils.ellipsize(
                title,
                buttonTitlePaint,
                (maxWidth - BUTTON_MINIMUM_PADDING.dp).toFloat().coerceAtLeast(0f),
                TextUtils.TruncateAt.END
            ).toString()
            if (shown != shownButtonTitle) {
                shownButtonTitle = shown
                button.setText(shown, false)
            }
            // Read out whole, whatever shows
            button.contentDescription = title
            return min(maxWidth, ceil(button.measureText(shown)).toInt() + BUTTON_PADDING.dp)
        }

        override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
            val width = right - left
            val height = bottom - top
            val isRTL = layoutDirection == LAYOUT_DIRECTION_RTL
            fun View.placeAt(start: Int, y: Int) {
                val x = if (isRTL) width - start - measuredWidth else start
                layout(x, y, x + measuredWidth, y + measuredHeight)
            }
            val textX = metrics.textX.dp.roundToInt()
            val blockTop = if (metrics.isWide) {
                (height - textHeight() - BUTTON_GAP.dp - BUTTON_HEIGHT.dp) / 2
            } else {
                PHONE_INSET.dp
            }
            titleLabel.placeAt(textX, blockTop)
            descriptionLabel.placeAt(textX, titleLabel.bottom + TITLE_GAP.dp)
            button.placeAt(
                textX,
                if (metrics.isWide) {
                    descriptionLabel.bottom + BUTTON_GAP.dp
                } else {
                    height - PHONE_INSET.dp - BUTTON_HEIGHT.dp
                }
            )
            // The cross stands where the home banners keep theirs, 5 dp in from the top and the end
            closeButton.placeAt(width - CLOSE_INSET.dp - CLOSE_SIZE.dp, CLOSE_INSET.dp)
            if (width != meshWidth || height != meshHeight) {
                meshWidth = width
                meshHeight = height
                val boxWidth = width / density
                val boxHeight = height / density
                mesh = makeStoryMesh(
                    StoryField.BLUE,
                    boxWidth,
                    boxHeight,
                    max(boxWidth, boxHeight) * MESH_OVERSCAN,
                    // Folding the phone lays the banner out at almost no width first, too little to size the blur by
                    max(metrics.minimumHeight, min(boxWidth, boxHeight)) * MESH_BLUR,
                    meshTarget
                )
            }
        }

        private val density get() = resources.displayMetrics.density

        override fun onDraw(canvas: Canvas) {
            drawMesh(canvas)
            if (metrics.isWide) drawPattern(canvas)
            drawCard(canvas)
        }

        private fun drawMesh(canvas: Canvas) {
            val mesh = mesh ?: return
            val drift = if (motion != null) alternateSoftly(clock / DRIFT_PERIOD).toFloat() else 0f
            val scale = 1 + DRIFT_SCALE * drift
            canvas.save()
            canvas.translate(width / 2f + DRIFT_X.dp * drift, height / 2f + DRIFT_Y.dp * drift)
            canvas.scale(scale, scale)
            canvas.translate(-width / 2f, -height / 2f)
            canvas.scale(density, density)
            canvas.drawBitmap(mesh, null, meshTarget, meshPaint)
            canvas.restore()
        }

        // On a tablet the intro's icons stand in a column beside the card, as they flank the card on
        // the story
        private fun drawPattern(canvas: Canvas) {
            val centerX = metrics.cardX - PATTERN_GAP
            val isRTL = layoutDirection == LAYOUT_DIRECTION_RTL
            val x = if (isRTL) width / density - centerX else centerX
            val icons = listOf(StoryIcon.INFINITY, StoryIcon.UP, StoryIcon.DOWN)
            PATTERN.forEachIndexed { index, (size, opacity) ->
                val icon = icons[index % icons.size]
                canvas.save()
                canvas.scale(density, density)
                canvas.translate(x - size / 2, patternTop() + PATTERN_STEP * index - size / 2)
                canvas.scale(size / ICON_BOX, size / ICON_BOX)
                iconPaint.strokeWidth = icon.strokeWidth
                iconPaint.alpha = (opacity * 255).roundToInt()
                canvas.drawPath(icon.path, iconPaint)
                canvas.restore()
            }
        }

        override fun morphPictures(): List<StoryMorphPicture> {
            if (width == 0 || height == 0) return emptyList()
            val pictures = mutableListOf<StoryMorphPicture>()
            // The background: the mesh where its drift has taken it
            pictures += StoryMorphPicture(
                StoryPartName.BACKGROUND,
                RectF(0f, 0f, width.toFloat(), height.toFloat()),
                picture(RectF(0f, 0f, width.toFloat(), height.toFloat()), ::drawMesh)
            )
            if (metrics.isWide) {
                val pattern = patternFrame()
                pictures +=
                    StoryMorphPicture(
                        StoryPartName.PATTERN,
                        pattern,
                        picture(pattern, ::drawPattern)
                    )
            }
            for ((name, label) in listOf(
                StoryPartName.TITLE to titleLabel,
                StoryPartName.BODY to descriptionLabel
            )) {
                val shown = label.storyTextRect()
                val frame = RectF(shown).apply { offset(label.left.toFloat(), label.top.toFloat()) }
                val image = picture(frame) {
                    it.translate(label.left.toFloat(), label.top.toFloat())
                    label.draw(it)
                }
                pictures += StoryMorphPicture(name, frame, image, label.textSize)
            }
            for ((name, view) in listOf(
                StoryPartName.BUTTON to button,
                StoryPartName.CLOSE to closeButton
            )) {
                val box = RectF(
                    view.left.toFloat(),
                    view.top.toFloat(),
                    view.right.toFloat(),
                    view.bottom.toFloat()
                )
                // Of the close button, its cross alone, which turns into the stories' cross
                val frame = if (view === closeButton) {
                    RectF(box).apply {
                        val inset = (CLOSE_SIZE - CLOSE_GLYPH_SIZE).dp / 2f
                        inset(inset, inset)
                    }
                } else {
                    box
                }
                val image = picture(frame) {
                    it.translate(box.left, box.top)
                    view.draw(it)
                }
                pictures += StoryMorphPicture(name, frame, image)
            }
            return pictures
        }

        override fun makeMorphCard(): StoryMorphCard? {
            if (width == 0) return null
            val scale = metrics.cardScale
            val cardTop = cardTop()
            val cardWidth = width / density - metrics.cardX + metrics.cardOverhang
            val visibleHeight = height / density - cardTop
            val left = if (layoutDirection == LAYOUT_DIRECTION_RTL) {
                width / density - metrics.cardX - cardWidth
            } else {
                metrics.cardX
            }
            val source = IntroCardPreview.Geometry.banner(
                cardWidth / scale,
                (visibleHeight + CARD_BLEED) / scale,
                visibleHeight / scale
            )
            val frame = RectF(
                left * density,
                cardTop * density,
                (left + cardWidth) * density,
                (cardTop + visibleHeight + CARD_BLEED) * density
            )
            return BannerCardCopy(context, source, frame, density)
        }

        // The tablet's icon column, as [drawPattern] draws it, and a little around it
        // The first icon's middle, in dp: the column stands level with what shows of the card
        private fun patternTop() =
            (cardTop() + height / density - PATTERN_STEP * (PATTERN.size - 1)) / 2

        private fun patternFrame(): RectF {
            val centerX = metrics.cardX - PATTERN_GAP
            val isRtl = layoutDirection == LAYOUT_DIRECTION_RTL
            val x = if (isRtl) width / density - centerX else centerX
            val largest = PATTERN.maxOf { it.first }
            return RectF(
                (x - largest / 2 - 2) * density,
                (patternTop() - largest / 2 - 2) * density,
                (x + largest / 2 + 2) * density,
                (patternTop() + PATTERN_STEP * (PATTERN.size - 1) + largest / 2 + 2) * density
            )
        }

        // [frame] of the banner, drawn by [draw] in the banner's own pixels
        private fun picture(frame: RectF, draw: (Canvas) -> Unit): Bitmap {
            val bitmap = Bitmap.createBitmap(
                max(1, frame.width().roundToInt()),
                max(1, frame.height().roundToInt()),
                Bitmap.Config.ARGB_8888
            )
            Canvas(bitmap).apply {
                translate(-frame.left, -frame.top)
                draw(this)
            }
            return bitmap
        }

        /** The card starts 6 under a title that takes more than one line. */
        private fun cardTop() = if (metrics.isWide) {
            metrics.cardTop
        } else {
            max(metrics.cardTop, titleLabel.bottom / density + 6)
        }

        private fun drawCard(canvas: Canvas) {
            val scale = metrics.cardScale
            val cardTop = cardTop()
            val cardWidth = width / density - metrics.cardX + metrics.cardOverhang
            val visibleHeight = height / density - cardTop
            val left = if (layoutDirection == LAYOUT_DIRECTION_RTL) {
                width / density - metrics.cardX - cardWidth
            } else {
                metrics.cardX
            }
            card.layout(
                cardWidth / scale,
                (visibleHeight + CARD_BLEED) / scale,
                visibleHeight / scale
            )
            painter.scale = density * scale
            canvas.save()
            canvas.scale(density, density)
            canvas.translate(left, cardTop)
            canvas.scale(scale, scale)
            card.draw(canvas, pulses())
            canvas.restore()
        }

        /** The eased progress of each halo ring pulsing out of the tip now. */
        private fun pulses(): List<Double> {
            if (motion == null) return emptyList()
            return (0 until PULSE_RINGS).mapNotNull { ring ->
                val local = (clock - PULSE_STAGGER * ring).mod(PULSE_PERIOD)
                if (clock < PULSE_STAGGER * ring || local >= PULSE_DURATION) {
                    null
                } else {
                    StoryEase.OUT.ease(local / PULSE_DURATION)
                }
            }
        }

        override fun onAttachedToWindow() {
            super.onAttachedToWindow()
            updateMotion()
        }

        override fun onDetachedFromWindow() {
            stopMotion()
            super.onDetachedFromWindow()
        }

        override fun onVisibilityAggregated(isVisible: Boolean) {
            super.onVisibilityAggregated(isVisible)
            isAggregatedVisible = isVisible
            updateMotion()
        }

        // Whether the view, its parents and its window are all visible, as the system last said
        private var isAggregatedVisible = true

        // The mesh drifts and the tip pulses while the banner is on screen and the app animates
        private fun updateMotion() {
            val areAnimatorsEnabled = Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
                ValueAnimator.areAnimatorsEnabled()
            val isMotionEnabled = WGlobalStorage.getAreAnimationsActive() && areAnimatorsEnabled
            if (!isAttachedToWindow || !isAggregatedVisible || !isShown || !isMotionEnabled) {
                stopMotion()
                return
            }
            if (motion != null) return
            motion = TimeAnimator().apply {
                setTimeListener { _, totalTime, _ ->
                    clock = totalTime / 1000.0
                    invalidate()
                }
                start()
            }
        }

        private fun stopMotion() {
            val running = motion ?: return
            motion = null
            running.cancel()
            clock = 0.0
            invalidate()
        }

        override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
            trackPress(event)
            return false
        }

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(event: MotionEvent): Boolean {
            trackPress(event)
            return true
        }

        private fun trackPress(event: MotionEvent) {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    isTracking = !button.contains(event) && !closeButton.contains(event)
                    if (!isTracking) return
                    downX = event.x
                    downY = event.y
                    postDelayed(pressRunnable, PRESS_DELAY)
                }

                MotionEvent.ACTION_MOVE -> {
                    if (isTracking && (
                            hypot(event.x - downX, event.y - downY) >
                                max(touchSlop, PRESS_MOVEMENT.dp) ||
                                event.x < 0 || event.y < 0 || event.x > width || event.y > height
                            )
                    ) {
                        cancelTracking()
                    }
                }

                MotionEvent.ACTION_UP -> {
                    if (!isTracking) return
                    cancelTracking()
                    onTap?.invoke()
                }

                MotionEvent.ACTION_CANCEL -> cancelTracking()
            }
        }

        private fun cancelTracking() {
            isTracking = false
            removeCallbacks(pressRunnable)
            if (isPressed) setPressedScale(false)
        }

        fun resetPress() {
            cancelTracking()
            animate().cancel()
            scaleX = 1f
            scaleY = 1f
        }

        private fun setPressedScale(pressed: Boolean) {
            isPressed = pressed
            val scale = if (pressed && WGlobalStorage.getAreAnimationsActive()) {
                max(PRESS_MINIMUM_SCALE, (width - PRESS_SCALE_INSET.dp) / max(1f, width.toFloat()))
            } else {
                1f
            }
            animate().cancel()
            if (!WGlobalStorage.getAreAnimationsActive()) {
                scaleX = scale
                scaleY = scale
                return
            }
            animate().scaleX(scale).scaleY(scale).setDuration(PRESS_DURATION).start()
        }

        private fun View.contains(event: MotionEvent) =
            event.x >= left && event.x < right && event.y >= top && event.y < bottom

        private fun exactly(size: Int) = MeasureSpec.makeMeasureSpec(size, MeasureSpec.EXACTLY)

        private companion object {
            const val WIDE_WIDTH = 560f
            const val CORNER_RADIUS = 28
            const val PHONE_INSET = 20
            const val TITLE_GAP = 4
            const val BUTTON_GAP = 30
            const val BUTTON_HEIGHT = 40

            const val BUTTON_TEXT_SIZE = 15f

            // The button is as wide as its title and 22 more on each side, down to 8 in a narrow column
            const val BUTTON_PADDING = 44
            const val BUTTON_MINIMUM_PADDING = 16

            // White at 18 %, a clear button on the blue
            val BUTTON_COLOR = Color.argb(46, 255, 255, 255)

            // White at 60 %, as the cross of the banner on iOS
            val CLOSE_COLOR = Color.argb(153, 255, 255, 255)
            const val CLOSE_SIZE = 44
            const val CLOSE_GLYPH_SIZE = 12
            const val CLOSE_INSET = 5

            // The intro's mesh at the banner's size: its polygons spread 0.3 of the longer side
            // past each edge and blurred by 0.2 of the shorter one, drifting as the story's does
            const val MESH_OVERSCAN = 0.3f
            const val MESH_BLUR = 0.2f
            const val DRIFT_PERIOD = 14.0
            const val DRIFT_X = -10f
            const val DRIFT_Y = 8f
            const val DRIFT_SCALE = 0.04f

            // The card runs this far under the banner's bottom edge, out of view
            const val CARD_BLEED = 60f

            // Two halo rings pulse out of the tip every 3.2 s, the second 0.35 s after the first
            const val PULSE_RINGS = 2
            const val PULSE_PERIOD = 3.2
            const val PULSE_STAGGER = 0.35
            const val PULSE_DURATION = 1.2

            // The tablet's icon column: sizes and strengths growing down the column, its middle this
            // far from the card
            val PATTERN = listOf(12f to 0.2f, 13f to 0.28f, 14f to 0.37f, 15f to 0.46f)
            const val PATTERN_GAP = 32f
            const val PATTERN_STEP = 36f
            const val ICON_BOX = 24f

            const val PRESS_DELAY = 120L
            const val PRESS_DURATION = 200L
            const val PRESS_MOVEMENT = 10
            const val PRESS_SCALE_INSET = 15
            const val PRESS_MINIMUM_SCALE = 0.7f
        }
    }
}

/**
 * A copy of the banner's card, which grows into the intro story's card as the stories open out of
 * the banner: drawn opaque over the banner's blue, in its own pixels, the stories' units at the
 * screen's density at first and at the story's own scale once grown, so its text, logo and
 * corners match the story's card as it hands over to it on a screen narrower than the boards.
 */
private class BannerCardCopy(
    context: Context,
    private val source: IntroCardPreview.Geometry,
    override val frame: RectF,
    private val density: Float
) : StoryMorphCard {
    private val painter = StoryPainter(context, LocaleController.isRTL).also {
        it.scale = density
        it.hasGrowingShapes = true
    }
    private val card = IntroCardPreview(painter, StoryField.BLUE.base)
    private val size = FloatArray(2)

    // Pixels per unit of the card as last grown
    private var unit = density

    override fun grow(share: Float, width: Float, height: Float): FloatArray =
        grow(share, width, height, 0f)

    override fun grow(share: Float, width: Float, height: Float, unitScale: Float): FloatArray {
        val fraction = share.coerceIn(0f, 1f)
        val storyUnit = if (unitScale > 0f) unitScale else density
        val story = IntroCardPreview.Geometry.story(width / storyUnit, height / storyUnit)
        val geometry = source.mixed(story, fraction)
        card.layout(geometry)
        unit = density + (storyUnit - density) * fraction
        size[0] = geometry.width * unit
        size[1] = geometry.height * unit
        return size
    }

    override fun draw(canvas: Canvas) {
        canvas.save()
        canvas.scale(unit, unit)
        card.draw(canvas, emptyList())
        canvas.restore()
    }

    override fun showShadow(isShown: Boolean) {
        card.hasShadow = isShown
    }
}
