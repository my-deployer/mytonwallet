import UIComponents
import UIKit
import WalletContext
import WalletCore

@MainActor public enum PerpsOnboarding {
    public static let bannerID = "perps-onboarding"

    /// The stories. The finale shows the day's change of its markets from `store`, and a market tapped there closes the
    /// stories and then opens through `onOpenMarket` with its asset ID, as View Markets leaves the stories.
    public static func makeViewController(store: PerpsStore? = nil,
                                          onOpenMarket: @escaping (String) -> Void = { _ in }) -> StoriesViewController {
        let link = PerpsOnboardingLink()
        let controller = StoriesViewController(pages: pages(store: store) { [link] assetId in
            link.controller?.close { onOpenMarket(assetId) }
        })
        link.controller = controller
        controller.preferredContentSize = CGSize(width: PERPS_STORY_WIDTH, height: 874)
        return controller
    }

    /// The seven stories, drawn natively, so they need nothing from the network but the finale's market data
    static func pages(store: PerpsStore? = nil, onSelectMarket: @escaping (String) -> Void = { _ in }) -> [StoryPage] {
        PerpsStoryKind.allCases.map { kind in
            let name = "PerpsStory" + kind.rawValue.capitalized
            let isFinale = kind == .finale
            let body = switch kind {
            case .leverage: PerpsStoryLeverageScene.body()
            case .finale: L10n.perpsstoryfinalebody(appName: APP_NAME)
            default: lang(name + "Body")
            }
            return StoryPage(id: kind.rawValue, title: lang(name + "Title"), body: body,
                             buttonTitle: isFinale ? lang("PerpsStoryViewMarkets") : nil, duration: PERPS_STORY_DURATION,
                             makeScene: { makeScene(kind, store: store, onSelectMarket: onSelectMarket) })
        }
    }

    private static func makeScene(_ kind: PerpsStoryKind, store: PerpsStore?, onSelectMarket: @escaping (String) -> Void) -> any StoryScene {
        switch kind {
        case .intro: PerpsStoryIntroScene()
        case .long: PerpsStoryDirectionScene(isLong: true)
        case .short: PerpsStoryDirectionScene(isLong: false)
        case .leverage: PerpsStoryLeverageScene()
        case .liquidation: PerpsStoryLiquidationScene()
        case .funding: PerpsStoryFundingScene()
        case .finale: PerpsStoryFinaleScene(store: store, onSelectMarket: onSelectMarket)
        }
    }
}

/// The stories a finale market closes, which their own pages can't hold strongly
@MainActor private final class PerpsOnboardingLink {
    weak var controller: StoriesViewController?
}
