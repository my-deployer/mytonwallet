package io.mywallet.uihome.home.views.header

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.RenderNode
import android.os.Build
import android.widget.FrameLayout
import androidx.core.view.isVisible
import io.mywallet.app_air.uicomponents.extensions.dp

/**
 * Draws a wallet card: its surface, which is the first child, and then the art that may reach over the card's edges.
 *
 * The surface draws as a node of its own, which bounds a redraw to the card. The card and its parents do not clip their
 * children, so a change of the card's light would otherwise count as a change of the whole header and blur the glass
 * over it again.
 */
@SuppressLint("ViewConstructor")
internal class CardSurfaceContainer(context: Context) : FrameLayout(context) {

    private companion object {
        // Keeps the bounds of the node off the smooth edge of the card
        const val MARGIN = 2

        // Room over the card for a garland that hangs on it: its wire and the faint end of its light, in dp
        const val ART_REACH = 12
    }

    private val node =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) RenderNode("CardSurface") else null

    /**
     * Whether the surface is one finished layer, for the time the card moves in perspective. Under perspective the
     * rounded clips of the card and of each badge are rasterized on the CPU and uploaded on every frame, while a layer
     * clips them once, still flat.
     */
    var isFlattened = false
        set(value) {
            if (field == value || node == null) return
            field = value
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                node.setUseCompositingLayer(value, null)
            }
            invalidate()
        }

    /** Whether a flattened card holds its art in the same layer, which cuts the art a little over the edges of the card */
    var isArtFlattened = false
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    private val hasArt: Boolean get() = (1 until childCount).any { getChildAt(it).isVisible }

    /** Whether the whole card draws as one layer */
    val isSingleLayer: Boolean get() = isFlattened && (isArtFlattened || !hasArt)

    init {
        id = generateViewId()
        clipChildren = false
    }

    override fun dispatchDraw(canvas: Canvas) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || node == null ||
            !canvas.isHardwareAccelerated
        ) {
            super.dispatchDraw(canvas)
            return
        }
        val hasArtInLayer = isFlattened && isArtFlattened && hasArt
        val layerChildCount = if (hasArtInLayer) childCount else 1
        val topMargin = if (hasArtInLayer) ART_REACH.dp else MARGIN
        node.setPosition(-MARGIN, -topMargin, width + MARGIN, height + MARGIN)
        val recordingCanvas = node.beginRecording()
        try {
            recordingCanvas.translate(MARGIN.toFloat(), topMargin.toFloat())
            drawChildren(recordingCanvas, 0, layerChildCount)
        } finally {
            node.endRecording()
        }
        canvas.drawRenderNode(node)
        drawChildren(canvas, layerChildCount, childCount)
    }

    private fun drawChildren(canvas: Canvas, from: Int, to: Int) {
        for (index in from until to) {
            val child = getChildAt(index)
            if (child.isVisible) drawChild(canvas, child, drawingTime)
        }
    }
}
