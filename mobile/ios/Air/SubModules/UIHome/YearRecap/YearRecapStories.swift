import Perception
import SwiftUI
import UIComponents
import UIKit
import WalletContext
import WalletCore
import WalletCoreTypes

/// By this time of a page its artwork has turned to where it looks best
let YEAR_RECAP_PAGE_DURATION: TimeInterval = 6
private let FINALE_DURATION: TimeInterval = 12
/// Between a page's text and its button
private let ACTION_GAP: CGFloat = 38
private let COVER_LAYOUT = YearRecapSceneView.Layout(share: 0.93, lift: 0)
private let RESULT_LAYOUT = YearRecapSceneView.Layout(share: 0.88, lift: 14)
private let SWAP_TOKEN_LIMIT = 3
private let BALANCE_POINT_LIMIT = 60.0
/// The pixels of the logo on the flag and on the last page's large coin
private let FLAG_LOGO_SIDE: CGFloat = 400
private let COIN_LOGO_SIDE: CGFloat = 800
/// The last page and the picture to share: how large the coin over the summary is next to the title, the most of its size the title has
/// there, and how much of the room for the text, which the last page has none of, the summary takes
private let PAGE_LAYOUT = YearRecapFinaleArtwork.Layout(coinScale: 0.855, titleScale: 0.575, roomBelow: 44, roomAbove: 24)
private let PICTURE_LAYOUT = YearRecapFinaleArtwork.Layout(coinScale: 0.73, titleScale: 0.7, roomBelow: 0, roomAbove: 0)
private let CHAIN_LOGO_SIDE: CGFloat = 512
/// Stands for an amount while the balance is hidden, as elsewhere in the app
private let HIDDEN_AMOUNT = "***"

/// The year of a wallet as stories: a cover, a page for each thing the wallet did and a greeting. A page the wallet has
/// nothing for is left out.
@MainActor enum YearRecapStories {
    private typealias Artwork = @Sendable (GlassRenderer) -> (any GlassArtwork)?

    /// A row of the summary on the last page
    private struct SummaryRow {
        let icon: UIImage
        let badge: YearRecapFinaleSummary.Badge
        let title: String
        let value: String
        /// The mark of the value's unit, which stands before it
        var unit: UIImage?
        var unitHeight: Float = 11
    }

    /// Returns the screen of the stories, by which their closing is told
    @discardableResult
    static func present(_ recap: ApiYearRecap, baseCurrency: MBaseCurrency, tokens: [String: ApiToken] = TokenStore.tokens,
                        areAmountsHidden: Bool = SensitiveData.isHidden, from source: StoriesPresentationSource?) -> UIViewController {
        let controller = makeController(pages: pages(recap, baseCurrency: baseCurrency, tokens: tokens, areAmountsHidden: areAmountsHidden))
        controller.presentationSource = source
        topViewController()?.present(controller, animated: true)
        return controller
    }

    static func makeController(pages: [StoryPage]) -> StoriesViewController {
        StoriesViewController(pages: pages, turnsByTime: false, actionGap: ACTION_GAP, sceneBoard: GLASS_BOARD)
    }

    /// While `areAmountsHidden`, as the balance on Home is, the pages and their pictures to share show a mask for every amount of the
    /// wallet. The counts of what it did stay.
    static func pages(_ recap: ApiYearRecap, baseCurrency: MBaseCurrency, tokens knownTokens: [String: ApiToken],
                      areAmountsHidden: Bool = SensitiveData.isHidden) -> [StoryPage] {
        let studio = YearRecapStudio()
        let year = String(recap.year)
        let heading = lang("$year_recap_heading"), next = lang("$year_recap_next")
        // The lines of the two images are equally thick
        let chevron = UIImage(systemName: "chevron.forward", withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .semibold))
        let shareArrow = UIImage(systemName: "arrowshape.turn.up.right",
                                 withConfiguration: UIImage.SymbolConfiguration(pointSize: 17, weight: .medium))
        var pages: [StoryPage] = [], pictures: [YearRecapPicture] = [], summary: [SummaryRow] = []
        /// `value` is what the artwork shows, for VoiceOver, and `pictureTitle` what stands under it in the picture, in place of the title
        func add(_ id: String, title: String, value: String, pictureTitle: String? = nil, layout: YearRecapSceneView.Layout = RESULT_LAYOUT,
                 artwork: @escaping Artwork) {
            pages.append(StoryPage(id: id, title: title, body: "", buttonTitle: next, duration: YEAR_RECAP_PAGE_DURATION,
                                   makeScene: { studio.scene(artwork, value: value, layout: layout) }, buttonImage: chevron, buttonStyle: .clear,
                                   isTitleCaption: true, makeFont: YearRecapFont.font))
            pictures.append(YearRecapPicture(name: value, footer: .title(pictureTitle ?? title), makeArtwork: artwork))
        }

