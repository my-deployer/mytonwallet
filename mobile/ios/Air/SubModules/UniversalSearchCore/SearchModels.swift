import Foundation

public struct SearchEntityID: Codable, Hashable, Sendable, Comparable, CustomStringConvertible {
    public let rawValue: String

    public init(_ rawValue: String) {
        self.rawValue = rawValue
    }

    public var description: String { rawValue }

    var sourceIdentifier: Substring {
        guard let separator = rawValue.utf8.firstIndex(of: UInt8(ascii: ":")) else { return rawValue[...] }
        return rawValue[rawValue.utf8.index(after: separator)...]
    }

    /// Unicode code point order, which the order of UTF-8 bytes equals
    public static func < (lhs: Self, rhs: Self) -> Bool {
        let left = lhs.sourceIdentifier.utf8
        let right = rhs.sourceIdentifier.utf8
        if left.elementsEqual(right) {
            return lhs.rawValue.utf8.lexicographicallyPrecedes(rhs.rawValue.utf8)
        }

        return left.lexicographicallyPrecedes(right)
    }
}

/// A section of the results. The screen search opens from is named by the section of its content.
public struct SearchSectionID: RawRepresentable, Codable, Hashable, Sendable {
    public let rawValue: String

    public init(rawValue: String) {
        self.rawValue = rawValue
    }

    public init(_ rawValue: String) {
        self.rawValue = rawValue
    }

    public static let chats = Self("chats")
    public static let tokens = Self("tokens")
    public static let collectibles = Self("collectibles")
    public static let apps = Self("apps")
    public static let futures = Self("futures")
    public static let wallets = Self("wallets")
    public static let actions = Self("actions")
    public static let settings = Self("settings")
    public static let recentSearches = Self("recent-searches")
    public static let sites = Self("sites")
    /// The sections of add-ons come between these two groups
    static let leading: [Self] = [.chats, .tokens, .collectibles, .apps, .futures]
    static let trailing: [Self] = [.wallets, .actions, .settings, .recentSearches, .sites]

    public static func addon(_ id: String) -> Self {
        Self("addon-\(id)")
    }
}

public enum SearchEntityKind: String, CaseIterable, Codable, Hashable, Sendable {
    case agentChat
    case agentAction
    case token
    case stock
    case collectible
    case collection
    case application
    case futuresMarket
    case addonItem
    case wallet
    case walletAction
    case setting
    case site
    case webSearchHistory

    /// The section of the kind's results; an add-on names the section of its items itself
    var sectionID: SearchSectionID? {
        switch self {
        case .agentChat, .agentAction: .chats
        case .token, .stock: .tokens
        case .collectible, .collection: .collectibles
        case .application: .apps
        case .futuresMarket: .futures
        case .addonItem: nil
        case .wallet: .wallets
        case .walletAction: .actions
        case .setting: .settings
        case .webSearchHistory: .recentSearches
        case .site: .sites
        }
    }
}

public enum SearchFieldKind: String, CaseIterable, Codable, Hashable, Sendable {
    case identifier
    case address
    case domain
    case symbol
    case title
    case alias
    /// The catalogue's mark on a token, such as its chain or its issuer
    case label
    case url
    case keyword
    case description

    public var rankingPriority: Int {
        switch self {
        case .identifier: 900
        case .address: 850
        case .domain: 800
        case .symbol, .title: 700
        case .alias, .label: 500
        case .url: 400
        case .keyword: 300
        case .description: 100
        }
    }

    var isOwnName: Bool { self == .title || self == .alias || self == .symbol }
}

public enum SearchFieldMatchPolicy: String, Codable, Hashable, Sendable {
    case text
    case exact
    /// The complete value or a part of it from `UniversalSearchMatchingPolicy.minimumFragmentLength`
    case fragment
}

public struct SearchField: Codable, Hashable, Sendable {
    public let value: String
    public let kind: SearchFieldKind
    public let matchPolicy: SearchFieldMatchPolicy
    /// Whether the complete value matches only in its own letter case, as addresses of two accounts may differ in it alone
    public let isCaseSensitive: Bool

    public init(
        _ value: String,
        kind: SearchFieldKind,
        matchPolicy: SearchFieldMatchPolicy = .text,
        isCaseSensitive: Bool = false
    ) {
        self.value = value
        self.kind = kind
        self.matchPolicy = matchPolicy
        self.isCaseSensitive = isCaseSensitive
    }
}

public struct SearchTraits: OptionSet, Codable, Hashable, Sendable {
    public let rawValue: UInt64

    public init(rawValue: UInt64) {
        self.rawValue = rawValue
    }

    public static let held = Self(rawValue: 1 << 1)
    public static let tracked = Self(rawValue: 1 << 2)
    public static let connected = Self(rawValue: 1 << 3)
    public static let viewOnly = Self(rawValue: 1 << 4)
    public static let external = Self(rawValue: 1 << 5)
    public static let popular = Self(rawValue: 1 << 6)
    public static let hasMarketData = Self(rawValue: 1 << 7)
    /// An add-on's item that leads its section
    public static let featured = Self(rawValue: 1 << 8)
}

