package io.mywallet.app_air.uiassets.viewControllers.nft

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.os.Handler
import android.os.Looper
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.util.TypedValue.COMPLEX_UNIT_SP
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.animation.AccelerateDecelerateInterpolator
import android.view.animation.AccelerateInterpolator
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import androidx.appcompat.widget.AppCompatImageButton
import androidx.constraintlayout.widget.ConstraintLayout.LayoutParams
import androidx.core.animation.doOnEnd
import androidx.core.graphics.ColorUtils
import androidx.core.text.buildSpannedString
import androidx.core.text.inSpans
import androidx.core.view.children
import androidx.core.view.isGone
import androidx.core.view.isVisible
import androidx.core.view.setPadding
import androidx.core.view.updateLayoutParams
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uiassets.helpers.DomainExpirationHelpers
import io.mywallet.app_air.uiassets.viewControllers.CollectionsMenuHelpers
import io.mywallet.app_air.uiassets.viewControllers.nft.views.NftAttributesView
import io.mywallet.app_air.uiassets.viewControllers.nft.views.NftHeaderView
import io.mywallet.app_air.uicomponents.AnimationConstants
import io.mywallet.app_air.uicomponents.base.WNavigationBar
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.commonViews.ReversedCornerView
import io.mywallet.app_air.uicomponents.commonViews.cells.HeaderCell
import io.mywallet.app_air.uicomponents.drawable.RotatableDrawable
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable
import io.mywallet.app_air.uicomponents.extensions.animateTintColor
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.exactly
import io.mywallet.app_air.uicomponents.extensions.resize
import io.mywallet.app_air.uicomponents.extensions.setSizeBounds
import io.mywallet.app_air.uicomponents.extensions.unspecified
import io.mywallet.app_air.uicomponents.helpers.AddressPopupHelpers.Companion.presentMenu
import io.mywallet.app_air.uicomponents.helpers.ClipboardHelpers
import io.mywallet.app_air.uicomponents.helpers.DirectionalTouchHandler
import io.mywallet.app_air.uicomponents.helpers.FontManager
import io.mywallet.app_air.uicomponents.helpers.HapticType
import io.mywallet.app_air.uicomponents.helpers.Haptics
import io.mywallet.app_air.uicomponents.helpers.NftActionHelpers
import io.mywallet.app_air.uicomponents.helpers.ToastHelper
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.helpers.palette.ImagePaletteHelpers
import io.mywallet.app_air.uicomponents.helpers.spans.WTypefaceSpan
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.viewControllers.preview.PreviewVC
import io.mywallet.app_air.uicomponents.widgets.WFrameLayout
import io.mywallet.app_air.uicomponents.widgets.WImageButton
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.addRippleEffect
import io.mywallet.app_air.uicomponents.widgets.menu.WMenuPopup
import io.mywallet.app_air.uicomponents.widgets.menu.WMenuPopup.BackgroundStyle
import io.mywallet.app_air.uicomponents.widgets.scaleIn
import io.mywallet.app_air.uicomponents.widgets.scaleOut
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uicomponents.widgets.setOnMenuClickListener
import io.mywallet.app_air.uisend.sendNft.SendNftVC
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.NftAccentColors
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.WORD_JOIN
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat
import io.mywallet.app_air.walletbasecontext.utils.replaceSpacesWithNbsp
import io.mywallet.app_air.walletbasecontext.utils.requireDrawableCompat
import io.mywallet.app_air.walletcontext.WalletContextManager
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.utils.AnimUtils.Companion.lerp
import io.mywallet.app_air.walletcontext.utils.VerticalImageSpan
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.moshi.ApiNftMetadata
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.NftStore
import java.lang.ref.WeakReference
import kotlin.math.max

