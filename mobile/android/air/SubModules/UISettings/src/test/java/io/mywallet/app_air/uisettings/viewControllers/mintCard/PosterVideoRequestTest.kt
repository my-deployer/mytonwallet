package io.mywallet.app_air.uisettings.viewControllers.mintCard

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class PosterVideoRequestTest {
    @Test
    fun onlyVisiblePostersStartDownloadsAndScrollingDoesNotRetryFailures() {
        val request = PosterVideoRequest()
        repeat(120) {
            request.hide()
            assertNull(request.start(false))
        }
        val visible = requireNotNull(request.start(true))
        request.hide()
        assertNull(request.start(true))
        request.complete(visible)
        repeat(120) { assertNull(request.start(true)) }
        request.hide()
        assertNull(request.start(false))
        assertNotNull(request.start(true))
    }

    @Test
    fun successfulDownloadDoesNotRetryAFailedPlayerOnEveryScrollFrame() {
        val request = PosterVideoRequest()
        val visible = requireNotNull(request.start(true))
        assertEquals(true, request.complete(visible))
        repeat(120) { assertNull(request.start(true)) }
        request.hide()
        assertNotNull(request.start(true))
    }

    @Test
    fun recycledPosterIgnoresLateCompletion() {
        val request = PosterVideoRequest()
        val previous = requireNotNull(request.start(true))
        request.reset()
        val current = requireNotNull(request.start(true))
        assertEquals(false, request.complete(previous))
        assertNull(request.start(true))
        assertEquals(true, request.complete(current))
    }
}
