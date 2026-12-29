package io.mywallet.uihome.yearRecap.glass

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Matrix
import android.graphics.RectF
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLSurface
import android.opengl.GLES30
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.util.Log
import android.view.Surface
import io.mywallet.app_air.walletbasecontext.logger.Logger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.max
import kotlin.math.roundToInt

/** Makes an artwork with the texts it needs, or returns `null` where there is nothing to show. */
internal typealias GlassArtworkMaker = (GlassTypesetter) -> GlassArtwork?

/**
 * What all the pages of one recap draw with: a thread with an OpenGL context and one that works artworks out. It is used
 * from the main thread, which its answers come back to, and it lives until [release].
 */
internal class GlassStudio(context: Context, makeFonts: () -> GlassFonts) {
    /** An artwork whose meshes and pictures the GPU has. */
    class Work(val artwork: GlassArtwork)

    private val assets = context.applicationContext.assets
    private val mainHandler = Handler(Looper.getMainLooper())
    private val drawThread = HandlerThread(
        "YearRecapGlass",
        Process.THREAD_PRIORITY_DISPLAY
    ).apply {
        start()
    }
    private val drawHandler = Handler(drawThread.looper)
    private val builder = Executors.newSingleThreadExecutor { task ->
        Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_DEFAULT)
            task.run()
        }, "YearRecapBuilder")
    }
    private val typesetter by lazy { GlassTypesetter(makeFonts()) }
    private var egl: GlassEgl? = null
    private var renderer: GlassRenderer? = null

    @Volatile private var hasFailed = false
    private val quality = Quality()

    // A page and its picture to share show one artwork, and so does a page that comes back
    private val orders = HashMap<GlassArtworkMaker, Order>()

    /** An artwork that is made once and kept for all who ask for it. */
    private class Order {
        var isDone = false
        var work: Work? = null
        val waiting = ArrayList<(Work?) -> Unit>()
    }

    @Volatile private var isReleased = false

    init {
        // The shaders take a while to compile, so they start before the first page asks for them
        drawHandler.post { getRenderer() }
    }

    /** Whether anything can be drawn on this device, as far as it is known yet. */
    val canDraw get() = !hasFailed

    /**
     * Calls [onReady] with the finished work, or with `null` where the artwork cannot be made or drawn: at once for one
     * that is finished already.
     */
    fun build(makeArtwork: GlassArtworkMaker, onReady: (Work?) -> Unit) {
        if (isReleased) return
        val known = orders[makeArtwork]
        if (known?.isDone == true) {
            onReady(known.work)
            return
        }
        val order = known ?: Order().also { orders[makeArtwork] = it }
        order.waiting += onReady
        if (known != null) return
        make(makeArtwork) { work ->
            order.isDone = true
            order.work = work
            order.waiting.forEach { it(work) }
            order.waiting.clear()
        }
    }

    private fun make(makeArtwork: GlassArtworkMaker, onReady: (Work?) -> Unit) {
        builder.execute {
            if (isReleased) return@execute
            val artwork = attempt("make an artwork") { makeArtwork(typesetter) }
            val frames = artwork?.let {
                attempt("make a frame") {
                    UPLOAD_TIMES.map { time -> it.makeFrame(GlassMoment(time), UPLOAD_BOARD) }
                }
            }
            drawHandler.post {
                val isDone =
                    frames != null && perform { renderer -> frames.forEach(renderer::upload) }
                mainHandler.post { if (!isReleased) onReady(if (isDone) Work(artwork) else null) }
            }
        }
    }

    /** Draws a picture of [width] and [height] pixels, or calls [onReady] with `null` where it cannot. */
    fun drawPicture(
        work: Work,
        moment: GlassMoment,
        board: GlassBoard,
        width: Int,
        height: Int,
        onReady: (Bitmap?) -> Unit
    ) {
        drawHandler.post {
            var bitmap: Bitmap? = null
            perform { renderer ->
                val egl = checkNotNull(egl)
                val surface = egl.createPicture(width, height)
                try {
                    egl.makeCurrent(surface)
                    renderer.draw(
                        work.artwork.makeFrame(moment, board),
                        board.getStage(),
                        width,
                        height
                    )
                    bitmap = readPixels(width, height)
                } finally {
                    egl.destroy(surface)
                }
            }
            mainHandler.post { if (!isReleased) onReady(bitmap) }
        }
    }

    /** Frees the threads and all that the GPU holds. */
    fun release() {
        if (isReleased) return
        isReleased = true
        orders.clear()
        builder.shutdown()
        drawHandler.post {
            attempt("release") {
                renderer?.release()
                egl?.release()
            }
            egl = null
            renderer = null
        }
        drawThread.quitSafely()
    }

    // On the drawing thread

    private fun getRenderer(): GlassRenderer? {
        if (renderer == null && !hasFailed && !isReleased) {
            renderer = attempt("start") {
                egl = GlassEgl()
                GlassRenderer(assets)
            }
            hasFailed = renderer == null
        }
        return renderer
    }

    /** Returns whether [action] is done. After a failure nothing else is drawn. */
    private fun perform(action: (GlassRenderer) -> Unit): Boolean {
        val renderer = getRenderer() ?: return false
        if (hasFailed) return false
        val isDone = attempt("draw") { action(renderer) } != null
        hasFailed = !isDone
        return isDone
    }

    private fun readPixels(width: Int, height: Int): Bitmap {
        val pixels = ByteBuffer.allocateDirect(width * height * 4).order(ByteOrder.nativeOrder())
        GLES30.glReadPixels(0, 0, width, height, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, pixels)
        renderer?.checkErrors("reading")
        val upended = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        upended.copyPixelsFromBuffer(pixels)
        // Its rows go from the bottom up
        return Bitmap.createBitmap(
            upended,
            0,
            0,
            width,
            height,
            Matrix().apply {
                setScale(1f, -1f)
            },
            false
        )
    }

    private inline fun <T : Any> attempt(step: String, action: () -> T?): T? = try {
        action()
    } catch (error: RuntimeException) {
        Logger.e(LOG_TAG, "Year recap: unable to $step: ${Log.getStackTraceString(error)}")
        null
    } catch (error: OutOfMemoryError) {
        Logger.e(LOG_TAG, "Year recap: unable to $step: ${error.message}")
        null
    }

    /** A view's texture that frames are drawn on. Only the newest of those asked for while one is drawn follows it. */
    inner class Canvas(
        private val texture: SurfaceTexture,
        @Volatile private var width: Int,
        @Volatile private var height: Int,
        /** Pixels of the view in a dp. */
        private val density: Float,
        private val onDrawn: () -> Unit,
        private val onFail: () -> Unit
    ) {
        private inner class Request(
            val work: Work?,
            val moment: GlassMoment,
            val board: GlassBoard,
            val contentAlpha: Float
        )

        private val request = AtomicReference<Request?>()
        private var surface: EGLSurface = EGL14.EGL_NO_SURFACE
        private var window: Surface? = null
        private var surfaceWidth = 0
        private var surfaceHeight = 0
        private var hasDrawn = false

        /** Without [work] it shows the sky alone. */
        fun draw(work: Work?, moment: GlassMoment, board: GlassBoard, contentAlpha: Float) {
            val previous = request.getAndSet(Request(work, moment, board, contentAlpha))
            if (previous == null) drawHandler.post(::drawNext)
        }

        /** The view has another size, which the next frame is drawn at. */
        fun resize(width: Int, height: Int) {
            this.width = width
            this.height = height
        }

        /** Frees the texture too. */
        fun release() {
            request.set(null)
            val isPosted = drawHandler.post {
                attempt("free a canvas") { releaseSurface() }
                texture.release()
            }
            if (!isPosted) texture.release()
        }

        private fun drawNext() {
            val request = request.getAndSet(null) ?: return
            val isDone = perform { renderer ->
                val egl = checkNotNull(egl)
                val start = SystemClock.elapsedRealtimeNanos()
                prepareSurface(egl)
                egl.makeCurrent(surface)
                val frame = request.work?.artwork?.makeFrame(request.moment, request.board)
                    ?: makeSkyFrame(request.moment, request.board)
                renderer.draw(
                    frame,
                    request.board.getStage(request.contentAlpha),
                    surfaceWidth,
                    surfaceHeight
                )
                egl.swap(surface)
                quality.onFrame(start, SystemClock.elapsedRealtimeNanos())
            }
            if (hasDrawn && isDone) return
            hasDrawn = true
            mainHandler.post { if (!isReleased) if (isDone) onDrawn() else onFail() }
        }

        /** Makes the surface anew for another resolution. */
        private fun prepareSurface(egl: GlassEgl) {
            val scale = minOf(1f, MAX_PIXELS_PER_DP / density) * quality.scale
            val newWidth = max(1, (width * scale).roundToInt())
            val newHeight = max(1, (height * scale).roundToInt())
            // For every frame, as the view sets its own size again when it comes back from the background
            texture.setDefaultBufferSize(newWidth, newHeight)
            if (surface != EGL14.EGL_NO_SURFACE && newWidth == surfaceWidth &&
                newHeight == surfaceHeight
            ) {
                return
            }
            releaseSurface()
            window = Surface(texture)
            surface = egl.createSurface(checkNotNull(window))
            surfaceWidth = newWidth
            surfaceHeight = newHeight
        }

        private fun releaseSurface() {
            if (surface != EGL14.EGL_NO_SURFACE) egl?.destroy(surface)
            surface = EGL14.EGL_NO_SURFACE
            window?.release()
            window = null
        }
    }

    /**
     * Lowers the resolution of a device most of whose frames take too long. It stays there for the rest of the recap.
     */
    private class Quality {
        var scale = 1f
            private set
        private var frames = 0
        private var slowFrames = 0

        /** Takes when a frame's drawing began and ended, in nanoseconds. */
        fun onFrame(start: Long, end: Long) {
            if (end - start > SLOW_FRAME) slowFrames++
            if (++frames < WINDOW) return
            if (slowFrames > WINDOW / 2 && scale > LEAST_SCALE) {
                scale = max(LEAST_SCALE, scale * STEP)
            }
            frames = 0
            slowFrames = 0
        }

        private companion object {
            const val WINDOW = 24
            const val SLOW_FRAME = 24_000_000L
            const val STEP = 0.8f
            const val LEAST_SCALE = 0.5f
        }
    }

    private companion object {
        val LOG_TAG = Logger.LogTag.HomeVM
        const val MAX_PIXELS_PER_DP = 3f

        /** Together these moments show all that a page does. */
        val UPLOAD_TIMES = listOf(0.0, 1.0, 2.0, 4.0, GlassMoment.PAGE_DURATION)
        val UPLOAD_BOARD = GlassBoard.fit(
            RectF(0f, 0f, GlassBoard.WIDTH, GlassBoard.HEIGHT),
            GlassBoard.WIDTH,
            GlassBoard.HEIGHT,
            hasCopy = true
        )
    }
}
