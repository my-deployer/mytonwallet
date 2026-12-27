package io.mywallet.app_air.uifutures.viewControllers.operations

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.appcompat.widget.AppCompatImageView
import androidx.core.animation.doOnEnd
import androidx.core.view.doOnNextLayout
import androidx.core.view.isGone
import androidx.core.view.updatePadding
import io.mywallet.app_air.icons.R as IconsR
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.widgets.WImageButton
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WProtectedView
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.stores.OperationsStore
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * A row that follows one long operation where its funds show, and opens the operation's status. One in progress tells
 * what is happening; one that stopped tells where its funds are, with Retry and a button that clears it, or, when its
 * result isn't known, reads as while it ran and tells where to look, with only that button; one that waits for the user
 * offers the action it waits for. It is laid out as the banners of a better staking on iOS's wallet home: a button
 * stands beside the status's last line when it is short, which wraps before it, and else on a row of its own, under the
 * close button. The plan of an operation of several steps runs as a rail of dots under the status, and under a button
 * beside it, or between the status and a button on its own row. [screen] is where the banner shows, which its taps open
 * from.
 */
@SuppressLint("ViewConstructor")
class OperationBannerView(context: Context, private val screen: () -> WViewController?) :
    FrameLayout(context),
    WThemedView,
    WProtectedView {
    private var data: OperationDisplayData? = null

    // The operation as last read, which its amounts are made anew from once the store lets it go
    private var operation: MApiOperation? = null

    // Remade when the rounding of the app's cards changes
    private var rippleRadius = ViewConstants.BLOCK_RADIUS
    private var ripple = WRippleDrawable.create(rippleRadius.dp)
    private val statusView = OperationStatusView(context, STATUS_SIZE)
    private val titleLabel = WLabel(context).apply {
        setStyle(16f, WFont.Medium)
    }
    private val detailLabel = WLabel(context).apply {
        setStyle(14f)
    }

    // Mirrored in RTL by its drawable
    private val chevronView = AppCompatImageView(context).apply {
        setImageResource(IconsR.drawable.ic_arrow_right_24)
        scaleType = ImageView.ScaleType.CENTER_INSIDE
    }
    private val actionRipple = WRippleDrawable.create(ACTION_HEIGHT.dp / 2f)

    // As the Withdraw pill of the Futures balance: 30 dp high, 12 dp from the banner's edges
    private val actionButton = WLabel(context).apply {
        setStyle(14f, WFont.Medium)
        setSingleLine()
        gravity = Gravity.CENTER
        setPadding(12.dp, 0, 12.dp, 0)
        background = actionRipple
        setOnClickListener { performAction() }
    }

    // The close button of the banners of a better staking: a 12 dp cross in a 44 dp touch area
    private val closeButton = WImageButton(context).apply {
        setImageResource(IconsR.drawable.ic_qr_close_12)
        scaleType = ImageView.ScaleType.FIT_CENTER
        val inset = (CLOSE_SIZE - CLOSE_GLYPH_SIZE) / 2
        setPadding(inset.dp, inset.dp, inset.dp, inset.dp)
        contentDescription = LocaleController.getString("Close")
        setOnClickListener { close() }
    }
    private val railView = OperationStepRailView(context)

    // Where the texts start from the top and the button's top, as the last measure laid them out
    private var textTop = 0
    private var actionTop = 0
    private var railTop = 0
    private var isActionBeside = false

    init {
        background = ripple
        addView(statusView, LayoutParams(STATUS_SIZE.dp, STATUS_SIZE.dp))
        addView(titleLabel, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        addView(detailLabel, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        addView(chevronView, LayoutParams(CHEVRON_SIZE.dp, CHEVRON_SIZE.dp))
        // The button over the close button's touch area where they meet, as it stands just under the cross
        addView(closeButton, LayoutParams(CLOSE_SIZE.dp, CLOSE_SIZE.dp))
        addView(actionButton, LayoutParams(WRAP_CONTENT, ACTION_HEIGHT.dp))
        addView(railView, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        setOnClickListener { open() }
        updateTheme()
    }

    /** A banner that still follows the same operation changes in place, as it moves on */
    fun configure(shown: OperationDisplayData, animated: Boolean = true) {
        // Made anew from the store, or from the operation as last read once the store let it go, so a list made before
        // amounts were hidden or shown doesn't bring the other form back
        val operation = OperationsStore.operation(shown.id)?.also { operation = it }
            ?: operation?.takeIf { it.id == shown.id }
        val data = operation?.let(OperationDisplayAdapter::make) ?: shown
        val previous = this.data
        if (data == previous) return
        this.data = data
        val isAnimated = animated && previous?.id == data.id && isAttachedToWindow && isLaidOut &&
            isOperationMotionAllowed
        val title = data.title
        if (isAnimated) {
            crossFadeText(this, titleLabel, title)
            crossFadeText(this, detailLabel, data.status)
        } else {
            titleLabel.text = title
            detailLabel.text = data.status
        }
        statusView.configure(data.shownPhase, data.progress, isAnimated)
        val hasRail = data.steps.size >= MINIMUM_RAIL_STEPS
        if (isAnimated && hasRail && !railView.isGone && previous?.steps != data.steps) {
            crossFade(this, railView) { railView.configure(data.steps) }
        } else {
            railView.configure(data.steps)
        }
        railView.isGone = !hasRail
        val actionTitle = actionTitle(data)
        actionTitle?.let { actionButton.text = it }
        actionButton.isGone = actionTitle == null
        closeButton.isGone = !data.isClosable
        // The close button takes the chevron's corner
        chevronView.isGone = actionTitle != null || !closeButton.isGone
        contentDescription = listOf(title, data.status).joinToString(", ")
        updateTheme()
        requestLayout()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val width = MeasureSpec.getSize(widthMeasureSpec)
        val hasAction = !actionButton.isGone
        val isFailed = !closeButton.isGone
        val textsStart = SIDE_INSET.dp + STATUS_SIZE.dp + TEXT_GAP.dp
        val textsWidth = width - 2 * SIDE_INSET.dp - STATUS_SIZE.dp - TEXT_GAP.dp
        measureChild(statusView, widthMeasureSpec, heightMeasureSpec)
        measureChild(chevronView, widthMeasureSpec, heightMeasureSpec)
        measureChild(closeButton, widthMeasureSpec, heightMeasureSpec)
        // The rail spans from the title's start to the side inset, with room for its halo around it
        val railRoom = OperationStepDots.HALO_ROOM.dp
        railView.measure(
            MeasureSpec.makeMeasureSpec(
                (width - SIDE_INSET.dp - textsStart + 2 * railRoom).coerceAtLeast(0),
                MeasureSpec.EXACTLY
            ),
            MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
        )
        val railHeight = if (railView.isGone) 0 else RAIL_GAP.dp + OperationStepRailView.HEIGHT.dp
        actionButton.measure(
            MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED),
            MeasureSpec.makeMeasureSpec(ACTION_HEIGHT.dp, MeasureSpec.EXACTLY)
        )
        val actionWidth = if (hasAction) actionButton.measuredWidth else 0
        isActionBeside = hasAction && actionWidth <= textsWidth * BESIDE_ACTION_SHARE
        // The title keeps clear of the close button, or of the chevron
        val titleEnd = width - SIDE_INSET.dp - when {
            isFailed -> CLOSE_RESERVE.dp
            !hasAction -> CHEVRON_SIZE.dp + TEXT_GAP.dp
            else -> 0
        }
        val titleWidth = (titleEnd - textsStart).coerceAtLeast(0)
        val detailWidth = if (isActionBeside) {
            val actionStart = width - ACTION_INSET.dp - actionWidth
            (actionStart - BESIDE_ACTION_GAP.dp - textsStart).coerceAtLeast(0)
        } else {
            titleWidth
        }
        titleLabel.measure(
            MeasureSpec.makeMeasureSpec(titleWidth, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
        )
        detailLabel.measure(
            MeasureSpec.makeMeasureSpec(detailWidth, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
        )
        val textsHeight = titleLabel.measuredHeight + LINE_GAP.dp + detailLabel.measuredHeight
        // A button under the close button stands 15 dp under its cross
        val actionTopBelowClose = if (isFailed) {
            CLOSE_INSET.dp + CLOSE_SIZE.dp / 2 + CLOSE_GLYPH_SIZE.dp / 2 + ACTION_BELOW_CROSS.dp
        } else {
            0
        }
        val height = when {
            !hasAction -> {
                textTop = TOP_INSET.dp
                railTop = textTop + textsHeight + RAIL_GAP.dp
                textTop + textsHeight + railHeight + BOTTOM_INSET.dp
            }

            isActionBeside -> {
                // The texts and the status in the middle, the button by the status's last line or, kept under the
                // close button, lower, the banner growing under it, and the rail under both
                val besideHeight = max(
                    textsHeight + 2 * BESIDE_TEXT_INSET.dp,
                    actionTopBelowClose + ACTION_HEIGHT.dp + BESIDE_TEXT_INSET.dp
                )
                textTop = (besideHeight - textsHeight) / 2
                actionTop = max(textTop + textsHeight, actionTopBelowClose + ACTION_HEIGHT.dp) -
                    ACTION_HEIGHT.dp
                railTop = besideHeight - BESIDE_TEXT_INSET.dp + RAIL_GAP.dp
                besideHeight + railHeight
            }

            else -> {
                textTop = TOP_INSET.dp
                railTop = textTop + textsHeight + RAIL_GAP.dp
                actionTop = max(
                    textTop + textsHeight + railHeight + STACKED_ACTION_GAP.dp,
                    actionTopBelowClose
                )
                actionTop + ACTION_HEIGHT.dp + ACTION_INSET.dp
            }
        }
        setMeasuredDimension(width, height)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        val width = right - left
        val textsStart = SIDE_INSET.dp + STATUS_SIZE.dp + TEXT_GAP.dp
        val textsHeight = titleLabel.measuredHeight + LINE_GAP.dp + detailLabel.measuredHeight
        val textsMiddle = textTop + textsHeight / 2
        place(statusView, width, SIDE_INSET.dp, textsMiddle - statusView.measuredHeight / 2)
        place(titleLabel, width, textsStart, textTop)
        place(detailLabel, width, textsStart, textTop + titleLabel.measuredHeight + LINE_GAP.dp)
        place(
            chevronView,
            width,
            width - SIDE_INSET.dp - chevronView.measuredWidth,
            textsMiddle - chevronView.measuredHeight / 2
        )
        place(
            closeButton,
            width,
            width - CLOSE_INSET.dp - closeButton.measuredWidth,
            CLOSE_INSET.dp
        )
        place(actionButton, width, width - ACTION_INSET.dp - actionButton.measuredWidth, actionTop)
        val railRoom = OperationStepDots.HALO_ROOM.dp
        place(railView, width, textsStart - railRoom, railTop - railRoom)
    }

    // Placed from the start of the line, the right in a right-to-left language
    private fun place(view: View, width: Int, start: Int, top: Int) {
        if (view.isGone) return
        val x = if (LocaleController.isRTL) width - start - view.measuredWidth else start
        view.layout(x, top, x + view.measuredWidth, top + view.measuredHeight)
    }

    // An operation that stopped is retried, unless what it did may have gone through, one that waits for the user offers
    // what it waits for, and a close that left the rest of the position open offers to close it
    private fun actionTitle(data: OperationDisplayData): String? = when (data.phase) {
        OperationDisplayData.Phase.FAILED ->
            if (data.isOutcomeUnknown) null else LocaleController.getString("Retry")

        OperationDisplayData.Phase.NEEDS_ACTION -> data.actionTitle

        OperationDisplayData.Phase.COMPLETED -> data.actionTitle.takeIf { data.leavesPositionOpen }

        OperationDisplayData.Phase.IN_PROGRESS -> null
    }

    // The toast of the operation tells the same as the banner, so it goes once the user acts on the banner
    private fun open() {
        val id = data?.id ?: return
        val screen = screen() ?: return
        OperationToastController.dismiss(id)
        OperationsRouter.open(screen, id)
    }

    private fun performAction() {
        val data = data ?: return
        val screen = screen() ?: return
        OperationToastController.dismiss(data.id)
        // Closing the rest of a position makes the close again, as a retry does
        if (data.phase == OperationDisplayData.Phase.FAILED || data.leavesPositionOpen) {
            OperationsRouter.retry(screen, data.id)
        } else {
            OperationsRouter.performAction(screen, data.id)
        }
    }

    private fun close() {
        val id = data?.id ?: return
        val screen = screen() ?: return
        OperationToastController.dismiss(id)
        OperationsRouter.clear(screen, id)
    }

    // Amounts hide or show at once when the user toggles them, as the rest of the app's money does. A cross-fade would
    // leave a snapshot of the amount visible after it was hidden.
    override fun updateProtectedView() {
        val shown = data ?: return
        configure(shown, animated = false)
    }

    // A view put back on screen may have missed a toggle
    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        updateProtectedView()
    }

    override fun updateTheme() {
        if (rippleRadius != ViewConstants.BLOCK_RADIUS) {
            rippleRadius = ViewConstants.BLOCK_RADIUS
            ripple = WRippleDrawable.create(rippleRadius.dp)
            background = ripple
        }
        ripple.backgroundColor = WColor.Background.color
        ripple.rippleColor = WColor.BackgroundRipple.color
        titleLabel.setTextColor(WColor.PrimaryText.color)
        detailLabel.setTextColor(operationStatusColor(data?.shownPhase))
        chevronView.setColorFilter(WColor.SecondaryText.color)
        actionRipple.backgroundColor = WColor.Tint.color.colorWithAlpha(ACTION_BACKGROUND_ALPHA)
        actionRipple.rippleColor = WColor.TintRipple.color
        actionButton.setTextColor(WColor.Tint.color)
        closeButton.updateColors(WColor.SecondaryText, WColor.BackgroundRipple)
        statusView.updateColors()
        railView.updateTheme()
    }

    // In dp, as iOS's banners of a better staking
    private companion object {
        const val STATUS_SIZE = 24
        const val CHEVRON_SIZE = 18
        const val ACTION_HEIGHT = 30
        const val CLOSE_SIZE = 44
        const val CLOSE_GLYPH_SIZE = 12
        const val CLOSE_INSET = 5
        const val TOP_INSET = 14
        const val BOTTOM_INSET = 16
        const val SIDE_INSET = 16
        const val TEXT_GAP = 12
        const val LINE_GAP = 3
        const val RAIL_GAP = 8
        const val MINIMUM_RAIL_STEPS = 2

        // The title's room before the close button
        const val CLOSE_RESERVE = 30
        const val ACTION_INSET = 12
        const val ACTION_BELOW_CROSS = 15
        const val STACKED_ACTION_GAP = 8
        const val BESIDE_ACTION_GAP = 10

        // Above and below the texts of a banner with its button beside them, and under that button
        const val BESIDE_TEXT_INSET = 15

        // The most of the texts' width a button beside the status takes; a longer one gets its own row
        const val BESIDE_ACTION_SHARE = 0.4f

        // A tenth of the tint, as on iOS
        const val ACTION_BACKGROUND_ALPHA = 26
    }
}

/**
 * The banners of a page's long operations, one under another 16 dp apart, as on iOS; each keeps following its
 * own operation. A banner scales and fades in and out, and the banners under it and the page's content after them slide
 * as its room opens or closes, as on iOS and Classic. [bottomSpacingDp] follows the last banner, and goes with it.
 */
@SuppressLint("ViewConstructor")
class OperationBannersView(
    context: Context,
    private val screen: () -> WViewController?,
    private val bottomSpacingDp: Int = 0
) : LinearLayout(context),
    WThemedView {
    private val banners = mutableMapOf<String, OperationBannerView>()

    // Banners that fade out, keeping their room until they are gone
    private val closingBanners = mutableMapOf<String, OperationBannerView>()
    private var isConfigured = false
    private var roomAnimator: ValueAnimator? = null

    // The height the room grows or shrinks from, and how far it has gone to the banners' own height
    private var roomFromHeight = 0
    private var roomFraction = 1f

    init {
        orientation = VERTICAL
    }

    /** The first configuration, and one with [animated] off, shows the banners at once */
    fun configure(operations: List<OperationDisplayData>, animated: Boolean = true) {
        val isAnimated = animated && isConfigured && isAttachedToWindow && isShown &&
            isOperationMotionAllowed
        isConfigured = true
        if (!isAnimated) finishAnimations()
        val prevTops = childTops()
        val ids = operations.map { it.id }.toSet()
        for (id in banners.keys - ids) {
            val banner = banners.remove(id) ?: continue
            if (isAnimated) close(id, banner) else removeView(banner)
        }
        var isRoomChanged = false
        val shown = operations.map { data ->
            val banner = banners.getOrPut(data.id) { makeBanner(data.id, isAnimated) }
            banner.configure(data)
            banner
        }
        // A banner that fades out keeps its place among the others
        val order = shown.toMutableList<View>()
        for (index in 0 until childCount) {
            val child = getChildAt(index)
            if (child in closingBanners.values) order.add(index.coerceAtMost(order.size), child)
        }
        order.forEachIndexed { index, banner ->
            if (getChildAt(index) === banner) return@forEachIndexed
            isRoomChanged = true
            removeView(banner)
            addView(banner, index, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        }
        updateSpacing()
        if (isAnimated && isRoomChanged) animateRoom(prevTops)
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        if (roomFraction < 1f) {
            val height = roomFromHeight + (measuredHeight - roomFromHeight) * roomFraction
            setMeasuredDimension(measuredWidth, height.roundToInt())
        }
    }

    // A banner that fades out comes back if its operation does
    private fun makeBanner(id: String, isAnimated: Boolean): OperationBannerView {
        closingBanners.remove(id)?.let {
            reopen(it)
            return it
        }
        return OperationBannerView(context, screen).also { if (isAnimated) open(it) }
    }

    private fun open(banner: OperationBannerView) {
        banner.alpha = 0f
        banner.scaleX = HIDDEN_SCALE
        banner.scaleY = HIDDEN_SCALE
        banner.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(FADE_MS).start()
    }

    private fun reopen(banner: OperationBannerView) {
        banner.isEnabled = true
        banner.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(FADE_MS).start()
    }

    // The room closes once the banner has faded out
    private fun close(id: String, banner: OperationBannerView) {
        closingBanners[id] = banner
        banner.isEnabled = false
        banner.animate().alpha(0f).scaleX(HIDDEN_SCALE).scaleY(HIDDEN_SCALE).setDuration(FADE_MS)
            .withEndAction {
                if (closingBanners[id] !== banner) return@withEndAction
                closingBanners.remove(id)
                val prevTops = childTops()
                removeView(banner)
                updateSpacing()
                if (isAttachedToWindow && isOperationMotionAllowed) animateRoom(prevTops)
            }
            .start()
    }

    // The room takes its new height over the animation, and the banners that stay slide from where they were
    private fun animateRoom(prevTops: Map<View, Int>) {
        roomFromHeight = height
        roomAnimator?.cancel()
        roomFraction = 0f
        requestLayout()
        doOnNextLayout {
            for (index in 0 until childCount) {
                val child = getChildAt(index)
                val shift = (prevTops[child] ?: continue) - child.top
                if (shift == 0) continue
                child.translationY = shift.toFloat()
                child.animate()
                    .translationY(0f)
                    .setDuration(ROOM_MS)
                    .setInterpolator(ROOM_INTERPOLATOR)
                    .start()
            }
        }
        roomAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = ROOM_MS
            interpolator = ROOM_INTERPOLATOR
            addUpdateListener {
                roomFraction = it.animatedValue as Float
                requestLayout()
            }
            doOnEnd {
                roomFraction = 1f
                requestLayout()
            }
            start()
        }
    }

    private fun finishAnimations() {
        roomAnimator?.cancel()
        roomFraction = 1f
        closingBanners.values.forEach(::removeView)
        closingBanners.clear()
        banners.values.forEach {
            it.animate().cancel()
            it.alpha = 1f
            it.scaleX = 1f
            it.scaleY = 1f
            it.translationY = 0f
            it.isEnabled = true
        }
    }

    // The first banner has no room above it, whichever it is now. The others stand as far apart as the screen's blocks.
    private fun updateSpacing() {
        for (index in 0 until childCount) {
            (getChildAt(index).layoutParams as LayoutParams).topMargin =
                if (index > 0) ViewConstants.GAP.dp else 0
        }
        updatePadding(bottom = if (childCount > 0) bottomSpacingDp.dp else 0)
        requestLayout()
    }

    private fun childTops(): Map<View, Int> = (0 until childCount).associate {
        getChildAt(it).let { child -> child to child.top }
    }

    override fun updateTheme() {
        banners.values.forEach { it.updateTheme() }
        closingBanners.values.forEach { it.updateTheme() }
    }

    private companion object {
        const val FADE_MS = 200L
        const val ROOM_MS = 250L
        const val HIDDEN_SCALE = 0.96f
        val ROOM_INTERPOLATOR = DecelerateInterpolator(1.5f)
    }
}
