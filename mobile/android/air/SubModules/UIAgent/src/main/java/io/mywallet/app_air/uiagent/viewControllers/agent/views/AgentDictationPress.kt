package io.mywallet.app_air.uiagent.viewControllers.agent.views

import android.content.Context
import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.accessibility.AccessibilityManager
import android.widget.ImageView
import android.widget.Toast
import androidx.core.view.ViewCompat
import io.mywallet.app_air.uiagent.agentV2.AgentDictationCancelDirection
import io.mywallet.app_air.uiagent.agentV2.AgentDictationController
import io.mywallet.app_air.uiagent.agentV2.AgentDictationPhase
import io.mywallet.app_air.uiagent.agentV2.AgentDictationState
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.ScrollLockHost
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcore.DictationModels
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

private const val MILLISECONDS_PER_SECOND = 1000

private fun DictationModels.DownloadProgress.message(): String {
    if (isWaiting) return LocaleController.getString("\$agent_dictation_waiting")
    val size = "%.1f / %.1f".format(received / 1e6, total / 1e6)
    return LocaleController.getStringWithKeyValues(
        "\$agent_dictation_progress",
        listOf("%percent%" to "$percent%", "%size%" to size)
    )
}

internal class AgentDictationMicrophone(context: Context) : ImageView(context) {
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeWidth = 1.5f.dp
    }
    private val dash = DashPathEffect(floatArrayOf(3f.dp, 3f.dp), 0f)
    private var observation: Job? = null

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        observation = CoroutineScope(Dispatchers.Main.immediate).launch {
            DictationModels.downloadProgress.collect {
                ViewCompat.setStateDescription(this@AgentDictationMicrophone, it?.message())
                invalidate()
            }
        }
    }

    override fun onDetachedFromWindow() {
        observation?.cancel()
        observation = null
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val progress = DictationModels.downloadProgress.value ?: return
        val x = width / 2f
        val y = height / 2f
        val radius = 14f.dp
        ring.color = WColor.SecondaryText.color
        ring.pathEffect = if (progress.isWaiting) dash else null
        if (!progress.isWaiting) ring.alpha = 64
        canvas.drawCircle(x, y, radius, ring)
        if (progress.isWaiting) return
        ring.color = WColor.Tint.color
        canvas.drawArc(
            x - radius,
            y - radius,
            x + radius,
            y + radius,
            -90f,
            progress.percent * 3.6f,
            false,
            ring
        )
    }
}

/**
 * The touches of a field's microphone, as in the Agent's field: holding it records, and where the finger lets go
 * decides by the controller's hold zone. A tap on the microphone, or a click with TalkBack, starts a hands-free
 * recording, which finishes from the stop over the microphone, or from the microphone with TalkBack. The click that
 * ends a hold does neither.
 */
