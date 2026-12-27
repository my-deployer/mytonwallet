package io.mywallet.app_air.uicomponents.helpers

import android.content.Context
import android.widget.Toast
import androidx.annotation.DrawableRes
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.commonViews.toast.ToastManager
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.MAccount

object ToastHelper {
    /**
     * A short note in the app's own toast, as every toast of the app shows; the system's only where no screen of the
     * app can show it
     */
    fun show(context: Context, text: CharSequence, @DrawableRes iconResId: Int? = null) {
        val appContext = context.applicationContext
        ToastManager.show(
            ToastManager.Toast(iconResId = iconResId, text = text),
            onUndelivered = { Toast.makeText(appContext, text, Toast.LENGTH_SHORT).show() }
        )
    }

    /** That something was copied, in the app's own toast */
    fun showCopied(context: Context, text: CharSequence) {
        show(context, text, io.mywallet.app_air.icons.R.drawable.ic_copy)
    }

    fun notifyViewWalletAdded(
        viewController: WViewController,
        account: MAccount? = null,
        accountId: String? = account?.accountId
    ) {
        notifyWalletAction(
            viewController = viewController,
            accountId = accountId,
            iconResId = io.mywallet.app_air.icons.R.drawable.ic_plus_thick,
            text = LocaleController.getString("View Wallet Added")
        )
    }

    fun notifyWalletImported(
        viewController: WViewController,
        account: MAccount? = null,
        accountId: String? = account?.accountId
    ) {
        notifyWalletAction(
            viewController = viewController,
            accountId = accountId,
            iconResId = io.mywallet.app_air.icons.R.drawable.ic_plus_thick,
            text = LocaleController.getString("Wallet Imported")
        )
    }

    fun notifyWalletCreated(
        viewController: WViewController,
        account: MAccount? = null,
        accountId: String? = account?.accountId
    ) {
        notifyWalletAction(
            viewController = viewController,
            accountId = accountId,
            iconResId = io.mywallet.app_air.icons.R.drawable.ic_plus_thick,
            text = LocaleController.getString("Wallet Created")
        )
    }

    fun notifySubwalletAdded(
        viewController: WViewController,
        account: MAccount? = null,
        accountId: String? = account?.accountId
    ) {
        notifyWalletAction(
            viewController = viewController,
            accountId = accountId,
            iconResId = io.mywallet.app_air.icons.R.drawable.ic_plus_thick,
            text = LocaleController.getString("Subwallet Added")
        )
    }

    fun notifySubwalletCreated(
        viewController: WViewController,
        account: MAccount? = null,
        accountId: String? = account?.accountId
    ) {
        notifyWalletAction(
            viewController = viewController,
            accountId = accountId,
            iconResId = io.mywallet.app_air.icons.R.drawable.ic_plus_thick,
            text = LocaleController.getString("Subwallet Created")
        )
    }

    fun notifySubwalletSwitched(
        viewController: WViewController,
        account: MAccount? = null,
        accountId: String? = account?.accountId
    ) {
        notifyWalletAction(
            viewController = viewController,
            accountId = accountId,
            iconResId = io.mywallet.app_air.icons.R.drawable.ic_transferable,
            text = LocaleController.getString("Subwallet Switched")
        )
    }

    private fun notifyWalletAction(
        viewController: WViewController,
        accountId: String?,
        @DrawableRes iconResId: Int,
        text: CharSequence
    ) {
        val window = viewController.window
        ToastManager.show(
            ToastManager.Toast(
                iconResId = iconResId,
                text = text,
                actionTitle = accountId?.let { LocaleController.getString("Set Name") },
                onAction = accountId?.let { resolvedAccountId ->
                    {
                        window?.let { resolvedWindow ->
                            WalletCore.getAllAccounts()
                                .firstOrNull { it.accountId == resolvedAccountId }
                                ?.let { account ->
                                    resolvedWindow.topViewController?.let { viewController ->
                                        AccountDialogHelpers.presentRename(viewController, account)
                                    }
                                }
                        }
                    }
                }
            )
        )
    }
}
