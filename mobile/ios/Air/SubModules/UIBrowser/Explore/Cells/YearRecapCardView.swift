import Perception
import SwiftUI
import UIComponents
import UIHome
import WalletContext

/// The year is drawn on its picture, so a year without a picture has no card
private let PICTURE_BY_YEAR = [2026: "YearRecap2026"]
private let SHADOW = ViewShadowStyle.medium

struct ExploreYearRecap: Equatable {
    let year: Int
    let picture: String

    init?(year: Int?) {
        guard let year, let picture = PICTURE_BY_YEAR[year] else { return nil }
        self.year = year
        self.picture = picture
    }
}

/// Stands before the featured sites, looks as they do and opens the stories out of itself
struct ExploreYearRecapCardView: View {
    let recap: ExploreYearRecap
    let onTap: @MainActor (StoriesPresentationSource?) -> Void
    @State private var storiesAnchor = YearRecapStoriesAnchor(cornerRadius: ExploreFeaturedCard.cornerRadius)

    var body: some View {
        WithPerceptionTracking {
            let isHidden = storiesAnchor.isBannerHidden
            VStack {
                Spacer()
                HStack(spacing: 0) {
                    ExploreFeaturedCardText(title: L10n.yearRecapBannerTitle(year: String(recap.year)), text: lang("$year_recap_banner_text"))
                    Spacer()
                }
                // As high as beside a site's icon, so that the texts of the cards stand on one line
                .frame(minHeight: ExploreFeaturedCard.iconSide)
                .padding(ExploreFeaturedCard.footerInsets)
                // The pictures of the sites come with this shade in them
                .background { LinearGradient(colors: [.clear, .black.opacity(0.5)], startPoint: .top, endPoint: .bottom) }
            }
            .background { Image.airBundle(recap.picture).resizable().aspectRatio(contentMode: .fill) }
            // Has no pressed look, as the stories fly with a picture of the card taken right at the tap
            .onTap(isPressedBinding: .constant(false)) { onTap(storiesAnchor.source) }
            .accessibilityIdentifier("explore_year_recap_card")
            .clipShape(RoundedRectangle(cornerRadius: ExploreFeaturedCard.cornerRadius))
            .opacity(isHidden ? 0 : 1)
            .animation(nil, value: isHidden)
            // The stories land without a shadow, so the card grows its own once they are in its place
            .shadow(color: SHADOW.color.opacity(isHidden ? 0 : 1), radius: SHADOW.blurRadius, x: SHADOW.offset.dx, y: SHADOW.offset.dy)
            .animation(.easeOut(duration: 0.2), value: isHidden)
            .background { YearRecapStoriesAnchorView(anchor: storiesAnchor) }
        }
    }
}
