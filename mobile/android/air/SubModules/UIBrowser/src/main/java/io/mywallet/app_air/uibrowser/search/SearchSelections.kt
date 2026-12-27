package io.mywallet.app_air.uibrowser.search

import io.mywallet.app_air.walletcontext.cacheStorage.WCacheStorage
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import org.json.JSONArray
import org.json.JSONObject

/** When each result was opened from search, by [SearchDocument.key] */
class SearchSelections(val timesByKey: Map<String, List<Long>> = emptyMap()) {
    class Summary(val count: Int, val lastSelectedAt: Long)

    /** The selections that still count at [now] */
    fun summaries(now: Long): Map<String, Summary> = countingAt(now)
        .mapValues { (_, times) -> Summary(times.size, times.max()) }

    fun withSelection(key: String, now: Long): SearchSelections {
        val times = countingAt(now)
        val updated = times + (key to times[key].orEmpty() + now)
        return SearchSelections(
            updated.entries
                .sortedWith { a, b -> compareRecency(a, b) }
                .take(MAX_RESULTS)
                .associate { it.key to it.value }
        )
    }

    fun without(kind: SearchEntityKind) =
        SearchSelections(timesByKey.filterKeys { !it.startsWith("${kind.idPrefix}:") })

    private fun countingAt(now: Long): Map<String, List<Long>> = timesByKey
        .mapValues { (_, times) -> times.filter { now - it < LIFETIME_MS } }
        .filterValues { it.isNotEmpty() }

    private fun compareRecency(
        a: Map.Entry<String, List<Long>>,
        b: Map.Entry<String, List<Long>>
    ): Int {
        val byTime = b.value.max().compareTo(a.value.max())
        if (byTime != 0) return byTime
        val byId = compareCodePoints(a.key.substringAfter(':'), b.key.substringAfter(':'))
        return if (byId != 0) byId else compareCodePoints(a.key, b.key)
    }

    private companion object {
        const val MAX_RESULTS = 100
        const val LIFETIME_MS = 30L * 24 * 60 * 60 * 1000
    }
}

/**
 * Keeps [SearchSelections] of each wallet on the device. The key ends with the account id, so
 * [WCacheStorage.clean] drops it with the wallet, and nothing is kept in memory to outlive that.
 */
internal object SearchSelectionStore {
    private const val KEY_PREFIX = "searchSelections."

    fun selections(accountId: String): SearchSelections {
        val json = WCacheStorage.getAddonString(KEY_PREFIX + accountId) ?: return SearchSelections()
        return runCatching { SearchSelections(parse(json)) }.getOrDefault(SearchSelections())
    }

    fun save(accountId: String, key: String, now: Long = System.currentTimeMillis()) {
        // A wallet removed under an open search takes no record
        if (accountId !in WGlobalStorage.accountIds()) return
        write(accountId, selections(accountId).withSelection(key, now))
    }

    /** The keys of [kind] go with its results, as those of past searches hold their texts */
    fun remove(accountId: String, kind: SearchEntityKind) =
        write(accountId, selections(accountId).without(kind))

    private fun write(accountId: String, selections: SearchSelections) {
        val json = JSONObject(selections.timesByKey.mapValues { JSONArray(it.value) })
        WCacheStorage.setAddonString(KEY_PREFIX + accountId, json.toString())
    }

    private fun parse(text: String): Map<String, List<Long>> {
        val json = JSONObject(text)
        return json.keys().asSequence().associateWith { key ->
            val times = json.getJSONArray(key)
            (0 until times.length()).map(times::getLong)
        }
    }
}