        add("intro", title: lang("$year_recap_cover_title"), value: heading, pictureTitle: lang("$year_recap_cover_picture_title"),
            layout: COVER_LAYOUT) {
            YearRecapCoverArtwork(renderer: $0, year: year, title: heading)
        }

        if recap.swapCount > 0 {
            let tokens = recap.topSwapTokenIds.compactMap { knownTokens[$0] }.prefix(SWAP_TOKEN_LIMIT).map { token in
                YearRecapSwapsArtwork.Token(initials: IconView.tokenInitials(for: token)) { await logo(of: token) }
            }
            let value = count(recap.swapCount, in: recap)
            let caption = lang("$year_recap_swaps")
            add("swaps", title: recap.swapsTitle, value: "\(caption): \(value)") {
                YearRecapSwapsArtwork(renderer: $0, title: caption, count: recap.swapCount,
                                      format: { $0 == recap.swapCount ? value : number($0) }, tokens: tokens)
            }
            summary.append(.init(icon: .airBundle("ActionButtonTrade"), badge: .orange, title: caption, value: value))
        }

        let transferCount = recap.sentCount + recap.receivedCount
        if transferCount > 0 {
            let sent = lang("Sent"), received = lang("Received")
            let value = "\(sent): \(count(recap.sentCount, in: recap)), \(received): \(count(recap.receivedCount, in: recap))"
            add("transfers", title: recap.transfersTitle, value: value) {
                YearRecapTransfersArtwork(renderer: $0, sent: recap.sentCount, received: recap.receivedCount, sentTitle: sent,
                                          receivedTitle: received, format: { count($0, in: recap) })
            }
            summary.append(.init(icon: .airBundle("ActionSend"), badge: .red, title: lang("$year_recap_transfers"),
                                 value: count(transferCount, in: recap)))
        }

        if let chain = recap.favoriteChain, chain.isSupported {
            let caption = lang("$year_recap_favorite_chain"), name = chain.title, logo = chain.image
            add("chain", title: lang("$year_recap_favorite_chain_title"), value: "\(caption): \(name)") { renderer in
                YearRecapStudio.picture(of: logo, height: CHAIN_LOGO_SIDE)
                    .flatMap { YearRecapChainArtwork(renderer: renderer, title: caption, name: name, logo: $0) }
            }
        }

        if let profit = recap.stakingProfit?.value, profit > 0, profit.isFinite {
            let token = knownTokens[TONCOIN_TOKEN_ID] ?? .TONCOIN
            let income = stakingIncome(profit, in: token)
            let format = areAmountsHidden ? hiddenAmount : income.format
            let caption = lang("$year_recap_staking_income")
            let spoken = areAmountsHidden ? HIDDEN_AMOUNT : income.spoken
            add("staking", title: recap.stakingTitle, value: "\(caption): \(spoken)") {
                YearRecapStakingArtwork(renderer: $0, title: caption, amount: profit, format: format,
                                        unit: YearRecapStudio.gramMark, logo: YearRecapStudio.gramLogo)
            }
            summary.append(.init(icon: .airBundle("ActionButtonEarn"), badge: .green, title: lang("Staking"), value: format(profit),
                                 unit: .airBundle("GramMark")))
        }

        let starCount = recap.boughtStarCount
        if starCount > 0 {
            let value = count(starCount, in: recap), caption = lang("$year_recap_stars_bought")
            add("stars", title: recap.starsTitle, value: "\(caption): \(value)") {
                YearRecapStarsArtwork(renderer: $0, title: caption, count: starCount, unit: YearRecapStudio.starsMark,
                                      format: { $0 == starCount ? value : number($0) })
            }
            let mark = UIImage.airBundle("TelegramStarsMark")
            summary.append(.init(icon: mark, badge: .yellow, title: lang("$year_recap_stars"), value: value, unit: mark, unitHeight: 13))
        }

