import type {
  ApiFuturesActivity, ApiOperation, ApiPerpsDraftRequest, ApiPerpsFill, ApiPerpsListedAsset, ApiPerpsLiveContext,
  ApiPerpsMarginTopUpActivity, ApiPerpsMarketAsset, ApiPerpsOperation, ApiPerpsOrderOperation, ApiPerpsQuote,
} from '../../api/types';
import type { RoundingMode } from '../../lib/big.js';
import type {
  Account, PerpsAccountSnapshot, PerpsErrorDetails, PerpsOperationReceipt, PerpsTradeState, PerpsTradeStep,
} from '../types';
import { SWAP_ROUTERS_UNAVAILABLE_ERROR } from '../../api/types/swap';

import { ARBITRUM_USDC_MAINNET } from '../../config';
import { Big } from '../../lib/big.js';
import { parseTxId } from '../../util/activities';
import generateUniqueId from '../../util/generateUniqueId';
import { getIsViewAccountDisabled } from '../../util/isViewAccount';
import { PERPS_ERROR_AMOUNT_KEYS } from '../../util/perpsErrorFields';
import { normalizeSearchText } from '../../util/search/searchEngine';
import { isPerpsMarginChange, isPerpsRegionRefusal, PERPS_BALANCE_ASSET_ID } from '../../api/common/perps';
import { isApiDisplayError } from '../../api/errors';
import { errorCodeToMessage } from './errors';

export { getPerpsChargedAmount } from '../../api/common/perpsPresentation';

export const PERPS_DEFAULT_LEVERAGE = 2;
export const PERPS_AMOUNT_DECIMALS = 2;
export const PERPS_ONBOARDING_BANNER_ID = 'perps-onboarding';
// After a failed read, data older than this shows as outdated
export const PERPS_DATA_OUTDATED_AGE = 60 * 1000;

// How long after an order completes Activity keeps it in place of its trade, as on iOS
const PERPS_TRADE_AWAIT = 5 * 60 * 1000;
// How far from a perps row of the wallet feed its trade may be, for a row whose journal names no order
const FUTURES_TRADE_MATCH_WINDOW = 5 * 60 * 1000;

const NON_ZERO_DIGIT_REGEX = /[1-9]/;
const PERPS_ERROR_CODE_REGEX = /\bPerps[A-Za-z]+/;
// Digits with at most one point and no sign or exponent, as the iOS app accepts them
const PERPS_DECIMAL_REGEX = /^(\d+(\.\d*)?|\.\d+)$/;
const PERPS_ERROR_KEYS = [
  'PerpsReviewChanged', 'PerpsNetworkFeeChanged', 'PerpsDataOutdated', 'PerpsWithdrawalPending', 'PerpsQuoteExpired',
  'PerpsInsufficientUsdc', 'PerpsInsufficientGas', 'PerpsDepositRequiresUnified',
  'PerpsAmountTooSmall', 'PerpsOrderSizeRounding', 'PerpsUnchanged', 'PerpsOrderTooSmall', 'PerpsOrderNotFilled',
  'PerpsOrderNotPlaced', 'PerpsOrderNotSigned', 'PerpsInsufficientMargin', 'PerpsOrderRejected',
  'PerpsPositionChanged', 'PerpsPositionExists', 'PerpsOperationPending',
  'PerpsUnsupportedAccount', 'PerpsInvalidLeverage', 'PerpsInvalidAmount', 'PerpsChangeLeverageSeparately',
  'PerpsTradingUnavailable', 'PerpsIncompleteData', 'PerpsReviewUpdated', 'PerpsExecutionUnknown',
  'PerpsInsufficientBalance', 'PerpsInsufficientDeposit', 'PerpsMarketNeedsUnifiedAccount',
  'PerpsNothingToWithdraw', 'PerpsWithdrawalRejected',
  'PerpsRequiresMultichainWallet', 'PerpsRequiresOwnWallet', 'PerpsRouteUnavailable',
  'PerpsRegionCloseOnly', 'PerpsRegionRestricted',
];
const PERPS_SWAP_ERROR_KEYS = new Map([
  ['Insufficient liquidity', 'Insufficient liquidity'],
  ['Pair not found', 'Invalid Pair'],
  ['Too small amount', '$swap_too_small_amount'],
  ['No swap quote available', '$swap_quote_unavailable'],
  [SWAP_ROUTERS_UNAVAILABLE_ERROR, '$swap_service_unavailable'],
]);

/** A catalogue market with its live data on top */
export function withPerpsLiveContext(asset: ApiPerpsMarketAsset, context?: ApiPerpsLiveContext) {
  if (!context) return asset;
  const { sparkline, ...live } = context;
  return { ...asset, sparkline: sparkline ?? asset.sparkline, context: { ...asset.context, ...live } };
}

