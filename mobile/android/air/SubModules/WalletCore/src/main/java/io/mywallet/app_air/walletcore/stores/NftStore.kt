package io.mywallet.app_air.walletcore.stores

import android.os.Handler
import android.os.Looper
import com.squareup.moshi.JsonReader
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletcontext.WalletContextManager
import io.mywallet.app_air.walletcontext.cacheStorage.WCacheStorage
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.models.MCollectionTab
import io.mywallet.app_air.walletcontext.utils.ensureMainThread
import io.mywallet.app_air.walletcore.MYWALLET_CARDS_COLLECTION
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.helpers.shouldHideNft
import io.mywallet.app_air.walletcore.models.MCollectionTabToShow
import io.mywallet.app_air.walletcore.models.NftCollection
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import okio.Buffer
import org.json.JSONArray

internal fun mergeIncomingNft(current: List<ApiNft>?, nft: ApiNft): MutableList<ApiNft> {
    val index = current?.indexOfFirst { it.address == nft.address } ?: -1
    return when {
        current == null -> mutableListOf(nft)
        index > -1 -> current.toMutableList().also { it[index] = nft }
        else -> current.toMutableList().also { it.add(0, nft) }
    }
}

object NftStore : IStore {
    private var cacheExecutor = Executors.newSingleThreadExecutor()
    private var collectionsPreloadExecutor = Executors.newSingleThreadExecutor()

    private val cachedNftCollections = ConcurrentHashMap<String, List<MCollectionTabToShow>>()
    private val preloadingCollections = ConcurrentHashMap.newKeySet<String>()
    private val cachedHasHiddenNfts = ConcurrentHashMap<String, Boolean>()
    private val cachedHasUnverifiedNfts = ConcurrentHashMap<String, Boolean>()
    private val ignoredExpiringAddressesByAccount = ConcurrentHashMap<String, MutableSet<String>>()

    private val walletCards = ConcurrentHashMap<String, ApiUpdate.ApiUpdateWalletCard>()

    fun walletCard(accountId: String): ApiUpdate.ApiUpdateWalletCard? =
        walletCards[accountId]?.takeIf {
            it.ownerAddress == AccountStore.accountById(accountId)?.tonAddress
        }

    fun cardBackground(accountId: String): ApiNft? {
        val account = AccountStore.accountById(accountId)
        if (account?.isViewOnly != true) {
            return WGlobalStorage.getCardBackgroundNft(accountId)?.let { ApiNft.fromJson(it) }
        }
        val owner = account.tonAddress ?: return null
        walletCard(accountId)?.let { return it.nft }
        return WGlobalStorage.getPublicCard(accountId)
            ?.takeIf { it.optString("ownerAddress") == owner }
            ?.let { ApiNft.fromJson(it) }
    }

    private val mintingAccountIds = ConcurrentHashMap.newKeySet<String>()

    private val fullyLoadedChainsByAccount = ConcurrentHashMap<String, MutableSet<MBlockchain>>()

    // A network is read in full from the final update of a full load until another one starts
    fun recordFullLoad(
        accountId: String,
        chain: MBlockchain,
        isFullLoading: Boolean,
        isStreamComplete: Boolean
    ) {
        if (!isFullLoading && isStreamComplete) {
            fullyLoadedChainsByAccount.getOrPut(accountId) {
                ConcurrentHashMap.newKeySet()
            }.add(chain)
        } else {
            fullyLoadedChainsByAccount[accountId]?.remove(chain)
        }
    }

    // The networks whose NFTs were read in full since launch, as the web app keeps them
    fun getFullyLoadedChains(accountId: String): Set<MBlockchain> =
        fullyLoadedChainsByAccount[accountId]?.toSet().orEmpty()

    fun isCardMinting(accountId: String): Boolean = mintingAccountIds.contains(accountId)

    fun setCardMinting(accountId: String, isMinting: Boolean) {
        val changed = if (isMinting) {
            mintingAccountIds.add(accountId)
        } else {
            mintingAccountIds.remove(accountId)
        }
        if (changed) WalletCore.notifyEvent(WalletEvent.CardMintingStateChanged(accountId))
    }

    fun interface PaletteExtractor {
        fun extract(nft: ApiNft, onResult: (Int?) -> Unit)
    }

    @Volatile
    private var paletteExtractor: PaletteExtractor? = null

    fun init(paletteExtractor: PaletteExtractor) {
        this.paletteExtractor = paletteExtractor
    }

    data class NftData(
        val accountId: String,
        @Volatile
        var cachedNfts: MutableList<ApiNft>? = null,
        var whitelistedNftAddresses: MutableList<String> = mutableListOf(),
        var blacklistedNftAddresses: MutableList<String> = mutableListOf(),
        var expirationByAddress: HashMap<String, Long>? = null,
        var linkedAddressByAddress: HashMap<String, String>? = null
    ) {
        val telegramGiftCollectionAddresses: Set<String>
            get() {
                return cachedNfts
                    ?.filter { it.isTelegramGift == true }
                    ?.mapNotNull { it.collectionAddress }
                    ?.toSet() ?: emptySet()
            }
    }

    private enum class NftsMergeMode {
        PREPEND,
        APPEND
    }

    private data class StreamPruneContext(val chain: MBlockchain, val addresses: Set<String>)

    @Volatile
    var nftData: NftData? = null
        private set

    fun loadCachedNfts(accountId: String) {
        nftData = NftData(
            accountId = accountId
        )
        cacheExecutor.execute {
            resetWhitelistAndBlacklist()
            fetchCachedNfts(accountId)?.let { nftsArray ->
                Handler(Looper.getMainLooper()).post {
                    if (AccountStore.activeAccountId != accountId) return@post
                    setNfts(
                        chain = null,
                        nftsArray,
                        accountId = accountId,
                        notifyObservers = true,
                        isReorder = false,
                        shouldWriteNftsToCache = false
                    )
                }
            }
        }
    }

    fun resetWhitelistAndBlacklist() {
        val nftData = this.nftData ?: return
        with(nftData) {
            whitelistedNftAddresses = WGlobalStorage.getWhitelistedNftAddresses(accountId)
            blacklistedNftAddresses = WGlobalStorage.getBlacklistedNftAddresses(accountId)
        }
    }

