import SwiftUI
import UIKit
import WalletContext
import WalletCore

/// What an action moves, as its confirmation and its toast picture it
public enum ConfirmationAsset {
    case token(ApiToken)
    /// An NFT, or nil for one a dapp names without its data
    case nft(ApiNft?)
}

extension EnvironmentValues {
    /// The confirmation's header is flying into the toast after its action, and its assets spin, ending after this long;
    /// nil while they stand still
    @Entry public var confirmationAssetsSpin: TimeInterval? = nil
    /// Where the header's assets stand, for the transition after the action to fly them into its toast
    @Entry public var confirmationAssetFlight: ConfirmationAssetFlight? = nil
    /// The place in the header's row of the asset a view is in, which its attachments belong to
    @Entry public var confirmationAssetIndex = 0
}

/// Draws an asset of a confirmation's header alone, from the view the header is in and the asset's frame in it; nil if it
/// can't, as for an NFT whose picture hasn't come
public typealias ConfirmationAssetPicture = @MainActor (_ header: UIView, _ frame: CGRect) -> UIImage?

/// The assets of a confirmation's header on their way into the toast after the action, as Telegram's gift flies from its
/// sheet into the chat: where each stands in the header, and whether they have left it, copies of them flying on in their
/// place
@MainActor
public final class ConfirmationAssetFlight: ObservableObject {
    /// The name of the coordinate space of the view that hosts the header, which the frames are in
    public nonisolated static let coordinateSpace = "confirmationAssetFlight"
    /// Each asset's frame by its place in the header's row
    public fileprivate(set) var frames: [Int: CGRect] = [:]
    /// Each asset's corner radius by its place, as a row of overlapping assets tells it, so each keeps its shape apart from
    /// the others as it changes into its shape in the toast
    public fileprivate(set) var cornerRadii: [Int: CGFloat] = [:]
    /// What stands on an asset without spinning with it, such as a position's leverage, which flies off with it and fades
    /// on the way, by the asset's place
    public fileprivate(set) var attachments: [Int: CGRect] = [:]
    /// How many times each asset turns, by its place: a coin three times, an NFT once
    public fileprivate(set) var turns: [Int: Double] = [:]
    /// Each asset's picture alone by its place, as a row of overlapping assets has one for each, so that it can turn as
    /// a solid without the asset over it, which a picture of the header would cut it by
    public fileprivate(set) var pictures: [Int: ConfirmationAssetPicture] = [:]
    /// The places of the assets that spin as solids over the header, whose own hide under them
    @Published public var solids: Set<Int> = []
    @Published public var isLifted = false
    /// The attachments have left the header a moment before the assets, so the stills of the assets show them alone
    @Published public var areAttachmentsLifted = false

    public init() {}
}

public extension View {
    /// Spins about its upright axis while the confirmation's header it is in flies into the toast after the action:
    /// `turns` times, as a coin three times and an NFT once, turning like a card, setting off `index` steps after the
    /// first of a row of them, so a row spins in a wave, and all ending together. A row of overlapping assets gives each
    /// one's `cornerRadius`, for the flight to keep its shape apart from the others, and its `picture` alone, for it to
    /// turn as a solid.
    func confirmationAssetSpin(turns: Double, index: Int = 0, cornerRadius: CGFloat? = nil,
                               picture: ConfirmationAssetPicture? = nil) -> some View {
        modifier(ConfirmationAssetSpin(turns: turns, index: index, cornerRadius: cornerRadius, picture: picture))
    }

    /// Stands on the asset at `index`, or on the asset it is in, without spinning with it, as a position's leverage on
    /// its coin or a token's chain: it flies off with the asset into the toast after the action and fades on the way
    func confirmationAssetAttachment(of index: Int? = nil) -> some View {
        modifier(ConfirmationAssetAttachment(index: index))
    }
}

private struct ConfirmationAssetAttachment: ViewModifier {
    @Environment(\.confirmationAssetFlight) private var flight
    @Environment(\.confirmationAssetIndex) private var assetIndex
    let index: Int?

    func body(content: Content) -> some View {
        if let flight {
            content.modifier(ConfirmationAssetLift(flight: flight, index: index ?? assetIndex, isAttachment: true))
        } else {
            content
        }
    }
}

