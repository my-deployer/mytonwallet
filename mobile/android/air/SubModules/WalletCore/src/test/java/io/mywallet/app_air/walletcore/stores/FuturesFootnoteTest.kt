package io.mywallet.app_air.walletcore.stores

import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FuturesFootnoteTest {
    @After
    fun resetConfig() {
        ConfigStore.init(ApiUpdate.ApiUpdateConfig())
    }

    @Test
    fun readsTheLanguageOrEnglish() {
        ConfigStore.init(
            ApiUpdate.ApiUpdateConfig(futuresFootnote = mapOf("en" to "Risk", "ru" to "Riski"))
        )

        assertEquals("Riski", ConfigStore.futuresFootnote("ru"))
        assertEquals("Risk", ConfigStore.futuresFootnote("de"))
    }

    @Test
    fun isAbsentWithoutTextsByLanguage() {
        ConfigStore.init(ApiUpdate.ApiUpdateConfig())
        assertNull(ConfigStore.futuresFootnote("en"))

        ConfigStore.init(ApiUpdate.ApiUpdateConfig(futuresFootnote = "Risk"))
        assertNull(ConfigStore.futuresFootnote("en"))
    }
}