    fun showNft(accountId: String, nft: ApiNft) {
        val currentData = nftData?.takeIf { it.accountId == accountId }
        val whitelistedNftAddresses = currentData?.whitelistedNftAddresses
            ?: WGlobalStorage.getWhitelistedNftAddresses(accountId)
        val blacklistedNftAddresses = currentData?.blacklistedNftAddresses
            ?: WGlobalStorage.getBlacklistedNftAddresses(accountId)

        if (!whitelistedNftAddresses.contains(nft.address)) {
            whitelistedNftAddresses.add(nft.address)
            WGlobalStorage.setWhitelistedNftAddresses(
                accountId,
                whitelistedNftAddresses
            )
        }
        // To make sure it's not in blacklist (maybe nft was not hidden before and added to blacklist manually)
        if (blacklistedNftAddresses.remove(nft.address)) {
            WGlobalStorage.setBlacklistedNftAddresses(accountId, blacklistedNftAddresses)
        }
        notifyVisibilityChanged(accountId)
    }

    fun hideNft(accountId: String, nft: ApiNft) {
        hideNft(accountId, listOf(nft))
    }

    fun hideNft(accountId: String, nfts: List<ApiNft>) {
        if (nfts.isEmpty()) return
        val currentData = nftData?.takeIf { it.accountId == accountId }
        val blacklistedNftAddresses = currentData?.blacklistedNftAddresses
            ?: WGlobalStorage.getBlacklistedNftAddresses(accountId)
        val whitelistedNftAddresses = currentData?.whitelistedNftAddresses
            ?: WGlobalStorage.getWhitelistedNftAddresses(accountId)

        var shouldPersistBlacklist = false
        for (nft in nfts) {
            if (!blacklistedNftAddresses.contains(nft.address)) {
                blacklistedNftAddresses.add(nft.address)
                shouldPersistBlacklist = true
            }
        }
        if (shouldPersistBlacklist) {
            WGlobalStorage.setBlacklistedNftAddresses(accountId, blacklistedNftAddresses)
        }

        // Make sure it's not in whitelist (maybe nft was hidden before and added to whitelist, so do it in all conditions)
        val didChangeWhitelist = whitelistedNftAddresses.removeAll(nfts.map { it.address }.toSet())
        if (didChangeWhitelist) {
            WGlobalStorage.setWhitelistedNftAddresses(accountId, whitelistedNftAddresses)
        }
        notifyVisibilityChanged(accountId)
    }

    /** Returns the cached copy, which is fresher than the snapshot kept inside an activity */
    fun getCachedNft(accountId: String, nftAddress: String): ApiNft? = nftData
        ?.takeIf { it.accountId == accountId }
        ?.cachedNfts
        ?.firstOrNull { it.address == nftAddress }

    fun getReturnableTestCard(accountId: String, nft: ApiNft): ApiNft? {
        val account = AccountStore.activeAccount ?: return null
        if (accountId != AccountStore.activeAccountId || accountId != account.accountId) return null
        if (nft.collectionAddress != MYWALLET_CARDS_COLLECTION) return null
        val grant = WGlobalStorage.getTestCardReturns(accountId) ?: return null
        val now = System.currentTimeMillis()
        if (!nft.canReturnTestCard(account, grant, now)) return null
        return getCachedNft(accountId, nft.address)?.takeIf {
            it.canReturnTestCard(account, grant, now)
        }
    }

    fun isHiddenByUser(accountId: String, nft: ApiNft): Boolean {
        val entries = nftData
            ?.takeIf { it.accountId == accountId }
            ?.blacklistedNftAddresses
            ?: WGlobalStorage.getBlacklistedNftAddresses(accountId)
        return entries.contains(nft.address)
    }

    fun getHiddenNftsCount(accountId: String): Int {
        val nfts = nftData?.takeIf { it.accountId == accountId }?.cachedNfts ?: return 0
        val areUnverifiedNftsHidden = WGlobalStorage.getAreUnverifiedNftsHidden()
        return nfts.count { nft ->
            nft.isHidden == true ||
                isHiddenByUser(accountId, nft) ||
                (areUnverifiedNftsHidden && nft.isUnverified == true)
        }
    }

    fun shouldHide(accountId: String, nft: ApiNft): Boolean {
        val currentData = nftData?.takeIf { it.accountId == accountId }
        val whitelistedNftAddresses = currentData?.whitelistedNftAddresses
            ?: WGlobalStorage.getWhitelistedNftAddresses(accountId)
        return shouldHideNft(
            isHiddenByUser = isHiddenByUser(accountId, nft),
            isWhitelisted = whitelistedNftAddresses.contains(nft.address),
            isHidden = nft.isHidden == true,
            isUnverified = nft.isUnverified == true,
            areUnverifiedNftsHidden = WGlobalStorage.getAreUnverifiedNftsHidden()
        )
    }

    fun setAreUnverifiedNftsHidden(areHidden: Boolean) {
        WGlobalStorage.setAreUnverifiedNftsHidden(areHidden)
        nftData?.let { notifyVisibilityChanged(it.accountId) }
    }

    private fun notifyVisibilityChanged(accountId: String) {
        if (nftData?.accountId != accountId) return
        // The cached collections leave out hidden NFTs, so they are rebuilt
        cachedNftCollections.remove(accountId)
        cacheExecutor.execute {
            val activeData = nftData?.takeIf { it.accountId == accountId } ?: return@execute
            writeToCache(accountId, activeData.cachedNfts, shouldWriteNfts = false)
        }
        WalletCore.notifyEvent(WalletEvent.NftsUpdated)
    }

