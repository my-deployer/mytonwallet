package io.mywallet.app_air.walletcore.stores

import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletbasecontext.utils.doubleAbsRepresentation
import io.mywallet.app_air.walletcontext.globalStorage.LegacyTokenReference
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.ALL_DEFAULT_TOKENS
import io.mywallet.app_air.walletcore.STAKE_TOKEN_ID
import io.mywallet.app_air.walletcore.STAKING_TOKEN_IDS
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.MTokenBalance
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import java.math.BigInteger
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONObject

/** The balances of an account once the complete set of a chain ([chainBalances]) replaces what it held of the chain */
internal fun replaceChainBalances(
    current: Map<String, BigInteger>?,
    chain: MBlockchain,
    chainBalances: Map<String, BigInteger>
): Map<String, BigInteger> = current.orEmpty().filterKeys {
    MBlockchain.valueOfOrNull(it.substringBefore(':')) != chain
} + chainBalances

object BalanceStore : IStore {

    // Observable Flow
    private val _balancesFlow = MutableStateFlow<Map<String, Map<String, BigInteger>>>(emptyMap())
    val balancesFlow = _balancesFlow.asStateFlow()
    // ///

    fun loadFromCache() {
        processorQueue.execute {
            val aliases by lazy(LazyThreadSafetyMode.NONE) { LegacyTokenReference.loadAliases() }
            for (accountId in WGlobalStorage.accountIds()) {
                val cached = WGlobalStorage.getBalancesDict(accountId) ?: continue
                val accountBalances = ConcurrentHashMap<String, BigInteger>()
                for (key in cached.keys()) {
                    val alias = if (':' in key) null else aliases.opt(key) as? String
                    val tokenId = alias?.takeIf { ':' in it } ?: key
                    // A refresh can leave a stale slug behind. The current balance wins even at zero.
                    if (tokenId != key && cached.has(tokenId)) continue
                    val amountValueString = cached.optString(key).substringAfter("bigint:")
                    accountBalances[tokenId] = if (amountValueString.isNotEmpty()) {
                        amountValueString.toBigInteger()
                    } else {
                        BigInteger.ZERO
                    }
                }
                balances[accountId] = accountBalances
                loadedAccountIds.add(accountId)
                _balancesFlow.value = _balancesFlow.value.toMutableMap().apply {
                    put(accountId, accountBalances.toMap())
                }
            }
            resetBalanceInBaseCurrency()
        }
    }

    fun removeBalances(accountId: String) {
        loadedAccountIds.remove(accountId)
        balances.remove(accountId)
        totalBalanceInBaseCurrency.remove(accountId)
        totalBalanceInBaseCurrencyPerChain.remove(accountId)
        totalBalance24hInBaseCurrency.remove(accountId)
    }

    override fun wipeData() {
        clearCache()
    }

    override fun clearCache() {
        _balancesFlow.value = emptyMap()
        loadedAccountIds.clear()
        balances.clear()
        totalBalanceInBaseCurrency.clear()
        totalBalanceInBaseCurrencyPerChain.clear()
        totalBalance24hInBaseCurrency.clear()
    }

    private val processorQueue = Executors.newSingleThreadExecutor()

    private val balances = ConcurrentHashMap<String, ConcurrentHashMap<String, BigInteger>>()
    private val loadedAccountIds: MutableSet<String> = ConcurrentHashMap.newKeySet()
    private val totalBalanceInBaseCurrency = ConcurrentHashMap<String, Double>()
    private val totalBalanceInBaseCurrencyPerChain =
        ConcurrentHashMap<String, Map<MBlockchain, Double>>()
    private val totalBalance24hInBaseCurrency = ConcurrentHashMap<String, Double>()

    fun getBalances(accountId: String?): ConcurrentHashMap<String, BigInteger>? {
        if (accountId == null) return null
        return balances[accountId]
    }

    /**
     * Whether the first load of the account's balances has ended: every chain has reported its native token, which it
     * does at zero as well, or the load ended without the chains whose address was never used, as they report nothing.
     */
    fun hasLoadedBalances(account: MAccount): Boolean {
        if (account.accountId in loadedAccountIds) return true
        val balances = getBalances(account.accountId) ?: return false
        return MBlockchain.supportedChains.all {
            it.name !in account.byChain || balances.containsKey(it.nativeTokenId)
        }
    }

