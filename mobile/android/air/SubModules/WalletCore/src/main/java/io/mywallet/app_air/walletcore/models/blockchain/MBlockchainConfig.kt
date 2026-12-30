package io.mywallet.app_air.walletcore.models.blockchain

import io.mywallet.app_air.walletcontext.helpers.DNSHelpers
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.MYCOIN_TESTNET_TOKEN_ID
import io.mywallet.app_air.walletcore.MYCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.pushNotifications.WalletNotificationGroup

private val STABLECOIN_TOKEN_IDS_BY_NETWORK = MBlockchainNetwork.entries.associateWith { network ->
    MBlockchain.entries.flatMap { chain ->
        listOfNotNull(
            chain.config?.usdtTokenId?.get(network),
            chain.config?.usdcTokenId?.get(network)
        )
    }.filter { it.isNotEmpty() }.toSet()
}

private val STABLECOIN_TOKEN_IDS = STABLECOIN_TOKEN_IDS_BY_NETWORK.values.flatten().toSet()

fun getStablecoinTokenIds(network: MBlockchainNetwork? = null): Set<String> =
    network?.let { STABLECOIN_TOKEN_IDS_BY_NETWORK.getValue(it) } ?: STABLECOIN_TOKEN_IDS

private val OFFICIAL_TOKEN_IDS_BY_NETWORK = MBlockchainNetwork.entries.associateWith { network ->
    val chains = MBlockchain.entries.filter { it.isSupported }
    val mycoinId = if (network.isTestnet) MYCOIN_TESTNET_TOKEN_ID else MYCOIN_TOKEN_ID

    getStablecoinTokenIds(network) + chains.map { it.nativeTokenId } +
        chains.flatMap { it.config?.additionalStablecoinIds.orEmpty() } + mycoinId
}

/** The tokens whose tickers no other token can take: the native coins, the configured stablecoins and MY */
fun getOfficialTokenIds(network: MBlockchainNetwork): Set<String> =
    OFFICIAL_TOKEN_IDS_BY_NETWORK.getValue(network)

interface MBlockchainConfig {
    val gas: MBlockchain.Gas?
    val nativeIcon: Int?
        get() = null
    val symbolIcon: Int?
    val symbolIconPadded: Int?
    val receiveOrnamentImage: Int?
    val qrIcon: Int?
    val qrGradientColors: IntArray?

    val displayColor: Int
    val feeCheckAddress: String?
    val isCommentSupported: Boolean
    val isEncryptedCommentSupported: Boolean
    val burnAddress: String?
    val isOnRampSupported: Boolean get() = true
    val isOffRampSupported: Boolean get() = true

    /** Tokens other than the native one that the on-ramp sells for an exact amount, such as USDC for Futures */
    val onRampTokenIds: Set<String> get() = emptySet()

    val isOnchainSwapSupported: Boolean get() = false
    val canSwapByBuyAmount: Boolean get() = false

    /** Whether the SDK loads a token by its contract address, with `importToken` */
    val canImportTokens: Boolean get() = false
    val isCexDepositGaslessSupported: Boolean get() = false
    val canTransferFullNativeBalance: Boolean get() = false
    val pushNotificationNetworks: Set<MBlockchainNetwork> get() = emptySet()
    val notificationGroups: Set<WalletNotificationGroup> get() = setOf(
        WalletNotificationGroup.Transactions
    )

    /** Whether a Ledger account can hold a wallet of the chain, through the chain's Ledger app */
    val isLedgerSupported: Boolean get() = false

    /** Whether the chain's Ledger app signs a dApp's message in the form the dApp checks */
    val isLedgerMessageSigningSupported: Boolean get() = isLedgerSupported

    /**
     * The names of the chain's Ledger app on the device by network, which the app opens. Set on a chain that is its own
     * standard: a chain of a standard, such as Base, has the app of its standard.
     */
    val ledgerAppNames: Map<MBlockchainNetwork, String> get() = emptyMap()

    /**
     * Whether a transfer can cost dollars in fees, as a TRC-20 transfer that burns TRX for energy does. Paying defaults
     * to a token in another chain when one can.
     */
    val hasHighTransferFees: Boolean get() = false
    val multiWalletSupport: MultiWalletSupport?

    val usdtTokenId: Map<MBlockchainNetwork, String> get() = emptyMap()
    val usdcTokenId: Map<MBlockchainNetwork, String> get() = emptyMap()

    /** The other official stablecoins, those that `src/util/chain.ts` lists for trading and for Futures deposits */
    val additionalStablecoinIds: Set<String> get() = emptySet()
    val chainStandard: String? get() = null
    val defaultDerivationPath: String? get() = null
    val walletConnectChainIds: Map<MBlockchainNetwork, Int> get() = emptyMap()

    fun isValidAddress(address: String): Boolean
    fun normalizeAddress(address: String): String = address

    /** Whether a valid [address] leads somewhere in [network], and not only in the other one */
    fun isAddressOfNetwork(address: String, network: MBlockchainNetwork): Boolean = true

    /** One text for every spelling of [address], such as an EVM address in another case, to compare addresses by */
    fun addressKey(address: String): String = normalizeAddress(address)

    /** The chains of the Ethereum standard share the domains of Ethereum Name Service */
    fun isValidDNS(address: String): Boolean =
        chainStandard == "ethereum" && DNSHelpers.isEnsDomain(address)

    fun idToTxHash(id: String?): String? = null

    fun transactionExplorers(): List<MBlockchainExplorer>
    fun addressExplorers(): List<MBlockchainExplorer>
    fun tokenExplorer(): MBlockchainExplorer?
    fun nftExplorer(): MBlockchainExplorer?
}
