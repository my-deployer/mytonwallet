import Testing
@testable import UISend
import WalletCore

@Suite("Send Navigation")
struct SendNavigationTests {
    @Test
    func `sell maps into token review`() throws {
        let route = try SendRoute(
            prefilledValues: .init(mode: .sellToMoonpay)
        )

        guard case .tokenReview(let configuration) = route else {
            Issue.record("Expected token review route")
            return
        }
        #expect(configuration.mode == .sellToMoonpay)
    }

    @Test(arguments: [SendMode.regular, .sellToMoonpay], [true, false])
    func `a token send keeps whether it requires the passcode`(mode: SendMode, requiresPasscode: Bool) throws {
        switch try SendRoute(prefilledValues: .init(mode: mode, requiresPasscode: requiresPasscode)) {
        case .tokenCompose(let configuration), .tokenReview(let configuration):
            #expect(configuration.requiresPasscode == requiresPasscode)
        case .nftCompose, .nftReview:
            Issue.record("Expected a token route")
        }
    }

    @Test
    func `NFT burn maps into NFT review`() throws {
        let nft = makeNft(chain: .ton, address: "nft")
        let route = try SendRoute(prefilledValues: .init(
            mode: .burnNft,
            nfts: [nft]
        ))

        guard case .nftReview(let configuration) = route else {
            Issue.record("Expected NFT review route")
            return
        }
        #expect(configuration.mode == .burn)
        #expect(configuration.chain == .ton)
    }

    @Test
    func `prefilled NFTs select NFT flow at the boundary`() throws {
        let route = try SendRoute(prefilledValues: .init(
            nfts: [makeNft(chain: .ton, address: "nft")]
        ))

        guard case .nftCompose = route else {
            Issue.record("Expected NFT compose route")
            return
        }
    }

    @Test
    func `test card return reviews a fixed recipient while ordinary NFT send stays editable`() throws {
        let nft = makeNft(chain: .ton, address: "nft")
        let recipient = "EQBZ_a1Jzr-HQCXsMN1JTSzdrh0aGHJ1V5BchkSq5a9kYol2"
        let route = try SendRoute(prefilledValues: .init(mode: .returnTestCard, address: recipient, nfts: [nft]))
        guard case .nftReview(let configuration) = route else {
            Issue.record("Expected NFT review route")
            return
        }
        #expect(configuration.mode == .send)
        #expect(configuration.isTestCardReturn)
        #expect(configuration.initialAddress == recipient)
        #expect(configuration.nfts == [nft])

        let ordinary = try SendRoute(prefilledValues: .init(mode: .sendNft, address: recipient, nfts: [nft]))
        guard case .nftCompose = ordinary else {
            Issue.record("Expected NFT compose route")
            return
        }
    }

    @Test
    func `NFT route rejects an empty selection`() {
        #expect(throws: SendRouteError.missingNfts) {
            try SendRoute(
                prefilledValues: .init(mode: .sendNft)
            )
        }
    }

    @Test
    func `NFT route rejects mixed chains`() {
        #expect(throws: SendRouteError.mixedNftChains) {
            try SendRoute(prefilledValues: .init(
                mode: .sendNft,
                nfts: [
                    makeNft(chain: .ton, address: "ton-nft"),
                    makeNft(
                        chain: .solana,
                        address: "solana-nft"
                    ),
                ]
            ))
        }
    }
}