private struct ConfirmationAssetSpin: ViewModifier {
    @Environment(\.confirmationAssetsSpin) private var spin
    @Environment(\.confirmationAssetFlight) private var flight
    let turns: Double
    let index: Int
    let cornerRadius: CGFloat?
    let picture: ConfirmationAssetPicture?

    func body(content: Content) -> some View {
        let delay = Double(index) * 0.1
        let spinning = content
            .environment(\.confirmationAssetIndex, index)
            .rotation3DEffect(.degrees(spin == nil ? 0 : 360 * turns), axis: (x: 0, y: 1, z: 0), perspective: 0.5)
            // Picking up speed gently, then slowing into place
            .animation(.timingCurve(0.45, 0, 0.25, 1, duration: max((spin ?? 1) - delay, 0.3)).delay(delay),
                       value: spin == nil)
            .onAppear { SolidAssetView.prepare() }
        if let flight {
            spinning.modifier(
                ConfirmationAssetLift(flight: flight, index: index, isAttachment: false, turns: turns,
                                      cornerRadius: cornerRadius, picture: picture)
            )
        } else {
            spinning
        }
    }
}

/// Tells the flight where the asset stands, outside its spin, and hides it once a copy flies on in its place
private struct ConfirmationAssetLift: ViewModifier {
    @ObservedObject var flight: ConfirmationAssetFlight
    let index: Int
    let isAttachment: Bool
    var turns: Double = 0
    var cornerRadius: CGFloat?
    var picture: ConfirmationAssetPicture?

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .named(ConfirmationAssetFlight.coordinateSpace)) }) {
                if isAttachment {
                    flight.attachments[index] = $0
                } else {
                    flight.frames[index] = $0
                    flight.cornerRadii[index] = cornerRadius
                    flight.turns[index] = turns
                    flight.pictures[index] = picture
                }
            }
            // A stock's corners change in place once its round artwork loads
            .onChange(of: cornerRadius) { cornerRadius in
                if !isAttachment { flight.cornerRadii[index] = cornerRadius }
            }
            .opacity(isHidden ? 0 : 1)
    }

    private var isHidden: Bool {
        isAttachment ? flight.areAttachmentsLifted : flight.isLifted || flight.solids.contains(index)
    }
}

/// The top of a confirmation above the passcode, as a dapp's transfer has it: an icon, a large title, and a line under
/// it, such as where the assets go
public struct ConfirmationHero<Icon: View, Title: View, Caption: View>: View {
    private let icon: Icon
    private let title: Title
    private let caption: Caption

    public init(
        @ViewBuilder icon: () -> Icon,
        @ViewBuilder title: () -> Title,
        @ViewBuilder caption: () -> Caption
    ) {
        self.icon = icon()
        self.title = title()
        self.caption = caption()
    }

    public var body: some View {
        VStack(spacing: 16) {
            icon
                .zIndex(1)
            VStack(spacing: 12) {
                title
                    .frame(minHeight: 42)
                caption
            }
        }
        .frame(maxWidth: .infinity)
        .frame(minHeight: 172)
        .padding(.horizontal, 16)
        .padding(.vertical, 33)
        .multilineTextAlignment(.center)
    }
}

public extension ConfirmationHero where Caption == EmptyView {
    init(@ViewBuilder icon: () -> Icon, @ViewBuilder title: () -> Title) {
        self.init(icon: icon, title: title, caption: { EmptyView() })
    }
}

/// The assets an action moves at 80 pt: one alone, Gram as Telegram's diamond, and up to ten overlapping, each ringed
/// in the sheet's background and closer together when there are more than three
public struct ConfirmationAssetIcons: View {
    private static let size: CGFloat = 80
    /// The ring of the sheet's color around each of several assets, which sets one apart from the one under it
    static let ringWidth: CGFloat = 2

    private let assets: [ConfirmationAsset]
    @ObservedObject private var stockArtworkShapes = StockArtworkShapes.shared

    public init(_ assets: [ConfirmationAsset]) {
        self.assets = Array(assets.prefix(10))
    }

