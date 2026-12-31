import type { ApiAddonOperation } from './addons';
import type { ApiFuturesRouteOrderOperation, ApiPerpsOrderRoute } from './futuresRouteOrders';
import type { NativePlatform } from './notifications';
import type { ApiPerpsFundingSource, ApiPerpsPositionSide } from './perps';
import type { ApiPerpsOperation } from './perpsTrading';
import type { ApiSwapRouteOperation } from './swapRoutes';

/**
 * Where a multi-step operation stands. The SDK records every operation, so a client can show it after a restart and
 * resume it from the step that stopped.
 */
export type ApiOperationState =
  /** A step is in progress */
  | 'running'
  /** Waiting for something outside the app, such as a deposit to arrive; resuming checks again */
  | 'waiting'
  /** The next step signs, so resuming needs a fresh authorization (`operationsResume`) */
  | 'needsAuthorization'
  /** Stopped; `error` says why, and the user decides what comes next */
  | 'needsAttention'
  | 'completed'
  /** Stopped before anything was spent */
  | 'failed'
  | 'cancelled';

export type ApiOperationStepState = 'pending' | 'running' | 'done' | 'failed';

export interface ApiOperationStep<T extends string> {
  id: T;
  state: ApiOperationStepState;
}

export interface ApiOperationBase<Kind extends string, Step extends string, ErrorCode extends string> {
  id: string;
  kind: Kind;
  accountId: string;
  state: ApiOperationState;
  steps: ApiOperationStep<Step>[];
  createdAt: number;
  updatedAt: number;
  error?: { code: ErrorCode; message: string };
  /**
   * Shown as stopped by a warning while the backend still follows it, so how it ends is not known yet and it has no
   * outcome to record
   */
  isOutcomePending?: true;
  /**
   * Of an operation the backend follows, the step that signs after a wait. When it stalls, the backend wakes the app
   * that started the operation with a push naming the operation, which the app hands to `operationsWake`.
   */
  wake?: { step: Step };
}

/** The push token of the app, where the backend wakes it for a step of an operation that stalls */
export interface ApiOperationWakeTarget {
  token: string;
  platform: NativePlatform;
}

/** What `operationsWake` found once it had the operation take the step it can */
export interface ApiOperationWakeResult {
  /** A step of the operation is being taken */
  isRunning: boolean;
  /** The SDK holds the authorization the operation's signing step needs */
  hasAuthorization: boolean;
}

export type ApiOperationViewState = 'running' | 'completed' | 'needsAttention' | 'failed' | 'cancelled';

/**
 * Of a client step: `ready` while the app can take it, `submitted` once the backend accepted the app's attempt. Of a
 * backend step: `running` while the backend follows it.
 */
export type ApiOperationViewStepState = 'pending' | 'ready' | 'submitted' | 'running' | 'done' | 'failed';

/**
 * An operation the backend follows, as its REST routes and the transport send it. Its kind maps it to the
 * `ApiOperation` clients show.
 */
export interface ApiOperationView {
  id: string;
  kind: string;
  state: ApiOperationViewState;
  steps: { id: string; actor: 'client' | 'backend'; state: ApiOperationViewStepState }[];
  /** Present when the operation stopped with one */
  error?: { code: string; message: string };
  /** Present while a running operation has a step whose outcome is late and uncertain, which may still turn out well */
  warning?: { code: string; message: string };
  createdAt: number;
  updatedAt: number;
  /** The kind's public fields */
  data: AnyLiteral;
}

export type ApiPerpsOrderErrorCode =
  /** Nothing moved, and the order was not placed */
  | 'not_sent'
  /** The deposit may have left the wallet; wallet activity tells, and a deposit that arrived is in the Futures balance */
  | 'deposit_uncertain'
  /** The order did not go through; a deposit that arrived for it stays in the Futures balance */
  | 'order_failed'
  /** The order may have gone through; the positions tell */
  | 'order_uncertain'
  /** The withdrawal may have been sent; wallet activity tells, and what was not sent stays in the Futures balance */
  | 'withdrawal_uncertain'
  /** The withdrawal did not go through, and the funds stay in the Futures balance */
  | 'withdrawal_failed';

/**
 * A Futures action that moves funds between the wallet and the Futures balance: an order paid by a deposit from the
 * wallet, an order whose proceeds go to the wallet, or a withdrawal of the balance. Its steps are those of `deposit`,
 * `trade` and `withdrawal` that apply. The `ApiPerpsOperation` that `perpsOperationUpdated` reports has the same ID.
 */
export interface ApiPerpsOrderOperation extends ApiOperationBase<
  'perpsOrder', 'deposit' | 'trade' | 'withdrawal', ApiPerpsOrderErrorCode
> {
  order: {
    kind: ApiPerpsOperation['kind'];
    /** `PERPS_BALANCE_ASSET_ID` for a `withdraw` */
    assetId: string;
    side?: ApiPerpsPositionSide;
    leverage?: number;
    /** The Hyperliquid account, which is also the Arbitrum wallet a withdrawal goes to */
    address: string;
    /** The backend activity that places a deposit-funded order once the deposit is credited */
    activityId?: string;
    /** USDC the order puts in the position, or that the review expects to reach the wallet */
    amount: string;
    /** The original USD limit for retrying an open before its deposit was sent. */
    spendBudget?: string;
    /** What left the wallet, in units of the token */
    deposit?: {
      fundingSource?: Exclude<ApiPerpsFundingSource, 'balance'>;
      tokenId: string;
      symbol: string;
      amount: string;
      txHash?: string;
    };
    /** USDC sent to the wallet */
    withdrawalAmount?: string;
    /** The gross USDC a reduce asked to withdraw, the most a withdrawal resumed before `withdrawalAmount` is known sends */
    withdrawalRequestedAmount?: string;
    /** The invested USDC a reduce asked to take off the position. Records of older versions lack it. */
    reducedCollateral?: string;
    /** The size the order was built with, which a fill read after a lost response or a restart is checked against */
    submittedSize?: string;
    result?: {
      orderId?: number;
      filledSize?: string;
      averagePrice?: string;
      /** Filled less than it asked for, so only its trade tells what it did */
      isPartialFill?: true;
    };
    /**
     * The Futures route order that paid this order through a swap to the native coin. Clients show that operation,
     * which the SDK builds from this record, in place of the order
     */
    route?: ApiPerpsOrderRoute;
  };
}

export type ApiOperation =
  | ApiPerpsOrderOperation | ApiSwapRouteOperation | ApiFuturesRouteOrderOperation | ApiAddonOperation;
