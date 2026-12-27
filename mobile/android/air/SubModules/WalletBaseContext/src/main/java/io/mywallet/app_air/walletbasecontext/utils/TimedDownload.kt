package io.mywallet.app_air.walletbasecontext.utils

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.util.concurrent.CancellationException
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * One request with a limit on its whole duration. The timeouts of a connection restart with every read and leave out
 * the DNS lookup, which nothing can interrupt. So the request has a thread of its own, left behind when the time is over.
 */
internal class TimedDownload(
    private val connection: HttpURLConnection,
    private val timeoutMs: Int,
    private val workers: ExecutorService
) {
    class Answer(val status: Int, val type: String, val bytes: ByteArray)

    private val request: FutureTask<Answer> = FutureTask { load() }

    fun run(): Answer {
        workers.execute(request)
        try {
            return request.get(timeoutMs.toLong(), TimeUnit.MILLISECONDS)
        } catch (e: TimeoutException) {
            cancel()
            throw IOException("Download is out of time", e)
        } catch (e: CancellationException) {
            throw IOException("Download is cancelled", e)
        } catch (e: ExecutionException) {
            // A connection closed by another thread can fail with any exception
            throw IOException("Download failed", e)
        }
    }

    fun cancel() {
        request.cancel(true)
        // Closing a socket is not allowed on the main thread
        workers.execute(connection::disconnect)
    }

    private fun load(): Answer {
        try {
            connection.connectTimeout = timeoutMs
            connection.readTimeout = timeoutMs
            val status = connection.responseCode
            val type = connection.contentType.orEmpty()
            val bytes = if (status == HttpURLConnection.HTTP_OK) readBody() else ByteArray(0)
            return Answer(status, type, bytes)
        } finally {
            connection.disconnect()
        }
    }

    private fun readBody(): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
        connection.inputStream.use { input ->
            while (true) {
                val count = input.read(buffer)
                if (count < 0) return output.toByteArray()
                output.write(buffer, 0, count)
                if (request.isCancelled) throw IOException("Download is cancelled")
            }
        }
    }
}
