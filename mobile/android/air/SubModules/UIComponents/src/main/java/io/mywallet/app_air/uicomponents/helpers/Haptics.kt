package io.mywallet.app_air.uicomponents.helpers

import android.content.Context
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.view.HapticFeedbackConstants
import android.view.View
import kotlin.math.roundToInt

/**
 * Standardized haptic feedback types used throughout the app.
 * Mirrors the iOS HapticType enum for cross-platform consistency.
 */
enum class HapticType {
    /** Light "tick" for selection changes (pickers, carousels, menus) */
    SELECTION,

    /** Light tap for copy actions and soft confirmations */
    LIGHT_TAP,

    /** UI state transitions (expand/collapse, modal present) */
    TRANSITION,

    /** Drag and drop, reordering operations */
    DRAG,

    /** Successful completion of an action */
    SUCCESS,

    /** Error or failure notification */
    ERROR
}

/** What the hand feels as something in a picture moves, each as strong as the caller says. */
enum class HapticBlow {
    /** One of a row of light ticks, such as those of a number counting up */
    TICK,

    /** A dull blow, such as a firework going off */
    THUMP,

    /** Something heavy coming down, with a rumble that dies down after it */
    LANDING
}

/**
 * Centralized haptic feedback manager for consistent tactile feedback.
 * Mirrors the iOS Haptics enum for cross-platform consistency.
 */
object Haptics {

    private const val FULL_AMPLITUDE = 255

    // How long a blow lasts and how strong it starts, where the device cannot play it as a composition
    private const val TICK_DURATION = 8L
    private const val TICK_AMPLITUDE = 0.45f
    private const val THUMP_DURATION = 24L
    private val LANDING_DURATIONS = longArrayOf(30, 60, 90, 120)
    private val LANDING_AMPLITUDES = floatArrayOf(1f, 0.5f, 0.3f, 0.12f)

    /** [strength] is from 0 to 1. */
    fun play(view: View, blow: HapticBlow, strength: Float) {
        if (strength <= 0 || !isTouchFeedbackOn(view)) return
        val vibrator = getVibrator(view.context)?.takeIf { it.hasVibrator() } ?: return
        val effect =
            makeComposition(vibrator, blow, strength) ?: makeWaveform(vibrator, blow, strength)
        if (effect == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            val isTick = blow == HapticBlow.TICK
            view.performHapticFeedback(
                if (isTick) {
                    HapticFeedbackConstants.CLOCK_TICK
                } else {
                    HapticFeedbackConstants.LONG_PRESS
                }
            )
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            vibrator.vibrate(
                effect,
                VibrationAttributes.createForUsage(VibrationAttributes.USAGE_TOUCH)
            )
        } else {
            vibrator.vibrate(effect)
        }
    }

