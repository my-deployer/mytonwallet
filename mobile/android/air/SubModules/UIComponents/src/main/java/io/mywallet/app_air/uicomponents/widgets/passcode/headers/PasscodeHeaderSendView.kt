package io.mywallet.app_air.uicomponents.widgets.passcode.headers

import android.annotation.SuppressLint
import android.graphics.Color
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.text.TextUtils
import android.text.style.RelativeSizeSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.commonViews.confirmation.ConfirmationAsset
import io.mywallet.app_air.uicomponents.commonViews.confirmation.ConfirmationAssetIconsView
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToastSpinningAssets
import io.mywallet.app_air.uicomponents.drawable.AccountAvatarDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingDp
import io.mywallet.app_air.uicomponents.extensions.styleDots
import io.mywallet.app_air.uicomponents.helpers.AddressPopupHelpers
import io.mywallet.app_air.uicomponents.helpers.FontManager
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.spans.ExtraHitLinkMovementMethod
import io.mywallet.app_air.uicomponents.helpers.spans.WForegroundColorSpan
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.image.WCustomImageView
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.utils.formatStartEndAddress
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcontext.utils.CoinUtils
import io.mywallet.app_air.walletcontext.utils.VerticalImageSpan
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiTokenWithPrice
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.AddressStore
import java.lang.ref.WeakReference
import kotlin.math.roundToInt

