package io.mywallet.app_air.uifutures.viewControllers.futures.helpers

import io.mywallet.app_air.uicomponents.helpers.toFuturesAmountString
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesFundsHint
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesOrderPrefill
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesEditPositionModel
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesPayment
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesQuoteResult
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.extraAuthUsages
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.futuresMinimumWithPayment
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.marginChanges
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.toFundsHint
import io.mywallet.app_air.uifutures.viewControllers.futuresOpen.FuturesOpenPositionModel
import io.mywallet.app_air.uifutures.viewControllers.initializeEmptyWalletStorage
import io.mywallet.app_air.uifutures.viewControllers.withPerpsCache
import io.mywallet.app_air.uiswap.screens.tokenTrade.TokenTradeAmountInput
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.localization.WLanguage
import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency.USD
import io.mywallet.app_air.walletbasecontext.theme.WColor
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
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN_REMOVAL
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.toRouteOrderRequest
import java.math.BigDecimal
import java.text.Bidi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FuturesFormattingTest {

    @Test
    fun coinAmountsHaveTheDigitsTheWalletShowsATokenOfTheirPriceWith() {
        // Four significant digits for a coin of $1,000 and more, as iOS and Classic show them
        assertEquals("0.02085 BTC", 0.02085.toCoinAmountString("BTC", 5, 100_000.0))
        assertEquals("1.2346 BTC", 1.23456.toCoinAmountString("BTC", 5, 100_000.0))
        // Cut down to the lots the market trades first
        assertEquals("0.4084 ETH", 0.408496.toCoinAmountString("ETH", 4, 2_448.0))
        assertEquals("12.34 SOL", 12.3456.toCoinAmountString("SOL", 2, 150.0))
        assertEquals("123 DOGE", 123.0.toCoinAmountString("DOGE", 0, 0.1))
        // Every digit of the lots without the price
        assertEquals("0.02085 BTC", 0.02085.toCoinAmountString("BTC", 5, null))
    }

    @Test
    fun emptyWalletOffersToBuyTheExactSdkShortfall() {
        val funding = MApiPerpsFundingRequirements(
            requiredUsdc = "10.2",
            requiredGasUsdc = "0.000001",
            requiredEth = "0",
            requiredEthUsd = "0",
            needsUsdc = true,
            needsEth = false,
            buyUsdc = "10.200001",
            usdcBalance = "0",
            ethBalance = "0"
        )
        val hint = funding.toFundsHint(isEditing = false)
        assertEquals(FuturesFundsHint.Action.BUY, hint?.action)
        assertEquals("10.200001", hint?.buyUsdc)
    }

    @Test
    fun returningFromReviewKeepsTheOpeningBudgetOnTheForm() {
        // The form takes its amount in the base currency, which the wallet's storage keeps
        initializeEmptyWalletStorage()
        val asset = MApiPerpsListedAsset(
            id = "ANT",
            index = 0,
            name = "ANT",
            chain = "hyperliquid",
            provider = "hyperliquid",
            symbol = "ANT",
            maxLeverage = 10
        )
        val model = FuturesOpenPositionModel(asset, MApiPerpsSide.LONG, "wallet")
        model.prefill(FuturesOrderPrefill(12.0, 2, null, isFromBalance = true))
        val quote = MApiPerpsQuote(
            id = "quote", accountId = "wallet", assetId = asset.id, kind = PERPS_QUOTE_OPEN,
            side = model.side, leverage = 2, inputAmount = "11.3798", collateral = "11.3798",
            size = "0.17", notional = "22.7596", markPrice = "133.88", paymentAmount = "11.3798",
            funding = PERPS_FUNDING_BALANCE, bridgeFee = "0", expiresAt = 2, createdAt = 1,
            openPayment = MApiPerpsQuote.OpenPayment(
                amount = "11.461734",
                transferAmount = "11.461734",
                balanceBudget = "12",
                breakdown = MApiPerpsQuote.OpenPayment.Breakdown(
                    feesUsdc = "0.081934",
                    remaining = "0.538266"
                )
            )
        )
        model.setEstimate(model.currentKey, FuturesQuoteResult(quote, null), fromReview = true)
        assertEquals(12.0, model.paymentAmount)
        assertEquals("11.461734", model.currentEstimate?.chargedAmount)
    }

    @Test
    fun switchingTabsKeepsTheAmountAndTheExactMargin() {
        withPerpsCache("perpsAssets", "[]") {
            val position = MApiPerpsNativePosition(
                id = "short",
                assetId = "SOL",
                side = MApiPerpsSide.SHORT,
                size = "0.37",
                collateral = "10.632673",
                equity = "11.632673",
                raw = MApiPerpsPosition(
                    coin = "SOL",
                    leverage = MApiPerpsLeverage("isolated", 2.0),
                    marginUsed = "11.632673",
                    positionValue = "21.37",
                    returnOnEquity = "0.094",
                    szi = "-0.37",
                    unrealizedPnl = "1"
                )
            )
            val model = FuturesEditPositionModel(position, "account")
            model.userEditedInput(TokenTradeAmountInput("16"))
            model.selectMargin(true)
            assertEquals("16", model.input.text)
            assertEquals("16", model.draft.amount)
            model.resetToCurrent()
            assertEquals("10.63", model.input.text)
            assertEquals(false, model.isChanged)
            assertEquals("10.632673", model.draft.amount)
            val token = MApiPerpsDepositAsset("ton:usdt", "USDT", "Tether", 6, "ton")
            model.userEditedInput(TokenTradeAmountInput("14"))
            model.setDepositAssets(listOf(token))
            model.selectDeposit(token)
            assertEquals(token.tokenId, model.draft.depositFrom?.tokenId)
            assertNull(model.draft.funding)
            model.userEditedInput(TokenTradeAmountInput("10.5"))
            assertEquals(false, model.canSelectFunding)
            assertNull(model.draft.depositFrom)
            model.updateBaseCurrency()
            assertEquals("10.5", model.input.text)
            model.selectMargin(false)
            assertEquals("10.5", model.input.text)
            assertEquals(10.5, model.targetMargin, 0.0)
            model.selectMargin(true)
            assertEquals("10.5", model.draft.amount)
            assertEquals(true, model.draft.marginTarget)
            assertEquals(PERPS_FUNDING_BALANCE, model.draft.funding)
            assertEquals(2, model.draft.leverage)

            // A withdrawal on another device must not turn our pending withdrawal into a deposit.
            model.refreshPosition(position.copy(collateral = "9"))
            assertEquals("9", model.input.text)
            assertEquals(false, model.isChanged)
            assertEquals(false, model.canReview)
            model.userEditedInput(TokenTradeAmountInput("8"))
            model.selectMargin(false)
            model.refreshPosition(position.copy(collateral = "7"))
            assertEquals("8", model.input.text)
            model.selectMargin(true)
            assertEquals("7", model.input.text)
            assertEquals(false, model.isChanged)

            // A late catalogue restores a retry's payment token on both tabs, whichever is open.
            val retry = FuturesEditPositionModel(position, "account")
            retry.prefill(FuturesOrderPrefill(16.0, 2, token.tokenId))
            retry.selectMargin(true)
            retry.setDepositAssets(listOf(token))
            assertEquals(token, retry.selectedDeposit)
            retry.selectMargin(false)
            assertEquals(token, retry.selectedDeposit)
            retry.selectFunding(true)
            retry.selectMargin(true)
            assertEquals(true, retry.isFundedFromBalance)
            retry.selectMargin(false)
            assertEquals(true, retry.isFundedFromBalance)
            assertNull(retry.selectedDeposit)
        }
    }

    @Test
    fun marginReviewSeparatesExactBalanceFromRoundedCollateral() {
        val quote = MApiPerpsQuote(
            id = "quote", accountId = "account", assetId = "SOL", kind = PERPS_QUOTE_MARGIN,
            side = MApiPerpsSide.SHORT, leverage = 2, inputAmount = "0.000001",
            collateral = "10.632673", previousCollateral = "10.632672",
            size = "0.37", notional = "21.37", markPrice = "57.91", paymentAmount = "0.000001",
            funding = PERPS_FUNDING_BALANCE,
            marginTopUp = MApiPerpsMarginEstimate("2.000001"),
            bridgeFee = "0", expiresAt = 2, createdAt = 1
        )
        val changes = quote.marginChanges(2, USD, rate = 1.0).toMap()
        assertEquals("2.000001 USDC → 2 USDC", changes["PerpsBalance"])
        assertEquals("\$10.63 → \$10.63", changes["Invested"])
        assertEquals("— → —", changes["Liquidation Price"])
        val wallet = quote.copy(funding = null, paymentAmount = "0.200001", bridgeFee = "0.2")
        assertNull(wallet.marginChanges(2, USD, rate = 1.0).toMap()["PerpsBalance"])
        val removal = quote.copy(kind = PERPS_QUOTE_MARGIN_REMOVAL)
        assertEquals(
            "2.000001 USDC → 2.000002 USDC",
            removal.marginChanges(2, USD, rate = 1.0).toMap()["PerpsBalance"]
        )
    }

    @Test
    fun marginReviewShowsTheOldValueBeforeTheNewOneInRightToLeftText() {
        val quote = quote(PERPS_QUOTE_MARGIN, MApiPerpsSide.LONG).copy(
            previousCollateral = "20",
            collateral = "25",
            paymentAmount = "5",
            liquidationPrice = "1300",
            estimatedLiquidationPrice = "1200"
        )
        val language = LocaleController::class.java.getDeclaredField("_activeLanguage")
            .apply { isAccessible = true }
        val previousLanguage = language.get(null)
        try {
            for (rtlLanguage in listOf(WLanguage.ARABIC, WLanguage.PERSIAN)) {
                language.set(null, rtlLanguage)
                val changes = quote.marginChanges(2, USD, rate = 1.0).toMap()
                for (key in listOf("Invested", "Liquidation Price")) {
                    val line = changes.getValue(key)
                    // A label's paragraph is right to left when no letter gives it a direction
                    val bidi = Bidi(line, Bidi.DIRECTION_DEFAULT_RIGHT_TO_LEFT)
                    val levels = line.indices
                        .filter { Character.getType(line[it]) != Character.FORMAT.toInt() }
                        .map { bidi.getLevelAt(it) }
                    // An odd level is right to left: with the arrow on one, "$20 → $25" reads "$25 → $20"
                    assertEquals(key, emptyList<Int>(), levels.filter { it % 2 == 1 })
                }
            }
        } finally {
            language.set(null, previousLanguage)
        }
    }

    @Test
    fun aMinimumPaidInAnotherTokenTellsWhatItCostsInThatToken() {
        // The field shows a minimum of $10.01 as €8.54, which comes to 3.128125 GRAM at $3.20, 33.3667 TRX at $0.30
        // and 0.0001001 BTC at $100,000, rounded up to about four significant digits and no less than cents
        val minimum = BigDecimal("10.01")
        assertEquals(
            "€8.54 (3.129 GRAM)",
            futuresMinimumWithPayment("€8.54", minimum, FuturesPayment("GRAM", 3.2))
        )
        assertEquals(
            "€8.54 (33.37 TRX)",
            futuresMinimumWithPayment("€8.54", minimum, FuturesPayment("TRX", 0.3))
        )
        assertEquals(
            "€8.54 (0.0001001 BTC)",
            futuresMinimumWithPayment("€8.54", minimum, FuturesPayment("BTC", 100_000.0))
        )
        assertEquals(
            "€8.54",
            futuresMinimumWithPayment("€8.54", minimum, FuturesPayment("USDC", 1.0))
        )
        assertEquals("€8.54", futuresMinimumWithPayment("€8.54", minimum, null))
    }

    @Test
    fun aMinimumSizeTellsWhatItsWholeLotsCostInThePayingToken() {
        // At $100,000 and 2x, $10.01 rounds up to 0.00021 BTC, which takes $10.50 or 3.28125 GRAM
        assertEquals(
            "0.00021 BTC (3.282 GRAM)",
            futuresMinimumWithPayment(
                "0.00021 BTC",
                BigDecimal("10.50"),
                FuturesPayment("GRAM", 3.2)
            )
        )
    }

    @Test
    fun positionAmountsKeepCentsAndSmallChanges() {
        assertEquals("\$10.68", 10.681503.toFuturesAmountString(currency = USD, rate = 1.0))
        assertEquals("\$10.7", 10.695.toFuturesAmountString(currency = USD, rate = 1.0))
        assertEquals("\$21.44", 21.4378.toFuturesAmountString(currency = USD, rate = 1.0))
        assertEquals("-\$0.0039", (-0.00391).toFuturesAmountString(currency = USD, rate = 1.0))
        assertEquals("\$0", 0.0.toFuturesAmountString(currency = USD, rate = 1.0))
    }

    @Test
    fun theFormReadsTheTokenItPaysWithShort() {
        fun form(amount: Double, tokenId: String, shouldRoundUsdc: Boolean = false) =
            amount.toFormPaymentText(tokenId, shouldRoundUsdc)

        assertEquals("27.66", form(27.655095, "ton:native"))
        assertEquals("0.012", form(0.012345, "ton:native"))
        assertEquals("0.000017", form(0.000016995, "bitcoin:native"))
        assertEquals("0.0₆39", form(0.000000391, "bitcoin:native"))
        assertEquals("1\u2006200", form(1200.0, "ton:native"))
        assertEquals("27.66 GRAM", 27.655095.toTokenPaymentText("GRAM"))
        assertEquals("11.97", form(11.969683, PERPS_PAYMENT_TOKEN_ID, shouldRoundUsdc = true))
        assertEquals("11.969683", form(11.969683, PERPS_PAYMENT_TOKEN_ID))
    }

    @Test
    fun paymentsAndFundingKeepMorePrecisionThanEstimates() {
        assertEquals("10 USDC", "10.00".budgetEstimate("USDC"))
        assertEquals("1.07 USDC", "1.065".budgetEstimate("USDC"))
        assertEquals("0.004 USDC", "0.004".budgetEstimate("USDC"))
        val fees = MApiPerpsQuote.OpenPayment.Breakdown(
            feesUsdc = "0.035",
            nativeFee = MApiPerpsQuote.OpenPayment.Fee("0.01872513", "GRAM")
        )
        assertEquals("0.04 USDC + 0.018725 GRAM", fees.feeEstimate("USDC"))
        assertEquals(
            "4.3 USDC",
            fees.copy(feesUsdc = "4.30359", nativeFee = null).feeEstimate("USDC")
        )
        assertEquals("—", fees.copy(feesUsdc = null).feeEstimate("USDC"))
        assertEquals("0.018725 GRAM", "0.01872513".toFuturesTokenEstimate("GRAM"))
        assertEquals("0.00000012346 ETH", "0.000000123455".toFuturesTokenEstimate("ETH"))
        assertEquals("0.228497 USDC", 0.228497.toUsdcString("USDC", isEstimated = false))
        assertEquals("0.23 USDC", 0.228497.toUsdcString("USDC", isEstimated = true))
        assertEquals(
            "-\$0.000267",
            (-0.000267).toFuturesFeeString(showPositiveSign = true, currency = USD, rate = 1.0)
        )
        assertEquals("\$0.00000039", 0.000000391.toFuturesFeeString(currency = USD, rate = 1.0))
    }

    @Test
    fun pricesRespectMarketPrecisionWithoutHidingTinyPrices() {
        assertEquals("\$57.911", 57.911324.toPriceString(2, USD, 1.0))
        assertEquals("\$57.91", 57.911324.toPriceString(4, USD, 1.0))
        assertEquals("\$0.00000012346", 0.000000123456.toPriceString(2, USD, 1.0))
    }

    @Test
    fun returnUsesTheExactRatioAndKeepsSmallChangesVisible() {
        assertEquals("0.2%", "0.002".toReturnPercentString())
        assertEquals("0.04%", "0.00035".toReturnPercentString())
        assertEquals("<0.01%", "-0.00004".toReturnPercentString())
        assertEquals("0%", "0".toReturnPercentString())
    }

    @Test
    fun changeShownAsZeroHasNoSignAndIsGrey() {
        assertEquals("0%" to WColor.SecondaryText, (-0.0027).toChangeText())
        assertEquals("0%" to WColor.SecondaryText, 0.0.toChangeText())
    }

    @Test
    fun changeShownAsNonZeroKeepsItsSignAndColour() {
        assertEquals("+2.5%" to WColor.Green, 2.5.toChangeText())
        assertEquals("-2.5%" to WColor.Red, (-2.5).toChangeText())
    }

    @Test
    fun slippageOffersShowItsPercent() {
        assertEquals(
            listOf("0.5%", "1%", "2%", "5%"),
            FUTURES_SLIPPAGE_OPTIONS.map { it.toSlippageString() }
        )
    }

    @Test
    fun slippageOfATradeShowsItsSignToTwoDecimals() {
        assertEquals("−0.12%", (-0.001234).toFillSlippageString())
        assertEquals("+0.15%", 0.0015.toFillSlippageString())
        assertEquals("−2.15%", (-0.0215).toFillSlippageString())
        assertEquals("0%", 0.00004.toFillSlippageString())
    }

    @Test
    fun aBuyAboveTheReviewedPriceAndASellBelowItSlipAgainstTheUser() {
        val open = quote("open", MApiPerpsSide.LONG)
        assertEquals(-0.005, open.fillSlippage(100.5)!!, 1e-9)
        assertEquals(0.005, open.fillSlippage(99.5)!!, 1e-9)
        val close = quote("close", MApiPerpsSide.LONG)
        assertEquals(-0.005, close.fillSlippage(99.5)!!, 1e-9)
        val shortReduce = quote("reduce", MApiPerpsSide.SHORT)
        assertEquals(-0.005, shortReduce.fillSlippage(100.5)!!, 1e-9)
    }

    @Test
    fun anOpenCountsFromTheBookPriceReviewShowsAndACloseFromTheMark() {
        val open = quote("open", MApiPerpsSide.LONG).copy(referencePrice = "101")
        assertEquals("101", open.reviewedPrice)
        assertNull(open.fillSlippage(101.0))
        val close = quote("close", MApiPerpsSide.LONG).copy(referencePrice = "99")
        assertEquals("100", close.reviewedPrice)
        assertEquals(-0.01, close.fillSlippage(99.0)!!, 1e-9)
    }

    @Test
    fun aRoutedOrderShowsThePriceItSendsAndReservesItsSecretReads() {
        val route = MApiPerpsQuoteRoute("ton-usdt", "USDT", 6, "50", emptyMap())
        val deposit = MApiPerpsSwapDepositQuote(
            tokenId = "toncoin",
            symbol = "GRAM",
            decimals = 9,
            blockchain = "ton",
            amountIn = "16",
            amountOut = "50"
        )
        for (kind in listOf("open", "increase")) {
            val direct = quote(kind, MApiPerpsSide.LONG)
                .copy(referencePrice = "101", swapDeposit = deposit)
            val routed = direct.copy(route = route)
            assertEquals("101", routed.reviewedPrice)
            assertEquals(routed.toRouteOrderRequest(route).price, routed.reviewedPrice)
            assertEquals("100", routed.copy(referencePrice = null).reviewedPrice)
            assertEquals(8, 1 + routed.extraAuthUsages)
            assertEquals(3, 1 + direct.extraAuthUsages)
            assertEquals(1, 1 + direct.copy(swapDeposit = null).extraAuthUsages)
        }
        assertEquals(
            "100",
            quote("increase", MApiPerpsSide.LONG).copy(referencePrice = "101").reviewedPrice
        )
    }

    @Test
    fun aTradeNearTheReviewedPriceOrAReviewWithoutSlippageShowsNone() {
        assertNull(quote("open", MApiPerpsSide.LONG).fillSlippage(100.04))
        // Exactly at the threshold it shows, as in the SDK, which a division in doubles misses
        assertEquals(-0.0005, quote("open", MApiPerpsSide.LONG).fillSlippage(100.05)!!, 0.0)
        assertNull(quote("open", MApiPerpsSide.LONG, slippage = null).fillSlippage(101.0))
        assertNull(quote("open", MApiPerpsSide.LONG).fillSlippage(null))
    }

    private fun quote(kind: String, side: MApiPerpsSide, slippage: Double? = 0.02) = MApiPerpsQuote(
        id = "quote",
        accountId = "account",
        assetId = "hyperliquid:hl:BTC",
        kind = kind,
        side = side,
        leverage = 2,
        inputAmount = "50",
        collateral = "50",
        size = "1",
        notional = "100",
        markPrice = "100",
        slippage = slippage,
        paymentAmount = "50",
        bridgeFee = "0",
        expiresAt = 0,
        createdAt = 0
    )
}
