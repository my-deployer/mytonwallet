package io.mywallet.app_air.ledger.screens.ledgerConnect

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.appcompat.widget.AppCompatImageView
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.constraintlayout.widget.ConstraintLayout.LayoutParams.MATCH_CONSTRAINT
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.isGone
import androidx.core.view.isVisible
import io.mywallet.app_air.ledger.LedgerManager
import io.mywallet.app_air.ledger.connectionManagers.LedgerBleManager
import io.mywallet.app_air.ledger.connectionManagers.LedgerE2eManager
import io.mywallet.app_air.ledger.screens.ledgerConnect.views.LedgerConnectStepStatusView
import io.mywallet.app_air.ledger.screens.ledgerConnect.views.LedgerConnectStepView
import io.mywallet.app_air.ledger.screens.ledgerWallets.LedgerWalletsVC
import io.mywallet.app_air.uicomponents.R as UIComponentsR
import io.mywallet.app_air.uicomponents.base.WNavigationBar
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.commonViews.ReversedCornerViewUpsideDown
import io.mywallet.app_air.uicomponents.commonViews.successToast.ActivityWaiter
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToast
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToastHeaderSource
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToastOverlay
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingDp
import io.mywallet.app_air.uicomponents.extensions.setPaddingLocalized
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.viewControllers.MfaActionConfirmVC
import io.mywallet.app_air.uicomponents.widgets.WButton
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WScrollView
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.menu.WMenuPopup
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uicomponents.widgets.setOnMenuClickListener
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletbasecontext.theme.ThemeManager
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat
import io.mywallet.app_air.walletcontext.R
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcontext.utils.VerticalImageSpan
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.api.StakingOperation
import io.mywallet.app_air.walletcore.helpers.ActivityHelpers
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiForeignUnstakeDraft
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.moshi.ApiTonConnectProof
import io.mywallet.app_air.walletcore.moshi.LocalActivityParams
import io.mywallet.app_air.walletcore.moshi.MApiSubmitTransferOptions
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.moshi.StakingState
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.DApp.ConfirmDappRequestConnect
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.DApp.ConfirmDappRequestConnect.Request
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.DApp.ConfirmDappRequestSendTransaction
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.DApp.ConfirmWalletConnectPaySignData
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.DApp.ConfirmWalletConnectPaySignTransaction
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.DApp.SignDappProof
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.Domains.SubmitDnsChangeWallet
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.Domains.SubmitDnsRenewal
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.Nft.SubmitNftTransfer
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.Staking.SubmitStakingClaimOrUnlock
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.Transfer.SignDappTransfers
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.Transfer.SignDappTransfers.Options
import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.lang.ref.WeakReference
import java.math.BigInteger
import kotlin.math.max
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONObject

