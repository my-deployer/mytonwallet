@file:Suppress("ktlint:standard:backing-property-naming")

package io.mywallet.uihome.home.views.header

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.drawable.BitmapDrawable
import android.os.SystemClock
import android.text.TextUtils
import android.view.Gravity
import android.view.MotionEvent
import android.view.TouchDelegate
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.appcompat.widget.AppCompatImageView
import androidx.constraintlayout.widget.ConstraintLayout.LayoutParams.MATCH_CONSTRAINT
import androidx.core.graphics.ColorUtils
import androidx.core.graphics.createBitmap
import androidx.core.graphics.drawable.toDrawable
import androidx.core.graphics.withSave
import androidx.core.view.isGone
import androidx.core.view.isInvisible
import androidx.core.view.isVisible
import androidx.core.view.updateLayoutParams
import com.facebook.imagepipeline.request.ImageRequestBuilder
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uicomponents.AnimationConstants
import io.mywallet.app_air.uicomponents.R as UIComponentsR
import io.mywallet.app_air.uicomponents.base.ITabsVC
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.commonViews.CardBackgroundArtworkView
import io.mywallet.app_air.uicomponents.commonViews.UpdateStatusView
import io.mywallet.app_air.uicomponents.commonViews.WalletTypeView
import io.mywallet.app_air.uicomponents.commonViews.cardMotion.CardBadgeLightView
import io.mywallet.app_air.uicomponents.commonViews.cardMotion.CardCarouselTransform
import io.mywallet.app_air.uicomponents.commonViews.cardMotion.CardPressInteraction
import io.mywallet.app_air.uicomponents.commonViews.cardMotion.CardPressSurfaceView
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable
import io.mywallet.app_air.uicomponents.extensions.captureHardwareImage
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.exactly
import io.mywallet.app_air.uicomponents.extensions.getLocationInWindow
import io.mywallet.app_air.uicomponents.glass.GlassFlavor
import io.mywallet.app_air.uicomponents.glass.GlassProviders
import io.mywallet.app_air.uicomponents.glass.WGlassView
import io.mywallet.app_air.uicomponents.helpers.ClipboardHelpers
import io.mywallet.app_air.uicomponents.helpers.HapticType
import io.mywallet.app_air.uicomponents.helpers.Haptics
import io.mywallet.app_air.uicomponents.helpers.NftGradientHelpers
import io.mywallet.app_air.uicomponents.helpers.ScrollLockHost
import io.mywallet.app_air.uicomponents.helpers.TiltSensorManager
import io.mywallet.app_air.uicomponents.helpers.ToastHelper
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.image.WCustomImageView
import io.mywallet.app_air.uicomponents.widgets.AutoScaleContainerView
import io.mywallet.app_air.uicomponents.widgets.IPopup
import io.mywallet.app_air.uicomponents.widgets.WGradientMaskView
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WLinearLayout
import io.mywallet.app_air.uicomponents.widgets.WMultichainAddressLabel
import io.mywallet.app_air.uicomponents.widgets.WRadialGradientLabel
import io.mywallet.app_air.uicomponents.widgets.WShiningView
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.balance.WBalanceView
import io.mywallet.app_air.uicomponents.widgets.fadeIn
import io.mywallet.app_air.uicomponents.widgets.fadeOut
import io.mywallet.app_air.uicomponents.widgets.menu.WMenuPopup
import io.mywallet.app_air.uicomponents.widgets.menu.WMenuPopup.BackgroundStyle
import io.mywallet.app_air.uicomponents.widgets.menu.WMenuPopup.Item.Config.Icon
import io.mywallet.app_air.uicomponents.widgets.menu.WMenuPopupExpandableTrailingView
import io.mywallet.app_air.uicomponents.widgets.sensitiveDataContainer.SensitiveDataMaskView
import io.mywallet.app_air.uicomponents.widgets.sensitiveDataContainer.WSensitiveDataContainer
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uicomponents.widgets.setOnMenuClickListener
import io.mywallet.app_air.uiportfolio.viewControllers.portfolio.PortfolioVC
import io.mywallet.app_air.uireceive.ReceiveVC
import io.mywallet.app_air.uisettings.viewControllers.mintCard.MintCardVC
import io.mywallet.app_air.uiwidgets.configurations.WidgetsConfigurations
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat
import io.mywallet.app_air.walletbasecontext.utils.requireDrawableCompat
import io.mywallet.app_air.walletbasecontext.utils.signSpace
import io.mywallet.app_air.walletbasecontext.utils.toBigInteger
import io.mywallet.app_air.walletbasecontext.utils.toString
import io.mywallet.app_air.walletbasecontext.utils.trimAddress
import io.mywallet.app_air.walletbasecontext.utils.withLocalizedNumbers
import io.mywallet.app_air.walletbasecontext.utils.x
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.helpers.ShareHelpers
import io.mywallet.app_air.walletcontext.models.MWalletCardTopLine
import io.mywallet.app_air.walletcontext.utils.AnimUtils.Companion.lerp
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.MAccount.AccountChain
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.NftStore
import io.mywallet.app_air.walletcore.stores.RestrictedFeature
import io.mywallet.app_air.walletcore.stores.TokenStore
import io.mywallet.uihome.home.views.header.seasonal.GarlandTouch
import io.mywallet.uihome.home.views.header.seasonal.NewYearGarlandView
import io.mywallet.uihome.home.views.header.seasonal.SeasonalOverlayView
import java.math.BigInteger
import java.math.RoundingMode
import kotlin.math.absoluteValue
import kotlin.math.max
import kotlin.math.roundToInt

