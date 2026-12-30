import Foundation
import GraphKit
import UIKit
import WalletContext

extension CompactLineChartMarkerDetails {
    init(timestamp: TimeInterval, title: String, amount: String, amountColor: UIColor, isAmountHidden: Bool) {
        self.init(
            timestamp: timestamp,
            title: title,
            value: isAmountHidden ? "***" : amount,
            valueColor: isAmountHidden ? .air.secondaryLabel : amountColor
        )
    }
}
