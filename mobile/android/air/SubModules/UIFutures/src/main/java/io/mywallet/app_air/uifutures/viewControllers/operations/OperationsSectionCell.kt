package io.mywallet.app_air.uifutures.viewControllers.operations

import android.annotation.SuppressLint
import android.content.Context
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingLocalized
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants

/**
 * The banners of a screen's long operations, in a list whose cards keep to the screen's gutters. The gap under them goes
 * with the last banner, so a list that keeps the cell without banners has nothing there.
 */
@SuppressLint("ViewConstructor")
class OperationsSectionCell(context: Context, screen: () -> WViewController?) :
    WCell(context, RecyclerView.LayoutParams(MATCH_PARENT, WRAP_CONTENT)),
    WThemedView {
    private val bannersView = OperationBannersView(context, screen, ViewConstants.GAP).apply {
        id = generateViewId()
    }

    init {
        addView(bannersView, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        setConstraints { allEdges(bannersView) }
    }

    fun configure(operations: List<OperationDisplayData>) {
        val gutter = ViewConstants.HORIZONTAL_PADDINGS.dp
        setPaddingLocalized(gutter, 0, gutter, 0)
        bannersView.configure(operations)
    }

    override fun updateTheme() {
        bannersView.updateTheme()
    }
}
