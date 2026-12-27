package io.mywallet.app_air.walletbasecontext.utils

import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class TimedDownloadTest {
    private val workers = Executors.newCachedThreadPool()
    private val dnsAnswer = CountDownLatch(1)

    @After
    fun tearDown() {
        dnsAnswer.countDown()
        workers.shutdownNow()
    }

    @Test
    fun `returns the whole body`() {
        val connection = FakeConnection(body = byteArrayOf(1, 2, 3))
        val answer = TimedDownload(connection, 5_000, workers).run()

        assertEquals(200, answer.status)
        assertEquals("image/webp", answer.type)
        assertArrayEquals(byteArrayOf(1, 2, 3), answer.bytes)
    }

    @Test(timeout = 5_000)
    fun `stops a body that goes silent after its first bytes`() {
        val connection = FakeConnection(body = byteArrayOf(1), isSilentAfterBody = true)

        assertThrows(IOException::class.java) { TimedDownload(connection, 100, workers).run() }
    }

    @Test(timeout = 5_000)
    fun `stops a body that keeps coming slowly`() {
        val connection = FakeConnection(body = ByteArray(1_000), delayMs = 20)

        assertThrows(IOException::class.java) { TimedDownload(connection, 100, workers).run() }
    }

    @Test
    fun `refuses a body that ends after the time is over`() {
        val connection = FakeConnection(body = byteArrayOf(1), endDelayMs = 300)

        assertThrows(IOException::class.java) { TimedDownload(connection, 100, workers).run() }
    }

    @Test(timeout = 5_000)
    fun `does not wait for a DNS lookup that cannot be interrupted`() {
        val connection = FakeConnection(body = byteArrayOf(1), dnsAnswer = dnsAnswer)

        assertThrows(IOException::class.java) { TimedDownload(connection, 100, workers).run() }
    }

    @Test(timeout = 5_000)
    fun `closes the connection when it is cancelled`() {
        val connection = FakeConnection(body = byteArrayOf(1), isSilentAfterBody = true)
        val download = TimedDownload(connection, 60_000, workers)
        workers.execute {
            Thread.sleep(50)
            download.cancel()
        }

        assertThrows(IOException::class.java) { download.run() }
    }

    @Test
    fun `sends no request when it was cancelled before`() {
        val connection = FakeConnection(body = byteArrayOf(1))
        val download = TimedDownload(connection, 5_000, workers)
        download.cancel()

        assertThrows(IOException::class.java) { download.run() }
        assertTrue(!connection.isRequested)
    }

    private class FakeConnection(
        private val body: ByteArray,
        private val isSilentAfterBody: Boolean = false,
        private val delayMs: Long = 0,
        private val endDelayMs: Long = 0,
        private val dnsAnswer: CountDownLatch? = null
    ) : HttpURLConnection(URL("https://example.com")) {
        private val closed = CountDownLatch(1)
        var isRequested = false

        override fun getResponseCode(): Int {
            isRequested = true
            while (dnsAnswer != null && dnsAnswer.count > 0) {
                try {
                    dnsAnswer.await()
                } catch (_: InterruptedException) {
                    // A lookup goes on after an interrupt
                }
            }
            return HTTP_OK
        }

        override fun getContentType() = "image/webp"

        override fun getInputStream() = object : InputStream() {
            private var position = 0

            override fun read(): Int {
                Thread.sleep(delayMs)
                if (position < body.size) return body[position++].toInt()
                if (isSilentAfterBody) {
                    closed.await()
                    throw IOException("Socket closed")
                }
                Thread.sleep(endDelayMs)
                return -1
            }

            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                val byte = read()
                if (byte < 0) return -1
                buffer[offset] = byte.toByte()
                return 1
            }
        }

        override fun disconnect() = closed.countDown()

        override fun connect() = Unit

        override fun usingProxy() = false
    }
}
