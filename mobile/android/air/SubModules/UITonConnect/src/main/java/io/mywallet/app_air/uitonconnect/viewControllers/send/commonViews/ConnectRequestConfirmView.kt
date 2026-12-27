package io.mywallet.app_air.uitonconnect.viewControllers.send.commonViews

import android.content.Context
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import androidx.appcompat.widget.AppCompatTextView
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingDp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.image.WCustomImageView
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.passcode.headers.PasscodeHeaderSendView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcore.moshi.ApiDapp

/** The dapp a connection is for above the passcode, as a dapp's transfer shows what it moves */
class ConnectRequestConfirmView(context: Context) :
    WView(context),
    WThemedView {
    private val imageView = WCustomImageView(context).apply {
        defaultRounding = Content.Rounding.Radius(ICON_RADIUS.dp.toFloat())
    }

    private val titleTextView = WLabel(context).apply {
        setStyle(PasscodeHeaderSendView.TEXT_TITLE_SIZE_SP, WFont.Balance)
        setLineHeight(TypedValue.COMPLEX_UNIT_SP, 36f)
        ellipsize = TextUtils.TruncateAt.END
        gravity = Gravity.CENTER
        maxLines = 2
        useCustomEmoji = true
    }

    private val infoTextView = AppCompatTextView(context).apply {
        id = generateViewId()
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        setLineHeight(TypedValue.COMPLEX_UNIT_SP, 24f)
        ellipsize = TextUtils.TruncateAt.END
        gravity = Gravity.CENTER
        typeface = WFont.Regular.typeface
        maxWidth = 300.dp
    }

    init {
        setPaddingDp(20, 24, 20, 24)

        addView(
            imageView,
            LayoutParams(80.dp, 80.dp).apply {
                topToTop = LayoutParams.PARENT_ID
                startToStart = LayoutParams.PARENT_ID
                endToEnd = LayoutParams.PARENT_ID
            }
        )

        addView(
            titleTextView,
            LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
                topToBottom = imageView.id
                topMargin = 28.dp
                startToStart = LayoutParams.PARENT_ID
                endToEnd = LayoutParams.PARENT_ID
            }
        )

        addView(
            infoTextView,
            LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
                topToBottom = titleTextView.id
                topMargin = 10.dp
                startToStart = LayoutParams.PARENT_ID
                endToEnd = LayoutParams.PARENT_ID
            }
        )

        updateTheme()
    }

    fun configure(dApp: ApiDapp) {
        titleTextView.text = dApp.name
        infoTextView.text = LocaleController.getString("Connect")
        imageView.set(Content.ofDapp(dApp.iconUrl))
    }

    override fun updateTheme() {
        titleTextView.setTextColor(WColor.PrimaryText.color)
        infoTextView.setTextColor(WColor.SecondaryText.color)
    }

    private companion object {
        const val ICON_RADIUS = 16
    }
}
