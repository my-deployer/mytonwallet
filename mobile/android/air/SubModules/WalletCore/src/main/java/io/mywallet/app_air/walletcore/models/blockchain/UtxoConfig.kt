package io.mywallet.app_air.walletcore.models.blockchain

import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork

private class UtxoConfig(
    override val symbolIcon: Int,
    override val symbolIconPadded: Int,
    override val receiveOrnamentImage: Int,
    displayColor: String,
    override val feeCheckAddress: String,
    override val defaultDerivationPath: String,
    private val addressRegex: Regex,
    private val explorer: MBlockchainExplorer,
    /** The name of the chain's Ledger app, which has "Test" added for testnet */
    ledgerAppName: String? = null
) : MBlockchainConfig {

    override val isLedgerSupported = ledgerAppName != null
    override val ledgerAppNames = ledgerAppName?.let {
        mapOf(MBlockchainNetwork.MAINNET to it, MBlockchainNetwork.TESTNET to "$it Test")
    } ?: emptyMap()

    override val gas = null
    override val qrIcon = null
    override val qrGradientColors = null
    override val displayColor = displayColor.hexToColorInt()

    override val isCommentSupported = false
    override val isEncryptedCommentSupported = false

    override val burnAddress = null
    override val multiWalletSupport = MultiWalletSupport.PATH

    override fun isValidAddress(address: String) = addressRegex.matches(address)

    override fun idToTxHash(id: String?) = id?.substringBefore(":")

    override fun transactionExplorers() = listOf(explorer)

    override fun addressExplorers() = listOf(explorer)

    override fun tokenExplorer() = explorer

    override fun nftExplorer() = null
}

object BitcoinConfig : MBlockchainConfig by UtxoConfig(
    symbolIcon = io.mywallet.app_air.icons.R.drawable.ic_symbol_bitcoin,
    symbolIconPadded = io.mywallet.app_air.icons.R.drawable.ic_symbol_bitcoin_15,
    receiveOrnamentImage =
        io.mywallet.app_air.icons.R.drawable.receive_ornament_bitcoin_light,
    displayColor = "#F7931A",
    feeCheckAddress = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq",
    defaultDerivationPath = "m/86'/0'/0'/0/{index}",
    addressRegex =
        Regex("""^(?:bc1|tb1)[a-z0-9]{25,62}$|^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$"""),
    explorer = MBlockchainExplorer.MEMPOOL,
    ledgerAppName = "Bitcoin"
) {
    override val pushNotificationNetworks = setOf(MBlockchainNetwork.MAINNET)
}

object LitecoinConfig : MBlockchainConfig by UtxoConfig(
    symbolIcon = io.mywallet.app_air.icons.R.drawable.ic_symbol_litecoin,
    symbolIconPadded = io.mywallet.app_air.icons.R.drawable.ic_symbol_litecoin_15,
    receiveOrnamentImage =
        io.mywallet.app_air.icons.R.drawable.receive_ornament_litecoin_light,
    displayColor = "#345D9D",
    feeCheckAddress = "ltc1qw508d6qejxtdg4y5r3zarvary0c5xw7kgmn4n9",
    defaultDerivationPath = "m/84'/2'/0'/0/{index}",
    addressRegex =
        Regex("""^(?:ltc1|tltc1)[a-z0-9]{25,62}$|^[LM2lm][a-km-zA-HJ-NP-Z1-9]{26,33}$"""),
    explorer = MBlockchainExplorer.BLOCKCHAIR_LITECOIN,
    ledgerAppName = "Litecoin"
)

private val BITCOIN_CASH_ADDRESS_PREFIXES = mapOf(
    MBlockchainNetwork.MAINNET to "bitcoincash",
    MBlockchainNetwork.TESTNET to "bchtest"
)
private val CASH_PREFIX_PATTERN = BITCOIN_CASH_ADDRESS_PREFIXES.values.joinToString("|")

