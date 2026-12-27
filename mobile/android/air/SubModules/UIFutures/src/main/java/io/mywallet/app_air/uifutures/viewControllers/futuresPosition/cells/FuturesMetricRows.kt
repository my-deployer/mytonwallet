package io.mywallet.app_air.uifutures.viewControllers.futuresPosition.cells

import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import io.mywallet.app_air.uicomponents.commonViews.KeyValueRowView
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.widgets.WEvaporateLabel
import io.mywallet.app_air.uicomponents.widgets.sensitiveDataContainer.WSensitiveDataContainer
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.futuresHint
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.setAnimatedText
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color

/** A row of a Futures metrics card */
internal data class FuturesMetric(
    val key: String,
    val value: String,
    val hintKey: String,
    val color: WColor = WColor.PrimaryText,
    val isSensitiveData: Boolean = false
)

/**
 * The rows of a Futures metrics card. A value that changes in a row that stays changes as token
 * rows change theirs; another set of rows is built again at once.
 */
internal class FuturesMetricRows(
    private val rowsView: LinearLayout,
    private val onShowInfo: (title: String, text: String) -> Unit
) {
    private class Row(
        val view: KeyValueRowView,
        val value: WSensitiveDataContainer<WEvaporateLabel>,
        var color: WColor
    )

    private var keys = emptyList<String>()
    private val rows = mutableMapOf<String, Row>()

    fun update(metrics: List<FuturesMetric>, animated: Boolean) {
        val newKeys = metrics.map { it.key }
        if (newKeys != keys) {
            rebuild(metrics)
            return
        }
        metrics.forEach { metric ->
            val row = rows[metric.key] ?: return@forEach
            row.color = metric.color
            row.value.isSensitiveData = metric.isSensitiveData
            val label = row.value.contentView
            label.setTextColor(metric.color.color)
            if (animated) {
                label.setAnimatedText(metric.value, true)
            } else {
                label.animateText(metric.value, false)
            }
        }
    }

    // The animated labels take their colors when their texts are set
    fun updateTheme() {
        rows.values.forEach { row ->
            row.value.contentView.setTextColor(row.color.color)
            row.value.contentView.updateTheme()
        }
    }

    private fun rebuild(metrics: List<FuturesMetric>) {
        keys = metrics.map { it.key }
        rows.clear()
        rowsView.removeAllViews()
        metrics.forEachIndexed { index, metric ->
            val context = rowsView.context
            val label = WEvaporateLabel(context).apply {
                setStyle(adaptiveFontSize())
                setSingleLine()
                setTextColor(metric.color.color)
                animateText(metric.value, false)
            }
            val value = WSensitiveDataContainer(
                label,
                WSensitiveDataContainer.MaskConfig(
                    6,
                    2,
                    Gravity.END or Gravity.CENTER_VERTICAL,
                    protectContentLayoutSize = false
                )
            ).apply {
                id = View.generateViewId()
                isSensitiveData = metric.isSensitiveData
            }
            // The row's own label stays empty, as the value is drawn by the animated one
            val view = KeyValueRowView(context, LocaleController.getString(metric.key), "").apply {
                setHint { onShowInfo(this.key, futuresHint(metric.hintKey)) }
                setValueView(value)
                setLast(index == metrics.lastIndex)
            }
            rows[metric.key] = Row(view, value, metric.color)
            rowsView.addView(view)
        }
    }
}