        let giftCount = recap.giftCount
        if giftCount > 0 {
            let value = count(giftCount, in: recap), caption = lang("$year_recap_gifts_received")
            add("gifts", title: recap.giftsTitle, value: "\(caption): \(value)") {
                YearRecapGiftsArtwork(renderer: $0, title: caption, count: giftCount, unit: YearRecapStudio.telegramMark,
                                      format: { $0 == giftCount ? value : number($0) })
            }
            summary.append(.init(icon: UIImage(systemName: "gift.fill")!, badge: .blue, title: lang("$year_recap_gifts"), value: value,
                                 unit: .airBundle("TelegramMark")))
        }

        if let peak = recap.peakBalance, let points = balancePoints(of: recap.balanceHistory) {
            let balance = BaseCurrencyAmount.fromDouble(peak.value, baseCurrency)
            let style = DecimalAmountFormatStyle<MBaseCurrency>(preset: .baseCurrencyEquivalent)
            let amount = areAmountsHidden ? HIDDEN_AMOUNT : style.format(balance)
            let format = areAmountsHidden ? hiddenAmount : counter(to: balance, style: style)
            let caption = lang("$year_recap_peak_portfolio")
            add("peak", title: L10n.yearRecapPeakTitle(date: day(of: peak)), value: "\(caption): \(amount)") {
                YearRecapPeakArtwork(renderer: $0, points: points, title: caption, amount: peak.value, format: format,
                                     logo: YearRecapStudio.logo(side: FLAG_LOGO_SIDE))
            }
            summary.append(.init(icon: UIImage(systemName: "flag.fill")!, badge: .purple, title: caption, value: amount))
        }

        let farewell = L10n.yearRecapFinaleHeading(year: String(recap.year + 1)), summaryHeading = L10n.yearRecapSummaryHeading(year: year)
        func finale(_ layout: YearRecapFinaleArtwork.Layout) -> Artwork {
            { [summary] renderer in
                let rows = summary.map {
                    YearRecapFinaleSummary.Row(mark: YearRecapStudio.picture(of: $0.icon), badge: $0.badge, title: $0.title,
                                               value: $0.value, unit: $0.unit.flatMap { YearRecapStudio.picture(of: $0) }, unitHeight: $0.unitHeight)
                }
                guard let logo = YearRecapStudio.logo(side: COIN_LOGO_SIDE), let coin = YearRecapFinaleCoin(renderer: renderer, logo: logo),
                      let panel = YearRecapFinaleSummary(renderer: renderer, heading: summaryHeading, rows: rows) else { return nil }
                return YearRecapFinaleArtwork(renderer: renderer, title: farewell, coin: coin, summary: panel, layout: layout)
            }
        }
        let results = summary.map { "\($0.title): \($0.value)" }.joined(separator: ", ")
        let spokenSummary = "\(farewell.replacingOccurrences(of: "\n", with: " ")) \(summaryHeading). \(results)"
        pictures.append(YearRecapPicture(name: spokenSummary, footer: .signature, makeArtwork: finale(PICTURE_LAYOUT)))
        pages.append(StoryPage(id: "finale", title: "", body: "", buttonTitle: lang("Share"), duration: FINALE_DURATION,
                               makeScene: {
            studio.scene(finale(PAGE_LAYOUT), value: spokenSummary)
        }, makeActionScreen: { [pictures] in
            studio.renderer.map {
                WNavigationController(rootViewController: YearRecapShareVC(pictures: pictures.reversed(), shareTitle: L10n.yearRecapSummaryTitle(appName: APP_NAME), renderer: $0))
            }
        }, buttonImage: shareArrow, buttonStyle: .filled(getAccentColorByIndex(nil))))
        return pages
    }

    /// The coin with the token's logo is larger on the swaps page than other pictures of tokens in the app
    private static func logo(of token: ApiToken) async -> CGImage? {
        guard token.id == TONCOIN_TOKEN_ID else { return await IconView.loadTokenImage(token)?.cgImage }
        return YearRecapStudio.gramLogo
    }

    /// The balance over the year with time and share of the highest balance from 0 to 1, or nil without a line to draw
    private static func balancePoints(of history: ApiPortfolioHistoryList) -> [CGPoint]? {
        let values = history.compactMap { $0.count > 1 ? $0[1] : nil }
        guard values.count > 1, let highest = values.max(), highest > 0 else { return nil }
        // Each point stands for a few days and shows the first of them, but the days of the record show the record
        let length = max(1, Int((Double(values.count) / BALANCE_POINT_LIMIT).rounded(.up)))
        let steps = stride(from: 0, to: values.count, by: length).map { start in
            let days = values[start..<min(start + length, values.count)]
            return days.contains(highest) ? highest : days[start]
        }
        guard steps.count > 1 else { return nil }
        return steps.enumerated().map { CGPoint(x: Double($0) / Double(steps.count - 1), y: max(0, $1 / highest)) }
    }

    /// Writes an income and the numbers on the way to it, to the hundredths at most, and what VoiceOver reads of it. One below
    /// a hundredth does not count up, as the numbers on the way would all be zeros.
    static func stakingIncome(_ profit: Double, in token: ApiToken) -> (format: @Sendable (Double) -> String, spoken: String) {
        let least = 0.01, isBelowLeast = profit < least
        // `fromDouble` cuts the end of a double off, which would round 12.435 down
        let digits = String(format: "%.\(token.decimals)f", isBelowLeast ? least : profit)
        let shown = DecimalAmount(normalizedAmountValue(digits, digits: token.decimals), token)
        let precision: DecimalAmountFormatPrecision? = isBelowLeast ? .lessThan : nil
        let decimals = min(token.decimals, profit < 50 ? 2 : 0)
        // Gram's mark stands for the currency
        let style = DecimalAmountFormatStyle<ApiToken>(maxDecimals: decimals, precision: precision, showSymbol: false)
        let text = style.format(shown), count = counter(to: shown, style: style)
        return ({ isBelowLeast || $0 == profit ? text : count($0) },
                shown.formatted(.none, maxDecimals: decimals, precision: precision))
    }

    @Sendable nonisolated private static func hiddenAmount(_: Double) -> String { HIDDEN_AMOUNT }

    /// Writes the numbers on the way to `amount`, all with as many decimals as it has
    private static func counter<Kind: DecimalBackingType>(to amount: DecimalAmount<Kind>,
                                                          style: DecimalAmountFormatStyle<Kind>) -> @Sendable (Double) -> String {
        let last = style.format(amount), decimals = last.split(separator: ".").dropFirst().first?.prefix { $0.isNumber }.count ?? 0
        var running = style
        running.adaptivePreset = nil
        running.minDecimals = decimals
        running.maxDecimals = decimals
        return { [running] value in
            let current = DecimalAmount.fromDouble(value, amount.type)
            return current == amount ? last : running.format(current)
        }
    }

    nonisolated private static func number(_ value: Int) -> String { formatBigIntText(BigInt(value), tokenDecimals: 0) }

    nonisolated private static func count(_ count: Int, in recap: ApiYearRecap) -> String {
        recap.isPartial == true ? number(count) + "+" : number(count)
    }

    private static func day(of peak: ApiYearRecap.PeakBalance) -> String {
        let formatter = DateFormatter()
        formatter.locale = LocalizationSupport.shared.locale
        // The backend's days start at midnight UTC, which is still the day before to the west of it
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.setLocalizedDateFormatFromTemplate("dMMMM")
        return formatter.string(from: Date(timeIntervalSince1970: peak.timestamp / 1000))
    }
}

