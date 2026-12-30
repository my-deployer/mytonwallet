@file:Suppress("ktlint:standard:backing-property-naming")

package io.mywallet.app_air.uisend.send

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.mywallet.app_air.uicomponents.commonViews.TokenAmountInputView
import io.mywallet.app_air.uicomponents.extensions.collectFlow
import io.mywallet.app_air.uicomponents.extensions.throttle
import io.mywallet.app_air.uisend.send.helpers.TransferHelpers
import io.mywallet.app_air.uisend.send.helpers.buildDomainAddressWarning
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcontext.utils.CoinUtils
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.TON_CHAIN
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.helpers.TokenAmount
import io.mywallet.app_air.walletcore.helpers.TokenEquivalent
import io.mywallet.app_air.walletcore.isUtxoChain
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.models.MSavedAddress
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiSubmitTransferResult
import io.mywallet.app_air.walletcore.moshi.ApiTokenWithPrice
import io.mywallet.app_air.walletcore.moshi.ApiTransferPayload
import io.mywallet.app_air.walletcore.moshi.IApiToken
import io.mywallet.app_air.walletcore.moshi.MApiAnyDisplayError
import io.mywallet.app_air.walletcore.moshi.MApiCheckTransactionDraftOptions
import io.mywallet.app_air.walletcore.moshi.MApiCheckTransactionDraftResult
import io.mywallet.app_air.walletcore.moshi.MApiSubmitTransferOptions
import io.mywallet.app_air.walletcore.moshi.MDieselStatus
import io.mywallet.app_air.walletcore.moshi.MTransferDiesel
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.moshi.explainedFee.MExplainedTransferFee
import io.mywallet.app_air.walletcore.moshi.explainedFee.MFee
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.AddressStore
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.BigDecimal
import java.math.BigInteger
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

