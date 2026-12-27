package io.mywallet.app_air.uicomponents.search

import android.graphics.Color
import android.text.InputType
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.inputmethod.EditorInfo
import android.widget.FrameLayout
import androidx.annotation.IdRes
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.core.view.isVisible
import androidx.core.view.updateLayoutParams
import androidx.core.widget.doAfterTextChanged
import io.mywallet.app_air.uicomponents.AnimationConstants
import io.mywallet.app_air.uicomponents.base.ISearchOverlayHost
import io.mywallet.app_air.uicomponents.base.ITabsVC
import io.mywallet.app_air.uicomponents.base.WNavigationBar
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingDpLocalized
import io.mywallet.app_air.uicomponents.glass.GlassProviders
import io.mywallet.app_air.uicomponents.glass.WGlassView
import io.mywallet.app_air.uicomponents.helpers.CubicBezierInterpolator
import io.mywallet.app_air.uicomponents.widgets.WFrameLayout
import io.mywallet.app_air.uicomponents.widgets.WSearchEditText
import io.mywallet.app_air.uicomponents.widgets.fadeIn
import io.mywallet.app_air.uicomponents.widgets.hideKeyboard
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uicomponents.widgets.showKeyboard
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.ceilToInt
import io.mywallet.app_air.walletcontext.utils.AnimUtils.Companion.lerp
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import kotlin.math.roundToInt
import me.vkryl.android.AnimatorUtils
import me.vkryl.android.animatorx.BoolAnimator
import me.vkryl.android.animatorx.FloatAnimator

/**
 * The app's search on a [screen] that covers the tabs. Its field rests as a circle at the start of the screen's bottom
 * row and unfolds over the whole row, and the results open over the screen under the field. What they open goes onto
 * the stack of the screen, over the search. The screen passes its calls on to the functions of the same names here, and
 * its appearance to [searchResume].
 */
