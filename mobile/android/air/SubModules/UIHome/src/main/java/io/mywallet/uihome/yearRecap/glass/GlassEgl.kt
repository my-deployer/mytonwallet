package io.mywallet.uihome.yearRecap.glass

import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLSurface
import android.view.Surface

/** An OpenGL ES 3 context on the thread that makes it, with surfaces smoothed by several samples in a pixel. */
internal class GlassEgl {
    private val display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
    private val config: EGLConfig

    init {
        val version = IntArray(2)
        check(EGL14.eglInitialize(display, version, 0, version, 1)) { "No EGL display" }
        config =
            checkNotNull(
                CONFIGS.firstNotNullOfOrNull { (samples, depth) ->
                    chooseConfig(samples, depth)
                }
            ) {
                "No EGL config"
            }
    }

    private val context = EGL14.eglCreateContext(
        display,
        config,
        EGL14.EGL_NO_CONTEXT,
        intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 3, EGL14.EGL_NONE),
        0
    )

    /** Holds the context while there is nothing to draw on. */
    private val idle: EGLSurface

    init {
        check(context != EGL14.EGL_NO_CONTEXT) { "No OpenGL ES 3 context" }
        idle = createPicture(1, 1)
        makeCurrent(idle)
    }

    fun createSurface(surface: Surface): EGLSurface = EGL14.eglCreateWindowSurface(
        display,
        config,
        surface,
        intArrayOf(EGL14.EGL_NONE),
        0
    ).also(::checkSurface)

    /** A surface to read pixels from. */
    fun createPicture(width: Int, height: Int): EGLSurface = EGL14.eglCreatePbufferSurface(
        display,
        config,
        intArrayOf(EGL14.EGL_WIDTH, width, EGL14.EGL_HEIGHT, height, EGL14.EGL_NONE),
        0
    ).also(::checkSurface)

    fun makeCurrent(surface: EGLSurface) =
        check(EGL14.eglMakeCurrent(display, surface, surface, context)) { "No current EGL surface" }

    /** Shows what is drawn on the [surface]. */
    fun swap(surface: EGLSurface) {
        if (EGL14.eglSwapBuffers(display, surface)) return
        // The view has taken its surface away
        val error = EGL14.eglGetError()
        check(error == EGL14.EGL_BAD_SURFACE || error == EGL14.EGL_BAD_NATIVE_WINDOW) {
            "EGL error 0x${error.toString(16)}"
        }
    }

    fun destroy(surface: EGLSurface) {
        makeCurrent(idle)
        EGL14.eglDestroySurface(display, surface)
    }

    /** Takes all that the context has made with it. */
    fun release() {
        EGL14.eglMakeCurrent(
            display,
            EGL14.EGL_NO_SURFACE,
            EGL14.EGL_NO_SURFACE,
            EGL14.EGL_NO_CONTEXT
        )
        EGL14.eglDestroySurface(display, idle)
        EGL14.eglDestroyContext(display, context)
        EGL14.eglReleaseThread()
    }

    private fun checkSurface(surface: EGLSurface) =
        check(surface != EGL14.EGL_NO_SURFACE) { "EGL error 0x${EGL14.eglGetError().toString(16)}" }

    private fun chooseConfig(samples: Int, depth: Int): EGLConfig? {
        val attributes = intArrayOf(
            EGL14.EGL_RENDERABLE_TYPE, OPENGL_ES3_BIT,
            EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT or EGL14.EGL_PBUFFER_BIT,
            EGL14.EGL_RED_SIZE, 8,
            EGL14.EGL_GREEN_SIZE, 8,
            EGL14.EGL_BLUE_SIZE, 8,
            EGL14.EGL_ALPHA_SIZE, 8,
            EGL14.EGL_DEPTH_SIZE, depth,
            EGL14.EGL_SAMPLE_BUFFERS, if (samples > 0) 1 else 0,
            EGL14.EGL_SAMPLES, samples,
            EGL14.EGL_NONE
        )
        val configs = arrayOfNulls<EGLConfig>(1)
        val count = IntArray(1)
        val isChosen = EGL14.eglChooseConfig(display, attributes, 0, configs, 0, 1, count, 0)
        return configs[0].takeIf { isChosen && count[0] > 0 }
    }

    private companion object {
        const val OPENGL_ES3_BIT = 0x40

        /** The samples in a pixel and the bits of its depth, from the best ones down. */
        val CONFIGS = listOf(4 to 24, 4 to 16, 2 to 24, 2 to 16, 0 to 24, 0 to 16)
    }
}
