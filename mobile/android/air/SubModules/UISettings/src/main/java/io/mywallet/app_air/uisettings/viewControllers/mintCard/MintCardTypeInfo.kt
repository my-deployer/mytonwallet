package io.mywallet.app_air.uisettings.viewControllers.mintCard

import android.graphics.Color
import androidx.core.graphics.toColorInt
import io.mywallet.app_air.walletbasecontext.theme.DEFAULT_TINT_DARK
import io.mywallet.app_air.walletbasecontext.theme.DEFAULT_TINT_LIGHT
import io.mywallet.app_air.walletbasecontext.theme.ThemeManager.isDark
import io.mywallet.app_air.walletcore.moshi.ApiMyWalletCardType

enum class MintCardTypeInfo(
    val type: ApiMyWalletCardType,
    val tokenId: String,
    val displayNameKey: String
) {
    STANDARD(ApiMyWalletCardType.STANDARD, "standard", "Standard Card"),
    SILVER(ApiMyWalletCardType.SILVER, "silver", "Silver Card"),
    GOLD(ApiMyWalletCardType.GOLD, "gold", "Gold Card"),
    PLATINUM(ApiMyWalletCardType.PLATINUM, "platinum", "Platinum Card"),
    BLACK(ApiMyWalletCardType.BLACK, "black", "Black Card");

    companion object {
        val ordered = listOf(STANDARD, SILVER, GOLD, PLATINUM, BLACK)

        fun accentColor(type: ApiMyWalletCardType): Int = when (type) {
            ApiMyWalletCardType.STANDARD -> if (isDark) DEFAULT_TINT_DARK else DEFAULT_TINT_LIGHT

            ApiMyWalletCardType.SILVER -> "#929395".toColorInt()

            ApiMyWalletCardType.GOLD -> "#DF9B23".toColorInt()

            ApiMyWalletCardType.PLATINUM ->
                if (isDark) "#D7DEE9".toColorInt() else "#2A2C39".toColorInt()

            ApiMyWalletCardType.BLACK -> Color.WHITE
        }

        /** The card's glow, which rings the discount notice */
        fun glowColor(type: ApiMyWalletCardType): Int = when (type) {
            ApiMyWalletCardType.STANDARD -> "#5B82FF".toColorInt()
            ApiMyWalletCardType.SILVER -> "#9EA2A9".toColorInt()
            ApiMyWalletCardType.GOLD -> "#F0B13A".toColorInt()
            ApiMyWalletCardType.PLATINUM -> "#AAB6CC".toColorInt()
            ApiMyWalletCardType.BLACK -> Color.WHITE
        }
    }
}
