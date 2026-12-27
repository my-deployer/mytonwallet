package io.mywallet.app_air.uisettings.viewControllers.debugMenu

import android.annotation.SuppressLint
import android.content.Context
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import androidx.constraintlayout.widget.ConstraintLayout
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.commonViews.cells.HeaderCell
import io.mywallet.app_air.uicomponents.commonViews.cells.SwitchCell
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WScrollView
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.menu.WMenuPopup
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import java.lang.ref.WeakReference

/**
 * A screen of the demo menu, in debug builds: grouped lists of samples and switches on the screen's grouped colors.
 * A row that plays a sample closes the whole menu first, so what the sample shows is in sight.
 */
@SuppressLint("ViewConstructor")
open class DemoListVC(
    context: Context,
    private val screenTitle: String,
    private val makeSections: () -> List<Section>
) : WViewController(context) {
    @Suppress("PropertyName")
    override val TAG = "DemoList"

    override val shouldDisplayBottomBar = false

    class Section(val header: String?, val rows: List<Row>, val footer: String? = null)

    sealed class Row(val title: String) {
        /** Closes the menu and then runs [play] over the screen under it */
        class Play(title: String, val isDestructive: Boolean = false, val play: (WWindow) -> Unit) :
            Row(title)

        /** Runs [run] with the menu kept open */
        class Run(title: String, val isDestructive: Boolean = false, val run: () -> Unit) :
            Row(title)

        class Link(title: String, val makeScreen: (Context) -> WViewController) : Row(title)

        /** Turned on, it closes the menu and runs [onTurnedOn] over the screen under it */
        class Toggle(
            title: String,
            val isOn: () -> Boolean,
            val setOn: (Boolean) -> Unit,
            val onTurnedOn: ((WWindow) -> Unit)? = null
        ) : Row(title)

        /** One of [options], picked from a menu */
        class Choice(
            title: String,
            val options: List<String>,
            val selected: () -> Int,
            val select: (Int) -> Unit
        ) : Row(title)
    }

    private val contentView = LinearLayout(context).apply {
        id = View.generateViewId()
        orientation = LinearLayout.VERTICAL
    }

    private val scrollView: WScrollView by lazy {
        WScrollView(WeakReference(this)).apply {
            addView(contentView, ConstraintLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            setOnScrollChangeListener { _, _, _, _, _ -> updateBlurViews(this) }
        }
    }

    override fun setupViews() {
        super.setupViews()
        setNavTitle(screenTitle)
        setupNavBar(true)
        if ((navigationController?.viewControllers?.size ?: 0) < 2) {
            navigationBar?.addCloseButton()
        }
        view.addView(scrollView, ConstraintLayout.LayoutParams(MATCH_PARENT, 0))
        view.setConstraints {
            navigationBar?.let { topToBottom(scrollView, it) }
            toCenterX(scrollView)
            toBottom(scrollView)
        }
        rebuild()
        updateTheme()
    }

    override fun viewWillAppear() {
        super.viewWillAppear()
        // A switch may have changed on a screen pushed over this one
        if (contentView.childCount > 0) rebuild()
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color)
        for (index in 0 until contentView.childCount) {
            (contentView.getChildAt(index) as? WThemedView)?.updateTheme()
        }
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        contentView.setPaddingRelative(
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarStartInset,
            0,
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset,
            (navigationController?.getSystemBars()?.bottom ?: 0) + SECTION_GAP_DP.dp
        )
    }

    private fun rebuild() {
        contentView.removeAllViews()
        makeSections().forEachIndexed { sectionIndex, section ->
            val gap = if (sectionIndex == 0) FIRST_SECTION_GAP_DP else SECTION_GAP_DP
            contentView.addView(View(context), LinearLayout.LayoutParams(MATCH_PARENT, gap.dp))
            section.header?.let { header ->
                contentView.addView(
                    HeaderCell(context).apply {
                        configure(header, titleColor = WColor.Tint, HeaderCell.TopRounding.NORMAL)
                    },
                    LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
                )
            }
            section.rows.forEachIndexed { index, row ->
                val isFirst = index == 0 && section.header == null
                val isLast = index == section.rows.lastIndex
                contentView.addView(
                    makeRowView(row, isFirst, isLast),
                    LinearLayout.LayoutParams(MATCH_PARENT, ROW_HEIGHT_DP.dp)
                )
            }
            section.footer?.let { footer ->
                contentView.addView(
                    FooterLabel(context, footer),
                    LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
                )
            }
        }
    }

    private fun makeRowView(row: Row, isFirst: Boolean, isLast: Boolean): View = when (row) {
        is Row.Toggle -> SwitchCell(context, row.title, row.isOn(), isFirst, isLast) { isOn ->
            row.setOn(isOn)
            val onTurnedOn = row.onTurnedOn
            if (isOn && onTurnedOn != null) play(onTurnedOn)
        }

        is Row.Play -> DemoRowView(context, row.title, row.isDestructive, isFirst, isLast).apply {
            setOnClickListener { play(row.play) }
        }

        is Row.Run -> DemoRowView(context, row.title, row.isDestructive, isFirst, isLast).apply {
            setOnClickListener { row.run() }
        }

        is Row.Link -> DemoRowView(context, row.title, false, isFirst, isLast, value = "›").apply {
            setOnClickListener { push(row.makeScreen(context)) }
        }

        is Row.Choice -> DemoRowView(
            context,
            row.title,
            false,
            isFirst,
            isLast,
            value = row.options.getOrNull(row.selected()).orEmpty()
        ).apply {
            setOnClickListener { presentChoices(this, row) }
        }
    }

    private fun presentChoices(rowView: DemoRowView, row: Row.Choice) {
        WMenuPopup.present(
            rowView.valueLabel,
            row.options.mapIndexed { index, option ->
                WMenuPopup.Item(null, option, false) {
                    row.select(index)
                    rowView.valueLabel.text = option
                }
            },
            popupWidth = WRAP_CONTENT,
            positioning = WMenuPopup.Positioning.BELOW
        )
    }

    private fun play(start: (WWindow) -> Unit) {
        val window = window ?: return
        val navigation = navigationController ?: return
        if (window.navigationControllers.lastOrNull() === navigation) {
            window.dismissLastNav(onCompletion = { start(window) })
        } else {
            window.dismissNav(navigation)
            start(window)
        }
    }

    private fun push(screen: WViewController) {
        navigationController?.push(screen)
    }

    @SuppressLint("ViewConstructor")
    private class DemoRowView(
        context: Context,
        title: String,
        private val isDestructive: Boolean,
        private val isFirst: Boolean,
        private val isLast: Boolean,
        value: String? = null
    ) : WView(context),
        WThemedView {
        private val titleLabel = WLabel(context).apply {
            setStyle(adaptiveFontSize())
            text = title
            setSingleLine()
        }

        val valueLabel = WLabel(context).apply {
            setStyle(adaptiveFontSize())
            text = value
            setSingleLine()
            gravity = Gravity.END
        }

        init {
            addView(titleLabel, LayoutParams(0, WRAP_CONTENT))
            addView(valueLabel, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
            setConstraints {
                toStart(titleLabel, 20f)
                toCenterY(titleLabel)
                endToStart(titleLabel, valueLabel, 12f)
                toEnd(valueLabel, 20f)
                toCenterY(valueLabel)
            }
            updateTheme()
        }

        override fun updateTheme() {
            val topRadius = if (isFirst) ViewConstants.BLOCK_RADIUS.dp else 0f
            val bottomRadius = if (isLast) ViewConstants.BLOCK_RADIUS.dp else 0f
            setBackgroundColor(WColor.Background.color, topRadius, bottomRadius)
            addRippleEffect(WColor.SecondaryBackground.color, topRadius, bottomRadius)
            titleLabel.setTextColor(
                if (isDestructive) WColor.Red.color else WColor.PrimaryText.color
            )
            valueLabel.setTextColor(WColor.SecondaryText.color)
        }
    }

    @SuppressLint("ViewConstructor")
    private class FooterLabel(context: Context, text: String) : WLabel(context) {
        init {
            setStyle(FOOTER_TEXT_SIZE)
            this.text = text
            setPaddingRelative(20.dp, 6.dp, 20.dp, 0)
            setTextColor(WColor.SecondaryText)
        }
    }

    private companion object {
        const val ROW_HEIGHT_DP = 50
        const val FIRST_SECTION_GAP_DP = 12
        const val SECTION_GAP_DP = 24
        const val FOOTER_TEXT_SIZE = 13f
    }
}
