package io.mywallet.app_air.walletcore.models.blockchain

import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.AVALANCHE_USDT_MAINNET_TOKEN_ID
import java.math.BigDecimal

object AvalancheConfig : MBlockchainConfig {
    override val pushNotificationNetworks = setOf(MBlockchainNetwork.MAINNET)

    override val isLedgerSupported = true

    override val usdtTokenId = mapOf(
        MBlockchainNetwork.MAINNET to AVALANCHE_USDT_MAINNET_TOKEN_ID,
        MBlockchainNetwork.TESTNET to AVALANCHE_USDT_MAINNET_TOKEN_ID
    )

    override val additionalStablecoinIds = setOf(
        "avalanche:0x86Ff09db814ac346a7C6FE2Cd648F27706D1D470", // USDS
        "avalanche:0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E" // USDC
    )

    override val gas = MBlockchain.Gas(
        maxSwap = null,
        maxTransfer = BigDecimal.ZERO,
        maxTransferToken = BigDecimal.ZERO
    )

    override val symbolIcon = io.mywallet.app_air.icons.R.drawable.ic_symbol_avalanche
    override val symbolIconPadded = io.mywallet.app_air.icons.R.drawable.ic_symbol_avalanche
    override val receiveOrnamentImage =
        io.mywallet.app_air.icons.R.drawable.receive_ornament_avalanche_light

    override val qrIcon = null
    override val displayColor = "#A32F22".hexToColorInt()
    override val qrGradientColors = intArrayOf(
        "#A32F22".hexToColorInt(),
        "#9A184A".hexToColorInt()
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
        MBlockchainNetwork.MAINNET to 43114,
        MBlockchainNetwork.TESTNET to 43113
    )

    override fun isValidAddress(address: String): Boolean =
        Regex("""^0x[a-fA-F0-9]{40}$""").matches(address)

    override fun idToTxHash(id: String?): String? = id?.substringBefore(":")

    override fun transactionExplorers() = listOf(MBlockchainExplorer.SNOWTRACE)

    override fun addressExplorers() = listOf(MBlockchainExplorer.SNOWTRACE)

    override fun tokenExplorer() = MBlockchainExplorer.SNOWTRACE

    override fun nftExplorer() = MBlockchainExplorer.SNOWTRACE
}
