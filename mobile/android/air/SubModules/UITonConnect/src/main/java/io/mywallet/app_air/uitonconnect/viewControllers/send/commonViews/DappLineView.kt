package io.mywallet.app_air.uitonconnect.viewControllers.send.commonViews

import android.annotation.SuppressLint
import android.content.Context
import android.text.TextUtils
import android.view.Gravity
import android.widget.LinearLayout
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.image.WCustomImageView
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color

/** The line under a dapp's confirmation above the passcode: what it starts with, the dapp's icon and its name */
@SuppressLint("ViewConstructor")
internal class DappLineView(context: Context, prefix: String?, name: String, iconUrl: String?) :
    LinearLayout(context),
    WThemedView {

    private val prefixLabel = prefix?.let {
        WLabel(context).apply {
            setStyle(TEXT_SIZE)
            maxLines = 1
            text = it
        }
    }

    private val nameLabel = WLabel(context).apply {
        setStyle(TEXT_SIZE)
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        text = name
    }

    init {
        id = generateViewId()
        orientation = HORIZONTAL
        gravity = Gravity.CENTER
        prefixLabel?.let {
            addView(
                it,
                LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
                    marginEnd = PREFIX_GAP.dp
                }
            )
        }
        addView(
            WCustomImageView(context).apply {
                defaultRounding = Content.Rounding.Radius(ICON_RADIUS.dp.toFloat())
                defaultPlaceholder = Content.Placeholder.Color(WColor.SecondaryBackground)
                chainSize = 0
                set(Content.ofDapp(iconUrl))
            },
            LayoutParams(ICON_SIZE.dp, ICON_SIZE.dp).apply { marginEnd = ICON_GAP.dp }
        )
        addView(nameLabel, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        updateTheme()
    }

    override fun updateTheme() {
        prefixLabel?.setTextColor(WColor.PrimaryText.color)
        nameLabel.setTextColor(WColor.SecondaryText.color)
    }

    private companion object {
        const val TEXT_SIZE = 16f
        const val ICON_SIZE = 18
        const val ICON_RADIUS = 6
        const val PREFIX_GAP = 6
        const val ICON_GAP = 4
    }
}
