package io.mywallet.app_air.walletcore.deeplink

import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.models.blockchain.getOfficialTokenIds
import io.mywallet.app_air.walletcore.moshi.IApiToken
import java.math.BigDecimal
import java.math.BigInteger

private val GRAM_TICKERS = setOf("gram", "ton", "toncoin")

/** The wallet a link acts for, which decides between the tokens that share a ticker */
class LinkWallet(
    val network: MBlockchainNetwork,
    val chains: Set<String>,
    val balances: Map<String, BigInteger>,
    val chainIndexes: Map<String, Int> = MBlockchain.supportedChainIndexes
)

/**
 * Finds the token that a link names by its ID, `{ticker}` or `{chain}:{ticker}`. Anyone can issue a token with a known
 * ticker, so an official token wins over a popular one, and a ticker that several other listed tokens share names none
 * of them. Until the catalogue loads, such a rival can be missing, so only an ID or an official token is found.
 */
fun <T : IApiToken> findLinkToken(
    identifier: String,
    tokens: Collection<T>,
    wallet: LinkWallet,
    isCatalogueLoaded: Boolean,
    isListed: (T) -> Boolean
): T? {
    val name = identifier.substringAfter(':')
    val chain = if (':' in identifier) identifier.substringBefore(':').lowercase() else null
    if (chain != null) tokens.firstOrNull { it.tokenId == "$chain:$name" }?.let { return it }

    val ticker = normalizeTicker(name).ifEmpty { return null }
    val namesakes = tokens.filter {
        (chain == null || it.chain == chain) && normalizeTicker(it.symbol.orEmpty()) == ticker
    }

    val officialTokenIds = getOfficialTokenIds(wallet.network)
    val official = namesakes.filter { it.tokenId in officialTokenIds }
    if (official.isNotEmpty()) return pickPreferredToken(official, wallet)
    if (!isCatalogueLoaded) return null

    val popular = namesakes.filter { it.isPopular == true }
    if (popular.isNotEmpty()) return pickPreferredToken(popular, wallet)

    return namesakes.filter(isListed).singleOrNull()
}

fun isGramTicker(ticker: String): Boolean = foldTicker(ticker) in GRAM_TICKERS

/** Returns null on a full tie: such tokens share a chain, so the ticker names neither of them */
private fun <T : IApiToken> pickPreferredToken(tokens: List<T>, wallet: LinkWallet): T? {
    // The candidates share a ticker, so their amounts compare without prices
    val preference = compareByDescending<T> {
        wallet.balances[it.tokenId]?.toBigDecimal(it.decimals) ?: BigDecimal.ZERO
    }
        .thenBy { it.chain !in wallet.chains }
        .thenBy { wallet.chainIndexes[it.chain] ?: Int.MAX_VALUE }
    val sorted = tokens.sortedWith(preference)

    return sorted.first().takeIf { sorted.size == 1 || preference.compare(it, sorted[1]) != 0 }
}

private fun normalizeTicker(value: String): String =
    if (isGramTicker(value)) GRAM_TICKERS.first() else foldTicker(value)

private fun foldTicker(value: String): String = value.replace('₮', 'T').trim().lowercase()