    public var body: some View {
        GeometryReader { geometry in
            let preferredStep: CGFloat = assets.count > 3 ? 28 : 56
            let step = min(preferredStep, max(0, (geometry.size.width - Self.size) / CGFloat(max(assets.count - 1, 1))))
            HStack(spacing: step - Self.size) {
                ForEach(assets.indices, id: \.self) { index in
                    makeIcon(assets[index], allowsDiamond: assets.count == 1)
                        .accessibilityHidden(!(assets.count == 1 && isDiamond(assets[index])))
                        .overlay {
                            if assets.count > 1 {
                                RoundedRectangle(cornerRadius: getCornerRadius(for: assets[index]),
                                                 style: getCornerStyle(for: assets[index]))
                                    .strokeBorder(Color.air.sheetBackground, lineWidth: Self.ringWidth)
                            }
                        }
                        .confirmationAssetSpin(turns: isNft(assets[index]) ? 1 : 3, index: index,
                                               cornerRadius: getCornerRadius(for: assets[index]),
                                               picture: makePicture(of: assets[index]))
                }
            }
            .frame(maxWidth: .infinity)
        }
        .frame(height: Self.size)
    }

    /// An asset of several drawn alone as the row shows it, ringed in the sheet's color, so that it can turn as a solid
    /// without the one over it: a token from its icon in the header, and an NFT from its picture, filling its square
    /// with its corners rounded, or its ring alone while the picture hasn't come, as the row shows it then
    private func makePicture(of asset: ConfirmationAsset) -> ConfirmationAssetPicture? {
        guard assets.count > 1 else { return nil }
        let (size, ringWidth, cornerRadius) = (Self.size, Self.ringWidth, getCornerRadius(for: asset))
        let isRound = getCornerStyle(for: asset) == .circular
        return { header, frame in
            let bounds = CGRect(x: 0, y: 0, width: size, height: size)
            let drawAsset: () -> Void
            switch asset {
            case .token:
                guard let icon = Self.findIcon(in: header, at: frame) else { return nil }
                drawAsset = { icon.drawHierarchy(in: bounds, afterScreenUpdates: false) }
            case .nft(let nft):
                let loaded: UIImage?
                if let nft {
                    loaded = NftImage.getLoadedImage(of: nft)
                } else {
                    loaded = UIImage.airBundle("NoNftImage2")
                }
                guard let image = loaded, image.size.width > 0, image.size.height > 0 else {
                    drawAsset = {}
                    break
                }
                drawAsset = {
                    UIBezierPath(roundedRect: bounds, cornerRadius: cornerRadius).addClip()
                    let scale = max(size / image.size.width, size / image.size.height)
                    let drawn = CGSize(width: image.size.width * scale, height: image.size.height * scale)
                    image.draw(in: CGRect(x: (size - drawn.width) / 2, y: (size - drawn.height) / 2,
                                          width: drawn.width, height: drawn.height))
                }
            }
            let format = UIGraphicsImageRendererFormat(for: header.traitCollection)
            format.opaque = false
            return UIGraphicsImageRenderer(bounds: bounds, format: format).image { _ in
                drawAsset()
                let inside = bounds.insetBy(dx: ringWidth / 2, dy: ringWidth / 2)
                let ring = isRound
                    ? UIBezierPath(ovalIn: inside)
                    : UIBezierPath(roundedRect: inside, cornerRadius: cornerRadius - ringWidth / 2)
                ring.lineWidth = ringWidth
                UIColor.air.sheetBackground.resolvedColor(with: header.traitCollection).setStroke()
                ring.stroke()
            }
        }
    }

    /// A token's icon in the header at `frame`, its own view, which draws alone
    private static func findIcon(in header: UIView, at frame: CGRect) -> IconView? {
        var views = header.subviews
        while !views.isEmpty {
            let view = views.removeFirst()
            if let icon = view as? IconView, !icon.isHidden {
                let place = icon.convert(icon.bounds, to: header)
                if abs(place.midX - frame.midX) < 1, abs(place.midY - frame.midY) < 1,
                   abs(place.width - frame.width) < 1 {
                    return icon
                }
            }
            views += view.subviews
        }
        return nil
    }

    private func isNft(_ asset: ConfirmationAsset) -> Bool {
        if case .nft = asset { return true }
        return false
    }

