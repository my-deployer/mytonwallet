import ProtectedAction
import SwiftUI
import UIKit
import UIComponents
import WalletContext
import WalletCore

/// What starting or continuing a swap route returns: the operation the toast then follows
struct SwapRouteOperationResult: MfaProtectedActionResult {
    let operation: ApiOperation
    var mfaRequestHash: String? { nil }
}

extension ProtectedAction where HeaderView == SwapConfirmHeaderView, Result == SwapRouteOperationResult {
    /// The route as the user confirms it, with its hops and what it costs. The SDK keeps the authorization for the hops
    /// after the first, so the confirmation asks for a fresh one rather than one about to lapse. A start that fails leaves
    /// nothing behind.
    static func startSwapRoute(
        snapshot: SwapConfirmationSnapshot,
        quote: ApiSwapRouteQuote,
        onStarted: @escaping @MainActor (ApiOperation) -> Void
    ) -> Self {
        let accountId = snapshot.account.id
        var operationId: String?
        return Self(
            account: snapshot.account.account,
            software: .custom { enclaveToken in
                do {
                    let operation = try await Api.swapRouteStart(accountId: accountId, enclaveToken: enclaveToken, quote: quote)
                    return .resolved(.committed(.init(payload: SwapRouteOperationResult(operation: operation))))
                } catch {
                    return .resolved(.notCommitted(error))
                }
            },
            hardware: nil,
            confirmation: .init(
                title: lang("Confirm Swap"),
                header: SwapConfirmHeaderView(
                    fromAmount: snapshot.confirmation.selling,
                    toAmount: snapshot.confirmation.buying,
                    routeQuote: quote
                ),
                requiresFreshAuthentication: true,
                prefersNavigationTitleWithCustomHeader: false,
                // The hops take minutes, and the toast of the operation follows them; a tap opens how the route goes
                successToast: SuccessToast(colors: UIColor.air.blueGradient, title: nil, open: {
                    if let operationId { AppActions.showOperation(id: operationId) }
                })
            ),
            completion: .handoff { receipt in
                guard let operation = receipt.payload?.operation else { return }
                operationId = operation.id
                onStarted(operation)
            }
        )
    }
}

extension ProtectedAction where HeaderView == SwapRouteFinishHeaderView, Result == SwapRouteOperationResult {
    /// Authorizes the hops a route has left once the authorization it started with lapsed. The SDK keeps the new one for
    /// those hops.
    static func finishSwapRoute(
        _ operation: ApiOperation,
        account: MAccount,
        onResumed: @escaping @MainActor (ApiOperation) -> Void
    ) -> Self {
        Self(
            account: account,
            software: .custom { enclaveToken in
                do {
                    let resumed = try await Api.operationsResume(id: operation.id, enclaveToken: enclaveToken)
                    return .resolved(.committed(.init(payload: SwapRouteOperationResult(operation: resumed))))
                } catch {
                    return .resolved(.notCommitted(error))
                }
            },
            hardware: nil,
            confirmation: .init(
                title: lang("Confirm Swap"),
                header: SwapRouteFinishHeaderView(amounts: operation.routedSwap.flatMap { makeSwapRouteAmounts($0) }),
                presentationStyle: .sheet,
                requiresFreshAuthentication: true,
                prefersNavigationTitleWithCustomHeader: false
            ),
            completion: .handoff { receipt in
                onResumed(receipt.payload?.operation ?? operation)
            }
        )
    }
}

/// The route's pair and amounts, as its confirmation showed them, for the tokens the app knows: what it swaps, and what
/// it delivered or is quoted to deliver
func makeSwapRouteAmounts(_ routedSwap: ApiOperation.RoutedSwap) -> SwapRouteAmounts? {
    guard let fromToken = TokenStore.getToken(tokenId: routedSwap.from.tokenId),
          let toToken = TokenStore.getToken(tokenId: routedSwap.to.tokenId),
          let fromAmount = MDouble(routedSwap.fromAmount),
          let toAmount = MDouble(routedSwap.receivedAmount ?? routedSwap.toAmount) else { return nil }
    return SwapRouteAmounts(
        from: TokenAmount(fromAmount.exactBigintAmount(decimals: fromToken.decimals), fromToken),
        to: TokenAmount(toAmount.exactBigintAmount(decimals: toToken.decimals), toToken)
    )
}

struct SwapRouteAmounts {
    let from: TokenAmount
    let to: TokenAmount
}

/// The authorization of the hops a route has left: the route's pair, and what confirming does
struct SwapRouteFinishHeaderView: ConfirmationContent {
    var amounts: SwapRouteAmounts?

    var body: some View {
        VStack(spacing: 12) {
            if let amounts {
                SwapOverviewView(fromAmount: amounts.from, toAmount: amounts.to)
            }
            description
        }
        .padding(.bottom, 12)
    }

    var compactRepresentation: some View {
        description
    }

    private var description: some View {
        Text(lang("$swap_route_finish_description"))
            .textStyle(.footnote)
            .foregroundStyle(Color.air.secondaryLabel)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 16)
    }
}
