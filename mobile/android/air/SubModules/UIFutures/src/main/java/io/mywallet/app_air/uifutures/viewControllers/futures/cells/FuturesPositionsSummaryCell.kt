package io.mywallet.app_air.uifutures.viewControllers.futures.cells

import android.annotation.SuppressLint
import android.content.Context
import android.text.Spannable
import android.text.SpannableString
import android.text.SpannableStringBuilder
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import androidx.core.view.isVisible
import androidx.core.view.setPadding
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uicomponents.commonViews.SkeletonView
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.futuresShownProfitLoss
import io.mywallet.app_air.uicomponents.helpers.toFuturesMoneyString
import io.mywallet.app_air.uicomponents.helpers.toUsdString
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WEvaporateLabel
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.balance.WBalanceView
import io.mywallet.app_air.uicomponents.widgets.fadeIn
import io.mywallet.app_air.uicomponents.widgets.fadeOut
import io.mywallet.app_air.uicomponents.widgets.sensitiveDataContainer.WSensitiveDataContainer
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.formatPnlChange
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.futuresBalanceConfig
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.setAnimatedText
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSnapshot
import io.mywallet.app_air.walletcore.stores.PerpsStore
import java.math.BigDecimal
import java.math.RoundingMode

@SuppressLint("ViewConstructor")
class FuturesPositionsSummaryCell(context: Context) :
    WCell(context, RecyclerView.LayoutParams(MATCH_PARENT, WRAP_CONTENT)),
    WThemedView {

    private var snapshot: MApiPerpsSnapshot? = null
    private var status: String? = null
    private var isStatusRetryable = false
    private var isStale = false
    private var isShowingSkeletons = false

    // Whether the values being set replace shown ones, which they then animate to
    private var animatesValues = false
    private var hasShownAmount = false

    private val titleLabel = WLabel(context).apply {
        setStyle(17f, WFont.Medium)
    }

    // The dash of a total that can't be told
    private val balanceLabel = WLabel(context).apply {
        setStyle(BALANCE_PRIMARY_SIZE, WFont.Balance)
        setSingleLine()
        text = EMPTY_VALUE
        setOnClickListener { WGlobalStorage.toggleSensitiveDataHidden() }
    }

    // The total rolls to a new amount as the Home balance does
    private val balanceAmountView = WBalanceView(context).apply {
        primarySize = BALANCE_PRIMARY_SIZE
        currencySize = BALANCE_CURRENCY_SIZE
        decimalsSize = BALANCE_DECIMALS_SIZE
        typeface = WFont.Balance.typeface
        defaultHeight = BALANCE_HEIGHT.dp
        clipChildren = false
        clipToPadding = false
        visibility = GONE
        setOnClickListener { WGlobalStorage.toggleSensitiveDataHidden() }
    }

    private val balanceContent = FrameLayout(context).apply {
        clipChildren = false
        clipToPadding = false
        addView(balanceLabel, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER))
        addView(
            balanceAmountView,
            FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER)
        )
    }

    // The change, as token rows change theirs
    private val changeLabel = WEvaporateLabel(context).apply {
        setStyle(16f, WFont.Medium)
        setPadding(8.dp, 2.dp, 8.dp, 2.dp)
        setSingleLine()
    }

    private val statusLabel = WLabel(context).apply {
        id = generateViewId()
        setStyle(15f)
        gravity = Gravity.CENTER
        visibility = GONE
        setOnClickListener { if (isStatusRetryable) PerpsStore.refresh() }
    }

    private val balanceView = WSensitiveDataContainer(
        balanceContent,
        WSensitiveDataContainer.MaskConfig(
            16,
            4,
            Gravity.CENTER,
            protectContentLayoutSize = false,
            hero = WSensitiveDataContainer.HeroConfig(
                196f,
                30f,
                globalReveal = true,
                softwareSnapshot = true
            )
        )
    ).apply {
        id = generateViewId()
        clipChildren = false
        clipToPadding = false
    }

    private val changeView = WSensitiveDataContainer(
        changeLabel,
        WSensitiveDataContainer.MaskConfig(
            16,
            3,
            Gravity.CENTER,
            protectContentLayoutSize = false,
            hero = WSensitiveDataContainer.HeroConfig(130f, 26f, softwareSnapshot = true)
        )
    ).apply {
        id = generateViewId()
        clipChildren = false
        clipToPadding = false
    }

    private val balanceSkeleton = View(context).apply {
        id = generateViewId()
        visibility = GONE
    }
    private val changeSkeleton = View(context).apply {
        id = generateViewId()
        visibility = GONE
    }
    private val skeletonView = SkeletonView(context, isVertical = false).apply {
        id = generateViewId()
    }

    init {
        clipChildren = false
        clipToPadding = false
        addView(titleLabel, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        addView(balanceView, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        addView(changeView, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        addView(statusLabel, LayoutParams(0, WRAP_CONTENT))
        addView(
            balanceSkeleton,
            LayoutParams(BALANCE_SKELETON_WIDTH.dp, BALANCE_SKELETON_HEIGHT.dp)
        )
        addView(changeSkeleton, LayoutParams(CHANGE_SKELETON_WIDTH.dp, CHANGE_SKELETON_HEIGHT.dp))
        addView(skeletonView, LayoutParams(0, 0))
        setConstraints {
            toTop(titleLabel, 16f)
            toCenterX(titleLabel)
            topToBottom(balanceView, titleLabel, 6f)
            toCenterX(balanceView)
            topToBottom(changeView, balanceView, 5f)
            toCenterX(changeView)
            toBottom(changeView, 28f)
            topToBottom(statusLabel, balanceView, 5f)
            toCenterX(statusLabel, 20f)
            toBottom(statusLabel, 28f)
            centerYToCenterY(balanceSkeleton, balanceView)
            toCenterX(balanceSkeleton)
            centerYToCenterY(changeSkeleton, changeView)
            toCenterX(changeSkeleton)
            allEdges(skeletonView)
        }
        updateTheme()
    }

    fun configure(
        snapshot: MApiPerpsSnapshot?,
        isLoading: Boolean,
        status: String?,
        isViewOnly: Boolean,
        isStatusRetryable: Boolean,
        isStale: Boolean
    ) {
        titleLabel.text =
            LocaleController.getString(if (isViewOnly) "Open Positions" else "My Positions")
        this.snapshot = snapshot
        this.status = status
        this.isStatusRetryable = isStatusRetryable
        this.isStale = isStale
        if (isLoading) showSkeletons() else hideSkeletons()
        animatesValues = isAttachedToWindow && !isLoading
        showValues()
        animatesValues = false
    }

    private fun showSkeletons() {
        if (isShowingSkeletons) return
        isShowingSkeletons = true
        // The first total after loading appears at once
        hasShownAmount = false
        balanceView.animate().cancel()
        changeView.animate().cancel()
        balanceView.alpha = 0f
        changeView.alpha = 0f
        balanceSkeleton.visibility = VISIBLE
        balanceSkeleton.alpha = 1f
        changeSkeleton.visibility = VISIBLE
        changeSkeleton.alpha = 1f
        post {
            if (!isShowingSkeletons) return@post
            skeletonView.applyMask(
                listOf(balanceSkeleton, changeSkeleton),
                hashMapOf(0 to 8f.dp, 1 to 8f.dp)
            )
            skeletonView.startAnimating()
        }
    }

    private fun hideSkeletons() {
        if (!isShowingSkeletons) return
        isShowingSkeletons = false
        skeletonView.stopAnimating()
        balanceSkeleton.fadeOut()
        changeSkeleton.fadeOut(onCompletion = {
            if (!isShowingSkeletons) {
                balanceSkeleton.visibility = GONE
                changeSkeleton.visibility = GONE
            }
        })
        balanceView.fadeIn()
        changeView.fadeIn()
    }

    override fun updateTheme() {
        // The drawn total and the animated change take their colors when their values are set
        balanceAmountView.updateTheme()
        showValues()
    }

    private fun showValues() {
        titleLabel.setTextColor(WColor.SecondaryText.color)
        balanceSkeleton.setBackgroundColor(WColor.GroupedBackground.color, 8f.dp)
        changeSkeleton.setBackgroundColor(WColor.GroupedBackground.color, 8f.dp)
        skeletonView.updateTheme()
        balanceLabel.setTextColor(WColor.PrimaryText.color)
        val status = status
        statusLabel.isVisible = status != null
        changeView.isVisible = status == null
        // Contents, as the skeleton fades the containers
        val alpha = if (isStale) STALE_ALPHA else 1f
        balanceContent.alpha = alpha
        changeLabel.alpha = alpha
        if (status != null) {
            statusLabel.text = if (isStatusRetryable) {
                SpannableStringBuilder(status).append("\n").append(
                    LocaleController.getString("Retry"),
                    ForegroundColorSpan(WColor.Tint.color),
                    Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
                )
            } else {
                status
            }
            statusLabel.setTextColor(WColor.SecondaryText.color)
            showTotal(null)
            balanceView.setHeroColors(WColor.PrimaryText.color)
            return
        }
        // Totals that miss a book would understate the account
        val isIncomplete = snapshot?.unavailableDexs?.isNotEmpty() == true
        showTotal(if (isIncomplete) null else snapshot?.totalEquityAmount ?: 0.0)
        // The total less what the positions invest, as each position shows its own
        val pnl = snapshot?.takeUnless { isIncomplete }?.let {
            val invested = BigDecimal(it.totalEquity).subtract(BigDecimal(it.totalPnl)).toDouble()
            futuresShownProfitLoss(it.totalEquityAmount, invested)
        } ?: BigDecimal.ZERO
        val color = balanceChangeColor(pnl.toDouble())
        changeLabel.setTextColor(color)
        changeLabel.setBackgroundColor(color.colorWithAlpha(25), 13f.dp)
        val changeText = if (isIncomplete) {
            EMPTY_VALUE
        } else {
            formatPnlChange(pnl, snapshot?.totalReturnOnEquity)
        }
        // A dash comes and goes at once; a change between amounts animates
        val animatesChange = animatesValues && changeText != EMPTY_VALUE &&
            changeLabel.text?.toString() != EMPTY_VALUE
        if (animatesChange) {
            changeLabel.setAnimatedText(changeText, true)
        } else {
            changeLabel.animateText(changeText, false)
        }
        balanceView.setHeroColors(WColor.PrimaryText.color)
        // Hidden, the change is masked in a neutral color, which can't tell a profit from a loss
        changeView.setHeroColors(WColor.SecondaryText.color)
    }

    // A total rolls from the one shown before; a dash, or the first total, shows at once
    private fun showTotal(usd: Double?) {
        balanceLabel.isVisible = usd == null
        balanceAmountView.isVisible = usd != null
        if (usd == null) {
            hasShownAmount = false
            return
        }
        val animated = animatesValues && hasShownAmount
        // With its cents, cut down, as the value of a position
        balanceAmountView.animateText(futuresBalanceConfig(usd, animated, RoundingMode.DOWN))
        hasShownAmount = true
    }
}

private const val BALANCE_SKELETON_WIDTH = 134
private const val EMPTY_VALUE = "—"
const val STALE_ALPHA = 0.55f
private const val BALANCE_SKELETON_HEIGHT = 56
private const val BALANCE_HEIGHT = 48
private const val CHANGE_SKELETON_WIDTH = 80
private const val CHANGE_SKELETON_HEIGHT = 28
const val BALANCE_CURRENCY_SIZE = 34f
const val BALANCE_DECIMALS_SIZE = 28f
const val BALANCE_PRIMARY_SIZE = 40f

fun balanceChangeColor(change: Double): Int = when {
    change > 0 -> WColor.DarkGreen.color
    change < 0 -> WColor.Red.color
    else -> WColor.SecondaryText.color
}

/** Dims and shrinks the currency sign and the fraction, as on the Home balance. */
fun Double.toBalanceText(rounding: RoundingMode = RoundingMode.HALF_UP): CharSequence =
    toUsdString(rounding = rounding).toBalanceSpans()

/** A Futures value in the base currency, styled as the Home balance */
fun Double.toFuturesValueText(rounding: RoundingMode = RoundingMode.HALF_UP): CharSequence =
    toFuturesMoneyString(rounding = rounding).toBalanceSpans()

/** The currency sign stands before the amount, or after it for the currencies Home writes on the right */
internal fun String.currencySignRange(): IntRange {
    val firstDigit = indexOfFirst { it.isDigit() }.takeIf { it >= 0 } ?: return IntRange.EMPTY
    val lastDigit = indexOfLast { it.isDigit() }
    val amountStart = indexOfFirst { it !in AMOUNT_SIGNS && !it.isWhitespace() }
    return if (amountStart < firstDigit) {
        amountStart until firstDigit
    } else {
        lastDigit + 1 until length
    }
}

private const val AMOUNT_SIGNS = "-+−"

internal fun String.toBalanceSpans(): CharSequence {
    val text = this
    val firstDigit = text.indexOfFirst { it.isDigit() }.takeIf { it >= 0 } ?: return text
    val lastDigit = text.indexOfLast { it.isDigit() }
    val currencyRange = text.currencySignRange()
    val fractionStart = text.indexOf('.').takeIf { it in firstDigit..lastDigit } ?: (lastDigit + 1)
    return SpannableString(text).apply {
        val secondary = WColor.SecondaryText.color
        if (!currencyRange.isEmpty()) {
            setSpan(
                ForegroundColorSpan(secondary),
                currencyRange.first,
                currencyRange.last + 1,
                Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
            )
            // A sign after the amount, as "₽", takes the size of the fraction it follows, as on the Home balance
            val currencySize = if (currencyRange.first > lastDigit) {
                BALANCE_DECIMALS_SIZE
            } else {
                BALANCE_CURRENCY_SIZE
            }
            setSpan(
                RelativeSizeSpan(currencySize / BALANCE_PRIMARY_SIZE),
                currencyRange.first,
                currencyRange.last + 1,
                Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
            )
        }
        if (fractionStart <= lastDigit) {
            setSpan(
                ForegroundColorSpan(secondary),
                fractionStart,
                lastDigit + 1,
                Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
            )
            setSpan(
                RelativeSizeSpan(BALANCE_DECIMALS_SIZE / BALANCE_PRIMARY_SIZE),
                fractionStart,
                lastDigit + 1,
                Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
            )
        }
    }
}
