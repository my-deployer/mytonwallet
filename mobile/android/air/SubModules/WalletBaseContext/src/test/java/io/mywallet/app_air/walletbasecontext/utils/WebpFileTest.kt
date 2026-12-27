package io.mywallet.app_air.walletbasecontext.utils

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WebpFileTest {
    private val size = byteArrayOf(4, 1, 0, 0)
    private val whole =
        "RIFF".toByteArray() + size + "WEBP".toByteArray() + ByteArray(256)

    @Test
    fun acceptsAWholeFile() {
        assertTrue(isWholeWebp(whole))
    }

    @Test
    fun refusesACutFile() {
        assertFalse(isWholeWebp(whole.copyOf(whole.size - 1)))
        assertFalse(isWholeWebp(whole.copyOf(32)))
    }

    @Test
    fun refusesAnEmptyAnswerAndAnotherFormat() {
        assertFalse(isWholeWebp(ByteArray(0)))
        assertFalse(isWholeWebp("<html>a page of the provider</html>".toByteArray()))
    }
}
