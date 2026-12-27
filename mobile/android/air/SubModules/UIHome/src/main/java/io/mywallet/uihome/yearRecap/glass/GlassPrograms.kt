package io.mywallet.uihome.yearRecap.glass

import android.content.res.AssetManager
import android.opengl.GLES30

/** A shader program that knows the places of its uniforms. */
internal class GlassProgram(val id: Int) {
    private val locations = HashMap<String, Int>()

    fun getLocation(uniform: String) = locations.getOrPut(uniform) {
        GLES30.glGetUniformLocation(id, uniform)
    }
}

/** The shaders of the recap, whose sources are in the assets. */
internal class GlassPrograms(private val assets: AssetManager) {
    // All of them are sent to the driver before any is waited for, so that it can compile them side by side
    private val pending = Source.entries.map { source -> source to startProgram(source) }
    private val programs = pending.associate { (source, id) -> source to finishProgram(source, id) }

    val sky = programs.getValue(Source.SKY)
    val body = programs.getValue(Source.BODY)
    val needles = programs.getValue(Source.NEEDLES)
    val figure = programs.getValue(Source.FIGURE)
    val light = programs.getValue(Source.LIGHT)
    val line = programs.getValue(Source.LINE)
    val grain = programs.getValue(Source.GRAIN)
    val shade = programs.getValue(Source.SHADE)
    val blur = programs.getValue(Source.BLUR)
    val sunMap = programs.getValue(Source.SUN_MAP)
    val all get() = programs.values

    private fun startProgram(source: Source): Int {
        val program = GLES30.glCreateProgram()
        listOf(
            GLES30.GL_VERTEX_SHADER to source.vertex,
            GLES30.GL_FRAGMENT_SHADER to source.fragment
        )
            .forEach { (type, files) ->
                val shader = GLES30.glCreateShader(type)
                val parts = (listOf("common.glsl") + files).map(::read)
                GLES30.glShaderSource(shader, (listOf(VERSION) + parts).joinToString("\n"))
                GLES30.glCompileShader(shader)
                GLES30.glAttachShader(program, shader)
                // The program keeps it
                GLES30.glDeleteShader(shader)
            }
        GLES30.glLinkProgram(program)
        return program
    }

    private fun finishProgram(source: Source, id: Int): GlassProgram {
        val status = IntArray(1)
        GLES30.glGetProgramiv(id, GLES30.GL_LINK_STATUS, status, 0)
        if (status[0] != GLES30.GL_TRUE) {
            val shaders = IntArray(2)
            GLES30.glGetAttachedShaders(id, 2, status, 0, shaders, 0)
            val logs = shaders.map(GLES30::glGetShaderInfoLog) + GLES30.glGetProgramInfoLog(id)
            error(
                "Shader $source failed: ${logs.filterNot(
                    String?::isNullOrEmpty
                ).joinToString("\n")}"
            )
        }
        for (block in Block.entries) {
            val index = GLES30.glGetUniformBlockIndex(id, block.title)
            if (index != GLES30.GL_INVALID_INDEX) {
                GLES30.glUniformBlockBinding(id, index, block.ordinal)
            }
        }
        return GlassProgram(id)
    }

    private fun read(file: String) = assets.open("$FOLDER/$file").bufferedReader().use {
        it.readText()
    }

    /** The uniform blocks, each bound to the place of its number. */
    enum class Block(val title: String) { STAGE("Stage"), BODY("Body"), FIGURE("Figure") }

    private enum class Source(val vertex: List<String>, val fragment: List<String>) {
        SKY(listOf("stage.glsl", "sky.vert"), listOf("stage.glsl", "sky.glsl", "sky.frag")),
        BODY(
            listOf("stage.glsl", "body.glsl", "drift.glsl", "body.vert"),
            listOf(
                "stage.glsl",
                "body.glsl",
                "sky.glsl",
                "hash.glsl",
                "drift.glsl",
                "matt.glsl",
                "body.frag"
            )
        ),
        NEEDLES(
            listOf("stage.glsl", "body.glsl", "matt.glsl", "needles.vert"),
            listOf("stage.glsl", "body.glsl", "matt.glsl", "needles.frag")
        ),
        FIGURE(
            listOf("stage.glsl", "figure.glsl", "figure.vert"),
            listOf("stage.glsl", "figure.glsl", "figure.frag")
        ),
        LIGHT(listOf("stage.glsl", "light.vert"), listOf("stage.glsl", "flake.glsl", "light.frag")),
        LINE(listOf("stage.glsl", "line.vert"), listOf("stage.glsl", "line.frag")),
        GRAIN(listOf("sheet.vert"), listOf("hash.glsl", "flake.glsl", "grain.frag")),
        SHADE(
            listOf("stage.glsl", "body.glsl", "drift.glsl", "body.vert"),
            listOf("body.glsl", "shade.frag")
        ),
        BLUR(listOf("sheet.vert"), listOf("blur.frag")),
        SUN_MAP(listOf("stage.glsl", "body.glsl", "sunMap.vert"), listOf("sunMap.frag"))
    }

    private companion object {
        const val FOLDER = "year_recap/shaders"
        const val VERSION = "#version 300 es"
    }
}
