package io.mywallet.app_air.uistake.staking

import io.mywallet.app_air.walletcontext.globalStorage.IGlobalStorageProvider
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.api.StakingOperation
import io.mywallet.app_air.walletcore.moshi.ApiSubmitTransferResult
import io.mywallet.app_air.walletcore.moshi.MApiCheckStakeDraftResult
import io.mywallet.app_air.walletcore.moshi.StakingState
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import java.lang.reflect.Proxy
import java.math.BigInteger
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Test

class UnstakeOperationTest {
    @Test
    fun maxSubmitsAllStakingTokensEvenAfterARateChange() = runBlocking {
        WGlobalStorage.init(
            Proxy.newProxyInstance(
                IGlobalStorageProvider::class.java.classLoader,
                arrayOf(IGlobalStorageProvider::class.java)
            ) { _, method, _ ->
                when (method.name) {
                    "contains" -> false
                    "keysIn" -> emptyArray<String>()
                    else -> null
                }
            } as IGlobalStorageProvider
        )
        val state = StakingState.Liquid(
            id = "liquid",
            tokenId = "toncoin",
            annualYield = 4f,
            yieldType = StakingState.YieldType.APY,
            balance = BigInteger.valueOf(120_000_000_000),
            pool = "liquid-pool",
            isUnstakeRequested = false,
            unstakeRequestAmount = null,
            tokenBalance = "bigint:100000000000",
            loyaltyBalance = null,
            instantAvailable = BigInteger.ZERO,
            end = 0,
            totalStakers = null,
            tvl = null
        )
        val previousResponder = WalletCore.demoResponder
        var tokenQuote = "100000000000"
        var submitted: String? = null
        try {
            WalletCore.demoResponder = { method ->
                val args = JSONArray(method.arguments)
                when (method) {
                    is ApiMethod.Staking.CheckUnstakeDraft -> {
                        assertEquals("bigint:120000000000", args.getString(1))
                        WalletCore.DemoAnswer(
                            MApiCheckStakeDraftResult(
                                fee = null,
                                realFee = null,
                                addressName = null,
                                isScam = null,
                                resolvedAddress = null,
                                isToAddressNew = null,
                                isBounceable = null,
                                isMemoRequired = null,
                                error = null,
                                diesel = null,
                                tokenAmount = BigInteger(tokenQuote)
                            )
                        )
                    }

                    is ApiMethod.Staking.SubmitUnstake -> {
                        submitted = args.getString(2)
                        WalletCore.DemoAnswer(ApiSubmitTransferResult(activityId = "activity"))
                    }

                    else -> error("Unexpected SDK call")
                }
            }
            val operation = StakingOperation.prepare(
                "0-mainnet",
                false,
                state.unstakeableBalance,
                state,
                BigInteger.ONE
            )
            // At 1.21 instead of 1.20 a fresh quote for 120 GRAM would leave part of the position.
            tokenQuote = "99173553719"
            operation.submit("")
            assertEquals("bigint:100000000000", submitted)
        } finally {
            WalletCore.demoResponder = previousResponder
        }
    }
}
