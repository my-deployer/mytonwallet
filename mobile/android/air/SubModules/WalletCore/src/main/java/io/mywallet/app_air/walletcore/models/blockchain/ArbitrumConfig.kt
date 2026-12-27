package io.mywallet.app_air.walletcore.models.blockchain

import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.pushNotifications.WalletNotificationGroup
import java.math.BigDecimal

object ArbitrumConfig : MBlockchainConfig {

    override val isLedgerSupported = true
    override val pushNotificationNetworks = setOf(MBlockchainNetwork.MAINNET)

    // Futures use the Arbitrum deposit address even when the HyperEVM address differs.
    override val notificationGroups =
        setOf(WalletNotificationGroup.Transactions, WalletNotificationGroup.Futures)

    override val usdcTokenId = mapOf(
        MBlockchainNetwork.MAINNET to "arbitrum:0xaf88d065e77c8cC2239327C5EDb3A432268e5831"
    )

    override val onRampTokenIds = setOf("arbitrum:0xaf88d065e77c8cC2239327C5EDb3A432268e5831")

    override val additionalStablecoinIds = setOf(
        "arbitrum:0x6491c05A82219b8D1479057361ff1654749b876b", // USDS
        "arbitrum:0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9" // USDT0
    )

    override val gas = MBlockchain.Gas(
        maxSwap = null,
        maxTransfer = BigDecimal.ZERO,
        maxTransferToken = BigDecimal.ZERO
    )

    override val symbolIcon = io.mywallet.app_air.icons.R.drawable.ic_symbol_arbitrum
    override val symbolIconPadded = io.mywallet.app_air.icons.R.drawable.ic_symbol_arbitrum
    override val receiveOrnamentImage =
        io.mywallet.app_air.icons.R.drawable.receive_ornament_arbitrum_light

    override val qrIcon = null
    override val displayColor = "#28A0F0".hexToColorInt()
    override val qrGradientColors = intArrayOf(
        "#436378".hexToColorInt(),
        "#0F567D".hexToColorInt()
    )

    override val feeCheckAddress = EVM_FEE_CHECK_ADDRESS

    override val isOnchainSwapSupported = true
    override val canSwapByBuyAmount = true
    override val isCexDepositGaslessSupported = true

    override val isCommentSupported = false
    override val isEncryptedCommentSupported = false

    override val burnAddress = null
    override val multiWalletSupport = MultiWalletSupport.PATH

    override val chainStandard = "ethereum"
    override val defaultDerivationPath = "m/44'/60'/0'/0/{index}"
    override val walletConnectChainIds = mapOf(
        MBlockchainNetwork.MAINNET to 42161,
        MBlockchainNetwork.TESTNET to 421614
    )

    override fun isValidAddress(address: String): Boolean =
        Regex("""^0x[a-fA-F0-9]{40}$""").matches(address)

    override fun idToTxHash(id: String?): String? = id?.substringBefore(":")

    override fun transactionExplorers() = listOf(MBlockchainExplorer.ARBISCAN)

    override fun addressExplorers() = listOf(MBlockchainExplorer.ARBISCAN)

    override fun tokenExplorer() = MBlockchainExplorer.ARBISCAN

    override fun nftExplorer() = MBlockchainExplorer.ARBISCAN
}
