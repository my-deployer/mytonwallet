package io.mywallet.app_air.walletcore

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

// Both jobs belong to the recording scope. Only the consumer may touch the native handle.
class DictationSession(
    scope: CoroutineScope,
    context: Context,
    language: String,
    preview: (text: String, stableLength: Int) -> Unit
) {
    private val model = DictationModels.model(context, language)
    private val blocks = Channel<ByteArray>(64)
    private val peak = AtomicInteger()

    // The host checks permission and acquires audio focus before starting this session.
    @SuppressLint("MissingPermission")
    private val reader = scope.launch(Dispatchers.IO) {
        val size = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        check(size > 0) { "audio_unreadable" }
        val audio = AudioRecord(
            MediaRecorder.AudioSource.MIC,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(size, BLOCK_SAMPLES * 4)
        )
        try {
            audio.startRecording()
            check(audio.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                "audio_unreadable"
            }
            val samples = ShortArray(BLOCK_SAMPLES)
            var remaining = 60 * SAMPLE_RATE
            while (isActive && remaining > 0) {
                val count = audio.read(samples, 0, minOf(samples.size, remaining))
                check(count > 0) { "audio_unreadable" }
                var level = 0
                for (index in 0 until count) level = maxOf(level, abs(samples[index].toInt()))
                peak.updateAndGet { maxOf(it, level) }
                val block = ByteBuffer.allocate(count * 2).order(ByteOrder.LITTLE_ENDIAN)
                block.asShortBuffer().put(samples, 0, count)
                remaining -= count
                if (!blocks.trySend(block.array()).isSuccess) throw DictationException()
            }
        } finally {
            audio.release()
            blocks.close()
        }
    }
    private val consumer = scope.async { model.recognize(context, language, blocks, preview) }

    fun amplitude() = peak.getAndSet(0)

    suspend fun finish(onStopped: () -> Unit): String {
        reader.cancelAndJoin()
        blocks.close()
        onStopped()
        return consumer.await()
    }

    fun cancel() {
        reader.cancel()
        consumer.cancel()
        blocks.cancel()
    }

    private companion object {
        const val SAMPLE_RATE = 16_000
        const val BLOCK_SAMPLES = 1280
    }
}
