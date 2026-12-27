import type {
  LongOperationBase, LongOperationEntry, LongOperationKind, LongOperationStepAttempt, LongOperationStepOutcome,
} from '../common/longOperations';
import type {
  ApiFuturesRouteOrderKind,
  ApiFuturesRouteOrderOperation,
  ApiFuturesRouteOrderRequest,
  ApiFuturesRouteQuote,
  ApiOperationStepState,
  ApiPerpsOrderRoute,
  ApiPerpsPositionSide,
} from '../types';
import type { ApiPerpsDraftRequest, ApiPerpsOperation, ApiPerpsQuote } from '../types/perpsTrading';
import type { HopAttempt, HopFailure, SwapRouteLocal } from './swapRoutes';

import { Big } from '../../lib/big.js';
import Deferred from '../../util/Deferred';
import { logDebugError } from '../../util/logs';
import { generateUuidV7 } from '../../util/random';
import { fetchStoredAccount } from '../common/accounts';
import { getIsFuturesAvailable } from '../common/cache';
import {
  readLongOperationLocal, reportLongOperationStepAbandoned, reportLongOperationStepFailed, updateLongOperationLocal,
} from '../common/longOperations';
import { PERPS_REVIEW_PRICE_TOLERANCE } from '../common/perps';
import { normalizePerpsSlippage } from '../common/perpsPresentation';
import { canAccountTakeRoutes } from '../common/routeAccounts';
import { getTokenById } from '../common/tokens';
import { ApiServerError } from '../errors';
import { getPerpsWallet, PERPS_ROUTE_OWNER_UNPROVEN, perpsGetDepositAssets } from './perps';
import { executePerpsRouteOrder, perpsPrepareOrder, reservePerpsRouteOrder } from './perpsTrading';
import {
  abandonHop,
  acquireAttempt,
  BUILD_REUSE_PERIOD,
  buildRouteLocal,
  describeReason,
  dropAttempt,
  FOLLOWED_CODES,
  isAuthError,
  keepHopFailure,
  NO_BALANCE_BEFORE,
  readRouteArrival,
  readRouteBalances,
  reportHopFailure,
  settleStepReport,
  startRouteOperation,
  startSigning,
  swapRouteKind,
} from './swapRoutes';

export { futuresRouteOrderEstimate } from './futuresRouteEstimate';

type Operation = ApiFuturesRouteOrderOperation;

/** The order as the backend's view tells it */
interface OrderData {
  /** Absent for an open */
  kind?: ApiFuturesRouteOrderKind;
  asset: string;
  side: ApiPerpsPositionSide;
  leverage: number;
  /** The native coin the swap delivers, and its chain */
  from: string;
  fromChain: string;
  /** What the order spends of that coin, once the swap delivered */
  fromAmount?: string;
}

/** The fields of the backend's view the app reads beside those of the hop */
interface RouteOrderData {
  hops: { toAmount?: string }[];
  result?: { toAmount: string };
  order: OrderData;
}

/** The order as the user confirmed it, which the order is held to whatever the backend's view says */
interface ConfirmedOrder {
  kind: ApiFuturesRouteOrderKind;
  assetId: string;
  side: ApiPerpsPositionSide;
  leverage: number;
  price: string;
  /** How far the price the order is built at may be from `price`, as a fraction of it */
  maxPriceMove: number;
  /** The least USDC the deposit must credit for the order to be sent, as the review showed */
  minAmount?: string;
  /** The size of the position an increase adds to, which the least position of the review counts on */
  previousSize?: string;
  slippage?: number;
  /** The Futures account the order opens for */
  address: string;
}

/** What the app keeps of the operation: the swap as a route of one hop keeps it, and the confirmed order */
interface RouteOrderLocal extends SwapRouteLocal {
  order: ConfirmedOrder;
}

type Entry = LongOperationEntry<RouteOrderLocal>;

