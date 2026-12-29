import SwiftUI
import UIKit
import UIComponents
import WalletContext
import WalletCore

/// One metric of the Info card, shared by token and futures pages.
struct AssetInfoField: Equatable, Identifiable {
    let id: String
    let title: String
    var info: String?
    let value: String
    var url: URL?
}

public enum AssetDescriptionStatus {
    case loading, loaded, failed

    var fallbackText: String? {
        switch self {
        case .loading: nil
        case .loaded: lang("$token_info_no_description")
        case .failed: lang("No Data")
        }
    }
}

/// Info card content for an asset without token details, such as a futures market.
struct AssetInfoSummary: Equatable {
    var description: String?
    /// The English text that `description` translates, when both are at hand to switch between
    var originalDescription: String?
    /// Under a description that can be read in the app's language
    var translation: AssetInfoTranslation?
    var fields: [AssetInfoField]
    var isStale = false
    var descriptionStatus: AssetDescriptionStatus = .loaded
}

struct AssetInfoTranslation: Equatable {
    enum State { case original, loading, translated }

    var state: State
    /// What a tap does, or what it is doing
    var title: String
    /// What to know of a translation before reading it, above the description
    var note: String?
}

struct AssetInfoMetricRow: View {
    let title: String
    var info: String? = nil
    let value: String
    var valueColor: Color = .air.primaryLabel
    var previousValue: String? = nil
    var isStale = false
    /// Masks the value while balances are hidden, for the user's own amounts
    var isSensitive = false

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 4) {
                Text(verbatim: title)
                    .textStyle(.body)
                    .foregroundStyle(Color.air.secondaryLabel)
                if let info {
                    AssetInfoHelpButton(title: title, message: info)
                }
            }
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .layoutPriority(shownPreviousValue == nil ? 0 : 1)
            Spacer(minLength: 4)
            if isSensitive {
                // The mask is drawn over the hidden value, so the value takes the mask's width to keep it off the title
                styledValue
                    .frame(minWidth: 90, alignment: .trailing)
                    .sensitiveData(alignment: .trailing, cols: 10, rows: 2, cellSize: 9, theme: .adaptive, cornerRadius: 5)
            } else {
                styledValue
            }
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 48)
    }

    private var styledValue: some View {
        valueText
            .textStyle(.body, content: .technical)
            .foregroundStyle(valueColor)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            // A changed value rolls as the balance on Home does, as in another base currency
            .contentTransition(.numericText())
            .animation(NumericTransitionLabel.isEnabled ? .default : nil, value: value)
            .mask { LoadingShineMask(isActive: isStale) }
    }

    private var shownPreviousValue: String? { previousValue == value ? nil : previousValue }

    /// A change too wide for one line puts the new value on a second line instead of truncating it.
    @ViewBuilder private var valueText: some View {
        if let previousValue = shownPreviousValue {
            let previous = Text(verbatim: previousValue).foregroundColor(.air.secondaryLabel)
            ViewThatFits(in: .horizontal) {
                previous + Text(" → ").foregroundColor(valueColor) + Text(verbatim: value)
                VStack(alignment: .trailing, spacing: 2) {
                    previous + Text(" →").foregroundColor(valueColor)
                    Text(verbatim: value)
                }
                .padding(.vertical, 10)
            }
        } else {
            Text(verbatim: value)
        }
    }
}

struct AssetInfoHelpButton: View {
    let title: String
    let message: String

    var body: some View {
        Button {
            topViewController()?.showTip(title: title, message: message)
        } label: {
            Image(systemName: "questionmark.circle.fill")
                .textStyle(.supporting, content: .technical)
                .foregroundStyle(Color.air.secondaryLabel.opacity(0.4))
                .frame(width: 16, height: 22)
                // A 44-point touch target that does not move the row's layout.
                .padding(.horizontal, 14)
                .padding(.vertical, 11)
                .contentShape(.rect)
        }
        .padding(.horizontal, -14)
        .padding(.vertical, -11)
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityHint(lang("Shows more information"))
    }
}

struct AssetInfoSplitBar: View {
    let positiveValue: Double
    let negativeValue: Double
    let positiveLabel: String
    let negativeLabel: String
    @Environment(\.layoutDirection) private var layoutDirection

    var body: some View {
        GeometryReader { proxy in
            let layout = AssetInfoSplitBarLayout.resolve(
                buy: positiveValue, sell: negativeValue, width: proxy.size.width,
                buyLabelWidth: labelWidth(positiveLabel), sellLabelWidth: labelWidth(negativeLabel)
            )
            HStack(spacing: layout.spacing) {
                if let width = layout.buyWidth {
                    segment(positiveLabel, color: .air.positiveAmount, width: width,
                            isLeading: true, isStandalone: layout.sellWidth == nil)
                }
                if let width = layout.sellWidth {
                    segment(negativeLabel, color: .air.negativeAmount, width: width,
                            isLeading: false, isStandalone: layout.buyWidth == nil)
                }
            }
        }
        .frame(height: 26)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(positiveLabel), \(negativeLabel)")
    }

