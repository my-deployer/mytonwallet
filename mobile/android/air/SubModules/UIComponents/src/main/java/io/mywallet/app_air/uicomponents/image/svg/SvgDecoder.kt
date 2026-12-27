package io.mywallet.app_air.uicomponents.image.svg

import android.graphics.Bitmap
import android.graphics.Canvas
import com.caverock.androidsvg.SVG
import com.facebook.common.references.CloseableReference
import com.facebook.imagepipeline.bitmaps.SimpleBitmapReleaser
import com.facebook.imagepipeline.common.ImageDecodeOptions
import com.facebook.imagepipeline.decoder.ImageDecoder
import com.facebook.imagepipeline.image.CloseableImage
import com.facebook.imagepipeline.image.CloseableStaticBitmap
import com.facebook.imagepipeline.image.EncodedImage
import com.facebook.imagepipeline.image.ImmutableQualityInfo
import com.facebook.imagepipeline.image.QualityInfo

class SvgDecoder : ImageDecoder {

    companion object {
        private const val MAX_SIZE = 512
        private const val DEFAULT_SIZE = 96
    }

    override fun decode(
        encodedImage: EncodedImage,
        length: Int,
        qualityInfo: QualityInfo,
        options: ImageDecodeOptions
    ): CloseableImage? {
        val stream = encodedImage.inputStream ?: return null
        return try {
            val svg = stream.use { SVG.getFromInputStream(it) }
            val (width, height) = prepareRenderSize(svg, options.maxDimensionPx)
            svg.setDocumentWidth(width.toFloat())
            svg.setDocumentHeight(height.toFloat())
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            svg.renderToCanvas(Canvas(bitmap))
            val reference = CloseableReference.of(bitmap, SimpleBitmapReleaser.getInstance())
            try {
                CloseableStaticBitmap.of(reference, ImmutableQualityInfo.FULL_QUALITY, 0)
            } finally {
                reference.close()
            }
        } catch (_: Exception) {
            null
        }
    }

    // An icon fills its square, so the shorter side of the picture is the one that covers [iconSize]
    private fun prepareRenderSize(svg: SVG, iconSize: Int): Pair<Int, Int> {
        val intrinsicW = svg.documentWidth
        val intrinsicH = svg.documentHeight
        if (intrinsicW <= 0f || intrinsicH <= 0f) {
            return DEFAULT_SIZE to DEFAULT_SIZE
        }
        val scale = minOf(
            1f,
            MAX_SIZE / maxOf(intrinsicW, intrinsicH),
            iconSize / minOf(intrinsicW, intrinsicH)
        )
        // Without a `viewBox`, shrinking the viewport clips paths drawn in absolute coordinates
        if (scale < 1f && svg.documentViewBox == null) {
            svg.setDocumentViewBox(0f, 0f, intrinsicW, intrinsicH)
        }
        return (intrinsicW * scale).toInt().coerceAtLeast(1) to
            (intrinsicH * scale).toInt().coerceAtLeast(1)
    }
}