class ScreenSearch(
    val screen: WViewController,
    @IdRes fieldId: Int,
    isShown: Boolean = true,
    private val look: Look = Look(),
    /** Follows the field from the circle at 0 to the whole row at 1 */
    private val onUnfolded: (progress: Float) -> Unit = {},
    /** Follows the field over the keyboard */
    private val onLifted: (lift: Float) -> Unit = {}
) : ISearchOverlayHost,
    SearchResumeHost {

    class Look(
        val heightDp: Int = 48,
        val bottomMarginDp: Int = 10,
        val sideMarginDp: () -> Int = { ViewConstants.HORIZONTAL_PADDINGS + 10 },
        val navigationBarHeightDp: Int = WNavigationBar.DEFAULT_HEIGHT,
        val navigationBarContentMarginTop: Int = 0
    )

    // Beside the screen on a tablet, and at the root of the window under it on a phone
    private val tabs: ITabsVC?
        get() = screen.navigationController?.tabBarController
            ?: screen.window?.navigationControllers?.firstOrNull()
                ?.viewControllers?.firstOrNull() as? ITabsVC

    /** Whether there are tabs, which hold the search */
    val isAvailable by lazy { tabs != null }

    /** Whether the screen offers its search now. Hiding the field closes the open search. */
    var isShown = isShown
        set(value) {
            if (field == value) return
            field = value
            if (!isAvailable) return
            if (!value) searchResume.close()
            fieldView.isVisible = value
        }

    private val isOffered: Boolean
        get() = isShown && isAvailable

    val bottomMargin: Int
        get() = look.bottomMarginDp.dp +
            (screen.navigationController?.getSystemBars()?.bottom ?: 0)

    val startMargin: Int
        get() = look.sideMarginDp().dp + screen.additionalTabletPadding + screen.systemBarStartInset

    val endMargin: Int
        get() = look.sideMarginDp().dp + screen.systemBarEndInset

    /** The room the content of the screen leaves under its last row for the field */
    val contentBottomInset: Int
        get() = if (isOffered) {
            bottomMargin + (look.heightDp + ViewConstants.GAP).dp
        } else {
            0
        }

    /** How far the fade at the bottom of the screen goes up over the bar of the system, behind the field */
    val gradientHeight: Int
        get() = if (isOffered) GRADIENT_HEIGHT.dp else 0

    val text: String
        get() = if (isAvailable) editText.typedText() else ""

    private val unfolded = BoolAnimator(
        AnimationConstants.VERY_QUICK_ANIMATION,
        CubicBezierInterpolator.EASE_BOTH,
        false
    ) { _, _, _, _ ->
        updateWidth()
    }

    private val lift = FloatAnimator(220L, AnimatorUtils.DECELERATE_INTERPOLATOR, 0f) {
        fieldView.translationY = -it
        onLifted(it)
        overlay?.insetsUpdated()
    }

    private val editText: WSearchEditText by lazy {
        WSearchEditText(screen.context, multilinePaste = false).apply {
            id = fieldId
            isSaveEnabled = false
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            doAfterTextChanged {
                if (hasFocus()) showResults()
                updateUnfolded()
            }
            onFocusChangeListener = View.OnFocusChangeListener { _, hasFocus ->
                if (hasFocus) {
                    showResults()
                    post { if (hasFocus()) showKeyboard() }
                } else if (!searchResume.isCovered) {
                    dismissResults()
                }
                updateUnfolded()
            }
            // The drawn hint never reaches the node and is blank while the field is a circle, so
            // TalkBack reads this one; the field's text and editing still come from `EditText`
            ViewCompat.setAccessibilityDelegate(
                this,
                object : AccessibilityDelegateCompat() {
                    override fun onInitializeAccessibilityNodeInfo(
                        host: View,
                        info: AccessibilityNodeInfoCompat
                    ) {
                        super.onInitializeAccessibilityNodeInfo(host, info)
                        info.hintText = LocaleController.getString(HINT_KEY)
                    }
                }
            )
            setOnEditorActionListener { _, actionId, event ->
                if (event?.keyCode == KeyEvent.KEYCODE_ENTER) {
                    // The release is consumed too, or `TextView` moves focus on it and the blur
                    // closes a search that Enter left open
                    if (event.action == KeyEvent.ACTION_DOWN) tabs?.submitExploreSearch(this)
                    return@setOnEditorActionListener true
                }
                val isSubmit = actionId == EditorInfo.IME_ACTION_DONE
                if (isSubmit) tabs?.submitExploreSearch(this)
                isSubmit
            }
        }
    }

    private var glass: WGlassView? = null

    /** The field, which the screen lays its other views out by */
    val fieldView: WFrameLayout by lazy {
        WFrameLayout(screen.context).apply {
            isVisible = this@ScreenSearch.isShown
            setBackgroundColor(Color.TRANSPARENT, look.heightDp.dp / 2f, clipToBounds = true)
            addView(editText, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        }
    }

    // Holds the open results, between the screen and the field
    private var overlay: WNavigationController? = null

    override val searchResume: SearchResume = SearchResume(
        screen,
        field = { editText },
        isSearchOpen = { isOpen },
        closeSearch = {
            editText.setText("")
            dismissResults()
        }
    )

    private val isOpen: Boolean
        get() = !overlay?.viewControllers.isNullOrEmpty()

    /** Call after adding the content of the screen, which the field floats over */
    fun setupViews() {
        if (!isAvailable) return
        screen.view.addView(
            fieldView,
            ViewGroup.LayoutParams(look.heightDp.dp, look.heightDp.dp)
        )
        glass = WGlassView.attachTo(
            fieldView,
            look.heightDp.dp / 2f,
            GlassProviders.pill(WColor.SearchFieldBackground),
            screen.view
        )
        updateLayout()
    }

    fun updateTheme() {
        if (!isAvailable) return
        glass?.updateTheme()
        editText.updateTheme()
        editText.highlightColor = WColor.Tint.color.colorWithAlpha(51)
    }

    fun insetsUpdated() {
        if (!isAvailable) return
        updateLayout()
        bringToFront()
        lift.animatedValue = targetLift()
        overlay?.insetsUpdated()
    }

    // Resizing the tablet's side panel changes the width without an insets update, which would leave
    // an unfolded field at its old width. Posted, as this runs inside a layout pass
    fun onSizeChanged(width: Int, oldWidth: Int) {
        if (width == oldWidth || !isAvailable) return
        screen.view.post { if (!screen.isDestroyed) updateWidth() }
    }

    /** Lays the field over the screen, with the open results above the navigation bar */
    fun bringToFront() {
        if (!isAvailable) return
        overlay?.bringToFront()
        glass?.bringToFront()
        fieldView.bringToFront()
    }

    /** Returns FALSE if consumed the back event, as the screens do */
    fun onBackPressed(): Boolean {
        overlay?.takeIf { it.viewControllers.size > 1 }?.let { return it.onBackPressed() }
        if (!isAvailable) return true
        if (editText.hasFocus()) {
            clearSearchFocus()
            return false
        }
        if (isOpen || !editText.text.isNullOrEmpty()) {
            searchResume.close()
            return false
        }

        return true
    }

    fun onDestroy() {
        dismissResults()
        overlay?.let(::removeOverlay)
        overlay = null
    }

    /** Opens the search of [text] that another layout of the app had open, under what covers the screen */
    fun restore(text: String) {
        if (!isOffered || text.isEmpty()) return
        editText.setText(text)
        showResults()
        if (searchResume.isCovered) searchResume.onResultOpened()
    }

    private fun updateLayout() {
        screen.view.setConstraints {
            toStartPx(fieldView, startMargin)
            toBottomPx(fieldView, bottomMargin)
        }
        updateWidth()
    }

    private fun updateUnfolded() {
        unfolded.animatedValue = editText.hasFocus() || !editText.text.isNullOrEmpty()
    }

    private var isHintShown = false

    private fun updateWidth() {
        val progress = unfolded.floatValue
        val rowWidth = (
            screen.view.width.takeIf { it > 0 }
                ?: screen.context.resources.displayMetrics.widthPixels
            ) - startMargin - endMargin
        val width = lerp(look.heightDp.dp.toFloat(), rowWidth.toFloat(), progress).roundToInt()
        if (fieldView.layoutParams.width != width) {
            fieldView.updateLayoutParams { this.width = width }
        }

        // Before the padding, whose relayout makes the field draw the new hint: after a collapse in one step, as with
        // animations off, the old hint would stay and show its start in the circle
        val showsHint = progress >= 0.5f
        if (isHintShown != showsHint) {
            isHintShown = showsHint
            editText.hint = if (showsHint) LocaleController.getString(HINT_KEY) else ""
        }
        editText.setPaddingDpLocalized(
            lerp(22f, 16f, progress).ceilToInt(),
            0,
            lerp(0f, 48f, progress).ceilToInt(),
            0
        )
        onUnfolded(progress)
    }

    private fun targetLift(): Float {
        val imeBottom = screen.navigationController?.imeInsetBottom ?: 0
        if (imeBottom <= 0 || !editText.hasFocus()) return 0f
        return (imeBottom + KEYBOARD_GAP.dp - bottomMargin).coerceAtLeast(0).toFloat()
    }

    private fun showResults() {
        if (screen.isDestroyed) return
        val tabs = tabs ?: return
        val overlay = overlay ?: makeOverlay() ?: return
        // The tabs change with the layout of the app
        overlay.tabBarController = tabs
        tabs.searchExplore(editText.typedText(), true, overlay)
    }

    private fun dismissResults() {
        val overlay = overlay?.takeIf { it.viewControllers.isNotEmpty() } ?: return
        tabs?.searchExplore(null, false, overlay)
    }

    private fun makeOverlay(): WNavigationController? {
        val window = screen.window ?: return null
        val nav = WNavigationController(window)
        nav.tabBarController = tabs
        nav.searchOverlayHost = this
        nav.alpha = 0f
        overlay = nav
        screen.view.addView(
            nav,
            screen.view.indexOfChild(glass ?: fieldView),
            ViewGroup.LayoutParams(MATCH_PARENT, MATCH_PARENT)
        )
        nav.insetsUpdated()
        return nav
    }

    private fun removeOverlay(nav: WNavigationController) {
        nav.viewControllers.forEach { it.viewWillDisappear() }
        // Detached so the outgoing search cannot clear focus of a replacement session
        nav.searchOverlayHost = null
        nav.tabBarController = null
        nav.onDestroy()
        screen.view.removeView(nav)
    }

    override fun getBottomNavigationHeight(): Int = bottomBarTop + RESULTS_GAP.dp

    override val bottomBarTop: Int
        get() = if (isOffered) {
            bottomMargin + look.heightDp.dp + lift.value.roundToInt()
        } else {
            0
        }

    override val searchNavigationBarHeight = look.navigationBarHeightDp
    override val searchNavigationBarContentMarginTop = look.navigationBarContentMarginTop

    override val searchResultNavigationController: WNavigationController?
        get() = screen.navigationController

    override fun clearSearchFocus() {
        editText.hideKeyboard()
    }

    override fun revealSearchOverlay() {
        overlay?.takeIf { it.viewControllers.isNotEmpty() }?.fadeIn(OVERLAY_ANIMATION)
    }

    override fun hideSearchOverlay() {
        searchResume.reset()
        val nav = overlay ?: return
        overlay = null
        if (nav.viewControllers.isEmpty()) {
            screen.view.removeView(nav)
            return
        }

        nav.blockTouches()
        searchResume.hideOverlay(nav, OVERLAY_ANIMATION) { removeOverlay(nav) }
    }

    private companion object {
        const val HINT_KEY = "Search or Ask"
        const val KEYBOARD_GAP = 12
        const val RESULTS_GAP = 10
        const val GRADIENT_HEIGHT = 60
        const val OVERLAY_ANIMATION = AnimationConstants.VERY_VERY_QUICK_ANIMATION
    }
}
