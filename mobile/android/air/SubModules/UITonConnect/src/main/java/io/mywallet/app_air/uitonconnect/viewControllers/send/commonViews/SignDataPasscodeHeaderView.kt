package io.mywallet.app_air.uitonconnect.viewControllers.send.commonViews

import android.annotation.SuppressLint
import android.content.Context
import android.text.TextUtils
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.passcode.headers.PasscodeHeaderSendView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color

@SuppressLint("ViewConstructor")
class SignDataPasscodeHeaderView(context: Context, dappName: String, dappIconUrl: String?) :
    WView(context),
    WThemedView {

    private val titleLabel = WLabel(context).apply {
        id = generateViewId()
        setStyle(PasscodeHeaderSendView.TEXT_TITLE_SIZE_SP, WFont.Balance)
        setLineHeight(36f)
        includeFontPadding = false
        gravity = Gravity.CENTER
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        text = LocaleController.getString("Sign Data")
    }

    private val subtitleRow = DappLineView(
        context,
        LocaleController.getString("\$dapp_sign_data_for_prefix"),
        dappName,
        dappIconUrl
    )

    init {
        addView(titleLabel, LayoutParams(0, WRAP_CONTENT))
        addView(subtitleRow, LayoutParams(0, WRAP_CONTENT))
        setConstraints {
            toTop(titleLabel, 24f)
            toCenterX(titleLabel, 20f)
            topToBottom(subtitleRow, titleLabel, 10f)
            toCenterX(subtitleRow, 20f)
            toBottom(subtitleRow, 24f)
        }
        updateTheme()
    }

    override fun updateTheme() {
        titleLabel.setTextColor(WColor.PrimaryText.color)
        subtitleRow.updateTheme()
    }
}