const KIND: Operation['kind'] = 'futuresRouteOrder';
const HOP_STEP = 'hop1';
const HOP_RESULT_STEP = 'hop1Result';
const OPEN_STEP = 'open';
const ORDER_CHAIN = 'hyperliquid';
// The first build of the order was refused before it signed: the attempt is not the one kept, or its run was cancelled
const ORDER_NOT_SIGNED = 'FuturesRouteOrderNotSigned';
// Refusals that a new quote or a later moment may pass, which the step tries again. The wallet's balance is one: its
// read may lag the swap whose delivery the backend already saw
const PASSING_ERRORS = new Set([
  'PerpsQuoteExpired', 'PerpsReviewChanged', 'PerpsOperationPending', 'PerpsNetworkFeeChanged', 'PerpsIncompleteData',
  'PerpsInsufficientDeposit', 'PerpsRouteUnavailable',
]);
const PERPS_ERROR_PATTERN = /^Perps[A-Za-z]{1,59}$/;

/**
 * A Futures order paid by a token no swap deposit takes: an open, or an increase of the open position. The token swaps
 * to the native coin of its chain as the one hop of a swap route, by that kind's own rules, and once the backend shows
 * what the swap left for the order, the app prepares the order from that coin, builds it, which claims the order at
 * the backend, and signs it. From the signature on the order has a `perpsOrder` record of its own, which tells the
 * rest of the operation (`futuresRouteOrder.ts`).
 */
export const futuresRouteOrderKind: LongOperationKind<Operation, RouteOrderLocal> = {
  kind: KIND,
  steps: [
    { id: HOP_STEP, actor: 'client', isSigned: true },
    { id: HOP_RESULT_STEP, actor: 'backend' },
    { id: OPEN_STEP, actor: 'client', isSigned: true, shouldWake: true },
  ],
  // Its market is free once it is dismissed, so its order must not come after the next one
  isEndedByDismissal: true,
  buildOperation,
  takeStep: (step, entry, attempt) => (step === OPEN_STEP
    ? takeOpen(entry, attempt)
    : swapRouteKind.takeStep(step, entry, attempt)),
  hasPendingReport: (step, entry) => (step === OPEN_STEP
    ? hasOpenReport(entry)
    : swapRouteKind.hasPendingReport!(step, entry)),
  isAwaitingSignature: (step, entry) => (step === OPEN_STEP
    ? isOpenAwaitingSignature(entry)
    : swapRouteKind.isAwaitingSignature!(step, entry)),
};

/**
 * Starts a quoted swap with the order it pays for, and returns once the backend follows the operation. The swap goes
 * at once with `enclaveToken`, and so does the order while the SDK holds it; progress arrives through
 * `updateOperations`. The order is sent only while the price of the market is within the review tolerance of
 * `order.price`, short of `order.slippage` against the order, and the deposit credits no less than `order.minAmount`;
 * otherwise the operation stops with the native coin in the wallet. Nothing starts while the market has another order
 * under way (`PerpsOperationPending`), once its position is not the one confirmed (`PerpsPositionChanged`), or where
 * its price is already past the confirmed one (`PerpsReviewChanged`).
 */