    private func labelWidth(_ value: String) -> CGFloat {
        ceil((value as NSString).size(withAttributes: [
            .font: WTypography.uiFont(.footnoteEmphasized, content: .technical),
        ]).width)
    }

    private func segment(_ value: String, color: Color, width: CGFloat,
                         isLeading: Bool, isStandalone: Bool) -> some View {
        ZStack(alignment: isLeading ? .leading : .trailing) {
            color
            LinearGradient(colors: [.white.opacity(0.15), .white.opacity(0)],
                           startPoint: .top, endPoint: .bottom)
            Text(verbatim: value)
                .textStyle(.footnoteEmphasized, content: .technical)
                .foregroundStyle(.white)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .padding(.horizontal, AssetInfoSplitBarLayout.labelHorizontalPadding)
        }
        .frame(width: width, height: 26)
        .clipShape(AssetInfoSplitBarSegmentShape(isLeading: isLeading, isStandalone: isStandalone,
                                               layoutDirection: layoutDirection))
    }
}

struct AssetInfoSplitBarLayout: Equatable {
    static let segmentSpacing = CGFloat(4)
    static let labelHorizontalPadding = CGFloat(8)

    let buyWidth: CGFloat?
    let sellWidth: CGFloat?
    let spacing: CGFloat

    static func resolve(
        buy: Double,
        sell: Double,
        width: CGFloat,
        buyLabelWidth: CGFloat,
        sellLabelWidth: CGFloat
    ) -> Self {
        let buy = max(0, buy)
        let sell = max(0, sell)
        let width = max(0, width)

        if buy == 0, sell > 0 {
            return Self(buyWidth: nil, sellWidth: width, spacing: 0)
        }
        if sell == 0, buy > 0 {
            return Self(buyWidth: width, sellWidth: nil, spacing: 0)
        }

        let availableWidth = max(0, width - segmentSpacing)
        if buy == 0, sell == 0 {
            return Self(
                buyWidth: availableWidth / 2,
                sellWidth: availableWidth / 2,
                spacing: segmentSpacing
            )
        }

        let rawBuyWidth = availableWidth * buy / (buy + sell)
        let buyMinimumWidth = buyLabelWidth + 2 * labelHorizontalPadding
        let sellMinimumWidth = sellLabelWidth + 2 * labelHorizontalPadding
        let buyWidth: CGFloat
        if buyMinimumWidth + sellMinimumWidth <= availableWidth {
            buyWidth = min(
                max(rawBuyWidth, buyMinimumWidth),
                availableWidth - sellMinimumWidth
            )
        } else {
            buyWidth = availableWidth * buyMinimumWidth / (buyMinimumWidth + sellMinimumWidth)
        }

        return Self(
            buyWidth: buyWidth,
            sellWidth: availableWidth - buyWidth,
            spacing: segmentSpacing
        )
    }
}

private struct AssetInfoSplitBarSegmentShape: Shape {
    let isLeading: Bool
    let isStandalone: Bool
    let layoutDirection: LayoutDirection

    func path(in rect: CGRect) -> Path {
        let outerRadius = rect.height / 2
        let innerRadius = min(CGFloat(3), outerRadius)
        let isOuterOnLeft = isLeading == (layoutDirection == .leftToRight)
        let leftRadius = isStandalone || isOuterOnLeft ? outerRadius : innerRadius
        let rightRadius = isStandalone || !isOuterOnLeft ? outerRadius : innerRadius

        var path = Path()
        path.move(to: CGPoint(x: rect.minX + leftRadius, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX - rightRadius, y: rect.minY))
        path.addQuadCurve(
            to: CGPoint(x: rect.maxX, y: rect.minY + rightRadius),
            control: CGPoint(x: rect.maxX, y: rect.minY)
        )
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - rightRadius))
        path.addQuadCurve(
            to: CGPoint(x: rect.maxX - rightRadius, y: rect.maxY),
            control: CGPoint(x: rect.maxX, y: rect.maxY)
        )
        path.addLine(to: CGPoint(x: rect.minX + leftRadius, y: rect.maxY))
        path.addQuadCurve(
            to: CGPoint(x: rect.minX, y: rect.maxY - leftRadius),
            control: CGPoint(x: rect.minX, y: rect.maxY)
        )
        path.addLine(to: CGPoint(x: rect.minX, y: rect.minY + leftRadius))
        path.addQuadCurve(
            to: CGPoint(x: rect.minX + leftRadius, y: rect.minY),
            control: CGPoint(x: rect.minX, y: rect.minY)
        )
        path.closeSubpath()
        return path
    }
}

struct AssetInfoDescriptionText: View {
    static let lineHeight = CGFloat(22)
    /// How far past the sides an animating text may draw, for the blur of its first and last characters
    static let blurBleed = CGFloat(8)

