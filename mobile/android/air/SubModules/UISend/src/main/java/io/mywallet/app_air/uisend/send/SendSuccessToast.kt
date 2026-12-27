package io.mywallet.app_air.uisend.send

import android.view.View
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.commonViews.confirmation.ConfirmationAsset
import io.mywallet.app_air.uicomponents.commonViews.successToast.ActivityWaiter
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToast
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToastOverlay
import io.mywallet.app_air.uicomponents.widgets.passcode.headers.PasscodeHeaderSendView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.moshi.MApiTransaction

/** The toast after a transfer of tokens: the amount and where it went, such as "10.5 GRAM to recipient.ton" */
internal fun tokenSendSuccessToast(
    config: SendViewModel.DraftResult.Result,
    recipientName: String?
): SuccessToast {
    val token = config.request.token
    val detail = LocaleController.getStringWithKeyValues(
        "%amount% to %address%",
        listOf(
            "%amount%" to config.request.amountEquivalent.getFmt(false),
            "%address%" to (
                recipientName ?: PasscodeHeaderSendView.recipientName(
                    config.resolvedAddress ?: config.request.input.destination,
                    token.mBlockchain
                )
                )
        )
    )
    return SuccessToast(
        SuccessToast.Tint.BLUE,
        LocaleController.getString("Sent"),
        detail,
        listOf(ConfirmationAsset.Token(token))
    )
}

/**
 * The flow closes under [toast], which opens the transfer of [txHash] in Activity once it comes. [makeHeader] makes
 * the passcode screen's header, which comes up in the toast's flight when a remembered passcode skipped that screen.
 */
internal fun finishTokenSendWithSuccessToast(
    flow: WNavigationController,
    accountId: String,
    toast: SuccessToast,
    txHash: String?,
    makeHeader: () -> View?
) {
    val activity = ActivityWaiter(accountId) {
        it is MApiTransaction.Transaction && txHash != null && it.getTxHash() == txHash
    }
    SuccessToastOverlay.play(
        flow,
        toast,
        onCovered = { flow.window.dismissNav(flow) },
        onTap = activity::open,
        makeHeader = makeHeader
    )
}
