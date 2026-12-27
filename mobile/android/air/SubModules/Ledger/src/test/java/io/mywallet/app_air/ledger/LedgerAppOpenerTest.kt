package io.mywallet.app_air.ledger

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * A device that keeps the connection on switching apps answers in the new app at once, and one that drops it leaves
 * the request in flight unanswered: the opening must end in both cases instead of waiting forever
 */
class LedgerAppOpenerTest {
    @Test(timeout = 60_000)
    fun appOpensOnADeviceThatKeepsTheConnection() = runBlocking {
        val device = FakeDevice(keepsConnection = true)

        LedgerAppOpener(device).open("TON")

        assertEquals("TON", device.openApp)
        assertEquals(0, device.reconnects)
    }

    @Test(timeout = 60_000)
    fun appOpensOnADeviceThatDropsTheConnection() = runBlocking {
        val device = FakeDevice(keepsConnection = false)

        LedgerAppOpener(device).open("TON")

        assertEquals("TON", device.openApp)
        // Once after closing the Bitcoin app and once after opening the TON App
        assertEquals(2, device.reconnects)
    }

    /** A connected device with the Bitcoin app open, which also has the TON App */
    private class FakeDevice(private val keepsConnection: Boolean) : LedgerAppOpener.Device {
        /** Null while the dashboard is open */
        var openApp: String? = "Bitcoin"
            private set
        var reconnects = 0
            private set
        override var isConnected = true
            private set
        private var dropsConnection = false

        override fun exchange(apdu: String, onSuccess: (String) -> Unit, onError: () -> Unit) {
            if (dropsConnection) {
                dropsConnection = false
                isConnected = false
                return
            }
            when {
                apdu == "b001000000" -> onSuccess(appInfo(openApp ?: "BOLOS"))

                apdu == "b0a7000000" -> {
                    openApp = null
                    dropsConnection = !keepsConnection
                    onSuccess("9000")
                }

                // The TON App, its name 3 bytes long
                apdu == "e0d80000" + "03" + "544f4e" -> {
                    openApp = "TON"
                    dropsConnection = !keepsConnection
                    onSuccess("9000")
                }

                else -> onSuccess("6d00")
            }
        }

        override fun reconnect(onDone: () -> Unit) {
            reconnects += 1
            isConnected = true
            onDone()
        }

        private fun appInfo(name: String): String {
            val version = "2.7.0"
            return "01" + hexWithLength(name) + hexWithLength(version) + "9000"
        }

        private fun hexWithLength(value: String) =
            "%02x".format(value.length) + value.toByteArray().joinToString("") { "%02x".format(it) }
    }
}
