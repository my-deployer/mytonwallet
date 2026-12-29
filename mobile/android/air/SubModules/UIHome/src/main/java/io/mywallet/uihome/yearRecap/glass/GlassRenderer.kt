package io.mywallet.uihome.yearRecap.glass

import android.content.res.AssetManager
import android.graphics.Bitmap
import android.opengl.GLES11Ext
import android.opengl.GLES30
import android.opengl.GLUtils
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.IdentityHashMap
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/** Draws the recap's matte bodies and their shadows with OpenGL ES 3. It lives on the thread of its context. */
internal class GlassRenderer(assets: AssetManager) {
    private class MeshBuffers(val array: Int)

    private class Target(val framebuffer: Int, val texture: Int, val width: Int, val height: Int)

    /** The silhouettes of the bodies, and the same number of pixels to blur them with. */
    private class Shades(val shade: Target, val copy: Target)

    private val programs = GlassPrograms(assets)
    private val meshes = IdentityHashMap<GlassMesh, MeshBuffers>()
    private val pictures = IdentityHashMap<GlassPicture, Int>()
    private val shapes = IdentityHashMap<GlassShape, Int>()
    private val reliefs = IdentityHashMap<GlassRelief, Int>()
    private val shades = ArrayList<Shades>()

    // Every buffer, array and texture that is not deleted yet
    private val buffers = ArrayList<Int>()
    private val arrays = ArrayList<Int>()
    private val textures = ArrayList<Int>()

    private val stageBuffer = createBuffer()
    private val slotBuffer = createBuffer()
    private val lightBuffer = createBuffer()
    private val lineBuffer = createBuffer()
    private val emptyArray = createArray()
    private val lightArray = createArray(lightBuffer, intArrayOf(4, 4, 4), divisor = 1)
    private val lineArray = createArray(lineBuffer, intArrayOf(4, 1))
    private val emptyPicture: Int
    private val sunMap: Target

    private val stageNumbers = FloatArray(STAGE_LENGTH)
    private var slotNumbers = FloatArray(SLOT_LENGTH * 128)
    private var slotCount = 0
    private var transfer = ByteBuffer.allocateDirect(1 shl 16).order(ByteOrder.nativeOrder())

    init {
        GLES30.glFrontFace(GLES30.GL_CCW)
        GLES30.glCullFace(GLES30.GL_BACK)
        GLES30.glDepthFunc(GLES30.GL_LEQUAL)
        GLES30.glBlendFunc(GLES30.GL_ONE, GLES30.GL_ONE_MINUS_SRC_ALPHA)
        emptyPicture = createTexture()
        GLES30.glTexStorage2D(GLES30.GL_TEXTURE_2D, 1, GLES30.GL_RGBA8, 1, 1)
        sunMap = createSunMap()
        createGrains()
        connectTextures()
        checkErrors("setup")
    }

    /** Hands all that [frame] shows to the GPU, so that the first drawing of it is as fast as the next ones. */
    fun upload(frame: GlassFrame) {
        for (item in frame.items) {
            when (item) {
                is GlassBody -> {
                    getMeshBuffers(item.mesh)
                    item.picture?.let(::getPicture)
                }

                is GlassFigures -> item.text.glyphs.forEach {
                    getShape(
                        it.shape,
                        isRaised =
                            item.depth > 0
                    )
                }

                is GlassLights, is GlassLine -> Unit
            }
        }
        GLES30.glBindVertexArray(0)
        checkErrors("upload")
    }

