package io.mywallet.app_air.uicomponents.image

import com.facebook.drawee.drawable.ScalingUtils
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletcore.STAKE_TOKEN_ID
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.models.MTokenBalance
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.IApiToken
import io.mywallet.app_air.walletcore.stores.TokenStore

data class Content(
    val image: Image,
    val subImageRes: Int = 0,
    val subImageAnimation: Int = 0,

    val rounding: Rounding = Rounding.Default,
    val placeholder: Placeholder = Placeholder.Default,
    val scaleType: ScalingUtils.ScaleType = ScalingUtils.ScaleType.CENTER_CROP,
    val withBlackBackground: Boolean = false,
    /** Decoded size in px; 0 decodes the whole picture */
    val decodeSize: Int = 0
) {
    sealed class Image {
        data object Empty : Image()
        data class Url(val url: String) : Image()
        data class Res(val res: Int) : Image()
        data class Gradient(val key: String, val icon: Int) : Image()
    }

    sealed class Rounding {
        data object Default : Rounding()
        data object Round : Rounding()
        data class Radius(val radius: Float) : Rounding()

        data class RadiusRatio(val ratio: Float) : Rounding()
    }

    sealed class Placeholder {
        data object Default : Placeholder()
        data class Color(val color: WColor) : Placeholder()
        data class Initials(val text: String) : Placeholder()
        data object Dapp : Placeholder()
    }

    companion object {
        const val STOCK_TOKEN_CORNER_RADIUS_RATIO = 0.3f

        // Covers the largest icons: of a token over its page, and of a site in a category of Explore on a phone
        private const val ICON_SIZE = 84

        /** The SDK stands this blank GIF in for a TON Connect dApp without an icon (`BLANK_GIF_DATA_URL`) */
        private const val BLANK_DAPP_ICON_URL =
            "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=="

        private fun roundingFor(token: IApiToken): Rounding = roundingFor(token.isRwaStock)

        private fun roundingFor(isRwaStock: Boolean): Rounding = if (isRwaStock) {
            Rounding.RadiusRatio(STOCK_TOKEN_CORNER_RADIUS_RATIO)
        } else {
            Rounding.Default
        }

        fun of(token: IApiToken, showChain: Boolean): Content {
            val nativeIconId = token.mBlockchain?.nativeIcon ?: 0
            val rounding = roundingFor(token)

            return if (nativeIconId != 0 && token.isBlockchainNative) {
                Content(
                    image = Image.Res(nativeIconId),
                    subImageRes = 0,
                    rounding = rounding
                )
            } else if (token.isUsdt) {
                Content(
                    image = Image.Res(R.drawable.ic_coin_usdt_40),
                    subImageRes = if (showChain &&
                        !token.isAddonToken
                    ) {
                        token.mBlockchain?.icon ?: 0
                    } else {
                        0
                    },
                    rounding = rounding
                )
            } else {
                val image = token.image?.takeIf { it.isNotBlank() }
                Content(
                    image = if (image != null) Image.Url(image) else Image.Empty,
                    subImageRes = if (showChain &&
                        !token.isAddonToken
                    ) {
                        token.mBlockchain?.icon ?: 0
                    } else {
                        0
                    },
                    placeholder = Placeholder.Initials(tokenInitials(token.name, token.symbol)),
                    rounding = rounding,
                    withBlackBackground = token.isRwaStock,
                    decodeSize = iconDecodeSize()
                )
            }
        }

        fun of(
            tokenBalance: MTokenBalance,
            showChain: Boolean,
            showPercentBadge: Boolean = false
        ): Content? {
            val balanceToken = TokenStore.getToken(tokenBalance.token) ?: run {
                return null
            }
            val token =
                if (balanceToken.tokenId == STAKE_TOKEN_ID) {
                    TokenStore.getToken(TONCOIN_TOKEN_ID) ?: balanceToken
                } else {
                    balanceToken
                }
            val blockchain = token.mBlockchain
            val chainIconRes = blockchain?.icon ?: 0
            val isTonOrStake = token.tokenId == TONCOIN_TOKEN_ID || token.tokenId == STAKE_TOKEN_ID

            val mainImage: Image = when {
                showPercentBadge -> {
                    if (isTonOrStake) {
                        Image.Res(R.drawable.ic_token_gram)
                    } else {
                        Image.Url(token.image)
                    }
                }

                isTonOrStake -> Image.Res(R.drawable.ic_token_gram)

                token.image.isNotBlank() -> Image.Url(token.image)

                token.isUsdt -> Image.Res(R.drawable.ic_coin_usdt_40)

                chainIconRes != 0 && token.tokenId == blockchain?.nativeTokenId -> Image.Res(
                    chainIconRes
                )

                else -> Image.Empty
            }

            val finalSubImageRes = when {
                showPercentBadge -> R.drawable.ic_percent
                showChain && !token.isBlockchainNative -> chainIconRes
                else -> 0
            }

            val placeholder = when (mainImage) {
                is Image.Url, is Image.Empty ->
                    Placeholder.Initials(tokenInitials(token.name, token.symbol))

                else -> Placeholder.Default
            }

            return Content(
                image = mainImage,
                subImageRes = finalSubImageRes,
                placeholder = placeholder,
                rounding = roundingFor(token),
                withBlackBackground = token.isRwaStock,
                decodeSize = iconDecodeSize()
            )
        }

        fun tokenInitials(name: String?, symbol: String?): String {
            val source =
                name?.takeIf { it.isNotBlank() } ?: symbol?.takeIf { it.isNotBlank() } ?: return "?"
            val parts = source.split("[^\\p{L}\\p{N}]+".toRegex()).filter { it.isNotEmpty() }
            return when {
                parts.size >= 2 ->
                    parts.take(2).joinToString("") { it.first().toString() }.uppercase()

                parts.isNotEmpty() -> parts.first().take(2).uppercase()

                else -> "?"
            }
        }

        fun chain(chain: MBlockchain) = Content(image = Image.Res(chain.icon))

        /** A dApp's icon, with the generic dApp icon while it has none or the icon can't be shown; see [ofIcon] */
        fun ofDapp(iconUrl: String?): Content = Content(
            image = iconUrl?.trim()
                ?.takeIf { it.isNotEmpty() && it != BLANK_DAPP_ICON_URL }
                ?.let { Image.Url(it) }
                ?: Image.Empty,
            placeholder = Placeholder.Dapp,
            decodeSize = iconDecodeSize()
        )

        /**
         * An icon decoded near the size it shows at, as the picture of a token, a site or an event may be many times
         * larger. All icons share one decoded size, so that one shown before shows at once on another screen; only an icon
         * larger than [ICON_SIZE] passes its [shownSize], in px
         */
        fun ofIcon(url: String, isRwaStock: Boolean = false, shownSize: Int = 0): Content =
            ofUrl(url, isRwaStock).copy(decodeSize = iconDecodeSize(shownSize))

        // The decoder may return a picture a quarter smaller than asked for
        private fun iconDecodeSize(shownSize: Int = 0): Int = maxOf(ICON_SIZE.dp, shownSize) * 4 / 3

        fun ofUrl(url: String, isRwaStock: Boolean = false): Content = Content(
            image = Image.Url(url),
            rounding = roundingFor(isRwaStock),
            withBlackBackground = isRwaStock
        )
    }
}
