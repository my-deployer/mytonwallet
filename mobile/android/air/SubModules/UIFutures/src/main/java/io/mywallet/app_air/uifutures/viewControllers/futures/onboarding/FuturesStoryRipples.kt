package io.mywallet.app_air.uifutures.viewControllers.futures.onboarding

import android.content.res.ColorStateList
import android.graphics.drawable.Drawable
import android.graphics.drawable.RippleDrawable
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable

// A seek bar's ripple: the light theme's control highlight, 20 dp around the thumb, unbounded
private const val THUMB_HIGHLIGHT = 0x1F000000
private const val THUMB_RIPPLE_RADIUS = 20

/** The ripple of a tile or a button on the picture, which the picture clips to its shape. */
internal fun makeControlRipple(): Drawable =
    WRippleDrawable.create(0f).apply { rippleColor = StoryColors.ripple }

/**
 * The ripple a slider's thumb shows while it is held, as `FuturesLeverageVC`'s seek bar does, in
 * the group's units, which are the screen's points.
 */
internal fun makeThumbRipple(): Drawable =
    RippleDrawable(ColorStateList.valueOf(THUMB_HIGHLIGHT), null, null).apply {
        radius = THUMB_RIPPLE_RADIUS
    }
