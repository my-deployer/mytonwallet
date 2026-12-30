package io.mywallet.app_air.ledger.screens.ledgerAddNetworks

import android.annotation.SuppressLint
import android.content.Context
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import androidx.appcompat.widget.AppCompatImageView
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.constraintlayout.widget.ConstraintLayout.LayoutParams.MATCH_CONSTRAINT
import androidx.core.view.isGone
import io.mywallet.app_air.ledger.screens.ledgerConnect.LedgerConnectVC
import io.mywallet.app_air.uicomponents.R as UIComponentsR
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.drawable.GradientShaderDrawable
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingLocalized
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.widgets.WButton
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WScrollView
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.lockView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.stores.AccountStore
import java.lang.ref.WeakReference

/**
 * Offers the other chains of Ledger to the accounts just imported from the device. A Ledger app holds one chain, so
 * each chain is added on its own, after the user opens its app, and the user picks the chain's wallet for each account.
 */
@SuppressLint("ViewConstructor")
class LedgerAddNetworksVC(
    context: Context,
    private val importedChain: MBlockchain,
    private val accountIds: List<String>,
    private val onFinish: (viewController: WViewController) -> Unit
) : WViewController(context),
    WalletCore.EventObserver {
    @Suppress("ktlint:standard:property-naming")
    override val TAG = "LedgerAddNetworks"

    override val shouldDisplayBottomBar = !WGlobalStorage.isGradientNavigationBarActive()
    override val isContentWidthCapped = true

    private val addedTargets = mutableSetOf<Pair<MBlockchain, String>>()

    /** One row per chain and account, which names the account when there are several */
    private var rows = emptyList<NetworkRowView>()

    private val hintLabel = WLabel(context).apply {
        setStyle(14f)
        text = LocaleController.getString(
            "%chain% is added. You can also add other networks of this Ledger. " +
                "Each one asks you to open its app on the device."
        ).replace("%chain%", importedChain.displayName)
    }

    private val rowsView = LinearLayout(context).apply {
        id = View.generateViewId()
        orientation = LinearLayout.VERTICAL
    }

    /** Lists the chains the backend lets the user add now, and those already added */
    private fun updateRows() {
        val targets = (MBlockchain.ledgerChains + addedTargets.map { it.first }).distinct()
            .filter { it != importedChain }
            .flatMap { chain -> accountIds.map { accountId -> chain to accountId } }
            .filter { it in addedTargets || it.first in MBlockchain.ledgerChains }
        if (targets == rows.map { it.chain to it.accountId }) return
        rows = targets.mapIndexed { i, target ->
            val (chain, accountId) = target
            NetworkRowView(
                context,
                chain,
                accountId,
                accountName = AccountStore.accountById(accountId)?.name
                    ?.takeIf { accountIds.size > 1 },
                isFirst = i == 0,
                isLast = i == targets.lastIndex
            ) { addChain(chain, accountId) }.apply { isAdded = target in addedTargets }
        }
        rowsView.removeAllViews()
        rows.forEach {
            rowsView.addView(
                it,
                LinearLayout.LayoutParams(MATCH_PARENT, if (it.hasSubtitle) 64.dp else 56.dp)
            )
        }
    }

    private val scrollingContentView = WView(context).apply {
        addView(hintLabel, ConstraintLayout.LayoutParams(0, WRAP_CONTENT))
        addView(rowsView, ConstraintLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        setConstraints {
            toTop(hintLabel, 8f)
            toStart(hintLabel, 20f)
            toEnd(hintLabel, 20f)
            topToBottom(rowsView, hintLabel, 16f)
            toCenterX(rowsView)
            toBottom(rowsView)
        }
    }

    private val scrollView: WScrollView by lazy {
        WScrollView(WeakReference(this)).apply {
            clipToPadding = false
            addView(scrollingContentView, ConstraintLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            onScrollChange = { updateBlurViews(scrollView = this) }
        }
    }

    private val bottomGradientView = View(context).apply {
        id = View.generateViewId()
    }

    private val continueButton by lazy {
        WButton(context).apply {
            id = UIComponentsR.id.ledger_add_networks_continue
            text = LocaleController.getString("Continue")
            setOnClickListener {
                lockView()
                onFinish(this@LedgerAddNetworksVC)
            }
        }
    }

    override fun setupViews() {
        super.setupViews()

        setNavTitle(LocaleController.getString("Add more networks?"))
        setupNavBar(true)
        updateRows()

        view.addView(
            scrollView,
            ConstraintLayout.LayoutParams(0, 0).apply {
                matchConstraintMaxWidth = WWindow.WIDE_LAYOUT_INNER_WIDTH_DP.dp
            }
        )
        view.addView(
            bottomGradientView,
            ConstraintLayout.LayoutParams(MATCH_PARENT, MATCH_CONSTRAINT)
        )
        view.addView(
            continueButton,
            ConstraintLayout.LayoutParams(0, 0).apply {
                matchConstraintMaxWidth = WWindow.WIDE_LAYOUT_INNER_WIDTH_DP.dp - 40.dp
            }
        )
        view.setConstraints {
            toTop(scrollView)
            toCenterX(scrollView)
            toBottom(scrollView)
            toCenterX(continueButton, 20f)
            toStart(bottomGradientView)
            toEnd(bottomGradientView)
            toBottom(bottomGradientView)
            topToTop(
                bottomGradientView,
                continueButton,
                -ViewConstants.GAP - ViewConstants.BLOCK_RADIUS
            )
        }
        updateInsets()
        updateTheme()
        WalletCore.registerObserver(this)
    }

    override fun onDestroy() {
        WalletCore.unregisterObserver(this)
        super.onDestroy()
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        if (walletEvent == WalletEvent.ConfigReceived) updateRows()
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        updateInsets()
    }

    private fun updateInsets() {
        scrollView.setPaddingLocalized(
            ViewConstants.HORIZONTAL_PADDINGS.dp + additionalTabletPadding + systemBarStartInset,
            navigationBar?.calculatedMinHeight ?: 0,
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset,
            20.dp +
                continueButton.buttonHeight +
                20.dp +
                (navigationController?.getSystemBars()?.bottom ?: 0)
        )
        view.setConstraints {
            toBottomPx(
                continueButton,
                20.dp + (navigationController?.getSystemBars()?.bottom ?: 0)
            )
        }
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color)
        hintLabel.setTextColor(WColor.SecondaryText.color)
        rowsView.setBackgroundColor(WColor.Background.color, ViewConstants.BLOCK_RADIUS.dp)
        rows.forEach { it.updateTheme() }
        if (WGlobalStorage.isGradientNavigationBarActive()) {
            bottomGradientView.isGone = false
            val bgColor = WColor.SecondaryBackground.color
            bottomGradientView.background = GradientShaderDrawable(
                intArrayOf(
                    bgColor.colorWithAlpha(230) and 0x00FFFFFF,
                    bgColor.colorWithAlpha(204),
                    bgColor.colorWithAlpha(230)
                ),
                floatArrayOf(0f, 0.1f, 1f)
            )
        } else {
            bottomGradientView.isGone = true
        }
    }

    private fun addChain(chain: MBlockchain, accountId: String) {
        if (chain !in MBlockchain.ledgerChains) return
        push(
            LedgerConnectVC(
                context,
                LedgerConnectVC.Mode.AddChain(accountId, chain) {
                    addedTargets += chain to accountId
                    rows.find { it.chain == chain && it.accountId == accountId }?.isAdded = true
                    updateRows()
                    navigationController?.pop()
                }
            )
        )
    }

    private class NetworkRowView(
        context: Context,
        val chain: MBlockchain,
        val accountId: String,
        accountName: String?,
        isFirst: Boolean,
        isLast: Boolean,
        onAdd: () -> Unit
    ) : WView(context),
        WThemedView {

        val hasSubtitle = accountName != null

        var isAdded = false
            set(value) {
                field = value
                isEnabled = !value
                updateTheme()
            }

        private val ripple = (if (isFirst) ViewConstants.BLOCK_RADIUS.dp else 0f).let { top ->
            val bottom = if (isLast) ViewConstants.BLOCK_RADIUS.dp else 0f
            WRippleDrawable.create(top, top, bottom, bottom)
        }

        private val iconView = AppCompatImageView(context).apply {
            id = generateViewId()
            setImageResource(chain.icon)
        }

        private val titleLabel = WLabel(context).apply {
            setStyle(adaptiveFontSize(), WFont.Medium)
            text = chain.displayName
        }

        private val subtitleLabel = WLabel(context).apply {
            setStyle(14f)
            setSingleLine()
            ellipsize = android.text.TextUtils.TruncateAt.END
            text = accountName
            isGone = accountName == null
        }

        private val actionLabel = WLabel(context).apply {
            setStyle(adaptiveFontSize(), WFont.Medium)
        }

        init {
            // Before the constraints, which anchor to the row's id as it is then
            id = UIComponentsR.id.ledger_add_networks_row
            addView(iconView, LayoutParams(36.dp, 36.dp))
            addView(titleLabel)
            addView(subtitleLabel, LayoutParams(0, WRAP_CONTENT))
            addView(actionLabel)
            setConstraints {
                toStart(iconView, 16f)
                toCenterY(iconView)
                if (hasSubtitle) toTop(titleLabel, 11f) else toCenterY(titleLabel)
                startToEnd(titleLabel, iconView, 12f)
                topToBottom(subtitleLabel, titleLabel, 1f)
                startToEnd(subtitleLabel, iconView, 12f)
                endToStart(subtitleLabel, actionLabel, 12f)
                toEnd(actionLabel, 20f)
                toCenterY(actionLabel)
            }
            background = ripple
            setOnClickListener { onAdd() }
            updateTheme()
        }

        override fun updateTheme() {
            ripple.rippleColor = WColor.SecondaryBackground.color
            titleLabel.setTextColor(WColor.PrimaryText.color)
            subtitleLabel.setTextColor(WColor.SecondaryText.color)
            actionLabel.text = LocaleController.getString(if (isAdded) "Added" else "Add")
            actionLabel.setTextColor((if (isAdded) WColor.SecondaryText else WColor.Tint).color)
        }
    }
}
