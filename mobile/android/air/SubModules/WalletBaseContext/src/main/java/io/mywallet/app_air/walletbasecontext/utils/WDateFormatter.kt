package io.mywallet.app_air.walletbasecontext.utils

import android.annotation.SuppressLint
import android.icu.text.SimpleDateFormat as IcuSimpleDateFormat
import android.icu.util.TimeZone as IcuTimeZone
import android.icu.util.ULocale
import io.mywallet.app_air.walletbasecontext.WBaseStorage
import io.mywallet.app_air.walletbasecontext.localization.WLanguage
import java.text.SimpleDateFormat as JavaSimpleDateFormat
import java.util.Date
import java.util.Locale as JavaLocale
import java.util.TimeZone

class WDateFormatter private constructor(
    private val icu: IcuSimpleDateFormat?,
    private val java: JavaSimpleDateFormat?
) {
    fun format(date: Date): String = icu?.format(date)
        ?: java?.format(date)
        ?: error("WDateFormatter constructed without a formatter")

    fun format(timestamp: Long): String = format(Date(timestamp))

    companion object {
        @SuppressLint("SimpleDateFormat")
        fun of(pattern: String, langCode: String, timeZone: TimeZone? = null): WDateFormatter =
            if (langCode == WLanguage.PERSIAN.langCode) {
                val formatter = IcuSimpleDateFormat(pattern, ULocale("fa_IR@calendar=persian"))
                timeZone?.let { formatter.timeZone = IcuTimeZone.getTimeZone(it.id) }
                WDateFormatter(icu = formatter, java = null)
            } else {
                val formatter = JavaSimpleDateFormat(pattern, JavaLocale(langCode))
                timeZone?.let { formatter.timeZone = it }
                WDateFormatter(icu = null, java = formatter)
            }

        fun ofActiveLanguage(pattern: String): WDateFormatter =
            of(pattern, WBaseStorage.getActiveLanguage())

        fun isDayBeforeMonth(langCode: String): Boolean =
            langCode == WLanguage.PERSIAN.langCode || langCode == WLanguage.RUSSIAN.langCode
    }
}
