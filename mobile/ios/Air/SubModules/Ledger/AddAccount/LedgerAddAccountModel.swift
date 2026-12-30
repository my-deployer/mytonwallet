
import Foundation
import WalletContext
import WalletCore
import OrderedCollections
import SwiftUI
import UIKit
import UIComponents
import Perception

private let ledgerAddAccountStartSteps: OrderedDictionary<StepId, StepStatus> = [
    .connect: .current,
    .openApp: .none,
    .discoveringWallets: .hidden,
]
private let walletsBatchSize = 5
private let log = Log("LedgerAddAccountModel")

@MainActor
@Perceptible
public final class LedgerAddAccountModel: Sendable {

    public enum Mode: Sendable {
        /// Imports wallets of the device as accounts of the network
        case addAccount(network: ApiNetwork)
        /// Adds the device's wallet of the chain to a Ledger account that lacks the chain. The user picks one wallet,
        /// at first the one with the account's Ledger index.
        case addChain(accountId: String, chain: ApiChain)
    }

    struct DiscoveredWallet: Identifiable, Sendable {
        var info: ApiLedgerWalletInfo
        var balance: TokenAmount
        var status: Status

        /// A chain with several address types, such as Bitcoin, has a wallet of each at an index
        var id: String { info.wallet.address }
        var address: String { info.wallet.address }
        var index: Int { info.wallet.index }

        /// The address type of a chain with several, shown as the subwallets show their derivations
        var addressType: String? {
            guard let label = info.wallet.derivation?.label?.nilIfEmpty else { return nil }
            return label.prefix(1).uppercased() + label.dropFirst()
        }

        enum Status {
            case available, selected
        }
    }

    let mode: Mode
    /// The chain whose wallets the device gives
    private(set) var chain: ApiChain
    var discoveredWallets: [DiscoveredWallet] = []
    var isLoadingMore: Bool = false
    public private(set) var importedAccountIds: [String] = []

    @PerceptionIgnored
    private lazy var flow = LedgerFlowController(
        chain: chain,
        network: network,
        steps: ledgerAddAccountStartSteps,
        allowsCancellation: { true },
        onCancel: { [weak self] in self?.onCancel?() },
        performSteps: { [weak self] in
            guard let self else { return }
            try await self.performSteps()
        }
    )

    @PerceptionIgnored
    public var onDone: (@MainActor () -> Void)?
    @PerceptionIgnored
    public var onCancel: (@MainActor () -> Void)?
    public var viewModel: LedgerViewModel { flow.viewModel }

    var selectedCount: Int { discoveredWallets.count(where: { $0.status == .selected }) }
    var canContinue: Bool { discoveredWallets.any { $0.status == .selected } }

    var network: ApiNetwork {
        switch mode {
        case .addAccount(let network): network
        case .addChain(let accountId, _): getNetwork(accountId: accountId)
        }
    }

    var isAddingChain: Bool {
        if case .addChain = mode { true } else { false }
    }

    /// The chains the user picks from before connecting, in an import alone. A chain picked before the backend turned it
    /// off stays, with the way back to the others.
    var selectableChains: [ApiChain] {
        guard case .addAccount = mode else { return [] }
        return availableChains.contains { $0 != chain } ? availableChains : []
    }
    private var availableChains = ApiChain.availableLedgerChains

    func updateAvailableChains() {
        availableChains = ApiChain.availableLedgerChains
    }

    public init(mode: Mode) {
        self.mode = mode
        self.chain = switch mode {
        case .addAccount: .ton
        case .addChain(_, let chain): chain
        }
    }

    public func start() {
        flow.start()
    }

    /// Connects again for the wallets of another chain, whose app the device must then have open
    func selectChain(_ newChain: ApiChain) {
        updateAvailableChains()
        guard newChain != chain, selectableChains.contains(newChain) else { return }
        chain = newChain
        flow.chain = newChain
        viewModel.restart()
    }

    private func performSteps() async throws {
        try await flow.connect()
        try await flow.openApp()
        try await discoverWallets()
        try? await Task.sleep(for: .seconds(0.5))
        try Task.checkCancellation()
        topWViewController()?.navigationController?.pushViewController(LedgerSelectWalletsVC(model: self), animated: true)
    }

    private func discoverWallets() async throws {
        flow.updateStep(.discoveringWallets, status: .current)
        do {
            discoveredWallets = []
            let ledgerIndex = await accountLedgerIndex()
            // The first batch has the wallet of the account's Ledger index, which is picked at first
            let count = max(walletsBatchSize, (ledgerIndex ?? 0) + 1)
            let wallets = try await loadWallets(startIndex: 0, count: count)
            try Task.checkCancellation()
            appendDiscoveredWallets(wallets)
            if let ledgerIndex {
                pickWallet(ofIndex: ledgerIndex)
            }
            flow.updateStep(.discoveringWallets, status: .done)
        } catch {
            // A restart for another chain cancelled this run, and the steps on screen are the next run's
            if Task.isCancelled { throw error }
            log.error("\(error)")
            let errorString = (error as? LocalizedError)?.errorDescription
            flow.updateStep(.discoveringWallets, status: .error(errorString))
            throw error
        }
    }

