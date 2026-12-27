package io.mywallet.app_air.ledger

import io.mywallet.app_air.ledger.LedgerAppOpener.OpeningException.Reason
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Opens an app on a connected device, closing another open app first, and returns once the device answers in it: at
 * once from a device that keeps the connection on switching apps, and after connecting again to one that drops it
 */
internal class LedgerAppOpener(private val device: Device) {
    interface Device {
        val isConnected: Boolean

        /** Sends an APDU, which a device that drops the connection meanwhile may leave unanswered */
        fun exchange(apdu: String, onSuccess: (String) -> Unit, onError: () -> Unit)

        /** Connects again, and calls [onDone] once connected or failed */
        fun reconnect(onDone: () -> Unit)
    }

    class OpeningException(val reason: Reason) : Exception(reason.name) {
        enum class Reason {
            LOCKED,
            REJECTED,
            NOT_INSTALLED,
            DISCONNECTED,
            NOT_OPEN,
            FAILED
        }
    }

    suspend fun open(name: String) {
        // A device that dropped the connection as an earlier attempt switched apps is connected again
        if (!device.isConnected) reconnect()
        val openAppName = openAppName()
        if (openAppName == name) return
        if (openAppName != DASHBOARD_APP_NAME) {
            // An app such as Bitcoin closes only right after the request for its name, made above
            sendAppCommand(CLOSE_APP_APDU)
            waitForApp(DASHBOARD_APP_NAME)
        }
        // The device may ask the user to allow it, and answers once they do
        sendAppCommand(openAppApdu(name))
        waitForApp(name)
    }

    private suspend fun openAppName(deadline: Long? = null): String {
        val response = exchange(GET_APP_AND_VERSION_APDU, deadline)
        checkStatus(response)
        val bytes = response.dropLast(4).chunked(2).map { it.toInt(16).toByte() }
        val nameLength = bytes.getOrNull(1)?.toInt()?.and(0xff)
        if (bytes.firstOrNull() != APP_INFO_FORMAT || nameLength == null ||
            bytes.size < 2 + nameLength
        ) {
            throw OpeningException(OpeningException.Reason.FAILED)
        }
        return String(bytes.subList(2, 2 + nameLength).toByteArray(), Charsets.UTF_8)
    }

    /** Sends a command that opens or closes an app, whose answer is only a status */
    private suspend fun sendAppCommand(apdu: String) {
        val response = try {
            exchange(apdu)
        } catch (e: OpeningException) {
            // A device may drop the connection as it switches apps, before it answers, and the app is checked next
            if (e.reason == OpeningException.Reason.DISCONNECTED) return
            throw e
        }
        checkStatus(response)
    }

    private suspend fun waitForApp(name: String) {
        val deadline = now() + APP_SWITCH_TIMEOUT_MS
        while (now() < deadline) {
            if (!device.isConnected) {
                reconnect()
            } else {
                val appName = try {
                    openAppName(deadline)
                } catch (_: OpeningException) {
                    null
                }
                if (appName == name) return
            }
            delay(CONNECTION_CHECK_INTERVAL_MS)
        }
        throw OpeningException(if (device.isConnected) Reason.NOT_OPEN else Reason.DISCONNECTED)
    }

    private suspend fun reconnect() {
        val connected = CompletableDeferred<Unit>()
        device.reconnect { connected.complete(Unit) }
        // A connection may never end, and the next attempt starts a new one
        withTimeoutOrNull(RECONNECT_TIMEOUT_MS) { connected.await() }
    }

    /**
     * The device's answer to an APDU, which never comes once the device drops the connection: then, or once the
     * deadline passes, the exchange fails at once
     */
    private suspend fun exchange(apdu: String, deadline: Long? = null): String {
        val answer = CompletableDeferred<String?>()
        device.exchange(apdu, onSuccess = {
            answer.complete(it)
        }, onError = { answer.complete(null) })
        while (!answer.isCompleted) {
            if (!device.isConnected) throw OpeningException(OpeningException.Reason.DISCONNECTED)
            if (deadline != null &&
                now() >= deadline
            ) {
                throw OpeningException(OpeningException.Reason.NOT_OPEN)
            }
            withTimeoutOrNull(CONNECTION_CHECK_INTERVAL_MS) { answer.await() }
        }
        // A request that fails at once may have found the connection dropped
        return answer.await()
            ?: throw OpeningException(
                if (device.isConnected) Reason.FAILED else Reason.DISCONNECTED
            )
    }

    /** Throws for an error status, as the Ledger app's statuses mean */
    private fun checkStatus(response: String) {
        val reason = when (response.takeLast(4).lowercase()) {
            "9000" -> return
            "5515" -> OpeningException.Reason.LOCKED
            "6985", "5501" -> OpeningException.Reason.REJECTED
            "6984", "6807" -> OpeningException.Reason.NOT_INSTALLED
            else -> OpeningException.Reason.FAILED
        }
        throw OpeningException(reason)
    }

    private fun now() = System.nanoTime() / 1_000_000

    private companion object {
        /** The app a device runs while none is open */
        const val DASHBOARD_APP_NAME = "BOLOS"
        const val GET_APP_AND_VERSION_APDU = "b001000000"
        const val CLOSE_APP_APDU = "b0a7000000"
        const val APP_INFO_FORMAT: Byte = 1

        /** How often a request that waits for the device checks whether the connection was dropped */
        const val CONNECTION_CHECK_INTERVAL_MS = 100L

        /**
         * How long a device that opened or closed an app takes at most to answer in the new app, including connecting
         * again if it dropped the connection
         */
        const val APP_SWITCH_TIMEOUT_MS = 15_000L
        const val RECONNECT_TIMEOUT_MS = 5_000L

        fun openAppApdu(name: String): String {
            val nameBytes = name.toByteArray(Charsets.UTF_8)
            return "e0d80000" + "%02x".format(nameBytes.size) +
                nameBytes.joinToString("") { "%02x".format(it) }
        }
    }
}
