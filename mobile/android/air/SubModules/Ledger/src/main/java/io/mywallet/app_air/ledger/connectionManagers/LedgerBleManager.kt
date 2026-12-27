package io.mywallet.app_air.ledger.connectionManagers

import android.content.Context
import com.ledger.live.ble.BleManager
import com.ledger.live.ble.BleManagerFactory
import com.ledger.live.ble.model.BleDeviceModel
import io.mywallet.app_air.ledger.LedgerAppOpener
import io.mywallet.app_air.ledger.LedgerDevice
import io.mywallet.app_air.ledger.LedgerManager.ConnectionState
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import java.lang.ref.WeakReference
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch

object LedgerBleManager : ILedgerConnectionManager {
    private var context: WeakReference<Context>? = null
    private val bleManager: BleManager?
        get() {
            return context?.get()?.let {
                BleManagerFactory.newInstance(it)
            }
        }

    fun init(context: Context) {
        this.context = WeakReference(context)
    }

    /** A connection from [startConnection] to [stopConnection], whose callbacks do nothing once another replaces it */
    private class Session(
        val chain: MBlockchain,
        val network: MBlockchainNetwork,
        val onUpdate: (ConnectionState) -> Unit
    ) {
        var devices = emptyList<BleDeviceModel>()
        val triedDevices = mutableListOf<BleDeviceModel>()
        var selectedDevice: BleDeviceModel? = null

        /** Opens the app on the connected device, which a stopped connection cancels */
        var opening: Job? = null
    }

    /** Used on the main thread only, where the BLE library's callbacks are moved first */
    private var session: Session? = null

    private val scope = MainScope()

    fun isPermissionGranted(): Boolean = bleManager?.isPermissionGranted() == true

    override fun startConnection(
        chain: MBlockchain,
        network: MBlockchainNetwork,
        onUpdate: (ConnectionState) -> Unit
    ) {
        if (session != null) stopConnection()
        val session = Session(chain, network, onUpdate)
        this.session = session
        onUpdate(ConnectionState.Connecting)
        val started = bleManager?.startScanning { devices ->
            scope.launch {
                if (this@LedgerBleManager.session !== session) return@launch
                session.devices = devices
                if (session.selectedDevice == null) {
                    val firstDevice = devices.firstOrNull() ?: return@launch
                    selectDevice(session, firstDevice)
                }
            }
        } == true
        if (!started) {
            stopConnection()
            onUpdate(
                ConnectionState.Error(
                    step = ConnectionState.Error.Step.CONNECT,
                    shortMessage = null
                )
            )
            return
        }
    }

    override fun stopConnection() {
        session?.opening?.cancel()
        session = null
        try {
            bleManager?.stopScanning()
            if (bleManager?.isConnected == true) bleManager?.disconnect()
        } catch (_: IllegalStateException) {
            // BT adapter was turned off; ignore and reset local state.
        }
    }

    private fun selectDevice(session: Session, device: BleDeviceModel) {
        session.selectedDevice = device
        connect(session, device.id, onConnected = { connectedDevice ->
            session.onUpdate(ConnectionState.ConnectingToApp(LedgerDevice.Ble(connectedDevice)))
            openApp(session, connectedDevice)
        })
    }

    /**
     * Connects to the device, at first or again, and calls [onConnected] while it's still the session's device. A lost
     * connection, including one connected again, moves on to the next device found or fails, unless the opening goes on.
     */
    private fun connect(
        session: Session,
        deviceId: String,
        onConnected: (BleDeviceModel) -> Unit,
        onFailed: () -> Unit = {}
    ) {
        val manager = bleManager ?: run {
            onFailed()
            connectionLost(session, deviceId)
            return
        }
        manager.connect(deviceId, onConnectSuccess = { device ->
            scope.launch {
                if (!isCurrent(session, deviceId)) {
                    // Nothing else ends a connection that no session owns, and the device can't be found while
                    // connected. A session that has selected a device ends it by connecting.
                    if (this@LedgerBleManager.session?.selectedDevice == null) manager.disconnect()
                    return@launch
                }
                onConnected(device)
            }
        }, onConnectError = {
            scope.launch {
                onFailed()
                connectionLost(session, deviceId)
            }
        })
    }

