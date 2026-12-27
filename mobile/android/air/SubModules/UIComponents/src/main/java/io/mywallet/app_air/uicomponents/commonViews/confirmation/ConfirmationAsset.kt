package io.mywallet.app_air.uicomponents.commonViews.confirmation

import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.walletbasecontext.theme.ThemeManager
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.moshi.IApiToken

/** What an action moves, as its confirmation and its toast picture it */
sealed class ConfirmationAsset {
    data class Token(val token: IApiToken) : ConfirmationAsset()

    /** An NFT, or null for one a dapp names without its data */
    data class Nft(val nft: ApiNft?) : ConfirmationAsset()

    /** What a market trades, such as a Futures coin, round as a token */
    data class Market(val image: String?, val isRwaStock: Boolean) : ConfirmationAsset()

    /** Round as a token's icon, or rounded as an NFT's image */
    internal val isRound: Boolean
        get() = this !is Nft

    /**
     * The corner radius of the asset's picture on a square of [size]: half of it for a token, a stock's tile as its
     * icon draws it everywhere, and [nftRadius] for an NFT
     */
    internal fun cornerRadius(size: Float, nftRadius: Float): Float {
        val isStock = when (this) {
            is Token -> token.isRwaStock
            is Market -> isRwaStock
            is Nft -> false
        }
        return when {
            isStock -> size * Content.STOCK_TOKEN_CORNER_RADIUS_RATIO
            isRound -> size / 2f
            else -> nftRadius
        }
    }

    /** The picture filling the asset's square: a token's icon, an NFT's image or the picture of a missing one */
    internal val content: Content
        get() = when (this) {
            is Token -> Content.of(token, showChain = false)

            is Market -> image?.let { Content.ofIcon(it, isRwaStock) }
                ?: Content(Content.Image.Empty)

            is Nft -> (nft?.thumbnail ?: nft?.image)?.takeIf {
                it.isNotBlank()
            }?.let(Content::ofUrl)
                ?: Content(
                    Content.Image.Res(
                        if (ThemeManager.isDark) {
                            R.drawable.img_nft_no_image_dark
                        } else {
                            R.drawable.img_nft_no_image_light
                        }
                    )
                )
        }
}
