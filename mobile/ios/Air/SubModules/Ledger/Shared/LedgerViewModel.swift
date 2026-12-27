
import WalletContext
import SwiftUI
import Perception

@MainActor
@Perceptible
public final class LedgerViewModel {
    
    public struct Step: Equatable, Identifiable {
        public var id: StepId
        public var title: String
        public var status: StepStatus
        public var subtitle: String?
        
        init(id: StepId, title: String, status: StepStatus, subtitle: String? = nil) {
            self.id = id
            self.title = title
            self.status = status
            self.subtitle = subtitle
        }
    }
    
    internal(set) public var steps: [Step] = []
    internal(set) public var showBack: Bool = true
    internal(set) public var backEnabled: Bool = true
    internal(set) public var showRetry: Bool = false
    internal(set) public var retryEnabled: Bool = true
    internal(set) public var exitButtonTitle: String = lang("Cancel")
 
    @PerceptionIgnored
    internal(set) public var stop: () -> () = { }
    @PerceptionIgnored
    internal(set) public var restart: () -> () = { }
    @PerceptionIgnored
    internal(set) public var retryCurrentStep: () -> () = { }
    
    nonisolated init() {
    }
}