    private fun isCurrent(session: Session, deviceId: String) =
        this.session === session && session.selectedDevice?.id == deviceId

    private fun connectionLost(session: Session, deviceId: String) {
        if (!isCurrent(session, deviceId)) return
        // A device may drop the connection on switching apps, and the opening connects again
        if (session.opening?.isActive == true) return
        // The screen asks to turn Bluetooth on, which connects again
        if (bleManager?.isEnabled() != true) return
        session.selectedDevice?.let(session.triedDevices::add)
        session.selectedDevice = null
        val nextDevice = session.devices.find { candidate ->
            session.triedDevices.none { it.id == candidate.id }
        }
        if (nextDevice != null) {
            selectDevice(session, nextDevice)
        } else {
            session.onUpdate(
                ConnectionState.Error(
                    step = ConnectionState.Error.Step.CONNECT,
                    shortMessage = null
                )
            )
        }
    }

    /** Opens the app of the chain on the device, which may ask the user to allow it, and then checks that it's open */
    private fun openApp(session: Session, device: BleDeviceModel) {
        val appName = session.chain.ledgerDeviceAppName(session.network)
        session.opening = scope.launch {
            if (appName != null) {
                try {
                    LedgerAppOpener(openerDevice(session, device.id)).open(appName)
                } catch (e: LedgerAppOpener.OpeningException) {
                    // The screen tells that Bluetooth was turned off
                    if (bleManager?.isEnabled() != true) return@launch
                    session.onUpdate(
                        ConnectionState.Error(
                            step = ConnectionState.Error.Step.APP,
                            shortMessage = openingErrorMessage(e.reason, session.chain)
                        )
                    )
                    return@launch
                }
            }
            waitForLedgerApp(session, device)
        }
    }

    private fun openerDevice(session: Session, deviceId: String) = object : LedgerAppOpener.Device {
        override val isConnected: Boolean
            get() = bleManager?.isConnected == true

        override fun exchange(apdu: String, onSuccess: (String) -> Unit, onError: () -> Unit) {
            try {
                bleManager?.send(apdu, onSuccess, onError = { onError() }) ?: onError()
            } catch (_: Exception) {
                // Not connected, or the connection is closing
                onError()
            }
        }

        override fun reconnect(onDone: () -> Unit) {
            // The library can't connect without Bluetooth, which the screen asks to turn on
            if (bleManager?.isEnabled() != true) {
                onDone()
                return
            }
            connect(session, deviceId, onConnected = { onDone() }, onFailed = onDone)
        }
    }

    /** The message of a failed opening, or null for one that the step's own text explains, as a locked device */
    private fun openingErrorMessage(
        reason: LedgerAppOpener.OpeningException.Reason,
        chain: MBlockchain
    ): String? = when (reason) {
        LedgerAppOpener.OpeningException.Reason.REJECTED ->
            LocaleController.getString("Canceled by the user")

        LedgerAppOpener.OpeningException.Reason.NOT_INSTALLED ->
            LocaleController.getString("Install the %chain% App on your Ledger and try again.")
                .replace("%chain%", chain.ledgerAppName)

        LedgerAppOpener.OpeningException.Reason.DISCONNECTED ->
            LocaleController.getString("\$ledger_connection_broken")

        LedgerAppOpener.OpeningException.Reason.LOCKED,
        LedgerAppOpener.OpeningException.Reason.NOT_OPEN,
        LedgerAppOpener.OpeningException.Reason.FAILED -> null
    }

    private fun waitForLedgerApp(session: Session, device: BleDeviceModel) {
        WalletCore.call(
            ApiMethod.Other.WaitForLedgerApp(
                chain = session.chain,
                ApiMethod.Other.WaitForLedgerApp.Options(timeout = 2000)
            ),
            callback = { res, error ->
                if (this.session !== session) return@call
                if (res != true || error != null) {
                    session.onUpdate(
                        ConnectionState.Error(
                            step = ConnectionState.Error.Step.APP,
                            shortMessage = null
                        )
                    )
                    return@call
                }
                session.onUpdate(ConnectionState.Done(LedgerDevice.Ble(device)))
            }
        )
    }

    override fun write(apdu: String, onSuccess: (String) -> Unit, onError: (String) -> Unit) {
        bleManager?.send(apdu, onSuccess, onError)
    }
}
