package io.mywallet.app_air.ledger.connectionManagers

import io.mywallet.app_air.ledger.LedgerManager
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain

interface ILedgerConnectionManager {
    /** Connects to the device, and then to the app of the chain on it, which may differ by network */
    fun startConnection(
        chain: MBlockchain,
        network: MBlockchainNetwork,
        onUpdate: (LedgerManager.ConnectionState) -> Unit
    )

    fun stopConnection()

    fun write(apdu: String, onSuccess: (String) -> Unit, onError: (String) -> Unit)
}