    private fun makeComposition(
        vibrator: Vibrator,
        blow: HapticBlow,
        strength: Float
    ): VibrationEffect? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null
        val primitives = when (blow) {
            HapticBlow.TICK -> intArrayOf(VibrationEffect.Composition.PRIMITIVE_TICK)

            HapticBlow.THUMP -> intArrayOf(VibrationEffect.Composition.PRIMITIVE_CLICK)

            HapticBlow.LANDING -> intArrayOf(
                VibrationEffect.Composition.PRIMITIVE_CLICK,
                VibrationEffect.Composition.PRIMITIVE_THUD
            )
        }
        if (!vibrator.areAllPrimitivesSupported(*primitives)) return null
        val composition = VibrationEffect.startComposition()
        primitives.forEach { composition.addPrimitive(it, strength.coerceAtMost(1f)) }
        return composition.compose()
    }

    private fun makeWaveform(
        vibrator: Vibrator,
        blow: HapticBlow,
        strength: Float
    ): VibrationEffect? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            !vibrator.hasAmplitudeControl()
        ) {
            return null
        }
        fun amplitude(share: Float) =
            (FULL_AMPLITUDE * share * strength).roundToInt().coerceIn(1, FULL_AMPLITUDE)
        return when (blow) {
            HapticBlow.TICK -> VibrationEffect.createOneShot(
                TICK_DURATION,
                amplitude(TICK_AMPLITUDE)
            )

            HapticBlow.THUMP -> VibrationEffect.createOneShot(THUMP_DURATION, amplitude(1f))

            HapticBlow.LANDING -> VibrationEffect.createWaveform(
                LANDING_DURATIONS,
                LANDING_AMPLITUDES.map(::amplitude).toIntArray(),
                -1
            )
        }
    }

    private fun isTouchFeedbackOn(view: View) =
        view.isHapticFeedbackEnabled && android.provider.Settings.System.getInt(
            view.context.contentResolver,
            android.provider.Settings.System.HAPTIC_FEEDBACK_ENABLED,
            1
        ) != 0

    fun playCardHold(view: View) {
        if (!isTouchFeedbackOn(view)) return
        if (Build.VERSION.SDK_INT < 33) {
            play(view, HapticType.LIGHT_TAP)
            return
        }
        val vibrator = getVibrator(view.context)
        if (vibrator?.hasVibrator() != true) {
            play(view, HapticType.LIGHT_TAP)
            return
        }
        val effect = if (vibrator.areAllPrimitivesSupported(
                VibrationEffect.Composition.PRIMITIVE_CLICK
            )
        ) {
            VibrationEffect.startComposition().addPrimitive(
                VibrationEffect.Composition.PRIMITIVE_CLICK,
                .65f
            ).compose()
        } else {
            VibrationEffect.createPredefined(VibrationEffect.EFFECT_CLICK)
        }
        vibrator.vibrate(
            effect,
            VibrationAttributes.createForUsage(VibrationAttributes.USAGE_TOUCH)
        )
    }

    /**
     * Play haptic feedback using a View (preferred - respects system settings)
     */
    @JvmStatic
    fun play(view: View?, type: HapticType) {
        view ?: return

        val constant = when (type) {
            HapticType.SELECTION -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                    HapticFeedbackConstants.TEXT_HANDLE_MOVE
                } else {
                    HapticFeedbackConstants.CLOCK_TICK
                }
            }

            HapticType.LIGHT_TAP -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    HapticFeedbackConstants.CONFIRM
                } else {
                    HapticFeedbackConstants.KEYBOARD_TAP
                }
            }

            HapticType.TRANSITION -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    HapticFeedbackConstants.CONTEXT_CLICK
                } else {
                    HapticFeedbackConstants.VIRTUAL_KEY
                }
            }

            HapticType.DRAG -> HapticFeedbackConstants.LONG_PRESS

            HapticType.SUCCESS -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    HapticFeedbackConstants.CONFIRM
                } else {
                    HapticFeedbackConstants.VIRTUAL_KEY
                }
            }

            HapticType.ERROR -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    HapticFeedbackConstants.REJECT
                } else {
                    // Fall back to vibrator for error on older APIs
                    playWithVibrator(view.context, type)
                    return
                }
            }
        }

        view.performHapticFeedback(constant)
    }

    /**
     * Play haptic feedback using Context (fallback when no View available)
     */
    @JvmStatic
    fun play(context: Context?, type: HapticType) {
        context ?: return
        playWithVibrator(context, type)
    }

    private fun playWithVibrator(context: Context, type: HapticType) {
        try {
            val vibrator = getVibrator(context) ?: return

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                // Use predefined effects on API 29+
                val effect = when (type) {
                    HapticType.SELECTION -> VibrationEffect.EFFECT_TICK

                    HapticType.LIGHT_TAP -> VibrationEffect.EFFECT_CLICK

                    HapticType.TRANSITION -> VibrationEffect.EFFECT_CLICK

                    HapticType.DRAG -> VibrationEffect.EFFECT_HEAVY_CLICK

                    HapticType.SUCCESS -> VibrationEffect.EFFECT_HEAVY_CLICK

                    HapticType.ERROR -> {
                        // Custom waveform for error
                        val waveform = VibrationEffect.createWaveform(
                            longArrayOf(0, 50, 80, 50),
                            intArrayOf(0, 180, 0, 180),
                            -1
                        )
                        vibrator.vibrate(waveform)
                        return
                    }
                }
                vibrator.vibrate(VibrationEffect.createPredefined(effect))
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                // Use VibrationEffect on API 26+
                val (duration, amplitude) = when (type) {
                    HapticType.SELECTION -> 10L to 80

                    HapticType.LIGHT_TAP -> 20L to 100

                    HapticType.TRANSITION -> 25L to 120

                    HapticType.DRAG -> 35L to 180

                    HapticType.SUCCESS -> 30L to 150

                    HapticType.ERROR -> {
                        val waveform = VibrationEffect.createWaveform(
                            longArrayOf(0, 50, 80, 50),
                            -1
                        )
                        vibrator.vibrate(waveform)
                        return
                    }
                }
                vibrator.vibrate(VibrationEffect.createOneShot(duration, amplitude))
            } else {
                // Legacy vibration
                @Suppress("DEPRECATION")
                val duration = when (type) {
                    HapticType.SELECTION -> 10L

                    HapticType.LIGHT_TAP -> 20L

                    HapticType.TRANSITION -> 25L

                    HapticType.DRAG -> 35L

                    HapticType.SUCCESS -> 30L

                    HapticType.ERROR -> {
                        @Suppress("DEPRECATION")
                        vibrator.vibrate(longArrayOf(0, 50, 80, 50), -1)
                        return
                    }
                }
                @Suppress("DEPRECATION")
                vibrator.vibrate(duration)
            }
        } catch (e: Exception) {
            // Silently ignore - haptics are non-critical
        }
    }

    private fun getVibrator(context: Context): Vibrator? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val vibratorManager =
                context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
            vibratorManager?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
}