@SuppressLint("ViewConstructor")
class PasscodeHeaderSendView(
    val viewController: WeakReference<WViewController>,
    val availableHeight: Int,
    private val titleSizeSp: Float = TITLE_SIZE_SP
) : LinearLayout(viewController.get()!!.context),
    SuccessToastSpinningAssets {

    private val tokenToSendIconView = WCustomImageView(context)

    // A coin turns three times as it flies into the toast after the action, and an NFT, rounded, once
    private var isIconRound = true

    override val spinningAssets: List<Pair<View, Int>>
        get() {
            (customIconView as? SuccessToastSpinningAssets)?.let { return it.spinningAssets }
            if (tokenToSendIconView.visibility != VISIBLE) return emptyList()
            return listOf(tokenToSendIconView to if (isIconRound) COIN_TURNS else NFT_TURNS)
        }

    override val assetAttachments: Map<Int, View>
        get() = (customIconView as? SuccessToastSpinningAssets)?.assetAttachments.orEmpty()

    override val assetInset: Int
        get() = (customIconView as? SuccessToastSpinningAssets)?.assetInset ?: 0

    override val assetCornerRadii: List<Float>
        get() = (customIconView as? SuccessToastSpinningAssets)?.assetCornerRadii.orEmpty()

    private val tokenToSendTextView = WLabel(context).apply {
        textAlignment = TEXT_ALIGNMENT_CENTER
        typeface = WFont.Balance.typeface
        setTextColor(WColor.PrimaryText)
        includeFontPadding = false
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
    }

    private val sendingTextView = WLabel(context).apply {
        textAlignment = TEXT_ALIGNMENT_CENTER
        gravity = Gravity.CENTER
        typeface = WFont.Regular.typeface
        setTextColor(WColor.PrimaryText)
        setPaddingDp(8, 2, 8, 2)
        includeFontPadding = false
    }

    private var titleTopMarginWithIcon = 0
    private var baseVerticalPadding = 0
    private var baseBottomPadding = 0
    private var customIconView: View? = null

    init {
        orientation = VERTICAL
        gravity = Gravity.CENTER

        addView(tokenToSendIconView)
        addView(tokenToSendTextView)
        addView(sendingTextView)

        adjustLayoutToFit()
    }

    private fun adjustLayoutToFit(
        titleTopMargin: Int = DEFAULT_TITLE_TOP_MARGIN_DP.dp,
        subtitleTopMargin: Int = DEFAULT_SUBTITLE_TOP_MARGIN_DP.dp,
        paddingBottom: Int = DEFAULT_VERTICAL_PADDING_DP.dp
    ) {
        // Original dimensions
        val imageSize = 80.dp
        val imageChainSize = 30.dp
        val imageChainGap = 2f.dp

        val titleLineHeightDp = (titleSizeSp + TITLE_LINE_SPACING_SP).dp.roundToInt()

        val subtitleSizeSp = 16f
        val subtitleLineHeightDp = 24.dp

        val paddingHorizontal = 20.dp
        val paddingVertical = DEFAULT_VERTICAL_PADDING_DP.dp
        val totalVerticalPadding = paddingVertical + paddingBottom - 2.dp

        // Total desired height
        val desiredHeight = imageSize + titleTopMargin + titleLineHeightDp +
            subtitleTopMargin + subtitleLineHeightDp + totalVerticalPadding

        val scale = if (desiredHeight > availableHeight) {
            availableHeight.toFloat() / desiredHeight.toFloat()
        } else {
            1f
        }

        // Scaled values
        val scaledImageSize = (imageSize * scale).toInt()
        val scaledChainSize = (imageChainSize * scale).toInt()
        val scaledChainGap = imageChainGap * scale

        val scaledTitleSizePx = TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_SP,
            titleSizeSp * scale,
            resources.displayMetrics
        )
        val scaledTitleLineHeight = (titleLineHeightDp * scale).toInt()
        val scaledTitleTopMargin = (titleTopMargin * scale).toInt()

        val scaledSubtitleSizePx = TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_SP,
            subtitleSizeSp * scale,
            resources.displayMetrics
        )
        val scaledSubtitleLineHeight = (subtitleLineHeightDp * scale).toInt()
        val scaledSubtitleTopMargin = (subtitleTopMargin * scale).toInt()

        val scaledPaddingVertical = (paddingVertical * scale).toInt()
        baseVerticalPadding = scaledPaddingVertical
        baseBottomPadding = (paddingBottom * scale).toInt()

        setPadding(
            paddingHorizontal,
            scaledPaddingVertical,
            paddingHorizontal,
            baseBottomPadding
        )

        // Icon
        tokenToSendIconView.layoutParams = LayoutParams(scaledImageSize, scaledImageSize).apply {
            gravity = Gravity.CENTER
        }
        tokenToSendIconView.chainSize = scaledChainSize
        tokenToSendIconView.chainSizeGap = scaledChainGap

        // Title
        tokenToSendTextView.setTextSize(TypedValue.COMPLEX_UNIT_PX, scaledTitleSizePx)
        tokenToSendTextView.setLineHeight(
            TypedValue.COMPLEX_UNIT_PX,
            scaledTitleLineHeight.toFloat()
        )
        titleTopMarginWithIcon = scaledTitleTopMargin
        tokenToSendTextView.layoutParams = LayoutParams(
            LayoutParams.MATCH_PARENT,
            LayoutParams.WRAP_CONTENT
        ).apply {
            topMargin = scaledTitleTopMargin
        }

        // Subtitle
        sendingTextView.setTextSize(TypedValue.COMPLEX_UNIT_PX, scaledSubtitleSizePx)
        val subtitleFontHeight = sendingTextView.paint.fontMetrics.run { descent - ascent }
        val subtitleBoxShift = ((scaledSubtitleLineHeight - subtitleFontHeight) / 2f).roundToInt()
        sendingTextView.layoutParams = LayoutParams(
            LayoutParams.WRAP_CONTENT,
            scaledSubtitleLineHeight + 4.dp
        ).apply {
            topMargin = scaledSubtitleTopMargin - subtitleBoxShift
            bottomMargin = subtitleBoxShift
        }
    }

    /** An amount that leaves the wallet, with a minus as on iOS, and where it goes */
    fun configSendingToken(
        token: ApiTokenWithPrice,
        amountString: String,
        network: MBlockchainNetwork,
        resolvedAddress: String?
    ) {
        val amount = amountTitle("-$amountString")

        val address = buildSendToSubtitle(
            LocaleController.getString("Send to"),
            resolvedAddress,
            token.mBlockchain,
            network
        )

        config(Content.of(token, AccountStore.activeAccount?.isMultichain == true), amount, address)
    }

    fun buildSendToSubtitle(
        prefix: String,
        resolvedAddress: String?,
        blockchain: MBlockchain?,
        network: MBlockchainNetwork
    ): CharSequence {
        val knownAddress = resolvedAddress?.let { AddressStore.getAddress(it, blockchain?.name) }
        val a = recipientName(resolvedAddress, blockchain)
        return SpannableStringBuilder(prefix).apply {
            append(" ")
            if (knownAddress != null) {
                append(
                    " ",
                    avatarSpan(knownAddress.name, knownAddress.address),
                    Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
                )
            }
            append(a)
            AddressPopupHelpers.configSpannableAddress(
                viewController = viewController,
                title = null,
                spannedString = this,
                startIndex = length - a.length,
                length = a.length,
                network = network,
                blockchain = blockchain,
                address = resolvedAddress ?: "",
                popupXOffset = 0,
                centerHorizontally = true,
                showTemporaryViewOption = false,
                showExpandIcon = knownAddress == null
            )
            if (knownAddress == null) styleDots()
            setSpan(
                WForegroundColorSpan(WColor.SecondaryText),
                prefix.length,
                length,
                Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
            )
        }
    }

    /**
     * [prefix] and one of the user's wallets after it, with its avatar and name, as a transfer to another of the user's
     * wallets shows its recipient
     */
    fun buildToAccountSubtitle(prefix: String, account: MAccount): CharSequence {
        val address = account.firstAddress.orEmpty()
        val name = account.name.ifBlank { address.formatStartEndAddress() }
        return SpannableStringBuilder(prefix).apply {
            append(" ")
            append(" ", avatarSpan(name, address), Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
            append(name)
            setSpan(
                WForegroundColorSpan(WColor.SecondaryText),
                prefix.length,
                length,
                Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
            )
        }
    }

    private fun avatarSpan(name: String?, address: String): VerticalImageSpan {
        val avatarSize = (sendingTextView.textSize * AVATAR_SIZE_EM).roundToInt()
        val avatar = AccountAvatarDrawable(name, address).apply {
            setBounds(0, 0, avatarSize, avatarSize)
        }
        return VerticalImageSpan(
            avatar,
            startPadding = 2.dp,
            endPadding = 4.dp,
            verticalOffsetEm = FontManager.inlineIconVerticalOffsetEm -
                0.5f.dp / sendingTextView.textSize,
            isRTL = LocaleController.isRTL
        )
    }

    fun config(
        content: Content,
        title: CharSequence,
        subtitle: CharSequence,
        rounding: Content.Rounding? = null
    ) {
        tokenToSendIconView.defaultRounding = rounding ?: Content.Rounding.Round
        isIconRound = rounding == null || rounding == Content.Rounding.Round
        val hasIcon = content.image !is Content.Image.Empty ||
            content.placeholder !is Content.Placeholder.Default
        customIconView?.let { removeView(it) }
        customIconView = null
        tokenToSendIconView.visibility = if (hasIcon) VISIBLE else GONE
        if (hasIcon) tokenToSendIconView.set(content)
        applyTexts(hasIcon, title, subtitle)
    }

    /**
     * The assets an action moves as a dapp's transfer shows them: one alone, a token round and an NFT rounded, or
     * several overlapping
     */
    fun config(assets: List<ConfirmationAsset>, title: CharSequence, subtitle: CharSequence) {
        val asset = assets.singleOrNull()
        when {
            assets.isEmpty() -> config(Content(Content.Image.Empty), title, subtitle)

            asset?.isRound == true -> config(asset.content, title, subtitle)

            asset != null -> config(
                asset.content,
                title,
                subtitle,
                Content.Rounding.Radius(NFT_CORNER_RADIUS_DP.dp.toFloat())
            )

            else -> config(
                ConfirmationAssetIconsView(context, assets),
                title,
                subtitle,
                iconVerticalInset = ConfirmationAssetIconsView.RING_WIDTH_DP.dp,
                iconVerticalOffset = -ASSET_ROW_VERTICAL_OFFSET_DP.dp
            )
        }
    }

    fun config(
        iconView: View,
        title: CharSequence,
        subtitle: CharSequence,
        iconVerticalInset: Int = 0,
        iconVerticalOffset: Int = 0
    ) {
        customIconView?.let { removeView(it) }
        customIconView = iconView
        tokenToSendIconView.visibility = GONE
        adjustLayoutToFit(
            titleTopMargin = CUSTOM_ICON_TITLE_TOP_MARGIN_DP.dp,
            subtitleTopMargin = CUSTOM_ICON_SUBTITLE_TOP_MARGIN_DP.dp,
            paddingBottom = CUSTOM_ICON_BOTTOM_PADDING_DP.dp
        )
        clipChildren = false
        clipToPadding = false
        addView(
            iconView,
            0,
            LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
                topMargin = iconVerticalOffset - iconVerticalInset
                bottomMargin = -iconVerticalOffset - iconVerticalInset
            }
        )
        applyTexts(hasIcon = true, title, subtitle)
    }

    private fun applyTexts(hasIcon: Boolean, title: CharSequence, subtitle: CharSequence) {
        val extraPadding = if (hasIcon) 0 else 20.dp
        setPadding(
            paddingLeft,
            baseVerticalPadding + extraPadding,
            paddingRight,
            baseBottomPadding + extraPadding
        )
        (tokenToSendTextView.layoutParams as? LayoutParams)?.let {
            it.topMargin = if (hasIcon) titleTopMarginWithIcon else 0
            tokenToSendTextView.layoutParams = it
        }
        tokenToSendTextView.text = title
        sendingTextView.text = subtitle
        sendingTextView.movementMethod =
            ExtraHitLinkMovementMethod(sendingTextView.paddingLeft, sendingTextView.paddingTop)
        sendingTextView.highlightColor = Color.TRANSPARENT
    }

    /** Shows [view] in place of the subtitle's text, such as a dapp with its icon */
    fun setSubtitleView(view: View) {
        val index = indexOfChild(sendingTextView).takeIf { it >= 0 } ?: return
        val params = sendingTextView.layoutParams as LayoutParams
        removeView(sendingTextView)
        addView(
            view,
            index,
            LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                topMargin = params.topMargin
                bottomMargin = params.bottomMargin
            }
        )
    }

    fun setSubtitleColor(color: WColor) {
        sendingTextView.setTextColor(color)
    }

    companion object {
        /** The saved name of [address], or its start and end */
        fun recipientName(address: String?, blockchain: MBlockchain?): String = address?.let {
            AddressStore.getAddress(it, blockchain?.name)?.name
                ?: it.formatStartEndAddress()
        }
            ?: ""

        /**
         * A large title with [emphasized] set off in it and the rest smaller in gray, as the count in "5 NFTs" or an
         * NFT's name before its number
         */
        fun emphasizedTitle(title: String, emphasized: String): CharSequence {
            val start = title.indexOf(emphasized)
            if (start < 0) return title
            val end = start + emphasized.length
            return SpannableStringBuilder(title).apply {
                listOf(0 until start, end until title.length).filterNot {
                    it.isEmpty()
                }.forEach { range ->
                    setSpan(
                        RelativeSizeSpan(SECONDARY_TITLE_SIZE_SP / TEXT_TITLE_SIZE_SP),
                        range.first,
                        range.last + 1,
                        Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
                    )
                    setSpan(
                        WForegroundColorSpan(WColor.SecondaryText),
                        range.first,
                        range.last + 1,
                        Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
                    )
                }
            }
        }

        /** An amount as a large title, its fraction and symbol smaller in gray */
        fun amountTitle(amount: String): CharSequence = SpannableStringBuilder(amount).apply {
            CoinUtils.setSpanToFractionalPart(this, WForegroundColorSpan(WColor.SecondaryText))
            CoinUtils.setSpanToFractionalPart(this, RelativeSizeSpan(28f / 36f))
        }

        /** An NFT's name as a large title, its number after "#" in gray */
        fun nftNameTitle(name: String): CharSequence {
            val suffix = NFT_NUMBER_SUFFIX.find(name) ?: return name
            return emphasizedTitle(name, name.substring(0, suffix.range.first))
        }

        /** "5 NFTs", the number large and the rest in gray */
        fun nftCountTitle(count: Int): CharSequence = emphasizedTitle(
            LocaleController.getPlural(count, "%amount% NFTs", placeholder = "%amount%"),
            count.toString()
        )

        private val NFT_NUMBER_SUFFIX = Regex("""\s+#[0-9]+$""")
        private const val SECONDARY_TITLE_SIZE_SP = 22f
        private const val NFT_CORNER_RADIUS_DP = 16
        private const val COIN_TURNS = 3
        private const val NFT_TURNS = 1
        private const val ASSET_ROW_VERTICAL_OFFSET_DP = 4
        private const val AVATAR_SIZE_EM = 18f / 16f
        private const val DEFAULT_TITLE_TOP_MARGIN_DP = 28
        private const val CUSTOM_ICON_TITLE_TOP_MARGIN_DP = 28
        private const val DEFAULT_SUBTITLE_TOP_MARGIN_DP = 10
        private const val CUSTOM_ICON_SUBTITLE_TOP_MARGIN_DP = 15
        private const val DEFAULT_VERTICAL_PADDING_DP = 24
        private const val CUSTOM_ICON_BOTTOM_PADDING_DP = 27
        private const val TITLE_LINE_SPACING_SP = 8f
        const val TITLE_SIZE_SP = 36f
        const val TEXT_TITLE_SIZE_SP = 28f
    }
}
