package io.mywallet.app_air.uibrowser.viewControllers.search

import androidx.core.net.toUri
import io.mywallet.app_air.uiagent.search.AgentSearchSuggestions
import io.mywallet.app_air.uiagent.search.AgentThreadSearchResult
import io.mywallet.app_air.uiagent.viewControllers.agent.AgentHint
import io.mywallet.app_air.uibrowser.search.ChainAddress
import io.mywallet.app_air.uibrowser.search.FuturesSearch
import io.mywallet.app_air.uibrowser.search.IndexedSearchDocument
import io.mywallet.app_air.uibrowser.search.SearchAddress
import io.mywallet.app_air.uibrowser.search.SearchDocuments
import io.mywallet.app_air.uibrowser.search.SearchEntityKind
import io.mywallet.app_air.uibrowser.search.SearchFieldCache
import io.mywallet.app_air.uibrowser.search.SearchIntent
import io.mywallet.app_air.uibrowser.search.SearchLayoutBuilder
import io.mywallet.app_air.uibrowser.search.SearchReading
import io.mywallet.app_air.uibrowser.search.SearchRow
import io.mywallet.app_air.uibrowser.search.SearchSectionKind
import io.mywallet.app_air.uibrowser.search.SearchTarget
import io.mywallet.app_air.uibrowser.search.TokenSearchDocuments
import io.mywallet.app_air.uibrowser.search.UniversalSearchEngine
import io.mywallet.app_air.uibrowser.search.UniversalSearchHit
import io.mywallet.app_air.uibrowser.search.UniversalSearchQuery
import io.mywallet.app_air.uicomponents.addons.UiAddon
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.deeplink.DeeplinkParser
import io.mywallet.app_air.walletcore.helpers.SearchSecret
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.models.MExploreSite
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.MApiAnyDisplayError
import io.mywallet.app_air.walletcore.moshi.agentV2.AgentV2Update
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.yield

/**
 * Searches everything by the text of the search field. A query first shows what the device knows, then ranks it again
 * with each answer of its requests. Used on the main thread, and matches off it.
 */