export async function futuresRouteOrderStart(
  accountId: string, enclaveToken: string, quote: ApiFuturesRouteQuote, order: ApiFuturesRouteOrderRequest,
): Promise<Operation> {
  if (!getIsFuturesAvailable()) throw new Error('PerpsUnavailable');
  const account = await fetchStoredAccount(accountId);
  const historyAddress = account.byChain.ton?.address;
  if (!canAccountTakeRoutes(account) || !historyAddress) throw new Error('This wallet cannot swap through a route.');
  if (quote.expiresAt <= Date.now()) throw new Error('The quote has expired. Review the order again.');
  if (quote.hops.length !== 1) throw new Error('PerpsReviewChanged');
  const { kind = 'open', assetId, side, leverage, price, slippage, minAmount } = order;
  if (!(Number(price) > 0) || !Number.isInteger(leverage) || leverage < 1
    || (minAmount !== undefined && !(Number(minAmount) > 0))) {
    throw new Error('PerpsReviewChanged');
  }

  const { address } = await getPerpsWallet(accountId, true);
  const maxPriceMove = Number(PERPS_REVIEW_PRICE_TOLERANCE);
  const confirmed: ConfirmedOrder = {
    kind, assetId, side, leverage, price, maxPriceMove, address,
    ...(minAmount !== undefined && { minAmount }), ...(slippage !== undefined && { slippage }),
  };
  const market = await reservePerpsRouteOrder(accountId, order);
  if (kind === 'increase') confirmed.previousSize = order.previousSize ?? market.positionSize;
  try {
    if (!isPriceConfirmed(market.price, confirmed)) throw new Error('PerpsReviewChanged');

    const local: RouteOrderLocal = {
      ...buildRouteLocal(quote),
      balancesBefore: await readRouteBalances(account, accountId, [quote.hops[0].to]),
      order: confirmed,
    };

    return await startRouteOperation<Operation>({
      kind: KIND,
      accountId,
      enclaveToken,
      local,
      path: '/perps/route/start',
      body: {
        routeId: quote.routeId,
        historyAddress,
        order: { kind, chain: ORDER_CHAIN, address, asset: assetId, side, leverage, price, maxPriceMove },
      },
      refusal: 'This order cannot start now. Try again later.',
      buildStarted: (id) => buildStartedOperation(id, accountId, local),
    });
  } finally {
    market.release();
  }
}

/**
 * How the attempt at the order that keeps a `perpsOrder` record stands, as the record is stored before the order
 * signs: `signing` once the attempt started signing, from when its record tells the operation; `unsigned` once it can
 * no longer sign, as one given up, replaced or failed, so its record has nothing to tell; `pending` while an app
 * instance may still sign it. Nothing once the operation is no longer recorded, and the record alone tells it.
 */
export async function getFuturesRouteOrderAttemptState(operationId: string, attemptId: string) {
  const local = await readLongOperationLocal(operationId) as RouteOrderLocal | undefined;
  if (!local) return undefined;

  const attempt = local.attempts?.[OPEN_STEP];
  if (attempt?.attemptId !== attemptId) return 'unsigned';
  if (attempt.signingStartedAt) return 'signing';
  return attempt.abandonedAt || attempt.failure ? 'unsigned' : 'pending';
}

/**
 * A failure to report, a given-up claim, or an order claimed and not signed, as one whose run a restart cut, is told to
 * the backend
 */
function hasOpenReport({ local, view }: Entry) {
  const attempt = local.attempts?.[OPEN_STEP];
  if (!attempt) return false;
  if (attempt.failure) return !attempt.failure.reportedAt;
  if (attempt.abandonedAt) return !attempt.abandonReportedAt;
  const isClaimed = view?.steps.some(({ id, state }) => id === OPEN_STEP && state === 'submitted');
  return Boolean(isClaimed && attempt.attemptId && !attempt.signingStartedAt);
}

/** A claim given up unsigned waits for the user's next authorization, with which a new build takes the order over */
function isOpenAwaitingSignature({ local }: Entry) {
  const attempt = local.attempts?.[OPEN_STEP];
  return Boolean(attempt?.abandonReportedAt && !attempt.signingStartedAt && !attempt.failure);
}

/**
 * Opens the order once the backend made it ready: prepares the open for what the swap left of the native coin, holds
 * it to what the user confirmed, keeps the attempt, and runs the open, whose build claims the order and whose signature
 * hands the operation to the order's own record. A failure kept from before is reported instead, once. A claimed order
 * is never built again with its attempt: one under way is left alone while fresh, and one that signed nothing is given
 * up, so a new attempt takes the order over with the next authorization.
 */