    private func isDiamond(_ asset: ConfirmationAsset) -> Bool {
        if case .token(let token) = asset { return TokenHeroView.showsDiamond(for: token) }
        return false
    }

    @ViewBuilder
    private func makeIcon(_ asset: ConfirmationAsset, allowsDiamond: Bool) -> some View {
        switch asset {
        case .token(let token):
            TokenHeroView(token: token, size: Self.size, shouldShowChain: false, allowsDiamond: allowsDiamond)
        case .nft(let nft):
            ConfirmationNftImage(nft: nft)
                .frame(width: Self.size, height: Self.size)
                .clipShape(.rect(cornerRadius: getCornerRadius(for: asset)))
        }
    }

    /// Round for a token, a stock's tile where its icon shows one, and rounded by 16 pt for an NFT, so the asset keeps
    /// its shape as it flies into the toast
    private func getCornerRadius(for asset: ConfirmationAsset) -> CGFloat {
        switch asset {
        case .token(let token):
            stockArtworkShapes.showsTile(token) ? Self.size * stockTokenCornerRadiusRatio : Self.size / 2
        case .nft: 16
        }
    }

    private func getCornerStyle(for asset: ConfirmationAsset) -> RoundedCornerStyle {
        if case .token(let token) = asset, !stockArtworkShapes.showsTile(token) { return .circular }
        return .continuous
    }
}

/// An NFT's picture filling a square, or the picture of a missing one
struct ConfirmationNftImage: View {
    let nft: ApiNft?

    var body: some View {
        if let nft {
            NftImage(nft: nft, animateIfPossible: false, contentMode: .fill)
        } else {
            Image.airBundle("NoNftImage2")
                .resizable()
                .scaledToFill()
        }
    }
}

/// A confirmation's large title: in full, or with `emphasized` set off in it and the rest smaller in gray, as the
/// count in "2 transfers"
public struct ConfirmationTitle: View {
    private let title: String
    private let emphasized: String?

    public init(_ title: String, emphasized: String? = nil) {
        self.title = title
        self.emphasized = emphasized
    }

    /// An NFT's name, with its number after "#" in gray
    public init(nftName name: String) {
        let suffixRange = name.range(of: #"\s+#[0-9]+$"#, options: .regularExpression)
        self.init(name, emphasized: suffixRange.map { String(name[..<$0.lowerBound]) })
    }

    public var body: some View {
        var attributed = AttributedString(title)
        attributed.font = .system(size: emphasized == nil ? 30 : 24, weight: .bold)
        attributed.foregroundColor = emphasized == nil ? Color.primary : Color.air.secondaryLabel
        if let emphasized, let range = attributed.range(of: emphasized) {
            attributed[range].font = .system(size: 30, weight: .bold)
            attributed[range].foregroundColor = .primary
        }
        return Text(attributed)
            .lineLimit(2)
            .minimumScaleFactor(0.7)
    }
}

/// An amount as a confirmation's large title, its fraction and symbol in gray
public struct ConfirmationAmountTitle: View {
    private let amount: TokenAmount
    private let shouldShowPlus: Bool
    private let shouldShowMinus: Bool
    private let preset: AdaptivePreset<ApiToken>?

    public init(_ amount: TokenAmount, shouldShowPlus: Bool = false, shouldShowMinus: Bool = false, preset: AdaptivePreset<ApiToken>? = .defaultAdaptive) {
        self.amount = amount
        self.shouldShowPlus = shouldShowPlus
        self.shouldShowMinus = shouldShowMinus
        self.preset = preset
    }

    public var body: some View {
        AmountText(
            amount: amount,
            format: .init(preset: preset, showPlus: shouldShowPlus, showMinus: shouldShowMinus, roundHalfUp: false),
            integerFont: .compactRounded(ofSize: 34, weight: .bold),
            fractionFont: .compactRounded(ofSize: 28, weight: .bold),
            symbolFont: .compactRounded(ofSize: 28, weight: .bold),
            integerColor: .label,
            fractionColor: .air.secondaryLabel,
            symbolColor: .air.secondaryLabel
        )
        .lineLimit(1)
        .minimumScaleFactor(0.6)
    }
}
