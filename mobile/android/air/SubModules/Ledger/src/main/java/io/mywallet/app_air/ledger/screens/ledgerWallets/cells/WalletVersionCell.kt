@file:Suppress("ktlint:standard:filename")

package io.mywallet.app_air.ledger.screens.ledgerWallets.cells

import android.content.Context
import android.text.SpannableStringBuilder
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import androidx.appcompat.widget.AppCompatImageView
import androidx.core.view.isGone
import androidx.dynamicanimation.animation.FloatValueHolder
import androidx.dynamicanimation.animation.SpringAnimation
import androidx.dynamicanimation.animation.SpringForce
import io.mywallet.app_air.ledger.screens.ledgerWallets.LedgerWalletsVC
import io.mywallet.app_air.uicomponents.R as UIComponentsR
import io.mywallet.app_air.uicomponents.drawable.CheckboxDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.styleDots
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.formatStartEndAddress
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.balanceDecimalsCount
import io.mywallet.app_air.walletcore.stores.TokenStore
import kotlin.math.roundToInt

class LedgerWalletCell(context: Context) :
    WCell(context),
    WThemedView {

    private var item: LedgerWalletsVC.Item? = null
    var onTap: ((item: LedgerWalletsVC.Item) -> Unit)? = null

    private val checkboxDrawable = CheckboxDrawable {
        invalidate()
    }

    private val imageView = AppCompatImageView(context).apply {
        id = generateViewId()
        setImageDrawable(checkboxDrawable)
    }

    private val topLeftLabel: WLabel by lazy {
        val lbl = WLabel(context)
        lbl.setStyle(adaptiveFontSize(), WFont.Medium)
        lbl
    }

    /** The address type of a chain with several, such as Bitcoin */
    private val addressTypeLabel: WLabel by lazy {
        val lbl = WLabel(context)
        lbl.setStyle(10f, WFont.Medium)
        lbl.setPadding(3.dp, 0, 3.dp, 0)
        lbl.gravity = Gravity.CENTER_VERTICAL
        lbl
    }

    private val titleView: LinearLayout by lazy {
        LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(topLeftLabel)
            addView(
                addressTypeLabel,
                LinearLayout.LayoutParams(WRAP_CONTENT, 14.dp).apply { marginStart = 4.dp }
            )
        }
    }

    private val contentView = LinearLayout(context).apply {
        id = generateViewId()
        orientation = LinearLayout.VERTICAL
        addView(titleView)
    }

    private val rightLabel: WLabel by lazy {
        val lbl = WLabel(context)
        lbl.setStyle(adaptiveFontSize(), WFont.Medium)
        lbl
    }

    init {
        // Before the constraints, which anchor to the cell's id as it is then
        id = UIComponentsR.id.ledger_wallets_row
        layoutParams.apply {
            height = 60.dp
        }
        addView(imageView, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        addView(contentView)
        addView(rightLabel)
        setConstraints {
            toStart(imageView, 25f)
            toCenterY(imageView)
            toCenterY(contentView, 14f)
            toStart(contentView, 72f)
            toCenterY(rightLabel)
            toEnd(rightLabel, 20f)
        }

        setOnClickListener {
            item?.let {
                onTap?.invoke(it)
                checkboxDrawable.setChecked(it.isSelected, animated = true)
            }
        }

        updateTheme()
    }

    override fun updateTheme() {
        setBackgroundColor(
            WColor.Background.color,
            0f,
            0f
        )
        addRippleEffect(WColor.SecondaryBackground.color)
        topLeftLabel.setTextColor(WColor.PrimaryText.color)
        addressTypeLabel.setTextColor(WColor.SecondaryText.color)
        addressTypeLabel.setBackgroundColor(WColor.SecondaryBackground.color, 4f.dp)
        rightLabel.setTextColor(WColor.SecondaryText.color)
        checkboxDrawable.checkedColor = WColor.Tint.color
        checkboxDrawable.uncheckedColor = WColor.SecondaryText.color
    }

    private var heightSpringAnimation: SpringAnimation? = null
    private var pendingInsertRunnable: Runnable? = null

    fun configure(item: LedgerWalletsVC.Item, isAdded: Boolean = false, animationDelay: Long = 0L) {
        pendingInsertRunnable?.let(::removeCallbacks)
        pendingInsertRunnable = null

        this.item = item

        checkboxDrawable.setChecked(item.isSelected, animated = false)
        topLeftLabel.text =
            SpannableStringBuilder(item.wallet.wallet.address.formatStartEndAddress()).apply {
                styleDots()
            }
        // Shown the same way as the derivation badges of the subwallets
        addressTypeLabel.text = item.wallet.wallet.derivation?.label
            ?.takeIf { it.isNotEmpty() }
            ?.let { it.take(1).uppercase() + it.drop(1) }
        addressTypeLabel.isGone = addressTypeLabel.text.isNullOrEmpty()
        val nativeToken = TokenStore.getToken(item.chain.nativeTokenId)
        nativeToken?.price?.let { price ->
            rightLabel.setAmount(
                amount = item.wallet.balance,
                decimals = nativeToken.decimals,
                currency = nativeToken.symbol,
                currencyDecimals = item.wallet.balance.balanceDecimalsCount(nativeToken),
                smartDecimals = false
            )
        }

        updateTheme()

        if (isAdded && WGlobalStorage.getAreAnimationsActive()) {
            heightSpringAnimation?.cancel()
            heightSpringAnimation = null
            layoutParams.height = 0
            setContentAlpha(0f)
            requestLayout()
            pendingInsertRunnable = Runnable {
                pendingInsertRunnable = null
                startInsertAnimation()
            }.also { postDelayed(it, animationDelay) }
        } else {
            heightSpringAnimation?.cancel()
            heightSpringAnimation = null
            layoutParams.height = 60.dp
            setContentAlpha(1f)
        }
    }

    private fun setContentAlpha(alpha: Float) {
        imageView.alpha = alpha
        topLeftLabel.alpha = alpha
        addressTypeLabel.alpha = alpha
        rightLabel.alpha = alpha
    }

    private fun startInsertAnimation() {
        val targetHeight = 60.dp.toFloat()
        layoutParams.height = 0
        requestLayout()
        heightSpringAnimation = SpringAnimation(FloatValueHolder()).apply {
            setStartValue(0f)
            spring = SpringForce(targetHeight).apply {
                stiffness = 500f
                dampingRatio = SpringForce.DAMPING_RATIO_NO_BOUNCY
            }
            addUpdateListener { _, value, _ ->
                layoutParams.height = value.roundToInt()
                requestLayout()
                val fraction =
                    ((value - 0.8f * targetHeight) / (0.2f * targetHeight)).coerceIn(0f, 1f)
                setContentAlpha(fraction)
            }
            addEndListener { _, _, _, _ ->
                layoutParams.height = 60.dp
                setContentAlpha(1f)
                heightSpringAnimation = null
            }
            start()
        }
    }
}