    let text: String
    let color: Color
    let lineLimit: Int?
    /// Links open in the in-app browser and the text can be selected. While the text animates it cannot be selected.
    var allowsInteraction = false
    /// Set while the text grows from its preview: 0 shows the preview lines, 1 the whole text
    var revealProgress: CGFloat?
    /// Set while the text turns into another one, see `AssetInfoSwappingText`
    var swap: AssetInfoTextSwapStage?

    private static let linkDetector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
    /// An animating text is rebuilt every frame, so its links are looked up once
    private static let linkedTexts: NSCache<NSString, LinkedText> = {
        let cache = NSCache<NSString, LinkedText>()
        cache.countLimit = 8
        return cache
    }()

    private final class LinkedText {
        let value: AttributedString

        init(_ value: AttributedString) {
            self.value = value
        }
    }

    private var linkedText: AttributedString {
        if let cached = Self.linkedTexts.object(forKey: text as NSString) {
            return cached.value
        }
        var result = AttributedString(text)
        let fullRange = NSRange(text.startIndex..., in: text)
        for match in Self.linkDetector?.matches(in: text, range: fullRange) ?? [] {
            guard let url = URL.sanitizedHttpUrl(from: match.url?.absoluteString),
                  url.user == nil, url.password == nil,
                  let range = Range(match.range, in: result) else { continue }
            result[range].link = url
        }
        Self.linkedTexts.setObject(LinkedText(result), forKey: text as NSString)
        return result
    }

    private var openInAppBrowser: OpenURLAction {
        OpenURLAction { url in
            AppActions.openInBrowser(url, title: nil, injectDappConnect: false)
            return .handled
        }
    }

    @ViewBuilder private var content: some View {
        if allowsInteraction, revealProgress == nil, swap == nil {
            Text(linkedText)
                .textSelection(.enabled)
                // SwiftUI keeps the selected range across translations and truncation unless the view changes identity
                .id(text)
                .id(lineLimit)
                .environment(\.openURL, openInAppBrowser)
        } else if allowsInteraction {
            Text(linkedText)
                .environment(\.openURL, openInAppBrowser)
        } else {
            Text(verbatim: text)
        }
    }

    var body: some View {
        let extraLineHeight = max(0, Self.lineHeight - WTypography.uiFont(.callout).lineHeight)
        revealing(
            content
                .textStyle(.callout)
                .tracking(-0.12)
                .lineSpacing(extraLineHeight)
                .foregroundStyle(color)
                .lineLimit(lineLimit)
        )
        .padding(.vertical, extraLineHeight / 2)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func revealing(_ content: some View) -> some View {
        if #available(iOS 18.0, *), let revealProgress {
            content.textRenderer(AssetInfoDescriptionRevealRenderer(
                progress: revealProgress,
                previewLineCount: AssetInfoDescriptionView.previewLineCount
            ))
        } else if #available(iOS 18.0, *), let swap {
            content.textRenderer(AssetInfoTextSwapRenderer(time: swap.time, isIncoming: swap.isIncoming))
        } else if let swap {
            let progress = min(1, max(0, swap.time / AssetInfoLineSwap.fallbackDuration))
            content.opacity(swap.isIncoming ? progress : 1 - progress)
        } else {
            content
        }
    }
}

/// The time since one text began turning into another, and which of the two this one is
struct AssetInfoTextSwapStage {
    let time: CGFloat
    let isIncoming: Bool
}

/// How the lines turn over when the description changes to another text, one after another from the top, in the manner
/// of the system's numeric text transition: the old line lifts away into a blur while the new one rises from below out
/// of a blur and lands with a small bounce, so a ripple runs down the paragraph
enum AssetInfoLineSwap {
    struct State: Equatable {
        var offset: CGFloat
        var blur: CGFloat
        var opacity: CGFloat

        static let rest = State(offset: 0, blur: 0, opacity: 1)
    }

    static let stagger: CGFloat = 0.035
    static let exitDuration: CGFloat = 0.2
    /// The cross-fade that stands in where text renderers are unavailable
    static let fallbackDuration: CGFloat = 0.25
    /// How far the lines may move above the text while they turn over
    static let overflow: CGFloat = 12
    /// A new line follows its old one by this much, so the two cross while both are blurred
    private static let entryDelay: CGFloat = 0.06
    /// The time a new line takes to come to rest, the bounce included
    private static let settleDuration: CGFloat = 0.7
    private static let lift: CGFloat = 6
    private static let rise: CGFloat = 13
    private static let maxBlur: CGFloat = 5
    /// The time a new line takes to lose its blur and to show fully
    private static let unblurDuration: CGFloat = 0.25
    private static let fadeInDuration: CGFloat = 0.15
    private static let springResponse: CGFloat = 0.38
    /// Loose enough for the line to jump about a quarter of the rise past its place and drop back
    private static let springDamping: CGFloat = 0.42

    /// The old line at `time` since its own turn began
    static func outgoing(at time: CGFloat) -> State {
        guard time > 0 else { return .rest }
        let progress = min(1, time / exitDuration)
        return State(offset: -lift * progress * progress, blur: maxBlur * progress, opacity: 1 - progress)
    }