    fun setNfts(
        chain: MBlockchain?,
        nfts: List<ApiNft>?,
        accountId: String,
        notifyObservers: Boolean,
        isReorder: Boolean,
        shouldAppend: Boolean = false,
        preserveExistingOnConflict: Boolean = shouldAppend,
        streamedAddresses: Set<String>? = null,
        shouldWriteNftsToCache: Boolean = true,
        onComplete: (() -> Unit)? = null
    ) {
        val streamPruneContext =
            if (chain != null && streamedAddresses != null) {
                StreamPruneContext(
                    chain,
                    streamedAddresses
                )
            } else {
                null
            }
        val incomingNfts = if (streamPruneContext == null) nfts.orEmpty() else emptyList()
        val mergeMode = if (shouldAppend) NftsMergeMode.APPEND else NftsMergeMode.PREPEND

        cacheExecutor.execute {
            val currentData = nftData
            val isActiveAccount = accountId == currentData?.accountId
            val existingNfts = if (chain == null && !isReorder) {
                emptyList()
            } else {
                resolveExistingNftsForSetNfts(accountId, currentData)
            }
            val nftsToApply = if (isReorder) {
                val requestedOrder = nfts.orEmpty()
                    .mapIndexed { index, nft -> nft.address to index }
                    .toMap()
                existingNfts.sortedWith(
                    compareBy { requestedOrder[it.address] ?: Int.MAX_VALUE }
                )
            } else {
                nfts
            }
            val allNfts = resolveMergedNfts(
                chain = chain,
                nfts = nftsToApply,
                existingNfts = existingNfts,
                incomingNfts = incomingNfts,
                isReorder = isReorder,
                mergeMode = mergeMode,
                preserveExistingOnConflict = preserveExistingOnConflict,
                streamPruneContext = streamPruneContext
            )

            if (!isActiveAccount) {
                updateDerivedCache(accountId, allNfts)
                onComplete?.invoke()
                return@execute
            }

            if (currentData == null) {
                onComplete?.invoke()
                return@execute
            }
            currentData.cachedNfts = allNfts?.toMutableList()

            if (notifyObservers) {
                WalletCore.notifyEvent(
                    if (isReorder) WalletEvent.NftsReordered else WalletEvent.NftsUpdated
                )
            }
            if (!WGlobalStorage.getWasTelegramGiftsAutoAdded(accountId) &&
                currentData.cachedNfts.hasTelegramGifts()
            ) {
                val homeNftCollections =
                    WGlobalStorage.getHomeNftCollections(accountId)
                if (!homeNftCollections.any {
                        it.address ==
                            NftCollection.TELEGRAM_GIFTS_SUPER_COLLECTION
                    }
                ) {
                    homeNftCollections.add(
                        MCollectionTab(
                            MBlockchain.ton.name,
                            NftCollection.TELEGRAM_GIFTS_SUPER_COLLECTION
                        )
                    )
                    WGlobalStorage.setWasTelegramGiftsAutoAdded(
                        accountId,
                        true
                    )
                    WGlobalStorage.setHomeNftCollections(
                        accountId,
                        homeNftCollections
                    )
                    WalletCore.notifyEvent(WalletEvent.HomeNftCollectionsUpdated)
                }
            }
            writeToCache(accountId, currentData.cachedNfts, shouldWriteNftsToCache)

            if (streamedAddresses != null && chain == MBlockchain.ton) {
                applyMyWalletCardInventory(
                    accountId,
                    currentData.cachedNfts.orEmpty()
                )
            }
            onComplete?.invoke()
        }
    }

    // On the final batch of a streamed NFT round: sync the ownership snapshot from the
    // authoritative cached list and auto-install the rarest just-arrived card if the
    // account has none set. "Rarest" = lowest `mtwCardId` (earlier mints are typically rarer).
    private fun applyMyWalletCardInventory(accountId: String, currentNfts: List<ApiNft>) {
        val isInitialScan = !WGlobalStorage.hasMyWalletCardInventory(accountId)
        val owned = WGlobalStorage.getOwnedMyWalletCardAddresses(accountId)
        syncOwnedMyWalletCardAddresses(accountId, currentNfts)
        val rarest = bestCard(currentNfts, owned) ?: return
        // Cache updates run off the main thread. Recheck the selection where UI edits and SDK updates run.
        ensureMainThread {
            installMyWalletCard(accountId, rarest, isInitialScan = isInitialScan)
        }
    }

    private fun bestCard(cards: List<ApiNft>, previous: Set<String>): ApiNft? = cards.filter {
        it.collectionAddress == MYWALLET_CARDS_COLLECTION && !it.isOnSale &&
            it.address !in previous
    }.minByOrNull { it.metadata?.mtwCardId ?: it.index?.toInt() ?: Int.MAX_VALUE }

    private fun resolveExistingNftsForSetNfts(
        accountId: String,
        currentData: NftData?
    ): List<ApiNft> = if (accountId == currentData?.accountId) {
        currentData.cachedNfts ?: fetchCachedNfts(accountId).orEmpty()
    } else {
        fetchCachedNfts(accountId).orEmpty()
    }

    private fun resolveMergedNfts(
        chain: MBlockchain?,
        nfts: List<ApiNft>?,
        existingNfts: List<ApiNft>,
        incomingNfts: List<ApiNft>,
        isReorder: Boolean,
        mergeMode: NftsMergeMode,
        preserveExistingOnConflict: Boolean,
        streamPruneContext: StreamPruneContext?
    ): List<ApiNft>? = when {
        isReorder || chain == null -> nfts

        else -> mergeNfts(
            existingNfts = existingNfts,
            incomingNfts = incomingNfts,
            mergeMode = mergeMode,
            preferExistingOnConflict = preserveExistingOnConflict,
            streamPruneContext = streamPruneContext
        )
    }

