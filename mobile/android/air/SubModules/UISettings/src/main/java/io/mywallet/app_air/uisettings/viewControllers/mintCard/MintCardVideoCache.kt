package io.mywallet.app_air.uisettings.viewControllers.mintCard

import android.content.Context
import io.mywallet.app_air.walletcore.MYWALLET_CARDS_MINT_BASE_URL
import io.mywallet.app_air.walletcore.moshi.ApiMyWalletCardType
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// Multiple posters in the looping pager can request the same movie before it reaches disk.
object MintCardVideoCache {

    private const val MOOV = 0x6d6f6f76
    private const val MDAT = 0x6d646174

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    // The request identity also prevents a download from publishing after a cache clear.
    private val inFlight = mutableMapOf<ApiMyWalletCardType, Any>()

    // type -> callbacks waiting for that download to finish.
    private val waiters = mutableMapOf<ApiMyWalletCardType, MutableList<(File?) -> Unit>>()

    private fun remoteUrl(type: ApiMyWalletCardType): String =
        "${MYWALLET_CARDS_MINT_BASE_URL}mtw_card_${type.name.lowercase()}.h264.mp4"

    private fun cacheFile(context: Context, type: ApiMyWalletCardType): File {
        val dir = File(context.cacheDir, "mint-cards")
        return File(dir, "mtw_card_${type.name.lowercase()}.h264.mp4")
    }

    suspend fun clear(context: Context): Boolean = withContext(Dispatchers.IO) {
        val dir = File(context.applicationContext.cacheDir, "mint-cards")
        val (cancelled, cleared) = synchronized(inFlight) {
            val callbacks = waiters.values.flatten()
            inFlight.clear()
            waiters.clear()
            callbacks to (!dir.exists() || dir.deleteRecursively())
        }
        withContext(Dispatchers.Main) {
            cancelled.forEach { runCatching { it(null) } }
        }
        cleared
    }

    fun ensure(context: Context, type: ApiMyWalletCardType, onReady: (File?) -> Unit) {
        val appContext = context.applicationContext
        val request = Any()
        val startNow = synchronized(inFlight) {
            waiters.getOrPut(type) { mutableListOf() }.add(onReady)
            if (inFlight.containsKey(type)) {
                false
            } else {
                inFlight[type] = request
                true
            }
        }
        if (!startNow) return

        scope.launch {
            val file = runCatching { downloadBlocking(appContext, type, request) }.getOrNull()
            val callbacks = synchronized(inFlight) {
                if (inFlight[type] !== request) {
                    emptyList()
                } else {
                    inFlight.remove(type)
                    waiters.remove(type) ?: emptyList()
                }
            }
            if (callbacks.isNotEmpty()) {
                withContext(Dispatchers.Main) {
                    callbacks.forEach { runCatching { it(file) } }
                }
            }
        }
    }

    // Earlier clients could persist an error page or a truncated movie. Check the top-level
    // boxes of our non-fragmented MP4s without reading the media payload.
    private fun isCompleteMovie(file: File): Boolean {
        if (!file.isFile) return false
        return RandomAccessFile(file, "r").use { input ->
            val length = input.length()
            var hasMetadata = false
            var hasMedia = false
            repeat(64) {
                val offset = input.filePointer
                if (offset == length) return@use hasMetadata && hasMedia
                if (length - offset < 8) return@use false
                val size = input.readInt().toLong()
                if (size !in 8..(length - offset)) return@use false
                when (input.readInt()) {
                    MOOV -> hasMetadata = size > 8
                    MDAT -> hasMedia = size > 8
                }
                input.seek(offset + size)
            }
            false
        }
    }

    private fun downloadBlocking(context: Context, type: ApiMyWalletCardType, request: Any): File {
        val target = cacheFile(context, type)
        if (isCompleteMovie(target)) return target

        target.parentFile?.mkdirs()
        val tmp = File.createTempFile("${target.name}.", ".part", target.parentFile)
        try {
            val connection = URL(remoteUrl(type)).openConnection() as HttpURLConnection
            try {
                connection.connectTimeout = 15_000
                connection.readTimeout = 30_000
                val statusCode = connection.responseCode
                val mime = connection.contentType?.substringBefore(';')?.trim()
                if (statusCode != HttpURLConnection.HTTP_OK || !mime.equals("video/mp4", true)) {
                    throw IOException("Invalid card video response")
                }
                val length = connection.contentLength
                val bytes = connection.inputStream.use { input ->
                    tmp.outputStream().use { output -> input.copyTo(output) }
                }
                if ((length >= 0 && length.toLong() != bytes) || !isCompleteMovie(tmp)) {
                    throw IOException("Incomplete card video")
                }
            } finally {
                connection.disconnect()
            }
            synchronized(inFlight) {
                if (inFlight[type] !== request) throw IOException("Card video cache was cleared")
                if (!tmp.renameTo(target)) {
                    throw IOException("Cannot publish card video")
                }
            }
        } finally {
            tmp.delete()
        }
        return target
    }
}
