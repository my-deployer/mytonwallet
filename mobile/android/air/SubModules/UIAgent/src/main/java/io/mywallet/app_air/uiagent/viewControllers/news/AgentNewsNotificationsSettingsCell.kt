package io.mywallet.app_air.uiagent.viewControllers.news

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.os.Build
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.core.animation.doOnEnd
import androidx.core.app.NotificationManagerCompat
import androidx.core.view.isGone
import androidx.core.view.updateLayoutParams
import io.mywallet.app_air.uicomponents.AnimationConstants
import io.mywallet.app_air.uicomponents.commonViews.cells.SwitchCell
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingDp
import io.mywallet.app_air.uicomponents.helpers.CubicBezierInterpolator
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcore.pushNotifications.AgentNewsNotificationMode
import io.mywallet.app_air.walletcore.pushNotifications.AgentNewsNotificationSettings
import io.mywallet.app_air.walletcore.pushNotifications.NewsExperiment
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * News's notification choice and the digest's time in Settings → Notifications. They go through the model to
 * `AgentNewsNotificationSettings.shared` and its shared pending state, so a choice still being applied shows in a cell
 * that binds again meanwhile. Each time the cell is configured or comes into the window it takes the model's callbacks
 * over, and it gives them back as it leaves the window.
 */
@SuppressLint("ViewConstructor")
class AgentNewsNotificationsSettingsCell(
    context: Context,
    private val onError: () -> Unit,
    private val onOpenNotificationSettings: () -> Unit
) : WCell(context, LayoutParams(MATCH_PARENT, WRAP_CONTENT)),
    WThemedView {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val model = AgentDigestSettingsModel(
        AgentDigestNotificationSettings.Shared,
        AgentDigestSettingsModel.sharedPendingState
    )
    private val updateModelViews: () -> Unit = ::updateViews
    private var settingsObserver: Job? = null

    private val newsSwitch = SwitchCell(
        context,
        title = LocaleController.getString("News"),
        isChecked = model.mode != AgentNewsNotificationMode.Off,
        isFirst = true
    ) { enabled ->
        if (enabled != (model.mode != AgentNewsNotificationMode.Off)) {
            val mode = if (enabled) {
                AgentNewsNotificationSettings.shared.state.value.lastEnabledMode
            } else {
                AgentNewsNotificationMode.Off
            }
            applyChange { model.selectMode(mode) }
        }
    }.apply { minHeight = ROW_HEIGHT.dp }

    private val modeRows = listOf(
        AgentNewsNotificationMode.Digest,
        AgentNewsNotificationMode.News
    ).associateWith { mode ->
        AgentNewsNotificationModeRow(context, AgentDigestSettingsModel.title(mode)).apply {
            setOnClickListener { applyChange { model.selectMode(mode) } }
        }
    }
    private val permissionTitleLabel = WLabel(context).apply {
        setStyle(adaptiveFontSize(), WFont.Medium)
        text = LocaleController.getString("Notifications are disabled")
        setPaddingDp(ROW_INSET, PERMISSION_TEXT_INSET, ROW_INSET, PERMISSION_TEXT_INSET)
    }
    private val enableRipple = WRippleDrawable.create(0f)
    private val enableLabel = WLabel(context).apply {
        setStyle(adaptiveFontSize())
        text = LocaleController.getString("Enable in Settings")
        minimumHeight = ROW_HEIGHT.dp
        gravity = Gravity.CENTER_VERTICAL
        setPaddingDp(ROW_INSET, 0, ROW_INSET, 0)
        background = enableRipple
        setOnClickListener { onOpenNotificationSettings() }
    }

    // The chosen time, in the accent while its wheel is open
    private val hourValueView = WLabel(context).apply {
        setStyle(adaptiveFontSize())
        setSingleLine()
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    private val hourTitleLabel = WLabel(context).apply {
        setStyle(adaptiveFontSize())
        text = LocaleController.getString("\$agent_digest_time")
    }
    private val hourRipple = WRippleDrawable.create(0f)
    private val hourRow = WView(context).apply {
        // `ConstraintLayout` measures with its own minimum height, not the view's
        minHeight = ROW_HEIGHT.dp
        background = hourRipple
        addView(hourTitleLabel, ConstraintLayout.LayoutParams(0, WRAP_CONTENT))
        addView(hourValueView, ConstraintLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        setConstraints {
            toStart(hourTitleLabel, ROW_INSET.toFloat())
            endToStart(hourTitleLabel, hourValueView, ROW_GAP.toFloat())
            toCenterY(hourTitleLabel)
            toEnd(hourValueView, ROW_INSET.toFloat())
            toCenterY(hourValueView)
        }
        setOnClickListener { toggleHourWheel() }
    }
    private val hourWheel = AgentHourWheelView(context).apply {
        onTimeSelected = { time -> applyChange { model.selectTime(time) } }
    }

    // Holds the wheel at its full height while it opens and closes, the section growing with it
    private val hourWheelContainer = FrameLayout(context).apply {
        id = View.generateViewId()
        clipChildren = true
        isGone = true
        addView(hourWheel, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }
    private var isHourWheelShown = false
    private var hourWheelAnimator: ValueAnimator? = null
    private val hourHintLabel = WLabel(context).apply {
        setStyle(FOOTNOTE_TEXT_SIZE)
        setLineHeight(FOOTNOTE_LINE_HEIGHT)
        text = LocaleController.getString("\$agent_digest_time_hint")
    }
    private val channelLabel = WLabel(context).apply {
        setStyle(adaptiveFontSize())
        setPaddingDp(ROW_INSET, 12, ROW_INSET, 12)
        isGone = true
        setOnClickListener {
            try {
                NewsExperiment.openChannelSettings(context)
            } catch (_: ActivityNotFoundException) {
                onOpenNotificationSettings()
            }
        }
    }
    private val notificationsSection =
        makeSection(newsSwitch, *modeRows.values.toTypedArray(), channelLabel)
    private val permissionSection = makeSection(permissionTitleLabel, enableLabel).apply {
        isGone = true
    }
    private val hourSection = makeSection(hourRow, hourWheelContainer)
    private val columnView = LinearLayout(context).apply {
        id = View.generateViewId()
        orientation = LinearLayout.VERTICAL
        addView(notificationsSection, sectionParams())
        addView(permissionSection, sectionParams())
        addView(hourSection, sectionParams())
        addView(
            hourHintLabel,
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                marginStart = FOOTNOTE_INSET.dp
                marginEnd = FOOTNOTE_INSET.dp
                topMargin = FOOTNOTE_GAP.dp
            }
        )
    }

    override fun setupViews() {
        super.setupViews()
        addView(columnView, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        setConstraints {
            toTop(columnView)
            toCenterX(columnView)
            toBottom(columnView)
        }
        updateTheme()
    }

    /** Takes the model's callbacks over and shows the settings as they are now */
    fun configure() {
        takeCallbacks()
        updateTheme()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        takeCallbacks()
        settingsObserver = scope.launch {
            AgentNewsNotificationSettings.shared.state.collect { updateViews() }
        }
    }

    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        super.onWindowFocusChanged(hasWindowFocus)
        if (hasWindowFocus) updatePermissionNotice()
    }

    override fun onDetachedFromWindow() {
        settingsObserver?.cancel()
        settingsObserver = null
        // The wheel settles at once, so a cell that comes back shows it open or closed
        hourWheelAnimator?.end()
        if (model.onChange === updateModelViews) {
            model.onChange = null
            model.onError = null
        }
        super.onDetachedFromWindow()
    }

    override fun updateTheme() {
        listOf(notificationsSection, permissionSection, hourSection).forEach {
            it.setBackgroundColor(WColor.Background.color, ViewConstants.BLOCK_RADIUS.dp, true)
        }
        listOf(hourRipple, enableRipple).forEach {
            it.backgroundColor = WColor.Background.color
            it.rippleColor = WColor.SecondaryBackground.color
        }
        newsSwitch.updateTheme()
        hourHintLabel.setTextColor(WColor.SecondaryText)
        hourTitleLabel.setTextColor(WColor.PrimaryText)
        updateHourValueColor()
        hourWheel.updateTheme()
        permissionTitleLabel.setTextColor(WColor.PrimaryText)
        enableLabel.setTextColor(WColor.Tint)
        channelLabel.setTextColor(WColor.Tint)
        modeRows.values.forEach(AgentNewsNotificationModeRow::updateTheme)
    }

    // The cell keeps one model, so a refused permission stays shown as the screen comes back from the system's dialog
    private fun takeCallbacks() {
        model.onChange = updateModelViews
        model.onError = onError
        updateViews()
    }

    private fun updateViews() {
        val time = AgentDigestSettingsModel.formatTime(model.digestTime)
        hourValueView.text = time
        hourRow.contentDescription = "${LocaleController.getString("\$agent_digest_time")}, $time"
        hourWheel.setTime(model.digestTime, animated = hourWheelContainer.isShown)
        updateModes()
        updatePermissionNotice()
    }

    private fun updateModes() {
        val enabled = model.mode != AgentNewsNotificationMode.Off
        newsSwitch.isChecked = enabled
        if (!enabled && isHourWheelShown) toggleHourWheel()
        hourSection.isGone = !enabled
        hourHintLabel.isGone = !enabled
        newsSwitch.setIsLast(!enabled)
        modeRows.forEach { (mode, row) ->
            row.isGone = !enabled
            row.configure(hint = model.hint(mode), isSelected = model.mode == mode)
        }
    }

    private fun updatePermissionNotice() {
        val enabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
        permissionSection.isGone = !model.isPermissionDenied || enabled
        channelLabel.isGone =
            model.mode == AgentNewsNotificationMode.Off || !enabled ||
            Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            ApplicationContextHolder.isGramWallet
        if (!channelLabel.isGone) {
            channelLabel.text = if (NewsExperiment.channelEnabled(context)) {
                LocaleController.getString("Open Settings")
            } else {
                LocaleController.getString("Enable in Settings")
            }
        }
    }

    /** Opens or closes the time's wheel under its row, the cell growing or shrinking with it */
    private fun toggleHourWheel() {
        isHourWheelShown = !isHourWheelShown
        updateHourValueColor()
        hourRow.isSelected = isHourWheelShown
        val from = if (hourWheelContainer.isGone) 0 else hourWheelContainer.height
        hourWheelAnimator?.let {
            hourWheelAnimator = null
            it.cancel()
        }
        hourWheel.measure(
            MeasureSpec.makeMeasureSpec(hourSection.width, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
        )
        val to = if (isHourWheelShown) hourWheel.measuredHeight else 0
        hourWheelContainer.isGone = false
        if (!canAgentNewsAnimate) {
            setHourWheelHeight(to)
            hourWheelContainer.isGone = !isHourWheelShown
            return
        }
        hourWheelAnimator = ValueAnimator.ofInt(from, to).apply {
            duration = AnimationConstants.QUICK_ANIMATION
            interpolator = CubicBezierInterpolator.EASE_BOTH
            addUpdateListener { setHourWheelHeight(it.animatedValue as Int) }
            doOnEnd { animator ->
                if (hourWheelAnimator !== animator) return@doOnEnd
                hourWheelAnimator = null
                if (!isHourWheelShown) hourWheelContainer.isGone = true
            }
            start()
        }
    }

    private fun setHourWheelHeight(height: Int) {
        hourWheelContainer.updateLayoutParams<LinearLayout.LayoutParams> {
            this.height = height
        }
    }

    private fun updateHourValueColor() {
        hourValueView.setTextColor(if (isHourWheelShown) WColor.Tint else WColor.SecondaryText)
    }

    // The settings finish applying a change the cell asked for, also once it has left the screen
    private fun applyChange(change: suspend () -> Unit) {
        scope.launch { withContext(NonCancellable) { change() } }
    }

    /** The app's inset section: rows on a rounded block */
    private fun makeSection(vararg rows: View) = LinearLayout(context).apply {
        id = View.generateViewId()
        orientation = LinearLayout.VERTICAL
        rows.forEach { addView(it, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)) }
    }

    private fun sectionParams() = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
        topMargin = ViewConstants.GAP.dp
    }

    private companion object {
        // In dp and sp: the settings' section title, rows and footnotes
        const val ROW_HEIGHT = 50
        const val ROW_INSET = 20
        const val ROW_GAP = 16
        const val PERMISSION_TEXT_INSET = 14
        const val FOOTNOTE_TEXT_SIZE = 13f
        const val FOOTNOTE_LINE_HEIGHT = 18f
        const val FOOTNOTE_INSET = 16
        const val FOOTNOTE_GAP = 8
    }
}
