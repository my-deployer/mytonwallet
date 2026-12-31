package io.mywallet.app_air.walletcore.moshi

import com.squareup.moshi.JsonClass
import java.util.concurrent.ConcurrentHashMap

private val NO_FIELD = Any()

const val OPERATION_RUNNING = "running"

/** Waiting outside the app, such as for a deposit */
const val OPERATION_WAITING = "waiting"

/** The next step signs, so resuming needs authorization */
const val OPERATION_NEEDS_AUTHORIZATION = "needsAuthorization"

/** Stopped; `error` says why */
const val OPERATION_NEEDS_ATTENTION = "needsAttention"
const val OPERATION_COMPLETED = "completed"

/** Stopped before anything was spent */
const val OPERATION_FAILED = "failed"
const val OPERATION_CANCELLED = "cancelled"

const val OPERATION_STEP_DONE = "done"

/** A Futures order that moves funds between the wallet and the Futures balance */
const val OPERATION_KIND_PERPS_ORDER = "perpsOrder"

/** A multi-step operation the SDK records and can resume after a restart */
@JsonClass(generateAdapter = true)
data class MApiOperation(
    val id: String,
    val kind: String,
    val accountId: String,
    val state: String,
    val steps: List<Step> = emptyList(),
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
    val error: Failure? = null,
    /** Shown as stopped by a warning while the backend still follows it, so how it ends is not known yet */
    val isOutcomePending: Boolean = false,
    /** Of a [OPERATION_KIND_PERPS_ORDER], whose id is also its [MApiPerpsOperation]'s */
    val order: Order? = null,
    /**
     * Of an operation the backend follows, the step that signs after a wait. When it stalls, the backend pushes to the
     * app that started the operation.
     */
    val wake: Wake? = null,
    /** The operation as sent, so an addon decodes the fields of its own kinds */
    @Transient val fields: Map<String, Any?> = emptyMap()
) {
    @Transient
    private val decodedFields = ConcurrentHashMap<String, Any>()

    /** [decode] of the field [name], run once for this version of the operation */
    @Suppress("UNCHECKED_CAST")
    fun <T : Any> decodedField(name: String, decode: (Any) -> T?): T? {
        val decoded = decodedFields.getOrPut(name) { fields[name]?.let(decode) ?: NO_FIELD }
        return if (decoded === NO_FIELD) null else decoded as T
    }

    @JsonClass(generateAdapter = true)
    data class Step(
        val id: String,
        /** `pending`, `running`, `done` or `failed` */
        val state: String
    )

    @JsonClass(generateAdapter = true)
    data class Failure(val code: String, val message: String = "")

    @JsonClass(generateAdapter = true)
    data class Wake(val step: String)

    @JsonClass(generateAdapter = true)
    data class Order(
        /** An [MApiPerpsOperation] kind, such as `open` or `withdraw` */
        val kind: String,
        val assetId: String,
        val side: MApiPerpsSide? = null,
        val leverage: Int? = null,
        /** The backend activity that places a deposit-funded order */
        val activityId: String? = null,
        /** USDC put into the position, or expected to reach the wallet */
        val amount: String,
        val spendBudget: String? = null,
        val deposit: Deposit? = null,
        val withdrawalAmount: String? = null,
        /** USDC of margin a reduce frees, before the costs of sending it to the wallet */
        val withdrawalRequestedAmount: String? = null,
        /** USDC a reduce takes off Invested. Orders of older versions lack it. */
        val reducedCollateral: String? = null,
        val result: Result? = null
    ) {
        @JsonClass(generateAdapter = true)
        data class Result(
            val orderId: Long? = null,
            /** Filled less than it asked for, so its trade alone tells what it did */
            val isPartialFill: Boolean = false,
            /** In units of the asset */
            val filledSize: String? = null
        )

        @JsonClass(generateAdapter = true)
        data class Deposit(
            val tokenId: String,
            val symbol: String,
            val amount: String,
            val txHash: String? = null
        )
    }

    val isFinished: Boolean
        get() = state == OPERATION_COMPLETED || state == OPERATION_FAILED ||
            state == OPERATION_CANCELLED

    /** Stopped short of its end; one that only looks stopped while its outcome is pending goes on */
    val isStopped: Boolean
        get() = !isOutcomePending &&
            (state == OPERATION_NEEDS_ATTENTION || state == OPERATION_FAILED)

    val canContinueUnattended: Boolean
        get() = state == OPERATION_RUNNING || state == OPERATION_WAITING

    /**
     * Whether the step its [wake] names is still ahead, so a push that asks the user to finish the operation still
     * applies: it waits for an authorization, or runs before that step is done
     */
    val needsWakeAction: Boolean
        get() {
            val step = wake?.step ?: return false
            return state == OPERATION_NEEDS_AUTHORIZATION ||
                (canContinueUnattended && stepState(step) != OPERATION_STEP_DONE)
        }

    fun stepState(id: String): String? = steps.firstOrNull { it.id == id }?.state

    /**
     * How a Futures order stopped at sending its proceeds to the wallet, once its trade went through, as a close or a
     * reduce does. Null for any other operation.
     */
    val perpsWithdrawalStop: PerpsWithdrawalStop?
        get() {
            val order = order ?: return null
            // Only a close or a reduce sends proceeds; another order that stopped after its trade failed as itself
            if (order.kind != PERPS_QUOTE_CLOSE && order.kind != PERPS_QUOTE_REDUCE) return null
            val isTraded = stepState("trade") == "done"
            if (!(isStopped || state == OPERATION_CANCELLED) || !isTraded) return null
            return if (error?.code == "withdrawal_uncertain") {
                PerpsWithdrawalStop.UNCERTAIN
            } else {
                PerpsWithdrawalStop.FAILED
            }
        }
}

/** How a Futures close or reduce whose trade went through stopped at sending its proceeds to the wallet */
enum class PerpsWithdrawalStop(
    /** What its row tells in place of its status */
    val statusKey: String
) {
    FAILED("PerpsWithdrawalFailedTitle"),

    /** The withdrawal may have gone through, so the wallet's activity tells */
    UNCERTAIN("\$operation_check_activity")
}

/** What `operationsWake` found once the operation a push woke took the step it can */
@JsonClass(generateAdapter = true)
data class MApiOperationWakeResult(
    /** A step of the operation is being taken */
    val isRunning: Boolean,
    /** The SDK holds the authorization the operation's signing step needs */
    val hasAuthorization: Boolean
)
