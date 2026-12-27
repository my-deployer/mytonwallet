package io.mywallet.app_air.uifutures.viewControllers.operations

import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.walletcore.moshi.MApiOperation

/** An addon's kind, registered on the test classpath as an addon registers its own, which names each step of its plan */
class TestOperationKind : OperationKindAddon {
    override fun owns(operation: MApiOperation) = operation.kind == KIND

    override fun makeDisplayData(operation: MApiOperation) = OperationDisplayData(
        operation.id,
        OperationDisplayAdapter.phase(operation.state),
        title = "Test",
        subtitle = "",
        status = "",
        progress = OperationDisplayAdapter.progress(operation)
    )

    override fun showOperation(screen: WViewController, operation: MApiOperation) {}

    override fun continueOperation(screen: WViewController, operation: MApiOperation) {}

    override fun stepTitle(stepId: String) = "Step $stepId"

    companion object {
        const val KIND = "test_kind"
    }
}