    /// The new line at `time` since its old one began to leave
    static func incoming(at time: CGFloat) -> State {
        let time = time - entryDelay
        guard time > 0 else { return State(offset: rise, blur: maxBlur, opacity: 0) }
        guard time < settleDuration else { return .rest }
        let sharpness = min(1, time / unblurDuration)
        let displacement = 1 - AssetInfoSpring.progress(at: time, response: springResponse, damping: springDamping)
        return State(
            offset: rise * displacement,
            blur: maxBlur * (1 - sharpness) * (1 - sharpness),
            opacity: min(1, time / fadeInDuration)
        )
    }

    /// The time the whole text takes to turn over
    static func duration(lineCount: Int) -> CGFloat {
        stagger * CGFloat(max(lineCount - 1, 0)) + entryDelay + settleDuration
    }
}

/// Draws a text turning over line by line, see `AssetInfoLineSwap`
@available(iOS 18.0, *)
private struct AssetInfoTextSwapRenderer: TextRenderer {
    var time: CGFloat
    let isIncoming: Bool

    /// SwiftUI redraws the text only when this changes, so the time must live here
    var animatableData: CGFloat {
        get { time }
        set { time = newValue }
    }

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        for (index, line) in layout.enumerated() {
            let lineTime = time - AssetInfoLineSwap.stagger * CGFloat(index)
            let state = isIncoming ? AssetInfoLineSwap.incoming(at: lineTime) : AssetInfoLineSwap.outgoing(at: lineTime)
            guard state.opacity > 0 else { continue }
            guard state != .rest else {
                context.draw(line)
                continue
            }
            var lineContext = context
            lineContext.opacity = state.opacity
            if state.blur > 0 {
                lineContext.addFilter(.blur(radius: state.blur))
            }
            lineContext.translateBy(x: 0, y: state.offset)
            lineContext.draw(line)
        }
    }
}

/// A description that can change to another text, such as its translation or its original: the lines turn over one
/// after another (`AssetInfoLineSwap`), and the height follows on the light spring the description reveal uses.
/// Without animations the text changes at once.
struct AssetInfoSwappingText: View {
    let text: String
    let color: Color
    let lineLimit: Int?
    let allowsInteraction: Bool
    let animatesChanges: Bool

    /// The text on screen: it follows `text` in the same update that starts the swap, so the new text never shows for
    /// a frame before the animation does
    @State private var shownText: String
    @State private var swap: Swap?
    @State private var swapID = 0
    @State private var height: CGFloat = 0

    private struct Change: Equatable {
        let text: String
        let isAnimated: Bool
    }

    private struct Swap {
        let oldText: String
        let oldHeight: CGFloat
        let start: Date
    }

    private static let springResponse: TimeInterval = 0.45

    init(text: String, color: Color, lineLimit: Int?, allowsInteraction: Bool = false, animatesChanges: Bool = true) {
        self.text = text
        self.color = color
        self.lineLimit = lineLimit
        self.allowsInteraction = allowsInteraction
        self.animatesChanges = animatesChanges
        _shownText = State(initialValue: text)
    }

    var body: some View {
        TimelineView(.animation(minimumInterval: nil, paused: swap == nil)) { context in
            if let swap {
                let elapsed = context.date.timeIntervalSince(swap.start)
                let isShrinking = height < swap.oldHeight
                let heightProgress = AssetInfoSpring.progress(
                    at: max(0, elapsed - (isShrinking ? Self.shrinkDelay(keptLineCount: Self.lineCount(height)) : 0)),
                    response: Self.springResponse
                )
                let shownHeight = swap.oldHeight + (height - swap.oldHeight) * heightProgress
                // A spring settling under the new text's height must not cut its last line
                let clipHeight = isShrinking ? max(shownHeight, height) : shownHeight
                // Past the shorter text's end only the longer one has lines: they fade toward the edge rather than
                // being cut, and the fade closes as the edge reaches either end
                let fade = max(0, min(
                    AssetInfoDescriptionText.lineHeight,
                    clipHeight - min(swap.oldHeight, height),
                    max(swap.oldHeight, height) - clipHeight
                ))
                // Each text keeps its own height, so the frame clips the longer one rather than truncating it
                ZStack(alignment: .topLeading) {
                    AssetInfoDescriptionText(text: swap.oldText, color: color, lineLimit: lineLimit,
                                             allowsInteraction: allowsInteraction,
                                             swap: .init(time: elapsed, isIncoming: false))
                        .fixedSize(horizontal: false, vertical: true)
                    AssetInfoDescriptionText(text: shownText, color: color, lineLimit: lineLimit,
                                             allowsInteraction: allowsInteraction,
                                             swap: .init(time: elapsed, isIncoming: true))
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(height: shownHeight, alignment: .top)
                .mask(alignment: .top) {
                    VStack(spacing: 0) {
                        Rectangle()
                            .frame(height: AssetInfoLineSwap.overflow + clipHeight - fade)
                        LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
                            .frame(height: fade)
                    }
                    // Room for the first line to lift and for the blur of the first and last characters
                    .padding(.horizontal, -AssetInfoDescriptionText.blurBleed)
                    .offset(y: -AssetInfoLineSwap.overflow)
                }
            } else {
                AssetInfoDescriptionText(text: shownText, color: color, lineLimit: lineLimit,
                                         allowsInteraction: allowsInteraction)
            }
        }
        .background(alignment: .topLeading) {
            AssetInfoDescriptionText(text: shownText, color: color, lineLimit: lineLimit)
                .fixedSize(horizontal: false, vertical: true)
                .hidden()
                .accessibilityHidden(true)
                .allowsHitTesting(false)
                .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { height = $0 }
        }
        // The action sees the properties of the update before, so it takes the new ones from its argument
        .onChange(of: Change(text: text, isAnimated: animatesChanges)) { change in
            guard change.text != shownText else { return }
            swapID &+= 1
            let swapID = swapID
            let canAnimate = change.isAnimated && !UIAccessibility.isReduceMotionEnabled && AppStorageHelper.animations
                && height > 0
            swap = canAnimate ? Swap(oldText: shownText, oldHeight: height, start: .now) : nil
            shownText = change.text
            guard canAnimate else { return }
            endSwap(swapID, after: TimeInterval(AssetInfoLineSwap.duration(lineCount: Self.lineCount(height))))
        }
    }

    /// The new text's height is known only once it lays out, so the end is checked again until the swap has run
    private func endSwap(_ id: Int, after delay: TimeInterval) {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
            guard swapID == id, let swap else { return }
            let remaining = duration(of: swap) - Date.now.timeIntervalSince(swap.start)
            if remaining > 0 {
                endSwap(id, after: remaining)
            } else {
                self.swap = nil
            }
        }
    }

