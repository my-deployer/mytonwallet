package io.mywallet.app_air.uicomponents.viewControllers

import android.content.Context
import android.graphics.Color
import android.text.method.LinkMovementMethod
import android.view.Gravity
import android.view.ViewConfiguration
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import androidx.constraintlayout.widget.ConstraintLayout
import io.mywallet.app_air.uicomponents.base.WNavigationBar
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.commonViews.CheckboxItemView
import io.mywallet.app_air.uicomponents.commonViews.ConsentSheetContentView
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.widgets.WAnimationView
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color

/**
 * A sheet that asks for consent under a [description], after an optional [animation] that plays once. The user either ticks every one of the
 * [statements] before Continue, or agrees to the [agreement] above the button by tapping it. [onAccept] runs on that tap
 * and records the consent, then [onAccepted] runs once the sheet is gone. Closing it any other way records nothing and
 * runs [onCancel], and the next sheet starts with every statement unticked.
 */
class StatementsConsentVC(
    context: Context,
    title: String,
    description: CharSequence,
    statements: List<String> = emptyList(),
    private val agreement: CharSequence? = null,
    animation: Int? = null,
    private val onAccept: () -> Unit,
    private val onAccepted: () -> Unit,
    private val onCancel: () -> Unit = {}
) : WViewController(context) {
    @Suppress("PropertyName")
    override val TAG = "StatementsConsent"
    override val shouldDisplayTopBar = false
    override val wrapsContentInCenteredWindow = true

    private var isAccepted = false
    private var hasAppeared = false

    init {
        this.title = title
    }

    private val consentView = ConsentView(context, description, statements, agreement, animation) {
        val window = window ?: return@ConsentView
        if (window.topViewController !== this || navigationController?.isDismissed != false) {
            return@ConsentView
        }
        isAccepted = true
        onAccept()
        window.dismissLastNav(onCompletion = onAccepted)
    }

    override fun setupViews() {
        super.setupViews()
        setupNavBar(true)
        setNavTitle(title.orEmpty())
        navigationBar?.addCloseButton()
        // The icon jumps into the free space of the bar
        view.clipChildren = false
        view.addView(consentView, ConstraintLayout.LayoutParams(0, WRAP_CONTENT))
        view.setConstraints {
            navigationBar?.let { topToBottom(consentView, it) } ?: toTop(consentView)
            toCenterX(consentView)
            toBottom(consentView)
        }
        updateTheme()
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        val bars = navigationController?.getSystemBars()
        consentView.setBottomInset(bars?.bottom ?: 0)
        consentView.maxContentHeight = (
            (window?.windowView?.height ?: 0) - (bars?.top ?: 0) - 20.dp -
                WNavigationBar.DEFAULT_HEIGHT.dp
            ).coerceAtLeast(0)
        view.setConstraints {
            toStartPx(consentView, systemBarStartInset)
            toEndPx(consentView, systemBarEndInset)
        }
    }

    override fun viewDidAppear() {
        super.viewDidAppear()
        if (agreement == null || hasAppeared) return
        hasAppeared = true
        // Without animations the sheet opens at once, and the second tap of a double tap must not agree to anything
        val navigationController = navigationController ?: return
        navigationController.blockTouches()
        view.postDelayed(
            { navigationController.unblockTouches() },
            ViewConfiguration.getDoubleTapTimeout().toLong()
        )
    }

    override fun onDestroy() {
        super.onDestroy()
        if (!isAccepted) onCancel()
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color, ViewConstants.BLOCK_RADIUS.dp, 0f)
        consentView.updateTheme()
    }

    private class ConsentView(
        context: Context,
        description: CharSequence,
        statements: List<String>,
        agreement: CharSequence?,
        animation: Int?,
        onContinue: () -> Unit
    ) : ConsentSheetContentView(context) {
        private val animationView = animation?.let {
            WAnimationView(context).apply {
                importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
                play(it, repeat = false, onStart = null)
            }
        }
        private val descriptionLabel = WLabel(context).apply {
            setStyle(16f)
            setLineHeight(22f)
            text = description
            if (agreement != null) gravity = Gravity.CENTER
            movementMethod = LinkMovementMethod.getInstance()
            highlightColor = Color.TRANSPARENT
        }
        private val agreementLabel = agreement?.let {
            WLabel(context).apply {
                setStyle(13f)
                setLineHeight(18f)
                gravity = Gravity.CENTER
                text = it
                movementMethod = LinkMovementMethod.getInstance()
                highlightColor = Color.TRANSPARENT
            }
        }
        private val checkboxes = statements.map { text ->
            CheckboxItemView(context, isEnabledInitially = true).apply {
                setText(text)
                contentDescription = text
            }
        }

        init {
            setBody(
                LinearLayout(context).apply {
                    orientation = VERTICAL
                    setPadding(actionButtonMargin, 8.dp, actionButtonMargin, 0)
                    animationView?.let {
                        // The icon has its own free space above the triangle
                        addView(
                            it,
                            LayoutParams(88.dp, 88.dp).apply {
                                gravity = Gravity.CENTER_HORIZONTAL
                                topMargin = (-8).dp
                                bottomMargin = 8.dp
                            }
                        )
                    }
                    addView(descriptionLabel, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
                    checkboxes.forEach { checkbox ->
                        checkbox.setOnClickListener {
                            checkbox.isChecked = !checkbox.isChecked
                            actionButton.isEnabled = checkboxesAreChecked()
                        }
                        addView(
                            checkbox,
                            LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                                topMargin =
                                    12.dp
                            }
                        )
                    }
                    agreementLabel?.let {
                        addView(
                            it,
                            LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                                topMargin = 16.dp
                                bottomMargin = 8.dp
                            }
                        )
                    }
                },
                topOverlap = if (animation != null) 8.dp else 0,
                scrollsButton = agreement != null
            )
            val buttonKey = if (agreement != null) "Agree and Continue" else "Continue"
            actionButton.text = LocaleController.getString(buttonKey)
            actionButton.isEnabled = checkboxesAreChecked()
            actionButton.setOnClickListener {
                if (checkboxesAreChecked()) onContinue()
            }
        }

        private fun checkboxesAreChecked() = checkboxes.all { it.isChecked }

        fun updateTheme() {
            descriptionLabel.setTextColor(WColor.PrimaryText)
            descriptionLabel.setLinkTextColor(WColor.Tint.color)
            agreementLabel?.setTextColor(WColor.SecondaryText)
            agreementLabel?.setLinkTextColor(WColor.Tint.color)
            checkboxes.forEach(CheckboxItemView::updateTheme)
            actionButton.updateTheme()
        }
    }
}