internal class AgentDictationPress(
    private val microphone: View,
    private val getDictation: () -> AgentDictationController?,
    /**
     * Asked as the microphone is pressed to start a recording: true holds it back and takes the press, as while the
     * Agent asks for the user's consent first
     */
    private val shouldHoldDictation: () -> Boolean
) {
    /** A finger holds the microphone */
    var isGesture = false
        private set
    private var touchStartX = 0f
    private var touchStartY = 0f
    private var isGestureEndClick = false
    private var velocity: VelocityTracker? = null
    private val scrollLockReleases = ArrayList<() -> Unit>()

    private val cancelDirection: AgentDictationCancelDirection
        get() = if (LocaleController.isRTL) {
            AgentDictationCancelDirection.RIGHT
        } else {
            AgentDictationCancelDirection.LEFT
        }

    init {
        microphone.setOnClickListener { handleClick() }
        microphone.setOnTouchListener { _, event -> handleTouch(event) }
    }

    /** Lets go of the finger's hold without deciding anything, as when the field leaves the window */
    fun end() {
        isGesture = false
        velocity?.recycle()
        velocity = null
        releaseScrollLocks()
        microphone.parent?.requestDisallowInterceptTouchEvent(false)
    }

    private fun showDownloadProgress(): Boolean {
        val progress = DictationModels.downloadProgress.value ?: return false
        Toast.makeText(microphone.context, progress.message(), Toast.LENGTH_SHORT).show()
        return true
    }

    private fun handleClick() {
        if (isGestureEndClick) return
        val dictation = getDictation()
        val state = dictation?.state ?: AgentDictationState()
        if (state.phase == AgentDictationPhase.RECORDING && state.locked) {
            dictation?.finish()
        } else if (!shouldHoldDictation() && !showDownloadProgress()) {
            dictation?.startHandsFree()
        }
    }

    // Hold to record; release in place to transcribe, toward the cross to cancel, or toward Send to send
    private fun handleTouch(event: MotionEvent): Boolean {
        if (isTouchExplorationEnabled()) return false
        val isOwnGesture = isGesture
        val density = microphone.resources.displayMetrics.density
        val dictation = getDictation()
        val state = dictation?.state ?: AgentDictationState()
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                val phase = state.phase
                if (phase != AgentDictationPhase.IDLE && phase != AgentDictationPhase.FAILED) {
                    return false
                }
                if (shouldHoldDictation() || showDownloadProgress()) return true
                if (!acquireScrollLocks()) return false
                isGesture = true
                touchStartX = event.rawX
                touchStartY = event.rawY
                velocity?.recycle()
                velocity = VelocityTracker.obtain().apply { addMovement(event) }
                microphone.parent?.requestDisallowInterceptTouchEvent(true)
                dictation?.press()
            }

            MotionEvent.ACTION_MOVE -> if (isGesture) {
                velocity?.addMovement(event)
                dictation?.move(
                    horizontalDp = (event.rawX - touchStartX) / density,
                    upDp = (touchStartY - event.rawY) / density,
                    cancelDirection = cancelDirection
                )
            }

            MotionEvent.ACTION_UP -> if (isGesture) {
                val tracker = velocity
                tracker?.addMovement(event)
                tracker?.computeCurrentVelocity(MILLISECONDS_PER_SECOND)
                val horizontalVelocity = (tracker?.xVelocity ?: 0f) / density
                val upVelocity = -(tracker?.yVelocity ?: 0f) / density
                // A finger lifted before the recording started is a tap, which records hands-free
                val isHold = state.phase != AgentDictationPhase.PRESSING
                end()
                dictation?.release(
                    horizontalDp = (event.rawX - touchStartX) / density,
                    upDp = (touchStartY - event.rawY) / density,
                    horizontalVelocity = horizontalVelocity,
                    upVelocity = upVelocity,
                    cancelDirection = cancelDirection
                )
                isGestureEndClick = isHold
                try {
                    microphone.performClick()
                } finally {
                    isGestureEndClick = false
                }
            }

            MotionEvent.ACTION_CANCEL -> if (isGesture) {
                end()
                if (!state.locked) dictation?.cancel()
            }
        }
        // A tap outside a hold, as on a locked recording's checkmark, goes on to the button's click
        return isOwnGesture || isGesture
    }

    private fun acquireScrollLocks(): Boolean {
        var ancestor = microphone.parent
        while (ancestor is View) {
            if (ancestor is ScrollLockHost) {
                val release = ancestor.acquireScrollLock()
                if (release == null) {
                    releaseScrollLocks()
                    return false
                }
                scrollLockReleases.add(release)
            }
            ancestor = ancestor.parent
        }
        return true
    }

    private fun releaseScrollLocks() {
        scrollLockReleases.forEach { it() }
        scrollLockReleases.clear()
    }

    private fun isTouchExplorationEnabled(): Boolean {
        val manager = microphone.context.getSystemService(Context.ACCESSIBILITY_SERVICE)
        return (manager as? AccessibilityManager)?.isTouchExplorationEnabled == true
    }
}
