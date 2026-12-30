package io.mywallet.app_air.uisettings.viewControllers.mintCard

// The looping pager attaches all five types and calls play on every visible scroll frame.
internal class PosterVideoRequest {
    private var pending: Any? = null
    private var attemptedWhileVisible = false

    fun start(visible: Boolean): Any? {
        if (!visible || attemptedWhileVisible) return null
        attemptedWhileVisible = true
        if (pending != null) return null
        return Any().also { pending = it }
    }

    fun complete(request: Any): Boolean {
        if (pending !== request) return false
        pending = null
        return true
    }

    fun hide() {
        attemptedWhileVisible = false
    }

    fun reset() {
        pending = null
        attemptedWhileVisible = false
    }
}
