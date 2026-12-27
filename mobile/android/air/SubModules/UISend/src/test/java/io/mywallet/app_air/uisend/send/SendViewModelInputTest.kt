package io.mywallet.app_air.uisend.send

import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.models.AccountMfa
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiTokenWithPrice
import io.mywallet.app_air.walletcore.moshi.IApiToken
import java.math.BigDecimal
import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SendViewModelInputTest {

    @Test
    fun maxKeepsExactTokenAmountInBaseCurrencyMode() {
        val maxAmount = BigInteger("123456789")
        val equivalent = SendViewModel.InputStateRaw(
            tokenId = "test",
            amount = "0.123456789",
            amountInBaseCurrency = "0.01",
            fiatMode = true,
            isMax = true
        ).resolveAmountEquivalent(
            tokenPrice = BigDecimal("3"),
            token = token(),
            baseCurrency = MBaseCurrency.USD
        )

        assertEquals(maxAmount, equivalent.tokenAmount.amountInteger)
    }

    @Test
    fun baseCurrencyInputRemainsSourceInTokenMode() {
        val input = SendViewModel.InputStateRaw(
            tokenId = "test",
            amountInBaseCurrency = "0.2",
            fiatMode = true,
            amountSource = SendViewModel.AmountSource.BASE_CURRENCY
        )

        val equivalent = input.resolveAmountEquivalent(
            tokenPrice = BigDecimal("3"),
            token = token(),
            baseCurrency = MBaseCurrency.USD
        )

        assertEquals(BigInteger("66666666"), equivalent.tokenAmount.amountInteger)
        val equivalentAtNewPrice = input.resolveAmountEquivalent(
            tokenPrice = BigDecimal("6"),
            token = token(),
            baseCurrency = MBaseCurrency.USD
        )
        assertEquals(BigInteger("33333333"), equivalentAtNewPrice.tokenAmount.amountInteger)

        val tokenModeInput = input.updateOtherAmount(equivalentAtNewPrice).copy(fiatMode = false)
        assertEquals("0.033333333", tokenModeInput.displayedAmount)
        val restoredBaseCurrencyInput = tokenModeInput.copy(fiatMode = true)
        assertEquals("0.2", restoredBaseCurrencyInput.displayedAmount)

        val snapshottedEquivalentAtNewPrice =
            tokenModeInput.resolveAmountEquivalent(
                tokenPrice = BigDecimal("12"),
                token = token(),
                baseCurrency = MBaseCurrency.USD
            )
        assertEquals(
            BigInteger("33333333"),
            snapshottedEquivalentAtNewPrice.tokenAmount.amountInteger
        )
        assertEquals(
            BigInteger("20"),
            snapshottedEquivalentAtNewPrice.currencyAmount.amountInteger
        )
    }

    @Test
    fun tokenInputRemainsSourceInBaseCurrencyMode() {
        val input = SendViewModel.InputStateRaw(
            tokenId = "test",
            amount = "0.2",
            fiatMode = false
        )

        val equivalent = input.resolveAmountEquivalent(
            tokenPrice = BigDecimal("3"),
            token = token(),
            baseCurrency = MBaseCurrency.USD
        )

        assertEquals(BigInteger("200000000"), equivalent.tokenAmount.amountInteger)
        val equivalentAtNewPrice = input.resolveAmountEquivalent(
            tokenPrice = BigDecimal("6"),
            token = token(),
            baseCurrency = MBaseCurrency.USD
        )
        assertEquals(
            BigInteger("120"),
            equivalentAtNewPrice.currencyAmount.amountInteger
        )

        val baseCurrencyModeInput = input.updateOtherAmount(
            equivalentAtNewPrice
        ).copy(fiatMode = true)
        assertEquals("1.2", baseCurrencyModeInput.displayedAmount)
        assertEquals("0.2", baseCurrencyModeInput.copy(fiatMode = false).displayedAmount)

        val snapshottedEquivalentAtNewPrice = baseCurrencyModeInput.resolveAmountEquivalent(
            tokenPrice = BigDecimal("9"),
            token = token(),
            baseCurrency = MBaseCurrency.USD
        )
        assertEquals(
            BigInteger("120"),
            snapshottedEquivalentAtNewPrice.currencyAmount.amountInteger
        )
    }

    @Test
    fun chainChangeUsesSelectedWalletAddressForNewChain() {
        val account = account(
            mapOf(
                "ton" to "ton-address",
                "ethereum" to "ethereum-address"
            )
        )

        val destination = SendViewModel.resolveDestinationForChainChange(
            destination = "ton-address",
            previousChain = "ton",
            nextChain = "ethereum",
            accounts = listOf(account)
        )

        assertEquals("ethereum-address", destination)
    }

    @Test
    fun chainChangeUsesExactSelectedWalletWhenAddressesAreShared() {
        val firstAccount = account(
            accountId = "first-account",
            name = "First Wallet",
            addresses = mapOf(
                "ton" to "shared-ton-address",
                "ethereum" to "first-ethereum-address"
            )
        )
        val secondAccount = account(
            accountId = "second-account",
            name = "Second Wallet",
            addresses = mapOf(
                "ton" to "shared-ton-address",
                "ethereum" to "second-ethereum-address"
            )
        )

        val destination = SendViewModel.resolveDestinationForChainChange(
            destination = "shared-ton-address",
            destinationAccountId = "second-account",
            previousChain = "ton",
            nextChain = "ethereum",
            accounts = listOf(firstAccount, secondAccount)
        )

        assertEquals("second-ethereum-address", destination)
        assertEquals(
            "second-account",
            SendViewModel.findDestinationAccount(
                destination = "shared-ton-address",
                chain = "ton",
                preferredAccountId = "second-account",
                accounts = listOf(firstAccount, secondAccount)
            )?.accountId
        )
    }

    @Test
    fun accountLookupDoesNotFallbackWhenSelectedWalletDoesNotMatch() {
        val account = account(
            accountId = "first-account",
            addresses = mapOf("ton" to "shared-ton-address")
        )

        assertNull(
            SendViewModel.findDestinationAccount(
                destination = "shared-ton-address",
                chain = "ton",
                preferredAccountId = "second-account",
                accounts = listOf(account)
            )
        )
    }

    @Test
    fun chainChangeKeepsRecipientWhenItIsNotAnotherWallet() {
        val destination = SendViewModel.resolveDestinationForChainChange(
            destination = "external-address",
            previousChain = "ton",
            nextChain = "ethereum",
            accounts = listOf(account(mapOf("ton" to "ton-address")))
        )

        assertEquals("external-address", destination)
    }

    @Test
    fun chainChangeKeepsRecipientWhenWalletDoesNotSupportNewChain() {
        val destination = SendViewModel.resolveDestinationForChainChange(
            destination = "ton-address",
            previousChain = "ton",
            nextChain = "ethereum",
            accounts = listOf(account(mapOf("ton" to "ton-address")))
        )

        assertEquals("ton-address", destination)
    }

    // With the check off, Max of 3 TON is broadcast once 1 nanoton arrives after review: the SDK then adds the fee of
    // 0.00105 TON to the amount, which the balance no longer covers. No E2E case can change the balance during review.
    @Test
    fun tonMaxKeepsTheFeeCheckAtSubmission() {
        val preparation = SendViewModel.transferPreparation(
            tonDraft(isMax = true),
            enclaveToken = ""
        )

        val options = (preparation as SendViewModel.TransferPreparation.Ready).options
        assertEquals(BigInteger("3000000000"), options.amount)
        assertEquals(false, options.isAmountExact)
        assertEquals(false, options.noFeeCheck)
    }

    // Without the SDK's refill fee a typed whole balance of a two-factor wallet keeps Continue disabled, and no E2E
    // wallet has two-factor protection to catch it
    @Test
    fun typedWholeBalanceOfTwoFactorTonWalletIsPricedAsNotExact() {
        val balance = BigInteger("1001464057")
        val twoFactorWallet = account(mapOf("ton" to "ton-address"), mfaAddress = "mfa-extension")
        fun isDraftExact(
            input: SendViewModel.InputStateRaw,
            account: MAccount = twoFactorWallet,
            chain: String = "ton",
            isNativeToken: Boolean = true,
            amount: BigInteger = balance
        ) = SendViewModel.isDraftAmountExact(
            input = input,
            chain = chain,
            isNativeToken = isNativeToken,
            amount = amount,
            balance = balance,
            account = account
        )
        val typed = SendViewModel.InputStateRaw(amount = "1.001464057")

        assertFalse(isDraftExact(typed))
        assertTrue(isDraftExact(typed, account = account(mapOf("ton" to "ton-address"))))
        assertTrue(isDraftExact(typed.copy(comment = "note")))
        assertTrue(isDraftExact(typed.copy(stateInit = "te6cckEBAQEAAgAAAEysuc0=")))
        assertTrue(isDraftExact(typed, chain = "bitcoin"))
        assertTrue(isDraftExact(typed, isNativeToken = false))
        assertTrue(isDraftExact(typed, amount = balance - BigInteger.ONE))
        assertTrue(isDraftExact(typed.copy(isAmountExact = true)))
        assertFalse(
            isDraftExact(typed.copy(isMax = true), account = account(mapOf("ton" to "ton-address")))
        )
    }

    private fun tonDraft(isMax: Boolean): SendViewModel.DraftResult.Result {
        val ton = ApiTokenWithPrice(
            name = "Toncoin",
            symbol = "TON",
            tokenId = TONCOIN_TOKEN_ID,
            decimals = 9,
            chain = "ton",
            priceUsd = null,
            percentChange24h = null
        )
        val request = SendViewModel.InputStateFull.Complete(
            wallet = SendViewModel.CurrentWalletState(
                accountId = "account-id",
                balances = mapOf(TONCOIN_TOKEN_ID to BigInteger("3000000000"))
            ),
            input = SendViewModel.InputStateRaw(
                destination = "recipient-address",
                amount = "3",
                isMax = isMax
            ),
            token = ton,
            chain = MBlockchain.ton,
            tokenNative = ton,
            baseCurrency = MBaseCurrency.USD
        )
        return SendViewModel.DraftResult.Result(
            request = request,
            fee = BigInteger("1050000"),
            addressName = null,
            isScam = null,
            resolvedAddress = "recipient-address",
            isToAddressNew = null,
            isBounceable = null,
            isMemoRequired = null,
            diesel = null,
            dieselAmount = null,
            explainedFee = null,
            showingFee = null,
            maxToSend = null,
            dieselStatus = null
        )
    }

    private fun token() = object : IApiToken {
        override val tokenId = "test"
        override val decimals = 9
        override val name: String? = "Test"
        override val symbol: String? = "TEST"
        override val chain: String? = null
        override val tokenAddress: String? = null
        override val image: String? = null
        override val isPopular: Boolean? = null
        override val keywords: List<String>? = null
    }

    private fun account(
        addresses: Map<String, String>,
        accountId: String = "account-id",
        name: String = "Wallet",
        mfaAddress: String? = null
    ) = MAccount(
        accountId = accountId,
        byChain = addresses.mapValues { (chain, address) ->
            MAccount.AccountChain(
                address = address,
                mfa = mfaAddress?.takeIf { chain == "ton" }?.let { AccountMfa(it) }
            )
        },
        name = name,
        accountType = MAccount.AccountType.MNEMONIC,
        importedAt = null,
        isTemporary = false
    )
}
