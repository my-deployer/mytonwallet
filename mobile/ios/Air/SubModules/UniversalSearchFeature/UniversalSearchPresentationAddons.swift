import Foundation
import UniversalSearchCore
import WalletContext

/// How an add-on's items read in universal search, in a section of their own
public struct UniversalSearchPresentationAddon: Sendable {
    public let sectionID: SearchSectionID
    public let sectionTitle: @MainActor @Sendable () -> String
    public let resolve: @MainActor @Sendable (SearchDocument, UniversalSearchContext) -> UniversalSearchResolvedResult?
    public let makeSectionFooter: @MainActor @Sendable (String) -> UniversalSearchResolvedResult?
    /// Index again when what the sources read changes; the token the closure returns keeps the observation
    public let observeSources: @MainActor @Sendable (@escaping @MainActor ([SearchSourceID]) -> Void) -> AnyObject?
    /// Reads what the sources show, if its own screens have not kept it current
    public let searchDidOpen: @MainActor @Sendable () -> Void

    public init(
        sectionID: SearchSectionID,
        sectionTitle: @escaping @MainActor @Sendable () -> String,
        resolve: @escaping @MainActor @Sendable (SearchDocument, UniversalSearchContext) -> UniversalSearchResolvedResult?,
        makeSectionFooter: @escaping @MainActor @Sendable (String) -> UniversalSearchResolvedResult?,
        observeSources: @escaping @MainActor @Sendable (@escaping @MainActor ([SearchSourceID]) -> Void) -> AnyObject?,
        searchDidOpen: @escaping @MainActor @Sendable () -> Void
    ) {
        self.sectionID = sectionID
        self.sectionTitle = sectionTitle
        self.resolve = resolve
        self.makeSectionFooter = makeSectionFooter
        self.observeSources = observeSources
        self.searchDidOpen = searchDidOpen
    }
}

public enum UniversalSearchPresentationAddons {
    public static let hooks = AddonHooks<UniversalSearchPresentationAddon>()

    static func addon(for sectionID: SearchSectionID?) -> UniversalSearchPresentationAddon? {
        hooks.all.first { $0.sectionID == sectionID }
    }
}