export const PERPS_OUTDATED_QUOTE_ERRORS = ['PerpsQuoteExpired', 'PerpsReviewChanged', 'PerpsNetworkFeeChanged'];
export const PERPS_POSITION_CHANGED_ERRORS = ['PerpsPositionChanged', 'PerpsPositionExists'];

/**
 * An order that completed on the venue, known by its order ID or, for one the backend placed once its deposit arrived,
 * by that backend activity. The history lists its trade only once it is read after that.
 */
export function isPerpsOrderCompleted(operation: ApiPerpsOperation, longOperations?: ApiOperation[]) {
  if (operation.state !== 'completed' || operation.kind === 'withdraw'
    || operation.kind === 'leverage' || isPerpsMarginChange(operation.kind)) return false;

  const order = findPerpsOrderOperation(operation, longOperations)?.order;

  return operation.orderId !== undefined || order?.result?.orderId !== undefined || order?.activityId !== undefined;
}

/**
 * A completed order that Activity keeps in place of its trade until the history lists it, as on iOS. The time counts
 * from the completion of its long operation, which has its ID, or from its start for an order paid from the Futures
 * balance, which has none and fills within moments.
 */
export function isPerpsOrderAwaitingTrade(
  operation: ApiPerpsOperation, longOperations?: ApiOperation[], fills?: ApiPerpsFill[], now = Date.now(),
) {
  if (!isPerpsOrderCompleted(operation, longOperations)) return false;
  if (fills?.some((fill) => isPerpsOperationTrade(fill, operation, longOperations))) return false;

  const completedAt = longOperations?.find(({ id, state }) => id === operation.id && state === 'completed')?.updatedAt;

  return now - (completedAt ?? operation.createdAt) < PERPS_TRADE_AWAIT;
}

/**
 * An order that failed after the user sent it, which Activity lists as failed, as on iOS and Android, also when it
 * never traded. A refusal that asks for a new review moved nothing and is left out.
 */
export function isPerpsOrderFailed(operation: ApiPerpsOperation) {
  return operation.kind !== 'withdraw' && !isPerpsMarginChange(operation.kind) && operation.state === 'failed'
    && isPerpsOperationStopped(operation) && !getIsPerpsReviewAgainFailure(operation);
}

/**
 * A failed order whose failed trade the history lists. Activity lists the trade, which shows what the order's row
 * showed on iOS and Android: the margin it was to put in, or the result its review expected.
 */
export function hasPerpsFailedTrade(
  operation: ApiPerpsOperation, longOperations?: ApiOperation[], fills?: ApiPerpsFill[],
) {
  return operation.state === 'failed' && Boolean(fills?.some((fill) => (
    fill.status === 'failed' && isPerpsOperationTrade(fill, operation, longOperations)
  )));
}

/** The withdrawal of an order's proceeds that stopped, and the USDC it was to send to the wallet when known */
export type PerpsStoppedProceedsWithdrawal = { amount?: string };

/**
 * How the withdrawal of a close's or a reduce's proceeds stopped: it failed, or it may have gone through. A row that
 * tells it opens the order's status at `operationId`, which shows the stop with its Retry.
 */
export type PerpsWithdrawalStop = { isUncertain: boolean; operationId: string };

/**
 * An order whose trade went through and that then stopped at sending its proceeds to the wallet, failed or with an
 * outcome it could not confirm, as its long operation says. An order without one stopped there when the withdrawal it
 * sent failed. Activity lists it as its close, which tells the stop (`getPerpsWithdrawalStop`).
 */
export function getPerpsStoppedProceedsWithdrawal(
  operation: ApiPerpsOperation, longOperations?: ApiOperation[],
): PerpsStoppedProceedsWithdrawal | undefined {
  // Only a close or a reduce sends proceeds to the wallet after its trade, as on iOS and Android
  if (operation.kind !== 'close' && operation.kind !== 'reduce') return undefined;

  const record = findPerpsOrderOperation(operation, longOperations);
  if (record) {
    const isStopped = record.state === 'needsAttention' || record.state === 'failed' || record.state === 'cancelled';
    const isTraded = record.steps.some(({ id, state }) => id === 'trade' && state === 'done');

    // What the withdrawal tried to send; the order's own amount is the review's estimate, which may be none
    return isStopped && isTraded ? { amount: record.order.withdrawalAmount } : undefined;
  }

  return operation.state === 'failed' && isPerpsTradeFilled(operation)
    ? { amount: operation.withdrawalAmount }
    : undefined;
}

/**
 * The trade of an order: the one the backend activity that placed a deposit-funded order made, or the one with its
 * order ID, as on iOS and Android
 */
