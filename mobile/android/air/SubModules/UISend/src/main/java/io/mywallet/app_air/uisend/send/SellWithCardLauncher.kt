package io.mywallet.app_air.uisend.send

import androidx.lifecycle.lifecycleScope
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uiinappbrowser.CustomTabsBrowser
import io.mywallet.app_air.uisend.send.helpers.TransferHelpers
import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletbasecontext.theme.ThemeManager
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcontext.utils.CoinUtils
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiTransferPayload
import io.mywallet.app_air.walletcore.moshi.IApiToken
import io.mywallet.app_air.walletcore.moshi.MApiAnyDisplayError
import io.mywallet.app_air.walletcore.moshi.MApiCheckTransactionDraftOptions
import io.mywallet.app_air.walletcore.moshi.MApiCheckTransactionDraftResult
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.moshi.explainedFee.MFee
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.RestrictedFeature
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.lang.ref.WeakReference
import java.math.BigDecimal
import java.math.BigInteger
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

object SellWithCardLauncher {
    private val offRampBaseUrl: String
        get() = "https://${ApplicationContextHolder.universalShortUrlHost}/offramp/"
    private val OFFRAMP_PREFILL_MAX_AMOUNT = BigDecimal("2000")

    // / https://support.moonpay.com/en/articles/362475-moonpay-s-supported-currencies
    // / Ordered by priority
    private val SUPPORTED_CURRENCIES = listOf(MBaseCurrency.USD, MBaseCurrency.EUR)

    private val LIMITS_BY_TOKEN_ID = mapOf(TONCOIN_TOKEN_ID to OFFRAMP_PREFILL_MAX_AMOUNT)

    // The deposit carries the provider's tag as its comment, which only the order gives, and a comment raises the fee.
    // The fee probe prices a comment this long, so the maximum still pays an order whose tag is up to 64 characters.
    private val DEPOSIT_TAG_ALLOWANCE = "0".repeat(64)

    fun supportedCurrencies(): List<MBaseCurrency> {
        val allowed = ConfigStore.allowedOnOffRampCurrencies
        return SUPPORTED_CURRENCIES.filter { allowed == null || allowed.contains(it) }
    }

    /**
     * The largest native amount that can be sold: the balance less the network fee of the transfer to the provider.
     * The fee is reserved even where a transfer can take it from the amount, since the transfer pays the provider's
     * order exactly (`SellVC`), and an order of the whole balance could not be paid.
     */
    suspend fun maximumAmount(
        accountId: String,
        token: IApiToken,
        balance: BigInteger
    ): BigInteger = maximumAmount(accountId, token, balance, ::checkTransactionDraft)

    internal suspend fun maximumAmount(
        accountId: String,
        token: IApiToken,
        balance: BigInteger,
        checkDraft: suspend (
            MBlockchain,
            MApiCheckTransactionDraftOptions
        ) -> MApiCheckTransactionDraftResult
    ): BigInteger {
        if (balance <= BigInteger.ZERO) return BigInteger.ZERO
        val chain = token.mBlockchain ?: throw IllegalStateException("Unknown chain")
        val feeCheckAddress = chain.feeCheckAddress
            ?: throw IllegalStateException("No fee check address")
        fun probe(payload: ApiTransferPayload?) = MApiCheckTransactionDraftOptions(
            accountId = accountId,
            toAddress = feeCheckAddress,
            amount = balance,
            tokenAddress = null,
            stateInit = null,
            allowGasless = null,
            payload = payload
        )
        val depositTag = if (chain.isCommentSupported == true) {
            ApiTransferPayload.Comment(DEPOSIT_TAG_ALLOWANCE)
        } else {
            null
        }
        // A whole-balance draft with a comment gives no fee on a TON wallet with two-factor protection, so its fee then
        // comes from the draft without one
        val fullFee = depositTag?.let { checkDraft(chain, probe(it)).fullFee }
            ?: checkDraft(chain, probe(null)).let { draft ->
                draft.fullFee
                    ?: throw IllegalStateException("Fee estimation failed: ${draft.error}")
            }
        var amount = TransferHelpers.getMaxTransferAmount(
            tokenBalance = balance,
            isNativeToken = true,
            fullFee = fullFee.terms,
            canTransferFullBalance = false
        ) ?: throw IllegalStateException("Fee estimation failed")
        LIMITS_BY_TOKEN_ID[token.tokenId]?.let { limit ->
            CoinUtils.fromDecimal(limit, token.decimals)?.let { amount = amount.min(it) }
        }
        return amount.max(BigInteger.ZERO)
    }

    // A whole-balance draft reports `INSUFFICIENT_BALANCE` where the fee comes on top of the amount, and still carries
    // the fee needed to reduce the amount
    private val MApiCheckTransactionDraftResult.fullFee: MFee?
        get() = explainedFee?.fullFee
            ?.takeIf { error == null || error == MApiAnyDisplayError.INSUFFICIENT_BALANCE }