    private fun mergeNfts(
        existingNfts: List<ApiNft>,
        incomingNfts: List<ApiNft>,
        mergeMode: NftsMergeMode,
        preferExistingOnConflict: Boolean,
        streamPruneContext: StreamPruneContext?
    ): List<ApiNft> {
        val existingByAddress = linkedMapOf<String, ApiNft>()
        existingNfts.forEach { existingByAddress[it.address] = it }
        val existingOrderedAddresses = existingNfts.distinctBy { it.address }.map { it.address }

        if (streamPruneContext != null) {
            val byAddress = existingByAddress.filterValues { nft ->
                (nft.chain ?: MBlockchain.ton) != streamPruneContext.chain ||
                    streamPruneContext.addresses.contains(nft.address)
            }
            val orderedAddresses = existingOrderedAddresses.filter { address ->
                val nft = existingByAddress[address] ?: return@filter false
                (nft.chain ?: MBlockchain.ton) != streamPruneContext.chain ||
                    streamPruneContext.addresses.contains(address)
            }
            return orderedAddresses.mapNotNull { byAddress[it] }
        }

        val incomingByAddress = linkedMapOf<String, ApiNft>()
        incomingNfts.forEach { incomingByAddress[it.address] = it }
        val incomingOrderedAddresses = incomingNfts.distinctBy { it.address }.map { it.address }

        val byAddress = when {
            mergeMode == NftsMergeMode.APPEND && preferExistingOnConflict -> {
                linkedMapOf<String, ApiNft>().apply {
                    putAll(existingByAddress)
                    putAll(incomingByAddress)
                }
            }

            else -> {
                linkedMapOf<String, ApiNft>().apply {
                    putAll(existingByAddress)
                    putAll(incomingByAddress)
                }
            }
        }

        val orderedAddresses = when (mergeMode) {
            NftsMergeMode.PREPEND -> {
                (incomingOrderedAddresses + existingOrderedAddresses).distinct()
            }

            NftsMergeMode.APPEND -> {
                (existingOrderedAddresses + incomingOrderedAddresses).distinct()
            }
        }

        return orderedAddresses.mapNotNull { byAddress[it] }
    }

    private fun updateDerivedCache(accountId: String, nfts: List<ApiNft>?) {
        cachedHasUnverifiedNfts[accountId] = nfts?.any { it.isUnverified == true } == true
        if (!nfts.isNullOrEmpty()) {
            val collections = getCollectionsFromNfts(nfts)
            writeCollectionsToCache(accountId, collections)
            val hasHiddenNft = nfts.any { it.isHidden == true }
            WCacheStorage.setHasHiddenNft(accountId, hasHiddenNft)
            cachedHasHiddenNfts[accountId] = hasHiddenNft
        } else {
            WCacheStorage.setNftCollections(accountId, null)
            cachedNftCollections.remove(accountId)
            WCacheStorage.setHasHiddenNft(accountId, null)
            cachedHasHiddenNfts.remove(accountId)
        }
    }

    fun setExpirationByAddress(accountId: String, expirationByAddress: HashMap<String, Long>?) {
        if (nftData?.accountId != accountId) return
        nftData?.expirationByAddress = expirationByAddress
    }

    fun setLinkedAddressByAddress(
        accountId: String,
        linkedAddressByAddress: HashMap<String, String>?
    ) {
        if (nftData?.accountId != accountId) return
        nftData?.linkedAddressByAddress = linkedAddressByAddress
    }

    fun getIgnoredExpiringAddresses(accountId: String): Set<String> =
        ignoredExpiringAddressesByAccount[accountId] ?: emptySet()

    fun addIgnoredExpiringAddresses(accountId: String, addresses: Collection<String>) {
        ignoredExpiringAddressesByAccount
            .getOrPut(accountId) { mutableSetOf() }
            .addAll(addresses)
        WalletCore.notifyEvent(WalletEvent.NftDomainExpirationDismissed(accountId))
    }

    fun add(accountId: String, nft: ApiNft, allowInactive: Boolean = false) {
        cacheExecutor.execute {
            val activeData = nftData?.takeIf { it.accountId == accountId }
            if (activeData == null &&
                (!allowInactive || WGlobalStorage.getAccount(accountId) == null)
            ) {
                return@execute
            }
            val current = activeData?.cachedNfts ?: fetchCachedNfts(accountId)
            val isReplacement = current?.any { it.address == nft.address } == true
            val updated = mergeIncomingNft(current, nft)
            activeData?.cachedNfts = updated
            writeToCache(accountId, updated)
            if (activeData != null && nftData === activeData) {
                // A replaced NFT can change its spam or verification flags, which activity
                // filters and hidden-NFT counters read, so it notifies every NFT observer.
                WalletCore.notifyEvent(
                    if (isReplacement) WalletEvent.NftsUpdated else WalletEvent.ReceivedNewNFT
                )
            }
        }
    }

    /** Replaces the NFTs the account holds with their copies in [nfts], and adds the others after them */
    fun addUnordered(accountId: String, nfts: Collection<ApiNft>) {
        cacheExecutor.execute {
            val activeData = nftData?.takeIf { it.accountId == accountId } ?: return@execute
            val current = activeData.cachedNfts ?: fetchCachedNfts(accountId).orEmpty()
            val nftByAddress = nfts.associateBy { it.address }
            val heldAddresses = current.mapTo(HashSet()) { it.address }
            val updated = current.mapTo(mutableListOf()) { nftByAddress[it.address] ?: it }
            nftByAddress.values.filterTo(updated) { it.address !in heldAddresses }
            if (updated == current) return@execute
            activeData.cachedNfts = updated
            writeToCache(accountId, updated)
            if (nftData === activeData) WalletCore.notifyEvent(WalletEvent.NftsUpdated)
        }
    }

    fun removeByAddress(accountId: String, nftAddress: String) {
        cacheExecutor.execute {
            val activeData = nftData?.takeIf { it.accountId == accountId } ?: return@execute
            activeData.cachedNfts =
                activeData.cachedNfts?.filter { it.address != nftAddress }?.toMutableList()
            writeToCache(accountId, activeData.cachedNfts)
            if (nftData === activeData) WalletCore.notifyEvent(WalletEvent.NftsUpdated)
        }
    }

    // Auto-install an incoming My Wallet card on the target account, unless the account already
    // has one installed or has historically owned this card (see `ownedMwCardAddresses`).
    // The `ownedMwCardAddresses` snapshot is what prevents re-installing a card the user
    // previously removed if the activity history is replayed after a cache clear.
    fun applyIncomingMyWalletCard(accountId: String, nft: ApiNft) {
        if (nft.collectionAddress != MYWALLET_CARDS_COLLECTION) return
        if (!recordNewCard(accountId, nft.address)) return

        installMyWalletCard(accountId, nft)
    }

