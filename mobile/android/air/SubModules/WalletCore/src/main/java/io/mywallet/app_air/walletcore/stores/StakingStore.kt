package io.mywallet.app_air.walletcore.stores

import com.squareup.moshi.JsonAdapter
import com.squareup.moshi.Types
import io.mywallet.app_air.walletcontext.cacheStorage.WCacheStorage
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.MYCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.USDE_TOKEN_ID
import io.mywallet.app_air.walletcore.WalletCore.moshi
import io.mywallet.app_air.walletcore.WalletCore.notifyEvent
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.buildVirtualStakingTokenId
import io.mywallet.app_air.walletcore.models.MAssetsAndActivityData
import io.mywallet.app_air.walletcore.moshi.MUpdateStaking
import java.math.BigInteger
import java.util.concurrent.ConcurrentHashMap

object StakingStore : IStore {
    private var stakingData = ConcurrentHashMap<String, MUpdateStaking?>()

    private val cacheAdapter: JsonAdapter<List<MUpdateStaking>> by lazy {
        moshi.adapter(Types.newParameterizedType(List::class.java, MUpdateStaking::class.java))
    }

    fun loadCachedStates() {
        val accountIds = WGlobalStorage.accountIds()
        if (accountIds.isEmpty()) return
        stakingData.clear()
        for (account in accountIds) {
            WCacheStorage.getStakingData(account)?.let { updateString ->
                try {
                    // A key can also hold copies of other accounts' states, which may be stale or
                    // belong to removed accounts: only the key's own account is current
                    setStakingState(
                        cacheAdapter.fromJson(updateString)
                            ?.filter { it.accountId == account }
                            ?: emptyList()
                    )
                } catch (e: Throwable) {
                    e.printStackTrace()
                }
            }
        }
        notifyEvent(WalletEvent.StakingDataUpdated)
    }

    private fun setStakingState(stakingData: List<MUpdateStaking>) {
        stakingData.forEach {
            this.stakingData[it.accountId] = it
        }
    }

    fun setStakingState(accountId: String, stakingState: MUpdateStaking?) {
        val prevState = stakingData[accountId]

        if (stakingState != null) {
            stakingData[accountId] = stakingState
        } else {
            stakingData.remove(accountId)
        }

        WCacheStorage.setStakingData(
            accountId,
            stakingState?.let { cacheAdapter.toJson(listOf(it)) }
        )

        if (stakingState == null) {
            return
        }

        val prevBalances = mapOf(
            TONCOIN_TOKEN_ID to (prevState?.totalTonBalance ?: BigInteger.ZERO),
            MYCOIN_TOKEN_ID to (prevState?.totalMycoinBalance ?: BigInteger.ZERO),
            USDE_TOKEN_ID to (prevState?.totalUSDeBalance ?: BigInteger.ZERO)
        )
        val newBalances = mapOf(
            TONCOIN_TOKEN_ID to (stakingState.totalTonBalance ?: BigInteger.ZERO),
            MYCOIN_TOKEN_ID to (stakingState.totalMycoinBalance ?: BigInteger.ZERO),
            USDE_TOKEN_ID to (stakingState.totalUSDeBalance ?: BigInteger.ZERO)
        )

        // find new added stakings
        val newVirtualStakingTokenIds = newBalances
            .filter { (tokenId, balance) ->
                balance > BigInteger.ZERO && (
                    prevBalances[tokenId]
                        ?: BigInteger.ZERO
                    ) <= BigInteger.ZERO
            }
            .map { (tokenId, _) -> buildVirtualStakingTokenId(tokenId) }

        if (newVirtualStakingTokenIds.isEmpty()) {
            return
        }

        // new added stakings have to be placed on the top
        val data = MAssetsAndActivityData(accountId)
        val updatedPinned = (newVirtualStakingTokenIds + data.pinnedTokens)
            .distinct()
            .toMutableList()
        data.pinnedTokens = ArrayList(updatedPinned)

        if (AccountStore.activeAccountId == accountId) {
            AccountStore.updateAssetsAndActivityData(
                newValue = data,
                notify = false,
                saveToStorage = true
            )
        } else {
            WGlobalStorage.setAssetsAndActivityData(accountId, data.toJSON)
        }
    }

    fun getStakingState(accountId: String): MUpdateStaking? = stakingData[accountId]

    override fun wipeData() {
        clearCache()
    }

    override fun clearCache() {
        stakingData.clear()
    }
}
