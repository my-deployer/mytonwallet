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
  /** The least the route may deliver: `toAmount` less `slippage`, which its hops share */
  toMinAmount: string;
  impact: number;
  /** A hop's venue values its output above its input: see `ApiSwapDexEstimateResponse` */
  isRateAboveMarket?: true;
  /** The network fees of the hops by the chain they are paid on, in its native coin */
  networkFeeByChain: Partial<Record<ApiChain, string>>;
  /** The native coin the route leaves on each chain in the middle of it */
  gasReserves: Partial<Record<ApiChain, string>>;
  hops: ApiSwapRouteHopQuote[];
  /** The slippage of the route as a whole */
  slippage: number;
}

/** `debug`: the backend's diagnostics of the route search, for a tester wallet alone, also with an error */
export type ApiSwapRouteEstimateResult = (ApiSwapRouteQuote | { error: string }) & { debug?: ApiSwapEstimateDebug };

export type ApiSwapRouteStep = 'hop1' | 'hop2' | 'hop3';

export type ApiSwapRouteErrorCode =
  /** Nothing moved: the first hop was not sent */
  | 'route_not_sent'
  /** The hops before and the price of a later one took more than the slippage of the route, so it was not sent */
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

/** Where a hop of a route stands, as the history tells it */
export type ApiSwapRouteSummaryHopState =
  /** The hop before it has not delivered */
  | 'waiting'
  /** Waits for the app or the user to sign it, also after the app gave up a swap it had built for the hop */
  | 'ready'
  /** Its swap is made and followed */
  | 'running'
  | 'done'
  /** The hop the route stopped at */
  | 'failed';

export interface ApiSwapRouteSummaryHop {
  from: string;
  to: string;
  state: ApiSwapRouteSummaryHopState;
  /** The quote's until the hop is `ready` */
  fromAmount: string;
  /** The quote's until the hop is `done` */
  toAmount: string;
  /** The venue, from when the hop's swap is made */
  route?: 'dex' | 'cex';
  label?: string;
  /** The backend id of the hop's swap */
  swapId?: string;
  /** The exchange holds the swap for review */
  isOnHold?: true;
}

/**
 * A swap route as the history has it: on the row of the swap of its first hop, whose own fields stay those of that hop.
 * The history shows one swap, from what the first hop sells to what the last one buys, until the route stops short.
 * Its hops are the separate swaps they are from then on.
 */
export interface ApiSwapRouteSummary {
  operationId: string;
  /** Grows with every change of the route. A row the app made itself has 0, which any row of the backend replaces. */
  revision: number;
  state: 'running' | 'completed' | 'stopped';
  /** What became of the hop under way is late and not known yet */
  isUncertain?: true;
  /** What the route delivers: the quote's until it completed */
  toAmount: string;
  hops: ApiSwapRouteSummaryHop[];
}
