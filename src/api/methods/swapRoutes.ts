import type {
  LongOperationBase, LongOperationEntry, LongOperationKind, LongOperationStepAttempt, LongOperationStepOutcome,
} from '../common/longOperations';
import type {
  ApiAccountAny,
  ApiChain,
  ApiOperation,
  ApiOperationStepState,
  ApiSubmitGasfullTransferOptions,
  ApiSwapBuildTransactionRequest,
  ApiSwapCexBuildRequest,
  ApiSwapCexLabel,
  ApiSwapEstimateRequestErrors,
  ApiSwapEstimateResponse,
  ApiSwapHistoryItem,
  ApiSwapRouteErrorCode,
  ApiSwapRouteEstimateRequest,
  ApiSwapRouteEstimateResult,
  ApiSwapRouteHop,
  ApiSwapRouteHopClaim,
  ApiSwapRouteOperation,
  ApiSwapRouteQuote,
  ApiSwapRouteStep,
  ApiSwapRouteToken,
  ApiTransferPayload,
  EVMChain,
} from '../types';
import type { SwapRouteFields } from './swap';
import { ApiCommonError, ApiSwapError, ApiTransactionError, EvmSmartAccountError } from '../types';

import { DEFAULT_TIMEOUT, SWAP_API_VERSION } from '../../config';
import { Big } from '../../lib/big.js';
import { parseAccountId } from '../../util/account';
import { bigintMax, bigintMin } from '../../util/bigint';
import { getChainConfig, getIsSupportedChain } from '../../util/chain';
import { fromDecimal, MAX_TOKEN_DECIMALS, toDecimal } from '../../util/decimals';
import { logDebugError } from '../../util/logs';
import { generateUuidV7 } from '../../util/random';
import { pause, withTimeout } from '../../util/schedulers';
import { isSameCexLabel } from '../../util/swap/cex';
import { canAutoSubmitCexDeposit, shouldBlockUnsupportedNearIntentsMemo } from '../../util/swap/cexDeposit';
import { findNativeToken, getChainByTokenId, getNativeToken } from '../../util/tokens';
import chains from '../chains';
import { fetchStoredAccount } from '../common/accounts';
import { callBackendPost } from '../common/backend';
import { formatBackendAuthToken } from '../common/backendAuth';
import { getBackendConfigCache } from '../common/cache';
import { DepositTokenMismatchError, resolveSwapDepositContract } from '../common/depositToken';
import {
  confirmLongOperation, forgetLongOperation, forgetUnknownLongOperation, readLongOperation,
  reportLongOperationStepAbandoned, reportLongOperationStepFailed, startLongOperation, updateLongOperationLocal,
} from '../common/longOperations';
import { canAccountTakeRoutes } from '../common/routeAccounts';
import { ARE_SWAP_ROUTES_SHOWN, getSwapItemTokenId, PRICE_MOVED_BUILD_ERROR } from '../common/swap';
import { getTokenById } from '../common/tokens';
import { MINUTE, SEC } from '../constants';
import { ApiServerError } from '../errors';
import { getBackendAuthToken } from './other';
import {
  prepareDexSendPath, swapBuildTransfer, swapCexCreateTransaction, swapCexFailUnpaid, swapCexSubmit, swapEstimate,
  swapSubmit,
} from './swap';
import { checkTransactionDraft } from './transfer';

type Operation = ApiSwapRouteOperation;

/** A hop as the backend's view describes it */
interface RouteHopData {
  from: string;
  to: string;
  fromChain: string;
  toChain: string;
  toDecimals: number;
  quotedFromAmount: string;
  quotedToAmount: string;
  quotedToMinAmount: string;
  fromAmount?: string;
  route?: 'dex' | 'cex';
  label?: string;
  swapId?: string;
  toAmount?: string;
}

/** The fields of the backend's view the app reads */
interface RouteData {
  route: { slippage: number };
  addresses: Record<string, string>;
  hops: RouteHopData[];
  result?: { toAmount: string };
}

/** What the app keeps of an attempt at a hop, written before the step that needs it */
export interface HopAttempt {
  /** Made before the hop's first build, which claims the hop with it */
  attemptId?: string;
  /** The build the attempt asked for, sent again with the same attempt when its answer was lost */
  build?: HopBuild;
  /** When the build was first asked for */
  requestedAt?: number;
  swapId?: string;
  /** Set right before the hop is signed: from then on it is never signed again, and the backend tells what became of it */
  signingStartedAt?: number;
  /** Set once its secret could not be read, so nothing was signed: the claim waits for a fresh authorization */
  unsignedAt?: number;
  /**
   * Set once an instance found the claim stale and never marked as signing, as a reload between the build and the
   * signature leaves it: from then on it is never signed, and the hop is built again with a new attempt that replaces it
   */
  abandonedAt?: number;
  /** When the backend took the report that the claim was given up */
  abandonReportedAt?: number;
  /** The given-up attempt this one takes the hop over from */
  replaces?: string;
  /**
   * The stale attempt the record kept when this one was made at a hop the view showed ready: the backend may have
   * claimed the hop with it, the answer lost and the view behind. A build the backend refuses as taken brings it back,
   * so the claim it holds is given up and taken over as any stale one is
   */
  previous?: string;
  /** A failure to report, kept once the backend took the report too, so the attempt is never signed after it */
  failure?: HopFailure;
}

type HopBuild =
  | { route: 'dex'; request: ApiSwapBuildTransactionRequest }
  | { route: 'cex'; request: ApiSwapCexBuildRequest };

export interface HopFailure {
  code: string;
  message: string;
  /** The attempt the claimed step was taken with */
  fingerprint?: string;
  /** When the backend took the report */
  reportedAt?: number;
}

/** A hop as the user confirmed it, which holds what the hop spends and the least it delivers */
interface ConfirmedHop {
  from: string;
  to: string;
  /** The hop's input in the confirmed quote */
  fromAmount: string;
  /** The least the confirmed quote of the hop delivers */
  toMinAmount: string;
  /** The least the hop may deliver (`getHopFloors`). Absent in a route confirmed with a slippage for each hop */
  floor?: string;
  fromDecimals?: number;
  toDecimals?: number;
  /** Whether the hop was confirmed on a DEX or through an exchange */
  route?: 'dex' | 'cex';
  /**
   * The exchange the hop was confirmed through, whose terms the user accepted with the route; none for a DEX hop, and
   * none for an exchange quote that names no label. A new quote of the hop through an exchange is taken only when the
   * hop was confirmed through that same exchange, as the terms of any other were never accepted
   */
  cexLabel?: string;
}

/** What the app keeps of the operation beside the backend's view: what the user confirmed, and each hop's attempt */
export interface SwapRouteLocal {
  route: Operation['route'];
  hops: ApiSwapRouteHop[];
  /**
   * The quote the user confirmed. A hop is taken only for its tokens, spends no more than it allows and is held to its
   * minimum, whatever the backend's view says. Absent in a route started before the app kept it.
   */
  confirmed?: { slippage: number; hops: ConfirmedHop[] };
  /**
   * What the wallet held of each coin a step after the first spends, in minimal units, read from the chain before the
   * route started. Such a step spends only what the balance shows arrived since, and none goes without it.
   */
  balancesBefore?: Partial<Record<string, string>>;
  /**
   * By step. A kind that keeps a route's hops with a step of its own after them keeps that step's attempt here too,
   * under the same rules
   */
  attempts?: Partial<Record<string, HopAttempt>>;
}

type RouteLocal = SwapRouteLocal;
type Entry = LongOperationEntry<RouteLocal>;

/** What became of telling the backend about a step */
type StepReport = 'reported' | 'unknown' | 'failed';

