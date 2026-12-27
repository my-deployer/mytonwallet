package io.mywallet.app_air.uiassets.viewControllers.renew

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.ViewOutlineProvider
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.constraintlayout.widget.ConstraintLayout.LayoutParams.MATCH_CONSTRAINT
import io.mywallet.app_air.ledger.screens.ledgerConnect.LedgerConnectVC
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.commonViews.cells.activity.ActivitySingleTagView
import io.mywallet.app_air.uicomponents.commonViews.confirmation.ConfirmationAsset
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.widgets.WButton
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WScrollView
import io.mywallet.app_air.uicomponents.widgets.fadeIn
import io.mywallet.app_air.uicomponents.widgets.lockView
import io.mywallet.app_air.uicomponents.widgets.passcode.headers.PasscodeHeaderSendView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uicomponents.widgets.unlockView
import io.mywallet.app_air.uipasscode.ProtectedActionAuth
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeConfirmVC
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeViewState
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.views.PasscodeScreenView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.formatDateAndTime
import io.mywallet.app_air.walletbasecontext.utils.toString
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.balanceDecimalsCount
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.lang.ref.WeakReference
import java.math.BigInteger
import java.math.RoundingMode
import java.util.Date
import kotlin.math.roundToInt

/** Renews [nfts] for a year in one draft, as the expired-domains banner offers all of them at once */
class RenewVC(context: Context, private val nfts: List<ApiNft>) : WViewController(context) {
    constructor(context: Context, nft: ApiNft) : this(context, listOf(nft))

    @Suppress("PropertyName")
    override val TAG = "Renew"

    override val displayedAccount =
        DisplayedAccount(AccountStore.activeAccountId, AccountStore.isPushedTemporary)

    override val shouldDisplayTopBar = false

    override val wrapsContentInCenteredWindow = true

    private var realFee = BigInteger.ZERO

    private val nftTagViews = nfts.map { nft ->
        ActivitySingleTagView(context).apply { configure(nft) }
    }