    /** Called when the SDK stops updating the balances. A switch to another wallet stops it too, before any load ends. */
    fun onBalancesUpdateEnded(accountId: String) {
        val isSwitchingAway = WalletCore.nextAccountId?.let { it != accountId } == true
        if (AccountStore.activeAccountId != accountId || isSwitchingAway) return
        // Queued behind the balances that arrived before the signal
        processorQueue.execute { loadedAccountIds.add(accountId) }
    }

    fun hasTokenInBalances(accountId: String?, vararg tokenIds: String): Boolean {
        val balances = getBalances(accountId) ?: return false
        return tokenIds.any { balances.get(it) != null }
    }

    fun isAccountNew(accountId: String?): Boolean {
        val balances = getBalances(accountId) ?: return false
        val network = MBlockchainNetwork.ofAccountId(accountId ?: return false)
        val allDefaultTokens = ALL_DEFAULT_TOKENS[network] ?: emptyList()
        return balances.keys.all { allDefaultTokens.contains(it) } &&
            balances.none {
                if (it.value == BigInteger.ZERO) return@none false
                val token = TokenStore.getToken(it.key) ?: return@none false
                return@none token.priceUsd *
                    it.value.doubleAbsRepresentation(token.decimals) >= 0.01
            }
    }

    /** Replaces the balances of the account's tokens of [chain] with [accountBalances], or of all its tokens if null */
    fun setBalances(
        accountId: String,
        accountBalances: Map<String, BigInteger>,
        chain: MBlockchain?,
        onCompletion: (() -> Unit)? = null
    ) {
        processorQueue.execute {
            val existingBalances = balances[accountId]
            val newBalances = ConcurrentHashMap(
                if (chain == null) {
                    accountBalances
                } else {
                    replaceChainBalances(existingBalances, chain, accountBalances)
                }
            )
            _balancesFlow.value = _balancesFlow.value.toMutableMap().apply {
                put(accountId, newBalances.toMap())
            }
            balances[accountId] = newBalances
            calcWalletBalanceInBaseCurrency(accountId)?.let { result ->
                totalBalanceInBaseCurrency[accountId] = result.total
                totalBalanceInBaseCurrencyPerChain[accountId] = result.perChain
            }
            calcWalletBalance24hInBaseCurrency(accountId)?.let { balance ->
                totalBalance24hInBaseCurrency[accountId] = balance
            }
            if (newBalances != existingBalances) {
                val jsonObject = JSONObject()
                for (key in newBalances.keys) {
                    jsonObject.put(key, "bigint:${newBalances[key]}")
                }
                WGlobalStorage.setBalancesDict(accountId, jsonObject)
            }
            onCompletion?.invoke()
        }
    }

    fun resetBalanceInBaseCurrency() {
        val totals = HashMap<String, Double>()
        val totalsPerChain = HashMap<String, Map<MBlockchain, Double>>()
        val totals24h = HashMap<String, Double>()
        val canCalculate = TokenStore.tokens.isNotEmpty() &&
            balances.isNotEmpty() &&
            !TokenStore.currencyRates.isNullOrEmpty()
        if (canCalculate) {
            WGlobalStorage.accountIds().forEach {
                calcWalletBalanceInBaseCurrency(it)?.let { result ->
                    totals[it] = result.total
                    totalsPerChain[it] = result.perChain
                }
                calcWalletBalance24hInBaseCurrency(it)?.let { balance ->
                    totals24h[it] = balance
                }
            }
        }
        totalBalanceInBaseCurrency.keys.retainAll(totals.keys)
        totalBalanceInBaseCurrency.putAll(totals)
        totalBalanceInBaseCurrencyPerChain.keys.retainAll(totalsPerChain.keys)
        totalBalanceInBaseCurrencyPerChain.putAll(totalsPerChain)
        totalBalance24hInBaseCurrency.keys.retainAll(totals24h.keys)
        totalBalance24hInBaseCurrency.putAll(totals24h)
    }

    /**
     * The wallet's tokens, staking and open Futures positions; null until they are known, as after an order settles
     * until the positions it left are read.
     */
    fun totalBalanceInBaseCurrency(accountId: String): Double? {
        val wallet = totalBalanceInBaseCurrency.get(accountId)
            ?: calcWalletBalanceInBaseCurrency(accountId)?.total
            ?: return null
        val positionsUsd = PerpsStore.positionsEquityUsd(accountId) ?: return null
        return wallet + toBaseCurrency(positionsUsd)
    }

    private fun toBaseCurrency(usd: Double, baseCurrency: MBaseCurrency = WalletCore.baseCurrency) =
        usd * (TokenStore.currencyRates?.get(baseCurrency.currencyCode) ?: 0.0)