    private func duration(of swap: Swap) -> TimeInterval {
        let oldLineCount = Self.lineCount(swap.oldHeight)
        let newLineCount = Self.lineCount(height)
        let lines = TimeInterval(AssetInfoLineSwap.duration(lineCount: max(oldLineCount, newLineCount)))
        let shrinkDelay = height < swap.oldHeight ? Self.shrinkDelay(keptLineCount: newLineCount) : 0
        return max(lines, shrinkDelay + AssetInfoSpring.settleDuration(response: Self.springResponse))
    }

    private static func lineCount(_ height: CGFloat) -> Int {
        max(1, Int((height / AssetInfoDescriptionText.lineHeight).rounded()))
    }

    /// A shorter text closes the height once the old lines it drops have begun to leave, so they lift away rather than
    /// slide under the edge
    private static func shrinkDelay(keptLineCount: Int) -> TimeInterval {
        TimeInterval(AssetInfoLineSwap.stagger * CGFloat(keptLineCount) + AssetInfoLineSwap.exitDuration / 2)
    }
}

/// Draws the characters past the collapsed preview one after another, each fading in from a slight blur
@available(iOS 18.0, *)
private struct AssetInfoDescriptionRevealRenderer: TextRenderer {
    var progress: CGFloat
    let previewLineCount: Int

    /// SwiftUI redraws the text only when this changes, so the progress must live here
    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    /// How many characters the fade spans, so the edge of the typing reads as soft rather than stepped
    private let fadeLength: CGFloat = 10
    private let maxBlur: CGFloat = 3
    private static let ellipsisWidth = ("…" as NSString).size(withAttributes: [.font: WTypography.uiFont(.callout)]).width

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        let lines = layout.map(Self.glyphsInReadingOrder)
        let glyphCount = lines.reduce(0) { $0 + $1.glyphs.count }
        let previewGlyphCount = previewGlyphCount(lines)
        let revealed = CGFloat(previewGlyphCount) + progress * (CGFloat(glyphCount - previewGlyphCount) + fadeLength)

