package io.mywallet.app_air.uibrowser.search

import io.mywallet.app_air.walletcore.helpers.TokenNameHelper
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.models.MTokenBalance
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.IApiToken
import io.mywallet.app_air.walletcore.moshi.MApiSwapAsset
import java.math.BigInteger
import java.util.Objects
import java.util.concurrent.ConcurrentHashMap

/**
 * The tokens as the search matches them. The catalogue and the swap list can describe one token in different ways, and it
 * is found by either of them. Preparing a token's fields costs far more than matching them, and every keystroke matches
 * the whole catalogue, so they are kept until a searchable value of the token changes.
 */
internal object TokenSearchDocuments {
    private class CachedFields(val sourceHash: Int, val fields: List<PreparedSearchField>)

    private val fieldsByTokenId = ConcurrentHashMap<String, CachedFields>()

    fun warmUp(token: MToken, swapAsset: IApiToken?, usesLocalizedNames: Boolean) {
        fields(token, swapAsset, usesLocalizedNames)
    }

    fun document(
        token: MToken,
        swapAsset: MApiSwapAsset?,
        balance: BigInteger,
        isTracked: Boolean,
        stablecoinTokenIds: Set<String>,
        usesLocalizedNames: Boolean
    ): IndexedSearchDocument {
        val fields = fields(token, swapAsset, usesLocalizedNames)
        return IndexedSearchDocument(SearchEntityKind.TOKEN, fields) {
            val tokenBalance = MTokenBalance.fromParameters(token, balance)
            val chainOrder = MBlockchain.supportedChainIndexes[token.chain]
            SearchDocument(
                id = token.tokenId,
                kind = SearchEntityKind.TOKEN,
                fields = fields.map { it.field },
                signals = SearchSignals(
                    traits = buildSet {
                        if (balance.signum() > 0) add(SearchTrait.HELD)
                        if (isTracked) add(SearchTrait.TRACKED)
                        if (isPopular(token, swapAsset)) add(SearchTrait.POPULAR)
                        if (isPriced(token.priceUsd, swapAsset)) add(SearchTrait.HAS_MARKET_PRICE)
                    },
                    baseCurrencyValue = tokenBalance.toBaseCurrency
                        ?: tokenBalance.toUsdBaseCurrency
                        ?: 0.0,
                    stablecoinChainOrder =
                        chainOrder.takeIf { token.tokenId in stablecoinTokenIds },
                    nativeCoinChainOrder =
                        chainOrder.takeIf { token.isBlockchainNative }
                ),
                payload = SearchTarget.Token(tokenBalance)
            )
        }
    }

    fun isPopular(token: IApiToken, swapAsset: IApiToken?): Boolean =
        token.isPopular == true || swapAsset?.isPopular == true

    fun isPriced(cataloguePrice: Double, swapAsset: MApiSwapAsset?): Boolean =
        listOf(cataloguePrice, swapAsset?.priceUsd ?: 0.0).any { it.isFinite() && it > 0 }

    private fun fields(
        token: MToken,
        swapAsset: IApiToken?,
        usesLocalizedNames: Boolean
    ): List<PreparedSearchField> {
        val sourceHash =
            Objects.hash(searchableHash(token), searchableHash(swapAsset), usesLocalizedNames)
        fieldsByTokenId[token.tokenId]?.takeIf { it.sourceHash == sourceHash }
            ?.let { return it.fields }
        return buildFields(token, swapAsset, usesLocalizedNames).map(::PreparedSearchField)
            .also { fieldsByTokenId[token.tokenId] = CachedFields(sourceHash, it) }
    }

    private fun searchableHash(token: IApiToken?): Int = Objects.hash(
        token?.name,
        token?.localizedName,
        token?.symbol,
        token?.label,
        token?.chain,
        token?.tokenAddress,
        token?.keywords
    )

    fun buildFields(
        token: IApiToken,
        swapAsset: IApiToken?,
        usesLocalizedNames: Boolean
    ): List<SearchField> {
        // As the token's row names it
        val title = token.localizedName?.takeIf { usesLocalizedNames }
            ?: token.name?.takeIf { token.isRwaStock }
                ?.let { TokenNameHelper.strippingRwaLabel(it, token.label) }
            ?: token.name.orEmpty()
        val sources = listOfNotNull(token, swapAsset)
        val names = sources.flatMap { listOfNotNull(it.name, it.localizedName) }.distinct() - title
        return listOf(SearchField(title, SearchFieldKind.TITLE)) +
            names.map { SearchField(it, SearchFieldKind.ALIAS, isAssetName = true) } +
            sources.flatMap(::otherFields).distinct()
    }

    private fun otherFields(token: IApiToken): List<SearchField> = buildList {
        token.label?.let { add(SearchField(it, SearchFieldKind.ALIAS)) }
        token.symbol?.let { add(SearchField(it, SearchFieldKind.SYMBOL)) }
        add(SearchField(token.tokenId, SearchFieldKind.IDENTIFIER))
        token.tokenAddress?.let { add(SearchField(it, SearchFieldKind.ADDRESS)) }
        // A chain's name asks for its coin, and only then for what else is on the chain
        val chainFieldKind =
            if (token.isBlockchainNative) SearchFieldKind.ALIAS else SearchFieldKind.KEYWORD
        token.mBlockchain?.let { add(SearchField(it.displayName, chainFieldKind)) }
        token.chain?.let { add(SearchField(it, chainFieldKind)) }
        token.keywords?.forEach { add(SearchField(it, SearchFieldKind.KEYWORD)) }
    }
}
