package io.mywallet.app_air.uiagent.viewControllers.agent.views

import android.graphics.Color
import android.text.Editable
import android.text.Selection
import android.text.Spanned
import android.text.TextPaint
import android.text.style.CharacterStyle
import android.text.style.UpdateAppearance
import android.view.Choreographer
import android.view.animation.AnimationUtils
import android.view.animation.DecelerateInterpolator
import android.widget.EditText
import androidx.core.graphics.ColorUtils
import io.mywallet.app_air.uicomponents.extensions.dp
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * A dictation's text in [field], as iOS brings it in. A recording puts what it hears where the caret was when it
 * started ([start], [showLive]), and its transcript in place of that ([reveal]), while the user may type and move the
 * caret, as [AgentDictationText] keeps it. Each character comes as a streamed answer's does, out of a glow, in the
 * Agent's blue that turns violet and then into the text colour, as [AgentStreamedCharacterLook] has it. Its
 * characters, spaces among them, come 6 ms apart, closer for a long batch so the last starts within 0.8 s, and the
 * field grows with them. A correction keeps the letters it shares with what was heard, so only the letters it changes
 * come in. Words recognition may still revise show dimmed, and brighten as it commits them. Until a recognized
 * transcript is in, the field takes no other edits.
 */
internal class AgentTranscriptReveal(private val field: EditText) : Choreographer.FrameCallback {
    private var text: AgentDictationText? = null

    /** The recognized transcript is coming in or settling, rather than what the recording hears */
    var isCommitted = false
        private set
    private var isAnimated = true
    private var isFrameScheduled = false

    // The look of each dictated character that still moves or shows dimmed, by its key
    private val spans = HashMap<Int, RevealSpan>()
    private val brighten = DecelerateInterpolator()

    // The field's text as the reveal last wrote it: a different one is the user's edit, not yet taken in
    private var renderedText = ""

    // When the text the reveal last wrote was taken: the user's edits and caret moves are in that text, without the
    // characters that have come since and that the field shows only on its next frame
    private var renderedAt = 0f

    // When the reveal started, on the animation clock
    private var startedAt = 0L

    /** The reveal is changing the field's text itself, which the field's filters and watchers let through */
    var isAppending = false
        private set

    /** Called once a transcript has ended: its last character settled, the rest put in at once, or dropped */
    var onFinished: (() -> Unit)? = null

    /** The transcript came into the field as the recording was heard, so the field shows no recognition of it */
    var isLive = false
        private set

    /** The field shows the recording's text as it was heard */
    var showsLiveText = false
        private set

    /** The field's text without the recording's text, which isn't the user's yet */
    val draftText: String?
        get() = text?.takeIf { !isCommitted }?.typedText

    /**
     * Keeps the field's text as it is while a recognized transcript is still coming in to the field, which may not show
     * characters that have come since its last frame
     */
    fun filterEdit(original: Spanned, start: Int, end: Int): CharSequence? {
        val isRevealing = isCommitted && text?.isMoving(renderedAt) == true
        return if (isRevealing) original.subSequence(start, end) else null
    }

    /** A recording starts: what it hears goes at the caret of a focused field, or after its text */
    fun start(isAnimated: Boolean) {
        settle()
        val current = field.text?.toString().orEmpty()
        val hasCaret = field.hasFocus() && field.selectionStart >= 0
        text = AgentDictationText(
            current,
            if (hasCaret) field.selectionStart else current.length,
            if (hasCaret) field.selectionEnd else current.length,
            isInstant = !isAnimated
        )
        this.isAnimated = isAnimated
        renderedText = current
        startedAt = AnimationUtils.currentAnimationTimeMillis()
        renderedAt = now()
        isLive = false
        isCommitted = false
    }

