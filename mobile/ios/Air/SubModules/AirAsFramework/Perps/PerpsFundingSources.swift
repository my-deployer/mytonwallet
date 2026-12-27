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

    /// The source worth the most. The Futures balance wins a tie, since it crosses no bridge.
    var largest: Source {
        let largestUsdc: Source = usdc.balance > 0 && usdc.balance >= usdc.wallet
            ? (PerpsSDKAdapter.hyperliquidUsdc.tokenId, usdc.balance) : (PerpsSDKAdapter.usdc.tokenId, usdc.wallet)
        guard let token = tokens.max(by: { $0.value < $1.value }), token.value > largestUsdc.value else { return largestUsdc }
        return token
    }

    /// The source that takes over from `tokenId` by itself once the amount has changed, or `nil` while that one stays, as it
    /// does as long as it is USDC and covers `required`, the dollars the edit adds. USDC that has come in since `picked`
    /// takes over once it covers them. A source that holds too little gives way to the one worth the most if that covers them.
    func sourceForIncrease(from tokenId: String, required: Double, picked: Usdc) -> String? {
        let balanceId = PerpsSDKAdapter.hyperliquidUsdc.tokenId
        let walletId = PerpsSDKAdapter.usdc.tokenId
        let isUsdc = tokenId == balanceId || tokenId == walletId
        let value = tokenId == balanceId ? usdc.balance
            : tokenId == walletId ? usdc.wallet : tokens.first { $0.tokenId == tokenId }?.value ?? 0
        let isCovered = value >= required
        if isUsdc && isCovered { return nil }

        let requiredWithFees = required * Self.feeFactor + Self.feeDollars
        if usdc.balance > picked.balance && usdc.balance >= requiredWithFees { return balanceId }
        if usdc.wallet > picked.wallet && usdc.wallet >= requiredWithFees { return walletId }
        let largest = largest
        return !isCovered && largest.value >= requiredWithFees ? largest.tokenId : nil
    }
}
