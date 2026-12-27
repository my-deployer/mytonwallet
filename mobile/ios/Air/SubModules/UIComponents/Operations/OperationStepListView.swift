import SwiftUI
import UIKit
import WalletContext

private let DOT_COLUMN_WIDTH: CGFloat = 22
private let ROW_SPACING: CGFloat = 18
private let LINE_WIDTH: CGFloat = 2

/// The plan of a long operation as a list of the steps its kind names, each with the dot its banner's rail shows. The step
/// the operation is at says how the operation stands, as the banner's status does.
public struct OperationStepListView: View {
    private let data: OperationDisplayData

    public init(data: OperationDisplayData) {
        self.data = data
    }

    public var body: some View {
        let rows = data.steps.filter { !$0.title.isEmpty }
        // None once the operation completed
        let stopId = data.steps.first { $0.state != .done }?.id
        let lineHeight = WTypography.uiFont(.body).lineHeight
        VStack(alignment: .leading, spacing: ROW_SPACING) {
            ForEach(Array(rows.enumerated()), id: \.element.id) { index, step in
                HStack(alignment: .top, spacing: 12) {
                    StepDot(state: step.state)
                        .frame(width: DOT_COLUMN_WIDTH, height: lineHeight)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: step.title)
                            .textStyle(.body)
                        if let detail = step.detail {
                            Text(verbatim: detail)
                                .textStyle(.subheadline)
                                .foregroundStyle(Color.air.secondaryLabel)
                        }
                        if step.id == stopId {
                            Text(verbatim: data.status)
                                .textStyle(.subheadline)
                                .foregroundStyle(statusStyle)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .background(alignment: .topLeading) {
                    if index + 1 < rows.count {
                        StepLine(upper: step.state, lower: rows[index + 1].state, lineHeight: lineHeight)
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    /// The color of the banner's status
    private var statusStyle: AnyShapeStyle {
        let phase = data.shownPhase
        return phase == .needsAction ? AnyShapeStyle(.tint) : AnyShapeStyle(Color(uiColor: OperationCardView.makeStatusColor(phase)))
    }
}

private struct StepDot: UIViewRepresentable {
    let state: OperationDisplayData.Step.State

    func makeUIView(context: Context) -> OperationStepDotView {
        OperationStepDotView()
    }

    func updateUIView(_ view: OperationStepDotView, context: Context) {
        view.state = state
    }
}

/// The line from a step's dot to the next one's, which stops at their edges so a ring stays empty. It is in the tint once
/// the upper step is done.
private struct StepLine: View {
    let upper: OperationDisplayData.Step.State
    let lower: OperationDisplayData.Step.State
    /// The first line of a row's title, which its dot centers on
    let lineHeight: CGFloat

    var body: some View {
        GeometryReader { geometry in
            let top = lineHeight / 2 + OperationStepDotView.Appearance(upper).diameter / 2
            let bottom = geometry.size.height + ROW_SPACING + lineHeight / 2 - OperationStepDotView.Appearance(lower).diameter / 2
            Rectangle()
                .fill(upper == .done ? AnyShapeStyle(.tint) : AnyShapeStyle(.tint.opacity(OperationStatusView.trackOpacity)))
                .frame(width: LINE_WIDTH, height: max(0, bottom - top))
                .padding(.top, top)
                .padding(.leading, (DOT_COLUMN_WIDTH - LINE_WIDTH) / 2)
        }
    }
}
