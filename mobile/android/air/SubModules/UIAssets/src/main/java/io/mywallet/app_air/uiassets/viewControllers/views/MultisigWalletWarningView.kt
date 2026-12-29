package io.mywallet.app_air.uiassets.viewControllers.views

import android.annotation.SuppressLint
import android.content.Context
import android.text.SpannableStringBuilder
import android.text.method.LinkMovementMethod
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
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain

@SuppressLint("ViewConstructor")
class MultisigWalletWarningView(context: Context) :
    WAlertLabel(context, alertColor = WColor.Red.color, coloredText = true),
    WThemedView {

    /** The chain another key can spend on; without it the view shows the multisig warning */
    var otherKeyWarningChain: String? = null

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
        configure()
    }

    private fun configure() {
        val chain = otherKeyWarningChain
        val title =
            if (chain == null) "Multisig Wallet Detected" else "Another Key Can Spend Your Funds"
        val body = if (chain == null) buildMultisigBody() else buildOtherKeyBody(chain)

        text = SpannableStringBuilder(
            LocaleController.getString(title).toProcessedSpannableStringBuilder()
        ).apply {
            setSpan(
                android.text.style.StyleSpan(android.graphics.Typeface.BOLD),
                0,
                length,
                SpannableStringBuilder.SPAN_EXCLUSIVE_EXCLUSIVE
            )
            append("\n")
            append(body)
        }
    }

    private fun buildOtherKeyBody(chain: String): CharSequence =
        LocaleController.getStringWithKeyValues(
            "\$other_key_warning_text",
            listOf(Pair("%chain%", MBlockchain.valueOfOrNull(chain)?.displayName ?: chain))
        ).toProcessedSpannableStringBuilder()

    private fun buildMultisigBody(): CharSequence {
        val appName = ApplicationContextHolder.applicationContext
            .getString(BaseR.string.app_locale_name_key)
        val url = helpUrl()
        val link = LocaleController.getString("\$multisig_warning_link")
        val linkSpannable = SpannableStringBuilder(link).apply {
            setSpan(
                WClickableSpan(url) {
                    if (url.isNotEmpty()) WalletCore.notifyEvent(WalletEvent.OpenUrl(url))
                },
                0,
                length,
                SpannableStringBuilder.SPAN_EXCLUSIVE_EXCLUSIVE
            )
        }
        return LocaleController.getSpannableStringWithKeyValues(
            "\$multisig_warning_text",
            listOf(
                Pair("%app_name%", appName),
                Pair("%multisig_warning_link%", linkSpannable)
            )
        ).toProcessedSpannableStringBuilder()
    }

    override fun updateTheme() {
        setLinkTextColor(WColor.Red.color)
        highlightColor = WColor.Tint.color
        configure()
    }
}
