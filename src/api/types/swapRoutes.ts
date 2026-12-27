import type { ApiSwapCexEstimateResponse, ApiSwapDexEstimateResponse, ApiSwapEstimateDebug } from './backend';
import type { ApiChain } from './misc';
import type { ApiOperationBase } from './operations';

/** A swap no provider quotes as a pair, asked for as hops through the native coins of the chains on the way */
export interface ApiSwapRouteEstimateRequest {
  from: string;
  to: string;
  /** Exact-in amount of `from` */
  fromAmount: string;
  slippage: number;
  /** The wallet's native coins by chain, decimal, which pay a later hop's gas before the route keeps a reserve for it */
  nativeBalances?: Partial<Record<ApiChain, string>>;
}

/** One hop of a quoted route: the hop's own swap quote, and the native coin it leaves for the next hop's gas */
export interface ApiSwapRouteHopQuote {
  from: string;
  to: string;
  estimate: ApiSwapDexEstimateResponse | ApiSwapCexEstimateResponse;
  gasReserve?: string;
}

/** A route the backend quoted, which a start names by `routeId` until `expiresAt` */
export interface ApiSwapRouteQuote {
  routeId: string;
  expiresAt: number;
  fromAmount: string;
  toAmount: string;
  /** The least the route may deliver, each hop held to its slippage */
  toMinAmount: string;
  impact: number;
  /** The network fees of the hops by the chain they are paid on, in its native coin */
  networkFeeByChain: Partial<Record<ApiChain, string>>;
  /** The native coin the route leaves on each chain in the middle of it */
  gasReserves: Partial<Record<ApiChain, string>>;
  hops: ApiSwapRouteHopQuote[];
  /** The slippage the route was quoted with, which holds each hop */
  slippage: number;
}

/** `debug`: the backend's diagnostics of the route search, for a tester wallet alone, also with an error */
export type ApiSwapRouteEstimateResult = (ApiSwapRouteQuote | { error: string }) & { debug?: ApiSwapEstimateDebug };

export type ApiSwapRouteStep = 'hop1' | 'hop2' | 'hop3';

export type ApiSwapRouteErrorCode =
  /** Nothing moved: the first hop was not sent */
  | 'route_not_sent'
  /** A later hop's price moved past the slippage, so it was not sent */
  | 'price_moved'
  /** A later hop found no quote */
  | 'no_quote'
  /** A later hop was not sent */
  | 'hop_not_sent'
  /** A later hop was not sent, as the coin it swaps did not reach the wallet or was spent */
  | 'hop_not_arrived'
  /** A later hop was not sent, as the balance did not tell whether the coin it swaps is in the wallet */
  | 'hop_funds_unknown'
  /** A hop's swap failed or was refunded */
  | 'hop_failed'
  /** A hop delivered less than it had to */
  | 'hop_short'
  /** What became of a hop is not known; wallet activity tells */
  | 'hop_uncertain'
  /** Nobody confirmed the next hop within a day */
  | 'hop_expired';

export interface ApiSwapRouteToken {
  tokenId: string;
  /** Empty for a token the app does not know */
  symbol: string;
}

export interface ApiSwapRouteHop {
  from: ApiSwapRouteToken;
  to: ApiSwapRouteToken;
  /** What the hop swaps, once the hop before it delivered */
  fromAmount?: string;
  /** What the hop delivered */
  toAmount?: string;
  /** The venue the hop was built for */
  route?: 'dex' | 'cex';
  label?: string;
}

/**
 * A swap made as hops through native coins, one step per hop. The funds of one that stopped are where the last hop
 * that delivered left them, or in `from` when none did.
 */
export interface ApiSwapRouteOperation extends ApiOperationBase<'swapRoute', ApiSwapRouteStep, ApiSwapRouteErrorCode> {
  route: {
    from: ApiSwapRouteToken;
    to: ApiSwapRouteToken;
    fromAmount: string;
    /** The quoted output and the least the route may deliver */
    toAmount: string;
    toMinAmount: string;
    /** What reached the wallet once it completed */
    receivedAmount?: string;
  };
  hops: ApiSwapRouteHop[];
}

/** What a swap build sends to take a hop of a route */
export interface ApiSwapRouteHopClaim {
  id: string;
  step: ApiSwapRouteStep;
  attemptId: string;
  /** The attempt the app gave up before it signed anything, which this one takes the hop over from */
  replaces?: string;
}
