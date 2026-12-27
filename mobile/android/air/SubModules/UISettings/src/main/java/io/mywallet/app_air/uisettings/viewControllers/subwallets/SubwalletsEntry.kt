package io.mywallet.app_air.uisettings.viewControllers.subwallets

import android.content.Context
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeConfirmVC
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeViewState.Default
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.helpers.BiometricHelpers
import io.mywallet.app_air.walletcore.stores.AuthSessionLifetime

/** The passcode check that gives way to Subwallets in the stack it is pushed on */
fun makeSubwalletsScreen(context: Context): WViewController {
    lateinit var passcodeConfirmVC: PasscodeConfirmVC
    passcodeConfirmVC = PasscodeConfirmVC(
        context,
        Default(
            LocaleController.getString("Locked"),
            LocaleController.getString(
                if (WGlobalStorage.isAnyBiometricActivated() &&
                    BiometricHelpers.canAuthenticate(context)
                ) {
                    "Enter passcode or use fingerprint"
                } else {
                    "Enter Passcode"
                }
            ),
            LocaleController.getString("Subwallets")
        ),
        // The screen behind the passcode keeps the token for as long as it is open and spends it
        // when the user acts on it, not when it appears
        authSessionLifetime = AuthSessionLifetime.USER_PACED_FLOW,
        task = { enclaveToken ->
            val navigation = passcodeConfirmVC.navigationController
            navigation?.push(SubWalletsVC(context, enclaveToken), onCompletion = {
                navigation.removePrevViewControllerOnly()
            })
        },
        // Listing the variants reads the secret, and creating the one that was picked reads it again
        extraAuthUsages = 1
    )
    return passcodeConfirmVC
}
