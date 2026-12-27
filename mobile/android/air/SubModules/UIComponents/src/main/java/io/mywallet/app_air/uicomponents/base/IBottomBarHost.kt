package io.mywallet.app_air.uicomponents.base

/**
 * A screen with a bar or a panel at its bottom, such as a toolbar or action buttons, which the
 * app's toasts rest above
 */
interface IBottomBarHost {
    /** How far above the bottom the bar or the panel at the bottom of the screen starts, or 0 */
    val bottomBarTop: Int
}
