package io.mywallet.app_air.uifutures.viewControllers.futures.cells

import android.annotation.SuppressLint
import android.content.Context
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.icons.R as IconsR
import io.mywallet.app_air.uicomponents.commonViews.cells.ShowAllView
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView

/** Show All under a list of positions, with the infinity sign as on iOS and Classic, or under other rows with [icon] */
@SuppressLint("ViewConstructor")
class FuturesShowAllPositionsCell(
    context: Context,
    private val text: String,
    icon: Int = IconsR.drawable.ic_show_all_positions,
    onShowAll: () -> Unit
) : WCell(context, RecyclerView.LayoutParams(MATCH_PARENT, WRAP_CONTENT)),
    WThemedView {

    private val cardView = WView(context)
    private val showAllView = ShowAllView(context).apply {
        configure(icon = icon, text = text)
        onTap = onShowAll
    }

    init {
        cardView.addView(showAllView, LayoutParams(MATCH_PARENT, ROW_HEIGHT.dp))
        cardView.setConstraints {
            allEdges(showAllView)
        }
        addView(cardView, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        setConstraints {
            allEdges(cardView)
        }
        updateTheme()
    }

    /** `icon` and `onShowAll` replace the icon and the tap action, for a cell reused across groups. */
    fun configure(count: Int, icon: Int? = null, onShowAll: (() -> Unit)? = null) {
        configureCard(isLast = true)
        icon?.let { showAllView.configure(icon = it, text = text) }
        showAllView.setCounter(count)
        onShowAll?.let { showAllView.onTap = it }
        updateTheme()
    }

    override fun updateTheme() {
        cardView.setPositionsCardBackground(isFirst = false, isLast = true)
        showAllView.updateTheme()
    }

    private companion object {
        const val ROW_HEIGHT = 50
    }
}
