
import UIComponents
import WalletContext
import WalletCore
import SwiftUI
import Perception


struct LedgerAddAccountView: View {
    
    var model: LedgerAddAccountModel
    var viewModel: LedgerViewModel { model.viewModel }
    
    var body: some View {
        WithPerceptionTracking {
            let hasChainPicker = !model.selectableChains.isEmpty
            VStack(spacing: hasChainPicker ? 16 : 32) {
                VStack(spacing: 0) {
                    Image.mainBundle("LedgerConnect")
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .padding(.top, 50)
                        .padding(.bottom, hasChainPicker ? 4 : 30)
                    if hasChainPicker {
                        chainPicker
                    }
                }
                ZStack {
                    Color.air.background
                        .clipShape(.rect(cornerRadius: 16))
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .ignoresSafeArea()
                    VStack(spacing: 0) {
                        LedgerStepsView(viewModel: viewModel)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                            .padding(.top, 20)
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("ledger_connect_steps")
                        buttons
                    }
                }
            }
        }
    }
    
    /// The chain whose app the device opens and whose wallets it gives, in an import alone
    var chainPicker: some View {
        Menu {
            Picker(lang("Blockchain"), selection: Binding(get: { model.chain }, set: { model.selectChain($0) })) {
                ForEach(model.selectableChains, id: \.self) { chain in
                    Label {
                        Text(chain.title)
                    } icon: {
                        Image(uiImage: chain.image)
                    }
                    .tag(chain)
                }
            }
            .pickerStyle(.inline)
            .labelsHidden()
        } label: {
            HStack(spacing: 6) {
                Image(uiImage: model.chain.image)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 20, height: 20)
                HStack(spacing: 2) {
                    Text(model.chain.title)
                        .textStyle(.bodyStrong, scaling: .dynamic)
                    Image("SendPickToken", bundle: AirBundle)
                        .textStyle(.footnote, scaling: .dynamic)
                        .foregroundStyle(.secondary)
                }
            }
            .foregroundStyle(Color.air.primaryLabel)
            .fixedSize()
            .padding(.leading, 10)
            .padding(.trailing, 12)
            .padding(.vertical, 8)
            .background(Color.air.secondaryFill, in: .capsule)
        }
        // Opening upwards, a menu would otherwise list the chains bottom to top
        .menuOrder(.fixed)
        .accessibilityLabel(lang("Blockchain"))
        .accessibilityValue(model.chain.title)
        .accessibilityIdentifier("ledger_connect_chain")
    }

    @ViewBuilder
    var buttons: some View {
        HStack {
            if viewModel.showRetry {
                Button(action: { viewModel.restart() }) {
                    Text(lang("Try Again"))
                }
                .buttonStyle(WUIButtonStyle(style: .secondary))
                .environment(\.isEnabled, viewModel.retryEnabled)
                .accessibilityIdentifier("ledger_connect_try_again")
            }
        }
        .frame(height: 50)
        .padding(.horizontal, 16)
        .padding(.top, 16)
        .padding(.bottom, 16)
        .animation(.smooth, value: viewModel.showRetry)
        
    }
}
