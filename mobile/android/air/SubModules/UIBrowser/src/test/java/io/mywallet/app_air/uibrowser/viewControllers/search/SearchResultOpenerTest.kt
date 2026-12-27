package io.mywallet.app_air.uibrowser.viewControllers.search

import io.mywallet.app_air.uibrowser.search.SearchTarget
import io.mywallet.app_air.uibrowser.search.SearchWebsite
import io.mywallet.app_air.walletcore.models.MExploreHistory
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SearchResultOpenerTest {
    private val shown = mutableListOf<SearchTarget>()
    private val remembered = mutableListOf<String>()
    private var canShow = true

    private val opener = SearchResultOpener(
        hasSecret = { "secret" in it },
        show = { target, onOpened ->
            if (canShow) {
                shown += target
                onOpened()
            }
            canShow
        },
        remember = { remembered += it }
    )

    private fun open(target: SearchTarget, key: String?) = runBlocking { opener.open(target, key) }

    private fun pastSearch(text: String) =
        SearchTarget.RecentSearch(MExploreHistory.HistoryItem(text, 0))

    private fun visitedSite(url: String) =
        SearchTarget.Site(MExploreHistory.VisitedSite("", "Page", url, 0))

    @Test
    fun `a saved result with a secret neither opens nor leaves a record`() {
        assertFalse(open(pastSearch("my secret phrase"), "recent-search:my secret phrase"))
        assertFalse(open(visitedSite("https://x.io/secret"), "site:https://x.io/secret"))

        assertTrue(shown.isEmpty())
        assertTrue(remembered.isEmpty())
    }

    @Test
    fun `a page that was typed is not checked again`() {
        val page = "https://x.io/secret"
        val typed = SearchTarget.Website(SearchWebsite(page, page))
        assertTrue(open(typed, null))
        assertEquals(listOf<SearchTarget>(typed), shown)
    }

    @Test
    fun `only a result that has opened is remembered`() {
        canShow = false
        assertFalse(open(pastSearch("query"), "recent-search:query"))
        assertTrue(remembered.isEmpty())

        canShow = true
        assertTrue(open(pastSearch("query"), "recent-search:query"))
        assertTrue(open(visitedSite("https://x.io/"), null))
        assertEquals(listOf("recent-search:query"), remembered)
        assertEquals(2, shown.size)
    }
}
