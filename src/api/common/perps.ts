import type { ApiAccountAny, ApiNetwork, ApiNotificationAddress } from '../types';
import type {
  ApiPerpsDepositAsset, ApiPerpsExecuteClosePositionResult, ApiPerpsSwapDepositSource,
} from '../types/perps';
import type { ApiPerpsDepositPaymentAsset, ApiPerpsOperation } from '../types/perpsTrading';

import { getPerpsStablecoinTokenIds } from '../../util/chain';
import { pick } from '../../util/iteratees';

/** Arbitrum One: the chain of the USDC bridge and of Hyperliquid's user-signed actions. */
export const HYPERLIQUID_BRIDGE_CHAIN_ID = 42161;

export const HYPERLIQUID_BUILDER_ADDRESS = '0x09e8ed1a77387a6e4be4f0ee7ad2f6e1917a768b';

/** Fee in bps / 10, so 88 = 0.088% */
export const HYPERLIQUID_BUILDER_ORDER_FEE = 88;

/** HL SDK + CCTP deposit assembly on perps position build routes (default fetch timeout is 10s). */
export const PERPS_BUILD_REQUEST_TIMEOUT_MS = 60_000;

/** Matches backend `HYPERLIQUID_DEPOSIT_WAIT_TIMEOUT_MS` plus HTTP margin. */
export const PERPS_EXECUTE_DEPOSIT_WAIT_TIMEOUT_MS = 200_000;

/** How often a client asks `POST /perps/checkActivityStatus` after execute returns `accepted`. */
export const PERPS_ACTIVITY_STATUS_POLL_INTERVAL_MS = 2_000;

/** Matches backend `HYPERLIQUID_WITHDRAW_ARB_WAIT_TIMEOUT_MS` plus HTTP margin. */
export const PERPS_WITHDRAW_EXECUTE_TIMEOUT_MS = 200_000;

/**
 * Matches the backend's wait for a swap deposit, `NEAR_INTENTS_DEPOSIT_WAIT_TIMEOUT_MS` and
 * `RELAY_DEPOSIT_WAIT_TIMEOUT_MS` (10 min each), plus the order and HTTP margin
 */
export const PERPS_SWAP_DEPOSIT_EXECUTE_TIMEOUT_MS = 10 * 60 * 1000;

export const PERPS_TRADE_LOOKUP_INTERVAL_MS = 5_000;

/**
 * How long after an operation starts its trade can happen: the snapshot read and build, then the backend's wait of up
 * to 180 s for the deposit, then the order. The backend never places the order after its wait.
 */
export const PERPS_TRADE_WINDOW_MS = 5 * 60_000;

/** Phase-1 close/execute: backend polls until flat + withdrawable (see `HYPERLIQUID_CLOSE_SETTLE_EXECUTE_TIMEOUT_MS`). */
export const PERPS_CLOSE_EXECUTE_TIMEOUT_MS = 195_000;

/** Widest slippage of a market order from the reviewed mid, whatever the review asks for. */
export const PERPS_REVIEW_PRICE_TOLERANCE = '0.05';

/**
 * Default slippage for a build without a reviewed fill price. A reduction also caps its slippage at this
 * fraction of the mid and tightens it as the market approaches the reviewed limit.
 */
export const PERPS_BUILD_PRICE_TOLERANCE = '0.045';

/** How far a market order may fill from the reviewed mid unless the review sets another bound. */
export const PERPS_DEFAULT_SLIPPAGE = 0.05;

/** The bounds the review offers, as fractions of the reviewed mid. */
export const PERPS_SLIPPAGE_OPTIONS = [0.005, 0.01, 0.02, 0.05];

/** For a dollar stablecoin the entered amount is in tokens. Only the swap determines the USDC proceeds. */
export function getPerpsOpenTokenPrice(tokenId: string, priceUsd: number) {
  return getPerpsStablecoinTokenIds().has(tokenId) ? 1 : priceUsd;
}

export function isPerpsMarginChange(kind: string | undefined): kind is 'marginTopUp' | 'marginRemoval' {
  return kind === 'marginTopUp' || kind === 'marginRemoval';
}

/** A sent order without a long operation, whose outcome the backend tells by the activity ID */
export function isPerpsOrderFollowable({ kind, stage, activityId }: ApiPerpsOperation) {
  return (kind === 'open' || kind === 'increase' || kind === 'leverage')
    && stage !== 'preparing' && activityId !== undefined;
}

