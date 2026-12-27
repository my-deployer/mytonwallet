import CoreText
import UIKit
import WalletContext

/// The tag of a variable font's weight, "wght"
private let WEIGHT_AXIS = 0x7767_6874
private let WEIGHTS: [UIFont.Weight: Int] = [.regular: 400, .medium: 500, .semibold: 600, .bold: 700]

/// Google Sans, which the texts of the recap's pages and pictures are set in, all but the large numbers. Its files hold Latin and
/// Cyrillic letters, with lines as high as the system font's. A language with other letters, such as Polish or Thai, has the system
/// font instead, so that no word is set in two fonts.
@MainActor enum YearRecapFont {
    private static let files: [CTFontDescriptor] = {
        let files = ["GoogleSans-Latin", "GoogleSans-Cyrillic"].compactMap { name in
            AirBundle.url(forResource: name, withExtension: "ttf")
                .flatMap { CTFontManagerCreateFontDescriptorsFromURL($0 as CFURL) as? [CTFontDescriptor] }?.first
        }
        let letters = files.reduce(into: CharacterSet()) { $0.formUnion(CTFontCopyCharacterSet(CTFontCreateWithFontDescriptor($1, 0, nil)) as CharacterSet) }
        return letters.isSuperset(of: LocalizationSupport.shared.locale.exemplarCharacterSet ?? []) ? files : []
    }()

    static func font(ofSize size: CGFloat, weight: UIFont.Weight) -> UIFont {
        let system = UIFont.systemFont(ofSize: size, weight: weight)
        let faces = files.map {
            CTFontDescriptorCreateCopyWithAttributes($0, [kCTFontVariationAttribute: [WEIGHT_AXIS: WEIGHTS[weight] ?? 400]] as CFDictionary)
        }
        guard let latin = faces.first else { return system }
        let others = faces.dropFirst() + [system.fontDescriptor as CTFontDescriptor]
        let descriptor = CTFontDescriptorCreateCopyWithAttributes(latin, [kCTFontCascadeListAttribute: Array(others)] as CFDictionary)
        return CTFontCreateWithFontDescriptor(descriptor, size, nil) as UIFont
    }
}