    private suspend fun checkTransactionDraft(
        chain: MBlockchain,
        options: MApiCheckTransactionDraftOptions
    ): MApiCheckTransactionDraftResult = try {
        WalletCore.call(ApiMethod.Transfer.CheckTransactionDraft(chain, options))
    } catch (error: JSWebViewBridge.ApiError) {
        if (error.parsed.type != MBridgeError.Type.INSUFFICIENT_BALANCE) throw error
        error.parsedResult as? MApiCheckTransactionDraftResult ?: throw error
    }

    /** Asks for the provider terms, then opens the widget if [canOpen] still holds on Continue */
    fun launch(
        caller: WeakReference<WViewController>,
        account: MAccount,
        tokenId: String,
        requestedAmount: BigInteger? = null,
        requestedCurrency: MBaseCurrency? = null,
        canOpen: () -> Boolean = { true }
    ) {
        // Every sell entry point funnels here, so a deeplink cannot open what the buttons hide
        if (ConfigStore.isRestricted(RestrictedFeature.OFF_RAMP)) return
        val viewController = caller.get() ?: return
        ProviderTermsConsent.request(viewController, ProviderDocuments.MOONPAY) {
            // The caller's form, its restrictions or the config may change while the dialog is open
            if (ConfigStore.isRestricted(RestrictedFeature.OFF_RAMP) || !canOpen()) return@request
            openOfframp(caller, account, tokenId, requestedAmount, requestedCurrency, canOpen)
        }
    }

    private fun openOfframp(
        caller: WeakReference<WViewController>,
        account: MAccount,
        tokenId: String,
        requestedAmount: BigInteger?,
        requestedCurrency: MBaseCurrency?,
        canOpen: () -> Boolean
    ) {
        val token = TokenStore.getToken(tokenId)
        val chain = token?.mBlockchain ?: MBlockchain.ton
        val address = account.addressByChain[chain.name] ?: run {
            return
        }

        val nativeToken = TokenStore.getToken(chain.nativeTokenId)
        val nativeTokenDecimals = nativeToken?.decimals ?: 9
        if (requestedAmount != null) {
            requestOfframpUrl(
                caller,
                chain,
                address,
                CoinUtils.toDecimalString(requestedAmount, nativeTokenDecimals),
                requestedCurrency
            )
            return
        }
        val window = caller.get()?.window ?: return
        // The sale prefills the most the wallet can pay the provider exactly, as the card form's maximum does
        window.lifecycleScope.launch {
            val balance =
                BalanceStore.getBalances(account.accountId)?.get(chain.nativeTokenId)
                    ?: BigInteger.ZERO
            val maximum = try {
                nativeToken?.let { maximumAmount(account.accountId, it, balance) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                null
            }
            // The fee probe takes a while, in which the caller's form, its restrictions or the config may change
            if (ConfigStore.isRestricted(RestrictedFeature.OFF_RAMP) || !canOpen()) return@launch
            if (maximum == null) {
                caller.get()?.showError(MBridgeError.Type.SERVER_ERROR)
                return@launch
            }
            if (maximum <= BigInteger.ZERO) {
                caller.get()?.showError(MBridgeError.Type.INSUFFICIENT_BALANCE)
                return@launch
            }
            val prefillCap =
                CoinUtils.fromDecimal(OFFRAMP_PREFILL_MAX_AMOUNT, nativeTokenDecimals) ?: maximum
            requestOfframpUrl(
                caller,
                chain,
                address,
                CoinUtils.toDecimalString(maximum.min(prefillCap), nativeTokenDecimals),
                requestedCurrency
            )
        }
    }

    private fun requestOfframpUrl(
        caller: WeakReference<WViewController>,
        chain: MBlockchain,
        address: String,
        amount: String,
        requestedCurrency: MBaseCurrency?
    ) {
        val activeTheme = if (ThemeManager.isDark) "dark" else "light"
        val preferredCurrency = requestedCurrency ?: WalletCore.baseCurrency
        val currency = SUPPORTED_CURRENCIES.firstOrNull { it == preferredCurrency }
            ?: SUPPORTED_CURRENCIES.first()

        WalletCore.call(
            ApiMethod.Other.GetMoonpayOfframpUrl(
                ApiMethod.Other.GetMoonpayOfframpUrl.Params(
                    chain = chain.name,
                    address = address,
                    theme = activeTheme,
                    currency = currency.currencyCode,
                    amount = amount,
                    baseUrl = offRampBaseUrl
                )
            ),
            callback = { result, error ->
                val context = caller.get()?.context
                val url = result?.url
                if (context != null && url != null) {
                    CustomTabsBrowser.open(context, url)
                } else {
                    caller.get()?.showError(error?.parsed ?: MBridgeError.Type.SERVER_ERROR)
                }
            }
        )
    }
}