    func requestMoreWallets() async {
        guard !isLoadingMore else { return }
        withAnimation(.spring) {
            isLoadingMore = true
        }
        defer {
            withAnimation(.spring) {
                isLoadingMore = false
            }
        }
        do {
            // An index may have several wallets of the chain, so rows don't count indices
            let startIndex = (discoveredWallets.map(\.index).max() ?? -1) + 1
            let wallets = try await loadWallets(startIndex: startIndex, count: walletsBatchSize)
            appendDiscoveredWallets(wallets)
        } catch {
            topWViewController()?.showAlert(error: error)
        }
    }

    private func loadWallets(startIndex: Int, count: Int) async throws -> [ApiLedgerWalletInfo] {
        try await Api.getLedgerWallets(chain: chain, network: network, startWalletIndex: startIndex, count: count)
    }

    private func appendDiscoveredWallets(_ wallets: [ApiLedgerWalletInfo]) {
        let nativeToken = TokenStore.getNativeToken(chain: chain)
        let importedAddresses = Set(
            AccountStore.accountsById.values.filter { !$0.isView }.compactMap { $0.getAddress(chain: chain) }
        )
        let newWallets = wallets.map { info in
            // An import picks the wallets that hold coins, but not one that an account already has, which the user can
            // still pick
            let isPicked = !isAddingChain && info.balance > 0 && !importedAddresses.contains(info.wallet.address)
            return DiscoveredWallet(
                info: info,
                balance: TokenAmount(info.balance, nativeToken),
                status: isPicked ? .selected : .available
            )
        }
        withAnimation(.spring) {
            discoveredWallets.append(contentsOf: newWallets)
        }
    }

    /// The index of the account's wallets on the device, which its other chains have
    private func accountLedgerIndex() async -> Int? {
        guard case .addChain(let accountId, _) = mode else { return nil }
        return await AccountStore.ledgerIndex(accountId: accountId)
    }

    /// Of the wallets with the index, such as the address types of Bitcoin, picks the first that holds coins
    private func pickWallet(ofIndex index: Int) {
        let candidates = discoveredWallets.indices.filter {
            discoveredWallets[$0].index == index && discoveredWallets[$0].status == .available
        }
        guard let picked = candidates.first(where: { discoveredWallets[$0].info.balance > 0 }) ?? candidates.first else { return }
        discoveredWallets[picked].status = .selected
    }

    func toggleWallet(id: DiscoveredWallet.ID) {
        guard let row = discoveredWallets.firstIndex(where: { $0.id == id }) else { return }
        withAnimation(.spring) {
            switch discoveredWallets[row].status {
            case .available:
                // An account gets one wallet of the chain
                if isAddingChain {
                    for other in discoveredWallets.indices where discoveredWallets[other].status == .selected {
                        discoveredWallets[other].status = .available
                    }
                }
                discoveredWallets[row].status = .selected
            case .selected:
                discoveredWallets[row].status = .available
            }
        }
    }

    func finalize() async throws {
        switch mode {
        case .addAccount(let network):
            try await importWallets(network: network)
        case .addChain(let accountId, let chain):
            let wallet = try discoveredWallets.first(where: { $0.status == .selected }).orThrow()
            try await AccountStore.addLedgerAccountChain(accountId: accountId, chain: chain, wallet: wallet.info.wallet)
            onDone?()
        }
    }

    private func importWallets(network: ApiNetwork) async throws {
        let peripheralID = try flow.connectedIdentifier.orThrow()
        var accountIds: [String] = []
        for discoveredWallet in discoveredWallets where discoveredWallet.status == .selected {
            let accountInfo = ApiLedgerAccountInfo(
                byChain: [chain.rawValue: discoveredWallet.info.wallet],
                driver: .hid,
                deviceId: peripheralID.uuid.uuidString,
                deviceName: peripheralID.name
            )
            accountIds.append(try await AccountStore.importLedgerAccount(network: network, accountInfo: accountInfo))
        }
        if let firstId = accountIds.first {
            _ = try await AccountStore.activateAccount(accountId: firstId)
        }
        importedAccountIds = accountIds
        guard ApiChain.availableLedgerChains.contains(where: { $0 != chain }) else {
            onDone?()
            return
        }
        topWViewController()?.navigationController?.pushViewController(
            LedgerAddNetworksVC(importedChain: chain, accountIds: accountIds, onContinue: { self.onDone?() }),
            animated: true
        )
    }
}