        var index = 0
        for line in lines {
            for glyph in line.glyphs {
                defer { index += 1 }
                let visibility = index < previewGlyphCount ? 1 : min(1, max(0, (revealed - CGFloat(index)) / fadeLength))
                guard visibility > 0 else { continue }
                if visibility < 1 {
                    var glyphContext = context
                    glyphContext.opacity = visibility
                    glyphContext.addFilter(.blur(radius: (1 - visibility) * maxBlur))
                    glyphContext.draw(glyph)
                } else {
                    context.draw(glyph)
                }
            }
        }
    }

    private struct Line {
        let glyphs: [Text.Layout.RunSlice]
        let isRightToLeft: Bool
    }

    /// A line's runs come from left to right, so a line of a right-to-left script, such as Arabic, is read from its
    /// right end. A line that mixes scripts takes the direction of most of its characters.
    private static func glyphsInReadingOrder(_ line: Text.Layout.Line) -> Line {
        let glyphs = line.flatMap { $0 }
        let rightToLeftCount = line.filter { $0.layoutDirection == .rightToLeft }.reduce(0) { $0 + $1.count }
        guard rightToLeftCount * 2 > glyphs.count else { return Line(glyphs: glyphs, isRightToLeft: false) }
        return Line(glyphs: glyphs.sorted { $0.typographicBounds.rect.midX > $1.typographicBounds.rect.midX }, isRightToLeft: true)
    }

    /// The characters the collapsed preview shows: its full lines and the last one up to the truncation ellipsis,
    /// which stands at the end of the line in its reading direction
    private func previewGlyphCount(_ lines: [Line]) -> Int {
        guard lines.count > previewLineCount else {
            return lines.reduce(0) { $0 + $1.glyphs.count }
        }
        let count = lines.prefix(previewLineCount - 1).reduce(0) { $0 + $1.glyphs.count }
        let lastLine = lines[previewLineCount - 1]
        let bounds = lines.flatMap(\.glyphs).map(\.typographicBounds.rect)
        if lastLine.isRightToLeft {
            let truncationX = (bounds.map(\.minX).min() ?? 0) + Self.ellipsisWidth
            return count + lastLine.glyphs.filter { $0.typographicBounds.rect.minX >= truncationX }.count
        }
        let truncationX = (bounds.map(\.maxX).max() ?? 0) - Self.ellipsisWidth
        return count + lastLine.glyphs.filter { $0.typographicBounds.rect.maxX <= truncationX }.count
    }
}

/// The description between its preview and its full length. The height never closes over typed text,
/// and always keeps room for the line being typed.
private struct AssetInfoRevealingDescription: View {
    let text: String
    let color: Color
    let allowsInteraction: Bool
    let animatesChanges: Bool
    let previewHeight: CGFloat
    let fullHeight: CGFloat
    /// 0 shows the preview's characters, 1 all of them
    let typing: CGFloat
    /// 0 is the preview's height, 1 the full text's; the spring carries it a little past both
    let layout: CGFloat

    /// The typing progress over which the height opens room for the first typed line
    private static let leadSpan: CGFloat = 0.08
    /// The typing progress before the first character shows, so the line has room by then
    private static let typingDelay: CGFloat = 0.06
    /// How much faster than the typing the preview fades out
    private static let previewFadeOutSpeed: CGFloat = 8

    private var height: CGFloat {
        let range = fullHeight - previewHeight
        let layoutHeight = previewHeight + range * layout
        guard typing > 0 else { return layoutHeight }
        let lead = AssetInfoDescriptionText.lineHeight * min(1, typing / Self.leadSpan)
        return max(layoutHeight, min(fullHeight, previewHeight + range * typing + lead))
    }

    var body: some View {
        if fullHeight <= previewHeight || (typing <= 0 && layout == 0) {
            AssetInfoSwappingText(
                text: text,
                color: color,
                lineLimit: typing <= 0 ? AssetInfoDescriptionView.previewLineCount : nil,
                allowsInteraction: allowsInteraction,
                animatesChanges: animatesChanges
            )
        } else if typing >= 1 && layout == 1 {
            AssetInfoSwappingText(text: text, color: color, lineLimit: nil, allowsInteraction: allowsInteraction,
                                  animatesChanges: animatesChanges)
        } else {
            let height = height
            ZStack(alignment: .topLeading) {
                // Typing starts once the height has made room for a line, and erasing ends before it takes it back
                AssetInfoDescriptionText(text: text, color: color, lineLimit: nil,
                                         allowsInteraction: allowsInteraction,
                                         revealProgress: max(0, (typing - Self.typingDelay) / (1 - Self.typingDelay)))
                    .fixedSize(horizontal: false, vertical: true)
                // The preview's last line can end mid-word, where the full text wraps the word to the next line
                AssetInfoDescriptionText(text: text, color: color, lineLimit: AssetInfoDescriptionView.previewLineCount,
                                         allowsInteraction: allowsInteraction)
                    .opacity(max(0, 1 - typing * Self.previewFadeOutSpeed))
            }
            .frame(height: height, alignment: .top)
            // A spring settling under the preview's height must not cut the preview's last line
            .clipShape(AssetInfoDescriptionClip(height: max(height, previewHeight)))
        }
    }
}

private struct AssetInfoDescriptionClip: Shape {
    let height: CGFloat

    func path(in rect: CGRect) -> Path {
        let bleed = AssetInfoDescriptionText.blurBleed
        return Path(CGRect(x: rect.minX - bleed, y: rect.minY, width: rect.width + 2 * bleed, height: height))
    }
}

/// 0 is the preview, 1 the full description
private struct AssetInfoDescriptionRevealValues {
    let typing: CGFloat
    /// The height; the spring carries it a little past both ends
    let layout: CGFloat
    /// Show More at 0, Show Less at 1
    let title: CGFloat
}

extension AssetInfoDescriptionRevealValues {
    init(showsFullDescription: Bool) {
        let value: CGFloat = showsFullDescription ? 1 : 0
        self.init(typing: value, layout: value, title: value)
    }
}