    // Replaces the installed card with the NFT's current state when it is the same card.
    fun applyChangedMyWalletCard(accountId: String, nft: ApiNft) {
        if (nft.collectionAddress != MYWALLET_CARDS_COLLECTION) return
        val installedCard = WGlobalStorage.getCardBackgroundNft(accountId) ?: return
        if (installedCard.optString("address") != nft.address) return
        WGlobalStorage.setCardBackgroundNft(accountId, nft.toDictionary())
        WalletCore.notifyEvent(WalletEvent.NftCardUpdated)
    }

    fun applyMintedMyWalletCard(accountId: String, nft: ApiNft) {
        if (nft.chain != MBlockchain.ton ||
            nft.collectionAddress != MYWALLET_CARDS_COLLECTION
        ) {
            return
        }
        if (WGlobalStorage.getAccount(accountId) == null) return
        recordNewCard(accountId, nft.address)
        add(accountId, nft, allowInactive = true)
        installMyWalletCard(accountId, nft, isMinted = true)
    }

    // Only the first full inventory can establish the baseline for receipts. A mint installs independently.
    private fun recordNewCard(accountId: String, address: String): Boolean {
        if (!WGlobalStorage.hasMyWalletCardInventory(accountId)) return false
        val owned = WGlobalStorage.getOwnedMyWalletCardAddresses(accountId)
        if (address in owned) return false
        WGlobalStorage.setOwnedMyWalletCardAddresses(accountId, owned + address)
        return true
    }

    fun syncOwnedMyWalletCardAddresses(accountId: String, nfts: List<ApiNft>) {
        val owned = nfts
            .filter { it.collectionAddress == MYWALLET_CARDS_COLLECTION }
            .map { it.address }
        WGlobalStorage.setOwnedMyWalletCardAddresses(accountId, owned)
    }

    fun pruneOwnedMyWalletCardAddress(accountId: String, nftAddress: String) {
        val owned = WGlobalStorage.getOwnedMyWalletCardAddresses(accountId)
        if (!owned.contains(nftAddress)) return
        WGlobalStorage.setOwnedMyWalletCardAddresses(accountId, owned - nftAddress)
    }

    fun applyWalletCard(update: ApiUpdate.ApiUpdateWalletCard) {
        val accountId = update.accountId
        val account = AccountStore.accountById(accountId) ?: return
        if (account.tonAddress != update.ownerAddress) return
        if (account.isViewOnly) {
            if (update.revision != 0L || update.isPublic != null ||
                update.status == "unverified"
            ) {
                return
            }
            val cached = cardBackground(accountId)
            walletCards[accountId] = update
            if (cached != update.nft) {
                WGlobalStorage.setPublicCard(accountId, update.nft?.toDictionary())
                WalletCore.notifyEvent(WalletEvent.NftCardUpdated)
            }
            return
        }
        val previous = walletCards.put(accountId, update)
        val syncedOwner = update.ownerAddress.takeIf { update.revision > 0L }
        if (WGlobalStorage.getSyncedCardOwner(accountId) != syncedOwner) {
            WGlobalStorage.setSyncedCardOwner(accountId, syncedOwner)
        }
        val local = WGlobalStorage.getCardBackgroundNft(accountId)
        val replaceBackground = update.revision > 0L && update.status != "unverified" &&
            local?.optString("address") != update.nft?.address
        if (replaceBackground) {
            WGlobalStorage.setCardBackgroundNft(accountId, update.nft?.toDictionary())
        }
        if (replaceBackground || update.isPublic != previous?.isPublic ||
            update.status != previous?.status || update.nft?.address != previous?.nft?.address
        ) {
            WalletCore.notifyEvent(WalletEvent.NftCardUpdated)
        }
        if (update.revision == 0L) {
            val nft = local?.let { ApiNft.fromJson(it) }
            if (nft?.collectionAddress == MYWALLET_CARDS_COLLECTION) {
                changeWalletCard(accountId, "adopt", nft.address)
            } else if (local == null && MBlockchain.ton in getFullyLoadedChains(accountId)) {
                // An import can finish loading the inventory before it registers the account.
                val cards = nftData?.takeIf { it.accountId == accountId }?.cachedNfts ?: return
                val best = bestCard(cards, emptySet()) ?: return
                installMyWalletCard(accountId, best, isInitialScan = true)
            }
        }
    }

    fun refreshCard(accountId: String) {
        if (AccountStore.accountById(accountId)?.isViewOnly == false) {
            changeWalletCard(accountId, "refresh", null)
        }
    }

    fun setInstalledCard(accountId: String, nft: ApiNft?) {
        if (AccountStore.accountById(accountId)?.isViewOnly != false) return
        WGlobalStorage.setCardBackgroundNft(accountId, nft?.toDictionary())
        changeWalletCard(accountId, if (nft == null) "clear" else "install", nft?.address)
    }

    private fun changeWalletCard(accountId: String, action: String, nftAddress: String?) {
        val owner = AccountStore.accountById(accountId)?.tonAddress ?: return
        val method = ApiMethod.Nft.ChangeWalletCard(accountId, owner, action, nftAddress)
        ensureMainThread { WalletCore.call(method) { _, _ -> } }
    }

    fun removeAccount(accountId: String) {
        walletCards.remove(accountId)
        cachedHasUnverifiedNfts.remove(accountId)
        pendingCacheWrites.remove(accountId)
        cacheReads.remove(accountId)
        mintingAccountIds.remove(accountId)
        fullyLoadedChainsByAccount.remove(accountId)
        synchronized(checkOwnershipAccountIds) { checkOwnershipAccountIds.remove(accountId) }
    }

