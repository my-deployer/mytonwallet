package io.mywallet.app_air.uicomponents.widgets.menu

import android.view.View
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.walletbasecontext.localization.LocaleController

/**
 * The menu of how many activities a card lists before its Show All row, which the row's menu button opens on Home and
 * on the screens of Futures: one Top item per limit, the chosen one checked
 */
fun presentActivitiesTopLimitMenu(
    anchorView: View,
    limits: List<Int>,
    selectedLimit: Int,
    testViewIdFor: (limit: Int) -> Int? = { null },
    onSelect: (limit: Int) -> Unit
) {
    val items = limits.map { limit ->
        WMenuPopup.Item(
            WMenuPopup.Item.Config.SelectableItem(
                title = LocaleController.getString("Top $limit"),
                subtitle = null,
                isSelected = limit == selectedLimit
            ),
            hasSeparator = false
        ) {
            onSelect(limit)
        }.apply { testViewId = testViewIdFor(limit) }
    }
    WMenuPopup.present(
        anchorView,
        items,
        popupWidth = WRAP_CONTENT,
        positioning = WMenuPopup.Positioning.ALIGNED,
        centerHorizontally = true,
        windowBackgroundStyle = WMenuPopup.BackgroundStyle.Cutout.fromView(
            anchorView,
            roundRadius = 16f.dp
        ),
        usePillShadow = true
    )
}
