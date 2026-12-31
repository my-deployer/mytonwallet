import type { LangCode } from '../../global/types';
import type { HyperliquidExchangeSignOptions } from '../chains/evm/hyperliquidPayloadValidation';
import type { PerpsSigner } from '../chains/evm/perps';
import type { CctpDepositReview } from '../chains/evm/providerPayment';
import type { HyperliquidInfoRead } from '../common/hyperliquidInfo';
import type {
  ApiActivityPerpsDeposit,
  ApiChain,
  ApiCheckTransactionDraftResult,
  ApiHistoryList,
  ApiPerpsActivitiesSnapshot,
  ApiPerpsAssetDetail,
  ApiPerpsAttachTxRequest,
  ApiPerpsAttachTxResult,
  ApiPerpsBalanceDepositSwapQuote,
  ApiPerpsBuildBalanceWithdrawRequest,
  ApiPerpsBuildBalanceWithdrawResult,
  ApiPerpsBuildClosePositionRequest,
  ApiPerpsBuildClosePositionResult,
  ApiPerpsBuildDepositRequest,
  ApiPerpsBuildDepositResult,
  ApiPerpsBuildModifyPositionRequest,
  ApiPerpsBuildModifyPositionResult,
  ApiPerpsBuildPositionRequest,
  ApiPerpsBuildPositionResult,
  ApiPerpsBuildSwapModifyPositionRequest,
  ApiPerpsBuildSwapPositionRequest,
  ApiPerpsBuildWithdrawalRequest,
  ApiPerpsBuildWithdrawalResult,
  ApiPerpsCctpDeposit,
  ApiPerpsChain,
  ApiPerpsCheckActivityStatusResult,
  ApiPerpsDepositAsset,
  ApiPerpsEnrichActivitiesResult,
  ApiPerpsEstimateModifyPositionRequest,
  ApiPerpsEstimateModifyPositionResult,
  ApiPerpsEstimatePositionRequest,
  ApiPerpsEstimatePositionResult,
  ApiPerpsExchangeActionPayload,
  ApiPerpsExchangeBuild,
  ApiPerpsExchangeSignature,
  ApiPerpsExecuteClosePositionRequest,
  ApiPerpsExecuteClosePositionResult,
  ApiPerpsExecutePositionRequest,
  ApiPerpsExecutePositionResult,
  ApiPerpsFundingSource,
  ApiPerpsGetActivitiesRequest,
  ApiPerpsGetActivitiesResult,
  ApiPerpsGetAssetChartRequest,
  ApiPerpsGetAssetRequest,
  ApiPerpsGetAssetsResult,
  ApiPerpsGetPositionsRequest,
  ApiPerpsGetPositionsResult,
  ApiPerpsMarginTopUpBuild,
  ApiPerpsMarginTopUpEstimate,
  ApiPerpsMarginTopUpRequest,
  ApiPerpsModifyPositionResult,
  ApiPerpsOpenOrder,
  ApiPerpsOpenPositionRequest,
  ApiPerpsOpenPositionResult,
  ApiPerpsQuote,
  ApiPerpsSignedExchangeAction,
  ApiPerpsSwapDepositSource,
  ApiPerpsTradingAvailability,
  ApiPerpsWithdrawPermit,
  ApiSubmitTransferOptions,
  OnApiUpdate,
} from '../types';
import { ApiCommonError, ApiTransactionError, EvmSmartAccountError } from '../types';

import { IS_NEAR_INTENTS_DEPOSIT_SUPPORTED } from '../../config';
import { Big } from '../../lib/big.js';
import { parseAccountId } from '../../util/account';
import { parseTxId } from '../../util/activities';
import { getChainConfig, getIsSupportedChain } from '../../util/chain';
import { DAY, MINUTE, SECOND } from '../../util/dateFormat';
import { fromDecimal, isValidTokenDecimals } from '../../util/decimals';
import { classifyFetchFailure, computeRetryBackoffMs } from '../../util/fetch';
import { omit, omitUndefined, unique } from '../../util/iteratees';
import { logDebugError } from '../../util/logs';
import memoize from '../../util/memoize';
import { pause } from '../../util/schedulers';
import { getSwapDepositTokenIds } from '../../util/swapDeposit';
import { chains } from '../chains';
import {
  buildPerpsCctpDepositTransfer,
  estimatePerpsCctpDepositGasUsdc,
  signHyperliquidExchangeBuild,
  signHyperliquidExchangePayload,
  signHyperliquidWithdrawPermit,
  signPerpsDepositCancel,
  submitPerpsCctpDepositTransfer,
} from '../chains/evm/perps';
import { submitCctpBalanceDeposit, withCctpPayment } from '../chains/evm/providerPayment';
import {
  fetchMaybeStoredAccount, fetchStoredAccount, fetchStoredAddress, fetchStoredChainAccount,
} from '../common/accounts';
import { callBackendGet, callBackendPost } from '../common/backend';
import { formatBackendAuthToken } from '../common/backendAuth';
import { fetchHyperliquidActivities, fetchHyperliquidTradeWindow } from '../common/hyperliquidActivities';
import {
  postHyperliquidInfo, readHyperliquidRecords, readHyperliquidUserFees, readPerpsLiveMid,
} from '../common/hyperliquidInfo';
import { getHyperliquidChart } from '../common/hyperliquidMarketData';
import {
  fetchHyperliquidPositions, fetchHyperliquidWithdrawalState, invalidateFirstTransferFee, loadHyperliquidDexBooks,
  readHyperliquidSubmission,
} from '../common/hyperliquidPositions';
import { assertNearIntentsDepositIntegrity } from '../common/nearIntentsDeposit';
import {
  getPerpsOpenTokenPrice,
  isPerpsSwapFunding,
  isPerpsVenueRejection,
  isPerpsWithdrawalConfirmed,
  PERPS_ACTIVITY_STATUS_POLL_INTERVAL_MS,
  PERPS_BUILD_PRICE_TOLERANCE,
  PERPS_BUILD_REQUEST_TIMEOUT_MS,
  PERPS_CCTP_DEPOSIT_CHAIN,
  PERPS_CCTP_FORWARD_FEE_USDC,
  PERPS_CLOSE_EXECUTE_TIMEOUT_MS,
  PERPS_EXECUTE_DEPOSIT_WAIT_TIMEOUT_MS,
  PERPS_GASLESS_GAS_FALLBACK_USDC,
  PERPS_REVIEW_PRICE_TOLERANCE,
  PERPS_SWAP_DEPOSIT_EXECUTE_TIMEOUT_MS,
  PERPS_WITHDRAW_EXECUTE_TIMEOUT_MS,
} from '../common/perps';
import { getPerpsAssets, getPerpsTradingAssets, refreshPerpsAssets } from '../common/perpsAssets';
import { mergeJournalActivities } from '../common/perpsJournalActivities';
import {
  getPerpsWireAssetIndex, PERPS_QUOTE_LIFETIME, readPerpsMarketOrder, readPositiveDecimal,
} from '../common/perpsPresentation';
import { getProviderPaymentRetryHash } from '../common/providerPayment';
import { canAccountTakeRoutes } from '../common/routeAccounts';
import { getCatalogSwapAssets } from '../common/tokens';
import { ApiServerError } from '../errors';
import { isBackendTransportEnabled } from '../transport';

// A journal row is written at build, and a bridged deposit can hold the order until the funds arrive
const JOURNAL_LOOKBACK_MS = DAY;
const JOURNAL_CLOCK_DRIFT_MS = 10 * MINUTE;

// Signing repeats these refusals, so a fallback reserve would only carry the deposit past its review
const PERPS_GASLESS_REFUSALS: readonly string[] = [
  EvmSmartAccountError.UserOperationMismatch,
  EvmSmartAccountError.GaslessFeeAboveLimit,
];
// A deposit operation the bundler still holds may yet land, so its attempt keeps waiting for the credit
const PERPS_DEPOSIT_OUTCOME_UNKNOWN: readonly string[] = [EvmSmartAccountError.UserOperationPending];
// The credit of a later attempt lands no sooner: it is built, signed and sent first, and a burn takes longer to arrive
const PERPS_DEPOSIT_CANCEL_WAIT_MS = 10 * SECOND;
const PERPS_ORDER_TOO_SMALL_MESSAGE = /^Order value (too small for \S+$|must be at least )/;
const PERPS_ORDER_SIZE_ROUNDING_MESSAGE = /^Order size rounds to zero /;
// No provider gave a quote of the payment token: it refused, failed, or the backend held the request back
const PERPS_ROUTE_UNAVAILABLE_MESSAGE
  = /^(Near Intents|Relay) (is not quoting this pair right now$|quote failed: )|^Origin asset is not available /;
const DEPOSIT_ASSETS_MAX_AGE = 10 * MINUTE;

let onUpdate: OnApiUpdate | undefined;
/**
 * The deposit assets the backend listed last, for the exchange each one goes through, and the chains whose other
 * tokens pay through a Futures route
 */
let depositAssets: {
  assets: ApiPerpsDepositAsset[]; routeChains: string[]; fetchedAt: number;
} | undefined;
let depositAssetsRequestId = 0;
/** Answers to this request and those before it no longer replace the list */
let settledDepositAssetsRequestId = 0;

export function initPerps(_onUpdate: OnApiUpdate) {
  onUpdate = _onUpdate;
}

/** The paymaster reserve only applies when the wallet funds a deposit */
export async function estimatePerpsDepositFundingGasUsdc(
  accountId: string,
  address: string,
  paymentUsdc: string,
): Promise<string> {
  if (!readPositiveDecimal(paymentUsdc)) {
    return '0';
  }

  try {
    const estimate = await estimatePerpsCctpDepositGasUsdc(accountId, address);

    if ('error' in estimate) {
      if (PERPS_GASLESS_REFUSALS.includes(estimate.error)) {
        throw new Error(estimate.error);
      }

      return PERPS_GASLESS_GAS_FALLBACK_USDC;
    }

    return estimate.gasUsdc;
  } catch (err) {
    if (err instanceof Error && PERPS_GASLESS_REFUSALS.includes(err.message)) {
      throw err;
    }

    return PERPS_GASLESS_GAS_FALLBACK_USDC;
  }
}

/**
 * A build that takes the order of a Futures route order could not prove the account's TON wallet, which owns the
 * operation: the key was not read, or the backend did not answer the proof. Nothing was built or signed.
 */
export const PERPS_ROUTE_OWNER_UNPROVEN = 'PerpsRouteOwnerUnproven';

export type PerpsExecutionHooks = {
  networkFeeLimit?: { amount: string; isUsdc: boolean };
  onOriginFeeExceeded?: (fee: bigint) => void;
  validateBuild?: (build: Partial<ApiPerpsExchangeBuild> & {
    /** The backend journal row of the build, by which its row in the wallet feed is named */
    activityId?: string;
    positionId?: string;
    deposit?: ApiPerpsCctpDeposit;
    approveBuilderFee?: ApiPerpsExchangeActionPayload;
    spotToPerp?: ApiPerpsExchangeActionPayload;
    setAbstraction?: ApiPerpsExchangeActionPayload;
    updateLeverage?: ApiPerpsExchangeActionPayload;
    updateIsolatedMargin?: ApiPerpsExchangeActionPayload;
  }) => void;
  /** When the review the user confirmed expires. Nothing of a swap deposit is signed past it */
  reviewExpiresAt?: number;
  /** Runs once the build of a swap deposit is checked, before anything is signed. A rejection signs nothing */
  beforeSigning?: () => Promise<void>;
  onSubmitting?: () => void;
  onDeposit?: (hash: string) => void;
  /** A signed burn may have reached the bundler without a receipt. Keep following the accepted activity. */
  onDepositPending?: () => void;
  onTrade?: (result: ApiPerpsExecutePositionResult) => void;
  onWithdrawal?: (amount: string) => void;
  /**
   * How the withdrawal that `onWithdrawal` announced ended. `isSubmitted` tells whether its signed permit was sent;
   * `isRejected` that the venue answered it with an error, so it moved nothing.
   */
  onWithdrawalResult?: (result: { error?: string; isSubmitted: boolean; isRejected: boolean }) => void;
};