export function isPerpsSwapFunding(funding: string | undefined): funding is ApiPerpsSwapDepositSource {
  return funding === 'nearIntents' || funding === 'relay';
}

/** A token no swap deposit takes, which pays for an open or an increase through a Futures route order alone */
export function isPerpsRouteDepositAsset({ sources }: Pick<ApiPerpsDepositAsset, 'sources'>) {
  return sources.length > 0 && !sources.some(isPerpsSwapFunding);
}

/**
 * Share of a swap deposit's dry quote that the review adds to its origin amount. The live quote of the build
 * may name up to that much of the token, and the wallet must hold it.
 */
export const PERPS_SWAP_ORIGIN_TOLERANCE = '0.02';

/** Share of the position's value a leverage decrease reviews above the margin it needs when previewed. */
export const PERPS_LEVERAGE_MARGIN_HEADROOM = '0.005';

export const PERPS_CCTP_FORWARD_FEE_USDC = 0.2;

/** Matches backend `HYPERLIQUID_CCTP_WITHDRAW_GAS_RESERVE_USDC`, which a balance withdrawal leaves on its source. */
export const PERPS_CCTP_WITHDRAW_GAS_RESERVE_USDC = 0.03;

// A filled exit releases the trading lock before its withdrawal settles.
export function isPerpsWithdrawalInProgress(operation: ApiPerpsOperation) {
  return operation.state === 'completed' && operation.stage === 'withdrawal';
}

export function isPerpsWithdrawalConfirmed({ phase, withdrawResult }: ApiPerpsExecuteClosePositionResult) {
  return phase === 'completed' && (withdrawResult?.status === 'ok' || withdrawResult?.status === 'success');
}

/** The backend submits a signed action once, so the venue's refusal of it means no funds moved. */
export function isPerpsVenueRejection(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('[HL_EXCHANGE_ERROR]');
}

/** The backend checks the user's region before it sends an order to the exchange, so a refused order was not placed */
export function isPerpsRegionRefusal(error?: string): boolean {
  return error === 'PerpsRegionCloseOnly' || error === 'PerpsRegionRestricted';
}

/** The `assetId` of a balance withdrawal or deposit, which involve no market. Catalogue asset IDs start with `hyperliquid:`. */
export const PERPS_BALANCE_ASSET_ID = 'USDC';

/** CCTP bridge fee in Arbitrum USDC base units (6 decimals). */
export const PERPS_CCTP_FORWARD_FEE_USDC_BASE_UNITS = 200_000n;

/** Conservative USDC reserve when a Pimlico gas quote is unavailable during funding checks. */
export const PERPS_GASLESS_GAS_FALLBACK_USDC = '0.5';

export function getPerpsOrderError(status: string): string {
  if (status === 'minTradeNtlRejected' || status.includes('minimum value of $10')) return 'PerpsOrderTooSmall';
  if (status === 'iocCancelRejected' || status.includes('could not immediately match')
    || status.includes('No liquidity available')) return 'PerpsOrderNotFilled';
  if (status === 'perpMarginRejected' || status.includes('Insufficient margin')) return 'PerpsInsufficientMargin';
  if (status === 'reduceOnlyRejected' || status.includes('Reduce only order')) return 'PerpsPositionChanged';
  return 'PerpsOrderRejected';
}

export const PERPS_CCTP_EXTENSION_ADDRESS = '0xA95d9c1F655341597C94393fDdc30cf3c08E4fcE';

export const PERPS_HYPERCORE_BRIDGE_RELAYER = '0x8dF10E315A7a9B1A613df4D7791411B89E47f45F';

export const PERPS_CCTP_DEPOSIT_CHAIN = 'arbitrum' as const;

/** The fields that name a wallet asset paying a Futures Balance deposit */
export function toPerpsDepositPaymentAsset(token: ApiPerpsDepositPaymentAsset): ApiPerpsDepositPaymentAsset {
  return pick(token, ['tokenId', 'chain', 'tokenAddress', 'decimals', 'symbol']);
}

/** Futures use the Arbitrum wallet address, which may differ from the HyperEVM wallet */
export function getPerpsNotificationAddress(
  account: ApiAccountAny, network: ApiNetwork,
): ApiNotificationAddress | undefined {
  const address = network === 'mainnet' ? account.byChain[PERPS_CCTP_DEPOSIT_CHAIN]?.address : undefined;
  return address ? { chain: 'hyperliquid', address } : undefined;
}