/// A change of the description between preview and full text. Typing and layout run apart: the characters fade
/// in or out on a sharp ease-out, while the height, and with it everything below, moves on a light spring that
/// starts at the typing's speed.
private struct AssetInfoDescriptionReveal {
    let start: Date
    let typing: CGFloat
    let target: CGFloat
    let layout: CGFloat
    let title: CGFloat
    let typingDuration: TimeInterval
    let springResponse: TimeInterval
    let titleDuration: TimeInterval
    /// cubic-bezier(0.25, 1, 0.5, 1): most characters land in the first third
    private static let typingCurve = (x1: 0.25, y1: 1.0, x2: 0.5, y2: 1.0)
    /// cubic-bezier(0.25, 0.1, 0.25, 1)
    private static let titleCurve = (x1: 0.25, y1: 0.1, x2: 0.25, y2: 1.0)
    var duration: TimeInterval {
        max(typingDuration, AssetInfoSpring.settleDuration(response: springResponse), titleDuration)
    }

    func values(at date: Date) -> AssetInfoDescriptionRevealValues {
        let elapsed = date.timeIntervalSince(start)
        guard elapsed < duration else {
            return AssetInfoDescriptionRevealValues(typing: target, layout: target, title: target)
        }
        let typingProgress = Self.timingCurve(Self.typingCurve, min(1, max(0, elapsed / typingDuration)))
        // The height leaves as fast as the characters do, so it neither runs ahead nor lags behind them
        let typingStartSpeed = Self.typingCurve.y1 / Self.typingCurve.x1 / typingDuration
        let layoutProgress = AssetInfoSpring.progress(
            at: elapsed,
            response: springResponse,
            initialVelocity: typingStartSpeed
        )
        let titleProgress = Self.timingCurve(Self.titleCurve, min(1, max(0, elapsed / titleDuration)))
        return AssetInfoDescriptionRevealValues(
            typing: typing + (target - typing) * typingProgress,
            layout: layout + (target - layout) * layoutProgress,
            title: title + (target - title) * titleProgress
        )
    }

    private static func timingCurve(
        _ curve: (x1: Double, y1: Double, x2: Double, y2: Double),
        _ time: Double
    ) -> CGFloat {
        let (x1, y1, x2, y2) = curve
        func bezier(_ t: Double, _ p1: Double, _ p2: Double) -> Double {
            3 * (1 - t) * (1 - t) * t * p1 + 3 * (1 - t) * t * t * p2 + t * t * t
        }
        func slope(_ t: Double, _ p1: Double, _ p2: Double) -> Double {
            3 * (1 - t) * (1 - t) * p1 + 6 * (1 - t) * t * (p2 - p1) + 3 * t * t * (1 - p2)
        }
        var t = time
        for _ in 0..<8 {
            let error = bezier(t, x1, x2) - time
            let derivative = slope(t, x1, x2)
            guard abs(error) > 1e-5, derivative != 0 else { break }
            t = max(0, min(1, t - error / derivative))
        }
        return CGFloat(bezier(t, y1, y2))
    }
}

/// The step response of SwiftUI's `spring(response:dampingFraction:)`: 0 at rest at the start, 1 at the end
enum AssetInfoSpring {
    /// The light spring the description's height moves on
    static let heightDamping = 0.76

    /// - Parameter initialVelocity: In progress per second
    static func progress(
        at time: Double,
        response: Double,
        damping: Double = heightDamping,
        initialVelocity: Double = 0
    ) -> CGFloat {
        guard time > 0 else { return 0 }
        let omega = 2 * Double.pi / response
        let dampedOmega = omega * (1 - damping * damping).squareRoot()
        let decay = exp(-damping * omega * time)
        let sine = (damping * omega - initialVelocity) / dampedOmega * sin(dampedOmega * time)
        return CGFloat(1 - decay * (cos(dampedOmega * time) + sine))
    }

    /// The time after which the spring is too close to rest to see
    static func settleDuration(response: Double) -> Double {
        response * 1.6
    }
}

/// Show More turning into Show Less and back: the current title fades out before the other fades in.
/// Only one of them exists at a time, since a transparent title would stay in the accessibility tree.
private struct AssetInfoDescriptionToggleTitle: View {
    let progress: CGFloat

    var body: some View {
        Text(lang(progress < 0.5 ? "Show More" : "Show Less"))
            .textStyle(.callout)
            .tracking(-0.12)
            .opacity(abs(1 - progress * 2))
    }
}

struct AssetInfoDescriptionView: View {
    static let previewLineCount = 3

    let text: String
    let color: Color
    let canToggle: Bool
    let showsFullDescription: Bool
    let allowsInteraction: Bool
    /// Off while a new state comes in, which must take its final height at once
    let animatesChanges: Bool
    let accessibilityIdentifier: String
    let onToggleAnimationEnd: () -> Void
    let onToggle: () -> Void

    @State private var previewHeight: CGFloat = 0
    @State private var fullHeight: CGFloat = 0
    /// Follows `showsFullDescription` in the same update that starts the reveal. Reading the input directly would draw
    /// the end state for a frame before `onChange` starts the animation.
    @State private var showsFull: Bool
    @State private var reveal: AssetInfoDescriptionReveal?
    @State private var revealAnimationID = 0

