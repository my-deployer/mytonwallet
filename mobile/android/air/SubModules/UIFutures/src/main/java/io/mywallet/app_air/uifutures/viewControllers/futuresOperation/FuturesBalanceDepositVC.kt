package io.mywallet.app_air.uifutures.viewControllers.futuresOperation

import android.annotation.SuppressLint
import android.content.Context
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import android.widget.Toast
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.core.widget.NestedScrollView
import io.mywallet.app_air.uicomponents.base.WNavigationBar
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.commonViews.KeyValueRowView
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.viewControllers.MfaActionConfirmVC
import io.mywallet.app_air.uicomponents.widgets.WButton
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.passcode.headers.PasscodeHeaderSendView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uifutures.FuturesPasscodeConfirmVC
import io.mywallet.app_air.uifutures.FuturesScreen
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.BALANCE_PRIMARY_SIZE
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.presentFuturesTokenPicker
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.futuresErrorText
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.perpsErrorDetails
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.walletToken
import io.mywallet.app_air.uipasscode.ProtectedActionAuth
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeViewState
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.views.PasscodeScreenView
import io.mywallet.app_air.uiswap.screens.tokenTrade.TokenTradeAmountInput
import io.mywallet.app_air.uiswap.screens.tokenTrade.views.TokenTradeAmountField
import io.mywallet.app_air.uiswap.screens.tokenTrade.views.TokenTradeKeypadView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.formatStartEndAddress
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.moshi.MApiPerpsBalanceDepositQuote
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDepositAsset
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.lang.ref.WeakReference
import java.math.BigDecimal
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

private const val USDC_DECIMALS = 6

private fun Throwable.depositError(): String {
    val error = this as? JSWebViewBridge.ApiError
    return futuresErrorText(error?.thrownMessage.orEmpty(), perpsErrorDetails(error?.raw))
}

private fun WViewController.depositLabel(value: String) = WLabel(context).apply {
    setStyle(15f)
    gravity = Gravity.CENTER
    setTextColor(WColor.SecondaryText)
    text = value
}