    /**
     * Shows the recording's [heard] text as it is heard, where the caret was. Recognition may still revise what follows
     * its first [stableLength] characters, which shows dimmed.
     */
    fun showLive(heard: String, stableLength: Int = heard.length) {
        val text = text ?: return
        if (isCommitted || (heard.isBlank() && !isLive)) return
        isLive = true
        text.hear(heard, now(), stableLength)
        advance()
    }

    /** Puts the recognized [transcript] in place of what the recording showed; the characters it showed stay */
    fun reveal(transcript: String, isAnimated: Boolean) {
        if (transcript.isBlank()) return
        if (text == null || isCommitted) start(isAnimated)
        isCommitted = true
        text?.hear(transcript, now())
        advance()
    }

    /** Ends the dictation with the field's text and the recording's [transcript] in it, for a recording sent at once */
    fun takeTextWith(transcript: String): String {
        val text = text
        if (text == null || isCommitted) {
            finish()
            val fieldText = field.text?.toString().orEmpty()
            return listOf(fieldText.trim(), transcript.trim()).filter {
                it.isNotEmpty()
            }.joinToString(" ")
        }
        text.hear(transcript, now())
        val result = text.view(Float.POSITIVE_INFINITY).text
        removeSpans()
        clear()
        onFinished?.invoke()
        return result
    }

    /** Ends a transcript still settling, as a new recording does, and leaves the recording's text in place */
    fun settle() {
        if (isCommitted) finish()
    }

    /** The recording ended without a transcript: the field keeps what the user typed, and only that */
    fun drop() {
        val text = text ?: return
        if (isCommitted) return
        removeSpans()
        field.text?.let { editable -> edit { replaceChanged(editable, text.typedText) } }
        clear()
        onFinished?.invoke()
    }

    /** Puts any characters still to come in at once and ends the transcript, leaving plain text */
    fun finish() {
        if (text == null) return
        if (!isCommitted) {
            drop()
            return
        }
        render(Float.POSITIVE_INFINITY)
        removeSpans()
        clear()
        onFinished?.invoke()
    }

    /**
     * The field's text changed: the user's edit while dictating goes beside what the recording hears. A transcript
     * whose characters are all in but still settle leaves the edited text as it is and stops.
     */
    fun onTextChanged() {
        val text = text
        val editable = field.text
        if (isAppending || text == null || editable == null) return
        if (isCommitted) {
            removeSpans()
            clear()
            onFinished?.invoke()
            return
        }
        val current = editable.toString()
        if (current == renderedText) return
        renderedText = current
        text.edit(
            current,
            Selection.getSelectionStart(editable),
            Selection.getSelectionEnd(editable),
            renderedAt
        )
        advance()
    }

    /** The user moved the caret: what the recording hears next goes there */
    fun onSelectionChanged(start: Int, end: Int) {
        val text = text
        val editable = field.text
        // While the user's edit is changing the text, the selection moves with it, which the edit itself tells
        if (isAppending || text == null || editable == null ||
            editable.toString() != renderedText
        ) {
            return
        }
        text.select(start, end, renderedAt)
        advance()
    }

    override fun doFrame(frameTimeNanos: Long) {
        isFrameScheduled = false
        advance()
    }

    // Milliseconds since the reveal started, as the model counts them: the device's uptime in a Float would lose the
    // few milliseconds between characters once the device has been on for hours
    private fun now() = (AnimationUtils.currentAnimationTimeMillis() - startedAt).toFloat()

    private fun advance() {
        val text = text ?: return
        val now = now()
        val isSettling = render(now)
        when {
            text.isMoving(now) || isSettling -> scheduleFrame()
            isCommitted -> finish()
        }
    }