    private fun installMyWalletCard(
        accountId: String,
        nft: ApiNft,
        isMinted: Boolean = false,
        isInitialScan: Boolean = false
    ) {
        if (nft.isOnSale || AccountStore.accountById(accountId)?.isViewOnly != false) return
        val syncedOwner = WGlobalStorage.getSyncedCardOwner(accountId)
        val isSynced = syncedOwner != null &&
            syncedOwner == AccountStore.accountById(accountId)?.tonAddress
        // Preserve an unsynced local choice. The SDK refreshes a synced selection before handling a receipt.
        if (!isMinted && !isSynced && WGlobalStorage.getCardBackgroundNft(accountId) != null) return
        if (!isMinted && !isInitialScan && WalletCore.isBridgeReady) {
            changeWalletCard(accountId, "receive", nft.address)
        }
        if (!isMinted && isSynced) return
        val nftJson = nft.toDictionary()
        if (isMinted) {
            setInstalledCard(accountId, nft)
        } else {
            WGlobalStorage.setCardBackgroundNft(accountId, nftJson)
            if (isInitialScan && walletCard(accountId)?.revision == 0L) {
                changeWalletCard(accountId, "adopt", nft.address)
            }
        }
        WGlobalStorage.setNftAccentColor(accountId, null, nftJson)
        ensureMainThread {
            if (AccountStore.activeAccountId == accountId) {
                WalletContextManager.delegate?.get()?.themeChanged()
            }
        }
        WalletCore.notifyEvent(WalletEvent.NftCardUpdated)
        val extractor = paletteExtractor
        if (extractor != null) {
            extractor.extract(nft) { colorIndex ->
                if (WGlobalStorage.getAccentColorNft(accountId)?.optString("address") !=
                    nft.address
                ) {
                    return@extract
                }
                if (colorIndex != null) {
                    WGlobalStorage.setNftAccentColor(accountId, colorIndex, nftJson)
                }
                if (AccountStore.activeAccountId == accountId) {
                    WalletContextManager.delegate?.get()?.themeChanged()
                }
                WalletCore.notifyEvent(WalletEvent.NftCardUpdated)
            }
        }
    }

    override fun wipeData() {
        clearCache()
    }

    override fun clearCache() {
        walletCards.clear()
        clearActiveNftData()
        collectionsPreloadExecutor.shutdownNow()
        collectionsPreloadExecutor = Executors.newSingleThreadExecutor()
        preloadingCollections.clear()
        cachedNftCollections.clear()
        cachedHasHiddenNfts.clear()
        cachedHasUnverifiedNfts.clear()
        ignoredExpiringAddressesByAccount.clear()
        mintingAccountIds.clear()
        fullyLoadedChainsByAccount.clear()
        checkOwnershipHandler.removeCallbacks(checkOwnershipRunnable)
        synchronized(checkOwnershipAccountIds) { checkOwnershipAccountIds.clear() }
        paletteExtractor = null
    }

    fun clearDownloadedData() {
        clearActiveNftData()
        collectionsPreloadExecutor.shutdownNow()
        collectionsPreloadExecutor = Executors.newSingleThreadExecutor()
        preloadingCollections.clear()
        cachedNftCollections.clear()
        cachedHasHiddenNfts.clear()
        cachedHasUnverifiedNfts.clear()
        fullyLoadedChainsByAccount.clear()
    }

    private fun clearActiveNftData() {
        nftData = null
        cacheWriteHandler.removeCallbacksAndMessages(null)
        cacheExecutor.shutdownNow()
        cacheExecutor = Executors.newSingleThreadExecutor()
        pendingCacheWrites.clear()
        writtenNftsHashes.clear()
        cacheReads.clear()
    }

    private class PendingCacheWrite(
        var nftsToWrite: List<ApiNft>?,
        var collections: List<MCollectionTabToShow>,
        var hasHiddenNft: Boolean
    )

    // Written on cacheExecutor; read by fetchCachedNfts and cleared on reset from other threads.
    private val pendingCacheWrites = ConcurrentHashMap<String, PendingCacheWrite>()

    // Hash of the NFT list last written per account; skips serializing an unchanged list.
    private val writtenNftsHashes = ConcurrentHashMap<String, Int>()

    private const val CACHE_WRITE_DELAY_MS = 5000L
    private val cacheWriteHandler = Handler(Looper.getMainLooper())

    /**
     * Updates the in-memory collections and hidden-NFT flag right away. Persisting serializes every
     * NFT and rewrites the whole cache file, and updates arrive in bursts, so the disk write waits
     * briefly and keeps only the latest state. Must run on [cacheExecutor].
     */
    private fun writeToCache(
        accountId: String,
        cachedNfts: List<ApiNft>?,
        shouldWriteNfts: Boolean = true
    ) {
        val nfts = cachedNfts ?: return
        val collections = getCollectionsFromNfts(nfts)
        cachedNftCollections[accountId] = collections
        val hasHiddenNft = nfts.hasHiddenNfts()
        cachedHasHiddenNfts[accountId] = hasHiddenNft

        cachedHasUnverifiedNfts[accountId] = nfts.any { it.isUnverified == true }

        val nftsToWrite = if (shouldWriteNfts) nfts.toList() else null
        pendingCacheWrites[accountId]?.let {
            if (nftsToWrite != null) it.nftsToWrite = nftsToWrite
            it.collections = collections
            it.hasHiddenNft = hasHiddenNft
            return
        }
        pendingCacheWrites[accountId] = PendingCacheWrite(nftsToWrite, collections, hasHiddenNft)
        cacheWriteHandler.postDelayed(
            { cacheExecutor.execute { persistCache(accountId) } },
            CACHE_WRITE_DELAY_MS
        )
    }

    private fun persistCache(accountId: String) {
        val pending = pendingCacheWrites[accountId] ?: return
        // Stays readable by fetchCachedNfts until written; only cacheExecutor replaces it.
        try {
            writePendingCache(accountId, pending)
        } finally {
            pendingCacheWrites.remove(accountId, pending)
        }
    }