    private val nftTagsView = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        nftTagViews.forEachIndexed { index, tagView ->
            addView(
                tagView,
                LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                    if (index > 0) topMargin = 8.dp
                }
            )
        }
    }

    // Many expired domains would push the button off the sheet, so past three and a half tags they scroll
    private val nftTagsScrollView = WScrollView(WeakReference(this)).apply {
        // The sheet drags only when the list is at its top, and the list clips itself because dragging the sheet
        // stops the screen from clipping its children
        isNestedScrollingEnabled = true
        outlineProvider = ViewOutlineProvider.BOUNDS
        clipToOutline = true
        addView(nftTagsView, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }

    private val feeLabel = WLabel(context).apply {
        setStyle(14f, WFont.Regular)
        setTextColor(WColor.SecondaryText)
        alpha = 0f
    }

    private val renewButton = WButton(context).apply {
        text =
            LocaleController.getString(if (nfts.size > 1) "Renew All" else "Renew")
        isLoading = true
        setOnClickListener {
            onRenewPressed()
        }
    }

    override fun setupViews() {
        super.setupViews()

        val title = if (nfts.size > 1) "Renew Domains" else "Renew Domain"
        setNavTitle(LocaleController.getString(title))
        setNavSubtitle(
            LocaleController.getStringWithKeyValues(
                "\$until_date_capitalized",
                listOf(
                    "%date%" to Date(
                        System.currentTimeMillis() + 365L * 24 * 60 * 60 * 1000
                    ).formatDateAndTime()
                )
            )
        )
        setupNavBar(true)

        navigationBar?.addCloseButton()

        view.addView(nftTagsScrollView, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        view.addView(feeLabel, FrameLayout.LayoutParams(WRAP_CONTENT, 21.dp))
        view.addView(renewButton, ConstraintLayout.LayoutParams(MATCH_CONSTRAINT, WRAP_CONTENT))
        view.setConstraints {
            navigationBar?.let { topToBottom(nftTagsScrollView, it, 16f) }
            toCenterX(nftTagsScrollView, 16f)
            constrainMaxHeight(nftTagsScrollView.id, (3.5f * 56 + 3 * 8).dp.toInt())
            constrainedHeight(nftTagsScrollView.id, true)
            topToBottom(feeLabel, nftTagsScrollView, 16f)
            toCenterX(feeLabel)
            topToBottom(renewButton, feeLabel, 16f)
            toCenterX(renewButton, 16f)
            toBottom(renewButton, 8f)
        }

        calculateFee()

        updateTheme()
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        view.setPadding(0, 0, 0, navigationController?.getSystemBars()?.bottom ?: 0)
        view.setConstraints {
            toStartPx(nftTagsScrollView, 16.dp + systemBarStartInset)
            toEndPx(nftTagsScrollView, 16.dp + systemBarEndInset)
            toStartPx(renewButton, 16.dp + systemBarStartInset)
            toEndPx(renewButton, 16.dp + systemBarEndInset)
        }
    }

    override fun updateTheme() {
        super.updateTheme()

        view.setBackgroundColor(WColor.SecondaryBackground.color, ViewConstants.BLOCK_RADIUS.dp, 0f)
        nftTagViews.forEach {
            it.setBackgroundColor(
                WColor.Background.color,
                12f.dp
            )
        }
    }

    @SuppressLint("SetTextI18n")
    private fun calculateFee() {
        val accountId = displayedAccount.accountId ?: return
        WalletCore.call(
            ApiMethod.Domains.CheckDnsRenewalDraft(
                accountId,
                nfts
            ),
            callback = { res, err ->
                if (isDestroyed) return@call
                this.realFee = res?.realFee ?: BigInteger.ZERO
                if (err != null || realFee == null) {
                    Handler(Looper.getMainLooper()).postDelayed({
                        calculateFee()
                    }, 5000)
                    return@call
                }
                val tonToken = TokenStore.getToken(TONCOIN_TOKEN_ID) ?: return@call
                val feeText =
                    "${LocaleController.getString("Fee")}: ${
                        realFee.toString(
                            decimals = tonToken.decimals,
                            currency = tonToken.symbol,
                            currencyDecimals = realFee.balanceDecimalsCount(tonToken),
                            showPositiveSign = false,
                            forceCurrencyToRight = true,
                            rounding = RoundingMode.HALF_UP
                        )
                    }"
                if (feeLabel.text != feeText) {
                    feeLabel.text = feeText
                    feeLabel.fadeIn()
                }
                renewButton.isLoading = false
                val accountId = AccountStore.activeAccountId ?: return@call
                if ((
                        BalanceStore.getBalances(accountId)
                            ?.get(TONCOIN_TOKEN_ID) ?: BigInteger.ZERO
                        ) >= realFee
                ) {
                    renewButton.isEnabled = true
                } else {
                    renewButton.isEnabled = false
                    renewButton.setText(LocaleController.getString("Insufficient Balance"))
                }
            }
        )
    }

    private fun onRenewPressed() {
        if (AccountStore.activeAccount?.isHardware == true) {
            renewWithHardware()
        } else {
            renewWithPassword()
        }
    }

    private val headerView: View
        get() {
            val availableHeight = window?.windowView?.height ?: 0
            val headerHeight =
                (availableHeight * PasscodeScreenView.TOP_HEADER_MAX_HEIGHT_RATIO).roundToInt()
            return PasscodeHeaderSendView(
                WeakReference(this),
                headerHeight,
                PasscodeHeaderSendView.TEXT_TITLE_SIZE_SP
            ).apply {
                val title = if (nfts.size > 1) {
                    PasscodeHeaderSendView.nftCountTitle(nfts.size)
                } else {
                    val name = nfts.first().name?.takeIf { it.isNotEmpty() }
                    PasscodeHeaderSendView.nftNameTitle(
                        name ?: LocaleController.getString("Domain")
                    )
                }
                config(nfts.map(ConfirmationAsset::Nft), title, "")
            }
        }

    private fun renewWithHardware() {
        val window = window ?: return
        val account = AccountStore.activeAccount ?: return
        val tonAddress = account.tonAddress ?: return
        renewButton.lockView()
        val ledgerConnectVC = LedgerConnectVC(
            context,
            LedgerConnectVC.Mode.ConnectToSubmitTransfer(
                tonAddress,
                signData = LedgerConnectVC.SignData.RenewNfts(
                    accountId = account.accountId,
                    nfts = nfts,
                    realFee = realFee
                ),
                onDone = {
                    window.dismissLastNav {
                        window.dismissLastNav { }
                    }
                }
            ),
            headerView = headerView
        )
        val nav = WNavigationController(
            window,
            WNavigationController.PresentationConfig.PreferredFullScreen
        )
        nav.setRoot(ledgerConnectVC)
        window.present(nav)
    }

    private fun renewWithPassword() {
        val window = window ?: return
        val accountId = AccountStore.activeAccountId ?: return
        ProtectedActionAuth.confirm(
            onConfirmed = { token ->
                renewButton.lockView()
                renewButton.isLoading = true
                submitRenewal(accountId, token, null)
            },
            onPasscodeRequired = {
                val nav = WNavigationController(
                    window,
                    WNavigationController.PresentationConfig.PreferredFullScreen
                )
                nav.setRoot(
                    PasscodeConfirmVC(
                        context,
                        PasscodeViewState.CustomHeader(
                            headerView,
                            LocaleController.getString("Confirm Renewing")
                        ),
                        task = { token -> submitRenewal(accountId, token, nav) }
                    )
                )
                window.present(nav)
            }
        )
    }

    private fun submitRenewal(
        accountId: String,
        token: String,
        passcodeNav: WNavigationController?
    ) {
        val window = window ?: return
        WalletCore.call(
            ApiMethod.Domains.SubmitDnsRenewal(
                accountId,
                token,
                nfts,
                realFee
            ),
            callback = { res, err ->
                if (passcodeNav == null && isDestroyed) return@call
                if (err != null) {
                    showSubmissionError(err.parsed, passcodeNav)
                    return@call
                }
                // One result per batch of domains; the first failed one, if any, is reported
                val result = res?.firstOrNull { it.error != null } ?: res?.firstOrNull()
                if (result == null) {
                    showSubmissionError(MBridgeError.Type.UNEXPECTED_ERROR, passcodeNav)
                    return@call
                }
                if (result.error != null) {
                    // Each renewed domain has its activity. Once some are renewed the flow ends, as a retry of the
                    // whole list would pay for them again
                    val renewedCount = res.orEmpty().sumOf { it.activityIds?.size ?: 0 }
                    if (renewedCount > 0) {
                        showPartialFailure(renewedCount, passcodeNav)
                    } else {
                        showSubmissionError(
                            MBridgeError.fromErrorName(result.error)
                                ?: MBridgeError.Type.UNEXPECTED_ERROR,
                            passcodeNav
                        )
                    }
                    return@call
                }
                val mfaHash = result.mfaRequestHash
                if (mfaHash != null) {
                    val mfaVC = io.mywallet.app_air.uicomponents
                        .viewControllers.MfaActionConfirmVC(
                            context,
                            requestHash = mfaHash,
                            onConfirmed = { window.dismissNav(navigationController) }
                        )
                    if (passcodeNav != null) {
                        passcodeNav.push(mfaVC, onCompletion = {
                            passcodeNav.removePrevViewControllerOnly()
                        })
                    } else {
                        renewButton.isLoading = false
                        renewButton.unlockView()
                        val mfaNav = WNavigationController(
                            window,
                            WNavigationController.PresentationConfig.PreferredFullScreen
                        )
                        mfaNav.setRoot(mfaVC)
                        window.present(mfaNav)
                    }
                    return@call
                }
                if (result.activityIds.isNullOrEmpty()) {
                    showSubmissionError(MBridgeError.Type.UNEXPECTED_ERROR, passcodeNav)
                    return@call
                }
                if (passcodeNav != null) {
                    window.dismissLastNav { window.dismissLastNav { } }
                } else {
                    window.dismissNav(navigationController)
                }
            }
        )
    }

    private fun showPartialFailure(renewedCount: Int, passcodeNav: WNavigationController?) {
        val window = window ?: return
        val showFeedback: () -> Unit = {
            window.topNavigationController?.viewControllers?.lastOrNull()?.showAlert(
                LocaleController.getString("Action Partially Completed"),
                LocaleController.getString("\$action_partially_completed_description")
                    .replace("%completed%", renewedCount.toString())
                    .replace("%total%", nfts.size.toString())
            )
        }
        if (passcodeNav != null) {
            window.dismissLastNav { window.dismissLastNav(onCompletion = showFeedback) }
        } else {
            window.dismissLastNav(onCompletion = showFeedback)
        }
    }

    private fun showSubmissionError(error: MBridgeError, passcodeNav: WNavigationController?) {
        val passcodeVC = passcodeNav?.viewControllers?.firstOrNull() as? PasscodeConfirmVC
        if (passcodeVC != null) {
            passcodeVC.restartAuth()
            passcodeVC.showError(error)
        } else {
            renewButton.isLoading = false
            renewButton.unlockView()
            showError(error)
        }
    }
}
