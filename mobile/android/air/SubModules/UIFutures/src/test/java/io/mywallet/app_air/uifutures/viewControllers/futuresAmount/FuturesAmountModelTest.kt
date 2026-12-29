package io.mywallet.app_air.uifutures.viewControllers.futuresAmount

import android.content.ContextWrapper
import io.mywallet.app_air.uicomponents.helpers.futuresShownProfitLoss
import io.mywallet.app_air.uicomponents.helpers.toFuturesShownProfitLossString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toCoinAmountString
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesEditPositionModel
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesQuoteResult
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.removalNotice
import io.mywallet.app_air.uifutures.viewControllers.futuresOpen.FuturesOpenPositionModel
import io.mywallet.app_air.uifutures.viewControllers.initializeEmptyWalletStorage
import io.mywallet.app_air.uifutures.viewControllers.withPerpsCache
import io.mywallet.app_air.uiswap.screens.tokenTrade.TokenTradeAmountInput
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDepositAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFundingRequirements
import io.mywallet.app_air.walletcore.moshi.MApiPerpsLeverage
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsMarginEstimate
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsPosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuoteRoute
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSwapDepositQuote
import io.mywallet.app_air.walletcore.moshi.PERPS_FUNDING_BALANCE
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN_REMOVAL
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.BigDecimal
import java.math.BigInteger
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class FuturesAmountModelTest {
    private lateinit var previousCurrency: MBaseCurrency
    private var previousRates: Map<String, Double>? = null
    private var wasAssetsCacheRead = false
    private val previousContext = applicationContextField().get(null)

    @Before
    fun startInDollars() {
        // The default token list, loaded with the first `MToken`, depends on the app's package
        applicationContextField().set(
            null,
            object : ContextWrapper(null) {
                override fun getPackageName() = "io.mywallet.test"
            }
        )
        initializeEmptyWalletStorage()
        previousCurrency = WalletCore.baseCurrency
        previousRates = TokenStore.currencyRates
        wasAssetsCacheRead = assetsCacheReadFlag().getBoolean(null)
        // No catalogue cache to read without the app's storage
        assetsCacheReadFlag().setBoolean(null, true)
        WalletCore.baseCurrency = MBaseCurrency.USD
        TokenStore.currencyRates = RATES
    }

    @After
    fun restoreStores() {
        WalletCore.baseCurrency = previousCurrency
        TokenStore.currencyRates = previousRates
        assetsCacheReadFlag().setBoolean(null, wasAssetsCacheRead)
        applicationContextField().set(null, previousContext)
    }

    @Test
    fun aTypedAmountAsksForTheSameDollarsInTheNewBaseCurrency() {
        val model = FuturesOpenPositionModel(ASSET, MApiPerpsSide.LONG, ACCOUNT_ID)
        model.userEditedInput(TokenTradeAmountInput("100"))

        WalletCore.baseCurrency = MBaseCurrency.EUR
        model.updateBaseCurrency()

        // $100 is €85.2335: €85.24 asks for $100.0076, cut down to $100, and €85.23 for $99.99
        assertEquals("85.24", model.input.text)
        assertEquals(100.0, model.margin, 0.0)
    }

    @Test
    fun anAgentTicketsBudgetAsksForItsDollarsInTheBaseCurrency() {
        WalletCore.baseCurrency = MBaseCurrency.EUR

        val model = FuturesOpenPositionModel(ASSET, MApiPerpsSide.LONG, ACCOUNT_ID, budget = "100")

        // $100 is €85.2335: €85.24 asks for $100.0076, cut down to $100, and €85.23 for $99.99
        assertEquals("85.24", model.input.text)
        assertEquals(100.0, model.margin, 0.0)
    }

    @Test
    fun aShareOfTheBalanceAsksForItsDollarsInTheBaseCurrency() {
        WalletCore.baseCurrency = MBaseCurrency.EUR
        val model = FuturesOpenPositionModel(ASSET, MApiPerpsSide.LONG, ACCOUNT_ID)
        model.emptyFunding = MApiPerpsFundingRequirements(
            requiredUsdc = "0",
            requiredEth = "0",
            requiredEthUsd = "0",
            needsUsdc = false,
            needsEth = false,
            usdcBalance = "50"
        )

        model.applyQuickChange(100)

        // $50 is €42.61675: €42.62 asks for $50.0038, cut down to $50, and €42.61 for $49.99
        assertEquals("42.62", model.input.text)
        assertEquals(50.0, model.margin, 0.0)
    }

    @Test
    fun aRetriedOrderAsksForItsDollarsInTheBaseCurrency() {
        WalletCore.baseCurrency = MBaseCurrency.EUR
        val model = FuturesOpenPositionModel(ASSET, MApiPerpsSide.LONG, ACCOUNT_ID)

        model.prefill(FuturesOrderPrefill(100.0, null, null))

        // $100 is €85.2335: €85.24 asks for $100.0076, cut down to $100, and €85.23 for $99.99
        assertEquals("85.24", model.input.text)
        assertEquals(100.0, model.margin, 0.0)
    }

    @Test
    fun aRetriedIncreaseAsksForItsDollarsInTheBaseCurrency() {
        WalletCore.baseCurrency = MBaseCurrency.EUR
        val model = FuturesEditPositionModel(POSITION, ACCOUNT_ID)

        model.prefill(FuturesOrderPrefill(200.0, null, null))

        // $200 is €170.467: €170.47 asks for $200.0035, cut down to $200, and €170.46 for $199.99
        assertEquals("170.47", model.input.text)
    }

    @Test
    fun aRetriedRouteOrderKeepsItsTokenAndTheMarginOfThePosition() {
        walletBalances()[ACCOUNT_ID] = ConcurrentHashMap()
        val token = MApiPerpsDepositAsset(
            tokenId = "ton-usdt",
            symbol = "USDT",
            name = "Tether USD",
            decimals = 6,
            blockchain = "ton",
            priceUsd = 1.0,
            sources = listOf("route")
        )
        val prefill = FuturesOrderPrefill(margin = null, leverage = 10, null, deposit = token)
        val edit = FuturesEditPositionModel(POSITION.copy(collateral = "19.886434"), ACCOUNT_ID)
        val open = FuturesOpenPositionModel(ASSET, MApiPerpsSide.LONG, ACCOUNT_ID)
        edit.prefill(prefill)
        open.prefill(prefill.copy(margin = 0.0))

        for (catalogue in listOf(listOf(token.copy(priceUsd = 1.01)), emptyList())) {
            edit.setDepositAssets(catalogue)
            edit.preselectFunding()
            open.setDepositAssets(catalogue)
        }

        assertFalse(edit.isChanged)
        assertEquals(0.0, edit.marginDelta, 0.0)
        assertEquals(token.tokenId, edit.selectedDeposit?.tokenId)
        assertFalse(edit.isFundedFromBalance)
        assertEquals(token.tokenId, open.selectedDeposit?.tokenId)
        assertFalse(open.isFundedFromBalance)
        walletBalances().remove(ACCOUNT_ID)
    }

    @Test
    fun aRoutedQuoteEndsWithTheMarginItCountsFromAndNotWithThePrice() {
        val token = MApiPerpsDepositAsset(
            tokenId = "ton-usdt",
            symbol = "USDT",
            name = "Tether USD",
            decimals = 6,
            blockchain = "ton",
            priceUsd = 1.0,
            sources = listOf("route")
        )
        fun form(position: MApiPerpsNativePosition = POSITION) =
            FuturesEditPositionModel(position, ACCOUNT_ID).apply {
                prefill(FuturesOrderPrefill(margin = null, leverage = 10, null, deposit = token))
                userEditedInput(TokenTradeAmountInput("150"))
                setEstimate(draft, INCREASE)
            }
        val model = form()
        assertTrue(model.isPaidThroughRoute)
        assertFalse(model.isEstimating)

        val moved = POSITION.raw.copy(unrealizedPnl = "12", marginUsed = "112")
        assertFalse(model.refreshPosition(POSITION.copy(equity = "112", raw = moved)))
        assertFalse(model.refreshPosition(POSITION.copy(collateral = "100.000001")))
        assertEquals(INCREASE, model.currentResult)

        val revision = model.positionRevision
        assertTrue(model.refreshPosition(POSITION.copy(collateral = "125")))
        assertTrue(model.isEstimating)
        assertEquals(null, model.currentResult)
        // The answer of the request made for the old margin
        model.setEstimate(model.draft, INCREASE, revision)
        assertTrue(model.isEstimating)
        model.setEstimate(model.draft, INCREASE, model.positionRevision)
        assertFalse(model.isEstimating)

        // Steps too small to matter one by one add up
        assertFalse(model.refreshPosition(POSITION.copy(collateral = "125.006")))
        assertTrue(model.refreshPosition(POSITION.copy(collateral = "125.012")))

        val crossRaw = POSITION.raw.copy(leverage = MApiPerpsLeverage("cross", 10.0))
        val cross = form(POSITION.copy(raw = crossRaw))
        assertFalse(cross.refreshPosition(POSITION.copy(collateral = "125", raw = crossRaw)))
        assertEquals(INCREASE, cross.currentResult)
    }

    @Test
    fun aRoutedIncreaseOfAChangedPositionDoesNotReachItsReview() {
        val model = FuturesEditPositionModel(POSITION, ACCOUNT_ID).apply {
            prefill(FuturesOrderPrefill(margin = null, leverage = 10, null, deposit = USDT))
            userEditedInput(TokenTradeAmountInput("150"))
        }
        val direct = quote("0.01").copy(kind = PERPS_QUOTE_INCREASE)
        val routed = direct.copy(route = ROUTE)
        assertFalse(model.draft.isCheckedByForm(direct))
        assertTrue(model.draft.isCheckedByForm(routed))

        val revision = model.positionRevision
        model.refreshPosition(POSITION.copy(collateral = "80"))
        model.setEstimate(model.draft, FuturesQuoteResult(routed, null), revision)
        assertFalse(model.canReview)
        assertTrue(model.isEstimating)
    }

    @Test
    fun aRoutedEstimateHeldByFundsWaitsForItsTurnWhenTheBalanceChanges() {
        walletBalances()[ACCOUNT_ID] = ConcurrentHashMap()
        val short = FuturesQuoteResult(null, "PerpsInsufficientDeposit")
        fun form(deposit: MApiPerpsDepositAsset) =
            FuturesEditPositionModel(POSITION, ACCOUNT_ID).apply {
                prefill(FuturesOrderPrefill(margin = null, leverage = 10, null, deposit = deposit))
                userEditedInput(TokenTradeAmountInput("150"))
                setEstimate(draft, short)
            }
        val routed = form(USDT)
        assertTrue(routed.isHeldByFunds)
        assertFalse(routed.requotesOnBalance)
        assertTrue(form(USDT.copy(sources = listOf("relay"))).requotesOnBalance)

        routed.setEstimate(
            routed.draft,
            FuturesQuoteResult(
                quote("0.01").copy(kind = PERPS_QUOTE_INCREASE, route = ROUTE),
                null
            )
        )
        assertTrue(routed.isHeldByFunds)
        assertFalse(routed.requotesOnBalance)
        walletBalances().remove(ACCOUNT_ID)
    }

    @Test
    fun aRoutedIncreaseHidesOnlyASwapFeeBelowFiftyCentsThatTheWalletCovers() {
        val gram = MBlockchain.ton.nativeTokenId
        val enough = "1000000000"
        val previous = TokenStore.tokens[gram]
        fun fee(amount: String, priceUsd: Double, balance: String): FuturesPaymentFee? {
            TokenStore.tokens[gram] = MToken(
                JSONObject(
                    mapOf(
                        "tokenId" to gram,
                        "symbol" to "GRAM",
                        "name" to "Gram",
                        "decimals" to 9,
                        "chain" to "ton",
                        "priceUsd" to priceUsd
                    )
                )
            )
            walletBalances()[ACCOUNT_ID] = ConcurrentHashMap(
                mapOf(gram to BigInteger(balance), USDT.tokenId to BigInteger("50000000"))
            )
            val routed = quote("0.01").copy(
                kind = PERPS_QUOTE_INCREASE,
                route = ROUTE.copy(quote = mapOf("networkFeeByChain" to mapOf("ton" to amount))),
                swapDeposit = MApiPerpsSwapDepositQuote(
                    tokenId = "ton:native",
                    symbol = "GRAM",
                    decimals = 9,
                    blockchain = "ton",
                    amountIn = "25",
                    amountOut = "50"
                )
            )
            return FuturesEditPositionModel(POSITION, ACCOUNT_ID).run {
                prefill(FuturesOrderPrefill(margin = null, leverage = 10, null, deposit = USDT))
                userEditedInput(TokenTradeAmountInput("150"))
                setEstimate(draft, FuturesQuoteResult(routed, null))
                paymentFee
            }
        }
        try {
            // At $2 a coin, 0.2499 GRAM is $0.4998 and 0.25 GRAM is $0.50
            assertEquals(null, fee("0.2499", priceUsd = 2.0, balance = enough))
            assertEquals(false, fee("0.25", priceUsd = 2.0, balance = enough)?.isInsufficient)
            assertEquals(true, fee("0.2499", priceUsd = 2.0, balance = "0")?.isInsufficient)
            // The value of a coin without a price is unknown
            assertEquals(false, fee("0.2499", priceUsd = 0.0, balance = enough)?.isInsufficient)
        } finally {
            previous?.let { TokenStore.tokens[gram] = it } ?: TokenStore.tokens.remove(gram)
            walletBalances().remove(ACCOUNT_ID)
        }
    }

    @Test
    fun anUntouchedMarginStaysTheCurrentMarginInTheNewBaseCurrency() {
        val model = FuturesEditPositionModel(POSITION, ACCOUNT_ID)

        WalletCore.baseCurrency = MBaseCurrency.EUR
        model.updateBaseCurrency()

        // $100 of margin is €85.2335, shown to the nearest cent
        assertEquals("85.23", model.input.text)
        assertFalse(model.isChanged)
        assertEquals(0.0, model.marginDelta, 0.0)
    }

    @Test
    fun aRateUpdateDoesNotResizeAnUntouchedPosition() {
        WalletCore.baseCurrency = MBaseCurrency.BTC
        TokenStore.currencyRates = mapOf("BTC" to 0.000010)
        val model = FuturesEditPositionModel(POSITION, ACCOUNT_ID)

        TokenStore.currencyRates = mapOf("BTC" to 0.000009)
        model.updateBaseCurrency()

        assertEquals("0.0009", model.input.text)
        assertFalse(model.isChanged)
        assertEquals(0.0, model.marginDelta, 0.0)
    }

    @Test
    fun aRateUpdateKeepsTheDollarsOfAnEnteredBudgetAndAnEditedMargin() {
        WalletCore.baseCurrency = MBaseCurrency.EUR
        val open = FuturesOpenPositionModel(ASSET, MApiPerpsSide.LONG, ACCOUNT_ID)
        val edit = FuturesEditPositionModel(POSITION, ACCOUNT_ID)
        val input = TokenTradeAmountInput("170.47")
        open.userEditedInput(input)
        edit.userEditedInput(input)

        TokenStore.currencyRates = mapOf("EUR" to 0.9)
        open.updateBaseCurrency()
        edit.updateBaseCurrency()

        assertEquals("180", open.input.text)
        assertEquals("200", open.draft().amount)
        assertEquals("180", edit.input.text)
        assertEquals(100.0, edit.marginDelta, 0.0)
    }

    @Test
    fun aRateUpdateKeepsTheDecimalPointWhenTypingAFraction() {
        WalletCore.baseCurrency = MBaseCurrency.BTC
        TokenStore.currencyRates = mapOf("BTC" to 0.000010)
        val open = FuturesOpenPositionModel(ASSET, MApiPerpsSide.LONG, ACCOUNT_ID)
        val edit = FuturesEditPositionModel(POSITION, ACCOUNT_ID)
        open.userEditedInput(TokenTradeAmountInput("0.00"))
        edit.userEditedInput(TokenTradeAmountInput("0."))

        TokenStore.currencyRates = mapOf("BTC" to 0.000009)
        open.updateBaseCurrency()
        edit.updateBaseCurrency()

        assertEquals("0.00", open.input.text)
        assertEquals("0.", edit.input.text)
    }

    @Test
    fun aBudgetBetweenBitcoinStepsNeverAsksForMoreThanShown() {
        val open =
            FuturesOpenPositionModel(ASSET, MApiPerpsSide.LONG, ACCOUNT_ID, budget = "100.05")
        WalletCore.baseCurrency = MBaseCurrency.BTC
        TokenStore.currencyRates = mapOf("BTC" to 0.000010)
        open.updateBaseCurrency()

        // The field only takes six decimals. 0.001 BTC would show a budget of just $100.
        assertEquals("0.001001", open.input.text)
        assertEquals("100.05", open.draft().amount)
    }

    @Test
    fun bothTabsConvertTheAmountToCoinsAtTheMarkPrice() {
        withMarkPrice("80000") {
            val model =
                FuturesEditPositionModel(POSITION.copy(collateral = "100.123456"), ACCOUNT_ID)
            // $100.123456 is 0.00125154 BTC at $80,000, whatever the leverage and the size
            assertEquals("100.12", model.input.text)
            assertEquals("0.001252 BTC", model.conversionText)
            model.selectMargin(true)
            assertEquals("100.12", model.input.text)
            assertEquals("0.001252 BTC", model.conversionText)
            model.toggleUnit()
            assertEquals("0.0012515", model.input.text)
            assertFalse(model.isChanged)
            assertEquals("100.123456", model.draft.amount)

            model.userEditedInput(TokenTradeAmountInput("0.002"))
            assertEquals("160", model.draft.amount)
            model.toggleUnit()
            assertEquals("160", model.input.text)
            assertEquals("0.002 BTC", model.conversionText)
            model.selectMargin(false)
            assertEquals("160", model.input.text)
            assertEquals("0.002 BTC", model.conversionText)
        }
    }

    @Test
    fun coinsKeepTheirAmountUntilThePriceChanges() {
        lateinit var model: FuturesEditPositionModel
        withMarkPrice("80000") {
            model = FuturesEditPositionModel(POSITION, ACCOUNT_ID)
            model.userEditedInput(TokenTradeAmountInput("200.01"))
            // 0.002500125 BTC, of which the field shows seven digits
            model.toggleUnit()
            assertEquals("0.0025001", model.input.text)

            model.refreshPosition(POSITION.copy())
            assertEquals("200.01", model.draft.amount)
        }
        withMarkPrice("90000") {
            // The same coins at the new price: 0.0025001 × 90,000 = 225.009
            model.refreshPosition(POSITION.copy())
            assertEquals("0.0025001", model.input.text)
            assertEquals("225", model.draft.amount)
        }
    }

    @Test
    fun aStreamedPriceMovesTheCoinsOfTheCurrentAmountAndTheNextQuoteTheMoneyOfTypedOnes() {
        lateinit var model: FuturesEditPositionModel
        withMarkPrice("80000") {
            model = FuturesEditPositionModel(POSITION, ACCOUNT_ID)
            model.toggleUnit()
            assertEquals("0.00125", model.input.text)
        }
        withMarkPrice("100000") {
            // $100 at the new price
            model.followStreamedPrice()
            assertEquals("0.001", model.input.text)
            assertFalse(model.isChanged)

            model.userEditedInput(TokenTradeAmountInput("0.002"))
            assertEquals("200", model.draft.amount)
            assertFalse(model.hasOutdatedCoins)
        }
        withMarkPrice("90000") {
            // The amount stays with its quote until the next one
            model.followStreamedPrice()
            assertEquals("200", model.draft.amount)
            assertTrue(model.hasOutdatedCoins)
            model.revalueCoins()
            assertEquals("0.002", model.input.text)
            assertEquals("180", model.draft.amount)
            assertFalse(model.hasOutdatedCoins)
        }
    }

    @Test
    fun anUntouchedAmountInCoinsReturnsToTheCurrencyWithTheNewMargin() {
        withMarkPrice("80000") {
            val model = FuturesEditPositionModel(POSITION, ACCOUNT_ID)
            model.toggleUnit()
            assertEquals("0.00125", model.input.text)
            model.refreshPosition(POSITION.copy(collateral = "200"))
            model.toggleUnit()

            assertEquals("200", model.input.text)
            model.applyQuickChange(25)
            assertEquals("250", model.draft.amount)
            assertTrue(model.isIncrease)
        }
    }

    private fun withMarkPrice(price: String, block: () -> Unit) = withPerpsCache(
        "perpsAssets",
        """
            {"assets":[{"id":"hyperliquid:hl:BTC","index":0,"name":"BTC","chain":"hyperliquid",
              "provider":"hyperliquid","symbol":"BTC","szDecimals":5,"maxLeverage":40,
              "context":{"markPx":"$price"}}]}
        """.trimIndent(),
        block
    )

    @Test
    fun theMarginIsEnteredInTheBaseCurrency() {
        WalletCore.baseCurrency = MBaseCurrency.EUR
        val model = FuturesEditPositionModel(POSITION, ACCOUNT_ID)
        model.selectMargin(true)

        // $100 of margin is €85.2335
        assertEquals("85.23", model.input.text)
        assertFalse(model.isChanged)
        // €170.47 is $200.0035, cut down to $200
        model.userEditedInput(TokenTradeAmountInput("170.47"))
        assertEquals("200", model.draft.amount)
    }

    @Test
    fun aRetriedMarginStaysExactThroughThePositionTab() {
        withMarkPrice("80000") {
            val model = FuturesEditPositionModel(POSITION.copy(collateral = "100"), ACCOUNT_ID)
            model.prefillMargin(BigDecimal("123.546789"))
            assertEquals("123.546789", model.draft.amount)

            // A size takes whole cents
            model.selectMargin(false)
            assertEquals("123.54", model.draft.amount)

            model.selectMargin(true)
            assertEquals("123.546789", model.draft.amount)
        }
    }

    @Test
    fun aRemovalOverTheLimitTellsWhatMustStayAndWhatCanGo() {
        val texts = mapOf(
            "\$perps_margin_minimum" to "Keep at least %amount% as margin.",
            "\$perps_margin_removable" to "You can remove up to %amount%."
        )
        val dictionary = LocaleController::class.java.getDeclaredField("dictionary")
            .apply { isAccessible = true }
        val previous = dictionary.get(null)
        dictionary.set(null, texts)
        try {
            val overLimit = MApiPerpsMarginEstimate(
                maxMarginAmount = "0",
                maxRemovableMargin = "5",
                minimumCollateral = "95",
                error = "PerpsInsufficientMargin"
            )
            assertEquals(
                "Keep at least \$95 as margin. You can remove up to \$5.",
                overLimit.removalNotice(BigDecimal("100"))
            )
            assertEquals(
                "Keep at least \$95 as margin.",
                overLimit.copy(maxRemovableMargin = "0").removalNotice(BigDecimal("95"))
            )
            // 94.995 takes 95 to pass once typed, which leaves 5 of the 100 on screen
            assertEquals(
                "Keep at least \$95 as margin. You can remove up to \$5.",
                overLimit.copy(minimumCollateral = "94.995", maxRemovableMargin = "5.005")
                    .removalNotice(BigDecimal("100"))
            )
            // $95.000001 takes $95.01, as €80.98 would be cut down to $95
            WalletCore.baseCurrency = MBaseCurrency.EUR
            assertEquals(
                "Keep at least €80.99 as margin. You can remove up to €4.24.",
                overLimit.copy(minimumCollateral = "95.000001").removalNotice(BigDecimal("85.23"))
            )
        } finally {
            dictionary.set(null, previous)
        }
    }

    @Test
    fun coinsStayAsTypedWhenALowerPriceNeedsFewerDigits() {
        lateinit var model: FuturesEditPositionModel
        withMarkPrice("100001") {
            model = FuturesEditPositionModel(POSITION, ACCOUNT_ID)
            model.toggleUnit()
            model.userEditedInput(TokenTradeAmountInput("0.01234567"))
        }
        withMarkPrice("99999") {
            // 0.01234567 at $99,999 is $1,234.5546, and without its last digit $1,234.54
            model.revalueCoins()
            assertEquals("1234.55", model.draft.amount)
            assertEquals(8, model.inputDecimals)
            // Coins made at this price take the digits it needs
            model.resetToCurrent()
            assertEquals("0.001", model.input.text)
            assertEquals(7, model.inputDecimals)
        }
    }

    @Test
    fun aTokenItsQuotePaysThroughARouteWithIsOneFromThenOn() {
        val edit = FuturesEditPositionModel(POSITION, ACCOUNT_ID).apply {
            prefill(FuturesOrderPrefill(margin = null, leverage = 10, null, deposit = DIRECT))
            userEditedInput(TokenTradeAmountInput("150"))
        }
        assertFalse(edit.isPaidThroughRoute)
        val increase = quote("0.01").copy(kind = PERPS_QUOTE_INCREASE, route = ROUTE)
        edit.setEstimate(edit.draft, FuturesQuoteResult(increase, null))
        assertTrue(edit.isPaidThroughRoute)
        assertFalse(edit.isEstimating)
        assertEquals(increase, edit.currentEstimate)
        // The next quote of an increase through a route is counted from the price
        assertEquals(1.0, edit.draft.depositFrom?.priceUsd)

        // A smaller amount asks no provider, so a failure of its quote starts no pause
        assertTrue(edit.isPaidBySwap)
        edit.userEditedInput(TokenTradeAmountInput("80"))
        assertFalse(edit.isPaidBySwap)
        edit.userEditedInput(TokenTradeAmountInput("150"))

        // The catalogue follows, whichever way the token pays by then
        edit.setDepositAssets(listOf(DIRECT))
        assertFalse(edit.isPaidThroughRoute)

        // The catalogue of the form learns it from the quote too
        edit.setEstimate(edit.draft, FuturesQuoteResult(increase, null))
        assertEquals(listOf(true), edit.depositAssets.map { it.isRoute })
    }

    @Test
    fun aRoutedQuoteOfAnAmountThatHasChangedSinceStillTellsHowTheTokenPays() {
        val model = FuturesOpenPositionModel(ASSET, MApiPerpsSide.LONG, ACCOUNT_ID).apply {
            selectDeposit(DIRECT)
            userEditedInput(TokenTradeAmountInput("20"))
        }
        val asked = model.currentKey
        model.userEditedInput(TokenTradeAmountInput("21"))
        model.setEstimate(asked, FuturesQuoteResult(quote("0.01").copy(route = ROUTE), null))
        assertTrue(model.isPaidThroughRoute)
        assertTrue(model.isEstimating)

        model.setEstimate(
            model.currentKey,
            FuturesQuoteResult(quote("0.01").copy(route = ROUTE), null)
        )
        assertFalse(model.isEstimating)
    }

    @Test
    fun aRefusalStaysWhileTheMarginOfThePositionOnlyRounds() {
        fun refused() = FuturesEditPositionModel(POSITION, ACCOUNT_ID).apply {
            prefill(FuturesOrderPrefill(margin = null, leverage = 10, null, deposit = DIRECT))
            userEditedInput(TokenTradeAmountInput("150"))
            setEstimate(draft, FuturesQuoteResult(null, "PerpsRouteUnavailable"))
        }
        val rounded = POSITION.copy(collateral = "100.000001")
        val kept = refused()
        assertFalse(kept.refreshPosition(rounded, keepsRefusal = true))
        assertFalse(kept.isEstimating)
        assertEquals("PerpsRouteUnavailable", kept.currentResult?.error)

        // Without a pause another quote is asked for at once
        val cleared = refused()
        cleared.refreshPosition(rounded)
        assertTrue(cleared.isEstimating)
        // Another margin is another order
        val changed = refused()
        assertTrue(changed.refreshPosition(POSITION.copy(collateral = "120"), keepsRefusal = true))
        assertTrue(changed.isEstimating)
    }

    @Test
    fun theDefaultSourceFollowsTheBalancesUntilTheAmountChanges() {
        withFuturesBalance("0.2") {
            val model = FuturesEditPositionModel(POSITION, ACCOUNT_ID)
            model.preselectFunding()
            model.setDepositAssets(emptyList())
            assertFalse(model.isFundedFromBalance)

            // Less than $0.25 still adds margin where the wallet has nothing
            setWalletUsdc(BigInteger.ZERO)
            model.preselectFunding()
            assertTrue(model.isFundedFromBalance)

            // Another chain's balance comes in while the amount is unchanged
            setWalletUsdc(BigInteger("500000000"))
            model.preselectFunding()
            assertFalse(model.isFundedFromBalance)

            model.userEditedInput(TokenTradeAmountInput("150"))
            setWalletUsdc(BigInteger.ZERO)
            model.preselectFunding()
            assertFalse(model.isFundedFromBalance)
        }
    }

    @Test
    fun usdcThatComesInPaysForALargerAmountOnceItCoversIt() {
        for (isMargin in listOf(false, true)) {
            withFuturesBalance("30") {
                setWalletUsdc(BigInteger("5000000"))
                val model = FuturesEditPositionModel(POSITION, ACCOUNT_ID)
                model.selectMargin(isMargin)
                model.setDepositAssets(emptyList())
                assertTrue(model.isFundedFromBalance)

                // The $50 it adds take $53.50 with the fees
                model.userEditedInput(TokenTradeAmountInput("150"))
                setWalletUsdc(BigInteger("53000000"))
                model.preselectFunding()
                assertTrue(model.isFundedFromBalance)

                setWalletUsdc(BigInteger("54000000"))
                model.isPreparingReview = true
                model.preselectFunding()
                assertTrue(model.isFundedFromBalance)

                model.isPreparingReview = false
                model.preselectFunding()
                assertFalse(model.isFundedFromBalance)

                // The source the user picks stays
                model.selectFunding(isFromBalance = true)
                model.preselectFunding()
                model.userEditedInput(TokenTradeAmountInput("151"))
                assertTrue(model.isFundedFromBalance)
            }
        }
    }

    @Test
    fun aLargerAmountMovesToTheSourceThatCoversIt() {
        withFuturesBalance("30") {
            setWalletUsdc(BigInteger("5000000"))
            val model = FuturesEditPositionModel(POSITION, ACCOUNT_ID)
            model.setDepositAssets(emptyList())
            model.userEditedInput(TokenTradeAmountInput("105"))
            setWalletUsdc(BigInteger("90000000"))
            model.preselectFunding()
            assertTrue(model.isFundedFromBalance)

            model.userEditedInput(TokenTradeAmountInput("150"))
            assertFalse(model.isFundedFromBalance)
        }
    }

    private fun setWalletUsdc(units: BigInteger) {
        walletBalances()[ACCOUNT_ID] = ConcurrentHashMap(mapOf(PERPS_PAYMENT_TOKEN_ID to units))
    }

    @Suppress("UNCHECKED_CAST")
    private fun walletBalances() = BalanceStore::class.java.getDeclaredField("balances")
        .apply { isAccessible = true }
        .get(BalanceStore) as MutableMap<String, ConcurrentHashMap<String, BigInteger>>

    private fun withFuturesBalance(usdc: String, block: () -> Unit) {
        val snapshot = """
            {"positions":[],"totalEquity":"0","totalPnl":"0","timestamp":0,"unavailableDexs":[],
             "spendableUsdcByDex":{"":"$usdc"}}
        """.trimIndent()
        try {
            withPerpsCache("snapshot.$ACCOUNT_ID", snapshot, block)
        } finally {
            walletBalances().remove(ACCOUNT_ID)
        }
    }

    @Test
    fun aRemovalOverTheLimitShowsNoSumToReceive() {
        val model = FuturesEditPositionModel(POSITION, ACCOUNT_ID)
        model.selectMargin(true)
        model.userEditedInput(TokenTradeAmountInput("1"))
        val limits = MApiPerpsMarginEstimate(
            maxMarginAmount = "0",
            maxRemovableMargin = "5",
            minimumCollateral = "95"
        )
        val removal = quote(size = "0.01").copy(
            kind = PERPS_QUOTE_MARGIN_REMOVAL,
            leverage = 10,
            collateral = "1",
            previousCollateral = "100",
            previousSize = "0.01",
            paymentAmount = "99",
            funding = PERPS_FUNDING_BALANCE,
            entryPrice = POSITION.raw.entryPx,
            marginTopUp = limits
        )
        model.setEstimate(model.draft, FuturesQuoteResult(removal, null))
        assertEquals(99.0, model.paymentAmount)
        assertTrue(model.isPaymentTitleKnown)
        assertTrue(model.isMarginReturned)
        // The next smaller amount keeps the row while its quote loads
        model.userEditedInput(TokenTradeAmountInput("2"))
        assertTrue(model.isMarginReturned)
        assertFalse(model.shouldShowFundingSource)

        model.userEditedInput(TokenTradeAmountInput("1"))
        val rejected = removal.copy(marginTopUp = limits.copy(error = "PerpsInsufficientMargin"))
        model.setEstimate(model.draft, FuturesQuoteResult(rejected, null))
        assertEquals(null, model.paymentAmount)
        assertFalse(model.isPaymentTitleKnown)
        assertFalse(model.shouldShowFundingSource)
        assertFalse(model.isMarginReturned)
        assertFalse(model.canReview)
        model.userEditedInput(TokenTradeAmountInput("2"))
        assertFalse(model.isMarginReturned)
        assertFalse(model.shouldShowFundingSource)

        // A larger amount is paid for
        model.userEditedInput(TokenTradeAmountInput("120"))
        assertTrue(model.shouldShowFundingSource)
        assertFalse(model.isMarginReturned)
    }

    @Test
    fun clearingACoinAmountCannotRestoreAnOrderOnToggle() {
        val catalogue = """
            {"assets":[{"id":"hyperliquid:hl:BTC","index":0,"name":"BTC","chain":"hyperliquid",
              "provider":"hyperliquid","symbol":"BTC","szDecimals":5,"maxLeverage":40,
              "context":{"markPx":"90000"}}]}
        """.trimIndent()
        withPerpsCache("perpsAssets", catalogue) {
            val asset = PerpsStore.assetsById.getValue(ASSET.id)
            val open =
                FuturesOpenPositionModel(asset, MApiPerpsSide.LONG, ACCOUNT_ID, budget = "100")
            val edit =
                FuturesEditPositionModel(POSITION.copy(side = MApiPerpsSide.SHORT), ACCOUNT_ID)
            for (model in listOf(open, edit)) {
                model.toggleUnit()
                assertTrue(model.isCoinAmount)
                model.userEditedInput(TokenTradeAmountInput())
                assertFalse(model.isEstimating)
                model.toggleUnit()
                assertEquals("", model.input.text)
                assertFalse(model.isEstimating)
            }
            assertEquals("0", open.draft().amount)
            assertEquals("0", edit.draft.amount)
        }
    }

    @Test
    fun roundingEquityAndInvestedDifferentlyCannotReverseOrInventALoss() {
        fun change(value: Double, invested: Double) = futuresShownProfitLoss(
            value,
            invested
        ).toFuturesShownProfitLossString(showPositiveSign = true)

        assertEquals("+\$0.003", change(10.009, 10.006))
        assertEquals("-\$0.003", change(10.001, 10.004))
        assertEquals("\$0", change(10.006, 10.006))

        WalletCore.baseCurrency = MBaseCurrency.BTC
        assertEquals("+0.00000035 BTC", change(10.04, 10.0))
    }

    @Test
    fun bookRecoveryOnlyRetriesTheCurrentBudget() {
        val open = FuturesOpenPositionModel(ASSET, MApiPerpsSide.SHORT, ACCOUNT_ID, budget = "12")
        val key = open.currentKey
        open.setEstimate(key, FuturesQuoteResult(null, "PerpsOrderSizeRounding"))
        assertTrue(open.currentResult?.needsBook == true)
        assertFalse(open.canReview)
        open.setEstimate(key, FuturesQuoteResult(null, "PerpsBookUnavailable"))
        assertTrue(open.currentResult?.needsBook == true)
        assertFalse(open.canReview)

        open.userEditedInput(TokenTradeAmountInput("15"))
        open.setEstimate(key, FuturesQuoteResult(null, "Insufficient liquidity"))
        assertEquals(null, open.currentResult)
    }

    @Test
    fun theCoinsOfANewOrderAreTheSizeItsEstimateOpensAfterFees() {
        val catalogue = """
            {"assets":[{"id":"hyperliquid:hl:BTC","index":0,"name":"BTC","chain":"hyperliquid",
              "provider":"hyperliquid","symbol":"BTC","szDecimals":5,"maxLeverage":40,
              "context":{"markPx":"90000"}}]}
        """.trimIndent()
        withPerpsCache("perpsAssets", catalogue) {
            val asset = PerpsStore.assetsById.getValue(ASSET.id)
            val open =
                FuturesOpenPositionModel(asset, MApiPerpsSide.LONG, ACCOUNT_ID, budget = "100")
            // $100 at 2x is $200 at $90,000: 0.0022222 BTC before fees
            assertEquals(
                (200.0 / 90000.0).toCoinAmountString("BTC", 5, 90000.0),
                open.conversionText
            )

            open.setEstimate(open.currentKey, FuturesQuoteResult(quote(size = "0.00219"), null))
            assertEquals(0.00219.toCoinAmountString("BTC", 5, 90000.0), open.conversionText)

            // Another amount converts at the mark price until its own estimate comes: $150 at 2x is 0.0033333 BTC
            open.userEditedInput(TokenTradeAmountInput("150"))
            assertEquals(
                (300.0 / 90000.0).toCoinAmountString("BTC", 5, 90000.0),
                open.conversionText
            )
        }
    }

    @Test
    fun anAmountWhoseFeesTakeAllOfItConvertsToNoCoinsAndTheFieldTakesNone() {
        val catalogue = """
            {"assets":[{"id":"hyperliquid:hl:BTC","index":0,"name":"BTC","chain":"hyperliquid",
              "provider":"hyperliquid","symbol":"BTC","szDecimals":5,"maxLeverage":40,
              "context":{"markPx":"90000"}}]}
        """.trimIndent()
        withPerpsCache("perpsAssets", catalogue) {
            val asset = PerpsStore.assetsById.getValue(ASSET.id)
            val open =
                FuturesOpenPositionModel(asset, MApiPerpsSide.LONG, ACCOUNT_ID, budget = "1")
            // The fees of the deposit take all of $1, so its estimate opens nothing, not the 0.00002 BTC that $1 at
            // 2x buys at $90,000 before fees
            open.setEstimate(open.currentKey, FuturesQuoteResult(quote(size = "0"), null))
            assertEquals("0 BTC", open.conversionText)

            open.toggleUnit()
            assertEquals("0", open.input.text)
            assertEquals("0", open.draft().amount)
        }
    }

    @Test
    fun anAmountBelowOneStepOfTheMarketConvertsToNoCoinsAndTheFieldTakesNone() {
        val catalogue = """
            {"assets":[{"id":"hyperliquid:hl:BTC","index":0,"name":"BTC","chain":"hyperliquid",
              "provider":"hyperliquid","symbol":"BTC","szDecimals":5,"maxLeverage":40,
              "context":{"markPx":"90000"}}]}
        """.trimIndent()
        withPerpsCache("perpsAssets", catalogue) {
            val asset = PerpsStore.assetsById.getValue(ASSET.id)
            // $0.10 at 2x is 0.0000022 BTC at $90,000, less than the market's step of 0.00001
            val open =
                FuturesOpenPositionModel(asset, MApiPerpsSide.LONG, ACCOUNT_ID, budget = "0.1")
            assertEquals("0 BTC", open.conversionText)

            open.toggleUnit()
            assertEquals("0", open.input.text)
        }
    }

    private fun quote(size: String) = MApiPerpsQuote(
        id = "quote",
        accountId = ACCOUNT_ID,
        assetId = ASSET.id,
        kind = PERPS_QUOTE_OPEN,
        side = MApiPerpsSide.LONG,
        leverage = 2,
        inputAmount = "100",
        collateral = "98",
        size = size,
        notional = "196",
        markPrice = "90000",
        paymentAmount = "100",
        bridgeFee = "0",
        expiresAt = 0,
        createdAt = 0
    )

    private fun assetsCacheReadFlag() =
        PerpsStore::class.java.getDeclaredField("isAssetsCacheRead").apply { isAccessible = true }

    private fun applicationContextField() =
        ApplicationContextHolder::class.java.getDeclaredField("applicationContext")
            .apply { isAccessible = true }

    companion object {
        private const val ACCOUNT_ID = "account"
        private val USDT = MApiPerpsDepositAsset(
            tokenId = "ton-usdt",
            symbol = "USDT",
            name = "Tether USD",
            decimals = 6,
            blockchain = "ton",
            priceUsd = 1.0,
            sources = listOf("route")
        )
        private val DIRECT = MApiPerpsDepositAsset(
            tokenId = "ton-usdt",
            symbol = "USDT",
            name = "Tether USD",
            decimals = 6,
            blockchain = "ton",
            priceUsd = 1.0,
            sources = listOf("nearIntents")
        )
        private val ROUTE = MApiPerpsQuoteRoute("ton-usdt", "USDT", 6, "50", emptyMap())
        private val INCREASE = FuturesQuoteResult(null, "PerpsBookUnavailable")
        private val RATES = mapOf("USD" to 1.0, "EUR" to 0.852335)
        private val ASSET = MApiPerpsListedAsset(
            id = "hyperliquid:hl:BTC",
            index = 0,
            name = "BTC",
            chain = "hyperliquid",
            provider = "hyperliquid",
            symbol = "BTC",
            szDecimals = 5,
            maxLeverage = 40
        )
        private val POSITION = MApiPerpsNativePosition(
            id = "position",
            assetId = ASSET.id,
            side = MApiPerpsSide.LONG,
            size = "0.01",
            collateral = "100",
            equity = "100",
            raw = MApiPerpsPosition(
                coin = "BTC",
                leverage = MApiPerpsLeverage("isolated", 10.0),
                marginUsed = "100",
                positionValue = "1000",
                returnOnEquity = "0",
                szi = "0.01",
                unrealizedPnl = "0"
            )
        )
    }
}
