package io.mywallet.app_air.uibrowser.viewControllers.explore.cells

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import io.mywallet.app_air.uibrowser.viewControllers.explore.ExploreFeaturedItem
import io.mywallet.app_air.uicomponents.R as UIComponentsR
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.glass.GlassFlavor
import io.mywallet.app_air.uicomponents.glass.GlassProviders
import io.mywallet.app_air.uicomponents.glass.WGlassView
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.image.WCustomImageView
import io.mywallet.app_air.uicomponents.widgets.WFadedEdgeView
import io.mywallet.app_air.uicomponents.widgets.WFrameLayout
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uicomponents.widgets.stories.StoriesPresentationSource
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.requireDrawableCompat
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import io.mywallet.app_air.walletcore.APP_ICON_URL
import io.mywallet.app_air.walletcore.models.MExploreSite

@SuppressLint("ViewConstructor")
class ExploreTrendingItemCell(
    context: Context,
    cellWidth: Int,
    item: ExploreFeaturedItem,
    private val onSiteTap: (site: MExploreSite) -> Unit,
    private val onCardTap: (source: StoriesPresentationSource) -> Unit
) : WView(
    context,
    LayoutParams(
        if (item.isWide) cellWidth * 2 else cellWidth,
        if (item.isWide) cellWidth + 15.dp else cellWidth + 7.dp
    )
),
    WThemedView {

    private companion object {
        const val RADIUS = 22f

        /** Of a card's shade under the text, in the blue of its picture */
        const val SHADE_COLOR = 0xFF0F35D6.toInt()
    }

    private val site = (item as? ExploreFeaturedItem.Site)?.site

    private val imageView = WCustomImageView(context).apply {
        defaultRounding = Content.Rounding.Radius(0f)
        set(
            when (item) {
                is ExploreFeaturedItem.Card -> Content(Content.Image.Res(item.card.picture))

                is ExploreFeaturedItem.Site -> Content.ofUrl(
                    item.site.extendedIcon.ifBlank { item.site.iconUrl ?: "" }
                )
            }
        )
    }

    private val imageViewContainer = WFrameLayout(context).apply {
        setBackgroundColor(Color.TRANSPARENT, RADIUS.dp, true)
        addView(imageView, LayoutParams(MATCH_PARENT, MATCH_PARENT))
    }

    private val thumbImageView = WCustomImageView(context).apply {
        defaultRounding = Content.Rounding.Radius(12f.dp)
        when (item) {
            is ExploreFeaturedItem.Card -> APP_ICON_URL
            is ExploreFeaturedItem.Site -> item.site.iconUrl
        }?.let {
            set(Content.ofIcon(it))
        }
    }

    private val titleLabel = WLabel(context).apply {
        setStyle(15f, WFont.Medium)
        text = when (item) {
            is ExploreFeaturedItem.Card -> item.card.title
            is ExploreFeaturedItem.Site -> item.site.name
        }
        setSingleLine()
        ellipsize = TextUtils.TruncateAt.MARQUEE
        isHorizontalFadingEdgeEnabled = true
        isSelected = true
    }

    private val verifiedDrawable = titleLabel.context.requireDrawableCompat(
        io.mywallet.app_air.icons.R.drawable.ic_verified
    ).apply {
        setBounds(0, 1.dp, 13.dp, 14.dp)
    }

    private val subtitleLabel = WLabel(context).apply {
        setStyle(13f, WFont.Medium)
        text = when (item) {
            is ExploreFeaturedItem.Card -> item.card.description
            is ExploreFeaturedItem.Site -> item.site.description
        }
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
    }

    private val textsContainerView = WView(context).apply {
        addView(titleLabel, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        addView(subtitleLabel, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        setConstraints {
            toTop(titleLabel)
            toStart(titleLabel)
            topToBottom(subtitleLabel, titleLabel)
            toBottom(subtitleLabel, 1f)
            toStart(subtitleLabel)
        }
    }

    private val bottomBlurView = WGlassView(context).apply {
        flavor = GlassFlavor.FROSTED
        fadeSide = WGlassView.FadeSide.TOP
        transparentBackstop = true
        setProvider(GlassProviders.plain(WColor.Transparent, 130 / 255f))
        setupWith(imageViewContainer)
    }

    private val bottomBlurContainerView = WFadedEdgeView(context).apply {
        id = generateViewId()
        addView(bottomBlurView, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        // The pictures of the sites come with the shade under the text drawn in
        if (item is ExploreFeaturedItem.Card) {
            foreground = GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(SHADE_COLOR.colorWithAlpha(0), SHADE_COLOR.colorWithAlpha(230))
            )
        }
    }

    private val bottomView = WView(context).apply {
        setBackgroundColor(Color.TRANSPARENT, 0f, RADIUS.dp, true)
        addView(bottomBlurContainerView, ViewGroup.LayoutParams(0, 0))
        if (item.isWide) {
            addView(thumbImageView, ViewGroup.LayoutParams(48.dp, 48.dp))
        }
        addView(textsContainerView, ViewGroup.LayoutParams(0, WRAP_CONTENT))

        setConstraints {
            allEdges(bottomBlurContainerView)
            toStart(thumbImageView, 16f)
            toCenterY(thumbImageView)
            toCenterY(textsContainerView)
            toCenterX(textsContainerView)
            toStart(textsContainerView, if (item.isWide) 75f else 12f)
            toEnd(textsContainerView, 12f)
        }
    }

    private val hasBadge = site?.badgeText?.isNotBlank() == true

    private val badgeLabel: WLabel by lazy {
        WLabel(context).apply {
            setStyle(10f, WFont.Medium)
            setPadding(4.dp, 2.dp, 4.dp, 2.dp)
            text = site?.badgeText
        }
    }

    private val contentView = WView(context).apply {
        addView(imageViewContainer, ViewGroup.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        addView(bottomView, ViewGroup.LayoutParams(MATCH_PARENT, 80.dp))

        setConstraints {
            toCenterX(bottomView)
            toBottom(bottomView)
        }
    }

    override fun setupViews() {
        super.setupViews()

        id = UIComponentsR.id.explore_trending_item
        setPaddingRelative(10.dp, 0.dp, 0.dp, 16.dp)
        addView(contentView, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        if (site?.withBorder == true) {
            contentView.setPadding(1.dp, 1.dp, 1.dp, 1.dp)
        }
        if (hasBadge) {
            addView(badgeLabel, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        }
        setConstraints {
            toTop(contentView, 4f)
            toBottom(contentView)
            toStart(contentView)
            toEnd(contentView, 6f)
            if (hasBadge) {
                toEnd(badgeLabel, 27f)
                toTop(badgeLabel, 0f)
            }
        }

        contentView.setOnClickListener {
            if (site != null) onSiteTap(site) else onCardTap(makeStoriesSource())
        }

        updateTheme()
    }

    private fun makeStoriesSource() = StoriesPresentationSource(
        contentView,
        cornerRadius = RADIUS.dp,
        isValid = { contentView.isAttachedToWindow }
    )

    override val isTinted = true
    override fun updateTheme() {
        titleLabel.setTextColor(Color.WHITE)
        if (site?.isVerified == true) {
            verifiedDrawable.setTint(WColor.Tint.color)
            titleLabel.apply {
                setCompoundDrawables(
                    null,
                    null,
                    verifiedDrawable,
                    null
                )
                compoundDrawablePadding = 4.dp
            }
        }
        subtitleLabel.setTextColor(Color.WHITE.colorWithAlpha(153))
        if (site?.withBorder == true) {
            val border = GradientDrawable()
            border.setColor(WColor.Tint.color)
            border.setStroke(2, WColor.Tint.color)
            border.cornerRadius = RADIUS.dp
            contentView.background = border
        }
        if (hasBadge) {
            badgeLabel.setBackgroundColor(WColor.Tint.color, 6f.dp, true)
            badgeLabel.setTextColor(WColor.TextOnTint.color)
        }
    }
}