    // Writes the text as it shows at [now] into the field, with the look of each character that moves, and tells
    // whether any still does
    private fun render(now: Float): Boolean {
        val view = text?.view(now) ?: return false
        val editable = field.text ?: return false
        var isSettling = false
        edit {
            replaceChanged(editable, view.text)
            val blue = AgentGlowPalette.textBlue
            val violet = AgentGlowPalette.textViolet
            val shownKeys = HashSet<Int>()
            var position = 0
            var hasDictated = false
            for (part in view.parts) {
                if (part is AgentDictationTextPart.Typed) {
                    position += part.text.length
                    continue
                }
                for (character in (part as AgentDictationTextPart.Dictated).characters) {
                    val start = position
                    position += character.text.length
                    hasDictated = true
                    val look = getLook(character, now) ?: continue
                    if (look.isMoving) isSettling = true
                    shownKeys.add(character.key)
                    val span = spans.getOrPut(character.key) { RevealSpan(blur = BLUR.dp) }
                    val isChanged = span.update(look, blue, violet)
                    val isPlaced =
                        editable.getSpanStart(span) == start &&
                            editable.getSpanEnd(span) == position
                    if (!isPlaced || isChanged) {
                        // Setting the span again redraws its character, which the field's cached text doesn't do by
                        // itself
                        editable.setSpan(span, start, position, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                    }
                }
            }
            val gone = spans.keys.filter { it !in shownKeys }
            for (key in gone) spans.remove(key)?.let(editable::removeSpan)
            showsLiveText = isLive && hasDictated
            val start = view.selectionStart.coerceIn(0, editable.length)
            val end = view.selectionEnd.coerceIn(0, editable.length)
            if (Selection.getSelectionStart(editable) != start ||
                Selection.getSelectionEnd(editable) != end
            ) {
                Selection.setSelection(editable, start, end)
            }
        }
        renderedText = view.text
        renderedAt = now
        return isSettling
    }

    // A character that has come takes its look from its age in samples, and from how dimmed it shows. A character
    // that has settled, or comes without motion, and shows in full has no look of its own.
    private fun getLook(character: AgentDictationCharacter, now: Float): Look? {
        if (character.text.isBlank()) return null
        val age = now - character.dueAt
        val isComing = isAnimated && age < DURATION_MS
        val sinceConfirmed = now - character.confirmedAt
        val isBrightening = isAnimated && !character.isTentative && sinceConfirmed < CONFIRM_MS
        val opacity = when {
            character.isTentative -> TENTATIVE_OPACITY

            isBrightening -> {
                val progress = brighten.getInterpolation(sinceConfirmed / CONFIRM_MS)
                TENTATIVE_OPACITY + (1 - TENTATIVE_OPACITY) * progress
            }

            else -> 1f
        }
        if (!isComing && opacity >= 1f) return null
        return Look(
            sample = if (isComing) (age / SAMPLE_MS).toInt() else SETTLED,
            opacity = (opacity * OPACITY_STEPS).roundToInt(),
            isMoving = isComing || isBrightening
        )
    }

    private fun scheduleFrame() {
        if (isFrameScheduled) return
        isFrameScheduled = true
        Choreographer.getInstance().postFrameCallback(this)
    }

    // Only what changed is written, so the rest keeps its spans and the keyboard its word
    private fun replaceChanged(editable: Editable, newText: String) {
        val oldText = editable.toString()
        if (oldText == newText) return
        val shortest = min(oldText.length, newText.length)
        var start = 0
        while (start < shortest && oldText[start] == newText[start]) start++
        var suffix = 0
        while (
            suffix < shortest - start &&
            oldText[oldText.length - 1 - suffix] == newText[newText.length - 1 - suffix]
        ) {
            suffix++
        }
        editable.replace(start, oldText.length - suffix, newText, start, newText.length - suffix)
    }

    private inline fun edit(change: () -> Unit) {
        val wasAppending = isAppending
        isAppending = true
        try {
            change()
        } finally {
            isAppending = wasAppending
        }
    }

    private fun removeSpans() {
        val editable: Editable? = field.text
        for (span in spans.values) editable?.removeSpan(span)
        spans.clear()
    }

    private fun clear() {
        Choreographer.getInstance().removeFrameCallback(this)
        isFrameScheduled = false
        text = null
        isCommitted = false
        isLive = false
        showsLiveText = false
    }

    /** [opacity] in steps of 1 / [OPACITY_STEPS] dims the character; a [SETTLED] one has its own colour */
    private data class Look(val sample: Int, val opacity: Int, val isMoving: Boolean)

    /**
     * A character [Look.sample] steps of [SAMPLE_MS] after it came: its own colour, as transparent as it still is,
     * under the Agent's blue and the violet over that, and a glow in the blue while it sharpens
     */
    private class RevealSpan(private val blur: Float) :
        CharacterStyle(),
        UpdateAppearance {
        private var look: Look? = null
        private var blue = 0
        private var violet = 0

        /** False when the character looks as it did */
        fun update(look: Look, blue: Int, violet: Int): Boolean {
            if (this.look == look && this.blue == blue && this.violet == violet) return false
            this.look = look
            this.blue = blue
            this.violet = violet
            return true
        }

        override fun updateDrawState(paint: TextPaint) {
            val look = look ?: return
            val dim = look.opacity / OPACITY_STEPS.toFloat()
            if (look.sample == SETTLED) {
                paint.color = ColorUtils.setAlphaComponent(
                    paint.color,
                    (Color.alpha(paint.color) * dim).roundToInt()
                )
                return
            }
            val age = look.sample.coerceAtLeast(0) * SAMPLE_MS / 1000.0
            val sharpness = AgentStreamedCharacterLook.computeSharpness(age)
            val opacity = AgentStreamedCharacterLook.INITIAL_OPACITY +
                (1 - AgentStreamedCharacterLook.INITIAL_OPACITY) * sharpness
            val textColor = paint.color
            val textAlpha = Color.alpha(textColor) / 255f
            val character =
                ColorUtils.setAlphaComponent(textColor, (textAlpha * opacity * 255).roundToInt())
            val blueLayer = ColorUtils.setAlphaComponent(
                blue,
                (AgentStreamedCharacterLook.computeBlueOpacity(age) * 255).roundToInt()
            )
            val violetLayer = ColorUtils.setAlphaComponent(
                violet,
                (AgentStreamedCharacterLook.computeVioletOpacity(age) * 255).roundToInt()
            )
            // A dimmed character dims with its blue and violet, and with its glow
            val color = ColorUtils.compositeColors(
                violetLayer,
                ColorUtils.compositeColors(blueLayer, character)
            )
            paint.color =
                ColorUtils.setAlphaComponent(color, (Color.alpha(color) * dim).roundToInt())
            // The glow is the character's own shadow in the blue, as strong as the character shows: UIKit's shadow
            // blur is twice its gaussian's sigma, and Skia's shadow radius r blurs with a sigma of 0.57735 r + 0.5
            val sigma = blur / 2 * (1 - sharpness)
            val radius = (sigma - SKIA_SIGMA_OFFSET) / SKIA_SIGMA_SCALE
            if (radius <= 0f) return
            val glowAlpha = textAlpha * dim * opacity *
                AgentStreamedCharacterLook.INITIAL_GLOW_OPACITY * (1 - sharpness)
            val glow = ColorUtils.setAlphaComponent(blue, (glowAlpha * 255).roundToInt())
            paint.setShadowLayer(radius, 0f, 0f, glow)
        }
    }

    private companion object {
        // A character's look is redrawn this often, as iOS samples it, until it has settled
        const val SAMPLE_MS = 25
        const val DURATION_MS = AgentStreamedCharacterLook.DURATION_S * 1000

        // The glow's blur at its strongest, in dp
        const val BLUR = 6f

        // A character recognition may still revise shows at half its opacity, and brightens over this long once
        // recognition commits it
        const val TENTATIVE_OPACITY = 0.5f
        const val CONFIRM_MS = 200f
        const val OPACITY_STEPS = 100
        const val SETTLED = -1

        const val SKIA_SIGMA_SCALE = 0.57735f
        const val SKIA_SIGMA_OFFSET = 0.5f
    }
}
