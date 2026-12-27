import ProtectedAction
import UIKit
import UIComponents
import WalletContext
import WalletCore

/// What the banner, toast and push of a swap route, and of a Futures order paid through one, open: how it goes, the
/// authorization its steps wait for, and the swap again once the route stopped. A route of another wallet opens once that
/// wallet is the open one, and not at all when the switch fails.
@MainActor public enum SwapRouteFlows {
    /// A sheet with how the route goes, which follows it while it is open
    public static func showProgress(_ operation: ApiOperation) {
        Task {
            guard await openWallet(of: operation), let presenter = topViewController() else { return }
            presenter.present(WNavigationController(rootViewController: SwapRouteProgressVC(operation: operation)), animated: true)
        }
    }

    /// Authorizes the hops the route has left, once the authorization it started with lapsed. Once it resumes, the sheet
    /// goes and the toast follows the route.
    public static func finish(_ operation: ApiOperation) {
        Task {
            guard await openWallet(of: operation), let presenter = topViewController(),
                  let account = AccountStore.accountsById[operation.accountId] else { return }
            let action = ProtectedAction.finishSwapRoute(operation, account: account) { [weak presenter] resumed in
                if presenter?.presentedViewController != nil {
                    presenter?.dismiss(animated: true)
                }
                AppActions.followOperation(resumed)
            }
            _ = await ProtectedActionExecutor.execute(action, in: ExecutionContext(presenter))
        }
    }

    /// The swap starts over from the form, with the pair and the exact amount of the route that stopped. Whether the form
    /// came up, which it doesn't for a token the wallet no longer knows.
    public static func retry(_ operation: ApiOperation) async -> Bool {
        guard let routedSwap = operation.routedSwap else { return false }
        return await AppActions.showSwap(
            accountContext: AccountContext(accountId: operation.accountId),
            defaultSellingToken: routedSwap.from.tokenId,
            defaultBuyingToken: routedSwap.to.tokenId,
            defaultSellingAmount: MDouble(routedSwap.fromAmount),
            defaultBuyingAmount: nil,
            push: nil,
            isAccountSwitchingAllowed: true
        )
    }

    /// Makes the route's wallet the open one, as the swap's screens act on the open wallet
    private static func openWallet(of operation: ApiOperation) async -> Bool {
        guard AccountStore.accountId != operation.accountId else { return true }
        do {
            try await AccountStore.activateAccount(accountId: operation.accountId)
        } catch {
            return false
        }
        return AccountStore.accountId == operation.accountId
    }
}
