package io.mywallet.app_air.uistake.confirm

import android.content.Context
import android.text.SpannableStringBuilder
import android.text.style.RelativeSizeSpan
import android.util.AttributeSet
import android.util.TypedValue
import android.view.View
import androidx.appcompat.widget.AppCompatTextView
import io.mywallet.app_air.uicomponents.commonViews.confirmation.ConfirmationAsset
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToast
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToastSpinningAssets
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.helpers.spans.WForegroundColorSpan
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.image.WCustomImageView
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.smartDecimalsCount
import io.mywallet.app_air.walletbasecontext.utils.toString
import io.mywallet.app_air.walletcontext.utils.CoinUtils
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.BigInteger
import java.math.RoundingMode

class ConfirmStakingHeaderView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyle: Int = 0
) : WCell(context, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT)),
    WThemedView,
    SuccessToastSpinningAssets {

    private val sizeSpan = RelativeSizeSpan(28f / 36f)
    private val colorSpan = WForegroundColorSpan()

    private val tokenIconView = WCustomImageView(context).apply {
        layoutParams = LayoutParams(80.dp, 80.dp)
        chainSize = 30.dp
        chainSizeGap = 2f.dp
    }

    // The coin turns three times as it flies into the toast after the action
    override val spinningAssets: List<Pair<View, Int>>
        get() = listOf(tokenIconView to COIN_TURNS)

    private val amountTextView = AppCompatTextView(context).apply {
        id = generateViewId()
        layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, 44.dp)
        textAlignment = TEXT_ALIGNMENT_CENTER
        typeface = WFont.Balance.typeface

        setLineHeight(TypedValue.COMPLEX_UNIT_SP, 44f)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 36f)
    }

    private val messageTextView = AppCompatTextView(context).apply {
        id = generateViewId()
        layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, 24.dp)
        textAlignment = TEXT_ALIGNMENT_CENTER
        typeface = WFont.Regular.typeface

        setTextSize(TypedValue.COMPLEX_UNIT_SP, adaptiveFontSize())
        setLineHeight(TypedValue.COMPLEX_UNIT_SP, 24f)
    }

    override fun setupViews() {
        super.setupViews()
        setPadding(20.dp, paddingTop, 20.dp, 24.dp)

        addView(tokenIconView)
        addView(amountTextView)
        addView(messageTextView)

        setConstraints {
            toCenterX(tokenIconView)
            toTop(tokenIconView, 24f)

            topToBottom(amountTextView, tokenIconView, 20.5f)
            toCenterX(amountTextView)

            topToBottom(messageTextView, amountTextView, 15.5f)
            toCenterX(messageTextView)
            // toBottom(messageTextView, 24f)
        }

        updateTheme()
    }

    fun config(
        token: MToken,
        amountInCrypto: BigInteger,
        showPositiveSignForAmount: Boolean,
        messageString: String
    ) {
        tokenIconView.set(Content.of(displayToken(token), true))

        val amount = formatAmount(
            token,
            amountInCrypto,
            TokenStore.getToken(token.unstakedTokenId)?.symbol ?: "",
            showPositiveSignForAmount
        )
        amountTextView.text = amount.let {
            val ssb = SpannableStringBuilder(it)
            CoinUtils.setSpanToFractionalPart(ssb, sizeSpan)
            CoinUtils.setSpanToFractionalPart(ssb, colorSpan)
            ssb
        }

        messageTextView.text = messageString
    }

    override fun updateTheme() {
        colorSpan.color = WColor.SecondaryText.color
        amountTextView.setTextColor(WColor.PrimaryText.color)
        messageTextView.setTextColor(WColor.PrimaryText.color)
    }

    companion object {
        private const val COIN_TURNS = 3

        /** What the toast after a confirmed stake, unstake or claim says: the amount in the token it shows */
        fun successToast(
            token: MToken,
            amountInCrypto: BigInteger,
            tint: SuccessToast.Tint,
            title: String
        ) = SuccessToast(
            tint,
            title,
            formatAmount(
                token,
                amountInCrypto,
                displayToken(token).symbol,
                showPositiveSign = false
            ),
            listOf(ConfirmationAsset.Token(displayToken(token)))
        )

        // A staking token shows as the token it holds
        private fun displayToken(token: MToken): MToken =
            TokenStore.getToken(token.unstakedTokenId) ?: token

        private fun formatAmount(
            token: MToken,
            amountInCrypto: BigInteger,
            currency: String,
            showPositiveSign: Boolean
        ): String = amountInCrypto.toString(
            decimals = token.decimals,
            currency = currency,
            currencyDecimals = amountInCrypto.smartDecimalsCount(
                token.decimals,
                displayToken(token).amountPrecision
            ),
            showPositiveSign = showPositiveSign,
            rounding = RoundingMode.DOWN
        )
    }
}