function isPerpsCloseOrderSuccess(
  close?: ApiPerpsExecutePositionResult,
): close is ApiPerpsExecutePositionResult & { status: 'filled' } {
  return close?.status === 'filled';
}

function perpsAmountsMatch(left: number | string, right: number | string): boolean {
  try {
    return Big(left).eq(right);
  } catch {
    return false;
  }
}

type PerpsWallet = {
  address: string;
  /** Account signing support, independent of balances and market availability. */
  tradingAvailability: ApiPerpsTradingAvailability;
  /** Reads the signing key with the user's enclave token. */
  unlock: (enclaveToken: string) => Promise<PerpsSigner | { error: string }>;
};

/** The account's Arbitrum wallet, which signs for Hyperliquid, and whether it may trade. */
export async function getPerpsWallet(accountId: string, forTrading = false): Promise<PerpsWallet> {
  const { network } = parseAccountId(accountId);

  if (network !== 'mainnet') throw new Error('PerpsUnsupportedAccount');

  const account = await fetchStoredChainAccount(accountId, PERPS_CCTP_DEPOSIT_CHAIN);

  const tradingAvailability: ApiPerpsTradingAvailability = account.type === 'view' || account.type === 'ledger'
    ? { isAvailable: false, reason: 'PerpsUnsupportedAccount' }
    : { isAvailable: true };

  if (forTrading && !tradingAvailability.isAvailable) throw new Error(tradingAvailability.reason);

  const { address } = account.byChain[PERPS_CCTP_DEPOSIT_CHAIN];

  return {
    address,
    tradingAvailability,
    unlock: async (enclaveToken) => {
      const privateKey = await chains[PERPS_CCTP_DEPOSIT_CHAIN].fetchPrivateKeyString(accountId, enclaveToken);
      return privateKey ? { network, address, privateKey } : { error: ApiCommonError.InvalidPassword };
    },
  };
}

/**
 * The wallet of one trading flow, resolved before any build request. View-only and Ledger accounts cannot sign, and a
 * request for another wallet is refused.
 */
async function resolvePerpsWallet(
  accountId: string,
  requestAddress?: string,
): Promise<PerpsWallet | { error: string }> {
  const wallet = await getPerpsWallet(accountId);

  return !wallet.tradingAvailability.isAvailable
    || (requestAddress !== undefined && (
      typeof requestAddress !== 'string'
      || chains.arbitrum.normalizeAddress(requestAddress) !== chains.arbitrum.normalizeAddress(wallet.address)
    ))
    ? { error: ApiTransactionError.UnsuccesfulTransfer }
    : wallet;
}

function assertPerpsBuildWallet(build: { address?: string }, walletAddress: string) {
  if (typeof build.address !== 'string'
    || chains.arbitrum.normalizeAddress(build.address) !== chains.arbitrum.normalizeAddress(walletAddress)) {
    throw new Error('PerpsReviewChanged');
  }
}

type PerpsSidePayload = 'approveBuilderFee' | 'spotToPerp' | 'setAbstraction'
  | 'updateLeverage' | 'updateIsolatedMargin';

/** Validation goes by the action's own type, so a payload in another's slot would pass it and skip what reviews that slot. */
const PERPS_SIDE_PAYLOAD_ACTION_TYPES: Record<PerpsSidePayload, string> = {
  approveBuilderFee: 'approveBuilderFee',
  spotToPerp: 'usdClassTransfer',
  setAbstraction: 'userSetAbstraction',
  updateLeverage: 'updateLeverage',
  updateIsolatedMargin: 'updateIsolatedMargin',
};

type PerpsSignedBuild = Partial<Record<PerpsSidePayload, ApiPerpsSignedExchangeAction>> & {
  /** Signature of the build's own action. */
  signature?: ApiPerpsExchangeSignature;
};

