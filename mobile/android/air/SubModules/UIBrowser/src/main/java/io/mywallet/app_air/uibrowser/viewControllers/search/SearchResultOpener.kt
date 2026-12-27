package io.mywallet.app_air.uibrowser.viewControllers.search

import io.mywallet.app_air.uibrowser.search.SearchTarget

/** Opens results of the search. One that would send a secret out of the app stays closed and leaves no record. */
internal class SearchResultOpener(
    private val hasSecret: suspend (text: String) -> Boolean,
    /** Shows the target, calls `onOpened` once it did, and returns false when there is nothing to open now */
    private val show: (target: SearchTarget, onOpened: () -> Unit) -> Boolean,
    private val remember: (key: String) -> Unit
) {
    /** [key] is what the selection of the result is stored under, null to store none */
    suspend fun open(target: SearchTarget, key: String?): Boolean {
        if (target.savedText?.let { hasSecret(it) } == true) return false
        return show(target) { key?.let(remember) }
    }
}
