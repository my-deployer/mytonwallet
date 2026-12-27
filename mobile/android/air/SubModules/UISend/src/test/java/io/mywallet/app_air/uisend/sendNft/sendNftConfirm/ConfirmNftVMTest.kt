package io.mywallet.app_air.uisend.sendNft.sendNftConfirm

import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiSubmitTransfersResult
import io.mywallet.app_air.walletcore.moshi.MApiCheckTransactionDraftResult
import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ConfirmNftVMTest {
    @Test
    fun partialBridgeErrorClosesTheOriginalSelection() {
        val delegate = RecordingDelegate()
        val viewModel = ConfirmNftVM(ConfirmNftVC.Mode.Burn(MBlockchain.ton), delegate)
        val response = ApiSubmitTransfersResult(
            activityIds = listOf("one", "two", "three", "four"),
            error = "PartialTransactionFailure"
        )
        val bridgeError = JSWebViewBridge.ApiError(
            methodName = "submitNftTransfers",
            raw = null,
            parsed = MBridgeError.Type.UNEXPECTED_ERROR,
            parsedResult = response
        )

        viewModel.handleSubmitResult(null, bridgeError, 5, {
            error("Unexpected success")
        }, { error("Unexpected MFA") })

        assertEquals(4 to 5, delegate.partialCounts)
        assertEquals(0, delegate.errors)
    }

    @Test
    fun partialResultAlsoClosesTheOriginalSelection() {
        val delegate = RecordingDelegate()
        val viewModel = ConfirmNftVM(ConfirmNftVC.Mode.Burn(MBlockchain.ton), delegate)
        viewModel.handleSubmitResult(
            ApiSubmitTransfersResult(
                activityIds = listOf("one"),
                error = "PartialTransactionFailure"
            ),
            null,
            5,
            { error("Unexpected success") },
            { error("Unexpected MFA") }
        )

        assertEquals(1 to 5, delegate.partialCounts)
        assertEquals(0, delegate.errors)
    }

    @Test
    fun refusalWithoutAcceptedTransfersRemainsRetryable() {
        val delegate = RecordingDelegate()
        val viewModel = ConfirmNftVM(ConfirmNftVC.Mode.Burn(MBlockchain.ton), delegate)
        viewModel.handleSubmitResult(
            ApiSubmitTransfersResult(error = "InsufficientBalance"),
            null,
            5,
            { error("Unexpected success") },
            { error("Unexpected MFA") }
        )

        assertNull(delegate.partialCounts)
        assertEquals(1, delegate.errors)
    }

    @Test
    fun testCardDraftCannotRedirectTheReturnOrProceedWithoutAFee() {
        val delegate = RecordingDelegate()
        val model = ConfirmNftVM(ConfirmNftVC.Mode.ReturnTestCard("0-mainnet"), delegate)
        val reserve = "EQBZ_a1Jzr-HQCXsMN1JTSzdrh0aGHJ1V5BchkSq5a9kYol2"
        val draft = MApiCheckTransactionDraftResult(
            fee = BigInteger.TEN,
            realFee = null,
            addressName = null,
            isScam = null,
            resolvedAddress = reserve,
            isToAddressNew = null,
            isBounceable = true,
            isMemoRequired = null,
            error = null,
            diesel = null,
            explainedFee = null
        )
        assertEquals(reserve, model.toAddress)
        model.handleFeeResult(draft, null)
        assertEquals(reserve, model.resolvedAddress)
        assertNull(delegate.feeError)

        model.handleFeeResult(draft.copy(resolvedAddress = "EQother"), null)
        assertNull(model.resolvedAddress)
        assertEquals(MBridgeError.Type.UNEXPECTED_ERROR, delegate.feeError)

        model.handleFeeResult(draft.copy(fee = null), null)
        assertNull(model.resolvedAddress)
        assertEquals(MBridgeError.Type.UNEXPECTED_ERROR, delegate.feeError)
    }

    private class RecordingDelegate : ConfirmNftVM.Delegate {
        var partialCounts: Pair<Int, Int>? = null
        var errors = 0

        override fun showError(error: MBridgeError?) {
            errors += 1
        }

        override fun showPartialFailure(completedCount: Int, totalCount: Int) {
            partialCounts = completedCount to totalCount
        }

        var feeError: MBridgeError? = null
        override fun feeUpdated(fee: BigInteger?, err: MBridgeError?) {
            feeError = err
        }
    }
}
