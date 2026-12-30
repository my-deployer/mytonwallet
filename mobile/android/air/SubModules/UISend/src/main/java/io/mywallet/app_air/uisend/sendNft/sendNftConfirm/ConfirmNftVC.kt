package io.mywallet.app_air.uisend.sendNft.sendNftConfirm

import android.content.Context
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.constraintlayout.widget.ConstraintLayout.LayoutParams.MATCH_CONSTRAINT
import androidx.core.text.buildSpannedString
import androidx.core.text.inSpans
import io.mywallet.app_air.ledger.screens.ledgerConnect.LedgerConnectVC
import io.mywallet.app_air.uicomponents.adapter.implementation.holders.ListIconDualLineCell
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.commonViews.ReversedCornerViewUpsideDown
import io.mywallet.app_air.uicomponents.commonViews.cells.HeaderCell
import io.mywallet.app_air.uicomponents.commonViews.confirmation.ConfirmationAsset
import io.mywallet.app_air.uicomponents.commonViews.successToast.ActivityWaiter
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToast
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToastOverlay
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingDp
import io.mywallet.app_air.uicomponents.extensions.styleDots
import io.mywallet.app_air.uicomponents.helpers.AddressPopupHelpers
import io.mywallet.app_air.uicomponents.helpers.SpannableHelpers
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.helpers.spans.ScamLabelSpan
import io.mywallet.app_air.uicomponents.helpers.spans.WForegroundColorSpan
import io.mywallet.app_air.uicomponents.helpers.spans.WTypefaceSpan
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.widgets.CopyTextView
import io.mywallet.app_air.uicomponents.widgets.WAlertLabel
import io.mywallet.app_air.uicomponents.widgets.WButton
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WScrollView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.fadeIn
import io.mywallet.app_air.uicomponents.widgets.lockView
import io.mywallet.app_air.uicomponents.widgets.passcode.headers.PasscodeHeaderSendView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uicomponents.widgets.unlockView
import io.mywallet.app_air.uipasscode.ProtectedActionAuth
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeConfirmVC
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeViewState
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.views.PasscodeScreenView
import io.mywallet.app_air.uisend.sendNft.views.WNftTagsChipGroup
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.doubleAbsRepresentation
import io.mywallet.app_air.walletbasecontext.utils.formatStartEndAddress
import io.mywallet.app_air.walletbasecontext.utils.replaceSpacesWithNbsp
import io.mywallet.app_air.walletbasecontext.utils.toString
import io.mywallet.app_air.walletcontext.utils.CoinUtils
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.balanceDecimalsCount
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.lang.ref.WeakReference
import java.math.BigInteger
import java.math.RoundingMode
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.roundToInt

