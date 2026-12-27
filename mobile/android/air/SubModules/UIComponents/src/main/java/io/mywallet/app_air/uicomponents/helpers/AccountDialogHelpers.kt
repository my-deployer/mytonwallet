package io.mywallet.app_air.uicomponents.helpers

import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import io.mywallet.app_air.uicomponents.R
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.widgets.WEditText
import io.mywallet.app_air.uicomponents.widgets.dialog.WDialog
import io.mywallet.app_air.uicomponents.widgets.dialog.WDialogButton
import io.mywallet.app_air.uicomponents.widgets.hideKeyboard
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.toProcessedSpannableStringBuilder
import io.mywallet.app_air.walletcontext.WalletContextManager
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.secureStorage.WSecureStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.api.enclaveReset
import io.mywallet.app_air.walletcore.api.resetAccounts
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.stores.AccountStore

class AccountDialogHelpers {
    companion object {
        fun presentRename(viewController: WViewController, account: MAccount) {
            val context = viewController.context
            val input = object : WEditText(context, null, false) {
                init {
                    setSingleLine()
                    setPadding(8.dp, 8.dp, 8.dp, 8.dp)
                    updateTheme()
                }

                override fun updateTheme() {
                    setBackgroundColor(WColor.SecondaryBackground.color, 10f.dp)
                }
            }.apply {
                id = R.id.rename_wallet_input
                hint = LocaleController.getString("Wallet Name")
                setText(account.name)
            }
            val container = FrameLayout(context).apply {
                setPadding(24.dp, 0, 24.dp, 0)
                addView(input, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            }

            val presentingVC = viewController.takeIf { !it.isDisappeared }
                ?: viewController.window?.topViewController
                ?: viewController

            WDialog(
                container,
                WDialog.Config(
                    title = LocaleController.getString("Rename Wallet"),
                    actionButton = WDialogButton.Config(
                        title = LocaleController.getString("OK"),
                        onTap = {
                            presentingVC.view.hideKeyboard()
                            val newWalletName = input.text.toString().trim()
                            if (newWalletName.isNotEmpty()) {
                                AccountStore.renameAccount(account, newWalletName)
                            }
                        }
                    )
                )
            ).presentOn(presentingVC)
        }

        /** [onRemoving] is told when the removal starts and when it ends or fails; it can take seconds */
        fun presentSignOut(window: WWindow, account: MAccount, onRemoving: (Boolean) -> Unit = {}) {
            val vc = window.topViewController ?: return
            vc.showAlert(
                LocaleController.getString("Remove Wallet"),
                buildSignOutMessage(accounts = listOf(account))
                    .toProcessedSpannableStringBuilder(),
                LocaleController.getString("Remove"),
                {
                    onRemoving(true)
                    signout(
                        window,
                        account,
                        notifyAccountChange = true,
                        onFailure = { onRemoving(false) }
                    ) { onRemoving(false) }
                },
                LocaleController.getString("Cancel"),
                preferPrimary = false,
                primaryIsDanger = true
            )
        }

        fun presentSignOut(
            window: WWindow,
            accounts: List<MAccount>,
            onRemoving: (Boolean) -> Unit = {}
        ) {
            val vc = window.topViewController ?: return
            vc.showAlert(
                LocaleController.getString("Remove Wallet"),
                buildSignOutMessage(accounts)
                    .toProcessedSpannableStringBuilder(),
                LocaleController.getString("Remove"),
                {
                    val accountsToRemove =
                        (
                            accounts.filter { it.accountId != AccountStore.activeAccountId } +
                                accounts.firstOrNull {
                                    it.accountId == AccountStore.activeAccountId
                                }
                            ).filterNotNull()

                    fun removeNextAccount(index: Int = 0) {
                        if (index >= accountsToRemove.size) {
                            WalletCore.notifyEvent(
                                WalletEvent.AccountChangedInApp(
                                    persistedAccountsModified = true
                                )
                            )
                            onRemoving(false)
                            return
                        }
                        signout(
                            window,
                            accountsToRemove[index],
                            notifyAccountChange = false,
                            onFailure = { onRemoving(false) }
                        ) {
                            removeNextAccount(index + 1)
                        }
                    }
                    onRemoving(true)
                    removeNextAccount()
                },
                LocaleController.getString("Cancel"),
                preferPrimary = false,
                primaryIsDanger = true
            )
        }

        private fun buildSignOutMessage(accounts: List<MAccount>): String {
            val warningKey = when {
                accounts.size > 1 ->
                    "\$logout_selected_wallets_warning"

                AccountStore.activeAccountId == accounts.firstOrNull()?.accountId ->
                    "\$logout_current_wallet_warning"

                else ->
                    "\$logout_selected_wallet_warning"
            }
            val nonViewOnlyCount = accounts.count { !it.isViewOnly }
            val reminderKey = when {
                nonViewOnlyCount > 1 -> "\$all_secret_words_backup_reminder"
                nonViewOnlyCount == 1 -> "\$secret_words_backup_reminder"
                else -> null
            }
            val warning = LocaleController.getString(warningKey)
            return if (reminderKey != null) {
                "$warning ${LocaleController.getString(reminderKey)}"
            } else {
                warning
            }
        }

        private fun signout(
            window: WWindow,
            removingAccount: MAccount,
            notifyAccountChange: Boolean,
            onFailure: () -> Unit = {},
            callback: (() -> Unit)? = null
        ) {
            // A repeated request can name a wallet already removed, and the count below would then reset the
            // wallets the user kept
            if (WGlobalStorage.getAccount(removingAccount.accountId) == null) {
                callback?.invoke()
                return
            }
            val accountIds = WGlobalStorage.accountIds()
            if (accountIds.size < 2) {
                // it is the last account id, delete all data and restart app
                removeAllWallets(window.topViewController ?: return)
            } else {
                removeWallet(
                    window,
                    removingAccount,
                    accountIds,
                    notifyAccountChange,
                    onFailure,
                    callback
                )
            }
        }

        private fun removeWallet(
            window: WWindow,
            removingAccount: MAccount,
            accountIds: Array<String>,
            notifyAccountChange: Boolean,
            onFailure: () -> Unit,
            callback: (() -> Unit)?
        ) {
            val removingAccountId = removingAccount.accountId
            // Instantly switch to another account if account is active and in main home screen
            val switchInstantly =
                !AccountStore.isPushedTemporary && AccountStore.activeAccountId == removingAccountId
            val replacementAccountId = accountIds.firstOrNull { it != removingAccountId } ?: run {
                removeAllWallets(window.topViewController ?: return)
                return
            }
            val nextAccountId = if (switchInstantly) replacementAccountId else null
            if (nextAccountId == null && WGlobalStorage.getActiveAccountId() == removingAccountId) {
                // Permanent active account is being removed with no replacement, replace it!
                //  This happens when user pushes a temporary-wallet and remove the active (permanent) account.
                WGlobalStorage.setActiveAccountId(
                    replacementAccountId,
                    true
                )
            }
            AccountStore.removeAccount(
                removingAccountId,
                nextAccountId,
                isNextAccountPushedTemporary = false,
                onCompletion = { done, error ->
                    if (done == true) {
                        if (notifyAccountChange) {
                            WalletCore.notifyEvent(
                                WalletEvent.AccountChangedInApp(
                                    persistedAccountsModified = true
                                )
                            )
                        }
                        callback?.invoke()
                    } else {
                        window.topViewController?.showError(error)
                        onFailure()
                    }
                }
            )
        }

        // A reset clears the active wallet before it can fail, so after an error the app restarts and activates the
        // wallets still stored
        fun removeAllWallets(vc: WViewController) {
            vc.view.lockView()
            WalletCore.resetAccounts { ok, err ->
                if (ok != true || err != null) {
                    vc.view.unlockView()
                    val restartApp = { WalletContextManager.delegate?.get()?.restartApp() }
                    // The lock screen can cover vc while the reset runs, and a covered controller shows no dialog
                    if (vc.isDisappeared || vc.window == null) {
                        restartApp()
                    } else {
                        vc.showAlert(
                            LocaleController.getString("Error"),
                            (err ?: MBridgeError.Type.UNKNOWN).toLocalized
                        ).setOnDismissListener { restartApp() }
                    }
                    return@resetAccounts
                }
                Logger.d(Logger.LogTag.ACCOUNT, "removeAllWallets: Resetting accounts")
                WGlobalStorage.deleteAllWallets()
                WSecureStorage.deleteAllWalletValues()
                WalletContextManager.delegate?.get()?.restartApp()
            }
        }
    }
}