@SuppressLint("ViewConstructor")
class WalletCardView(
    val window: WWindow,
    private val keepCollapsedCardVisible: Boolean = false,
    private val topTabsMode: Boolean = false
) : WView(window),
    WThemedView,
    TiltSensorManager.TiltObserver {

    companion object {
        const val EXPANDED_RADIUS = 26
        const val COLLAPSED_RADIUS = 4.5f
    }

    data class BalanceChange(val text: String?, val isPositive: Boolean)

    data class BalanceSnapshot(
        val amount: Double,
        val amount24h: Double?,
        val currency: MBaseCurrency
    )

    var isInGoneState = false
        set(value) {
            if (field == value) return
            field = value
            isGone = value || account == null
            updateGlareState()
            updateCardEffects()
        }

    var isOffScreen = false
        set(value) {
            if (field == value) return
            field = value
            updateGlareState()
            updateCardEffects()
        }

    var isBalanceCollapsed = false
        set(value) {
            if (field == value) return
            field = value
            updateGlareState()
            updateCardEffects()
        }

    var isAccountScrolling = false
        set(value) {
            if (field == value) return
            field = value
            updateSurfaceFlattening()
            updateCardEffects()
        }

    private var isHomeVisible = true
    private var areEffectsSuspended = false

    // PRIVATE VARIABLES ///////////////////////////////////////////////////////////////////////////
    var account: MAccount? = null
        private set
    private var cardNft: ApiNft? = null
    private var nftGradientHelpers: NftGradientHelpers? = null
    private var balanceAmount: BigInteger? = null
    private var isShowingSkeletons = false

    var statusViewState: UpdateStatusView.State = UpdateStatusView.State.Updated("")
        private set

    var isBalanceLoading = false
        set(value) {
            if (field == value) return
            field = value
            updateGlareState()
            balanceViewMaskWrapper.isLoading = value
        }

    private val cardFullWidth: Int
        get() {
            return (window.window.decorView.width - 32.dp).coerceAtLeast(0)
        }

    // Tilt Effect
    private var isSensorListening = false
    private var currentTiltX = 0f
    private var currentTiltY = 0f
    override fun onTilt(x: Float, y: Float, pitch: Float, roll: Float, recentered: Boolean) {
        currentTiltX = x
        currentTiltY = y
        artworkView.setDeviceTilt(pitch, roll, recentered)
        artworkView.setLightTilt(x + pressTiltX, y + pressTiltY, pressStrength)
        if (shiningView.isVisible) {
            shiningView.background = nftGradientHelpers?.gradient(cardFullWidth.toFloat(), x, y)
        }
    }

    fun syncEffectsFrom(other: WalletCardView) {
        currentTiltX = other.currentTiltX
        currentTiltY = other.currentTiltY
        artworkView.syncEffectsFrom(other.artworkView)
        if (shiningView.isVisible) {
            shiningView.background = nftGradientHelpers?.gradient(
                cardFullWidth.toFloat(),
                currentTiltX,
                currentTiltY
            )
        }
    }

    // CHILDREN ////////////////////////////////////////////////////////////////////////////////////
    private val img = WCustomImageView(context).apply {
        defaultRounding = Content.Rounding.Radius(0f)
    }

    private val miniPlaceholders: MiniPlaceholdersView by lazy {
        MiniPlaceholdersView(context).apply {
            layoutParams = LayoutParams(36.dp, WRAP_CONTENT)
            alpha = 0f
            pivotY = 0f
            pivotX = 18f.dp
        }
    }

    private var balanceView = WBalanceView(context).apply {
        clipChildren = false
        clipToPadding = false
        primaryColor = WColor.White.color
        secondaryColor = WColor.White.color
        smartDecimalsAlpha = true
        reducedDecimalsAlpha = 191
        smartDecimalsColor = true
        typeface = WFont.Balance.typeface
        containerWidth = window.windowView.width - 34.dp
    }
    private lateinit var balanceViewMaskWrapper: WGradientMaskView
    private val arrowDownDrawable = context.getDrawableCompat(
        R.drawable.ic_arrows_14
    )?.mutate()
    private val hiddenBalanceDrawable = context.getDrawableCompat(
        R.drawable.ic_header_eye_hidden
    )?.mutate()?.apply {
        setTint(Color.WHITE)
        alpha = 128
    }
    private var arrowImageView = AppCompatImageView(context).apply {
        setImageDrawable(arrowDownDrawable)
        alpha = 0.5f
    }
    private val balanceViewContainer: WSensitiveDataContainer<AutoScaleContainerView> by lazy {
        val linearLayout = LinearLayout(context).apply {
            clipChildren = false
            clipToPadding = false
            layoutDirection = LAYOUT_DIRECTION_LTR
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }
        balanceViewMaskWrapper = WGradientMaskView(balanceView)
        _primaryColor?.let { applyMaskColors(it) }
        linearLayout.addView(balanceViewMaskWrapper, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        if (!topTabsMode) {
            linearLayout.addView(
                arrowImageView,
                LayoutParams(18.dp, 24.dp).apply {
                    leftMargin = 2.dp
                    topMargin = 3.dp
                    rightMargin = 2.dp
                }
            )
        }
        linearLayout.setOnClickListener {
            if (mode == HomeHeaderView.Mode.Collapsed) return@setOnClickListener
            if (topTabsMode) {
                WGlobalStorage.toggleSensitiveDataHidden()
            } else {
                balanceViewContainerTapped()
            }
        }
        linearLayout.setOnLongClickListener {
            if (mode == HomeHeaderView.Mode.Collapsed) return@setOnLongClickListener false
            if (!topTabsMode) {
                balanceViewContainerTapped()
                return@setOnLongClickListener true
            }
            if (WGlobalStorage.getIsSensitiveDataProtectionOn()) return@setOnLongClickListener false
            balanceViewContainerTapped(WMenuPopup.BackdropStyle.BlurDimmed)
            true
        }
        WSensitiveDataContainer(
            AutoScaleContainerView(linearLayout).apply {
                clipChildren = false
                clipToPadding = false
                maxAllowedWidth = balanceView.containerWidth
                minPadding = 16.dp
            },
            WSensitiveDataContainer.MaskConfig(
                9,
                4,
                Gravity.CENTER,
                skin = SensitiveDataMaskView.Skin.DARK_THEME,
                cellSize = 14.dp,
                protectContentLayoutSize = false,
                hero = WSensitiveDataContainer.HeroConfig(
                    224f,
                    40f,
                    globalReveal = true,
                    softwareSnapshot = true
                )
            )
        ).apply {
            clipChildren = false
            clipToPadding = false
            linearLayout.isLongClickable = !WGlobalStorage.getIsSensitiveDataProtectionOn()
            onProtectionChanged = { hidden -> linearLayout.isLongClickable = !hidden }
            maskView.centerDrawable = hiddenBalanceDrawable
            maskView.centerDrawableSize = 21.dp
        }
    }

    private val balanceChangeChevron = context.getDrawableCompat(
        R.drawable.ic_arrow_right_16_24
    )?.apply {
        mutate()
        setBounds(0, 0, intrinsicWidth, intrinsicHeight)
    }

    private val balanceChangeTextLabel: WLabel by lazy {
        val lbl = WLabel(context)
        lbl.setPadding(8.dp, 3.dp, 8.dp, 3.dp)
        lbl.setStyle(adaptiveFontSize(), WFont.Medium)
        lbl.compoundDrawablePadding = 0
        lbl.setCompoundDrawablesRelativeWithIntrinsicBounds(
            null,
            null,
            balanceChangeChevron,
            null
        )
        lbl.foreground = WRippleDrawable.create(14f.dp).apply {
            rippleColor = Color.WHITE.colorWithAlpha(25)
        }
        lbl.setOnClickListener {
            if (mode == HomeHeaderView.Mode.Collapsed) return@setOnClickListener
            openPortfolio()
        }
        lbl
    }

    private val balanceChangeLabel: WSensitiveDataContainer<FrameLayout> by lazy {
        val content = object : FrameLayout(context) {
            override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                super.onMeasure(widthMeasureSpec, heightMeasureSpec)
                val widthSpec = MeasureSpec.makeMeasureSpec(measuredWidth, MeasureSpec.EXACTLY)
                val heightSpec = MeasureSpec.makeMeasureSpec(measuredHeight, MeasureSpec.EXACTLY)
                balanceChangeBlurView.measure(widthSpec, heightSpec)
                balanceChangeLightView.measure(widthSpec, heightSpec)
            }
        }.apply {
            minimumHeight = 28.dp
            addView(balanceChangeBlurView, FrameLayout.LayoutParams(0, 0))
            balanceChangeBlurView.setupWith(clippedContainer)
            addView(balanceChangeLightView, FrameLayout.LayoutParams(0, 0))
            addView(
                balanceChangeTextLabel,
                FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER)
            )
        }
        WSensitiveDataContainer(
            content,
            WSensitiveDataContainer.MaskConfig(
                16,
                3,
                Gravity.CENTER,
                16.dp,
                cellSize = 10.dp,
                skin = SensitiveDataMaskView.Skin.DARK_THEME,
                protectContentLayoutSize = false,
                hero = WSensitiveDataContainer.HeroConfig(130f, 26f)
            )
        )
    }

    private val balanceSkeletonView = WView(context).apply {
        visibility = GONE
    }
    private val balanceChangeSkeletonView = WView(context).apply {
        visibility = GONE
    }

    private val addressLabel: WMultichainAddressLabel by lazy {
        WMultichainAddressLabel(context).apply {
            setStyle(adaptiveFontSize(), WFont.Medium)
            setPadding(5.dp, 1.5f.dp.roundToInt(), 5.dp, 2.dp)
            containerWidth = cardFullWidth
            background = WRippleDrawable.create(20f.dp).apply {
                rippleColor = Color.WHITE.colorWithAlpha(25)
            }
        }
    }

    private val walletNameQrDrawable by lazy {
        context.requireDrawableCompat(R.drawable.ic_qr).mutate().apply {
            setBounds(0, 0, 18.dp, 18.dp)
        }
    }

    private val walletNameLabel: WRadialGradientLabel by lazy {
        WRadialGradientLabel(context).apply {
            setStyle(adaptiveFontSize(), WFont.Medium)
            setPadding(5.dp, 1.5f.dp.roundToInt(), 5.dp, 2.dp)
            compoundDrawablePadding = 4.dp
            setCompoundDrawablesRelative(null, null, walletNameQrDrawable, null)
            containerWidth = cardFullWidth
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            background = WRippleDrawable.create(20f.dp).apply {
                rippleColor = Color.WHITE.colorWithAlpha(25)
            }
        }
    }

    private var footerTopLine: MWalletCardTopLine? =
        if (topTabsMode) WGlobalStorage.getWalletCardTopLine() else null
    private val showWalletNameInFooter: Boolean
        get() = footerTopLine == MWalletCardTopLine.WALLET_NAME
    private val footerLabel: WRadialGradientLabel
        get() = if (showWalletNameInFooter) walletNameLabel else addressLabel
    private val footerLayoutChangeListener =
        View.OnLayoutChangeListener { v, _, _, _, _, _, _, _, _ ->
            val rect = Rect()
            v.getHitRect(rect)
            rect.inset(-5.dp, -4.dp)
            bottomViewContainer.touchDelegate = TouchDelegate(rect, v)
        }

    private var walletTypeView: WalletTypeView

    private val bottomViewContainer = WLinearLayout(context, LinearLayout.HORIZONTAL).apply {
        gravity = Gravity.CENTER
        setPadding(0, 4.dp, 0, 4.dp)
        clipToPadding = false
        walletTypeView = object : WalletTypeView(context, true) {
            override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
                super.onSizeChanged(w, h, oldw, oldh)
                footerLabel.gradientOffset = -w
            }
        }
        addView(
            walletTypeView,
            LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                marginStart = 2.dp
                marginEnd = 1.dp
            }
        )
        addView(footerLabel, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
    }

    private val mintIconRipple = WRippleDrawable.create(20f.dp).apply {
        rippleColor = Color.WHITE.colorWithAlpha(25)
    }
    private val mintIcon = AppCompatImageView(context).apply {
        id = generateViewId()
        scaleType = ImageView.ScaleType.CENTER
        setOnClickListener {
            if (mode == HomeHeaderView.Mode.Collapsed) return@setOnClickListener
            val accountId = account?.accountId ?: return@setOnClickListener
            window.navigationControllers.lastOrNull()?.let {
                MintCardVC.present(it, accountId)
            }
        }
        background = mintIconRipple
        isGone = true
    }

    private val shiningView = WShiningView(context).apply {
        visibility = GONE
    }
    private val artworkView = CardBackgroundArtworkView(context).apply {
        shineEnabled = true
        onSurfaceFrame = { x, y ->
            val enabled = !WGlobalStorage.getIs3dCardDisabled()
            balanceChangeLightView.setTilt(
                if (enabled) x else null,
                if (enabled) y else null
            )
            walletTypeView.setCardSurfaceLight(if (enabled) x else null, if (enabled) y else null)
            if (surfaceLightX != x || surfaceLightY != y) {
                surfaceLightX = x
                surfaceLightY = y
                applySurfaceDepth()
                updateParticleTouch()
            }
        }
        onEffectsChanged = { active ->
            if (active) {
                startSensorListening()
            } else {
                removeSensorAndPress(
                    immediate =
                        !shouldAnimatePressReturn()
                )
            }
        }
    }

    private val balanceChangeBlurView = WGlassView(context).apply {
        flavor = GlassFlavor.FROSTED_PLAIN
        liquidGlass = false
        transparentBackstop = true
        captureExpand = 40f.dp
        setRadius(14f.dp)
        noBlurColor = Color.WHITE.colorWithAlpha(25)
        setProvider(GlassProviders.legacy(WColor.Transparent))
    }
    private val balanceChangeLightView = CardBadgeLightView(context).apply {
        radius = 14f.dp
    }

    private val seasonalOverlayView = SeasonalOverlayView(context).apply {
        id = generateViewId()
        captureCard = { onResult -> clippedContainer.captureHardwareImage(onResult) }
    }

    private val promoOverlayView = PromoCardOverlayView(context).apply {
        id = generateViewId()
        visibility = GONE
        onOpenMintCard = {
            val accountId = account?.accountId
            if (accountId != null) {
                window.navigationControllers.lastOrNull()?.let {
                    MintCardVC.present(it, accountId)
                }
            }
        }
    }

    private var surfaceLightX = 0f
    private var surfaceLightY = 0f
    private val balanceDepthMatrix = Matrix()
    private val footerDepthMatrix = Matrix()
    private val decorationDepthMatrix = Matrix()

    private fun applySurfaceDepth() {
        if (android.os.Build.VERSION.SDK_INT < 29) return
        val enabled = mode == HomeHeaderView.Mode.Expanded
        fun plane(matrix: Matrix, factor: Float, vararg views: View) {
            matrix.setTranslate(
                surfaceLightX * (3.5f * factor).dp,
                surfaceLightY * (3.5f * factor).dp
            )
            views.forEach { it.setAnimationMatrix(if (enabled) matrix else null) }
        }
        plane(
            balanceDepthMatrix,
            1.1f,
            balanceViewContainer,
            balanceChangeLabel
        )
        plane(footerDepthMatrix, .8f, bottomViewContainer, mintIcon)
        plane(decorationDepthMatrix, .4f, seasonalOverlayView)
    }

    private val clippedContainer = object : WView(context) {
        private val snapshotClipPath = Path()

        override fun dispatchDraw(canvas: Canvas) {
            if (canvas.isHardwareAccelerated) {
                super.dispatchDraw(canvas)
                return
            }
            val radius = currentRadius.coerceAtLeast(0f)
            snapshotClipPath.rewind()
            snapshotClipPath.addRoundRect(
                0f,
                0f,
                width.toFloat(),
                height.toFloat(),
                radius,
                radius,
                Path.Direction.CW
            )
            canvas.withSave {
                clipPath(snapshotClipPath)
                super.dispatchDraw(this)
            }
        }
    }.apply {
        id = generateViewId()
        clipChildren = false
        clipToPadding = true
    }

    private val surfaceContainer = CardSurfaceContainer(context).apply {
        addView(clippedContainer)
        // Out of the card's rounded clip, so a bulb that flies up over the card's edges stays whole
        addView(seasonalOverlayView)
        promoOverlayView.clipChildren = false
        addView(
            promoOverlayView,
            FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.TOP or Gravity.END)
        )
    }

    private val contentView: CardPressSurfaceView by lazy {
        val v = CardPressSurfaceView(context).apply {
            clipChildren = false
            clipToPadding = false
            setPadding(1, 1, 1, 1)
            onPoseChange = ::updateSurfaceFlattening
        }

        clippedContainer.addView(img, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        clippedContainer.addView(artworkView, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        clippedContainer.addView(shiningView, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        clippedContainer.addView(miniPlaceholders)
        clippedContainer.addView(balanceViewContainer, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        clippedContainer.addView(balanceChangeLabel, LayoutParams(WRAP_CONTENT, 28.dp))
        clippedContainer.addView(balanceSkeletonView, LayoutParams(134.dp, 56.dp))
        clippedContainer.addView(balanceChangeSkeletonView, LayoutParams(134.dp, 28.dp))
        clippedContainer.addView(
            bottomViewContainer,
            LayoutParams(bottomViewContainerWidth(window.windowView.width), WRAP_CONTENT)
        )
        clippedContainer.addView(mintIcon, LayoutParams(40.dp, 40.dp))

        clippedContainer.setConstraints {
            allEdges(img)
            allEdges(artworkView)
            toCenterX(miniPlaceholders)
            toTop(miniPlaceholders)
            toTop(balanceViewContainer)
            toCenterX(balanceViewContainer)
            toTop(balanceChangeLabel)
            toCenterX(balanceChangeLabel)
            toCenterX(bottomViewContainer)
            toBottom(bottomViewContainer, 10f)
            topToTop(balanceSkeletonView, balanceViewContainer)
            centerXToCenterX(balanceSkeletonView, balanceViewContainer)
            edgeToEdge(balanceChangeSkeletonView, balanceChangeLabel)
            toEnd(mintIcon, 4f)
        }

        v.addView(surfaceContainer, LayoutParams(MATCH_CONSTRAINT, MATCH_CONSTRAINT))

        v.setConstraints {
            allEdges(surfaceContainer)
        }

        v.post {
            clippedContainer.setConstraints {
                toBottom(mintIcon, 5f)
                val parentWidth = (parent as? View)?.width ?: return@setConstraints
                constrainMaxWidth(balanceViewContainer.id, parentWidth - 34.dp)
            }
        }

        walletTypeView.setupBlurWith(clippedContainer)
        v
    }

    override fun setupViews() {
        super.setupViews()

        clipChildren = false
        clipToPadding = false

        addView(contentView)

        setConstraints {
            allEdgesPx(contentView, -1)
        }

        balanceView.onTotalWidthChanged = { width ->
            balanceViewMaskWrapper.setupLayout(
                width = width,
                height = 56.dp,
                parentWidth = (this@WalletCardView.parent as? View)?.width ?: 0
            )
        }
        setupFooterLabel(footerLabel)

        addressLabel.onLongPressChain = { chainName, _, _ ->
            if (mode != HomeHeaderView.Mode.Collapsed) {
                val chain = MBlockchain.supportedChains.find { it.name == chainName }
                if (chain != null) {
                    account?.byChain?.get(chainName)?.let { accountChain ->
                        copyAccountToClipboard(accountChain, chain)
                    }
                }
            }
        }

        updateSeasonalTheme()
    }

    private fun setupFooterLabel(label: WRadialGradientLabel) {
        label.setOnMenuClickListener {
            if (mode == HomeHeaderView.Mode.Collapsed) return@setOnMenuClickListener
            openAddressMenu(label)
        }
        label.addOnLayoutChangeListener(footerLayoutChangeListener)
    }

    fun updateFooterTopLine() {
        if (!topTabsMode) return
        val topLine = WGlobalStorage.getWalletCardTopLine()
        if (footerTopLine == topLine) return
        val oldLabel = footerLabel
        footerTopLine = topLine
        val newLabel = footerLabel
        if (oldLabel !== newLabel) {
            oldLabel.setOnClickListener(null)
            oldLabel.setOnLongClickListener(null)
            oldLabel.removeOnLayoutChangeListener(footerLayoutChangeListener)
            bottomViewContainer.removeView(oldLabel)
            bottomViewContainer.addView(
                newLabel,
                LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT)
            )
            setupFooterLabel(newLabel)
            newLabel.gradientOffset = -walletTypeView.width
            newLabel.alpha = oldLabel.alpha
            val primaryColor = _primaryColor
            val secondaryColor = _secondaryColor
            val drawGradient = _drawGradient
            if (primaryColor != null && secondaryColor != null && drawGradient != null) {
                newLabel.setTextColor(primaryColor, secondaryColor, drawGradient)
                walletNameQrDrawable.setTint(secondaryColor)
            }
        }
        if (showWalletNameInFooter) {
            walletNameLabel.text = account?.name.orEmpty()
        } else {
            updateAddressLabel()
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        updateCardEffects()
    }

    override fun onDetachedFromWindow() {
        releaseGarlandTouch()
        resetPress()
        stopSensorListening()
        super.onDetachedFromWindow()
    }

    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        super.onWindowFocusChanged(hasWindowFocus)
        if (!hasWindowFocus) resetPress()
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        pressInteraction.onLayout()
        if (changed) {
            val oldCorrection = carouselEdgeCorrection
            updateCarouselTransform(width, height)
            translationX += carouselEdgeCorrection - oldCorrection
        }
    }

    override fun updateTheme() {
        updateCardEffects()
        balanceChangeBlurView.updateTheme()
        walletTypeView.updateGlassTheme()
        cardNft?.let {
            shiningView.background =
                nftGradientHelpers?.gradient(
                    cardFullWidth.toFloat(),
                    currentTiltX,
                    currentTiltY
                )
            val colors = cardNft?.metadata?.mywalletCardColors ?: return@let
            setLabelColors(colors.first, colors.second, drawGradient = true)
            return
        } ?: run {
            shiningView.background = null
        }
        setLabelColors(Color.WHITE, Color.WHITE.colorWithAlpha(191), drawGradient = false)

        if (isShowingSkeletons) {
            updateSkeletonViewColors()
        }
    }

    fun onDestroy() {
        resetPress()
        stopSensorListening()
        artworkView.onSurfaceFrame = null
        balanceViewContainer.setHeroActive(false)
        balanceChangeLabel.setHeroActive(false)
        balanceView.onTotalWidthChanged = null
        if (this::balanceViewMaskWrapper.isInitialized) balanceViewMaskWrapper.onDestroy()
    }

    private fun startSensorListening() {
        if (android.os.Build.VERSION.SDK_INT >= 33 && cardNft?.isMyWalletCard != false) return
        if (isSensorListening ||
            !isAttachedToWindow ||
            headerMode != HomeHeaderView.Mode.Expanded ||
            mode != HomeHeaderView.Mode.Expanded ||
            isInGoneState || isOffScreen || isBalanceCollapsed || isAccountScrolling ||
            !isHomeVisible || areEffectsSuspended ||
            account == null
        ) {
            return
        }
        isSensorListening = true
        TiltSensorManager.addObserver(this)
    }

    private fun removeSensorAndPress(immediate: Boolean = true) {
        if (isSensorListening) {
            TiltSensorManager.removeObserver(this)
            isSensorListening = false
        }
        balanceViewContainer.setHeroTouch(null, null)
        balanceChangeLabel.setHeroTouch(null, null)
        pressInteraction.deactivate(animated = !immediate)
        // A returning press reports no poses, so the garland settles at once
        seasonalOverlayView.setCardTilt(0f, 0f)
    }

    private fun shouldAnimatePressReturn(): Boolean =
        isAttachedToWindow && isShown && hasWindowFocus() && isHomeVisible &&
            !areEffectsSuspended && isAccountScrolling && !isInGoneState &&
            WGlobalStorage.getAreAnimationsActive() && !WGlobalStorage.getIs3dCardDisabled() &&
            (
                android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.O ||
                    android.animation.ValueAnimator.areAnimatorsEnabled()
                ) &&
            context.getSystemService(android.os.PowerManager::class.java)?.isPowerSaveMode != true

    private fun shouldFadeOnScroll(): Boolean = isAccountScrolling && isHomeVisible && !isOffScreen

    private fun stopSensorListening(fadeOut: Boolean = false) {
        val wasActive = artworkView.effectsActive
        val retain = isAttachedToWindow && !areEffectsSuspended &&
            account != null && !isInGoneState
        artworkView.setEffectsActive(false, fadeOut = fadeOut, retainPausedSurface = retain)
        if (!wasActive) {
            removeSensorAndPress(immediate = !shouldAnimatePressReturn())
        }
    }

    // Drops the press at once, and the garland's tilt with it
    private fun resetPress() {
        pressInteraction.reset()
        seasonalOverlayView.setCardTilt(0f, 0f)
    }

    private fun updateCardEffects() {
        // Lets a stopped clock on the mint wand move again. A wand without a clock would only draw the card again.
        if (mintIcon.drawable is MintingWandDrawable) mintIcon.invalidate()
        // The garland stops where it is while the card is hidden, collapsed or scrolled
        seasonalOverlayView.isGarlandPaused = !isAttachedToWindow || isInGoneState || isOffScreen ||
            isAccountScrolling || !isHomeVisible || areEffectsSuspended ||
            mode == HomeHeaderView.Mode.Collapsed
        if (::balanceViewMaskWrapper.isInitialized) {
            balanceViewMaskWrapper.isHeld = isAccountScrolling
        }
        val privacyActive = isAttachedToWindow && isHomeVisible && !isInGoneState && !isOffScreen &&
            !isAccountScrolling && !areEffectsSuspended && account != null
        balanceViewContainer.setHeroActive(privacyActive)
        balanceChangeLabel.setHeroActive(privacyActive)
        if (isAttachedToWindow && !isInGoneState && !isOffScreen && !isBalanceCollapsed &&
            !isAccountScrolling && isHomeVisible && !areEffectsSuspended &&
            account != null && headerMode == HomeHeaderView.Mode.Expanded &&
            mode == HomeHeaderView.Mode.Expanded
        ) {
            artworkView.setEffectsActive(true)
        } else {
            stopSensorListening(fadeOut = shouldFadeOnScroll())
        }
    }

    // PUBLIC METHODS //////////////////////////////////////////////////////////////////////////////
    fun setupLayout(parentWidth: Int) {
        artworkView.motionReferenceWidth = (parentWidth - 26.dp).coerceAtLeast(0).toFloat()
        balanceView.containerWidth = parentWidth - 34.dp
        balanceViewContainer.contentView.maxAllowedWidth = balanceView.containerWidth
        balanceViewContainer.contentView.updateScale()
        balanceViewMaskWrapper.setupLayout(parentWidth = parentWidth)
        bottomViewContainer.updateLayoutParams { width = bottomViewContainerWidth(parentWidth) }
    }

    private fun bottomViewContainerWidth(parentWidth: Int): Int = max(240.dp, parentWidth - 100.dp)

    // An empty wallet has no daily change, so a zero is all it shows
    val showsOnlyZero: Boolean
        get() = balanceAmount?.signum() == 0 && balanceChangeTextLabel.text.isNullOrEmpty()

    fun updatePositions(
        balanceY: Float,
        zeroOffset: Float,
        expandProgress: Float,
        collapsedBalanceStyle: HomeHeaderView.CollapsedBalanceStyle?,
        collapsedStyleProgress: Float
    ) {
        // Scale placeholders proportionally to the card's actual size
        val cardWidth = this.layoutParams?.width ?: 36.dp
        val placeholderScale = (if (cardWidth > 0) cardWidth / 36f.dp else 1f).coerceAtMost(3f)
        if (placeholderScale != lastPlaceholderScale) {
            lastPlaceholderScale = placeholderScale
            miniPlaceholders.scaleX = placeholderScale
            miniPlaceholders.scaleY = placeholderScale
        }

        balanceViewContainer.y = balanceY + zeroOffset
        balanceSkeletonView.y = balanceY
        balanceChangeLabel.y = balanceY + 64.dp
        val cardHeight = layoutParams?.height ?: 0
        if (cardHeight > 0 && expandProgress > 0.9f && balanceChangeLabel.isVisible) {
            val changeHeight = balanceChangeLabel.height.takeIf { it > 0 } ?: 28.dp
            val bottomRowTop = cardHeight - 10.dp - bottomViewContainer.height
            val overlap = balanceChangeLabel.y + changeHeight + 4.dp - bottomRowTop
            if (overlap > 0) {
                val pillLift = overlap.coerceAtMost(20f.dp)
                balanceChangeLabel.y -= pillLift
                val overlapProgress = 10 * (expandProgress - 0.9f)
                val rest = lerp(0f, overlap - pillLift, overlapProgress)
                if (rest > 0) {
                    balanceViewContainer.y -= rest + lerp(0f, 8f.dp, overlapProgress)
                    balanceSkeletonView.y = balanceViewContainer.y
                    balanceChangeLabel.y -= rest
                }
            }
        }
        balanceChangeSkeletonView.y = balanceChangeLabel.y

        val primarySize = 36f + 16f * expandProgress
        val decimalsSize = 30f + 8f * expandProgress
        balanceView.setScale(
            lerp(
                primarySize,
                collapsedBalanceStyle?.primarySize ?: primarySize,
                collapsedStyleProgress
            ) / balanceView.primarySize,
            lerp(
                decimalsSize,
                collapsedBalanceStyle?.decimalsSize ?: decimalsSize,
                collapsedStyleProgress
            ) / balanceView.decimalsSize,
            (-2.5f).dp + 1f.dp * expandProgress +
                HomeHeaderView.BALANCE_DECIMALS_TOP_TABS_OFFSET * collapsedStyleProgress
        )
        balanceView.translationX = if (topTabsMode) 0f else 11f.dp * (1 - expandProgress)
        balanceViewContainer.contentView.updateScale()
    }

    fun updateBalanceChange(
        balance: Double?,
        balance24h: Double?,
        animated: Boolean,
        currency: MBaseCurrency = WalletCore.baseCurrency
    ): BalanceChange {
        // Open positions can leave either total at zero or less, as their equity can be: the signed difference tells a
        // gain from a loss, and a baseline of zero or less has no meaningful percent. An empty wallet shows no change.
        val isEmptyWallet = balance == 0.0 && balance24h == 0.0
        val changeValue = balance24h?.let { balance?.minus(it) }
            ?.takeIf { it.isFinite() && !isEmptyWallet }
        isBalanceChangePositive = changeValue != null && changeValue > 0
        val balanceChangeString = if (changeValue != null) {
            val balanceChangeValueString = changeValue.absoluteValue.toString(
                currency.decimalsCount,
                currency.sign,
                currency.decimalsCount,
                true
            )
            val balanceChangeSign = if (changeValue >= 0) "+$signSpace" else "-$signSpace"
            val balanceChangePercentString =
                if (balance24h <= 0) {
                    balanceChangeSign
                } else {
                    val balanceChangePercent =
                        kotlin.math.abs((changeValue / balance24h * 10000).roundToInt() / 100f)
                            .withLocalizedNumbers
                    "$balanceChangeSign$balanceChangePercent% · "
                }
            "\u202D$balanceChangePercentString$balanceChangeValueString"
        } else {
            null
        }
        updateBalanceChange(balanceChangeString, animated)
        return BalanceChange(balanceChangeString, isBalanceChangePositive)
    }

    fun openPortfolio() {
        val tabNav =
            (window.topNavigationController?.viewControllers?.firstOrNull() as? ITabsVC)
                ?.mainNavigationController
        if (tabNav != null) {
            tabNav.push(PortfolioVC(context))
        } else {
            window.navigationControllers.lastOrNull()?.push(PortfolioVC(context))
        }
    }

    private var appliedBalanceChangePositive: Boolean? = null

    fun updateBalanceChange(balanceChangeString: String?, animated: Boolean) {
        if (balanceChangeTextLabel.text.toString() == balanceChangeString.orEmpty() &&
            appliedBalanceChangePositive == isBalanceChangePositive
        ) {
            return
        }
        appliedBalanceChangePositive = isBalanceChangePositive
        balanceChangeLabel.animate().cancel()
        balanceChangeLabel.alpha = 1f
        balanceChangeTextLabel.text = balanceChangeString
        balanceChangeLabel.visibility =
            if (balanceChangeTextLabel.text.isNullOrEmpty()) INVISIBLE else VISIBLE
        applyBalanceChangeColors()
    }

    fun animateBalance(animateConfig: WBalanceView.AnimateConfig) {
        if (balanceAmount == null && animateConfig.amount != null) {
            if (animateConfig.animated) {
                fadeInBalanceContainer()
            } else {
                balanceViewContainer.animate().cancel()
                balanceViewContainer.alpha = 1f
            }
            showBalanceArrow(animateConfig.animated)
            hideSkeletons(animateConfig.animated)
        } else if (animateConfig.amount == null) {
            showSkeletons()
        }
        balanceAmount = animateConfig.amount
        balanceView.animateText(animateConfig)
        if (!showWalletNameInFooter) updateAddressLabel()
    }

    fun applyBalance(snapshot: BalanceSnapshot?, animated: Boolean): BalanceChange {
        val currency = snapshot?.currency ?: WalletCore.baseCurrency
        animateBalance(
            WBalanceView.AnimateConfig(
                amount = snapshot?.amount?.toBigInteger(currency.decimalsCount),
                decimals = currency.decimalsCount,
                currency = currency.sign,
                animated = animated,
                setInstantly = !animated,
                forceCurrencyToRight = currency == MBaseCurrency.RUB
            )
        )
        return updateBalanceChange(snapshot?.amount, snapshot?.amount24h, animated, currency)
    }

    fun showSkeletons() {
        if (isShowingSkeletons) return
        isShowingSkeletons = true
        balanceViewContainer.visibility = INVISIBLE
        balanceSkeletonView.visibility = VISIBLE
        balanceSkeletonView.alpha = 1f
        val showBalanceChangePlace = account?.isNew != true && balanceAmount != BigInteger.ZERO
        balanceChangeSkeletonView.isGone = !showBalanceChangePlace
        balanceChangeSkeletonView.alpha = 1f
        arrowImageView.visibility = INVISIBLE
        updateSkeletonViewColors()
    }

    fun hideSkeletons(animated: Boolean = true) {
        if (!animated) {
            isShowingSkeletons = false
            balanceViewContainer.visibility = VISIBLE
            balanceSkeletonView.animate().cancel()
            balanceChangeSkeletonView.animate().cancel()
            balanceSkeletonView.visibility = GONE
            balanceChangeSkeletonView.visibility = GONE
            return
        }
        if (!isShowingSkeletons) return
        isShowingSkeletons = false
        balanceViewContainer.visibility = VISIBLE
        balanceSkeletonView.fadeOut(onCompletion = {
            if (!isShowingSkeletons) {
                balanceSkeletonView.visibility = GONE
                balanceChangeSkeletonView.visibility = GONE
            }
        })
        if (balanceChangeSkeletonView.isVisible) balanceChangeSkeletonView.fadeOut()
    }

    fun getSkeletonViews(): List<View> = listOf(
        balanceSkeletonView,
        balanceChangeSkeletonView
    )

    fun setStatusViewState(value: UpdateStatusView.State, animated: Boolean) {
        if (statusViewState == value) return
        statusViewState = value
        updateContentAlpha(animated)
    }

    fun accountRenamed(accountName: String) {
        account?.name = accountName
        if (showWalletNameInFooter) {
            walletNameLabel.text = accountName
        }
    }

    // Called to update account
    private var shownAccountId: String? = null
    private var shownIsTemporary: Boolean? = null

    fun updateAccountData(account: MAccount?, initialBalance: BalanceSnapshot?) {
        if (showWalletNameInFooter) {
            val name = account?.name.orEmpty()
            // The same text would still draw the card again, and a swipe binds every card halfway
            if (walletNameLabel.text.toString() != name) walletNameLabel.text = name
        }
        if (account == null) {
            artworkView.setMotionOwner(null)
            shownAccountId = null
            shownIsTemporary = null
            this.account = null
            isGone = true
            updateGlareState()
            artworkView.setNft(null)
            updateCardEffects()
            return
        }
        if (shownAccountId == account.accountId && shownIsTemporary == account.isTemporary) {
            return
        }
        releasePress(immediate = true)
        balanceViewContainer.settleHero()
        balanceChangeLabel.settleHero()
        artworkView.setMotionOwner(account.accountId)
        shownAccountId = account.accountId
        shownIsTemporary = account.isTemporary
        this.account = account
        isGone = isInGoneState
        updateGlareState()
        updateCardEffects()
        if (!showWalletNameInFooter) {
            updateAddressLabel()
        }
        updateCardImage()
        updateMintIconVisibility()
        walletTypeView.configure(account)
        balanceAmount = null
        applyBalance(initialBalance, animated = false)
    }

    // Home keeps three card instances, and only the current one may carry the ids
    fun setTestViewIdsEnabled(isEnabled: Boolean) {
        balanceView.id = if (isEnabled) UIComponentsR.id.home_balance else NO_ID
        balanceChangeTextLabel.id = if (isEnabled) UIComponentsR.id.home_portfolio_pill else NO_ID
        walletNameLabel.id = if (isEnabled) UIComponentsR.id.home_wallet_name else NO_ID
        addressLabel.id = if (isEnabled) UIComponentsR.id.home_address else NO_ID
        seasonalOverlayView.isTestViewIdEnabled = isEnabled
    }

    fun updateCardImage() {
        cardNft =
            account?.accountId?.let { accountId ->
                NftStore.cardBackground(accountId)
            }
        nftGradientHelpers = cardNft?.let { NftGradientHelpers(it) }
        artworkView.setNft(cardNft, accountId = account?.accountId)
        updateTheme()

        if (cardNft == null) {
            if (ApplicationContextHolder.isGramWallet) {
                img.clear()
                img.isInvisible = true
            } else {
                img.isVisible = true
                img.set(
                    Content.ofUrl(
                        ImageRequestBuilder.newBuilderWithResourceId(
                            io.mywallet.app_air.uicomponents.R.drawable.img_card
                        ).sourceUri.toString()
                    )
                )
            }
            clippedContainer.setConstraints {
                allEdges(img)
            }
            shiningView.visibility = GONE
            return
        }
        img.isVisible = true
        shiningView.visibility =
            if (android.os.Build.VERSION.SDK_INT >= 33 &&
                cardNft?.isMyWalletCard == true
            ) {
                GONE
            } else {
                VISIBLE
            }
        img.set(Content.ofUrl(cardNft?.metadata?.cardImageUrl(false) ?: ""))
    }

    fun updateAddressLabel() {
        addressLabel.displayAddresses(
            account,
            WMultichainAddressLabel.walletExpandStyle,
            maxAddressesByBalance = footerTopLine?.maxAddressesByBalance
        )
    }

    fun updateSeasonalTheme() {
        seasonalOverlayView.updateSeasonalTheme()
    }

    var headerMode = HomeHeaderView.DEFAULT_MODE
        set(value) {
            field = value
            updateCardEffects()
        }
    var mode = HomeHeaderView.DEFAULT_MODE
        set(value) {
            if (field == value) return
            field = value
            applySurfaceDepth()
        }

    private var pressTiltX = 0f
    private var pressTiltY = 0f
    private var pressStrength = 0f
    private var particleTouchX = 0f
    private var particleTouchY = 0f
    private val playHitMatrix = Matrix()

    // Whether the current touch began on the garland, which then takes the whole of it
    private var isGarlandTouch = false

    // Whether the card hands that touch to the garland itself, past the views over it, rather
    // than through them, as it does when the garland took the touch down by itself
    private var isGarlandTouchDirect = false
    private val garlandHitPoint = FloatArray(2)

    // The scroll locks a garland touch holds, so neither the card carousel nor the tabs and the
    // lists around it take the drag over
    private val garlandScrollLockReleases = ArrayList<() -> Unit>()
    private val playHitPoint = FloatArray(2)
    var canBeginCardPlay: () -> Boolean = { true }
    val isCardPlaying: Boolean get() = pressInteraction.isPlaying

    private val pressInteraction by lazy {
        CardPressInteraction(
            host = this,
            surface = contentView,
            isAllowed = { artworkView.effectsActive && isShown && hasWindowFocus() },
            canBeginPlay = { x, y ->
                canBeginCardPlay() && !isAccountScrolling &&
                    !isPlayControlAt(this, x, y)
            },
            cancelChildTouch = {
                val now = SystemClock.uptimeMillis()
                val cancel = MotionEvent.obtain(now, now, MotionEvent.ACTION_CANCEL, 0f, 0f, 0)
                try {
                    super.dispatchTouchEvent(cancel)
                } finally {
                    cancel.recycle()
                }
            },
            onPlayTouch = { x, y ->
                particleTouchX = x
                particleTouchY = y
                updateParticleTouch()
            },
            onPlayBegan = {
                Haptics.playCardHold(this)
                updateParticleTouch()
                updateSurfaceFlattening()
            },
            onPose = { x, y, strength ->
                pressTiltX = x
                pressTiltY = y
                pressStrength = strength
                // A press takes the side under the finger away from the viewer, in screen axes
                seasonalOverlayView.setCardTilt(x, y)
                artworkView.setLightTilt(currentTiltX + x, currentTiltY + y, strength)
                val angle = Math.PI / 15
                val rx = kotlin.math.asin((x * kotlin.math.sin(angle)).coerceIn(-1.0, 1.0))
                updateParticleTouch()
                artworkView.updateShinePressStrength(
                    strength,
                    (rx / angle).toFloat(),
                    (
                        kotlin.math.asin(
                            (y * kotlin.math.sin(angle) / kotlin.math.cos(rx)).coerceIn(-1.0, 1.0)
                        ) /
                            angle
                        ).toFloat()
                )
            }
        )
    }

    private val carouselTransform = CardCarouselTransform()
    private var carouselPosition = 0f
    private var carouselEnabled = false
    private var carouselEdgeCorrection = 0f
    private var carouselWidth = -1
    private var carouselHeight = -1
    fun setCarouselPosition(position: Float, enabled: Boolean): Float {
        val targetWidth = layoutParams?.width?.takeIf { it > 0 } ?: width
        val targetHeight = layoutParams?.height?.takeIf { it > 0 } ?: height
        if (carouselPosition == position && carouselEnabled == enabled &&
            carouselWidth == targetWidth && carouselHeight == targetHeight
        ) {
            return carouselEdgeCorrection
        }
        carouselWidth = targetWidth
        carouselHeight = targetHeight
        carouselPosition = position
        carouselEnabled = enabled
        updateCarouselTransform(targetWidth, targetHeight)
        invalidate()
        return carouselEdgeCorrection
    }

    private fun updateCarouselTransform(width: Int, height: Int) {
        carouselEdgeCorrection = carouselTransform.update(
            carouselPosition.toDouble(),
            width.toDouble(),
            height.toDouble(),
            carouselEnabled
        ).toFloat()
        updateSurfaceFlattening()
    }

    // From the first tilt under a finger, which may start a swipe. A card that the finger rests on and plays with draws
    // as it is, since a layer in perspective shows its text a bit softer.
    private fun updateSurfaceFlattening() {
        val isInCarousel = isAccountScrolling || !carouselTransform.projection.isIdentity
        val isPressed = contentView.isTilted && !pressInteraction.isPlaying
        surfaceContainer.isFlattened = isInCarousel || isPressed
        // The art stands still in the carousel. Art over the edges stays out of the layer, except on a card that the
        // carousel fades: the system would draw the whole card into a layer there, and cut the art too.
        surfaceContainer.isArtFlattened = isInCarousel && (alpha < 1f || !hasArtOverTopEdge)
    }

    override fun setAlpha(alpha: Float) {
        super.setAlpha(alpha)
        updateSurfaceFlattening()
    }

    // A card that draws as one layer needs no buffer of its own for its alpha
    override fun hasOverlappingRendering(): Boolean = !surfaceContainer.isSingleLayer

    /** Whether art shows over the top edge of the card */
    val hasArtOverTopEdge: Boolean
        get() = seasonalOverlayView.isOverTopEdge || promoOverlayView.isVisible

    override fun dispatchDraw(canvas: Canvas) {
        val save = canvas.save()
        canvas.concat(carouselTransform.projection)
        super.dispatchDraw(canvas)
        canvas.restoreToCount(save)
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (carouselTransform.projection.isIdentity) return dispatchCardTouch(ev)
        val mapped = MotionEvent.obtain(ev)
        return try {
            mapped.transform(carouselTransform.inverse)
            dispatchCardTouch(mapped)
        } finally {
            mapped.recycle()
        }
    }

    private fun dispatchCardTouch(ev: MotionEvent): Boolean {
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) {
            releaseGarlandTouch()
            if (isGarlandAtCardPoint(ev.x, ev.y)) beginGarlandTouch(ev, isDirect = true)
        }
        // A touch that begins on the garland is the card's to the end, whatever the garland makes
        // of it: the card neither tilts nor presses under it, and no swipe between the cards or
        // the tabs or scroll of the page takes it over
        if (isGarlandTouch) {
            if (isGarlandTouchDirect) dispatchToGarland(ev) else super.dispatchTouchEvent(ev)
            if (ev.actionMasked == MotionEvent.ACTION_UP ||
                ev.actionMasked == MotionEvent.ACTION_CANCEL
            ) {
                releaseGarlandTouch()
            } else {
                parent?.requestDisallowInterceptTouchEvent(true)
            }
            return true
        }
        if (ev.actionMasked == MotionEvent.ACTION_DOWN ||
            ev.actionMasked == MotionEvent.ACTION_MOVE
        ) {
            particleTouchX = ev.x
            particleTouchY = ev.y
        }
        val wasPlaying = pressInteraction.isPlaying
        val observed = pressInteraction.observe(ev)
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE -> {
                artworkView.observeSurfaceTouch(
                    2f * ev.x / width - 1f,
                    2f * ev.y / height - 1f,
                    ev.actionMasked == MotionEvent.ACTION_DOWN
                )
                updateParticleTouch()
            }

            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_UP -> {
                balanceViewContainer.setHeroTouch(null, null)
                balanceChangeLabel.setHeroTouch(null, null)
            }
        }
        if (ev.actionMasked == MotionEvent.ACTION_UP ||
            ev.actionMasked == MotionEvent.ACTION_CANCEL
        ) {
            artworkView.releaseShine(ev.actionMasked == MotionEvent.ACTION_CANCEL)
        }
        if (wasPlaying || pressInteraction.isPlaying) return true
        val handled = super.dispatchTouchEvent(ev)
        // The garland took a touch that the check above missed: it is the garland's alone from now
        if (ev.actionMasked == MotionEvent.ACTION_DOWN && seasonalOverlayView.isGarlandTouched) {
            beginGarlandTouch(ev, isDirect = false)
            releasePress(immediate = true, cancelled = true)
            return true
        }
        return handled || observed
    }

    private fun updateParticleTouch() {
        if (!pressInteraction.isPlaying) {
            balanceViewContainer.setHeroTouch(null, null)
            balanceChangeLabel.setHeroTouch(null, null)
            return
        }
        contentView.mapHostPoint(
            particleTouchX - contentView.x,
            particleTouchY - contentView.y,
            playHitPoint
        )
        val dx = surfaceContainer.x + clippedContainer.x + surfaceLightX * (3.5f * 1.1f).dp
        val dy = surfaceContainer.y + clippedContainer.y + surfaceLightY * (3.5f * 1.1f).dp
        balanceViewContainer.setHeroTouch(
            playHitPoint[0] - balanceViewContainer.x - dx,
            playHitPoint[1] - balanceViewContainer.y - dy
        )
        balanceChangeLabel.setHeroTouch(
            playHitPoint[0] - balanceChangeLabel.x - dx,
            playHitPoint[1] - balanceChangeLabel.y - dy
        )
    }

    private fun isPlayControlAt(view: View, x: Float, y: Float): Boolean {
        if (view.isLongClickable || view is Button || view is ImageButton ||
            (view is WMultichainAddressLabel && view.onLongPressChain != null) ||
            view === mintIcon
        ) {
            return true
        }
        if (view !is ViewGroup) return false
        for (index in view.childCount - 1 downTo 0) {
            val child = view.getChildAt(index)
            if (child.visibility != VISIBLE || child.alpha <= 0f) continue
            // The seasonal overlay covers the whole card over the balance but takes only the
            // touches on the garland's parts, which never reach the press, so the controls
            // under it decide
            if (child === seasonalOverlayView) continue
            playHitPoint[0] = x + view.scrollX - child.left
            playHitPoint[1] = y + view.scrollY - child.top
            if (child === contentView) {
                contentView.mapHostPoint(playHitPoint[0], playHitPoint[1], playHitPoint)
            }
            if (!child.matrix.isIdentity && child.matrix.invert(playHitMatrix)) {
                playHitMatrix.mapPoints(playHitPoint)
            }
            val childX = playHitPoint[0]
            val childY = playHitPoint[1]
            if (childX >= 0f && childX < child.width && childY >= 0f && childY < child.height) {
                // The promotion's artwork covers the whole card but only its mascot opens the
                // promotion, so elsewhere the controls under it decide, as on iOS
                if (child === promoOverlayView) {
                    if (promoOverlayView.isMascotAt(childX, childY)) return true
                    continue
                }
                return isPlayControlAt(child, childX, childY)
            }
        }
        return false
    }

    /** Whether a touch at this point of the card, in its own coordinates, goes to the garland */
    fun isGarlandTouchAt(x: Float, y: Float): Boolean {
        if (!isShown || alpha <= 0f) return false
        if (carouselTransform.projection.isIdentity) return isGarlandAtCardPoint(x, y)
        playHitPoint[0] = x
        playHitPoint[1] = y
        carouselTransform.inverse.mapPoints(playHitPoint)
        return isGarlandAtCardPoint(playHitPoint[0], playHitPoint[1])
    }

    // Takes a point past the carousel projection, as the touch has it in [dispatchCardTouch]
    private fun isGarlandAtCardPoint(x: Float, y: Float): Boolean {
        if (mode == HomeHeaderView.Mode.Collapsed) return false
        // The promotion's mascot lies under the garland but opens the promotion
        if (promoOverlayView.isVisible && promoOverlayView.alpha > 0f &&
            mapDown(promoOverlayView, x, y, garlandHitPoint) &&
            promoOverlayView.isMascotAt(garlandHitPoint[0], garlandHitPoint[1])
        ) {
            return false
        }
        val garland = mapToGarland(x, y, garlandHitPoint) ?: return false
        var view: View = garland
        while (view !== this) {
            if (view.visibility != VISIBLE || view.alpha <= 0f) return false
            view = view.parent as? View ?: return false
        }
        return garland.isGarlandAt(garlandHitPoint[0], garlandHitPoint[1])
    }

    // Takes the touch for the garland and keeps the card carousel, the tabs and the lists around
    // the card from taking it over. A scroll lock that is refused, as while the tabs settle, takes
    // neither the touch nor the other locks away, since the carousel and the tabs ask
    // [GarlandTouch] before they take a drag over.
    private fun beginGarlandTouch(ev: MotionEvent, isDirect: Boolean) {
        isGarlandTouch = true
        isGarlandTouchDirect = isDirect
        GarlandTouch.begin(ev.downTime)
        var ancestor = parent
        while (ancestor is View) {
            if (ancestor is ScrollLockHost) {
                ancestor.acquireScrollLock()?.let { garlandScrollLockReleases.add(it) }
            }
            ancestor = ancestor.parent
        }
        parent?.requestDisallowInterceptTouchEvent(true)
    }

    private fun releaseGarlandTouch() {
        if (isGarlandTouch) GarlandTouch.end()
        isGarlandTouch = false
        isGarlandTouchDirect = false
        garlandScrollLockReleases.forEach { it() }
        garlandScrollLockReleases.clear()
    }

    // Hands the touch to the garland at the point under its first finger, the one the garland
    // follows, whatever lies over the garland and wherever the finger goes
    private fun dispatchToGarland(ev: MotionEvent) {
        val garland = mapToGarland(ev.getX(0), ev.getY(0), garlandHitPoint) ?: return
        val mapped = MotionEvent.obtain(ev)
        try {
            mapped.offsetLocation(garlandHitPoint[0] - ev.getX(0), garlandHitPoint[1] - ev.getY(0))
            garland.dispatchTouchEvent(mapped)
        } finally {
            mapped.recycle()
        }
    }

    // Maps a point of the card onto the garland, or gives null when the card has no garland
    private fun mapToGarland(x: Float, y: Float, out: FloatArray): NewYearGarlandView? {
        val garland = seasonalOverlayView.garlandView ?: return null
        return garland.takeIf { mapDown(it, x, y, out) }
    }

    // Maps a point of the card onto a view inside it the way a touch goes down to it, past the
    // bounds of the views on the way
    private fun mapDown(target: View, x: Float, y: Float, out: FloatArray): Boolean {
        out[0] = x
        out[1] = y
        var group: ViewGroup = this
        while (true) {
            var child: View = target
            while (child.parent !== group) child = child.parent as? View ?: return false
            out[0] += group.scrollX - child.left
            out[1] += group.scrollY - child.top
            if (!child.matrix.isIdentity && child.matrix.invert(playHitMatrix)) {
                playHitMatrix.mapPoints(out)
            }
            if (child === contentView) contentView.mapHostPoint(out[0], out[1], out)
            if (child === target) return true
            group = child as? ViewGroup ?: return false
        }
    }

    internal fun releasePress(immediate: Boolean = false, cancelled: Boolean = false) {
        balanceViewContainer.setHeroTouch(null, null)
        balanceChangeLabel.setHeroTouch(null, null)
        artworkView.releaseShine(cancelled || immediate)
        if (immediate) {
            resetPress()
        } else {
            pressInteraction.release(cancelled)
        }
    }

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean =
        mode == HomeHeaderView.Mode.Collapsed || super.onInterceptTouchEvent(ev)

    fun expand(animated: Boolean) {
        if (mode == HomeHeaderView.Mode.Expanded) return
        mode = HomeHeaderView.Mode.Expanded
        updateContentAlpha(animated)
        if (animated) {
            miniPlaceholders.fadeOut(AnimationConstants.INSTANT_ANIMATION)
            shiningView.fadeIn(AnimationConstants.VERY_QUICK_ANIMATION)
            seasonalOverlayView.fadeIn(AnimationConstants.VERY_QUICK_ANIMATION)
            if (promoOverlayView.isVisible) {
                promoOverlayView.fadeIn(AnimationConstants.VERY_QUICK_ANIMATION)
            }
        } else {
            miniPlaceholders.alpha = 0f
            shiningView.alpha = 1f
            seasonalOverlayView.alpha = 1f
            promoOverlayView.alpha = if (promoOverlayView.isVisible) 1f else 0f
        }
        updateCardEffects()
    }

    fun collapse(animated: Boolean) {
        if (mode == HomeHeaderView.Mode.Collapsed) return
        stopSensorListening()
        mode = HomeHeaderView.Mode.Collapsed
        updateCardEffects()
        updateContentAlpha(animated)
        if (animated) {
            miniPlaceholders.alpha = 0f
            miniPlaceholders.fadeIn(AnimationConstants.VERY_QUICK_ANIMATION)
            shiningView.fadeOut(AnimationConstants.VERY_QUICK_ANIMATION)
            seasonalOverlayView.fadeOut(AnimationConstants.VERY_QUICK_ANIMATION)
            if (promoOverlayView.isVisible) {
                promoOverlayView.fadeOut(AnimationConstants.VERY_QUICK_ANIMATION)
            }
        } else {
            miniPlaceholders.alpha = 1f
            shiningView.alpha = 0f
            seasonalOverlayView.alpha = 0f
            promoOverlayView.alpha = 0f
        }
    }

    var currentRadius = -1f
    fun setRoundingParam(radius: Float) {
        artworkView.surfaceRadius = radius
        if (this.currentRadius == radius) return
        this.currentRadius = radius
        clippedContainer.setBackgroundColor(Color.TRANSPARENT, radius, true)
        seasonalOverlayView.cornerRadius = radius
        img.setBackgroundColor(Color.TRANSPARENT, radius, true)
        img.defaultRounding = Content.Rounding.Radius(radius)
        shiningView.radius = radius
    }

    fun updateMintIconVisibility() {
        val accountId = account?.accountId
        val eligible = account?.network?.isMainnet == true &&
            account?.isViewOnly == false &&
            !ConfigStore.isRestricted(RestrictedFeature.NFT_PURCHASE)
        val hasCardsOrMinting = accountId != null &&
            (WGlobalStorage.getCardsInfo(accountId) != null || NftStore.isCardMinting(accountId))
        mintIcon.isGone = !(eligible && hasCardsOrMinting)
        updateMintIconImage()
    }

    private var mintIconState: Pair<Boolean, Int>? = null
    private val mintIconVisibleRect = Rect()

    /** The wand, with a clock while the card mints, as on web */
    private fun updateMintIconImage() {
        val color = _secondaryColor ?: return
        val isMinting = account?.accountId?.let(NftStore::isCardMinting) == true
        // A new drawable would restart the clock's hands
        if (mintIconState == (isMinting to color)) return
        mintIconState = isMinting to color
        val wand = context.requireDrawableCompat(
            if (isMinting) R.drawable.ic_mint_loading else R.drawable.ic_mint
        ).mutate()
        mintIcon.setImageDrawable(
            if (isMinting) {
                MintingWandDrawable(wand, color, ::isMintClockRunning)
            } else {
                wand.apply { setTint(color) }
            }
        )
    }

    private fun isMintClockRunning(): Boolean = isAttachedToWindow && isHomeVisible &&
        !areEffectsSuspended && !isInGoneState && !isOffScreen &&
        mode != HomeHeaderView.Mode.Collapsed && mintIcon.alpha > 0f &&
        mintIcon.isShown && mintIcon.getGlobalVisibleRect(mintIconVisibleRect) &&
        WGlobalStorage.getAreAnimationsActive() &&
        (
            android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.O ||
                android.animation.ValueAnimator.areAnimatorsEnabled()
            ) &&
        context.getSystemService(android.os.PowerManager::class.java)?.isPowerSaveMode != true

    fun updatePromotion() {
        promoOverlayView.updatePromotion(account?.accountId)
    }

    fun viewWillDisappear() {
        isHomeVisible = false
        updateCardEffects()
        balanceView.interruptAnimation()
    }

    fun viewWillAppear() {
        isHomeVisible = true
        updateCardEffects()
    }

    fun setEffectsSuspended(suspended: Boolean) {
        if (areEffectsSuspended == suspended) return
        areEffectsSuspended = suspended
        updateCardEffects()
        updateGlareState()
    }

    fun updateActionsTransformProgress(progress: Float) {
        updateActionsAlpha(progress)
    }

    // PRIVATE METHODS /////////////////////////////////////////////////////////////////////////////
    private var lastPlaceholderScale = -1f
    private var lastActionsAlpha = -1f
    private fun updateActionsAlpha(actionsAlpha: Float) {
        if (actionsAlpha == lastActionsAlpha) return
        // An alpha change alone does not redraw the icon, so the stopped clock would not move again
        if (lastActionsAlpha == 0f) mintIcon.invalidate()
        lastActionsAlpha = actionsAlpha
        footerLabel.alpha = actionsAlpha
        mintIcon.alpha = actionsAlpha
        walletTypeView.alpha = actionsAlpha
    }

    private var isBalanceChangePositive = false
    private var _primaryColor: Int? = null
    private var _secondaryColor: Int? = null
    private var _drawGradient: Boolean? = null
    private fun applyMaskColors(primaryColor: Int) {
        balanceViewMaskWrapper.setupColors(
            intArrayOf(
                primaryColor.colorWithAlpha(77),
                primaryColor.colorWithAlpha(179),
                primaryColor.colorWithAlpha(77)
            )
        )
    }

    private fun setLabelColors(primaryColor: Int, secondaryColor: Int, drawGradient: Boolean) {
        if (_primaryColor == primaryColor &&
            _secondaryColor == secondaryColor &&
            _drawGradient == drawGradient
        ) {
            return
        }
        _primaryColor = primaryColor
        _secondaryColor = secondaryColor
        _drawGradient = drawGradient
        // Dark labels stand on a light card
        seasonalOverlayView.isOnLightCard = ColorUtils.calculateLuminance(primaryColor) < 0.5
        if (::balanceViewMaskWrapper.isInitialized) {
            applyMaskColors(primaryColor)
        }
        balanceViewContainer.maskView.foregroundColor = primaryColor
        balanceViewContainer.setHeroColors(
            primaryColor,
            if (drawGradient) secondaryColor else primaryColor
        )
        balanceChangeLabel.maskView.foregroundColor =
            cardNft?.metadata?.overlayLabelBackground ?: secondaryColor
        hiddenBalanceDrawable?.apply {
            setTint(primaryColor)
            alpha = 128
        }
        balanceView.alpha = 1f
        balanceView.updateColors(primaryColor, secondaryColor, drawGradient)
        arrowDownDrawable?.setTint(secondaryColor)
        footerLabel.setTextColor(primaryColor, secondaryColor, drawGradient)
        if (showWalletNameInFooter) {
            walletNameQrDrawable.setTint(secondaryColor)
        } else {
            updateAddressLabel()
        }
        miniPlaceholders.setColor(primaryColor)
        updateMintIconImage()
        cardNft?.metadata?.overlayLabelBackground?.let { it ->
            walletTypeView.setColor(
                it.colorWithAlpha(25),
                it.colorWithAlpha(204)
            )
        } ?: run {
            walletTypeView.setColor(
                secondaryColor.colorWithAlpha(41),
                secondaryColor.colorWithAlpha(191)
            )
        }
        applyBalanceChangeColors()
    }

    private fun applyBalanceChangeColors() {
        cardNft?.metadata?.overlayLabelBackground?.let { it ->
            balanceChangeTextLabel.setTextColor(it.colorWithAlpha(204))
            balanceChangeChevron?.setTint(it.colorWithAlpha(204))
            balanceChangeBlurView.setTintOverlayColor(it.colorWithAlpha(12))
            balanceChangeBlurView.noBlurColor = it.colorWithAlpha(25)
        } ?: run {
            val secondaryColor = _secondaryColor ?: Color.WHITE.colorWithAlpha(191)
            balanceChangeTextLabel.setTextColor(secondaryColor.colorWithAlpha(191))
            balanceChangeChevron?.setTint(secondaryColor.colorWithAlpha(191))
            balanceChangeBlurView.setTintOverlayColor(secondaryColor.colorWithAlpha(20))
            balanceChangeBlurView.noBlurColor = secondaryColor.colorWithAlpha(41)
        }
        balanceChangeTextLabel.setBackgroundColor(Color.TRANSPARENT, 13f.dp)
        if (isBalanceChangePositive && cardNft == null) {
            val positiveColor = WColor.PositiveBalance.color
            balanceChangeTextLabel.setTextColor(positiveColor)
            balanceChangeChevron?.setTint(positiveColor)
        }
        balanceChangeLabel.setHeroColors(balanceChangeTextLabel.currentTextColor)
    }

    private fun updateSkeletonViewColors() {
        balanceSkeletonView.setBackgroundColor(
            Color.WHITE.colorWithAlpha(25),
            8f.dp
        )
        balanceChangeSkeletonView.setBackgroundColor(
            Color.WHITE.colorWithAlpha(25),
            14f.dp
        )
    }

    private fun fadeInBalanceContainer() {
        balanceViewContainer.alpha = 0f
        balanceViewContainer.fadeIn(AnimationConstants.VERY_QUICK_ANIMATION)
    }

    fun showBalanceArrow(animated: Boolean) {
        if (arrowImageView.isInvisible) {
            arrowImageView.visibility = VISIBLE
            if (animated) arrowImageView.fadeIn(AnimationConstants.VERY_QUICK_ANIMATION)
        }
    }

    private fun updateGlareState() {
        if (!::balanceViewMaskWrapper.isInitialized) return
        balanceViewMaskWrapper.isAnimationAllowed =
            !isGone && !isOffScreen && !isBalanceCollapsed && !areEffectsSuspended
    }

    private var currentAlpha = 1f
    private fun updateContentAlpha(animated: Boolean = true) {
        contentView.animate().cancel()
        if (mode == HomeHeaderView.Mode.Collapsed && !keepCollapsedCardVisible) {
            // Card view may be above stateView, so hide it if required
            when (statusViewState) {
                UpdateStatusView.State.WaitingForNetwork, UpdateStatusView.State.Updating -> {
                    if (currentAlpha > 0f) {
                        currentAlpha = 0f
                        if (animated) {
                            contentView.fadeOut()
                        } else {
                            contentView.alpha = 0f
                        }
                    }
                }

                else ->
                    if (currentAlpha < 1f) {
                        currentAlpha = 1f
                        if (animated) {
                            contentView.fadeIn()
                        } else {
                            contentView.alpha = 1f
                        }
                    }
            }
        } else {
            if (currentAlpha < 1f) {
                currentAlpha = 1f
                if (animated) {
                    contentView.fadeIn()
                } else {
                    contentView.alpha = 1f
                }
            }
        }
    }

    private fun balanceViewContainerTapped(
        backdropStyle: WMenuPopup.BackdropStyle = WMenuPopup.BackdropStyle.Transparent
    ) {
        presentBaseCurrencyPopup(
            anchor = balanceViewContainer.contentView,
            windowBackgroundStyle = BackgroundStyle.Cutout.fromView(
                this@WalletCardView,
                roundRadius = EXPANDED_RADIUS.dp.toFloat(),
                verticalOffset = (-0.5f).dp.roundToInt()
            ),
            backdropStyle = backdropStyle
        )
    }

    fun presentBaseCurrencyPopup(
        anchor: View,
        windowBackgroundStyle: BackgroundStyle,
        backdropStyle: WMenuPopup.BackdropStyle = WMenuPopup.BackdropStyle.Transparent
    ) {
        val account = account ?: return
        WMenuPopup.present(
            anchor,
            listOf(
                MBaseCurrency.USD,
                MBaseCurrency.EUR,
                MBaseCurrency.RUB,
                MBaseCurrency.CNY,
                MBaseCurrency.BTC,
                MBaseCurrency.TON
            ).map {
                val totalBalance =
                    BalanceStore.calcTotalBalanceInBaseCurrency(account.accountId, it)
                WMenuPopup.Item(
                    WMenuPopup.Item.Config.SelectableItem(
                        title = it.currencyName,
                        subtitle = totalBalance?.let { balance -> formatMenuBalance(balance, it) },
                        isSelected = WalletCore.baseCurrency.currencySymbol == it.currencySymbol
                    ),
                    false
                ) {
                    WalletCore.setBaseCurrency(newBaseCurrency = it.currencyCode) { _, _ -> }
                    WidgetsConfigurations.reloadWidgets(context)
                }
            },
            centerHorizontally = true,
            yOffset = (-6).dp,
            popupWidth = 225.dp,
            positioning = WMenuPopup.Positioning.BELOW,
            windowBackgroundStyle = windowBackgroundStyle,
            backdropStyle = backdropStyle

        )
    }

    // A balance below one rounding step of its currency, such as $0.40, keeps two significant
    // digits instead of zero
    private fun formatMenuBalance(
        balance: BalanceStore.TotalBalanceResult,
        currency: MBaseCurrency
    ): String? {
        val rate = TokenStore.currencyRates?.get(currency.currencyCode)
        val rounded = rate?.let { currency.roundBalance(usd = balance.totalUsd, rate = it) }
            ?: return balance.total.toString(
                decimals = 9,
                currency = currency.sign,
                currencyDecimals = 9,
                smartDecimals = true,
                rounding = RoundingMode.DOWN
            )
        return rounded.unscaledValue().toString(
            decimals = currency.amountDecimals,
            currency = currency.sign,
            currencyDecimals = currency.amountDecimals,
            showPositiveSign = false
        )
    }

    fun copyFirstAddress() {
        account?.displayedChains()?.firstOrNull()?.let {
            val chain = MBlockchain.valueOfOrNull(it.key) ?: return
            copyAccountToClipboard(it.value, chain)
        }
    }

    private fun copyAccountToClipboard(account: AccountChain, chain: MBlockchain) {
        if (!ClipboardHelpers.copyToClipboard(context, "", account.domain ?: account.address)) {
            return
        }
        val text = if (account.domain != null) {
            LocaleController.getString("%chain% Domain Copied")
                .replace("%chain%", chain.displayName)
        } else {
            LocaleController.getString("%chain% Address Copied")
                .replace("%chain%", chain.displayName)
        }
        Haptics.play(this, HapticType.LIGHT_TAP)
        ToastHelper.showCopied(context, text)
    }

    private fun copyAddressToClipboard(address: String, chain: MBlockchain) {
        if (!ClipboardHelpers.copyToClipboard(context, "", address)) {
            return
        }
        val text = LocaleController.getString("%chain% Address Copied")
            .replace("%chain%", chain.displayName)
        Haptics.play(this, HapticType.LIGHT_TAP)
        ToastHelper.showCopied(context, text)
    }

    private fun makeChainIconStackDrawable(chains: List<MBlockchain>): BitmapDrawable {
        val width = 36.dp
        val outerIconSize = 19.dp
        val innerIconSize = 17.dp
        val iconInset = (outerIconSize - innerIconSize) / 2f
        val spacing = (width - outerIconSize) / 2f
        val stackWidth = outerIconSize + spacing * (chains.size - 1).coerceAtLeast(0)
        val startX = (width - stackWidth) / 2f
        val bitmap = createBitmap(width, outerIconSize).apply {
            density = resources.displayMetrics.densityDpi
        }
        val canvas = Canvas(bitmap)
        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = WColor.ThumbBackground.color
        }
        chains.forEachIndexed { index, chain ->
            val left = startX + index * spacing
            canvas.drawCircle(
                left + outerIconSize / 2f,
                outerIconSize / 2f,
                outerIconSize / 2f,
                borderPaint
            )
            context.getDrawableCompat(chain.icon)?.apply {
                val checkpoint = canvas.save()
                canvas.translate(left + iconInset, iconInset)
                setBounds(0, 0, innerIconSize, innerIconSize)
                draw(canvas)
                canvas.restoreToCount(checkpoint)
            }
        }
        return bitmap.toDrawable(resources)
    }

    fun openAddressMenu(anchorView: View? = null) {
        val currentAccount = account ?: return
        val anchor = anchorView ?: footerLabel
        val location = anchor.getLocationInWindow()

        lateinit var popup: IPopup
        val menuWidth = 276.dp
        val trailingDirection = if (LocaleController.isRTL) -1f else 1f
        val trailingLayoutDirection = if (LocaleController.isRTL) {
            LAYOUT_DIRECTION_RTL
        } else {
            LAYOUT_DIRECTION_LTR
        }

        fun makeAddressActionButton(icon: Int, tintColor: WColor, onClick: (() -> Unit)? = null) =
            object : AppCompatImageView(contentView.context), WThemedView {
                init {
                    updateTheme()
                    onClick?.let { action ->
                        setOnClickListener { action() }
                    }
                }

                override val isTinted = true
                override fun updateTheme() {
                    val drw = context.getDrawableCompat(icon)
                    drw?.setTint(tintColor.color)
                    setImageDrawable(drw)
                    background = onClick?.let {
                        WRippleDrawable.create(14f.dp).apply {
                            rippleColor = WColor.SecondaryBackground.color
                        }
                    }
                }

                override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                    super.onMeasure(28.dp.exactly, 28.dp.exactly)
                }
            }

        fun openReceive(chain: MBlockchain) {
            popup.dismiss()
            val receiveVC = ReceiveVC.createIfAvailable(context, chain) ?: return
            val navVC = WNavigationController(
                window,
                WNavigationController.PresentationConfig.PreferredFullScreen
            )
            navVC.setRoot(receiveVC)
            window.present(navVC)
        }

        fun makeAddressActionsView(chain: MBlockchain, accountChain: AccountChain) =
            WLinearLayout(contentView.context, LinearLayout.HORIZONTAL).apply {
                gravity = Gravity.CENTER_VERTICAL
                layoutDirection = trailingLayoutDirection
                addView(
                    makeAddressActionButton(R.drawable.ic_copy, WColor.SecondaryText) {
                        copyAddressToClipboard(accountChain.address, chain)
                        popup.dismiss()
                    }.apply {
                        id = UIComponentsR.id.address_copy
                    }
                )
                addView(
                    makeAddressActionButton(R.drawable.ic_qr_thin, WColor.Tint) {
                        openReceive(chain)
                    }.apply {
                        id = UIComponentsR.id.address_qr
                        contentDescription = LocaleController.getString("Receive")
                    },
                    LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                        marginStart = 8.dp
                    }
                )
                translationX = trailingDirection * 4f.dp
            }

        fun makeDomainAddressActionsView(chain: MBlockchain, accountChain: AccountChain): View {
            val arrowView = makeAddressActionButton(
                R.drawable.ic_menu_arrow_right,
                WColor.PrimaryLightText
            ).apply {
                scaleX = trailingDirection
            }
            val qrView = makeAddressActionButton(R.drawable.ic_qr_thin, WColor.Tint) {
                openReceive(chain)
            }.apply {
                id = UIComponentsR.id.address_qr
                contentDescription = LocaleController.getString("Receive")
            }
            return object :
                WLinearLayout(contentView.context, LinearLayout.HORIZONTAL),
                WMenuPopupExpandableTrailingView {
                init {
                    gravity = Gravity.CENTER_VERTICAL
                    layoutDirection = trailingLayoutDirection
                    clipChildren = false
                    clipToPadding = false
                    addView(arrowView)
                    addView(
                        qrView,
                        LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                            marginStart = 8.dp
                        }
                    )
                    translationX = trailingDirection * 4f.dp
                    setSubmenuExpansionProgress(0f)
                }

                override fun setSubmenuExpansionProgress(progress: Float) {
                    val safeProgress = progress.coerceIn(0f, 1f)
                    arrowView.rotation = trailingDirection * 90f * safeProgress
                    arrowView.translationX = trailingDirection * 36f.dp * safeProgress
                    qrView.alpha = 1f - safeProgress
                    qrView.translationX = trailingDirection * 4f.dp * safeProgress
                    qrView.isClickable = safeProgress == 0f
                    qrView.importantForAccessibility = if (safeProgress == 0f) {
                        IMPORTANT_FOR_ACCESSIBILITY_YES
                    } else {
                        IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                    }
                }
            }
        }

        fun makeCopyActionView(onCopy: () -> Unit) =
            WLinearLayout(contentView.context, LinearLayout.HORIZONTAL).apply {
                gravity = Gravity.CENTER_VERTICAL
                layoutDirection = trailingLayoutDirection
                addView(
                    makeAddressActionButton(R.drawable.ic_copy, WColor.SecondaryText) {
                        onCopy()
                        popup.dismiss()
                    }
                )
                translationX = trailingDirection * 4f.dp
            }

        fun makeCopyItem(value: String, type: String, onCopy: () -> Unit) = WMenuPopup.Item(
            WMenuPopup.Item.Config.Item(
                icon = null,
                title = value,
                subtitle = LocaleController.getString(type),
                trailingViewProvider = { makeCopyActionView(onCopy) }
            ),
            false
        ) {
            onCopy()
        }

        fun makeAddressItem(chain: MBlockchain, accountChain: AccountChain): WMenuPopup.Item {
            val domain = accountChain.domain?.trim()?.takeIf { it.isNotEmpty() }
            val subItems = domain?.let {
                listOf(
                    makeCopyItem(it, "Domain") {
                        copyAccountToClipboard(accountChain.copy(domain = it), chain)
                    },
                    makeCopyItem(accountChain.address.trimAddress(12), "Address") {
                        copyAddressToClipboard(accountChain.address, chain)
                    }
                )
            }
            return WMenuPopup.Item(
                WMenuPopup.Item.Config.Item(
                    icon = Icon(
                        chain.icon,
                        tintColor = null,
                        iconSize = 36.dp,
                        iconMargin = 10.dp
                    ),
                    title = chain.displayName,
                    subtitle = accountChain.address.trimAddress(12),
                    textMargin = 58.dp,
                    subItems = subItems,
                    trailingViewProvider = if (subItems == null) {
                        { makeAddressActionsView(chain, accountChain) }
                    } else {
                        { makeDomainAddressActionsView(chain, accountChain) }
                    },
                    submenuTransition = if (subItems == null) {
                        WMenuPopup.SubmenuTransition.PAGE
                    } else {
                        WMenuPopup.SubmenuTransition.EXPAND_FROM_ITEM
                    }
                ),
                false
            ) {
                copyAddressToClipboard(accountChain.address, chain)
            }.apply { testViewId = UIComponentsR.id.address_row }
        }

        fun makeShareItem(hasSeparator: Boolean) = WMenuPopup.Item(
            WMenuPopup.Item.Config.Item(
                icon = Icon(
                    R.drawable.ic_share,
                    tintColor = WColor.SecondaryText,
                    iconSize = 30.dp,
                    iconMargin = 16.dp
                ),
                title = LocaleController.getString("Share Wallet Link"),
                textMargin = 58.dp
            ),
            hasSeparator
        ) {
            ShareHelpers.shareText(
                context,
                currentAccount.shareLink,
                LocaleController.getString("Share Wallet Link")
            )
        }.apply { testViewId = UIComponentsR.id.address_share }

        val chainDisplaySnapshot = currentAccount.chainDisplaySnapshot()
        val visibleAddressChains = chainDisplaySnapshot.visibleChains.mapNotNull { accountChain ->
            val chain = MBlockchain.valueOfOrNull(accountChain.key) ?: return@mapNotNull null
            chain to accountChain.value
        }
        val allAddressChains = chainDisplaySnapshot.orderedChains.mapNotNull { accountChain ->
            val chain = MBlockchain.valueOfOrNull(accountChain.key) ?: return@mapNotNull null
            chain to accountChain.value
        }
        val items = mutableListOf(makeShareItem(visibleAddressChains.isNotEmpty())).apply {
            addAll(
                visibleAddressChains.map { (chain, chainAccount) ->
                    makeAddressItem(chain, chainAccount)
                }
            )
        }
        if (allAddressChains.size > visibleAddressChains.size) {
            items.last().hasSeparator = true
            val visibleChains = visibleAddressChains.map { it.first }.toSet()
            val hiddenChains = allAddressChains.filterNot { visibleChains.contains(it.first) }
            val hiddenChainItems = hiddenChains.map { (chain, chainAccount) ->
                makeAddressItem(chain, chainAccount)
            }
            items.add(
                WMenuPopup.Item(
                    WMenuPopup.Item.Config.Item(
                        icon = Icon(
                            iconResId = null,
                            tintColor = null,
                            iconSize = 36.dp,
                            iconMargin = 10.dp,
                            drawable = makeChainIconStackDrawable(
                                hiddenChains.take(3).map { it.first }
                            )
                        ),
                        title = LocaleController.getString("All Chains"),
                        subItems = hiddenChainItems,
                        textMargin = 58.dp,
                        submenuTransition = WMenuPopup.SubmenuTransition.EXPAND_FROM_ITEM
                    ),
                    false
                )
            )
        }

        popup = WMenuPopup.present(
            anchor,
            items,
            popupWidth = menuWidth,
            xOffset = -location.x + (((parent as? View)?.width ?: 0) / 2) - menuWidth / 2,
            yOffset = 0,
            positioning = WMenuPopup.Positioning.BELOW,
            windowBackgroundStyle = BackgroundStyle.Cutout.fromView(
                anchor,
                roundRadius = 16f.dp
            )

        )
    }
}