class NftVC(
    context: Context,
    val showingAccountId: String,
    var nft: ApiNft,
    val collectionNFTs: List<ApiNft>,
    private val shouldShowOwner: Boolean = false
) : WViewController(context),
    NftHeaderView.Delegate,
    WalletCore.EventObserver {
    @Suppress("PropertyName")
    override val TAG = "Nft"

    override val displayedAccount =
        DisplayedAccount(showingAccountId, AccountStore.isPushedTemporary)

    override val topBarConfiguration: ReversedCornerView.Config
        get() = super.topBarConfiguration.copy(
            blurRootView = recyclerView
        )
    override val shouldDisplayBottomBar = true
    override val isSwipeBackAllowed: Boolean
        get() {
            return collectionNFTs.size == 1 ||
                headerView.isInCompactState ||
                headerView.isInExpandedState
        }
    override val isEdgeSwipeBackAllowed = true

    companion object {
        const val COLLAPSED_ATTRIBUTES_COUNT = 5
        const val WEAR_ITEM_SIZE = 56
        const val SECONDARY_ITEM_SIZE = 36
        const val SECONDARY_ITEM_SCALE = SECONDARY_ITEM_SIZE / WEAR_ITEM_SIZE.toFloat()
        const val NO_WEAR_TRANSLATION_X = SECONDARY_ITEM_SIZE + 12f
        const val NO_WEAR_SHARE_TRANSLATION_X = (WEAR_ITEM_SIZE + SECONDARY_ITEM_SIZE) / 2f + 12f
    }

    private var nftPalette: NftPalette? = null
    private val effectiveScreenBackgroundColor: Int
        get() = nftPalette?.baseColor ?: WColor.SecondaryBackground.color
    private val effectiveSectionColor: Int
        get() = nftPalette?.subtleBackgroundColor ?: WColor.Background.color
    private val effectiveSectionTitleColor: Int
        get() = nftPalette?.secondaryContentColor ?: WColor.Tint.color
    private val effectiveContentColor: Int
        get() = nftPalette?.contentColor ?: WColor.PrimaryText.color
    private val effectiveSecondaryColor: Int
        get() = nftPalette?.secondaryContentColor ?: WColor.SecondaryText.color
    private val effectiveTintColor: Int
        get() = nftPalette?.contentColor ?: WColor.Tint.color
    private val effectiveCollapsedNavTintColor: Int
        get() = nftPalette?.contentColor ?: WColor.PrimaryLightText.color
    private val effectiveActionIconColor: Int
        get() = nftPalette?.secondaryContentColor ?: WColor.PrimaryLightText.color
    private val effectiveActionBackgroundColor: Int
        get() = nftPalette?.subtleBackgroundColor ?: WColor.Background.color
    private val effectiveActionRippleColor: Int
        get() = nftPalette?.rippleColor ?: WColor.BackgroundRipple.color

    private val containerWidth: Int
        get() = (view.parent as? View)?.width?.takeIf { it > 0 } ?: window?.windowView?.width ?: 0

    private val headerView: NftHeaderView by lazy {
        object : NftHeaderView(
            context,
            nft,
            collectionNFTs,
            navigationController?.getSystemBars()?.top ?: 0,
            containerWidth,
            WeakReference(this@NftVC)
        ) {
            override fun dispatchTouchEvent(ev: MotionEvent): Boolean =
                touchHandler.dispatchTouch(headerView, ev) ?: super.dispatchTouchEvent(ev)
        }
    }

    private val moreButton: WImageButton by lazy {
        val btn = WImageButton(context)
        btn.setPadding(8.dp)
        btn.setOnMenuClickListener {
            presentMoreMenu()
        }
        val moreDrawable = context.getDrawableCompat(
            io.mywallet.app_air.icons.R.drawable.ic_more
        )
        btn.setImageDrawable(moreDrawable)
        btn.updateColors(WColor.PrimaryLightText, WColor.BackgroundRipple)
        btn
    }

    private val descriptionTitleLabel = HeaderCell(context).apply {
        configure(
            LocaleController.getString("Description"),
            titleColor = WColor.Tint,
            HeaderCell.TopRounding.NORMAL
        )
    }
    private val descriptionLabel: WLabel by lazy {
        WLabel(context).apply {
            setStyle(adaptiveFontSize(), WFont.Regular)
            setTextColor(WColor.PrimaryText)
            useCustomEmoji = true
        }
    }
    private val descriptionView: WView by lazy {
        WView(context).apply {
            addView(descriptionTitleLabel)
            addView(
                descriptionLabel,
                LayoutParams(MATCH_PARENT, WRAP_CONTENT)
            )
            setConstraints {
                toTop(descriptionTitleLabel)
                toStart(descriptionTitleLabel)
                toTop(descriptionLabel, 48f)
                toCenterX(descriptionLabel, 20f)
                toBottom(descriptionLabel, 16f)
            }
            setOnLongClickListener {
                presentDescriptionMenu(it)
                true
            }
        }
    }

    private fun presentDescriptionMenu(anchor: View) {
        val description = nft.description?.takeIf { it.isNotEmpty() } ?: return
        WMenuPopup.present(
            anchor,
            listOf(
                WMenuPopup.Item(
                    io.mywallet.app_air.icons.R.drawable.ic_copy_30,
                    LocaleController.getString("Copy Description")
                ) {
                    if (ClipboardHelpers.copyToClipboard(context, "NFT Description", description)) {
                        Haptics.play(context, HapticType.LIGHT_TAP)
                        ToastHelper.showCopied(
                            context,
                            LocaleController.getString("Description Copied")
                        )
                    }
                }
            ),
            popupWidth = WRAP_CONTENT,
            positioning = WMenuPopup.Positioning.BELOW,
            backdropStyle = WMenuPopup.BackdropStyle.BlurDimmed,
            windowBackgroundStyle = BackgroundStyle.Cutout.fromView(
                anchor,
                roundRadius = ViewConstants.BLOCK_RADIUS.dp
            )

        )
    }

    // Null unless the NFT is one of the account's domains
    private val domainDaysLeft: Int?
        get() = DomainExpirationHelpers.daysLeft(showingAccountId, nft)

    private val domainTitleLabel = HeaderCell(context).apply {
        configure(
            LocaleController.getString("Domain"),
            titleColor = WColor.Tint,
            HeaderCell.TopRounding.NORMAL
        )
    }
    private val domainExpirationLabel: WLabel by lazy {
        WLabel(context).apply {
            setStyle(adaptiveFontSize(), WFont.Regular)
            setTextColor(WColor.PrimaryText)
        }
    }
    private val domainRenewRipple = WRippleDrawable.create(12f.dp)
    private val domainRenewLabel: WLabel by lazy {
        WLabel(context).apply {
            setStyle(adaptiveFontSize(), WFont.Medium)
            setTextColor(WColor.Tint)
            text = LocaleController.getString("Renew")
            setPadding(12.dp, 8.dp, 12.dp, 8.dp)
            background = domainRenewRipple
            setOnClickListener { presentRenewModal() }
        }
    }

    // The title row leaves room for the floating actions when this section comes first
    private val domainView: WView by lazy {
        WView(context).apply {
            addView(domainTitleLabel)
            addView(domainExpirationLabel, LayoutParams(0, WRAP_CONTENT))
            addView(domainRenewLabel, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
            setConstraints {
                toTop(domainTitleLabel)
                toStart(domainTitleLabel)
                toStart(domainExpirationLabel, 20f)
                toTop(domainExpirationLabel, 48f)
                toBottom(domainExpirationLabel, 16f)
                toEnd(domainRenewLabel, 8f)
                centerYToCenterY(domainRenewLabel, domainExpirationLabel)
            }
        }
    }

    private fun updateDomain() {
        val daysLeft = domainDaysLeft
        domainView.isGone = daysLeft == null
        if (daysLeft == null) return
        domainExpirationLabel.text = DomainExpirationHelpers.text(daysLeft)
        domainRenewLabel.isVisible = canTransferNft
        domainView.setConstraints {
            if (domainRenewLabel.isVisible) {
                endToStart(domainExpirationLabel, domainRenewLabel, 8f)
            } else {
                toEnd(domainExpirationLabel, 20f)
            }
        }
    }

    private fun presentRenewModal() {
        navigationController?.let { CollectionsMenuHelpers.presentRenewModal(it, nft) }
    }

    private val canTransferNft: Boolean
        get() = AccountStore.accountById(showingAccountId)?.supportsSend == true && isOwnNft &&
            !nft.isOnSale

    private val isOwnNft: Boolean
        get() {
            val account = AccountStore.accountById(showingAccountId) ?: return false
            if (account.accountType == MAccount.AccountType.VIEW) return false
            val ownerAddress = nft.ownerAddress ?: return false
            if (ownerAddress.isEmpty()) return false
            return account.addressByChain?.get(nft.chain?.name) == ownerAddress
        }

    private val shouldShowOwnerSection: Boolean
        get() = shouldShowOwner && !nft.ownerAddress.isNullOrEmpty()

    private val ownerTitleLabel = HeaderCell(context).apply {
        configure(
            LocaleController.getString("Owner"),
            titleColor = WColor.Tint,
            HeaderCell.TopRounding.NORMAL
        )
    }
    private val ownerAddressLabel: WLabel by lazy {
        WLabel(context).apply {
            setStyle(adaptiveFontSize(), WFont.Regular)
            setTextColor(WColor.SecondaryText)
            setLineHeight(COMPLEX_UNIT_SP, 24f)
            letterSpacing = -0.015f
            breakStrategy = Layout.BREAK_STRATEGY_SIMPLE
            hyphenationFrequency = Layout.HYPHENATION_FREQUENCY_NONE
            setPadding(0, 0, 0, 16.dp)
            setOnClickListener { v ->
                val container = (v.parent as? View) ?: v
                nft.ownerAddress?.let { onOwnerAddressClicked(container, it) }
            }
        }
    }

    private val ownerView: WView by lazy {
        WView(context).apply {
            addView(ownerTitleLabel)
            addView(
                ownerAddressLabel,
                LayoutParams(0, WRAP_CONTENT)
            )
            setConstraints {
                toTop(ownerTitleLabel)
                toStart(ownerTitleLabel)
                toStart(ownerAddressLabel, 20f)
                toEnd(ownerAddressLabel, 20f)
                topToBottom(ownerAddressLabel, ownerTitleLabel, 8f)
                toBottom(ownerAddressLabel)
            }
        }
    }

    private fun updateOwnerAddress() {
        val address = nft.ownerAddress ?: return
        ownerAddressLabel.text = buildOwnerAddressText(address)
    }

    private fun ownerChainIconDrawable(): Drawable? = nft.chain?.symbolIconPadded?.let {
        context.getDrawableCompat(it)
    }?.mutate()

    private fun buildOwnerAddressText(address: String): CharSequence {
        val chainIconDrawable = ownerChainIconDrawable()?.apply {
            setTint(effectiveSecondaryColor)
            setSizeBounds(16.dp, 16.dp)
        }

        val expandDrawable = context.getDrawableCompat(
            io.mywallet.app_air.icons.R.drawable.ic_arrows_14
        )?.mutate()?.apply {
            setTint(effectiveSecondaryColor)
            alpha = 204
            setSizeBounds(7.dp, 14.dp)
        }

        val first = address.take(6)
        val last = address.takeLast(6)
        val middle = address.substring(6, address.length - 6)

        return buildSpannedString {
            if (chainIconDrawable != null) {
                inSpans(
                    VerticalImageSpan(
                        chainIconDrawable,
                        endPadding = 2.dp,
                        verticalAlignment = VerticalImageSpan.VerticalAlignment.TOP_BOTTOM,
                        isRTL = LocaleController.isRTL
                    )
                ) { append(" ") }
                append(WORD_JOIN)
            }

            inSpans(WTypefaceSpan(WFont.Medium.typeface, effectiveContentColor)) { append(first) }
            append(middle)
            inSpans(WTypefaceSpan(WFont.Medium.typeface, effectiveContentColor)) { append(last) }

            if (expandDrawable != null) {
                append(WORD_JOIN)
                inSpans(
                    VerticalImageSpan(
                        expandDrawable,
                        startPadding = 4.5f.dp.toInt(),
                        verticalAlignment = VerticalImageSpan.VerticalAlignment.TOP_BOTTOM,
                        verticalOffsetEm = FontManager.inlineIconVerticalOffsetEm,
                        isRTL = LocaleController.isRTL
                    )
                ) { append(" ") }
            }
        }.replaceSpacesWithNbsp()
    }

    private fun onOwnerAddressClicked(anchorView: View, address: String) {
        val account = AccountStore.activeAccount ?: return
        presentMenu(
            viewController = WeakReference(this),
            view = anchorView,
            title = null,
            blockchain = MBlockchain.ton,
            network = account.network,
            address = address,
            centerHorizontally = true,
            showTemporaryViewOption = true,
            windowBackgroundStyle = BackgroundStyle.Cutout.fromView(
                anchorView,
                roundRadius = ViewConstants.BLOCK_RADIUS.dp
            )
        ) { displayProgress ->
            actionsView.alpha = 1f - displayProgress
        }
    }

    private val attributesTitleLabel = HeaderCell(context).apply {
        configure(
            LocaleController.getString("Attributes"),
            titleColor = WColor.Tint,
            HeaderCell.TopRounding.NORMAL
        )
    }
    private val attributesContentView = NftAttributesView(context)
    private val attributesToggleLabel by lazy {
        WLabel(context).apply {
            setStyle(15f, WFont.Medium)
            setTextColor(WColor.Tint)
            isTinted = true
        }
    }
    private var arrowDrawable: RotatableDrawable? = null
    private var isAttributesSectionExpanded = false
    private var attributesAnimator: ValueAnimator? = null
    private val attributesToggleView: WFrameLayout by lazy {
        WFrameLayout(context).apply {
            addView(
                attributesToggleLabel,
                FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                    gravity = Gravity.START or Gravity.CENTER_VERTICAL
                    marginStart = 24.dp
                    bottomMargin = 2.dp
                }
            )
            setOnClickListener {
                isAttributesSectionExpanded = !isAttributesSectionExpanded
                attributesAnimator?.cancel()
                val targetHeight = if (isAttributesSectionExpanded) {
                    attributesContentView.fullHeight
                } else {
                    attributesContentView.collapsedHeight
                }
                attributesAnimator = ValueAnimator.ofInt(
                    attributesContentView.height,
                    targetHeight
                ).apply {
                    duration = AnimationConstants.QUICK_ANIMATION
                    interpolator = AccelerateDecelerateInterpolator()
                    addUpdateListener { animation ->
                        val animatedValue = animation.animatedValue as Int
                        val layoutParams = attributesContentView.layoutParams
                        layoutParams.height = animatedValue
                        attributesContentView.layoutParams = layoutParams
                        updatePadding(overrideAttributesContentHeight = animatedValue)
                        arrowDrawable?.rotation =
                            (
                                if (isAttributesSectionExpanded) {
                                    animation.animatedFraction
                                } else {
                                    (
                                        1 +
                                            animation.animatedFraction
                                        )
                                }
                                ) *
                            180
                        attributesToggleLabel.invalidate()
                    }
                    start()
                    updateToggleText()
                }
            }
        }
    }
    private val nftAttributes: List<ApiNftMetadata.Attribute>
        get() = nft.metadata?.attributes?.filterNotNull() ?: emptyList()
    private val isAttributesSectionExpandable: Boolean
        get() {
            return nftAttributes.size > COLLAPSED_ATTRIBUTES_COUNT
        }
    private val attributesView: WView by lazy {
        WView(context).apply {
            addView(attributesTitleLabel)
            addView(attributesContentView, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            addView(attributesToggleView, LayoutParams(MATCH_PARENT, 42.dp))
            setConstraints {
                toTop(attributesTitleLabel)
                toStart(attributesTitleLabel)
                toCenterX(attributesContentView, 16f)
                toTop(attributesContentView, 48f)
            }
        }
    }

    private val wearActionButton: AppCompatImageButton by lazy {
        AppCompatImageButton(context).apply {
            id = View.generateViewId()
            elevation = 8f.dp
            setOnMenuClickListener {
                presentWearMenu()
            }
        }
    }
    private val shareActionButton: AppCompatImageButton by lazy {
        AppCompatImageButton(context).apply {
            id = View.generateViewId()
            elevation = 8f.dp
            scaleX = if (isShowingWearButton) {
                SECONDARY_ITEM_SCALE
            } else {
                1f
            }
            scaleY = scaleX
            setOnClickListener {
                navigationController?.let {
                    CollectionsMenuHelpers.shareNft(showingAccountId, nft, it)
                }
            }
        }
    }
    private val sendActionButton: AppCompatImageButton by lazy {
        AppCompatImageButton(context).apply {
            id = View.generateViewId()
            elevation = 5.14f.dp
            setOnClickListener {
                push(SendNftVC(context, nft))
            }
            isVisible = canTransferNft
        }
    }
    private val actionsView: WView by lazy {
        WView(context).apply {
            addView(wearActionButton, LayoutParams(WEAR_ITEM_SIZE.dp, WEAR_ITEM_SIZE.dp))
            addView(shareActionButton, LayoutParams(WEAR_ITEM_SIZE.dp, WEAR_ITEM_SIZE.dp))
            addView(sendActionButton, LayoutParams(SECONDARY_ITEM_SIZE.dp, SECONDARY_ITEM_SIZE.dp))
            setConstraints {
                toStart(sendActionButton, 4f)
                toCenterY(sendActionButton)
                toEnd(sendActionButton, WEAR_ITEM_SIZE + SECONDARY_ITEM_SIZE + 42f)
                toCenterY(shareActionButton)
                toEnd(shareActionButton, WEAR_ITEM_SIZE + 20f)
                toCenterY(wearActionButton)
                toEnd(wearActionButton, 18f)
            }
        }
    }

    // In the order they appear; the last one anchors the bottom of the content
    private val sectionViews: List<WView>
        get() = listOf(ownerView, descriptionView, domainView, attributesView)

    private val scrollingContentView: WView by lazy {
        val v = WView(context, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        v.setPadding(
            0,
            NftHeaderView.OVERSCROLL_OFFSET.dp + containerWidth,
            0,
            (navigationController?.getSystemBars()?.bottom ?: 0)
        )
        sectionViews.forEach { section ->
            v.addView(section, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            v.setConstraints {
                toStartPx(
                    section,
                    ViewConstants.HORIZONTAL_PADDINGS.dp + additionalTabletPadding
                )
                toEnd(section, ViewConstants.HORIZONTAL_PADDINGS.toFloat())
            }
        }
        v.setConstraints {
            toBottom(attributesView)
        }
        v
    }

    private class SingleViewAdapter(val scrollingContentView: View) :
        RecyclerView.Adapter<SingleViewAdapter.ViewHolder>() {

        class ViewHolder(itemView: View) : RecyclerView.ViewHolder(itemView)

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): ViewHolder =
            ViewHolder(scrollingContentView)

        override fun onBindViewHolder(holder: ViewHolder, position: Int) {
        }

        override fun getItemCount(): Int = 1
    }

    private var wasTracking = false
    private var scrollListener = object : RecyclerView.OnScrollListener() {
        override fun onScrolled(recyclerView: RecyclerView, dx: Int, dy: Int) {
            super.onScrolled(recyclerView, dx, dy)
            val scrollOffset = recyclerView.computeVerticalScrollOffset()
            if (!wasTracking && shouldLimitFling && scrollOffset < headerView.collapsedOffset) {
                recyclerView.scrollBy(0, headerView.collapsedOffset - scrollOffset)
                return
            }
            headerView.update(scrollOffset)
            updateActionsPosition(scrollOffset)
            headerView
        }

        override fun onScrollStateChanged(recyclerView: RecyclerView, newState: Int) {
            super.onScrollStateChanged(recyclerView, newState)
            headerView.isTracking = newState != RecyclerView.SCROLL_STATE_IDLE
            if (wasTracking && (
                    newState == RecyclerView.SCROLL_STATE_IDLE ||
                        newState == RecyclerView.SCROLL_STATE_SETTLING
                    )
            ) {
                wasTracking = false
                if (newState == RecyclerView.SCROLL_STATE_SETTLING) {
                    recyclerView.scrollBy(0, 0)
                    recyclerView.post {
                        shouldLimitFling = !adjustScrollPosition()
                    }
                } else {
                    shouldLimitFling = false
                    adjustScrollPosition()
                }
            } else if (newState == RecyclerView.SCROLL_STATE_DRAGGING) {
                shouldLimitFling = false
                wasTracking = true
            }
        }
    }

    private val touchHandler by lazy {
        DirectionalTouchHandler(
            verticalView = recyclerView,
            horizontalView = headerView.avatarCoverFlowView,
            interceptedViews = listOf(headerView.avatarImageView),
            interceptedByVerticalScrollViews = listOf(headerView.avatarCoverFlowView),
            isDirectionalScrollAllowed = { isVertical, _ ->
                !isVertical || sectionViews.any { it.isVisible }
            }
        )
    }

    private var shouldLimitFling = false
    private val recyclerView: RecyclerView by lazy {
        object : RecyclerView(context) {
            override fun dispatchTouchEvent(ev: MotionEvent): Boolean =
                touchHandler.dispatchTouch(recyclerView, ev) ?: super.dispatchTouchEvent(ev)
        }.apply {
            id = View.generateViewId()
            adapter = SingleViewAdapter(scrollingContentView)
            layoutManager = LinearLayoutManager(context, LinearLayoutManager.VERTICAL, false)
            overScrollMode = View.OVER_SCROLL_NEVER
        }
    }

    override fun setupViews() {
        super.setupViews()

        WalletCore.registerObserver(this)
        setupNavBar(true)
        navigationBar?.addTrailingView(moreButton, LayoutParams(40.dp, 40.dp))
        view.addView(recyclerView, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        view.addView(headerView, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        view.addView(actionsView, LayoutParams(WRAP_CONTENT, 100.dp))
        view.setConstraints {
            allEdges(recyclerView)
            toTop(headerView)
            toTop(actionsView)
            toEnd(actionsView, ViewConstants.HORIZONTAL_PADDINGS.toFloat())
        }

        setupNft(isChanged = false)
        updateTheme()
    }

    private fun updateAttributes() {
        attributesView.isGone = nftAttributes.isEmpty()
        if (!attributesView.isVisible) return
        attributesContentView.setupNft(nft)
        attributesToggleView.isGone = !isAttributesSectionExpandable
        attributesView.setConstraints {
            if (isAttributesSectionExpandable) {
                toBottom(attributesContentView, 46f)
                toBottom(attributesToggleView)
            } else {
                toBottom(attributesContentView, 16f)
            }
        }
    }

    private var isShowingWearButton = nft.isMyWalletCard
    private fun setupNft(isChanged: Boolean) {
        ownerView.isGone = !shouldShowOwnerSection
        if (ownerView.isVisible) updateOwnerAddress()

        descriptionLabel.text = nft.description
        descriptionView.isGone = nft.description.isNullOrEmpty()

        updateDomain()
        updateAttributes()

        scrollingContentView.setConstraints {
            var previousView: View? = null
            sectionViews.forEach { section ->
                // A hidden bottom anchor still follows the sections above it
                if (!section.isVisible && section !== attributesView) return@forEach
                val previous = previousView
                if (previous == null) {
                    toTop(section)
                } else {
                    topToBottom(section, previous, 16f)
                }
                previousView = section
            }
        }
        // Add enough bottom padding to prevent recycler-view scroll before calculating and setting the correct padding
        scrollingContentView.setPadding(0, scrollingContentView.paddingTop, 0, view.height)
        attributesContentView.measure(
            (scrollingContentView.width - 32.dp).exactly,
            0.unspecified
        )
        if (isAttributesSectionExpandable) {
            // Stays as the user left it when the page refreshes, which its toggle still says
            attributesContentView.updateLayoutParams {
                height = if (isAttributesSectionExpanded) {
                    attributesContentView.fullHeight
                } else {
                    attributesContentView.collapsedHeight
                }
            }
            attributesContentView.post {
                updatePadding()
            }
        } else {
            attributesContentView.updateLayoutParams {
                height = attributesContentView.fullHeight
            }
        }
        view.post {
            insetsUpdated()
        }
        updateSendActionState()
        updateSectionsBackground(currentVal)
        // Update theme and animate actions
        if (isChanged) {
            val hadWearBefore = isShowingWearButton
            isShowingWearButton = nft.isMyWalletCard
            if (isShowingWearButton) {
                updateWearButtonTheme()
            }
            val hidingWearButton = hadWearBefore && !nft.isMyWalletCard
            val showingWearButton = !hadWearBefore && nft.isMyWalletCard
            val startSendTransactionX = sendActionButton.translationX
            val startShareTransactionX = shareActionButton.translationX
            val startShareScale = shareActionButton.scaleX
            if (hidingWearButton || showingWearButton) {
                ValueAnimator.ofFloat(0f, 1f).apply {
                    duration = AnimationConstants.VERY_QUICK_ANIMATION
                    interpolator = AccelerateDecelerateInterpolator()
                    addUpdateListener { animation ->
                        if (hidingWearButton) {
                            sendActionButton.translationX =
                                lerp(
                                    startSendTransactionX,
                                    NO_WEAR_TRANSLATION_X.dp,
                                    animation.animatedFraction
                                ) * LocaleController.rtlMultiplier
                            shareActionButton.translationX =
                                lerp(
                                    startShareTransactionX,
                                    NO_WEAR_SHARE_TRANSLATION_X.dp,
                                    animation.animatedFraction
                                ) * LocaleController.rtlMultiplier
                            shareActionButton.scaleX =
                                lerp(startShareScale, 1f, animatedFraction)
                            wearActionButton.scaleX = 1 - animatedFraction
                        } else {
                            sendActionButton.translationX =
                                lerp(
                                    startSendTransactionX,
                                    0f.dp,
                                    animation.animatedFraction
                                )
                            shareActionButton.translationX =
                                lerp(
                                    startShareTransactionX,
                                    0f.dp,
                                    animation.animatedFraction
                                )
                            shareActionButton.scaleX =
                                lerp(startShareScale, SECONDARY_ITEM_SCALE, animatedFraction)
                            wearActionButton.scaleX = animatedFraction
                        }
                        shareActionButton.scaleY = shareActionButton.scaleX
                        wearActionButton.scaleY = wearActionButton.scaleX
                    }
                    start()
                }
            }
            updateAttributesTheme()
            extractNftColor()
        } else {
            extractNftColor()
            if (isShowingWearButton) {
                updateWearButtonTheme()
                sendActionButton.translationX = 0f
                shareActionButton.translationX = 0f
                wearActionButton.scaleX = 1f
            } else {
                sendActionButton.translationX =
                    NO_WEAR_TRANSLATION_X.dp * LocaleController.rtlMultiplier
                shareActionButton.translationX =
                    NO_WEAR_SHARE_TRANSLATION_X.dp * LocaleController.rtlMultiplier
                wearActionButton.scaleX = 0f
            }
            wearActionButton.scaleY = shareActionButton.scaleX
        }
    }

    override fun scrollToTop() {
        super.scrollToTop()
        if (wasTracking || !headerView.targetIsCollapsed) return
        performScrollToTop()
    }

    private fun performScrollToTop() {
        recyclerView.smoothScrollBy(
            0,
            headerView.collapsedOffset - recyclerView.computeVerticalScrollOffset(),
            AccelerateDecelerateInterpolator(),
            AnimationConstants.VERY_QUICK_ANIMATION.toInt()
        )
    }

    override fun didSetupViews() {
        super.didSetupViews()
        headerView.bringToFront()
        actionsView.bringToFront()
        // Corner views are created after setupViews, so re-apply palette-driven bar colors
        if (nftPalette != null) applyNftColors(animated = false)
    }

    override fun viewWillAppear() {
        super.viewWillAppear()
        updateSystemBarsAppearance()
    }

    override fun viewWillDisappear() {
        super.viewWillDisappear()
        window?.forceStatusBarLight = null
        window?.forceBottomBarLight = null
    }

    private fun updateSystemBarsAppearance() {
        window?.forceStatusBarLight =
            if (!headerView.targetIsCollapsed) true else nftPalette?.let { !it.isLight }
        window?.forceBottomBarLight = nftPalette?.let { !it.isLight }
    }

    override fun onDestroy() {
        super.onDestroy()
        headerView.onDestroy()
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            WalletEvent.NftsUpdated,
            WalletEvent.ReceivedNewNFT -> {
                reloadNftFromStore()
            }

            // A renewal moves the expiry date
            WalletEvent.NftDomainDataUpdated -> {
                setupNft(isChanged = true)
            }

            // The days left change while the app is away, and no new domain data comes for that
            WalletEvent.AppForeground -> {
                updateDomain()
            }

            else -> {}
        }
    }

    var insetsUpdatedOnce = false
    override fun insetsUpdated() {
        super.insetsUpdated()
        scrollingContentView.setConstraints {
            sectionViews.forEach { section ->
                toStartPx(
                    section,
                    ViewConstants.HORIZONTAL_PADDINGS.dp + additionalTabletPadding +
                        systemBarStartInset
                )
                toEndPx(section, ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset)
            }
        }
        view.setConstraints {
            toEndPx(actionsView, ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset)
        }
        view.post {
            updatePadding(
                if (!insetsUpdatedOnce && isAttributesSectionExpandable) {
                    (
                        98.dp + if (isAttributesSectionExpanded) {
                            attributesContentView.fullHeight
                        } else {
                            attributesContentView.collapsedHeight
                        }
                        )
                } else {
                    null
                }
            )
            if (!insetsUpdatedOnce) {
                val scrollOffset = headerView.expandPercentToOffset(0f)
                recyclerView.post {
                    recyclerView.addOnScrollListener(scrollListener)
                    recyclerView.scrollBy(0, scrollOffset)
                    updateActionsPosition(scrollOffset)
                }
            }
            insetsUpdatedOnce = true
        }
    }

    private fun updatePadding(overrideAttributesContentHeight: Int? = null) {
        val attributesHeight = overrideAttributesContentHeight?.let {
            98.dp + overrideAttributesContentHeight
        } ?: attributesView.height

        val spacing = 16.dp
        val sectionHeights = sectionViews
            .filter { it.isVisible }
            .map { if (it === attributesView) attributesHeight else it.height }
            .filter { it > 0 }
        val contentHeight =
            sectionHeights.sum() + spacing * (sectionHeights.size - 1).coerceAtLeast(0)

        val parentView = view.parent as? View ?: return
        val systemBars = navigationController?.getSystemBars() ?: return
        scrollingContentView.setPadding(
            0,
            NftHeaderView.OVERSCROLL_OFFSET.dp + parentView.width,
            0,
            systemBars.bottom.coerceAtLeast(
                view.height -
                    (
                        contentHeight +
                            systemBars.top +
                            WNavigationBar.DEFAULT_HEIGHT.dp
                        )
            )
        )
    }

    private var displayedSectionColor: Int? = null
    private fun updateSectionsBackground(topRadius: Float) {
        val sectionColor = displayedSectionColor ?: effectiveSectionColor
        val fullRadius = ViewConstants.BLOCK_RADIUS.dp
        val visibleSections = sectionViews.filter { it.isVisible }
        visibleSections.forEach { section ->
            section.setBackgroundColor(
                sectionColor,
                if (section === visibleSections.first()) topRadius else fullRadius,
                fullRadius
            )
        }
    }

    override val isTinted = true
    override fun updateTheme() {
        super.updateTheme()

        currentVal = if (headerView.targetIsCollapsed) ViewConstants.BLOCK_RADIUS.dp else 0f
        if (!headerView.targetIsCollapsed) navigationBar?.setTint(WColor.White, animated = false)
        if (nft.isMyWalletCard) {
            updateWearButtonTheme()
        }
        applyNftColors(animated = false)
        // Child themed views may reset their colors after this VC during the theme cascade
        view.post {
            applyNftColors(animated = false)
        }
    }

    private fun extractNftColor() {
        if (!WGlobalStorage.getAreExperimentalFeaturesEnabled()) return
        val targetAddress = nft.address
        // Warm neighbor colors; the queue is newest-first, so enqueueing prev, next and
        // then the active NFT makes the processing order: active, next, prev
        val nftIndex = collectionNFTs.indexOfFirst { it.address == targetAddress }
        if (nftIndex >= 0) {
            collectionNFTs.getOrNull(nftIndex - 1)?.let {
                ImagePaletteHelpers.extractAverageColorFromNft(it) {}
            }
            collectionNFTs.getOrNull(nftIndex + 1)?.let {
                ImagePaletteHelpers.extractAverageColorFromNft(it) {}
            }
        }
        var deliveredSynchronously = false
        ImagePaletteHelpers.extractAverageColorFromNft(nft) { color ->
            deliveredSynchronously = true
            if (nft.address != targetAddress) return@extractAverageColorFromNft
            val newPalette = color?.let { NftPalette(it) }
            if (newPalette == nftPalette) return@extractAverageColorFromNft
            nftPalette = newPalette
            applyNftColors(animated = true)
            updateSystemBarsAppearance()
        }
        // Cached colors are delivered synchronously; otherwise fall back to default
        // colors while the new NFT's color is being extracted
        if (!deliveredSynchronously && nftPalette != null) {
            nftPalette = null
            applyNftColors(animated = true)
            updateSystemBarsAppearance()
        }
    }

    private var screenBackgroundAnimator: ValueAnimator? = null
    private var sectionColorAnimator: ValueAnimator? = null
    private var barColorAnimator: ValueAnimator? = null
    private var displayedBarColor: Int? = null
    private fun setBarsOverlayColor(color: Int?) {
        topReversedCornerView?.setBlurOverlayColor(color)
        bottomReversedCornerView?.setBlurOverlayColor(color)
        if (color == null) {
            topReversedCornerView?.updateTheme()
            bottomReversedCornerView?.updateTheme()
        }
    }

    private fun applyNftColors(animated: Boolean) {
        val duration = AnimationConstants.QUICK_ANIMATION
        val palette = nftPalette
        val animationsActive = animated && WGlobalStorage.getAreAnimationsActive()

        screenBackgroundAnimator?.cancel()
        screenBackgroundAnimator = null
        val targetBackgroundColor = effectiveScreenBackgroundColor
        val fromBackgroundColor = (recyclerView.background as? ColorDrawable)?.color
        if (animationsActive && fromBackgroundColor != null &&
            fromBackgroundColor != targetBackgroundColor
        ) {
            screenBackgroundAnimator =
                ValueAnimator.ofArgb(fromBackgroundColor, targetBackgroundColor).apply {
                    setDuration(duration)
                    addUpdateListener {
                        recyclerView.setBackgroundColor(it.animatedValue as Int)
                    }
                    start()
                }
        } else {
            recyclerView.setBackgroundColor(targetBackgroundColor)
        }

        barColorAnimator?.cancel()
        barColorAnimator = null
        val targetBarColor = palette?.baseColor
        val resolvedFromBarColor = displayedBarColor ?: WColor.SecondaryBackground.color
        val resolvedTargetBarColor = targetBarColor ?: WColor.SecondaryBackground.color
        if (animationsActive && resolvedFromBarColor != resolvedTargetBarColor) {
            barColorAnimator =
                ValueAnimator.ofArgb(resolvedFromBarColor, resolvedTargetBarColor).apply {
                    setDuration(duration)
                    addUpdateListener {
                        displayedBarColor = it.animatedValue as Int
                        setBarsOverlayColor(displayedBarColor)
                    }
                    addListener(object : AnimatorListenerAdapter() {
                        private var cancelled = false
                        override fun onAnimationCancel(animation: Animator) {
                            cancelled = true
                        }

                        override fun onAnimationEnd(animation: Animator) {
                            if (!cancelled && targetBarColor == null) {
                                displayedBarColor = null
                                setBarsOverlayColor(null)
                            }
                        }
                    })
                    start()
                }
        } else {
            displayedBarColor = targetBarColor
            setBarsOverlayColor(targetBarColor)
        }

        sectionColorAnimator?.cancel()
        sectionColorAnimator = null
        val targetSectionColor = effectiveSectionColor
        val fromSectionColor = displayedSectionColor
        if (animationsActive && fromSectionColor != null &&
            fromSectionColor != targetSectionColor
        ) {
            sectionColorAnimator =
                ValueAnimator.ofArgb(fromSectionColor, targetSectionColor).apply {
                    setDuration(duration)
                    addUpdateListener {
                        displayedSectionColor = it.animatedValue as Int
                        updateSectionsBackground(currentVal)
                    }
                    start()
                }
        } else {
            displayedSectionColor = targetSectionColor
            updateSectionsBackground(currentVal)
        }

        // Header cells stay transparent so the animating section background shows through
        listOf(
            ownerTitleLabel,
            descriptionTitleLabel,
            domainTitleLabel,
            attributesTitleLabel
        ).forEach { cell ->
            cell.setBackgroundColor(Color.TRANSPARENT, 0f, 0f)
            if (animationsActive) {
                cell.titleLabel.animateTextColor(effectiveSectionTitleColor, duration)
            } else {
                cell.setTitleColor(effectiveSectionTitleColor)
            }
        }

        if (animationsActive) {
            descriptionLabel.animateTextColor(effectiveContentColor, duration)
            ownerAddressLabel.animateTextColor(effectiveSecondaryColor, duration)
            attributesToggleLabel.animateTextColor(effectiveTintColor, duration)
            domainExpirationLabel.animateTextColor(effectiveContentColor, duration)
            domainRenewLabel.animateTextColor(effectiveTintColor, duration)
        } else {
            descriptionLabel.setTextColor(effectiveContentColor)
            ownerAddressLabel.setTextColor(effectiveSecondaryColor)
            attributesToggleLabel.setTextColor(effectiveTintColor)
            domainExpirationLabel.setTextColor(effectiveContentColor)
            domainRenewLabel.setTextColor(effectiveTintColor)
        }
        domainRenewRipple.rippleColor = nftPalette?.rippleColor ?: WColor.TintRipple.color
        if (ownerView.isVisible) updateOwnerAddress()

        attributesContentView.applyPalette(palette, animationsActive)
        updateAttributesTheme(animated = animationsActive)

        headerView.applyPalette(palette, animationsActive)
        updateActionButtonsTheme(animated = animationsActive)

        if (headerView.targetIsCollapsed) {
            navigationBar?.setTintColor(effectiveCollapsedNavTintColor, animationsActive)
        }
    }

    private var actionColorAnimator: ValueAnimator? = null
    private var displayedActionBackgroundColor: Int? = null
    private var displayedActionIconColor: Int? = null
    private fun updateActionButtonsTheme(animated: Boolean = false) {
        actionColorAnimator?.cancel()
        actionColorAnimator = null
        val targetBackgroundColor = effectiveActionBackgroundColor
        val targetIconColor = effectiveActionIconColor
        val targetRippleColor = effectiveActionRippleColor
        val fromBackgroundColor = displayedActionBackgroundColor
        val fromIconColor = displayedActionIconColor
        if (animated && fromBackgroundColor != null && fromIconColor != null &&
            (fromBackgroundColor != targetBackgroundColor || fromIconColor != targetIconColor) &&
            WGlobalStorage.getAreAnimationsActive()
        ) {
            updateShareActionTheme()
            actionColorAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
                setDuration(AnimationConstants.QUICK_ANIMATION)
                addUpdateListener { animation ->
                    val fraction = animation.animatedFraction
                    val backgroundColor =
                        ColorUtils.blendARGB(fromBackgroundColor, targetBackgroundColor, fraction)
                    val iconColor =
                        ColorUtils.blendARGB(fromIconColor, targetIconColor, fraction)
                    displayedActionBackgroundColor = backgroundColor
                    displayedActionIconColor = iconColor
                    sendActionButton.setBackgroundColor(backgroundColor, 28f.dp)
                    shareActionButton.setBackgroundColor(backgroundColor, 28f.dp)
                    sendActionButton.drawable?.setTint(iconColor)
                    shareActionButton.drawable?.setTint(iconColor)
                }
                doOnEnd {
                    actionColorAnimator = null
                    sendActionButton.addRippleEffect(targetRippleColor, 28f.dp)
                    shareActionButton.addRippleEffect(targetRippleColor, 28f.dp)
                }
                start()
            }
            return
        }

        displayedActionBackgroundColor = targetBackgroundColor
        displayedActionIconColor = targetIconColor
        sendActionButton.setImageDrawable(
            context.requireDrawableCompat(
                io.mywallet.app_air.icons.R.drawable.ic_nft_send
            ).apply {
                setTint(targetIconColor)
            }
        )
        sendActionButton.setBackgroundColor(targetBackgroundColor, 28f.dp)
        sendActionButton.addRippleEffect(targetRippleColor, 28f.dp)

        updateShareActionTheme()
        shareActionButton.setBackgroundColor(targetBackgroundColor, 28f.dp)
        shareActionButton.addRippleEffect(targetRippleColor, 28f.dp)
    }

    private fun updateSendActionState() {
        if (canTransferNft) {
            sendActionButton.isEnabled = true
            sendActionButton.scaleIn(AnimationConstants.SUPER_QUICK_ANIMATION)
        } else {
            sendActionButton.isEnabled = false
            sendActionButton.scaleOut(AnimationConstants.SUPER_QUICK_ANIMATION)
        }
    }

    private fun reloadNftFromStore() {
        val updatedNft = NftStore.nftData?.cachedNfts?.firstOrNull {
            it.address == nft.address
        } ?: return
        if (updatedNft == nft) {
            return
        }

        nft = updatedNft
        headerView.nft = updatedNft
        headerView.configNft()
        setupNft(isChanged = true)
    }

    private fun updateShareActionTheme() {
        val drawable = context.getDrawableCompat(
            io.mywallet.app_air.icons.R.drawable.ic_nft_share
        )?.mutate()
        drawable?.setTint(effectiveActionIconColor)
        if (!nft.isMyWalletCard && drawable != null) {
            shareActionButton.setImageDrawable(drawable.resize(context, 34.dp, 34.dp))
        } else {
            shareActionButton.setImageDrawable(drawable)
        }
    }

    private fun updateWearButtonTheme() {
        wearActionButton.setImageDrawable(
            context.requireDrawableCompat(
                io.mywallet.app_air.icons.R.drawable.ic_nft_wear
            ).apply {
                setTint(
                    if (!NftAccentColors.veryBrightColors.contains(WColor.Tint.color)) {
                        Color.WHITE
                    } else {
                        Color.BLACK
                    }
                )
            }
        )
        wearActionButton.setBackgroundColor(WColor.Tint.color, 28f.dp)
        wearActionButton.addRippleEffect(WColor.TintRipple.color, 28f.dp)
    }

    private var displayedArrowTintColor: Int? = null
    private fun updateAttributesTheme(animated: Boolean = false) {
        if (isAttributesSectionExpandable) {
            val targetTintColor = effectiveTintColor
            val fromTintColor = displayedArrowTintColor
            if (arrowDrawable == null) {
                arrowDrawable = RotatableDrawable(
                    context.requireDrawableCompat(
                        io.mywallet.app_air.icons.R.drawable.ic_arrow_bottom_14
                    ).apply {
                        mutate()
                        setTint(targetTintColor)
                    }
                )
            } else if (animated && fromTintColor != null && fromTintColor != targetTintColor) {
                arrowDrawable?.animateTintColor(fromTintColor, targetTintColor)
            } else {
                arrowDrawable?.setTint(targetTintColor)
            }
            displayedArrowTintColor = targetTintColor
            updateToggleText()
        }
    }

    private fun adjustScrollPosition(): Boolean {
        val canGoDown = recyclerView.canScrollVertically(1)
        if (!canGoDown) return false
        headerView.nearestScrollPosition()?.let {
            val currentOffset = recyclerView.computeVerticalScrollOffset()
            if (currentOffset != it) {
                recyclerView.smoothScrollBy(
                    0,
                    it - recyclerView.computeVerticalScrollOffset()
                )
            }
            return true
        } ?: return false
    }

    private var currentVal = ViewConstants.BLOCK_RADIUS.dp
    private fun animateDescriptionRadius(newVal: Float) {
        val prevVal = currentVal
        currentVal = newVal
        ValueAnimator.ofFloat(prevVal, newVal).apply {
            setDuration(AnimationConstants.QUICK_ANIMATION)
            interpolator = AccelerateDecelerateInterpolator()
            addUpdateListener { animation ->
                updateSectionsBackground(animation.animatedValue as Float)
            }
            start()
        }
    }

    private fun updateActionsPosition(scrollOffset: Int) {
        val systemBarsTop = navigationController?.getSystemBars()?.top ?: return
        actionsView.translationY =
            max(
                systemBarsTop + WNavigationBar.DEFAULT_HEIGHT.dp,
                recyclerView.width - scrollOffset + NftHeaderView.OVERSCROLL_OFFSET.dp
            ) - 50f.dp
    }

    private fun updateToggleText() {
        val txt =
            LocaleController.getString(if (isAttributesSectionExpanded) "Collapse" else "Show All")
        val arrowDrawable = arrowDrawable ?: return
        val ss = SpannableStringBuilder(txt)
        val imageSpan = VerticalImageSpan(
            arrowDrawable,
            startPadding = 3.dp,
            endPadding = 3.dp,
            verticalOffsetEm = FontManager.inlineIconVerticalOffsetEm,
            isRTL = LocaleController.isRTL
        )
        ss.append(" ", imageSpan, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        attributesToggleLabel.text = ss
        attributesToggleView.background = null
        attributesToggleView.addRippleEffect(WColor.TintRipple.color, 0f)
    }

    override fun onNftChanged(nft: ApiNft) {
        this.nft = nft
        setupNft(isChanged = true)
    }

    override fun onExpandTapped() {
        if (wasTracking) return
        if (headerView.targetIsCollapsed) {
            headerView.isAnimatingImageToExpand = true
            recyclerView.smoothScrollBy(
                0,
                NftHeaderView.OVERSCROLL_OFFSET.dp - recyclerView.computeVerticalScrollOffset(),
                AccelerateDecelerateInterpolator(),
                AnimationConstants.QUICK_ANIMATION.toInt()
            )
        } else {
            onPreviewTapped()
        }
    }

    override fun onBackPressed(): Boolean {
        if (!headerView.targetIsCollapsed) {
            performScrollToTop()
            return false
        }
        return super.onBackPressed()
    }

    override fun onPreviewTapped() {
        val image = nft.image ?: return
        val window = window ?: return
        touchHandler.stopScroll()
        view.lockView()
        val previewVC = PreviewVC(
            context,
            if (nft.metadata?.lottie.isNullOrEmpty()) null else headerView.animationView,
            Content.ofUrl(image),
            headerView.avatarPosition,
            headerView.avatarCornerRadius.dp,
            onPreviewDismissed = {
                view.unlockView()
                headerView.onPreviewEnded()
                if (!headerView.targetIsCollapsed) {
                    navigationBar?.fadeInActions()
                    headerView.showLabels()
                    showActions()
                }
            }
        )
        val nav = WNavigationController(
            window,
            WNavigationController.PresentationConfig(
                style = WNavigationController.PresentationStyle.Overlay
            )
        )
        nav.setRoot(previewVC)
        window.present(nav, animated = false)
        fun startTransition() {
            headerView.removeView(headerView.animationView)
            previewVC.startTransition()
            previewVC.view.post {
                headerView.onPreviewStarted()
            }
        }
        if (headerView.targetIsCollapsed) {
            startTransition()
        } else {
            navigationBar?.fadeOutActions()
            headerView.hideLabels()
            hideActions()
            Handler(Looper.getMainLooper()).postDelayed({
                startTransition()
            }, AnimationConstants.QUICK_ANIMATION)
        }
    }

    override fun onCollectionTapped() {
        navigationController?.let {
            CollectionsMenuHelpers.openCollection(showingAccountId, nft, it)
        }
    }

    override fun onHeaderExpanded() {
        updateSystemBarsAppearance()
        animateDescriptionRadius(0f)
        navigationBar?.setTint(WColor.White, animated = true)
    }

    override fun onHeaderCollapsed() {
        updateSystemBarsAppearance()
        animateDescriptionRadius(ViewConstants.BLOCK_RADIUS.dp)
        navigationBar?.setTintColor(effectiveCollapsedNavTintColor, animated = true)
    }

    override fun showActions() {
        actionsView.children.forEachIndexed { index, child ->
            child.clearAnimation()
            val scaleX = when (child) {
                shareActionButton -> {
                    if (isShowingWearButton) SECONDARY_ITEM_SCALE else 1f
                }

                wearActionButton -> {
                    if (isShowingWearButton) 1f else 0f
                }

                else -> {
                    1f
                }
            }
            child.animate()
                .scaleX(scaleX)
                .scaleY(scaleX)
                .setDuration(AnimationConstants.VERY_QUICK_ANIMATION)
                .setStartDelay(index * 50L)
                .setInterpolator(DecelerateInterpolator())
                .start()
        }
    }

    override fun hideActions() {
        actionsView.children.forEachIndexed { index, child ->
            child.clearAnimation()
            child.animate()
                .scaleX(0f)
                .scaleY(0f)
                .setDuration(AnimationConstants.VERY_QUICK_ANIMATION)
                .setStartDelay((actionsView.children.toList().size - index - 1) * 30L)
                .setInterpolator(AccelerateInterpolator())
                .start()
        }
    }

    private fun presentMoreMenu() {
        WMenuPopup.present(
            moreButton,
            mutableListOf<WMenuPopup.Item>().apply {
                addAll(CollectionsMenuHelpers.buildNftOpenInItems(showingAccountId, nft))
                if (this.isNotEmpty()) {
                    this.last().hasSeparator = true
                }
                navigationController?.let {
                    CollectionsMenuHelpers.buildTestCardReturnItem(showingAccountId, nft, it)
                        ?.let(::add)
                }
                if (nft.canRenew() && canTransferNft) {
                    add(
                        WMenuPopup.Item(
                            WMenuPopup.Item.Config.Item(
                                WMenuPopup.Item.Config.Icon(
                                    io.mywallet.app_air.icons.R.drawable.ic_renew,
                                    tintColor = WColor.SecondaryText
                                ),
                                LocaleController.getString("Renew"),
                                subtitle = domainDaysLeft?.let(DomainExpirationHelpers::text)
                            )
                        ) {
                            presentRenewModal()
                        }
                    )
                }
                if (nft.canLinkToAddress() && canTransferNft) {
                    val linkedAddress = NftStore.nftData?.linkedAddressByAddress?.get(nft.address)
                    val linkTitle =
                        if (linkedAddress.isNullOrBlank()) {
                            "Link to Wallet"
                        } else {
                            "Change Linked Wallet"
                        }
                    add(
                        WMenuPopup.Item(
                            io.mywallet.app_air.icons.R.drawable.ic_link,
                            LocaleController.getString(linkTitle),
                            false
                        ) {
                            navigationController?.let {
                                CollectionsMenuHelpers.presentLinkToWalletModal(it, nft)
                            }
                        }
                    )
                    if (!linkedAddress.isNullOrBlank()) {
                        add(
                            WMenuPopup.Item(
                                io.mywallet.app_air.icons.R.drawable.ic_link,
                                LocaleController.getString("Unlink Wallet"),
                                false
                            ) {
                                navigationController?.let {
                                    CollectionsMenuHelpers.presentLinkToWalletModal(
                                        it,
                                        nft,
                                        isUnlinking = true
                                    )
                                }
                            }
                        )
                    }
                }

                if (NftStore.shouldHide(showingAccountId, nft)) {
                    add(
                        WMenuPopup.Item(
                            io.mywallet.app_air.icons.R.drawable.ic_nft_unhide,
                            LocaleController.getString("Unhide"),
                            false
                        ) {
                            NftStore.showNft(showingAccountId, nft)
                        }
                    )
                    add(
                        WMenuPopup.Item(
                            WMenuPopup.Item.Config.Item(
                                icon = WMenuPopup.Item.Config.Icon(
                                    iconResId = io.mywallet.app_air.icons.R.drawable.ic_flag_30,
                                    tintColor = WColor.Red,
                                    iconSize = 30.dp
                                ),
                                title = LocaleController.getString("Report"),
                                titleColor = WColor.Red.color
                            )
                        ) {
                            NftActionHelpers.reportNft(
                                navigationController?.window,
                                showingAccountId,
                                nft
                            )
                        }
                    )
                } else {
                    add(
                        WMenuPopup.Item(
                            io.mywallet.app_air.icons.R.drawable.ic_nft_hide,
                            LocaleController.getString("Hide"),
                            false
                        ) {
                            NftActionHelpers.hideNft(
                                navigationController?.window,
                                showingAccountId,
                                nft
                            )
                        }
                    )
                    add(
                        WMenuPopup.Item(
                            WMenuPopup.Item.Config.Item(
                                icon = WMenuPopup.Item.Config.Icon(
                                    iconResId = io.mywallet.app_air.icons.R.drawable.ic_flag_30,
                                    tintColor = WColor.Red,
                                    iconSize = 30.dp
                                ),
                                title = LocaleController.getString("Hide and Report"),
                                titleColor = WColor.Red.color
                            )
                        ) {
                            NftActionHelpers.hideAndReportNft(
                                navigationController?.window,
                                showingAccountId,
                                nft
                            )
                        }
                    )
                }
                if (canTransferNft) {
                    add(
                        WMenuPopup.Item(
                            WMenuPopup.Item.Config.Item(
                                icon = WMenuPopup.Item.Config.Icon(
                                    iconResId = io.mywallet.app_air.icons.R.drawable.ic_burn,
                                    tintColor = null,
                                    iconSize = 28.dp
                                ),
                                title = LocaleController.getString("\$burn_action"),
                                titleColor = WColor.Red.color
                            ),
                            false
                        ) {
                            navigationController?.let {
                                CollectionsMenuHelpers.pushBurnNftConfirm(it, nft)
                            }
                        }
                    )
                }
            },
            popupWidth = WRAP_CONTENT,
            positioning = WMenuPopup.Positioning.ALIGNED,
            usePillShadow = true

        )
    }

    private fun presentWearMenu() {
        WMenuPopup.present(
            wearActionButton,
            buildList {
                if (AccountStore.accountById(showingAccountId)?.isViewOnly == false) {
                    add(
                        WMenuPopup.Item(
                            WMenuPopup.Item.Config.Item(
                                icon = WMenuPopup.Item.Config.Icon(
                                    iconResId =
                                        io.mywallet.app_air.icons.R.drawable.ic_card_install,
                                    tintColor = null,
                                    iconSize = 28.dp
                                ),
                                title = LocaleController.getString(
                                    if (nft.isInstalledMyWalletCard) {
                                        "Reset Card"
                                    } else {
                                        "Install Card"
                                    }
                                )
                            ),
                            false
                        ) {
                            if (nft.isInstalledMyWalletCard) {
                                NftStore.setInstalledCard(showingAccountId, null)
                                resetPalette()
                            } else {
                                NftStore.setInstalledCard(showingAccountId, nft)
                                if (!nft.isInstalledMyWalletCardPalette) {
                                    installPalette()
                                }
                            }
                            WalletCore.notifyEvent(WalletEvent.NftCardUpdated)
                        }
                    )
                }
                add(
                    WMenuPopup.Item(
                        WMenuPopup.Item.Config.Item(
                            icon = WMenuPopup.Item.Config.Icon(
                                iconResId = io.mywallet.app_air.icons.R.drawable.ic_card_pallete,
                                tintColor = null,
                                iconSize = 28.dp
                            ),
                            title = LocaleController.getString(
                                if (nft.isInstalledMyWalletCardPalette) {
                                    "Reset Palette"
                                } else {
                                    "Install Palette"
                                }
                            )
                        ),
                        false
                    ) {
                        if (nft.isInstalledMyWalletCardPalette) {
                            resetPalette()
                        } else {
                            installPalette()
                        }
                    }
                )
            },
            yOffset = 2.dp,
            popupWidth = WRAP_CONTENT,
            positioning = WMenuPopup.Positioning.BELOW,
            windowBackgroundStyle = BackgroundStyle.Cutout.fromView(
                wearActionButton,
                roundRadius = WEAR_ITEM_SIZE.dp.toFloat()
            )

        )
    }

    private var isInstallingPaletteColor = false
    private fun installPalette() {
        if (isInstallingPaletteColor) return
        isInstallingPaletteColor = true
        ImagePaletteHelpers.extractPaletteFromNft(
            nft
        ) { colorIndex ->
            isInstallingPaletteColor = false
            if (colorIndex != null) {
                WGlobalStorage.setNftAccentColor(
                    showingAccountId,
                    colorIndex,
                    nft.toDictionary()
                )
            }
            WalletContextManager.delegate?.get()?.themeChanged()
        }
    }

    private fun resetPalette() {
        WGlobalStorage.setNftAccentColor(
            showingAccountId,
            null,
            null
        )
        WalletContextManager.delegate?.get()?.themeChanged()
    }
}
