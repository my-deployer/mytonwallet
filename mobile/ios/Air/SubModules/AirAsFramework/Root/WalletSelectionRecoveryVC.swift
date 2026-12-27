import SwiftUI
import UIComponents
import UIPasscode
import UISettings
import WalletContext
import WalletCore

/// Recovery must work without making any of the listed wallets current.
@MainActor
final class WalletSelectionRecoveryVC: WViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        title = lang("Wallet Recovery")
        addCloseNavigationItemIfNeeded()
        let accounts = AccountStore.orderedAccounts
        let list = List {
            ForEach(accounts) { [weak self] account in
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: account.displayName)
                        Text(verbatim: account.firstAddress)
                            .font(.footnote.monospaced())
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                    }
                    if account.type == .mnemonic {
                        if account.secretState?.isRecoveryRequired == true {
                            Text(lang("$enclave_recovery_required_tooltip"))
                        } else {
                            Button(lang("$back_up_auth")) {
                                self?.backUp(account)
                            }
                        }
                    }
                }
            }
            Section {
                Link(lang("Get Support"), destination: SupportDiagnostics.supportURL)
            } footer: {
                Text(lang("$agent_support_safety_notice"))
            }
        }
        _ = addHostingController(list, constraints: .fill)
    }

    private func backUp(_ account: MAccount) {
        guard AirLauncher.isAppUnlocked else { return }
        Task { @MainActor in
            guard let token = await UnlockVC.presentAuthAsync(on: self),
                  AirLauncher.isAppUnlocked, AccountStore.accountsById[account.id] == account else { return }
            do {
                let words = try await Api.fetchMnemonic(accountId: account.id, enclaveToken: token)
                guard AirLauncher.isAppUnlocked, AccountStore.accountsById[account.id] == account,
                      navigationController?.topViewController === self else { return }
                navigationController?.pushViewController(RecoveryPhraseVC(wordList: words), animated: true)
            } catch {
                guard AirLauncher.isAppUnlocked else { return }
                showAlert(title: lang("Error"), text: lang("$enclave_recovery_required_tooltip"), button: lang("OK"))
            }
        }
    }
}
