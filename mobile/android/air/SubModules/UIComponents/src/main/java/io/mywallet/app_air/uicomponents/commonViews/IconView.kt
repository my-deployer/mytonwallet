package io.mywallet.app_air.uicomponents.commonViews

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import androidx.annotation.DrawableRes
import androidx.core.graphics.toColorInt
import androidx.core.view.setPadding
import com.facebook.drawee.drawable.ScalingUtils
import io.mywallet.app_air.uicomponents.R
import io.mywallet.app_air.uicomponents.commonViews.cells.activity.PerpsActivityRow
import io.mywallet.app_air.uicomponents.extensions.GradientDrawables
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.image.WActivityImageView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.walletbasecontext.theme.ThemeManager
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.models.MTokenBalance
import io.mywallet.app_air.walletcore.moshi.ApiTransactionStatus
import io.mywallet.app_air.walletcore.moshi.ApiTransactionType
import io.mywallet.app_air.walletcore.moshi.IApiToken
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.moshi.PerpsWithdrawalStop
import io.mywallet.app_air.walletcore.stores.OperationsStore

@Deprecated("use WCustomImageView")
@SuppressLint("ViewConstructor")
class IconView(context: Context, val viewSize: Int = 48.dp, val chainSize: Int = 16.dp) :
    WView(context) {

    private val activityImageView: WActivityImageView by lazy {
        WActivityImageView(context, viewSize).apply {
            chainSize = this@IconView.chainSize
        }
    }

    private val gradientDrawableCache = mutableMapOf<String, GradientDrawable>()
    private val transactionGradientCache = mutableMapOf<ApiTransactionType?, GradientDrawable>()
    private val swapGradientCache = mutableMapOf<MApiTransaction.UIStatus, GradientDrawable>()
    private var failedTransactionDrawable: GradientDrawable? = null

    init {
        isFocusable = false
        isClickable = false

        addView(activityImageView, LayoutParams(MATCH_PARENT, MATCH_PARENT))

        setConstraints {
            toTop(activityImageView)
            toStart(activityImageView)
            toBottom(activityImageView)
        }

        updateTheme()
    }

    override fun setClipChildren(clipChildren: Boolean) {
        super.setClipChildren(clipChildren)
        activityImageView.clipChildren = clipChildren
    }

    fun updateTheme() {
        activityImageView.updateTheme()
        clearCache()
    }

    fun config(activity: MApiTransaction) {
        when (activity) {
            is MApiTransaction.Transaction -> config(activity)
            is MApiTransaction.Swap -> config(activity)
            is MApiTransaction.Perps -> config(activity, trade = null)
        }
    }

    /** [operationStatus], of the long operation the transfer started, takes the place of the transfer's own */
    fun config(
        transaction: MApiTransaction.Transaction,
        hideMainIcon: Boolean = false,
        operationStatus: OperationsStore.ActivityStatus? = null
    ) {
        val iconRes = ActivityIcons.getIcon(transaction)
        val subImageAnimation = when {
            // As a swap in progress shows it
            operationStatus == OperationsStore.ActivityStatus.IN_PROGRESS ->
                if (ThemeManager.isDark) R.raw.clock_dark_gray else R.raw.clock_light_gray

            operationStatus != null || !transaction.isPendingForUser() -> 0

            !transaction.isIncoming ->
                if (ThemeManager.isDark) R.raw.clock_dark_blue else R.raw.clock_light_blue

            transaction.isTrustedPending() || transaction.isStaking ->
                if (ThemeManager.isDark) R.raw.clock_dark_gray else R.raw.clock_light_gray

            else ->
                if (ThemeManager.isDark) {
                    R.raw.clock_dark_orange
                } else {
                    R.raw.clock_light_orange
                }
        }

        activityImageView.set(
            Content(
                image = if (hideMainIcon) Content.Image.Empty else Content.Image.Res(iconRes),
                placeholder = if (hideMainIcon) {
                    Content.Placeholder.Color(WColor.Transparent)
                } else {
                    Content.Placeholder.Default
                },
                subImageRes = if (
                    operationStatus == OperationsStore.ActivityStatus.FAILED ||
                    (operationStatus == null && transaction.status == ApiTransactionStatus.FAILED)
                ) {
                    if (ThemeManager.isDark) {
                        io.mywallet.app_air.icons.R.drawable.ic_failed_dark
                    } else {
                        io.mywallet.app_air.icons.R.drawable.ic_failed
                    }
                } else {
                    0
                },
                subImageAnimation = subImageAnimation,
                scaleType = ScalingUtils.ScaleType.FIT_X
            )
        )

        activityImageView.imageView.setPadding(viewSize / 4)
        activityImageView.imageView.background =
            if (hideMainIcon) null else getCachedTransactionGradientDrawable(transaction)
    }

    fun config(swap: MApiTransaction.Swap) {
        val subImageAnimation = if (swap.isInProgress) {
            if (ThemeManager.isDark) R.raw.clock_dark_gray else R.raw.clock_light_gray
        } else {
            0
        }

        activityImageView.set(
            Content(
                image = Content.Image.Res(ActivityIcons.swapIcon),
                subImageRes = 0,
                subImageAnimation = subImageAnimation
            )
        )

        activityImageView.imageView.setPadding(viewSize / 4)
        activityImageView.imageView.background = getCachedSwapGradientDrawable(swap)
    }

    /** A perps row: a trade as the Futures history shows it, of which [trade] is the history's own, or a bare transfer */
    fun config(
        perps: MApiTransaction.Perps,
        trade: MApiPerpsFill?,
        withdrawalStop: PerpsWithdrawalStop? = null
    ) {
        val operation = perps.operation
        // A close or a reduce whose withdrawal of its proceeds failed is marked as failed beside its trade
        val isFailed = perps.isFailed || trade?.isFailed == true ||
            withdrawalStop == PerpsWithdrawalStop.FAILED
        val kind = when {
            trade != null -> PerpsActivityRow.kind(trade)

            operation?.isMarginTopUp == true -> PerpsActivityRow.Kind.INCREASE

            operation != null ->
                operation.tradeType?.let { PerpsActivityRow.kind(it) }
                    ?: PerpsActivityRow.Kind.LEVERAGE

            perps.isDeposit -> PerpsActivityRow.Kind.DEPOSIT

            else -> PerpsActivityRow.Kind.WITHDRAWAL
        }
        val subImageAnimation = when {
            !perps.isPendingForUser() -> 0

            operation == null && perps.isDeposit ->
                if (ThemeManager.isDark) R.raw.clock_dark_blue else R.raw.clock_light_blue

            else -> if (ThemeManager.isDark) R.raw.clock_dark_gray else R.raw.clock_light_gray
        }

        activityImageView.set(
            Content(
                image = Content.Image.Res(
                    PerpsActivityRow.icon(kind, trade?.resolvedSide ?: operation?.side)
                ),
                subImageRes = when {
                    !isFailed -> 0
                    ThemeManager.isDark -> io.mywallet.app_air.icons.R.drawable.ic_failed_dark
                    else -> io.mywallet.app_air.icons.R.drawable.ic_failed
                },
                subImageAnimation = subImageAnimation,
                scaleType = ScalingUtils.ScaleType.FIT_X
            )
        )

        activityImageView.imageView.setPadding(viewSize / 4)
        activityImageView.imageView.background = when {
            operation != null -> PerpsActivityRow.iconBackground(kind, isFailed)

            isFailed -> failedTransactionDrawable ?: GradientDrawables.redDrawable.also {
                failedTransactionDrawable = it
            }

            else -> {
                val type = ActivityIcons.getTransferType(perps)
                transactionGradientCache.getOrPut(type) {
                    ActivityIcons.createGradient(type, !perps.isDeposit)
                }
            }
        }
    }

    fun config(
        walletToken: MTokenBalance,
        showChain: Boolean = false,
        showPercentBadge: Boolean = false
    ) {
        activityImageView.imageView.setPadding(0)

        activityImageView.set(
            Content.of(
                walletToken,
                showChain,
                showPercentBadge
            )
        )
    }

    fun config(token: IApiToken?, showChain: Boolean = true) {
        if (token != null) {
            activityImageView.set(
                Content.of(
                    token,
                    showChain
                )
            )
        } else {
            activityImageView.clear()
        }
    }

    fun config(
        @DrawableRes iconDrawableRes: Int?,
        gradientStartColor: String?,
        gradientEndColor: String?
    ) {
        activityImageView.imageView.setPadding((viewSize - 14.dp) / 2)

        iconDrawableRes?.let { res ->
            activityImageView.imageView.setImageDrawable(
                context.getDrawableCompat(res)
            )
        }

        val startColor = gradientStartColor?.toColorInt() ?: 0
        val endColor = gradientEndColor?.toColorInt() ?: 0
        activityImageView.imageView.background =
            getCachedGradientDrawable(intArrayOf(startColor, endColor))
    }

    fun setImageDrawable(drawable: Drawable?, padding: Int = 0) {
        activityImageView.imageView.setPadding(padding)
        activityImageView.imageView.setImageDrawable(drawable)
        activityImageView.imageView.background = null
    }

    private fun getCachedGradientDrawable(colors: IntArray): GradientDrawable {
        val key = colors.contentHashCode().toString()
        return gradientDrawableCache.getOrPut(key) {
            GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, colors).apply {
                shape = GradientDrawable.OVAL
            }
        }
    }

    private fun getCachedTransactionGradientDrawable(
        transaction: MApiTransaction.Transaction
    ): GradientDrawable {
        if (transaction.status == ApiTransactionStatus.FAILED) {
            return failedTransactionDrawable ?: ActivityIcons.createGradient(transaction).also {
                failedTransactionDrawable = it
            }
        }
        val type = ActivityIcons.gradientType(transaction)
        return transactionGradientCache.getOrPut(type) {
            ActivityIcons.createGradient(type, transaction.isIncoming)
        }
    }

    private fun getCachedSwapGradientDrawable(swap: MApiTransaction.Swap): GradientDrawable {
        val uiStatus = swap.cex?.status?.uiStatus ?: swap.status.uiStatus
        return swapGradientCache.getOrPut(uiStatus) {
            ActivityIcons.createGradient(uiStatus)
        }
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        clearCache()
    }

    private fun clearCache() {
        gradientDrawableCache.clear()
        transactionGradientCache.clear()
        swapGradientCache.clear()
        failedTransactionDrawable = null
    }
}