class SendViewModel :
    ViewModel(),
    WalletCore.EventObserver {

    /* Wallet */

    data class CurrentWalletState(val accountId: String, val balances: Map<String, BigInteger>)

    private val _walletStateFlow = combine(
        AccountStore.activeAccountIdFlow.filterNotNull(),
        BalanceStore.balancesFlow
    ) { accountId, balances ->
        CurrentWalletState(
            accountId = accountId,
            balances = balances[accountId] ?: emptyMap()
        )
    }.distinctUntilChanged()

    private val otherAccountsFlow: StateFlow<List<MAccount>> =
        AccountStore.activeAccountIdFlow
            .mapNotNull { accountId ->
                WalletCore.getAllAccounts().filter { account -> account.accountId != accountId }
            }
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    private val savedAddressesFlow: StateFlow<List<MSavedAddress>> =
        AccountStore.activeAccountIdFlow
            .mapNotNull {
                AddressStore.addressData?.savedAddresses
            }
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    /* Input Raw */

    private val _inputStateFlow = MutableStateFlow(InputStateRaw())
    val inputStateFlow = _inputStateFlow.asStateFlow()

    enum class AmountSource {
        TOKEN,
        BASE_CURRENCY
    }

    data class InputStateRaw(
        val tokenId: String = TONCOIN_TOKEN_ID,
        val tokenCodeHash: String? = null,
        val destination: String = "",
        val destinationAccountId: String? = null,
        val amount: String = "",
        val amountInBaseCurrency: String = "",
        val comment: String = "",
        val shouldEncrypt: Boolean = false,
        val fiatMode: Boolean = false,
        val amountSource: AmountSource = AmountSource.TOKEN,
        val isMax: Boolean = false,
        // A provider's order amount, which the recipient must get as it is: never raised to Max or cut by the fee
        val isAmountExact: Boolean = false,
        val binary: String? = null,
        val stateInit: String? = null
    ) {
        val displayedAmount: String
            get() = if (fiatMode) amountInBaseCurrency else amount

        internal val sourceInBaseCurrency: Boolean
            get() = amountSource == AmountSource.BASE_CURRENCY

        internal val sourceAmount: String
            get() = if (sourceInBaseCurrency) amountInBaseCurrency else amount

        internal val isAmountSourceDisplayed: Boolean
            get() = fiatMode == sourceInBaseCurrency

        // Only Max lets the SDK send the full balance with the fee taken out of it. That send carries what the wallet
        // holds when it executes, funds that arrive after signing among them, so a typed amount goes out as it reads.
        internal val isSentExactly: Boolean
            get() = !isMax

        val payload: ApiTransferPayload? = when {
            binary != null -> {
                ApiTransferPayload.Base64(binary)
            }

            comment.isNotEmpty() -> {
                ApiTransferPayload.Comment(
                    comment,
                    shouldEncrypt &&
                        TokenStore.getToken(tokenId)?.mBlockchain?.isEncryptedCommentSupported ==
                        true
                )
            }

            else -> {
                null
            }
        }

        internal fun resolveAmountEquivalent(
            tokenPrice: BigDecimal,
            token: IApiToken,
            baseCurrency: MBaseCurrency
        ): TokenEquivalent {
            val parsedTokenAmount = CoinUtils.fromDecimal(amount, token.decimals)
            val parsedBaseCurrencyAmount = CoinUtils.fromDecimal(
                amountInBaseCurrency,
                baseCurrency.decimalsCount
            )
            if (
                !isAmountSourceDisplayed &&
                parsedTokenAmount != null &&
                parsedBaseCurrencyAmount != null
            ) {
                return TokenEquivalent(
                    price = tokenPrice,
                    token = token,
                    tokenAmount = TokenAmount.valueOf(
                        token.decimals,
                        parsedTokenAmount
                    ),
                    currency = baseCurrency,
                    currencyAmount = TokenAmount.valueOf(
                        baseCurrency.decimalsCount,
                        parsedBaseCurrencyAmount
                    )
                )
            }
            return TokenEquivalent.from(
                inFiatMode = sourceInBaseCurrency,
                price = tokenPrice,
                token = token,
                amount = if (sourceInBaseCurrency) {
                    parsedBaseCurrencyAmount ?: BigInteger.ZERO
                } else {
                    parsedTokenAmount ?: BigInteger.ZERO
                },
                currency = baseCurrency
            )
        }

        internal fun updateOtherAmount(equivalent: TokenEquivalent?): InputStateRaw {
            val otherAmount = if (displayedAmount.isEmpty()) {
                ""
            } else {
                equivalent?.getRaw(!fiatMode) ?: ""
            }
            return if (fiatMode) {
                copy(amount = otherAmount)
            } else {
                copy(amountInBaseCurrency = otherAmount)
            }
        }
    }

    private fun resolveInputAmountEquivalent(input: InputStateRaw): TokenEquivalent? {
        val token = TokenStore.getToken(input.tokenId) ?: return null
        val tokenPrice = token.price?.takeIf { it.isFinite() }?.let {
            BigDecimal.valueOf(it).stripTrailingZeros()
        } ?: BigDecimal.ZERO
        return input.resolveAmountEquivalent(
            tokenPrice = tokenPrice,
            token = token,
            baseCurrency = WalletCore.baseCurrency
        )
    }

    fun onInputToken(tokenId: String) {
        val state = _inputStateFlow.value
        val previousChain = TokenStore.getToken(state.tokenId)?.mBlockchain?.name
        val nextChain = TokenStore.getToken(tokenId)?.mBlockchain?.name
        val enteredDestination = getEnteredDestination()
        // A domain's resolved address holds only on the chain it resolved on, and the wallet of
        // that address on the next chain would replace the domain the domain-like warning reads
        val destination = if (previousChain != nextChain &&
            enteredDestination != state.destination.trim() &&
            MBlockchain.isValidDNSOnAnyChain(enteredDestination)
        ) {
            enteredDestination
        } else {
            resolveDestinationForChainChange(
                destination = state.destination,
                destinationAccountId = state.destinationAccountId,
                previousChain = previousChain,
                nextChain = nextChain,
                accounts = WalletCore.getAllAccounts()
            )
        }
        var newState = state.copy(
            tokenId = tokenId,
            tokenCodeHash = TokenStore.getToken(tokenId)?.codeHash,
            destination = destination,
            amount = if (state.fiatMode) "" else state.amount,
            amountInBaseCurrency = if (state.fiatMode) state.amountInBaseCurrency else "",
            amountSource = if (state.fiatMode) {
                AmountSource.BASE_CURRENCY
            } else {
                AmountSource.TOKEN
            },
            isMax = false,
            isAmountExact = state.isAmountExact && tokenId == state.tokenId
        )
        newState = newState.updateOtherAmount(resolveInputAmountEquivalent(newState))
        _inputStateFlow.value = newState
    }

    fun onInputDestination(destination: String) {
        val enteredDestination = getEnteredDestination()
        val state = _inputStateFlow.value
        _inputStateFlow.value = state.copy(
            destination = destination,
            destinationAccountId = state.destinationAccountId.takeIf {
                state.destination == destination
            }
        )
        if (getEnteredDestination() != enteredDestination) {
            clearLookup()
            domainScamWarningConfirmedAccountId = null
        }
    }

    fun onDestinationAccountSelected(accountId: String, destination: String) {
        _inputStateFlow.value = _inputStateFlow.value.copy(
            destination = destination,
            destinationAccountId = accountId
        )
    }

    fun onInputAmount(amount: String, isExact: Boolean = false) {
        val state = _inputStateFlow.value
        if (amount == state.displayedAmount) return
        domainScamWarningConfirmedAccountId = null
        var newState = if (state.fiatMode) {
            state.copy(
                amount = "",
                amountInBaseCurrency = amount,
                amountSource = AmountSource.BASE_CURRENCY,
                isMax = false,
                isAmountExact = isExact
            )
        } else {
            state.copy(
                amount = amount,
                amountInBaseCurrency = "",
                amountSource = AmountSource.TOKEN,
                isMax = false,
                isAmountExact = isExact
            )
        }
        newState = newState.updateOtherAmount(resolveInputAmountEquivalent(newState))
        _inputStateFlow.value = newState
    }

    fun onInputComment(comment: String) {
        val state = _inputStateFlow.value
        if (comment == state.comment) return
        domainScamWarningConfirmedAccountId = null
        _inputStateFlow.value = state.copy(comment = comment)
    }

    fun setBinaryData(binary: String) {
        _inputStateFlow.value = _inputStateFlow.value.copy(binary = binary)
    }

    fun setStateInit(stateInit: String) {
        _inputStateFlow.value = _inputStateFlow.value.copy(stateInit = stateInit)
    }

    private fun onInputTokenAmount(equivalent: TokenEquivalent, isMax: Boolean) {
        _inputStateFlow.value = _inputStateFlow.value.copy(
            amount = equivalent.getRaw(false),
            amountInBaseCurrency = equivalent.getRaw(true),
            amountSource = AmountSource.TOKEN,
            isMax = isMax,
            isAmountExact = false
        )
    }

    fun onInputMaxButton() {
        val tokenId = _inputStateFlow.value.tokenId
        val accountId = AccountStore.activeAccountId ?: return
        val inputState = lastUiState?.inputState as? InputStateFull.Complete
        val equivalent = if (
            inputState?.token?.tokenId == tokenId && inputState.wallet.accountId == accountId
        ) {
            lastUiState?.draft?.takeIf {
                it.request.token.tokenId == tokenId && it.request.wallet.accountId == accountId
            }?.maxToSend ?: inputState.balanceEquivalent
        } else {
            val token = TokenStore.getToken(tokenId) ?: return
            val amount = BalanceStore.getBalances(accountId)?.get(tokenId) ?: BigInteger.ZERO
            val tokenPrice = token.price?.takeIf { it.isFinite() }?.let {
                BigDecimal.valueOf(it).stripTrailingZeros()
            } ?: BigDecimal.ZERO
            TokenEquivalent.fromToken(tokenPrice, token, amount, WalletCore.baseCurrency)
        }
        domainScamWarningConfirmedAccountId = null
        onInputTokenAmount(equivalent, true)
    }

    fun onInputToggleFiatMode() {
        val state = _inputStateFlow.value
        val updatedState = if (state.isAmountSourceDisplayed) {
            state.updateOtherAmount(resolveInputAmountEquivalent(state))
        } else {
            state
        }
        _inputStateFlow.value = updatedState.copy(fiatMode = !state.fiatMode)
    }

    fun onShouldEncrypt(shouldEncrypt: Boolean) {
        val state = _inputStateFlow.value
        if (shouldEncrypt == state.shouldEncrypt) return
        domainScamWarningConfirmedAccountId = null
        _inputStateFlow.value = state.copy(shouldEncrypt = shouldEncrypt)
    }

    /**
     * The sender whose Continue in the domain-like warning holds until the address, amount,
     * comment or encryption changes. Another sender's "Allow Suspicious Actions" may forbid it.
     */
    private var domainScamWarningConfirmedAccountId: String? = null

    fun didConfirmDomainScamWarning(accountId: String?) =
        accountId != null && accountId == domainScamWarningConfirmedAccountId

    fun confirmDomainScamWarning(accountId: String?) {
        domainScamWarningConfirmedAccountId = accountId
    }

    /* Input Full */

    private val inputFlow = combine(
        _walletStateFlow,
        _inputStateFlow,
        TokenStore.tokensFlow,
        InputStateFull::of
    ).distinctUntilChanged()

    data class AddressInfo(
        val chain: MBlockchain,
        val input: String,
        val resolvedAddress: String? = null,
        val addressName: String? = null,
        val accountId: String? = null,
        val isMemoRequired: Boolean? = null,
        val isScam: Boolean? = null,
        val error: MApiAnyDisplayError? = null,
        val domainAddressChain: String? = null
    )

    private val _addressInfoFlow = MutableStateFlow<AddressInfo?>(null)
    val addressInfoFlow = _addressInfoFlow.asStateFlow()
    private var addressInfoJob: Job? = null
    private var lookupDestination: String? = null
    private var lookupChain: MBlockchain? = null
    private var lookupNetwork: MBlockchainNetwork? = null

    private fun getFormChain() = TokenStore.getToken(getTokenId())?.mBlockchain ?: MBlockchain.ton

    private fun isLookupForCurrentForm() = lookupChain == getFormChain() &&
        lookupNetwork == AccountStore.activeAccount?.network

    /** The memo gate and the scam mark read the stored lookup without checking its input */
    private fun clearLookup() {
        addressInfoJob?.cancel()
        _addressInfoFlow.value = null
        lookupDestination = null
    }

    /**
     * The lookup of the entered destination, when [address] is the other address it resolved to
     * on the form's chain and network
     */
    fun getLookupResolvedTo(address: String): AddressInfo? {
        val info = _addressInfoFlow.value ?: return null
        return info.takeIf {
            it.input != address && it.resolvedAddress == address && isLookupForCurrentForm()
        }
    }

    /**
     * The warning for the review of [draft] when the recipient's domain has no address on the form's chain. The draft
     * knows it while it is made for the domain, and the lookup after the resolved address replaces the domain.
     */
    fun getDomainAddressWarning(draft: DraftResult.Result): String? {
        val chain = draft.request.chain
        if (draft.domainAddressChain != null) {
            return buildDomainAddressWarning(draft.addressName, chain, draft.domainAddressChain)
        }
        val lookup = getLookupResolvedTo(draft.request.input.destination)
        return buildDomainAddressWarning(lookup?.addressName, chain, lookup?.domainAddressChain)
    }

    fun onDestinationEntered(address: String) {
        val destination = address.trim()
        clearLookup()
        if (destination.isEmpty()) return
        lookupDestination = destination
        val chain = getFormChain()
        lookupChain = chain
        val network = AccountStore.activeAccount?.network
        lookupNetwork = network
        val destinationAccountId = _inputStateFlow.value.destinationAccountId
        addressInfoJob = viewModelScope.launch {
            val info = fetchAddressInfo(chain, network, destination, destinationAccountId)
            val currentState = _inputStateFlow.value
            if (currentState.destination.trim() != destination ||
                TokenStore.getToken(currentState.tokenId)?.mBlockchain != chain ||
                AccountStore.activeAccount?.network != network
            ) {
                return@launch
            }
            _inputStateFlow.value = currentState.copy(
                destinationAccountId = info?.accountId ?: currentState.destinationAccountId
            )
            _addressInfoFlow.value = info
        }
    }

    /**
     * The destination as the user entered it: a domain stays the domain after its resolved
     * address replaces it in the field
     */
    fun getEnteredDestination(): String {
        val destination = _inputStateFlow.value.destination.trim()
        val entered = lookupDestination ?: return destination
        val resolved = _addressInfoFlow.value?.takeIf { it.input == entered }?.resolvedAddress
        return if (destination == resolved) entered else destination
    }

    /**
     * The entered destination, when its lookup was made for another chain or network than the
     * form's: a domain's resolved address holds only on that chain and network, and a lookup that
     * ends after a switch is dropped
     */
    fun getDestinationToLookUpAgain(): String? {
        val entered = lookupDestination ?: return null
        if (isLookupForCurrentForm()) return null
        return entered.takeIf { it == getEnteredDestination() }
    }

    private suspend fun fetchAddressInfo(
        chain: MBlockchain,
        network: MBlockchainNetwork?,
        destination: String,
        destinationAccountId: String?
    ): AddressInfo? {
        if (destination.isEmpty()) return null
        val selectedDestinationAccount = WalletCore.getAllAccounts().firstOrNull { account ->
            account.accountId == destinationAccountId &&
                account.byChain[chain.name]?.address == destination
        }
        if (selectedDestinationAccount != null) {
            return AddressInfo(
                chain = chain,
                input = destination,
                resolvedAddress = destination,
                addressName = selectedDestinationAccount.name.trim().takeIf { it.isNotEmpty() },
                accountId = selectedDestinationAccount.accountId
            )
        }
        val savedName = savedAddressesFlow.value.firstOrNull { savedAddress ->
            savedAddress.address == destination && savedAddress.chain == chain.name
        }?.name?.trim()?.takeIf { it.isNotEmpty() }
        if (savedName != null) {
            return AddressInfo(
                chain = chain,
                input = destination,
                resolvedAddress = destination,
                addressName = savedName
            )
        }

        val otherAccount = findDestinationAccount(
            destination = destination,
            chain = chain.name,
            preferredAccountId = null,
            accounts = otherAccountsFlow.value
        )
        val otherAccountName = otherAccount?.name?.trim()?.takeIf { it.isNotEmpty() }
        if (otherAccountName != null) {
            return AddressInfo(
                chain = chain,
                input = destination,
                resolvedAddress = destination,
                addressName = otherAccountName,
                accountId = otherAccount.accountId
            )
        }

        val isValid =
            chain.isValidAddress(destination) || chain.isValidDNS(destination)
        if (!isValid || network == null) return null
        return try {
            val result = WalletCore.call(
                ApiMethod.WalletData.GetAddressInfo(
                    chain = chain,
                    network = network,
                    addressOrDomain = destination
                )
            )
            AddressInfo(
                chain = chain,
                input = destination,
                resolvedAddress = result.resolvedAddress,
                addressName = result.addressName,
                isMemoRequired = result.isMemoRequired,
                isScam = result.isScam,
                error = result.error,
                domainAddressChain = result.domainAddressChain
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Logger.e(
                Logger.LogTag.SEND,
                "Address lookup failed chain=${chain.name} error=${e.javaClass.simpleName}"
            )
            AddressInfo(chain, destination)
        }
    }

    sealed class InputStateFull {
        abstract val wallet: CurrentWalletState
        abstract val input: InputStateRaw
        abstract val chain: MBlockchain?

        /** What the engine says about a recipient holds for one address on one chain and network */
        fun hasSameRecipient(other: InputStateFull) =
            input.destination == other.input.destination &&
                chain == other.chain &&
                MBlockchainNetwork.ofAccountId(wallet.accountId) ==
                MBlockchainNetwork.ofAccountId(other.wallet.accountId)

        data class Complete(
            override val wallet: CurrentWalletState,
            override val input: InputStateRaw,
            val token: ApiTokenWithPrice,
            override val chain: MBlockchain,
            val tokenNative: ApiTokenWithPrice,
            val baseCurrency: MBaseCurrency
        ) : InputStateFull() {

            val tokenPrice: BigDecimal = token.price?.takeIf { it.isFinite() }?.let {
                BigDecimal.valueOf(it).stripTrailingZeros()
            } ?: BigDecimal.ZERO

            val balanceEquivalent = TokenEquivalent.fromToken(
                price = tokenPrice,
                token = token,
                amount = wallet.balances[token.tokenId] ?: BigInteger.ZERO,
                currency = baseCurrency
            )

            private val inputAmountParsed = CoinUtils.fromDecimal(
                input.sourceAmount,
                if (input.sourceInBaseCurrency) baseCurrency.decimalsCount else token.decimals
            )
            val amountEquivalent = input.resolveAmountEquivalent(
                tokenPrice = tokenPrice,
                token = token,
                baseCurrency = baseCurrency
            )

            val amount = amountEquivalent.tokenAmount
            val balance = balanceEquivalent.tokenAmount

            val inputSymbol = if (input.fiatMode) baseCurrency.sign else null
            val inputDecimal = if (input.fiatMode) baseCurrency.decimalsCount else token.decimals
            val inputError =
                (inputAmountParsed == null && input.sourceAmount.isNotEmpty()) ||
                    (amount.amountInteger > balance.amountInteger)

            val key =
                "${token.tokenId}_${input.destination}_${amount}_${balance}_" +
                    "${input.shouldEncrypt}_${input.comment}_${input.isSentExactly}"
        }

        data class Incomplete(
            override val wallet: CurrentWalletState,
            override val input: InputStateRaw,
            val token: ApiTokenWithPrice?,
            val baseCurrency: MBaseCurrency?
        ) : InputStateFull() {
            override val chain: MBlockchain? = token?.mBlockchain
        }

        companion object {
            fun of(
                walletState: CurrentWalletState,
                inputState: InputStateRaw,
                tokensState: TokenStore.Tokens?
            ): InputStateFull {
                val tokens = tokensState ?: return Incomplete(walletState, inputState, null, null)
                val token = tokens.tokens[inputState.tokenId] ?: return Incomplete(
                    walletState,
                    inputState,
                    null,
                    WalletCore.baseCurrency
                )
                val chain = token.mBlockchain ?: return Incomplete(
                    walletState,
                    inputState,
                    token,
                    WalletCore.baseCurrency
                )
                val tokenNative = tokens.tokens[chain.nativeTokenId] ?: return Incomplete(
                    walletState,
                    inputState,
                    token,
                    WalletCore.baseCurrency
                )
                val baseCurrency = WalletCore.baseCurrency

                return Complete(
                    wallet = walletState,
                    input = inputState,
                    token = token,
                    chain = chain,
                    tokenNative = tokenNative,
                    baseCurrency = baseCurrency
                )
            }
        }
    }

    /* Estimate */

    @OptIn(FlowPreview::class, ExperimentalCoroutinesApi::class)
    private val draftFlow = inputFlow
        .throttle(1000)
        .flatMapLatest { i ->
            flow {
                when (i) {
                    is InputStateFull.Complete -> emit(callEstimate(i))
                    is InputStateFull.Incomplete -> emit(null)
                }
            }
        }
        .onStart { emit(null) }
        .distinctUntilChanged()

    sealed class DraftResult {
        abstract val request: InputStateFull.Complete
        abstract val maxToSend: TokenEquivalent?
        abstract val dieselStatus: MDieselStatus?
        abstract val explainedFee: MExplainedTransferFee?
        abstract val showingFee: MFee?
        abstract val isMemoRequired: Boolean?
        abstract val isScam: Boolean?

        data class Error(
            override val request: InputStateFull.Complete,
            val error: JSWebViewBridge.ApiError?,
            val anyError: MApiAnyDisplayError?,
            override val maxToSend: TokenEquivalent?,
            override val dieselStatus: MDieselStatus?,
            override val explainedFee: MExplainedTransferFee?,
            override val showingFee: MFee?,
            override val isMemoRequired: Boolean?,
            override val isScam: Boolean?
        ) : DraftResult()

        data class Result(
            override val request: InputStateFull.Complete,
            val fee: BigInteger?,
            val addressName: String?,
            override val isScam: Boolean?,
            val resolvedAddress: String?,
            val isToAddressNew: Boolean?,
            val isBounceable: Boolean?,
            override val isMemoRequired: Boolean?,
            val diesel: MTransferDiesel?,
            val dieselAmount: BigInteger?,
            override val explainedFee: MExplainedTransferFee?,
            override val showingFee: MFee?,
            override val maxToSend: TokenEquivalent?,
            override val dieselStatus: MDieselStatus?,
            val domainAddressChain: String? = null
        ) : DraftResult()
    }

    private fun processEstimateResponse(
        req: InputStateFull.Complete,
        draft: MApiCheckTransactionDraftResult
    ): DraftResult {
        val isNativeToken = req.token.tokenId == req.tokenNative.tokenId
        val explainedFee = draft.explainedFee
        val prevMaxToSendEquivalent =
            if (req.input.tokenId == lastUiState?.draft?.request?.token?.tokenId &&
                req.wallet.accountId == lastUiState?.draft?.request?.wallet?.accountId
            ) {
                lastUiState?.draft?.maxToSend
            } else {
                null
            }
        val canTransferFullBalance = explainedFee?.canTransferFullBalance ?: false
        val maxToSend = TransferHelpers.getMaxTransferAmount(
            req.wallet.balances[req.token.tokenId],
            isNativeToken,
            explainedFee?.fullFee?.terms,
            canTransferFullBalance
        )
        val maxToSendEquivalent = if (maxToSend == null) {
            prevMaxToSendEquivalent
        } else {
            TokenEquivalent.fromToken(
                price = req.tokenPrice,
                token = req.token,
                amount = maxToSend,
                currency = req.baseCurrency
            )
        }
        // The amount is adjusted only for the input the draft was made for: the user may have
        // typed since the request, and the next draft adjusts that input
        if (_inputStateFlow.value == req.input) {
            if (req.input.isMax && req.amount.amountInteger != maxToSend &&
                maxToSendEquivalent != null
            ) {
                onInputTokenAmount(maxToSendEquivalent, true)
            } else if (!req.input.isAmountExact && !canTransferFullBalance) {
                // Where Max is the full balance, a typed amount that leaves too little for the fee stays as it is, and
                // the SDK refuses it as an insufficient fee until the user chooses Max (`isSentExactly`)
                val balance = req.wallet.balances[req.token.tokenId]
                val amount = req.amount.amountInteger
                val fullFee =
                    TransferHelpers.getFullTransferFee(explainedFee?.fullFee?.terms, isNativeToken)
                if (balance != null && fullFee != null && fullFee < balance && amount <= balance &&
                    amount + fullFee > balance
                ) {
                    onInputTokenAmount(
                        TokenEquivalent.fromToken(
                            price = req.tokenPrice,
                            token = req.token,
                            amount = balance - fullFee,
                            currency = req.baseCurrency
                        ),
                        false
                    )
                }
            }
        }

        if (draft.error != null) {
            return DraftResult.Error(
                request = req,
                error = null,
                anyError = draft.error,
                maxToSend = maxToSendEquivalent,
                dieselStatus = draft.diesel?.status,
                explainedFee = explainedFee,
                showingFee = showingFee(req, draft, explainedFee),
                isMemoRequired = draft.isMemoRequired,
                isScam = draft.isScam
            )
        }
        return DraftResult.Result(
            request = req,
            fee = draft.fee,
            addressName = draft.addressName,
            isScam = draft.isScam,
            resolvedAddress = draft.resolvedAddress,
            isToAddressNew = draft.isToAddressNew,
            isBounceable = draft.isBounceable,
            isMemoRequired = draft.isMemoRequired,
            diesel = draft.diesel,
            dieselStatus = draft.diesel?.status,
            dieselAmount = draft.diesel?.amount,
            explainedFee = explainedFee,
            showingFee = showingFee(req, draft, explainedFee),
            maxToSend = maxToSendEquivalent,
            domainAddressChain = draft.domainAddressChain
        )
    }

    private suspend fun callEstimate(req: InputStateFull.Complete): DraftResult {
        try {
            val draft = WalletCore.call(
                ApiMethod.Transfer.CheckTransactionDraft(
                    chain = req.chain,
                    options = MApiCheckTransactionDraftOptions(
                        accountId = req.wallet.accountId,
                        toAddress = req.input.destination,
                        amount = req.amountEquivalent.tokenAmount.amountInteger,
                        tokenAddress = if (!req.token.isBlockchainNative) {
                            req.token.tokenAddress
                        } else {
                            null
                        },
                        stateInit = req.input.stateInit,

                        allowGasless = true,

                        payload = req.input.payload,
                        isAmountExact = isDraftAmountExact(
                            input = req.input,
                            chain = req.chain.name,
                            isNativeToken = req.token.tokenId == req.tokenNative.tokenId,
                            amount = req.amount.amountInteger,
                            balance = req.wallet.balances[req.token.tokenId],
                            account = AccountStore.accountById(req.wallet.accountId)
                        )
                    )
                )
            )
            return processEstimateResponse(req, draft)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            var maxToSend: TokenEquivalent? = null
            var dieselStatus: MDieselStatus? = null
            var explainedFee: MExplainedTransferFee? = null
            var showingFee: MFee? = null
            var isMemoRequired: Boolean? = null
            var isScam: Boolean? = null
            (e as? JSWebViewBridge.ApiError)?.parsedResult?.let { parsedResult ->
                (parsedResult as? MApiCheckTransactionDraftResult)?.let { draft ->
                    draft.error?.toErrorDialogMessage?.let { errorMessage ->
                        val lastDraftError =
                            (
                                (lastUiState?.draft as? DraftResult.Error)?.error?.parsedResult
                                    as? MApiCheckTransactionDraftResult
                                )?.error
                        val wasAlertShown =
                            lastDraftError == draft.error
                        if (!wasAlertShown) {
                            _uiEventFlow.tryEmit(
                                UiEvent.ShowAlert(
                                    title = LocaleController.getString("Error"),
                                    message = errorMessage
                                )
                            )
                        }
                    }
                    val draft = processEstimateResponse(req, draft)
                    maxToSend = draft.maxToSend
                    dieselStatus = draft.dieselStatus
                    explainedFee = draft.explainedFee
                    showingFee = draft.showingFee
                    isMemoRequired = draft.isMemoRequired
                    isScam = draft.isScam
                }
            }
            return DraftResult.Error(
                request = req,
                error = e as? JSWebViewBridge.ApiError,
                anyError = null,
                maxToSend = maxToSend,
                dieselStatus = dieselStatus,
                explainedFee = explainedFee,
                showingFee = showingFee,
                isMemoRequired = isMemoRequired,
                isScam = isScam
            )
        }
    }

    sealed interface TransferPreparation {
        data class Ready(val chain: MBlockchain, val options: MApiSubmitTransferOptions) :
            TransferPreparation

        data object MissingResolvedAddress : TransferPreparation

        data object MissingTokenAddress : TransferPreparation
    }

    fun prepareTransfer(data: DraftResult.Result, enclaveToken: String): TransferPreparation =
        transferPreparation(data, enclaveToken)

    fun getTokenId(): String = _inputStateFlow.value.tokenId

    fun getShouldEncrypt(): Boolean =
        _inputStateFlow.value.shouldEncrypt && _inputStateFlow.value.binary == null

    suspend fun callSend(preparation: TransferPreparation.Ready): ApiSubmitTransferResult =
        WalletCore.call(
            ApiMethod.Transfer.SubmitTransfer(preparation.chain, preparation.options)
        )

    private fun showingFee(
        req: InputStateFull.Complete,
        draft: MApiCheckTransactionDraftResult,
        explainedFee: MExplainedTransferFee?
    ): MFee? {
        val shouldShowFull = TransferHelpers.shouldShowFullFee(
            tokenBalance = req.wallet.balances[req.token.tokenId],
            isNativeToken = req.token.tokenId == req.tokenNative.tokenId,
            nativeTokenBalance = req.wallet.balances[req.tokenNative.tokenId],
            transferAmount = req.amount.amountInteger,
            explainedFee = explainedFee,
            diesel = draft.diesel
        )
        return if (shouldShowFull) explainedFee?.fullFee else explainedFee?.realFee
    }

    /* Ui State */

    enum class ButtonStatus {
        WaitAmount,
        WaitAddress,
        WaitMemo,
        WaitNetwork,
        ErrorAlert,

        Loading,
        Error,
        NotEnoughNativeToken,
        NotEnoughToken,
        AuthorizeDiesel,
        PendingPreviousDiesel,
        Ready;

        val isEnabled: Boolean
            get() = this == Ready || this == AuthorizeDiesel

        val isLoading: Boolean
            get() = this == Loading

        val isError: Boolean
            get() = this == Error
    }

    data class ButtonState(val status: ButtonStatus, val title: String = "")

    data class AddressSearchState(val enabled: Boolean)

    data class UiState(
        internal val inputState: InputStateFull,
        internal val draft: DraftResult?,
        val uiAddressSearch: AddressSearchState,
        private val addressInfo: AddressInfo?
    ) {
        private val recipientDraft = draft?.takeIf { it.request.hasSameRecipient(inputState) }

        // The lookup names a saved address or an own wallet without asking the engine, and an address left without Enter
        // has no lookup. The draft checks every recipient, so either answer counts.
        val isMemoRequired = addressInfo?.isMemoRequired == true ||
            recipientDraft?.isMemoRequired == true
        val isScamRecipient = addressInfo?.isScam == true || recipientDraft?.isScam == true

        val uiInput: TokenAmountInputView.State = buildUiInputState(inputState, draft)
        val uiButton: ButtonState = buildUiButtonState(inputState, draft, isMemoRequired)
    }

    val uiStateFlow = combine(
        inputFlow,
        draftFlow,
        otherAccountsFlow,
        savedAddressesFlow,
        addressInfoFlow
    ) { input, draft, otherAccounts, savedAddresses, addressInfo ->
        UiState(
            input,
            draft,
            AddressSearchState(otherAccounts.isNotEmpty() || savedAddresses.isNotEmpty()),
            addressInfo
        )
    }

    /* * */

    private var lastUiState: UiState? = null

    fun shouldAuthorizeDiesel(): Boolean =
        lastUiState?.uiButton?.status == ButtonStatus.AuthorizeDiesel

    init {
        WalletCore.registerObserver(this)
        collectFlow(uiStateFlow) {
            lastUiState = it
            // An exchange cannot read an encrypted memo
            if (it.isMemoRequired && _inputStateFlow.value.shouldEncrypt) onShouldEncrypt(false)
        }
    }

    override fun onCleared() {
        WalletCore.unregisterObserver(this)
        super.onCleared()
    }

    fun getConfirmationPageConfig(): DraftResult.Result? = lastUiState?.draft as? DraftResult.Result

    /**
     * The draft review opens with, while [uiState] is ready to send and its draft was made for
     * [accountId] and the inputs as they are now. A lookup that ends while a dialog is open can
     * change the address after Continue, and the last draft would skip the memo gate.
     */
    fun getReadyConfirmationPageConfig(uiState: UiState?, accountId: String): DraftResult.Result? {
        if (uiState == null) return null
        val input = _inputStateFlow.value
        val draft = uiState.draft as? DraftResult.Result ?: return null
        val isCurrent = uiState.uiButton.status == ButtonStatus.Ready &&
            uiState.inputState.input == input &&
            uiState.inputState.wallet.accountId == accountId &&
            draft.request.wallet.accountId == accountId &&
            AccountStore.activeAccountId == accountId
        if (!isCurrent) return null
        // The memo gate of the last state may not have seen a lookup that just ended
        val isMemoRequired = _addressInfoFlow.value?.isMemoRequired == true ||
            draft.isMemoRequired == true
        if (isMemoRequired && input.binary == null &&
            (input.comment.isBlank() || input.shouldEncrypt)
        ) {
            return null
        }
        return draft
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            WalletEvent.NetworkConnected,
            WalletEvent.NetworkDisconnected -> {
                val correctVal = _inputStateFlow.value
                _inputStateFlow.value = InputStateRaw()
                _inputStateFlow.value = correctVal
            }

            else -> {}
        }
    }

    companion object {
        internal fun transferPreparation(
            data: DraftResult.Result,
            enclaveToken: String
        ): TransferPreparation {
            val request = data.request
            val diesel = data.diesel
            val resolvedAddress = data.resolvedAddress
                ?: return TransferPreparation.MissingResolvedAddress
            if (!request.token.isBlockchainNative && request.token.tokenAddress.isNullOrBlank()) {
                return TransferPreparation.MissingTokenAddress
            }
            val fee = data.explainedFee?.fullFee?.nativeSum ?: data.fee
            val amount = request.amount.amountInteger
            // The SDK prices a UTXO send of the whole balance again at submission, which can change what the recipient
            // gets after the user confirmed. The balance less the quoted fee goes out as its confirmed sweep instead,
            // which spends every output and pays exactly the fee shown.
            val utxoFullBalanceFee = fee?.takeIf {
                it > BigInteger.ZERO && it < amount &&
                    amount == request.balance.amountInteger &&
                    data.explainedFee?.canTransferFullBalance == true &&
                    !request.input.isSentExactly &&
                    isUtxoChain(request.chain)
            }
            // The SDK takes a TON Max's fee from the amount only while the balance it reads at submission still equals
            // the amount. Once funds arrive or leave after review, the fee comes on top, and only its fee check refuses
            // a transfer the balance no longer covers before it is broadcast.
            val isTonMax = request.chain.name == TON_CHAIN && request.token.isBlockchainNative &&
                !request.input.isSentExactly
            return TransferPreparation.Ready(
                chain = request.chain,
                options = MApiSubmitTransferOptions(
                    accountId = request.wallet.accountId,
                    toAddress = resolvedAddress,
                    comment = request.input.binary ?: request.input.comment,
                    payload = request.input.payload,
                    stateInit = request.input.stateInit,
                    tokenAddress = if (!request.token.isBlockchainNative) {
                        request.token.tokenAddress
                    } else {
                        null
                    },
                    enclaveToken = enclaveToken,
                    amount = if (utxoFullBalanceFee !=
                        null
                    ) {
                        amount - utxoFullBalanceFee
                    } else {
                        amount
                    },
                    isAmountExact = request.input.isSentExactly,
                    fee = fee,
                    noFeeCheck = !isTonMax,
                    realFee = data.explainedFee?.realFee?.nativeSum,
                    isGasless = data.explainedFee?.isGasless,
                    dieselAmount = data.dieselAmount,
                    isGaslessWithStars = diesel?.status == MDieselStatus.STARS_FEE,
                    gaslessTransaction = diesel?.transaction
                )
            )
        }

        // A draft's amount is as exact as its submission's, except a typed whole balance of a two-factor TON wallet
        // with no payload or state init. Such a wallet never sends the full balance, and the SDK prices its refill
        // for that draft only when the amount is not exact; with the fee the amount is lowered to the balance less
        // the fee, as Max is. A provider's order stays exact, and the submission still sends the amount as it reads
        // (`isSentExactly`).
        internal fun isDraftAmountExact(
            input: InputStateRaw,
            chain: String,
            isNativeToken: Boolean,
            amount: BigInteger,
            balance: BigInteger?,
            account: MAccount?
        ): Boolean {
            if (!input.isSentExactly || input.isAmountExact) return input.isSentExactly
            val isPlainTwoFactorTonBalance = chain == TON_CHAIN && isNativeToken &&
                input.payload == null && input.stateInit == null && amount == balance &&
                account?.byChain?.get(TON_CHAIN)?.mfa != null
            return !isPlainTwoFactorTonBalance
        }

        internal fun resolveDestinationForChainChange(
            destination: String,
            destinationAccountId: String? = null,
            previousChain: String?,
            nextChain: String?,
            accounts: List<MAccount>
        ): String {
            if (destination.isEmpty() || previousChain == null || nextChain == null ||
                previousChain == nextChain
            ) {
                return destination
            }
            val selectedAccount = findDestinationAccount(
                destination = destination,
                chain = previousChain,
                preferredAccountId = destinationAccountId,
                accounts = accounts
            )
            return selectedAccount?.byChain?.get(nextChain)?.address ?: destination
        }

        internal fun findDestinationAccount(
            destination: String,
            chain: String,
            preferredAccountId: String?,
            accounts: List<MAccount>
        ): MAccount? = if (preferredAccountId != null) {
            accounts.firstOrNull { account ->
                account.accountId == preferredAccountId &&
                    account.byChain[chain]?.address == destination
            }
        } else {
            accounts.firstOrNull { account ->
                account.byChain[chain]?.address == destination
            }
        }

        val INVALID_ADDRESS_ERRORS = setOf(
            MApiAnyDisplayError.DOMAIN_NOT_RESOLVED,
            MApiAnyDisplayError.INVALID_ADDRESS,
            MApiAnyDisplayError.INVALID_TO_ADDRESS,
            MApiAnyDisplayError.INVALID_ADDRESS_FORMAT
        )

        private fun buildUiInputState(
            input: InputStateFull,
            estimated: DraftResult?
        ): TokenAmountInputView.State {
            val state: InputStateFull.Complete = when (input) {
                is InputStateFull.Complete -> input

                is InputStateFull.Incomplete -> return TokenAmountInputView.State(
                    title = LocaleController.getString("Amount"),
                    subtitle = null,
                    token = input.token,
                    fiatMode = input.input.fiatMode,
                    inputDecimal = 0,
                    inputSymbol = null,
                    inputError = false,
                    balance = null,
                    equivalent = null
                )
            }

            val tokenIdChanged = estimated?.request?.token?.tokenId != input.token.tokenId
            val canShowFee = !tokenIdChanged &&
                state.input.destination.isNotEmpty() &&
                state.amount.amountInteger != BigInteger.ZERO &&
                state.amount.amountInteger <= state.balance.amountInteger
            val feeFmt = if (!canShowFee) {
                null
            } else {
                estimated.showingFee?.toString(
                    state.token,
                    appendNonNative = true
                )
            }
            val feeError = canShowFee && TransferHelpers.hasInsufficientFeeError(
                tokenBalance = state.balance.amountInteger,
                nativeTokenBalance = state.wallet.balances[state.tokenNative.tokenId]
                    ?: BigInteger.ZERO,
                transferAmount = state.amount.amountInteger,
                fullFee = estimated.explainedFee?.fullFee?.terms,
                canTransferFullBalance = estimated.explainedFee?.canTransferFullBalance == true &&
                    !state.input.isSentExactly,
                dieselStatus = estimated.dieselStatus
            )
            val maxToSend = if (tokenIdChanged) {
                state.balanceEquivalent
            } else {
                estimated.maxToSend ?: state.balanceEquivalent
            }
            val displayedMaxToSend = if (state.input.fiatMode) {
                TokenEquivalent.fromToken(
                    price = state.tokenPrice,
                    token = state.token,
                    amount = maxToSend.tokenAmount.amountInteger,
                    currency = state.baseCurrency
                )
            } else {
                maxToSend
            }
            return TokenAmountInputView.State(
                title = LocaleController.getString("Amount"),
                subtitle = if (feeFmt != null) {
                    LocaleController.getString("\$fee_value_with_colon")
                        .replace("%fee%", feeFmt)
                } else {
                    null
                },
                token = state.token,
                fiatMode = state.input.fiatMode,
                inputDecimal = state.inputDecimal,
                inputSymbol = state.inputSymbol,
                inputError = state.inputError,
                balance = displayedMaxToSend.getFmt(state.input.fiatMode),
                equivalent = state.amountEquivalent.getFmt(!state.input.fiatMode),
                feeError = feeError
            )
        }

        private fun buildUiButtonState(
            input: InputStateFull,
            estimated: DraftResult?,
            isMemoRequired: Boolean
        ): ButtonState {
            val chain = TokenStore.getToken(input.input.tokenId)?.mBlockchain
            if (chain != null &&
                AccountStore.activeAccount?.byChain?.get(chain.name)?.isMultisig == true
            ) {
                return ButtonState(
                    ButtonStatus.Error,
                    LocaleController.getString("Multisig sending disabled")
                )
            }
            val destination = input.input.destination
            if (destination.isEmpty()) {
                return ButtonState(
                    ButtonStatus.WaitAddress,
                    LocaleController.getString("Enter Address")
                )
            }
            val isValidAddress =
                destination != AccountStore.activeAccount?.tronAddress &&
                    (
                        chain?.isValidAddress(destination) != false ||
                            chain?.isValidDNS(destination) == true
                        )
            if (!isValidAddress) {
                return ButtonState(
                    ButtonStatus.Error,
                    LocaleController.getString("Invalid address")
                )
            }
            if (input.input.sourceAmount.isEmpty()) {
                return ButtonState(
                    ButtonStatus.WaitAmount,
                    LocaleController.getString("Enter Amount")
                )
            }

            val state =
                input as? InputStateFull.Complete ?: return ButtonState(ButtonStatus.Loading)
            if (state.amount.amountInteger == BigInteger.ZERO) {
                return ButtonState(
                    ButtonStatus.WaitAmount,
                    LocaleController.getString("Enter Amount")
                )
            }

            if (state.amount.amountInteger > state.balance.amountInteger ||
                state.balance.amountInteger == BigInteger.ZERO
            ) {
                return ButtonState(
                    ButtonStatus.NotEnoughToken,
                    LocaleController.getString("Insufficient Balance")
                )
            }

            val draft = estimated ?: return ButtonState(ButtonStatus.Loading)

            if (state.key != draft.request.key) {
                return ButtonState(ButtonStatus.Loading)
            }

            if (draft is DraftResult.Error) {
                if (draft.error?.parsed == MBridgeError.Type.INSUFFICIENT_BALANCE ||
                    draft.anyError == MApiAnyDisplayError.INSUFFICIENT_BALANCE
                ) {
                    if (draft.dieselStatus == MDieselStatus.NOT_AUTHORIZED) {
                        return ButtonState(
                            ButtonStatus.AuthorizeDiesel,
                            LocaleController.getStringWithKeyValues(
                                "Authorize %token% fee",
                                listOf("%token%" to (draft.request.token.symbol ?: ""))
                            )
                        )
                    }
                    if (draft.dieselStatus == MDieselStatus.PENDING_PREVIOUS) {
                        return pendingPreviousDieselButtonState()
                    }
                    return ButtonState(
                        ButtonStatus.NotEnoughNativeToken,
                        LocaleController.getString("Insufficient Fee")
                    )
                }
                val error = draft.anyError
                    ?: (draft.error?.parsedResult as? MApiCheckTransactionDraftResult)?.error
                return if (INVALID_ADDRESS_ERRORS.contains(error)) {
                    ButtonState(
                        ButtonStatus.Error,
                        LocaleController.getString("Invalid address")
                    )
                } else if (error?.toErrorDialogMessage != null) {
                    ButtonState(
                        ButtonStatus.ErrorAlert,
                        LocaleController.getString("Continue")
                    )
                } else {
                    ButtonState(
                        ButtonStatus.WaitNetwork,
                        LocaleController.getString("Waiting for Network")
                    )
                }
            }

            if (draft is DraftResult.Result) {
                if (isMemoRequired &&
                    state.input.binary == null &&
                    state.input.comment.isBlank()
                ) {
                    return ButtonState(
                        ButtonStatus.WaitMemo,
                        LocaleController.getString("Continue")
                    )
                }
                if (draft.explainedFee?.isGasless == true) {
                    if (draft.dieselStatus == MDieselStatus.NOT_AUTHORIZED) {
                        return ButtonState(
                            ButtonStatus.AuthorizeDiesel,
                            LocaleController.getStringWithKeyValues(
                                "Authorize %token% fee",
                                listOf("%token%" to (draft.request.token.symbol ?: ""))
                            )
                        )
                    }
                }
                if (draft.dieselStatus == MDieselStatus.PENDING_PREVIOUS) {
                    return pendingPreviousDieselButtonState()
                }
            }

            return ButtonState(
                ButtonStatus.Ready,
                LocaleController.getString("Continue")
            )
        }

        private fun pendingPreviousDieselButtonState() = ButtonState(
            ButtonStatus.PendingPreviousDiesel,
            LocaleController.getString("Pending previous fee")
        )
    }

    /* UI Events */
    private val _uiEventFlow: MutableSharedFlow<UiEvent> =
        MutableSharedFlow(extraBufferCapacity = 1)
    val uiEventFlow = _uiEventFlow.asSharedFlow()

    sealed class UiEvent {
        data class ShowAlert(val title: String, val message: String) : UiEvent()
    }
}