@SuppressLint("ViewConstructor")
internal class FuturesBalanceDepositVC(context: Context, private val accountId: String) :
    WViewController(context),
    FuturesScreen {
    @Suppress("PropertyName")
    override val TAG = "FuturesBalanceDeposit"
    override val shouldDisplayBottomBar = false
    override val displayedAccount = DisplayedAccount(accountId, AccountStore.isPushedTemporary)

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var request: Job? = null
    private var input = TokenTradeAmountInput()
    private var token = TokenStore.getToken(PERPS_PAYMENT_TOKEN_ID)
    private var assets = emptyList<MApiPerpsDepositAsset>()
    private var preview: MApiPerpsBalanceDepositQuote? = null

    private val amountField = TokenTradeAmountField(context).apply {
        contentDescription = LocaleController.getString("You Receive") + ", USDC"
        onChange = {
            input = it
            estimate()
        }
    }
    private val keypad =
        TokenTradeKeypadView(context, amountField::insert, amountField::deleteBackward)
    private val message = depositLabel("")
    private val payment = KeyValueRowView(
        context,
        LocaleController.getString("You Pay"),
        "",
        KeyValueRowView.Mode.LINK,
        isLast = true
    ).apply {
        setOnClickListener {
            if (assets.isEmpty()) loadAssets() else selectToken()
        }
    }
    private val next = WButton(context).apply {
        setOnClickListener { if (preview == null) estimate() else review() }
    }
    private val content = LinearLayout(context).apply {
        id = View.generateViewId()
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
    }

    override fun setupViews() {
        super.setupViews()
        setupNavBar(true)
        navigationBar?.addCloseButton()
        setNavTitle(LocaleController.getString("PerpsDeposit"))
        content.addView(depositLabel(LocaleController.getString("You Receive")))
        content.addView(amountField, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        content.addView(message, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        content.addView(
            payment,
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                topMargin = 12.dp
                bottomMargin = 12.dp
            }
        )
        content.addView(keypad, LinearLayout.LayoutParams(MATCH_PARENT, 0, 2f))
        content.addView(
            next,
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                topMargin = 12.dp
            }
        )
        view.addView(content, ConstraintLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        view.setConstraints { allEdges(content) }
        insetsUpdated()
        updateTheme()
        loadAssets()
        estimate()
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        content.setPaddingRelative(
            20.dp + systemBarStartInset,
            (navigationController?.getSystemBars()?.top ?: 0) + WNavigationBar.DEFAULT_HEIGHT.dp +
                16.dp,
            20.dp + systemBarEndInset,
            (navigationController?.getSystemBars()?.bottom ?: 0) + 16.dp
        )
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color)
        payment.setBackgroundColor(WColor.Background.color, ViewConstants.BLOCK_RADIUS.dp)
        amountField.updateTheme()
        keypad.updateTheme()
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    private fun loadAssets() {
        if (payment.isLoading) return
        payment.isLoading = true
        scope.launch {
            try {
                val available = WalletCore.call(ApiMethod.Perps.GetDepositAssets(accountId))
                val chains = AccountStore.activeAccount?.addressByChain.orEmpty()
                assets = available.filter {
                    val asset = it.walletToken()
                    asset != null && asset.chain in chains && !it.isRoute &&
                        asset.tokenId != PERPS_PAYMENT_TOKEN_ID
                }
                payment.isClickable = assets.isNotEmpty()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                showAlert(LocaleController.getString("Error"), e.depositError())
            } finally {
                payment.isLoading = false
                updatePayment()
            }
        }
    }

    private fun selectToken() {
        presentFuturesTokenPicker(assets) { selected, _ ->
            token = selected
            estimate()
        }
    }

    private fun updatePayment() {
        val selected = token ?: return
        val amount = preview?.source?.amount?.let { "$it " }.orEmpty()
        val network = selected.mBlockchain?.displayName ?: selected.chain
        val arrow = if (assets.isEmpty()) "" else "  ▾"
        payment.setValue("$amount${selected.symbol} · $network$arrow")
    }

    private fun estimate() {
        request?.cancel()
        preview = null
        val units = input.amount(USDC_DECIMALS)
        val hasAmount = units.signum() > 0
        amountField.configure(input, USDC_DECIMALS, "", " USDC", hasAmount)
        keypad.setDeleteEnabled(input.text.isNotEmpty())
        message.text = LocaleController.getString("PerpsToFuturesBalance")
        next.text = LocaleController.getString("Continue")
        next.isEnabled = hasAmount
        next.isLoading = hasAmount
        updatePayment()
        if (!hasAmount) return
        request = scope.launch {
            delay(300)
            try {
                val selected = checkNotNull(token)
                val amount = BigDecimal(units, USDC_DECIMALS).stripTrailingZeros().toPlainString()
                val quote = prepare(accountId, amount, selected, false)
                ensureActive()
                preview = quote
                message.text = "Hyperliquid · ${quote.address.formatStartEndAddress(6, 6)}"
                updatePayment()
                next.isLoading = false
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failed(e)
            }
        }
    }

    private fun failed(error: Throwable) {
        preview = null
        message.text = error.depositError()
        updatePayment()
        next.isLoading = false
        next.text = LocaleController.getString("Retry")
    }

    private fun review() {
        val selected = token ?: return
        val estimate = preview ?: return
        next.isLoading = true
        request = scope.launch {
            try {
                val firm = if (estimate.isExpired) {
                    prepare(accountId, estimate.receiveAmount, selected, true)
                } else {
                    estimate
                }
                ensureActive()
                next.isLoading = false
                if (isDisappeared) return@launch
                check(PerpsStore.canDeposit(accountId) && firm.isReady(selected))
                preview = null
                push(
                    FuturesDepositReviewVC(
                        context,
                        accountId,
                        selected,
                        firm,
                        estimate.source.amount != firm.source.amount
                    )
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failed(e)
            }
        }
    }

    override fun viewWillAppear() {
        super.viewWillAppear()
        if (preview == null && input.amount(USDC_DECIMALS).signum() > 0 &&
            request?.isActive != true
        ) {
            estimate()
        }
    }
}

private suspend fun prepare(
    accountId: String,
    amount: String,
    token: MToken,
    isFirm: Boolean
): MApiPerpsBalanceDepositQuote {
    check(PerpsStore.canDeposit(accountId))
    val quote = WalletCore.call(
        ApiMethod.Perps.PrepareBalanceDeposit(accountId, amount, token, isFirm)
    )
    check(
        PerpsStore.canDeposit(accountId) &&
            quote.address.equals(
                PerpsStore.perpsAddress(AccountStore.activeAccount),
                ignoreCase = true
            ) &&
            quote.receiveAmount.toBigDecimal().compareTo(amount.toBigDecimal()) == 0 &&
            quote.source.tokenId == token.tokenId && quote.source.chain == token.chain &&
            quote.source.amount.toBigDecimal().signum() > 0
    )
    return quote
}

private fun MApiPerpsBalanceDepositQuote.isReady(token: MToken) =
    !id.isNullOrBlank() && !isExpired && networkFee != null &&
        (token.tokenId == PERPS_PAYMENT_TOKEN_ID || !depositAddress.isNullOrBlank())

@SuppressLint("ViewConstructor")
private class FuturesDepositReviewVC(
    context: Context,
    private val accountId: String,
    private val token: MToken,
    private var quote: MApiPerpsBalanceDepositQuote,
    private var changed: Boolean
) : WViewController(context),
    FuturesScreen {
    @Suppress("PropertyName")
    override val TAG = "FuturesDepositReview"
    override val shouldDisplayBottomBar = false
    override val displayedAccount = DisplayedAccount(accountId, AccountStore.isPushedTemporary)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val scroll = NestedScrollView(context).apply { id = View.generateViewId() }
    private val content = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    private val details = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    private val confirmButton = WButton(context).apply {
        text = LocaleController.getString("Confirm")
        setOnClickListener { confirm() }
    }
    private var consumed = false
    private val credit get() = "${quote.receiveAmount} USDC"
    private val debit get() = "${quote.source.amount} ${quote.source.symbol}"

    override fun setupViews() {
        super.setupViews()
        setupNavBar(true)
        setNavTitle(LocaleController.getString("PerpsDeposit"))
        scroll.addView(content)
        view.addView(scroll, ConstraintLayout.LayoutParams(MATCH_PARENT, 0))
        view.addView(confirmButton, ConstraintLayout.LayoutParams(0, WRAP_CONTENT))
        view.setConstraints {
            toTop(scroll)
            toCenterX(scroll)
            bottomToTop(scroll, confirmButton, 12f)
            toCenterX(confirmButton, 20f)
        }
        render()
        insetsUpdated()
        updateTheme()
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        content.setPaddingRelative(
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarStartInset,
            (navigationController?.getSystemBars()?.top ?: 0) + WNavigationBar.DEFAULT_HEIGHT.dp,
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset,
            0
        )
        view.setConstraints {
            toBottomPx(confirmButton, (navigationController?.getSystemBars()?.bottom ?: 0) + 16.dp)
        }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color)
        details.setBackgroundColor(WColor.Background.color, ViewConstants.BLOCK_RADIUS.dp)
    }

    private fun render() {
        content.removeAllViews()
        details.removeAllViews()
        content.addView(
            depositLabel(credit).apply {
                setStyle(BALANCE_PRIMARY_SIZE, WFont.Balance)
                setTextColor(WColor.PrimaryText)
                setPadding(0, 16.dp, 0, 4.dp)
            }
        )
        content.addView(depositLabel(LocaleController.getString("PerpsToFuturesBalance")))
        if (changed) {
            content.addView(
                depositLabel(LocaleController.getString("PerpsBalanceDepositUpdated")).apply {
                    setTextColor(WColor.Orange)
                    setPadding(16.dp, 12.dp, 16.dp, 0)
                }
            )
        }
        val fee = checkNotNull(quote.networkFee)
        val networkFee = "${fee.amount} ${fee.symbol}"
        val rows = listOfNotNull(
            row("You Pay", debit),
            quote.bridgeFee?.let { row("PerpsBridgeFee", "$it USDC") },
            row(
                "Network Fee",
                if (fee.isMaximum) {
                    LocaleController.getStringWithKeyValues(
                        "Up to %amount%",
                        listOf("%amount%" to networkFee)
                    )
                } else {
                    networkFee
                }
            ),
            addressRow("PerpsBalance", quote.address, "Hyperliquid · "),
            row("Network", token.mBlockchain?.displayName ?: quote.source.chain),
            quote.source.tokenAddress?.takeIf {
                quote.depositAddress != null
            }?.let { addressRow("Contract Address", it) },
            quote.depositAddress?.let { addressRow("Receiving Address", it) },
            quote.depositMemo?.let { row("Memo", it) }
        )
        rows.forEachIndexed { index, row ->
            row.setLast(index == rows.lastIndex)
            details.addView(row)
        }
        content.addView(
            details,
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                topMargin =
                    20.dp
            }
        )
    }

    private fun row(key: String, value: String) =
        KeyValueRowView(context, LocaleController.getString(key), value)

    private fun addressRow(key: String, address: String, prefix: String = "") =
        row(key, prefix + address.formatStartEndAddress(6, 6)).apply {
            setOnClickListener { showAlert(LocaleController.getString(key), address) }
        }

    private fun confirm() {
        if (confirmButton.isLoading || consumed) return
        if (!PerpsStore.canDeposit(accountId)) {
            showAlert(
                LocaleController.getString("Error"),
                LocaleController.getString("PerpsUnavailable")
            )
            return
        }
        if (quote.isExpired) {
            refresh()
            return
        }
        ProtectedActionAuth.confirm(
            onConfirmed = ::submit,
            requiresFreshAuthentication = true,
            onPasscodeRequired = {
                push(
                    FuturesPasscodeConfirmVC(
                        context,
                        PasscodeViewState.CustomHeader(
                            passcodeHeader(),
                            LocaleController.getString("Confirm")
                        ),
                        task = ::submit
                    )
                )
            }
        )
    }

    private fun refresh() {
        confirmButton.isLoading = true
        scope.launch {
            try {
                val updated = prepare(accountId, quote.receiveAmount, token, true)
                check(updated.isReady(token))
                quote = updated
                changed = true
                render()
                scroll.scrollTo(0, 0)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                showAlert(LocaleController.getString("Error"), e.depositError())
            } finally {
                confirmButton.isLoading = false
            }
        }
    }

    private fun passcodeHeader(): View {
        val height = window?.windowView?.height ?: 0
        return PasscodeHeaderSendView(
            WeakReference(this),
            (height * PasscodeScreenView.TOP_HEADER_MAX_HEIGHT_RATIO).roundToInt(),
            titleSizeSp = BALANCE_PRIMARY_SIZE
        ).apply {
            config(
                TokenStore.getToken(PERPS_PAYMENT_TOKEN_ID)?.let { Content.of(it, false) }
                    ?: Content(Content.Image.Empty),
                credit,
                LocaleController.getString("PerpsToFuturesBalance")
            )
        }
    }

    private fun submit(enclaveToken: String) {
        if (consumed || confirmButton.isLoading) return
        val quoteId = quote.id ?: return
        val hasPasscode =
            navigationController?.viewControllers?.lastOrNull() is FuturesPasscodeConfirmVC
        if (!PerpsStore.canDeposit(accountId) || quote.isExpired) {
            if (hasPasscode) pop()
            if (PerpsStore.canDeposit(accountId)) {
                refresh()
            } else {
                showAlert(
                    LocaleController.getString("Error"),
                    LocaleController.getString("PerpsUnavailable")
                )
            }
            return
        }
        consumed = true
        confirmButton.isLoading = true
        view.lockView()
        scope.launch {
            val result = try {
                WalletCore.call(
                    ApiMethod.Perps.SubmitBalanceDeposit(accountId, enclaveToken, quoteId)
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                submissionFailed(e.depositError(), hasPasscode)
                return@launch
            }
            val error = result.error
            val hash = result.mfaRequestHash
            when {
                error != null -> submissionFailed(futuresErrorText(error), hasPasscode)

                hash != null -> {
                    view.unlockView()
                    push(MfaActionConfirmVC(context, hash, MfaActionConfirmVC.Chip(token, debit))) {
                        if (hasPasscode) navigationController?.removePrevViewControllerOnly()
                    }
                }

                else -> {
                    val key =
                        if (result.isPending) "EvmUserOperationPending" else "PerpsAddingToBalance"
                    Toast.makeText(
                        context,
                        LocaleController.getString(key),
                        Toast.LENGTH_LONG
                    ).show()
                    PerpsStore.loadSnapshot(force = true)
                    window?.dismissLastNav()
                }
            }
        }
    }

    private fun submissionFailed(message: String, hasPasscode: Boolean) {
        if (hasPasscode) pop()
        view.unlockView()
        confirmButton.isLoading = false
        // The SDK consumes the quote even on rejection. A retry must return to the amount screen.
        confirmButton.text = LocaleController.getString("Retry")
        confirmButton.setOnClickListener { pop() }
        showAlert(LocaleController.getString("Error"), message)
    }
}