export function isPerpsOperationTrade(
  fill: ApiPerpsFill, operation: PerpsTradeOperation, longOperations?: ApiOperation[], marketName?: string,
) {
  const order = findPerpsOrderOperation(operation, longOperations)?.order;
  const orderId = operation.orderId ?? order?.result?.orderId;
  // An order ID names an order within the book of one market, so the market of the trade has to match as well: by its
  // asset, or by its wire name (`marketName`, when known) for a trade that names no asset
  const isInMarket = fill.assetId
    ? fill.assetId === operation.assetId
    : marketName === undefined || fill.coin === marketName;

  return (order?.activityId !== undefined && fill.activityId === order.activityId)
    || (orderId !== undefined && fill.oid === orderId && isInMarket);
}

/** What `isPerpsOperationTrade` reads of an operation, which a row of the wallet feed also has but for its ID */
type PerpsTradeOperation = Pick<ApiPerpsOperation, 'orderId' | 'assetId'> & { id?: string };

export type PerpsUncertainStep = 'deposit' | 'trade' | 'withdrawal';

/**
 * The step of an order or a withdrawal whose outcome the app could not confirm, as its long operation says. It may have
 * gone through, so the positions or the wallet activity tell, and it is not offered again.
 */
export function getPerpsUncertainStep(
  operation: ApiPerpsOperation, longOperations?: ApiOperation[],
): PerpsUncertainStep | undefined {
  switch (findPerpsOrderOperation(operation, longOperations)?.error?.code) {
    case 'deposit_uncertain':
      return 'deposit';
    case 'order_uncertain':
      return 'trade';
    case 'withdrawal_uncertain':
      return 'withdrawal';
    case 'not_sent':
    case 'order_failed':
    case 'withdrawal_failed':
      if (operation.state !== 'unknown') return undefined;
      break;
  }

  // Older caches saved lost responses as failures, including a restart without any response at all.
  if (operation.state !== 'unknown') {
    if (operation.state !== 'failed' || operation.stage === 'preparing' || isPerpsMarginChange(operation.kind)
      || operation.orderStatus?.startsWith('error') || operation.error?.startsWith('[HL_EXCHANGE_ERROR]')
      || operation.error?.startsWith('PerpsOrderRejected') || operation.error?.startsWith('PerpsWithdrawalRejected')
      || isPerpsRegionRefusal(operation.error) || getIsPerpsReviewAgainFailure(operation)) return undefined;
  }
  if (operation.kind === 'withdraw' || operation.stage === 'withdrawal'
    || operation.withdrawalAmount !== undefined) return 'withdrawal';
  return operation.stage === 'deposit' ? 'deposit' : 'trade';
}

/** Where the user sees how a step the app could not confirm ended, as on iOS and Android */
export function getPerpsUncertainHintKey(step: PerpsUncertainStep) {
  return step === 'trade' ? '$operation_check_positions' : '$operation_check_activity';
}

/** Account and market history can arrive in either order. A stale pending row cannot undo a final result. */
export function mergePerpsJournalEntries<T extends Pick<ApiPerpsMarginTopUpActivity,
  'activityId' | 'timestamp' | 'status'
>>(current?: T[], incoming?: T[]) {
  if (!incoming?.length) return current;
  const byId = new Map(current?.map((item) => [item.activityId, item]));
  for (const item of incoming) {
    if (item.status !== 'pending' || !byId.has(item.activityId)) byId.set(item.activityId, item);
  }
  return [...byId.values()].sort((a, b) => b.timestamp - a.timestamp || b.activityId.localeCompare(a.activityId));
}

/** The long operation of an order or a withdrawal, which has its ID */
export function findPerpsOrderOperation(operation: { id?: string }, longOperations?: ApiOperation[]) {
  return operation.id === undefined ? undefined : longOperations?.find((item): item is ApiPerpsOrderOperation => (
    item.kind === 'perpsOrder' && item.id === operation.id
  ));
}

export function isPerpsTradeUnderWay(operation: ApiPerpsOperation) {
  return operation.kind !== 'withdraw' && operation.stage !== 'preparing' && isPerpsOperationUnderWay(operation);
}

export function isPerpsOperationUnderWay(operation: ApiPerpsOperation) {
  const { state } = operation;
  return state === 'running' || state === 'partial';
}

/**
 * An order or a withdrawal that ended and left funds for the user to use: a failure, a partial fill or a refused
 * withdrawal. A failure that returned the user to the review is one too, and `submitPerpsTrade` hides its banner.
 */
export function isPerpsOperationStopped(operation: ApiPerpsOperation) {
  if (operation.state === 'unknown') return true;
  if (operation.state === 'failed') return !isPerpsOperationUnsent(operation);

  return operation.state === 'completed' && Boolean(operation.error);
}

