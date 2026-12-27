package io.mywallet.app_air.walletcore

import android.content.Context
import android.util.Base64
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import io.mywallet.n.utils.NativeDictation
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject

class DictationException(code: String = "dictation_interrupted") : Exception(code)

object DictationModels {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val catalog by lazy { JSONObject(NativeDictation.catalog()) }
    private const val DOWNLOAD_WORK = "tinyAsrDownload"
    private var preparation: Job? = null
    private var downloadId: UUID? = null

    // A replacement worker can start while the cancelled one is still closing its connection.
    private val downloadMutex = Mutex()
    private var selected: String? = null
    private var ready: Model? = null
    data class DownloadProgress(
        val received: Long,
        val total: Long,
        val isWaiting: Boolean = false
    ) {
        val percent = minOf(99, (received * 100 / total).toInt())
    }

    private val progress = MutableStateFlow<DownloadProgress?>(null)
    val downloadProgress = progress.asStateFlow()
    private var active: Pair<String, () -> Unit>? = null

    fun register(id: String, cancel: () -> Unit) {
        invalidate()
        active = id to cancel
    }

    fun unregister(id: String) {
        if (active?.first == id) active = null
    }

    internal fun invalidate(id: String? = null) {
        val (current, cancel) = active ?: return
        if (id != null && current != id) return
        active = null
        cancel()
    }

    internal fun prepare(context: Context, language: String?) {
        val pack = language?.let {
            try {
                catalog.getJSONObject("languages").optString(it).ifEmpty { null }
            } catch (_: LinkageError) {
                null
            }
        }
        if (pack != null && pack == selected) return
        preparation?.cancel()
        downloadId = null
        selected = pack
        ready = null
        progress.value = null
        val manager = WorkManager.getInstance(context)
        manager.cancelUniqueWork(DOWNLOAD_WORK)
        if (pack == null) return
        preparation = scope.launch {
            // Cached dictation must work before Android allows a network job to run.
            val model = Model(context.cacheDir, pack)
            if (withContext(Dispatchers.IO) { model.isCached() }) {
                ready = model
                return@launch
            }
            val request = OneTimeWorkRequestBuilder<DownloadWorker>()
                .setInputData(workDataOf("pack" to pack))
                .setConstraints(
                    Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
                )
                .build()
            downloadId = request.id
            progress.value = DownloadProgress(0, model.total, isWaiting = !WalletCore.isConnected())
            manager.enqueueUniqueWork(DOWNLOAD_WORK, ExistingWorkPolicy.REPLACE, request)
        }
    }

    // WorkManager owns the transfer so Android can keep it running after the wallet leaves the screen.
    class DownloadWorker(context: Context, params: WorkerParameters) :
        CoroutineWorker(context, params) {
        override suspend fun doWork(): Result {
            val pack = inputData.getString("pack") ?: return Result.failure()
            if (!catalog.getJSONObject("byteLengths").has("$pack.tzf.gz")) return Result.failure()
            val model = Model(applicationContext.cacheDir, pack)
            try {
                withContext(Dispatchers.IO) {
                    downloadMutex.withLock {
                        model.download { report(DownloadProgress(it, model.total)) }
                    }
                }
            } catch (error: IOException) {
                val offline = error is java.net.UnknownHostException ||
                    error is java.net.SocketException ||
                    error is java.net.SocketTimeoutException
                reportInterruption(offline)
                return Result.retry()
            } catch (error: CancellationException) {
                reportInterruption()
                throw error
            }
            withContext(Dispatchers.Main.immediate) {
                if (downloadId == id) {
                    ready = model
                    progress.value = null
                }
            }
            return Result.success()
        }

        private suspend fun reportInterruption(offline: Boolean = false) {
            withContext(NonCancellable + Dispatchers.Main.immediate) {
                if (downloadId != id) return@withContext
                // A worker timeout does not mean the phone lost its connection.
                progress.value =
                    progress.value?.copy(isWaiting = offline || !WalletCore.isConnected())
            }
        }

        private suspend fun report(value: DownloadProgress) {
            val previous = progress.value
            if (value.percent == previous?.percent && value.isWaiting == previous.isWaiting) return
            withContext(Dispatchers.Main.immediate) {
                if (downloadId == id) progress.value = value
            }
        }
    }

    internal fun model(context: Context, language: String): Model {
        prepare(context, language)
        if (selected == null) throw DictationException()
        ready?.let { return it }
        if (progress.value?.isWaiting == true) throw DictationException("dictation_offline")
        throw DictationException("dictation_downloading")
    }

    private fun isValidCachedFile(file: File): Boolean = try {
        valid(file, file.name)
    } catch (_: IOException) {
        false
    }

    private fun valid(file: File, name: String): Boolean {
        if (!file.isFile) return false
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(65536)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        val hash = Base64.encodeToString(digest.digest(), Base64.NO_WRAP)
        return hash == catalog.getJSONObject("sha256").getString(name)
    }