const KIND: Operation['kind'] = 'swapRoute';
const HOP_STEPS: readonly ApiSwapRouteStep[] = ['hop1', 'hop2', 'hop3'];
const MAX_HOP_QUOTES = 4;
// What an exchange may deliver under its order unless told less, in percent
const EXCHANGE_SLIPPAGE = 1;
// The finest a venue takes, in percent
const MIN_HOP_SLIPPAGE = 0.01;
// The estimate's refusal of a pair no provider serves
export const PAIR_NOT_FOUND = 'Pair not found';
// A build answers these once another attempt took the hop or the route moved on, which its next view shows
export const FOLLOWED_CODES = new Set(['STEP_TAKEN', 'STEP_NOT_READY']);
// A step whose spending nothing on the device can hold to what arrived is never taken
export const NO_BALANCE_BEFORE = 'The balance from before the swap is not known.';
const NOT_ARRIVED = 'The wallet does not show what the swap before delivered.';
/** The app's own reasons, about where the coin is: the backend stops the route with `hop_not_sent` for them */
const FUNDS_CODES = new Set<string | undefined>(
  ['hop_not_arrived', 'hop_funds_unknown'] satisfies ApiSwapRouteErrorCode[],
);
// The most of a hop's network fee a later step may spend back, in minimal units, as the fee is the backend's figure. On
// EVM it is a million gas at a busy price. Only these chains' coins are in the middle of a route
const MAX_COUNTED_FEE: Partial<Record<ApiChain, bigint>> = {
  ton: 1_000_000_000n,
  ethereum: 20_000_000_000_000_000n,
  base: 1_000_000_000_000_000n,
  arbitrum: 1_000_000_000_000_000n,
  optimism: 1_000_000_000_000_000n,
  bnb: 5_000_000_000_000_000n,
  polygon: 1_000_000_000_000_000_000n,
  avalanche: 50_000_000_000_000_000n,
  solana: 10_000_000n,
  tron: 30_000_000n,
};
// The most network fee a DEX hop goes for, in the native coin, as the fee is the backend's figure: about $30, which
// leaves room for the message fee a bridge takes
const MAX_HOP_FEE: Record<EVMChain, string> = {
  ethereum: '0.02',
  base: '0.02',
  arbitrum: '0.02',
  optimism: '0.02',
  robinhood: '0.02',
  bnb: '0.07',
  avalanche: '6',
  polygon: '600',
  monad: '3500',
  hyperliquid: '0.5',
  arc: '30',
};
// The kinds of venue a hop is built for. The kind comes from the backend, and one of another is built as neither
export const HOP_ROUTES: ReadonlySet<string> = new Set(['dex', 'cex']);
// Reading the secret failed: the authorization no longer signs, and nothing was sent
const AUTH_ERRORS = new Set<string>([ApiCommonError.InvalidPassword]);
const AUTH_ERROR_PATTERNS = [
  'Failed to export the private key', 'session_expired',
  // LayerZero's signing account, before anything is signed
  'Unable to unlock VT signing account',
];
// A send refused before it reached the chain
const UNSENT_SUBMIT_ERRORS = new Set<string>([
  ApiCommonError.InvalidPassword, ApiTransactionError.InsufficientBalance, ApiSwapError.SafetyCheckFailed,
  EvmSmartAccountError.UserOperationMismatch, EvmSmartAccountError.GaslessFeeAboveLimit,
  EvmSmartAccountError.BundlerNotConfigured,
]);
// An exchange needs a moment after it made its deposit address before it sees a deposit to it
const CEX_DEPOSIT_ADDRESS_WAIT = 5 * SEC;
// A claimed hop whose build answer was lost is built again with the same attempt this long after it was asked for. A
// claim older than that, as one a restart left, may have a build that no longer runs, so it is reported as not sent.
export const BUILD_REUSE_PERIOD = MINUTE;

/**
 * The attempts this app instance made, with the signal of the run that made each. Another instance keeps the same record
 * of the operation, as a second tab does, and may sign its own attempt any moment until it marks it as signing, so only
 * an attempt of a run of this instance that was not cancelled is built again and signed here. Any other attempt is left
 * alone while it is fresh, and reported as not sent once it is not.
 */
const ownAttempts = new Map<string, AbortSignal>();

/**
 * A swap no provider quotes as a pair, made as hops through native coins. The app takes each hop: it quotes it, builds
 * it, which claims it at the backend, signs and sends it; the backend follows each hop's swap and makes the next ready.
 */
export const swapRouteKind: LongOperationKind<Operation, RouteLocal> = {
  kind: KIND,
  steps: HOP_STEPS.flatMap((step, index) => [
    { id: step, actor: 'client' as const, isSigned: true, ...(index > 0 && { shouldWake: true }) },
    { id: `${step}Result`, actor: 'backend' as const },
  ]),
  buildOperation,
  takeStep,
  // A failure to report, a given-up claim, or a hop claimed and not signed, as one whose run a restart cut, is told to
  // the backend
  hasPendingReport: (step, { local, view }) => {
    const attempt = local.attempts?.[step as ApiSwapRouteStep];
    if (!attempt) return false;
    if (attempt.failure) return !attempt.failure.reportedAt;
    if (attempt.abandonedAt) return !attempt.abandonReportedAt;
    const isClaimed = view?.steps.some(({ id, state }) => id === step && state === 'submitted');
    return Boolean(isClaimed && attempt.attemptId && !attempt.signingStartedAt && !attempt.unsignedAt);
  },
  // A claim whose secret could not be read, or one given up unsigned, waits for the user's next authorization: the first
  // is signed with it while fresh, and a stale or given-up one is built again with a new attempt that replaces it
  isAwaitingSignature: (step, { local }) => {
    const attempt = local.attempts?.[step as ApiSwapRouteStep];
    return Boolean((attempt?.unsignedAt || attempt?.abandonReportedAt) && !attempt.signingStartedAt
      && !attempt.failure);
  },
};

/**
 * Quotes a pair `swapEstimate` found no quote for as a route through native coins. The app asks only for a wallet that
 * signs without the user, since each hop after the first is signed when it is ready.
 */
export async function swapRouteEstimate(
  accountId: string, request: ApiSwapRouteEstimateRequest,
): Promise<ApiSwapRouteEstimateResult> {
  const account = await fetchStoredAccount(accountId);
  const tonWallet = account.byChain.ton;
  const historyAddress = tonWallet?.address;
  if (!canAccountTakeRoutes(account) || !historyAddress) return { error: PAIR_NOT_FOUND };
  // The backend returns the tester-only `debug` only to the proven owner of `historyAddress`, as for `swapEstimate`
  const authToken = formatBackendAuthToken(tonWallet);

  const { swapVersion } = await getBackendConfigCache();
  const answer = await callBackendPost<ApiSwapRouteEstimateResult | ApiSwapEstimateRequestErrors>(
    '/swap/route/estimate',
    {
      from: request.from,
      to: request.to,
      fromAmount: request.fromAmount,
      slippage: request.slippage,
      historyAddress,
      addresses: getAddresses(account),
      nativeBalances: request.nativeBalances,
      swapVersion: swapVersion ?? SWAP_API_VERSION,
    },
    { ...(authToken && { authToken }), isAllowBadRequest: true },
  );
  if ('errors' in answer) return { error: answer.errors.map(({ msg }) => msg).join(', ') };
  if ('error' in answer) return answer;
  // A route through a venue the app cannot build for, or whose hops do not make the swap asked for, is not offered
  if (answer.hops.some(({ estimate }) => !HOP_ROUTES.has(estimate.route)) || !isRouteConnected(answer, request)) {
    return { error: PAIR_NOT_FOUND, ...(answer.debug && { debug: answer.debug }) };
  }
  const quote = withHopTotals({ ...await withFirstHopSendPath(accountId, answer), slippage: request.slippage });
  return quote ?? { error: PAIR_NOT_FOUND, ...(answer.debug && { debug: answer.debug }) };
}

/**
 * Whether the hops of a quoted route make the swap asked for: from its token to its token, for no more than its amount,
 * each hop after the first selling the native coin the one before it delivers, and no more of it than that one is quoted
 * to deliver. No hop swaps a coin for itself
 */
export function isRouteConnected(
  { fromAmount, hops }: Pick<ApiSwapRouteQuote, 'fromAmount' | 'hops'>,
  request: Pick<ApiSwapRouteEstimateRequest, 'from' | 'to' | 'fromAmount'>,
) {
  const first = hops[0];
  const last = hops[hops.length - 1];
  if (!first || !isHopAsset(first.from, request.from, getChainByTokenId(request.from))
    || !isHopAsset(last.to, request.to, getChainByTokenId(request.to))
    || Big(fromAmount).gt(request.fromAmount) || Big(first.estimate.fromAmount).gt(request.fromAmount)
    || hops.some(({ from, to }) => isHopAsset(to, from, getChainByTokenId(from)))) {
    return false;
  }

  return hops.slice(1).every(({ from, estimate }, index) => {
    const previous = hops[index];
    return from === previous.to && from === findNativeToken(getChainByTokenId(from))?.tokenId
      && Big(estimate.fromAmount).lte(previous.estimate.toAmount);
  });
}

/**
 * The route with its first DEX hop quoted as the wallet's own send path takes it, as `swapEstimate` quotes a pair: the
 * form checks the balance against that hop's fee, which a batch with an approval raises. Later hops pay out of what the
 * hop before them delivered, and are quoted again when they go.
 */
export async function withFirstHopSendPath<T extends ApiSwapRouteQuote>(accountId: string, quote: T): Promise<T> {
  const [first, ...rest] = quote.hops;
  if (first?.estimate.route !== 'dex') return quote;

  const { chain, estimate } = await prepareDexSendPath(accountId, first.estimate);
  const raise = Big(estimate.networkFee || 0).minus(first.estimate.networkFee || 0);
  const chainFee = quote.networkFeeByChain[chain];
  return {
    ...quote,
    hops: [{ ...first, estimate }, ...rest],
    networkFeeByChain: raise.gt(0) && chainFee !== undefined
      ? { ...quote.networkFeeByChain, [chain]: Big(chainFee).plus(raise).toString() }
      : quote.networkFeeByChain,
  };
}

/**
 * Counts one slippage off the quoted output, whatever minimum the backend answers. Nothing for a route whose hops cannot
 * keep it, as when a gas reserve takes what a hop delivers
 */