export function isPerpsOperationUnsent({ state, stage }: ApiPerpsOperation) {
  return state === 'failed' && stage === 'preparing';
}

/** The wallet cannot open a Futures position: it has no Arbitrum address, or the app cannot sign with it */
export function getIsPerpsAccountDisabled(account: Account) {
  return getIsViewAccountDisabled(account) || account.type === 'hardware' || !account.byChain.arbitrum;
}

/** A refusal that asks for a new review: the quote or the position changed before anything moved */
export function getIsPerpsReviewAgainFailure({ state, error }: ApiPerpsOperation) {
  return state === 'failed' && [...PERPS_OUTDATED_QUOTE_ERRORS, ...PERPS_POSITION_CHANGED_ERRORS]
    .some((code) => error?.includes(code));
}

export function getDoesPerpsOperationNeedRiskDisclosure(kind: ApiPerpsQuote['kind']) {
  return kind === 'open' || kind === 'increase' || kind === 'leverage' || isPerpsMarginChange(kind);
}

/** Classic opens spend the displayed budget. Edits target the new collateral. */
export function buildPerpsDraft(
  trade: PerpsTradeState,
  options?: { depositFrom?: ApiPerpsDraftRequest['depositFrom']; slippage?: number },
): ApiPerpsDraftRequest {
  if (trade.kind === 'margin') {
    const isAdding = trade.currentCollateral && Big(trade.amount || 0).gt(trade.currentCollateral);
    return {
      assetId: trade.assetId, side: trade.side, leverage: trade.leverage,
      amount: trade.amount, marginTopUp: true, marginTarget: true,
      ...(isAdding && options?.depositFrom ? { depositFrom: options.depositFrom }
        : { funding: isAdding && trade.fundingSource === 'bridge' ? 'bridge' : 'balance' }),
    };
  }
  const base = {
    assetId: trade.assetId,
    side: trade.side,
    ...(trade.withdrawToWallet === false && { withdrawToWallet: false }),
    leverage: trade.leverage,
    ...(options?.slippage !== undefined && { slippage: options.slippage }),
    ...(options?.depositFrom
      ? { depositFrom: options.depositFrom }
      : trade.fundingSource === 'balance' && { funding: trade.fundingSource }),
  };

  if (trade.kind === 'close') {
    return { ...base, amount: '0', editing: true, close: true };
  }

  if (trade.kind !== 'edit') {
    return { ...base, amount: trade.amount || '0', amountIncludesFees: true };
  }

  return { ...base, amount: trade.amount || '0', editing: true };
}

/** The share of an amount at the precision of the field. Opening shares round down to stay within the balance. */
export function getPerpsFractionAmount(
  base: string | undefined, percent: number, decimals = PERPS_AMOUNT_DECIMALS, rounding: RoundingMode = Big.roundDown,
) {
  if (!isPerpsNumber(base)) return undefined;

  const amount = Big(base).times(percent).div(100).round(decimals, rounding);
  return amount.gt(0) ? amount.toFixed() : '';
}

/** The amount field holds more than zero, which a typed number like "0.00" does not */
/** An order under way or a deposit being sent cannot be stopped or replaced until its result arrives */
export function getIsPerpsTradeSending(trade?: PerpsTradeState) {
  return trade?.step === 'progress' || (trade?.step === 'balanceDepositPassword' && Boolean(trade.isPreparing));
}

/** A balance withdrawal or deposit involves no market, so its asset, side and leverage are placeholders */
export function buildPerpsBalanceTrade(
  accountId: string, step: PerpsTradeStep, update?: Partial<PerpsTradeState>,
): PerpsTradeState {
  return {
    id: generateUniqueId(),
    accountId,
    step,
    assetId: PERPS_BALANCE_ASSET_ID,
    side: 'long',
    amount: '',
    leverage: PERPS_DEFAULT_LEVERAGE,
    ...update,
  };
}

export function hasPerpsAmount(amount?: string) {
  return NON_ZERO_DIGIT_REGEX.test(amount ?? '');
}

/** Both amounts are numbers of the same value, as "100" and "100.0" are */
export function isPerpsAmountEqual(amount?: string, other?: string) {
  return isPerpsNumber(amount) && isPerpsNumber(other) && Big(amount).eq(other);
}

/** Whether the edit takes money out of the position. It needs nothing from the wallet. */
export function isPerpsTradeReducing({ kind, amount, currentAmount }: PerpsTradeState) {
  return (kind === 'edit' || kind === 'margin')
    && isPerpsNumber(amount) && isPerpsNumber(currentAmount) && Big(amount).lt(currentAmount);
}

