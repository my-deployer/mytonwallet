import CoreMotion
import Testing
import UIKit
import WalletCore
@testable import UIComponents

@MainActor
struct CardMotionPresetTests {
    @Test func defaultCardsUseTheirOwnBrandProfiles() {
        let mywallet = CardMotionPreset.home(nft: nil, artwork: .mywallet)
        let gramwallet = CardMotionPreset.home(nft: nil, artwork: .gramwallet)
        #expect(!mywallet.shineEnabled)
        #expect(mywallet.materialIntensity == 0.28)
        #expect(gramwallet.shineEnabled)
        #expect(gramwallet.gramwalletReflectionMode == .telegramV2)
        #expect(gramwallet.gramwalletV2MaxRotation == 180)
        #expect(gramwallet.gramwalletStarSizeIn < 1.01)
        #expect(gramwallet.gramwalletStarSizeOut < 0.51)
        #expect(gramwallet.materialIntensity == 0)
        #expect(gramwallet.materialDepth > 3)
    }

    @Test func customProfilesFollowNftMetadataInBothBrands() {
        for (type, expected) in [(ApiMyWalletCardType.standard, CardMotionPreset.standard),
                                 (.silver, .silver), (.gold, .gold),
                                 (.platinum, .platinum), (.black, .black)] {
            for artwork in [CardSurfaceConfiguration.DefaultArtwork.mywallet, .gramwallet] {
                for textType in [ApiMyWalletCardTextType.light, .dark] {
                    var nft = ApiNft.sampleMyWalletCard
                    nft.metadata?.mtwCardType = type
                    nft.metadata?.mtwCardTextType = textType
                    let preset = CardMotionPreset.home(nft: nft, artwork: artwork)
                    #expect(preset == expected)
                    #expect(!preset.shineEnabled)
                    #expect(preset.borderShine)
                }
            }
        }
    }

    @Test func playLockRestoresBothScrollDirectionsAndOriginalDisabledState() {
        let vertical = UIScrollView()
        let horizontal = UIScrollView()
        let disabled = UIScrollView()
        let disabledPan = UIScrollView()
        let card = UIView()
        disabled.isScrollEnabled = false
        disabledPan.panGestureRecognizer.isEnabled = false
        vertical.addSubview(horizontal)
        horizontal.addSubview(disabled)
        disabled.addSubview(disabledPan)
        disabledPan.addSubview(card)
        let lock = CardScrollLock()
        lock.lock(above: card)
        lock.lock(above: card)
        #expect(!vertical.panGestureRecognizer.isEnabled && !horizontal.panGestureRecognizer.isEnabled)
        #expect(vertical.isScrollEnabled && horizontal.isScrollEnabled)
        #expect(!disabled.isScrollEnabled)
        lock.unlock()
        lock.unlock()
        #expect(vertical.isScrollEnabled && horizontal.isScrollEnabled)
        #expect(vertical.panGestureRecognizer.isEnabled && horizontal.panGestureRecognizer.isEnabled)
        #expect(!disabled.isScrollEnabled)
        #expect(disabledPan.isScrollEnabled && !disabledPan.panGestureRecognizer.isEnabled)
    }

    @Test func shineOffStillAllowsIndependentMaterialAndTouchInput() {
        let view = UIView(frame: CGRect(x: 0, y: 0, width: 370, height: 215))
        let driver = CardSurfaceMotionDriver(cardView: view) { _ in }
        CardMotionPreset.mywalletDefault.configure(driver, surface: .mywallet)
        #expect(!driver.shineEnabled)
        #expect(driver.borderShineEnabled)
        #expect(driver.touchSpotEnabled)
        #expect(driver.touchSpotGradualAppearance)
        #expect(driver.touchSpotAppearanceDelay == CardMotionPreset.mywalletDefault.holdDelay)
    }
}