export function withHopTotals<T extends ApiSwapRouteQuote>(quote: T): T | undefined {
  const { hops, slippage } = quote;
  if (hops.some(({ estimate, gasReserve }) => !Big(estimate.fromAmount).gt(0) || !Big(estimate.toAmount).gt(0)
    || !Big(getQuotedToMin(estimate)).gt(0) || Big(gasReserve ?? 0).lt(0))) return undefined;

  const { to, estimate } = hops[hops.length - 1];
  const toAmount = getLesserAmount(quote.toAmount, estimate.toAmount);
  const toMinAmount = keepSlippage(toAmount, slippage).round(getDecimals(to), Big.roundDown);
  if (!toMinAmount.gt(0)) return undefined;

  const total = { ...quote, toAmount, toMinAmount: toMinAmount.toFixed() };
  return getHopFloors(total).some((floor, index) => Big(floor).gt(hops[index].estimate.toAmount)) ? undefined : total;
}

/**
 * What each hop has to deliver for the hops after it, at their quoted rates and gas reserves, to reach `toMinAmount`.
 * Never under the hop's own quote less the slippage, as an inflated rate of a later hop would lower what it needs
 */
function getHopFloors({ hops, toMinAmount, slippage }: ApiSwapRouteQuote) {
  const floors = [Big(toMinAmount).toFixed()];
  for (let index = hops.length - 1; index > 0; index--) {
    const { fromAmount, toAmount } = hops[index].estimate;
    const { to, estimate, gasReserve } = hops[index - 1];
    const needed = Big(floors[0]).times(fromAmount).div(toAmount).plus(gasReserve ?? 0);
    const own = keepSlippage(estimate.toAmount, slippage);
    floors.unshift((needed.gt(own) ? needed : own).round(getDecimals(to), Big.roundUp).toFixed());
  }
  return floors;
}

function keepSlippage(amount: string, slippage: number) {
  return Big(amount).times(Big(100).minus(slippage)).div(100);
}

function getDecimals(tokenId: string) {
  return getTokenById(tokenId)?.decimals ?? MAX_TOKEN_DECIMALS;
}

export function getLesserAmount(a: string, b: string) {
  return Big(b).lt(a) ? b : a;
}

/** The least a hop's quote promises: its minimum on a DEX, its amount through an exchange, which promises none */
function getQuotedToMin(estimate: ApiSwapRouteQuote['hops'][number]['estimate']) {
  return estimate.route === 'dex' ? estimate.toMinAmount : estimate.toAmount;
}

/**
 * Starts a quoted route and returns once the backend follows it. The first hop goes at once with `enclaveToken`, and
 * so do the next ones while the SDK holds it; progress arrives through `updateOperations`. A start the backend refused
 * leaves nothing behind and throws; one whose answer was lost is answered as started, and keeps its operation until a
 * read tells whether the backend has it.
 */
export async function swapRouteStart(
  accountId: string, enclaveToken: string, quote: ApiSwapRouteQuote,
): Promise<Operation> {
  const account = await fetchStoredAccount(accountId);
  const historyAddress = account.byChain.ton?.address;
  if (!canAccountTakeRoutes(account) || !historyAddress) throw new Error('This wallet cannot swap through a route.');
  if (quote.expiresAt <= Date.now()) throw new Error('The quote has expired. Review the swap again.');

  const local: RouteLocal = {
    ...buildRouteLocal(quote),
    balancesBefore: await readRouteBalances(account, accountId, quote.hops.slice(1).map(({ from }) => from)),
  };

  return startRouteOperation<Operation>({
    kind: KIND,
    accountId,
    enclaveToken,
    local,
    path: '/swap/route/start',
    body: { routeId: quote.routeId, historyAddress },
    refusal: 'This swap cannot start now. Try again later.',
    buildStarted: (id) => buildStartedOperation(id, accountId, local),
  });
}

/** What the app keeps of a quoted route it starts: the route, its hops, and the quote the user confirmed */
export function buildRouteLocal(quote: ApiSwapRouteQuote): SwapRouteLocal {
  const first = quote.hops[0];
  const last = quote.hops[quote.hops.length - 1];
  const floors = getHopFloors(quote);

  return {
    route: {
      from: toRouteToken(first.from),
      to: toRouteToken(last.to),
      fromAmount: quote.fromAmount,
      toAmount: quote.toAmount,
      toMinAmount: quote.toMinAmount,
    },
    hops: quote.hops.map(({ from, to }) => ({ from: toRouteToken(from), to: toRouteToken(to) })),
    confirmed: {
      slippage: quote.slippage,
      hops: quote.hops.map(({ from, to, estimate }, index) => ({
        from,
        to,
        fromAmount: estimate.fromAmount,
        toMinAmount: getQuotedToMin(estimate),
        floor: floors[index],
        fromDecimals: getTokenById(from)?.decimals,
        toDecimals: getTokenById(to)?.decimals,
        route: estimate.route,
        ...(estimate.route === 'cex' && { cexLabel: estimate.cexLabel }),
      })),
    },
  };
}

/**
 * The wallet's balance of each native coin, in minimal units, as its chain tells it. Never the backend's figure, as what
 * a step may spend is measured from it. Throws when a coin cannot be read, and for one that is not its chain's own.
 */
export async function readRouteBalances(account: ApiAccountAny, accountId: string, tokenIds: string[]) {
  const { network } = parseAccountId(accountId);
  return Object.fromEntries(await Promise.all(tokenIds.map(async (tokenId) => {
    const chain = getChainByTokenId(tokenId);
    const address = account.byChain[chain]?.address;
    if (!address || tokenId !== findNativeToken(chain)?.tokenId) throw new Error('The route cannot be followed.');
    return [tokenId, (await chains[chain].getWalletBalance(network, address)).toString()];
  }))) as Record<string, string>;
}

/**
 * How much of the coin the first `count` hops deliver the wallet has got since the route started: what its balance grew
 * by, plus the fees those hops were built with, each up to `MAX_COUNTED_FEE`. Nothing while the balance did not grow, or
 * its growth with the whole fees is under the least the last of the hops may deliver, as when the node lags the delivery.
 */
export async function readRouteArrival(accountId: string, local: SwapRouteLocal, count: number) {
  const { confirmed, balancesBefore, attempts } = local;
  const hop = confirmed?.hops[count - 1];
  const before = hop && balancesBefore?.[hop.to];
  if (!confirmed || !hop || before === undefined) return undefined;

  const chain = getChainByTokenId(hop.to);
  const { decimals } = getNativeToken(chain);
  const balances = await readRouteBalances(await fetchStoredAccount(accountId), accountId, [hop.to]);
  const fees = confirmed.hops.slice(0, count).flatMap(({ from }, index) => {
    if (getChainByTokenId(from) !== chain) return [];
    // The backend counts the same figure into the delivery it tells
    const fee = attempts?.[HOP_STEPS[index]]?.build?.request.networkFee;
    return [bigintMax(fromDecimal(fee || '0', decimals), 0n)];
  });
  const growth = BigInt(balances[hop.to]) - BigInt(before);
  const delivered = fees.reduce((sum, fee) => sum + fee, growth);
  const arrived = fees.reduce((sum, fee) => sum + bigintMin(fee, MAX_COUNTED_FEE[chain] ?? 0n), growth);

  const sold = attempts?.[HOP_STEPS[count - 1]]?.build?.request.fromAmount ?? hop.fromAmount;
  const least = fromDecimal(getHopBound(hop, sold, confirmed.slippage, decimals), decimals);
  return growth > 0n && delivered >= least ? toDecimal(arrived, decimals) : undefined;
}

/**
 * Starts an operation whose first step is a hop of a route, and returns once the backend follows it. `path` creates it
 * on the backend from `body` and what the core names the operation by, authorized for the account's TON wallet. A start
 * the backend refused leaves nothing behind and throws; one whose answer was lost is answered as started, by
 * `buildStarted` when the storage cannot give it back, and keeps its operation until a read tells whether the backend
 * has it.
 */
export function startRouteOperation<T extends ApiOperation>({
  kind, accountId, enclaveToken, local, path, body, refusal, buildStarted,
}: {
  kind: T['kind'];
  accountId: string;
  enclaveToken: string;
  local: AnyLiteral;
  path: string;
  body: AnyLiteral;
  /** What a start the backend answered without the operation throws */
  refusal: string;
  buildStarted: (id: string) => T;
}): Promise<T> {
  return startLongOperation({ kind, accountId, local, enclaveToken }, async (start, signal) => {
    let isMaybeCreated = false;
    try {
      const authToken = await getBackendAuthToken(accountId, enclaveToken);
      isMaybeCreated = true;
      await callBackendPost(path, {
        ...body,
        operation: { id: start.id, secretHash: start.secretHash, ...(start.wake && { wake: start.wake }) },
      }, { authToken, signal });
      if (!await confirmLongOperation(start.id)) {
        // The backend answered its read without the operation, so it follows none
        isMaybeCreated = false;
        throw new Error(refusal);
      }
    } catch (err) {
      // A start the backend refused, or never got, created nothing, and nothing was sent
      if (!isMaybeCreated || isBackendRefusal(err)) {
        await forgetLongOperation(start.id)
          .catch((forgetError: unknown) => logDebugError('startRouteOperation', forgetError));
        throw err;
      }
      // One whose answer was lost may have created the operation, which then holds the wallet's one running route and
      // waits for its first hop: it is answered as started, so the app follows it rather than offer it again, and the
      // reads of the operations take it up with the authorization the start holds, or forget it once the backend
      // shows it does not have it
      logDebugError('startRouteOperation', err);
    }
    // The operation started, so a read that fails now answers it as started rather than a failed start, which the user
    // could otherwise start again while the first one runs
    const operation = await readLongOperation(start.id).catch((err: unknown) => {
      logDebugError('startRouteOperation', err);
      return undefined;
    });
    return (operation as T | undefined) ?? buildStarted(start.id);
  });
}

