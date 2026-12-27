package io.mywallet.app_air.uitonconnect.viewControllers

import io.mywallet.app_air.uicomponents.adapter.implementation.Item
import io.mywallet.app_air.walletcore.moshi.ApiDapp
import io.mywallet.app_air.walletcore.moshi.ApiDappTransfer
import io.mywallet.app_air.walletcore.moshi.ApiParsedStateInit
import io.mywallet.app_air.walletcore.moshi.MSignDataPayload
import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TonConnectRequestSendViewModelTest {
    private val dapp = ApiDapp(
        url = "https://example.com",
        name = "Example",
        iconUrl = null,
        manifestUrl = "https://example.com/tonconnect-manifest.json",
        connectedAt = null
    )

    private fun transfer(
        stateInit: String? = null,
        isUnknown: Boolean = false,
        parsedStateInit: ApiParsedStateInit? = null,
        isScam: Boolean? = null,
        isDangerous: Boolean = false,
        dangerTitle: String? = null
    ) = ApiDappTransfer(
        toAddress = "message-address",
        amount = BigInteger.ONE,
        stateInit = stateInit,
        parsedStateInit = parsedStateInit,
        isScam = isScam,
        isUnknown = isUnknown,
        isDangerous = isDangerous,
        dangerTitle = dangerTitle,
        normalizedAddress = "message-address",
        displayedToAddress = "message-address",
        networkFee = BigInteger.ZERO
    )

    private fun request(vararg transactions: ApiDappTransfer) =
        ApiUpdate.ApiUpdateDappSendTransactions(
            promiseId = "promise-id",
            accountId = "account-id",
            dapp = dapp,
            operationChain = "ton",
            transactions = transactions.toList()
        )

    @Test
    fun `request with a state init warns about signing unless the payload warning is shown`() {
        val stateInit = transfer(stateInit = "te6cckEBAQEAAgAAAEysuc0=")

        assertEquals(
            DappRequestWarning("\$signature_warning"),
            requestWarning(request(transfer(), stateInit))
        )
        assertEquals(
            DappRequestWarning("\$hardware_payload_warning"),
            requestWarning(request(transfer(isUnknown = true), stateInit))
        )
        assertNull(requestWarning(request(transfer(), transfer(stateInit = ""))))
    }

    @Test
    fun `a dangerous request is warned of in red under the heading the SDK gave it`() {
        val auction = transfer(isDangerous = true, dangerTitle = "\$auction_third_party_proceeds")
        val expected = DappRequestWarning(
            "\$dangerous_transaction_warning",
            "\$auction_third_party_proceeds",
            isDanger = true
        )

        assertEquals(expected, requestWarning(request(transfer(isUnknown = true), auction)))
        assertEquals(expected, messageWarning(auction))
    }

    @Test
    fun `an unknown message only asks for care`() {
        assertEquals(
            DappRequestWarning("\$hardware_payload_warning"),
            messageWarning(transfer(isUnknown = true))
        )
        assertNull(messageWarning(transfer()))
    }

    @Test
    fun `request with any recipient on the scam list is told apart`() {
        assertTrue(hasScamRecipient(request(transfer(), transfer(isScam = true))))
        assertFalse(hasScamRecipient(request(transfer(), transfer(isScam = false))))
    }

    @Test
    fun `message details show the state init and pick the warning like the request does`() {
        val stateInit = transfer(stateInit = "te6cckEBAQEAAgAAAEysuc0=")
        val items = stateInitUiItems(stateInit)

        assertEquals(
            listOf("Contract Initialization Data"),
            items.filterIsInstance<Item.ListTitle>().map { it.title.toString() }
        )
        assertEquals(
            "te6cckEBAQEAAgAAAEysuc0=",
            items.filterIsInstance<Item.ExpandableText>().single().text
        )
        assertTrue(items.filterIsInstance<Item.Alert>().isEmpty())
        assertTrue(stateInitUiItems(transfer()).isEmpty())

        assertEquals(DappRequestWarning("\$signature_warning"), messageWarning(stateInit))
        assertEquals(
            DappRequestWarning("\$hardware_payload_warning"),
            messageWarning(transfer(stateInit = "te6cckEBAQEAAgAAAEysuc0=", isUnknown = true))
        )
        assertNull(messageWarning(transfer(stateInit = "")))
    }

    @Test
    fun `message details describe the state init above its raw data`() {
        fun summary(parsed: ApiParsedStateInit) = stateInitUiItems(
            transfer(stateInit = "te6cckEBAQEAAgAAAEysuc0=", parsedStateInit = parsed)
        )
            .filterIsInstance<Item.CopyableText>().single().address

        assertEquals("\$state_init_deploys_wallet", summary(ApiParsedStateInit("W5", true)))
        assertEquals(
            "\$state_init_deploys_contract",
            summary(ApiParsedStateInit(isDeployable = true))
        )
        assertEquals(
            "\$state_init_not_deployable",
            summary(ApiParsedStateInit("W5", false))
        )
        assertTrue(
            stateInitUiItems(transfer(stateInit = "te6cckEBAQEAAgAAAEysuc0="))
                .filterIsInstance<Item.CopyableText>().isEmpty()
        )
    }

    @Test
    fun `cell sign data shows parsed preview section exactly once when preview is available`() {
        val update = ApiUpdate.ApiUpdateDappSignData(
            promiseId = "promise-id",
            accountId = "account-id",
            dapp = ApiDapp(
                url = "https://example.com",
                name = "Example",
                iconUrl = null,
                manifestUrl = "https://example.com/tonconnect-manifest.json",
                connectedAt = null
            ),
            operationChain = "ton",
            payloadToSign = MSignDataPayload.SignDataPayloadCell(
                schema = "root\$_ amount:(VarUInteger 16) = Root;",
                cell = "te6ccgEBAQEAAgAAAA=="
            ),
            parsedPayloadToSign = ApiUpdate.ApiUpdateDappSignData.ParsedSignDataCellPreview(
                title = "Root",
                hash = "1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
                bits = 12,
                refs = 0,
                fields = listOf(
                    ApiUpdate.ApiUpdateDappSignData.ParsedSignDataCellField(
                        label = "amount",
                        value = "9 units",
                        depth = 1
                    )
                ),
                isParsed = true
            )
        )
        val items = buildSignDataUiItems(update)
        val titles = items.filterIsInstance<Item.ListTitle>().map { it.title.toString() }
        val copyableTexts = items.filterIsInstance<Item.CopyableText>()

        assertEquals(1, titles.count { it == "Parsed Cell" })
        assertTrue(titles.contains("Cell Schema"))
        assertTrue(titles.contains("Cell Data"))
        assertEquals(1, copyableTexts.count { it.copyLabel == "Parsed Cell" })
        assertTrue(
            copyableTexts.single { it.copyLabel == "Parsed Cell" }
                .address
                .contains("amount: 9 units")
        )
        assertEquals(1, items.filterIsInstance<Item.Alert>().size)
    }

    @Test
    fun `eip712 types show every field with its name and type`() {
        val types = mapOf(
            "EIP712Domain" to listOf(
                MSignDataPayload.SignDataPayloadEip712.TypeField("name", "string"),
                MSignDataPayload.SignDataPayloadEip712.TypeField("chainId", "uint256")
            ),
            "Permit" to listOf(
                MSignDataPayload.SignDataPayloadEip712.TypeField("spender", "address"),
                MSignDataPayload.SignDataPayloadEip712.TypeField("value", "uint256")
            )
        )

        assertEquals(
            mapOf(
                "EIP712Domain" to listOf(
                    mapOf("name" to "name", "type" to "string"),
                    mapOf("name" to "chainId", "type" to "uint256")
                ),
                "Permit" to listOf(
                    mapOf("name" to "spender", "type" to "address"),
                    mapOf("name" to "value", "type" to "uint256")
                )
            ),
            convertEip712TypesToMaps(types)
        )
    }
}
