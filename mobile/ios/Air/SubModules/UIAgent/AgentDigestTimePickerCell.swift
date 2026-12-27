import UIComponents
import UIKit
import WalletContext

/// A separate list item lets the collection view insert the wheel without resizing the time row.
package final class AgentDigestTimePickerCell: UICollectionViewListCell, UIPickerViewDataSource, UIPickerViewDelegate {
    private let picker = UIPickerView()
    private weak var model: AgentDigestSettingsModel?

    override init(frame: CGRect) {
        super.init(frame: frame)
        picker.accessibilityIdentifier = "notifications_digest_time_picker"
        picker.dataSource = self
        picker.delegate = self
        contentView.addStretchedToBounds(subview: picker)
        let height = picker.heightAnchor.constraint(equalToConstant: 180)
        height.priority = UILayoutPriority(999)
        height.isActive = true
        var background = UIBackgroundConfiguration.listGroupedCell()
        background.backgroundColor = .air.groupedItem
        backgroundConfiguration = background
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    package func configure(model: AgentDigestSettingsModel) {
        self.model = model
        let time = model.digestTime
        for (component, value) in [time.hour, time.minute].enumerated() {
            guard let row = values(for: component).firstIndex(of: value), picker.selectedRow(inComponent: component) != row else { continue }
            picker.selectRow(row, inComponent: component, animated: window != nil)
        }
    }

    private func values(for component: Int) -> [Int] {
        component == 0 ? AgentDigestSettingsModel.hours : AgentDigestSettingsModel.minutes
    }

    package func numberOfComponents(in pickerView: UIPickerView) -> Int { 2 }

    package func pickerView(_ pickerView: UIPickerView, numberOfRowsInComponent component: Int) -> Int {
        values(for: component).count
    }

    package func pickerView(_ pickerView: UIPickerView, titleForRow row: Int, forComponent component: Int) -> String? {
        AgentDigestSettingsModel.formatWheelValue(values(for: component)[row])
    }

    package func pickerView(_ pickerView: UIPickerView, widthForComponent component: Int) -> CGFloat { 64 }

    package func pickerView(_ pickerView: UIPickerView, didSelectRow row: Int, inComponent component: Int) {
        guard let model else { return }
        let value = values(for: component)[row]
        Task {
            if component == 0 {
                await model.selectHour(value)
            } else {
                await model.selectMinute(value)
            }
        }
    }
}
