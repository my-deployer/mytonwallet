package io.mywallet.app_air.walletcore.moshi.api

import com.squareup.moshi.JsonDataException
import com.squareup.moshi.Types
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.MCardsInfo
import io.mywallet.app_air.walletcore.models.MintCardPaymentToken
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiConnectionType
import io.mywallet.app_air.walletcore.moshi.ApiMyWalletCardType
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.moshi.ApiNftMetadata
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFillReplay
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.MApiPerpsWorstTrade
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.moshi.MoshiBuilder
import io.mywallet.app_air.walletcore.moshi.adapter.MfaRecoveryUpdate
import io.mywallet.app_air.walletcore.stores.replaceChainBalances
import java.math.BigInteger
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ApiUpdateDecodingTest {
    private val moshi = MoshiBuilder.build()

    private inline fun <reified T : ApiUpdate> decode(json: String): T? =
        moshi.adapter(T::class.java).fromJson(json)

    @Test
    fun worstTradeKeepsFullPrecisionWithoutLeverage() {
        val trade = moshi.adapter(MApiPerpsWorstTrade::class.java).fromJson(
            """{"activityId":"sale","assetId":"hyperliquid:hl:BTC","coin":"BTC",
                "side":"short","time":1736010000000,"realizedPnl":"-1.000000000000001"}"""
        )!!
        assertEquals(MApiPerpsSide.SHORT, trade.side)
        assertNull(trade.leverage)
        assertEquals(1736010000000L, trade.time)
        assertEquals("-1.000000000000001", trade.realizedPnl)
    }

    @Test
    fun firstCardSyncAndAnExplicitResetRemainDistinct() {
        for (revision in listOf(0L, 2L)) {
            val update = decode<ApiUpdate>(
                """{"type":"updateWalletCard","accountId":"0-mainnet","ownerAddress":"UQowner",
                    "revision":$revision,"status":"none"}"""
            ) as ApiUpdate.ApiUpdateWalletCard
            assertEquals(revision, update.revision)
            assertEquals(null, update.nft)
            assertTrue(update.effects.isEmpty())
        }
    }

    @Test
    fun walletCardEffectsDecodeInUpdatesAndQueries() {
        val effects = """[{"type":"swapFeeDiscount","percent":15},
            {"type":"extraAgentQuota","units":50},{"type":"nightShift"}]"""
        val update = decode<ApiUpdate>(
            """{"type":"updateWalletCard","accountId":"0-mainnet","ownerAddress":"UQowner",
                "revision":1,"status":"active","effects":$effects}"""
        ) as ApiUpdate.ApiUpdateWalletCard
        val expected = listOf(
            ApiWalletCardEffect("swapFeeDiscount", percent = 15),
            ApiWalletCardEffect("extraAgentQuota", units = 50),
            ApiWalletCardEffect("nightShift")
        )
        assertEquals(expected, update.effects)
        val type = Types.newParameterizedType(List::class.java, ApiWalletCardEffect::class.java)
        assertEquals(
            expected,
            moshi.adapter<List<ApiWalletCardEffect>>(type).fromJson(effects)
        )
    }

    @Test
    fun tradeReplayKeepsTheFillBetweenTheTwoCandleSeries() {
        val replay = moshi.adapter(MApiPerpsFillReplay::class.java).fromJson(
            """{"fill":{"activityId":"oid:11","coin":"BTC","time":1736010000010,"px":"95","feeToken":"USDC",
                "eventKind":"closed","positionSide":"long"},"intervalMs":60000,
                "before":[{"time":1736009940000,"open":"94","high":"96","low":"92","close":"95.000000000000001"}],
                "reveal":[{"time":1736010000000,"open":"95","high":"120","low":"93","close":"119"}]}"""
        )!!
        assertEquals(1736010000010L, replay.fill.time)
        assertEquals("95.000000000000001", replay.before.single().close)
        assertEquals("120", replay.reveal.single().high)
    }

    @Test
    fun persistedRecoveryRestoresSendingRestrictionsAndCancellation() {
        for (phase in listOf("inProgress", "readyToFinish", "cooldown")) {
            val update = decode<ApiUpdate.ApiUpdateUpdateAccount>(
                """{"accountId":"0-mainnet","chain":"ton","mfaRecovery":{
                    "phase":"$phase","blockedUntil":4000000000}}"""
            )!!
            val recovery = (update.mfaRecovery as MfaRecoveryUpdate.Set).value
            val byChain = mapOf("ton" to MAccount.AccountChain("EQwallet", mfaRecovery = recovery))
            val persisted = JSONObject().put("title", "Recovery")
                .put("type", "mnemonic").put("byChain", MAccount.byChainToJson(byChain))
            val restored = MAccount("0-mainnet", JSONObject(persisted.toString()))
            assertEquals(phase, restored.byChain["ton"]?.mfaRecovery?.phase)
            assertEquals(phase == "cooldown", restored.supportsSend)
            assertEquals(phase != "cooldown", restored.byChain["ton"]?.mfaRecovery?.isRunning)
        }
    }

    @Test
    fun persistedChainsKeepTheLedgerIndex() {
        val update = decode<ApiUpdate.ApiUpdateUpdateAccount>(
            """{"accountId":"0-mainnet","chain":"solana","address":"6uNmWh","ledgerIndex":3}"""
        )!!
        val byChain = mapOf(
            "solana" to MAccount.AccountChain(update.address!!, ledgerIndex = update.ledgerIndex)
        )
        val persisted = JSONObject().put("title", "Ledger")
            .put("type", "hardware").put("byChain", MAccount.byChainToJson(byChain))
        val restored = MAccount("0-mainnet", JSONObject(persisted.toString()))
        assertEquals(3, restored.byChain["solana"]?.ledgerIndex)
    }

    @Test
    fun unknownTopLevelFieldsAreIgnored() {
        val update = decode<ApiUpdate.ApiUpdateUpdatingStatus>(
            """{"kind":"balance","accountId":"0-ton","isUpdating":true,"futureField":{"nested":[1,2]}}"""
        )
        assertEquals("balance", update?.kind)
        assertEquals("0-ton", update?.accountId)
        assertEquals(true, update?.isUpdating)
    }

    @Test
    fun dappCloseLoadingCarriesTheConnectionType() {
        val update = decode<ApiUpdate.ApiUpdateDappCloseLoading>(
            """{"type":"dappCloseLoading","connectionType":"signData"}"""
        )
        assertEquals(ApiConnectionType.SIGN_DATA, update?.connectionType)
    }

    @Test
    fun dappConnectAcceptsMissingOrNullIcon() {
        for (iconField in listOf("", """, "iconUrl": null""")) {
            val update = decode<ApiUpdate>(
                """
                {
                    "type": "dappConnect",
                    "promiseId": "connect-ens",
                    "accountId": "0-mainnet",
                    "dapp": {
                        "protocolType": "walletConnect",
                        "url": "https://app.ens.domains",
                        "name": "ENS"$iconField
                    },
                    "permissions": {"address": true, "proof": false}
                }
                """.trimIndent()
            ) as ApiUpdate.ApiUpdateDappConnect

            assertEquals("ENS", update.dapp.name)
            assertNull(update.dapp.iconUrl)
        }
    }

    @Test
    fun dappConnectEnforcesTheRequestedNetworkForRequiredAndOptionalChains() {
        val update = decode<ApiUpdate>(
            """
            {
                "type": "dappConnect",
                "promiseId": "connect",
                "accountId": "0-mainnet",
                "dapp": {
                    "protocolType": "walletConnect",
                    "url": "https://example.com",
                    "name": "Example",
                    "chains": [
                        {"chain":"base","network":"mainnet","address":"0x1",
                         "requiresMatchingNetwork":true,"isRequired":true},
                        {"chain":"ethereum","network":"mainnet","address":"0x1",
                         "requiresMatchingNetwork":true},
                        {"chain":"solana","network":"mainnet","address":"6uNmWh"}
                    ]
                },
                "permissions": {"address": true, "proof": false}
            }
            """.trimIndent()
        ) as ApiUpdate.ApiUpdateDappConnect
        val chains = update.dapp.chains!!
        val (_, optionalEthereum, solana) = chains
        val byChain = mapOf(
            "base" to MAccount.AccountChain("0x1"),
            "ethereum" to MAccount.AccountChain("0x1"),
            "solana" to MAccount.AccountChain("6uNmWh")
        )
        val mainnet =
            MAccount("0-mainnet", byChain, "Main", MAccount.AccountType.MNEMONIC, null, false)
        val testnet =
            MAccount("1-testnet", byChain, "Test", MAccount.AccountType.MNEMONIC, null, false)

        assertTrue(mainnet.supports(chains))
        assertFalse(testnet.supports(chains))
        assertFalse(testnet.supports(listOf(optionalEthereum)))
        assertTrue(testnet.supports(listOf(optionalEthereum, solana)))
    }

    @Test
    fun optionalFieldsMayBeAbsent() {
        assertEquals(
            null,
            decode<ApiUpdate.ApiUpdateUpdatingStatus>("""{"kind":"activities"}""")?.isUpdating
        )
        assertNull(decode<ApiUpdate.ApiUpdateShowError>("""{}""")?.error)
        assertEquals(
            null,
            decode<ApiUpdate.ApiUpdateOpenUrl>("""{"url":"https://a.b"}""")?.isExternal
        )
    }

    @Test
    fun walletVersionsDecodeWithoutCurrentVersion() {
        val update = decode<ApiUpdate.ApiUpdateWalletVersions>(
            """{"accountId":"0-ton","versions":[{"address":"EQ1","balance":"bigint:0","isInitialized":false,"version":"v4R2"}]}"""
        )
        assertNull(update?.currentVersion)
        assertEquals("v4R2", update?.versions?.single()?.version)
    }

    @Test
    fun updateAccountDecodesAccountLevelTypeWithoutChain() {
        val update = decode<ApiUpdate.ApiUpdateUpdateAccount>(
            """{"accountId":"0-mainnet","accountType":"view"}"""
        )

        assertEquals("0-mainnet", update?.accountId)
        assertNull(update?.chain)
        assertEquals("view", update?.accountType)
    }

    @Test
    fun extensionStateUpdatesRoundTripCacheWithoutLosingFalseValues() {
        for (hasUnknown in listOf(true, false)) {
            for (signatureAllowed in listOf(true, false)) {
                val update = decode<ApiUpdate.ApiUpdateUpdateAccount>(
                    """{"accountId":"0-mainnet","chain":"ton","extensionState":{"hasUnknownExtension":$hasUnknown,"isSignatureAllowed":$signatureAllowed}}"""
                )!!
                val chain = io.mywallet.app_air.walletcore.models.MAccount.AccountChain(
                    address = "0:" + "a".repeat(64),
                    extensionState = update.extensionState
                )
                val cached = io.mywallet.app_air.walletcore.models.MAccount.parseByChain(
                    org.json.JSONObject().put("ton", chain.jsonObject)
                )["ton"]!!
                assertEquals(hasUnknown, cached.extensionState?.hasUnknownExtension)
                assertEquals(signatureAllowed, cached.extensionState?.isSignatureAllowed)
            }
        }
        assertNull(
            decode<ApiUpdate.ApiUpdateUpdateAccount>(
                """{"accountId":"1-mainnet","chain":"ton"}"""
            )?.extensionState
        )
    }

    @Test
    fun updateAccountStillDecodesChainLevelUpdates() {
        val update = decode<ApiUpdate.ApiUpdateUpdateAccount>(
            """{"accountId":"0-mainnet","chain":"ton","address":"EQ1"}"""
        )

        assertEquals(MBlockchain.ton, update?.chain)
        assertEquals("EQ1", update?.address)
        assertNull(update?.accountType)
    }

    @Test
    fun recoveryUpdatesDistinguishUnchangedClearedAndStartedElsewhere() {
        val unchanged =
            decode<ApiUpdate.ApiUpdateUpdateAccount>("""{"accountId":"0-mainnet","chain":"ton"}""")
        assertNull(unchanged?.mfaRecovery)
        val cleared =
            decode<ApiUpdate.ApiUpdateUpdateAccount>(
                """{"accountId":"0-mainnet","chain":"ton","mfaRecovery":false}"""
            )
        assertEquals(
            MfaRecoveryUpdate.Clear,
            cleared?.mfaRecovery
        )
        val started =
            decode<ApiUpdate.ApiUpdateUpdateAccount>(
                """{"accountId":"0-mainnet","chain":"ton","mfaRecovery":{
                    "phase":"inProgress","blockedUntil":1810000000}}"""
            )
        val state = (started?.mfaRecovery as MfaRecoveryUpdate.Set).value
        assertEquals(false, state.isStartedHere)
        assertEquals(1810000000L, state.blockedUntil)
    }

    @Test
    fun missingRequiredFieldRejectsOnlyThatUpdate() {
        assertThrows(JsonDataException::class.java) {
            decode<ApiUpdate.ApiUpdateUpdatingStatus>("""{"accountId":"0-ton","isUpdating":true}""")
        }
        assertThrows(JsonDataException::class.java) {
            decode<ApiUpdate.ApiUpdateNftSent>("""{"accountId":"0-ton"}""")
        }
    }

    @Test
    fun extraFieldsDeclaredInTsButUnusedNativelyAreIgnored() {
        val sent = decode<ApiUpdate.ApiUpdateNftSent>(
            """{"accountId":"0-ton","chain":"ton","nftAddress":"EQ1","newOwnerAddress":"EQ2"}"""
        )
        assertEquals("EQ1", sent?.nftAddress)
        val url = decode<ApiUpdate.ApiUpdateOpenUrl>(
            """{"url":"https://a.b","isExternal":false,"title":"t","subtitle":"s"}"""
        )
        assertEquals("https://a.b", url?.url)
    }

    @Test
    fun nftChangedDecodesThroughPolymorphicAdapter() {
        val update = decode<ApiUpdate>(
            """
            {
                "type": "nftChanged",
                "accountId": "0-mainnet",
                "chain": "ton",
                "nft": {
                    "chain": "ton",
                    "address": "EQ1",
                    "name": "Updated NFT",
                    "thumbnail": "https://example.com/thumbnail.png",
                    "image": "https://example.com/image.png",
                    "description": "Updated description",
                    "isOnSale": true,
                    "metadata": {"fragmentUrl": "", "imageUrl": "https://example.com/metadata.png"}
                }
            }
            """.trimIndent()
        ) as ApiUpdate.ApiUpdateNftChanged

        assertEquals("0-mainnet", update.accountId)
        assertEquals(MBlockchain.ton, update.chain)
        assertEquals(MBlockchain.ton, update.nft.chain)
        assertEquals("EQ1", update.nft.address)
        assertEquals("Updated NFT", update.nft.name)
        assertEquals("Updated description", update.nft.description)
        assertEquals(true, update.nft.isOnSale)
        assertEquals("https://example.com/metadata.png", update.nft.metadata?.imageUrl)
    }

    @Test
    fun unknownUpdatesDoNotInterruptKnownUpdates() {
        val type = Types.newParameterizedType(List::class.java, ApiUpdate::class.java)
        val updates = moshi.adapter<List<ApiUpdate?>>(type).fromJson(
            """
            [
                {"type": "futureUpdate", "payload": {"nested": [1, 2]}},
                {"type": "nftSent", "accountId": "0-mainnet", "nftAddress": "EQ1"}
            ]
            """.trimIndent()
        )!!

        assertEquals(2, updates.size)
        assertNull(updates[0])
        assertEquals("EQ1", (updates[1] as ApiUpdate.ApiUpdateNftSent).nftAddress)
    }

    @Test
    fun balancesDecodeBridgeBigintEncoding() {
        val update = decode<ApiUpdate.ApiUpdateBalances>(
            """{"accountId":"0-ton","chain":"ton","balances":{"toncoin":"bigint:123456789012345678901234567890","usdt":"bigint:0"}}"""
        )
        assertEquals(BigInteger("123456789012345678901234567890"), update?.balances?.get("toncoin"))
        assertEquals(BigInteger.ZERO, update?.balances?.get("usdt"))
    }

    @Test
    fun balancesReplaceTheSetTheAccountHoldsOfTheirChain() {
        val update = decode<ApiUpdate>(
            """{"type":"updateBalances","accountId":"0-mainnet","chain":"ton","balances":{"ton:native":"bigint:5"}}"""
        ) as ApiUpdate.ApiUpdateBalances
        val held = mapOf(
            "ton:native" to BigInteger.ONE,
            "ton:EQsold" to BigInteger.TEN,
            "tron:native" to BigInteger.TWO
        )

        assertEquals(MBlockchain.ton, update.chain)
        // A token of the chain the set lacks is spent, and the other chains keep theirs
        assertEquals(
            mapOf("ton:native" to BigInteger.valueOf(5), "tron:native" to BigInteger.TWO),
            replaceChainBalances(held, update.chain, update.balances.orEmpty())
        )
    }

    @Test
    fun domainDataDecodesMapsAndNfts() {
        val update = decode<ApiUpdate>(
            """{"type":"updateAccountDomainData","accountId":"0-ton","expirationByAddress":{"EQ1":1700000000000},"linkedAddressByAddress":{"EQ1":"EQ9"},"nfts":{"EQ1":{"chain":"ton","address":"EQ1","name":"wallet.ton","thumbnail":null,"image":null,"isOnSale":false,"metadata":{"fragmentUrl":""},"whatever":true}}}"""
        ) as ApiUpdate.ApiUpdateAccountDomainData
        assertEquals(1700000000000L, update.expirationByAddress?.get("EQ1"))
        assertEquals("EQ9", update.linkedAddressByAddress?.get("EQ1"))
        assertEquals("wallet.ton", update.nfts?.get("EQ1")?.name)
    }

    @Test
    fun accountBannersDecodeThroughBridgeAdapter() {
        val update = decode<ApiUpdate>(
            """{"type":"updateAccountBanners","accountId":"0-mainnet","homeBanners":[{"id":"foreign-staking:ton","kind":"infoBanner","infoBanner":{"title":"Higher-yield staking available","textValues":{"%symbol%":"GRAM"},"description":"Tap **Earn** to restake your %symbol% with **higher returns**.","actionButton":{"title":"Restake Now","onClickAction":"openEarn"}}}],"stakingBanners":[{"id":"foreign-staking:ton:tonstakers","kind":"foreignStaking","foreignStaking":{"chain":"ton","providerName":"tonstakers","amount":"1","symbol":"GRAM","apy":3,"stakingApy":5},"infoBanner":{"title":"%amount% %symbol% staked elsewhere","textValues":{"%amount%":"1","%symbol%":"GRAM"},"description":"Unlock your %symbol% to access higher-yield staking.","actionButton":{"title":"Unstake","onClickAction":"unstakeForeign","chain":"ton","providerName":"tonstakers"}},"linkedBannerId":"foreign-staking:ton"}]}"""
        ) as ApiUpdate.ApiUpdateAccountBanners

        assertEquals("0-mainnet", update.accountId)
        assertEquals("foreign-staking:ton", update.homeBanners.single().id)
        val stakingBanner = update.stakingBanners.single()
        assertEquals("foreign-staking:ton", stakingBanner.linkedBannerId)
        val action = checkNotNull(stakingBanner.infoBanner?.actionButton)
        assertEquals("unstakeForeign", action.onClickAction)
        assertEquals("ton", action.chain)
        assertEquals("tonstakers", action.providerName)
    }

    @Test
    fun accountConfigKeepsRawBlob() {
        val update = decode<ApiUpdate.ApiUpdateAccountConfig>(
            """{"accountId":"0-ton","accountConfig":{"isMfaEnabled":true,"newKey":"v","cardsInfo":{
                "standard":{"all":10,"notMinted":5,"price":19.99},
                "silver":{"all":10,"notMinted":5,"price":1.25,"paymentTokenId":"ton:native"},
                "gold":{"all":10,"notMinted":5,"price":19.99,"tokenAddress":"EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs"},
                "black":{"all":10,"notMinted":5,"price":19.99,"tokenAddress":5}}}}"""
        )
        val cardsInfo =
            checkNotNull(MCardsInfo.fromJson(update?.accountConfig?.optJSONObject("cardsInfo")))
        fun paymentToken(type: ApiMyWalletCardType) = checkNotNull(cardsInfo[type]).paymentToken
        assertNull(paymentToken(ApiMyWalletCardType.STANDARD))
        assertEquals("ton:native", paymentToken(ApiMyWalletCardType.SILVER)?.tokenId)
        assertEquals(MintCardPaymentToken.USDT, paymentToken(ApiMyWalletCardType.GOLD))
        assertNull(paymentToken(ApiMyWalletCardType.BLACK))
    }

    @Test
    fun testCardReturnRequiresUnexpiredGrantForThisOwnerAndNft() {
        val update = decode<ApiUpdate.ApiUpdateAccountConfig>(
            """{"accountId":"0-mainnet","accountConfig":{"testCardReturns":{
                "ownerAddress":"UQowner","nftAddresses":["EQfirst","EQcard"],
                "expiresAt":1800000000000}}}"""
        )!!
        val grant = update.accountConfig?.optJSONObject("testCardReturns")
        fun wallet(
            id: String = update.accountId,
            owner: String = "UQowner",
            type: MAccount.AccountType = MAccount.AccountType.MNEMONIC
        ) = MAccount(id, mapOf("ton" to MAccount.AccountChain(owner)), "Test", type, null, false)

        val card = ApiNft(
            chain = MBlockchain.ton,
            ownerAddress = "UQowner",
            address = "EQcard",
            metadata = ApiNftMetadata(fragmentUrl = "", mtwCardId = 1),
            thumbnail = null,
            image = null,
            collectionAddress = "EQCQE2L9hfwx1V8sgmF9keraHx1rNK9VmgR1ctVvINBGykyM",
            isOnSale = false
        )
        val now = 1_799_999_999_999L
        assertTrue(card.canReturnTestCard(wallet(), grant, now))
        assertFalse(card.canReturnTestCard(wallet(), null, now))
        assertFalse(card.canReturnTestCard(wallet(), grant, 1_800_000_000_000L))
        assertFalse(card.canReturnTestCard(wallet("0-testnet"), grant, now))
        assertFalse(card.canReturnTestCard(wallet(type = MAccount.AccountType.VIEW), grant, now))
        assertFalse(card.canReturnTestCard(wallet(owner = "UQother"), grant, now))
        assertFalse(card.copy(ownerAddress = "UQother").canReturnTestCard(wallet(), grant, now))
        assertFalse(card.copy(address = "EQother").canReturnTestCard(wallet(), grant, now))
        assertFalse(card.copy(collectionAddress = null).canReturnTestCard(wallet(), grant, now))
        assertFalse(card.copy(isOnSale = true).canReturnTestCard(wallet(), grant, now))
        assertFalse(card.copy(chain = MBlockchain.solana).canReturnTestCard(wallet(), grant, now))
        grant?.put("ownerAddress", "UQother")
        assertFalse(card.canReturnTestCard(wallet(), grant, now))
    }

    @Test
    fun configToleratesUnknownAndAbsentFields() {
        val update = decode<ApiUpdate.ApiUpdateConfig>(
            """{"isLimited":false,"isCopyStorageEnabled":true,"isAppUpdateRequired":false,"seasonalTheme":"newYear","knowledgeBaseVersion":"3","agentProtocolVersion":2,"preferredAgent":"hybrid","swapVersion":3}"""
        )
        assertEquals(3, update?.swapVersion)
        assertEquals("newYear", update?.seasonalTheme)
        assertNull(update?.countryCode)
        assertNull(update?.isAgentSupportEnabled)
        assertNull(update?.isFuturesEnabled)
    }

    @Test
    fun configDecodesFuturesFlagThroughBridgeAdapter() {
        val enabled = decode<ApiUpdate>(
            """{"type":"updateConfig","isFuturesEnabled":true}"""
        ) as ApiUpdate.ApiUpdateConfig
        assertEquals(true, enabled.isFuturesEnabled)
    }

    @Test
    fun configDecodesAgentSupportFlagThroughBridgeAdapter() {
        val enabled = decode<ApiUpdate>(
            """{"type":"updateConfig","isAgentSupportEnabled":true}"""
        ) as ApiUpdate.ApiUpdateConfig
        val disabled = decode<ApiUpdate>(
            """{"type":"updateConfig","isAgentSupportEnabled":false}"""
        ) as ApiUpdate.ApiUpdateConfig

        assertEquals(true, enabled.isAgentSupportEnabled)
        assertEquals(false, disabled.isAgentSupportEnabled)
    }

    @Test
    fun configDecodesTransportFlagThroughBridgeAdapter() {
        val disabled = decode<ApiUpdate>(
            """{"type":"updateConfig","isTransportEnabled":false}"""
        ) as ApiUpdate.ApiUpdateConfig
        val silent = decode<ApiUpdate>("""{"type":"updateConfig"}""") as ApiUpdate.ApiUpdateConfig

        assertEquals(false, disabled.isTransportEnabled)
        assertNull(silent.isTransportEnabled)
    }

    @Test
    fun accountSnapshotCarriesFuturesRowAsTheSdkSentIt() {
        val update = decode<ApiUpdate>(
            """{"type":"initialAccountActivities","accountId":"0-mainnet","hasMore":true,""" +
                """"activities":[$PERPS_ROW]}"""
        ) as ApiUpdate.ApiUpdateInitialAccountActivities

        assertEquals("0-mainnet", update.accountId)
        assertEquals(true, update.hasMore)
        val row = update.activities.single() as MApiTransaction.Perps
        assertEquals("5f0c::backend-perps", row.id)
        assertEquals(MApiPerpsSide.LONG, row.operation?.side)

        // The row goes back to the SDK for reconciliation, which reads what it sent
        val json = moshi.adapter(Any::class.java)

        @Suppress("UNCHECKED_CAST")
        val sent = json.fromJson(PERPS_ROW) as Map<String, Any?>

        @Suppress("UNCHECKED_CAST")
        val echoed = json.fromJson(
            moshi.adapter(MApiTransaction.Perps::class.java).toJson(row)
        ) as Map<String, Any?>
        assertEquals(sent, echoed.filterKeys(sent::containsKey))
    }

    @Test
    fun accountSnapshotNamesTheChainsItsPageCovers() {
        val scoped = decode<ApiUpdate>(
            """{"type":"initialAccountActivities","accountId":"0-testnet","hasMore":true,""" +
                """"activities":[],"chains":["ton","tron"]}"""
        ) as ApiUpdate.ApiUpdateInitialAccountActivities
        val whole = decode<ApiUpdate>(
            """{"type":"initialAccountActivities","accountId":"0-mainnet","hasMore":true,"activities":[]}"""
        ) as ApiUpdate.ApiUpdateInitialAccountActivities

        assertEquals(listOf(MBlockchain.ton, MBlockchain.tron), scoped.chains)
        assertNull(whole.chains)
    }

    @Test
    fun accountSnapshotLeavesOutAnActivityOfUnknownKind() {
        val update = decode<ApiUpdate>(
            """{"type":"initialAccountActivities","accountId":"0-mainnet","hasMore":false,""" +
                """"activities":[{"kind":"futureKind","id":"future"},$PERPS_ROW]}"""
        ) as ApiUpdate.ApiUpdateInitialAccountActivities

        assertEquals(listOf("5f0c::backend-perps"), update.activities.map { it.id })
    }

    private companion object {
        val PERPS_ROW = """
            {
                "kind": "perps",
                "id": "5f0c::backend-perps",
                "timestamp": 1765000000000,
                "status": "pendingTrusted",
                "direction": "deposit",
                "stage": "deposited",
                "source": "nearIntents",
                "tokenId": "ethereum:native",
                "amount": "0.05",
                "hashes": ["0xorigin"],
                "operation": {
                    "kind": "open",
                    "positionId": "p1",
                    "assetId": "hyperliquid:hl:BTC",
                    "side": "long",
                    "leverage": 10,
                    "orderId": 123,
                    "realizedPnl": "-1.5"
                },
                "deposit": {
                    "grossAmount": "150",
                    "bridgeFee": "0",
                    "creditedAmount": "150",
                    "chain": "ethereum",
                    "txHash": "0xorigin",
                    "correlationId": "c1",
                    "depositAddress": "0xdep",
                    "depositMemo": "m"
                },
                "extra": {
                    "reconciliation": {
                        "operationId": "perps:5f0c",
                        "sourceActionIds": ["5f0c::backend-perps", "0xorigin"],
                        "hiddenSourceActionIds": ["0xorigin"],
                        "reason": "perps-transfer"
                    }
                }
            }
        """.trimIndent()
    }
}
