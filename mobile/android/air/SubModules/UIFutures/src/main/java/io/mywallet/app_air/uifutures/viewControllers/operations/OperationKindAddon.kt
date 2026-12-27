package io.mywallet.app_air.uifutures.viewControllers.operations

import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.walletcontext.addons.Addons
import io.mywallet.app_air.walletcore.moshi.MApiOperation

/** An operation kind an addon runs: how its card reads and what its tap and button do */
interface OperationKindAddon {
    fun owns(operation: MApiOperation): Boolean

    /** Null while the addon is off, so its operations hide with it */
    fun makeDisplayData(operation: MApiOperation): OperationDisplayData?

    /** Opens the receipt of [operation] */
    fun showOperation(screen: WViewController, operation: MApiOperation)

    /** Finishes [operation] where it waits for the user */
    fun continueOperation(screen: WViewController, operation: MApiOperation)

    /** The name of the step [stepId] in the plan the banners and the operation's screen show, or null for none */
    fun stepTitle(stepId: String): String? = null

    /** Whether [operation] takes the token [tokenId] from the wallet, so the token's page shows it too */
    fun movesToken(operation: MApiOperation, tokenId: String): Boolean = false

    /** Makes [operation] again after it stopped, before the banner asking to retry clears it */
    fun retry(screen: WViewController, operation: MApiOperation) {}

    /** Whether [screen] is the addon's receipt, which shows how the addon's operations end itself */
    fun isReceipt(screen: WViewController): Boolean = false

    /** Debug builds' samples of the operations, which play through [OperationSamples] without moving funds */
    val samples: OperationKindSamples? get() = null

    companion object {
        val all: List<OperationKindAddon> by lazy { Addons.load(OperationKindAddon::class.java) }

        fun of(operation: MApiOperation): OperationKindAddon? = all.firstOrNull {
            it.owns(operation)
        }
    }
}

/** An addon's sample operations by their titles, under [title] in the Demo and debug menus */
class OperationKindSamples(val title: String, val entries: List<Pair<String, () -> Unit>>)
