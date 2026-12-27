package io.mywallet.app_air.uibrowser.search

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SearchLinksTest {
    private fun url(text: String) = SearchLinks.website(text)?.url

    @Test
    fun `a link that a browser opens is a page, however strict readers take it`() {
        val links = listOf(
            "https://кремль.рф",
            "https://my_app.vercel.app",
            "https://x.io/a|b",
            "https://x.io/?q={1}",
            "http://192.168.0.1:8080/a",
            "https://[::1]:8080/"
        )
        links.forEach { assertEquals(it, url(it)) }

        assertEquals("https://X.io/A?B#C", url("HTTPS://X.io/A?B#C"))
        assertEquals("https://кремль.рф/news", url("кремль.рф/news"))
        assertEquals("https://localhost:3000", url("localhost:3000"))
    }

    @Test
    fun `other text is no page`() {
        listOf(
            "btc",
            "1.5",
            "foo..bar",
            "foo.",
            "javascript:alert(1)",
            "ftp://x.io",
            "https://user@x.io",
            "https://a|b.com",
            "x.io a"
        ).forEach { assertNull(it, url(it)) }
    }

    @Test
    fun `an app and its pages are told by the host and the exact address`() {
        assertEquals("xn--e1ajeds9e.xn--p1ai", SearchLinks.appId("https://www.Кремль.рф/news"))
        assertEquals("my_app.vercel.app", SearchLinks.appId("https://my_app.vercel.app/a"))
        assertEquals("t.me/bot", SearchLinks.appId("https://t.me/Bot/app?startapp=a|b"))

        assertEquals(
            SearchLinks.pageId("https://xn--e1ajeds9e.xn--p1ai/"),
            SearchLinks.pageId("HTTPS://кремль.рф:443")
        )
        assertEquals("https://x.io/a|b?q={1}#C", SearchLinks.pageId("https://X.io/a|b?q={1}#C"))
        assertEquals("not a link", SearchLinks.pageId("not a link"))
    }
}
