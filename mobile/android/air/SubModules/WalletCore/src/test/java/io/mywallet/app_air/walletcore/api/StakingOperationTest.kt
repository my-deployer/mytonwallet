package io.mywallet.app_air.walletcore.api

import io.mywallet.app_air.walletcontext.globalStorage.IGlobalStorageProvider
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.moshi.ApiSubmitTransferResult
import io.mywallet.app_air.walletcore.moshi.MApiCheckStakeDraftResult
import io.mywallet.app_air.walletcore.moshi.StakingState
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.parseBridgeResult
import java.lang.reflect.Proxy
import java.math.BigInteger
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class StakingOperationTest {
    private val nominators = StakingState.Nominators(
        id = "nominators",
        tokenId = "toncoin",
        annualYield = 7.77f,
        yieldType = StakingState.YieldType.APY,
        balance = BigInteger.valueOf(12_000_000_000_000),
        pool = "Ef84o4VJRnlp1wsqSHov1QttqSTQda2Z1vGK-b7EaPQoeJMx",
        isUnstakeRequested = false,
        unstakeRequestAmount = BigInteger.ZERO,
        end = 0
    )
    private val liquid = StakingState.Liquid(
        id = "liquid",
        tokenId = "toncoin",
        annualYield = 13.26f,
        yieldType = StakingState.YieldType.APY,
        balance = BigInteger.valueOf(5_000_000_000),
        pool = "EQD2_4d91M4TVbEBVyBF8J1UwpMJc361LKVCz6bBlffMW05o",
        isUnstakeRequested = false,
        unstakeRequestAmount = BigInteger.ZERO,
        tokenBalance = "4800000000",
        loyaltyBalance = null,
        instantAvailable = BigInteger.ZERO,
        end = 0,
        totalStakers = null,
        tvl = null
    )

    @Test
    fun nominatorsUnstakeDraftWithoutTokenAmountSubmitsWholePosition() {
        // The SDK's draft of a nominators unstake names no token amount, as the pool pays out everything
        val submitted = unstake(
            nominators,
            """{"fee":"bigint:1000000000","realFee":"bigint:148337433","type":"nominators"}"""
        )

        assertEquals("bigint:12000000000000", submitted)
    }

    @Test
    fun refusedNominatorsUnstakeIsNotSubmitted() {
        assertThrows(IllegalStateException::class.java) {
            unstake(nominators, """{"error":"InsufficientBalance"}""")
        }
    }

    @Test
    fun liquidUnstakeSubmitsTheDraftTokenAmount() {
        val submitted = unstake(
            liquid,
            """{"fee":"bigint:1000000000","realFee":"bigint:12000000","tokenAmount":"bigint:960000000"}"""
        )

        assertEquals("bigint:960000000", submitted)
    }

    @Test
    fun liquidUnstakeDraftWithoutTokenAmountIsRefused() {
        assertThrows(IllegalStateException::class.java) {
            unstake(liquid, """{"fee":"bigint:1000000000","realFee":"bigint:12000000"}""")
        }
    }

    // Returns the amount submitted once the SDK answers the check with `draft`
    private fun unstake(state: StakingState, draft: String): String? = runBlocking {
        initializeStorage()
        val previousResponder = WalletCore.demoResponder
        var submitted: String? = null
        try {
            WalletCore.demoResponder = { method ->
                when (method) {
                    is ApiMethod.Staking.CheckUnstakeDraft -> WalletCore.DemoAnswer(
                        parseBridgeResult<MApiCheckStakeDraftResult>(
                            method.name,
                            draft,
                            method.type,
                            WalletCore.moshi
                        )
                    )

                    is ApiMethod.Staking.SubmitUnstake -> {
                        submitted = JSONArray(method.arguments).getString(2)
                        WalletCore.DemoAnswer(ApiSubmitTransferResult(activityId = "activity"))
                    }

                    else -> error("Unexpected SDK call")
                }
            }
            StakingOperation.prepare(
                "0-mainnet",
                false,
                state.unstakeableBalance,
                state,
                BigInteger.ONE
            ).submit("")
            submitted
        } finally {
            WalletCore.demoResponder = previousResponder
        }
    }

    private fun initializeStorage() {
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
    }
}