class ConfirmNftVC(
    context: Context,
    val mode: Mode,
    private val nfts: List<ApiNft>,
    private val comment: String?
) : WViewController(context),
    ConfirmNftVM.Delegate {

    @Suppress("PropertyName")
    override val TAG = "ConfirmNft"

    constructor(context: Context, mode: Mode, nft: ApiNft, comment: String?) : this(
        context,
        mode,
        listOf(nft),
        comment
    )

    override val displayedAccount =
        DisplayedAccount(AccountStore.activeAccountId, AccountStore.isPushedTemporary)
    val account = AccountStore.activeAccount
    private val firstNft = nfts.first()
    private val chain = firstNft.chain ?: MBlockchain.ton

    override val shouldDisplayBottomBar = false

    private companion object {
        const val NFT_BATCH_SIZE = 4
        const val BURN_CHUNK_DURATION_APPROX_SEC = 30
    }

    sealed class Mode {
        abstract val chain: MBlockchain

        data class Send(
            override val chain: MBlockchain,
            val toAddress: String,
            val resolvedAddress: String,
            val fee: BigInteger,
            val addressName: String? = null,
            val isScam: Boolean = false,
            val domainAddressWarning: String? = null
        ) : Mode()

        data class ReturnTestCard(val accountId: String) : Mode() {
            override val chain = MBlockchain.ton
        }

        data class Burn(override val chain: MBlockchain) : Mode()
    }

    private val viewModel = ConfirmNftVM(mode, this)
    private val scamLabelSpan by lazy {
        ScamLabelSpan(LocaleController.getString("Scam").uppercase())
    }
    private val showsRecipient = mode !is Mode.Burn

    override var title: String?
        get() = LocaleController.getString(
            when (mode) {
                is Mode.Send -> if (nfts.size > 1) "Send Collectibles" else "Send NFT"
                is Mode.ReturnTestCard -> "Return Test Card"
                is Mode.Burn -> if (nfts.size > 1) "Burn Collectibles" else "Burn NFT"
            }
        )
        set(_) {}

    private val titleLabel = HeaderCell(context).apply {
        configure(
            title = LocaleController.getString("Asset"),
            titleColor = WColor.Tint,
            topRounding = HeaderCell.TopRounding.FIRST_ITEM
        )
    }

    private val nftView = ListIconDualLineCell(context).apply {
        id = View.generateViewId()
        configure(
            Content.ofUrl(firstNft.image ?: ""),
            firstNft.name,
            firstNft.collectionName,
            false,
            12f.dp
        )
        allowSeparator(false)
    }

    private val multipleNftView = WNftTagsChipGroup(context).apply {
        id = View.generateViewId()
        onMoreClickListener = { openSelectedNfts() }
        configure(nfts)
    }

    private val assetSectionView = WView(context).apply {
        if (nfts.size == 1) {
            addView(titleLabel, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            addView(nftView, ViewGroup.LayoutParams(MATCH_PARENT, ListIconDualLineCell.HEIGHT.dp))
            setConstraints {
                toTop(titleLabel)
                topToBottom(nftView, titleLabel)
            }
        } else {
            addView(multipleNftView, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            setConstraints {
                toTop(multipleNftView)
            }
        }
    }

    private val addressTitleLabel = HeaderCell(context).apply {
        configure(
            title = LocaleController.getString("Send to"),
            titleColor = WColor.Tint,
            topRounding = HeaderCell.TopRounding.NORMAL
        )
    }

    private val addressInputView by lazy {
        CopyTextView(context).apply {
            id = View.generateViewId()
            typeface = WFont.Regular.typeface
            layoutParams = ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
            setPaddingDp(20, 12, 20, 14)

            setTextSize(TypedValue.COMPLEX_UNIT_SP, adaptiveFontSize())
            setLineHeight(TypedValue.COMPLEX_UNIT_SP, 24f)
            val address = resolvedAddress()
            setText(
                buildRecipientPreview(address, resolvedName(), isScamAddress()),
                address
            )
            clipLabel = "Address"
            clipToast = LocaleController.getString("%chain% Address Copied")
                .replace("%chain%", mode.chain.displayName)
        }
    }

    private val memoText = comment?.trim()?.takeIf { it.isNotEmpty() }

    private val feeView = ListIconDualLineCell(context).apply {
        id = View.generateViewId()
        allowSeparator(false)
    }

    private val memoView = WLabel(context).apply {
        id = View.generateViewId()
        setStyle(16f)
        layoutParams = ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
        setPaddingDp(20, 13, 20, 14)
        setLineHeight(TypedValue.COMPLEX_UNIT_SP, 24f)
        useCustomEmoji = true
        text = memoText
    }

    private val domainAddressWarningLabel =
        (mode as? Mode.Send)?.domainAddressWarning?.let { text ->
            WAlertLabel(context, text, coloredText = true)
        }

    private val addressSectionView by lazy {
        WView(context).apply {
            addView(addressTitleLabel, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            addView(addressInputView, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            domainAddressWarningLabel?.let {
                addView(it, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            }
            setConstraints {
                toTop(addressTitleLabel)
                topToBottom(addressInputView, addressTitleLabel)
                domainAddressWarningLabel?.let {
                    topToBottom(it, addressInputView, ViewConstants.GAP.toFloat())
                }
            }
        }
    }

    private val feeTitleLabel = HeaderCell(context).apply {
        configure(
            title = LocaleController.getString("Fee"),
            titleColor = WColor.Tint,
            topRounding = HeaderCell.TopRounding.FIRST_ITEM
        )
    }

    private val feeSectionView = WView(context).apply {
        alpha = 0f
        setPaddingDp(0f, 0f, 0f, 4f)
        addView(feeTitleLabel, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        addView(feeView, ViewGroup.LayoutParams(MATCH_PARENT, 60.dp))
        setConstraints {
            toTop(feeTitleLabel)
            topToBottom(feeView, feeTitleLabel)
        }
    }

    private val memoTitleLabel = HeaderCell(context).apply {
        configure(
            title = LocaleController.getString("Comment or Memo"),
            titleColor = WColor.Tint,
            topRounding = HeaderCell.TopRounding.FIRST_ITEM
        )
    }

    private val memoSectionView = WView(context).apply {
        addView(memoTitleLabel, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        addView(memoView, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        setConstraints {
            toTop(memoTitleLabel)
            topToBottom(memoView, memoTitleLabel)
        }
    }

    private val contentView = WView(context).apply {
        setPadding(
            ViewConstants.HORIZONTAL_PADDINGS.dp,
            0,
            ViewConstants.HORIZONTAL_PADDINGS.dp,
            0
        )
        addView(assetSectionView, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        if (showsRecipient) {
            addView(addressSectionView, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        }
        addView(feeSectionView, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        if (memoText != null) {
            addView(memoSectionView, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        }
        setConstraints {
            toTop(assetSectionView)
            if (showsRecipient) {
                topToBottom(addressSectionView, assetSectionView, ViewConstants.GAP.toFloat())
                topToBottom(feeSectionView, addressSectionView, ViewConstants.GAP.toFloat())
            } else {
                topToBottom(feeSectionView, assetSectionView, ViewConstants.GAP.toFloat())
            }
            if (memoText != null) {
                topToBottom(memoSectionView, feeSectionView, ViewConstants.GAP.toFloat())
            }
        }
    }

    private val scrollView by lazy {
        WScrollView(WeakReference(this)).apply {
            addView(
                contentView,
                ViewGroup.LayoutParams(
                    MATCH_PARENT,
                    WRAP_CONTENT
                )
            )
            id = View.generateViewId()
        }
    }

    private val bottomReversedCornerViewUpsideDown: ReversedCornerViewUpsideDown =
        ReversedCornerViewUpsideDown(context, scrollView).apply {
            if (ignoreSideGuttering) setHorizontalPadding(0f)
        }

    private val confirmButton by lazy {
        WButton(
            context,
            if (mode is Mode.Burn) WButton.Type.DESTRUCTIVE else WButton.Type.PRIMARY
        ).apply {
            id = View.generateViewId()
            text = title
        }
    }

    private val warningLabel by lazy {
        WAlertLabel(
            context,
            warningText(),
            WColor.Red.color,
            coloredText = true
        ).apply {
            id = View.generateViewId()
        }
    }

    override fun setupViews() {
        super.setupViews()

        setNavTitle(title ?: "")
        setupNavBar(true)

        if (mode is Mode.Send && mode.isScam) {
            confirmButton.type = WButton.Type.DESTRUCTIVE
        }

        view.addView(scrollView, ViewGroup.LayoutParams(MATCH_PARENT, 0))
        view.addView(
            bottomReversedCornerViewUpsideDown,
            ConstraintLayout.LayoutParams(
                MATCH_PARENT,
                MATCH_CONSTRAINT
            )
        )
        view.addView(confirmButton, ViewGroup.LayoutParams(0, 50.dp))
        if (mode !is Mode.Send) {
            view.addView(
                warningLabel,
                ConstraintLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                    constrainedWidth = true
                }
            )
        }
        view.setConstraints {
            toCenterX(scrollView)
            navigationBar?.let { topToBottom(scrollView, it) }
            if (mode !is Mode.Send) {
                bottomToTop(scrollView, warningLabel, 20f)
                bottomToTop(warningLabel, confirmButton, 35f)
                toCenterX(warningLabel, 20f)
            } else {
                bottomToTop(scrollView, confirmButton, 20f)
            }
            topToTop(
                bottomReversedCornerViewUpsideDown,
                confirmButton,
                -ViewConstants.GAP - ViewConstants.BLOCK_RADIUS
            )
            toBottom(bottomReversedCornerViewUpsideDown)
            toBottomPx(
                confirmButton,
                20.dp + max(
                    (navigationController?.getSystemBars()?.bottom ?: 0),
                    (navigationController?.imeInsetBottom ?: 0)
                )
            )
            toStartPx(confirmButton, 20.dp + systemBarStartInset)
            toEndPx(confirmButton, 20.dp + systemBarEndInset)
        }

        confirmButton.setOnClickListener {
            when (mode) {
                is Mode.Burn, is Mode.ReturnTestCard -> {
                    showAlert(
                        title,
                        warningText(),
                        button = LocaleController.getString("Confirm"),
                        buttonPressed = {
                            confirmSend()
                        },
                        secondaryButton = LocaleController.getString("No"),
                        secondaryButtonPressed = {
                        },
                        preferPrimary = false,
                        primaryIsDanger = true
                    )
                }

                is Mode.Send -> {
                    confirmSend()
                }
            }
        }

        updateTheme()

        when (mode) {
            is Mode.Burn, is Mode.ReturnTestCard -> {
                confirmButton.isLoading = true
                viewModel.requestFee(
                    nfts = nfts,
                    isNftBurn = mode is Mode.Burn,
                    comment = comment
                )
            }

            is Mode.Send -> {
                confirmButton.isLoading = false
                feeUpdated(mode.fee, null)
            }
        }
    }

    private fun warningText(): String = if (mode is Mode.ReturnTestCard) {
        LocaleController.getString(
            "Return this test card to the reserve? The purchase price will not be refunded."
        )
    } else if (nfts.size > 1) {
        val duration = burnDurationText()
        LocaleController.getString("\$multi_burn_nft_warning")
            .replace("%amount%", nfts.size.toString())
            .replace("%duration%", duration)
            .trim()
    } else {
        LocaleController.getString(
            "Are you sure you want to burn this NFT? It will be lost forever."
        )
            .trim()
    }

    private fun burnDurationText(): String {
        val durationSeconds =
            ceil(nfts.size / NFT_BATCH_SIZE.toDouble()).roundToInt() *
                BURN_CHUNK_DURATION_APPROX_SEC
        val durationMinutes = ceil(durationSeconds / 60.0).roundToInt()
        return LocaleController.getPlural(durationMinutes, "\$duration_minutes").trim()
    }

    private fun openSelectedNfts() {
        val accountId = displayedAccount.accountId ?: AccountStore.activeAccountId ?: return
        WalletCore.notifyEvent(
            WalletEvent.OpenNftList(
                name = title,
                accountId = accountId,
                nfts = nfts
            )
        )
    }

    override fun updateTheme() {
        super.updateTheme()

        view.setBackgroundColor(WColor.SecondaryBackground.color)
        assetSectionView.setBackgroundColor(
            WColor.Background.color,
            0f,
            ViewConstants.BLOCK_RADIUS.dp
        )
        multipleNftView.setBackgroundColor(
            WColor.Background.color,
            ViewConstants.BLOCK_RADIUS.dp
        )
        if (showsRecipient) {
            addressSectionView.setBackgroundColor(
                WColor.Background.color,
                ViewConstants.BLOCK_RADIUS.dp
            )
        }
        feeSectionView.setBackgroundColor(
            WColor.Background.color,
            ViewConstants.TOOLBAR_RADIUS.dp,
            ViewConstants.BLOCK_RADIUS.dp
        )
        if (memoText != null) {
            memoSectionView.setBackgroundColor(
                WColor.Background.color,
                ViewConstants.TOOLBAR_RADIUS.dp,
                ViewConstants.BLOCK_RADIUS.dp
            )
            memoView.setTextColor(WColor.PrimaryText.color)
        }
        if (showsRecipient) {
            val address = resolvedAddress()
            addressInputView.setText(
                buildRecipientPreview(address, resolvedName(), isScamAddress()),
                address
            )
        }
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        contentView.setPaddingRelative(
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarStartInset,
            0,
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset,
            0
        )
        view.setConstraints {
            toStartPx(confirmButton, 20.dp + systemBarStartInset)
            toEndPx(confirmButton, 20.dp + systemBarEndInset)
            toBottomPx(
                confirmButton,
                20.dp + max(
                    (navigationController?.getSystemBars()?.bottom ?: 0),
                    (navigationController?.imeInsetBottom ?: 0)
                )
            )
        }
    }

    override fun showError(error: MBridgeError?) {
        if (isAutoConfirmSubmitting) {
            isAutoConfirmSubmitting = false
            view.unlockView()
            confirmButton.isLoading = false
        }
        val passcodeVC = navigationController?.viewControllers?.lastOrNull() as? PasscodeConfirmVC
        if (passcodeVC != null) {
            passcodeVC.restartAuth()
            passcodeVC.showError(error)
        } else {
            super.showError(error)
        }
    }

    override fun showPartialFailure(completedCount: Int, totalCount: Int) {
        val currentWindow = window ?: return
        navigationController?.closeFlow {
            currentWindow.topNavigationController?.viewControllers?.lastOrNull()?.showAlert(
                LocaleController.getString("Action Partially Completed"),
                LocaleController.getString("\$action_partially_completed_description")
                    .replace("%completed%", completedCount.toString())
                    .replace("%total%", totalCount.toString())
            )
        }
    }

    override fun feeUpdated(fee: BigInteger?, err: MBridgeError?) {
        if (showsRecipient) {
            val address = resolvedAddress()
            addressInputView.setText(
                buildRecipientPreview(address, resolvedName(), isScamAddress()),
                address
            )
        }
        val nativeToken = TokenStore.getToken(mode.chain.nativeTokenId)
        nativeToken?.let {
            fee?.let { fee ->
                val feeAmount = fee.toString(
                    decimals = nativeToken.decimals,
                    currency = nativeToken.symbol,
                    currencyDecimals = fee.balanceDecimalsCount(nativeToken),
                    showPositiveSign = false,
                    rounding = RoundingMode.HALF_UP
                )
                feeView.configure(
                    image = null,
                    title = CoinUtils.setSpanToSymbolPart(
                        SpannableStringBuilder(feeAmount),
                        WForegroundColorSpan(WColor.SecondaryText)
                    ),
                    subtitle = formatFeeFiatAmount(fee),
                    isSensitiveData = false
                )
                feeSectionView.fadeIn()
            }
        }
        confirmButton.isLoading = isAutoConfirmSubmitting
        confirmButton.isEnabled = err == null
        confirmButton.text = err?.toLocalized ?: title
    }

    private fun formatFeeFiatAmount(fee: BigInteger): String? {
        val nativeToken = TokenStore.getToken(mode.chain.nativeTokenId) ?: return null
        val tokenPrice = nativeToken.price ?: return null
        return (tokenPrice * fee.doubleAbsRepresentation(nativeToken.decimals)).toString(
            decimals = nativeToken.decimals,
            currency = WalletCore.baseCurrency.sign,
            currencyDecimals = WalletCore.baseCurrency.decimalsCount,
            smartDecimals = true,
            rounding = RoundingMode.DOWN
        )
    }

    private fun resolvedAddress(): String = viewModel.resolvedAddress ?: viewModel.toAddress

    private fun resolvedName(): String? = (mode as? Mode.Send)?.addressName

    private fun isScamAddress(): Boolean = (mode as? Mode.Send)?.isScam == true

    private fun buildRecipientPreview(
        address: String,
        name: String?,
        isScam: Boolean
    ): CharSequence {
        val safeName = name?.takeIf { it.isNotBlank() }
        return buildSpannedString {
            if (isScam) {
                append(" ", scamLabelSpan, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                append(" ")
            }

            if (!isScam && safeName != null) {
                inSpans(WTypefaceSpan(WFont.Medium.typeface, WColor.PrimaryText.color)) {
                    append(safeName)
                }
                append(" · ")
            }

            append(SpannableHelpers.addressSpan(address)).styleDots()
        }.replaceSpacesWithNbsp()
    }

    private var isAutoConfirmSubmitting = false

    private fun confirmSend() {
        if (isAutoConfirmSubmitting) return
        if (!viewModel.canConfirm(nfts)) {
            showError(MBridgeError.Type.UNEXPECTED_ERROR)
            return
        }
        if (account?.isHardware == true) {
            val signData = viewModel.signNftTransferData(nfts, mode is Mode.Burn, comment)
                ?: run {
                    Logger.e(
                        Logger.LogTag.SEND,
                        "Hardware NFT submission blocked: signing prerequisites are missing"
                    )
                    showError(null)
                    return
                }
            val address = account.byChain[signData.appChain.name]?.address ?: run {
                Logger.e(
                    Logger.LogTag.SEND,
                    "Hardware NFT submission blocked: ${signData.appChain.name} address is missing"
                )
                showError(null)
                return
            }
            push(
                LedgerConnectVC(
                    context,
                    LedgerConnectVC.Mode.ConnectToSubmitTransfer(
                        address,
                        signData,
                        successToast = successToast
                    ) {},
                    headerView = headerView
                )
            )
        } else {
            ProtectedActionAuth.confirm(
                requiresFreshAuthentication = mode is Mode.ReturnTestCard,
                onConfirmed = { token ->
                    isAutoConfirmSubmitting = true
                    view.lockView()
                    confirmButton.isLoading = true
                    submitNftTransfer(token, false)
                },
                onPasscodeRequired = {
                    push(
                        PasscodeConfirmVC(
                            context,
                            PasscodeViewState.CustomHeader(
                                headerView,
                                LocaleController.getString("Confirm")
                            ),
                            task = { token -> submitNftTransfer(token, true) },
                            ignoreBiometry = mode is Mode.ReturnTestCard
                        )
                    )
                }
            )
        }
    }

    private fun submitNftTransfer(token: String, hasPasscodeScreen: Boolean) {
        viewModel.submitTransferNft(
            nfts,
            mode is Mode.Burn,
            comment,
            token,
            onSent = ::finishWithSuccessToast,
            onMfaRequested = { hash ->
                if (isAutoConfirmSubmitting) {
                    isAutoConfirmSubmitting = false
                    view.unlockView()
                    confirmButton.isLoading = false
                }
                val recipient = viewModel.resolvedAddress.orEmpty()
                val chipText = LocaleController.getString("%amount% to %address%")
                    .replace("%amount%", "${nfts.size} NFT")
                    .replace("%address%", recipient.formatStartEndAddress())
                val mfaVC = io.mywallet.app_air.uicomponents
                    .viewControllers.MfaActionConfirmVC(
                        context,
                        requestHash = hash,
                        chip = io.mywallet.app_air.uicomponents
                            .viewControllers.MfaActionConfirmVC.Chip(
                                leading = null,
                                text = chipText
                            ),
                        successToast = successToast
                    )
                navigationController?.push(mfaVC, onCompletion = {
                    if (hasPasscodeScreen) navigationController?.removePrevViewControllerOnly()
                })
            }
        )
    }

    private val headerView: View
        get() {
            val header = PasscodeHeaderSendView(
                WeakReference(this@ConfirmNftVC),
                (view.height * PasscodeScreenView.TOP_HEADER_MAX_HEIGHT_RATIO).roundToInt(),
                PasscodeHeaderSendView.TEXT_TITLE_SIZE_SP
            )
            val subtitle = if (showsRecipient) {
                header.buildSendToSubtitle(
                    LocaleController.getString("Send to"),
                    resolvedAddress(),
                    mode.chain,
                    displayedAccount.network
                )
            } else {
                ""
            }
            val title = if (nfts.size > 1) {
                PasscodeHeaderSendView.nftCountTitle(nfts.size)
            } else {
                PasscodeHeaderSendView.nftNameTitle(nftsSubject)
            }
            header.config(nfts.map(ConfirmationAsset::Nft), title, subtitle)
            return header
        }

    // An NFT's name, or how many are sent
    private val nftsSubject: String
        get() = firstNft.name?.takeIf { nfts.size == 1 && it.isNotEmpty() }
            ?: LocaleController.getPlural(nfts.size, "%amount% NFTs", placeholder = "%amount%")

    // The flow closes under the toast, which opens the transfer in Activity once it comes
    private fun finishWithSuccessToast() {
        val flow = navigationController ?: return
        val accountId = displayedAccount.accountId ?: return
        val addresses = nfts.mapTo(mutableSetOf()) { it.address }
        val activity = ActivityWaiter(accountId) {
            (it as? MApiTransaction.Transaction)?.nft?.address?.let(addresses::contains) == true
        }
        SuccessToastOverlay.play(
            flow,
            successToast,
            onCovered = { if (!isDestroyed) navigationController?.closeFlow() },
            onTap = activity::open,
            // A remembered passcode skips its screen, whose header comes up in the flight instead
            makeHeader = { headerView }
        )
    }

    // What was sent and where, or what was burned
    private val successToast: SuccessToast
        get() {
            val isBurn = mode is Mode.Burn
            val detail = if (isBurn) {
                nftsSubject
            } else {
                LocaleController.getStringWithKeyValues(
                    "%amount% to %address%",
                    listOf(
                        "%amount%" to nftsSubject,
                        "%address%" to (
                            resolvedName()
                                ?: PasscodeHeaderSendView.recipientName(
                                    resolvedAddress(),
                                    mode.chain
                                )
                            )
                    )
                )
            }
            return SuccessToast(
                if (isBurn) SuccessToast.Tint.RED else SuccessToast.Tint.BLUE,
                LocaleController.getString(if (isBurn) "Burned" else "Sent"),
                detail,
                nfts.map(ConfirmationAsset::Nft)
            )
        }
}
