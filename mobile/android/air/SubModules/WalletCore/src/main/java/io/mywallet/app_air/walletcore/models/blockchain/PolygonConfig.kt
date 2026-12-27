package io.mywallet.app_air.walletcore.models.blockchain

import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import java.math.BigDecimal

object PolygonConfig : MBlockchainConfig {
    override val pushNotificationNetworks = setOf(MBlockchainNetwork.MAINNET)

    override val isLedgerSupported = true

    override val additionalStablecoinIds = setOf(
        "polygon:0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", // USDC
        "polygon:0xc2132D05D31c914a87C6611C10748AEb04B58e8F" // USDT
    )

    override val gas = MBlockchain.Gas(
        maxSwap = null,
        maxTransfer = BigDecimal.ZERO,
        maxTransferToken = BigDecimal.ZERO
    )

    override val symbolIcon = io.mywallet.app_air.icons.R.drawable.ic_symbol_polygon
    override val symbolIconPadded = io.mywallet.app_air.icons.R.drawable.ic_symbol_polygon
    override val receiveOrnamentImage =
        io.mywallet.app_air.icons.R.drawable.receive_ornament_polygon_light

    override val qrIcon = null
    override val displayColor = "#8247E5".hexToColorInt()
    override val qrGradientColors = intArrayOf(
        "#76479B".hexToColorInt(),
        "#5D2998".hexToColorInt()
    )

    override val feeCheckAddress = EVM_FEE_CHECK_ADDRESS

    override val isOnchainSwapSupported = false
    override val canSwapByBuyAmount = false
    override val isCexDepositGaslessSupported = true

    override val isCommentSupported = false
    override val isEncryptedCommentSupported = false

    override val burnAddress = null
    override val multiWalletSupport = MultiWalletSupport.PATH

    override val chainStandard = "ethereum"
    override val defaultDerivationPath = "m/44'/60'/0'/0/{index}"
    override val walletConnectChainIds = mapOf(
        MBlockchainNetwork.MAINNET to 137,
        MBlockchainNetwork.TESTNET to 80002
    )

    override fun isValidAddress(address: String): Boolean =
        Regex("""^0x[a-fA-F0-9]{40}$""").matches(address)

    override fun idToTxHash(id: String?): String? = id?.substringBefore(":")

    override fun transactionExplorers() = listOf(MBlockchainExplorer.POLYGONSCAN)

    override fun addressExplorers() = listOf(MBlockchainExplorer.POLYGONSCAN)

    override fun tokenExplorer() = MBlockchainExplorer.POLYGONSCAN

    override fun nftExplorer() = MBlockchainExplorer.POLYGONSCAN
}
