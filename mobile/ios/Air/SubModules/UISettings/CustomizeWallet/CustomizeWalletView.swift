//
//  CustomizeWalletView.swift
//  UISettings
//
//  Created by nikstar on 02.11.2025.
//

import UIKit
import WalletCore
import WalletContext
import UIComponents
import SwiftUI
import Dependencies
import Perception
import OrderedCollections
import UIKitNavigation

struct CustomizeWalletView: View {
    
    let viewModel: CustomizeWalletViewModel
    
    var body: some View {
        InsetList(topPadding: 24, spacing: 16) {
            WithPerceptionTracking {
                let selectedId = viewModel.selectedAccountId
                AccountSelectorView(viewModel: viewModel, onSelect: { accountId in
                    withAnimation {
                        viewModel.selectedAccountId = accountId
                    }
                })
                // The visibility section has no content until this account's first refresh.
                .task(id: selectedId) {
                    viewModel.accountSettings.for(accountId: selectedId).refreshCard()
                }
            }
            WithPerceptionTracking {
                if !viewModel.selectedAccount.isView {
                    SelectCardSection(viewModel: viewModel)
                }
            }
            PaletteSection(viewModel: viewModel.palletteSettingsViewModel)
            if !viewModel.isRestricted {
                GetMoreCardsSection(viewModel: viewModel)
            }
            WithPerceptionTracking {
                if !viewModel.selectedAccount.isView {
                    CardVisibilitySection(settings: viewModel.accountSettings.for(accountId: viewModel.selectedAccountId))
                        .id(viewModel.selectedAccountId)
                }
            }
        }
        .backportSafeAreaPadding(.bottom, 32)
        .scrollIndicators(.hidden)
    }
}

private struct CardVisibilitySection: View {
    let settings: AccountSettings
    @State private var saving = false
    @State private var failed = false

    var body: some View {
        WithPerceptionTracking {
            Group {
                if let card = settings.walletCard, let isPublic = card.isPublic {
                    InsetSection {
                        InsetCell(verticalPadding: 0) {
                            Toggle(lang("Show in public profile"), isOn: Binding(
                                get: { isPublic },
                                set: { value in
                                    saving = true
                                    Task {
                                        let saved = await settings.setCardVisibility(value)
                                        saving = false
                                        failed = !saved
                                    }
                                }
                            ))
                            .accessibilityIdentifier("customize_show_card")
                            .frame(minHeight: 44)
                            .disabled(saving || (card.status == .unverified
                                ? !isPublic || settings.backgroundNft == nil
                                : card.nft?.address != settings.backgroundNft?.address))
                        }
                    }
                }
            }
            .alert(lang("Unexpected error"), isPresented: $failed) {
                Button(lang("OK"), role: .cancel) {}
            }
        }
    }
}

struct GetMoreCardsSection: View {

    let viewModel: CustomizeWalletViewModel
    
    var body: some View {
        WithPerceptionTracking {
            InsetSection {
                InsetButtonCell(action: onUnlockNew) {
                    HStack(spacing: 19) {
                        Image(systemName: "plus.circle")
                            .imageScale(.large)
                        Text(lang("Get More Cards"))
                    }
                    .foregroundStyle(viewModel.tintColor)
                    .backportGeometryGroup()
                }
                .accessibilityIdentifier("customize_get_card")
            } footer: {
                Text(lang("Browse My Wallet Cards available for purchase."))
            }
        }
    }
    
    func onUnlockNew() {
        AppActions.showUpgradeCard(accountContext: AccountContext(accountId: viewModel.selectedAccountId))
    }
}
