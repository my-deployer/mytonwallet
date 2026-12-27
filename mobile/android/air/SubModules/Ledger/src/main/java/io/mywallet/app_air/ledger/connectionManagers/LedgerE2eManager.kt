package io.mywallet.app_air.ledger.connectionManagers

import android.os.Handler
import android.os.Looper
import com.ledger.live.ble.model.BleDevice
import com.ledger.live.ble.model.BleDeviceModel
import io.mywallet.app_air.ledger.LedgerDevice
import io.mywallet.app_air.ledger.LedgerManager.ConnectionState
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import org.json.JSONObject

/**
 * The fake Ledger of the E2E cases (`tests/fakeLedger`), in debug builds only, in place of Bluetooth and USB once the
 * `e2e-fake-ledger` link turns it on. It runs on the test machine, which the emulator reaches at its own loopback
 * through `adb reverse`; the debug build allows cleartext only there.
 */
object LedgerE2eManager : ILedgerConnectionManager {
    private const val BASE_URL = "http://127.0.0.1:8803"
    private const val DEVICE_POLL_INTERVAL_MS = 500L
    private const val CONNECT_TIMEOUT_MS = 5_000

    /** The device holds a request until the case answers it on the device */
    private const val READ_TIMEOUT_MS = 10 * 60_000

    private val device = LedgerDevice.Ble(
        BleDeviceModel(id = "e2e-fake-ledger", name = "Fake Ledger", device = BleDevice.NANOX)
    )
    private val executor = Executors.newCachedThreadPool()

    /** A device answers one APDU at a time */
    private val apduExecutor = Executors.newSingleThreadExecutor()
    private val openApduRequests: MutableSet<HttpURLConnection> = ConcurrentHashMap.newKeySet()
    private val mainHandler = Handler(Looper.getMainLooper())

    var isEnabled = false
        private set

    /** The connection attempt in progress: a stopped one leaves its pending callbacks unanswered */
    @Volatile
    private var connection: Any? = null

    fun enable() {
        isEnabled = DEBUG_MODE
    }

    override fun startConnection(
        chain: MBlockchain,
        network: MBlockchainNetwork,
        onUpdate: (ConnectionState) -> Unit
    ) {
        val connection = Any()
        this.connection = connection
        onUpdate(ConnectionState.Connecting)

        // As a scan finds the device only once it is on, the connection waits until the fake device is connected
        executor.execute {
            while (this.connection === connection && !isDeviceConnected()) {
                Thread.sleep(DEVICE_POLL_INTERVAL_MS)
            }
            mainHandler.post {
                if (this.connection !== connection) return@post
                onUpdate(ConnectionState.ConnectingToApp(device))
                waitForLedgerApp(connection, chain, onUpdate)
            }
        }
    }

    override fun stopConnection() {
        connection = null
        // As with a real device that disconnects, the APDUs in flight fail instead of waiting for the device
        openApduRequests.forEach { it.disconnect() }
    }

    override fun write(apdu: String, onSuccess: (String) -> Unit, onError: (String) -> Unit) {
        apduExecutor.execute {
            val body = JSONObject().put("data", apdu).toString()
            val response = try {
                request("POST", "/apdu", body, openApduRequests)
                    ?.optString("data")
                    ?.takeIf { it.isNotEmpty() }
            } catch (_: Exception) {
                null
            }
            mainHandler.post {
                if (response != null) {
                    onSuccess(response)
                } else {
                    onError("The fake Ledger is disconnected")
                }
            }
        }
    }

    private fun waitForLedgerApp(
        connection: Any,
        chain: MBlockchain,
        onUpdate: (ConnectionState) -> Unit
    ) {
        WalletCore.call(
            ApiMethod.Other.WaitForLedgerApp(
                chain = chain,
                ApiMethod.Other.WaitForLedgerApp.Options(timeout = 2000)
            ),
            callback = { res, error ->
                if (this.connection !== connection) return@call
                onUpdate(
                    if (res == true && error == null) {
                        ConnectionState.Done(device)
                    } else {
                        ConnectionState.Error(
                            step = ConnectionState.Error.Step.APP,
                            shortMessage = null
                        )
                    }
                )
            }
        )
    }

    private fun isDeviceConnected() = try {
        request("GET", "/device", null)?.optBoolean("isConnected") == true
    } catch (_: Exception) {
        false
    }

    /** Returns the JSON of a successful answer, or `null` for an error status; `openRequests` holds it while it runs */
    private fun request(
        method: String,
        path: String,
        body: String?,
        openRequests: MutableSet<HttpURLConnection>? = null
    ): JSONObject? {
        val connection = URL(BASE_URL + path).openConnection() as HttpURLConnection
        openRequests?.add(connection)
        try {
            connection.requestMethod = method
            connection.connectTimeout = CONNECT_TIMEOUT_MS
            connection.readTimeout = READ_TIMEOUT_MS
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body.toByteArray()) }
            }
            if (connection.responseCode != HttpURLConnection.HTTP_OK) return null
            return JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
        } finally {
            openRequests?.remove(connection)
            connection.disconnect()
        }
    }
}
