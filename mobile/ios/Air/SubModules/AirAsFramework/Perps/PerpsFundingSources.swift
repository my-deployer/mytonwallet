import UIToken

/// What can pay for an order, in dollars, each source by the ID of its token
@MainActor struct PerpsFundingSources {
    typealias Source = (tokenId: String, value: Double)

    /// The USDC that pays with no exchange
    struct Usdc {
        /// On the Futures balance
        var balance = 0.0
        /// In the wallet on Arbitrum
        var wallet = 0.0
    }

    // Room for the fees of the order, the bridge and the network, over the dollars an edit adds
    private static let feeFactor = 1.05
    private static let feeDollars = 1.0

    var usdc = Usdc()
    /// The wallet's other tokens
    var tokens: [Source] = []
    /// The wallet's tokens that have to be swapped first
    var routeTokens: [Source] = []

    // A smaller Futures balance pays for no order, so it does not go before a token that has to be swapped first
    private static let minimumBalance = 0.25

    /// The source worth the most. The Futures balance wins a tie, since it crosses no bridge. A token that has to be swapped
    /// first pays where the others hold nothing, or less than `required`, the dollars an edit adds.
    func largest(required: Double = 0) -> Source {
        let largestUsdc: Source = usdc.balance > 0 && usdc.balance >= usdc.wallet
            ? (PerpsSDKAdapter.hyperliquidUsdc.tokenId, usdc.balance) : (PerpsSDKAdapter.usdc.tokenId, usdc.wallet)
        let direct = tokens.max { $0.value < $1.value }.flatMap { $0.value > largestUsdc.value ? $0 : nil } ?? largestUsdc
        guard let route = routeTokens.max(by: { $0.value < $1.value }), route.value > 0 else { return direct }
        let isDirectEmpty = usdc.balance <= Self.minimumBalance && usdc.wallet <= 0 && tokens.allSatisfy { $0.value <= 0 }
        return isDirectEmpty || (direct.value < required && direct.value < route.value) ? route : direct
    }

    /// The source that takes over from `tokenId` by itself once the amount has changed, or `nil` while that one stays, as it
    /// does as long as it is USDC and covers `required`, the dollars the edit adds. USDC that has come in since `picked`
    /// takes over once it covers them. A source that holds too little gives way to the one worth the most if that covers
    /// them. A token that has to be swapped first pays only while the others don't cover the change.
    func sourceForIncrease(from tokenId: String, required: Double, picked: Usdc) -> String? {
        let balanceId = PerpsSDKAdapter.hyperliquidUsdc.tokenId
        let walletId = PerpsSDKAdapter.usdc.tokenId
        let isUsdc = tokenId == balanceId || tokenId == walletId
        let isRoute = { (id: String) in routeTokens.contains { $0.tokenId == id } }
        let value = tokenId == balanceId ? usdc.balance
            : tokenId == walletId ? usdc.wallet : (tokens + routeTokens).first { $0.tokenId == tokenId }?.value ?? 0
        let isCovered = value >= required
        if isUsdc && isCovered { return nil }

        let requiredWithFees = required * Self.feeFactor + Self.feeDollars
        if usdc.balance > picked.balance && usdc.balance >= requiredWithFees { return balanceId }
        if usdc.wallet > picked.wallet && usdc.wallet >= requiredWithFees { return walletId }
        let largest = self.largest(required: required)
        if isRoute(largest.tokenId) != isRoute(tokenId), isRoute(largest.tokenId) || !isCovered || largest.value >= requiredWithFees {
            return largest.tokenId
        }
        return !isCovered && largest.value >= requiredWithFees ? largest.tokenId : nil
    }
}
