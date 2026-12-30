package io.mywallet.app_air.uiswap.screens.swap

import android.content.ContextWrapper
import androidx.lifecycle.ViewModelStore
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.localization.WLanguage
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcontext.globalStorage.IGlobalStorageProvider
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.TON_USDT_TOKEN_ID
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.MApiSwapAsset
import io.mywallet.app_air.walletcore.moshi.MApiSwapDefaults
import io.mywallet.app_air.walletcore.moshi.MApiSwapEstimateResponse
import io.mywallet.app_air.walletcore.moshi.MApiSwapEstimateStartResponse
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.lang.reflect.Proxy
import java.math.BigDecimal
import java.math.BigInteger
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SwapViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val models = ViewModelStore()
    private val askedPairs = mutableListOf<Pair<String, String>>()
    private val openings = mutableListOf<String>()

    /** What the backend refuses an estimate with, or null for a quote */
    private var refusal: String? = null

    private var openingAnswer = CompletableDeferred(MApiSwapEstimateStartResponse())

    private var suggestPair: suspend () -> MApiSwapDefaults = { MApiSwapDefaults(TON, USDT) }

    private val account = account(ACCOUNT_ID)

    private fun account(accountId: String) = MAccount(
        accountId = accountId,
        byChain = mapOf(
            MBlockchain.ton.name to MAccount.AccountChain(TON_ADDRESS),
            MBlockchain.tron.name to MAccount.AccountChain(TRON_ADDRESS)
        ),
        name = "Test",
        accountType = MAccount.AccountType.MNEMONIC,
        importedAt = null,
        isTemporary = false
    )

    private var previousAccount: MAccount? = null
    private var previousResponder: (suspend (ApiMethod<*>) -> WalletCore.DemoAnswer?)? = null
    private val previousLanguage = languageField.get(null)
    private val previousStorage = storageField.get(WGlobalStorage)
    private val previousContext = contextField.get(null)

    @Before
    fun setUp() {
        languageField.set(null, WLanguage.ENGLISH)
        contextField.set(
            null,
            object : ContextWrapper(null) {
                override fun getPackageName() = "io.mywallet.test"
            }
        )
        WGlobalStorage.init(emptyStorage())
        WGlobalStorage.setLangCode(WLanguage.ENGLISH.langCode)
        Dispatchers.setMain(dispatcher)
        previousAccount = AccountStore.activeAccount
        previousResponder = WalletCore.demoResponder
        AccountStore.activeAccount = account
        TokenStore.setSwapAssets(
            listOf(
                token(TONCOIN_TOKEN_ID, "TON", 9),
                token(TON_USDT_TOKEN_ID, "USDT", 6)
            )
        )
        setBalances(ton = 1, trx = 0)
        WalletCore.demoResponder = { method ->
            when (method) {
                is ApiMethod.Swap.SwapEstimate -> {
                    val request = JSONArray(method.arguments).getJSONObject(1)
                    askedPairs += request.getString("from") to request.getString("to")
                    refusal?.let { throw refused(method, it) }
                    WalletCore.DemoAnswer(quote(request))
                }

                is ApiMethod.Swap.StartSwapEstimate -> {
                    openings += method.arguments
                    WalletCore.DemoAnswer(openingAnswer.await())
                }

                is ApiMethod.Swap.ResolveSwapDefaults -> WalletCore.DemoAnswer(suggestPair())

                is ApiMethod.Swap.SwapRouteEstimate -> throw refused(method, "Pair not found")

                else -> error("Unexpected SDK call: ${method.name}")
            }
        }
    }

    @After
    fun tearDown() {
        models.clear()
        dispatcher.scheduler.runCurrent()
        WalletCore.demoResponder = previousResponder
        BalanceStore.removeBalances(ACCOUNT_ID)
        TokenStore.setSwapAssets(null)
        AccountStore.activeAccount = previousAccount
        AccountStore.updateActiveAccount(previousAccount?.accountId)
        Dispatchers.resetMain()
        languageField.set(null, previousLanguage)
        storageField.set(WGlobalStorage, previousStorage)
        contextField.set(null, previousContext)
    }

    @Test
    fun `picking the sold token to buy turns the pair around`() {
        val model = model(TON, USDT)
        model.onTokenToSendAmountInput("5")

        model.setTokenToReceive(TON)
        pass(seconds = 2)

        assertEquals(USDT.tokenId to TON.tokenId, model.pair())
        assertEquals("5", model.currentUiInputState?.amountInput)
        assertEquals(setOf(USDT.tokenId to TON.tokenId), askedPairs.toSet())
    }

    @Test
    fun `a default token never repeats the one on the other side`() {
        assertEquals(TON.tokenId to null, model(TON, TON).pair())

        val pickedToSend = model { setTokenToSend(USDT) }
        assertEquals(USDT.tokenId to TON.tokenId, pickedToSend.pair())

        val pickedToReceive = model { setTokenToReceive(TON) }
        assertEquals(USDT.tokenId to TON.tokenId, pickedToReceive.pair())
    }

    @Test
    fun `the suggested pair follows the balances until the first edit, even an undone one`() {
        val edits = mapOf<String, SwapViewModel.() -> Unit>(
            "a cleared amount" to {
                onTokenToSendAmountInput("5")
                onTokenToSendAmountInput("")
            },
            "a pair turned around twice" to {
                swapTokens()
                swapTokens()
            }
        )
        for ((edit, applyEdit) in edits) {
            setBalances(ton = 1, trx = 0)
            suggestPair = { MApiSwapDefaults(TON, USDT) }
            val model = model(null, null)
            assertEquals(edit, TON.tokenId to USDT.tokenId, model.pair())

            suggestPair = { MApiSwapDefaults(USDT, TON) }
            setBalances(ton = 2, trx = 0)
            model.onWalletEvent(WalletEvent.BalanceChanged)
            dispatcher.scheduler.runCurrent()
            assertEquals(edit, USDT.tokenId to TON.tokenId, model.pair())

            model.applyEdit()
            suggestPair = { MApiSwapDefaults(TON, USDT) }
            setBalances(ton = 3, trx = 0)
            model.onWalletEvent(WalletEvent.BalanceChanged)
            dispatcher.scheduler.runCurrent()
            assertEquals(edit, USDT.tokenId to TON.tokenId, model.pair())
            models.clear()
        }
    }

    @Test
    fun `a balance that arrives during the first lookup decides the suggested pair`() {
        val staleAnswer = CompletableDeferred<MApiSwapDefaults>()
        suggestPair = { staleAnswer.await() }
        val model = model(null, null)

        suggestPair = { MApiSwapDefaults(USDT, TON) }
        setBalances(ton = 2, trx = 0)
        model.onWalletEvent(WalletEvent.BalanceChanged)
        staleAnswer.complete(MApiSwapDefaults(TON, USDT))
        dispatcher.scheduler.runCurrent()

        assertEquals(USDT.tokenId to TON.tokenId, model.pair())
    }

    @Test
    fun `a too small amount is asked about once until something changes`() {
        refusal = "Too small amount"
        val model = model(TON, USDT)
        model.onTokenToSendAmountInput("0.001")
        pass(seconds = 300)
        assertEquals(1, askedPairs.size)

        model.onTokenToSendAmountInput("0.002")
        pass(seconds = 300)
        assertEquals("another amount", 2, askedPairs.size)

        model.onWalletEvent(WalletEvent.AppBackground)
        pass(seconds = 2)
        model.onWalletEvent(WalletEvent.AppForeground)
        pass(seconds = 300)
        assertEquals("return to the app", 3, askedPairs.size)

        setBalances(ton = 2, trx = 0)
        model.onWalletEvent(WalletEvent.BalanceChanged)
        pass(seconds = 300)
        assertEquals("top-up of the sold token", 4, askedPairs.size)

        setBalances(ton = 2, trx = 5)
        model.onWalletEvent(WalletEvent.BalanceChanged)
        pass(seconds = 300)
        assertEquals("top-up on another chain", 5, askedPairs.size)

        model.onWalletEvent(WalletEvent.BalanceChanged)
        pass(seconds = 300)
        assertEquals("the same balances", 5, askedPairs.size)

        setBalances(ton = 2, trx = 6)
        model.onWalletEvent(WalletEvent.BalanceChanged)
        dispatcher.scheduler.runCurrent()
        AccountStore.activeAccount = null
        model.onWalletEvent(WalletEvent.BalanceChanged)
        pass(seconds = 2)
        AccountStore.activeAccount = account
        model.onWalletEvent(WalletEvent.BalanceChanged)
        pass(seconds = 300)
        assertEquals("a top-up while the wallet reloads", 6, askedPairs.size)
    }

    @Test
    fun `a return to the app after a top-up on another chain asks about a too small amount once`() {
        refusal = "Too small amount"
        val model = model(TON, USDT)
        model.onTokenToSendAmountInput("0.001")
        pass(seconds = 300)
        setBalances(ton = 1, trx = 5)
        model.onWalletEvent(WalletEvent.BalanceChanged)
        pass(seconds = 300)
        askedPairs.clear()

        model.onWalletEvent(WalletEvent.AppBackground)
        pass(seconds = 2)
        model.onWalletEvent(WalletEvent.AppForeground)
        pass(seconds = 300)

        assertEquals(1, askedPairs.size)
    }

    @Test
    fun `a too small amount after a quote is asked about once more without the quote`() {
        val model = model(TON, USDT)
        model.onTokenToSendAmountInput("5")
        pass(seconds = 1)
        askedPairs.clear()

        refusal = "Too small amount"
        model.onTokenToSendAmountInput("0.001")
        pass(seconds = 300)

        assertEquals(2, askedPairs.size)
    }

    @Test
    fun `other refusals are asked about again`() {
        for (message in listOf("Pair not found", "Swap routers are unavailable")) {
            askedPairs.clear()
            refusal = message
            model(TON, USDT).onTokenToSendAmountInput("5")
            pass(seconds = 60)

            assertTrue("$message: ${askedPairs.size}", askedPairs.size >= 5)
            models.clear()
        }
    }

    @Test
    fun `an opening before every chain has reported its balances leaves the pair out`() {
        BalanceStore.removeBalances(ACCOUNT_ID)
        storeBalances(mapOf(TON.tokenId to BigInteger.TEN))
        val model = model()

        model.onScreenShown()
        setBalances(ton = 1, trx = 0)
        model.onScreenShown()
        pass(seconds = 20)

        assertEquals(listOf("[{}]"), openings)
    }

    @Test
    fun `an opening after the load ended carries the pair, even if a chain stayed silent`() {
        BalanceStore.removeBalances(ACCOUNT_ID)
        storeBalances(mapOf(TON.tokenId to BigInteger.TEN))
        endBalancesUpdate()
        val model = model()

        model.onScreenShown()
        pass(seconds = 1)

        assertEquals(TON.tokenId to USDT.tokenId, openedPair())
    }

    @Test
    fun `an opening after a load that found no used chain carries the pair`() {
        BalanceStore.removeBalances(ACCOUNT_ID)
        endBalancesUpdate()
        val model = model()

        model.onScreenShown()
        pass(seconds = 1)

        assertEquals(TON.tokenId to USDT.tokenId, openedPair())
    }

    @Test
    fun `a load cut short by a switch to another wallet does not count as ended`() {
        BalanceStore.removeBalances(ACCOUNT_ID)
        storeBalances(mapOf(TON.tokenId to BigInteger.TEN))
        WalletCore.nextAccountId = "another"
        endBalancesUpdate()
        WalletCore.nextAccountId = null
        val model = model()

        model.onScreenShown()
        pass(seconds = 1)

        assertEquals(listOf("[{}]"), openings)
    }

    @Test
    fun `an opening with loaded balances carries the pair, even at a zero balance`() {
        setBalances(ton = 0, trx = 0)
        val model = model(USDT, TON)

        model.onScreenShown()
        pass(seconds = 1)

        assertEquals(USDT.tokenId to TON.tokenId, openedPair())
    }

    @Test
    fun `an opening closed before the pair is suggested still carries a pair`() {
        suggestPair = { awaitCancellation() }
        val model = model(tokenToSend = null, tokenToReceive = null)

        model.onScreenShown()
        pass(seconds = 1)
        models.clear()
        pass(seconds = 20)

        assertEquals(TON.tokenId to USDT.tokenId, openedPair())
    }

    @Test
    fun `a refused pair stays refused on another wallet, whichever comes first`() {
        for (isRefusedFirst in listOf(true, false)) {
            AccountStore.activeAccount = account
            openingAnswer = CompletableDeferred()
            val refusal = MApiSwapEstimateStartResponse(isAvailable = false)
            val model = model()

            model.onScreenShown()
            pass(seconds = 1)
            if (isRefusedFirst) openingAnswer.complete(refusal)
            pass(seconds = 1)
            AccountStore.activeAccount = account("1-mainnet")
            model.onWalletEvent(WalletEvent.AccountChanged(fromHome = false))
            pass(seconds = 1)
            openingAnswer.complete(refusal)
            pass(seconds = 1)

            val button = runBlocking { model.uiStatusFlow.first() }.button
            assertEquals("refused first: $isRefusedFirst", "Unsupported Pair", button.title)
            models.clear()
        }
    }

    private fun openedPair() = JSONArray(openings.single()).getJSONObject(0).let {
        it.getString("from") to it.getString("to")
    }

    private fun model(
        tokenToSend: MApiSwapAsset? = TON,
        tokenToReceive: MApiSwapAsset? = USDT,
        beforeDefaults: SwapViewModel.() -> Unit = {}
    ): SwapViewModel {
        val model = SwapViewModel(dispatcher)
        models.put(MODEL_KEY, model)
        model.beforeDefaults()
        model.setDefaultTokens(tokenToSend, tokenToReceive)
        dispatcher.scheduler.runCurrent()
        return model
    }

    private fun SwapViewModel.pair() =
        currentUiInputState?.let { it.tokenToSend?.tokenId to it.tokenToReceive?.tokenId }

    private fun pass(seconds: Long) {
        dispatcher.scheduler.advanceTimeBy(seconds * 1000)
        dispatcher.scheduler.runCurrent()
    }

    private fun setBalances(ton: Long, trx: Long) = storeBalances(
        mapOf(
            TON.tokenId to BigInteger.valueOf(ton * 1_000_000_000),
            MBlockchain.tron.nativeTokenId to BigInteger.valueOf(trx * 1_000_000)
        )
    )

    /** Returns once the store has handled the signal, which shares its queue with the balances of any account */
    private fun endBalancesUpdate() {
        AccountStore.updateActiveAccount(ACCOUNT_ID)
        BalanceStore.onBalancesUpdateEnded(ACCOUNT_ID)
        val handled = CountDownLatch(1)
        BalanceStore.setBalances("queue-end", emptyMap(), chain = null) { handled.countDown() }
        assertTrue(handled.await(5, TimeUnit.SECONDS))
        BalanceStore.removeBalances("queue-end")
    }

    private fun storeBalances(balances: Map<String, BigInteger>) {
        val stored = CountDownLatch(1)
        BalanceStore.setBalances(ACCOUNT_ID, balances, chain = null) { stored.countDown() }
        assertTrue(stored.await(5, TimeUnit.SECONDS))
    }

    private fun refused(method: ApiMethod<*>, message: String) = JSWebViewBridge.ApiError(
        methodName = method.name,
        raw = JSONObject().put("error", message).toString(),
        parsed = MBridgeError.Type.UNKNOWN
    )

    private fun quote(request: JSONObject) = MApiSwapEstimateResponse(
        toAmount = BigDecimal.TEN,
        fromAmount = BigDecimal(request.getString("fromAmount")),
        toMinAmount = BigDecimal.ONE,
        networkFee = "0.05",
        realNetworkFee = "0.05",
        swapFee = BigDecimal.ZERO,
        swapFeePercent = 0.0,
        ourFee = null,
        ourFeePercent = null,
        impact = 0.0,
        dexLabel = null,
        dieselStatus = null,
        dieselFee = null,
        from = request.getString("from"),
        to = request.getString("to"),
        slippage = null,
        routes = null
    )

    private companion object {
        const val ACCOUNT_ID = "0-mainnet"
        const val TON_ADDRESS = "UQBvW8Z5huBkMJYdnfAEM5JqTNkuWX3diqYENkWsIL0XggGG"
        const val TRON_ADDRESS = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"
        const val MODEL_KEY = "swap"

        val TON by lazy { MApiSwapAsset.from(token(TONCOIN_TOKEN_ID, "TON", 9)) }
        val USDT by lazy { MApiSwapAsset.from(token(TON_USDT_TOKEN_ID, "USDT", 6)) }

        val storageField = WGlobalStorage::class.java.getDeclaredField("globalStorageProvider")
            .apply { isAccessible = true }
        val contextField =
            ApplicationContextHolder::class.java.getDeclaredField("applicationContext")
                .apply { isAccessible = true }
        val languageField = LocaleController::class.java.getDeclaredField("_activeLanguage")
            .apply { isAccessible = true }

        fun token(tokenId: String, symbol: String, decimals: Int) = MToken(
            JSONObject()
                .put("tokenId", tokenId)
                .put("symbol", symbol)
                .put("name", symbol)
                .put("chain", MBlockchain.ton.name)
                .put("decimals", decimals)
                .put("priceUsd", 1)
        )

        fun emptyStorage() = Proxy.newProxyInstance(
            IGlobalStorageProvider::class.java.classLoader,
            arrayOf(IGlobalStorageProvider::class.java)
        ) { _, method, _ ->
            when (method.name) {
                "contains" -> false
                "keysIn" -> emptyArray<String>()
                else -> null
            }
        } as IGlobalStorageProvider
    }
}
