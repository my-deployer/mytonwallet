import SwiftUI
import UIKit

private let PICTURE_SIZE = CGSize(width: 360, height: 640)
private let PICTURE_SCALE = 1080 / PICTURE_SIZE.width
/// The room for the artwork over a title and for one over the logo alone
private let TITLED_ROOM: ClosedRange<CGFloat> = 32...508
private let SIGNED_ROOM: ClosedRange<CGFloat> = 44...568
/// How large the artwork is over a title, and how much higher than in the middle of its room
private let ARTWORK_SHARE: CGFloat = 0.84
private let ARTWORK_LIFT: CGFloat = 18
/// The number stands closer to its small title than on the pages and further from the text under it
private let LABEL_GAP: Float = 39.5
private let NUMBER_GAP: CGFloat = 25
/// Between the title and the logo under it
private let SIGNATURE_GAP: CGFloat = 24
private let TITLE_OPACITY = 0.88
private let SIGNATURE_SIDE: CGFloat = 20
/// Every artwork has come to rest by then, and the fireworks of the first page and the last one are open
private let PICTURE_TIME: TimeInterval = 5

/// A page of the recap as a picture to share, in the proportions of a story: its artwork and text without the player around them
@MainActor struct YearRecapPicture {
    enum Footer {
        /// Over the app's logo
        case title(String)
        /// The app's logo alone
        case signature
    }

    /// What the picture shows, for VoiceOver
    let name: String
    let footer: Footer
    let makeArtwork: @MainActor (GlassRenderer) -> (any GlassArtwork)?

    /// 1080 × 1920 pixels
    func render(with renderer: GlassRenderer) async -> UIImage? {
        guard let artwork = makeArtwork(renderer) else { return nil }
        await artwork.load()
        let (room, share, lift): (ClosedRange<CGFloat>, CGFloat, CGFloat) = switch footer {
        case .title: (TITLED_ROOM, ARTWORK_SHARE, ARTWORK_LIFT)
        case .signature: (SIGNED_ROOM, 1, 0)
        }
        let area = CGRect(x: 0, y: room.lowerBound, width: PICTURE_SIZE.width, height: room.upperBound - room.lowerBound)
        let board = GlassBoard(in: area, on: PICTURE_SIZE, hasCopy: false, share: share, lift: lift, numberGap: NUMBER_GAP, labelGap: LABEL_GAP)
        let frame = artwork.frame(at: GlassMoment(time: PICTURE_TIME), on: board)
        guard let backdrop = renderer.image(of: frame, on: board.stage(), scale: board.scale * PICTURE_SCALE) else { return nil }
        let logo = YearRecapStudio.logo(side: SIGNATURE_SIDE * PICTURE_SCALE)
        let picture = ImageRenderer(content: YearRecapPictureView(artwork: backdrop, footer: footer, logo: logo))
        picture.scale = PICTURE_SCALE
        picture.isOpaque = true
        return picture.uiImage
    }
}

private struct YearRecapPictureView: View {
    let artwork: CGImage
    let footer: YearRecapPicture.Footer
    let logo: CGImage?

    var body: some View {
        content
            .padding(.horizontal, 24)
            .padding(.bottom, 26)
            .frame(width: PICTURE_SIZE.width, height: PICTURE_SIZE.height, alignment: .bottom)
            .background { Image(decorative: artwork, scale: PICTURE_SCALE) }
            .environment(\.layoutDirection, .leftToRight)
            .environment(\.colorScheme, .light)
    }

    @ViewBuilder private var content: some View {
        switch footer {
        case .title(let title):
            VStack(spacing: SIGNATURE_GAP) {
                Text(title)
                    .font(Font(YearRecapFont.font(ofSize: 24, weight: .semibold)))
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .minimumScaleFactor(0.7)
                    .foregroundStyle(.white.opacity(TITLE_OPACITY))
                signature
            }
        case .signature:
            signature
        }
    }

    @ViewBuilder private var signature: some View {
        if let logo { YearRecapSignature(logo: logo, side: SIGNATURE_SIDE) }
    }
}
