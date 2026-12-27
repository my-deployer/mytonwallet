package io.mywallet.app_air.uicomponents.commonViews

import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcore.moshi.ApiMyWalletCardBorderShineType
import io.mywallet.app_air.walletcore.moshi.ApiMyWalletCardTextType
import io.mywallet.app_air.walletcore.moshi.ApiMyWalletCardType
import io.mywallet.app_air.walletcore.moshi.ApiNft

internal data class CardMotionProfile(
    val custom: Boolean,
    val gramwallet: Boolean,
    val material: Int,
    val intensity: Float,
    val black: Boolean,
    val restAngle: Float,
    val contrastLight: Boolean?
) {
    companion object {
        fun from(nft: ApiNft?): CardMotionProfile {
            val custom = nft?.isMyWalletCard == true
            val type = nft?.metadata?.mtwCardType
            val material = when (type) {
                ApiMyWalletCardType.BLACK -> 2

                ApiMyWalletCardType.SILVER,
                ApiMyWalletCardType.GOLD,
                ApiMyWalletCardType.PLATINUM -> 1

                else -> 0
            }
            val gramwallet = nft == null && ApplicationContextHolder.isGramWallet
            val intensity = when {
                gramwallet -> 0f
                !custom -> .28f
                type == ApiMyWalletCardType.BLACK -> .22f
                type == ApiMyWalletCardType.PLATINUM -> .22f
                type == ApiMyWalletCardType.GOLD -> .48f
                else -> .62f
            }
            val angle = if (material != 0) {
                -45f
            } else {
                when (nft?.metadata?.mtwCardBorderShineType) {
                    ApiMyWalletCardBorderShineType.UP -> -80f
                    ApiMyWalletCardBorderShineType.DOWN -> 70f
                    ApiMyWalletCardBorderShineType.LEFT -> -190f
                    ApiMyWalletCardBorderShineType.RIGHT -> 10f
                    else -> -45f
                }
            }
            return CardMotionProfile(
                custom,
                gramwallet,
                material,
                intensity,
                type == ApiMyWalletCardType.BLACK,
                angle,
                if (custom &&
                    material == 0
                ) {
                    nft?.metadata?.mtwCardTextType == ApiMyWalletCardTextType.DARK
                } else {
                    null
                }
            )
        }
    }
}