object BitcoinCashConfig : MBlockchainConfig by UtxoConfig(
    symbolIcon = io.mywallet.app_air.icons.R.drawable.ic_symbol_bitcoincash,
    symbolIconPadded = io.mywallet.app_air.icons.R.drawable.ic_symbol_bitcoincash_15,
    receiveOrnamentImage =
        io.mywallet.app_air.icons.R.drawable.receive_ornament_bitcoincash_light,
    displayColor = "#0AC18E",
    feeCheckAddress = "qrny4xkwvwvsxertkd2nue70wmc5s98kru7m2q7vk6",
    defaultDerivationPath = "m/44'/145'/0'/0/{index}",
    addressRegex = Regex(
        """^(?:(?:$CASH_PREFIX_PATTERN):)?[qp][a-z0-9]{41}$|^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$""",
        RegexOption.IGNORE_CASE
    ),
    explorer = MBlockchainExplorer.BLOCKCHAIR_BITCOINCASH,
    ledgerAppName = "Bitcoin Cash"
) {
    override fun normalizeAddress(address: String): String {
        val trimmed = address.trim()
        val separator = trimmed.indexOf(':')
        if (separator <= 0) return trimmed

        val prefix = trimmed.substring(0, separator).lowercase()
        if (prefix !in BITCOIN_CASH_ADDRESS_PREFIXES.values) return trimmed

        return trimmed.substring(separator + 1)
    }

    override fun isAddressOfNetwork(address: String, network: MBlockchainNetwork): Boolean {
        val prefix = address.substringBefore(':', missingDelimiterValue = "")
        return prefix.isEmpty() ||
            prefix.equals(BITCOIN_CASH_ADDRESS_PREFIXES[network], ignoreCase = true)
    }

    /** The case counts only in the legacy format, which the chain shares with Bitcoin */
    override fun addressKey(address: String): String {
        val normalized = normalizeAddress(address)
        return if (BitcoinConfig.isValidAddress(normalized)) normalized else normalized.lowercase()
    }
}

object DogecoinConfig : MBlockchainConfig by UtxoConfig(
    symbolIcon = io.mywallet.app_air.icons.R.drawable.ic_symbol_dogecoin,
    symbolIconPadded = io.mywallet.app_air.icons.R.drawable.ic_symbol_dogecoin_15,
    receiveOrnamentImage =
        io.mywallet.app_air.icons.R.drawable.receive_ornament_dogecoin_light,
    displayColor = "#C2A633",
    feeCheckAddress = "D596YFweJQuHY1BbjazZYmAbt8jJPbKehC",
    defaultDerivationPath = "m/44'/3'/0'/0/{index}",
    addressRegex = Regex("""^D[5-9A-HJ-NP-U][1-9A-HJ-NP-Za-km-z]{32}$"""),
    explorer = MBlockchainExplorer.BLOCKCHAIR_DOGECOIN,
    ledgerAppName = "Dogecoin"
)

object ZcashConfig : MBlockchainConfig by UtxoConfig(
    symbolIcon = io.mywallet.app_air.icons.R.drawable.ic_symbol_zcash,
    symbolIconPadded = io.mywallet.app_air.icons.R.drawable.ic_symbol_zcash_15,
    receiveOrnamentImage =
        io.mywallet.app_air.icons.R.drawable.receive_ornament_zcash_light,
    displayColor = "#D89E0D",
    feeCheckAddress = "t1HxutHFt2Sejz7fs92wFVAbsFM7NDjsBG6",
    defaultDerivationPath = "m/44'/133'/0'/0/{index}",
    addressRegex = Regex(
        """^t[13][a-km-zA-HJ-NP-Z1-9]{33}$|^tm[a-km-zA-HJ-NP-Z1-9]{33}$|^t2[a-km-zA-HJ-NP-Z1-9]{33}$"""
    ),
    explorer = MBlockchainExplorer.BLOCKCHAIR_ZCASH
) {
    override val isOnRampSupported = false
    override val isOffRampSupported = false
}
