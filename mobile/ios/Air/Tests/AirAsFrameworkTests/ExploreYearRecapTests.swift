import Foundation
import Testing
import WalletCore
@testable import UIBrowser

@MainActor
struct ExploreYearRecapTests {
    @Test func recapStandsBeforeTheFeaturedSites() throws {
        let sites = try [site("first", isFeatured: true), site("plain", isFeatured: false), site("second", isFeatured: true)]
        #expect(cards(in: sections(year: 2026, sites: sites)) == ["yearRecap", "https://first.example", "https://second.example"])
    }

    @Test func recapStandsAloneWithoutFeaturedSites() throws {
        for sites in try [[], [site("plain", isFeatured: false)]] {
            let sections = sections(year: 2026, sites: sites)
            #expect(cards(in: sections) == ["yearRecap"])
            #expect(!sections.contains { $0.identity == .loadingStatus })
        }
    }

    @Test(arguments: [nil, 2027, 2025]) func walletWithoutARecapOrAPictureOfItsYearHasNoCard(year: Int?) throws {
        #expect(try cards(in: sections(year: year, sites: [site("first", isFeatured: true)])) == ["https://first.example"])
        let empty = sections(year: year, sites: [])
        #expect(cards(in: empty) == nil)
        #expect(empty.map(\.identity) == [.loadingStatus])
    }

    @Test(arguments: [ExploreVM.LoadingState.loading, .failed, .offline])
    func recapHidesNoTroubleOfTheCatalogue(state: ExploreVM.LoadingState) {
        let sections = sections(year: 2026, sites: [], state: state)
        #expect(sections.map(\.identity) == [.trending, .loadingStatus])
        #expect(sections.last?.items == [.loadingStatus(state)])
    }

    private func sections(year: Int?, sites: [ApiSite], state: ExploreVM.LoadingState = .loaded) -> [ExploreVC.SectionItem] {
        ExploreVC.makeBrowsingSections(
            yearRecapYear: year, connectedDapps: [], featuredTitle: nil, exploreSites: sites, siteCategories: [],
            shouldRestrictSites: false, isLockdownModeEnabled: false, loadingState: state
        )
    }

    private func cards(in sections: [ExploreVC.SectionItem]) -> [String]? {
        for item in sections.first(where: { $0.identity == .trending })?.items ?? [] {
            if case let .trendingDapps(cards) = item { return cards.map(\.id) }
        }
        return nil
    }

    private func site(_ name: String, isFeatured: Bool) throws -> ApiSite {
        let json = #"{"url":"https://\#(name).example","name":"\#(name)","icon":"","description":"","canBeRestricted":false,"isFeatured":\#(isFeatured)}"#
        return try JSONDecoder().decode(ApiSite.self, from: Data(json.utf8))
    }
}