    private struct Change: Equatable {
        let showsFullDescription: Bool
        let isAnimated: Bool
    }

    private static let minTypingDuration: TimeInterval = 0.35
    private static let maxTypingDuration: TimeInterval = 0.8
    private static let typingDurationPerCharacter: TimeInterval = 0.004
    /// Erasing takes this share of the typing time
    private static let erasingDurationShare: TimeInterval = 0.75
    private static let titleDuration: TimeInterval = 0.24

    init(
        text: String,
        color: Color,
        canToggle: Bool,
        showsFullDescription: Bool,
        allowsInteraction: Bool = false,
        animatesChanges: Bool = true,
        accessibilityIdentifier: String = "Token.Info.ShowMore",
        onToggleAnimationEnd: @escaping () -> Void = {},
        onToggle: @escaping () -> Void
    ) {
        self.text = text
        self.color = color
        self.canToggle = canToggle
        self.showsFullDescription = showsFullDescription
        self.allowsInteraction = allowsInteraction
        self.animatesChanges = animatesChanges
        self.accessibilityIdentifier = accessibilityIdentifier
        self.onToggleAnimationEnd = onToggleAnimationEnd
        self.onToggle = onToggle
        _showsFull = State(initialValue: showsFullDescription)
    }

    var body: some View {
        let isToggleable = canToggle && fullHeight > previewHeight + 0.5
        TimelineView(.animation(minimumInterval: nil, paused: reveal == nil)) { context in
            let values = reveal?.values(at: context.date)
                ?? AssetInfoDescriptionRevealValues(showsFullDescription: showsFull)
            VStack(alignment: .leading, spacing: 0) {
                AssetInfoRevealingDescription(
                    text: text,
                    color: color,
                    allowsInteraction: allowsInteraction,
                    animatesChanges: animatesChanges,
                    previewHeight: previewHeight,
                    fullHeight: fullHeight,
                    typing: values.typing,
                    layout: values.layout
                )
                if isToggleable {
                    Button(action: onToggle) {
                        AssetInfoDescriptionToggleTitle(progress: values.title)
                            .frame(height: AssetInfoDescriptionText.lineHeight, alignment: .leading)
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(.tint)
                    .accessibilityLabel(lang(showsFullDescription ? "Show Less" : "Show More"))
                    .accessibilityIdentifier(accessibilityIdentifier)
                }
            }
        }
        .contentShape(Rectangle())
        .onTapGesture {
            if isToggleable {
                onToggle()
            }
        }
        .background(alignment: .topLeading) {
            ZStack(alignment: .topLeading) {
                AssetInfoDescriptionText(text: text, color: color, lineLimit: Self.previewLineCount)
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { previewHeight = $0 }
                AssetInfoDescriptionText(text: text, color: color, lineLimit: nil)
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { fullHeight = $0 }
            }
            .hidden()
            .accessibilityHidden(true)
            .allowsHitTesting(false)
        }
        // The action sees the properties of the update before, so it takes the new ones from its argument
        .onChange(of: Change(showsFullDescription: showsFullDescription, isAnimated: animatesChanges)) { change in
            guard change.showsFullDescription != showsFull else { return }
            animateReveal(to: change.showsFullDescription ? 1 : 0, isAnimated: change.isAnimated)
        }
    }

    /// Types the hidden part in, or erases it back, at a pace that keeps even a long description short.
    /// The height moves with the text both ways and settles on a light spring.
    private func animateReveal(to target: CGFloat, isAnimated: Bool) {
        revealAnimationID &+= 1
        let animationID = revealAnimationID
        showsFull = target > 0
        guard isAnimated, !UIAccessibility.isReduceMotionEnabled, AppStorageHelper.animations,
              fullHeight > previewHeight else {
            reveal = nil
            onToggleAnimationEnd()
            return
        }
        let now = Date()
        let current = reveal?.values(at: now) ?? AssetInfoDescriptionRevealValues(showsFullDescription: target <= 0)
        let hiddenCharacterCount = CGFloat(text.count) * (1 - previewHeight / fullHeight)
        let typingDuration = min(
            Self.maxTypingDuration,
            max(Self.minTypingDuration, hiddenCharacterCount * Self.typingDurationPerCharacter)
        ) * (target > 0 ? 1 : Self.erasingDurationShare)
        // The height keeps pace with the text, so the spring's settle comes as the typing ends
        let springResponse = typingDuration * 0.9
        let reveal = AssetInfoDescriptionReveal(
            start: now,
            typing: current.typing,
            target: target,
            layout: current.layout,
            title: current.title,
            typingDuration: typingDuration,
            springResponse: springResponse,
            titleDuration: Self.titleDuration
        )
        self.reveal = reveal
        DispatchQueue.main.asyncAfter(deadline: .now() + reveal.duration) {
            guard revealAnimationID == animationID else { return }
            self.reveal = nil
            onToggleAnimationEnd()
        }
    }
}

