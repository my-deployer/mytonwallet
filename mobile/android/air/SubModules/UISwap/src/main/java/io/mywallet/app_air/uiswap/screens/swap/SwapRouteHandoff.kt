package io.mywallet.app_air.uiswap.screens.swap

import io.mywallet.app_air.uicomponents.base.WViewController

/**
 * What takes over a swap route once the swap form started it: the banners of the long operations and the job that keeps
 * the app running while it runs. They live in a module that depends on this one, which sets [current] as Home loads.
 */
interface SwapRouteHandoff {
    /** Follows the operation the route started as, right after the toast of its start played */
    fun follow(operationId: String)

    /** Opens how the route goes, as a tap on that toast asks */
    fun open(screen: WViewController, operationId: String)

    companion object {
        var current: SwapRouteHandoff? = null
    }
}
