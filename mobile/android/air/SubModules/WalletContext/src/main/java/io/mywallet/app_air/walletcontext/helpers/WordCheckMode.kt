package io.mywallet.app_air.walletcontext.helpers

sealed class WordCheckMode {
    data object Check : WordCheckMode()
    data class CheckAndImport(
        val isFirstWalletToAdd: Boolean,
        val isFirstPasscodeProtectedWallet: Boolean,
        // Used when adding new account (not first account!)
        var passedEnclaveToken: String?,
        // Runs once the wallet is saved, with the flow still open, and closes it
        val onWalletCreated: ((accountId: String) -> Unit)? = null
    ) : WordCheckMode()
}
