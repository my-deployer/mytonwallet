package io.mywallet.app_air.uicomponents.base

interface ISearchOverlayHost : IBottomBarHost {
    fun getBottomNavigationHeight(): Int
    fun clearSearchFocus()

    override val bottomBarTop: Int get() = getBottomNavigationHeight()

    /** Matches the header the search screen fades in over. */
    val searchNavigationBarHeight: Int get() = WNavigationBar.DEFAULT_HEIGHT
    val searchNavigationBarContentMarginTop: Int get() = 0

    /** Stack that full-screen search results are pushed onto. */
    val searchResultNavigationController: WNavigationController? get() = null

    fun revealSearchOverlay() {}

    fun hideSearchOverlay() {}
}
