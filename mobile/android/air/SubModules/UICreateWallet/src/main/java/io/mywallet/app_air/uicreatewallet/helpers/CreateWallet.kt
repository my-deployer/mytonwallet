package io.mywallet.app_air.uicreatewallet.helpers

import android.content.Context
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicreatewallet.viewControllers.wordDisplay.WordDisplayVC
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeConfirmVC
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeViewState
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.stores.AuthSessionLifetime

/**
 * The first screen of creating a wallet from [words] next to existing ones: the passcode under [title], then the
 * words and their check, after which the wallet is saved. Without a passcode the words come first, and the passcode
 * is set after their check. Without [onWalletCreated] the flow closes itself.
 */
fun createWalletVC(
    context: Context,
    network: MBlockchainNetwork,
    words: Array<String>,
    title: String,
    onWalletCreated: ((accountId: String) -> Unit)? = null
): WViewController {
    fun createWordDisplayVC(enclaveToken: String?) = WordDisplayVC(
        context,
        network = network,
        words = words,
        isFirstWalletToAdd = false,
        isFirstPasscodeProtectedWallet = enclaveToken == null,
        passedEnclaveToken = enclaveToken,
        onWalletCreated = onWalletCreated
    )
    if (!WGlobalStorage.isPasscodeSet()) return createWordDisplayVC(enclaveToken = null)

    lateinit var passcodeConfirmVC: PasscodeConfirmVC
    passcodeConfirmVC = PasscodeConfirmVC(
        context,
        PasscodeViewState.Default(
            LocaleController.getString("Enter Passcode"),
            "",
            title,
            showNavigationSeparator = false,
            startWithBiometrics = true
        ),
        // The token is spent only once the user has copied the words down and passed the
        // check on them.
        authSessionLifetime = AuthSessionLifetime.USER_PACED_FLOW,
        task = { enclaveToken ->
            val vc = createWordDisplayVC(enclaveToken)
            passcodeConfirmVC.push(
                vc,
                onCompletion = {
                    vc.navigationController?.removePrevViewControllers()
                }
            )
        }
    )
    return passcodeConfirmVC
}
