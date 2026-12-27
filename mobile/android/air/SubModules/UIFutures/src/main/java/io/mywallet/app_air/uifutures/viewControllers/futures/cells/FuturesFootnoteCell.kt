package io.mywallet.app_air.uifutures.viewControllers.futures.cells

import android.annotation.SuppressLint
import android.content.Context
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uifutures.R
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color

/** The backend's text at the end of Futures home. */
@SuppressLint("ViewConstructor")
internal class FuturesFootnoteCell(context: Context) :
    WCell(context, RecyclerView.LayoutParams(MATCH_PARENT, WRAP_CONTENT)),
    WThemedView {

    private val label = WLabel(context).apply {
        id = R.id.futures_home_footnote
        setStyle(13f, WFont.Regular)
        gravity = Gravity.CENTER
    }

    init {
        addView(label, LayoutParams(0, WRAP_CONTENT))
        setConstraints {
            toTop(label)
            toBottom(label)
            toCenterX(label, SIDE_INSET)
        }
        updateTheme()
    }

    fun configure(text: String, bottomSpacing: Int) {
        setPadding(0, 0, 0, bottomSpacing.dp)
        label.text = text
        updateTheme()
    }

    override fun updateTheme() {
        label.setTextColor(WColor.SecondaryText.color)
    }

    private companion object {
        const val SIDE_INSET = 32f
    }
}