/** A request the backend answered with a refusal of it, so it changed nothing; a rate limit refuses before the route */
function isBackendRefusal(err: unknown) {
  return err instanceof ApiServerError && err.statusCode !== undefined && err.statusCode >= 400
    && err.statusCode < 500 && err.statusCode !== 408;
}

/**
 * The least the backend lets a hop deliver for `fromAmount`: the minimum of its confirmed quote for that input, less one
 * more slippage. It is above the floor of a hop only where much more arrived than was quoted.
 */
export function getHopBound(
  quote: { fromAmount: string; toMinAmount: string }, fromAmount: string, slippage: number, decimals: number,
) {
  return Big(quote.toMinAmount)
    .times(fromAmount).div(quote.fromAmount)
    .times(1 - slippage / 100)
    .round(decimals, Big.roundDown)
    .toFixed();
}

/**
 * What a hop spends: the amount the backend's view gives it, held to what the user confirmed. The first hop spends at
 * most the route's confirmed amount, and a later one at most its confirmed input with twice the slippage of room, as
 * the hop before it may deliver more than quoted. What the view gives beyond that stays in the wallet; the backend
 * takes a hop that swaps less than its view.
 */
export function getHopSpend(
  index: number, viewAmount: string, routeFromAmount: string, confirmed: Pick<ConfirmedHop, 'fromAmount'>,
  slippage: number, decimals: number,
) {
  const most = index === 0
    ? Big(routeFromAmount)
    : Big(confirmed.fromAmount).times(1 + (2 * slippage) / 100).round(decimals, Big.roundDown);
  return Big(viewAmount).gt(most) ? most.toFixed() : viewAmount;
}

function takeStep(step: string, entry: Entry, attempt: LongOperationStepAttempt) {
  const index = HOP_STEPS.indexOf(step as ApiSwapRouteStep);
  return index === -1 ? Promise.resolve() : takeHop(index, entry, attempt);
}

/**
 * Takes a hop once the backend made it ready: quotes it, holds the quote to the hop's bound, keeps the attempt, builds
 * the hop, which claims it, and signs and sends it. A failure kept from before is reported instead, once. A claimed hop
 * is never quoted again: the instance that made the attempt asks for its build again with the same attempt shortly after
 * a lost answer, any other instance leaves it alone for as long, and it is reported as not sent once it is older. A hop
 * that started signing is the backend's to follow.
 */
async function takeHop(
  index: number, entry: Entry, { enclaveToken, isLastTry, signal }: LongOperationStepAttempt,
): Promise<LongOperationStepOutcome> {
  const { id, accountId, local, view } = entry;
  const step = HOP_STEPS[index];
  const attempt = local.attempts?.[step];
  if (attempt?.failure) return attempt.failure.reportedAt ? undefined : reportHopFailure(id, step, attempt.failure);
  if (attempt?.signingStartedAt) return undefined;

  const stepView = view?.steps.find((item) => item.id === step);
  const data = view?.data as RouteData | undefined;
  const hop = data?.hops[index];
  if (!stepView || !data || !hop) return undefined;

  // A build asked for shortly before is asked for again as it was, also while the view has not caught up with its claim
  const isAttemptFresh = Boolean(attempt?.build && attempt.requestedAt
    && Date.now() - attempt.requestedAt < BUILD_REUSE_PERIOD);
  const isOwnAttempt = Boolean(attempt?.attemptId && ownAttempts.get(attempt.attemptId)?.aborted === false);
  // The attempt a new build takes the hop over from: a claim given up unsigned
  let replaces: string | undefined;
  if (stepView.state === 'submitted') {
    if (!attempt?.attemptId) return undefined;
    if (!attempt.abandonedAt && isAttemptFresh) {
      // Another instance may be about to sign its claim, and one without the authorization waits for it to go stale
      if (!isOwnAttempt || !enclaveToken) return 'retry';
      return sendKeptHop(index, entry, enclaveToken, attempt, hop, signal, isLastTry);
    }
    if (!attempt.abandonReportedAt) {
      const outcome = await abandonHop(id, step, attempt.attemptId);
      if (outcome !== 'reported') return outcome;
    }
    // The hop is built again with a new attempt at once while the authorization is held, and on Continue otherwise
    if (!enclaveToken) return 'needsAuthorization';
    replaces = attempt.attemptId;
  } else if (stepView.state !== 'ready') {
    return undefined;
  }
  if (!hop.fromAmount || !enclaveToken) return undefined;
  if (!replaces && attempt?.attemptId && isAttemptFresh) {
    if (!isOwnAttempt) return 'retry';
    return sendKeptHop(index, entry, enclaveToken, attempt, hop, signal, isLastTry);
  }

  // The view decides when a hop goes and what it has to swap, and the confirmed quote what the hop may be
  const confirmedHop = local.confirmed?.hops[index];
  if (local.confirmed && (!confirmedHop || hop.from !== confirmedHop.from || hop.to !== confirmedHop.to)) {
    return failHop(id, step, 'hop_not_sent', 'The hop is not the one the swap was confirmed with.', replaces);
  }
  // Without it no later step may go, so the first one does not either
  if (!local.balancesBefore || (index > 0 && !local.balancesBefore[hop.from])) {
    return failHop(id, step, 'hop_not_sent', NO_BALANCE_BEFORE, replaces);
  }
  const slippage = local.confirmed?.slippage ?? data.route.slippage;
  const quoted = confirmedHop ?? { fromAmount: hop.quotedFromAmount, toMinAmount: hop.quotedToMinAmount };
  const toDecimals = confirmedHop?.toDecimals ?? hop.toDecimals;
  let fromAmount = confirmedHop
    ? getHopSpend(index, hop.fromAmount, local.route.fromAmount, confirmedHop, slippage,
      confirmedHop.fromDecimals ?? getTokenById(hop.from)?.decimals ?? 0)
    : hop.fromAmount;
  if (index > 0) {
    const arrived = await readHopArrival(accountId, local, index);
    if (!Number(arrived)) return isLastTry ? failUnfundedHop(id, step, arrived, replaces) : 'retry';
    if (Big(fromAmount).gt(arrived!)) fromAmount = arrived!;
  }

  const account = await fetchStoredAccount(accountId);
  const fromAddress = account.byChain[hop.fromChain as ApiChain]?.address;
  const toAddress = account.byChain[hop.toChain as ApiChain]?.address;
  const historyAddress = account.byChain.ton?.address;
  if (!fromAddress || !toAddress || !historyAddress) {
    return failHop(id, step, 'hop_not_sent', 'The wallet has no address on a chain of the route.', replaces);
  }

  const floor = confirmedHop?.floor;
  const bound = getHopLeast(index, local, getHopBound(quoted, fromAmount, slippage, toDecimals));

  let estimate: ApiSwapEstimateResponse;
  let hopSlippage = slippage;
  try {
    const request = {
      from: hop.from, to: hop.to, fromAmount, slippage, fromAddress, toAddress, shouldTryDiesel: false,
    };
    if (floor === undefined) {
      estimate = await swapEstimate(accountId, request);
    } else {
      const expected = Big(hop.quotedToAmount).times(fromAmount).div(hop.quotedFromAmount);
      ({ estimate, slippage: hopSlippage } = await quoteHopWithin(accountId, request, bound, expected));
    }
  } catch (err) {
    logDebugError('swapRoute:quote', err);
    return isLastTry ? failHop(id, step, 'no_quote', describeReason(err), replaces) : 'retry';
  }
  if ('error' in estimate) {
    return isLastTry || estimate.error === PAIR_NOT_FOUND
      ? failHop(id, step, 'no_quote', estimate.error, replaces)
      : 'retry';
  }
  if (!HOP_ROUTES.has(estimate.route)) {
    return isLastTry
      ? failHop(id, step, 'no_quote', 'The hop was quoted through an unknown kind of venue.', replaces)
      : 'retry';
  }

  // An estimate for another pair or a larger input than asked would build a hop the user did not confirm
  if (!isHopAsset(estimate.from, hop.from, hop.fromChain) || !isHopAsset(estimate.to, hop.to, hop.toChain)
    || Big(estimate.fromAmount).gt(fromAmount)) {
    return failHop(id, step, 'hop_not_sent', 'The quote is not for the hop.', replaces);
  }
  if (Big(getQuotedToMin(estimate)).lt(bound)) {
    return failHop(id, step, 'price_moved', 'The price moved past the slippage.', replaces);
  }
  const networkFee = estimate.route === 'dex' ? estimate.realNetworkFee ?? estimate.networkFee : undefined;
  if (!isHopFeeAllowed(hop.from, networkFee)) {
    return failHop(id, step, 'hop_not_sent', 'The network fee is too high.', replaces);
  }
  // A DEX may change, as its bound holds the price, but an exchange whose terms the user never accepted is not taken.
  // The estimate leaves the exchange to the best quote, so one through another exchange only shows the pair still
  // trades: the hop is built through the confirmed one, which quotes it again at the build and is held to the bound
  if (confirmedHop && estimate.route === 'cex' && confirmedHop.route !== 'cex') {
    return isLastTry
      ? failHop(id, step, 'no_quote', 'No exchange the swap was confirmed with quoted the hop.', replaces)
      : 'retry';
  }

  const build: HopBuild = estimate.route === 'dex'
    ? {
      route: 'dex',
      request: {
        from: hop.from,
        to: hop.to,
        fromAmount: estimate.fromAmount,
        toAmount: estimate.toAmount,
        toMinAmount: estimate.toMinAmount,
        swapMode: 'exact_in',
        slippage: hopSlippage,
        fromAddress,
        toAddress,
        historyAddress,
        shouldTryDiesel: false,
        dexLabel: estimate.dexLabel,
        dexRouterLabel: estimate.dexRouterLabel || undefined,
        needsBatch: estimate.needsBatch,
        networkFee,
        swapFee: estimate.swapFee,
        ourFee: estimate.ourFee,
        routes: estimate.routes,
      },
    }
    : {
      route: 'cex',
      request: {
        from: hop.from,
        to: hop.to,
        fromAmount: estimate.fromAmount,
        toAmount: estimate.toAmount,
        swapMode: 'exact_in',
        // Half of what is left at most, as the exchange prices the hop again for its order
        ...(floor !== undefined && {
          slippage: Math.min(
            EXCHANGE_SLIPPAGE, Number(getRoom(Big(estimate.toAmount), bound).div(2).round(2, Big.roundDown)),
          ),
        }),
        swapFee: estimate.swapFee,
        cexLabel: confirmedHop?.route === 'cex' && !isSameCexLabel(estimate.cexLabel, confirmedHop.cexLabel)
          ? (confirmedHop.cexLabel || 'changelly') as ApiSwapCexLabel
          : estimate.cexLabel,
        toAddress,
        ...await readDepositFeeInToCoin(accountId, hop, estimate.fromAmount),
      },
    };

  // The attempt is kept before the build claims the hop with it, so a lost answer is asked for again with the same one.
  // A new quote takes a new attempt: one the backend claimed earlier answers its own build, which is too old to sign.
  const attemptId = generateUuidV7();
  // Another instance that quoted the hop meanwhile goes on with its own attempt, and this one waits for it
  const next: HopAttempt = {
    attemptId, build, requestedAt: Date.now(),
    ...(replaces ? { replaces } : attempt?.attemptId && !attempt.failure && { previous: attempt.attemptId }),
  };
  if (!await acquireAttempt(id, step, next)) return 'retry';
  ownAttempts.set(attemptId, signal);
  if (signal.aborted) return undefined;

  return sendHop(index, entry, enclaveToken, toClaim(id, step, next), build, hop, signal, isLastTry);
}

