import UIComponents
import WalletContext
import WalletCore
import UIKit
import SwiftUI
import Perception

/**
 Offers the other chains of Ledger to the accounts just imported from the device. A Ledger app holds one chain, so each
 chain is added on its own, after the user opens its app, and the user picks the chain's wallet for each account.
 */
final class LedgerAddNetworksVC: WViewController, WalletCoreData.EventsObserver {
    override var maxContentWidth: CGFloat? { 560 }

    private let model: LedgerAddNetworksModel

    init(importedChain: ApiChain, accountIds: [String], onContinue: @escaping @MainActor () -> Void) {
        self.model = LedgerAddNetworksModel(importedChain: importedChain, accountIds: accountIds, onContinue: onContinue)
        super.init(nibName: nil, bundle: nil)
        title = lang("Add more networks?")
        // The wallets are imported: the screens of the import are behind
        navigationItem.hidesBackButton = true
    }

    @MainActor required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        model.onAdd = { [weak self] row in self?.addChain(row) }
        _ = addHostingController(LedgerAddNetworksView(model: model), constraints: .fill)
        view.backgroundColor = .air.sheetBackground
        WalletCoreData.add(eventObserver: self)
    }

    func walletCore(event: WalletCoreData.Event) {
        if case .configChanged = event { model.updateAvailableChains() }
    }

    private func addChain(_ row: LedgerAddNetworksModel.Row) {
        model.updateAvailableChains()
        guard model.rows.contains(where: { $0.id == row.id }) else { return }
        let addChainModel = LedgerAddAccountModel(mode: .addChain(accountId: row.accountId, chain: row.chain))
        let connectVC = LedgerAddAccountVC(model: addChainModel)
        connectVC.onDone = { [weak self] _ in
            guard let self else { return }
            model.markAdded(row)
            navigationController?.popToViewController(self, animated: true)
        }
        navigationController?.pushViewController(connectVC, animated: true)
    }
}

@MainActor
@Perceptible
final class LedgerAddNetworksModel {
    struct Row: Identifiable {
        var chain: ApiChain
        var accountId: String
        /// Names the account when several were imported
        var accountName: String?
        var isAdded: Bool

        var id: String { "\(chain.rawValue)-\(accountId)" }
    }

    let importedChain: ApiChain
    /// The chains the backend lets the user add now, and those already added
    var rows: [Row] { allRows.filter { $0.isAdded || availableChains.contains($0.chain) } }
    private var allRows: [Row]
    private var availableChains = ApiChain.availableLedgerChains
    @PerceptionIgnored
    let onContinue: @MainActor () -> Void
    @PerceptionIgnored
    var onAdd: (@MainActor (Row) -> Void)?

    init(importedChain: ApiChain, accountIds: [String], onContinue: @escaping @MainActor () -> Void) {
        self.importedChain = importedChain
        self.onContinue = onContinue
        allRows = ApiChain.ledgerChains.filter { $0 != importedChain }.flatMap { chain in
            accountIds.map { accountId in
                let account = AccountStore.get(accountId: accountId)
                return Row(
                    chain: chain,
                    accountId: accountId,
                    accountName: accountIds.count > 1 ? account.displayName : nil,
                    isAdded: account.supports(chain: chain)
                )
            }
        }
    }

    func markAdded(_ row: Row) {
        guard let index = allRows.firstIndex(where: { $0.id == row.id }) else { return }
        allRows[index].isAdded = true
    }

    func updateAvailableChains() {
        availableChains = ApiChain.availableLedgerChains
    }
}

private struct LedgerAddNetworksView: View {
    var model: LedgerAddNetworksModel

    @State private var isContinuing = false

    var body: some View {
        WithPerceptionTracking {
            InsetList {
                Text(L10n.chainIsAddedYouCanAlsoAddOtherNetworksOfThisLedgerEachOneAsksYouToOpenItsAppOnTheDevice(
                    chain: model.importedChain.title
                ))
                .textStyle(.footnote)
                .foregroundStyle(Color.air.secondaryLabel)
                .padding(.horizontal, 32)
                .frame(maxWidth: .infinity, alignment: .leading)

                InsetSection {
                    ForEach(model.rows) { row in
                        NetworkRow(row: row) {
                            model.onAdd?(row)
                        }
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                Button(action: onContinue) {
                    Text(lang("Continue"))
                }
                .buttonStyle(.airPrimary)
                .accessibilityIdentifier("ledger_add_networks_continue")
                .padding(.horizontal, 32)
                .padding(.vertical, 32)
                .environment(\.isLoading, isContinuing)
            }
        }
    }

    private func onContinue() {
        guard !isContinuing else { return }
        isContinuing = true
        model.onContinue()
    }
}

private struct NetworkRow: View {
    var row: LedgerAddNetworksModel.Row
    var onAdd: () -> Void

    var body: some View {
        InsetButtonCell(horizontalPadding: 16, verticalPadding: 10, action: onAdd) {
            HStack(spacing: 12) {
                Image(uiImage: row.chain.image)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 36, height: 36)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(row.chain.title)
                        .textStyle(.body)
                        .foregroundStyle(Color.air.primaryLabel)
                    if let accountName = row.accountName {
                        Text(accountName)
                            .textStyle(.footnote)
                            .foregroundStyle(Color.air.secondaryLabel)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Text(row.isAdded ? lang("Added") : lang("Add"))
                    .textStyle(.body)
                    .foregroundStyle(row.isAdded ? Color.air.secondaryLabel : Color.accentColor)
            }
        }
        .allowsHitTesting(!row.isAdded)
        .accessibilityIdentifier("ledger_add_networks_row")
    }
}
