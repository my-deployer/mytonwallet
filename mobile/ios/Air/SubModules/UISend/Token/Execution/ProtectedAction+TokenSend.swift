import ProtectedAction
import UIKit
import WalletContext
import WalletCore

extension ProtectedAction
where HeaderView == TokenSendingHeaderView,
      Result == SendSubmissionResult {
    static func tokenSend(
        confirmed: ConfirmedTokenSend,
        requiresPasscode: Bool
    ) -> Self {
        Self(
            account: confirmed.account,
            software: .single { enclaveToken in
                try await confirmed.submit(enclaveToken: enclaveToken)
            },
            hardware: {
                try await confirmed.makeLedgerOperation()
            },
            confirmation: .init(
                title: confirmed.protectedActionTitle,
                header: TokenSendingHeaderView(
                    confirmed: confirmed
                ),
                biometricPolicy: requiresPasscode ? .disabled : .onAuthorizationScreen,
                requiresFreshAuthentication: requiresPasscode,
                prefersNavigationTitleWithCustomHeader: false,
                successToast: SuccessToast(colors: UIColor.air.blueGradient, title: ActivityDetailsContext.sendConfirmation.displayTitle)
            ),
            completion: .activity(ActivityCompletion(
                context: .sendConfirmation,
                matches: { activity, receipt in
                    receipt.correlates(with: activity)
                },
                fallbackMatches: { activity, _ in
                    confirmed.matchesCommittedActivity(activity)
                }
            ))
        )
    }
}
