package io.mywallet.app_air.uicomponents.commonViews.successToast

import io.mywallet.app_air.uicomponents.commonViews.confirmation.ConfirmationAsset
import io.mywallet.app_air.uicomponents.extensions.GradientDrawables

/**
 * What a confirmed action ends with: the toast its header is drawn into, in the light of the colors of the action's
 * icon in Activity
 */
class SuccessToast(
    val tint: Tint,
    /** What the action did, such as "Sent"; null for an order that fills later */
    val title: String?,
    /** What the action moved and where, without a verb, such as "10.5 GRAM to recipient.ton" */
    val detail: CharSequence,
    val assets: List<ConfirmationAsset> = emptyList(),
    /** The picture when no asset moves, such as a dapp's icon */
    val iconUrl: String? = null
) {
    /** The gradient of the action's icon in Activity */
    enum class Tint {
        BLUE,
        RED,
        INDIGO,
        GREEN;

        internal val colors: IntArray
            get() = when (this) {
                BLUE -> GradientDrawables.blueDrawable
                RED -> GradientDrawables.redDrawable
                INDIGO -> GradientDrawables.purpleDrawable
                GREEN -> GradientDrawables.greenDrawable
            }.colors!!
    }
}