    private fun writePendingCache(accountId: String, pending: PendingCacheWrite) {
        if (WGlobalStorage.getAccount(accountId) == null) return
        pending.nftsToWrite?.let { nfts ->
            val hash = nfts.hashCode()
            if (writtenNftsHashes[accountId] == hash && WCacheStorage.getNfts(accountId) != null) {
                return@let
            }
            val adapter = WalletCore.moshi.adapter(ApiNft::class.java)
            val jsonString = try {
                buildString {
                    append("[")
                    nfts.forEachIndexed { index, nft ->
                        append(adapter.toJson(nft))
                        if (index != nfts.lastIndex) append(",")
                    }
                    append("]")
                }
            } catch (t: OutOfMemoryError) {
                Logger.e(
                    Logger.LogTag.MEMORY,
                    "NftStore: OOM serializing nfts cache: ${t.message}"
                )
                WCacheStorage.setNfts(accountId, null)
                writtenNftsHashes.remove(accountId)
                return
            }
            WCacheStorage.setNfts(accountId, jsonString)
            writtenNftsHashes[accountId] = hash
        }
        writeCollectionsToCache(accountId, pending.collections)
        WCacheStorage.setHasHiddenNft(accountId, pending.hasHiddenNft)
    }

    // NFT update events fire per-account/per-batch, causing a burst of ownership checks.
    // Debounced to match the web app's 3s coalescing window in `actions/api/cards.ts`.
    private const val CHECK_OWNERSHIP_DEBOUNCE_MS = 3000L
    private val checkOwnershipAccountIds = mutableSetOf<String>()
    private val checkOwnershipHandler = Handler(Looper.getMainLooper())
    private val checkOwnershipRunnable = Runnable { flushCheckCardNftOwnership() }

    fun checkCardNftOwnership(accountId: String) {
        synchronized(checkOwnershipAccountIds) {
            checkOwnershipAccountIds.add(accountId)
        }
        checkOwnershipHandler.removeCallbacks(checkOwnershipRunnable)
        checkOwnershipHandler.postDelayed(checkOwnershipRunnable, CHECK_OWNERSHIP_DEBOUNCE_MS)
    }

    private fun flushCheckCardNftOwnership() {
        val accountIds = synchronized(checkOwnershipAccountIds) {
            val snapshot = checkOwnershipAccountIds.toList()
            checkOwnershipAccountIds.clear()
            snapshot
        }
        accountIds.forEach { checkOwnershipForAccount(it) }
    }

    private fun checkOwnershipForAccount(accountId: String) {
        val installedCard = WGlobalStorage.getCardBackgroundNft(accountId)
        val installedPalette = WGlobalStorage.getAccentColorNft(accountId)
        if (installedCard == null && installedPalette == null) return

        val cardNft = installedCard?.let { ApiNft.fromJson(it) }
        val paletteNft = installedPalette?.let { ApiNft.fromJson(it) }

        cardNft?.let { nft ->
            WalletCore.call(
                ApiMethod.Nft.CheckNftOwnership(
                    chain = MBlockchain.ton.name,
                    accountId = accountId,
                    nftAddress = nft.address
                )
            ) { res, err ->
                if (err != null) return@call
                if (res == false &&
                    WGlobalStorage.getCardBackgroundNftAddress(accountId) == nft.address
                ) {
                    WGlobalStorage.setCardBackgroundNft(accountId, null)
                    if (AccountStore.activeAccountId == accountId) {
                        WalletCore.notifyEvent(WalletEvent.NftCardUpdated)
                    }
                    // If the palette NFT is the same address, the card's `res == false`
                    // already proves it's gone — clear palette without a second RPC.
                    if (paletteNft != null && paletteNft.address == nft.address) {
                        WGlobalStorage.setNftAccentColor(accountId, null, null)
                        if (AccountStore.activeAccountId == accountId) {
                            WalletContextManager.delegate?.get()?.themeChanged()
                        }
                    }
                }
            }
        }

        // Only call the palette RPC when it's a different address from the card.
        if (paletteNft != null && paletteNft.address != cardNft?.address) {
            WalletCore.call(
                ApiMethod.Nft.CheckNftOwnership(
                    chain = MBlockchain.ton.name,
                    accountId = accountId,
                    nftAddress = paletteNft.address
                )
            ) { res, err ->
                if (err != null) return@call
                if (res == false) {
                    WGlobalStorage.setNftAccentColor(accountId, null, null)
                    if (AccountStore.activeAccountId == accountId) {
                        WalletContextManager.delegate?.get()?.themeChanged()
                    }
                }
            }
        }
    }

    fun getCollections(): List<MCollectionTabToShow> =
        getCollectionsFromNfts(nftData?.cachedNfts ?: emptyList())

    fun accountOwnsCollection(
        accountId: String,
        address: String?,
        chain: MBlockchain? = null
    ): Boolean {
        if (address == null) return false
        return getCollections(accountId).any {
            it.address == address && (chain == null || it.chain == chain.name)
        }
    }

    fun getCollectionsFromNfts(nfts: List<ApiNft>): List<MCollectionTabToShow> {
        val uniqueCollections = linkedSetOf<MCollectionTabToShow>()

        for (nft in nfts) {
            if (!nft.shouldHide() && !nft.isStandalone()) {
                nft.collectionAddress?.let {
                    nft.collectionName?.let {
                        uniqueCollections.add(
                            MCollectionTabToShow(
                                chain = (nft.chain ?: MBlockchain.ton).name,
                                address = nft.collectionAddress,
                                name = nft.collectionName
                            )
                        )
                    }
                }
            }
        }

        return uniqueCollections.toList().sortedWith(compareBy { it.name })
    }

    fun preloadCollections(accountId: String) {
        if (cachedNftCollections.containsKey(accountId) || !preloadingCollections.add(accountId)) {
            return
        }
        collectionsPreloadExecutor.execute {
            try {
                getCollections(accountId)
            } finally {
                preloadingCollections.remove(accountId)
            }
        }
    }

