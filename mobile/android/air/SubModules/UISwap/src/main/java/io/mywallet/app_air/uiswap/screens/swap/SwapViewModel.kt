@file:Suppress("ktlint:standard:backing-property-naming")

package io.mywallet.app_air.uiswap.screens.swap

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.mywallet.app_air.uicomponents.extensions.collectFlow
import io.mywallet.app_air.uiswap.screens.swap.helpers.SwapHelpers
import io.mywallet.app_air.uiswap.screens.swap.models.SwapEstimateRequest
import io.mywallet.app_air.uiswap.screens.swap.models.SwapEstimateResponse
import io.mywallet.app_air.uiswap.screens.swap.models.SwapHint
import io.mywallet.app_air.uiswap.screens.swap.models.SwapInputState
import io.mywallet.app_air.uiswap.screens.swap.models.SwapUiInputState
import io.mywallet.app_air.uiswap.screens.swap.models.SwapWalletState
import io.mywallet.app_air.uiswap.screens.tokenTrade.TokenTradeSwap
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletbasecontext.utils.doubleAbsRepresentation
import io.mywallet.app_air.walletbasecontext.utils.toBigInteger
import io.mywallet.app_air.walletbasecontext.utils.toString
import io.mywallet.app_air.walletbasecontext.utils.withLocalizedNumbers
import io.mywallet.app_air.walletcontext.utils.CoinUtils
import io.mywallet.app_air.walletcore.DEFAULT_SWAP_VERSION
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.TON_USDT_TOKEN_ID
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.balanceDecimalsCount
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiTransferPayload
import io.mywallet.app_air.walletcore.moshi.IApiToken
import io.mywallet.app_air.walletcore.moshi.MApiCheckTransactionDraftOptions
import io.mywallet.app_air.walletcore.moshi.MApiCheckTransactionDraftResult
import io.mywallet.app_air.walletcore.moshi.MApiGaslessCexDepositEstimate
import io.mywallet.app_air.walletcore.moshi.MApiGaslessCexDepositOptions
import io.mywallet.app_air.walletcore.moshi.MApiSubmitTransferOptions
import io.mywallet.app_air.walletcore.moshi.MApiSwapAsset
import io.mywallet.app_air.walletcore.moshi.MApiSwapBuildRequest
import io.mywallet.app_air.walletcore.moshi.MApiSwapCexCreateTransactionRequest
import io.mywallet.app_air.walletcore.moshi.MApiSwapCexCreateTransactionResponse
import io.mywallet.app_air.walletcore.moshi.MApiSwapCexEstimateResponse
import io.mywallet.app_air.walletcore.moshi.MApiSwapDefaults
import io.mywallet.app_air.walletcore.moshi.MApiSwapDefaultsRequest
import io.mywallet.app_air.walletcore.moshi.MApiSwapEstimateErrorResponse
import io.mywallet.app_air.walletcore.moshi.MApiSwapEstimateStartRequest
import io.mywallet.app_air.walletcore.moshi.MApiSwapHistoryItem
import io.mywallet.app_air.walletcore.moshi.MApiSwapHistoryItemStatus
import io.mywallet.app_air.walletcore.moshi.MApiSwapMode
import io.mywallet.app_air.walletcore.moshi.MApiSwapRouteQuote
import io.mywallet.app_air.walletcore.moshi.MApiSwapTransactionIds
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.moshi.MDieselStatus
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.ActivityStore
import io.mywallet.app_air.walletcore.stores.AuthStore
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.BigDecimal
import java.math.BigInteger
import java.math.MathContext
import java.math.RoundingMode
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

private const val NEAR_INTENTS_CEX_LABEL = "near-intents"

// What a refusal of the backend's request limit says
private const val REQUESTS_LIMIT_ERROR = "requests limit"

/**
 * The refusals of a route estimate that are about the route itself. Any other, as while the routers are unavailable or
 * for a reason this version doesn't know, tells nothing of it.
 */
private val ROUTE_REFUSALS = setOf(
    MBridgeError.Type.TOO_SMALL_AMOUNT,
    MBridgeError.Type.INSUFFICIENT_LIQUIDITY
)

internal enum class NativeFeeGate { Unknown, Insufficient, Ok }

/**
 * A missing fee is a failed estimate the SDK rejects at submit; the button shows an error for it.
 * Chains the wallet does not send from pay no fee here and always pass.
 */
internal fun resolveNativeFeeGate(
    fee: BigInteger?,
    nativeBalance: BigInteger,
    isSourceChainSupported: Boolean
): NativeFeeGate = when {
    !isSourceChainSupported -> NativeFeeGate.Ok
    fee == null -> NativeFeeGate.Unknown
    fee > nativeBalance -> NativeFeeGate.Insufficient
    else -> NativeFeeGate.Ok
}

