import Foundation
import WalletCoreTypes

/// What an account did over a calendar year in UTC, as the backend counted it ahead of the request. All that a recap shows comes in the
/// backend's one answer.
public struct ApiYearRecap: Codable, Equatable, Sendable {
    public struct PeakBalance: Codable, Equatable, Sendable {
        /// The start of the day in UTC, in milliseconds
        public let timestamp: Double
        public let value: Double

        public init(timestamp: Double, value: Double) {
            self.timestamp = timestamp
            self.value = value
        }
    }

    /// The shares of the wallets, from 0 to 1, that this one is among by its results. Each is counted among the wallets that have the
    /// result at all.
    public struct TopShares: Codable, Equatable, Sendable {
        public let swapVolume: Double?
        public let swapCount: Double?
        public let boughtStarCount: Double?
        public let giftCount: Double?
        public let stakingProfit: Double?

        public init(swapVolume: Double? = nil, swapCount: Double? = nil, boughtStarCount: Double? = nil, giftCount: Double? = nil,
                    stakingProfit: Double? = nil) {
            self.swapVolume = swapVolume
            self.swapCount = swapCount
            self.boughtStarCount = boughtStarCount
            self.giftCount = giftCount
            self.stakingProfit = stakingProfit
        }
    }

    public let year: Int
    public let swapCount: Int
    /// The most frequent first
    public let topSwapTokenIds: [String]
    public let sentCount: Int
    public let receivedCount: Int
    /// The chain with the most swaps, transfers and Telegram Stars purchases. Absent without any.
    public let favoriteChain: ApiChain?
    /// The Telegram Stars paid for on Fragment
    public let boughtStarCount: Int
    /// The Telegram gifts that came to the wallet as NFTs
    public let giftCount: Int
    /// What TON staking has earned, in Toncoin
    public let stakingProfit: MDouble?
    /// The highest daily net worth of the account in the year. The backend does not count the balance of a year, so it is absent, and so
    /// is the page of the portfolio's peak.
    public let peakBalance: PeakBalance?
    /// Pairs of a Unix time in seconds and the day's net worth, which `peakBalance` is taken from. Empty without it.
    public let balanceHistory: ApiPortfolioHistoryList
    /// A part of the history is not counted, as it is longer than the backend reads, so the counts are lower bounds
    public let isPartial: Bool?
    /// Absent for the results that do not reach the top tenth of the wallets
    public let topShares: TopShares?

    public init(year: Int, swapCount: Int, topSwapTokenIds: [String], sentCount: Int, receivedCount: Int,
                favoriteChain: ApiChain? = nil, boughtStarCount: Int = 0, giftCount: Int = 0, stakingProfit: MDouble?,
                peakBalance: PeakBalance?, balanceHistory: ApiPortfolioHistoryList,
                isPartial: Bool? = nil, topShares: TopShares? = nil) {
        self.year = year
        self.swapCount = swapCount
        self.topSwapTokenIds = topSwapTokenIds
        self.sentCount = sentCount
        self.receivedCount = receivedCount
        self.favoriteChain = favoriteChain
        self.boughtStarCount = boughtStarCount
        self.giftCount = giftCount
        self.stakingProfit = stakingProfit
        self.peakBalance = peakBalance
        self.balanceHistory = balanceHistory
        self.isPartial = isPartial
        self.topShares = topShares
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        year = try container.decode(Int.self, forKey: .year)
        swapCount = try container.decode(Int.self, forKey: .swapCount)
        topSwapTokenIds = try container.decode([String].self, forKey: .topSwapTokenIds)
        sentCount = try container.decode(Int.self, forKey: .sentCount)
        receivedCount = try container.decode(Int.self, forKey: .receivedCount)
        favoriteChain = try container.decodeIfPresent(ApiChain.self, forKey: .favoriteChain)
        boughtStarCount = try container.decode(Int.self, forKey: .boughtStarCount)
        giftCount = try container.decode(Int.self, forKey: .giftCount)
        stakingProfit = try container.decodeIfPresent(MDouble.self, forKey: .stakingProfit)
        peakBalance = try container.decodeIfPresent(PeakBalance.self, forKey: .peakBalance)
        balanceHistory = try container.decodeIfPresent(ApiPortfolioHistoryList.self, forKey: .balanceHistory) ?? []
        isPartial = try container.decodeIfPresent(Bool.self, forKey: .isPartial)
        topShares = try container.decodeIfPresent(TopShares.self, forKey: .topShares)
    }
}

/// The backend's answer about the recap of an account
public struct ApiYearRecapAnswer: Decodable, Sendable {
    public enum Status: String, Decodable, Sendable {
        case ready
        /// The recap is being counted. The backend sends a push once it is.
        case pending
        /// There is no recap to show: they are not given out now, or the account has no token to prove its TON wallet with
        case disabled
    }

    public let status: Status
    /// With `ready`
    public let recap: ApiYearRecap?
    /// With `pending`: when to ask again, in milliseconds
    public let retryAfterMs: Double?
}
