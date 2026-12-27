import Perception
import SwiftNavigation
import SwiftUI
import UIKit
import UIComponents
import WalletContext
import WalletCore

/// How a swap route, or a Futures order paid through one, goes: the pair and its amounts, each hop with where it swaps and what it swapped, the status of the
/// hop it stands at, and what its banner offers, Continue for one that waits for the user and Retry for one that stopped.
/// It follows the route, and keeps showing it as it was once it is cleared, until it closes.
@MainActor
final class SwapRouteProgressVC: WViewController, OperationFollowingScreen {
    private let operationId: String
    private let presentation: SwapRouteProgressPresentation

    var followedOperationId: String? { operationId }

    init(operation: ApiOperation) {
        operationId = operation.id
        presentation = SwapRouteProgressPresentation(operation: operation)
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .air.sheetBackground
        navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .close, primaryAction: UIAction { [weak self] _ in
            self?.dismiss(animated: true)
        })
        _ = addHostingController(SwapRouteProgressView(
            presentation: presentation,
            onClose: { [weak self] in self?.dismiss(animated: true) },
            onRetry: { [weak self] in self?.retry() },
            onContinue: { [weak self] in self?.continueRoute() }
        ), constraints: .fill)
        navigationItem.title = presentation.data?.title
        // Reads only the store, as it writes what the screen shows
        observe { [weak self] in
            guard let self, let latest = OperationsStore.shared.operation(id: operationId) else { return }
            presentation.operation = latest
            navigationItem.title = OperationDisplayAdapter.make(latest)?.title
        }
    }

    /// The banner's Retry, once this screen has gone
    private func retry() {
        let id = operationId
        dismiss(animated: true) { AppActions.retryOperation(id: id) }
    }

    /// The banner's Continue, once this screen has gone
    private func continueRoute() {
        let id = operationId
        dismiss(animated: true) { AppActions.continueOperation(id: id) }
    }
}

@Perceptible @MainActor
final class SwapRouteProgressPresentation {
    var operation: ApiOperation

    init(operation: ApiOperation) {
        self.operation = operation
    }

    /// The hops' amounts hide as the pair's do, and follow at once when amounts are shown or hidden
    var data: OperationDisplayData? {
        OperationDisplayAdapter.make(operation, hidesAmounts: SensitiveData.isHidden)
    }
}

private struct SwapRouteProgressView: View {
    let presentation: SwapRouteProgressPresentation
    let onClose: () -> Void
    let onRetry: () -> Void
    let onContinue: () -> Void

    var body: some View {
        WithPerceptionTracking {
            let routedSwap = presentation.operation.routedSwap
            let data = presentation.data
            ScrollView {
                VStack(spacing: 16) {
                    if let amounts = makeSwapRouteAmounts(presentation.operation) {
                        SwapOverviewView(fromAmount: amounts.from, toAmount: amounts.to)
                            .padding(.vertical, 12)
                    }
                    if let data, data.steps.contains(where: { !$0.title.isEmpty }) {
                        InsetSection(addDividers: false, horizontalPadding: 0) {
                            OperationStepListView(data: data)
                                .padding(16)
                        }
                    }
                    if let routedSwap {
                        InsetSection(horizontalPadding: 0) {
                            InsetDetailCell {
                                Text(lang("Minimum Received"))
                                    .foregroundStyle(Color.air.secondaryLabel)
                            } value: {
                                Text(verbatim: PerpsFormatting.quantity(routedSwap.toMinAmount, symbol: routedSwap.to.symbol))
                                    .textStyle(.body, content: .technical, scaling: .dynamic)
                                    .sensitiveDataInPlace(cols: 10, rows: 2, cellSize: 9, theme: .adaptive, cornerRadius: 5)
                            }
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                HStack(spacing: 12) {
                    Button(lang("Close"), action: onClose)
                        .buttonStyle(WUIButtonStyle(style: .secondary))
                    // One that may have gone through is not offered again, as on its banner
                    if let data, data.phase == .failed, !data.isOutcomeUnknown {
                        Button(lang("Retry"), action: onRetry)
                            .buttonStyle(WUIButtonStyle(style: .primary))
                    } else if let data, data.phase == .needsAction, let actionTitle = data.actionTitle {
                        Button(actionTitle, action: onContinue)
                            .buttonStyle(WUIButtonStyle(style: .primary))
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 16)
            }
        }
    }
}
