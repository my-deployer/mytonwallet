import type { ApiChain } from './misc';
import type { ApiOperationBase, ApiPerpsOrderErrorCode, ApiPerpsOrderOperation } from './operations';
import type { ApiPerpsPositionSide } from './perps';
import type { ApiSwapRouteOperation, ApiSwapRouteQuote, ApiSwapRouteToken } from './swapRoutes';

/**
 * A Futures order paid by a token no swap deposit takes, asked for as a swap to the native coin of the token's chain,
 * which then pays for the order
 */
export interface ApiFuturesRouteEstimateRequest {
  from: string;
  /** Exact-in amount of `from` */
  fromAmount: string;
  /** What the swap and the deposit of the coin may take together, in percent */
  slippage: number;
  /** The wallet's native coins by chain, decimal, which pay the deposit's gas before the swap keeps a reserve for it */
  nativeBalances?: Partial<Record<ApiChain, string>>;
}

/** The swap as a route of one hop, with what the order spends of its delivery: the delivery less the gas reserve */
export interface ApiFuturesRouteQuote extends ApiSwapRouteQuote {
  /** At the quoted delivery */
  spendAmount: string;
  /** At the least the swap may deliver, which leaves the deposit its own part of the slippage */
  spendMinAmount: string;
}

export type ApiFuturesRouteEstimateResult = ApiFuturesRouteQuote | { error: string };

/** What the order of a Futures route does: opens a position, or adds to the open one at its leverage */
export type ApiFuturesRouteOrderKind = 'open' | 'increase';

/** The order the user confirms with the swap */
export interface ApiFuturesRouteOrderRequest {
  /** `open` when omitted. An increase names the side and the leverage of the position it adds to */
  kind?: ApiFuturesRouteOrderKind;
  assetId: string;
  side: ApiPerpsPositionSide;
  leverage: number;
  /**
   * The least USDC the deposit of the native coin must credit, as the review showed it (`route.minimum.depositAmount`
   * of the quote). The order is not sent for less, and the operation stops with the native coin in the wallet. Nothing
   * starts without it, as a preview carries none.
   */
  minAmount?: string;
  /** The size of the order at that least deposit (`route.minimum.orderSize`), which the order book must fill */
  orderSize?: string;
  /** For an increase, `previousCollateral` of the quote. The swap does not start once the position has less */
  previousCollateral?: string;
  /**
   * For an increase, `previousSize` of the quote, or the size at the start when omitted. The review counts it in the least
   * position it shows, so the order is not sent once the position is smaller
   */
  previousSize?: string;
  /** The price of the market the review showed. The order opens only while the price is within the review tolerance */
  price: string;
  /** How far against the user the order may fill from `price`, as a fraction of it */
  slippage?: number;
}

export type ApiFuturesRouteOrderStep = 'swap' | 'deposit' | 'trade';

export type ApiFuturesRouteOrderErrorCode =
  /** Nothing moved: the swap was not sent */
  | 'route_not_sent'
  /** The swap failed or was refunded */
  | 'hop_failed'
  /** The swap delivered less than it had to, or nothing past the gas reserve */
  | 'hop_short'
  /** What became of the swap is not known; wallet activity tells */
  | 'hop_uncertain'
  /** The swap delivered, and the order was not sent as the price left what the user confirmed */
  | 'price_moved'
  /** The swap delivered, and the order was not sent */
  | 'open_not_sent'
  /** The swap delivered, and nobody confirmed the order within a day */
  | 'open_expired'
  /** From the deposit on, as for an order paid by a wallet token */
  | Exclude<ApiPerpsOrderErrorCode, 'not_sent' | 'withdrawal_uncertain' | 'withdrawal_failed'>;

/**
 * A Futures order paid by a token that first swaps to the native coin of its chain: one operation from the swap to the
 * position, with a step for the swap, one for the deposit of the coin and one for the order. The funds of one that
 * stopped are in the token when nothing moved, in the native coin when the order was not sent, and in the Futures
 * balance when the deposit arrived and the order did not go through.
 */
export interface ApiFuturesRouteOrderOperation extends ApiOperationBase<
  'futuresRouteOrder', ApiFuturesRouteOrderStep, ApiFuturesRouteOrderErrorCode
> {
  /** The swap: the token, the native coin it delivers, and what it delivered */
  route: ApiSwapRouteOperation['route'];
  order: {
    kind: ApiFuturesRouteOrderKind;
    assetId: string;
    side: ApiPerpsPositionSide;
    leverage: number;
    /** The price of the market the user reviewed */
    price: string;
    /** What the order spends of the native coin, once the swap delivered */
    fromAmount?: string;
    /** USDC the order puts in the position, once its deposit is quoted */
    amount?: string;
    result?: ApiPerpsOrderOperation['order']['result'];
  };
  /**
   * The `perpsOrder` record that took the order over once it was built, which is also the id of the
   * `ApiPerpsOperation` that `perpsOperationUpdated` reports. Clients show this operation in place of that order.
   */
  orderId?: string;
}

/** What an order record keeps of the Futures route order that paid it, so the record alone tells the whole operation */
export interface ApiPerpsOrderRoute {
  /** The id of the `ApiFuturesRouteOrderOperation` */
  operationId: string;
  from: ApiSwapRouteToken;
  to: ApiSwapRouteToken;
  fromAmount: string;
  toAmount: string;
  toMinAmount: string;
  /** What the swap delivered */
  receivedAmount?: string;
  /** The price of the market the user reviewed */
  price: string;
  createdAt: number;
}

/** What a build of the order sends to take the order of a Futures route */
export interface ApiFuturesRouteOpenClaim {
  id: string;
  step: 'open';
  attemptId: string;
  /** The attempt the app gave up before it signed anything, which this one takes the order over from */
  replaces?: string;
}