    private suspend fun downloadFile(target: File, report: suspend (Long) -> Unit) {
        val name = target.name
        currentCoroutineContext().ensureActive()
        val url = URL(catalog.getString("baseUrl") + name)
        val size = catalog.getJSONObject("byteLengths").getLong(name)
        // A WorkManager timeout must leave the downloaded prefix for the next attempt.
        val temp = File(target.parentFile, "$name.part")
        RandomAccessFile(temp, "rw").use { output ->
            if (output.length() > size) output.setLength(0)
            output.seek(output.length())
            var ranged = output.filePointer > 0
            var retries = 0
            while (output.filePointer < size) {
                currentCoroutineContext().ensureActive()
                report(output.filePointer)
                try {
                    download(url, output, size, ranged, report)
                    retries = 0
                } catch (error: IOException) {
                    if (ranged && retries >= 2) throw error
                    if (ranged) retries++
                    ranged = true
                }
            }
        }
        currentCoroutineContext().ensureActive()
        if (!valid(temp, name)) {
            temp.delete()
            throw IOException("Invalid model")
        }
        if (!temp.renameTo(target)) throw IOException("Cannot install model")
    }

    private suspend fun download(
        url: URL,
        output: RandomAccessFile,
        size: Long,
        ranged: Boolean,
        report: suspend (Long) -> Unit
    ) {
        val connection = url.openConnection() as HttpURLConnection
        try {
            connection.useCaches = false
            connection.connectTimeout = 15000
            connection.readTimeout = 30000
            connection.setRequestProperty("Accept-Encoding", "identity")
            val start = output.filePointer
            var end = if (ranged) minOf(start + 8 * 1024 * 1024, size) else size
            if (ranged) connection.setRequestProperty("Range", "bytes=$start-${end - 1}")
            when (connection.responseCode) {
                HttpURLConnection.HTTP_OK -> {
                    // A server ignoring Range sent the entire file. Never append it to the prefix.
                    if (start > 0) output.setLength(0)
                    end = size
                }

                HttpURLConnection.HTTP_PARTIAL -> {
                    val expected = "bytes $start-${end - 1}/$size"
                    if (!ranged || connection.getHeaderField("Content-Range") != expected) {
                        throw IOException("Unexpected model range")
                    }
                }

                else -> throw IOException("Unexpected model response")
            }
            connection.inputStream.use { input ->
                val buffer = ByteArray(65536)
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val read = input.read(buffer)
                    if (read < 0) break
                    if (output.filePointer + read > end) {
                        throw IOException("Oversized model response")
                    }
                    output.write(buffer, 0, read)
                    report(output.filePointer)
                }
                if (output.filePointer != end) throw IOException("Incomplete model")
            }
        } finally {
            connection.disconnect()
        }
    }

    internal class Model(cacheDir: File, pack: String) {
        private val directory = File(cacheDir, "TinyASR")
        private val model = File(directory, "$pack.tzf.gz")
        private val vad = File(directory, catalog.getString("vad"))
        private val sizes = catalog.getJSONObject("byteLengths")
        private val modelSize = sizes.getLong(model.name)
        private val vadSize = sizes.getLong(vad.name)
        val total = modelSize + vadSize

        fun isCached() = isValidCachedFile(model) && isValidCachedFile(vad)

        suspend fun download(report: suspend (Long) -> Unit) {
            directory.mkdirs()
            val hasVad = isValidCachedFile(vad)
            if (!isValidCachedFile(model)) {
                val cached = if (hasVad) vadSize else 0L
                downloadFile(model) { report(cached + it) }
            }
            if (!hasVad) downloadFile(vad) { report(modelSize + it) }
        }

        suspend fun recognize(
            context: Context,
            language: String,
            blocks: ReceiveChannel<ByteArray>,
            preview: (text: String, stableLength: Int) -> Unit
        ): String = withContext(Dispatchers.Default) {
            val verified = isCached()
            ensureActive()
            val handle = if (verified) NativeDictation.open(model.path, vad.path, language) else 0L
            if (handle == 0L) {
                withContext(Dispatchers.Main.immediate) {
                    if (ready === this@Model) {
                        selected = null
                        prepare(context, language)
                    }
                }
                throw DictationException()
            }
            try {
                for (block in blocks) {
                    ensureActive()
                    val result = NativeDictation.push(handle, block) ?: throw DictationException()
                    val text = result.decodeToString()
                    // Recognition may still revise what follows the words it has committed
                    val stable = NativeDictation.stable(handle).coerceIn(0, result.size)
                    val stableLength = result.decodeToString(0, stable).length
                    withContext(Dispatchers.Main.immediate) { preview(text, stableLength) }
                }
                ensureActive()
                NativeDictation.finish(handle)?.decodeToString() ?: throw DictationException()
            } finally {
                NativeDictation.close(handle)
            }
        }
    }
}
