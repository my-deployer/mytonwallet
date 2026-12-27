import UIKit
import UIComponents
import WalletContext
import WalletCore

extension UIViewController {
    func makeTestCardReturnAction(accountContext: AccountContext, nftId: String) -> (() -> Void)? {
        guard accountContext.testCardReturn(nftId: nftId) != nil else { return nil }
        let accountId = accountContext.accountId
        return { [weak self] in
            let context = AccountContext(accountId: accountId)
            guard let self, context.testCardReturn(nftId: nftId) != nil else { return }
            showAlert(
                title: lang("Return Test Card"),
                text: lang("Return this test card to the reserve? The purchase price will not be refunded."),
                button: lang("Continue"),
                buttonPressed: {
                    guard let values = context.testCardReturn(nftId: nftId) else { return }
                    AppActions.showSend(accountContext: context, prefilledValues: values)
                },
                secondaryButton: lang("Cancel")
            )
        }
    }
}
