package io.mywallet.app_air.walletcore.stores

import io.mywallet.app_air.walletcontext.globalStorage.IGlobalStorageProvider
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.moshi.MoshiBuilder
import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import java.lang.reflect.Proxy
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

class OtherKeyWarningTest {
    private val adapter = MoshiBuilder.build().adapter(ApiUpdate::class.java)
    private var storedAccount = ""

    @Before
    fun initializeStorage() {
        storeAccount("mnemonic")
        val storage = Proxy.newProxyInstance(
            IGlobalStorageProvider::class.java.classLoader,
            arrayOf(IGlobalStorageProvider::class.java)
        ) { _, method, args ->
            when (method.name) {
                "contains" -> false

                "keysIn" -> emptyArray<String>()

                "getDict" -> JSONObject(storedAccount).takeIf { args!![0] == ACCOUNT_KEY }

                "set" -> {
                    if (args!![0] == "$ACCOUNT_KEY.byChain") {
                        storedAccount =
                            JSONObject(storedAccount).put("byChain", args[1]).toString()
                    }
                    null
                }

                else -> null
            }
        } as IGlobalStorageProvider
        WGlobalStorage.init(storage)
    }

    @Test
    fun updatesSetKeepAndClearTheStoredWarning() {
        assertNull(account().otherKeyWarningChain)

        update(""""canOthersSpend":true""")
        assertEquals("tron", account().otherKeyWarningChain)

        update(""""address":"TOther"""")
        assertEquals("TOther", account().byChain["tron"]?.address)
        assertEquals("tron", account().otherKeyWarningChain)

        update(""""canOthersSpend":false""")
        assertEquals(false, account().byChain["tron"]?.canOthersSpend)
        assertNull(account().otherKeyWarningChain)
    }

    @Test
    fun aMultisigWalletShowsOnlyItsOwnWarning() {
        update(""""isMultisig":true,"canOthersSpend":true""")
        assertEquals(true, account().isMultisig)
        assertNull(account().otherKeyWarningChain)

        update(""""isMultisig":false""")
        assertEquals("tron", account().otherKeyWarningChain)
    }

    @Test
    fun aViewOnlyWalletShowsNoWarning() {
        storeAccount("view")
        update(""""canOthersSpend":true""")
        assertEquals(true, account().byChain["tron"]?.canOthersSpend)
        assertNull(account().otherKeyWarningChain)
    }

    private fun storeAccount(type: String) {
        storedAccount =
            """{"title":"Wallet","type":"$type","byChain":{
                "ton":{"address":"UQowner"},"tron":{"address":"TOwner"}}}"""
    }

    private fun update(fields: String) {
        val json = """{"type":"updateAccount","accountId":"0-mainnet","chain":"tron",$fields}"""
        AccountStore.updateAccountData(
            adapter.fromJson(json) as ApiUpdate.ApiUpdateUpdateAccount
        )
    }

    private fun account(): MAccount = AccountStore.accountById("0-mainnet")!!

    private companion object {
        const val ACCOUNT_KEY = "accounts.byId.0-mainnet"
    }
}