class LedgerConnectVC(
    context: Context,
    private val mode: Mode,
    private val headerView: View? = null,
    private val onCancel: (() -> Unit)? = null
) : WViewController(context),
    WThemedView,
    WalletCore.EventObserver,
    SuccessToastHeaderSource {
    @Suppress("ktlint:standard:property-naming")
    override val TAG = "LedgerConnect"

    override val successToastHeader: View?
        get() = headerView

    override val isContentWidthCapped = true

    companion object {
        /** Why the device can't sign a dApp's message on the chain, which the user learns before connecting it */
        fun messageSigningRefusal(operationChain: String): String? {
            val chain = MBlockchain.valueOfOrNull(operationChain) ?: return null
            if (chain.isLedgerMessageSigningSupported) return null

            return LocaleController.getString("Ledger can't sign messages on %chain%.")
                .replace("%chain%", chain.displayName)
        }
    }

    sealed class Mode {
        /** Imports wallets of the device as new accounts, from the chain the user picks on the screen */
        data class AddAccount(val network: MBlockchainNetwork) : Mode()

        /** Adds a wallet of the chain, which the user picks from the device's wallets, to a Ledger account */
        data class AddChain(
            override val accountId: String,
            val chain: MBlockchain,
            val onDone: () -> Unit
        ) : Mode()

        data class ConnectToSubmitTransfer(
            val address: String,
            val signData: SignData,
            /**
             * The end of the action once signed: the header flies into this toast, and [onDone] runs as the flow
             * closes under it
             */
            val successToast: SuccessToast? = null,
            val onDone: () -> Unit
        ) : Mode() {
            override val accountId: String
                get() = signData.accountId
        }

        open val accountId: String?
            get() = null
    }

    sealed class SignData {
        abstract val accountId: String

        protected fun operationAppChain(operationChain: String) =
            MBlockchain.valueOfOrNull(operationChain) ?: MBlockchain.ton

        /** The chain whose Ledger app signs the data */
        open val appChain: MBlockchain
            get() = MBlockchain.ton

        data class SignTransfer(
            override val accountId: String,
            val transferOptions: MApiSubmitTransferOptions,
            val tokenId: String,
            val localActivityParams: LocalActivityParams? = null,
            val payload: JSONObject? = null
        ) : SignData() {
            override val appChain: MBlockchain
                get() = TokenStore.getToken(tokenId)?.mBlockchain ?: MBlockchain.ton
        }

        data class SignDappTransfers(
            override val accountId: String,
            val update: ApiUpdate.ApiUpdateDappSendTransactions
        ) : SignData() {
            override val appChain get() = operationAppChain(update.operationChain)
        }

        data class SignDappData(
            override val accountId: String,
            val update: ApiUpdate.ApiUpdateDappSignData
        ) : SignData() {
            override val appChain get() = operationAppChain(update.operationChain)
        }

        data class SignWalletConnectPayTransfers(
            override val accountId: String,
            val update: ApiUpdate.ApiUpdateWalletConnectPaySignTransaction
        ) : SignData() {
            override val appChain get() = operationAppChain(update.operationChain)
        }

        data class SignWalletConnectPaySignData(
            override val accountId: String,
            val update: ApiUpdate.ApiUpdateWalletConnectPaySignData
        ) : SignData() {
            override val appChain get() = operationAppChain(update.operationChain)
        }

        data class SignLedgerProof(
            override val accountId: String,
            val operationChain: String,
            val promiseId: String,
            val proof: ApiTonConnectProof
        ) : SignData()

        data class SignNftTransfer(
            override val accountId: String,
            val nfts: List<ApiNft>,
            val toAddress: String,
            val comment: String?,
            val realFee: BigInteger?,
            val isNftBurn: Boolean
        ) : SignData() {
            override val appChain get() = nfts.firstOrNull()?.chain ?: MBlockchain.ton
        }

        data class Staking(val operation: StakingOperation) : SignData() {
            override val accountId get() = operation.accountId
        }

        data class ForeignUnstake(
            override val accountId: String,
            val chain: String,
            val providerName: String,
            val draft: ApiForeignUnstakeDraft
        ) : SignData()

        data class ClaimRewards(
            override val accountId: String,
            val stakingState: StakingState,
            val realFee: BigInteger
        ) : SignData()

        data class RenewNfts(
            override val accountId: String,
            val nfts: List<ApiNft>,
            val realFee: BigInteger
        ) : SignData()

        data class LinkNftToWallet(
            override val accountId: String,
            val nft: ApiNft,
            val address: String?,
            val realFee: BigInteger
        ) : SignData()
    }

    override val shouldDisplayTopBar = true
    override val shouldDisplayBottomBar = true

    private val ledgerImage = AppCompatImageView(context).apply {
        id = View.generateViewId()
    }

    private val connectLedgerStep = LedgerConnectStepView(
        context,
        LocaleController.getString("Connect your Ledger")
    ).apply {
        state = LedgerConnectStepStatusView.State.IN_PROGRESS
    }

    /** The chain whose app the device must have open; an import lets the user change it */
    private var chain: MBlockchain = when (mode) {
        is Mode.AddAccount -> MBlockchain.ton
        is Mode.AddChain -> mode.chain
        is Mode.ConnectToSubmitTransfer -> mode.signData.appChain
    }

    /** The network whose app of the chain the device opens, which differs for some chains, such as Bitcoin Test */
    private val network: MBlockchainNetwork = when (mode) {
        is Mode.AddAccount -> mode.network
        is Mode.AddChain -> MBlockchainNetwork.ofAccountId(mode.accountId)
        is Mode.ConnectToSubmitTransfer -> MBlockchainNetwork.ofAccountId(mode.accountId)
    }

    private val openAppStep = LedgerConnectStepView(context, openAppStepText())

    private val signOnDeviceStep: LedgerConnectStepView by lazy {
        LedgerConnectStepView(
            context,
            LocaleController.getString(
                if (mode is Mode.ConnectToSubmitTransfer &&
                    mode.signData is SignData.SignLedgerProof
                ) {
                    "\$ledger_verify_address_on_device"
                } else {
                    "Please confirm transfer on your Ledger"
                }
            )
        )
    }

    private val stepsView = LinearLayout(context).apply {
        id = UIComponentsR.id.ledger_connect_steps
        orientation = LinearLayout.VERTICAL
        addView(connectLedgerStep, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        addView(openAppStep, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        if (mode is Mode.ConnectToSubmitTransfer) {
            addView(signOnDeviceStep, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        }
        gravity = Gravity.START
    }

    private val tryAgainButton = WButton(context, WButton.Type.PRIMARY).apply {
        id = UIComponentsR.id.ledger_connect_try_again
        visibility = View.INVISIBLE
    }

    private val informationView: WView by lazy {
        WView(context).apply {
            addView(
                ledgerImage,
                ViewGroup.LayoutParams(
                    WRAP_CONTENT,
                    if (headerView == null) 300.dp else 150.dp
                )
            )
            ledgerImage.setPaddingDp(16)
            setPadding(0, 0, 0, 16.dp)
            addView(stepsView, ViewGroup.LayoutParams(0, WRAP_CONTENT))
            chainView?.let { addView(it, ViewGroup.LayoutParams(0, 48.dp)) }
            addView(connectionTypeView, ViewGroup.LayoutParams(0, 48.dp))
            setConstraints {
                toTop(ledgerImage)
                toCenterX(ledgerImage)
                setVerticalBias(stepsView.id, 0f)
                topToBottom(stepsView, ledgerImage)
                toCenterX(stepsView, 48f)
                toCenterX(connectionTypeView, 40f)
                chainView?.let {
                    toCenterX(it, 40f)
                    topToBottom(it, stepsView, 16f)
                }
                topToBottom(connectionTypeView, stepsView, 16f)
                toBottom(connectionTypeView)
            }
        }
    }

    private val chainLabel = WLabel(context).apply {
        text = LocaleController.getString("Blockchain")
        setStyle(adaptiveFontSize(), WFont.Medium)
    }

    private val chainValue = WLabel(context).apply {
        id = UIComponentsR.id.ledger_connect_chain
        setStyle(adaptiveFontSize(), WFont.Medium)
    }

    /** Present in an import only, and shown while there is another chain of Ledger to pick */
    private val chainView: WView? by lazy {
        if (mode !is Mode.AddAccount) return@lazy null

        WView(context).apply {
            addView(chainLabel)
            addView(chainValue)
            setConstraints {
                toStart(chainLabel, 16f)
                toCenterY(chainLabel)
                toEnd(chainValue, 16f)
                toCenterY(chainValue)
            }
            chainValue.setOnMenuClickListener {
                WMenuPopup.present(
                    this,
                    MBlockchain.ledgerChains.map { ledgerChain ->
                        WMenuPopup.Item(null, ledgerChain.displayName, false) {
                            selectChain(ledgerChain)
                        }
                    },
                    xOffset = width - 116.dp,
                    popupWidth = WRAP_CONTENT,
                    positioning = WMenuPopup.Positioning.ALIGNED
                )
            }
        }
    }

    private fun updateChainView() {
        val chainView = chainView ?: return
        val isShown = MBlockchain.ledgerChains.any { it != chain }
        chainView.isVisible = isShown
        informationView.setConstraints {
            if (isShown) {
                topToBottom(connectionTypeView, chainView, 8f)
            } else {
                topToBottom(connectionTypeView, stepsView, 16f)
            }
        }
    }

    val connectionTypeLabel = WLabel(context).apply {
        text = LocaleController.getString("Connection Type")
        setStyle(adaptiveFontSize(), WFont.Medium)
    }

    val connectionTypeValue = WLabel(context).apply {
        setStyle(adaptiveFontSize(), WFont.Medium)
    }

    val connectionTypeView: WView by lazy {
        WView(context).apply {
            addView(connectionTypeLabel)
            addView(connectionTypeValue)
            setConstraints {
                toStart(connectionTypeLabel, 16f)
                toCenterY(connectionTypeLabel)
                toEnd(connectionTypeValue, 16f)
                toCenterY(connectionTypeValue)
            }
        }
    }

    private val contentView: WView by lazy {
        WView(context).apply {
            headerView?.let {
                // A header that lays its children out against its own id keeps it
                if (headerView.id == View.NO_ID) headerView.id = View.generateViewId()
                addView(headerView, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            }
            addView(informationView, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            setConstraints {
                headerView?.let {
                    toTop(headerView)
                    topToBottomPx(informationView, headerView, ViewConstants.GAP.dp)
                } ?: run {
                    toTop(informationView)
                }
            }

            connectionTypeValue.setOnMenuClickListener {
                WMenuPopup.present(
                    connectionTypeView,
                    listOf(
                        WMenuPopup.Item(
                            null,
                            LocaleController.getString("Bluetooth"),
                            false
                        ) {
                            tryAgain(LedgerManager.ConnectionMode.BLE)
                            updateConnectionTypeView()
                        },
                        WMenuPopup.Item(
                            null,
                            LocaleController.getString("USB"),
                            false
                        ) {
                            tryAgain(LedgerManager.ConnectionMode.USB)
                            updateConnectionTypeView()
                        }
                    ),
                    xOffset = connectionTypeView.width - 116.dp,
                    popupWidth = WRAP_CONTENT,
                    positioning = WMenuPopup.Positioning.ALIGNED
                )
            }
        }
    }

    private val scrollView by lazy {
        WScrollView(WeakReference(this)).apply {
            clipToPadding = false
            addView(
                contentView,
                ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
            )
            onScrollStateChange = {
                updateBlurViews(scrollView = this)
            }
            setOnScrollChangeListener { _, _, _, _, _ ->
                updateBlurViews(scrollView = this)
            }
            overScrollMode = ScrollView.OVER_SCROLL_ALWAYS
            isVerticalScrollBarEnabled = false
        }
    }

    private val bottomReversedCornerViewUpsideDown: ReversedCornerViewUpsideDown =
        ReversedCornerViewUpsideDown(context, scrollView).apply {
            isGone = true
        }

    override fun setupViews() {
        super.setupViews()

        LedgerManager.init(context.applicationContext)

        title = when (mode) {
            is Mode.AddAccount, is Mode.AddChain -> {
                LocaleController.getString("Add Wallet")
            }

            is Mode.ConnectToSubmitTransfer -> {
                LocaleController.getString("Confirm")
            }
        }
        setupNavBar(true)
        if (navigationController?.viewControllers?.size == 1) {
            navigationBar?.addCloseButton()
        }

        view.addView(
            scrollView,
            ConstraintLayout.LayoutParams(0, 0).apply {
                matchConstraintMaxWidth = WWindow.WIDE_LAYOUT_INNER_WIDTH_DP.dp
            }
        )
        view.addView(
            bottomReversedCornerViewUpsideDown,
            ConstraintLayout.LayoutParams(
                MATCH_PARENT,
                MATCH_CONSTRAINT
            )
        )
        view.addView(tryAgainButton, ViewGroup.LayoutParams(0, WRAP_CONTENT))
        view.setConstraints {
            allEdges(scrollView)
            topToTop(
                bottomReversedCornerViewUpsideDown,
                tryAgainButton,
                -ViewConstants.GAP - ViewConstants.BLOCK_RADIUS
            )
            toBottom(bottomReversedCornerViewUpsideDown)
            toCenterX(tryAgainButton, 20f)
            constrainMaxWidth(tryAgainButton.id, WWindow.WIDE_LAYOUT_INNER_WIDTH_DP.dp - 40.dp)
            toBottomPx(
                tryAgainButton,
                20.dp + max(
                    (navigationController?.getSystemBars()?.bottom ?: 0),
                    (navigationController?.imeInsetBottom ?: 0)
                )
            )
        }
        updateChainView()
        updateTheme()

        initBluetooth()
        tryAgain(LedgerManager.activeMode)

        WalletCore.registerObserver(this)
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color)
        headerView?.setBackgroundColor(
            WColor.Background.color,
            0f,
            ViewConstants.BLOCK_RADIUS.dp
        )
        informationView.setBackgroundColor(
            WColor.Background.color,
            ViewConstants.BLOCK_RADIUS.dp
        )
        connectionTypeView.setBackgroundColor(WColor.SecondaryBackground.color, 16f.dp)
        connectionTypeLabel.setTextColor(WColor.PrimaryText.color)
        connectionTypeValue.setTextColor(WColor.SecondaryText.color)
        updateConnectionTypeView()
        chainView?.setBackgroundColor(WColor.SecondaryBackground.color, 16f.dp)
        chainLabel.setTextColor(WColor.PrimaryText.color)
        chainValue.setTextColor(WColor.SecondaryText.color)
        chainValue.text = withMenuArrow(chain.displayName)
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        scrollView.setPaddingLocalized(
            ViewConstants.HORIZONTAL_PADDINGS.dp + additionalTabletPadding + systemBarStartInset,
            (navigationController?.getSystemBars()?.top ?: 0) +
                WNavigationBar.DEFAULT_HEIGHT.dp,
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset,
            ViewConstants.GAP.dp + tryAgainButton.buttonHeight + 20.dp + max(
                (navigationController?.getSystemBars()?.bottom ?: 0),
                (navigationController?.imeInsetBottom ?: 0)
            )
        )
        view.setConstraints {
            toBottomPx(
                tryAgainButton,
                20.dp + max(
                    (navigationController?.getSystemBars()?.bottom ?: 0),
                    (navigationController?.imeInsetBottom ?: 0)
                )
            )
        }
    }

    private fun updateConnectionTypeView() {
        ledgerImage.setImageResource(
            if (LedgerManager.activeMode == LedgerManager.ConnectionMode.USB) {
                if (ThemeManager.isDark) {
                    R.drawable.img_ledger_usb_dark
                } else {
                    R.drawable.img_ledger_usb_light
                }
            } else {
                if (ThemeManager.isDark) {
                    R.drawable.img_ledger_bluetooth_dark
                } else {
                    R.drawable.img_ledger_bluetooth_light
                }
            }
        )

        connectionTypeValue.text = withMenuArrow(
            LocaleController.getString(
                if (
                    (
                        LedgerManager.activeMode
                            ?: LedgerManager.ConnectionMode.BLE
                        ) == LedgerManager.ConnectionMode.BLE
                ) {
                    "Bluetooth"
                } else {
                    "USB"
                }
            )
        )
    }

    private fun withMenuArrow(text: String): CharSequence {
        val ss = SpannableStringBuilder("$text ")
        context.getDrawableCompat(
            io.mywallet.app_air.icons.R.drawable.ic_arrow_bottom_8
        )?.let { drawable ->
            drawable.mutate()
            drawable.setTint(WColor.SecondaryText.color)
            val width = 8.dp
            val height = 4.dp
            drawable.setBounds(0, 0, width, height)
            val imageSpan = VerticalImageSpan(drawable)
            ss.append(" ", imageSpan, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        return ss
    }

    private fun openAppStepText() = LocaleController.getString("Unlock it and open the %chain% App")
        .replace("%chain%", chain.ledgerAppName)

    private fun selectChain(newChain: MBlockchain) {
        if (newChain == chain || newChain !in MBlockchain.ledgerChains) return
        chain = newChain
        updateChainView()
        openAppStep.setStepText(openAppStepText())
        chainValue.text = withMenuArrow(chain.displayName)
        tryAgain(LedgerManager.activeMode)
    }

    // Bluetooth adapter (turn on bluetooth if required), null on a device without Bluetooth
    private var bluetoothAdapter: BluetoothAdapter? = null
    private val bluetoothStateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.action) {
                BluetoothAdapter.ACTION_STATE_CHANGED -> {
                    when (
                        intent.getIntExtra(
                            BluetoothAdapter.EXTRA_STATE,
                            BluetoothAdapter.ERROR
                        )
                    ) {
                        BluetoothAdapter.STATE_ON -> {
                            startBleConnection()
                        }

                        BluetoothAdapter.STATE_OFF -> {
                            onUpdate(
                                LedgerManager.ConnectionState.Error(
                                    step = LedgerManager.ConnectionState.Error.Step.CONNECT,
                                    shortMessage = null
                                )
                            )
                        }
                    }
                }
            }
        }
    }

    private var bluetoothReceiverRegistered = false
    private fun initBluetooth() {
        val bluetoothManager =
            context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager ?: return
        bluetoothAdapter = bluetoothManager.adapter ?: return

        if (!bluetoothReceiverRegistered) {
            ContextCompat.registerReceiver(
                context,
                bluetoothStateReceiver,
                IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED),
                ContextCompat.RECEIVER_NOT_EXPORTED
            )
            bluetoothReceiverRegistered = true
        }
    }

    private var tryAgainButtonToOpenSettings: Boolean? = null
    private fun configureTryAgainButton(toOpenSettings: Boolean) {
        if (this.tryAgainButtonToOpenSettings == toOpenSettings) return
        this.tryAgainButtonToOpenSettings = toOpenSettings
        tryAgainButton.setText(
            text = LocaleController.getString(
                if (toOpenSettings) "Open Settings" else "Try Again"
            ),
            isAnimated = true
        )
        tryAgainButton.setOnClickListener {
            if (toOpenSettings) {
                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                val uri = Uri.fromParts("package", context.applicationContext.packageName, null)
                intent.data = uri
                window?.startActivity(intent)
            } else {
                tryAgain(LedgerManager.activeMode)
            }
        }
    }

    private fun tryAgain(connectionMode: LedgerManager.ConnectionMode?) {
        // TODO:: We can later check if any ledger devices are connected using USB and use USB as default in that case
        val defaultMode = LedgerManager.ConnectionMode.BLE
        val activeMode = connectionMode ?: defaultMode
        LedgerManager.activeMode = activeMode
        // The fake device of the E2E cases needs neither Bluetooth nor its permission
        if (LedgerE2eManager.isEnabled) {
            startBleConnection()
            return
        }
        when (activeMode) {
            LedgerManager.ConnectionMode.BLE -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    if (!LedgerBleManager.isPermissionGranted()) {
                        window?.requestPermissions(
                            arrayOf(
                                Manifest.permission.BLUETOOTH_SCAN,
                                Manifest.permission.BLUETOOTH_CONNECT
                            )
                        ) { _, grantResults ->
                            if (grantResults.isNotEmpty() &&
                                grantResults.all { it == PackageManager.PERMISSION_GRANTED }
                            ) {
                                checkAndEnableBluetooth()
                            } else {
                                onUpdate(
                                    LedgerManager.ConnectionState.Error(
                                        step = LedgerManager.ConnectionState.Error.Step.CONNECT,
                                        shortMessage = LocaleController.getString(
                                            "Permission Denied"
                                        )
                                    )
                                )
                                val showsRationale = window?.let {
                                    ActivityCompat.shouldShowRequestPermissionRationale(
                                        it,
                                        Manifest.permission.BLUETOOTH_SCAN
                                    )
                                }
                                if (showsRationale == false) {
                                    configureTryAgainButton(toOpenSettings = true)
                                }
                            }
                        }
                    } else {
                        checkAndEnableBluetooth()
                    }
                } else {
                    checkAndEnableBluetooth()
                }
            }

            LedgerManager.ConnectionMode.USB -> {
                startUsbConnection()
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun checkAndEnableBluetooth() {
        val bluetoothAdapter = bluetoothAdapter ?: run {
            showBluetoothError("Bluetooth unavailable")
            return
        }
        if (!bluetoothAdapter.isEnabled) {
            val enableBtIntent = Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE)
            enableBtIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try {
                window?.startActivity(enableBtIntent)
            } catch (_: SecurityException) {
                showBluetoothError("\$bluetooth_enable_guide")
            } catch (_: ActivityNotFoundException) {
                showBluetoothError("\$bluetooth_enable_guide")
            }
        } else {
            startBleConnection()
        }
    }

    private fun showBluetoothError(messageKey: String) {
        // Posted, as the step measures the message by its own width, which is 0 before the first layout
        view.post {
            onUpdate(
                LedgerManager.ConnectionState.Error(
                    step = LedgerManager.ConnectionState.Error.Step.CONNECT,
                    shortMessage = LocaleController.getString(messageKey)
                )
            )
        }
    }

    private fun startBleConnection() {
        LedgerManager.startConnection(LedgerManager.ConnectionMode.BLE, chain, network, onUpdate = {
            onUpdate(it)
        })
    }

    private fun startUsbConnection() {
        LedgerManager.startConnection(LedgerManager.ConnectionMode.USB, chain, network, onUpdate = {
            onUpdate(it)
        })
    }

    private fun finalizeValidation() {
        val mode = mode as Mode.ConnectToSubmitTransfer
        CoroutineScope(Dispatchers.IO).launch {
            when (val signData = mode.signData) {
                is SignData.SignTransfer -> {
                    try {
                        val id = WalletCore.call(
                            ApiMethod.Transfer.SubmitTransfer(
                                signData.appChain,
                                options = signData.transferOptions
                            )
                        ).activityId
                        signedActivityId = id?.let { ActivityHelpers.getTxIdFromId(it) }
                        Handler(Looper.getMainLooper()).post {
                            if (finishWithSuccessToast(signedActivityId, closesFlow = true)) {
                                return@post
                            }
                            mode.onDone()
                            receivedLocalActivities?.firstOrNull {
                                it.getTxHash() ==
                                    signedActivityId
                            }
                                ?.let {
                                    checkReceivedActivity(it)
                                }
                        }
                    } catch (e: Exception) {
                        handleSigningFailure("submit-transfer", e)
                    }
                }

                is SignData.SignDappTransfers -> {
                    try {
                        val account =
                            AccountStore.accountById(signData.update.accountId) ?: return@launch
                        val dappChain =
                            account.dappChain(signData.update.operationChain) ?: return@launch
                        val signResult = WalletCore.call(
                            SignDappTransfers(
                                dappChain = dappChain,
                                accountId = signData.update.accountId,
                                transactions = signData.update.transactions,
                                options = Options(
                                    enclaveToken = null,
                                    validUntil = signData.update.validUntil,
                                    vestingAddress = signData.update.vestingAddress,
                                    isLegacyOutput = signData.update.isLegacyOutput
                                )
                            )
                        )
                        // Ledger flow never produces an MFA request — the device sign
                        // is the second factor — so we only have to handle the array
                        // shape here.
                        val signedMessages = when (signResult) {
                            is org.json.JSONArray -> signResult
                            is List<*> -> org.json.JSONArray(signResult)
                            else -> org.json.JSONArray(signResult?.toString().orEmpty())
                        }
                        WalletCore.call(
                            ConfirmDappRequestSendTransaction(
                                signData.update.promiseId,
                                signedMessages
                            )
                        )
                        Handler(Looper.getMainLooper()).post {
                            mode.onDone()
                        }
                    } catch (e: Exception) {
                        handleSigningFailure("sign-dapp-transfers", e)
                    }
                }

                is SignData.SignWalletConnectPayTransfers -> {
                    try {
                        val account =
                            AccountStore.accountById(signData.update.accountId) ?: return@launch
                        val dappChain =
                            account.dappChain(signData.update.operationChain) ?: return@launch
                        val signResult = WalletCore.call(
                            SignDappTransfers(
                                dappChain = dappChain,
                                accountId = signData.update.accountId,
                                transactions = signData.update.transactions,
                                options = Options(
                                    enclaveToken = null,
                                    validUntil = signData.update.validUntil,
                                    vestingAddress = null,
                                    isLegacyOutput = signData.update.isLegacyOutput
                                        ?: signData.update.isSignOnly
                                )
                            )
                        )
                        val signedTransactions = when (signResult) {
                            is org.json.JSONArray -> signResult
                            is List<*> -> org.json.JSONArray(signResult)
                            else -> org.json.JSONArray(signResult?.toString().orEmpty())
                        }
                        WalletCore.call(
                            ConfirmWalletConnectPaySignTransaction(
                                signData.update.promiseId,
                                signedTransactions
                            )
                        )
                        Handler(Looper.getMainLooper()).post {
                            mode.onDone()
                        }
                    } catch (e: Exception) {
                        handleSigningFailure("wallet-connect-pay-transfers", e)
                    }
                }

                is SignData.SignWalletConnectPaySignData -> {
                    try {
                        val account =
                            AccountStore.accountById(signData.update.accountId) ?: return@launch
                        val dappChain =
                            account.dappChain(signData.update.operationChain) ?: return@launch
                        val signedData = WalletCore.call(
                            ApiMethod.Transfer.SignDappData(
                                dappChain = dappChain,
                                accountId = signData.update.accountId,
                                dappUrl = signData.update.merchant.name,
                                payloadToSign = signData.update.payloadToSign,
                                enclaveToken = ""
                            )
                        )
                        WalletCore.call(
                            ConfirmWalletConnectPaySignData(
                                signData.update.promiseId,
                                signedData
                            )
                        )
                        Handler(Looper.getMainLooper()).post {
                            mode.onDone()
                        }
                    } catch (e: Exception) {
                        handleSigningFailure("wallet-connect-pay-sign-data", e)
                    }
                }

                is SignData.SignLedgerProof -> {
                    try {
                        Handler(Looper.getMainLooper()).post {
                            view.unlockView()
                        }
                        val account = AccountStore.accountById(signData.accountId) ?: return@launch
                        val dappChain = account.dappChain(signData.operationChain) ?: return@launch
                        val dappChains = listOf(dappChain)
                        val signResult = WalletCore.call(
                            SignDappProof(
                                dappChains,
                                account.accountId,
                                signData.proof,
                                ""
                            )
                        )
                        WalletCore.call(
                            ConfirmDappRequestConnect(
                                signData.promiseId,
                                Request(
                                    accountId = account.accountId,
                                    proofSignatures = signResult.signatures,
                                    proofPublicKeys = signResult.publicKeys
                                )
                            )
                        )
                        Handler(Looper.getMainLooper()).post {
                            mode.onDone()
                        }
                    } catch (e: Exception) {
                        handleSigningFailure("sign-ledger-proof", e)
                    }
                }

                is SignData.SignNftTransfer -> {
                    try {
                        val nfts = signData.nfts
                        if (nfts.isEmpty()) throw IllegalStateException("No NFT selected")
                        val realFeePerNft = signData.realFee?.let { it / nfts.size.toBigInteger() }
                        var lastActivityId: String? = null
                        nfts.forEachIndexed { index, nft ->
                            if (sentNftAddresses.contains(nft.address)) return@forEachIndexed
                            Handler(Looper.getMainLooper()).post {
                                signOnDeviceStep.setSubtitle(
                                    LocaleController.getStringWithKeyValues(
                                        $$"$ledger_confirm_progress",
                                        listOf(
                                            "%current%" to (index + 1).toString(),
                                            "%total%" to nfts.size.toString()
                                        )
                                    )
                                )
                            }
                            val result = WalletCore.call(
                                SubmitNftTransfer(
                                    chain = nft.chain ?: MBlockchain.ton,
                                    accountId = signData.accountId,
                                    enclaveToken = "",
                                    nfts = listOf(nft),
                                    address = signData.toAddress,
                                    comment = signData.comment,
                                    fee = realFeePerNft ?: BigInteger.ZERO,
                                    isNftBurn = signData.isNftBurn
                                )
                            )
                            sentNftAddresses.add(nft.address)
                            lastActivityId =
                                MBlockchain.ton.idToTxHash(result.activityIds?.lastOrNull())
                        }
                        signedActivityId = lastActivityId
                        Handler(Looper.getMainLooper()).post {
                            signOnDeviceStep.setSubtitle(null)
                            if (finishWithSuccessToast(signedActivityId, closesFlow = true)) {
                                return@post
                            }
                            mode.onDone()
                            receivedLocalActivities?.firstOrNull {
                                it.getTxHash() ==
                                    signedActivityId
                            }
                                ?.let {
                                    checkReceivedActivity(it)
                                }
                        }
                    } catch (e: Exception) {
                        handleSigningFailure("submit-nft-transfer", e) {
                            signOnDeviceStep.setSubtitle(null)
                        }
                    }
                }

                is SignData.Staking -> {
                    try {
                        check(signData.accountId == AccountStore.activeAccountId)
                        val result = signData.operation.submit(enclaveToken = "")
                        signedActivityId =
                            result.activityId?.let { ActivityHelpers.getTxIdFromId(it) }
                        Handler(Looper.getMainLooper()).post {
                            if (finishWithSuccessToast(signedActivityId, closesFlow = true)) {
                                return@post
                            }
                            mode.onDone()
                            receivedLocalActivities?.firstOrNull {
                                it.getTxHash() ==
                                    signedActivityId
                            }
                                ?.let {
                                    checkReceivedActivity(it)
                                }
                        }
                    } catch (e: Exception) {
                        handleSigningFailure("submit-staking", e)
                    }
                }

                is SignData.ForeignUnstake -> {
                    try {
                        val result = WalletCore.call(
                            ApiMethod.Staking.SubmitForeignUnstake(
                                signData.accountId,
                                signData.chain,
                                signData.providerName,
                                signData.draft,
                                ""
                            )
                        )
                        result.error?.let {
                            throw JSWebViewBridge.ApiError(
                                "submitForeignUnstake",
                                it,
                                MBridgeError.fromErrorName(it) ?: MBridgeError.Type.UNEXPECTED_ERROR
                            )
                        }
                        val mfaRequestHash = result.mfaRequestHash
                        check(mfaRequestHash != null || !result.activityIds.isNullOrEmpty()) {
                            "Missing unstake activity"
                        }
                        Handler(Looper.getMainLooper()).post {
                            if (mfaRequestHash != null) {
                                push(
                                    MfaActionConfirmVC(
                                        context,
                                        mfaRequestHash,
                                        onFinishOverride = {
                                            AccountStore.dismissForeignStakingBanner(
                                                signData.accountId,
                                                signData.chain,
                                                signData.providerName
                                            )
                                            mode.onDone()
                                        }
                                    ),
                                    onCompletion = {
                                        navigationController?.removePrevViewControllerOnly()
                                    }
                                )
                            } else {
                                AccountStore.dismissForeignStakingBanner(
                                    signData.accountId,
                                    signData.chain,
                                    signData.providerName
                                )
                                val txHash = result.activityIds?.firstOrNull()
                                    ?.let(ActivityHelpers::getTxIdFromId)
                                if (!finishWithSuccessToast(txHash, closesFlow = false)) {
                                    mode.onDone()
                                }
                            }
                        }
                    } catch (e: Exception) {
                        handleSigningFailure("submit-foreign-unstaking", e)
                    }
                }

                is SignData.ClaimRewards -> {
                    try {
                        val result = WalletCore.call(
                            SubmitStakingClaimOrUnlock(
                                accountId = signData.accountId,
                                enclaveToken = "",
                                state = signData.stakingState,
                                realFee = signData.realFee
                            )
                        )
                        Handler(Looper.getMainLooper()).post {
                            val txHash = result.activityId?.let(ActivityHelpers::getTxIdFromId)
                            if (!finishWithSuccessToast(txHash, closesFlow = false)) mode.onDone()
                        }
                    } catch (e: Exception) {
                        handleSigningFailure("claim-staking-rewards", e)
                    }
                }

                is SignData.RenewNfts -> {
                    try {
                        val nfts = signData.nfts
                        val realFeePerNft = signData.realFee / nfts.size.toBigInteger()
                        // A Ledger transaction renews one domain, so the domains go one by one, the first failure
                        // stops them, and Try Again skips the renewed ones instead of paying for them again
                        nfts.forEachIndexed { index, nft ->
                            if (renewedNftAddresses.contains(nft.address)) return@forEachIndexed
                            Handler(Looper.getMainLooper()).post {
                                signOnDeviceStep.setSubtitle(
                                    LocaleController.getStringWithKeyValues(
                                        $$"$ledger_confirm_progress",
                                        listOf(
                                            "%current%" to (index + 1).toString(),
                                            "%total%" to nfts.size.toString()
                                        )
                                    )
                                )
                            }
                            val result = WalletCore.call(
                                SubmitDnsRenewal(
                                    accountId = signData.accountId,
                                    enclaveToken = "",
                                    nfts = listOf(nft),
                                    realFee = realFeePerNft
                                )
                            ).single()
                            // A failed renewal comes back as a result, not thrown
                            result.error?.let {
                                throw JSWebViewBridge.ApiError(
                                    "submitDnsRenewal",
                                    it,
                                    MBridgeError.fromErrorName(it)
                                        ?: MBridgeError.Type.UNEXPECTED_ERROR
                                )
                            }
                            // The Ledger flow has no screen to wait for an MFA confirmation
                            check(result.mfaRequestHash == null) { "Unexpected MFA request" }
                            renewedNftAddresses.add(nft.address)
                        }
                        Handler(Looper.getMainLooper()).post {
                            signOnDeviceStep.setSubtitle(null)
                            mode.onDone()
                        }
                    } catch (e: Exception) {
                        handleSigningFailure("renew-nfts", e) {
                            signOnDeviceStep.setSubtitle(null)
                        }
                    }
                }

                is SignData.LinkNftToWallet -> {
                    try {
                        val result = WalletCore.call(
                            SubmitDnsChangeWallet(
                                accountId = signData.accountId,
                                enclaveToken = "",
                                nft = signData.nft,
                                address = signData.address,
                                realFee = signData.realFee
                            )
                        )
                        // The Ledger flow has no screen to wait for an MFA confirmation. Without this check, the
                        // caller would report a change that is not sent yet as done.
                        check(result.mfaRequestHash == null) { "Unexpected MFA request" }
                        Handler(Looper.getMainLooper()).post {
                            mode.onDone()
                        }
                    } catch (e: Exception) {
                        handleSigningFailure("link-nft-to-wallet", e)
                    }
                }

                is SignData.SignDappData -> {
                    try {
                        val account =
                            AccountStore.accountById(signData.update.accountId) ?: return@launch
                        val dappChain =
                            account.dappChain(signData.update.operationChain) ?: return@launch
                        val dappUrl = signData.update.dapp.url
                            ?: throw IllegalStateException("Dapp URL is missing")
                        val signedData = WalletCore.call(
                            ApiMethod.Transfer.SignDappData(
                                dappChain = dappChain,
                                accountId = signData.update.accountId,
                                dappUrl = dappUrl,
                                payloadToSign = signData.update.payloadToSign,
                                enclaveToken = ""
                            )
                        )
                        WalletCore.call(
                            ApiMethod.DApp.ConfirmDappRequestSignData(
                                signData.update.promiseId,
                                signedData
                            )
                        )
                        Handler(Looper.getMainLooper()).post {
                            mode.onDone()
                        }
                    } catch (e: Exception) {
                        handleSigningFailure("sign-dapp-data", e)
                    }
                }
            }
        }
    }

    private fun onUpdate(state: LedgerManager.ConnectionState) {
        tryAgainButton.visibility =
            if (state is LedgerManager.ConnectionState.Error) View.VISIBLE else View.INVISIBLE
        connectionTypeView.visibility =
            if (
                state is LedgerManager.ConnectionState.Connecting ||
                state is LedgerManager.ConnectionState.Error
            ) {
                View.VISIBLE
            } else {
                View.GONE
            }
        bottomReversedCornerViewUpsideDown.visibility = tryAgainButton.visibility
        bottomReversedCornerView?.isGone = bottomReversedCornerViewUpsideDown.isVisible
        when (state) {
            LedgerManager.ConnectionState.Connecting -> {
                connectLedgerStep.state =
                    LedgerConnectStepStatusView.State.IN_PROGRESS
                openAppStep.state = LedgerConnectStepStatusView.State.WAITING
                signOnDeviceStep.state = LedgerConnectStepStatusView.State.WAITING
            }

            is LedgerManager.ConnectionState.ConnectingToApp -> {
                connectLedgerStep.state = LedgerConnectStepStatusView.State.DONE
                openAppStep.state = LedgerConnectStepStatusView.State.IN_PROGRESS
                signOnDeviceStep.state = LedgerConnectStepStatusView.State.WAITING
            }

            is LedgerManager.ConnectionState.Done -> {
                connectLedgerStep.state = LedgerConnectStepStatusView.State.DONE

                when (mode) {
                    is Mode.AddAccount -> {
                        openAppStep.state =
                            LedgerConnectStepStatusView.State.IN_PROGRESS
                        WalletCore.call(
                            ApiMethod.Auth.GetLedgerWallets(
                                chain,
                                mode.network,
                                0,
                                LedgerWalletsVC.WALLETS_BATCH_SIZE
                            )
                        ) { res, err ->
                            res?.let {
                                shouldDestroyLedgerManager = false
                                push(
                                    LedgerWalletsVC(context, mode.network, chain, res.toList()),
                                    onCompletion = {
                                        navigationController?.removePrevViewControllers()
                                    }
                                )
                            } ?: run {
                                finalizeFailed()
                            }
                        }
                    }

                    is Mode.AddChain -> {
                        openAppStep.state = LedgerConnectStepStatusView.State.IN_PROGRESS
                        openWalletPicker(mode)
                    }

                    is Mode.ConnectToSubmitTransfer -> {
                        openAppStep.state = LedgerConnectStepStatusView.State.DONE
                        signOnDeviceStep.state =
                            LedgerConnectStepStatusView.State.IN_PROGRESS
                        finalizeValidation()
                    }
                }
            }

            is LedgerManager.ConnectionState.Error -> {
                when (state.step) {
                    LedgerManager.ConnectionState.Error.Step.CONNECT -> {
                        connectLedgerStep.state = LedgerConnectStepStatusView.State.ERROR
                        connectLedgerStep.setError(state.shortMessage)
                        openAppStep.state = LedgerConnectStepStatusView.State.WAITING
                        signOnDeviceStep.state = LedgerConnectStepStatusView.State.WAITING
                    }

                    LedgerManager.ConnectionState.Error.Step.APP -> {
                        connectLedgerStep.state = LedgerConnectStepStatusView.State.DONE
                        openAppStep.state = LedgerConnectStepStatusView.State.ERROR
                        openAppStep.setError(state.shortMessage)
                        signOnDeviceStep.state = LedgerConnectStepStatusView.State.WAITING
                    }

                    LedgerManager.ConnectionState.Error.Step.SIGN -> {
                        connectLedgerStep.state = LedgerConnectStepStatusView.State.DONE
                        openAppStep.state = LedgerConnectStepStatusView.State.DONE
                        signOnDeviceStep.state = LedgerConnectStepStatusView.State.ERROR
                        signOnDeviceStep.setError(state.shortMessage)
                    }
                }
                if (state.shortMessage == null) {
                    state.bridgeError?.let {
                        if (state.bridgeError ==
                            MBridgeError.Type.HARDWARE_BLIND_SIGNING_NOT_ENABLED
                        ) {
                            showAlert(
                                LocaleController.getString("Error"),
                                it.toLocalized.replace("%chain%", chain.ledgerAppName)
                            )
                            return@let
                        }
                        showError(it)
                    }
                }
            }

            LedgerManager.ConnectionState.None -> {
                connectLedgerStep.state = LedgerConnectStepStatusView.State.WAITING
                openAppStep.state = LedgerConnectStepStatusView.State.WAITING
                signOnDeviceStep.state = LedgerConnectStepStatusView.State.WAITING
            }
        }
    }

    /** Replaces this screen with the device's wallets of the chain, which list the account's own Ledger index */
    private fun openWalletPicker(mode: Mode.AddChain) {
        val ledgerIndex = AccountStore.accountById(mode.accountId)?.byChain?.values
            ?.firstNotNullOfOrNull { it.ledgerIndex }
        if (ledgerIndex != null) {
            openWalletPicker(mode, ledgerIndex)
            return
        }
        // The app's copy of the account may lack the index, which the SDK keeps
        WalletCore.call(ApiMethod.Auth.FetchStoredAccountSummary(mode.accountId)) { res, _ ->
            openWalletPicker(mode, res?.byChain?.values?.firstNotNullOfOrNull { it.ledgerIndex })
        }
    }

    private fun openWalletPicker(mode: Mode.AddChain, ledgerIndex: Int?) {
        val network = MBlockchainNetwork.ofAccountId(mode.accountId)
        WalletCore.call(
            ApiMethod.Auth.GetLedgerWallets(
                mode.chain,
                network,
                0,
                maxOf(LedgerWalletsVC.WALLETS_BATCH_SIZE, (ledgerIndex ?: 0) + 1)
            )
        ) { res, err ->
            if (res == null) {
                finalizeFailed(err?.parsed)
                return@call
            }
            openAppStep.state = LedgerConnectStepStatusView.State.DONE
            shouldDestroyLedgerManager = false
            push(
                LedgerWalletsVC(
                    context,
                    network,
                    mode.chain,
                    res.toList(),
                    LedgerWalletsVC.AddChainTarget(mode.accountId, ledgerIndex, mode.onDone)
                ),
                onCompletion = {
                    navigationController?.removePrevViewControllerOnly()
                }
            )
        }
    }

    private fun finalizeFailed(bridgeError: MBridgeError? = null) {
        Handler(Looper.getMainLooper()).post {
            view.unlockView()
            onUpdate(
                LedgerManager.ConnectionState.Error(
                    step = LedgerManager.ConnectionState.Error.Step.APP,
                    shortMessage = null,
                    bridgeError = bridgeError
                )
            )
        }
    }

    private fun handleSigningFailure(
        operation: String,
        error: Exception,
        beforeFailure: () -> Unit = {}
    ) {
        if (error is CancellationException) {
            throw error
        }
        val apiError = error as? JSWebViewBridge.ApiError
        Logger.e(
            Logger.LogTag.LEDGER,
            "Ledger signing failed operation=$operation " +
                "error=${apiError?.parsed?.type ?: error.javaClass.simpleName}"
        )
        Handler(Looper.getMainLooper()).post {
            beforeFailure()
            signFailed(apiError)
        }
    }

    private fun signFailed(error: JSWebViewBridge.ApiError?) {
        view.unlockView()
        onUpdate(
            LedgerManager.ConnectionState.Error(
                step = LedgerManager.ConnectionState.Error.Step.SIGN,
                shortMessage = error?.parsed?.toShortLocalized,
                bridgeError = error?.parsed
            )
        )
    }

    var shouldDestroyLedgerManager = true
    override fun onDestroy() {
        super.onDestroy()
        if (bluetoothReceiverRegistered) {
            try {
                context.unregisterReceiver(bluetoothStateReceiver)
            } catch (_: IllegalArgumentException) {
            }
            bluetoothReceiverRegistered = false
        }
        if (shouldDestroyLedgerManager) LedgerManager.stopConnection()
        onCancel?.invoke()
    }

    override fun viewWillAppear() {
        super.viewWillAppear()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            configureTryAgainButton(
                toOpenSettings = !LedgerE2eManager.isEnabled &&
                    LedgerManager.activeMode == LedgerManager.ConnectionMode.BLE &&
                    !LedgerBleManager.isPermissionGranted() &&
                    window?.let {
                        ActivityCompat.shouldShowRequestPermissionRationale(
                            it,
                            Manifest.permission.BLUETOOTH_SCAN
                        )
                    } == false
            )
        } else {
            configureTryAgainButton(false)
        }
    }

    /**
     * Plays the mode's toast once the action is sent, if it has one, and returns whether it did. [onDone] runs as the
     * flow closes under the toast, which this screen closes when [closesFlow]; a tap opens the activity of [txHash].
     */
    private fun finishWithSuccessToast(txHash: String?, closesFlow: Boolean): Boolean {
        val mode = mode as? Mode.ConnectToSubmitTransfer ?: return false
        val toast = mode.successToast ?: return false
        val flow = navigationController ?: return false
        signedActivityId = null
        WalletCore.unregisterObserver(this)
        val accountId = mode.accountId
        // A request to unstake opens with its payout time, as the staking flow's toast does
        val payoutAt = (mode.signData as? SignData.Staking)?.operation?.estimatedUnstakePayoutAt
        val activity = if (accountId != null && txHash != null) {
            ActivityWaiter(accountId, payoutAt, isUnstakeResult = payoutAt != null) {
                it is MApiTransaction.Transaction &&
                    it.getTxHash() == txHash
            }
        } else {
            null
        }
        SuccessToastOverlay.play(
            flow,
            toast,
            onCovered = {
                mode.onDone()
                if (closesFlow && !isDestroyed) navigationController?.closeFlow()
            },
            onTap = activity?.let { it::open }
        )
        return true
    }

    private var signedActivityId: String? = null
    private val sentNftAddresses = HashSet<String>()
    private val renewedNftAddresses = HashSet<String>()
    private var receivedLocalActivities: ArrayList<MApiTransaction>? = null
    private fun checkReceivedActivity(receivedActivity: MApiTransaction) {
        if (signedActivityId == null) {
            // Transfer in-progress, cached received local activity to process on transfer api callback is called
            if (receivedActivity.isLocal()) {
                if (receivedLocalActivities == null) receivedLocalActivities = ArrayList()
                receivedLocalActivities?.add(receivedActivity)
            }
            return
        }

        val txMatch =
            receivedActivity is MApiTransaction.Transaction &&
                signedActivityId == receivedActivity.getTxHash()
        if (!txMatch) {
            return
        }

        signedActivityId = null
        WalletCore.unregisterObserver(this)
        val accountId = mode.accountId ?: run {
            Logger.e(
                Logger.LogTag.LEDGER,
                "Signed activity could not be opened: account is missing"
            )
            return
        }
        val staking = (mode as? Mode.ConnectToSubmitTransfer)?.signData as? SignData.Staking
        val payoutAt = staking?.operation?.estimatedUnstakePayoutAt
        navigationController?.closeFlow { wasOnTop ->
            if (wasOnTop && (staking == null || payoutAt != null)) {
                WalletCore.notifyEvent(
                    WalletEvent.OpenActivity(
                        accountId,
                        receivedActivity,
                        estimatedUnstakePayoutAt = payoutAt,
                        isUnstakeResult = staking != null
                    )
                )
            }
        }
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            is WalletEvent.NewLocalActivities -> {
                walletEvent.localActivities?.forEach {
                    checkReceivedActivity(it)
                }
            }

            is WalletEvent.ReceivedPendingActivities -> {
                walletEvent.pendingActivities?.forEach {
                    checkReceivedActivity(it)
                }
            }

            is WalletEvent.ConfigReceived -> updateChainView()

            else -> {}
        }
    }
}