/** The least a hop may deliver: what it was confirmed to, and `bound`, under which the backend refuses it */
function getHopLeast(index: number, local: SwapRouteLocal, bound: string) {
  const floor = local.confirmed?.hops[index]?.floor;
  const least = floor !== undefined && Big(floor).gt(bound) ? floor : bound;
  // A last hop that swaps less than its share may not deliver under the minimum the route was confirmed with
  return index === local.hops.length - 1 && Big(least).lt(local.route.toMinAmount) ? local.route.toMinAmount : least;
}

/**
 * Quotes a hop with the most slippage at which the venue still promises `least`. A bridge may take the slippage on each
 * of its legs, so it is lowered until the promise holds. A quote that cannot hold it is answered as it came.
 */
async function quoteHopWithin(
  accountId: string, request: Parameters<typeof swapEstimate>[1] & { slippage: number }, least: string, expected: Big,
) {
  const most = request.slippage;
  // The rate may have come back since a hop before took all the slippage, which only a new quote tells
  let slippage = toSlippage(getRoom(expected, least), most) || most;
  for (let count = 1; ; count++) {
    const estimate = await swapEstimate(accountId, { ...request, slippage });
    if ('error' in estimate || estimate.route !== 'dex' || count === MAX_HOP_QUOTES
      || Big(estimate.toMinAmount).gte(least) || Big(estimate.toAmount).lte(least)) {
      return { estimate, slippage };
    }
    const room = getRoom(Big(estimate.toAmount), least);
    const taken = getRoom(Big(estimate.toAmount), estimate.toMinAmount);
    // What still takes too much after the slippage was scaled down is a fee that does not scale with it
    const next = toSlippage(count === 1 ? room.div(taken).times(slippage) : room.minus(taken).plus(slippage), most)
      || MIN_HOP_SLIPPAGE;
    if (next >= slippage) return { estimate, slippage };
    slippage = next;
  }
}

/** How far `amount` may fall to `least`, in percent */
function getRoom(amount: Big, least: string) {
  return Big(100).minus(Big(least).times(100).div(amount));
}

/** The slippage to ask for within `room`, up to `most`: the venue prices the hop again for the build, so some is left */
function toSlippage(room: Big, most: number) {
  const margin = Math.min(most / 50, Number(room) / 5);
  return Math.max(0, Math.min(most, Number(room.minus(margin).round(2, Big.roundDown))));
}

/**
 * The fee of an exchange deposit that pays the native coin of its own chain, which the deposit's gas then comes out of:
 * the backend credits it to what the balance shows delivered, as it credits a DEX build's fee. Any other hop, or a fee
 * the chain could not price, sends none
 */
async function readDepositFeeInToCoin(
  accountId: string, hop: RouteHopData, fromAmount: string,
): Promise<{ networkFee: string } | undefined> {
  const chain = hop.fromChain as ApiChain;
  if (!getIsSupportedChain(chain) || hop.toChain !== chain) return undefined;
  if (hop.to !== getNativeToken(chain).tokenId) return undefined;
  const token = getTokenById(hop.from);
  if (!token) return undefined;
  try {
    const draft = await checkTransactionDraft(chain, {
      accountId,
      toAddress: getChainConfig(chain).feeCheckAddress,
      tokenAddress: token.tokenAddress,
      amount: fromDecimal(fromAmount, token.decimals),
    });
    // What the deposit takes from the wallet, the part of an attached amount that comes back left out
    const fee = draft.explainedFee?.realFee?.nativeSum ?? draft.explainedFee?.fullFee?.nativeSum;
    return fee === undefined ? undefined : { networkFee: toDecimal(fee, getNativeToken(chain).decimals) };
  } catch (err) {
    logDebugError('swapRoute:depositFee', err);
    return undefined;
  }
}

/** Whether the estimate names the hop's asset: as the hop does, or as the backend's wire may (`TON`, a bare address) */
function isHopAsset(estimateAsset: string, hopAsset: string, chain: string) {
  return estimateAsset === hopAsset || getSwapItemTokenId(estimateAsset, chain as ApiChain) === hopAsset;
}

/** Whether a hop may go for the network fee. Its token has to name a chain, as the limit is the chain's */
function isHopFeeAllowed(from: string, networkFee = '0') {
  const chain = getChainByTokenId(from);
  if (!getIsSupportedChain(chain)) return false;
  const limit = (MAX_HOP_FEE as Partial<Record<ApiChain, string>>)[chain];
  return limit === undefined || Big(networkFee).lte(limit);
}

/** What a build of the attempt claims the hop with, naming the given-up attempt it takes the hop over from */
function toClaim(id: string, step: ApiSwapRouteStep, attempt: HopAttempt): ApiSwapRouteHopClaim {
  return { id, step, attemptId: attempt.attemptId!, ...(attempt.replaces && { replaces: attempt.replaces }) };
}

/**
 * Gives up a claim found stale and never marked as signing, as a reload between the build and the signature leaves
 * it, rather than reporting the hop as not sent: in one write of the record the attempt is marked so that no instance
 * ever signs it, then the backend is told, which keeps the route waiting for the user and lets a new attempt take the
 * hop over. `reported` once the backend took it; otherwise what the step answers
 */