export function isPerpsNumber(value?: string): value is string {
  if (value === undefined || value === '') return false;

  try {
    Big(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * The SDK code of a failed Perps call, such as `PerpsQuoteExpired` from `PerpsQuoteExpired: …`, or a general API code
 * such as `ServerError`. Known swap errors keep their message for translation. Other messages become `PerpsUnavailable`.
 */
export function getPerpsErrorCode(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const code = message.match(PERPS_ERROR_CODE_REGEX)?.[0];
  if (code) return code;

  return PERPS_SWAP_ERROR_KEYS.has(message) || isApiDisplayError(message) ? message : 'PerpsUnavailable';
}

export function isRetryablePerpsPreviewError({ error }: PerpsTradeState) {
  return error === 'PerpsUnavailable' || error === 'PerpsBookUnavailable' || error === 'PerpsRouteUnavailable'
    || error === SWAP_ROUTERS_UNAVAILABLE_ERROR;
}

/**
 * The amounts the SDK attaches to a failed Perps call, which the trade screens show instead of the general text of the
 * code. An amount that is not a plain decimal and an `isMinimumExclusive` that is not a boolean are dropped.
 */
export function getPerpsErrorDetails(error: unknown): PerpsErrorDetails | undefined {
  if (!(error instanceof Error)) return undefined;

  const fields = error as Error & Record<string, unknown>;
  const details: PerpsErrorDetails = {};
  for (const key of PERPS_ERROR_AMOUNT_KEYS) {
    const value = fields[key];
    if (typeof value === 'string' && PERPS_DECIMAL_REGEX.test(value)) details[key] = value;
  }
  if (details.minimumAmount !== undefined && typeof fields.isMinimumExclusive === 'boolean') {
    details.isMinimumExclusive = fields.isMinimumExclusive;
  }
  if (typeof fields.symbol === 'string' && /^[^\s%]{1,32}$/.test(fields.symbol)) {
    details.symbol = fields.symbol;
  }
  if (typeof fields.network === 'string' && /^[^%]{1,32}$/.test(fields.network)) details.network = fields.network;
  if (typeof fields.feeTokenId === 'string' && fields.feeTokenId) details.feeTokenId = fields.feeTokenId;

  return Object.keys(details).length ? details : undefined;
}

/** The text key of an SDK or API error code. A code the app does not know gets the generic unavailability text. */
export function getPerpsErrorKey(code?: string) {
  if (code === 'PerpsBookUnavailable') return 'PerpsDataOutdated';
  const swapKey = code === undefined ? undefined : PERPS_SWAP_ERROR_KEYS.get(code);
  if (swapKey) return swapKey;

  const key = code && PERPS_ERROR_KEYS.find((errorKey) => code.includes(errorKey));
  if (key) return key;
  // Hyperliquid refused the signed order. That is a rejected order, not an outage of the futures API.
  if (code?.includes('[HL_EXCHANGE_ERROR]')) return 'PerpsOrderRejected';

  return code && isApiDisplayError(code) ? errorCodeToMessage(code) : 'PerpsUnavailable';
}

/** A trade whose proceeds Hyperliquid refused to withdraw, so the USDC stayed on the Hyperliquid balance */
export function isPerpsWithdrawalRejected(operation: ApiPerpsOperation) {
  return operation.kind !== 'withdraw' && Boolean(operation.error?.startsWith('PerpsWithdrawalRejected'));
}

/** A filled close or reduce whose withdrawal to the wallet waits for the user to confirm it, which signs it */
export function isPerpsPayoutAwaitingAuthorization(operation: ApiPerpsOperation) {
  return (operation.kind === 'close' || operation.kind === 'reduce') && operation.state === 'partial';
}

/** An order that completed with less filled than it asked for, so only its trade in the history tells what it did */
export function isPerpsPartialFill(operation: ApiPerpsOperation) {
  return operation.state === 'completed' && operation.error === 'PerpsPartialFill';
}

/** A close filled in part, which left the position open as a reduce does, so it reads as one, as on iOS and Android */
export function isPerpsPartialClose(operation: ApiPerpsOperation) {
  return operation.kind === 'close' && isPerpsPartialFill(operation);
}

/** A filled trade can finish before its separate withdrawal */
export function isPerpsTradeFilled(operation: ApiPerpsOperation) {
  if (operation.kind === 'withdraw' || operation.kind === 'leverage' || isPerpsMarginChange(operation.kind)
    || operation.error === 'PerpsPartialFill') return false;
  if (isPerpsNumber(operation.filledSize) && isPerpsNumber(operation.submittedOrderSize)
    && Big(operation.filledSize).lt(operation.submittedOrderSize)) return false;

  return (operation.state === 'completed' && !operation.error)
    || ((operation.kind === 'close' || operation.kind === 'reduce')
      && operation.orderId !== undefined && operation.orderStatus === 'filled');
}

/** Trades without `activityId` are told apart by their time, market and order */
export function getPerpsFillKey(fill: ApiPerpsFill) {
  return fill.activityId ?? `${fill.time}:${fill.coin}:${fill.oid}`;
}

// A delayed history page can still lack the delivery or transaction hash confirmed by another source.
export function mergePerpsFill(previous: ApiPerpsFill | undefined, fill: ApiPerpsFill): ApiPerpsFill {
  const confirmed = previous?.withdrawal;
  if (confirmed?.status !== 'completed') return fill;

  const { withdrawal } = fill;
  if (withdrawal?.status !== 'completed') return { ...fill, withdrawal: confirmed };
  if (confirmed.txHash && !withdrawal.txHash) {
    return { ...fill, withdrawal: { ...withdrawal, txHash: confirmed.txHash } };
  }
  return fill;
}

const FILL_EVENT_BY_OPERATION: Partial<Record<
  NonNullable<ApiFuturesActivity['operation']>['kind'], ApiPerpsFill['eventKind']
>> = {
  open: 'opened',
  increase: 'increased',
  reduce: 'reduced',
  close: 'closed',
  liquidate: 'liquidated',
};

/**
 * The catalogue's listed market of the first of `tickers` that has one, on the main Hyperliquid book before the builders'
 * books, as a token can trade under a new ticker and on a builder's book only
 */
export function findMarketByTickers<T extends Pick<ApiPerpsListedAsset, 'symbol' | 'dex' | 'isDelisted'>>(
  assets: T[] | undefined, tickers: Iterable<string>,
) {
  for (const ticker of tickers) {
    const normalizedTicker = normalizeSearchText(ticker);
    const listed = assets?.filter(({ symbol, isDelisted }) => (
      !isDelisted && normalizeSearchText(symbol) === normalizedTicker
    )) ?? [];
    const market = listed.find(({ dex }) => !dex) ?? listed[0];
    if (market) return market;
  }

  return undefined;
}

/** The ticker of a market by its id, as in "BTC" for `hyperliquid:hl:BTC`, for a market the catalogue lacks */
export function getPerpsAssetIdSymbol(assetId: string) {
  return assetId.slice(assetId.lastIndexOf(':') + 1);
}

/**
 * The trade of a perps row of the wallet feed, for the receipt that shows a trade from the history. The row knows
 * the trade by its journal: the market, the side, the leverage and the transfer to or from the wallet. What only the
 * venue reports (the price, the size, the P&L) stays empty until the history brings the trade itself.
 *
 * A leverage change is no trade of the history, and a bare transfer belongs to no market, so they have no receipt.
 */
export function buildFuturesActivityFill(
  activity: ApiFuturesActivity,
  asset?: Pick<ApiPerpsMarketAsset, 'name'>,
): ApiPerpsFill | undefined {
  const { operation } = activity;
  const eventKind = operation && FILL_EVENT_BY_OPERATION[operation.kind];
  if (!operation || !eventKind) return undefined;

  return {
    activityId: parseTxId(activity.id).hash,
    ...((activity.status === 'failed' || activity.status === 'expired') && { status: 'failed' as const }),
    assetId: operation.assetId,
    leverage: operation.leverage,
    // The receipt finds the market by its wire name, and names an unknown market by its ticker
    coin: asset?.name ?? getPerpsAssetIdSymbol(operation.assetId),
    oid: operation.orderId,
    time: activity.timestamp,
    feeToken: ARBITRUM_USDC_MAINNET.symbol,
    eventKind,
    positionSide: operation.side,
    ...(activity.direction === 'deposit'
      ? { deposit: activity.deposit }
      : { withdrawal: activity.withdrawal }),
  };
}

/**
 * The fill of the operation in the loaded history, which carries its actual fees and withdrawal: the trade of its
 * backend activity or of its order ID (`isPerpsOperationTrade`)
 */
export function findPerpsOperationFill(
  operation: PerpsTradeOperation, fills?: ApiPerpsFill[], longOperations?: ApiOperation[], marketName?: string,
) {
  return fills?.find((fill) => isPerpsOperationTrade(fill, operation, longOperations, marketName));
}

/**
 * The trades of the perps rows of the wallet feed in the loaded history, by the ID of the row. A row finds its trade by
 * the ID of its backend activity, or by its order ID in its market. A row whose journal names no order, such as a
 * liquidation, takes the closest trade of its kind in its market within five minutes that no other row has taken.
 */
export function matchFuturesActivityFills(activities: ApiFuturesActivity[], fills: ApiPerpsFill[]) {
  const fillsById: Record<string, ApiPerpsFill> = {};
  const takenFills = new Set<ApiPerpsFill>();
  const unmatched: ApiFuturesActivity[] = [];

  for (const activity of activities) {
    const { operation } = activity;
    if (!operation || activity.status === 'failed' || activity.status === 'expired') continue;

    const activityId = parseTxId(activity.id).hash;
    const fill = fills.find((item) => item.activityId === activityId) ?? (operation.orderId !== undefined
      ? fills.find((item) => item.oid === operation.orderId && item.assetId === operation.assetId)
      : undefined);

    if (fill) {
      fillsById[activity.id] = fill;
      takenFills.add(fill);
    } else if (operation.orderId === undefined) {
      unmatched.push(activity);
    }
  }

  const available = fills.filter((fill) => !takenFills.has(fill) && fill.status !== 'failed');
  const nearby = matchNearbyTrades(unmatched, available, (fill) => fill.time, ({ assetId, kind, side }, fill) => (
    fill.assetId === assetId && fill.eventKind === FILL_EVENT_BY_OPERATION[kind] && fill.positionSide === side
  ));
  for (const [id, fill] of nearby) fillsById[id] = fill;

  return fillsById;
}

/**
 * The quotes the user reviewed for the orders of the perps rows of the wallet feed that close or reduce a position, by
 * the ID of the row, which a row under way shows its expected result from
 */
export function matchFuturesActivityQuotes(
  activities: ApiFuturesActivity[],
  operations: Record<string, ApiPerpsOperation>,
  receipts: Record<string, PerpsOperationReceipt>,
) {
  const quotesById: Record<string, ApiPerpsQuote> = {};
  const orders = Object.values(operations);
  const hasQuote = (item: ApiPerpsOperation) => (
    receipts[item.id] && item.state !== 'failed' && !isPerpsPartialFill(item)
  );
  const taken = new Set<ApiPerpsOperation>();
  const unmatched: ApiFuturesActivity[] = [];

  // Reserve exact matches before a nearby row without an order ID can take their quotes.
  for (const activity of activities) {
    const { operation } = activity;
    if (activity.status === 'failed' || activity.status === 'expired') continue;
    if (operation?.kind !== 'close' && operation?.kind !== 'reduce') continue;

    const match = operation.orderId !== undefined && orders.find((item) => (
      item.orderId === operation.orderId && item.assetId === operation.assetId && item.kind === operation.kind
    ));
    if (!match) {
      unmatched.push(activity);
      continue;
    }
    // A known partial fill has no usable estimate and must not borrow a nearby order's quote.
    if (!taken.has(match) && hasQuote(match) && receipts[match.id].quote.side === operation.side) {
      quotesById[activity.id] = receipts[match.id].quote;
      taken.add(match);
    }
  }

  const available = orders.filter((item) => !taken.has(item) && hasQuote(item));
  const nearby = matchNearbyTrades(unmatched, available, (item) => item.createdAt, (operation, item) => (
    (operation.orderId === undefined || item.orderId === undefined) && item.assetId === operation.assetId
    && item.kind === operation.kind && receipts[item.id].quote.side === operation.side
  ));
  for (const [id, item] of nearby) quotesById[id] = receipts[item.id].quote;

  return quotesById;
}

/**
 * How the withdrawal of the proceeds stopped for the perps rows of the wallet feed whose close or reduce traded and
 * brought the wallet nothing, by the ID of the row. Such a row is that close, which tells the stop beside its trade, as
 * the Futures feed does, and as on iOS and Android.
 */
export function matchFuturesActivityWithdrawalStops(
  activities: ApiFuturesActivity[],
  operations: Record<string, ApiPerpsOperation>,
  longOperations: ApiOperation[] | undefined,
) {
  const stopsById: Record<string, PerpsWithdrawalStop> = {};
  const ordersById = matchFuturesActivityExitOrders(activities, Object.values(operations), longOperations);

  for (const activity of activities) {
    const order = ordersById[activity.id];
    if (!order || activity.status !== 'completed' || activity.stage !== 'executed') continue;

    const stop = getPerpsWithdrawalStop(order, longOperations);
    if (stop) stopsById[activity.id] = stop;
  }

  return stopsById;
}

/** How the withdrawal of the order's proceeds stopped, once its trade went through, if it did */
export function getPerpsWithdrawalStop(
  operation: ApiPerpsOperation, longOperations?: ApiOperation[],
): PerpsWithdrawalStop | undefined {
  if (!getPerpsStoppedProceedsWithdrawal(operation, longOperations)) return undefined;

  return {
    isUncertain: getPerpsUncertainStep(operation, longOperations) === 'withdrawal',
    operationId: operation.id,
  };
}

/**
 * The orders of this app of the perps rows of the wallet feed that close or reduce a position, by the ID of the row. A
 * row finds its order by its order ID in its market. A row or an order without an order ID then pairs with the order or
 * the row of its kind and side in its market placed closest to it within five minutes, as on iOS and Android. An order
 * goes to one row only, so that two trades close in time can't both read the one order.
 */
function matchFuturesActivityExitOrders(
  activities: ApiFuturesActivity[], orders: ApiPerpsOperation[], longOperations?: ApiOperation[],
) {
  const ordersById: Record<string, ApiPerpsOperation> = {};
  const takenOrderIds = new Set<string>();
  const nearPairs: { activityId: string; order: ApiPerpsOperation; distance: number }[] = [];

  for (const activity of activities) {
    const { operation } = activity;
    if (operation?.kind !== 'close' && operation?.kind !== 'reduce') continue;

    const candidates = orders.filter(({ assetId, kind }) => assetId === operation.assetId && kind === operation.kind);
    const exactOrder = operation.orderId !== undefined
      ? candidates.find(({ orderId }) => orderId === operation.orderId)
      : undefined;
    if (exactOrder) {
      ordersById[activity.id] = exactOrder;
      takenOrderIds.add(exactOrder.id);
      continue;
    }

    for (const order of candidates) {
      const distance = Math.abs(order.createdAt - activity.timestamp);
      // A side its long operation records must be the row's; an order the app knows no side of can still pair
      const side = findPerpsOrderOperation(order, longOperations)?.order.side;
      if ((operation.orderId === undefined || order.orderId === undefined) && distance <= FUTURES_TRADE_MATCH_WINDOW
        && (side === undefined || operation.side === undefined || side === operation.side)) {
        nearPairs.push({ activityId: activity.id, order, distance });
      }
    }
  }

  // The closest pairs come first, so that a row nearer to another order doesn't take this one
  nearPairs.sort((a, b) => a.distance - b.distance);
  for (const { activityId, order } of nearPairs) {
    if (ordersById[activityId] || takenOrderIds.has(order.id)) continue;

    ordersById[activityId] = order;
    takenOrderIds.add(order.id);
  }

  return ordersById;
}

/**
 * The position right after the operation, once the snapshot shows it. The receipt keeps this position, since a later
 * snapshot also reflects price moves and later trades.
 */
export function findPerpsReceiptPosition(
  operation: ApiPerpsOperation,
  quote: ApiPerpsQuote,
  snapshot?: PerpsAccountSnapshot,
  fill?: ApiPerpsFill,
) {
  if ((operation.state !== 'completed' && operation.state !== 'partial') || !snapshot) return undefined;
  if (snapshot.timestamp < operation.createdAt) return undefined;

  const position = snapshot.positions.find(({ assetId }) => assetId === operation.assetId);
  if (!position || snapshot.unavailableDexs.includes(position.dex)) return undefined;
  if (position.side !== quote.side || position.raw.leverage.value !== quote.leverage) return undefined;

  // A trade changes the size, so the position shows the trade only when its size is the size after the fill. The sizes
  // are compared by value without sign, since `position.size` has none and one size may come as `0.20` and `0.2`.
  const sizeAfterFill = fill && (operation.positionSize ?? fill.sizeAfter);
  const isPositionAfterFill = isPerpsNumber(sizeAfterFill) && Big(sizeAfterFill).abs().eq(position.size);
  if (isPerpsMarginChange(operation.kind)) {
    if (!isPerpsAmountEqual(position.collateral, quote.collateral)
      || !isPerpsAmountEqual(position.size, quote.previousSize)) return undefined;
  } else if (operation.kind !== 'leverage' && !isPositionAfterFill) return undefined;

  // eslint-disable-next-line no-null/no-null -- A position without a liquidation price uses null in the SDK.
  return { ...position, raw: { ...position.raw, liquidationPx: null } };
}

// Feed order depends on pagination. Reserve the nearest pairs first so a distant row cannot take a closer row's trade.
function matchNearbyTrades<T>(
  rows: ApiFuturesActivity[],
  trades: T[],
  getTime: (trade: T) => number,
  matches: (operation: NonNullable<ApiFuturesActivity['operation']>, trade: T) => boolean,
) {
  const candidates: { id: string; trade: T; distance: number }[] = [];
  for (const { id, operation, timestamp } of rows) {
    if (!operation) continue;
    for (const trade of trades) {
      const distance = Math.abs(getTime(trade) - timestamp);
      if (distance <= FUTURES_TRADE_MATCH_WINDOW && matches(operation, trade)) {
        candidates.push({ id, trade, distance });
      }
    }
  }

  const byId = new Map<string, T>();
  const taken = new Set<T>();
  for (const { id, trade } of candidates.sort((a, b) => a.distance - b.distance)) {
    if (byId.has(id) || taken.has(trade)) continue;
    byId.set(id, trade);
    taken.add(trade);
  }
  return byId;
}