async function takeOpen(
  { id, accountId, local, view, createdAt }: Entry, { enclaveToken, isLastTry, signal }: LongOperationStepAttempt,
): Promise<LongOperationStepOutcome> {
  const attempt = local.attempts?.[OPEN_STEP];
  if (attempt?.failure) {
    return attempt.failure.reportedAt ? undefined : reportOpenFailure(id, attempt.failure, attempt.replaces);
  }
  // An order that started signing has its record, which tells what became of it
  if (attempt?.signingStartedAt) return undefined;

  const stepView = view?.steps.find((item) => item.id === OPEN_STEP);
  const data = view?.data as RouteOrderData | undefined;
  const order = data?.order;
  if (!stepView || !data || !order) return undefined;

  // A build under way, in this app instance or another, may be about to sign
  const isUnderWay = Boolean(attempt?.requestedAt && !attempt.abandonedAt
    && Date.now() - attempt.requestedAt < BUILD_REUSE_PERIOD);
  // The attempt a new build takes the order over from: a claim given up unsigned
  let replaces: string | undefined;
  if (stepView.state === 'submitted') {
    if (!attempt?.attemptId) return undefined;
    if (isUnderWay) return 'retry';
    if (!attempt.abandonReportedAt) {
      const outcome = await abandonHop(id, OPEN_STEP, attempt.attemptId);
      if (outcome !== 'reported') return outcome;
    }
    if (!enclaveToken) return 'needsAuthorization';
    replaces = attempt.attemptId;
  } else if (stepView.state !== 'ready') {
    return undefined;
  }
  if (!order.fromAmount || !enclaveToken) return undefined;
  if (!replaces && isUnderWay) return 'retry';

  // The view decides when the order goes and what it has to spend, and the confirmed order what it may be
  const confirmed = local.order;
  const coin = local.route.to;
  if ((order.kind ?? 'open') !== confirmed.kind || order.asset !== confirmed.assetId
    || order.side !== confirmed.side || order.leverage !== confirmed.leverage || order.from !== coin.tokenId) {
    return failOpen(id, 'open_not_sent', 'The order is not the one confirmed.', replaces);
  }
  if (!local.balancesBefore?.[coin.tokenId]) return failOpen(id, 'open_not_sent', NO_BALANCE_BEFORE, replaces);

  let quote: ApiPerpsQuote;
  try {
    quote = await perpsPrepareOrder(accountId, await buildOrderDraft(accountId, local, order));
  } catch (err) {
    logDebugError('futuresRouteOrder:prepare', err);
    return isLastTry || isLastingRefusal(err) ? failOpen(id, 'open_not_sent', describeReason(err), replaces) : 'retry';
  }
  // An increase adds to the side the position has now, which is the one confirmed only while nobody turned it
  const isQuoted = confirmed.kind === 'increase'
    ? quote.increaseFromSwap?.originAmount !== undefined && quote.side === confirmed.side
    : Boolean(quote.openFromSwap);
  if (!isQuoted) return failOpen(id, 'open_not_sent', 'The order was not quoted.', replaces);
  if (!isPriceConfirmed(quote.referencePrice ?? quote.markPrice, confirmed)) {
    return failOpen(id, 'price_moved', 'The price moved past what the order was confirmed with.', replaces);
  }
  // The review promised no less than this, so a native coin that lost that much of its price since pays for no order
  if (confirmed.minAmount !== undefined && Big(quote.paymentAmount).lt(confirmed.minAmount)) {
    return failOpen(id, 'price_moved', 'The deposit credits less than the order was confirmed with.', replaces);
  }

  if (confirmed.previousSize && quote.previousSize && Big(quote.previousSize).lt(confirmed.previousSize)) {
    return failOpen(id, 'open_not_sent', 'The position is smaller than the order was confirmed with.', replaces);
  }

  // The attempt is kept before the build claims the order with it. Its id is also the id of the order's record
  const attemptId = generateUuidV7();
  const next: HopAttempt = {
    attemptId, requestedAt: Date.now(),
    ...(replaces ? { replaces } : attempt?.attemptId && !attempt.failure && { previous: attempt.attemptId }),
  };
  if (!await acquireAttempt(id, OPEN_STEP, next)) return 'retry';
  if (signal.aborted) return undefined;

  const received = data.hops[0]?.toAmount ?? data.result?.toAmount;
  const route: ApiPerpsOrderRoute = {
    operationId: id, ...local.route, ...(received && { receivedAmount: received }), price: confirmed.price, createdAt,
  };
  return sendOpen(
    id, accountId, enclaveToken, quote.id, route, getWorstPrice(confirmed).toFixed(), attemptId, replaces, signal,
    isLastTry,
  );
}

