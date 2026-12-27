package io.mywallet.app_air.walletbasecontext.utils

import android.graphics.BitmapFactory
import android.os.SystemClock
import com.facebook.imagepipeline.image.EncodedImage
import com.facebook.imagepipeline.producers.BaseProducerContextCallbacks
import com.facebook.imagepipeline.producers.Consumer
import com.facebook.imagepipeline.producers.HttpUrlConnectionNetworkFetcher
import com.facebook.imagepipeline.producers.NetworkFetcher
import com.facebook.imagepipeline.producers.ProducerContext
import java.io.ByteArrayInputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Added to the address of a card picture, loads it from the older host alone. That host answers everywhere, so a palette
 * does not wait for the main one to time out. Fresco merges requests of one address, so only another address does it.
 */
const val OLDER_CARD_IMAGE_HOST_QUERY = "?palette"

/**
 * Loads the pictures of My Wallet cards from their main host, and from the address asked for when it fails.
 * The app keeps asking for the older address, so that the pictures it has already stored stay found. Every other picture is loaded by Fresco's own fetcher.
 */
internal class CardImageNetworkFetcher : HttpUrlConnectionNetworkFetcher(HTTP_DEFAULT_TIMEOUT) {
    private val executor = Executors.newFixedThreadPool(THREADS)
    private val downloadWorkers = Executors.newCachedThreadPool()

    // After a failure the cards queued behind it go straight to the older host instead of waiting in turn
    @Volatile
    private var skipMainHostUntil = 0L

    private class CardFetchState(
        consumer: Consumer<EncodedImage>,
        context: ProducerContext,
        val mainUrl: String
    ) : HttpUrlConnectionNetworkFetchState(consumer, context) {
        private val isFinished = AtomicBoolean()

        @Volatile
        private var download: TimedDownload? = null

        /** Only the first caller may report the outcome to Fresco */
        fun finish() = isFinished.compareAndSet(false, true)

        fun run(download: TimedDownload): TimedDownload.Answer {
            this.download = download
            throwIfFinished()
            return download.run()
        }

        fun cancelDownload() {
            download?.cancel()
        }

        fun throwIfFinished() {
            if (isFinished.get()) throw IOException("Card image is cancelled")
        }
    }

    // The host works, only this picture is missing or broken
    private class BadCardImageException(message: String) : IOException(message)

    override fun createFetchState(
        consumer: Consumer<EncodedImage>,
        context: ProducerContext
    ): HttpUrlConnectionNetworkFetchState {
        val url = context.imageRequest.sourceUri.toString()
        if (ApplicationContextHolder.isGramWallet ||
            !url.startsWith(FALLBACK_BASE_URL) ||
            url.endsWith(OLDER_CARD_IMAGE_HOST_QUERY)
        ) {
            return super.createFetchState(consumer, context)
        }
        val mainUrl = MAIN_BASE_URL + url.removePrefix(FALLBACK_BASE_URL)
        return CardFetchState(consumer, context, mainUrl)
    }

    override fun fetch(
        fetchState: HttpUrlConnectionNetworkFetchState,
        callback: NetworkFetcher.Callback
    ) {
        if (fetchState !is CardFetchState) return super.fetch(fetchState, callback)

        val future = executor.submit {
            try {
                val bytes = downloadFromEitherHost(fetchState)
                if (fetchState.finish()) {
                    callback.onResponse(ByteArrayInputStream(bytes), bytes.size)
                }
            } catch (e: IOException) {
                if (fetchState.finish()) callback.onFailure(e)
            }
        }
        fetchState.context.addCallbacks(object : BaseProducerContextCallbacks() {
            override fun onCancellationRequested() {
                if (!fetchState.finish()) return
                future.cancel(false)
                fetchState.cancelDownload()
                callback.onCancellation()
            }
        })
    }

    private fun downloadFromEitherHost(fetchState: CardFetchState): ByteArray {
        val isMainHostSkipped = SystemClock.elapsedRealtime() < skipMainHostUntil
        var hasMainHostFailed = false
        if (!isMainHostSkipped) {
            try {
                return download(fetchState, fetchState.mainUrl, MAIN_HOST_TIMEOUT_MS)
            } catch (_: BadCardImageException) {
                // The older host may still hold a good one
            } catch (_: IOException) {
                fetchState.throwIfFinished()
                hasMainHostFailed = true
            }
        }

        val bytes = try {
            download(fetchState, fetchState.uri.toString(), FALLBACK_HOST_TIMEOUT_MS)
        } catch (e: IOException) {
            fetchState.throwIfFinished()
            if (!isMainHostSkipped) throw e
            skipMainHostUntil = 0L
            return download(fetchState, fetchState.mainUrl, MAIN_HOST_TIMEOUT_MS)
        }
        // Without a network both hosts fail, which says nothing about the main one
        if (hasMainHostFailed) {
            skipMainHostUntil = SystemClock.elapsedRealtime() + SKIP_MAIN_HOST_MS
        }
        return bytes
    }

    private fun download(fetchState: CardFetchState, url: String, timeoutMs: Int): ByteArray {
        val connection = URL(url).openConnection() as HttpURLConnection
        val answer = fetchState.run(TimedDownload(connection, timeoutMs, downloadWorkers))
        if (answer.status != HttpURLConnection.HTTP_OK) {
            throw BadCardImageException("Card image answered ${answer.status}")
        }
        if (!answer.type.startsWith("image/")) {
            throw IOException("Card image has type ${answer.type}")
        }
        val isCut = answer.type.startsWith("image/webp") && !isWholeWebp(answer.bytes)
        if (isCut || !opens(answer.bytes)) {
            throw BadCardImageException("Card image is broken")
        }
        return answer.bytes
    }

    // Fresco stores a picture before it opens it, and reports a broken one too late for the older host
    private fun opens(bytes: ByteArray): Boolean {
        val options = BitmapFactory.Options().apply { inSampleSize = CHECK_SAMPLE_SIZE }
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return false
        bitmap.recycle()
        return true
    }

    private companion object {
        const val MAIN_BASE_URL = "https://card-images.mywallet.io/cards/"
        const val FALLBACK_BASE_URL = "https://static.mytonwallet.org/cards/"
        const val THREADS = 3
        const val CHECK_SAMPLE_SIZE = 8
        const val MAIN_HOST_TIMEOUT_MS = 10_000
        const val FALLBACK_HOST_TIMEOUT_MS = 30_000
        const val SKIP_MAIN_HOST_MS = 5 * 60_000L
    }
}
