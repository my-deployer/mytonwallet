import Testing
import UIToken
@testable import AirAsFramework

@MainActor
@Suite("What pays for an edit of a position")
struct PerpsFundingSourcesTests {
    private let futures = PerpsSDKAdapter.hyperliquidUsdc.tokenId
    private let wallet = PerpsSDKAdapter.usdc.tokenId
    private let gram = "toncoin"

    @Test func `the source worth the most starts, and the Futures balance wins a tie`() {
        #expect(sources(futures: 8, wallet: 5, gram: 7.5).largest.tokenId == futures)
        #expect(sources(futures: 5, wallet: 5, gram: 5).largest.tokenId == futures)
        #expect(sources(futures: 6, wallet: 5, gram: 7.5).largest.tokenId == gram)
        #expect(sources(futures: 6, wallet: 7).largest.tokenId == wallet)
        #expect(sources().largest.tokenId == wallet)
    }

    @Test func `USDC that covers the change stays`() {
        #expect(next(from: futures, sources(futures: 50, wallet: 500, gram: 900)) == nil)
        #expect(next(from: wallet, sources(futures: 500, wallet: 50, gram: 900)) == nil)
    }

    @Test func `USDC that has come in takes over once it covers the change and its fees`() {
        // $50 with 5% and $1 for the fees are $53.50
        #expect(next(from: gram, sources(futures: 53, gram: 90)) == nil)
        #expect(next(from: gram, sources(futures: 54, gram: 90)) == futures)
        #expect(next(from: gram, sources(wallet: 54, gram: 90)) == wallet)
        #expect(next(from: gram, sources(futures: 60, wallet: 70, gram: 90)) == futures)
        #expect(next(from: futures, sources(futures: 3, wallet: 60)) == wallet)
    }

    @Test func `USDC that was there when the source was picked does not take over`() {
        #expect(next(from: gram, sources(wallet: 60, gram: 90), picked: .init(wallet: 60)) == nil)
        #expect(next(from: gram, sources(wallet: 60, gram: 90), picked: .init(wallet: 80)) == nil)
    }

    @Test func `a source that holds too little gives way to the one worth the most that covers the change`() {
        #expect(next(from: wallet, sources(wallet: 30, gram: 90)) == gram)
        #expect(next(from: gram, sources(wallet: 60, gram: 30), picked: .init(wallet: 60)) == wallet)
        // Nothing covers it
        #expect(next(from: wallet, sources(wallet: 30, gram: 45)) == nil)
    }

    private func sources(futures: Double = 0, wallet: Double = 0, gram: Double = 0) -> PerpsFundingSources {
        PerpsFundingSources(usdc: .init(balance: futures, wallet: wallet), tokens: gram > 0 ? [(self.gram, gram)] : [])
    }

    /// What takes over from `tokenId` once an edit adds $50
    private func next(from tokenId: String, _ sources: PerpsFundingSources, picked: PerpsFundingSources.Usdc = .init()) -> String? {
        sources.sourceForIncrease(from: tokenId, required: 50, picked: picked)
    }
}