/**
 * The order for what the swap left for it: exactly that much of the native coin, capped by what the confirmed swap
 * could deliver with twice its slippage of room, and by what the wallet shows arrived since the swap started. The rest
 * of what the view gives stays in the wallet, and an order whose coin has not arrived waits for it. An open spends
 * it as its budget, and an increase adds what its deposit credits to the position, at the position's leverage.
 */
async function buildOrderDraft(
  accountId: string, local: RouteOrderLocal, order: OrderData,
): Promise<ApiPerpsDraftRequest> {
  const { order: confirmed, route, confirmed: swap } = local;
  // The coin the user confirmed, as a swap deposit takes it: nothing else is ever deposited for the order
  const coin = (await perpsGetDepositAssets()).find(({ tokenId }) => tokenId === route.to.tokenId);
  const decimals = getTokenById(route.to.tokenId)?.decimals ?? coin?.decimals;
  if (!coin || coin.blockchain !== order.fromChain || decimals === undefined) throw new Error('PerpsIncompleteData');

  const most = Big(route.toAmount).times(1 + (2 * (swap?.slippage ?? 0)) / 100).round(decimals, Big.roundDown);
  const arrived = await readRouteArrival(accountId, local, local.hops.length).catch((err: unknown) => {
    logDebugError('futuresRouteOrder:arrival', err);
    throw new Error('PerpsIncompleteData');
  });
  if (arrived === undefined) throw new Error('PerpsInsufficientDeposit');
  const spend = [most, Big(arrived)].reduce((least, cap) => (least.gt(cap) ? cap : least), Big(order.fromAmount!));

  return {
    assetId: confirmed.assetId,
    side: confirmed.side,
    leverage: confirmed.leverage,
    ...(confirmed.kind === 'increase' ? { editing: true } : { amountIncludesFees: true }),
    // The dollars the coin is worth, which the record of an open keeps as its budget
    amount: spend.times(coin.openPriceUsd ?? coin.priceUsd).round(2, Big.roundDown).toFixed(),
    depositFrom: {
      tokenId: coin.tokenId,
      symbol: coin.symbol,
      decimals: coin.decimals,
      blockchain: coin.blockchain,
      priceUsd: coin.priceUsd,
      exactAmount: spend.toFixed(),
    },
    ...(confirmed.slippage !== undefined && { slippage: confirmed.slippage }),
  };
}

/**
 * Whether the price the order is or would be built at is within the confirmed move of the price the user reviewed, and
 * short of the worst price, past which the order would not fill
 */
function isPriceConfirmed(currentPrice: string, confirmed: ConfirmedOrder) {
  const { price, maxPriceMove, side } = confirmed;
  const built = Big(currentPrice);
  const worst = getWorstPrice(confirmed);
  return built.gt(0) && built.minus(price).abs().lte(Big(price).times(maxPriceMove))
    && (side === 'long' ? built.lt(worst) : built.gt(worst));
}

/** The furthest price the order may fill at: the slippage counts from the price the user reviewed */
function getWorstPrice({ price, side, slippage }: ConfirmedOrder) {
  return Big(price).times(Big(1).plus(Big(normalizePerpsSlippage(slippage)).times(side === 'long' ? 1 : -1)));
}

/**
 * Runs the prepared open. Its build claims the order at the backend; right before it signs, the attempt is marked as
 * signing, from when it is never built again. Once the backend accepted the signed order the step is over, and the
 * open goes on by itself: its record tells the deposit and the order.
 */