export async function abandonHop(
  id: string, step: string, attemptId: string,
): Promise<LongOperationStepOutcome | 'reported'> {
  let isAbandoned = false;
  await updateLongOperationLocal(id, (current) => {
    const { attempts } = current as RouteLocal;
    const attempt = attempts?.[step];
    // Another instance may have marked it as signing, reported it, or replaced it with its own meanwhile
    if (attempt?.attemptId !== attemptId || attempt.signingStartedAt || attempt.failure) return current;
    isAbandoned = true;
    if (attempt.abandonedAt) return current;
    if (isAttemptLive(attempt)) {
      isAbandoned = false;
      return current;
    }
    return { ...current, attempts: { ...attempts, [step]: { ...attempt, abandonedAt: Date.now() } } };
  });
  if (!isAbandoned) return 'retry';

  let report: StepReport;
  try {
    report = await reportLongOperationStepAbandoned(id, step, attemptId);
  } catch (err) {
    logDebugError('swapRoute:abandonHop', err);
    return 'retry';
  }
  if (report !== 'reported') return settleStepReport(id, report);
  await updateLongOperationLocal(id, (current) => {
    const { attempts } = current as RouteLocal;
    const attempt = attempts?.[step];
    if (attempt?.attemptId !== attemptId || !attempt.abandonedAt) return current;
    return { ...current, attempts: { ...attempts, [step]: { ...attempt, abandonReportedAt: Date.now() } } };
  });
  return 'reported';
}

/** `readRouteArrival` for a hop after the first, zero when nothing arrived. Nothing when the chain did not tell in time */
function readHopArrival(accountId: string, local: SwapRouteLocal, index: number) {
  const arrival = readRouteArrival(accountId, local, index).then((arrived) => arrived ?? '0', (err: unknown) => {
    logDebugError('swapRoute:arrival', err);
    return undefined;
  });
  return withTimeout(arrival, DEFAULT_TIMEOUT, undefined);
}

/** Stops a hop with nothing to spend, or with a balance the chain did not tell */
function failUnfundedHop(id: string, step: string, arrived: string | undefined, fingerprint?: string) {
  return arrived === undefined
    ? failHop(id, step, 'hop_funds_unknown', 'The balance could not be read.', fingerprint)
    : failHop(id, step, 'hop_not_arrived', NOT_ARRIVED, fingerprint);
}

/**
 * Sends the hop with the build its fresh attempt kept. One of more than the wallet still shows arrived, as when the user
 * spent the coin meanwhile, is left until it is stale, when the hop is given up and built anew for what is there.
 */
async function sendKeptHop(
  index: number, entry: Entry, enclaveToken: string, attempt: HopAttempt, hop: RouteHopData, signal: AbortSignal,
  isLastTry: boolean,
): Promise<LongOperationStepOutcome> {
  const { id, accountId, local } = entry;
  const step = HOP_STEPS[index];
  const build = attempt.build!;
  if (index > 0) {
    const arrived = await readHopArrival(accountId, local, index);
    if (!Number(arrived)) return isLastTry ? failUnfundedHop(id, step, arrived, attempt.attemptId) : 'retry';
    if (Big(build.request.fromAmount).gt(arrived!)) return 'retry';
  }
  return sendHop(index, entry, enclaveToken, toClaim(id, step, attempt), build, hop, signal, isLastTry);
}

/** Builds the hop, which claims it at the backend, then signs and sends it */
async function sendHop(
  index: number, entry: Entry, enclaveToken: string, claim: ApiSwapRouteHopClaim, build: HopBuild, hop: RouteHopData,
  signal: AbortSignal, isLastTry: boolean,
): Promise<LongOperationStepOutcome> {
  const { id, accountId, local } = entry;
  const step = HOP_STEPS[index];
  const buildRouteFields = (swapId: string) => buildSwapRouteFields(entry, step, build, swapId);
  const canSign = () => (
    index > 0
      ? hasHopArrived(accountId, local, index, build.request.fromAmount)
      : isChainReachable(accountId, hop.fromChain as ApiChain)
  );
  if (build.route === 'dex') {
    return sendDexHop(
      id, step, accountId, enclaveToken, claim, build.request, buildRouteFields, canSign, signal, isLastTry,
    );
  }

  const confirmedHop = local.confirmed?.hops[index];
  const least = confirmedHop?.floor !== undefined
    ? getHopLeast(index, local, getHopBound(
      confirmedHop, build.request.fromAmount, local.confirmed!.slippage, confirmedHop.toDecimals ?? hop.toDecimals,
    ))
    : undefined;
  return sendCexHop(
    id, step, accountId, enclaveToken, claim, build.request, buildRouteFields, hop, least, canSign, signal, isLastTry,
  );
}

/**
 * What the history row of a hop's swap says of the route until the backend's own row comes: the history shows the route
 * as one swap from the first signature on, and no hop beside it. A hop of another kind of operation is a plain swap.
 */
function buildSwapRouteFields(
  { id, kind, local, view }: Entry, step: ApiSwapRouteStep, build: HopBuild, swapId: string,
): SwapRouteFields {
  const hops = (view?.data as RouteData | undefined)?.hops;
  if (!ARE_SWAP_ROUTES_SHOWN || kind !== KIND || !hops) return {};
  if (step !== HOP_STEPS[0]) return { routeSwapId: hops[0].swapId };

  const { request } = build;
  return {
    route: {
      operationId: id,
      revision: 0,
      state: 'running',
      toAmount: local.route.toAmount,
      hops: hops.map(({ from, to, quotedFromAmount, quotedToAmount }, index) => (index === 0 ? {
        from,
        to,
        state: 'running',
        fromAmount: request.fromAmount,
        toAmount: request.toAmount ?? quotedToAmount,
        route: build.route,
        label: build.route === 'dex' ? build.request.dexRouterLabel : build.request.cexLabel,
        swapId,
      } : {
        from, to, state: 'waiting', fromAmount: quotedFromAmount, toAmount: quotedToAmount,
      })),
    },
  };
}

async function sendDexHop(
  id: string, step: ApiSwapRouteStep, accountId: string, enclaveToken: string, claim: ApiSwapRouteHopClaim,
  request: ApiSwapBuildTransactionRequest, buildRouteFields: (swapId: string) => SwapRouteFields,
  canSign: () => Promise<boolean>, signal: AbortSignal, isLastTry: boolean,
): Promise<LongOperationStepOutcome> {
  let built: Awaited<ReturnType<typeof swapBuildTransfer>>;
  try {
    built = await swapBuildTransfer(accountId, enclaveToken, { ...request }, claim);
  } catch (err) {
    return handleBuildFailure(id, step, claim.attemptId, err, isLastTry);
  }
  if ('error' in built) return handleBuildFailure(id, step, claim.attemptId, built.error, isLastTry);
  if (signal.aborted) return undefined;

  if (!await canSign()) return 'retry';
  if (signal.aborted) return undefined;
  if (!await startSigning(id, step, claim.attemptId, built.id)) return undefined;
  // A run cancelled while the mark was kept signs nothing, and the backend stops the hop it claimed at its own time
  if (signal.aborted) return undefined;
  const historyItem: ApiSwapHistoryItem = {
    id: built.id,
    timestamp: Date.now(),
    status: 'pendingTrusted',
    from: request.from,
    fromAddress: request.fromAddress,
    fromAmount: request.fromAmount,
    to: request.to,
    toAmount: request.toAmount!,
    networkFee: request.networkFee!,
    swapFee: request.swapFee!,
    ourFee: request.ourFee,
    hashes: [],
    transactionIds: {},
    ...buildRouteFields(built.id),
  };

  let result: Awaited<ReturnType<typeof swapSubmit>>;
  try {
    result = await swapSubmit(
      built.chain, accountId, enclaveToken, built.transfers, historyItem, false, built.transaction, built.calls,
      built.transactionRequest, built.needsBatch, canHopStillGo,
    );
  } catch (err) {
    return handleSubmitFailure(id, step, claim.attemptId, err);
  }
  if ('error' in result) return handleSubmitFailure(id, step, claim.attemptId, result.error);
  return undefined;
}

/**
 * Asked right before the signing mark: a send that fails after it may have gone, so a connection lost while the hop was
 * built has to show up here. The claim is unsigned yet, so it is tried again, and given up for Continue once stale.
 */
async function isChainReachable(accountId: string, chain: ApiChain) {
  const { address } = (await fetchStoredAccount(accountId)).byChain[chain]!;
  const balance = chains[chain].getWalletBalance(parseAccountId(accountId).network, address);
  return withTimeout(balance.then(() => true), DEFAULT_TIMEOUT, false);
}

/** `isChainReachable` for a hop after the first, which the user may also have spent the coin of while it was built */
async function hasHopArrived(accountId: string, local: SwapRouteLocal, index: number, fromAmount: string) {
  const arrived = await readHopArrival(accountId, local, index);
  return arrived !== undefined && Big(fromAmount).lte(arrived);
}

/** What the exchange deposit of a hop sends, by the token's id. The catalogue's decimals count only once confirmed */
async function readDepositToken(chain: ApiChain, tokenId: string) {
  const native = findNativeToken(chain);
  const decimals = tokenId === native?.tokenId ? native.decimals : getTokenById(tokenId)?.decimals;
  if (decimals === undefined) throw new Error('The token is not in the catalogue.');
  return { decimals, contract: await resolveSwapDepositContract(chain, { tokenId, decimals }, true) };
}