class SwapViewModel(private val estimateDispatcher: CoroutineDispatcher = Dispatchers.IO) :
    ViewModel(),
    WalletCore.EventObserver,
    TokenTradeSwap {

    /** Wallet State **/

    private val _walletStateFlow = MutableStateFlow(createWalletState())

    private fun createWalletState(): SwapWalletState? {
        val account = AccountStore.activeAccount ?: return null
        val assets = TokenStore.swapAssets ?: return null
        return SwapWalletState(
            accountId = account.accountId,
            addressByChain = account.addressByChain,
            balances = BalanceStore.getBalances(account.accountId) ?: emptyMap(),
            assets = assets
        )
    }

    /** Input State **/

    private val _inputStateFlow = MutableStateFlow(
        SwapInputState(
            tokenToSend = null,
            tokenToSendMaxAmount = null,
            tokenToReceive = null,
            amount = null,
            reverse = false,
            isFromAmountMax = false,
            slippage = 5f
        )
    )

    private data class DefaultTokensRequest(
        val sendingToken: MApiSwapAsset?,
        val receivingToken: MApiSwapAsset?,
        val buyUsdc: String?
    )

    private var defaultTokensRequest: DefaultTokensRequest? = null
    private var didResolveDefaultTokens = false
    private var lastSwapDefaultsRequest: MApiSwapDefaultsRequest? = null
    private var isFormEdited = false
    private var resolveDefaultTokensJob: Job? = null
    private val _defaultTokensAppliedFlow = MutableStateFlow(false)

    var preferCard = false
        private set

    fun setDefaultTokens(
        sendingToken: MApiSwapAsset?,
        receivingToken: MApiSwapAsset?,
        buyUsdc: String? = null
    ) {
        if (defaultTokensRequest == null) {
            defaultTokensRequest = DefaultTokensRequest(sendingToken, receivingToken, buyUsdc)
        }
        resolveDefaultTokensIfNeeded()
    }

    // Home opens this screen before balances and prices arrive, so the suggested pair follows
    // them until the user edits the form.
    private fun resolveDefaultTokensIfNeeded() {
        val request = defaultTokensRequest ?: return
        val wallet = _walletStateFlow.value ?: return
        val account = AccountStore.activeAccount ?: return

        if (request.sendingToken != null && request.receivingToken != null) {
            if (didResolveDefaultTokens) return
            didResolveDefaultTokens = true
            applyDefaultTokens(request.sendingToken, request.receivingToken)
            return
        }

        // The form stays hidden until the first pair applies, so before that nothing the user did
        // can be overwritten and every newer balance must replace the request in flight.
        if (_defaultTokensAppliedFlow.value && isFormEdited) return
        val defaultsRequest = swapDefaultsRequest(account, wallet, request)
        if (defaultsRequest == lastSwapDefaultsRequest) return
        lastSwapDefaultsRequest = defaultsRequest

        resolveDefaultTokensJob?.cancel()
        resolveDefaultTokensJob = viewModelScope.launch {
            val isUpdate = _defaultTokensAppliedFlow.value
            val defaults = try {
                WalletCore.call(ApiMethod.Swap.ResolveSwapDefaults(defaultsRequest))
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                if (isUpdate) return@launch
                MApiSwapDefaults(request.sendingToken, request.receivingToken)
            }
            if (isUpdate && isFormEdited) return@launch
            val currentWallet = _walletStateFlow.value
            if (currentWallet == null || currentWallet.accountId != wallet.accountId) {
                lastSwapDefaultsRequest = null
                resolveDefaultTokensIfNeeded()
                return@launch
            }
            preferCard = defaults.preferCard
            val assetsMap = currentWallet.assetsMap
            applyDefaultTokens(
                request.sendingToken ?: defaults.tokenIn?.let { assetsMap[it.tokenId] ?: it },
                request.receivingToken ?: defaults.tokenOut?.let { assetsMap[it.tokenId] ?: it },
                replace = isUpdate
            )
        }
    }

    // The form may hold a token picked from the fallback list; the catalog's entry with the same id
    // carries the metadata the transfer needs.
    private fun refreshInputTokens() {
        val assetsMap = _walletStateFlow.value?.assetsMap ?: return
        val state = _inputStateFlow.value
        val tokenToSend = state.tokenToSend?.let { assetsMap[it.tokenId] ?: it }
        val tokenToReceive = state.tokenToReceive?.let { assetsMap[it.tokenId] ?: it }
        if (tokenToSend == state.tokenToSend && tokenToReceive == state.tokenToReceive) return
        _inputStateFlow.value =
            state.copy(tokenToSend = tokenToSend, tokenToReceive = tokenToReceive)
    }

    private fun swapDefaultsRequest(
        account: MAccount,
        wallet: SwapWalletState,
        request: DefaultTokensRequest
    ): MApiSwapDefaultsRequest {
        val chainDisplay = account.chainDisplaySnapshot()
        val visibleChains = chainDisplay.visibleChains.map { it.key }
        val accountChains = visibleChains +
            chainDisplay.orderedChains.map { it.key }.filter { it !in visibleChains }
        val balancesUsdByTokenId = wallet.balances.mapNotNull { (tokenId, balance) ->
            val token = TokenStore.getToken(tokenId) ?: return@mapNotNull null
            val usd = token.priceUsd * balance.doubleAbsRepresentation(token.decimals)
            tokenId to if (usd.isFinite()) usd else 0.0
        }.toMap()
        return MApiSwapDefaultsRequest(
            tokenIn = request.sendingToken,
            tokenOut = request.receivingToken,
            accountChains = accountChains,
            network = account.network.value,
            balancesUsdByTokenId = balancesUsdByTokenId,
            buyUsdc = request.buyUsdc
        )
    }

    private fun applyDefaultTokens(
        tokenToSend: MApiSwapAsset?,
        tokenToReceive: MApiSwapAsset?,
        replace: Boolean = false
    ) {
        val state = _inputStateFlow.value
        val pickedTokenToSend = state.tokenToSend?.takeUnless { replace }
        val pickedTokenToReceive = state.tokenToReceive?.takeUnless { replace }
        var resolvedTokenToSend = pickedTokenToSend ?: tokenToSend
        var resolvedTokenToReceive = pickedTokenToReceive ?: tokenToReceive
        val repeatedTokenId = resolvedTokenToSend?.tokenId
        if (repeatedTokenId != null && repeatedTokenId == resolvedTokenToReceive?.tokenId) {
            // The user's pick stays, and the default token it replaced moves to the other side
            if (pickedTokenToReceive != null) {
                resolvedTokenToSend = tokenToReceive?.takeIf { it.tokenId != repeatedTokenId }
            } else {
                resolvedTokenToReceive = tokenToSend?.takeIf { it.tokenId != repeatedTokenId }
            }
        }
        _inputStateFlow.value = state.copy(
            tokenToSend = resolvedTokenToSend,
            tokenToSendMaxAmount = maxAvailableAmount(resolvedTokenToSend),
            tokenToReceive = resolvedTokenToReceive,
            isFromAmountMax = false
        )
        _defaultTokensAppliedFlow.value = true
    }

    /** Screen opening **/

    private var isOpeningReported = false
    private var hasEstimateAnswered = false
    private val _unavailablePairFlow = MutableStateFlow<MApiSwapEstimateStartRequest?>(null)

    /**
     * Tells the backend about the opening, once per model however often the screen calls it. While the first balances
     * load the pair is a stand-in, so it is left out, and the backend counts the opening as made during the load.
     */
    fun onScreenShown() {
        if (isOpeningReported) return
        isOpeningReported = true
        val areBalancesLoaded =
            AccountStore.activeAccount?.let(BalanceStore::hasLoadedBalances) == true
        viewModelScope.launch {
            // A screen closed while the wallet loads has been opened all the same
            withContext(NonCancellable) {
                val pair = if (areBalancesLoaded) {
                    awaitOpeningPair()
                } else {
                    MApiSwapEstimateStartRequest(from = null, to = null)
                }
                val answer = try {
                    WalletCore.call(ApiMethod.Swap.StartSwapEstimate(pair))
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    return@withContext
                }
                if (answer.isAvailable == false && !hasEstimateAnswered) {
                    _unavailablePairFlow.value = pair
                }
            }
        }
    }

    /** Always a full pair, as the backend reads a missing one as balances that still load. */
    private suspend fun awaitOpeningPair(): MApiSwapEstimateStartRequest {
        withTimeoutOrNull(DEFAULT_TOKENS_TIMEOUT) {
            _defaultTokensAppliedFlow.first { it }
        }
        val input = _inputStateFlow.value
        val from = (input.tokenToSend ?: defaultTokensRequest?.sendingToken)?.tokenId
        val to = (input.tokenToReceive ?: defaultTokensRequest?.receivingToken)?.tokenId
        return if (from != null && to != null) {
            MApiSwapEstimateStartRequest(from, to)
        } else {
            MApiSwapEstimateStartRequest(from = TONCOIN_TOKEN_ID, to = TON_USDT_TOKEN_ID)
        }
    }

    /** Tokens UI State **/

    private val _simulatedSwapFlow = MutableStateFlow<SwapEstimateResponse?>(null)
    val simulatedSwapFlow = _simulatedSwapFlow.asStateFlow()

    val uiInputStateFlow: Flow<SwapUiInputState> = combine(
        _walletStateFlow,
        _inputStateFlow,
        _defaultTokensAppliedFlow,
        _simulatedSwapFlow
    ) { wallet, input, applied, estimate ->
        buildUiInputStateFlow(wallet, input, applied, quotedCex(input, estimate))
    }.filterNotNull()

    override val currentUiInputState: SwapUiInputState?
        get() = buildUiInputStateFlow(
            _walletStateFlow.value,
            _inputStateFlow.value,
            _defaultTokensAppliedFlow.value,
            quotedCex(_inputStateFlow.value, _simulatedSwapFlow.value)
        )

    private fun quotedCex(input: SwapInputState, estimate: SwapEstimateResponse?): Boolean? {
        if (estimate == null) return null
        if (estimate.request.tokenToSend.tokenId != input.tokenToSend?.tokenId ||
            estimate.request.tokenToReceive.tokenId != input.tokenToReceive?.tokenId
        ) {
            return null
        }
        return when {
            estimate.cex != null -> true

            // A route shows as a swap estimate, with its slippage, impact and minimum, whatever chains it crosses
            estimate.dex != null || estimate.swapRoute != null -> false

            else -> null
        }
    }

    private fun buildUiInputStateFlow(
        walletOpt: SwapWalletState?,
        input: SwapInputState,
        defaultTokensApplied: Boolean = true,
        quotedCex: Boolean? = null
    ): SwapUiInputState? {
        val wallet = walletOpt ?: return null
        if (!defaultTokensApplied) return null
        return SwapUiInputState(
            wallet = wallet,
            input = input,
            quotedCex = quotedCex
        )
    }

    private fun maxAvailableAmount(token: IApiToken?): String? {
        val token = token ?: return null
        _walletStateFlow.value?.balances?.get(token.tokenId).let { available ->
            return available?.toString(
                decimals = token.decimals,
                currency = token.symbol ?: "",
                currencyDecimals = available.balanceDecimalsCount(token),
                showPositiveSign = false,
                rounding = RoundingMode.DOWN
            )
        }
    }

    fun isReverse() = _inputStateFlow.value.reverse

    fun openTokenToSendSelector() {
        _walletStateFlow.value?.assets?.let {
            _eventsFlow.tryEmit(Event.ShowSelector(it, mode = Mode.SEND))
        }
    }

    fun openTokenToReceiveSelector() {
        _walletStateFlow.value?.assets?.let {
            _eventsFlow.tryEmit(Event.ShowSelector(it, mode = Mode.RECEIVE))
        }
    }

    fun openSwapConfirmation(addressToReceive: String?) {
        val estimated = _simulatedSwapFlow.value ?: return
        val currentKey = buildUiInputStateFlow(_walletStateFlow.value, _inputStateFlow.value)?.key
        if (estimated.request.key != currentKey) return

        if (!estimated.request.tokenToReceiveIsSupported && addressToReceive.isNullOrEmpty()) {
            _eventsFlow.tryEmit(Event.ShowAddressToReceiveInput(estimated))
            return
        }

        _eventsFlow.tryEmit(
            Event.ShowConfirm(
                request = estimated,
                addressToReceive = addressToReceive
            )
        )
    }

    private fun calcSwapMaxBalance(fallbackToMax: Boolean = false): BigInteger =
        SwapHelpers.calcSwapMaxBalance(
            _inputStateFlow.value.tokenToSend,
            _inputStateFlow.value.tokenToReceive,
            _walletStateFlow.value?.addressByChain,
            _walletStateFlow.value?.balances,
            _simulatedSwapFlow.value,
            fallbackToMax
        )

    val tokenToSendMaxAmount: String?
        get() {
            return _inputStateFlow.value.tokenToSendMaxAmount
        }

    override val tokenToSendMaxBalance: BigInteger
        get() = calcSwapMaxBalance(fallbackToMax = true)

    val tokenToReceive: IApiToken?
        get() {
            return _inputStateFlow.value.tokenToReceive
        }

    val tokenToSendAsset: MApiSwapAsset?
        get() {
            val token = _inputStateFlow.value.tokenToSend ?: return null
            return token as? MApiSwapAsset ?: _walletStateFlow.value?.assetsMap?.get(token.tokenId)
        }

    val sellingAmountInput: BigDecimal?
        get() = _inputStateFlow.value.takeIf { !it.reverse }?.amount?.toBigDecimalOrNull()

    override fun tokenToSendSetMaxAmount() {
        val token = _inputStateFlow.value.tokenToSend ?: return
        isFormEdited = true
        val available = calcSwapMaxBalance(fallbackToMax = true)
        _inputStateFlow.value = _inputStateFlow.value.copy(
            tokenToSendMaxAmount = available.toString(
                decimals = token.decimals,
                currency = token.symbol ?: "",
                currencyDecimals = available.balanceDecimalsCount(token),
                showPositiveSign = false,
                rounding = RoundingMode.DOWN
            ),
            amount = CoinUtils.toDecimalString(available, token.decimals),
            reverse = false,
            isFromAmountMax = true
        )
    }

    override fun onTokenToSendAmountInput(amount: CharSequence?) {
        if (!amount.isNullOrEmpty()) isFormEdited = true
        val state = _inputStateFlow.value
        _inputStateFlow.value = state.copy(
            amount = amount?.toString(),
            reverse = false,
            isFromAmountMax = false
        )
    }

    override fun onTokenToReceiveAmountInput(amount: CharSequence?) {
        if (!amount.isNullOrEmpty()) isFormEdited = true
        val state = _inputStateFlow.value
        _inputStateFlow.value = state.copy(
            amount = amount?.toString(),
            reverse = true,
            isFromAmountMax = false
        )
    }

    /**
     * The typed sell amount, or in buy-amount mode the sell amount on screen. That is the last quote for the sell
     * token, which stays on screen while an edited buy amount is quoted again.
     */
    private fun sellAmount(state: SwapInputState): String? {
        if (!state.reverse) return state.amount
        return _simulatedSwapFlow.value
            ?.takeIf { it.request.tokenToSend.tokenId == state.tokenToSend?.tokenId }
            ?.fromAmountDecimalStr
    }

    override fun setTokenToSend(asset: IApiToken) {
        isFormEdited = true
        val state = _inputStateFlow.value
        val keepReverse = state.reverse && (asset.mBlockchain?.canSwapByBuyAmount ?: false)
        val amount = if (keepReverse) state.amount else sellAmount(state)
        if (asset.tokenId != state.tokenToReceive?.tokenId) {
            _inputStateFlow.value = state.copy(
                tokenToSend = asset,
                tokenToSendMaxAmount = maxAvailableAmount(asset),
                amount = amount,
                reverse = keepReverse,
                isFromAmountMax = false
            )
        } else {
            _inputStateFlow.value = state.copy(
                tokenToSend = asset,
                tokenToSendMaxAmount = maxAvailableAmount(asset),
                tokenToReceive = state.tokenToSend,
                amount = amount,
                reverse = keepReverse,
                isFromAmountMax = false
            )
        }
    }

    fun setSlippage(slippage: Float) {
        _inputStateFlow.value = _inputStateFlow.value.copy(slippage = slippage)
    }

    /** A new buy token is quoted from the sell amount, even after the user entered a buy amount */
    override fun setTokenToReceive(asset: IApiToken?) {
        isFormEdited = true
        val state = _inputStateFlow.value
        val amount = sellAmount(state)
        if (asset == null || asset.tokenId != state.tokenToSend?.tokenId) {
            _inputStateFlow.value = state.copy(
                tokenToReceive = asset,
                amount = amount,
                reverse = false
            )
        } else {
            _inputStateFlow.value = state.copy(
                tokenToSend = state.tokenToReceive,
                tokenToSendMaxAmount = maxAvailableAmount(state.tokenToReceive),
                tokenToReceive = asset,
                amount = amount,
                reverse = false,
                isFromAmountMax = false
            )
        }
    }

    fun setAmount(amount: BigDecimal) {
        isFormEdited = true
        _inputStateFlow.value = _inputStateFlow.value.copy(
            amount = amount.toPlainString(),
            reverse = false
        )
    }

    fun setBuyingAmount(amount: Double) {
        isFormEdited = true
        _inputStateFlow.value = _inputStateFlow.value.copy(
            amount = BigDecimal.valueOf(amount).toPlainString(),
            reverse = true
        )
    }

    fun swapTokens() {
        isFormEdited = true
        val state = _inputStateFlow.value
        val newAmount =
            if (state.isCex) {
                getLastResponse()?.cex?.toAmount?.let {
                    if (it > BigDecimal.ZERO) it.toPlainString() else null
                }
            } else {
                state.amount
            }
        // After swapping, the new sell token is the previous tokenToReceive; only enable
        // reverse (buy-amount) mode if that chain can be estimated from the buy amount.
        val newReverse = state.isSameChainSwap && !state.isCex && !state.reverse &&
            (state.tokenToReceive?.mBlockchain?.canSwapByBuyAmount ?: false)
        _inputStateFlow.value = state.copy(
            tokenToSend = state.tokenToReceive,
            tokenToSendMaxAmount = maxAvailableAmount(state.tokenToReceive),
            tokenToReceive = state.tokenToSend,
            amount = newAmount,
            reverse = newReverse,
            isFromAmountMax = false
        )
    }

    fun getLastResponse(): SwapEstimateResponse? = _simulatedSwapFlow.value

    val shouldAuthorizeDiesel: Boolean
        get() {
            _simulatedSwapFlow.value?.let {
                return it.explainedFee.isGasless &&
                    it.dieselStatus == MDieselStatus.NOT_AUTHORIZED
            }
            return false
        }

    /** Swap Estimate **/

    private companion object {
        private const val TIME_LIMIT = 1000L
        private const val DELAY_NORMAL = 1500L
        private const val DEFAULT_TOKENS_TIMEOUT = 10000L
        private const val DELAY_ERROR = 1000L
        private const val DELAY_ERROR_MAX = 32000L

        // Far past any ceiling worth setting: it clamps the multiplication,
        // it does not cap the delay.
        private const val DELAY_ERROR_MAX_SAFE_DOUBLINGS = 32

        /**
         * How long to wait after an estimate that did not produce a quote.
         *
         * The refresh exists to follow a moving market, and a failing estimate is not following
         * anything: a pair with no route, or an amount the network fee already exceeds, answers the
         * same way however often it is asked. A run of failures therefore stretches the gap instead
         * of holding at the shortest one in the loop, and the first retry stays quick because a
         * single failure is most cheaply explained as a blip.
         */
        private fun estimateRetryDelay(failedAttempts: Int): Long {
            val doublings = minOf(maxOf(failedAttempts - 1, 0), DELAY_ERROR_MAX_SAFE_DOUBLINGS)
            return minOf(DELAY_ERROR * (1L shl doublings), DELAY_ERROR_MAX)
        }

        /**
         * Whether asking again with the same input and balances gets the same refusal. The quote on screen also shapes a
         * request, so a refusal that followed one is checked once more without it.
         */
        private fun isFinalRefusal(response: SwapEstimateResponse): Boolean {
            val previous = response.request.prevEst
            return response.error == MBridgeError.Type.TOO_SMALL_AMOUNT &&
                previous?.dex == null && previous?.cex == null && previous?.swapRoute == null
        }
    }

    fun doSend(enclaveToken: String, response: SwapEstimateResponse, addressToReceive: String?) {
        viewModelScope.launch {
            val swapRoute = response.swapRoute
            if (swapRoute != null) {
                startSwapRoute(enclaveToken, response.request.wallet.accountId, swapRoute)
            } else {
                callSubmit(enclaveToken, response, addressToReceive)
            }
        }
    }

    private var lastSimulationTime: Long = 0L
    private var subscriptionScope: CoroutineScope? = null

    // The estimate loop exists while the form has something to ask about and somebody to answer to.
    // Keeping the second half a flow rather than a flag makes the loop a function of both, so there
    // is no pair of transitions that can disagree about whether it should be running.
    private val isAppInForegroundFlow = MutableStateFlow(true)

    private fun subscribe(state: SwapUiInputState, isAppInForeground: Boolean) {
        unsubscribe()
        val tokenToSend = state.tokenToSend
        val tokenToReceive = state.tokenToReceive
        val amount = state.amount
        if (tokenToSend != null && tokenToReceive != null && amount != null) {
            // A form nobody is looking at has no quote to keep fresh. The estimate already on screen
            // stays as it is, and the loop starts over from the same inputs on the way back.
            if (!isAppInForeground) return
            val scope = CoroutineScope(estimateDispatcher)
            subscriptionScope = scope
            scope.launch {
                val currentTime = System.currentTimeMillis()
                val timeSinceLastSimulation = currentTime - lastSimulationTime
                if (timeSinceLastSimulation < TIME_LIMIT) {
                    delay(TIME_LIMIT - timeSinceLastSimulation)
                }
                // The loop lives as long as one set of inputs does - `subscribe` cancels and
                // restarts it whenever they change - so the run of failures is scoped to the
                // request that produced it and an edit always starts over at the full rate.
                var failedAttempts = 0
                // A balance the input does not depend on may have changed since `state` was emitted
                var wallet = _walletStateFlow.value ?: state.wallet

                while (isActive) {
                    lastSimulationTime = System.currentTimeMillis()

                    try {
                        val canQuoteCrossChainDex = state.tokenToSendIsSupported &&
                            state.tokenToReceiveIsSupported &&
                            (
                                tokenToSend.mBlockchain?.name?.let {
                                    MBlockchain.isEvmChain(it)
                                } == true
                                ) &&
                            (
                                tokenToReceive.mBlockchain?.name?.let {
                                    MBlockchain.isEvmChain(it)
                                } == true
                                )
                        val dieselReserve = if (state.isFromAmountMax) {
                            SwapHelpers.gaslessDieselReserve(tokenToSend, _simulatedSwapFlow.value)
                        } else {
                            null
                        }
                        val request = SwapEstimateRequest.create(
                            key = state.key,
                            tokenToSend = tokenToSend,
                            nativeTokenToSend = state.nativeTokenToSend,
                            nativeTokenToSendBalance = CoinUtils.toDecimalString(
                                state.nativeTokenToSendBalance,
                                state.nativeTokenToSend?.decimals ?: 0
                            ),
                            tokenToReceive = tokenToReceive,
                            wallet = wallet,
                            amount = if (state.isFromAmountMax) {
                                if (
                                    (state.isCex && !canQuoteCrossChainDex) ||
                                    dieselReserve != null
                                ) {
                                    calcSwapMaxBalance(true)
                                } else {
                                    // The unified quote resolves DEX max from the full source balance.
                                    _walletStateFlow.value?.balances?.get(state.tokenToSend.tokenId)
                                        ?: BigInteger.ZERO
                                }
                            } else {
                                amount
                            },
                            reverse = state.reverse,
                            slippage = state.slippage,
                            // A quote of the reserve-adjusted amount must not be widened back to the whole balance
                            isFromAmountMax = state.isFromAmountMax &&
                                (!state.isCex || canQuoteCrossChainDex) &&
                                dieselReserve == null,
                            prevEst = _simulatedSwapFlow.value
                        ) ?: run {
                            Logger.e(
                                Logger.LogTag.SWAP,
                                "Estimate skipped: token metadata is incomplete " +
                                    "from=${tokenToSend.tokenId} to=${tokenToReceive.tokenId}"
                            )
                            _simulatedSwapFlow.value = null
                            return@launch
                        }

                        val response = callEstimate(request, state.isFromAmountMax)
                        if (response == null) {
                            failedAttempts++
                            delay(estimateRetryDelay(failedAttempts))
                            continue
                        }
                        var shouldRequoteNow = false
                        val wasApplied = withContext(Dispatchers.Main.immediate) {
                            val currentState = buildUiInputStateFlow(
                                _walletStateFlow.value,
                                _inputStateFlow.value
                            )
                            if (!isActive ||
                                subscriptionScope !== scope ||
                                currentState?.wallet?.accountId != request.wallet.accountId ||
                                currentState.key != request.key
                            ) {
                                return@withContext false
                            }

                            _simulatedSwapFlow.value = response
                            hasEstimateAnswered = true
                            _unavailablePairFlow.value = null
                            val available = calcSwapMaxBalance(fallbackToMax = true)
                            _inputStateFlow.value = _inputStateFlow.value.copy(
                                tokenToSendMaxAmount = available.toString(
                                    decimals = request.tokenToSend.decimals,
                                    currency = request.tokenToSend.symbol ?: "",
                                    currencyDecimals = available.balanceDecimalsCount(
                                        request.tokenToSend
                                    ),
                                    showPositiveSign = false,
                                    rounding = RoundingMode.DOWN
                                )
                            )
                            val inputAmount = CoinUtils.fromDecimal(
                                _inputStateFlow.value.amount,
                                request.tokenToSend.decimals
                            )
                            if (_inputStateFlow.value.isFromAmountMax && inputAmount != available) {
                                tokenToSendSetMaxAmount()
                            }
                            // Max keeps one key, so a quote that does not leave the diesel reserve is requoted at once
                            shouldRequoteNow = response.error == null &&
                                _inputStateFlow.value.isFromAmountMax &&
                                SwapHelpers.gaslessDieselReserve(request.tokenToSend, response) !=
                                null &&
                                request.amount != available

                            true
                        }
                        if (!wasApplied) return@launch

                        if (shouldRequoteNow) {
                            continue
                        } else if (isFinalRefusal(response)) {
                            _walletStateFlow.first {
                                it != null && it.balances != wallet.balances
                            }
                            // A balance the input depends on also restarts the loop, which cancels this one meanwhile
                            delay(DELAY_ERROR)
                            wallet = _walletStateFlow.filterNotNull().first()
                            failedAttempts = 0
                        } else if (response.error != null) {
                            failedAttempts++
                            delay(estimateRetryDelay(failedAttempts))
                        } else {
                            failedAttempts = 0
                            delay(DELAY_NORMAL)
                        }
                        continue
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        Logger.e(
                            Logger.LogTag.SWAP,
                            "Estimate loop failed from=${tokenToSend.tokenId} " +
                                "to=${tokenToReceive.tokenId} error=${e.javaClass.simpleName}"
                        )
                        if (isActive && _simulatedSwapFlow.value?.request?.key != state.key) {
                            _simulatedSwapFlow.value = null
                        }
                    }
                    failedAttempts++
                    delay(estimateRetryDelay(failedAttempts))
                }
            }
        } else {
            _simulatedSwapFlow.value = null
        }
    }

    private fun unsubscribe() {
        subscriptionScope?.cancel()
        subscriptionScope = null
    }

    /** Events **/

    private val _eventsFlow =
        MutableSharedFlow<Event>(replay = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    val eventsFlow = _eventsFlow.asSharedFlow()

    enum class Mode { SEND, RECEIVE }

    sealed class Event {
        data class ShowSelector(
            val assets: List<MApiSwapAsset>,
            val mode: Mode,
            val supportedAssetTokenIds: Set<String>? = null
        ) : Event()

        data class ShowConfirm(val request: SwapEstimateResponse, val addressToReceive: String?) :
            Event()

        data class ShowAddressToReceiveInput(val request: SwapEstimateResponse) : Event()

        data class ShowAddressToSend(
            val estimate: SwapEstimateResponse,
            val response: MApiSwapCexCreateTransactionResponse,
            val cex: MApiSwapHistoryItem.Cex
        ) : Event()

        data class SwapComplete(
            val success: Boolean,
            val activity: MApiTransaction? = null,
            val error: MBridgeError? = null,
            val isOnchain: Boolean = false
        ) : Event()

        data class MfaRequested(
            val requestHash: String,
            val swapId: String?,
            val estimate: SwapEstimateResponse
        ) : Event()

        /** The backend follows the route from here, and the banners of [operationId] show how it goes */
        data class SwapRouteStarted(val operationId: String) : Event()

        /** Nothing was sent; [message] says why, when the SDK did */
        data class SwapRouteFailed(val message: String?) : Event()

        data object ClearEstimateLayout : Event()
    }

    /** UI Status **/

    data class UiStatus(
        val tokenToSend: FieldState,
        val tokenToReceive: FieldState,
        val button: ButtonState
    )

    data class FieldState(val isError: Boolean = false, val isLoading: Boolean = false)

    enum class ButtonStatus {
        WaitAmount,
        WaitToken,
        WaitNetwork,

        Loading,
        Error,

        LessThanMinCex,
        MoreThanMaxCex,
        AuthorizeDiesel,
        PendingPreviousDiesel,

        NotEnoughNativeToken,
        NotEnoughToken,

        Ready;

        val isEnabled: Boolean
            get() = this == Ready || this == AuthorizeDiesel

        val isLoading: Boolean
            get() = this == Loading
    }

    data class ButtonState(val status: ButtonStatus, val title: String = "")

    val uiStatusFlow: Flow<UiStatus> =
        combine(uiInputStateFlow, simulatedSwapFlow, _unavailablePairFlow, this::getUiState)

    private val hintInputFlow = combine(uiInputStateFlow, simulatedSwapFlow) { state, est ->
        state to est?.takeIf { it.request.key == state.key }
    }

    internal val swapScreenHintFlow = getHintFlow()
    internal val tradeScreenHintFlow = getHintFlow(isTrade = true)

    private fun getHintFlow(isTrade: Boolean = false) = hintInputFlow.map { (state, estimate) ->
        val hint = SwapHint.resolve(state, estimate)
        val message = if (hint == null && estimate != null) {
            getQuoteHintText(estimate, isTrade)
        } else {
            null
        }
        val promo = estimate?.hint?.takeIf {
            !isTrade && hint == null && estimate.error == null &&
                (it.type == "oneToOneOffer" || it.type == "oneToOneUnavailable") &&
                it.title != null && it.description != null
        }
        Triple(hint, message, promo)
    }.distinctUntilChanged()

    private fun getQuoteHintText(estimate: SwapEstimateResponse, isTrade: Boolean): String? {
        val hint = estimate.hint ?: return null
        if (estimate.error != null) return null
        if (hint.type == "betterRate") {
            val amount = hint.additionalAmount?.toBigDecimalOrNull() ?: return null
            val value = amount.round(
                MathContext(2, RoundingMode.UP)
            ).stripTrailingZeros().toPlainString()
            val symbol = hint.symbol ?: return null
            return LocaleController.getStringWithKeyValues(
                "Better rate is available if you add %amount% %symbol% for network fee.",
                listOf("%amount%" to value, "%symbol%" to symbol)
            )
        }
        if (hint.type == "betterRateMinimum") {
            val minimum = hint.minimumAmount ?: return null
            val symbol = hint.symbol ?: return null
            return LocaleController.getStringWithKeyValues(
                "\$swap_better_rate_minimum",
                listOf("%value%" to "${minimum.withLocalizedNumbers} $symbol")
            )
        }
        if (isTrade || hint.type != "oneToOne") return null
        val token = estimate.request.tokenToSend
        val decimals = token.decimals
        val minimum = CoinUtils.fromDecimal(hint.minimumAmount, decimals) ?: return null
        val amount = minimum.toString(
            decimals = decimals,
            currency = token.symbol.orEmpty(),
            currencyDecimals = 2,
            showPositiveSign = false,
            rounding = RoundingMode.UP,
            localizedDigits = true,
            zeroCountSubscriptMinCount = null
        )
        return LocaleController.getStringWithKeyValues(
            "\$swap_one_to_one",
            listOf("%value%" to amount)
        )
    }

    private fun getUiState(
        assets: SwapUiInputState,
        est: SwapEstimateResponse?,
        unavailablePair: MApiSwapEstimateStartRequest?
    ): UiStatus {
        val buttonState = getButtonState(assets, est, unavailablePair)
        val isEstimateStale = est?.let { it.request.key != assets.key } ?: true

        return UiStatus(
            button = buttonState,
            tokenToSend = FieldState(
                isError = buttonState.status == ButtonStatus.NotEnoughToken ||
                    buttonState.status == ButtonStatus.LessThanMinCex ||
                    buttonState.status == ButtonStatus.MoreThanMaxCex,
                isLoading = assets.reverse && isEstimateStale
            ),
            tokenToReceive = FieldState(isLoading = !assets.reverse && isEstimateStale)
        )
    }

    private fun getButtonState(
        state: SwapUiInputState,
        est: SwapEstimateResponse?,
        unavailablePair: MApiSwapEstimateStartRequest?
    ): ButtonState {
        val tokenToSend = state.tokenToSend ?: return ButtonState(
            ButtonStatus.WaitToken,
            LocaleController.getString("Select Token")
        )

        val tokenToReceive = state.tokenToReceive ?: return ButtonState(
            ButtonStatus.WaitToken,
            LocaleController.getString("Select Token")
        )

        // A route also sends its later hops, so the wallet of each hop's chain counts
        val hops = est?.takeIf { it.request.key == state.key }?.swapRoute?.value?.hops.orEmpty()
        val sendChains = listOfNotNull(tokenToSend.mBlockchain?.name) +
            hops.map { it.from.substringBefore(':') }
        val byChain = AccountStore.activeAccount?.byChain
        if (sendChains.any { byChain?.get(it)?.isMultisig == true }) {
            return ButtonState(
                ButtonStatus.Error,
                LocaleController.getString("Multisig sending disabled")
            )
        }

        if (unavailablePair != null &&
            unavailablePair.from == tokenToSend.tokenId &&
            unavailablePair.to == tokenToReceive.tokenId
        ) {
            return ButtonState(
                ButtonStatus.Error,
                LocaleController.getString("Unsupported Pair")
            )
        }

        val inputAmount = state.amount ?: return ButtonState(
            ButtonStatus.WaitAmount,
            LocaleController.getString("Enter Amount")
        )

        if (inputAmount == BigInteger.ZERO) {
            return ButtonState(
                ButtonStatus.WaitAmount,
                LocaleController.getString("Enter Amount")
            )
        }

        val estimated = est ?: run {
            return if (WalletCore.isConnected()) {
                ButtonState(ButtonStatus.Loading)
            } else {
                ButtonState(
                    ButtonStatus.WaitNetwork,
                    LocaleController.getString("Waiting for Network")
                )
            }
        }
        if (estimated.request.key != state.key) {
            return ButtonState(ButtonStatus.Loading)
        }
        // The build sells what the quote sold, so a gasless Max waits for a quote of the amount on screen
        if (state.isFromAmountMax && estimated.request.amount != state.amount &&
            SwapHelpers.gaslessDieselReserve(estimated.request.tokenToSend, estimated) != null
        ) {
            return ButtonState(ButtonStatus.Loading)
        }

        val sendAmount = estimated.fromAmount ?: BigInteger.ZERO
        if (estimated.fromAmountMin != null && sendAmount < estimated.fromAmountMin) {
            return ButtonState(
                ButtonStatus.LessThanMinCex,
                LocaleController.getString("\$min_value").replace(
                    "%value%",
                    estimated.fromAmountMin.toString(
                        decimals = tokenToSend.decimals,
                        currency = tokenToSend.symbol ?: "",
                        currencyDecimals = estimated.fromAmountMin.balanceDecimalsCount(
                            tokenToSend
                        ),
                        showPositiveSign = false,
                        // So the shown minimum passes the limit
                        rounding = RoundingMode.UP
                    )
                )
            )
        }

        estimated.fromAmountMax?.let { maxAmount ->
            if (sendAmount > maxAmount) {
                return ButtonState(
                    ButtonStatus.MoreThanMaxCex,
                    LocaleController.getStringWithKeyValues(
                        "Max %amount%",
                        listOf(
                            "%amount%" to maxAmount.toString(
                                decimals = tokenToSend.decimals,
                                currency = tokenToSend.symbol ?: "",
                                currencyDecimals = maxAmount.balanceDecimalsCount(
                                    tokenToSend
                                ),
                                showPositiveSign = false,
                                rounding = RoundingMode.DOWN
                            )
                        )
                    )
                )
            }
        }

        if (sendAmount > calcSwapMaxBalance() && state.tokenToSendIsSupported) {
            return ButtonState(
                ButtonStatus.NotEnoughToken,
                LocaleController.getString("Insufficient Balance")
            )
        }

        estimated.error?.let {
            when (it) {
                MBridgeError.Type.AXIOS_ERROR -> return ButtonState(
                    ButtonStatus.WaitNetwork,
                    LocaleController.getString("Waiting for Network")
                )

                MBridgeError.Type.INSUFFICIENT_BALANCE -> {
                    val walletBalance =
                        est.request.wallet.balances[est.request.tokenToSend.tokenId]
                            ?: BigInteger.ZERO
                    val requestAmount = estimated.fromAmount ?: estimated.request.amount
                    return if (walletBalance >= requestAmount && state.tokenToSendIsSupported) {
                        ButtonState(
                            ButtonStatus.NotEnoughNativeToken,
                            state.nativeTokenToSend?.symbol?.let { symbol ->
                                LocaleController.getStringWithKeyValues(
                                    "Insufficient %symbol% Balance",
                                    listOf("%symbol%" to symbol)
                                )
                            } ?: LocaleController.getString("Insufficient Balance")
                        )
                    } else {
                        ButtonState(
                            ButtonStatus.NotEnoughToken,
                            LocaleController.getString("Insufficient Balance")
                        )
                    }
                }

                MBridgeError.Type.PAIR_NOT_FOUND -> return ButtonState(
                    ButtonStatus.Error,
                    LocaleController.getString("Unsupported Pair")
                )

                MBridgeError.Type.TOO_SMALL_AMOUNT,
                MBridgeError.Type.INSUFFICIENT_LIQUIDITY,
                MBridgeError.Type.SWAP_QUOTE_UNAVAILABLE,
                MBridgeError.Type.SWAP_ROUTERS_UNAVAILABLE,
                MBridgeError.Type.SLIPPAGE_ERROR -> return ButtonState(
                    ButtonStatus.Error,
                    it.toShortLocalized ?: ""
                )

                // An unexpected error says nothing about the swap, so a shortage of the typed amount is shown instead
                else -> return if (
                    !estimated.request.reverse &&
                    estimated.request.amount > calcSwapMaxBalance() &&
                    state.tokenToSendIsSupported
                ) {
                    ButtonState(
                        ButtonStatus.NotEnoughToken,
                        LocaleController.getString("Insufficient Balance")
                    )
                } else {
                    ButtonState(
                        ButtonStatus.Error,
                        LocaleController.getString("Unexpected Error")
                    )
                }
            }
        }

        val nativeFeeGate = resolveNativeFeeGate(
            fee = estimated.fee,
            nativeBalance = state.nativeTokenToSendBalance,
            isSourceChainSupported = state.tokenToSendIsSupported
        )
        if (nativeFeeGate == NativeFeeGate.Unknown) {
            return ButtonState(
                ButtonStatus.Error,
                LocaleController.getString("Unexpected Error")
            )
        }
        if (nativeFeeGate == NativeFeeGate.Insufficient) {
            if (estimated.explainedFee.isGasless) {
                if (shouldAuthorizeDiesel) {
                    return ButtonState(
                        ButtonStatus.AuthorizeDiesel,
                        LocaleController.getStringWithKeyValues(
                            "Authorize %token% fee",
                            listOf("%token%" to (tokenToSend.symbol ?: ""))
                        )
                    )
                }
                if (_simulatedSwapFlow.value?.dieselStatus == MDieselStatus.PENDING_PREVIOUS) {
                    return ButtonState(
                        ButtonStatus.PendingPreviousDiesel,
                        LocaleController.getString("Pending previous fee")
                    )
                }
                if (calcSwapMaxBalance(fallbackToMax = false) == BigInteger.ZERO) {
                    // Insufficient Balance in gasless mode
                    return ButtonState(
                        ButtonStatus.NotEnoughNativeToken,
                        LocaleController.getString("Insufficient Balance")
                    )
                }
            } else {
                return ButtonState(
                    ButtonStatus.NotEnoughNativeToken,
                    state.nativeTokenToSend?.symbol?.let {
                        LocaleController.getStringWithKeyValues(
                            "Insufficient %symbol% Balance",
                            listOf("%symbol%" to it)
                        )
                    } ?: LocaleController.getString("Insufficient Balance")
                )
            }
        }

        return ButtonState(
            ButtonStatus.Ready,
            LocaleController.getStringWithKeyValues(
                "Swap %from% to %to%",
                listOf(
                    "%from%" to (tokenToSend.symbol ?: ""),
                    "%to%" to (tokenToReceive.symbol ?: "")
                )
            )
        )
    }

    /** API **/

    private var lastLoggedEstimateError: String? = null

    private suspend fun finishCexEstimate(
        request: SwapEstimateRequest,
        cex: MApiSwapCexEstimateResponse,
        isMaxAmount: Boolean
    ): SwapEstimateResponse {
        if (cex.route != null && cex.route != "cex") {
            return SwapEstimateResponse(
                request = request,
                dex = null,
                cex = null,
                fee = null,
                realFee = null,
                error = MBridgeError.Type.UNKNOWN
            )
        }
        cex.error?.let {
            return SwapEstimateResponse(
                request = request,
                dex = null,
                cex = null,
                fee = null,
                realFee = null,
                error = it,
                hint = cex.hint,
                debugSummary = cex.debug?.summary
            )
        }

        val needEstFee = request.wallet.isSupportedChain(request.tokenToSend.mBlockchain)
        val transactionDraft = if (needEstFee) checkDepositFee(request) else null

        val fee = transactionDraft?.fullNativeFee
        var pricedCex = cex
        if (request.usesUnifiedQuote && request.isFromAmountMax &&
            request.tokenToSend.isBlockchainNative && fee != null
        ) {
            val balance = request.wallet.balances[request.tokenToSend.tokenId] ?: BigInteger.ZERO
            val spendable = balance - fee
            if (spendable > BigInteger.ZERO) {
                val amount = CoinUtils.toBigDecimal(spendable, request.tokenToSend.decimals)
                if (amount != cex.fromAmount) {
                    val adjustedRequest = request.estimateRequestCex.copy(
                        fromAmount = amount,
                        cexLabel = cex.cexLabel
                    )
                    pricedCex = WalletCore.call(
                        ApiMethod.Swap.SwapCexEstimate(request.wallet.accountId, adjustedRequest)
                    )
                    if (pricedCex.route != null && pricedCex.route != "cex") {
                        throw IllegalStateException(
                            "Expected CEX quote after reserving the network fee"
                        )
                    }
                }
            }
        }
        pricedCex.error?.let { error ->
            return SwapEstimateResponse(
                request = request,
                dex = null,
                cex = null,
                fee = fee,
                realFee = transactionDraft?.realNativeFee,
                error = error,
                hint = pricedCex.hint,
                debugSummary = pricedCex.debug?.summary
            )
        }
        return SwapEstimateResponse(
            request = request,
            dex = null,
            cex = pricedCex,
            fee = fee,
            realFee = transactionDraft?.realNativeFee,
            error = if (needEstFee && fee == null) MBridgeError.Type.UNKNOWN else null,
            hint = pricedCex.hint,
            debugSummary = pricedCex.debug?.summary,
            cexDepositDiesel = fee?.let { fetchCexDepositDiesel(request, it, isMaxAmount) }
        )
    }

    /** What a transfer of the sold token costs, as a deposit to an exchange does */
    private suspend fun checkDepositFee(
        request: SwapEstimateRequest
    ): MApiCheckTransactionDraftResult? {
        val estFeeAddress = request.tokenToSend.mBlockchain?.feeCheckAddress
            ?: throw NotImplementedError()
        val estAmount =
            if (request.tokenToSend.isBlockchainNative && request.amount > BigInteger.ZERO) {
                request.amount
            } else {
                BigInteger.ONE
            }
        return try {
            WalletCore.call(
                ApiMethod.Transfer.CheckTransactionDraft(
                    request.tokenToSendChain,
                    MApiCheckTransactionDraftOptions(
                        accountId = request.wallet.accountId,
                        toAddress = estFeeAddress,
                        amount = estAmount,
                        stateInit = null,
                        tokenAddress = if (!request.tokenToSend.isBlockchainNative) {
                            request.tokenToSend.tokenAddress
                        } else {
                            null
                        },
                        payload = null,
                        allowGasless = null
                    )
                )
            )
        } catch (apiError: JSWebViewBridge.ApiError) {
            val draft = apiError.parsedResult as? MApiCheckTransactionDraftResult
            draft?.takeIf { apiError.parsed.type == MBridgeError.Type.INSUFFICIENT_BALANCE }
        }
    }

    /** A relayer is asked to pay the deposit fee only for a wallet that cannot pay it in the native token */
    private suspend fun fetchCexDepositDiesel(
        request: SwapEstimateRequest,
        nativeFee: BigInteger,
        isMaxAmount: Boolean
    ): MApiGaslessCexDepositEstimate? {
        val nativeBalance = request.wallet.balances[request.nativeTokenToSend.tokenId]
            ?: return null
        if (nativeBalance >= nativeFee ||
            !SwapHelpers.canCexDepositBeGasless(request.tokenToSend)
        ) {
            return null
        }

        val amount = if (isMaxAmount) {
            // The relayer charges a share of the amount it moves, and the whole balance bounds what Max can deposit
            request.wallet.balances[request.tokenToSend.tokenId] ?: BigInteger.ZERO
        } else {
            request.amount
        }
        return try {
            WalletCore.call(
                ApiMethod.Swap.SwapCexEstimateGaslessDeposit(
                    request.tokenToSendChain,
                    MApiGaslessCexDepositOptions(
                        accountId = request.wallet.accountId,
                        amount = amount,
                        tokenAddress = request.tokenToSend.tokenAddress
                    )
                )
            )
        } catch (_: JSWebViewBridge.ApiError) {
            // A relayer that does not answer leaves the deposit on the native fee
            null
        }
    }

    /** Null while the backend limits the requests, which leaves the estimate on screen until a later one */
    private suspend fun callEstimate(
        request: SwapEstimateRequest,
        isMaxAmount: Boolean
    ): SwapEstimateResponse? {
        val canQuoteRoute = canQuoteRoute(request, isMaxAmount)
        // A pair already quoted as a route has no quote of its own, so a refetch, also of another amount, asks for the
        // route alone. Another pair is asked for as a pair first, and so is one the route no longer serves.
        val prevEst = request.prevEst
        val isQuotedAsRoute = canQuoteRoute && prevEst?.swapRoute != null &&
            prevEst.request.tokenToSend.tokenId == request.tokenToSend.tokenId &&
            prevEst.request.tokenToReceive.tokenId == request.tokenToReceive.tokenId
        // Why no route serves the pair, for a tester, shown with the pair's own refusal
        var routeDebugSummary: String? = null
        if (isQuotedAsRoute) {
            when (val route = estimateRoute(request)) {
                is RouteEstimate.Shown -> return route.response

                // Only the backend's refusal of the route lets the pair be quoted on its own. Without an answer about
                // the route, it stays on screen until a later estimate of it.
                RouteEstimate.RateLimited,
                RouteEstimate.Failed,
                is RouteEstimate.Unavailable -> return null

                is RouteEstimate.NoRoute -> routeDebugSummary = route.debugSummary
            }
        }
        val response = estimatePair(request, isMaxAmount)
        // A pair no provider quotes may still be quoted as a route through native coins
        if (response.error == MBridgeError.Type.PAIR_NOT_FOUND && canQuoteRoute &&
            !isQuotedAsRoute
        ) {
            when (val route = estimateRoute(request)) {
                is RouteEstimate.Shown -> return route.response

                is RouteEstimate.Unavailable -> return route.response

                RouteEstimate.RateLimited -> return null

                // No route either, or none known, so the pair's own refusal stays
                is RouteEstimate.NoRoute -> routeDebugSummary = route.debugSummary

                RouteEstimate.Failed -> {}
            }
        }
        if (response.error == null || routeDebugSummary == null) return response
        return response.copy(
            debugSummary = listOfNotNull(
                response.debugSummary,
                routeDebugSummary
            ).joinToString("\n\n")
        )
    }

    /**
     * A route is quoted by its input, between chains of the wallet, and not for the most of a native coin, which depends
     * on the first hop's fee
     */
    private fun canQuoteRoute(request: SwapEstimateRequest, isMaxAmount: Boolean): Boolean =
        !request.reverse && request.amount > BigInteger.ZERO &&
            !(isMaxAmount && request.tokenToSend.isBlockchainNative) &&
            request.tokenToSendIsSupported && request.tokenToReceiveIsSupported

    /**
     * What a route estimate answered: a quote or a refusal to show, that no route serves the pair, or no answer to go by,
     * as while the backend limits the requests
     */
    private sealed interface RouteEstimate {
        data class Shown(val response: SwapEstimateResponse) : RouteEstimate

        /**
         * A refusal that tells nothing of the route, as while the routers are unavailable: the form shows it for a pair
         * it has no route for yet, and keeps a route it shows
         */
        data class Unavailable(val response: SwapEstimateResponse) : RouteEstimate

        /**
         * The backend refused the pair, which no route through native coins serves; [debugSummary], for a tester, tells
         * why
         */
        data class NoRoute(val debugSummary: String?) : RouteEstimate

        data object RateLimited : RouteEstimate

        /** The call failed, or its answer doesn't read as a quote */
        data object Failed : RouteEstimate
    }

    /**
     * Quotes a pair no provider quotes as a route through native coins. The form then shows the whole route, with the
     * fee of its first hop.
     */
    private suspend fun estimateRoute(request: SwapEstimateRequest): RouteEstimate {
        val raw = try {
            WalletCore.call(
                ApiMethod.Swap.SwapRouteEstimate(
                    request.wallet.accountId,
                    request.estimateRequestRoute
                )
            )
        } catch (apiError: JSWebViewBridge.ApiError) {
            val errorBody = MApiSwapEstimateErrorResponse.fromRaw(apiError.raw)
            val error = errorBody?.error ?: return RouteEstimate.Failed
            if (error.contains(REQUESTS_LIMIT_ERROR)) return RouteEstimate.RateLimited
            val refusal = MApiSwapEstimateErrorResponse.refusalOf(error)
            if (refusal == MBridgeError.Type.PAIR_NOT_FOUND) {
                return RouteEstimate.NoRoute(errorBody.debug?.summary)
            }
            if (error != lastLoggedEstimateError) {
                lastLoggedEstimateError = error
                Logger.e(Logger.LogTag.SWAP, "Route estimate refused: $error")
            }
            val response = SwapEstimateResponse(
                request = request,
                dex = null,
                cex = null,
                fee = null,
                realFee = null,
                error = refusal,
                debugSummary = errorBody.debug?.summary
            )
            return if (refusal in ROUTE_REFUSALS) {
                RouteEstimate.Shown(response)
            } else {
                RouteEstimate.Unavailable(response)
            }
        }
        val quote = MApiSwapRouteQuote.parse(raw) ?: return RouteEstimate.Failed
        val firstHop = quote.value.hops.firstOrNull()?.estimate ?: return RouteEstimate.Failed
        val nativeDecimals = request.nativeTokenToSend.decimals
        // The wallet pays only the first hop's fee up front: a later hop pays from what the one before it delivered.
        // An exchange deposit is priced by the wallet's own transfer, as a direct exchange swap is, and a check that
        // could not price it leaves the fee unknown rather than the route's estimate
        val fee: BigInteger?
        val realFee: BigInteger?
        val draft = if (firstHop.isCex) checkDepositFee(request) else null
        if (firstHop.isCex) {
            fee = draft?.fullNativeFee
            realFee = draft?.realNativeFee
        } else {
            fee = CoinUtils.fromDecimal(firstHop.networkFee, nativeDecimals)
            realFee = CoinUtils.fromDecimal(firstHop.realNetworkFee, nativeDecimals)
        }
        return RouteEstimate.Shown(
            SwapEstimateResponse(
                request = request,
                dex = null,
                cex = null,
                fee = fee,
                realFee = realFee,
                // An unpriced first hop may cost more gas than the wallet has, which would show only once the route runs
                error = if (fee == null) MBridgeError.Type.UNKNOWN else null,
                debugSummary = quote.value.debug?.summary,
                // The confirmation shows the deposit's fee among the route's fees by chain
                swapRoute = draft?.chargedNativeFee?.let {
                    quote.withNetworkFee(
                        request.tokenToSendChain.name,
                        CoinUtils.toBigDecimal(it, nativeDecimals)
                    )
                } ?: quote
            )
        )
    }

    private suspend fun estimatePair(
        request: SwapEstimateRequest,
        isMaxAmount: Boolean
    ): SwapEstimateResponse {
        try {
            if (!request.usesUnifiedQuote) {
                val cex = WalletCore.call(
                    ApiMethod.Swap.SwapCexEstimate(
                        request.wallet.accountId,
                        request.estimateRequestCex
                    )
                )
                return finishCexEstimate(request, cex, isMaxAmount)
            } else {
                try {
                    val dex = WalletCore.call(
                        ApiMethod.Swap.SwapEstimate(
                            request.wallet.accountId,
                            request.estimateRequestDex
                        )
                    )
                    val fee = dex.networkFeeValue.toBigInteger(request.nativeTokenToSend.decimals)
                    val realFee = dex.realNetworkFeeValue?.toBigInteger(
                        request.nativeTokenToSend.decimals
                    )
                    return SwapEstimateResponse(
                        request = request,
                        dex = dex,
                        cex = null,
                        fee = fee,
                        realFee = realFee,
                        error = null,
                        hint = dex.hint,
                        debugSummary = dex.debug?.summary
                    )
                } catch (apiError: JSWebViewBridge.ApiError) {
                    val raw = apiError.raw
                    val route = raw?.let {
                        try {
                            JSONObject(it).optString("route")
                        } catch (_: Exception) {
                            ""
                        }
                    }
                    if (route == "cex") {
                        val body = raw
                        val cex = MApiSwapCexEstimateResponse.fromRaw(body)
                            ?: return SwapEstimateResponse(
                                request = request,
                                dex = null,
                                cex = null,
                                fee = null,
                                realFee = null,
                                error = MBridgeError.Type.UNKNOWN
                            )
                        return finishCexEstimate(request, cex, isMaxAmount)
                    }
                    throw apiError
                }
            }
        } catch (apiError: JSWebViewBridge.ApiError) {
            if (apiError.parsed.type == MBridgeError.Type.UNKNOWN &&
                apiError.message != lastLoggedEstimateError
            ) {
                lastLoggedEstimateError = apiError.message
                Logger.e(Logger.LogTag.SWAP, "Estimate failed: ${apiError.message}")
            }
            val errorBody = MApiSwapEstimateErrorResponse.fromRaw(apiError.raw)
            return SwapEstimateResponse(
                request = request,
                dex = null,
                cex = null,
                fee = null,
                realFee = null,
                error = errorBody?.error?.let(MApiSwapEstimateErrorResponse::refusalOf)
                    ?: apiError.parsed,
                hint = errorBody?.hint,
                debugSummary = errorBody?.debug?.summary
            )
        }
    }

    private var swappedEstimateConfig: SwapEstimateResponse? = null

    private var awaitingActivity = false
    private var receivedActivity: MApiTransaction? = null
    private var previousPendingActivities: List<String>? = null
    private suspend fun callSubmit(
        enclaveToken: String,
        estimate: SwapEstimateResponse,
        addressToReceive: String?
    ) {
        val accountId = estimate.request.wallet.accountId
        val tokenToSend = estimate.request.tokenToSend
        val tokenToReceive = estimate.request.tokenToReceive

        var isSwapSubmitCalled = false
        var buildReadKey = false
        try {
            if (!tokenToSend.isBlockchainNative && tokenToSend.tokenAddress.isNullOrBlank()) {
                failUnexpectedSubmission("missing token address")
                return
            }
            AuthStore.awaitSecretMigrations()
            val accountTonAddress = estimate.request.wallet.tonAddress ?: run {
                failUnexpectedSubmission("missing TON history address")
                return
            }

            awaitingActivity = false
            receivedActivity = null
            previousPendingActivities =
                ActivityStore.getLocalAndPendingActivities(accountId, null)?.map { it.id }
            estimate.dex?.let { dex ->
                val fromAddress = tokenToSend.mBlockchain?.name?.let {
                    estimate.request.wallet.addressByChain[it]
                } ?: run {
                    failUnexpectedSubmission("missing source-chain address")
                    return
                }
                val build = WalletCore.call(
                    ApiMethod.Swap.SwapBuildTransfer(
                        accountId,
                        enclaveToken,
                        MApiSwapBuildRequest.fromEstimate(
                            dex = dex,
                            from = tokenToSend.tokenId,
                            to = tokenToReceive.tokenId,
                            fromAddress = fromAddress,
                            historyAddress = accountTonAddress,
                            toAddress = estimate.request.wallet.addressByChain[
                                tokenToReceive.mBlockchain?.name
                            ],
                            slippage = estimate.request.slippage,
                            shouldTryDiesel = estimate.explainedFee.isGasless,
                            swapVersion = ConfigStore.swapVersion ?: DEFAULT_SWAP_VERSION,
                            swapMode = if (estimate.request.reverse) {
                                MApiSwapMode.EXACT_OUT
                            } else {
                                MApiSwapMode.EXACT_IN
                            }
                        )
                    )
                )
                val buildId = build.id
                val buildChain = build.chain
                buildReadKey = build.needsBatch == true
                if (build.error != null ||
                    buildId == null ||
                    buildChain == null ||
                    (
                        build.transfers == null &&
                            build.transaction == null &&
                            build.transactionRequest == null
                        )
                ) {
                    swappedEstimateConfig = null
                    _eventsFlow.tryEmit(
                        Event.SwapComplete(
                            success = false,
                            error =
                                MBridgeError.Type.entries.firstOrNull {
                                    it.errorName == build.error
                                }
                                    ?: MBridgeError.Type.UNKNOWN
                        )
                    )
                    return
                }

                swappedEstimateConfig = estimate
                isSwapSubmitCalled = true
                val submitResult = WalletCore.call(
                    ApiMethod.Swap.SwapSubmit(
                        buildChain,
                        accountId,
                        enclaveToken,
                        build.transfers,
                        MApiSwapHistoryItem(
                            id = buildId,
                            timestamp = System.currentTimeMillis(),
                            lt = null,
                            from = tokenToSend.tokenId,
                            fromAddress = fromAddress,
                            fromAmount = dex.fromAmount,
                            to = tokenToReceive.tokenId,
                            toAmount = dex.toAmount,
                            networkFee = dex.realNetworkFeeValue ?: dex.networkFeeValue,
                            swapFee = dex.swapFee,
                            status = MApiSwapHistoryItemStatus.PENDING,
                            transactionIds = MApiSwapTransactionIds(),
                            isCanceled = null,
                            cex = null
                        ),
                        estimate.explainedFee.isGasless,
                        build.transaction,
                        build.calls,
                        build.transactionRequest,
                        build.needsBatch ?: dex.needsBatch
                    )
                )
                submitResult.error?.let { error ->
                    swappedEstimateConfig = null
                    _eventsFlow.tryEmit(
                        Event.SwapComplete(
                            success = false,
                            error =
                                MBridgeError.fromErrorName(error)
                                    ?: MBridgeError.Type.UNEXPECTED_ERROR
                        )
                    )
                    return
                }
                submitResult.mfaRequestHash?.let { hash ->
                    _eventsFlow.tryEmit(
                        Event.MfaRequested(hash, submitResult.swapId, estimate)
                    )
                } ?: run {
                    if (receivedActivity != null) {
                        _eventsFlow.tryEmit(
                            Event.SwapComplete(
                                success = true,
                                activity = receivedActivity,
                                isOnchain = true
                            )
                        )
                    } else {
                        awaitingActivity = true
                    }
                }
            }

            estimate.cex?.let { cex ->
                cex.error?.let {
                    _eventsFlow.tryEmit(Event.SwapComplete(success = false, error = it))
                    return
                }
                val toUserAddress =
                    estimate.request.wallet.addressByChain[tokenToReceive.mBlockchain?.name]
                        ?: addressToReceive
                        ?: run {
                            failUnexpectedSubmission("missing destination address")
                            return
                        }
                val fromAmount = cex.fromAmount ?: run {
                    failUnexpectedSubmission("missing CEX source amount")
                    return
                }
                val swapFee = cex.swapFee ?: run {
                    failUnexpectedSubmission("missing CEX swap fee")
                    return
                }

                // networkFee is only for the sent TON
                val networkFee = if (tokenToSend.mBlockchain == MBlockchain.ton) {
                    (estimate.realFee ?: estimate.fee)
                        ?.toBigDecimal(estimate.request.nativeTokenToSend.decimals)
                        ?.toDouble() ?: 0.0
                } else {
                    0.0
                }
                val cexLabel = cex.cexLabel
                val isNearIntents = cexLabel == NEAR_INTENTS_CEX_LABEL
                val dieselFeeCap = estimate.cexDepositDieselFeeCap
                    ?.takeIf { estimate.request.tokenToSendIsSupported }
                // An order is created on the exchange for good, so whatever can refuse the deposit has to speak before
                // it. A refusal reaches the user as the bridge error a refused deposit would.
                if (dieselFeeCap != null) {
                    WalletCore.call(
                        ApiMethod.Swap.SwapCexCheckGaslessDeposit(
                            estimate.request.tokenToSendChain,
                            MApiGaslessCexDepositOptions(
                                accountId = accountId,
                                amount = estimate.fromAmount ?: BigInteger.ZERO,
                                tokenAddress = tokenToSend.tokenAddress
                            ),
                            dieselFeeCap
                        )
                    )
                }
                swappedEstimateConfig = estimate
                val result = WalletCore.call(
                    ApiMethod.Swap.SwapCexCreateTransaction(
                        accountId,
                        enclaveToken,
                        MApiSwapCexCreateTransactionRequest(
                            from = tokenToSend.tokenId,
                            fromAmount = fromAmount,
                            cexLabel = cexLabel,
                            to = tokenToReceive.tokenId,
                            toAmount = cex.toAmount,
                            toAddress = toUserAddress,
                            payoutExtraId = null,
                            swapFee = swapFee,
                            networkFee = networkFee
                        )
                    )
                )
                val createdCex = result.swap.cex ?: run {
                    failUnexpectedSubmission("missing CEX transaction details")
                    return
                }

                if (estimate.request.tokenToSendIsSupported) {
                    val depositMemo = createdCex.payinExtraId?.trim()?.takeIf { it.isNotEmpty() }
                    if (isNearIntents && depositMemo != null && !canAutoSubmitDepositMemo(
                            tokenToSend.mBlockchain
                        )
                    ) {
                        awaitingActivity = false
                        swappedEstimateConfig = null
                        _eventsFlow.tryEmit(
                            Event.SwapComplete(
                                success = false,
                                error = MBridgeError.Type.UNKNOWN
                            )
                        )
                        return
                    }
                    val payload = if (isNearIntents && depositMemo != null) {
                        ApiTransferPayload.Comment(depositMemo, shouldEncrypt = false)
                    } else {
                        null
                    }
                    val cexSubmit = WalletCore.call(
                        ApiMethod.Swap.SwapCexSubmit(
                            estimate.request.tokenToSendChain,
                            MApiSubmitTransferOptions(
                                accountId = accountId,
                                enclaveToken = enclaveToken,
                                toAddress = createdCex.payinAddress,
                                amount = estimate.fromAmount ?: BigInteger.ZERO,
                                fee = estimate.fee,
                                payload = payload,
                                tokenAddress = if (!tokenToSend.isBlockchainNative) {
                                    tokenToSend.tokenAddress
                                } else {
                                    null
                                },
                                noFeeCheck = false,
                                isGasless = false
                            ),
                            result.swap.id,
                            dieselFeeCap
                        )
                    )
                    cexSubmit.error?.let { error ->
                        swappedEstimateConfig = null
                        _eventsFlow.tryEmit(
                            Event.SwapComplete(
                                success = false,
                                error =
                                    MBridgeError.Type.entries.firstOrNull { it.errorName == error }
                                        ?: MBridgeError.Type.UNKNOWN
                            )
                        )
                        return
                    }
                    val mfaRequestHash = cexSubmit.mfaRequestHash
                    if (mfaRequestHash != null) {
                        _eventsFlow.tryEmit(
                            Event.MfaRequested(mfaRequestHash, result.swap.id, estimate)
                        )
                    } else if (receivedActivity != null) {
                        _eventsFlow.tryEmit(
                            Event.SwapComplete(
                                success = true,
                                activity = receivedActivity,
                                isOnchain = false
                            )
                        )
                    } else {
                        awaitingActivity = true
                    }
                } else {
                    _eventsFlow.tryEmit(
                        Event.ShowAddressToSend(
                            estimate = estimate,
                            response = result,
                            cex = createdCex
                        )
                    )
                }
            }
        } catch (e: CancellationException) {
            swappedEstimateConfig = null
            throw e
        } catch (e: JSWebViewBridge.ApiError) {
            swappedEstimateConfig = null
            _eventsFlow.tryEmit(Event.SwapComplete(success = false, error = e.parsed))
        } catch (e: Exception) {
            Logger.e(
                Logger.LogTag.SWAP,
                "Submit failed type=${if (estimate.cex != null) "cex" else "dex"} error=${e.javaClass.simpleName}"
            )
            swappedEstimateConfig = null
            _eventsFlow.tryEmit(Event.SwapComplete(success = false))
        } finally {
            // The reserved second read stays only when both the build and the submit read the key.
            if (estimate.reservesBatchKeyRead && !(buildReadKey && isSwapSubmitCalled)) {
                AuthStore.releaseAuthUsages(enclaveToken, 1)
            }
        }
    }

    /**
     * Starts the route the confirmation showed. The SDK keeps the authorization for the hops after the first, so it is
     * given back only when the start fails, which sends nothing.
     */
    private suspend fun startSwapRoute(
        enclaveToken: String,
        accountId: String,
        quote: MApiSwapRouteQuote
    ) {
        var isStartSent = false
        val operation = try {
            AuthStore.awaitSecretMigrations()
            isStartSent = true
            WalletCore.call(ApiMethod.Swap.SwapRouteStart(accountId, enclaveToken, quote))
        } catch (e: CancellationException) {
            // A start cancelled before it was sent read nothing. One sent goes on in the SDK whatever becomes of this
            // coroutine, and its route signs the later hops with these reads
            if (!isStartSent) AuthStore.releaseAuthUsages(enclaveToken, quote.secretReads)
            throw e
        } catch (e: Exception) {
            Logger.e(Logger.LogTag.SWAP, "Route start failed error=${e.javaClass.simpleName}")
            AuthStore.releaseAuthUsages(enclaveToken, quote.secretReads)
            val message = (e as? JSWebViewBridge.ApiError)?.let {
                it.thrownMessage
                    ?: it.parsed.toLocalized
            }
            _eventsFlow.tryEmit(Event.SwapRouteFailed(message))
            return
        }
        _eventsFlow.tryEmit(Event.SwapRouteStarted(operation.id))
    }

    private fun failUnexpectedSubmission(reason: String) {
        Logger.e(Logger.LogTag.SWAP, "Submit rejected: $reason")
        swappedEstimateConfig = null
        _eventsFlow.tryEmit(Event.SwapComplete(success = false, error = MBridgeError.Type.UNKNOWN))
    }

    fun onMfaConfirmed() {
        if (receivedActivity != null) {
            _eventsFlow.tryEmit(
                Event.SwapComplete(
                    success = true,
                    activity = receivedActivity,
                    isOnchain = swappedEstimateConfig?.dex != null
                )
            )
        } else {
            awaitingActivity = true
        }
    }

    private fun checkReceivedActivity(receivedActivity: MApiTransaction) {
        val isSwapDone = receivedActivity is MApiTransaction.Swap &&
            previousPendingActivities?.contains(receivedActivity.id) != true &&
            (
                receivedActivity.from == swappedEstimateConfig?.request?.tokenToSend?.tokenId ||
                    receivedActivity.from ==
                    swappedEstimateConfig?.request?.tokenToSend?.tokenAddress
                ) &&
            (
                receivedActivity.to == swappedEstimateConfig?.request?.tokenToReceive?.tokenId ||
                    receivedActivity.to ==
                    swappedEstimateConfig?.request?.tokenToReceive?.tokenAddress
                )
        if (!isSwapDone) return
        if (awaitingActivity) {
            awaitingActivity = false
            _eventsFlow.tryEmit(
                Event.SwapComplete(
                    success = true,
                    activity = receivedActivity,
                    isOnchain = swappedEstimateConfig?.dex != null
                )
            )
        } else {
            this.receivedActivity = receivedActivity
        }
        swappedEstimateConfig = null
    }

    private fun canAutoSubmitDepositMemo(chain: MBlockchain?): Boolean =
        chain == MBlockchain.ton || chain == MBlockchain.solana

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            is WalletEvent.AccountChanged -> {
                val wallet = createWalletState()
                val accountChanged = _walletStateFlow.value?.accountId != wallet?.accountId
                if (accountChanged) {
                    _simulatedSwapFlow.value = null
                    lastSimulationTime = 0L
                }
                _walletStateFlow.value = wallet
                if (accountChanged) {
                    if (_inputStateFlow.value.isFromAmountMax) {
                        tokenToSendSetMaxAmount()
                    } else {
                        _inputStateFlow.value = _inputStateFlow.value.copy(
                            tokenToSendMaxAmount = maxAvailableAmount(
                                _inputStateFlow.value.tokenToSend
                            )
                        )
                    }
                }
                resolveDefaultTokensIfNeeded()
            }

            WalletEvent.BalanceChanged -> {
                _walletStateFlow.value = createWalletState()
                resolveDefaultTokensIfNeeded()
            }

            WalletEvent.TokensChanged -> resolveDefaultTokensIfNeeded()

            WalletEvent.NetworkConnected,

            WalletEvent.NetworkDisconnected -> {
                val correctVal = _inputStateFlow.value
                _inputStateFlow.value = SwapInputState()
                _inputStateFlow.value = correctVal
            }

            is WalletEvent.NewLocalActivities -> {
                walletEvent.localActivities?.forEach {
                    checkReceivedActivity(it)
                }
            }

            WalletEvent.AppBackground -> {
                isAppInForegroundFlow.value = false
            }

            WalletEvent.AppForeground -> {
                isAppInForegroundFlow.value = true
            }

            is WalletEvent.ReceivedPendingActivities -> {
                walletEvent.pendingActivities?.forEach {
                    checkReceivedActivity(it)
                }
            }

            is WalletEvent.ReceivedNewActivities -> {
                walletEvent.newActivities?.filter { it.isPending() }?.forEach {
                    checkReceivedActivity(it)
                }
            }

            else -> {}
        }
    }

    // Init and clear.

    init {
        // Every applied estimate re-emits the input state; only a change to what the request asks
        // for restarts the loop, so a stable form keeps its refresh interval.
        collectFlow(
            combine(
                uiInputStateFlow.distinctUntilChangedBy {
                    listOf(
                        it.key,
                        it.isCex,
                        it.wallet.accountId,
                        it.wallet.addressByChain,
                        it.nativeTokenToSend?.let { token -> it.wallet.balances[token.tokenId] },
                        it.tokenToSendIsSupported,
                        it.tokenToReceiveIsSupported
                    )
                },
                isAppInForegroundFlow,
                ::Pair
            )
        ) { (state, isAppInForeground) ->
            subscribe(state, isAppInForeground)
        }

        TokenStore.swapAssetsFlow.filterNotNull().onEach {
            _walletStateFlow.value = createWalletState()
            refreshInputTokens()
            resolveDefaultTokensIfNeeded()
        }.launchIn(viewModelScope)

        WalletCore.registerObserver(this)
    }

    override fun onCleared() {
        unsubscribe()
        WalletCore.unregisterObserver(this)

        super.onCleared()
    }
}