async function sendOpen(
  id: string, accountId: string, enclaveToken: string, quoteId: string, route: ApiPerpsOrderRoute, worstPrice: string,
  attemptId: string, replaces: string | undefined, signal: AbortSignal, isLastTry: boolean,
): Promise<LongOperationStepOutcome> {
  const accepted = new Deferred();
  let isSigning = false;
  let failure: unknown;
  const run = executePerpsRouteOrder(accountId, enclaveToken, quoteId, attemptId, {
    route,
    worstPrice,
    claim: { id, step: OPEN_STEP, attemptId, ...(replaces && { replaces }) },
    beforeSigning: async () => {
      // A run cancelled meanwhile signs nothing, nor does an attempt another instance gave up or the operation stopped
      if (signal.aborted || !await startSigning(id, OPEN_STEP, attemptId) || signal.aborted) {
        throw new Error(ORDER_NOT_SIGNED);
      }
      isSigning = true;
    },
    onAccepted: () => accepted.resolve(),
    onFailed: (err) => { failure = err; },
  }).then((operation): ApiPerpsOperation | { error: string } => operation, (err: unknown) => {
    logDebugError('futuresRouteOrder:open', err);
    failure = err;
    return { error: describeReason(err) };
  });

  const ended = await Promise.race([run, accepted.promise.then(() => undefined)]);
  if (!ended) return undefined;

  const reason = ended.error ?? '';
  if (signal.aborted || reason === ORDER_NOT_SIGNED) return undefined;
  // The order is another attempt's, or past taking: this attempt claimed nothing
  if (FOLLOWED_CODES.has(reason)) {
    await dropAttempt(id, OPEN_STEP, attemptId);
    return undefined;
  }
  if (reason === 'OPERATION_NOT_FOUND') return settleStepReport(id, 'unknown');
  // The key was not read, so nothing was signed: the claim is given up and waits for a fresh authorization
  if (isAuthError(reason) || reason === PERPS_ROUTE_OWNER_UNPROVEN) {
    return await giveUpOwnAttempt(id, attemptId) ? 'needsAuthorization' : 'retry';
  }
  // Nothing signed, and a new quote or a later moment may pass, as after a request that failed on its way: the claim,
  // if the build made one, is given up for the next try
  if (!isSigning && !isLastTry && !isLastingRefusal(failure ?? reason)) {
    await giveUpOwnAttempt(id, attemptId);
    return 'retry';
  }
  // The backend accepted no order, so no deposit was sent for it, and the coin stays in the wallet
  return failOpen(id, 'open_not_sent', reason || 'The order was not sent.', attemptId, replaces);
}

/**
 * Gives up an attempt of this app instance that signed nothing, at once, as no other instance acts on it: in one write
 * it is marked so that it is never signed, then the backend is told, which lets a new attempt take the order over.
 * Whether the backend took the report.
 */
async function giveUpOwnAttempt(id: string, attemptId: string) {
  const now = Date.now();
  // Without the time its build was asked for, the attempt no longer reads as one an instance still acts on
  await updateAttempt(id, attemptId, ({ signingStartedAt: _, requestedAt: __, ...rest }) => ({
    ...rest, abandonedAt: now,
  }));
  try {
    if (await reportLongOperationStepAbandoned(id, OPEN_STEP, attemptId) !== 'reported') return false;
  } catch (err) {
    logDebugError('futuresRouteOrder:giveUp', err);
    return false;
  }
  await updateAttempt(id, attemptId, (attempt) => ({ ...attempt, abandonReportedAt: Date.now() }));
  return true;
}

async function updateAttempt(id: string, attemptId: string, update: (attempt: HopAttempt) => HopAttempt) {
  await updateLongOperationLocal(id, (current) => {
    const { attempts } = current as RouteOrderLocal;
    const attempt = attempts?.[OPEN_STEP];
    if (attempt?.attemptId !== attemptId || attempt.failure) return current;
    return { ...current, attempts: { ...attempts, [OPEN_STEP]: update(attempt) } };
  });
}

/**
 * Stops the operation at the order: keeps the failure with the attempt, so a report that does not go is made again with
 * the step, and reports it. `fingerprint` is the attempt the failure is of, and `replaces` the given-up claim that
 * attempt was to take over.
 */
async function failOpen(id: string, code: string, message: string, fingerprint?: string, replaces?: string) {
  const failure: HopFailure = { code, message, ...(fingerprint && { fingerprint }) };
  if (!await keepHopFailure(id, OPEN_STEP, failure)) return 'retry';
  return reportOpenFailure(id, failure, replaces);
}

/**
 * Tells the backend a kept failure of the order. The backend takes the failure of a claimed order only under the
 * attempt that holds it, and an attempt that was to take a given-up claim over may not have claimed the order, which
 * the given-up one then still holds. So the failure is told under that one first, and counts as told only once both
 * reports went.
 */
