package io.mywallet.app_air.walletcore.models.blockchain

import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import java.math.BigDecimal

object OptimismConfig : MBlockchainConfig {
    override val pushNotificationNetworks = setOf(MBlockchainNetwork.MAINNET)

    override val isLedgerSupported = true

    override val additionalStablecoinIds = setOf(
        "optimism:0x4F13a96EC5C4Cf34e442b46Bbd98a0791F20edC3", // USDS
        "optimism:0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", // USDC
        "optimism:0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", // USDT
        "optimism:0x01bFF41798a0BcF287b996046Ca68b395DbC1071" // USDT0
    )

    override val gas = MBlockchain.Gas(
        maxSwap = null,
        maxTransfer = BigDecimal.ZERO,
        maxTransferToken = BigDecimal.ZERO
    )

    override val symbolIcon = io.mywallet.app_air.icons.R.drawable.ic_symbol_optimism
    override val symbolIconPadded = io.mywallet.app_air.icons.R.drawable.ic_symbol_optimism
    override val receiveOrnamentImage =
        io.mywallet.app_air.icons.R.drawable.receive_ornament_optimism_light

    override val qrIcon = null
    override val displayColor = "#FF4F4F".hexToColorInt()
    override val qrGradientColors = intArrayOf(
        "#FF9EA8".hexToColorInt(),
        "#2D0A0E".hexToColorInt()
    )

    override val feeCheckAddress = EVM_FEE_CHECK_ADDRESS

    override val isOnchainSwapSupported = true
    override val canSwapByBuyAmount = true
    override val isCexDepositGaslessSupported = true

    override val isCommentSupported = false
    override val isEncryptedCommentSupported = false

    override val burnAddress = null
    override val isOffRampSupported = false
    override val multiWalletSupport = MultiWalletSupport.PATH

    override val chainStandard = "ethereum"
    override val defaultDerivationPath = "m/44'/60'/0'/0/{index}"
    override val walletConnectChainIds = mapOf(
        MBlockchainNetwork.MAINNET to 10,
        MBlockchainNetwork.TESTNET to 11155420
    )

    override fun isValidAddress(address: String): Boolean =
        Regex("""^0x[a-fA-F0-9]{40}$""").matches(address)

    override fun idToTxHash(id: String?): String? = id?.substringBefore(":")

    override fun transactionExplorers() = listOf(MBlockchainExplorer.OPTIMISMSCAN)

    override fun addressExplorers() = listOf(MBlockchainExplorer.OPTIMISMSCAN)

    override fun tokenExplorer() = MBlockchainExplorer.OPTIMISMSCAN

    override fun nftExplorer() = MBlockchainExplorer.OPTIMISMSCAN
}