    fun totalBalanceInBaseCurrencyPerChain(accountId: String): Map<MBlockchain, Double>? =
        totalBalanceInBaseCurrencyPerChain.get(accountId)
            ?: calcWalletBalanceInBaseCurrency(accountId)?.perChain

    /** [totalBalanceInBaseCurrency] at the prices of a day ago. */
    fun totalBalance24hInBaseCurrency(accountId: String): Double? {
        val wallet = totalBalance24hInBaseCurrency.get(accountId)
            ?: calcWalletBalance24hInBaseCurrency(accountId)
            ?: return null
        val positionsUsd = PerpsStore.positionsEquity24hUsd(accountId) ?: return null
        return wallet + toBaseCurrency(positionsUsd)
    }

    data class TotalBalanceResult(
        val total: Double,
        val perChain: Map<MBlockchain, Double>,
        val totalUsd: Double
    )

    fun calcTotalBalanceInBaseCurrency(
        accountId: String,
        baseCurrency: MBaseCurrency = WalletCore.baseCurrency
    ): TotalBalanceResult? {
        val wallet = calcWalletBalanceInBaseCurrency(accountId, baseCurrency) ?: return null
        val positionsUsd = PerpsStore.positionsEquityUsd(accountId) ?: return null
        // Hyperliquid is not a chain of the wallet, so the positions stay out of the chain breakdown
        return wallet.copy(
            total = wallet.total + toBaseCurrency(positionsUsd, baseCurrency),
            totalUsd = wallet.totalUsd + positionsUsd
        )
    }

    // Stored per account; the positions, which change apart from the balances, are added on reading
    private fun calcWalletBalanceInBaseCurrency(
        accountId: String,
        baseCurrency: MBaseCurrency = WalletCore.baseCurrency
    ): TotalBalanceResult? {
        if (isAccountNew(accountId)) {
            return TotalBalanceResult(total = 0.0, perChain = emptyMap(), totalUsd = 0.0)
        }
        val currencyRate = TokenStore.currencyRates?.get(baseCurrency.currencyCode) ?: return null
        val accountBalances = balances[accountId] ?: return null

        val perChain = mutableMapOf<MBlockchain, Double>()

        val walletUsd = accountBalances
            .filter { !STAKING_TOKEN_IDS.contains(it.key) }
            .entries
            .sumOf { (tokenId, balance) ->
                val token =
                    TokenStore.getToken(
                        if (tokenId ==
                            STAKE_TOKEN_ID
                        ) {
                            TONCOIN_TOKEN_ID
                        } else {
                            tokenId
                        }
                    )
                        ?: return@sumOf 0.0
                val usd = MTokenBalance.fromParameters(token, balance)?.toUsdBaseCurrency
                    ?: return@sumOf 0.0
                val blockchain = MBlockchain.supportedChains.find { it.name == token.chain }
                if (blockchain != null) {
                    perChain[blockchain] = (perChain[blockchain] ?: 0.0) + usd
                }
                usd
            }

        val stakingUsd = StakingStore.getStakingState(accountId)?.totalBalanceInUSD() ?: 0.0
        if (stakingUsd != 0.0) {
            perChain[MBlockchain.ton] = (perChain[MBlockchain.ton] ?: 0.0) + stakingUsd
        }

        val totalUsd = walletUsd + stakingUsd
        return TotalBalanceResult(
            total = totalUsd * currencyRate,
            perChain = perChain.mapValues { it.value * currencyRate },
            totalUsd = totalUsd
        )
    }

    private fun calcWalletBalance24hInBaseCurrency(accountId: String): Double? {
        // As in the total, a new wallet's tokens count nothing
        if (isAccountNew(accountId)) return 0.0
        val accountBalances = balances[accountId]
        val walletTokens = accountBalances?.filter { !STAKING_TOKEN_IDS.contains(it.key) }
            ?.mapNotNull { (tokenId, balance) ->
                val token =
                    TokenStore.getToken(if (tokenId == STAKE_TOKEN_ID) "ton:native" else tokenId)
                if (token != null) MTokenBalance.fromParameters(token, balance) else null
            } ?: return null
        val stakingBalance =
            StakingStore.getStakingState(accountId)?.totalBalanceInBaseCurrency24h() ?: 0.0

        return (walletTokens.sumOf { it.toBaseCurrency24h ?: 0.0 } + stakingBalance)
    }
}