/// The banner's place on the screen, which the stories grow out of and close back into
@MainActor @Perceptible public final class YearRecapStoriesAnchor {
    @PerceptionIgnored fileprivate(set) weak var view: UIView?
    @PerceptionIgnored private let cornerRadius: CGFloat
    /// While a picture of the banner stands in its place
    public fileprivate(set) var isBannerHidden = false

    public init(cornerRadius: CGFloat = 26) { self.cornerRadius = cornerRadius }

    public var source: StoriesPresentationSource? {
        view.map { view in
            let source = StoriesPresentationSource(view: view, cornerRadius: cornerRadius)
            source.keepsViewVisible = true
            source.isPlace = true
            return source
        }
    }
}

private final class YearRecapStoriesPlaceView: UIView {
    var onHide: ((Bool) -> Void)?

    override var isHidden: Bool {
        didSet { if isHidden != oldValue { onHide?(isHidden) } }
    }
}

public struct YearRecapStoriesAnchorView: UIViewRepresentable {
    let anchor: YearRecapStoriesAnchor

    public init(anchor: YearRecapStoriesAnchor) { self.anchor = anchor }

    public func makeUIView(context: Context) -> UIView {
        let view = YearRecapStoriesPlaceView()
        view.onHide = { [weak anchor] in anchor?.isBannerHidden = $0 }
        view.isUserInteractionEnabled = false
        view.accessibilityElementsHidden = true
        anchor.view = view
        return view
    }

    public func updateUIView(_ view: UIView, context: Context) { anchor.view = view }
}