public struct SearchInteractionSignal: Codable, Hashable, Sendable {
    public static let lifetime: TimeInterval = 30 * 24 * 60 * 60

    public let selectedAt: [Date]

    public init(selectedAt: [Date]) {
        self.selectedAt = selectedAt
    }

    func recentSelections(at queryDate: Date) -> (count: Int, latest: Date?) {
        let recent = selectedAt.filter { $0 <= queryDate && queryDate.timeIntervalSince($0) < Self.lifetime }
        return (recent.count, recent.max())
    }
}

public struct SearchSourceID: RawRepresentable, Codable, Hashable, Sendable, Comparable, CustomStringConvertible {
    public let rawValue: String

    public init(rawValue: String) {
        self.rawValue = rawValue
    }

    public init(_ rawValue: String) {
        self.rawValue = rawValue
    }

    public var description: String { rawValue }

    public static func < (lhs: Self, rhs: Self) -> Bool {
        lhs.rawValue < rhs.rawValue
    }
}

public struct SearchSignals: Codable, Hashable, Sendable {
    public var traits: SearchTraits
    public var baseCurrencyValue: Double?
    /// The place of a trusted stablecoin's chain in the display order of chains, the same for USDT and USDC of a chain
    public var stablecoinPosition: Int?
    public var nativePosition: Int?
    public var sourcePosition: Int?

    public init(
        traits: SearchTraits = [],
        baseCurrencyValue: Double? = nil,
        stablecoinPosition: Int? = nil,
        nativePosition: Int? = nil,
        sourcePosition: Int? = nil
    ) {
        self.traits = traits
        self.baseCurrencyValue = baseCurrencyValue
        self.stablecoinPosition = stablecoinPosition
        self.nativePosition = nativePosition
        self.sourcePosition = sourcePosition
    }
}

/// What a token and a futures market of the same asset share
public struct SearchAsset: Codable, Hashable, Sendable {
    /// The spellings of the asset's name, such as the translated and the original one
    public private(set) var names: [String]
    /// Several when the sources disagree on the ticker
    public private(set) var symbols: [String]

    public init(names: [String], symbol: String) {
        self.names = names
        self.symbols = [symbol]
    }

    mutating func formUnion(_ other: Self) {
        names += other.names.filter { !names.contains($0) }
        symbols += other.symbols.filter { !symbols.contains($0) }
    }

    func isSame(as other: Self) -> Bool {
        Self.haveSameText(symbols, other.symbols) || Self.haveSameText(names, other.names)
    }

    private static func haveSameText(_ lhs: [String], _ rhs: [String]) -> Bool {
        let left = Set(lhs.flatMap { SearchTextNormalizer.normalize($0).phraseAlternatives })
        return rhs.contains { !left.isDisjoint(with: SearchTextNormalizer.normalize($0).phraseAlternatives) }
    }
}

public struct SearchAttributeKey: RawRepresentable, Codable, Hashable, Sendable, Comparable {
    public let rawValue: String

    public init(rawValue: String) {
        self.rawValue = rawValue
    }

    public init(_ rawValue: String) {
        self.rawValue = rawValue
    }

    public static func < (lhs: Self, rhs: Self) -> Bool {
        lhs.rawValue < rhs.rawValue
    }
}

public struct SearchAttribute: Codable, Hashable, Sendable {
    public let key: SearchAttributeKey
    public let value: String

    public init(key: SearchAttributeKey, value: String) {
        self.key = key
        self.value = value
    }
}

public struct SearchDocument: Codable, Hashable, Sendable, Identifiable {
    public let id: SearchEntityID
    public let kind: SearchEntityKind
    /// The section of an add-on's item, which its kind does not name
    public let addonSectionID: SearchSectionID?
    public internal(set) var fields: [SearchField]
    public internal(set) var attributes: [SearchAttribute]
    public private(set) var asset: SearchAsset?
    public var signals: SearchSignals

    public init(
        id: SearchEntityID,
        kind: SearchEntityKind,
        addonSectionID: SearchSectionID? = nil,
        fields: [SearchField],
        attributes: [SearchAttribute] = [],
        asset: SearchAsset? = nil,
        signals: SearchSignals = .init()
    ) {
        self.id = id
        self.kind = kind
        self.addonSectionID = addonSectionID
        self.fields = fields
        self.attributes = attributes
        self.asset = asset
        self.signals = signals
    }

    public var sectionID: SearchSectionID? {
        kind.sectionID ?? addonSectionID
    }

    public func attributeValue(for key: SearchAttributeKey) -> String? {
        attributes.first { $0.key == key }?.value
    }

    public mutating func addFields(_ others: [SearchField]) {
        fields += others.filter { !fields.contains($0) }
    }

    public mutating func addTexts(of other: Self) {
        addFields(other.fields)
        if let otherAsset = other.asset {
            asset?.formUnion(otherAsset)
            asset = asset ?? otherAsset
        }
    }
}
