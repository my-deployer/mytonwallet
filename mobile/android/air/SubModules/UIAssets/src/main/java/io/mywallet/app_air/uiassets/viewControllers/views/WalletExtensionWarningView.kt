package io.mywallet.app_air.uiassets.viewControllers.views

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.method.LinkMovementMethod
import android.text.style.StyleSpan
import io.mywallet.app_air.uicomponents.helpers.spans.WClickableSpan
import io.mywallet.app_air.uicomponents.widgets.WAlertLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.walletbasecontext.R as BaseR
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletbasecontext.utils.toProcessedSpannableStringBuilder
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent

@SuppressLint("ViewConstructor")
class WalletExtensionWarningView(context: Context) :
    WAlertLabel(context, alertColor = WColor.Red.color, coloredText = true),
    WThemedView {
    private var isSignatureAllowed = true

    companion object {
        private fun helpUrl(): String {
            val ctx = ApplicationContextHolder.applicationContext
            val resId = if (WGlobalStorage.getLangCode() == "ru") {
                BaseR.string.app_help_scam_url_ru
            } else {
                BaseR.string.app_help_scam_url_en
            }
            return ctx.getString(resId).ifEmpty { ctx.getString(BaseR.string.app_help_scam_url_en) }
        }
    }

    init {
        movementMethod = LinkMovementMethod.getInstance()
    }

    fun configure(isSignatureAllowed: Boolean) {
        this.isSignatureAllowed = isSignatureAllowed
        setLinkTextColor(WColor.Red.color)
        highlightColor = WColor.Tint.color
        val title = LocaleController.getString(
            if (isSignatureAllowed) "Unknown Extension Connected" else "Potential Scam Wallet"
        )
        val url = helpUrl()
        val link = SpannableStringBuilder(LocaleController.getString("Learn more")).apply {
            setSpan(
                WClickableSpan(url) { WalletCore.notifyEvent(WalletEvent.OpenUrl(url)) },
                0,
                length,
                Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
            )
        }
        val appName = ApplicationContextHolder.applicationContext.getString(
            BaseR.string.app_locale_name_key
        )
        val body = LocaleController.getSpannableStringWithKeyValues(
            if (isSignatureAllowed) {
                "\$wallet_extension_warning_text"
            } else {
                "\$wallet_extension_signature_disabled_warning_text"
            },
            listOf(Pair("%app_name%", appName), Pair("%extension_warning_link%", link))
        ).toProcessedSpannableStringBuilder()
        text = SpannableStringBuilder(title).apply {
            setSpan(StyleSpan(Typeface.BOLD), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            append("\n")
            append(body)
        }
    }

    override fun updateTheme() {
        configure(isSignatureAllowed)
    }
}