async function sendCexHop(
  id: string, step: ApiSwapRouteStep, accountId: string, enclaveToken: string, claim: ApiSwapRouteHopClaim,
  request: ApiSwapCexBuildRequest, buildRouteFields: (swapId: string) => SwapRouteFields, hop: RouteHopData,
  least: string | undefined, canSign: () => Promise<boolean>, signal: AbortSignal, isLastTry: boolean,
): Promise<LongOperationStepOutcome> {
  const chain = getChainByTokenId(hop.from);
  let token: { decimals: number; contract?: string };
  try {
    token = await readDepositToken(chain, hop.from);
  } catch (err) {
    logDebugError('swapRoute:depositToken', err);
    return isLastTry || err instanceof DepositTokenMismatchError
      ? failHop(id, step, 'hop_not_sent', 'The token of the deposit could not be confirmed.', claim.attemptId)
      : 'retry';
  }
  if (signal.aborted) return undefined;

  let created: Awaited<ReturnType<typeof swapCexCreateTransaction>>;
  try {
    created = await swapCexCreateTransaction(accountId, enclaveToken, request, claim, buildRouteFields);
  } catch (err) {
    return handleBuildFailure(id, step, claim.attemptId, err, isLastTry);
  }

  const { swap } = created;
  const memo = swap.cex?.payinExtraId;
  // From here the exchange's order exists, and nothing was sent to it yet
  const refuseOrder = async (code: string, message: string) => {
    // The order goes first, as nothing returns to it once the hop has failed
    await swapCexFailUnpaid(accountId, enclaveToken, swap.id, message);
    return failHop(id, step, code, message, claim.attemptId);
  };
  if (!swap.cex) return refuseOrder('hop_not_sent', 'The exchange answered with an unexpected order.');
  if (shouldBlockUnsupportedNearIntentsMemo(swap.cexLabel, chain, memo) || !canAutoSubmitCexDeposit(chain, memo)) {
    return refuseOrder('hop_not_sent', 'The deposit needs a memo this chain cannot carry.');
  }
  // An order of another exchange, for other assets, a larger amount or another payout is not what the user confirmed
  if (!isHopAsset(swap.from, hop.from, hop.fromChain) || !isHopAsset(swap.to, hop.to, hop.toChain)
    || Big(swap.fromAmount).gt(request.fromAmount) || !isSameAddress(swap.cex.payoutAddress, request.toAddress)
    || !isSameCexLabel(swap.cexLabel, request.cexLabel)) {
    return refuseOrder('hop_not_sent', 'The exchange order does not match the hop.');
  }
  // The exchange prices the hop again for its order, and may deliver less than it names by the slippage it was given
  if (least !== undefined && (!(Number(swap.toAmount) > 0)
    || keepSlippage(swap.toAmount, request.slippage ?? EXCHANGE_SLIPPAGE).lt(least))) {
    return refuseOrder('price_moved', 'The price moved past the slippage.');
  }

  await pause(CEX_DEPOSIT_ADDRESS_WAIT);
  if (!await canSign()) return 'retry';
  if (signal.aborted) return undefined;
  if (!await startSigning(id, step, claim.attemptId, swap.id)) return undefined;
  if (signal.aborted) return undefined;

  const payload = memo ? { type: 'comment', text: memo } satisfies ApiTransferPayload : undefined;
  const transferOptions: ApiSubmitGasfullTransferOptions = {
    enclaveToken,
    accountId,
    fee: fromDecimal(swap.networkFee || '0', getNativeToken(chain).decimals),
    amount: fromDecimal(swap.fromAmount, token.decimals),
    toAddress: swap.cex.payinAddress,
    tokenAddress: token.contract,
    payload,
  };

  let result: Awaited<ReturnType<typeof swapCexSubmit>>;
  try {
    result = await swapCexSubmit(chain, transferOptions, swap.id, undefined, undefined, canHopStillGo);
  } catch (err) {
    return handleSubmitFailure(id, step, claim.attemptId, err);
  }
  if ('error' in result && result.error) return handleSubmitFailure(id, step, claim.attemptId, result.error);
  return undefined;
}

/**
 * A build the backend refused claimed nothing, as the backend claims a hop only with the build it answers. One whose
 * answer was lost may have claimed it, and is asked for again with the same attempt, which the backend answers with the
 * build it kept. A provider that quotes again for the build may find the price moved under the minimum of the quote the
 * hop was built from, as a firm quote with no slippage leaves no room: the hop is then quoted again with a new attempt,
 * and reported as `price_moved` once out of tries.
 */
async function handleBuildFailure(
  id: string, step: ApiSwapRouteStep, attemptId: string, err: unknown, isLastTry: boolean,
): Promise<LongOperationStepOutcome> {
  // The backend may have claimed the hop before the build read the key, so the claim waits for Continue as one whose
  // send could not read it does, rather than being reported as not sent
  if (isAuthError(err)) return await markUnsigned(id, step, attemptId) ? 'needsAuthorization' : undefined;
  if (err instanceof ApiServerError) {
    // The hop is another attempt's, or past taking: this attempt claimed nothing, and kept, it would be taken for a stale
    // claim of this instance's and reported as not sent
    if (FOLLOWED_CODES.has(err.message)) {
      await dropAttempt(id, step, attemptId);
      return undefined;
    }
    if (err.message === 'OPERATION_NOT_FOUND') return settleStepReport(id, 'unknown');
    // The claim holds a build to the hop's bound, and refuses one whose new quote fell under it as a mismatch
    if (PRICE_MOVED_BUILD_ERROR.test(err.message) || err.message === 'OPERATION_MISMATCH') {
      if (isLastTry) return failHop(id, step, 'price_moved', err.message, attemptId);
      await dropAttempt(id, step, attemptId);
      return 'retry';
    }
    if (err.statusCode !== undefined && err.statusCode >= 400 && err.statusCode < 500 && err.statusCode !== 429) {
      return failHop(id, step, 'hop_not_sent', err.message, attemptId);
    }
  }
  logDebugError('swapRoute:build', err);
  return 'retry';
}

/**
 * A send whose secret could not be read signed nothing, as another authorization replaced the one the route kept: the
 * mark that keeps the hop from being signed twice goes, and the claim waits for a fresh authorization, with which it is
 * signed while still fresh. A send otherwise refused before anything reached the chain is reported as not sent. Any
 * other failure may have sent the hop, which the backend finds in the hop's swap and the destination balance.
 */
async function handleSubmitFailure(
  id: string, step: ApiSwapRouteStep, attemptId: string, err: unknown,
): Promise<LongOperationStepOutcome> {
  logDebugError('swapRoute:submit', err);
  if (isAuthError(err)) return await stopSigning(id, step, attemptId) ? 'needsAuthorization' : undefined;
  if (UNSENT_SUBMIT_ERRORS.has(describeReason(err))) {
    return failHop(id, step, 'hop_not_sent', describeReason(err), attemptId);
  }
  return undefined;
}

/**
 * Whether the swap of a hop is not over with the failure of its send, so it is not shown as failed: a send the key could
 * not be read for signed nothing and waits for Continue, and one with no known reason may have gone
 */
function canHopStillGo(err: unknown) {
  return isAuthError(err) || !UNSENT_SUBMIT_ERRORS.has(describeReason(err));
}

/** Takes the signing mark back from an attempt that signed nothing. Whether it was the attempt that had the mark */
async function stopSigning(id: string, step: string, attemptId: string) {
  let isStopped = false;
  await updateLongOperationLocal(id, (current) => {
    const { attempts } = current as RouteLocal;
    const attempt = attempts?.[step];
    if (attempt?.attemptId !== attemptId || !attempt.signingStartedAt || attempt.failure) return current;
    isStopped = true;
    const { signingStartedAt: _, ...rest } = attempt;
    return { ...current, attempts: { ...attempts, [step]: { ...rest, unsignedAt: Date.now() } } };
  });
  return isStopped;
}

/**
 * Marks the kept attempt as one that signed nothing for want of the key, unless it was marked as signing or reported.
 * Whether it was marked
 */
async function markUnsigned(id: string, step: string, attemptId: string) {
  let isMarked = false;
  await updateLongOperationLocal(id, (current) => {
    const { attempts } = current as RouteLocal;
    const attempt = attempts?.[step];
    if (attempt?.attemptId !== attemptId || attempt.signingStartedAt || attempt.failure) return current;
    isMarked = true;
    return { ...current, attempts: { ...attempts, [step]: { ...attempt, unsignedAt: Date.now() } } };
  });
  return isMarked;
}

/**
 * Forgets an attempt whose build the backend refused, so the hop is quoted again; one signing or failed stays. One that
 * was to take over a given-up claim leaves that claim given up, as the backend still holds the hop with it
 */
export async function dropAttempt(id: string, step: string, attemptId: string) {
  await updateLongOperationLocal(id, (current) => {
    const { attempts } = current as RouteLocal;
    const kept = attempts?.[step];
    if (kept?.attemptId !== attemptId || kept.signingStartedAt || kept.failure) return current;
    const { [step]: _, ...rest } = attempts!;
    if (kept.replaces) {
      const now = Date.now();
      const abandoned: HopAttempt = { attemptId: kept.replaces, abandonedAt: now, abandonReportedAt: now };
      return { ...current, attempts: { ...rest, [step]: abandoned } };
    }
    // The stale attempt the backend may hold the hop with comes back, to be given up once the view shows the claim
    if (kept.previous) return { ...current, attempts: { ...rest, [step]: { attemptId: kept.previous } } };
    return { ...current, attempts: rest };
  });
}

