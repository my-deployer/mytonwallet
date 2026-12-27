package io.mywallet.app_air.walletcore.deeplink

import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.ARBITRUM_TOKEN_ID
import io.mywallet.app_air.walletcore.BASE_TOKEN_ID
import io.mywallet.app_air.walletcore.ETH_TOKEN_ID
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.TON_USDT_TESTNET_TOKEN_ID
import io.mywallet.app_air.walletcore.TON_USDT_TOKEN_ID
import io.mywallet.app_air.walletcore.TRON_USDT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.MApiSwapAsset
import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LinkTokenResolverTest {
    private val gram = token(TONCOIN_TOKEN_ID, "GRAM", decimals = 9)
    private val tonUsdt = token(TON_USDT_TOKEN_ID, "USD₮")
    private val tronUsdt = token(TRON_USDT_TOKEN_ID, "USDT")
    private val fakeUsdt = token("ton:FAKE", "USDT", isPopular = true)
    private val tonDogs = token("ton:DOGS", "DOGS")
    private val baseDogs = token("base:DOGS", "DOGS")

    @Test
    fun namesTheNativeCoinOfTonByEachOfItsNames() {
        for (name in listOf("gram", "GRAM", "ton", "toncoin", "ton:gram", "TON:native")) {
            assertEquals(name, gram, find(name, listOf(tronUsdt, gram)))
        }
    }

    @Test
    fun neverNamesALookAlikeOfAnOfficialToken() {
        val tokens = listOf(fakeUsdt, tonUsdt)
        val balances = mapOf(fakeUsdt.tokenId to 900_000_000_000)

        for (name in listOf("usdt", "USD₮", "ton:usdt")) {
            assertEquals(name, tonUsdt, find(name, tokens, balances))
        }

        val polygonUsdc = token("polygon:0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", "USDC")
        val fakeUsdc = token("polygon:0x01", "USDC", isPopular = true)
        assertEquals(polygonUsdc, find("polygon:usdc", listOf(fakeUsdc, polygonUsdc)))
    }

    @Test
    fun namesTheTokenTheWalletHoldsTheMostOfInTokens() {
        val bnbUsdt = token("bnb:0x55d398326f99059fF775485246999027B3197955", "USDT", decimals = 18)
        val tokens = listOf(tonUsdt, tronUsdt, bnbUsdt)
        val balances = mapOf(
            tonUsdt.tokenId to 1_000_000L,
            tronUsdt.tokenId to 7_000_000L,
            bnbUsdt.tokenId to 6_000_000_000_000_000_000L
        )

        assertEquals(tronUsdt, find("usdt", tokens, balances))
        assertEquals(tonUsdt, find("ton:usdt", tokens, balances))
        assertNull(find("solana:usdt", tokens, balances))
    }

    @Test
    fun prefersAChainOfTheWalletThenTheChainOrder() {
        val tokens = listOf(ARBITRUM_TOKEN_ID, BASE_TOKEN_ID, ETH_TOKEN_ID).map {
            token(it, "ETH", decimals = 18)
        }

        assertEquals(ETH_TOKEN_ID, find("eth", tokens)?.tokenId)
        assertEquals(
            BASE_TOKEN_ID,
            find("eth", tokens, chains = setOf("arbitrum", "base"))?.tokenId
        )
    }

    @Test
    fun refusesATickerThatSeveralTokensClaimEqually() {
        assertEquals(baseDogs, find("dogs", listOf(baseDogs)))
        val balances = mapOf(baseDogs.tokenId to 1_000L)
        assertNull(find("dogs", listOf(tonDogs, baseDogs), balances))
        assertEquals(tonDogs, find(tonDogs.tokenId, listOf(tonDogs, baseDogs), balances))

        val popularDogs = tonDogs.copy(isPopular = true)
        assertEquals(popularDogs, find("dogs", listOf(popularDogs, baseDogs), balances))
        val sameChainDogs = popularDogs.copy(tokenId = "ton:DOGS2")
        assertNull(find("dogs", listOf(popularDogs, sameChainDogs)))
        assertNull(find("ton:", listOf(token("ton:BLANK", ""))))
    }

    @Test
    fun findsATokenThatOnlyTheWalletKnowsByItsIdAlone() {
        val balances = mapOf(tonDogs.tokenId to 1_000L)

        assertNull(find("dogs", listOf(tonDogs), balances, isListed = false))
        assertNull(find("ton:dogs", listOf(tonDogs), balances, isListed = false))
        assertEquals(tonDogs, find("ton:DOGS", listOf(tonDogs), balances, isListed = false))
    }

    @Test
    fun findsOnlyAnIdOrAnOfficialTokenBeforeTheCatalogueLoads() {
        val tokens = listOf(tonUsdt, fakeUsdt, tonDogs, baseDogs.copy(isPopular = true))

        assertEquals(tonUsdt, find("usdt", tokens, isCatalogueLoaded = false))
        assertEquals(tonDogs, find(tonDogs.tokenId, tokens, isCatalogueLoaded = false))
        assertNull(find("dogs", tokens, isCatalogueLoaded = false))
    }

    @Test
    fun takesTheStablecoinOfTheNetworkOfTheWallet() {
        val testnetUsdt = token(TON_USDT_TESTNET_TOKEN_ID, "USD₮")
        val tokens = listOf(tonUsdt, testnetUsdt)

        assertEquals(tonUsdt, find("ton:usdt", tokens))
        assertEquals(
            testnetUsdt,
            find("ton:usdt", tokens, network = MBlockchainNetwork.TESTNET)
        )
    }

    private fun find(
        identifier: String,
        tokens: List<MApiSwapAsset>,
        balances: Map<String, Long> = emptyMap(),
        chains: Set<String> = CHAIN_INDEXES.keys,
        network: MBlockchainNetwork = MBlockchainNetwork.MAINNET,
        isCatalogueLoaded: Boolean = true,
        isListed: Boolean = true
    ) = findLinkToken(
        identifier,
        tokens,
        LinkWallet(
            network,
            chains,
            balances.mapValues {
                BigInteger.valueOf(it.value)
            },
            CHAIN_INDEXES
        ),
        isCatalogueLoaded
    ) { isListed }

    private fun token(
        tokenId: String,
        symbol: String,
        decimals: Int = 6,
        isPopular: Boolean = false
    ) = MApiSwapAsset(
        tokenId = tokenId,
        symbol = symbol,
        chain = tokenId.substringBefore(':'),
        decimals = decimals,
        isPopular = isPopular
    )

    private companion object {
        val CHAIN_INDEXES =
            listOf("ethereum", "solana", "ton", "tron", "bnb", "base", "arbitrum", "polygon")
                .withIndex().associate { (index, chain) -> chain to index }
    }
}
