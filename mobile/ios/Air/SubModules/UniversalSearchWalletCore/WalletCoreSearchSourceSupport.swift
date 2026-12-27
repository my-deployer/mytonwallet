import Foundation
import UniversalSearchCore
import WalletCoreTypes

enum WalletCoreSearchSourceAuthority {
    static let local = 100
    static let catalog = 80
    /// The catalogue names and opens an app that is also connected
    static let connectedApps = 60
}

public enum WalletCoreSearchAttributeKey {
    public static let accountID = SearchAttributeKey("wallet-core.account-id")
    public static let address = SearchAttributeKey("wallet-core.address")
    public static let addressName = SearchAttributeKey("wallet-core.address-name")
    public static let chain = SearchAttributeKey("wallet-core.chain")
    public static let compatibleChains = SearchAttributeKey("wallet-core.compatible-chains")
    public static let domain = SearchAttributeKey("wallet-core.domain")
    public static let futuresAssetID = SearchAttributeKey("wallet-core.futures-asset-id")
    public static let iconURL = SearchAttributeKey("wallet-core.icon-url")
    public static let inputAddressOrDomain = SearchAttributeKey("wallet-core.input-address-or-domain")
    public static let network = SearchAttributeKey("wallet-core.network")
    public static let opensExternally = SearchAttributeKey("wallet-core.opens-externally")
    public static let tokenId = SearchAttributeKey("wallet-core.token-tokenId")
    public static let url = SearchAttributeKey("wallet-core.url")
}

public enum WalletCoreApplicationIdentity {
    public static func entityID(url: String) -> SearchEntityID {
        SearchEntityID("application:\(canonicalID(url: url))")
    }

    /// The host without `www.`, or the bot of a Telegram mini app, as all of those share one host
    private static func canonicalID(url: String) -> String {
        let fallback = url.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard let host = host(url: fallback) else { return fallback }

        if host == "t.me" || host == "telegram.me" {
            let username = URL(string: fallback)?.pathComponents.first { $0 != "/" }
            return username.map { "t.me/\($0)" } ?? "t.me"
        }

        return host
    }

    static func host(url: String) -> String? {
        guard let rawHost = URL(string: url)?.host?.lowercased() else { return nil }

        return rawHost.hasPrefix("www.") ? String(rawHost.dropFirst(4)) : rawHost
    }
}

public enum WalletCorePageIdentity {
    /// The full URL of a page: paths, queries and fragments may select different pages on the same host
    public static func canonicalURL(_ url: URL) -> String? {
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let host = components.host else { return nil }

        components.scheme = components.scheme?.lowercased()
        components.host = host.lowercased()
        if (components.scheme == "https" && components.port == 443)
            || (components.scheme == "http" && components.port == 80) {
            components.port = nil
        }

        if components.percentEncodedPath.isEmpty {
            components.percentEncodedPath = "/"
        }

        return components.string
    }

    public static func canonicalURL(_ url: String) -> String? {
        URL(string: url).flatMap(canonicalURL)
    }

    public static func entityID(url: URL) -> SearchEntityID {
        SearchEntityID("site:\(canonicalURL(url) ?? url.absoluteString)")
    }
}

/// The address in the spelling its chain gives it. The other spellings are found by the check of the typed address.
func makeAddressField(_ address: String?, chain: ApiChain, matchPolicy: SearchFieldMatchPolicy = .exact) -> [SearchField] {
    guard let address = address?.trimmingCharacters(in: .whitespacesAndNewlines), !address.isEmpty else { return [] }
    return [SearchField(address, kind: .address, matchPolicy: matchPolicy, isCaseSensitive: !chain.isEvm)]
}

func makeSearchFields(
    _ candidates: [(String?, SearchFieldKind, SearchFieldMatchPolicy)]
) -> [SearchField] {
    var seen = Set<SearchField>()
    return candidates.compactMap { value, kind, policy in
        guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines),
              !value.isEmpty else {
            return nil
        }
        let field = SearchField(value, kind: kind, matchPolicy: policy)
        return seen.insert(field).inserted ? field : nil
    }
}

func makeSearchAttributes(
    _ candidates: [(SearchAttributeKey, String?)]
) -> [SearchAttribute] {
    var seen = Set<SearchAttributeKey>()
    return candidates.compactMap { key, value in
        guard seen.insert(key).inserted,
              let value = value?.trimmingCharacters(in: .whitespacesAndNewlines),
              !value.isEmpty else {
            return nil
        }
        return SearchAttribute(key: key, value: value)
    }
}