    /** Draws [frame] on the current surface of [width] and [height] pixels. */
    fun draw(frame: GlassFrame, stage: GlassStage, width: Int, height: Int) {
        writeStage(frame, stage)
        writeSlots(frame)

        val shades = getShades(stage)
        drawShade(shades.shade, frame)
        blur(shades.shade, shades.copy, SHADE_BLUR / shades.shade.width, 0f)
        blur(shades.copy, shades.shade, 0f, SHADE_BLUR / shades.shade.height)
        drawSunMap(frame)

        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)
        GLES30.glViewport(0, 0, width, height)
        GLES30.glEnable(GLES30.GL_DEPTH_TEST)
        GLES30.glDepthMask(true)
        // The sky covers all of it, and a cleared color spares the GPU from loading the last one
        GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT or GLES30.GL_DEPTH_BUFFER_BIT)
        drawSky(shades.shade)
        var slot = 0
        for (item in frame.items) {
            when (item) {
                is GlassBody -> if (isSeen(item)) {
                    drawBody(
                        item,
                        slot++,
                        isFading =
                            stage.contentAlpha < 1
                    )
                }

                is GlassFigures -> if (isSeen(item)) {
                    drawFigures(item, slot)
                    slot += getSlotCount(item)
                }

                is GlassLights -> drawLights(item.lights)

                is GlassLine -> drawLine(item)
            }
        }
        GLES30.glBindVertexArray(0)
        GLES30.glInvalidateFramebuffer(GLES30.GL_FRAMEBUFFER, 1, DEPTH_ATTACHMENT, 0)
    }

    /** Frees the largest of what the context holds, as some drivers keep it when they delete a context. */
    fun release() {
        GLES30.glBindVertexArray(0)
        GLES30.glDeleteVertexArrays(arrays.size, arrays.toIntArray(), 0)
        GLES30.glDeleteBuffers(buffers.size, buffers.toIntArray(), 0)
        GLES30.glDeleteTextures(textures.size, textures.toIntArray(), 0)
    }

    fun checkErrors(step: String) {
        val code = GLES30.glGetError()
        check(code == GLES30.GL_NO_ERROR) { "OpenGL error 0x${code.toString(16)} at $step" }
    }

    // Passes

    /** The bodies' shapes in their own colors, which the air behind them takes on. */
    private fun drawShade(target: Target, frame: GlassFrame) {
        setTarget(target)
        GLES30.glDisable(GLES30.GL_DEPTH_TEST)
        GLES30.glEnable(GLES30.GL_BLEND)
        GLES30.glEnable(GLES30.GL_CULL_FACE)
        GLES30.glClearColor(0f, 0f, 0f, 0f)
        GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT)
        GLES30.glUseProgram(programs.shade.id)
        forEachBody(frame) { body, slot ->
            if (!body.surface.isClear) drawMesh(body, slot, isWhole = false)
        }
        GLES30.glDisable(GLES30.GL_CULL_FACE)
    }

    private fun blur(source: Target, target: Target, stepX: Float, stepY: Float) {
        setTarget(target)
        GLES30.glDisable(GLES30.GL_BLEND)
        GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT)
        GLES30.glUseProgram(programs.blur.id)
        GLES30.glUniform2f(programs.blur.getLocation("u_step"), stepX, stepY)
        setPicture(source.texture)
        drawSheet()
    }

    /** What the sun reaches first. */
    private fun drawSunMap(frame: GlassFrame) {
        setTarget(sunMap)
        GLES30.glEnable(GLES30.GL_DEPTH_TEST)
        GLES30.glEnable(GLES30.GL_CULL_FACE)
        GLES30.glDepthMask(true)
        GLES30.glClear(GLES30.GL_DEPTH_BUFFER_BIT)
        GLES30.glUseProgram(programs.sunMap.id)
        // The map cannot be read while it is drawn
        setSunMap(0)
        forEachBody(frame) { body, slot ->
            if (body.light == 0f && body.castsShadow) drawMesh(body, slot, isWhole = true)
        }
        setSunMap(sunMap.texture)
        GLES30.glDisable(GLES30.GL_CULL_FACE)
    }

    private inline fun forEachBody(frame: GlassFrame, draw: (body: GlassBody, slot: Int) -> Unit) {
        var slot = 0
        for (item in frame.items) {
            when (item) {
                is GlassBody -> if (isSeen(item)) draw(item, slot++)
                is GlassFigures -> if (isSeen(item)) slot += getSlotCount(item)
                is GlassLights, is GlassLine -> Unit
            }
        }
    }

    // Items

    private fun drawSky(shade: Target) {
        GLES30.glDisable(GLES30.GL_BLEND)
        GLES30.glDepthMask(false)
        GLES30.glUseProgram(programs.sky.id)
        setPicture(shade.texture)
        drawSheet()
    }

    private fun drawBody(body: GlassBody, slot: Int, isFading: Boolean) {
        val isClear = body.surface.isClear
        GLES30.glDepthMask(!isClear)
        if (isFading || isClear || body.opacity < 1 || body.fade != null) {
            GLES30.glEnable(GLES30.GL_BLEND)
        } else {
            GLES30.glDisable(GLES30.GL_BLEND)
        }
        GLES30.glEnable(GLES30.GL_CULL_FACE)
        val program = if (body.surface.finish == GlassSurface.Finish.NEEDLES) {
            programs.needles
        } else {
            programs.body
        }
        GLES30.glUseProgram(program.id)
        setPicture(body.picture?.let(::getPicture) ?: emptyPicture)
        drawMesh(body, slot, isWhole = false)
        GLES30.glDisable(GLES30.GL_CULL_FACE)
    }

    private fun drawFigures(figures: GlassFigures, firstSlot: Int) {
        GLES30.glEnable(GLES30.GL_BLEND)
        GLES30.glDepthMask(false)
        GLES30.glUseProgram(programs.figure.id)
        GLES30.glBindVertexArray(emptyArray)
        var slot = firstSlot
        repeat(getLayers(figures).size) {
            for (glyph in figures.text.glyphs) {
                setPicture(getShape(glyph.shape, isRaised = figures.depth > 0))
                setSlot(GlassPrograms.Block.FIGURE, slot++, FIGURE_LENGTH)
                GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4)
            }
        }
    }

    private fun drawLights(lights: List<GlassLight>) {
        if (lights.isEmpty()) return
        val numbers = getTransfer(lights.size * LIGHT_LENGTH * FLOAT_SIZE).asFloatBuffer()
        for (light in lights) {
            numbers.put(
                light.position.x
            ).put(light.position.y).put(light.position.z).put(light.size / 2)
            numbers.put(light.color.x).put(light.color.y).put(light.color.z).put(light.opacity)
            numbers.put(light.kind).put(light.turn).put(light.time).put(light.shape)
        }
        GLES30.glEnable(GLES30.GL_BLEND)
        GLES30.glDepthMask(false)
        GLES30.glUseProgram(programs.light.id)
        GLES30.glBindVertexArray(lightArray)
        sendTransfer(GLES30.GL_ARRAY_BUFFER, lightBuffer, numbers.position())
        GLES30.glDrawArraysInstanced(GLES30.GL_TRIANGLE_STRIP, 0, 4, lights.size)
    }

    private fun drawLine(line: GlassLine) {
        val points = line.points
        if (points.size < 2) return
        val reach = line.width * 3.5f
        val numbers = getTransfer(points.size * 2 * LINE_LENGTH * FLOAT_SIZE).asFloatBuffer()
        points.forEachIndexed { index, point ->
            val ahead = points[min(index + 1, points.lastIndex)] - points[max(index - 1, 0)]
            val length = hypot(ahead.x, ahead.y)
            val sideX = -ahead.y / length * reach
            val sideY = ahead.x / length * reach
            val along = index.toFloat() / points.lastIndex
            numbers.put(point.x + sideX).put(point.y + sideY).put(point.z).put(1f).put(along)
            numbers.put(point.x - sideX).put(point.y - sideY).put(point.z).put(-1f).put(along)
        }
        GLES30.glEnable(GLES30.GL_BLEND)
        GLES30.glDepthMask(false)
        val program = programs.line
        GLES30.glUseProgram(program.id)
        GLES30.glUniform4f(
            program.getLocation("u_style"),
            line.width / 2 / reach,
            line.glow,
            line.opacity,
            line.startOpacity
        )
        GLES30.glUniform3f(program.getLocation("u_color"), line.color.x, line.color.y, line.color.z)
        GLES30.glBindVertexArray(lineArray)
        sendTransfer(GLES30.GL_ARRAY_BUFFER, lineBuffer, numbers.position())
        GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, points.size * 2)
    }

    /** Leaves out what is on the body's far side from the viewer, unless it [isWhole]. */
    private fun drawMesh(body: GlassBody, slot: Int, isWhole: Boolean) {
        val mesh = body.mesh
        GLES30.glBindVertexArray(getMeshBuffers(mesh).array)
        setSlot(GlassPrograms.Block.BODY, slot, BODY_LENGTH)
        if (isWhole) {
            GLES30.glDrawElements(GLES30.GL_TRIANGLES, mesh.indexCount, GLES30.GL_UNSIGNED_INT, 0)
            return
        }
        mesh.forEachPart(body.pose.rotation.inverse.act(Vec3.FRONT)) { start, count ->
            GLES30.glDrawElements(
                GLES30.GL_TRIANGLES,
                count,
                GLES30.GL_UNSIGNED_INT,
                start * INDEX_SIZE
            )
        }
    }

    /** Covers the target. */
    private fun drawSheet() {
        GLES30.glBindVertexArray(emptyArray)
        GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3)
    }

    // Uniforms

    private fun writeStage(frame: GlassFrame, stage: GlassStage) {
        val numbers = stageNumbers
        numbers.fill(0f)
        numbers.write(0, stage.width, stage.height, stage.originX, stage.originY)
        numbers.write(4, EYE_DISTANCE, 0f, stage.contentAlpha, 0f)
        numbers[8] = stage.haloHeight
        numbers[12] = stage.copyTop ?: 0f
        numbers[13] = stage.copyScale
        SKY.forEachIndexed { index, color -> numbers.write(16 + index * 4, color, 1f) }
        numbers.write(32, SKY_LIGHT, 1f)
        for (index in 0 until min(frame.lamps.size, LAMP_COUNT)) {
            val lamp = frame.lamps[index]
            numbers.write(36 + index * 8, lamp.position, max(lamp.reach, 1f))
            numbers.write(40 + index * 8, lamp.color, lamp.strength)
        }
        SUN_MATRIX.copyInto(numbers, 68)
        send(numbers, STAGE_LENGTH, stageBuffer)
        GLES30.glBindBufferBase(
            GLES30.GL_UNIFORM_BUFFER,
            GlassPrograms.Block.STAGE.ordinal,
            stageBuffer
        )
    }

    /**
     * Writes down the uniforms of all items that are seen, one after another, as one buffer for the whole frame is much
     * faster than one for each.
     */
    private fun writeSlots(frame: GlassFrame) {
        slotCount = 0
        for (item in frame.items) {
            when (item) {
                is GlassBody -> if (isSeen(item)) writeBody(takeSlot(), item)
                is GlassFigures -> if (isSeen(item)) writeFigures(item)
                is GlassLights, is GlassLine -> Unit
            }
        }
        send(slotNumbers, slotCount * SLOT_LENGTH, slotBuffer)
    }

    /** Returns where the numbers of the next slot start. */
    private fun takeSlot(): Int {
        val offset = slotCount * SLOT_LENGTH
        slotCount++
        if (offset + SLOT_LENGTH > slotNumbers.size) {
            slotNumbers = slotNumbers.copyOf(slotNumbers.size * 2)
        }
        return offset
    }

    private fun writeBody(offset: Int, body: GlassBody) {
        val numbers = slotNumbers
        val pose = body.pose
        val tint = body.tint
        val surface = body.surface
        val stretch = body.stretch
        pose.writeMatrix(numbers, offset)
        numbers.write(offset + 16, stretch, pose.scale)
        numbers.write(offset + 20, tint.light, 0f)
        numbers.write(
            offset + 24,
            tint.dark,
            (body.mesh.reach + max(stretch.x, stretch.y) / 2) * pose.scale
        )
        numbers.write(offset + 28, tint.edge, body.opacity)
        numbers.write(offset + 32, pose.position, if (body.picture == null) 0f else 1f)
        numbers.write(offset + 36, body.light, 0f, surface.sheen, surface.finish.ordinal.toFloat())
        val tiles = (body.restScale ?: pose.scale) / pose.scale / surface.tile
        numbers.write(
            offset + 40,
            surface.grain.ordinal.toFloat(),
            tiles,
            surface.relief,
            surface.tone
        )
        numbers.write(
            offset + 44,
            surface.softness,
            surface.folds,
            surface.wrap.ordinal.toFloat(),
            surface.drift
        )
        val fade = body.fade
        if (fade == null) {
            numbers.write(offset + 48, 0f, 0f, 1f, 1f)
        } else {
            val way = fade.end - fade.start
            val slope = way / lengthSquared(way)
            numbers.write(offset + 48, slope.x, slope.y, -dot(fade.start, slope), fade.opacity)
        }
    }

    private fun writeFigures(figures: GlassFigures) {
        for (layer in getLayers(figures)) {
            for (glyph in figures.text.glyphs) {
                val offset = takeSlot()
                val numbers = slotNumbers
                figures.pose.writeMatrix(numbers, offset)
                numbers.write(offset + 16, glyph.x, glyph.y, glyph.width, glyph.height)
                numbers.write(offset + 20, figures.light, figures.opacity * glyph.opacity)
                numbers.write(offset + 24, figures.dark, figures.depth)
                numbers.write(offset + 28, layer, 0f)
            }
        }
    }

    private fun setSlot(block: GlassPrograms.Block, slot: Int, length: Int) =
        GLES30.glBindBufferRange(
            GLES30.GL_UNIFORM_BUFFER,
            block.ordinal,
            slotBuffer,
            slot * SLOT_LENGTH * FLOAT_SIZE,
            length * FLOAT_SIZE
        )

    private fun isSeen(body: GlassBody) = body.opacity > 0 && body.pose.scale > 0

    private fun isSeen(figures: GlassFigures) = figures.opacity > 0 && figures.pose.scale > 0

    private fun getLayers(figures: GlassFigures) = if (figures.depth > 0) {
        RAISED_LAYERS
    } else {
        FLAT_LAYERS
    }

    private fun getSlotCount(figures: GlassFigures) =
        getLayers(figures).size * figures.text.glyphs.size

    // Buffers

    private fun createBuffer() = IntArray(1).also {
        GLES30.glGenBuffers(1, it, 0)
    }[0].also(buffers::add)

    private fun createArray() = IntArray(1).also {
        GLES30.glGenVertexArrays(1, it, 0)
    }[0].also(arrays::add)

    /** [sizes] are the numbers of each attribute, one attribute after another. */
    private fun createArray(buffer: Int, sizes: IntArray, divisor: Int = 0): Int {
        val array = createArray()
        GLES30.glBindVertexArray(array)
        GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, buffer)
        var offset = 0
        sizes.forEachIndexed { location, size ->
            GLES30.glEnableVertexAttribArray(location)
            GLES30.glVertexAttribPointer(
                location,
                size,
                GLES30.GL_FLOAT,
                false,
                sizes.sum() * FLOAT_SIZE,
                offset * FLOAT_SIZE
            )
            GLES30.glVertexAttribDivisor(location, divisor)
            offset += size
        }
        GLES30.glBindVertexArray(0)
        return array
    }

    private fun getMeshBuffers(mesh: GlassMesh) = meshes.getOrPut(mesh) {
        val vertices = checkNotNull(mesh.vertices)
        val triangles = checkNotNull(mesh.triangles)
        val vertexBuffer = createBuffer()
        GLES30.glBindVertexArray(0)
        GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, vertexBuffer)
        GLES30.glBufferData(
            GLES30.GL_ARRAY_BUFFER,
            vertices.limit() * FLOAT_SIZE,
            vertices,
            GLES30.GL_STATIC_DRAW
        )
        val array = createArray(vertexBuffer, intArrayOf(3, 3))
        GLES30.glBindVertexArray(array)
        GLES30.glBindBuffer(GLES30.GL_ELEMENT_ARRAY_BUFFER, createBuffer())
        GLES30.glBufferData(
            GLES30.GL_ELEMENT_ARRAY_BUFFER,
            triangles.limit() * INDEX_SIZE,
            triangles,
            GLES30.GL_STATIC_DRAW
        )
        mesh.freeCopies()
        MeshBuffers(array)
    }

    private fun send(numbers: FloatArray, length: Int, buffer: Int) {
        getTransfer(length * FLOAT_SIZE).asFloatBuffer().put(numbers, 0, length)
        sendTransfer(GLES30.GL_UNIFORM_BUFFER, buffer, length)
    }

    private fun getTransfer(size: Int): ByteBuffer {
        if (transfer.capacity() < size) {
            transfer =
                ByteBuffer.allocateDirect(
                    max(size, transfer.capacity() * 2)
                ).order(ByteOrder.nativeOrder())
        }
        transfer.clear()
        return transfer
    }

    private fun sendTransfer(kind: Int, buffer: Int, length: Int) {
        GLES30.glBindBuffer(kind, buffer)
        GLES30.glBufferData(kind, length * FLOAT_SIZE, transfer, GLES30.GL_STREAM_DRAW)
    }

    // Textures

    private fun setPicture(texture: Int) {
        GLES30.glActiveTexture(GLES30.GL_TEXTURE0 + PICTURE_UNIT)
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture)
    }

    private fun setSunMap(texture: Int) {
        for (unit in intArrayOf(SUN_DEPTH_UNIT, SUN_MAP_UNIT)) {
            GLES30.glActiveTexture(GLES30.GL_TEXTURE0 + unit)
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture)
        }
    }

    private fun setTarget(target: Target) {
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, target.framebuffer)
        GLES30.glViewport(0, 0, target.width, target.height)
    }

    /** Bound as the picture. */
    private fun createTexture(): Int {
        val texture = nameTexture()
        setPicture(texture)
        return texture
    }

    private fun nameTexture() = IntArray(1).also {
        GLES30.glGenTextures(1, it, 0)
    }[0].also(textures::add)

    private fun setFilters(target: Int, minFilter: Int, wrap: Int) {
        GLES30.glTexParameteri(target, GLES30.GL_TEXTURE_MIN_FILTER, minFilter)
        GLES30.glTexParameteri(target, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_LINEAR)
        GLES30.glTexParameteri(target, GLES30.GL_TEXTURE_WRAP_S, wrap)
        GLES30.glTexParameteri(target, GLES30.GL_TEXTURE_WRAP_T, wrap)
    }

    private fun getPicture(picture: GlassPicture) = pictures.getOrPut(picture) {
        val texture = createTexture()
        GLUtils.texImage2D(GLES30.GL_TEXTURE_2D, 0, checkNotNull(picture.bitmap), 0)
        GLES30.glGenerateMipmap(GLES30.GL_TEXTURE_2D)
        setFilters(GLES30.GL_TEXTURE_2D, GLES30.GL_LINEAR_MIPMAP_LINEAR, GLES30.GL_CLAMP_TO_EDGE)
        picture.freeCopy()
        texture
    }

    private fun getShape(shape: GlassShape, isRaised: Boolean): Int {
        if (isRaised) return getRelief(checkNotNull(shape.relief))
        return shapes.getOrPut(shape) {
            val bitmap: Bitmap = checkNotNull(shape.bitmap)
            val pixels = ByteBuffer.allocateDirect(bitmap.byteCount).order(ByteOrder.nativeOrder())
            bitmap.copyPixelsToBuffer(pixels)
            pixels.rewind()
            val texture = createTexture()
            GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 1)
            GLES30.glPixelStorei(GLES30.GL_UNPACK_ROW_LENGTH, bitmap.rowBytes)
            GLES30.glTexImage2D(
                GLES30.GL_TEXTURE_2D,
                0,
                GLES30.GL_R8,
                bitmap.width,
                bitmap.height,
                0,
                GLES30.GL_RED,
                GLES30.GL_UNSIGNED_BYTE,
                pixels
            )
            GLES30.glPixelStorei(GLES30.GL_UNPACK_ROW_LENGTH, 0)
            GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 4)
            // Smaller copies keep small text smooth
            GLES30.glGenerateMipmap(GLES30.GL_TEXTURE_2D)
            setFilters(
                GLES30.GL_TEXTURE_2D,
                GLES30.GL_LINEAR_MIPMAP_LINEAR,
                GLES30.GL_CLAMP_TO_EDGE
            )
            shape.freeCopy()
            texture
        }
    }

    private fun getRelief(relief: GlassRelief) = reliefs.getOrPut(relief) {
        val texture = createTexture()
        relief.levels.forEachIndexed { level, pixels ->
            GLES30.glTexImage2D(
                GLES30.GL_TEXTURE_2D,
                level,
                GLES30.GL_RGBA16F,
                max(1, relief.width shr level),
                max(1, relief.height shr level),
                0,
                GLES30.GL_RGBA,
                GLES30.GL_FLOAT,
                pixels
            )
        }
        setFilters(GLES30.GL_TEXTURE_2D, GLES30.GL_LINEAR_MIPMAP_LINEAR, GLES30.GL_CLAMP_TO_EDGE)
        relief.freeCopies()
        texture
    }

    private fun createFramebuffer(attachment: Int, texture: Int): Int {
        val framebuffer = IntArray(1).also { GLES30.glGenFramebuffers(1, it, 0) }[0]
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, framebuffer)
        GLES30.glFramebufferTexture2D(
            GLES30.GL_FRAMEBUFFER,
            attachment,
            GLES30.GL_TEXTURE_2D,
            texture,
            0
        )
        return framebuffer
    }

    /** The two pictures of the shade, kept for the next frame of the same size. */
    private fun getShades(stage: GlassStage): Shades {
        val width = max(1, (stage.width / SHADE_STEP).toInt())
        val height = max(1, (stage.height / SHADE_STEP).toInt())
        shades.firstOrNull {
            it.shade.width == width && it.shade.height == height
        }?.let { return it }
        if (shades.size == SHADES_LIMIT) {
            val (shade, copy) = shades.removeAt(0).let { it.shade to it.copy }
            GLES30.glDeleteFramebuffers(2, intArrayOf(shade.framebuffer, copy.framebuffer), 0)
            GLES30.glDeleteTextures(2, intArrayOf(shade.texture, copy.texture), 0)
            textures -= setOf(shade.texture, copy.texture)
        }
        return Shades(createShade(width, height), createShade(width, height)).also(shades::add)
    }

    private fun createShade(width: Int, height: Int): Target {
        val texture = createTexture()
        GLES30.glTexStorage2D(GLES30.GL_TEXTURE_2D, 1, GLES30.GL_RGBA8, width, height)
        setFilters(GLES30.GL_TEXTURE_2D, GLES30.GL_LINEAR, GLES30.GL_CLAMP_TO_EDGE)
        return Target(
            createFramebuffer(GLES30.GL_COLOR_ATTACHMENT0, texture),
            texture,
            width,
            height
        )
    }

    /** The same map is sampled in two ways: its depths as they are, and compared with one. */
    private fun createSunMap(): Target {
        val texture = createTexture()
        GLES30.glTexStorage2D(
            GLES30.GL_TEXTURE_2D,
            1,
            GLES30.GL_DEPTH_COMPONENT16,
            SUN_MAP_SIDE,
            SUN_MAP_SIDE
        )
        val framebuffer = createFramebuffer(GLES30.GL_DEPTH_ATTACHMENT, texture)
        GLES30.glDrawBuffers(1, intArrayOf(GLES30.GL_NONE), 0)
        GLES30.glReadBuffer(GLES30.GL_NONE)

        val samplers = IntArray(2)
        GLES30.glGenSamplers(2, samplers, 0)
        val (depths, comparison) = samplers
        for ((sampler, filter) in listOf(
            depths to GLES30.GL_NEAREST,
            comparison to GLES30.GL_LINEAR
        )) {
            GLES30.glSamplerParameteri(sampler, GLES30.GL_TEXTURE_MIN_FILTER, filter)
            GLES30.glSamplerParameteri(sampler, GLES30.GL_TEXTURE_MAG_FILTER, filter)
            GLES30.glSamplerParameteri(sampler, GLES30.GL_TEXTURE_WRAP_S, GLES30.GL_CLAMP_TO_EDGE)
            GLES30.glSamplerParameteri(sampler, GLES30.GL_TEXTURE_WRAP_T, GLES30.GL_CLAMP_TO_EDGE)
        }
        GLES30.glSamplerParameteri(
            comparison,
            GLES30.GL_TEXTURE_COMPARE_MODE,
            GLES30.GL_COMPARE_REF_TO_TEXTURE
        )
        GLES30.glSamplerParameteri(comparison, GLES30.GL_TEXTURE_COMPARE_FUNC, GLES30.GL_LEQUAL)
        GLES30.glBindSampler(SUN_DEPTH_UNIT, depths)
        GLES30.glBindSampler(SUN_MAP_UNIT, comparison)
        setSunMap(texture)
        return Target(framebuffer, texture, SUN_MAP_SIDE, SUN_MAP_SIDE)
    }

    /** Draws a tile of every grain. */
    private fun createGrains() {
        val texture = nameTexture()
        val grains = GlassSurface.Grain.entries
        GLES30.glActiveTexture(GLES30.GL_TEXTURE0 + GRAINS_UNIT)
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D_ARRAY, texture)
        GLES30.glTexStorage3D(
            GLES30.GL_TEXTURE_2D_ARRAY,
            GRAIN_LEVELS,
            GLES30.GL_RGBA8,
            GRAIN_SIDE,
            GRAIN_SIDE,
            grains.size
        )
        val framebuffer = IntArray(1).also { GLES30.glGenFramebuffers(1, it, 0) }
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, framebuffer[0])
        GLES30.glViewport(0, 0, GRAIN_SIDE, GRAIN_SIDE)
        GLES30.glDisable(GLES30.GL_BLEND)
        GLES30.glDisable(GLES30.GL_DEPTH_TEST)
        GLES30.glUseProgram(programs.grain.id)
        for (grain in grains) {
            GLES30.glFramebufferTextureLayer(
                GLES30.GL_FRAMEBUFFER,
                GLES30.GL_COLOR_ATTACHMENT0,
                texture,
                0,
                grain.ordinal
            )
            GLES30.glUniform1i(programs.grain.getLocation("u_kind"), grain.ordinal)
            drawSheet()
        }
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)
        GLES30.glDeleteFramebuffers(1, framebuffer, 0)
        GLES30.glActiveTexture(GLES30.GL_TEXTURE0 + GRAINS_UNIT)
        GLES30.glGenerateMipmap(GLES30.GL_TEXTURE_2D_ARRAY)
        setFilters(GLES30.GL_TEXTURE_2D_ARRAY, GLES30.GL_LINEAR_MIPMAP_LINEAR, GLES30.GL_REPEAT)
        if (GLES30.glGetString(GLES30.GL_EXTENSIONS).orEmpty().contains(ANISOTROPY_EXTENSION)) {
            GLES30.glTexParameterf(
                GLES30.GL_TEXTURE_2D_ARRAY,
                GLES11Ext.GL_TEXTURE_MAX_ANISOTROPY_EXT,
                GRAIN_ANISOTROPY
            )
        }
    }

    private fun connectTextures() {
        for (program in programs.all) {
            GLES30.glUseProgram(program.id)
            for ((name, unit) in TEXTURE_UNITS) GLES30.glUniform1i(program.getLocation(name), unit)
        }
    }

    private companion object {
        /** Slices that make up the sides of a raised figure. */
        const val FIGURE_SLICES = 7

        /** How steep the rounded edges of raised figures are. */
        const val FIGURE_RELIEF = 3.4f

        /** Pairs of a lamp's place and color that the shader takes. */
        const val LAMP_COUNT = 4

        /** The colors of the sky from the top of the screen to its bottom, and of the light behind the artwork. */
        val SKY = listOf(
            Vec3(0.098f, 0.334f, 0.76f),
            Vec3(0.122f, 0.334f, 0.80f),
            Vec3(0.154f, 0.264f, 0.788f),
            Vec3(0.12f, 0.186f, 0.652f)
        )
        val SKY_LIGHT = Vec3(0.328f, 0.56f, 1f)

        /**
         * How far from the artwork's middle things are that cast shadows, in points, and the side of the map of shadows, in
         * pixels.
         */
        const val SUN_REACH = 460f
        const val SUN_MAP_SIDE = 1024
        const val GRAIN_SIDE = 512
        const val GRAIN_LEVELS = 10
        const val GRAIN_ANISOTROPY = 4f
        const val ANISOTROPY_EXTENSION = "GL_EXT_texture_filter_anisotropic"

        /**
         * How many points of the board a pixel of the shade takes, and how far apart two samples of its blur are, in its
         * pixels.
         */
        const val SHADE_STEP = 4
        const val SHADE_BLUR = 1.3f

        /** Two pages show at once as one takes the place of the other. */
        const val SHADES_LIMIT = 3

        const val FLOAT_SIZE = 4
        const val INDEX_SIZE = 4

        /** The numbers of the stage, and those between two slots, which are as far apart as any device needs. */
        const val STAGE_LENGTH = 84
        const val SLOT_LENGTH = 64
        const val BODY_LENGTH = 52
        const val FIGURE_LENGTH = 32
        const val LIGHT_LENGTH = 12
        const val LINE_LENGTH = 5

        const val PICTURE_UNIT = 0
        const val GRAINS_UNIT = 1
        const val SUN_DEPTH_UNIT = 2
        const val SUN_MAP_UNIT = 3
        val TEXTURE_UNITS = mapOf(
            "u_shade" to PICTURE_UNIT,
            "u_picture" to PICTURE_UNIT,
            "u_glyph" to PICTURE_UNIT,
            "u_grains" to GRAINS_UNIT,
            "u_sunDepth" to SUN_DEPTH_UNIT,
            "u_sunMap" to SUN_MAP_UNIT
        )
        val DEPTH_ATTACHMENT = intArrayOf(GLES30.GL_DEPTH)

        /**
         * What a figure is made of from the lowest layer up, as `figure.glsl` takes it: every glyph's shadow lies under all
         * the glyphs, and their sides under all the faces.
         */
        val FLAT_LAYERS = listOf(Vec3(2f, 0f, 0f))
        val RAISED_LAYERS = listOf(Vec3(0f, 1f, 0f)) +
            (FIGURE_SLICES downTo 1).map { Vec3(1f, it.toFloat() / FIGURE_SLICES, 0f) } +
            Vec3(2f, 0f, FIGURE_RELIEF)

        /** From a point to its place on the map of shadows, whose depth grows away from the sun, column by column. */
        val SUN_MATRIX = run {
            // The shader has the same one
            val sun = normalize(Vec3(-0.41f, 0.76f, 0.51f))
            val right = normalize(cross(Vec3.UP, sun))
            val top = cross(sun, right)
            val depth = sun * -0.5f
            floatArrayOf(
                right.x / SUN_REACH, top.x / SUN_REACH, depth.x / SUN_REACH, 0f,
                right.y / SUN_REACH, top.y / SUN_REACH, depth.y / SUN_REACH, 0f,
                right.z / SUN_REACH, top.z / SUN_REACH, depth.z / SUN_REACH, 0f,
                0f, 0f, 0.5f, 1f
            )
        }

        fun FloatArray.write(offset: Int, x: Float, y: Float, z: Float, w: Float) {
            this[offset] = x
            this[offset + 1] = y
            this[offset + 2] = z
            this[offset + 3] = w
        }

        fun FloatArray.write(offset: Int, vector: Vec3, w: Float) =
            write(offset, vector.x, vector.y, vector.z, w)
    }
}