async function reportOpenFailure(id: string, failure: HopFailure, replaces?: string) {
  if (replaces && replaces !== failure.fingerprint) {
    try {
      const report = await reportLongOperationStepFailed(id, OPEN_STEP, failure.code, failure.message, replaces);
      if (report === 'failed') return 'retry';
    } catch (err) {
      logDebugError('futuresRouteOrder:reportOpenFailure', err);
      return 'retry';
    }
  }
  return reportHopFailure(id, OPEN_STEP, failure);
}

/** A refusal that neither a new quote nor a later moment passes */
function isLastingRefusal(err: unknown) {
  const reason = describeReason(err);
  if (PASSING_ERRORS.has(reason)) return false;
  if (PERPS_ERROR_PATTERN.test(reason)) return true;
  return err instanceof ApiServerError && err.statusCode !== undefined && err.statusCode >= 400
    && err.statusCode < 500 && err.statusCode !== 408 && err.statusCode !== 429;
}

/**
 * The operation while the backend follows it: the swap as its hop stands, and the order's two steps as one that waits
 * for the app. Once the order started signing, it names the order's record, which is kept under the attempt's id and
 * tells the operation instead (`composeFuturesRouteOrders`).
 */
function buildOperation(base: LongOperationBase, { local, view }: Entry): Operation {
  const { steps, error, wake, ...fields } = base;
  const data = view?.data as RouteOrderData | undefined;
  const states: Partial<Record<string, ApiOperationStepState>> = Object.fromEntries(
    steps.map(({ id, state }) => [id, state]),
  );
  const open = states[OPEN_STEP] ?? 'pending';
  const received = data?.hops[0]?.toAmount ?? data?.result?.toAmount;
  const attempt = local.attempts?.[OPEN_STEP];
  // An order the app found not sent is not sent, also where the backend took its build as accepted from a lost answer
  const failure = base.state === 'completed' ? attempt?.failure : undefined;
  const { kind, assetId, side, leverage, price } = local.order;

  return {
    ...fields,
    ...(failure && { state: 'needsAttention' as const }),
    kind: KIND,
    steps: [
      { id: 'swap', state: getSwapState(states[HOP_STEP], states[HOP_RESULT_STEP]) },
      { id: 'deposit', state: failure ? 'failed' : open },
      { id: 'trade', state: open === 'done' && !failure ? 'done' : 'pending' },
    ],
    ...(failure
      ? { error: { code: 'open_not_sent' as const, message: failure.message } }
      : error && { error: error as NonNullable<Operation['error']> }),
    // The app is woken to sign the order, which it then deposits for
    ...(wake && { wake: { step: 'deposit' as const } }),
    route: { ...local.route, ...(received && { receivedAmount: received }) },
    order: {
      kind, assetId, side, leverage, price, ...(data?.order.fromAmount && { fromAmount: data.order.fromAmount }),
    },
    ...(attempt?.signingStartedAt && attempt.attemptId && { orderId: attempt.attemptId }),
  };
}

/** The swap's one step: under way from its build until the backend's follow of its swap ends */
function getSwapState(hop: ApiOperationStepState = 'pending', result: ApiOperationStepState = 'pending') {
  if (result === 'done') return 'done';
  if (hop === 'failed' || result === 'failed') return 'failed';
  return hop === 'pending' ? 'pending' : 'running';
}

/** An operation the backend follows that the storage cannot give back: under way, as its swap is */
function buildStartedOperation(id: string, accountId: string, local: RouteOrderLocal): Operation {
  const now = Date.now();
  const { kind, assetId, side, leverage, price } = local.order;
  return {
    id,
    kind: KIND,
    accountId,
    state: 'running',
    createdAt: now,
    updatedAt: now,
    steps: [{ id: 'swap', state: 'running' }, { id: 'deposit', state: 'pending' }, { id: 'trade', state: 'pending' }],
    route: local.route,
    order: { kind, assetId, side, leverage, price },
  };
}
