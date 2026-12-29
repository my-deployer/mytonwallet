package io.mywallet.app_air.uibrowser.viewControllers.explore.cells

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uibrowser.viewControllers.explore.ExploreFeaturedItem
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingLocalized
import io.mywallet.app_air.uicomponents.helpers.PopupHelpers
import io.mywallet.app_air.uicomponents.widgets.SpringSnapHelper
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WRecyclerView
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uicomponents.widgets.stories.StoriesPresentationSource
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcore.models.MExploreSite

@SuppressLint("ViewConstructor")
class ExploreTrendingCell(
    context: Context,
    private val cellWidth: Int,
    private val onSiteTap: (site: MExploreSite) -> Unit,
    private val onCardTap: (source: StoriesPresentationSource) -> Unit
) : WCell(context, LayoutParams(MATCH_PARENT, WRAP_CONTENT)),
    WThemedView {

    companion object {
        private const val AUTO_SCROLL_INTERVAL = 5000L
    }

    private val handler = Handler(Looper.getMainLooper())
    private var currentIndex = 0
    private var itemCount = 0
    private var isAutoScrollEnabled = false
    private var isUserScrolling = false

    private val springSnap = SpringSnapHelper().apply {
        onUserDrag = { beginUserScroll() }
        onPositionSettled = { position ->
            currentIndex = position
            if (isUserScrolling) {
                isUserScrolling = false
                startAutoScroll()
            }
        }
    }

    private fun beginUserScroll() {
        if (isUserScrolling) return
        isUserScrolling = true
        stopAutoScroll()
    }

    private val recyclerView = WRecyclerView(context).apply {
        layoutParams = ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
        isHorizontalScrollBarEnabled = false
        setPaddingLocalized(4.dp, 0, 0, 0)
        clipToPadding = false
        layoutManager = LinearLayoutManager(context, LinearLayoutManager.HORIZONTAL, false)
        addItemDecoration(object : RecyclerView.ItemDecoration() {
            override fun getItemOffsets(
                outRect: Rect,
                view: View,
                parent: RecyclerView,
                state: RecyclerView.State
            ) {
                if (parent.getChildAdapterPosition(view) > 0) {
                    if (parent.layoutDirection == View.LAYOUT_DIRECTION_RTL) {
                        outRect.right = (-10).dp
                    } else {
                        outRect.left = (-10).dp
                    }
                }
            }
        })
    }

    private val trendingAdapter = object : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
        var items: List<ExploreFeaturedItem> = emptyList()
            private set

        fun setItems(newItems: List<ExploreFeaturedItem>) {
            items = newItems
            // A holder keeps the item it was made for, and a mere reload would reuse the shown ones by their position
            recyclerView.adapter = null
            recyclerView.recycledViewPool.clear()
            recyclerView.adapter = this
        }

        override fun getItemViewType(position: Int) = position

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): RecyclerView.ViewHolder =
            object : RecyclerView.ViewHolder(
                ExploreTrendingItemCell(context, cellWidth, items[viewType], onSiteTap) { source ->
                    returnToStart()
                    onCardTap(source)
                }
            ) {}

        override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) = Unit

        override fun getItemCount() = items.size
    }

    private val autoScrollRunnable = object : Runnable {
        override fun run() {
            if (!isAutoScrollEnabled || itemCount <= 1) return
            if (canAdvance) {
                currentIndex = (currentIndex + 1) % itemCount
                springSnap.scrollTo(currentIndex)
            }
            handler.postDelayed(this, AUTO_SCROLL_INTERVAL)
        }
    }

    private val visibleRect = Rect()

    // The carousel holds still under a popup such as the tab menu, and off screen, which includes
    // the Apps page while another tab is selected, since the tab pager keeps every page laid out.
    // Debug builds also hold it while system animations are off, so E2E runs see a still page.
    private val canAdvance: Boolean
        get() = !PopupHelpers.isPopupShown && isShown && getGlobalVisibleRect(visibleRect) &&
            (!DEBUG_MODE || areSystemAnimatorsEnabled)

    private val areSystemAnimatorsEnabled: Boolean
        get() = Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ValueAnimator.areAnimatorsEnabled()

    private val containerView = WView(context).apply {
        addView(recyclerView, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        setConstraints { allEdges(recyclerView) }
    }

    init {
        recyclerView.adapter = trendingAdapter
        springSnap.attachTo(recyclerView)
        setPaddingLocalized(
            ViewConstants.HORIZONTAL_PADDINGS.dp,
            0,
            ViewConstants.HORIZONTAL_PADDINGS.dp,
            12.dp
        )
        addView(containerView, ViewGroup.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        setConstraints { allEdges(containerView) }
    }

    fun configure(items: List<ExploreFeaturedItem>) {
        updateTheme()
        if (items == trendingAdapter.items) return

        stopAutoScroll()

        itemCount = items.size
        currentIndex = 0

        trendingAdapter.setItems(items)
        recyclerView.scrollToPosition(0)

        startAutoScroll()
    }

    // A tap can catch the card half gone, while the stories open from it and close into it whole
    private fun returnToStart() {
        springSnap.cancel()
        val isRtl = recyclerView.layoutDirection == View.LAYOUT_DIRECTION_RTL
        recyclerView.scrollBy(if (isRtl) recyclerView.width else -recyclerView.width, 0)
        currentIndex = 0
        // The touch stopped the timer, and a tap never settles a scroll that would start it again
        isUserScrolling = false
        startAutoScroll()
    }

    private fun startAutoScroll() {
        if (isAutoScrollEnabled || itemCount < 2 || !isAttachedToWindow) return
        isAutoScrollEnabled = true
        handler.postDelayed(autoScrollRunnable, AUTO_SCROLL_INTERVAL)
    }

    private fun stopAutoScroll() {
        if (!isAutoScrollEnabled) return
        isAutoScrollEnabled = false
        handler.removeCallbacks(autoScrollRunnable)
        springSnap.cancel()
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        stopAutoScroll()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        startAutoScroll()
    }

    override fun updateTheme() {
        containerView.setBackgroundColor(
            WColor.Background.color,
            0f,
            ViewConstants.BLOCK_RADIUS.dp
        )
    }
}
