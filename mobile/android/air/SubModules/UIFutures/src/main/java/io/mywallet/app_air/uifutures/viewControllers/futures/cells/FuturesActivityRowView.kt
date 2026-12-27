package io.mywallet.app_air.uifutures.viewControllers.futures.cells

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.drawable.Drawable
import android.text.TextUtils
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import androidx.appcompat.widget.AppCompatImageView
import androidx.core.view.isGone
import androidx.core.view.setPadding
import androidx.core.view.updateLayoutParams
import androidx.dynamicanimation.animation.FloatValueHolder
import androidx.dynamicanimation.animation.SpringAnimation
import androidx.dynamicanimation.animation.SpringForce
import io.mywallet.app_air.icons.R as IconsR
import io.mywallet.app_air.uicomponents.R as UIComponentsR
import io.mywallet.app_air.uicomponents.commonViews.cells.activity.ActivityCell
import io.mywallet.app_air.uicomponents.commonViews.cells.activity.PerpsActivityRow
import io.mywallet.app_air.uicomponents.commonViews.cells.activity.PerpsBadgeLabel
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.image.WActivityImageView
import io.mywallet.app_air.uicomponents.widgets.WEvaporateLabel
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.sensitiveDataContainer.WSensitiveDataContainer
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.setAnimatedText
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesOperationActivity
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ThemeManager
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletbasecontext.utils.formatTime
import io.mywallet.app_air.walletbasecontext.utils.formatTimeOrDate
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat
import io.mywallet.app_air.walletcontext.utils.AnimUtils.Companion.lerp
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.PerpsWithdrawalStop
import java.util.Date
import kotlin.math.abs

