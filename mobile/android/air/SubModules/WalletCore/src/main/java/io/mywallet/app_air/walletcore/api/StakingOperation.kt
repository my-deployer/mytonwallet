package io.mywallet.app_air.walletcore.api

import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.moshi.ApiSubmitTransferResult
import io.mywallet.app_air.walletcore.moshi.StakingState
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import java.math.BigInteger

// The confirmation shows the underlying asset. The SDK withdraws the staking tokens
// quoted for it, even if the exchange rate changes during authorization.
class StakingOperation private constructor(
    val accountId: String,
    val isStake: Boolean,
    val amount: BigInteger,
    private val submitAmount: BigInteger,
    private val state: StakingState,
    private val realFee: BigInteger
) {
    val estimatedUnstakePayoutAt = if (isStake) null else state.getEstimatedUnstakePayoutAt(amount)

    suspend fun submit(enclaveToken: String): ApiSubmitTransferResult {
        val method = if (isStake) {
            ApiMethod.Staking.SubmitStake(accountId, submitAmount, state, enclaveToken, realFee)
        } else {
            ApiMethod.Staking.SubmitUnstake(accountId, submitAmount, state, enclaveToken, realFee)
        }
        val result = WalletCore.call(method)
        result.error?.let {
            throw JSWebViewBridge.ApiError(
                method.name,
                it,
                MBridgeError.fromErrorName(it) ?: MBridgeError.Type.UNEXPECTED_ERROR
            )
        }
        return result
    }

    companion object {
        suspend fun prepare(
            accountId: String,
            isStake: Boolean,
            amount: BigInteger,
            state: StakingState,
            realFee: BigInteger
        ): StakingOperation {
            require(amount.signum() > 0)
            val submitAmount = if (isStake) {
                amount
            } else {
                val draft = WalletCore.call(
                    ApiMethod.Staking.CheckUnstakeDraft(accountId, amount, state)
                )
                // A nominators pool pays out the whole position, so its draft names no token amount
                val unstakeAmount =
                    if (state is StakingState.Nominators) state.balance else draft.tokenAmount
                check(draft.error == null && unstakeAmount != null && unstakeAmount.signum() > 0)
                unstakeAmount
            }
            return StakingOperation(accountId, isStake, amount, submitAmount, state, realFee)
        }
    }
}
