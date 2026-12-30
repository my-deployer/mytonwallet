package io.mywallet.app_air.uibrowser.search

import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import java.net.IDN
import java.net.URLDecoder

internal data class SearchWebsite(val url: String, val displayText: String)

/**
 * The parts of a link. A browser opens links that `java.net.URI` refuses, with an international host, an underscore
 * in it or bare symbols after it, so this reads them too.
 */
internal class SearchLink private constructor(
    val scheme: String,
    val userInfo: String?,
    /** In lowercase, with an international name in its ASCII form */
    val host: String,
    val port: Int?,
    val path: String,
    /** The query and the fragment, with their marks */
    val suffix: String
) {
    companion object {
        private val LINK =
            Regex("^([a-z][a-z0-9+.-]*)://([^/?#\\\\]*)([^?#]*)(.*)$", RegexOption.IGNORE_CASE)
        private val AUTHORITY =
            Regex("^(?:(.*)@)?(\\[[0-9a-f:.]+\\]|[^:]*)(?::(\\d*))?$", RegexOption.IGNORE_CASE)
        private val HOST = Regex("^(?:[a-z0-9._-]+|\\[.+\\])$")

        fun parse(text: String): SearchLink? {
            val (scheme, authority, path, suffix) =
                LINK.find(text.trim())?.destructured ?: return null
            val parts = AUTHORITY.find(authority)?.groupValues ?: return null
            val host = asciiHost(parts[2])?.takeIf(HOST::matches) ?: return null
            return SearchLink(
                scheme.lowercase(),
                parts[1].takeIf { '@' in authority },
                host,
                parts[3].toIntOrNull(),
                path,
                suffix
            )
        }

        private fun asciiHost(host: String): String? =
            runCatching { IDN.toASCII(host, IDN.ALLOW_UNASSIGNED).lowercase() }.getOrNull()
    }
}

/** Tells web links apart: which page a link opens, and which app it belongs to */
internal object SearchLinks {
    private val TELEGRAM_HOSTS = setOf("t.me", "telegram.me")
    private val DEFAULT_PORTS = mapOf("http" to 80, "https" to 443)
    private val SCHEME = Regex("^[A-Za-z][A-Za-z0-9+.-]*://")

    /** The host of an app, or its bot for a Telegram mini app, as all of those share one host */
    fun appId(url: String?): String? {
        val link = url?.let(SearchLink::parse)
            ?: return url?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        val name = link.host.removePrefix("www.")
        if (name !in TELEGRAM_HOSTS) return name
        val bot = link.path.split('/').firstOrNull { it.isNotEmpty() }?.lowercase()
        return if (bot == null) "t.me" else "t.me/$bot"
    }

    /** One text for every spelling of a link to a page: its scheme and host in lowercase, without a default port */
    fun pageId(url: String): String {
        val link = SearchLink.parse(url) ?: return url
        return buildString {
            append(link.scheme).append("://")
            link.userInfo?.let { append(it).append('@') }
            append(link.host)
            link.port?.takeIf { it != DEFAULT_PORTS[link.scheme] }?.let { append(':').append(it) }
            append(link.path.ifEmpty { "/" })
            append(link.suffix)
        }
    }

    fun host(url: String?): String? = url?.let(SearchLink::parse)?.host

    /** The page that [text] is a link to, with its scheme or without */
    fun website(text: String): SearchWebsite? {
        if (text.any { it.isWhitespace() }) return null
        val address = text.replaceFirst(SCHEME, "")
        val link = SearchLink.parse(if (address == text) "https://$text" else text) ?: return null
        if (link.scheme != "http" && link.scheme != "https") return null
        if (link.userInfo != null || !isWebHost(link.host)) return null
        return SearchWebsite("${link.scheme}://$address", displayText(address))
    }

    private fun isWebHost(host: String): Boolean {
        if (host == "localhost" || host.startsWith("[")) return true
        val parts = host.split(".")
        if (parts.size == 4 && parts.all { it.toUByteOrNull() != null }) return true
        // A number, as in `1.5`, is no domain
        return parts.size > 1 && parts.none { it.isEmpty() } && parts.last().first().isLetter()
    }

    private fun displayText(address: String): String {
        val text = address.removeSuffix("/")
        // `URLDecoder` reads a plus as a space, which it is not in a path
        return runCatching { URLDecoder.decode(text.replace("+", "%2B"), "UTF-8") }
            .getOrDefault(text)
    }
}

internal object SearchWebIntent {
    /** The page [rawText] names. A bare wallet domain names a wallet, while a page under it is a page. */
    fun website(
        rawText: String,
        supportedChains: List<MBlockchain> = MBlockchain.supportedChains
    ): SearchWebsite? {
        val text = rawText.trim()
        val domain = text.lowercase()
        return SearchLinks.website(text)
            ?.takeUnless { supportedChains.any { it.isValidDNS(domain) } }
    }
}