@SuppressLint("ViewConstructor")
internal class FuturesActivityRowView(
    context: Context,
    private val onTap: (MApiPerpsFill) -> Unit,
    private val onOperationTap: (String) -> Unit = {}
) : WView(context),
    WThemedView {

    private companion object {
        const val MASK_MIN_COLS = 4
        const val MASK_COLS_RANGE = 8
    }

    private var ripple = WRippleDrawable.create(0f)
    private var bottomRadius = 0f
    private val iconSize = ApplicationContextHolder.adaptiveIconSize.dp

    private val iconView = AppCompatImageView(context).apply {
        id = generateViewId()
        setPadding(iconSize / 4)
    }

    // The icon of an order that runs as a long operation, with a clock or a cross in its corner, as a transfer's has, and
    // of a failed trade, with a cross in its corner, as a failed swap's has
    private val operationIconView = WActivityImageView(context, iconSize).apply {
        id = generateViewId()
        isGone = true
    }

    private val topLeftLabel = WLabel(context).apply {
        setStyle(adaptiveFontSize(), WFont.Medium)
        setSingleLine()
        ellipsize = TextUtils.TruncateAt.END
        minHeight = 24.dp
        gravity = Gravity.CENTER_VERTICAL
    }

    private val badgeLabel = PerpsBadgeLabel(context)

    private val bottomLeftLabel = WLabel(context).apply {
        setStyle(13f, WFont.Regular)
        setSingleLine()
    }

    // The amount changes as token rows change theirs
    private val rightLabel = WSensitiveDataContainer(
        WEvaporateLabel(context).apply {
            setStyle(adaptiveFontSize())
            setSingleLine()
        },
        WSensitiveDataContainer.MaskConfig(0, 2, Gravity.END or Gravity.CENTER_VERTICAL)
    )

    // What the amount is, as on iOS and Classic. Hidden balances hide it with its own bar, as the amount above it.
    private val captionLabel = WSensitiveDataContainer(
        WLabel(context).apply {
            setStyle(13f, WFont.Regular)
            setSingleLine()
        },
        WSensitiveDataContainer.MaskConfig(0, 2, Gravity.END or Gravity.CENTER_VERTICAL)
    )

    private val rightColumn = LinearLayout(context).apply {
        id = generateViewId()
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.END
        addView(rightLabel, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        addView(captionLabel, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
    }

    private var activity: MApiPerpsFill? = null
    private var withdrawalStop: PerpsWithdrawalStop? = null
    private var failedOrder: FuturesOperationActivity? = null
    private var operation: FuturesOperationActivity? = null

    // Whether the amount being set replaces the one of the same row, which it then animates to
    private var animatesAmount = false
    private var heightSpringAnimation: SpringAnimation? = null
    var isRemoving = false
        private set

    override fun setupViews() {
        super.setupViews()

        background = ripple
        clipChildren = false
        setOnClickListener {
            val activity = activity
            if (activity != null) {
                onTap(activity)
            } else {
                operation?.let { onOperationTap(it.id) }
            }
        }
        addView(iconView, LayoutParams(iconSize, iconSize))
        addView(operationIconView, LayoutParams(iconSize + 2.dp, iconSize + 2.dp))
        addView(topLeftLabel, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        addView(badgeLabel, LayoutParams(WRAP_CONTENT, PerpsBadgeLabel.HEIGHT.dp))
        addView(bottomLeftLabel, LayoutParams(0, WRAP_CONTENT))
        addView(rightColumn, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        setConstraints {
            // Icon View
            toTop(iconView, ApplicationContextHolder.adaptiveIconTopMargin)
            toStart(iconView, 12f)
            toTop(operationIconView, ApplicationContextHolder.adaptiveIconTopMargin)
            toStart(operationIconView, 12f)

            // Top Left View
            toStart(topLeftLabel, ApplicationContextHolder.adaptiveContentStart)
            toTop(topLeftLabel, 8f)
            startToEnd(badgeLabel, topLeftLabel, 4f)
            centerYToCenterY(badgeLabel, topLeftLabel)

            // Right View
            toEnd(rightColumn, 16f)
            toCenterY(rightColumn)

            // Bottom View
            startToStart(bottomLeftLabel, topLeftLabel)
            endToStart(bottomLeftLabel, rightColumn, 8f)
            toBottom(bottomLeftLabel, 10f)
        }
    }

    /** Content keeps its full-height layout while the row's own height animates. */
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        super.onMeasure(
            widthMeasureSpec,
            MeasureSpec.makeMeasureSpec(
                ActivityCell.MAIN_CONTENT_HEIGHT.dp,
                MeasureSpec.EXACTLY
            )
        )
        setMeasuredDimension(measuredWidth, MeasureSpec.getSize(heightMeasureSpec))
    }

    /**
     * Under a day header only the time is shown, and in a card without day headers the time of today or else the date,
     * as on the home screen. A failed trade reads as a failed swap does: its icon in red with a cross in the corner, and
     * "Failed" before its date, and the amount and caption of [failedOrder], the order of this app it failed for, when
     * there is one. A trade whose proceeds didn't reach the wallet ([withdrawalStop]) tells that before its date, marked
     * as failed when the withdrawal failed.
     */
    fun configure(
        activity: MApiPerpsFill,
        showsTimeOnly: Boolean,
        withdrawalStop: PerpsWithdrawalStop? = null,
        failedOrder: FuturesOperationActivity? = null
    ) {
        animatesAmount = isAttachedToWindow && this.activity?.identity == activity.identity
        this.activity = activity
        this.withdrawalStop = withdrawalStop
        this.failedOrder = failedOrder
        operation = null
        val hasCornerIcon = activity.isShownFailed || activity.isPending
        iconView.isGone = hasCornerIcon
        operationIconView.isGone = !hasCornerIcon
        badgeLabel.isGone = false
        rightLabel.setMaskCols(
            MASK_MIN_COLS + abs(activity.identity.hashCode() % MASK_COLS_RANGE)
        )
        topLeftLabel.text = activity.title
        badgeLabel.text = activity.badgeText
        val date = if (showsTimeOnly) {
            Date(activity.time).formatTime()
        } else {
            Date(activity.time).formatTimeOrDate()
        }
        bottomLeftLabel.text = when {
            activity.isFailed -> "${LocaleController.getString("Failed")} · $date"

            withdrawalStop != null ->
                "${LocaleController.getString(withdrawalStop.statusKey)} · $date"

            activity.isPending -> "${LocaleController.getString("In Progress")} · $date"

            else -> date
        }
        if (!hasCornerIcon) {
            iconView.setImageDrawable(context.getDrawableCompat(iconRes(activity)))
        }
        updateTheme()
        animatesAmount = false
    }

    /**
     * An order that runs as a long operation, or stopped, which its row opens as its toast does. It reads as a swap in
     * progress or failed: its trade's title and badge, a clock or a cross in the corner of its icon, red once it failed,
     * and the status before its date. One whose withdrawal may have gone through has neither.
     */
    fun configure(operation: FuturesOperationActivity, showsTimeOnly: Boolean) {
        animatesAmount = isAttachedToWindow && this.operation?.id == operation.id
        activity = null
        withdrawalStop = null
        failedOrder = null
        this.operation = operation
        rightLabel.setMaskCols(MASK_MIN_COLS + abs(operation.id.hashCode() % MASK_COLS_RANGE))
        topLeftLabel.text = operation.title
        badgeLabel.text = operation.badgeText
        badgeLabel.isGone = operation.badgeText == null
        val date = if (showsTimeOnly) {
            Date(operation.time).formatTime()
        } else {
            Date(operation.time).formatTimeOrDate()
        }
        // A completed order stands in for its trade until that is read, with the date alone, as the trade has
        bottomLeftLabel.text = when {
            operation.isCompleted -> date
            operation.note != null -> "${operation.note} · $date"
            else -> "${LocaleController.getString(operation.statusKey)} · $date"
        }
        iconView.isGone = operation.hasCornerIcon
        operationIconView.isGone = !operation.hasCornerIcon
        if (!operation.hasCornerIcon) {
            iconView.setImageDrawable(
                context.getDrawableCompat(PerpsActivityRow.icon(operation.kind, operation.side))
            )
        }
        updateTheme()
        animatesAmount = false
    }

    /** Rounds the ripple at the bottom of a card whose background is drawn behind the list. */
    fun setBottomRadius(radius: Float) {
        if (bottomRadius == radius) return
        bottomRadius = radius
        ripple = WRippleDrawable.create(0f, 0f, radius, radius)
        background = ripple
        updateTheme()
    }

    fun startRemoveAnimation(onRemoved: () -> Unit) {
        isRemoving = true
        isEnabled = false
        animateHeight(height.toFloat(), 0f, onRemoved)
    }

    fun startInsertAnimation() {
        applyHeightFraction(0f)
        animateHeight(0f, ActivityCell.MAIN_CONTENT_HEIGHT.dp.toFloat())
    }

    fun cancelHeightAnimation() {
        heightSpringAnimation?.cancel()
    }

    private fun animateHeight(from: Float, to: Float, onEnd: (() -> Unit)? = null) {
        heightSpringAnimation?.cancel()
        heightSpringAnimation = SpringAnimation(FloatValueHolder()).apply {
            setStartValue(from)
            spring = SpringForce(to).apply {
                stiffness = 500f
                dampingRatio = SpringForce.DAMPING_RATIO_NO_BOUNCY
            }
            addUpdateListener { _, value, _ ->
                updateLayoutParams { height = value.toInt() }
                applyHeightFraction(value / ActivityCell.MAIN_CONTENT_HEIGHT.dp)
            }
            addEndListener { _, canceled, _, _ ->
                if (!canceled) onEnd?.invoke()
            }
            start()
        }
    }

    /** Content is fully faded once the row is at 70% of its height. */
    fun applyHeightFraction(fraction: Float) {
        alpha = ((fraction - 0.7f) / 0.3f).coerceIn(0f, 1f)
        scaleX = lerp(0.85f, 1f, alpha)
        scaleY = scaleX
    }

    override fun updateTheme() {
        ripple.rippleColor = WColor.BackgroundRipple.color
        operation?.let {
            updateOperationTheme(it)
            return
        }
        val activity = activity ?: return
        val background = PerpsActivityRow.iconBackground(
            PerpsActivityRow.kind(activity),
            activity.isShownFailed
        )
        // Added margin the venue has yet to confirm reads as an order in progress does
        if (activity.isShownFailed || activity.isPending) {
            updateCornerIcon(iconRes(activity), background, activity.isShownFailed)
        } else {
            iconView.background = background
        }
        updateLabelColors()
        val failedOrder = failedOrder
        if (failedOrder != null) {
            setAmount(failedOrder.amountText, failedOrder.amountColor.color)
            setCaption(failedOrder.captionKey, activity.identity)
        } else {
            setAmount(
                PerpsActivityRow.amount(activity),
                PerpsActivityRow.amountColor(activity).color
            )
            setCaption(PerpsActivityRow.captionKey(activity), activity.identity)
        }
    }

    private fun updateOperationTheme(operation: FuturesOperationActivity) {
        val background = PerpsActivityRow.iconBackground(operation.kind, operation.isFailed)
        if (operation.hasCornerIcon) {
            updateCornerIcon(
                PerpsActivityRow.icon(operation.kind, operation.side),
                background,
                operation.isFailed
            )
        } else {
            iconView.background = background
        }
        updateLabelColors()
        setAmount(operation.amountText, operation.amountColor.color)
        // An order under way names what it puts in or realizes, as its trade will
        setCaption(operation.captionKey, operation.id)
    }

    // The label takes its color when its text is set, so a theme change sets the text again
    private fun setAmount(text: CharSequence, color: Int) {
        val label = rightLabel.contentView
        label.setTextColor(color)
        if (animatesAmount) label.setAnimatedText(text, true) else label.animateText(text, false)
    }

    private fun updateLabelColors() {
        topLeftLabel.setTextColor(WColor.PrimaryText.color)
        bottomLeftLabel.setTextColor(WColor.SecondaryText.color)
        badgeLabel.updateTheme()
    }

    // The cross, or the clock of an order still running, follows the theme, as a transfer's does
    private fun updateCornerIcon(imageRes: Int, background: Drawable, isFailed: Boolean) {
        operationIconView.set(
            Content(
                image = Content.Image.Res(imageRes),
                subImageRes = when {
                    !isFailed -> 0
                    ThemeManager.isDark -> IconsR.drawable.ic_failed_dark
                    else -> IconsR.drawable.ic_failed
                },
                subImageAnimation = when {
                    isFailed -> 0
                    ThemeManager.isDark -> UIComponentsR.raw.clock_dark_gray
                    else -> UIComponentsR.raw.clock_light_gray
                }
            )
        )
        operationIconView.imageView.setPadding(iconSize / 4)
        operationIconView.imageView.background = background
        operationIconView.updateTheme()
    }

    private fun iconRes(activity: MApiPerpsFill): Int =
        PerpsActivityRow.icon(PerpsActivityRow.kind(activity), activity.resolvedSide)

    private fun setCaption(key: String?, maskSeed: String) {
        captionLabel.contentView.text = key?.let(LocaleController::getString)
        captionLabel.contentView.setTextColor(WColor.SecondaryText.color)
        captionLabel.setMaskCols(if (key == null) 0 else PerpsActivityRow.captionMaskCols(maskSeed))
        val wasGone = captionLabel.isGone
        captionLabel.isGone = key == null
        // A gone container takes no bar, so a caption shown again takes it once laid out, as on attaching
        if (wasGone && key != null) {
            captionLabel.contentView.post { captionLabel.updateProtectedView(false) }
        }
    }

    private val MApiPerpsFill.isPending: Boolean
        get() = status == "pending"

    // A trade whose withdrawal of its proceeds failed reads as failed, as a failed trade does
    private val MApiPerpsFill.isShownFailed: Boolean
        get() = isFailed || withdrawalStop == PerpsWithdrawalStop.FAILED
}
