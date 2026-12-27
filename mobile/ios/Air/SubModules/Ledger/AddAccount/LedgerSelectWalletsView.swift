
import UIComponents
import WalletContext
import WalletCore
import SwiftUI
import Perception


struct LedgerSelectWalletsView: View {
    
    var model: LedgerAddAccountModel
    
    @State private var continueLoading = false
    
    var body: some View {
        WithPerceptionTracking {
            InsetList {
                InsetSection {
                    ForEach(model.discoveredWallets) { discoveredWallet in
                        WalletRow(
                            discoveredWallet: discoveredWallet,
                            isChecked: discoveredWallet.status == .selected,
                            onTap: { model.toggleWallet(id: discoveredWallet.id) }
                        )
                    }
                    InsetButtonCell(horizontalPadding: 0, verticalPadding: 0, action: onLoadMore) {
                        HStack(spacing: 0) {
                            if model.isLoadingMore {
                                WUIActivityIndicator()
                                    .frame(width: 22)
                                    .padding(.horizontal, 20)
                                    .transition(.scale.combined(with: .opacity))
                            } else {
                                Image(systemName: "chevron.down")
                                    .frame(width: 22)
                                    .padding(.horizontal, 20)
                                    .transition(.scale.combined(with: .opacity))
                            }
                            Text(localizedIntegerDigits(in: lang("Load 5 More Wallets")))
                                .textStyle(.body)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .frame(height: 48)
                    }
                    .allowsHitTesting(!model.isLoadingMore)
                    .opacity(!model.isLoadingMore ? 1 : 0.4)
                }
            }
            .safeAreaInset(edge: .bottom) {
                Button(action: onContinue) {
                    Text(lang("Continue"))
                }
                .buttonStyle(.airPrimary)
                .disabled(!model.canContinue)
                .accessibilityIdentifier("ledger_wallets_continue")
                .animation(.smooth(duration: 0.3), value: model.canContinue)
                .padding(.horizontal, 32)
                .padding(.vertical, 32)
                .environment(\.isLoading, continueLoading)
            }
        }
    }
    
    func onLoadMore() {
        Task {
            await model.requestMoreWallets()
        }
    }
    
    func onContinue() {
        Task {
            do {
                continueLoading = true
                try await model.finalize()
            } catch {
                continueLoading = false
                AppActions.showError(error: error)
            }
        }
    }
}


private struct WalletRow: View {
    
    var discoveredWallet: LedgerAddAccountModel.DiscoveredWallet
    var isChecked: Bool
    var onTap: () -> Void
    
    var body: some View {
        InsetButtonCell(horizontalPadding: 0, verticalPadding: 12, action: onTap) {
            content
                .frame(maxWidth: .infinity, alignment: .leading)
                .foregroundStyle(.tint)
                .tint(.accentColor)
        }
        .onTapGesture {
            onTap()
        }
        .accessibilityAddTraits(isChecked ? .isSelected : [])
        .accessibilityIdentifier("ledger_wallets_row")
    }
    
    var content: some View {
        HStack(spacing: 0) {
            Checkmark(isOn: isChecked)
                .padding(.horizontal, 20)
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 4) {
                    Text(formatStartEndAddress(discoveredWallet.address))
                        .textStyle(.calloutEmphasized, content: .technical)
                    // As the subwallets show their derivations
                    if let addressType = discoveredWallet.addressType {
                        Text(addressType)
                            .textStyle(.badge, content: .technical)
                            .tracking(0.066)
                            .foregroundStyle(Color.air.secondaryLabel)
                            .frame(height: 14)
                            .padding(.horizontal, 3)
                            .background(Color.air.groupedBackground, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Spacer()
            Text(discoveredWallet.balance.formatted(.defaultAdaptive, roundHalfUp: false))
                .foregroundStyle(.secondary)
                .textStyle(.callout, content: .technical)
                .fixedSize()
                .padding(.trailing, 12)
        }
        .frame(minHeight: 32)
        .foregroundStyle(Color.primary)
    }
    
}
