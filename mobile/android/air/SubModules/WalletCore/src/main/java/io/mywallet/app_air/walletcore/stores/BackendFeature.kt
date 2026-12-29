package io.mywallet.app_air.walletcore.stores

/** Names the backend turns on in `enabledFeatures`; a feature it does not name stays hidden */
enum class BackendFeature(val value: String) {
    LEDGER_CHAINS("ledgerChains"),
    YEAR_RECAP_CAPSULE("yearRecapCapsule")
}
