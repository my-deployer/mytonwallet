import UIKit
import WalletContext
import WalletCoreTypes

public extension ApiChain {
    var isOnrampSupported: Bool {
        guard isSupported, config.isOnRampSupported else { return false }
        return config.canBuyWithCardInRussia || ConfigStore.shared.config?.countryCode != "RU"
    }

    var image: UIImage {
        UIImage(named: "chain_\(rawValue)", in: AirBundle, compatibleWith: nil)
            ?? UIImage(named: "chain_\(FALLBACK_CHAIN.rawValue)", in: AirBundle, compatibleWith: nil)!
    }

    func isValidAddressOrDomain(_ addressOrDomain: String) -> Bool {
        isValidAddress(addressOrDomain) || isValidDomain(addressOrDomain)
    }

    func isValidAddress(_ address: String) -> Bool {
        guard isSupported else { return false }
        return config.addressRegex.matches(address)
    }

    func isValidDomain(_ domain: String) -> Bool {
        guard isSupported else { return false }
        return switch config.domainService {
        case .tonDns: DNSHelpers.isDnsDomain(domain)
        case .ens: DNSHelpers.isEnsDomain(domain)
        case nil: false
        }
    }

    /// The chains to look up a wallet in by its address or domain. The chains of one naming service share its domains, so
    /// the first of them is enough to find the wallet.
    static func lookupChains(for addressOrDomain: String, in chains: [ApiChain] = allCases) -> [ApiChain] {
        if let domainChain = chains.first(where: { $0.isValidDomain(addressOrDomain) }) {
            return [domainChain]
        }
        return chains.filter { $0.isValidAddress(addressOrDomain) }
    }
}
