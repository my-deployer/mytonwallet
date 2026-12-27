package io.mywallet.app_air.ledger

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.ledger.live.ble.BleManagerFactory
import io.mywallet.app_air.ledger.connectionManagers.ILedgerConnectionManager
import io.mywallet.app_air.ledger.connectionManagers.LedgerBleManager
import io.mywallet.app_air.ledger.connectionManagers.LedgerE2eManager
import io.mywallet.app_air.ledger.connectionManagers.LedgerUsbManager
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import org.json.JSONObject

object LedgerManager : WalletCore.EventObserver {
    enum class ConnectionMode {
        BLE,
        USB
    }

    sealed class ConnectionState {
        data object None : ConnectionState()
        data object Connecting : ConnectionState()
        data class ConnectingToApp(val device: LedgerDevice) : ConnectionState()
        data class Done(val device: LedgerDevice) : ConnectionState()
        data class Error(
            val step: Step,
            val shortMessage: CharSequence?,
            val bridgeError: MBridgeError? = null
        ) : ConnectionState() {
            enum class Step {
                CONNECT,
                APP,
                SIGN
            }
        }
    }

    private var connectionState: ConnectionState = ConnectionState.None
    private var onUpdate: ((ConnectionState) -> Unit)? = null
    private var activeManager: ILedgerConnectionManager? = null
    var activeMode: ConnectionMode? = null
        set(value) {
            field = value
            activeManager?.stopConnection()
            activeManager = null
        }

    fun init(applicationContext: Context) {
        LedgerBleManager.init(applicationContext)
        LedgerUsbManager.init(applicationContext)
        WalletCore.unregisterObserver(this)
        WalletCore.registerObserver(this)
    }

    /** Connects to the device, and then waits until the app of the chain, for the network, is open on it */
    fun startConnection(
        mode: ConnectionMode,
        chain: MBlockchain,
        network: MBlockchainNetwork,
        onUpdate: (ConnectionState) -> Unit
    ) {
        this.onUpdate = onUpdate
        this.activeMode = mode
        val manager = when {
            LedgerE2eManager.isEnabled -> LedgerE2eManager
            mode == ConnectionMode.BLE -> LedgerBleManager
            else -> LedgerUsbManager
        }
        activeManager = manager
        manager.startConnection(chain, network, onUpdate = {
            Handler(Looper.getMainLooper()).post {
                connectionState = it
                this.onUpdate?.invoke(it)
            }
        })
    }

    fun stopConnection() {
        activeManager?.stopConnection()
        activeManager = null
        onUpdate = null
        BleManagerFactory.destroy()
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            is WalletEvent.LedgerDeviceModelRequest -> {
                val device = when (val state = connectionState) {
                    is ConnectionState.ConnectingToApp -> state.device
                    is ConnectionState.Done -> state.device
                    else -> null
                }
                walletEvent.onResponse(
                    device?.let {
                        JSONObject().apply {
                            put("id", device.model)
                            put("productName", device.productName)
                        }
                    }
                )
            }

            is WalletEvent.LedgerWriteRequest -> {
                try {
                    activeManager?.write(walletEvent.apdu, onSuccess = {
                        walletEvent.onResponse(it)
                    }, onError = {
                        walletEvent.onResponse("")
                    })
                } catch (e: Exception) {
                    Logger.e(
                        Logger.LogTag.LEDGER,
                        "Ledger write request failed error=${e.javaClass.simpleName}"
                    )
                    walletEvent.onResponse("")
                }
            }

            else -> {}
        }
    }
}
