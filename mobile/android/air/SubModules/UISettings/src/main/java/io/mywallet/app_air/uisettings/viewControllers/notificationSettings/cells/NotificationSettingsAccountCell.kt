package io.mywallet.app_air.uisettings.viewControllers.notificationSettings.cells

import android.content.Context
import android.text.SpannableStringBuilder
import android.text.TextUtils
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import androidx.appcompat.widget.AppCompatImageView
import androidx.constraintlayout.widget.ConstraintSet
import androidx.core.view.isGone
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uicomponents.commonViews.AccountIconView
import io.mywallet.app_air.uicomponents.commonViews.CardThumbnailView
import io.mywallet.app_air.uicomponents.commonViews.WalletTypeView
import io.mywallet.app_air.uicomponents.drawable.CheckboxDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.styleDots
import io.mywallet.app_air.uicomponents.extensions.unspecified
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.setAlpha
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.formatStartEndAddress
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import io.mywallet.app_air.walletcore.models.MAccount

class NotificationSettingsAccountCell(context: Context, viewId: Int? = null) :
    WCell(context, LayoutParams(MATCH_PARENT, WRAP_CONTENT)),
    WThemedView {

    private var account: MAccount? = null
    private var isChecked: Boolean = false
    private var isLast: Boolean = false
    private var isFirst = false
    private var isPicker = false
    private val avatar = AccountIconView(context, AccountIconView.Usage.ViewItem())
    private val arrow = AppCompatImageView(context).apply {
        id = generateViewId()
        scaleX = if (LocaleController.isRTL) -1f else 1f
    }

    var onTap: ((item: MAccount, isChecked: Boolean) -> Unit)? = null

    private val checkboxDrawable = CheckboxDrawable {
        invalidate()
    }

    private val imageView = AppCompatImageView(context).apply {
        id = generateViewId()
        setImageDrawable(checkboxDrawable)
    }

    private val titleLabel: WLabel by lazy {
        WLabel(context).apply {
            setStyle(adaptiveFontSize(), WFont.Medium)
            setSingleLine()
            ellipsize = TextUtils.TruncateAt.END
            useCustomEmoji = true
        }
    }

    private val subtitleLabel: WLabel by lazy {
        val lbl = WLabel(context)
        lbl.setStyle(14f)
        lbl
    }

    // The wallet's My Wallet Card, as in the wallet list in Settings; hidden for a wallet without one
    private val cardThumbnail: CardThumbnailView by lazy {
        CardThumbnailView(context)
    }

    private val badgeLabel: WalletTypeView by lazy {
        WalletTypeView(context)
    }

    init {
        viewId?.let { id = it }
        layoutParams.apply {
            height = 60.dp
        }
        addView(avatar, LayoutParams(40.dp, 40.dp))
        addView(arrow, LayoutParams(20.dp, 20.dp))
        addView(imageView, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        addView(
            titleLabel,
            LayoutParams(WRAP_CONTENT, WRAP_CONTENT)
        )
        addView(cardThumbnail, LayoutParams(22.dp, 14.dp))
        addView(
            badgeLabel,
            LayoutParams(WRAP_CONTENT, WRAP_CONTENT)
        )
        addView(subtitleLabel)
        setConstraints {
            toStart(avatar, 14f)
            toCenterY(avatar)
            toEnd(arrow, 16f)
            toCenterY(arrow)
            toStart(imageView, 25f)
            toCenterY(imageView)

            // Title
            toTop(titleLabel, 4f)
            toStart(titleLabel, 68f)
            setHorizontalBias(titleLabel.id, 0f)
            constrainedWidth(titleLabel.id, true)

            // Card-Thumbnail
            centerYToCenterY(cardThumbnail, titleLabel)
            startToEnd(cardThumbnail, titleLabel, 6f)

            // Badge
            centerYToCenterY(badgeLabel, titleLabel)
            startToEnd(badgeLabel, cardThumbnail, 4f)
            toEnd(badgeLabel, 20f)
            setHorizontalBias(badgeLabel.id, 0f)

            // Subtitle
            topToBottom(subtitleLabel, titleLabel)
            startToStart(subtitleLabel, titleLabel)
            toEnd(subtitleLabel, 20f)
            setHorizontalBias(subtitleLabel.id, 0f)
            constrainedWidth(subtitleLabel.id, true)

            createVerticalChain(
                ConstraintSet.PARENT_ID,
                ConstraintSet.TOP,
                ConstraintSet.PARENT_ID,
                ConstraintSet.BOTTOM,
                intArrayOf(titleLabel.id, subtitleLabel.id),
                null,
                ConstraintSet.CHAIN_PACKED
            )
        }

        setOnClickListener {
            if (isPicker) {
                isChecked = !isChecked
                checkboxDrawable.setChecked(isChecked, animated = true)
            }
            account?.let {
                onTap?.invoke(it, isChecked)
            }
        }

        updateTheme()
    }

    fun configure(
        account: MAccount,
        isChecked: Boolean,
        isLocked: Boolean,
        isFirst: Boolean,
        isLast: Boolean,
        isPicker: Boolean,
        animated: Boolean
    ) {
        val alpha = if (isLocked) 0.4f else 1f
        imageView.setAlpha(alpha, animated)
        titleLabel.setAlpha(alpha, animated)
        subtitleLabel.setAlpha(alpha, animated)
        badgeLabel.setAlpha(alpha, animated)
        cardThumbnail.setAlpha(alpha, animated)
        isEnabled = !isLocked

        this.account = account
        this.isChecked = isChecked
        this.isFirst = isFirst
        this.isLast = isLast
        this.isPicker = isPicker
        imageView.isGone = !isPicker
        avatar.isGone = isPicker
        arrow.isGone = isPicker || isLast
        if (!isPicker) avatar.config(account)
        isSelected = isPicker && isChecked
        isClickable = isEnabled && (isPicker || !isLast)

        checkboxDrawable.setChecked(isChecked, animated = animated)
        titleLabel.text = account.name
        cardThumbnail.configure(account)
        badgeLabel.configure(account)
        val address = account.chainDisplaySnapshot().orderedChains.firstOrNull()?.value?.address
        subtitleLabel.text =
            SpannableStringBuilder(address?.formatStartEndAddress().orEmpty()).apply {
                styleDots()
            }
        subtitleLabel.isGone = subtitleLabel.text.isNullOrEmpty()

        setConstraints {
            val badgeWidth =
                if (badgeLabel.isGone) {
                    0
                } else {
                    badgeLabel.measure(0.unspecified, 0.unspecified)
                    badgeLabel.measuredWidth
                }
            val cardWidth = if (cardThumbnail.isGone) 0 else 28.dp
            val end = if (arrow.isGone) 20 else 44
            toEnd(subtitleLabel, end.toFloat())
            toEndPx(titleLabel, end.dp + cardWidth + badgeWidth)
        }

        updateTheme()
    }

    override fun updateTheme() {
        setBackgroundColor(
            WColor.Background.color,
            if (isFirst) ViewConstants.BLOCK_RADIUS.dp else 0f,
            if (isLast) ViewConstants.BLOCK_RADIUS.dp else 0f
        )
        if (isClickable) addRippleEffect(WColor.SecondaryBackground.color)
        avatar.updateTheme()
        arrow.setImageDrawable(
            context.getDrawableCompat(R.drawable.ic_menu_arrow_right)?.apply {
                setTint(WColor.PrimaryLightText.color)
            }
        )
        titleLabel.setTextColor(WColor.PrimaryText.color)
        subtitleLabel.setTextColor(WColor.SecondaryText.color)
        badgeLabel.setColor(
            WColor.SecondaryText.color.colorWithAlpha(41),
            WColor.SecondaryText.color
        )
        // WalletTypeView also handles taps for temporary wallets. Here the whole row is one target.
        badgeLabel.isClickable = false
        checkboxDrawable.checkedColor = WColor.Tint.color
        checkboxDrawable.uncheckedColor = WColor.SecondaryText.color
    }
}