internal class SearchVM(private val catalogueSites: () -> List<MExploreSite>) :
    WalletCore.EventObserver,
    WalletCore.UpdatesObserver {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    // Its matches change with its own requests and state
    private val addonSearch = UiAddon.searchAddon?.makeSearchSection(scope) {
        request?.let(::publish)
    }

    private val fieldCache = SearchFieldCache()
    private var warmUpJob: Job? = null
    private var warmedUpTokenCount = 0
    private var request: Request? = null

    /** One text of the field with everything found for it. Another text ends it with all its requests. */
    private class Request(
        val text: String,
        val origin: SearchSectionKind?,
        /** Those of the previous text until the Agent answers for this one, so its best match does not blink */
        var chats: List<AgentThreadSearchResult>,
        parent: Job,
        var onResult: (SearchResult) -> Unit
    ) {
        val scope = CoroutineScope(SupervisorJob(parent) + Dispatchers.Main)

        /** Null until the text is known to hold no secret, with nothing shown for it before */
        var intent: SearchIntent? = null

        var address: SearchAddress? = null
        var data: SearchData? = null

        /** Null until the first matches on the device are ready */
        var localHits: List<UniversalSearchHit>? = null

        /** Whether [chats] are the Agent's answer for this text */
        var hasFoundChats = false
        var isLoadingChats = false
        var suggestedChats: List<AgentHint> = emptyList()
        var isSupportSuggested = false

        /** The history counts as it was when the text was typed */
        val rankingContext = readRankingContext(origin)

        /** Whether the text asks the sources that search by words */
        var findsWords = false
        var checks: SearchChecks? = null
        var result: SearchResult? = null

        var chatsJob: Job? = null
        var suggestionsJob: Job? = null
        var matchJob: Job? = null
        var refreshJob: Job? = null
        var publishJob: Job? = null
    }

    init {
        WalletCore.registerObserver(this)
        WalletCore.subscribeToApiUpdates(ApiUpdate.ApiUpdateAgentV2::class.java, this)
        warmUp()
    }

    fun onDestroy() {
        cancel()
        scope.cancel()
        WalletCore.unregisterObserver(this)
        WalletCore.unsubscribeFromApiUpdates(ApiUpdate.ApiUpdateAgentV2::class.java, this)
    }

    /** [origin] is the section of the screen the search was opened over */
    fun search(keyword: String, origin: SearchSectionKind?, onResult: (SearchResult) -> Unit) {
        // The spaces around the text ask for nothing else, so its requests go on
        val text = keyword.trim()
        val previous = request
        if (previous?.text == text) {
            previous.onResult = onResult
            previous.result?.let(onResult)
            scheduleRefresh(previous)
            return
        }

        if (previous == null && FuturesSearch.canRead(AccountStore.activeAccount)) {
            PerpsStore.loadSnapshot()
        }
        previous?.scope?.cancel()
        addonSearch?.isActive = true
        val next = Request(
            text,
            origin,
            previous?.chats.orEmpty(),
            scope.coroutineContext.job,
            onResult
        )
        request = next
        next.scope.launch {
            if (next.text.isEmpty()) {
                next.intent = SearchIntent.Words
                addonSearch?.search("")
                browseChats(next)
            } else {
                val reading = SearchReading.read(
                    next.text,
                    AccountStore.activeAccount?.network,
                    hasSecret = SearchSecret::isIn,
                    isAppLink = { DeeplinkParser.parse(it.toUri()) != null }
                )
                next.address = reading.address
                next.intent = reading.intent
                startRequests(next)
            }
            match(next)
        }
    }

    fun cancel() {
        request?.scope?.cancel()
        request = null
        addonSearch?.search("")
        addonSearch?.isActive = false
    }

    /** Matches the open query again after a change that no wallet event tells of */
    fun refresh() {
        request?.let(::match)
    }

    /** Repeats the failed checks of the typed address that the section [kind] shows, and only them */
    fun retryChecks(kind: SearchSectionKind) {
        val request = request ?: return
        val checks = request.checks ?: return
        when (kind) {
            SearchSectionKind.WALLETS ->
                checks.wallets.filterValues { it == SearchCheck.Failed }.keys.toList()
                    .forEach { checkWallet(request, checks, it) }

            SearchSectionKind.TOKENS ->
                checks.tokens.filterValues { it == SearchCheck.Failed }.keys.toList()
                    .forEach { checkToken(request, checks, it) }

            else -> return
        }
        publish(request)
    }

    private suspend fun startRequests(request: Request) {
        val asksSources = request.intent is SearchIntent.Words ||
            request.intent is SearchIntent.Address
        request.findsWords = asksSources && UniversalSearchQuery(request.text).hasSearchableWords
        addonSearch?.search(if (request.findsWords) request.text else "")
        if (request.findsWords) searchChats(request) else request.chats = emptyList()
        if (request.intent is SearchIntent.Address) startChecks(request)
    }

    /** Matches the query on the device again, off the main thread. A newer match takes over from this one. */
    private fun match(request: Request) {
        val intent = request.intent ?: return
        request.matchJob?.cancel()
        request.matchJob = request.scope.launch {
            val data = SearchData.read(catalogueSites()) ?: return@launch
            request.data = data
            if (request.text.isEmpty()) {
                request.localHits = emptyList()
                publish(request)
                return@launch
            }

            val context = request.rankingContext
            val addresses = queryAddresses(request)
            // A token whose check has failed may still come with a late answer
            val unconfirmedTokens = request.checks?.failedTokens.orEmpty()
            val hits = withContext(Dispatchers.Default) {
                val job = currentCoroutineContext()
                when (intent) {
                    is SearchIntent.AppLink -> emptyList()

                    is SearchIntent.Page -> data.pageMatches(intent.website, context)

                    else -> data.matches(
                        UniversalSearchQuery(request.text),
                        addresses,
                        unconfirmedTokens,
                        context,
                        fieldCache
                    ) { job.ensureActive() }
                }
            }
            request.localHits = hits
            publish(request)
        }
    }

    /** The typed address in each chain that accepts it, or the one its domain has resolved to. Null for other text. */
    private fun queryAddresses(request: Request): List<ChainAddress>? {
        val address = request.address ?: return null
        return address.addresses + request.checks?.foundAddresses.orEmpty()
    }

    /**
     * Wallet data updates arrive in bursts, faster than a match may take, so they are collected into one that starts
     * after the current one ends
     */
    private fun scheduleRefresh(request: Request) {
        if (request.refreshJob?.isActive == true) return
        request.refreshJob = request.scope.launch {
            delay(REFRESH_DEBOUNCE)
            request.matchJob?.join()
            match(request)
        }
    }

    private fun publish(request: Request) {
        val requestIntent = request.intent ?: return
        val data = request.data ?: return
        val localHits = request.localHits ?: return
        val addonMatches = addonRows(request)
        val isLoadingAddon = request.text.isNotEmpty() && addonSearch?.isLoading == true
        request.publishJob?.cancel()
        request.publishJob = request.scope.launch {
            val chats = request.chats
            val hasFoundChats = request.hasFoundChats
            val suggestedChats = request.suggestedChats
            val checks = request.checks
            val intent = checks?.let { SearchIntent.Address(it.isPending) } ?: requestIntent
            val loading = checks?.loadingSections.orEmpty() + setOfNotNull(
                SearchSectionKind.CHATS.takeIf { request.isLoadingChats },
                SearchSectionKind.ADDON.takeIf { isLoadingAddon }
            )
            val failed = checks?.failedSections.orEmpty()
            val externalWallets = checks?.externalWallets(data::hasWallet).orEmpty()
            val context = request.rankingContext
            val result = withContext(Dispatchers.Default) {
                if (request.text.isEmpty()) {
                    return@withContext browseResult(
                        data,
                        chats,
                        suggestedChats,
                        addonMatches
                    )
                }

                val query = UniversalSearchQuery(
                    request.text,
                    externalWallets.mapTo(HashSet()) { it.address }
                )
                val chatDocuments = chats.map(SearchDocuments::chat)
                val answers = chatDocuments + externalWallets.map(SearchDocuments::externalWallet)
                val answerHits = UniversalSearchEngine.search(
                    query,
                    answers.map(::IndexedSearchDocument),
                    context
                )
                val hits = if (answerHits.isEmpty()) {
                    localHits
                } else {
                    (localHits + answerHits).sortedBy { it.rank }
                }
                // The Agent also finds chats by their messages, but those of the previous text have to match this one
                val shownChats = if (hasFoundChats) {
                    chatDocuments
                } else {
                    val matchedKeys = answerHits.mapTo(HashSet()) { it.document.key }
                    chatDocuments.filter { it.key in matchedKeys }
                }
                val layout = SearchLayoutBuilder.build(
                    query,
                    intent,
                    hits,
                    orderedRows = mapOf(
                        SearchSectionKind.CHATS to shownChats.map(SearchLayoutBuilder::row),
                        SearchSectionKind.ADDON to addonMatches
                    ),
                    request.origin,
                    loading,
                    failed
                )
                val rows = layout.sections.flatMap { it.rows } + listOfNotNull(layout.bestMatch)
                SearchResult(
                    request.text,
                    layout = layout,
                    futuresRows = futuresRows(data, rows)
                )
            }
            if (result == request.result) return@launch
            request.result = result
            request.onResult(result)
        }
    }

    private fun addonRows(request: Request): List<SearchRow> {
        val addonRows = UiAddon.searchAddon?.searchRows ?: return emptyList()
        val matches = when {
            request.text.isEmpty() -> addonSearch?.featured
            request.intent is SearchIntent.Page || request.intent is SearchIntent.AppLink -> null
            else -> addonSearch?.matches(request.text)
        }
        return matches.orEmpty().take(SearchLayoutBuilder.MAX_SECTION_ROWS).map {
            SearchRow(
                "${SearchEntityKind.ADDON_ITEM.idPrefix}:${addonRows.identity(it)}",
                SearchTarget.AddonMatch(it)
            )
        }
    }

    private fun browseResult(
        data: SearchData,
        chats: List<AgentThreadSearchResult>,
        suggestedChats: List<AgentHint>,
        addonMatches: List<SearchRow>
    ): SearchResult {
        val futures = data.recentAndTrendingFutures()
        return SearchResult(
            keyword = "",
            browse = SearchBrowse(
                recentChats = chats.map(SearchDocuments::chat).map(SearchLayoutBuilder::row),
                suggestedChats = suggestedChats,
                tokens = data.recentAndTrendingTokens(),
                apps = data.recentAndTrendingApps(),
                futures = futures,
                addonMatches = addonMatches
            ),
            futuresRows = futuresRows(data, futures.recent + futures.trending)
        )
    }

    private fun futuresRows(data: SearchData, rows: List<SearchRow>) = data.futures
        ?.rowValues(rows.mapNotNull { (it.target as? SearchTarget.FuturesMarket)?.assetId })
        .orEmpty()

    private fun browseChats(request: Request) {
        request.chats = AgentSearchSuggestions.cachedRecent()
        request.chatsJob?.cancel()
        request.chatsJob = request.scope.launch {
            request.chats = askAgent { AgentSearchSuggestions.recent() } ?: return@launch
            publish(request)
        }
        if (request.suggestedChats.isEmpty()) suggestChats(request)
    }

    private fun suggestChats(request: Request) {
        request.isSupportSuggested = AgentSearchSuggestions.isSupportSuggested
        request.suggestionsJob?.cancel()
        request.suggestionsJob = request.scope.launch {
            request.suggestedChats = AgentSearchSuggestions.suggested()
            publish(request)
        }
    }

    private fun searchChats(request: Request) {
        request.chatsJob?.cancel()
        request.chatsJob = request.scope.launch {
            // Without the user's consent the Agent is not asked, so there is nothing to wait for
            val hasConsent = try {
                WalletCore.call(ApiMethod.AgentV2.GetConsent())
            } catch (_: JSWebViewBridge.ApiError) {
                false
            }
            if (!hasConsent) {
                request.chats = emptyList()
                publish(request)
                return@launch
            }
            request.isLoadingChats = !request.hasFoundChats || request.chats.isEmpty()
            publish(request)
            val chats = askAgent {
                withTimeoutOrNull(REQUEST_TIMEOUT) { AgentSearchSuggestions.search(request.text) }
            }
            request.isLoadingChats = false
            if (chats != null) {
                request.chats = chats
                request.hasFoundChats = true
            }
            publish(request)
        }
    }

    /** Null when the Agent drops the request by itself, as it does once a chat is deleted */
    private suspend fun <T> askAgent(block: suspend () -> T): T? = try {
        block()
    } catch (_: CancellationException) {
        currentCoroutineContext().ensureActive()
        null
    }

    private suspend fun startChecks(request: Request) {
        val address = request.address ?: return
        val data = SearchData.read(catalogueSites()) ?: return
        val checks = SearchChecks(AccountStore.activeAccount?.network ?: return, address)
        val unknownTokens = address.addresses.filter { isUnknownToken(checks, it) }
        request.checks = checks
        checks.unsavedWalletChains(data::hasWallet).forEach { checkWallet(request, checks, it) }
        unknownTokens.forEach { checkToken(request, checks, it) }
    }

    private fun checkWallet(request: Request, checks: SearchChecks, chain: MBlockchain) {
        checks.wallets[chain] = SearchCheck.Pending
        request.scope.launch {
            val check = runCheck {
                val info = WalletCore.call(
                    ApiMethod.WalletData.GetAddressInfo(chain, checks.network, checks.address.text)
                )
                val address = info.resolvedAddress?.takeIf { it.isNotEmpty() }
                when {
                    info.error in INVALID_ADDRESS_ERRORS -> SearchCheck.Missing

                    info.error != null || address == null -> SearchCheck.Failed

                    else -> SearchCheck.Found(
                        ChainAddress(chain, address),
                        info.addressName?.takeIf { it.isNotEmpty() }
                    )
                }
            }
            // What a domain names is searched by its address too
            val unknownToken = (check as? SearchCheck.Found)?.address
                ?.takeIf { isUnknownToken(checks, it) }
            checks.wallets[chain] = check
            unknownToken?.let { checkToken(request, checks, it) }
            if (check is SearchCheck.Found) {
                match(request)
            } else {
                publish(request)
            }
        }
    }

    /** Whether the SDK may know a token at [address] that the device does not */
    private suspend fun isUnknownToken(checks: SearchChecks, address: ChainAddress): Boolean {
        if (address in checks.tokens || !address.chain.canImportTokens) return false
        val data = SearchData.read(catalogueSites()) ?: return false
        return data.supportsChain(address.chain) &&
            withContext(Dispatchers.Default) { !data.hasToken(address) }
    }

    private fun checkToken(request: Request, checks: SearchChecks, address: ChainAddress) {
        val accountId = AccountStore.activeAccountId ?: return
        checks.tokens[address] = SearchCheck.Pending
        request.scope.launch {
            checks.tokens[address] = runCheck {
                WalletCore.call(
                    ApiMethod.Tokens.ImportToken(accountId, address.chain, address.address)
                )
                val tokenId = WalletCore.call(
                    ApiMethod.Tokens.BuildTokenId(address.chain.name, address.address)
                )
                // The catalogue receives the token as an update of its own, right after the call returns
                val isAdded = withTimeoutOrNull(TOKEN_UPDATE_TIMEOUT) {
                    while (TokenStore.getToken(tokenId) == null) delay(TOKEN_UPDATE_INTERVAL)
                    true
                } == true
                if (isAdded) SearchCheck.Found(address) else SearchCheck.Missing
            }
            match(request)
        }
    }

    private suspend fun runCheck(check: suspend () -> SearchCheck): SearchCheck = try {
        withTimeout(REQUEST_TIMEOUT) { check() }
    } catch (_: TimeoutCancellationException) {
        SearchCheck.Failed
    } catch (e: CancellationException) {
        throw e
    } catch (e: JSWebViewBridge.ApiError) {
        if (e.parsed.type in INVALID_ADDRESS_TYPES) SearchCheck.Missing else SearchCheck.Failed
    } catch (_: Exception) {
        SearchCheck.Failed
    }

    override fun onBridgeUpdate(update: ApiUpdate) {
        val agentUpdate = (update as? ApiUpdate.ApiUpdateAgentV2)?.update
        if (agentUpdate !is AgentV2Update.ThreadChanged &&
            agentUpdate !is AgentV2Update.RuntimeReady
        ) {
            return
        }
        scope.launch { request?.let(::refreshChats) }
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        if (walletEvent == WalletEvent.TokensChanged) warmUp()
        val request = request ?: return
        when (walletEvent) {
            is WalletEvent.AccountChangedInApp,
            is WalletEvent.AccountChanged,
            WalletEvent.AccountsReset -> cancel()

            WalletEvent.AgentThreadCreated -> refreshChats(request)

            is WalletEvent.AgentThreadDeleted -> {
                // The server's list still comes with the thread for a while, so it leaves at once
                request.chats = request.chats.filterNot { it.thread.id == walletEvent.threadId }
                publish(request)
                refreshChats(request)
            }

            WalletEvent.TokensChanged,
            WalletEvent.FuturesAvailabilityChanged,
            WalletEvent.BaseCurrencyChanged,
            WalletEvent.BalanceChanged,
            WalletEvent.NftsUpdated,
            WalletEvent.DappsCountUpdated -> scheduleRefresh(request)

            WalletEvent.ConfigReceived -> {
                // Contact Support among the suggestions follows its entry point, which a config can change alone
                if (request.text.isEmpty() &&
                    request.isSupportSuggested != AgentSearchSuggestions.isSupportSuggested
                ) {
                    suggestChats(request)
                }
                scheduleRefresh(request)
            }

            // Prices arrive all the time, also those that change nothing here
            WalletEvent.PerpsUpdated ->
                if (FuturesSnapshot.read(AccountStore.activeAccount) != request.data?.futures) {
                    scheduleRefresh(request)
                }

            WalletEvent.AddonsChanged -> {
                addonSearch?.isActive = true
                addonSearch?.search(if (request.findsWords) request.text else "")
                publish(request)
            }

            else -> if (addonSearch?.refreshesOn(walletEvent) == true) publish(request)
        }
    }

    private fun refreshChats(request: Request) {
        when {
            request.text.isEmpty() -> browseChats(request)
            request.findsWords -> searchChats(request)
        }
    }

    /** The first query would otherwise wait for every token's fields. The catalogue may load later than the search. */
    private fun warmUp() {
        val tokenCount = TokenStore.tokens.size + TokenStore.swapAssets.orEmpty().size
        if (tokenCount <= warmedUpTokenCount) return
        warmedUpTokenCount = tokenCount
        warmUpJob?.cancel()
        warmUpJob = scope.launch(Dispatchers.Default) {
            val usesLocalizedNames = WGlobalStorage.getUseLocalizedTokenNames()
            TokenStore.tokens.values.chunked(WARM_UP_BATCH).forEach { tokens ->
                tokens.forEach {
                    val swapAsset = TokenStore.swapAssetsMap?.get(it.tokenId)
                    TokenSearchDocuments.warmUp(it, swapAsset, usesLocalizedNames)
                }
                yield()
            }
        }
    }

    private companion object {
        val REQUEST_TIMEOUT = 5.seconds
        val REFRESH_DEBOUNCE = 400.milliseconds
        val TOKEN_UPDATE_TIMEOUT = 300.milliseconds
        val TOKEN_UPDATE_INTERVAL = 50.milliseconds
        const val WARM_UP_BATCH = 64

        val INVALID_ADDRESS_ERRORS = setOf(
            MApiAnyDisplayError.INVALID_ADDRESS,
            MApiAnyDisplayError.INVALID_TO_ADDRESS,
            MApiAnyDisplayError.INVALID_ADDRESS_FORMAT
        )
        val INVALID_ADDRESS_TYPES = setOf(
            MBridgeError.Type.INVALID_ADDRESS,
            MBridgeError.Type.INVALID_TO_ADDRESS,
            MBridgeError.Type.INVALID_ADDRESS_FORMAT
        )
    }
}