    fun getCollections(accountId: String): List<MCollectionTabToShow> {
        // Try to read from local cache, for some reason shared preferences may return slowly.
        cachedNftCollections[accountId]?.let {
            return it
        }
        // The disk cache may be older than the last visibility change, so loaded NFTs come first
        nftData?.takeIf { it.accountId == accountId }?.cachedNfts?.let {
            return getCollectionsFromNfts(it)
        }
        // Try to read from cache
        WCacheStorage.getNftCollections(accountId)?.let {
            val nftCollectionsJSONArray = JSONArray(it)
            val nftCollectionsArray = ArrayList<MCollectionTabToShow>()
            for (i in 0 until nftCollectionsJSONArray.length()) {
                val nftJson = nftCollectionsJSONArray.optJSONObject(i) ?: continue
                MCollectionTabToShow.fromJson(nftJson)?.let { nftCollection ->
                    nftCollectionsArray.add(nftCollection)
                }
            }
            cachedNftCollections[accountId] = nftCollectionsArray
            return nftCollectionsArray
        }
        // Cache not found, extract them and write to cache
        val nfts = if (nftData?.accountId == accountId) {
            nftData?.cachedNfts
        } else {
            fetchCachedNfts(accountId)
        }
        val collections = getCollectionsFromNfts(nfts ?: emptyList())
        cacheExecutor.execute {
            writeCollectionsToCache(accountId, collections)
        }
        val hasHiddenNft = nfts.hasHiddenNfts()
        WCacheStorage.setHasHiddenNft(accountId, hasHiddenNft)
        cachedHasHiddenNfts[accountId] = hasHiddenNft
        cachedNftCollections[accountId] = collections
        return collections
    }

    fun getHasHiddenNft(accountId: String): Boolean {
        if (WGlobalStorage.getAreUnverifiedNftsHidden() && getHasUnverifiedNft(accountId)) {
            return true
        }
        // Try to read from local cache, for some reason shared preferences may return slowly.
        cachedHasHiddenNfts[accountId]?.let {
            return it
        }
        // Try to read from cache
        WCacheStorage.getHasHiddenNft(accountId)?.let {
            return it
        }
        // Cache not found, extract them
        val nfts = if (nftData?.accountId == accountId) {
            nftData?.cachedNfts
        } else {
            fetchCachedNfts(accountId)
        }
        val hasHiddenNft = nfts.hasHiddenNfts()
        WCacheStorage.setHasHiddenNft(accountId, hasHiddenNft)
        cachedHasHiddenNfts[accountId] = hasHiddenNft
        cacheExecutor.execute {
            writeCollectionsToCache(
                accountId,
                getCollectionsFromNfts(nfts ?: emptyList())
            )
        }
        return hasHiddenNft
    }

    private fun getHasUnverifiedNft(accountId: String): Boolean {
        val currentData = nftData?.takeIf { it.accountId == accountId }
        if (currentData != null) {
            return currentData.cachedNfts?.any { it.isUnverified == true } == true
        }
        cachedHasUnverifiedNfts[accountId]?.let { return it }
        val nfts = fetchCachedNfts(accountId) ?: return false
        val hasUnverifiedNfts = nfts.any { it.isUnverified == true }
        return cachedHasUnverifiedNfts.putIfAbsent(accountId, hasUnverifiedNfts)
            ?: hasUnverifiedNfts
    }

    private fun writeCollectionsToCache(
        accountId: String,
        collections: List<MCollectionTabToShow>
    ) {
        val arrCollections = JSONArray()
        for (it in collections) {
            arrCollections.put(it.toDictionary())
        }
        WCacheStorage.setNftCollections(
            accountId,
            arrCollections.toString()
        )
        cachedNftCollections[accountId] = collections
    }

    /**
     * Whether the account owns at least one collectible that is shown to the user. Answers from the
     * active account's data synchronously; other accounts fall back to the cache on disk (IO).
     */
    fun hasVisibleNfts(accountId: String): Boolean {
        val currentData = nftData?.takeIf { it.accountId == accountId }
        val nfts = currentData?.cachedNfts
            ?: fetchCachedNfts(accountId)
            ?: return false
        val blacklistedNftAddresses = currentData?.blacklistedNftAddresses
            ?: WGlobalStorage.getBlacklistedNftAddresses(accountId)
        val whitelistedNftAddresses = currentData?.whitelistedNftAddresses
            ?: WGlobalStorage.getWhitelistedNftAddresses(accountId)
        val areUnverifiedNftsHidden = WGlobalStorage.getAreUnverifiedNftsHidden()
        return nfts.any { nft ->
            !shouldHideNft(
                isHiddenByUser = blacklistedNftAddresses.contains(nft.address),
                isWhitelisted = whitelistedNftAddresses.contains(nft.address),
                isHidden = nft.isHidden == true,
                isUnverified = nft.isUnverified == true,
                areUnverifiedNftsHidden = areUnverifiedNftsHidden
            )
        }
    }

    // Callers reading the same account's cache at the same time share one parse; the list is read-only.
    private val cacheReads = ConcurrentHashMap<String, FutureTask<List<ApiNft>?>>()

    fun fetchCachedNfts(accountId: String): List<ApiNft>? {
        pendingCacheWrites[accountId]?.nftsToWrite?.let { return it }
        val read = FutureTask { readCachedNfts(accountId) }
        val task = cacheReads.putIfAbsent(accountId, read) ?: read.also {
            try {
                it.run()
            } finally {
                cacheReads.remove(accountId, it)
            }
        }
        return try {
            task.get()
        } catch (_: InterruptedException) {
            // Parse on this thread instead of failing a caller whose executor is shutting down.
            Thread.currentThread().interrupt()
            readCachedNfts(accountId)
        } catch (e: ExecutionException) {
            throw e.cause ?: e
        }
    }

    private fun readCachedNfts(accountId: String): List<ApiNft>? {
        val nftsString = WCacheStorage.getNfts(accountId) ?: run {
            if (WGlobalStorage.getAccountTonAddress(accountId) == null) "[]" else null
        }
        if (nftsString != null) {
            val adapter = WalletCore.moshi.adapter(ApiNft::class.java)
            val reader = JsonReader.of(Buffer().writeUtf8(nftsString))
            val nftsArray = ArrayList<ApiNft>()
            reader.beginArray()
            while (reader.hasNext()) {
                if (reader.peek() != JsonReader.Token.BEGIN_OBJECT) {
                    reader.skipValue()
                    continue
                }
                adapter.fromJson(reader)?.let(nftsArray::add)
            }
            reader.endArray()
            return nftsArray
        }
        return null
    }

    private fun List<ApiNft>?.hasHiddenNfts(): Boolean = this?.any { it.isHidden == true } == true

    private fun List<ApiNft>?.hasTelegramGifts(): Boolean = this?.any {
        it.isTelegramGift == true
    } == true
}