/** A build refused here reads as `PerpsOrderNotSigned`, unlike a failure of the server */
async function signPerpsBuild(...args: Parameters<typeof checkAndSignPerpsBuild>): Promise<PerpsSignedBuild> {
  try {
    return await checkAndSignPerpsBuild(...args);
  } catch (err) {
    throw new Error(`PerpsOrderNotSigned: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Signs the build's own action when `action` is set, and the listed side payloads: `true` requires the payload,
 * `false` signs it when the build carries it. Every payload must carry its slot's action type, and is validated
 * before it is signed.
 */
async function checkAndSignPerpsBuild(
  signer: PerpsSigner,
  build: Partial<ApiPerpsExchangeBuild> & Partial<Record<PerpsSidePayload, ApiPerpsExchangeActionPayload>>,
  { action, payloads, options }: {
    action: boolean;
    payloads: Partial<Record<PerpsSidePayload, boolean>>;
    options?: HyperliquidExchangeSignOptions;
  },
): Promise<PerpsSignedBuild> {
  const names = Object.keys(payloads) as PerpsSidePayload[];
  if (
    (action && (build.action === undefined || build.nonce === undefined
      || build.hash === undefined || build.typedData === undefined))
    || names.some((name) => payloads[name] && !build[name])
  ) {
    throw new Error('Invalid build: missing exchange fields');
  }
  if (
    (action && build.action?.type !== 'order')
    || names.some((name) => build[name] && build[name].action.type !== PERPS_SIDE_PAYLOAD_ACTION_TYPES[name])
  ) {
    throw new Error('Invalid build: exchange action of the wrong type');
  }

  const [signature, signedPayloads] = await Promise.all([
    action ? signHyperliquidExchangeBuild(signer, build as ApiPerpsExchangeBuild, options) : undefined,
    Promise.all(names.map((name) => {
      const payload = build[name];
      return payload ? signHyperliquidExchangePayload(signer, payload, options) : Promise.resolve(undefined);
    })),
  ]);
  const signed: PerpsSignedBuild = { signature };
  names.forEach((name, index) => {
    signed[name] = signedPayloads[index];
  });
  return signed;
}

/**
 * `/perps/position/execute` body: the build's signed action, its signed side payloads, its bridged deposit and the
 * funding source of an order paid from the balance.
 */
function buildPerpsExecuteRequest(
  chain: ApiPerpsChain,
  build: {
    address: string;
    positionId?: string;
    activityId?: string;
    action?: Record<string, unknown>;
    nonce?: number;
    deposit?: ApiPerpsCctpDeposit;
  },
  { signature, ...payloads }: PerpsSignedBuild,
  fundingSource?: ApiPerpsFundingSource,
): ApiPerpsExecutePositionRequest {
  return omitUndefined({
    chain,
    address: build.address,
    positionId: build.positionId,
    activityId: build.activityId,
    ...(signature && { action: build.action, nonce: build.nonce, signature }),
    ...payloads,
    depositAmount: build.deposit?.amountUsdc,
    fundingSource,
  });
}

/**
 * `/perps/position/open` market order for the requested side and leverage, with the leverage change of the same asset
 * and nothing bridged. Returns the order's size and limit price.
 */
function assertPerpsOpenFromBalanceBuild(
  request: ApiPerpsOpenPositionRequest,
  build: ApiPerpsOpenPositionResult,
) {
  if ('deposit' in build || 'spotToPerp' in build || 'setAbstraction' in build) throw new Error('PerpsReviewChanged');
  const { order, size, price } = readPerpsMarketOrder(build.action, request.side === 'long', false);
  const leverage = build.updateLeverage.action;
  if (
    build.action.type !== 'order'
    || build.action.grouping !== 'na'
    || leverage.type !== 'updateLeverage'
    || leverage.leverage !== request.leverage
    || leverage.isCross !== request.isCross
    || leverage.asset !== order.a
  ) {
    throw new Error('PerpsReviewChanged');
  }
  return { size, price, assetIndex: order.a };
}

/**
 * An unreviewed open from the balance must carry the backend's captured mid, and its order's limit and size must stay
 * within slippage of it.
 */
function assertPerpsOpenFromBalanceMargin(
  request: ApiPerpsOpenPositionRequest,
  build: ApiPerpsOpenPositionResult,
  { size, price }: { size: Big; price: Big },
  szDecimals: number,
) {
  const requested = readPositiveDecimal(String(request.orderMargin ?? request.amount));
  if (!requested) throw new Error('PerpsReviewChanged');
  const slippage = Big(request.slippage ?? Number(PERPS_BUILD_PRICE_TOLERANCE));
  if (build.marketReferencePrice !== undefined) {
    let reference: Big;
    try {
      reference = Big(build.marketReferencePrice);
    } catch {
      throw new Error('PerpsReviewChanged');
    }
    if (!reference.gt(0)) throw new Error('PerpsReviewChanged');
    const buying = request.side === 'long';
    const limit = reference.mul(Big(1).plus(slippage.mul(buying ? 1 : -1)));
    if (buying ? price.gt(limit) : price.lt(limit)) throw new Error('PerpsReviewChanged');
    const referenceSize = requested.mul(request.leverage).div(reference);
    // The backend rounds the size down to the market's lot.
    if (size.lt(referenceSize.div(Big(1).plus(slippage)).round(szDecimals, Big.roundDown))
      || size.gt(referenceSize.div(Big(1).minus(slippage)))) {
      throw new Error('PerpsReviewChanged');
    }
    return;
  }
  // Without the backend's captured mid nothing bounds the order's price.
  throw new Error('PerpsReviewChanged');
}

/**
 * The build's captured mid and its order's limit stay within the larger of the requested and the reviewed slippage of
 * an independent live mid, so a stale or false captured mid cannot move the order.
 */
function assertPerpsOpenFromBalanceMid(request: ApiPerpsOpenPositionRequest, build: ApiPerpsOpenPositionResult,
  price: Big, liveMid: string) {
  const buying = request.side === 'long';
  const live = Big(liveMid);
  const tolerance = Big(Math.max(request.slippage ?? 0, Number(PERPS_REVIEW_PRICE_TOLERANCE)));
  const worst = live.mul(Big(1).plus(tolerance.mul(buying ? 1 : -1)));
  if (Big(build.marketReferencePrice!).div(live).minus(1).abs().gt(tolerance)
    || (buying ? price.gt(worst) : price.lt(worst))) {
    throw new Error('PerpsReviewChanged');
  }
}

/** Open orders on one book, including untriggered take-profit and stop-loss orders. */
export async function perpsGetOpenOrders(accountId: string, dex?: string): Promise<ApiPerpsOpenOrder[]> {
  const { address } = await getPerpsWallet(accountId);
  const rows = readHyperliquidRecords(await postHyperliquidInfo(
    { type: 'frontendOpenOrders', user: address, dex }, { caller: 'perpsGetOpenOrders' },
  ));
  return rows.flatMap(({ oid, coin, side, limitPx, sz, orderType, isTrigger, triggerPx, reduceOnly }) => {
    // The native book also includes spot orders, identified by their pair name or @index.
    if (!dex && typeof coin === 'string' && (coin.startsWith('@') || coin.includes('/'))) return [];
    if (typeof oid !== 'bigint' || oid < 0n || typeof coin !== 'string' || (side !== 'A' && side !== 'B')
      || typeof limitPx !== 'string' || typeof sz !== 'string' || typeof orderType !== 'string'
      || typeof isTrigger !== 'boolean' || typeof triggerPx !== 'string' || typeof reduceOnly !== 'boolean') {
      throw new Error('PerpsIncompleteData');
    }
    return { oid: oid.toString(), coin, side, limitPx, sz, orderType, isTrigger, triggerPx, reduceOnly };
  });
}

// Share the current wallet's fee tier across previews and Review. Missing data uses the undiscounted estimate.
export const readPerpsUserFees = memoize(async (address: string) => {
  const fees = await postHyperliquidInfo(
    { type: 'userFees', user: address }, { source: 'public', caller: 'readPerpsUserFees' },
  ).catch(() => undefined);
  return readHyperliquidUserFees(fees);
}, MINUTE / SECOND);

/** Open positions and margin, read from Hyperliquid and returned in the `/perps/positions` shape. */
export function perpsGetPositions(request: ApiPerpsGetPositionsRequest, source?: 'public') {
  return readPerpsPositions(request, { source, caller: 'perpsGetPositions' });
}

export async function readPerpsPositions(
  request: ApiPerpsGetPositionsRequest, read: HyperliquidInfoRead & { submitDex?: string; switchesToUnified?: boolean },
): Promise<ApiPerpsGetPositionsResult> {
  const positionsByChain: ApiPerpsGetPositionsResult['positionsByChain'] = {};

  await Promise.all(Object.entries(request.addressByChain).map(async ([chain, address]) => {
    if (chain !== 'hyperliquid' || !address) return;
    positionsByChain.hyperliquid = read.submitDex !== undefined
      ? await readHyperliquidSubmission(address, read.submitDex, read.switchesToUnified)
      : await fetchHyperliquidPositions(address, await loadHyperliquidDexBooks(address, read), read);
  }));

  return { positionsByChain };
}

/**
 * Trade history from Hyperliquid, in the `/perps/activities` shape.
 * Journal rows for those activity ids are merged with `applyJournalContextToActivity`.
 */
export async function perpsGetActivities(
  request: ApiPerpsGetActivitiesRequest,
  source?: 'public',
): Promise<ApiPerpsGetActivitiesResult> {
  const activitiesByChain: ApiPerpsGetActivitiesResult['activitiesByChain'] = {};
  const { addressByChain, marginTopUpLimit, marginTopUpCursor, marginTopUpAsset, ...page } = request;
  const isJournalOnly = Boolean(marginTopUpCursor && !page.cursor);
  if ((marginTopUpAsset && !isJournalOnly) || (marginTopUpCursor && !marginTopUpLimit)) {
    throw new Error('PerpsIncompleteData');
  }

  await Promise.all(Object.entries(addressByChain).map(async ([chain, address]) => {
    if (chain !== 'hyperliquid' || !address) return;
    const snapshot = isJournalOnly
      ? { address, activities: [] }
      : await fetchHyperliquidActivities(address, page, source);
    activitiesByChain.hyperliquid = await mergeSnapshotWithJournal(snapshot, request);
  }));

  return { activitiesByChain };
}

/** A single bounded window in execution order, before the history cursor breaks ties by id. */
export async function getPerpsActivityWindow(address: string, startTime: number, endTime: number, limit: number) {
  const activities = await fetchHyperliquidTradeWindow(address, startTime, endTime);
  if (activities.length > limit) throw new Error('PerpsIncompleteData');
  return mergeSnapshotWithJournal({ address, activities }, { addressByChain: { hyperliquid: address } });
}

async function mergeSnapshotWithJournal(
  snapshot: ApiPerpsActivitiesSnapshot,
  { marginTopUpLimit, marginTopUpCursor, marginTopUpAsset }: ApiPerpsGetActivitiesRequest,
): Promise<ApiPerpsActivitiesSnapshot> {
  const orderTimestamps = snapshot.activities.flatMap((activity) => (
    activity.orderId !== undefined ? [activity.timestamp] : []
  ));
  if (!orderTimestamps.length && !marginTopUpLimit) return snapshot;

  try {
    const journal = await callBackendPost<ApiPerpsEnrichActivitiesResult>('/perps/enrichActivities', {
      chain: 'hyperliquid',
      address: snapshot.address,
      ...(orderTimestamps.length && {
        startTime: Math.max(0, Math.min(...orderTimestamps) - JOURNAL_LOOKBACK_MS),
        endTime: Math.max(...orderTimestamps) + JOURNAL_CLOCK_DRIFT_MS,
      }),
      ...(marginTopUpLimit && {
        marginTopUpLimit, marginTopUpCursor, asset: marginTopUpAsset, includeMarginRemovals: true,
      }),
    });
    if (marginTopUpLimit && !journal.marginTopUps) throw new Error('PerpsIncompleteData');
    return {
      ...snapshot,
      activities: journal.contexts?.length
        ? mergeJournalActivities(snapshot.activities, journal.contexts) : snapshot.activities,
      ...(marginTopUpLimit && journal.marginTopUps && {
        marginTopUps: journal.marginTopUps, nextMarginTopUpCursor: journal.nextMarginTopUpCursor,
      }),
    };
  } catch (err) {
    // A failed continuation must stay retryable instead of silently consuming its cursor.
    if (marginTopUpCursor || (marginTopUpLimit && !snapshot.activities.length)) throw err;
    logDebugError('mergeSnapshotWithJournal', err);
    return snapshot;
  }
}

/**
 * Attaches the Arbitrum CCTP burn (or withdraw mint) hash on the journal activity created at build.
 * Call after the wallet broadcast succeeds, while the monitor is still waiting for the credit.
 */
export function perpsAttachTx(
  request: ApiPerpsAttachTxRequest,
): Promise<ApiPerpsAttachTxResult> {
  return callBackendPost('/perps/position/attachTx', request);
}

/**
 * Reports the deposit transfer on its journal row until the backend records it, within the session. The backend's row
 * of the operation claims no transfer without the hash, so the feed would show the deposit twice: as the operation and
 * as the transfer.
 */
function reportPerpsDepositTx(request: ApiPerpsAttachTxRequest) {
  return sendPerpsJournalReport('perpsAttachTx', () => perpsAttachTx(request));
}

/**
 * Tells the backend that the wallet did not send the deposit of an attempt that execute may already have queued. The
 * backend then drops the signed order, which would otherwise wait for a credit that the next deposit of the same
 * amount could provide. Resolves once the backend took the report, so the error reaches the user, who may try again,
 * only after the order is gone; past `PERPS_DEPOSIT_CANCEL_WAIT_MS` the report goes on in the background.
 */
async function reportPerpsDepositNotSent(
  signer: PerpsSigner,
  attempt: { chain: ApiPerpsChain; address: string; positionId: string; activityId: string },
  error: string,
) {
  if (PERPS_DEPOSIT_OUTCOME_UNKNOWN.includes(error)) return;

  const report = signPerpsDepositCancel(signer, attempt.activityId)
    .then((signature) => sendPerpsJournalReport('perpsCancel', () => (
      callBackendPost('/perps/position/cancel', { ...attempt, error, signature })
    )))
    .catch((err: unknown) => {
      logDebugError('perpsCancel', err);
    });

  await Promise.race([report, pause(PERPS_DEPOSIT_CANCEL_WAIT_MS)]);
}

/**
 * Sends a report on the journal row of an attempt until the backend records it, within the session. A refusal of the
 * request itself is final.
 */
async function sendPerpsJournalReport<T>(label: string, send: () => Promise<T>): Promise<T> {
  for (let failures = 1; ; failures++) {
    try {
      return await send();
    } catch (err) {
      if (err instanceof ApiServerError && classifyFetchFailure(err.statusCode) === 'terminal') throw err;

      logDebugError(label, err);
      await pause(computeRetryBackoffMs(failures));
    }
  }
}

/**
 * Catalogue from the cache. `force` is the explicit refresh; polling in the iOS app also replaces the cache.
 * A language the cache was not stored for is fetched before it is returned.
 */
export function perpsGetAssets(langCode?: LangCode, options?: { force?: boolean }): Promise<ApiPerpsGetAssetsResult> {
  return options?.force ? refreshPerpsAssets(langCode) : getPerpsAssets(langCode);
}

/**
 * The source a swap deposit of the token goes through: the first the backend lists for it, Relay before Near Intents.
 * Arbitrum USDC goes through CCTP before either, so the order is CCTP, Relay, Near Intents. A list that cannot be read
 * leaves the deposit to Near Intents, where the build can check its address.
 */
export async function resolvePerpsSwapSource(tokenId: string): Promise<ApiPerpsSwapDepositSource> {
  const listed = await readFreshDepositAssets('resolvePerpsSwapSource');

  const source = listed?.assets.find((asset) => asset.tokenId === tokenId)?.sources.find(isPerpsSwapFunding);
  if (!source && !IS_NEAR_INTENTS_DEPOSIT_SUPPORTED) throw new Error('PerpsUnavailable');

  return source ?? 'nearIntents';
}

/**
 * Whether the token pays for an order through a Futures route: no swap deposit takes it, a route serves its chain, and
 * the account signs the order without the user once the swap delivered. So the way a token pays is picked in this
 * order: CCTP for Arbitrum USDC, Relay, Near Intents, a route. The swap's own quote tells whether the token swaps.
 */
export async function isPerpsRouteDeposit(accountId: string, deposit: { tokenId: string; blockchain: string }) {
  const listed = await readFreshDepositAssets('isPerpsRouteDeposit');
  if (!listed?.routeChains.includes(deposit.blockchain) || isNativeDepositId(deposit.tokenId)
    || listed.assets.some((asset) => getSwapDepositTokenIds(asset).includes(deposit.tokenId))) return false;

  return canAccountTakeRoutes(await fetchStoredAccount(accountId));
}

/**
 * Whether a token whose swap deposit was just refused pays through a route by now. The backend takes such a token off
 * the list with the refusal, so the list read before it no longer counts.
 */
export async function hasPerpsDepositMovedToRoute(
  accountId: string, deposit: { tokenId: string; blockchain: string },
) {
  depositAssets = undefined;
  settledDepositAssetsRequestId = depositAssetsRequestId;
  try {
    await perpsGetDepositAssets();
  } catch (err) {
    logDebugError('hasPerpsDepositMovedToRoute', err);
    return false;
  }

  return isPerpsRouteDeposit(accountId, deposit);
}

/** The native coin of a chain as a swap deposit takes it, which a route delivers for the order */
export async function findPerpsNativeDepositAsset(chain: string) {
  const listed = await readFreshDepositAssets('findPerpsNativeDepositAsset');

  return listed?.assets.find((asset) => asset.blockchain === chain && isNativeDepositId(asset.tokenId));
}

/** The list the backend gave last, read again once it is old. A list that cannot be read is no list */
async function readFreshDepositAssets(caller: string) {
  const previous = depositAssets;
  if (!previous || Date.now() - previous.fetchedAt > DEPOSIT_ASSETS_MAX_AGE) {
    try {
      await perpsGetDepositAssets();
    } catch (err) {
      // An old list may name an exchange the backend no longer offers for the token
      if (depositAssets === previous) depositAssets = undefined;
      logDebugError(caller, err);
    }
  }

  return depositAssets;
}

function isNativeDepositId(tokenId: string) {
  return tokenId.endsWith(':native');
}

/**
 * The tokens that pay for an order. `GET /perps/depositAssets` lists the origin tokens a Relay or Near Intents swap
 * deposits into the perps balance. With `accountId`, the tokens a Futures route order takes follow them, with `route`
 * as their only source: every other priced token of the swap catalogue on a chain a route serves, for an account that
 * signs the order without the user. Such a token pays only for an open or an increase.
 */
export async function perpsGetDepositAssets(accountId?: string): Promise<ApiPerpsDepositAsset[]> {
  const requestId = ++depositAssetsRequestId;
  const response = await callBackendGet<{ assets?: unknown; routeChains?: unknown }>('/perps/depositAssets');

  if (!Array.isArray(response?.assets)) throw new Error('PerpsIncompleteData');

  const assets = response.assets.flatMap((asset) => {
    const parsed = readPerpsDepositAsset(asset);
    if (parsed && !IS_NEAR_INTENTS_DEPOSIT_SUPPORTED) {
      parsed.sources = parsed.sources.filter((source) => source !== 'nearIntents');
      if (!parsed.sources.length) return [];
    }
    return parsed ? [{ ...parsed, openPriceUsd: getPerpsOpenTokenPrice(parsed.tokenId, parsed.priceUsd) }] : [];
  });
  const routeChains = Array.isArray(response.routeChains)
    ? response.routeChains.filter((chain): chain is string => typeof chain === 'string' && (
      // A route swaps into the native coin first, so that coin must have a deposit this build can make
      IS_NEAR_INTENTS_DEPOSIT_SUPPORTED
      || assets.some(({ blockchain, tokenId }) => blockchain === chain && isNativeDepositId(tokenId))
    )) : [];
  // Two requests can end out of order
  if (requestId > settledDepositAssetsRequestId) {
    settledDepositAssetsRequestId = requestId;
    depositAssets = { assets, routeChains, fetchedAt: Date.now() };
  }

  if (!accountId || !routeChains.length) return assets;

  return [...assets, ...await listRouteDepositAssets(accountId, assets, routeChains)];
}

async function listRouteDepositAssets(accountId: string, listed: ApiPerpsDepositAsset[], routeChains: string[]) {
  const catalogue = getCatalogSwapAssets();
  const account = catalogue && await fetchMaybeStoredAccount(accountId);
  if (!catalogue || !account || !canAccountTakeRoutes(account)) return [];

  const listedIds = new Set(listed.flatMap(getSwapDepositTokenIds));

  return Object.values(catalogue).flatMap((asset): ApiPerpsDepositAsset[] => {
    const { tokenId, chain, tokenAddress, priceUsd } = asset;
    // The native coin pays through a swap deposit, and a token with no price takes no dollar budget
    if (!tokenAddress || !routeChains.includes(chain) || listedIds.has(tokenId) || !(priceUsd > 0)) return [];

    return [{
      tokenId,
      symbol: asset.symbol,
      name: asset.name,
      decimals: asset.decimals,
      blockchain: chain,
      contract: tokenAddress,
      image: asset.image ?? '',
      priceUsd,
      openPriceUsd: getPerpsOpenTokenPrice(tokenId, priceUsd),
      sources: ['route'],
    }];
  });
}

function readPerpsDepositAsset(value: unknown): ApiPerpsDepositAsset | undefined {
  if (!value || typeof value !== 'object') return undefined;

  const asset = value as Record<string, unknown>;
  const {
    tokenId, symbol, name, decimals, blockchain, image, priceUsd, contract, sources,
  } = asset;

  if (typeof tokenId !== 'string') return undefined;

  const separator = tokenId.indexOf(':');
  if (separator <= 0 || tokenId.lastIndexOf(':') !== separator || !tokenId.slice(separator + 1)) return undefined;
  if (typeof symbol !== 'string' || !symbol || typeof name !== 'string') return undefined;
  if (!isValidTokenDecimals(decimals)) return undefined;
  if (typeof blockchain !== 'string' || !blockchain || typeof image !== 'string') return undefined;
  if (contract !== undefined && typeof contract !== 'string') return undefined;

  return {
    tokenId,
    symbol,
    name,
    decimals,
    blockchain,
    image,
    priceUsd: typeof priceUsd === 'number' && Number.isFinite(priceUsd) ? priceUsd : 0,
    ...(typeof contract === 'string' && contract ? { contract } : undefined),
    sources: Array.isArray(sources) ? sources.filter(isPerpsSwapFunding) : [],
  };
}

export async function perpsGetAsset(request: ApiPerpsGetAssetRequest): Promise<ApiPerpsAssetDetail> {
  const detail = await callBackendPost<ApiPerpsAssetDetail>('/perps/asset', request);
  if (detail.asset) detail.asset.context ??= { markPx: '' };
  return detail;
}

/** Close series for one catalogue asset. Points are `[seconds, price]`, oldest first. */
export async function perpsGetAssetChart(request: ApiPerpsGetAssetChartRequest): Promise<ApiHistoryList> {
  const { assetsByChain } = await getPerpsTradingAssets();
  const asset = assetsByChain.hyperliquid?.find(({ id }) => id === request.asset);
  if (request.chain !== 'hyperliquid' || !asset?.name) throw new Error('PerpsMarketUnavailable');

  return getHyperliquidChart(asset.name, request.period);
}

/** An estimate, or the backend's refusal: a validation `errors` list or a single `error`. */
async function callPerpsEstimate<T extends object>(
  path: string, request: object, options?: { authToken?: string; timeout?: number },
): Promise<T | { error: string }> {
  const answer = await callBackendPost<T | { error: string } | { errors: { msg: string }[] }>(
    path,
    request,
    { isAllowBadRequest: true, ...options },
  );

  if (!('errors' in answer) && !('error' in answer)) return answer;

  const message = 'errors' in answer ? answer.errors.map(({ msg }) => msg).filter(Boolean).join(', ') : answer.error;

  return { error: getPerpsEstimateErrorCode(message) ?? (message || 'Estimate failed.') };
}

function getPerpsEstimateErrorCode(message: string) {
  if (PERPS_ORDER_TOO_SMALL_MESSAGE.test(message)) return 'PerpsOrderTooSmall';
  if (PERPS_ORDER_SIZE_ROUNDING_MESSAGE.test(message)) return 'PerpsOrderSizeRounding';
  if (PERPS_ROUTE_UNAVAILABLE_MESSAGE.test(message)) return 'PerpsRouteUnavailable';

  return undefined;
}

export async function perpsQuoteOpenBudget(request: Pick<ApiPerpsEstimatePositionRequest,
  'chain' | 'address' | 'asset' | 'fundingSource' | 'from' | 'fromAddress'
> & {
  amount: string; price: string; leverage: number; slippage: number; amountUnit?: 'usdc'; reserveSwapQuote?: boolean;
}) {
  type Budget = {
    depositAmount: string; orderMargin: string; minimumCredit: string; originAmount?: string; swapQuoteId?: string;
  };
  return callPerpsEstimate<Budget>('/perps/position/open/budget', request);
}

/** `feeDiscountAuthToken` proves `feeDiscountAddress` as the order build proves it, and goes as a header. */
export type PerpsEstimatePositionRequest = ApiPerpsEstimatePositionRequest & { feeDiscountAuthToken?: string };

export async function perpsEstimatePosition(
  { feeDiscountAuthToken, ...request }: PerpsEstimatePositionRequest,
): Promise<ApiPerpsEstimatePositionResult | { error: string }> {
  const userFees = request.close || request.size !== undefined || request.depositAmount !== undefined
    ? await readPerpsUserFees(request.address) : undefined;
  return callPerpsEstimate<ApiPerpsEstimatePositionResult>(
    '/v2/perps/position/estimate', { ...request, userFees },
    feeDiscountAuthToken ? { authToken: feeDiscountAuthToken } : undefined,
  );
}

export function perpsEstimateMarginTopUp(request: ApiPerpsMarginTopUpRequest) {
  return callPerpsEstimate<ApiPerpsMarginTopUpEstimate>('/perps/position/margin/estimate', request);
}

export async function executePerpsMarginTopUp(
  accountId: string,
  enclaveToken: string,
  request: ApiPerpsMarginTopUpRequest,
  origin: ApiPerpsQuote['swapDeposit'],
  hooks: Omit<PerpsExecutionHooks, 'validateBuild'> & {
    validateBuild: (build: ApiPerpsMarginTopUpBuild) => Promise<void>;
  },
) {
  const wallet = await resolvePerpsWallet(accountId, request.address);
  if ('error' in wallet) return wallet;

  const tonWallet = origin && await resolvePerpsTonWallet(accountId, enclaveToken);
  const build = await callBackendPost<ApiPerpsMarginTopUpBuild>('/perps/position/margin/build', {
    ...request, ...(tonWallet && { historyAddress: tonWallet.address }),
  }, {
    timeout: PERPS_BUILD_REQUEST_TIMEOUT_MS,
    ...(tonWallet && { authToken: tonWallet.authToken }),
  });
  assertPerpsBuildWallet(build, wallet.address);
  const source = request.fundingSource ?? 'balance';
  const allowed = ['address', 'positionId', 'activityId', 'updateIsolatedMargin'];
  if (source === 'bridge') allowed.push('deposit', 'spotToPerp');
  if (isPerpsSwapFunding(source)) allowed.push('swapDeposit');
  if (typeof build.positionId !== 'string' || !build.positionId || typeof build.activityId !== 'string'
    || !build.activityId || Object.keys(build).some((key) => !allowed.includes(key))) {
    throw new Error('PerpsReviewChanged');
  }
  const expectedIsolatedMarginNtli = Big(request.marginAmount).mul(1_000_000).toNumber();
  if (isPerpsSwapFunding(source)) {
    const swap = build.swapDeposit;
    if (!origin || !getIsSupportedChain(origin.blockchain) || !swap || swap.source !== source
      || !request.swapQuoteId || swap.swapQuoteId !== request.swapQuoteId || swap.minAmountOut !== undefined
      || !perpsAmountsMatch(swap.amountIn, origin.amountIn)
      || !perpsAmountsMatch(swap.amountOut, request.marginAmount)) {
      throw new Error('PerpsReviewChanged');
    }
    await hooks.validateBuild(build);
    return completeSwapDeposit(accountId, enclaveToken, wallet, request.chain, {
      chain: origin.blockchain, decimals: origin.decimals, contract: origin.contract, reviewedAmountIn: origin.amountIn,
    }, { ...hooks, validateBuild: undefined }, build, false, request.marginAmount, tonWallet,
    expectedIsolatedMarginNtli);
  }
  await hooks.validateBuild(build);

  const signer = await wallet.unlock(enclaveToken);
  if ('error' in signer) return signer;
  const signed = await signPerpsBuild(signer, build, {
    action: false,
    payloads: { updateIsolatedMargin: true, spotToPerp: false },
    options: { expectedIsolatedMarginNtli, expectedSpotToPerpAmountUsdc: build.deposit?.creditedAmountUsdc },
  });
  const executeRequest = buildPerpsExecuteRequest(request.chain, build, signed, source);
  if (build.deposit) return executeWithPerpsDeposit(signer, executeRequest, build.deposit, hooks);

  hooks.onSubmitting?.();
  return postPerpsPosition(executeRequest);
}

export function perpsEstimateModifyPosition(
  request: ApiPerpsEstimateModifyPositionRequest,
): Promise<ApiPerpsEstimateModifyPositionResult | { error: string }> {
  return callPerpsEstimate('/perps/position/modify/estimate', request);
}

function perpsBuildPosition(
  request: ApiPerpsBuildPositionRequest | ApiPerpsBuildSwapPositionRequest,
  tonWallet: PerpsTonWallet | undefined,
  isSwapDeposit = false,
): Promise<ApiPerpsBuildPositionResult> {
  return callBackendPost<ApiPerpsBuildPositionResult>('/perps/position/build', {
    ...request,
    slippage: request.slippage ?? Number(PERPS_BUILD_PRICE_TOLERANCE),
    ...perpsTonWalletFields(tonWallet, isSwapDeposit),
  }, {
    timeout: PERPS_BUILD_REQUEST_TIMEOUT_MS,
    ...(tonWallet && { authToken: tonWallet.authToken }),
  });
}

/**
 * Re-reads `/perps/position/modify/estimate` before a leverage change is built. What the change needs moves with the
 * price, so it pays the reviewed amount as long as that covers the need: a wallet-funded change as `depositAmount`,
 * a balance-funded one as `marginAmount`.
 */
async function resolveLeverageChange(
  request: ApiPerpsBuildModifyPositionRequest,
  leverage: number,
  reviewedMarginAmount?: string,
): Promise<{ request: ApiPerpsBuildModifyPositionRequest } | { error: string }> {
  const fromBalance = request.fundingSource === 'balance';
  const estimate = await perpsEstimateModifyPosition({
    chain: request.chain,
    address: request.address,
    asset: request.asset,
    leverage,
    buildState: request.buildState,
    ...(fromBalance ? { fundingSource: 'balance' as const } : undefined),
  });

  if ('error' in estimate || typeof estimate.depositAmount !== 'string') {
    return { error: 'error' in estimate ? estimate.error : 'Estimate failed.' };
  }

  if (fromBalance) {
    const isCovered = estimate.marginAmount !== undefined && reviewedMarginAmount !== undefined
      && isPerpsLeverageChangeCovered(reviewedMarginAmount, estimate.marginAmount);
    return isCovered
      ? { request: { ...request, depositAmount: undefined, marginAmount: reviewedMarginAmount } }
      : { error: 'PerpsQuoteExpired' };
  }

  const confirmed = request.depositAmount;
  if (confirmed === undefined || String(confirmed) === '') {
    return { request: { ...request, depositAmount: estimate.depositAmount } };
  }
  return isPerpsLeverageChangeCovered(confirmed, estimate.depositAmount) ? { request } : { error: 'PerpsQuoteExpired' };
}

/** A change that stopped needing margin builds without a top-up, which is not what was reviewed. */
function isPerpsLeverageChangeCovered(reviewed: number | string, needed: string): boolean {
  try {
    return Big(needed).eq(0) ? Big(reviewed).eq(0) : Big(reviewed).gte(needed);
  } catch {
    return false;
  }
}

function perpsBuildModifyPosition(
  request: ApiPerpsBuildModifyPositionRequest | ApiPerpsBuildSwapModifyPositionRequest,
  tonWallet: PerpsTonWallet | undefined,
  isSwapDeposit = false,
): Promise<ApiPerpsBuildModifyPositionResult> {
  return callBackendPost<ApiPerpsBuildModifyPositionResult>('/perps/position/modify/build', {
    ...request,
    slippage: request.slippage ?? Number(PERPS_BUILD_PRICE_TOLERANCE),
    ...perpsTonWalletFields(tonWallet, isSwapDeposit),
  }, {
    timeout: PERPS_BUILD_REQUEST_TIMEOUT_MS,
    ...(tonWallet && { authToken: tonWallet.authToken }),
  });
}

export async function perpsBuildWithdrawal(
  request: ApiPerpsBuildWithdrawalRequest,
): Promise<ApiPerpsBuildWithdrawalResult> {
  const buildState = await fetchHyperliquidWithdrawalState(request.address);
  return callBackendPost('/perps/position/withdraw/build', { ...request, buildState });
}

function perpsBuildClosePosition(
  request: ApiPerpsBuildClosePositionRequest,
  tonWallet: PerpsTonWallet | undefined,
): Promise<ApiPerpsBuildClosePositionResult> {
  return callBackendPost('/perps/position/close/build', {
    ...request, slippage: request.slippage ?? Number(PERPS_BUILD_PRICE_TOLERANCE), ...perpsTonWalletFields(tonWallet),
  }, {
    timeout: PERPS_BUILD_REQUEST_TIMEOUT_MS,
    ...(tonWallet && { authToken: tonWallet.authToken }),
  });
}

/** A swap quote of a balance deposit, through the source the token goes through (`resolvePerpsSwapSource`) */
export async function perpsQuoteBalanceDeposit(request: {
  buildState: ApiPerpsBuildDepositRequest['buildState'];
  address: string; from: string; fromAddress: string; amount: string; dry: boolean;
}): Promise<ApiPerpsBalanceDepositSwapQuote | { error: string }> {
  const fundingSource = await resolvePerpsSwapSource(request.from);
  const quote = await callPerpsEstimate<ApiPerpsBalanceDepositSwapQuote>('/perps/balance/deposit/quote', {
    chain: 'hyperliquid', ...request, fundingSource,
  }, { timeout: PERPS_BUILD_REQUEST_TIMEOUT_MS });

  if ('error' in quote) return quote;
  if (quote.source !== fundingSource) throw new Error('PerpsReviewChanged');
  return quote;
}

function perpsBuildUnifiedBalanceDeposit(
  request: ApiPerpsBuildDepositRequest,
): Promise<ApiPerpsBuildDepositResult> {
  return callBackendPost('/perps/balance/deposit/build', request, { timeout: PERPS_BUILD_REQUEST_TIMEOUT_MS });
}

/** `/perps/withdraw/build`, refused unless it withdraws the requested amount for the account's wallet. */
async function perpsBuildBalanceWithdraw(
  request: ApiPerpsBuildBalanceWithdrawRequest,
  walletAddress: string,
): Promise<ApiPerpsBuildBalanceWithdrawResult> {
  const build = await callBackendPost<ApiPerpsBuildBalanceWithdrawResult>('/perps/withdraw/build', request);
  assertPerpsBuildWallet(build, walletAddress);
  // Signing accepts any supported action and checks the recipient; this flow only signs its withdrawal.
  if (build.action.type !== 'sendToEvmWithData' || typeof build.action.amount !== 'string'
    || !perpsAmountsMatch(build.action.amount, request.amount)) {
    throw new Error('PerpsReviewChanged');
  }
  return build;
}

function perpsBuildOpenPosition(
  request: ApiPerpsOpenPositionRequest,
  tonWallet: PerpsTonWallet | undefined,
): Promise<ApiPerpsOpenPositionResult> {
  return callBackendPost('/perps/position/open', {
    ...request,
    slippage: request.slippage ?? Number(PERPS_BUILD_PRICE_TOLERANCE),
    ...perpsTonWalletFields(tonWallet),
  }, {
    timeout: PERPS_BUILD_REQUEST_TIMEOUT_MS,
    ...(tonWallet && { authToken: tonWallet.authToken }),
  });
}

function postPerpsPosition(request: ApiPerpsExecutePositionRequest) {
  const timeout = request.depositAmount !== undefined ? PERPS_BUILD_REQUEST_TIMEOUT_MS : undefined;
  return callBackendPost<ApiPerpsExecutePositionResult>('/perps/position/execute', request, { timeout });
}

async function perpsExecutePosition(request: ApiPerpsExecutePositionRequest): Promise<ApiPerpsExecutePositionResult> {
  const result = await postPerpsPosition(request);
  return result.status === 'accepted' && result.activityId
    ? waitForPerpsActivity(request, { ...result, activityId: result.activityId })
    : result;
}

/** Only the matching queued order can receive a new deposit. A completed attempt must not be paid twice. */
async function acceptPerpsDepositOrder(signer: PerpsSigner, request: ApiPerpsExecutePositionRequest) {
  const { chain, address, positionId, activityId } = request;
  if (!positionId || !activityId) throw new Error('PerpsIncompleteData');

  try {
    const result = await postPerpsPosition(request);
    if (result.status !== 'accepted' || result.activityId !== activityId) throw new Error('PerpsReviewChanged');
    assertPerpsBuildWallet(result, address);
    return { ...result, activityId };
  } catch (err) {
    // A lost response may leave the order queued for a later deposit of the same amount
    if (!(err instanceof ApiServerError) || classifyFetchFailure(err.statusCode) === 'retryable') {
      await reportPerpsDepositNotSent(signer, { chain, address, positionId, activityId }, 'PerpsUnavailable');
    }
    throw err;
  }
}

export function perpsCheckActivityStatus(address: string, activityId: string) {
  return callBackendPost<ApiPerpsCheckActivityStatusResult>('/perps/checkActivityStatus', { address, activityId });
}

/**
 * Execute has stored the signed order and returned. The monitor submits it when the deposit is credited.
 * Poll until that activity leaves `pending`, then hand the order result to the same trade flow.
 */
async function waitForPerpsActivity(
  request: ApiPerpsExecutePositionRequest,
  accepted: ApiPerpsExecutePositionResult & { activityId: string },
): Promise<ApiPerpsExecutePositionResult> {
  const timeoutMs = isPerpsSwapFunding(request.fundingSource)
    ? PERPS_SWAP_DEPOSIT_EXECUTE_TIMEOUT_MS
    : PERPS_EXECUTE_DEPOSIT_WAIT_TIMEOUT_MS;
  // One extra interval so a failure the monitor records at the deadline is still observed.
  const deadline = Date.now() + timeoutMs + PERPS_ACTIVITY_STATUS_POLL_INTERVAL_MS;

  while (Date.now() < deadline) {
    const snapshot = await perpsCheckActivityStatus(request.address, accepted.activityId);

    if (snapshot.activityStatus === 'completed' || snapshot.activityStatus === 'failed') {
      const status = snapshot.status ?? (snapshot.activityStatus === 'failed' ? 'error: failed' : 'ok');

      return {
        address: accepted.address,
        activityId: accepted.activityId,
        ...(snapshot.oid !== undefined ? { oid: snapshot.oid } : {}),
        ...(snapshot.depositStatus && { depositStatus: snapshot.depositStatus }),
        status,
        ...(snapshot.filledSize !== undefined ? { filledSize: snapshot.filledSize } : {}),
        ...(snapshot.avgPrice !== undefined ? { avgPrice: snapshot.avgPrice } : {}),
        ...(accepted.approveBuilderFee ? { approveBuilderFee: accepted.approveBuilderFee } : {}),
        ...(accepted.updateLeverage ? { updateLeverage: accepted.updateLeverage } : {}),
        ...(accepted.updateIsolatedMargin ? { updateIsolatedMargin: accepted.updateIsolatedMargin } : {}),
        ...(accepted.depositWait ? { depositWait: accepted.depositWait } : {}),
        rawResponse: accepted.rawResponse,
      };
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;

    await pause(Math.min(PERPS_ACTIVITY_STATUS_POLL_INTERVAL_MS, remaining));
  }

  throw new Error('PerpsUnavailable');
}

function perpsExecuteClosePosition(
  request: ApiPerpsExecuteClosePositionRequest,
  options?: { timeout?: number },
): Promise<ApiPerpsExecuteClosePositionResult> {
  const isCloseOrderPhase = request.action?.type === 'order';
  const timeout = options?.timeout ?? (
    isCloseOrderPhase ? PERPS_CLOSE_EXECUTE_TIMEOUT_MS : PERPS_WITHDRAW_EXECUTE_TIMEOUT_MS
  );

  return callBackendPost('/perps/position/close/execute', request, { timeout });
}

/** Wait for the signed order or leverage decrease to be queued before broadcasting the burn. */
async function executeWithPerpsDeposit(
  signer: PerpsSigner,
  executeRequest: ApiPerpsExecutePositionRequest,
  deposit: ApiPerpsCctpDeposit,
  hooks: Pick<PerpsExecutionHooks, 'onSubmitting' | 'onDeposit' | 'onDepositPending' | 'onTrade' | 'networkFeeLimit'>,
): Promise<(ApiPerpsExecutePositionResult & { depositTxHash?: string }) | { error: string }> {
  const { networkFeeLimit } = hooks;
  const transfer = await buildPerpsCctpDepositTransfer(signer, deposit, networkFeeLimit);
  if ('error' in transfer) return transfer;

  let acceptance: ReturnType<typeof acceptPerpsDepositOrder> | undefined;
  async function startExecution() {
    acceptance = acceptPerpsDepositOrder(signer, executeRequest);
    await acceptance;
    hooks.onSubmitting?.();
  }

  const deposited = await withCctpPayment(signer, deposit, async (record) => {
    if (!networkFeeLimit) await startExecution();
    return submitPerpsCctpDepositTransfer(signer, transfer.calls, networkFeeLimit, async () => {
      // A capped transfer accepts the order only after its final fee check.
      if (networkFeeLimit) await startExecution();
      await record();
    });
  });
  // The batch submitter maps a rejected callback to a transfer error. Preserve the order refusal.
  const accepted = await acceptance;
  if ('error' in deposited) {
    if (accepted && executeRequest.positionId && executeRequest.activityId) {
      const { chain, address, positionId, activityId } = executeRequest;
      await reportPerpsDepositNotSent(signer, { chain, address, positionId, activityId }, deposited.error);
    }
    return deposited;
  }
  if (!accepted) throw new Error('PerpsIncompleteData');
  const txHash = 'txHash' in deposited ? deposited.txHash : undefined;
  if (txHash) hooks.onDeposit?.(txHash);
  else hooks.onDepositPending?.();

  if (txHash && executeRequest.positionId && executeRequest.activityId) {
    void reportPerpsDepositTx({
      chain: executeRequest.chain,
      address: executeRequest.address,
      positionId: executeRequest.positionId,
      activityId: executeRequest.activityId,
      depositTxHash: txHash,
    }).catch((err: unknown) => {
      logDebugError('perpsAttachTx', err);
    });
  }

  const result = await waitForPerpsActivity(executeRequest, accepted);
  hooks.onTrade?.(result);

  return txHash ? { ...result, depositTxHash: txHash } : result;
}

/** Signs a withdrawal of released margin to the signer's wallet and submits it on `/perps/position/close/execute`. */
async function submitPerpsWithdrawal(
  signer: PerpsSigner,
  chain: ApiPerpsChain,
  withdraw: ApiPerpsWithdrawPermit,
  onSubmitting?: NoneToVoidFunction,
  journal?: Pick<ApiPerpsExecuteClosePositionRequest, 'positionId' | 'activityId'>,
): Promise<ApiPerpsExecuteClosePositionResult> {
  const signature = await signHyperliquidWithdrawPermit(signer, withdraw);
  onSubmitting?.();
  return perpsExecuteClosePosition({
    chain,
    address: signer.address,
    action: withdraw.action,
    nonce: withdraw.nonce,
    signature,
    positionId: journal?.positionId,
    activityId: journal?.activityId,
  }).finally(() => invalidateFirstTransferFee(signer.address));
}

type CloseOrderReport = {
  accountId: string;
  assetId: string;
  /** A full close reports `positionClosed`. A reduce only reports the withdrawal. */
  closesPosition: boolean;
  withdrawToWallet?: boolean;
};

/**
 * Submits a signed close or reduce order on `/perps/position/close/execute`, then signs and submits the withdrawal
 * of the released margin when the backend offers one. Only a known refusal or a failure before submission
 * confirms that the proceeds stayed in the Futures balance.
 */
async function executePerpsCloseOrder(
  signer: PerpsSigner,
  request: ApiPerpsExecuteClosePositionRequest,
  hooks: PerpsExecutionHooks,
  report: CloseOrderReport,
): Promise<{ close: ApiPerpsExecutePositionResult } | { error: string }> {
  hooks.onSubmitting?.();
  const closePhase = await perpsExecuteClosePosition(request, { timeout: PERPS_CLOSE_EXECUTE_TIMEOUT_MS });

  if (closePhase.close) hooks.onTrade?.(closePhase.close);

  if (!isPerpsCloseOrderSuccess(closePhase.close)) {
    const error = closePhase.close?.status.startsWith('error:')
      ? closePhase.close.status
      : ApiTransactionError.UnsuccesfulTransfer;

    reportPositionClosed(report, error);

    return { error };
  }

  reportPositionClosed(report);

  if (report.withdrawToWallet === false || closePhase.phase !== 'awaiting_withdraw_signature' || !closePhase.withdraw) {
    return { close: closePhase.close };
  }

  const amount = closePhase.withdraw.amountUsdc;
  hooks.onWithdrawal?.(amount);
  let isSubmitted = false;
  try {
    const withdrawPhase = await submitPerpsWithdrawal(
      signer,
      request.chain,
      closePhase.withdraw,
      () => {
        isSubmitted = true;
      },
      { positionId: request.positionId, activityId: request.activityId },
    );

    if (isPerpsWithdrawalConfirmed(withdrawPhase)) {
      onUpdate?.({ type: 'walletWithdraw', accountId: report.accountId, amount });
      hooks.onWithdrawalResult?.({ isSubmitted, isRejected: false });

      return { close: closePhase.close };
    }

    const isRejected = withdrawPhase.withdrawResult?.status.startsWith('error') === true;
    const error = isRejected ? withdrawPhase.withdrawResult!.status : ApiTransactionError.UnsuccesfulTransfer;

    if (isRejected) onUpdate?.({ type: 'walletWithdraw', accountId: report.accountId, error });
    hooks.onWithdrawalResult?.({ error, isSubmitted, isRejected });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const isRejected = isPerpsVenueRejection(err);
    if (!isSubmitted || isRejected) onUpdate?.({ type: 'walletWithdraw', accountId: report.accountId, error });
    hooks.onWithdrawalResult?.({ error, isSubmitted, isRejected });
  }

  return { close: closePhase.close };
}

function reportPositionClosed(report: CloseOrderReport, error?: string) {
  if (!report.closesPosition) return;

  onUpdate?.({
    type: 'positionClosed',
    accountId: report.accountId,
    assetId: report.assetId,
    ...(error ? { error } : undefined),
  });
}

/** Internal reviewed-order path; do not expose callbacks through the API dispatch table. */
export async function executePerpsOpenPosition(
  accountId: string,
  enclaveToken: string,
  request: ApiPerpsBuildPositionRequest,
  hooks: PerpsExecutionHooks,
): Promise<(ApiPerpsExecutePositionResult & { depositTxHash?: string }) | { error: string }> {
  const wallet = await resolvePerpsWallet(accountId, request.address);
  if ('error' in wallet) return wallet;

  const build = await perpsBuildPosition(request, await fetchPerpsFeeDiscountWallet(accountId));
  assertPerpsBuildWallet(build, wallet.address);
  hooks.validateBuild?.(build);

  const signer = await wallet.unlock(enclaveToken);
  if ('error' in signer) return signer;

  if (!build.deposit) throw new Error('PerpsReviewChanged');

  const signed = await signPerpsBuild(signer, build, {
    action: true,
    payloads: { approveBuilderFee: false, spotToPerp: false, setAbstraction: false, updateLeverage: true },
    options: { expectedSpotToPerpAmountUsdc: build.deposit.creditedAmountUsdc, expectedAccount: signer.address },
  });
  return executeWithPerpsDeposit(signer, buildPerpsExecuteRequest(request.chain, build, signed), build.deposit, hooks);
}

/**
 * The backend records the perps balance and accepts the signed order before the origin token is sent.
 * A memo is sent only on chains that can attach one.
 */
export async function executePerpsOpenFromSwap(
  accountId: string,
  enclaveToken: string,
  request: ApiPerpsBuildSwapPositionRequest,
  origin: {
    chain: ApiChain; decimals: number; contract?: string; reviewedAmountIn: string; reviewedAmountOut?: string;
  },
  hooks: PerpsExecutionHooks,
): Promise<(ApiPerpsExecutePositionResult & { depositTxHash?: string }) | { error: string }> {
  const wallet = await resolveSwapDepositWallet(accountId, request, origin);
  if ('error' in wallet) return wallet;

  const tonWallet = await resolvePerpsTonWallet(accountId, enclaveToken);
  // The proof of the TON wallet is what opens a route order to the build that claims its order
  if (request.operation && !tonWallet) throw new Error(PERPS_ROUTE_OWNER_UNPROVEN);
  const build = await perpsBuildPosition(request, tonWallet, true);

  assertPerpsBuildWallet(build, wallet.address);

  const deposit = build.swapDeposit;
  if (!deposit || deposit.source !== request.fundingSource) throw new Error('PerpsReviewChanged');

  if (request.originAmount !== undefined) {
    const minimum = readPositiveDecimal(deposit.minAmountOut);
    const output = readPositiveDecimal(deposit.amountOut);
    if (!minimum || !output || output.lt(minimum) || minimum.lt(request.depositAmount)
      || deposit.swapQuoteId !== request.swapQuoteId
      || !perpsAmountsMatch(deposit.amountIn, request.originAmount)
      || !perpsAmountsMatch(request.originAmount, origin.reviewedAmountIn)) {
      throw new Error('PerpsQuoteExpired');
    }
  } else if (request.orderMargin) {
    if (!perpsAmountsMatch(deposit.amountOut, request.depositAmount)) {
      throw new Error('PerpsReviewChanged');
    }
    if (readPositiveDecimal(deposit.amountIn)?.gt(origin.reviewedAmountIn)) {
      throw new Error('PerpsQuoteExpired');
    }
  }

  // The review of an exact-output deposit shows the credit of its quote, which may be above the amount asked for
  const isExactOutput = request.originAmount === undefined && !request.orderMargin;
  return completeSwapDeposit(
    accountId,
    enclaveToken,
    wallet,
    request.chain,
    origin,
    hooks,
    build,
    true,
    (isExactOutput && origin.reviewedAmountOut) || request.depositAmount,
    tonWallet,
  );
}

/**
 * Increase funded by a swap deposit. Same deposit as an open: the live quote names the origin amount, execute
 * returns `accepted`, and the activity poll waits for the USDC credit. The signed order uses the position's leverage.
 * The build carries no leverage change.
 */
export async function executePerpsIncreaseFromSwap(
  accountId: string,
  enclaveToken: string,
  request: ApiPerpsBuildSwapModifyPositionRequest,
  origin: {
    chain: ApiChain; decimals: number; contract?: string; reviewedAmountIn: string; reviewedAmountOut?: string;
  },
  hooks: PerpsExecutionHooks,
): Promise<(ApiPerpsExecutePositionResult & { depositTxHash?: string }) | { error: string }> {
  const wallet = await resolveSwapDepositWallet(accountId, request, origin);
  if ('error' in wallet) return wallet;

  const tonWallet = await resolvePerpsTonWallet(accountId, enclaveToken);
  // The proof of the TON wallet is what opens a route order to the build that claims its order
  if (request.operation && !tonWallet) throw new Error(PERPS_ROUTE_OWNER_UNPROVEN);
  const build = await perpsBuildModifyPosition(request, tonWallet, true);

  assertPerpsBuildWallet(build, wallet.address);

  if (build.updateLeverage || build.updateIsolatedMargin) throw new Error('PerpsReviewChanged');

  const deposit = build.swapDeposit;
  if (!deposit || deposit.source !== request.fundingSource) throw new Error('PerpsReviewChanged');
  if (request.originAmount !== undefined) {
    // An exact amount of the token goes, for no less USDC than the order was prepared with
    const minimum = readPositiveDecimal(deposit.minAmountOut);
    const output = readPositiveDecimal(deposit.amountOut);
    if (!minimum || !output || output.lt(minimum) || minimum.lt(request.depositAmount) || deposit.swapQuoteId
      || !perpsAmountsMatch(deposit.amountIn, request.originAmount)
      || !perpsAmountsMatch(request.originAmount, origin.reviewedAmountIn)) {
      throw new Error('PerpsQuoteExpired');
    }
  } else if (deposit.swapQuoteId !== request.swapQuoteId || (request.swapQuoteId && (
    !perpsAmountsMatch(deposit.amountIn, origin.reviewedAmountIn)
    || !perpsAmountsMatch(deposit.amountOut, request.depositAmount)
  ))) throw new Error('PerpsQuoteExpired');

  return completeSwapDeposit(
    accountId,
    enclaveToken,
    wallet,
    request.chain,
    origin,
    hooks,
    build,
    false,
    (request.originAmount === undefined && origin.reviewedAmountOut) || request.depositAmount,
    tonWallet,
  );
}

type PerpsTonWallet = { address: string; authToken: string };

/**
 * The account's TON wallet with the backend auth token stored for it. The fee discount NFTs it holds lower the service
 * fee of an order, and the estimate names the wallet on the same terms, so the quoted fee is the one the order carries.
 * An order never signs a missing token: its password grants the one secret read that its signer takes. Without a
 * stored token the order carries the standard fee.
 */
export async function fetchPerpsFeeDiscountWallet(accountId: string): Promise<PerpsTonWallet | undefined> {
  const tonWallet = (await fetchMaybeStoredAccount(accountId))?.byChain.ton;
  const authToken = tonWallet && formatBackendAuthToken(tonWallet);
  if (!tonWallet || !authToken) return undefined;

  return { address: tonWallet.address, authToken };
}

/**
 * The account's TON wallet with the proof a swap deposit takes, signing the token when none is stored. The deposit
 * shows in that wallet's swap history: a cross-chain swap belongs to that wallet whatever chain pays for it, and so
 * does the swap the backend keeps for the deposit. Its fee discount NFTs lower the service fee of the order as well.
 * An account without a TON wallet, or one that can't sign the proof, deposits without that swap and at the standard
 * fee.
 */
async function resolvePerpsTonWallet(accountId: string, enclaveToken: string): Promise<PerpsTonWallet | undefined> {
  try {
    const address = (await fetchStoredAccount(accountId)).byChain.ton?.address;
    if (!address) return undefined;

    const { getBackendAuthToken } = await import('./other');

    return { address, authToken: await getBackendAuthToken(accountId, enclaveToken) };
  } catch (err) {
    logDebugError('resolvePerpsTonWallet', err);
    return undefined;
  }
}

/** The fields of an order build that name the account's TON wallet; a swap deposit also names it as its owner. */
function perpsTonWalletFields(tonWallet: PerpsTonWallet | undefined, isSwapDeposit = false) {
  return tonWallet && {
    feeDiscountAddress: tonWallet.address,
    ...(isSwapDeposit && { historyAddress: tonWallet.address }),
  };
}

async function resolveSwapDepositWallet(
  accountId: string,
  request: { fundingSource: ApiPerpsSwapDepositSource; address: string; from?: string; depositAmount?: number | string;
    fromAddress?: string; },
  origin: { reviewedAmountIn: string },
) {
  if (
    !isPerpsSwapFunding(request.fundingSource) || !request.from || request.depositAmount === undefined
    || request.depositAmount === '' || !request.fromAddress || !readPositiveDecimal(origin.reviewedAmountIn)
  ) {
    throw new Error('PerpsIncompleteData');
  }

  return resolvePerpsWallet(accountId, request.address);
}

/**
 * Signs the order and sends the origin token. Execute returns at once; this waits until the activity settles.
 * An open also signs its leverage change.
 */
async function completeSwapDeposit(
  accountId: string,
  enclaveToken: string,
  wallet: PerpsWallet,
  chain: ApiPerpsChain,
  origin: { chain: ApiChain; decimals: number; contract?: string; reviewedAmountIn: string },
  hooks: PerpsExecutionHooks,
  build: ApiPerpsBuildPositionResult | ApiPerpsBuildModifyPositionResult,
  signUpdateLeverage: boolean,
  minCredit: string | number,
  tonWallet?: PerpsTonWallet,
  expectedIsolatedMarginNtli?: number,
): Promise<(ApiPerpsExecutePositionResult & { depositTxHash?: string }) | { error: string }> {
  const { submitTransfer } = await import('./transfer');
  const deposit = build.swapDeposit!;

  const quotedAmount = readPositiveDecimal(deposit.amountIn)
    ? fromDecimal(deposit.amountIn, origin.decimals)
    : undefined;
  // Exact-output deposits may use the reviewed tolerance. A fixed input was checked for equality above.
  if (
    build.deposit || build.spotToPerp
    || !deposit.depositAddress
    || !readPositiveDecimal(deposit.amountOut) || quotedAmount === undefined
    || quotedAmount > fromDecimal(origin.reviewedAmountIn, origin.decimals)
  ) {
    throw new Error('PerpsReviewChanged');
  }

  hooks.validateBuild?.(build);
  // Checked before `beforeSigning`, so a request to 1Click that fails leaves a route order free to try again
  const depositAmount = deposit.minAmountOut ?? deposit.amountOut;
  // The exchange waits for `depositAmount` before it places the order, so 1Click has to guarantee that much as well
  const guaranteed = Big(depositAmount).gt(minCredit) ? depositAmount : minCredit;
  const expiresAt = Math.min(
    await checkSwapDepositAddress(accountId, build.address, origin, deposit, guaranteed),
    hooks.reviewExpiresAt ?? Infinity,
  );
  // The request to 1Click may have outlasted the review
  if (!(expiresAt > Date.now())) throw new Error('PerpsQuoteExpired');
  await hooks.beforeSigning?.();

  const signer = await wallet.unlock(enclaveToken);

  if ('error' in signer) return signer;
  // The hook and the unlock take time as well
  if (!(expiresAt > Date.now())) throw new Error('PerpsQuoteExpired');

  const signed = await signPerpsBuild(signer, build, expectedIsolatedMarginNtli !== undefined ? {
    action: false,
    payloads: { updateIsolatedMargin: true },
    options: { expectedIsolatedMarginNtli },
  } : {
    action: true,
    payloads: {
      approveBuilderFee: false,
      setAbstraction: false,
      ...(signUpdateLeverage ? { updateLeverage: true } : undefined),
    },
    options: { expectedAccount: signer.address },
  });

  const followedSwapId = isBackendTransportEnabled() ? undefined : deposit.swapId;
  const payment = await prepareSwapDepositPayment(accountId, build.address, origin, deposit, expiresAt, {
    // The deposit is followed by the swap the backend keeps, whether or not the report below reaches the backend.
    // The backend transport sends no such swap: the perps row of the deposit follows it there.
    ...(followedSwapId && { backendSwapId: followedSwapId, status: 'pending' as const }),
  });

  if ('error' in payment) return payment;

  const { transfer, draft } = payment;
  let maxFee: bigint | undefined;
  if (hooks.networkFeeLimit) {
    const rollupFee = await chains[origin.chain].estimatePerpsOriginRollupFee?.(
      accountId, transfer.toAddress, origin.contract, transfer.amount,
    ) ?? 0n;
    maxFee = BigInt(hooks.networkFeeLimit.amount) - rollupFee;
    const fee = draft.explainedFee?.fullFee?.nativeSum;
    if (fee === undefined) throw new Error('PerpsReviewChanged');
    if (fee > maxFee) {
      hooks.onOriginFeeExceeded?.(fee + rollupFee);
      throw new Error('PerpsNetworkFeeChanged');
    }
  }

  const executeRequest = omitUndefined({
    chain,
    address: build.address,
    positionId: build.positionId,
    activityId: build.activityId,
    action: build.action,
    nonce: build.nonce,
    signature: signed.signature,
    approveBuilderFee: signed.approveBuilderFee,
    setAbstraction: signed.setAbstraction,
    updateLeverage: signed.updateLeverage,
    updateIsolatedMargin: signed.updateIsolatedMargin,
    depositAmount,
    fundingSource: deposit.source,
  });
  const accepted = await acceptPerpsDepositOrder(signer, executeRequest);
  hooks.onSubmitting?.();

  const submitted = await submitTransfer(origin.chain, {
    ...transfer, enclaveToken, noFeeCheck: !hooks.networkFeeLimit,
    ...(maxFee !== undefined && { maxFee }),
  });
  // A transfer waiting for its second factor (`mfaRequestHash`) may still go out, like an operation the bundler holds,
  // so its attempt keeps waiting for the credit
  if ('error' in submitted) {
    if (build.positionId && build.activityId) {
      await reportPerpsDepositNotSent(signer, {
        chain, address: build.address, positionId: build.positionId, activityId: build.activityId,
      }, submitted.error);
    }
    return submitted;
  }

  const depositTxHash = submitted.activityId
    ? parseTxId(submitted.activityId).hash
    : undefined;

  if (depositTxHash) hooks.onDeposit?.(depositTxHash);

  if (depositTxHash && build.positionId && build.activityId) {
    void reportPerpsDepositTx({
      chain,
      address: build.address,
      positionId: build.positionId,
      activityId: build.activityId,
      depositTxHash,
      ...(submitted.nearIntentsTxHash && { nearIntentsTxHash: submitted.nearIntentsTxHash }),
    }).then(() => {
      if (!tonWallet || !followedSwapId) return undefined;
      return publishDepositSwap(accountId, tonWallet.address, followedSwapId, depositTxHash);
    }).catch((err: unknown) => {
      logDebugError('perpsAttachTx', err);
    });
  }

  const result = await waitForPerpsActivity(executeRequest, accepted);
  hooks.onTrade?.(result);

  return { ...result, depositTxHash };
}

/**
 * Refuses the deposit address of a swap deposit that cannot be paid, or that 1Click does not tie to the account and to
 * a credit of `minCredit`. Returns the time past which the address must not be paid.
 */
export async function checkSwapDepositAddress(
  accountId: string,
  address: string,
  origin: { chain: ApiChain; decimals: number; contract?: string },
  deposit: Pick<
    ApiPerpsBalanceDepositSwapQuote,
    'amountIn' | 'correlationId' | 'depositAddress' | 'depositMemo' | 'deadline' | 'source'
  >,
  minCredit: string | number,
): Promise<number> {
  const { chain, decimals, contract } = origin;
  const { depositAddress, depositMemo, correlationId, deadline } = deposit;
  if (!depositAddress || !correlationId || (depositMemo && !getChainConfig(chain).isTransferPayloadSupported)) {
    throw new Error('PerpsReviewChanged');
  }

  const now = Date.now();
  const expiresAt = Math.min(now + PERPS_QUOTE_LIFETIME, deadline ? Date.parse(deadline) : Infinity);
  if (!(expiresAt > now)) throw new Error('PerpsQuoteExpired');
  if (deposit.source !== 'nearIntents') return expiresAt;

  const oneClickDeadline = await assertNearIntentsDepositIntegrity({ depositAddress, depositMemo }, {
    recipient: address,
    minCredit: String(minCredit),
    origin: {
      chain, contract, refundTo: await fetchStoredAddress(accountId, chain),
      amountIn: fromDecimal(deposit.amountIn, decimals),
    },
  });

  const deadlineAt = Math.min(expiresAt, oneClickDeadline);
  if (!(deadlineAt > Date.now())) throw new Error('PerpsQuoteExpired');

  return deadlineAt;
}

/**
 * The draft-checked transfer that pays the deposit address of a swap deposit, NEAR Intents or Relay, until `expiresAt`
 * of `checkSwapDepositAddress`. The source
 * credits the Futures account `address`, and `providerPayment` serializes this payment with the account's other
 * provider payments.
 */
export async function prepareSwapDepositPayment(
  accountId: string,
  address: string,
  origin: { chain: ApiChain; decimals: number; contract?: string },
  deposit: Pick<
    ApiPerpsBalanceDepositSwapQuote,
    'amountIn' | 'correlationId' | 'depositAddress' | 'depositMemo' | 'source'
  >,
  expiresAt: number,
  extra?: Pick<ApiActivityPerpsDeposit, 'backendSwapId' | 'status'>,
): Promise<{ transfer: ApiSubmitTransferOptions; draft: ApiCheckTransactionDraftResult } | { error: string }> {
  const { chain, decimals, contract } = origin;
  const { depositAddress, depositMemo, correlationId } = deposit;
  if (!depositAddress || !correlationId) throw new Error('PerpsReviewChanged');

  const amount = fromDecimal(deposit.amountIn, decimals);
  const { network } = parseAccountId(accountId);
  const retryHash = getChainConfig(chain).chainStandard === 'ethereum'
    ? await getProviderPaymentRetryHash(network, address)
    : undefined;
  const transfer: ApiSubmitTransferOptions = {
    accountId,
    toAddress: depositAddress,
    amount,
    isAmountExact: true,
    tokenAddress: contract,
    payload: depositMemo ? { type: 'comment', text: depositMemo } : undefined,
    activityType: 'perps_deposit',
    activityExtra: {
      perpsDeposit: omitUndefined({
        swapId: correlationId, depositAddress, depositMemo: depositMemo || undefined, source: deposit.source, ...extra,
      }),
    },
  };

  // Each payment needs a fresh draft, without the draft cache: a TON two-factor wallet prices its refill there
  const draft = await chains[chain].checkTransactionDraft(transfer);
  if (draft.error) return { error: draft.error };
  if (draft.isScam || (draft.isMemoRequired && !depositMemo)) throw new Error('PerpsReviewChanged');
  if (!(expiresAt > Date.now())) throw new Error('PerpsQuoteExpired');

  return {
    draft,
    transfer: {
      ...transfer,
      fee: draft.explainedFee?.fullFee?.nativeSum,
      realFee: draft.explainedFee?.realFee?.nativeSum,
      providerPayment: { address, expiresAt, retryHash, mfaRefill: draft.mfaRefill },
    },
  };
}

/**
 * Hands the platform the swap the backend keeps for the deposit, which the backend lists once the transfer is
 * reported. The swap never shows: the reconciler hides it and writes what it says on the transfer, which names it
 * since it was sent, and the polling of pending swaps follows it until the exchange answers. The row handed over
 * also names the transfer's hash, the one `attachTx` wrote on the backend's row before this request.
 *
 * Only a wallet without the backend transport takes it: the transport never sends that swap, and shows the deposit as
 * its perps row.
 */
async function publishDepositSwap(accountId: string, historyAddress: string, swapId: string, depositTxHash: string) {
  const { convertSwapItemToTrusted, swapGetHistoryItem, swapItemToActivity } = await import('../common/swap');
  const activity = swapItemToActivity(convertSwapItemToTrusted(await swapGetHistoryItem(historyAddress, swapId)));

  onUpdate?.({
    type: 'newActivities',
    accountId,
    activities: [{ ...activity, hashes: unique([...activity.hashes, depositTxHash]) }],
  });
}

/**
 * Modify: build → sign → `/perps/position/execute`, waiting for the trade (and any withdrawal).
 * A leverage change re-reads `/perps/position/modify/estimate` and builds with that deposit.
 * An increase or leverage decrease with a deposit waits for acceptance before the CCTP transfer,
 * then polls the activity for the result.
 * A leverage increase estimates `"0"` and signs `updateLeverage` only.
 * With `fundingSource: 'balance'` nothing is bridged: an increase signs its order, and a leverage change signs
 * `updateLeverage` with any `updateIsolatedMargin`, after the estimate confirms `reviewedMarginAmount`.
 * Reduce-only uses `/perps/position/close/execute`.
 */
export async function executePerpsModifyPosition(
  accountId: string,
  enclaveToken: string,
  request: ApiPerpsBuildModifyPositionRequest,
  hooks: PerpsExecutionHooks,
  reviewedMarginAmount?: string,
): Promise<ApiPerpsModifyPositionResult> {
  const wallet = await resolvePerpsWallet(accountId, request.address);
  if ('error' in wallet) return wallet;

  // The size alone tells what a reduction sells. A backend that ignores it then refuses the build
  let buildRequest = request.reduceOnly ? omit(request, ['depositAmount']) : request;
  if (!request.reduceOnly && request.leverage !== undefined) {
    const resolved = await resolveLeverageChange(request, request.leverage, reviewedMarginAmount);
    if ('error' in resolved) return resolved;
    buildRequest = resolved.request;
  }

  const build = await perpsBuildModifyPosition(buildRequest, await fetchPerpsFeeDiscountWallet(accountId));
  assertPerpsBuildWallet(build, wallet.address);
  const { fundingSource } = request;
  // A change paid from the balance never signs or submits a bridge transfer, whatever the build carries.
  if (fundingSource === 'balance' && (build.deposit || build.spotToPerp)) throw new Error('PerpsReviewChanged');
  hooks.validateBuild?.(build);

  const signer = await wallet.unlock(enclaveToken);
  if ('error' in signer) return signer;

  const isLeverageChange = Boolean(build.updateLeverage) && build.action === undefined;
  const signed = await signPerpsBuild(signer, build, {
    action: !isLeverageChange,
    payloads: isLeverageChange
      ? { updateLeverage: true, updateIsolatedMargin: false, spotToPerp: false, approveBuilderFee: false }
      : { approveBuilderFee: false, spotToPerp: false },
    options: build.deposit ? { expectedSpotToPerpAmountUsdc: build.deposit.creditedAmountUsdc } : undefined,
  });

  if (request.reduceOnly) {
    if (build.action === undefined || build.nonce === undefined || !signed.signature) {
      return { error: ApiTransactionError.UnsuccesfulTransfer };
    }

    const result = await executePerpsCloseOrder(signer, {
      chain: request.chain,
      address: build.address,
      positionId: build.positionId,
      activityId: build.activityId,
      asset: request.asset,
      action: build.action,
      nonce: build.nonce,
      signature: signed.signature,
      destination: request.address,
      skipPositionFlatWait: true,
      approveBuilderFee: signed.approveBuilderFee,
    }, hooks, { accountId, assetId: request.asset, closesPosition: false });
    if ('error' in result) return result;
    return result.close;
  }

  const executeRequest = buildPerpsExecuteRequest(request.chain, build, signed, fundingSource);
  if (!build.deposit) {
    hooks.onSubmitting?.();
    // The reviewed balance order follows an accepted activity without holding other markets.
    return fundingSource === 'balance' ? postPerpsPosition(executeRequest) : perpsExecutePosition(executeRequest);
  }

  return executeWithPerpsDeposit(signer, executeRequest, build.deposit, hooks);
}

/**
 * Close: `/perps/position/close/build` -> sign order -> `/perps/position/close/execute` (order) ->
 * server polls settle -> sign `withdraw.permitData` -> `/perps/position/close/execute` (sendToEvmWithData).
 * Returns the failure of a close that did not go through; progress reaches the caller through `hooks`.
 */
export async function executePerpsClosePosition(
  accountId: string,
  enclaveToken: string,
  request: ApiPerpsBuildClosePositionRequest,
  hooks: PerpsExecutionHooks,
): Promise<{ error: string } | undefined> {
  const wallet = await resolvePerpsWallet(accountId, request.address);
  if ('error' in wallet) return wallet;
  const signer = await wallet.unlock(enclaveToken);
  if ('error' in signer) return signer;

  const build = await perpsBuildClosePosition(request, await fetchPerpsFeeDiscountWallet(accountId));
  assertPerpsBuildWallet(build, signer.address);
  hooks.validateBuild?.(build);

  if (!build.action || build.action.type !== 'order' || !Array.isArray(build.action.orders)
    || typeof build.action.grouping !== 'string' || build.nonce === undefined || !build.hash || !build.typedData) {
    return { error: ApiTransactionError.UnsuccesfulTransfer };
  }

  const signed = await signPerpsBuild(signer, build, { action: true, payloads: { approveBuilderFee: false } });
  const result = await executePerpsCloseOrder(signer, {
    chain: request.chain,
    address: build.address,
    positionId: build.positionId,
    activityId: build.activityId,
    asset: request.asset,
    action: build.action,
    nonce: build.nonce,
    signature: signed.signature!,
    destination: request.address,
    approveBuilderFee: signed.approveBuilderFee,
  }, hooks, { accountId, assetId: request.asset, closesPosition: true, withdrawToWallet: request.withdrawToWallet });

  return 'error' in result ? result : undefined;
}

/**
 * Credits a unified HyperCore balance from Arbitrum USDC. No position, no execute and no spot-to-perp action:
 * `/perps/balance/deposit/build` → sign the CCTP permit → submit the burn, capped at the reviewed network fee.
 */
export async function submitPerpsUnifiedBalanceDeposit(
  accountId: string,
  enclaveToken: string,
  request: ApiPerpsBuildDepositRequest,
  review: CctpDepositReview,
) {
  const wallet = await resolvePerpsWallet(accountId, request.address);
  if ('error' in wallet) return wallet;

  const build = await perpsBuildUnifiedBalanceDeposit(request);
  assertPerpsBuildWallet(build, wallet.address);
  if (!build.deposit || build.spotToPerp || !perpsAmountsMatch(build.deposit.amountUsdc, request.amount)) {
    throw new Error('PerpsReviewChanged');
  }

  const signer = await wallet.unlock(enclaveToken);
  if ('error' in signer) return signer;

  return submitCctpBalanceDeposit(signer, build.deposit, review);
}

/**
 * Send USDC from the HyperCore balance to the account wallet. No position.
 * `/perps/withdraw/build` → sign `sendToEvmWithData` → `/perps/position/execute`.
 */
export async function executePerpsWithdrawMargin(
  accountId: string,
  enclaveToken: string,
  request: ApiPerpsBuildBalanceWithdrawRequest,
  hooks: { validateBuild?: (build: ApiPerpsBuildBalanceWithdrawResult) => void; onSubmitting?: () => void } = {},
): Promise<ApiPerpsExecutePositionResult | { error: string }> {
  const amount = readPositiveDecimal(String(request.amount));
  if (!amount || !amount.gt(PERPS_CCTP_FORWARD_FEE_USDC)) return { error: 'PerpsAmountTooSmall' };

  const wallet = await resolvePerpsWallet(accountId, request.address);
  if ('error' in wallet) return wallet;

  const build = await perpsBuildBalanceWithdraw(request, wallet.address);
  hooks.validateBuild?.(build);

  const signer = await wallet.unlock(enclaveToken);
  if ('error' in signer) return signer;
  const signature = await signHyperliquidExchangeBuild(signer, build, { expectedWalletRecipient: signer.address });
  hooks.onSubmitting?.();
  return perpsExecutePosition(buildPerpsExecuteRequest(request.chain, build, { signature }))
    .finally(() => invalidateFirstTransferFee(signer.address));
}

/**
 * Open a position from the free perps balance without a review. No wallet deposit.
 * `/perps/position/open` → sign leverage and the order → `/perps/position/execute`.
 */
export async function executePerpsOpenFromBalance(
  accountId: string,
  enclaveToken: string,
  request: ApiPerpsOpenPositionRequest,
): Promise<ApiPerpsExecutePositionResult | { error: string }> {
  if (!readPositiveDecimal(String(request.amount)) || !Number.isInteger(request.leverage) || request.leverage < 1) {
    return { error: 'PerpsInvalidAmount' };
  }

  const wallet = await resolvePerpsWallet(accountId, request.address);
  if ('error' in wallet) return wallet;

  const executeRequest = await signPerpsOpenFromBalance(accountId, wallet, enclaveToken, request);
  if ('error' in executeRequest) return executeRequest;
  return perpsExecutePosition(executeRequest);
}

/**
 * Internal reviewed-order path of an open paid from the HyperCore balance: `/perps/position/open` → sign leverage and
 * the order → `/perps/position/execute` with `fundingSource: 'balance'`. Nothing is bridged.
 */
export async function executePerpsOpenPositionFromBalance(
  accountId: string,
  enclaveToken: string,
  request: ApiPerpsOpenPositionRequest,
  hooks: PerpsExecutionHooks,
): Promise<ApiPerpsExecutePositionResult | { error: string }> {
  const wallet = await resolvePerpsWallet(accountId, request.address);
  if ('error' in wallet) return wallet;

  const executeRequest = await signPerpsOpenFromBalance(accountId, wallet, enclaveToken, request, hooks.validateBuild);
  if ('error' in executeRequest) return executeRequest;
  hooks.onSubmitting?.();
  return postPerpsPosition({ ...executeRequest, fundingSource: 'balance' });
}

/**
 * Builds `/perps/position/open`, checks the build and signs its leverage change and order. A reviewed open checks the
 * order size against its review, which allows the market's lot rounding; otherwise it must match the margin.
 */
async function signPerpsOpenFromBalance(
  accountId: string,
  wallet: PerpsWallet,
  enclaveToken: string,
  request: ApiPerpsOpenPositionRequest,
  validateBuild?: PerpsExecutionHooks['validateBuild'],
): Promise<ApiPerpsExecutePositionRequest | { error: string }> {
  const build = await perpsBuildOpenPosition(request, await fetchPerpsFeeDiscountWallet(accountId));
  assertPerpsBuildWallet(build, wallet.address);
  const order = assertPerpsOpenFromBalanceBuild(request, build);
  if (validateBuild) validateBuild(build);
  else {
    const asset = (await getPerpsTradingAssets()).assetsByChain.hyperliquid?.find(({ id }) => id === request.asset);
    if (!asset) return { error: 'PerpsMarketUnavailable' };
    if (order.assetIndex !== getPerpsWireAssetIndex(asset)) throw new Error('PerpsReviewChanged');
    assertPerpsOpenFromBalanceMargin(request, build, order, asset.szDecimals);
    const liveMid = await readPerpsLiveMid(asset.dex, asset.name);
    if (!liveMid) return { error: 'PerpsMarketUnavailable' };
    assertPerpsOpenFromBalanceMid(request, build, order.price, liveMid);
  }

  const signer = await wallet.unlock(enclaveToken);
  if ('error' in signer) return signer;
  const signed = await signPerpsBuild(signer, build, {
    action: true,
    payloads: { approveBuilderFee: false, updateLeverage: true },
  });
  return buildPerpsExecuteRequest(request.chain, build, signed);
}

/** Withdraw released collateral without placing another close order. */
export async function perpsWithdrawReleasedMargin(
  accountId: string,
  enclaveToken: string,
  withdraw: ApiPerpsWithdrawPermit,
  onSubmitting?: NoneToVoidFunction,
): Promise<ApiPerpsExecuteClosePositionResult> {
  const wallet = await resolvePerpsWallet(accountId);
  if ('error' in wallet) throw new Error('PerpsUnsupportedAccount');
  const signer = await wallet.unlock(enclaveToken);
  if ('error' in signer) throw new Error(signer.error);
  return submitPerpsWithdrawal(signer, 'hyperliquid', withdraw, onSubmitting);
}
