package io.mywallet.app_air.uitonconnect.viewControllers.send.commonViews

import io.mywallet.app_air.uicomponents.commonViews.confirmation.ConfirmationAsset
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToast
import io.mywallet.app_air.uicomponents.widgets.passcode.headers.PasscodeHeaderSendView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.utils.toString
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.balanceDecimalsCount
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiDappTransfer
import io.mywallet.app_air.walletcore.moshi.ApiParsedPayload
import io.mywallet.app_air.walletcore.moshi.IApiToken
import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.BigInteger
import java.math.RoundingMode

/**
 * What a dapp's transfers move, as the header above the passcode and the toast after them show it: the assets, unless
 * the transfers are hidden, unknown or dangerous, and what they come to, such as "748.21 GRAM" or "3 transfers"
 */
internal class DappTransferSummary(private val update: ApiUpdate.ApiUpdateDappSendTransactions) {
    private val isHidden =
        update.shouldHideTransfers == true || update.isUnknown || update.isDangerous

    private val transfers: List<ApiDappTransfer> =
        if (isHidden) emptyList() else update.transactions

    private val nativeTokenId = MBlockchain.valueOfOrNull(update.operationChain)?.nativeTokenId
        ?: TONCOIN_TOKEN_ID

    val assets: List<ConfirmationAsset> = transfers.mapNotNull { transfer ->
        val payload = transfer.payload
        if (payload?.payloadIsNft == true) {
            ConfirmationAsset.Nft(payload.payloadNft)
        } else {
            val token = TokenStore.getToken(payload?.payloadTokenId ?: nativeTokenId)
            token?.let(ConfirmationAsset::Token)
        }
    }

    private val transfer = transfers.singleOrNull()

    // The token one transfer moves and how much of it
    private val tokenAmount: Pair<IApiToken, BigInteger>? = transfer
        ?.takeIf { it.payload?.payloadIsNft != true }
        ?.let { transfer ->
            val token = (assets.singleOrNull() as? ConfirmationAsset.Token)?.token
                ?: return@let null
            val payload = transfer.payload
            val amount = payload?.payloadTokenAmount?.takeIf { payload.payloadIsToken }
                ?: transfer.amount
            token to amount
        }

    private val nftName: String? = transfer?.payload?.takeIf { it.payloadIsNft }?.let { payload ->
        (payload as? ApiParsedPayload.ApiNftTransferPayload)?.let { it.nft?.name ?: it.nftName }
            ?: payload.payloadNft?.name
            ?: LocaleController.getString("NFT")
    }

    private val amountText: String? = tokenAmount?.let { (token, amount) ->
        amount.toString(
            decimals = token.decimals,
            currency = token.symbol ?: "",
            currencyDecimals = amount.balanceDecimalsCount(token),
            showPositiveSign = false,
            rounding = RoundingMode.DOWN
        )
    }

    private val countText: String
        get() = LocaleController.getPlural(transfers.size, "\$many_transactions")

    /** What the transfers come to in plain text */
    val summary: String
        get() = amountText
            ?: nftName
            ?: if (transfers.size > 1) countText else LocaleController.getString("Unknown Transfer")

    /** The header's title: an amount that leaves the wallet, an NFT's name, or how many transfers there are */
    val title: CharSequence
        get() = amountText?.let { PasscodeHeaderSendView.amountTitle("-$it") }
            ?: nftName?.let(PasscodeHeaderSendView::nftNameTitle)
            ?: if (transfers.size > 1) {
                PasscodeHeaderSendView.emphasizedTitle(countText, transfers.size.toString())
            } else {
                LocaleController.getString("Unknown Transfer")
            }

    /** An amount takes the size of a balance, and other titles that of a name */
    val titleSize: Float
        get() = if (amountText != null) {
            PasscodeHeaderSendView.TITLE_SIZE_SP
        } else {
            PasscodeHeaderSendView.TEXT_TITLE_SIZE_SP
        }

    val dappName: String
        get() = update.dapp.name ?: update.dapp.host ?: ""

    /** What moved and to which dapp, such as "748.21 GRAM · Dapp Name" or "3 transfers · Dapp Name" */
    fun successToast() = SuccessToast(
        SuccessToast.Tint.BLUE,
        LocaleController.getString("Sent"),
        "$summary · $dappName",
        assets,
        iconUrl = update.dapp.iconUrl.takeIf { assets.isEmpty() }
    )
}