/** An attempt an instance still acts on: one asked for a build within the reuse period, signing, or failed */
function isAttemptLive(attempt: HopAttempt) {
  return Boolean(attempt.signingStartedAt || attempt.failure
    || (attempt.requestedAt && Date.now() - attempt.requestedAt < BUILD_REUSE_PERIOD));
}

/**
 * Keeps the attempt the build is about to claim the hop with, unless another instance sharing the record kept its own
 * meanwhile, still fresh, signing or failed: two instances that quoted the same hop would otherwise replace each other's,
 * and the one whose build the backend claimed could then sign nothing. Whether it was kept
 */
export async function acquireAttempt(id: string, step: string, attempt: HopAttempt) {
  let isKept = false;
  await updateLongOperationLocal(id, (current, view) => {
    const { attempts } = current as RouteLocal;
    const kept = attempts?.[step];
    if (kept && kept.attemptId !== attempt.attemptId && isAttemptLive(kept)) return current;
    // The view the record holds now may show the hop claimed, as the kept attempt's lost build did: only an attempt
    // that takes a given-up claim over goes on, and the kept one stays to be given up first
    const stepState = view?.steps.find(({ id: stepId }) => stepId === step)?.state;
    if (stepState && stepState !== 'ready' && !attempt.replaces) return current;
    isKept = true;
    return { ...current, attempts: { ...attempts, [step]: attempt } };
  });
  return isKept;
}

/**
 * Marks the hop as signing, from when it is never signed again, unless it must not be signed: the operation stopped,
 * or its attempt is no longer the one kept or was reported as not sent, as another app instance sharing the record does
 * once the attempt is stale. Whether it was marked.
 */
export async function startSigning(id: string, step: string, attemptId: string, swapId?: string) {
  const operation = await readLongOperation(id);
  if (operation?.state !== 'running') return false;

  let isMarked = false;
  // The view is read again with the mark, in one transaction: a stop the backend sent after the read above signs nothing
  await updateLongOperationLocal(id, (current, view) => {
    const { attempts } = current as RouteLocal;
    const attempt = attempts?.[step];
    if (view?.state !== 'running' || attempt?.attemptId !== attemptId || attempt.failure || attempt.abandonedAt) {
      return current;
    }
    isMarked = true;
    const { unsignedAt: _, ...rest } = attempt;
    return {
      ...current,
      attempts: { ...attempts, [step]: { ...rest, ...(swapId && { swapId }), signingStartedAt: Date.now() } },
    };
  });
  return isMarked;
}

/**
 * Keeps a failure with the hop's attempt, so a report that does not go is made again with the step, and reports it.
 */
async function failHop(
  id: string, step: string, code: string, message: string, fingerprint?: string,
): Promise<LongOperationStepOutcome> {
  const failure: HopFailure = { code, message, ...(fingerprint && { fingerprint }) };
  if (!await keepHopFailure(id, step, failure)) return 'retry';
  return reportHopFailure(id, step, failure);
}

/**
 * Keeps a failure with the step's attempt. Not when another instance that kept its own attempt meanwhile takes the
 * step, as the failure is not its. Whether it is this instance's to report
 */
export async function keepHopFailure(id: string, step: string, failure: HopFailure) {
  let isOthers = false;
  try {
    await updateLongOperationLocal(id, (current) => {
      const { attempts } = current as RouteLocal;
      const kept = attempts?.[step];
      isOthers = Boolean(kept?.attemptId && kept.attemptId !== failure.fingerprint && isAttemptLive(kept));
      if (isOthers) return current;
      return { ...current, attempts: { ...attempts, [step]: { ...kept, failure } } };
    });
  } catch (err) {
    // A report that does not go is lost with the restart, and the backend stops the hop at its own time
    logDebugError('swapRoute:keepHopFailure', err);
  }
  return !isOthers;
}

export async function reportHopFailure(id: string, step: string, failure: HopFailure) {
  let outcome: LongOperationStepOutcome;
  let report: StepReport | undefined;
  try {
    report = await reportLongOperationStepFailed(id, step, failure.code, failure.message, failure.fingerprint);
    outcome = await settleStepReport(id, report);
  } catch (err) {
    logDebugError('swapRoute:reportHopFailure', err);
    outcome = 'retry';
  }
  if (report === 'reported') {
    await updateLongOperationLocal(id, (current) => {
      const { attempts } = current as RouteLocal;
      const kept = attempts?.[step];
      if (!kept?.failure) return current;
      const failure = { ...kept.failure, reportedAt: Date.now() };
      return { ...current, attempts: { ...attempts, [step]: { ...kept, failure } } };
    }).catch((err: unknown) => logDebugError('swapRoute:reportHopFailure', err));
  }
  return outcome;
}

/**
 * A report that failed to go is tried again with the step. One the backend answered without knowing the operation
 * forgets the operation once a read confirms that, and is tried again otherwise.
 */
export async function settleStepReport(id: string, report: StepReport): Promise<LongOperationStepOutcome> {
  if (report === 'failed') return 'retry';
  if (report !== 'unknown') return undefined;
  try {
    if (await forgetUnknownLongOperation(id)) return undefined;
  } catch (err) {
    logDebugError('forgetUnknownLongOperation', err);
  }
  return 'retry';
}

/** The operation as clients show it: one step per hop, which the backend's follow of its swap ends */
function buildOperation(base: LongOperationBase, { local, view }: Entry): Operation {
  const { steps, error, wake, ...fields } = base;
  const data = view?.data as RouteData | undefined;
  const hops = local.hops.map((hop, index): ApiSwapRouteHop => {
    const viewHop = data?.hops[index];
    return {
      ...hop,
      ...(viewHop?.fromAmount && { fromAmount: viewHop.fromAmount }),
      ...(viewHop?.toAmount && { toAmount: viewHop.toAmount }),
      ...(viewHop?.route && { route: viewHop.route }),
      ...(viewHop?.label && { label: viewHop.label }),
    };
  });

  return {
    ...fields,
    kind: KIND,
    steps: buildSteps(steps, hops.length),
    ...(error && { error: { ...error, code: getErrorCode(error.code, local) } }),
    // The app is woken for the hop after the first that is still to go, the one a running route waits to sign
    ...(wake && hops.length > 1 && { wake: { step: findWakeStep(steps, hops.length) } }),
    route: { ...local.route, ...(data?.result && { receivedAmount: data.result.toAmount }) },
    hops,
  };
}

/** The backend's code, but for a hop this app stopped for want of its coin: the coin may not be in the wallet then */
function getErrorCode(code: string, { attempts }: SwapRouteLocal) {
  const ownCode = code === 'hop_not_sent'
    ? Object.values(attempts ?? {}).find((attempt) => FUNDS_CODES.has(attempt?.failure?.code))?.failure?.code
    : undefined;
  return (ownCode ?? code) as ApiSwapRouteErrorCode;
}

function findWakeStep(steps: LongOperationBase['steps'], count: number) {
  const laterHops = HOP_STEPS.slice(1, count);
  return laterHops.find((step) => steps.find(({ id }) => id === step)?.state !== 'done') ?? laterHops.at(-1)!;
}

function buildSteps(steps: LongOperationBase['steps'], count: number): Operation['steps'] {
  const states: Partial<Record<string, ApiOperationStepState>> = Object.fromEntries(
    steps.map(({ id, state }) => [id, state]),
  );

  return HOP_STEPS.slice(0, count).map((step) => {
    const hop = states[step] ?? 'pending';
    const result = states[`${step}Result`] ?? 'pending';
    let state: ApiOperationStepState;
    if (result === 'done') state = 'done';
    else if (hop === 'failed' || result === 'failed') state = 'failed';
    else if (hop === 'pending') state = 'pending';
    else state = 'running';
    return { id: step, state };
  });
}

/** A route the backend follows that the storage cannot give back: under way, as its first hop is */
function buildStartedOperation(id: string, accountId: string, local: RouteLocal): Operation {
  const now = Date.now();
  return {
    id,
    kind: KIND,
    accountId,
    state: 'running',
    createdAt: now,
    updatedAt: now,
    steps: buildSteps([], local.hops.length),
    route: local.route,
    hops: local.hops,
  };
}

function toRouteToken(tokenId: string): ApiSwapRouteToken {
  return { tokenId, symbol: getTokenById(tokenId)?.symbol ?? '' };
}

export function getAddresses(account: ApiAccountAny) {
  return Object.fromEntries(Object.entries(account.byChain)
    .filter(([, wallet]) => wallet?.address)
    .map(([chain, wallet]) => [chain, wallet.address]));
}

function isSameAddress(a: string, b: string) {
  return a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function isAuthError(err: unknown) {
  const message = describeReason(err);
  return AUTH_ERRORS.has(message) || AUTH_ERROR_PATTERNS.some((pattern) => message.includes(pattern));
}

export function describeReason(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason);
}
