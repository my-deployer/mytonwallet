package io.mywallet.app_air.uibrowser.search

import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.PerpsStore

internal object FuturesSearch {
    fun canRead(account: MAccount?): Boolean =
        ConfigStore.isFuturesEnabled && PerpsStore.perpsAddress(account) != null

    /** Delisted markets, as the Futures tab hides them, unless the account holds one. */
    fun isListed(asset: MApiPerpsListedAsset, heldAssetIds: Set<String>): Boolean =
        asset.isDelisted != true || asset.id in heldAssetIds

    fun trending(assets: Collection<MApiPerpsListedAsset>, limit: Int): List<String> =
        assets.asSequence()
            .map { it.id to it.volume24h }
            .filter { (_, volume) -> volume.isFinite() && volume > 0 }
            .sortedWith { a, b ->
                val byVolume = b.second.compareTo(a.second)
                if (byVolume != 0) byVolume else compareCodePoints(a.first, b.first)
            }
            .take(limit)
            .map { it.first }
            .toList()
}
