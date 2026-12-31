import type { LangCode } from '../../global/types';
import type { CctpDepositReview } from '../chains/evm/providerPayment';
import type { HyperliquidBookOrder } from '../common/hyperliquidBook';
import type {
  ApiBackendConfig, ApiChain, ApiFuturesRouteOpenClaim, ApiFuturesRouteOrderRequest, ApiFuturesRouteQuote,
  ApiOperation,
  ApiPerpsActivityPageRequest,
  ApiPerpsAssetWithdrawalStatus,
  ApiPerpsBuildWithdrawalRequest,
  ApiPerpsDepositAsset,
  ApiPerpsEstimatePositionRequest,
  ApiPerpsEstimatePositionResult,
  ApiPerpsExecutePositionResult, ApiPerpsGetPositionsResult, ApiPerpsLimits, ApiPerpsListedAsset,
  ApiPerpsMarginTopUpRequest, ApiPerpsMarketAsset,
  ApiPerpsOpenPositionRequest, ApiPerpsOrderOperation, ApiPerpsOrderRoute, ApiPerpsPositionSide, ApiPerpsSwapDeposit,
  ApiPerpsSwapDepositSource, ApiPerpsWithdrawPermit,
  ApiPriceHistoryPeriod, ApiSubmitTransferOptions,
  OnApiUpdate,
} from '../types';
import type {
  ApiPerpsAccountPosition,
  ApiPerpsActivityHistory,
  ApiPerpsBalanceDepositQuote,
  ApiPerpsBalanceDepositResult,
  ApiPerpsBalanceWithdrawalQuote,
  ApiPerpsDepositPaymentAsset,
  ApiPerpsDraftRequest,
  ApiPerpsFundingRequirements,
  ApiPerpsLeverageEstimate,
  ApiPerpsMarketSnapshot,
  ApiPerpsOperation,
  ApiPerpsQuote,
  ApiPerpsSnapshot,
  ApiPerpsTradeIntent,
  ApiPerpsWorstTrade,
} from '../types/perpsTrading';
import type { PerpsExecutionHooks } from './perps';
import type { PerpsPreviewEstimate } from './perpsPreviewEstimate';
import { ApiCommonError, ApiTransactionError } from '../types';

import {
  ARBITRUM_USDC_MAINNET, BRILLIANT_API_BASE_URL, DEFAULT_SLIPPAGE_VALUE, getIsFuturesEnabled, IS_AIR_APP,
} from '../../config';
import { Big } from '../../lib/big.js';
import { parseAccountId } from '../../util/account';
import { getChainConfig, getChainTitle, getIsSupportedChain, getTokenInfo } from '../../util/chain';
import { fromDecimal, isValidTokenDecimals, toDecimal } from '../../util/decimals';
import Deferred from '../../util/Deferred';
import { classifyFetchFailure, fetchWithRetry } from '../../util/fetch';
import { focusAwareDelay } from '../../util/focusAwareDelay';
import { omitUndefined } from '../../util/iteratees';
import { logDebugError } from '../../util/logs';
import { withTimeout } from '../../util/schedulers';
import { findSwapDepositBalance, resolveSwapOriginContract } from '../../util/swapDeposit';
import { buildTokenId } from '../../util/tokenId';
import { getChainByTokenId } from '../../util/tokens';
import { chains } from '../chains';
import { EVM_PAYMASTER_MAX_DEBIT_BY_CHAIN } from '../chains/evm/constants';
import {
  assertHyperliquidExchangeBuildIntegrity,
  assertHyperliquidWithdrawPermitIntegrity,
} from '../chains/evm/hyperliquidPayloadValidation';
import { fetchMaybeStoredAccount, fetchStoredAddress } from '../common/accounts';
import { callBackendGet, getBackendHeaders } from '../common/backend';
import { getBackendHold } from '../common/backendHold';
import { getBackendConfigCacheSync, getIsFuturesAvailable } from '../common/cache';
import { resolveSwapDepositContract } from '../common/depositToken';
import { createLocalFuturesActivityTracker } from '../common/futuresLocalActivity';
import {
  destroyHyperliquidBook, readHyperliquidBookPrice, waitForHyperliquidBookPrice, watchHyperliquidPreviewPrice,
} from '../common/hyperliquidBook';
import { isUsdcAmount, postHyperliquidInfo, readPerpsLiveMid } from '../common/hyperliquidInfo';
import {
  destroyHyperliquidMarketData, getHyperliquidMarketContext, getHyperliquidTradeReplay, getPerpsLiveContext,
  initHyperliquidMarketData, refreshHyperliquidMarketData, watchHyperliquidMarketData, withHyperliquidMarketData,
} from '../common/hyperliquidMarketData';
import { fetchHyperliquidWithdrawalState, readAbstractionMode } from '../common/hyperliquidPositions';
import { closeIdleHyperliquidSocket } from '../common/hyperliquidSocket';
import { FINISHED_RETENTION, forgetOperationAuthorization, forgetPerpsOrderRecord, getAccountOperations,
  getOperationAuthorization, getOperationStepState, isOperationRunning, readLatestOperation, readOperation,
  requestOperationAuthorization, resumeOperationRun, saveOperation, setOperationStep, startOperationRun,
  startOperationWaiting, stopOperation,
} from '../common/operations';
import {
  getPerpsOpenTokenPrice,
  getPerpsOrderError,
  HYPERLIQUID_BUILDER_ADDRESS,
  HYPERLIQUID_BUILDER_ORDER_FEE,
  isPerpsMarginChange,
  isPerpsOrderFollowable,
  isPerpsRegionRefusal,
  isPerpsSwapFunding,
  isPerpsVenueRejection,
  isPerpsWithdrawalConfirmed,
  isPerpsWithdrawalInProgress,
  PERPS_ACTIVITY_STATUS_POLL_INTERVAL_MS,
  PERPS_BALANCE_ASSET_ID,
  PERPS_CCTP_DEPOSIT_CHAIN,
  PERPS_CCTP_FORWARD_FEE_USDC,
  PERPS_CCTP_WITHDRAW_GAS_RESERVE_USDC,
  PERPS_GASLESS_GAS_FALLBACK_USDC,
  PERPS_REVIEW_PRICE_TOLERANCE,
  PERPS_SWAP_DEPOSIT_EXECUTE_TIMEOUT_MS,
  PERPS_SWAP_ORIGIN_TOLERANCE,
  PERPS_TRADE_WINDOW_MS,
  toPerpsDepositPaymentAsset,
} from '../common/perps';
import { normalizePerpsActivityPage } from '../common/perpsActivities';
import { getPerpsAssetsFetchedAt, getPerpsTradingAssets } from '../common/perpsAssets';
import { findWorstClosedTrade, getCardLiquidationScenarios, normalizeWorstTradePage } from '../common/perpsCardEffects';
import { buildPerpsMarketCatalogue } from '../common/perpsMarket';
import {
  applyPerpsLeverageChangeDeposit,
  applyPerpsLeverageChangeMargin,
  applyPerpsWorstPrice,
  assertPerpsBalanceCovers,
  estimatePerpsOpenLiquidationPrice,
  getPerpsBalanceDebit,
  getPerpsBalanceFundingRequirements,
  getPerpsBalanceReserve,
  getPerpsBalanceWithdrawalPreview,
  getPerpsBuildSlippage,
  getPerpsConfirmedWorstPrice,
  getPerpsFundingRequirements,
  getPerpsMarketTradingAvailability,
  getPerpsOpenAmounts,
  getPerpsOpenPayment,
  getPerpsOpenPreview,
  getPerpsPositionMark,
  getPerpsReceiveEstimate,
  getPerpsWireAssetIndex,
  isPerpsDraftReleasing,
  isPerpsQuoteBuying,
  limitPerpsLeverageChangeDeposit,
  minimumIncreaseCollateral,
  normalizePerpsPosition,
  normalizePerpsSlippage,
  PERPS_QUOTE_LIFETIME,
  readPerpsSpendableUsdc,
  readPositiveDecimal,
  resolvePerpsDraft,
  resolvePerpsTradeIntent,
  validatePerpsOrderSize,
  validatePerpsReviewedBuild,
} from '../common/perpsPresentation';
import { getPerpsReceiptDetails, getPerpsResultingPositionSize } from '../common/perpsReceipt';
import { balanceRefreshRequests } from '../common/polling/balanceRefresh';
import { periodToMs } from '../common/polling/utils';
import { hasPendingProviderPayment } from '../common/providerPayment';
import { getTokenById } from '../common/tokens';
import { MINUTE } from '../constants';
import { ApiServerError } from '../errors';
import { getBackendTransportSdk, getWalletAssetsViaDataSource, isBackendTransportEnabled } from '../transport';
import { futuresRouteOrderEstimate } from './futuresRouteEstimate';
import {
  checkSwapDepositAddress,
  estimatePerpsDepositFundingGasUsdc,
  executePerpsClosePosition,
  executePerpsIncreaseFromSwap,
  executePerpsMarginTopUp,
  executePerpsModifyPosition,
  executePerpsOpenFromBalance,
  executePerpsOpenFromSwap,
  executePerpsOpenPosition,
  executePerpsOpenPositionFromBalance,
  executePerpsWithdrawMargin,
  fetchPerpsFeeDiscountWallet,
  findPerpsNativeDepositAsset,
  getPerpsActivityWindow,
  getPerpsWallet,
  hasPerpsDepositMovedToRoute,
  isPerpsRouteDeposit,
  perpsBuildWithdrawal,
  perpsCheckActivityStatus,
  perpsEstimateMarginTopUp,
  perpsEstimateModifyPosition,
  perpsEstimatePosition,
  perpsGetActivities,
  perpsGetAsset,
  perpsGetAssetChart,
  perpsGetAssets,
  perpsQuoteBalanceDeposit,
  perpsQuoteOpenBudget,
  perpsWithdrawReleasedMargin,
  prepareSwapDepositPayment,
  resolvePerpsSwapSource,
  submitPerpsUnifiedBalanceDeposit,
} from './perps';
import {
  getPerpsAccountSnapshot,
  getPerpsPositionAssets,
  getPerpsPositionsState,
  initPerpsPositions,
  isPerpsHistoryTransportEnabled,
  readPerpsAccountPositions,
  requestPerpsPositionsRefresh,
  watchPerpsAccount,
} from './perpsPositions';
import { createPerpsPreviewEstimate } from './perpsPreviewEstimate';
import { getWalletCardEffects } from './polling';

const MAX_REMEMBERED_REVIEWS = 128;
const MAX_CARD_TRADES = 1000;
/** The USDC that NEAR Intents credits to the HyperCore balance */
const HYPERCORE_USDC_NEAR_ASSET_ID = '1cs_v1:hypercore:hip1:0x6d1e7cde53ba9467b783cb7c530ce054';
/** The same USDC as Relay names it: `USDC (Perps)` of HyperCore, its chain 1337 */
const HYPERCORE_USDC_RELAY_ASSET = '1337:0x00000000000000000000000000000000';

const PERPS_REGISTRATION_URL = `${BRILLIANT_API_BASE_URL.replace(/\/$/, '')}/perps/registerWallet`;
const registeredWallets = new Set<string>();
let registrationController: AbortController | undefined;
const quotes = new Map<string, ApiPerpsQuote>();
const failedOpenOrders = new Map<string, HyperliquidBookOrder>();
/**
 * A reviewed Futures Balance deposit. A CCTP `amount` is the USDC burned on Arbitrum, the bridge fee included.
 * A converted deposit keeps the provider payment it sends.
 */
type BalanceDepositReview = { accountId: string; address: string; expiresAt: number } & (
  | ({ kind: 'cctp'; amount: string } & CctpDepositReview)
  | {
    kind: 'converted';
    fromAddress: string;
    chain: ApiChain;
    /** Asks the provider again whether the address still takes this deposit, and until when */
    recheck: () => Promise<number>;
    transfer: ApiSubmitTransferOptions & { providerPayment: { expiresAt: number } };
  }
);
const balanceDepositReviews = new Map<string, BalanceDepositReview>();
const balanceAccountIds = new Set<string>();
const operations = new Map<string, ApiPerpsOperation>();
/** The account and the market of each Futures route order being started, until it is recorded */
const startingRouteOrders = new Set<string>();
const followedOrders = new Set<ApiPerpsOperation>();
const withdrawalReviews = new Map<string, {
  request: ApiPerpsBuildWithdrawalRequest;
  withdraw: ApiPerpsWithdrawPermit;
  expiresAt: number;
  hasRecord: boolean;
}>();
/** The latest balance withdrawal review of each account; preparing another one replaces it. */
const balanceWithdrawalReviews = new Map<string, { quote: ApiPerpsBalanceWithdrawalQuote; sourceDex: string }>();
type PerpsPaymentToken = Pick<ApiPerpsDepositAsset, 'tokenId' | 'symbol' | 'blockchain'>;
type FundingBalances = { availableUsdc: string; availableEth: string };
const fundingBalances = new Map<string, {
  value?: FundingBalances; pending?: Promise<FundingBalances>; expiresAt: number;
}>();

let onUpdate: OnApiUpdate | undefined;

export function initPerpsTrading(update: OnApiUpdate) {
  onUpdate = update;
  initPerpsPositions(update, (accountId, balances) => {
    if (!hasFollowedOrder(accountId)) return balances;
    return Object.fromEntries(Object.keys(balances).map((dex) => [
      dex, availableOrderBalance(accountId, balances, { dex }),
    ]));
  });
  initHyperliquidMarketData(update);
}

/** Stops what the SDK runs for no screen once its client is gone */
export function destroyPerpsTrading() {
  watchPerpsAccount(false);
  registrationController?.abort();
  registrationController = undefined;
  registeredWallets.clear();
  openMinimum = undefined;
  routeCheck = undefined;
  failedOpenOrders.clear();
  destroyHyperliquidMarketData();
  destroyHyperliquidBook();
  closeIdleHyperliquidSocket();
}

function publishOperation(operation: ApiPerpsOperation) {
  onUpdate?.({ type: 'perpsOperationUpdated', operation: copyOperation(operation) });
}

function hasFollowedOrder(accountId: string) {
  for (const operation of followedOrders) {
    if (operation.accountId === accountId && operation.state === 'running') return true;
  }
  return false;
}

function otherMarketPermissions(operation: ApiPerpsOperation) {
  const following = operation.state === 'running' && followedOrders.has(operation);
  const canIncrease = following && isUsdcAmount(operation.reservedBalance);
  const sentDeposit = operation.state === 'running' && operation.stage === 'trade' && Boolean(operation.depositTxHash)
    && (operation.kind === 'open' || operation.kind === 'increase');
  return { canOpen: canIncrease || sentDeposit, canIncrease, canCloseToBalance: following };
}

function copyOperation(operation: ApiPerpsOperation): ApiPerpsOperation {
  const { canOpen, canCloseToBalance } = otherMarketPermissions(operation);
  return {
    ...operation,
    canOpenOtherMarkets: canOpen || undefined,
    reservedBalance: operation.state === 'running' ? operation.reservedBalance : undefined,
    canCloseOtherMarkets: canCloseToBalance || undefined,
  };
}

// A displayed book has no selected market. Review and execution also reject a conflict on the selected market.
function availableOrderBalance(
  accountId: string, balances: Record<string, string> | undefined, { id, dex }: { id?: string; dex: string },
) {
  let available = Big(readPerpsSpendableUsdc(balances, dex));
  for (const operation of followedOrders) {
    if (operation.accountId !== accountId || operation.state !== 'running') continue;
    if (id && (operation.assetId === id || !isUsdcAmount(operation.reservedBalance))) {
      throw new Error('PerpsOperationPending');
    }
    if (!isUsdcAmount(operation.reservedBalance)) return '0';
    available = available.minus(operation.reservedBalance);
  }
  return available.gt(0) ? available.toFixed() : '0';
}

/** A copy of the record an operation ID already belongs to. Another account's ID is refused. */
function readExistingOperation(accountId: string, operationId: string): ApiPerpsOperation | undefined {
  const operation = operations.get(operationId);

  if (operation && operation.accountId !== accountId) throw new Error('PerpsInvalidOperation');

  return operation && copyOperation(operation);
}

function hasBlockingOperation(accountId: string, { exceptId, quote }: {
  exceptId?: string;
  quote?: Pick<ApiPerpsQuote, 'assetId' | 'kind' | 'withdrawToWallet'>;
} = {}): boolean {
  if (balanceAccountIds.has(accountId)) return true;
  for (const operation of operations.values()) {
    if (operation.accountId !== accountId || operation.id === exceptId || operation.state !== 'running') continue;
    if (!quote || operation.assetId === quote.assetId) return true;
    const { canOpen, canIncrease, canCloseToBalance } = otherMarketPermissions(operation);
    if (quote.kind === 'open' && canOpen) continue;
    if (quote.kind === 'increase' && canIncrease) continue;
    if (quote.kind === 'close' && quote.withdrawToWallet === false && canCloseToBalance) continue;
    return true;
  }
  return false;
}

async function hasStoredRouteOrder(accountId: string, assetId: string) {
  return (await getAccountOperations(accountId)).some((operation) => (
    operation.kind === 'futuresRouteOrder' && operation.order.assetId === assetId && isUnfinished(operation)
  ));
}

/** `hasBlockingOperation` by the storage, which also has the orders another app instance sent */
async function hasBlockingStoredOrder(accountId: string, { assetId, kind }: Pick<ApiPerpsQuote, 'assetId' | 'kind'>) {
  if (await hasStoredRouteOrder(accountId, assetId)) return true;

  return (await getAccountOperations(accountId)).some((operation) => {
    // A traded order may still wait for its withdrawal, which leaves the market free
    if (operation.kind !== 'perpsOrder' || !isUnfinished(operation)
      || !operation.steps.some(({ id, state }) => id === 'trade' && state !== 'done')) return false;
    if (operation.order.assetId === assetId) return true;
    if (operation.state === 'needsAuthorization' || operations.has(operation.id)) return false;
    // The rule of `otherMarketPermissions` for a sent deposit
    const { kind: otherKind, deposit } = operation.order;
    const isDepositSent = getOperationStepState(operation, 'deposit') === 'done' && Boolean(deposit?.txHash);
    return !(kind === 'open' && (otherKind === 'open' || otherKind === 'increase') && isDepositSent);
  });
}

function isUnfinished({ state, isOutcomePending }: ApiOperation) {
  return state === 'running' || state === 'waiting' || state === 'needsAuthorization' || Boolean(isOutcomePending);
}

/**
 * Takes the market for a Futures route order that is about to start, whose own operation comes only once its swap
 * delivered: an order sent meanwhile would add to the same position twice. It refuses what the order itself would be
 * refused for after the swap: another order in its way and a position other than the confirmed one. `release` is
 * called once the start is recorded or failed, and `price` is what the least order of the review would fill at now.
 */
export async function reservePerpsRouteOrder(
  accountId: string,
  { kind = 'open', assetId, side, leverage, orderSize, previousCollateral, previousSize }: ApiFuturesRouteOrderRequest,
): Promise<{ price: string; positionSize?: string; release: NoneToVoidFunction }> {
  const key = `${accountId} ${assetId}`;
  if (startingRouteOrders.has(key) || hasBlockingOperation(accountId, { quote: { assetId, kind } })) {
    throw new Error('PerpsOperationPending');
  }

  startingRouteOrders.add(key);
  const release = () => {
    startingRouteOrders.delete(key);
  };
  try {
    if (await hasBlockingStoredOrder(accountId, { assetId, kind })) {
      throw new Error('PerpsOperationPending');
    }
    const [{ address }, { asset }] = await Promise.all([
      getPerpsWallet(accountId, true), getPerpsQuoteMarket(assetId),
    ]);
    // The swap can't be taken back, so the position is read as for an order about to be sent
    const [positions, book] = await Promise.all([
      readPerpsAccountPositions(accountId, address, { submitDex: asset.dex }, 'reservePerpsRouteOrder'),
      waitForHyperliquidBookPrice(
        asset.name, orderSize ? { isBuying: side === 'long', size: orderSize } : undefined, PERPS_BOOK_WAIT_MS,
      ),
    ]);
    const position = findPerpsPosition(accountId, asset, positions);
    const isAsConfirmed = kind === 'open' ? !position : position?.side === side
      && position.raw.leverage.type === 'isolated' && position.raw.leverage.value === leverage
      && !(previousCollateral && Big(previousCollateral).minus(position.collateral).gte(MIN_COLLATERAL_LOSS))
      && !(previousSize && Big(position.size).lt(previousSize));
    if (!isAsConfirmed) throw new Error('PerpsPositionChanged');

    if (!book.price) throw new Error(book.error);

    return { price: book.price, positionSize: position?.size, release };
  } catch (err) {
    release();
    throw err;
  }
}

function isRejectedExchangeSignature(operation: ApiPerpsOperation): boolean {
  return (operation.kind === 'close' || operation.kind === 'reduce')
    && operation.stage === 'trade'
    && operation.depositTxHash === undefined
    && operation.orderId === undefined && operation.orderStatus === undefined
    && operation.filledSize === undefined && operation.positionSize === undefined
    && operation.averagePrice === undefined
    && operation.withdrawalAmount === undefined
    && /^\[HL_EXCHANGE_ERROR\] (?:L1 error: )?User or API Wallet 0x[0-9a-fA-F]{40} does not exist\.$/u
      .test(operation.error ?? '');
}

/** The listed market for `assetId`, outside `unavailableDexs`. Throws unless it can be traded. */
function getTradablePerpsAsset(
  assets: readonly ApiPerpsListedAsset[] | undefined, assetId: string, unavailableDexs: readonly string[] = [],
) {
  const asset = assets?.find((value) => value.id === assetId);
  if (!asset || unavailableDexs.includes(asset.dex)) throw new Error('PerpsMarketUnavailable');
  const availability = getPerpsMarketTradingAvailability(asset);
  if (!availability.isAvailable) throw new Error(availability.reason);
  return asset;
}

/** A quote and its estimate share the book's live mid, else the market's live data or a recent catalogue price. */
async function getPerpsQuoteMarket(assetId: string, isReview = false) {
  const catalogue = await getPerpsTradingAssets(isReview ? MINUTE : undefined);
  const listed = getTradablePerpsAsset(catalogue.assetsByChain.hyperliquid, assetId);
  const asset = await readPerpsOrderAsset(listed, getPerpsAssetsFetchedAt(catalogue), isReview);
  return { asset, limits: catalogue.limitsByChain.hyperliquid };
}

/** Only request a missing price for this market's DEX so a slow DEX cannot hold up the others. */
async function readPerpsFallbackAsset(asset: ApiPerpsListedAsset) {
  await refreshHyperliquidMarketData(asset);
  return withHyperliquidMarketData(asset);
}

async function readPerpsOrderAsset(
  asset: ApiPerpsListedAsset, fetchedAt: number, shouldWaitForBook = false,
) {
  await refreshHyperliquidMarketData(asset);
  const midPx = (shouldWaitForBook
    ? (await waitForHyperliquidBookPrice(asset.name, undefined, PERPS_BOOK_WAIT_MS)).price
    : readHyperliquidBookPrice(asset.name)) ?? await readPerpsLiveMid(asset.dex, asset.name);
  const live = getHyperliquidMarketContext(asset);
  // Only legacy catalogues carry prices. A fresh metadata response alone never authorizes an order.
  const isRecent = Date.now() - fetchedAt < MINUTE;
  if (!live?.markPx && (!isRecent || !asset.context?.markPx)) throw new Error('PerpsQuoteExpired');
  const context = { ...asset.context, ...live };
  context.midPx = midPx ?? (isRecent ? context.midPx : live?.midPx ?? context.markPx);
  return { ...asset, context };
}

function withPerpsMidPx<T extends ApiPerpsListedAsset>(asset: T, midPx: string): T {
  return { ...asset, context: { ...asset.context, midPx } };
}

/** The account's open position in `asset`, if any. */
function findPerpsPosition(
  accountId: string, asset: ApiPerpsListedAsset, result: ApiPerpsGetPositionsResult,
): ApiPerpsAccountPosition | undefined {
  const raw = getPerpsPositionsState(result).assetPositions
    .find(({ position }) => position.coin === asset.name)?.position;

  return raw && !Big(raw.szi).eq(0) ? normalizePerpsPosition(accountId, asset, raw) : undefined;
}

const PERPS_QUOTE_TTL_MS = 60_000;
// What a deposit provider answers for less than it takes, and a route estimate for less than its gas reserve
const SWAP_AMOUNT_TOO_SMALL = 'Too small amount';
// After a removal, equity must cover at least 10% of the position value
const PERPS_MARGIN_REMOVAL_MAX_LEVERAGE = 10;
// The native estimate prices typical gas used. Alchemy reserves the full userOp gas limits before signing.
const PERPS_BALANCE_DEPOSIT_FEE_BUDGET_FACTOR = 4;
// The live recipient can cost more than the address used by the preview. Requote with the observed fee.
let lastOriginFee: { accountId: string; tokenId: string; fee: bigint; expiresAt: number } | undefined;
/** How long a quote to sign waits for the first order book of its market before it takes `allMids` */
const PERPS_BOOK_WAIT_MS = 1_500;
/** In USDC. Hourly funding takes less from most positions, and the clients round what they show to cents */
const MIN_COLLATERAL_LOSS = 0.01;

/**
 * A budgeted open spends a fixed origin amount and sizes the order from the minimum USDC credit.
 * Other opens and increases quote the origin amount needed for a fixed credit.
 */
async function quoteSwapDeposit(
  accountId: string,
  draft: ApiPerpsDraftRequest,
  id: string,
  preview?: PerpsPreviewEstimate,
  previous?: ApiPerpsQuote,
  // The wallet gets the token before the order is built, from the swap of a route, so the quote reserves nothing and
  // does not check the wallet for it
  isAwaited = false,
): Promise<ApiPerpsQuote> {
  const deposit = draft.depositFrom;
  if (!deposit || draft.close || draft.leverageOnly) throw new Error('PerpsUnavailable');

  const depositAmount = readPositiveDecimal(draft.amount);

  if (!depositAmount) throw new Error('PerpsInvalidAmount');

  if (!getIsSupportedChain(deposit.blockchain)) throw new Error('PerpsRequiresMultichainWallet');

  const chain = deposit.blockchain;
  const contract = await resolveSwapDepositContract(chain, deposit, Boolean(id));
  const source = await resolvePerpsSwapSource(deposit.tokenId);

  const { address } = await getPerpsWallet(accountId, true);

  let fromAddress: string;

  try {
    fromAddress = await fetchStoredAddress(accountId, chain);
  } catch {
    throw new Error('PerpsRequiresMultichainWallet');
  }

  const { asset, limits } = await getPerpsQuoteMarket(draft.assetId, Boolean(id));

  const price = Big(asset.context.markPx);

  if (price.lte(0)) throw new Error('PerpsMarketUnavailable');

  // An increase keeps the position's leverage, which may now sit above the market maximum
  if (!Number.isInteger(draft.leverage) || draft.leverage < 1
    || (!draft.editing && draft.leverage > asset.maxLeverage)) {
    throw new Error('PerpsInvalidLeverage');
  }

  const now = Date.now();
  const swapToken = {
    tokenId: deposit.tokenId,
    symbol: deposit.symbol,
    decimals: deposit.decimals,
    blockchain: chain,
    contract,
    amountIn: '0',
    amountOut: '0',
  };

  if (draft.editing) {
    const positions = await readPerpsAccountPositions(
      accountId, address, id ? 'review' : 'preview', 'quoteSwapDeposit',
    );

    const position = findPerpsPosition(accountId, asset, positions);

    if (!position) throw new Error('PerpsPositionChanged');
    if (position.raw.leverage.type !== 'isolated') throw new Error('PerpsMarketUnavailable');
    if (draft.leverage !== position.raw.leverage.value) throw new Error('PerpsChangeLeverageSeparately');

    // An increase that spends an exact amount of the token adds what its deposit credits, which only the estimate
    // tells. Until then the amount of the draft stands in for it: the dollars that much of the token is worth.
    const exactAmount = deposit.exactAmount === undefined ? undefined : readPositiveDecimal(deposit.exactAmount);
    if (deposit.exactAmount !== undefined && !exactAmount) throw new Error('PerpsInvalidAmount');
    const added = exactAmount ? depositAmount : readSwapIncrease(draft, position);

    if (!exactAmount) assertSwapIncreaseDeposit(added, position, limits, price, asset.szDecimals);

    const oldSize = Big(position.raw.szi).abs();
    const addedAmount = added.round(6, Big.roundUp);
    const target = Big(position.collateral).plus(added);

    const quote: ApiPerpsQuote = {
      id,
      accountId,
      assetId: asset.id,
      wireAssetIndex: getPerpsWireAssetIndex(asset),
      kind: 'increase',
      side: position.side,
      leverage: position.raw.leverage.value,
      previousLeverage: position.raw.leverage.value,
      isCross: false,
      inputAmount: target.round(6, Big.roundDown).toFixed(),
      collateral: position.collateral,
      previousCollateral: position.collateral,
      previousSize: oldSize.toFixed(),
      size: oldSize.toFixed(),
      notional: oldSize.mul(price).toFixed(),
      previousNotional: oldSize.mul(price).toFixed(),
      markPrice: price.toFixed(),
      entryPrice: position.raw.entryPx ?? undefined,
      liquidationPrice: position.raw.liquidationPx ?? undefined,
      paymentAmount: addedAmount.toFixed(),
      bridgeFee: '0',
      funding: source,
      createdAt: now,
      expiresAt: now + PERPS_QUOTE_TTL_MS,
      swapDeposit: swapToken,
      increaseFromSwap: {
        chain: asset.chain,
        address,
        asset: asset.id,
        depositAmount: addedAmount.toFixed(),
        ...(exactAmount && { originAmount: exactAmount.toFixed() }),
        fundingSource: source,
        from: deposit.tokenId,
        fromAddress,
      },
    };

    if (id) reviewPerpsDepositAccount(quote, asset.dex, getPerpsPositionsState(positions));
    applyPerpsWorstPrice(quote, asset, draft.slippage);
    const finished = await finishSwapDepositQuote(
      accountId, chain, address, fromAddress, deposit, contract, quote, asset, id, preview, position, isAwaited,
    );
    // The estimate set what the deposit credits, which has the limits of any addition
    if (exactAmount) {
      const paid = deposit.priceUsd
        ? exactAmount.times(getPerpsOpenTokenPrice(deposit.tokenId, deposit.priceUsd)) : undefined;
      assertSwapIncreaseDeposit(Big(finished.paymentAmount), position, limits, price, asset.szDecimals, paid);
    }
    return finished;
  }

  const allocation = draft.amountIncludesFees
    ? await quoteOpenBudget(accountId, address, draft, asset, limits, {
      previous, fromAddress, shouldReserveSwapQuote: Boolean(id) && !isAwaited, swapSource: source, isAwaited,
    })
    : undefined;
  const gross = allocation?.depositAmount ?? depositAmount.toFixed();
  assertSwapOpenDeposit(Big(gross), limits);

  const quote: ApiPerpsQuote = {
    id,
    accountId,
    assetId: asset.id,
    wireAssetIndex: getPerpsWireAssetIndex(asset),
    kind: 'open',
    side: draft.side,
    leverage: draft.leverage,
    isCross: false,
    inputAmount: allocation?.orderMargin ?? '0',
    ...(allocation && { spendBudget: draft.amount, networkFeeLimit: allocation.networkFeeLimit,
      originNetworkFee: allocation.originNetworkFee }),
    collateral: allocation?.orderMargin ?? '0',
    size: '0',
    notional: '0',
    markPrice: price.toFixed(),
    paymentAmount: gross,
    bridgeFee: '0',
    funding: source,
    createdAt: now,
    expiresAt: allocation?.expiresAt ?? now + PERPS_QUOTE_TTL_MS,
    swapDeposit: { ...swapToken, amountIn: allocation?.originAmount ?? '0', amountOut: gross },
    openFromSwap: {
      chain: asset.chain,
      address,
      asset: asset.id,
      side: draft.side,
      leverage: draft.leverage,
      isCross: false,
      fundingSource: source,
      depositAmount: gross,
      ...(allocation && { orderMargin: allocation.orderMargin, originAmount: allocation.originAmount }),
      ...(allocation?.swapQuoteId && { swapQuoteId: allocation.swapQuoteId }),
      from: deposit.tokenId,
      fromAddress,
    },
  };

  applyPerpsWorstPrice(quote, asset, draft.slippage);
  return finishSwapDepositQuote(
    accountId, chain, address, fromAddress, deposit, contract, quote, asset, id, preview, undefined, isAwaited,
  );
}

async function finishSwapDepositQuote(
  accountId: string,
  chain: ApiChain,
  address: string,
  fromAddress: string,
  deposit: NonNullable<ApiPerpsDraftRequest['depositFrom']>,
  contract: string | undefined,
  quote: ApiPerpsQuote,
  asset: ApiPerpsMarketAsset,
  id: string,
  preview: PerpsPreviewEstimate | undefined,
  position?: ApiPerpsAccountPosition,
  isAwaited = false,
) {
  const deferSwap = Boolean(quote.increaseFromSwap && deposit.deferQuoteUntilReview);
  await estimatePerpsOrder(quote, asset, position, undefined, preview, deferSwap);
  if (deferSwap && !id) {
    // This estimate has no transfer, reservation or executable order.
    return { ...quote, swapDeposit: undefined, increaseFromSwap: undefined };
  }

  const quoted = quote.swapDeposit?.amountIn;

  if (!quoted || !readPositiveDecimal(quoted)) throw new Error('PerpsIncompleteData');

  if (id && quote.increaseFromSwap) {
    // The wallet does not hold an awaited token yet, so its least unit is priced, whose transfer costs the same
    const cost = await getSwapNetworkCost(
      accountId, chain, deposit.tokenId, contract, isAwaited ? 1n : fromDecimal(quoted, deposit.decimals),
      quote.increaseFromSwap.fundingSource, { isAmountExact: !isAwaited },
    ).catch(async (err) => {
      // Some chains price no transfer above the balance, and the wallet is then short of the payment itself
      if (!isAwaited) await assertSwapDepositCovers(accountId, chain, fromAddress, deposit, contract, quoted);
      throw err;
    });
    quote.originNetworkFee = cost.originNetworkFee;
    quote.networkFeeLimit = cost.networkFeeLimit;
  }

  if (!isAwaited) await assertSwapDepositCovers(accountId, chain, fromAddress, deposit, contract, quoted, quote);

  if (id && !position) {
    const positions = await readPerpsAccountPositions(accountId, address, 'allDexsReview', 'finishSwapDepositQuote');
    if (findPerpsPosition(accountId, asset, positions)) throw new Error('PerpsPositionExists');
    reviewPerpsDepositAccount(quote, asset.dex, getPerpsPositionsState(positions));
  }

  return quote;
}

/** The dollars an edit adds. A share is of the current collateral, as the bridge increase prices it. */
function readSwapIncrease(draft: ApiPerpsDraftRequest, position: ApiPerpsAccountPosition) {
  let target = Big(draft.amount || '0');

  if (draft.fraction !== undefined) {
    if (![5, 25, 50, 100, -5, -25, -50, -100].includes(draft.fraction)) throw new Error('PerpsInvalidAmount');

    target = Big(position.collateral).mul(Big(100).plus(draft.fraction)).div(100);
  }

  const added = target.minus(position.collateral);

  if (!added.gt(0)) throw new Error('PerpsInvalidAmount');

  return added;
}

/**
 * A swap-funded increase adds the typed dollars, so the addition must clear the collateral a bridge increase shows.
 * The bridge grosses that addition up by its forwarding fee before comparing it with `minIncreaseDepositUsdc`.
 * The order that addition buys has the same notional floor as an open.
 */
function assertSwapIncreaseDeposit(
  added: Big,
  position: ApiPerpsAccountPosition,
  limits: ApiPerpsLimits,
  price: Big,
  szDecimals: number,
  // The dollars that credit `added`, which the minimum is named in
  paid = added,
) {
  const collateral = Big(position.collateral);
  const depositMinimum = Big(limits.minIncreaseDepositUsdc).minus(PERPS_CCTP_FORWARD_FEE_USDC);
  const marginFloor = Big(limits.minPositionMarginUsdc);
  const leverage = position.raw.leverage.value;
  const orderNotional = added.mul(leverage).div(price).round(szDecimals, Big.roundDown).mul(price).round(2);
  const depositTooSmall = !added.gt(depositMinimum);
  const marginTooSmall = Big(position.raw.marginUsed).plus(added).lt(marginFloor);
  const orderTooSmall = orderNotional.lt(marginFloor);

  if (!depositTooSmall && !marginTooSmall && !orderTooSmall) return;

  let minimumAmount = collateral.plus(marginFloor).minus(position.raw.marginUsed);
  let isMinimumExclusive = false;
  const shownDeposit = collateral.plus(depositMinimum);

  if (shownDeposit.gte(minimumAmount)) {
    minimumAmount = shownDeposit;
    isMinimumExclusive = true;
  }

  if (orderTooSmall) {
    const orderMinimum = collateral.plus(minimumIncreaseCollateral(price, leverage, szDecimals, marginFloor));

    if (orderMinimum.gte(minimumAmount)) {
      minimumAmount = orderMinimum;
      isMinimumExclusive = false;
    }
  }

  throw Object.assign(new Error('PerpsAmountTooSmall'), {
    minimumAmount: minimumAmount.minus(collateral).times(paid).div(added).plus(collateral).toFixed(),
    ...(isMinimumExclusive ? { isMinimumExclusive: true } : undefined),
  });
}

/**
 * A swap-funded open posts the typed dollars in full, so it must reach the collateral a bridge open shows. The bridge grosses
 * that collateral up by its forwarding fee before comparing it with `minOpenDepositUsdc`.
 */
function assertSwapOpenDeposit(amount: Big, limits: ApiPerpsLimits) {
  const minimum = getSwapMinimumCredit(limits, Big(limits.minPositionMarginUsdc));

  if (amount.lt(minimum)) {
    throw Object.assign(new Error('PerpsAmountTooSmall'), { minimumAmount: minimum.toFixed() });
  }
}

function getSwapMinimumCredit(limits: ApiPerpsLimits, credit: Big) {
  const deposit = Big(limits.minOpenDepositUsdc).minus(PERPS_CCTP_FORWARD_FEE_USDC);
  return deposit.gt(credit) ? deposit : credit;
}

/** The wallet must hold the origin amount. The transfer itself still checks the balance when it is signed. */
async function assertSwapDepositCovers(
  accountId: string,
  chain: ApiChain,
  fromAddress: string,
  deposit: { tokenId: string; symbol: string; decimals: number },
  contract: string | undefined,
  fromAmount: string,
  quote?: ApiPerpsQuote,
) {
  const { network } = parseAccountId(accountId);
  const native = getChainConfig(chain).nativeToken;
  const fee = quote?.networkFeeLimit && quote.originNetworkFee
    ? toDecimal(BigInt(quote.networkFeeLimit.amount), native.decimals) : undefined;
  const balances = await chains[chain].getWalletAssets(network, fromAddress, () => {});

  const available = findSwapDepositBalance(balances, { tokenId: deposit.tokenId, blockchain: chain, contract });
  const requiredAmount = !contract && fee ? Big(fromAmount).plus(fee).toFixed() : fromAmount;
  const required = fromDecimal(requiredAmount, deposit.decimals);
  if (contract && fee) {
    const balance = balances[native.tokenId] ?? 0n;
    if (balance < fromDecimal(fee, native.decimals)) {
      throw Object.assign(new Error('PerpsInsufficientDeposit'), {
        requiredBalance: fee,
        availableBalance: toDecimal(balance, native.decimals),
        symbol: native.symbol,
        feeTokenId: native.tokenId,
      });
    }
  }

  if (available >= required) return;

  throw Object.assign(new Error('PerpsInsufficientDeposit'), {
    requiredBalance: requiredAmount,
    availableBalance: toDecimal(available, deposit.decimals),
    symbol: deposit.symbol,
  });
}

/** The error of an estimate. A refusal of the payment token names the token and its network for the error text. */
function buildPerpsPaymentError(message: string, payment?: PerpsPaymentToken) {
  const error = new Error(message);
  if (message !== 'PerpsRouteUnavailable' || !payment) return error;

  const { tokenId, blockchain } = payment;
  const symbol = getTokenInfo()[tokenId]?.symbol ?? payment.symbol;
  const network = getIsSupportedChain(blockchain) ? getChainTitle(blockchain) : undefined;

  return Object.assign(error, { symbol, ...(network !== symbol && { network }) });
}

function reviewPerpsDepositAccount(
  quote: ApiPerpsQuote, dex: string, state: { abstractionMode?: string; canSwitchToUnified?: boolean },
) {
  if (quote.kind === 'open' && state.canSwitchToUnified) {
    quote.switchesToUnified = true;
  } else if (dex && (state.abstractionMode === 'default' || state.abstractionMode === 'disabled')) {
    throw new Error('PerpsMarketNeedsUnifiedAccount');
  }
}

function rememberPerpsQuote(quote: ApiPerpsQuote) {
  const deposit = quote.openFromSwap ?? quote.increaseFromSwap ?? quote.open ?? quote.modify ?? quote.marginTopUp;
  if (deposit && !quote.modify?.reduceOnly && quote.funding !== 'balance' && Big(quote.paymentAmount).gt(0)) {
    void registerDepositWallet(deposit.address);
  }
  rememberReview(quotes, quote.id, quote);
}

async function registerDepositWallet(address: string) {
  if (!getBackendConfigCacheSync()?.enabledFeatures?.includes('perpsWalletRegistration')) return;
  const key = address.toLowerCase();
  if (registeredWallets.has(key)) return;
  const { signal } = registrationController ??= new AbortController();
  registeredWallets.add(key);
  try {
    // Registration is idempotent. Keep its retries and circuit breaker separate from trading requests.
    await getBackendHold();
    const response = await fetchWithRetry(PERPS_REGISTRATION_URL, {
      signal,
      method: 'POST',
      headers: { ...getBackendHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ address }),
    }, { bucketKey: PERPS_REGISTRATION_URL });
    if ((await response.json())?.ok !== true) throw new Error('Wallet registration was not acknowledged');
  } catch (error) {
    if (signal.aborted) return;
    registeredWallets.delete(key);
    logDebugError('registerDepositWallet', error);
  }
}

/** Keeps a review until it expires. Once the map is full, the oldest review goes. */
function rememberReview<T extends { expiresAt: number }>(map: Map<string, T>, id: string, review: T) {
  const now = Date.now();
  for (const [storedId, stored] of map) {
    if (stored.expiresAt < now) map.delete(storedId);
  }
  while (map.size >= MAX_REMEMBERED_REVIEWS) map.delete(map.keys().next().value!);

  map.set(id, review);
}

function applySwapDepositMargin(quote: ApiPerpsQuote, estimate: Pick<ApiPerpsEstimatePositionResult, 'swapDeposit'>) {
  if (!isPerpsSwapFunding(quote.funding) || quote.spendBudget) return;

  const swap = estimate.swapDeposit;
  if (swap && swap.source !== quote.funding) throw new Error('PerpsReviewChanged');
  // A deposit of an exact amount of the token brings the least USDC it credits, and that much is the margin
  const originAmount = quote.increaseFromSwap?.originAmount;
  const margin = swap && readPositiveDecimal(originAmount === undefined ? swap.amountOut : swap.minAmountOut);
  const paid = swap && readPositiveDecimal(swap.amountIn);

  if (!margin || !paid || !quote.swapDeposit) throw new Error('PerpsIncompleteData');

  const amountOut = margin.toFixed();
  const total = (quote.kind === 'increase' || quote.kind === 'marginTopUp') && quote.previousCollateral
    ? Big(quote.previousCollateral).plus(amountOut).toFixed()
    : amountOut;
  quote.paymentAmount = amountOut;
  quote.inputAmount = total;
  quote.collateral = quote.inputAmount;
  quote.bridgeFee = '0';
  quote.swapDeposit.amountOut = amountOut;
  if (originAmount !== undefined) {
    if (!paid.eq(originAmount) || swap.swapQuoteId) throw new Error('PerpsReviewChanged');
    quote.increaseFromSwap!.depositAmount = amountOut;
    quote.swapDeposit.amountIn = paid.toFixed();
    return;
  }
  const swapQuoteId = swap.swapQuoteId;
  if (swapQuoteId && quote.increaseFromSwap) {
    if (!margin.eq(quote.increaseFromSwap.depositAmount) || !paid.eq(paid.round(quote.swapDeposit.decimals))) {
      throw new Error('PerpsReviewChanged');
    }
    quote.increaseFromSwap.swapQuoteId = swapQuoteId;
    quote.swapDeposit.amountIn = paid.toFixed();
    return;
  }
  // The most of the token the order takes: the build's live quote may name more than this dry one
  quote.swapDeposit.amountIn = paid.mul(Big(1).plus(PERPS_SWAP_ORIGIN_TOLERANCE))
    .round(quote.swapDeposit.decimals, Big.roundDown).toFixed();
}

/** Read-only first-tier estimates for an isolated position, independent of order review and execution. */
export async function perpsGetCardLiquidations(
  accountId: string, assetId: string, side: ApiPerpsPositionSide,
): Promise<ApiPerpsLeverageEstimate[]> {
  const canSimulate = () => getWalletCardEffects(accountId).some(({ type }) => type === 'liquidationSimulator');
  if (!canSimulate() || (side !== 'long' && side !== 'short')) return [];

  const { assetsByChain } = await getPerpsTradingAssets();
  const asset = await readPerpsFallbackAsset(getTradablePerpsAsset(assetsByChain.hyperliquid, assetId));
  return canSimulate() ? getCardLiquidationScenarios(asset, side) : [];
}

/** Fetch the selected leverage only; clients debounce selection changes. A draft without an amount prices nothing. */
export async function perpsGetLeverageEstimate(
  accountId: string, draft: ApiPerpsDraftRequest,
): Promise<ApiPerpsLeverageEstimate> {
  if (!draft.leverageOnly && (!draft.amount || !Big(draft.amount).gt(0))) {
    return { leverage: draft.leverage };
  }

  if (draft.amountIncludesFees) {
    const { assetsByChain } = await getPerpsTradingAssets();
    const asset = await readPerpsFallbackAsset(getTradablePerpsAsset(assetsByChain.hyperliquid, draft.assetId));
    return {
      leverage: draft.leverage,
      liquidationPrice: estimatePerpsOpenLiquidationPrice(asset, draft.side, draft.leverage),
    };
  }
  const preview = createPerpsPreviewEstimate(accountId, 'leverage');
  if (draft.depositFrom) {
    const quote = await quoteTokenPayment(
      accountId, draft, false, () => quoteSwapDeposit(accountId, draft, '', preview),
    );

    return { leverage: draft.leverage, liquidationPrice: quote.estimatedLiquidationPrice };
  }

  if (!draft.amountIncludesFees && !draft.editing && draft.fraction === undefined && !draft.reset && !draft.close) {
    const { address } = await getPerpsWallet(accountId, true);
    const { asset } = await getPerpsQuoteMarket(draft.assetId);

    const fromBalance = draft.funding === 'balance';
    const margin = Big(draft.amount).round(6, Big.roundUp);
    const { price, error } = await waitForHyperliquidBookPrice(asset.name, {
      isBuying: draft.side === 'long',
      notional: margin.mul(draft.leverage).toFixed(),
      szDecimals: asset.szDecimals,
    }, PERPS_BOOK_WAIT_MS);
    if (!price) throw new Error(error);

    const estimate = await preview.estimate({
      chain: asset.chain, address, asset: asset.id, side: draft.side,
      price,
      depositAmount: margin.plus(fromBalance ? 0 : PERPS_CCTP_FORWARD_FEE_USDC).toFixed(),
      leverage: draft.leverage,
      ...(fromBalance ? { fundingSource: 'balance' as const } : undefined),
    });

    if ('error' in estimate) throw new Error(estimate.error);

    return { leverage: draft.leverage, liquidationPrice: positiveLiquidationPrice(estimate.liquidationPrice) };
  }
  const quote = await perpsPreviewOrder(accountId, draft);

  return { leverage: quote.leverage,
    liquidationPrice: quote.kind === 'unchanged' ? quote.liquidationPrice : quote.estimatedLiquidationPrice };
}

function positiveLiquidationPrice(price?: string): string | undefined {
  return price !== undefined && Big(price).gt(0) ? price : undefined;
}

export function perpsGetReceiptDetails(input: Parameters<typeof getPerpsReceiptDetails>[0]) {
  return getPerpsReceiptDetails(input);
}

/** The catalogue market with its live data and what the SDK derives from it */
function enrichAsset(catalogueAsset: ApiPerpsMarketAsset): ApiPerpsMarketAsset {
  const asset = withHyperliquidMarketData(catalogueAsset);
  return {
    ...asset,
    tradingAvailability: getPerpsMarketTradingAvailability(asset),
    context: { ...asset.context, ...getPerpsLiveContext(asset) },
  };
}

/**
 * Streams the live data of every market while the markets are on screen. Each change arrives as `updatePerpsPrices`,
 * and market snapshots read meanwhile already have it.
 */
export function perpsWatchPrices(isWatching: boolean) {
  watchPerpsAccount(isWatching);
  return watchHyperliquidMarketData(isWatching);
}

export async function perpsGetMarketSnapshot(
  langCode?: LangCode, options?: { force?: boolean },
): Promise<ApiPerpsMarketSnapshot> {
  const response = await perpsGetAssets(langCode, options);
  const markets = response.assetsByChain.hyperliquid ?? [];
  await refreshHyperliquidMarketData(markets);
  const { assets, sections } = buildPerpsMarketCatalogue({
    ...response, assetsByChain: { hyperliquid: markets.map(enrichAsset) },
  });

  return {
    assets,
    limits: response.limitsByChain.hyperliquid,
    marketSections: sections,
    assetsFetchedAt: getPerpsAssetsFetchedAt(response, langCode),
    onboarding: response.onboarding,
  };
}

/** The account snapshot with the market catalogue it was resolved against; the two are read in parallel. */
export async function perpsGetSnapshot(
  accountId: string, langCode?: LangCode, options?: { forceAssets?: boolean; positionSource?: 'public' | 'fresh' },
): Promise<ApiPerpsSnapshot> {
  let market: ApiPerpsMarketSnapshot | undefined;
  const account = await getPerpsAccountSnapshot(accountId, async () => {
    market = await perpsGetMarketSnapshot(langCode, options?.forceAssets ? { force: true } : undefined);
    return getPerpsPositionAssets();
  }, options?.positionSource ?? 'portfolio', 'perpsGetSnapshot');
  return { ...market!, ...account };
}

/** The catalogue supplies market identifiers and limits. Read the order's prices directly from Hyperliquid. */
async function getPerpsOrderSnapshot(
  accountId: string, caller: string, order: 'review' | 'allDexsReview' | ApiPerpsQuote,
) {
  const catalogue = getPerpsTradingAssets(MINUTE);
  let positionSource;
  if (typeof order === 'object') {
    const asset = (await catalogue).assetsByChain.hyperliquid?.find(({ id }) => id === order.assetId);
    if (!asset) throw new Error('PerpsQuoteExpired');
    positionSource = { submitDex: asset.dex, switchesToUnified: order.switchesToUnified };
  } else {
    positionSource = order;
  }
  const [response, account] = await Promise.all([
    catalogue,
    getPerpsAccountSnapshot(accountId, async () => {
      const assets = (await catalogue).assetsByChain.hyperliquid ?? [];
      return assets.map(withHyperliquidMarketData);
    }, positionSource, caller),
  ]);
  return {
    ...account, assets: response.assetsByChain.hyperliquid ?? [], limits: response.limitsByChain.hyperliquid,
    assetsFetchedAt: getPerpsAssetsFetchedAt(response),
  };
}

export async function perpsGetCandles(assetId: string, period: ApiPriceHistoryPeriod): Promise<number[][]> {
  return perpsGetAssetChart({ chain: 'hyperliquid', asset: assetId, period });
}

/** Use the cursor that loaded the selected activity. Only the account's own fill supplies the market and time. */
export async function perpsGetTradeReplay(accountId: string, activityId: string, cursor?: string) {
  const canReplay = () => getWalletCardEffects(accountId).some(({ type }) => type === 'tradeReplay');
  if (!activityId || !canReplay()) return undefined;
  const history = await perpsGetActivityHistory(accountId, { cursor: cursor || undefined, limit: 100 });
  const fill = history.fills.find((entry) => entry.activityId === activityId);
  if (!fill || !canReplay()) return undefined;
  const replay = await getHyperliquidTradeReplay(fill);
  return canReplay() ? replay : undefined;
}

/** `source: 'public'` reads Hyperliquid's own API, for a fill that must be current: our stored history may lag it */
export async function perpsGetActivityHistory(
  accountId: string, page: ApiPerpsActivityPageRequest & { marginTopUpAsset?: string } = {}, source?: 'public',
): Promise<ApiPerpsActivityHistory> {
  const { address } = await getPerpsWallet(accountId);
  // Explicit transport reads use the venue, including the read immediately after an execution.
  if (isPerpsHistoryTransportEnabled()) {
    const history = await getBackendTransportSdk('mainnet').getPerpsHistory({
      accountId, page: page.marginTopUpLimit ? { ...page, includeMarginRemovals: true } : page,
    });
    return normalizePerpsActivityPage(history, address, page.marginTopUpAsset);
  }
  const response = await perpsGetActivities({ ...page, addressByChain: { hyperliquid: address } }, source);

  const snapshot = response.activitiesByChain.hyperliquid;

  if (!snapshot) throw new Error('PerpsIncompleteData');

  return normalizePerpsActivityPage(snapshot, address, page.marginTopUpAsset);
}

export async function perpsGetWorstTrade(accountId: string): Promise<ApiPerpsWorstTrade | undefined> {
  const canRead = () => getWalletCardEffects(accountId).some(({ type }) => type === 'worstTrade');
  if (!canRead()) return undefined;
  const { address } = await getPerpsWallet(accountId);
  if (!canRead()) return undefined;
  const endTime = Date.now();
  const startTime = endTime - 7 * 24 * 60 * MINUTE;
  // The transport and native display pages both round realized amounts and lose execution order.
  const snapshot = await getPerpsActivityWindow(address, startTime, endTime, MAX_CARD_TRADES);
  if (!canRead()) return undefined;
  return findWorstClosedTrade(normalizeWorstTradePage(snapshot, address).fills, startTime, endTime);
}

/** The English descriptions of the markets whose details were read in another language, by asset; empty for none */
const englishDescriptions = new Map<string, string>();

export async function perpsGetAssetDetail(
  accountId: string, assetId: string, page: ApiPerpsActivityPageRequest = {}, langCode?: LangCode,
) {
  const { address } = await getPerpsWallet(accountId);
  const market = { asset: assetId, langCode, includePosition: false };
  const historyPage = page.marginTopUpLimit ? { ...page, includeMarginRemovals: true } : page;
  // Classic doesn't offer the original
  const needsOriginal = IS_AIR_APP && langCode && langCode !== 'en' && !page.cursor;
  const [detail, englishDescription] = await Promise.all([
    isPerpsHistoryTransportEnabled()
      ? getBackendTransportSdk('mainnet').getPerpsAsset({ accountId, page: historyPage, ...market })
      : perpsGetAsset({ ...historyPage, chain: 'hyperliquid', address, ...market }),
    needsOriginal ? readEnglishDescription(address, assetId) : undefined,
  ]);
  if (detail.asset?.id !== assetId) throw new Error('PerpsIncompleteData');
  // Keep the selected market's book warm between detail refreshes so Review can price the order immediately
  if (!page.cursor) readHyperliquidBookPrice(detail.asset.name);
  await refreshHyperliquidMarketData(detail.asset);

  const asset = enrichAsset(detail.asset);
  if (asset.description && englishDescription && englishDescription !== asset.description) {
    asset.originalDescription = englishDescription;
  }

  return { asset, history: normalizePerpsActivityPage(detail, address, assetId) };
}

/** The backend gives one language at a time. The description is an extra, so a failed read leaves it out. */
async function readEnglishDescription(address: string, assetId: string) {
  const known = englishDescriptions.get(assetId);
  if (known !== undefined) return known;

  try {
    const { asset } = await perpsGetAsset({
      chain: 'hyperliquid', address, asset: assetId, limit: 1,
    });
    if (asset?.id !== assetId) return undefined;

    const description = asset.description ?? '';
    englishDescriptions.set(assetId, description);
    return description;
  } catch (err) {
    logDebugError('readEnglishDescription', err);
    return undefined;
  }
}

function estimateRequest(quote: ApiPerpsQuote, deferSwap: boolean): Omit<ApiPerpsEstimatePositionRequest, 'price'> {
  if (quote.increaseFromSwap) {
    const {
      chain, address, asset, from, depositAmount, fromAddress, fundingSource, originAmount,
    } = quote.increaseFromSwap;
    // The deposit is of exactly this much of the token, and the order of the least USDC it credits
    if (originAmount !== undefined) {
      return { chain, address, asset, leverage: quote.leverage, fundingSource, from, fromAddress, originAmount };
    }
    // The order depends on the target USDC credit. Only Review needs to price the transfer.
    if (deferSwap && !quote.id) {
      return { chain, address, asset, leverage: quote.leverage, fundingSource: 'balance', depositAmount };
    }

    return {
      chain, address, asset, leverage: quote.leverage,
      ...(deferSwap && { reserveSwapQuote: true }),
      fundingSource, from, depositAmount, fromAddress,
    };
  }

  if (quote.openFromSwap) {
    // The budget already priced the swap. Estimate the order against the minimum USDC it credits.
    const {
      chain, address, asset, side, leverage, from, depositAmount, fromAddress, orderMargin, fundingSource,
    } = quote.openFromSwap;
    if (orderMargin) {
      return { chain, address, asset, side, leverage, depositAmount, orderMargin, fundingSource: 'balance' };
    }
    return {
      chain, address, asset, side, leverage,
      fundingSource, from, depositAmount, fromAddress,
    };
  }

  if (quote.openFromBalance) {
    const { chain, address, asset, side, amount, leverage } = quote.openFromBalance;
    return { chain, address, asset, side, depositAmount: amount, leverage, fundingSource: 'balance',
      orderMargin: quote.openFromBalance.orderMargin };
  }

  if (quote.open) {
    const { chain, address, asset, side, depositAmount, leverage } = quote.open;
    return { chain, address, asset, side, depositAmount, leverage, orderMargin: quote.open.orderMargin };
  }

  if (quote.modify) {
    const { chain, address, asset, depositAmount, leverage, reduceOnly, fundingSource } = quote.modify;
    if (quote.kind === 'leverage') {
      const marginAmount = fundingSource === 'balance' ? quote.paymentAmount : undefined;
      return { chain, address, asset, leverage, fundingSource, marginAmount };
    }
    return {
      chain, address, asset, depositAmount, reduceOnly, fundingSource, ...(reduceOnly && { size: quote.orderSize }),
    };
  }

  const { chain, address, asset } = quote.close!;

  return { chain, address, asset, close: true, withdrawToWallet: quote.withdrawToWallet };
}

async function readFundingBalances(accountId: string, address: string, allowCache = true): Promise<FundingBalances> {
  const key = `${accountId}/${address.toLowerCase()}`;
  const cached = fundingBalances.get(key);

  if (allowCache) {
    if (cached?.pending) return cached.pending;
    if (cached?.value && cached.expiresAt > Date.now()) return cached.value;
  }

  const entry: { value?: FundingBalances; pending?: Promise<FundingBalances>; expiresAt: number } = {
    expiresAt: Date.now() + 30_000,
  };
  const pending = getWalletAssetsViaDataSource('mainnet', 'arbitrum', address, () => {}).then((balances) => {
    const nativeToken = getChainConfig('arbitrum').nativeToken;
    const value = {
      availableUsdc: toDecimal(balances[ARBITRUM_USDC_MAINNET.tokenId] ?? 0n, ARBITRUM_USDC_MAINNET.decimals),
      availableEth: toDecimal(balances[nativeToken.tokenId] ?? 0n, nativeToken.decimals),
    };

    entry.value = value;
    entry.pending = undefined;

    return value;
  }, (error: unknown) => {
    if (fundingBalances.get(key) === entry) fundingBalances.delete(key);

    throw error;
  });
  entry.pending = pending;
  fundingBalances.set(key, entry);

  while (fundingBalances.size > 64) fundingBalances.delete(fundingBalances.keys().next().value!);

  return pending;
}

type PerpsNativeFee = { eth: string; usd?: string };

type PerpsDepositGas = {
  requiredGasUsdc?: string;
  nativeFee?: PerpsNativeFee;
};

async function readPerpsDepositGasUsdc(
  accountId: string,
  address: string,
  paymentUsdc: string,
): Promise<string> {
  if (!Big(paymentUsdc).gt(0)) {
    return '0';
  }

  return estimatePerpsDepositFundingGasUsdc(accountId, address, paymentUsdc);
}

/** ETH and USD estimates of a deposit's network fee, or nothing while fee data is unavailable. */
async function estimatePerpsNetworkFee(accountId: string, address: string): Promise<PerpsNativeFee | undefined> {
  try {
    const { network } = parseAccountId(accountId);
    const { nativeToken } = getChainConfig(PERPS_CCTP_DEPOSIT_CHAIN);

    const eth = toDecimal(
      await chains[PERPS_CCTP_DEPOSIT_CHAIN].estimatePerpsDepositNetworkFee(network, address),
      nativeToken.decimals,
    );
    const priceUsd = getTokenById(nativeToken.tokenId)?.priceUsd;
    return { eth, usd: priceUsd ? Big(eth).mul(priceUsd).round(6, Big.roundUp).toFixed() : undefined };
  } catch (err) {
    logDebugError('estimatePerpsNetworkFee', err);

    return undefined;
  }
}

/** Starts the network-fee estimate of a wallet open or increase, which always deposits, alongside its estimate. */
function startPerpsNetworkFee(quote: ApiPerpsQuote, address: string) {
  const isBridgeDepositOperation = quote.funding !== 'balance'
    && !isPerpsSwapFunding(quote.funding)
    && (quote.kind === 'open' || quote.kind === 'increase');

  return isBridgeDepositOperation
    ? estimatePerpsNetworkFee(quote.accountId, address)
    : undefined;
}

/**
 * ETH gas when the wallet covers the estimated userOp. Otherwise the paymaster cost in USDC.
 * `started` is an estimate already in flight; a settled `undefined` means that estimate failed.
 */
async function resolvePerpsDepositGas(
  accountId: string,
  address: string,
  availableEth: string,
  availableUsdc: string,
  paymentUsdc: string,
  started?: Promise<PerpsNativeFee | undefined>,
): Promise<PerpsDepositGas> {
  if (!Big(paymentUsdc).gt(0)) return {};

  const nativeFee = await (started ?? estimatePerpsNetworkFee(accountId, address));

  if (nativeFee && Big(availableEth).gte(nativeFee.eth)) {
    return { nativeFee };
  }

  // The paymaster collects its fee in USDC, so it refuses to quote a wallet that holds none
  if (!Big(availableUsdc).gt(0)) {
    return { requiredGasUsdc: PERPS_GASLESS_GAS_FALLBACK_USDC };
  }

  return { requiredGasUsdc: await readPerpsDepositGasUsdc(accountId, address, paymentUsdc) };
}

function applyPerpsDepositGas(quote: ApiPerpsQuote, gas: PerpsDepositGas) {
  if (gas.requiredGasUsdc !== undefined) {
    quote.estimatedNetworkFeeUsdc = gas.requiredGasUsdc;
    return;
  }
  if (!gas.nativeFee) return;

  quote.estimatedNetworkFeeEth = gas.nativeFee.eth;
  if (gas.nativeFee.usd !== undefined) quote.estimatedNetworkFeeUsd = gas.nativeFee.usd;
}

/** Keep the reviewed allocation while the current fee fits. Round a fresh 1% reserve up to a whole base unit. */
function reserveOpenFee(amount: string, decimals: number, previousLimit?: string) {
  const fee = fromDecimal(amount, decimals);
  const previous = previousLimit === undefined ? 0n : BigInt(previousLimit);
  return toDecimal(fee > 0n && fee <= previous ? previous : (fee * 101n + 99n) / 100n, decimals);
}

function getOpenGasReserve(gas: PerpsDepositGas, previousLimit?: ApiPerpsQuote['networkFeeLimit']): PerpsDepositGas {
  if (gas.requiredGasUsdc !== undefined) {
    const previous = previousLimit?.isUsdc ? previousLimit.amount : undefined;
    return { requiredGasUsdc: reserveOpenFee(gas.requiredGasUsdc, 6, previous) };
  }
  if (!gas.nativeFee) return {};
  const eth = Big(reserveOpenFee(gas.nativeFee.eth, 18, previousLimit?.isUsdc ? undefined : previousLimit?.amount));
  const usd = gas.nativeFee.usd && (eth.gt(0)
    ? eth.times(gas.nativeFee.usd).div(gas.nativeFee.eth).round(6, Big.roundUp).toFixed() : '0');
  return { nativeFee: { eth: eth.toFixed(), usd } };
}

async function getSwapNetworkCost(
  accountId: string, chain: ApiChain, tokenId: string, contract: string | undefined, transferAmount: bigint,
  source: ApiPerpsSwapDepositSource,
  { previousLimit, isAmountExact }: { previousLimit?: string; isAmountExact?: boolean } = {},
) {
  const { feeCheckAddress, nativeToken, nativeRelayFeeCheckMemo } = getChainConfig(chain);
  const { checkTransactionDraft } = await import('./transfer');
  // The build supplies the actual order id. Price a comment of the same size before reserving the swap.
  const memo = source === 'relay' && !contract && nativeRelayFeeCheckMemo;
  const checkFee = (amount: bigint) => checkTransactionDraft(chain, {
    accountId, toAddress: feeCheckAddress, tokenAddress: contract, amount, isAmountExact,
    payload: memo ? { type: 'comment', text: memo } : undefined,
  });
  const transfer = await checkFee(transferAmount);
  let fee = transfer.explainedFee?.fullFee?.nativeSum;
  // A full-balance transfer with a comment or of an exact amount can leave no room for the 2FA refill. Keep the memo on
  // the fee probe.
  if ((memo || isAmountExact) && transferAmount > 1n && fee === undefined
    && transfer.error === ApiTransactionError.InsufficientBalance) {
    fee = (await checkFee(1n)).explainedFee?.fullFee?.nativeSum;
  }
  if (fee === undefined) throw new Error('PerpsIncompleteData');
  const rollupFee = await chains[chain].estimatePerpsOriginRollupFee?.(accountId, feeCheckAddress, contract, 1n) ?? 0n;
  const measured = lastOriginFee?.accountId === accountId && lastOriginFee.tokenId === tokenId
    && lastOriginFee.expiresAt > Date.now() ? lastOriginFee.fee : 0n;
  const amount = toDecimal(measured > fee + rollupFee ? measured : fee + rollupFee, nativeToken.decimals);
  const reserved = reserveOpenFee(amount, nativeToken.decimals, previousLimit);
  return {
    reserved,
    networkFeeLimit: { amount: fromDecimal(reserved, nativeToken.decimals).toString(), isUsdc: false },
    originNetworkFee: { amount, symbol: nativeToken.symbol },
  };
}

async function getDepositNetworkCost(
  accountId: string, address: string, budget: Big, draft: ApiPerpsDraftRequest,
  { balances, previous, swapSource, isAwaited }: {
    balances?: FundingBalances;
    previous?: ApiPerpsQuote;
    swapSource?: ApiPerpsSwapDepositSource;
    isAwaited?: boolean;
  },
) {
  const deposit = draft.depositFrom;
  const previousLimit = previous?.networkFeeLimit;
  let gas: PerpsDepositGas | undefined;
  let reserve: PerpsDepositGas | undefined;
  let originNetworkFee: ApiPerpsQuote['originNetworkFee'];
  let networkFeeLimit: ApiPerpsQuote['networkFeeLimit'];
  let feeFromBudget = Big(0);
  let sourcePrice = Big(1);
  let decimals = 6;
  if (deposit) {
    if (!swapSource || !getIsSupportedChain(deposit.blockchain) || !(deposit.priceUsd && deposit.priceUsd > 0)) {
      throw new Error('PerpsIncompleteData');
    }
    sourcePrice = Big(getPerpsOpenTokenPrice(deposit.tokenId, deposit.priceUsd));
    decimals = deposit.decimals;
    const contract = resolveSwapOriginContract(deposit);
    const cost = await getSwapNetworkCost(
      accountId, deposit.blockchain, deposit.tokenId, contract,
      // A token the wallet does not hold yet is priced as the transfer of its least unit, which costs the same
      isAwaited ? 1n : fromDecimal(budget.div(sourcePrice).round(decimals, Big.roundDown).toFixed(), decimals),
      swapSource, { previousLimit: previousLimit?.amount },
    );
    ({ networkFeeLimit, originNetworkFee } = cost);
    if (!contract) feeFromBudget = Big(cost.reserved).times(sourcePrice);
  } else if (draft.funding !== 'balance') {
    const funds = balances ?? await readFundingBalances(accountId, address);
    gas = await resolvePerpsDepositGas(accountId, address, funds.availableEth, funds.availableUsdc, budget.toFixed());
    reserve = getOpenGasReserve(gas, previousLimit);
    if (reserve.nativeFee) {
      networkFeeLimit = { amount: fromDecimal(reserve.nativeFee.eth, 18).toString(), isUsdc: false };
    } else if (reserve.requiredGasUsdc !== undefined) {
      feeFromBudget = Big(reserve.requiredGasUsdc);
      networkFeeLimit = { amount: fromDecimal(reserve.requiredGasUsdc, 6).toString(), isUsdc: true };
    } else {
      throw new Error('PerpsIncompleteData');
    }
  }
  return { gas, reserve, networkFeeLimit, originNetworkFee, feeFromBudget, sourcePrice, decimals };
}

const OPEN_CHECK_TTL_MS = 30_000;
/** How long a form waits for what a swap guarantees before it goes on with the expected output. Review always waits */
const OPEN_CHECK_WAIT_MS = 3_000;
// How far the least deposit of a route may be from its share of the quoted one, as a part of it
const LEAST_DEPOSIT_DRIFT = 0.005;
// The most of a deposit's cost that counts as fixed, in USDC. A gas spike on Ethereum makes it several dollars
const MAX_DEPOSIT_FIXED_COST = 10;
const LEAST_DEPOSIT_RETRIES = 2;

// One opening form shares its fee reserve and dry conversion across keystrokes. Review never reads this cache.
let openMinimum: {
  key: string; expiresAt: number; pending: ReturnType<typeof readOpenMinimum>;
} | undefined;

type LeastDeliveryCheck = {
  key: string; expiresAt: number; budget: Big; settled: Promise<void>; isUnanswered?: boolean; refusal?: Error;
};

// An amount whose least delivery makes an order vouches for every larger one of the same form. Review never reads it.
let routeCheck: LeastDeliveryCheck | undefined;

function openBookKey(quote: ApiPerpsQuote) {
  return JSON.stringify([
    quote.accountId, quote.assetId, quote.side, quote.leverage, quote.spendBudget, quote.slippage,
    quote.swapDeposit?.tokenId ?? quote.funding,
  ]);
}

// Only minimumCredit uses the budget price. Review prices the full order once its margin is known.
async function getMinimumOpenPrice(
  accountId: string, draft: ApiPerpsDraftRequest, asset: ApiPerpsListedAsset, limits: ApiPerpsLimits,
) {
  const cachedMinimum = openMinimum;
  const { price, error } = await waitForHyperliquidBookPrice(asset.name, {
    isBuying: draft.side === 'long',
    notional: Big(limits.minPositionMarginUsdc).mul(draft.leverage).toFixed(),
    szDecimals: asset.szDecimals,
    minimumNotional: limits.minPositionMarginUsdc,
  }, PERPS_BOOK_WAIT_MS, (fillPrice) => onUpdate?.({
    type: 'updatePerpsPreviewPrice', accountId, assetId: asset.id, price: fillPrice,
  }));
  if (!price) {
    // Review can fail before sizing the order. The next preview must check the book again.
    if (openMinimum === cachedMinimum) openMinimum = undefined;
    throw new Error(error);
  }
  return price;
}

async function readOpenMinimum(
  accountId: string, address: string, draft: ApiPerpsDraftRequest, asset: ApiPerpsListedAsset, limits: ApiPerpsLimits,
  source?: ApiPerpsSwapDepositSource, fromAddress?: string,
) {
  const { leverage, depositFrom } = draft;
  const request = {
    chain: asset.chain, address, asset: asset.id, leverage, slippage: normalizePerpsSlippage(draft.slippage),
  };
  const [budget, cost] = await Promise.all([
    getMinimumOpenPrice(accountId, draft, asset, limits).then((price) => perpsQuoteOpenBudget({
      ...request, fundingSource: 'balance', amount: limits.minPositionMarginUsdc, price,
    })),
    getDepositNetworkCost(accountId, address, Big(limits.minOpenDepositUsdc), draft, { swapSource: source }),
  ]);
  if ('error' in budget) throw new Error(budget.error);
  const credit = readPositiveDecimal(budget.minimumCredit);
  if (!credit) throw new Error('PerpsIncompleteData');

  let minimum = credit;
  if (depositFrom) {
    const reverse = await perpsQuoteOpenBudget({
      ...request, fundingSource: source, from: depositFrom.tokenId, fromAddress,
      amount: getSwapMinimumCredit(limits, credit).toFixed(), amountUnit: 'usdc',
      price: await getMinimumOpenPrice(accountId, draft, asset, limits),
    });
    const origin = 'error' in reverse ? undefined : readPositiveDecimal(reverse.originAmount);
    // Older backends and some routes only support exact input. Check the typed amount on those routes.
    if (!origin) return { cost, minimum: undefined };
    const result = { cost, minimum: origin.times(cost.sourcePrice).plus(cost.feeFromBudget) };
    // The reverse quote prices the expected output, while an order takes only what the swap guarantees
    const check = quoteOpenBudget(accountId, address, { ...draft, amount: result.minimum.toFixed() }, asset, limits, {
      fromAddress, swapSource: source, previewCost: cost,
    }).catch((err: unknown) => {
      const guaranteed = readRefusedMinimum(err);
      if (guaranteed) result.minimum = guaranteed;
      else logDebugError('readOpenMinimum', err);
    });
    await withTimeout(check, OPEN_CHECK_WAIT_MS, undefined);
    return result;
  } else if (draft.funding !== 'balance') {
    minimum = minimum.plus(PERPS_CCTP_FORWARD_FEE_USDC);
    if (minimum.lt(limits.minOpenDepositUsdc)) minimum = Big(limits.minOpenDepositUsdc);
  }
  return { cost, minimum: minimum.plus(cost.feeFromBudget) };
}

function readRefusedMinimum(err: unknown) {
  return err instanceof Error && err.message === 'PerpsAmountTooSmall'
    ? readPositiveDecimal((err as { minimumAmount?: string }).minimumAmount) : undefined;
}

/** Whether the order is too small, as against a payment that got no quote */
function isSizeRefusal(err: unknown): err is Error {
  return err instanceof Error
    && ['PerpsAmountTooSmall', 'PerpsOrderTooSmall', 'PerpsOrderSizeRounding', SWAP_AMOUNT_TOO_SMALL]
      .includes(err.message);
}

/** Refuses an amount whose least delivery makes no order. Unanswered in time, it leaves the form to the quoted one. */
async function checkLeastDelivery(key: string, budget: Big, quoteLeast: () => Promise<unknown>) {
  const known = routeCheck;
  if (known?.key === key && known.expiresAt > Date.now() && (known.isUnanswered || budget.gte(known.budget))) {
    await known.settled;
    if (!known.refusal) return;
    if (budget.lte(known.budget)) throw known.refusal;
  }

  const answer = quoteLeast().then(() => true, (err: unknown) => {
    if (!isSizeRefusal(err)) throw err;
    check.refusal = err;
    return true;
  });
  const check: LeastDeliveryCheck = {
    key, budget, expiresAt: Date.now() + OPEN_CHECK_TTL_MS,
    settled: withTimeout(answer, OPEN_CHECK_WAIT_MS, false).then((isAnswered) => {
      check.isUnanswered = !isAnswered;
    }),
  };
  routeCheck = check;
  await check.settled;
  if (check.refusal) throw check.refusal;
}

async function getOpenMinimum(accountId: string, draft: ApiPerpsDraftRequest) {
  const { assetId, depositFrom, funding, leverage, slippage } = draft;
  const [{ address }, catalogue] = await Promise.all([getPerpsWallet(accountId, true), getPerpsTradingAssets()]);
  const asset = await readPerpsFallbackAsset(getTradablePerpsAsset(catalogue.assetsByChain.hyperliquid, assetId));
  const limits = catalogue.limitsByChain.hyperliquid;
  let source: ApiPerpsSwapDepositSource | undefined;
  let fromAddress: string | undefined;
  if (depositFrom) {
    if (!getIsSupportedChain(depositFrom.blockchain)) throw new Error('PerpsRequiresMultichainWallet');
    [source, fromAddress] = await Promise.all([
      resolvePerpsSwapSource(depositFrom.tokenId), fetchStoredAddress(accountId, depositFrom.blockchain),
    ]);
  }
  // Native encoders can reorder object fields between calls, even for the same token.
  const key = JSON.stringify([
    accountId, address, assetId, draft.side, leverage, normalizePerpsSlippage(slippage), funding, source, fromAddress,
    depositFrom?.tokenId, depositFrom?.blockchain, depositFrom?.contract, depositFrom?.decimals, depositFrom?.priceUsd,
    limits.minPositionMarginUsdc, limits.minOpenDepositUsdc,
  ]);
  if (!openMinimum || openMinimum.key !== key || openMinimum.expiresAt <= Date.now()) {
    const pending = readOpenMinimum(accountId, address, draft, asset, limits, source, fromAddress);
    openMinimum = { key, expiresAt: Date.now() + OPEN_CHECK_TTL_MS, pending };
    void pending.catch(() => {
      if (openMinimum?.pending === pending) openMinimum = undefined;
    });
  }
  return { address, asset, limits, source, fromAddress, ...await openMinimum.pending };
}

/**
 * An order paid by a token, quoted the way the token pays: through a route, or by `quoteDeposit`, its own swap deposit.
 * A refused deposit is quoted once more, through a route, when the backend has moved the token there. The refusal of
 * the route itself is final.
 */
async function quoteTokenPayment(
  accountId: string, draft: ApiPerpsDraftRequest, isReview: boolean, quoteDeposit: () => Promise<ApiPerpsQuote>,
) {
  const deposit = draft.depositFrom!;
  // An increase paid by a swap deposit needs no price, so a form that still lists the token as one sends none
  const priceUsd = deposit.priceUsd || getTokenById(deposit.tokenId)?.priceUsd;
  const routed = { ...draft, depositFrom: { ...deposit, priceUsd } };
  if (await isPerpsRouteDeposit(accountId, deposit)) return quoteRoutedOrder(accountId, routed, isReview);

  try {
    return await quoteDeposit();
  } catch (err) {
    if (!(err instanceof Error) || err.message !== 'PerpsRouteUnavailable' || !canRoutePayFor(draft)
      || !await hasPerpsDepositMovedToRoute(accountId, deposit)) throw err;

    return quoteRoutedOrder(accountId, routed, isReview);
  }
}

/** A route pays for an open from a budget or for an increase, and for no other change of a position */
function canRoutePayFor(draft: ApiPerpsDraftRequest) {
  return !draft.close && !draft.leverageOnly && !draft.marginTopUp && !draft.marginTarget
    && Boolean(draft.editing || draft.amountIncludesFees);
}

/**
 * An open or an increase paid by a token no swap deposit takes. What the order spends buys the token at its price: the
 * budget of an open, or the dollars an increase adds to the collateral. The token is quoted as a swap to the native
 * coin of its chain, and the order is quoted for what the swap leaves of that coin past the gas reserve, so the
 * position gets less than the typed dollars by the cost of the swap. Nothing is reserved, as the order is built only
 * once the swap delivered. The order is also quoted at the least the swap may deliver, which a review shows as the
 * least the order is sent for. The form and the review both refuse an amount whose least delivery makes no order.
 */
async function quoteRoutedOrder(accountId: string, draft: ApiPerpsDraftRequest, isReview: boolean) {
  const deposit = draft.depositFrom!;
  if (!canRoutePayFor(draft)) throw new Error('PerpsUnavailable');
  if (!getIsSupportedChain(deposit.blockchain)) throw new Error('PerpsRequiresMultichainWallet');
  if (!isValidTokenDecimals(deposit.decimals) || !(deposit.priceUsd && deposit.priceUsd > 0)) {
    throw new Error('PerpsIncompleteData');
  }

  // An increase spends the dollars it adds to the collateral of the position, at the price an edit shows the token by
  let collateral = Big(0);
  let szDecimals = 0;
  let budget = readPositiveDecimal(draft.amount);
  let tokenPrice = getPerpsOpenTokenPrice(deposit.tokenId, deposit.priceUsd);
  if (draft.editing) {
    const [{ address }, { asset }] = await Promise.all([
      getPerpsWallet(accountId, true), getPerpsQuoteMarket(draft.assetId, isReview),
    ]);
    const positions = await readPerpsAccountPositions(
      accountId, address, isReview ? 'review' : 'preview', 'quoteRoutedOrder',
    );
    const position = findPerpsPosition(accountId, asset, positions);
    if (!position) throw new Error('PerpsPositionChanged');
    collateral = Big(position.collateral);
    szDecimals = asset.szDecimals;
    budget = readSwapIncrease(draft, position);
    tokenPrice = deposit.priceUsd;
  }
  if (!budget) throw new Error('PerpsInvalidAmount');

  const chain = deposit.blockchain;
  const coin = await findPerpsNativeDepositAsset(chain);
  const coinPrice = coin && (coin.openPriceUsd ?? coin.priceUsd);
  if (!coin || !(coinPrice! > 0)) throw buildPerpsPaymentError('PerpsRouteUnavailable', deposit);

  const amountIn = budget.div(tokenPrice).round(deposit.decimals, Big.roundDown);
  if (!amountIn.gt(0)) throw new Error('PerpsAmountTooSmall');

  // The wallet's own coin pays the gas of the deposit before the swap keeps a reserve for it out of what it delivers
  const native = getChainConfig(chain).nativeToken;
  const balances = await chains[chain].getWalletAssets(
    parseAccountId(accountId).network, await fetchStoredAddress(accountId, chain), () => {},
  );
  const route = await futuresRouteOrderEstimate(accountId, {
    from: deposit.tokenId,
    fromAmount: amountIn.toFixed(),
    slippage: DEFAULT_SLIPPAGE_VALUE,
    nativeBalances: { [chain]: toDecimal(balances[native.tokenId] ?? 0n, native.decimals) },
  });
  if ('error' in route) {
    throw buildPerpsPaymentError(
      route.error === SWAP_AMOUNT_TOO_SMALL ? 'PerpsAmountTooSmall' : 'PerpsRouteUnavailable', deposit,
    );
  }

  // The order for `spend` of the coin, out of a delivery of `delivered`
  const quoteAt = async (spend: string, delivered: string, id: string, preview?: PerpsPreviewEstimate) => {
    const amount = Big(spend).times(coinPrice!).round(2, Big.roundDown);
    if (!amount.gt(0)) throw new Error('PerpsAmountTooSmall');

    try {
      return await quoteSwapDeposit(accountId, {
        ...draft,
        amount: amount.toFixed(),
        depositFrom: {
          tokenId: coin.tokenId,
          symbol: coin.symbol,
          decimals: coin.decimals,
          blockchain: coin.blockchain,
          priceUsd: coin.priceUsd,
          exactAmount: spend,
        },
      }, id, preview, undefined, true);
    } catch (err) {
      // The user pays with the token, not with the coin it swaps to
      if (err instanceof Error && err.message === 'PerpsRouteUnavailable') {
        throw buildPerpsPaymentError(err.message, deposit);
      }

      const minimum = readRefusedMinimum(err);
      // The least of the deposit: an increase is refused by the collateral that least addition makes
      const leastCredit = minimum?.minus(collateral);
      if (!leastCredit?.gt(0)) throw err;

      // What the order takes of the coin at least, as the dollars whose swap delivers it past the gas reserve
      const needed = leastCredit.div(coinPrice!).plus(Big(delivered).minus(spend));
      throw Object.assign(new Error('PerpsAmountTooSmall'), {
        minimumAmount: collateral.plus(budget.times(needed).div(delivered)).round(2, Big.roundUp).toFixed(),
      });
    }
  };

  const preview = createPerpsPreviewEstimate(accountId, 'draft');
  // Skips the pause between the estimates of a form, which would hold back the one shown
  const quoteLeast = () => quoteAt(
    route.spendMinAmount, route.toMinAmount, '', { ...preview, estimate: perpsEstimatePosition },
  );
  // The least delivery goes first, as the minimum its refusal names is enough at any delivery
  let least: ApiPerpsQuote | undefined;
  const quoteReviewedLeast = () => quoteLeast().catch((err: unknown) => {
    if (isSizeRefusal(err)) routeCheck = undefined;
    throw err;
  });
  if (isReview) {
    least = await quoteReviewedLeast();
  } else {
    const key = JSON.stringify([
      accountId, draft.assetId, draft.side, draft.leverage, normalizePerpsSlippage(draft.slippage), deposit.tokenId,
      // A refusal names the whole collateral to ask for
      draft.editing && collateral.toFixed(2),
    ]);
    await checkLeastDelivery(key, budget, quoteLeast);
  }
  const { openFromSwap, increaseFromSwap, ...quote } = await quoteAt(
    route.spendAmount, route.toAmount, isReview ? crypto.randomUUID() : '', isReview ? undefined : preview,
  );

  for (let count = 0; least && !isLeastOfRoute(least, quote, route, coinPrice!); count++) {
    if (count === LEAST_DEPOSIT_RETRIES) throw buildPerpsPaymentError('PerpsRouteUnavailable', deposit);
    least = await quoteReviewedLeast();
  }

  const routed: ApiPerpsQuote = {
    ...quote,
    ...(!draft.editing && { spendBudget: draft.amount }),
    expiresAt: Math.min(quote.expiresAt, route.expiresAt),
    route: {
      tokenId: deposit.tokenId,
      symbol: deposit.symbol,
      decimals: deposit.decimals,
      amountIn: amountIn.toFixed(),
      quote: route,
      ...(least && {
        minimum: {
          amountIn: route.spendMinAmount,
          depositAmount: least.paymentAmount,
          orderSize: least.orderSize,
          notional: draft.editing ? getLeastIncreasedNotional(quote, least, szDecimals) : least.notional,
          collateral: getLeastCollateral(quote, least),
        },
      }),
    },
  };
  if (!draft.editing) routed.openPayment = getPerpsOpenPayment(routed, getTokenById);

  return routed;
}

/**
 * Whether the least deposit credits what its share of the route's coin does of the quoted one. The two are quoted one
 * after another, so a price that moved in between makes a range that the slippage does not explain
 */
function isLeastOfRoute(
  least: ApiPerpsQuote, quote: ApiPerpsQuote, route: ApiFuturesRouteQuote, coinPrice: number,
) {
  const part = Big(route.spendMinAmount).div(route.spendAmount);
  const share = Big(quote.paymentAmount).times(part);
  const drift = share.minus(least.paymentAmount);
  // The least deposit pays the fixed cost of a deposit in full, not its share of it. The quote does not tell that cost
  // apart, so all that the deposit loses of the coin's listed value stands in for it
  const cost = Math.min(
    Math.max(0, Number(route.spendAmount) * coinPrice - Number(quote.paymentAmount)), MAX_DEPOSIT_FIXED_COST,
  );
  const allowance = share.times(LEAST_DEPOSIT_DRIFT);

  return drift.lte(allowance.plus(Big(1).minus(part).times(cost))) && drift.gte(allowance.times(-1))
    && Big(least.paymentAmount).lte(quote.paymentAmount);
}

/** The collateral at the least deposit. An increase adds it to the position the review shows, as each quote reads its own */
function getLeastCollateral({ previousCollateral }: ApiPerpsQuote, least: ApiPerpsQuote) {
  const collateral = least.estimatedCollateral ?? least.collateral;
  if (!previousCollateral || !least.previousCollateral) return collateral;

  return Big(collateral).minus(least.previousCollateral).plus(previousCollateral).toFixed();
}

/**
 * The least an increase makes of the position, valued at the reviewed price: what it adds buys fewer lots where the
 * order fills at the furthest price it is still sent at.
 */
function getLeastIncreasedNotional(
  { referencePrice, previousSize, side, slippage }: ApiPerpsQuote, least: ApiPerpsQuote, szDecimals: number,
) {
  if (!referencePrice || !previousSize || !least.referencePrice || !least.orderSize) {
    throw new Error('PerpsIncompleteData');
  }

  const furthestMove = side === 'long' ? normalizePerpsSlippage(slippage) : PERPS_REVIEW_PRICE_TOLERANCE;
  // The two are quoted one after another, each at its own price
  const spent = Big(least.orderSize).times(least.referencePrice);
  const added = spent.div(Big(referencePrice).times(Big(1).plus(furthestMove))).round(szDecimals, Big.roundDown);
  return Big(previousSize).plus(added).times(referencePrice).round(6, Big.roundDown).toFixed();
}

/** The opening form checks the spending limit without reserving a swap or preparing an order. */
export async function perpsPreviewOpen(accountId: string, draft: ApiPerpsDraftRequest): Promise<ApiPerpsQuote> {
  const amount = readPositiveDecimal(draft.amount);
  if (!draft.amountIncludesFees || draft.editing || draft.close || !amount) throw new Error('PerpsInvalidAmount');

  return draft.depositFrom
    ? quoteTokenPayment(accountId, draft, false, () => previewDirectOpen(accountId, draft, amount))
    : previewDirectOpen(accountId, draft, amount);
}

/** An open paid without a route: by USDC or by a token's own swap deposit */
async function previewDirectOpen(accountId: string, draft: ApiPerpsDraftRequest, amount: Big): Promise<ApiPerpsQuote> {
  const { depositFrom, funding, leverage, side, slippage } = draft;
  const { address, asset, limits, source, fromAddress, cost, minimum } = await getOpenMinimum(accountId, draft);
  if (funding === 'balance' && hasFollowedOrder(accountId)) {
    const positions = await readPerpsAccountPositions(accountId, address, 'preview', 'perpsPreviewOpen');
    const available = availableOrderBalance(accountId, getPerpsPositionsState(positions).spendableUsdcByDex, asset);
    if (amount.gt(available)) throw new Error('PerpsInsufficientBalance');
  }
  let depositAmount: string | undefined;
  // The shared minimum was quoted for another amount and may be seconds old. Near it, quote the typed amount too.
  if (depositFrom && (!minimum || amount.minus(minimum).abs().lte(minimum.times('0.05')))) {
    const allocation = await quoteOpenBudget(accountId, address, draft, asset, limits, {
      fromAddress, swapSource: source, previewCost: cost,
    });
    depositAmount = allocation.depositAmount;
  } else if (minimum && amount.lt(minimum)) {
    throw Object.assign(new Error('PerpsAmountTooSmall'), { minimumAmount: minimum.toFixed() });
  }

  const preview = getPerpsOpenPreview(asset, {
    accountId, amount: depositAmount ?? amount.minus(cost.feeFromBudget).toFixed(),
    side, leverage, fundingSource: funding,
    depositTokenId: depositFrom?.tokenId,
  }, slippage);
  if (!preview) throw new Error('PerpsIncompleteData');
  preview.spendBudget = draft.amount;
  preview.networkFeeLimit = cost.networkFeeLimit;
  if (cost.gas) applyPerpsDepositGas(preview, cost.gas);
  if (depositFrom) {
    preview.originNetworkFee = cost.originNetworkFee;
    const { tokenId, symbol, decimals, blockchain } = depositFrom;
    preview.swapDeposit = {
      tokenId, symbol, decimals, blockchain, contract: resolveSwapOriginContract(depositFrom),
      amountIn: amount.minus(cost.feeFromBudget).div(cost.sourcePrice).round(decimals, Big.roundDown).toFixed(),
      amountOut: preview.paymentAmount,
    };
  }
  // The cached minimum can fit while the full order rejected by Review still cannot.
  const key = openBookKey(preview);
  const order = failedOpenOrders.get(key);
  if (order) {
    const { error } = await waitForHyperliquidBookPrice(asset.name, order, PERPS_BOOK_WAIT_MS, (price) => onUpdate?.({
      type: 'updatePerpsPreviewPrice', accountId, assetId: asset.id, price,
    }));
    if (error) throw new Error(error);
    if (failedOpenOrders.get(key) === order) failedOpenOrders.delete(key);
  }
  preview.openPayment = getPerpsOpenPayment(preview, getTokenById);
  return preview;
}

/** Reserve the wallet fee before asking the venue how much of the credit can back the order. */
async function quoteOpenBudget(
  accountId: string, address: string, draft: ApiPerpsDraftRequest, asset: ApiPerpsListedAsset, limits: ApiPerpsLimits,
  { balances, previous, fromAddress, shouldReserveSwapQuote, swapSource, previewCost, isAwaited }: {
    balances?: FundingBalances;
    previous?: ApiPerpsQuote;
    fromAddress?: string;
    shouldReserveSwapQuote?: boolean;
    swapSource?: ApiPerpsSwapDepositSource;
    previewCost?: Awaited<ReturnType<typeof getDepositNetworkCost>>;
    isAwaited?: boolean;
  },
) {
  const budget = readPositiveDecimal(draft.amount);
  if (!budget || draft.editing) throw new Error('PerpsInvalidAmount');

  const formMinimum = openMinimum;
  const deposit = draft.depositFrom;
  const { gas, reserve, networkFeeLimit, originNetworkFee, feeFromBudget, sourcePrice, decimals }
    = previewCost ?? await getDepositNetworkCost(accountId, address, budget, draft, {
      balances, previous, swapSource, isAwaited,
    });
  // A fixed origin amount is sent whole, and its network fee is paid beside it
  const exact = deposit?.exactAmount === undefined ? undefined : readPositiveDecimal(deposit.exactAmount);
  if (deposit?.exactAmount !== undefined && !exact) throw new Error('PerpsInvalidAmount');
  const amount = (exact ?? budget.minus(feeFromBudget).div(sourcePrice)).round(decimals, Big.roundDown);
  if (!amount.gt(0)) throw new Error('PerpsAmountTooSmall');
  const amountIn = amount.toFixed();
  const funding = { gas, reserve, networkFeeLimit, originNetworkFee, originAmount: deposit ? amountIn : undefined };
  const slippage = normalizePerpsSlippage(draft.slippage);
  const open = previous?.openFromSwap;
  // A new book price changes the lots, not the swap. Keep the original expiry even across successive refreshes.
  if (deposit && previous && open?.orderMargin && previous.expiresAt > Date.now()
    && open.fundingSource === swapSource
    && open.address === address && open.fromAddress === fromAddress && open.originAmount === amountIn
    && open.leverage === draft.leverage && previous.slippage === slippage
    && Big(open.orderMargin).gte(limits.minPositionMarginUsdc)) {
    return {
      ...funding, depositAmount: previous.paymentAmount, orderMargin: open.orderMargin, expiresAt: previous.expiresAt,
      swapQuoteId: open.swapQuoteId,
    };
  }

  const allocation = await perpsQuoteOpenBudget({
    chain: asset.chain, address, asset: asset.id, leverage: draft.leverage,
    amount: amountIn, slippage,
    price: await getMinimumOpenPrice(accountId, draft, asset, limits),
    ...(shouldReserveSwapQuote && { reserveSwapQuote: true }),
    fundingSource: deposit ? swapSource! : draft.funding, from: deposit?.tokenId, fromAddress,
  });
  if ('error' in allocation) throw buildPerpsPaymentError(allocation.error, deposit);

  const bridgeFee = deposit || draft.funding === 'balance' ? 0 : PERPS_CCTP_FORWARD_FEE_USDC;
  const gross = Big(allocation.depositAmount);
  const credit = gross.minus(bridgeFee);
  const margin = Big(allocation.orderMargin);
  if ((!deposit && gross.gt(amount)) || (margin.gt(0) && margin.gt(credit))) throw new Error('PerpsReviewChanged');
  const minimumCredit = deposit
    ? getSwapMinimumCredit(limits, Big(allocation.minimumCredit)) : Big(allocation.minimumCredit);
  if (credit.lt(minimumCredit) || margin.lt(limits.minPositionMarginUsdc)
    || (bridgeFee && gross.lt(limits.minOpenDepositUsdc))) {
    let minimum = minimumCredit.plus(bridgeFee);
    if (bridgeFee && minimum.lt(limits.minOpenDepositUsdc)) minimum = Big(limits.minOpenDepositUsdc);
    if (deposit && gross.gt(0)) minimum = minimum.times(amount).times(sourcePrice).div(gross);
    // The form must not accept again what its review has refused
    if (!previewCost && openMinimum === formMinimum) openMinimum = undefined;
    throw Object.assign(new Error('PerpsAmountTooSmall'), { minimumAmount: minimum.plus(feeFromBudget).toFixed() });
  }
  return { ...allocation, ...funding, expiresAt: undefined };
}

async function attachPerpsFundingRequirements(
  accountId: string,
  address: string,
  params: Parameters<typeof getPerpsFundingRequirements>[0],
  paymentUsdc: string,
): Promise<ApiPerpsFundingRequirements> {
  let gas = await resolvePerpsDepositGas(
    accountId, address, params.availableEth, params.availableUsdc, paymentUsdc,
  );

  if (params.draft.amountIncludesFees) {
    gas = getOpenGasReserve(gas);
    const credit = Big(params.draft.amount || 0).minus(gas.requiredGasUsdc ?? 0).minus(PERPS_CCTP_FORWARD_FEE_USDC);
    params = { ...params, draft: { ...params.draft, amount: credit.gt(0) ? credit.toFixed() : '0' } };
  }
  return getPerpsFundingRequirements({ ...params, ...gas });
}

export async function perpsGetFundingRequirements(
  accountId: string, draft: ApiPerpsDraftRequest,
): Promise<ApiPerpsFundingRequirements> {
  if (draft.depositFrom) {
    // A newly selected token can start pricing the minimum before the first keystroke.
    if (draft.amountIncludesFees && !readPositiveDecimal(draft.amount)
      && !await isPerpsRouteDeposit(accountId, draft.depositFrom)) {
      void getOpenMinimum(accountId, draft).catch((err) => logDebugError('getOpenMinimum', err));
    }
    return {
      requiredUsdc: '0',
      requiredBridgeFeeUsdc: '0',
      requiredGasUsdc: '0',
      requiredEth: '0',
      requiredEthUsd: '0',
      usdcBalance: '0',
      ethBalance: '0',
      needsUsdc: false,
      needsEth: false,
    };
  }

  const { address } = await getPerpsWallet(accountId, true);

  if (draft.funding === 'balance') {
    const [response, positions] = await Promise.all([
      getPerpsTradingAssets(),
      readPerpsAccountPositions(accountId, address, 'portfolio', 'perpsGetFundingRequirements'),
    ]);

    const catalogueAsset = getTradablePerpsAsset(response.assetsByChain.hyperliquid, draft.assetId);
    const asset = await readPerpsFallbackAsset(catalogueAsset);

    if (draft.editing && !findPerpsPosition(accountId, asset, positions)) {
      throw new Error('PerpsPositionChanged');
    }

    const { spendableUsdcByDex } = getPerpsPositionsState(positions);
    const spendableUsdc = availableOrderBalance(accountId, spendableUsdcByDex, asset);

    return buildFundingRequirements({ asset, draft, depositLimits: response.limitsByChain.hyperliquid, spendableUsdc });
  }

  const [response, balances] = await Promise.all([
    getPerpsTradingAssets(), readFundingBalances(accountId, address, false),
  ]);

  const asset = await readPerpsFallbackAsset(getTradablePerpsAsset(response.assetsByChain.hyperliquid, draft.assetId));

  const positions = draft.editing
    ? await readPerpsAccountPositions(accountId, address, 'portfolio', 'perpsGetFundingRequirements') : undefined;
  const position = positions && findPerpsPosition(accountId, asset, positions);

  const depositLimits = response.limitsByChain.hyperliquid;
  let leverageDepositAmount: string | undefined;

  if (position && draft.editing && draft.leverage !== position.raw.leverage.value
    && (draft.leverageOnly || Big(draft.amount || '0').eq(position.collateral))) {
    if (position.raw.leverage.type !== 'isolated') throw new Error('PerpsMarketUnavailable');
    const estimate = await perpsEstimateModifyPosition({
      chain: asset.chain, address, asset: asset.id, leverage: draft.leverage,
      buildState: getPerpsBuildState(getPerpsPositionsState(positions).abstractionMode, position),
    });

    if ('error' in estimate) throw new Error(estimate.error);

    leverageDepositAmount = estimate.depositAmount;
  }
  const paymentUsdc = getPerpsFundingRequirements({
    asset, draft, position, depositLimits, leverageDepositAmount,
    ...balances,
  }).requiredUsdc;

  return attachPerpsFundingRequirements(accountId, address, {
    asset, draft, position, depositLimits, leverageDepositAmount,
    ...balances,
  }, paymentUsdc);
}

/**
 * What a draft requires from its source: the book's `spendableUsdc` when given, otherwise the wallet's `balances`.
 */
function buildFundingRequirements({ spendableUsdc, balances, ...params }: {
  asset: ApiPerpsMarketAsset;
  draft: ApiPerpsDraftRequest;
  position?: ApiPerpsAccountPosition;
  depositLimits: ApiPerpsLimits;
  spendableUsdc?: string;
  balances?: FundingBalances;
  leverageDepositAmount?: string;
}): ApiPerpsFundingRequirements {
  if (spendableUsdc !== undefined) {
    return getPerpsBalanceFundingRequirements(params.asset, params.draft.leverage, spendableUsdc);
  }

  return getPerpsFundingRequirements({
    ...params,
    ...balances!,
  });
}

function getPerpsBuildState(
  abstractionMode: string | undefined, position?: ApiPerpsAccountPosition,
): NonNullable<ApiPerpsOpenPositionRequest['buildState']> {
  if (!abstractionMode) throw new Error('PerpsIncompleteData');
  if (!position) return { abstractionMode };

  const { coin, szi, leverage, marginUsed, positionValue, entryPx, unrealizedPnl } = position.raw;
  return { abstractionMode, position: { coin, szi, leverage, marginUsed, positionValue, entryPx, unrealizedPnl } };
}

/**
 * Quotes a leverage change and returns what it needs before its review adds headroom. `availableUsdc` is what the
 * funding source holds. Without it (display previews), a deposit is not checked against it.
 */
async function estimatePerpsLeverageChange(
  quote: ApiPerpsQuote, position: ApiPerpsAccountPosition, abstractionMode?: string, availableUsdc?: string,
): Promise<string> {
  const fromBalance = quote.funding === 'balance';
  const { chain, address, asset } = quote.modify!;

  const modifyEstimate = await perpsEstimateModifyPosition({
    chain, address, asset, leverage: quote.leverage,
    buildState: getPerpsBuildState(abstractionMode, position),
    ...(fromBalance ? { fundingSource: 'balance' as const } : undefined),
  });

  if ('error' in modifyEstimate) throw new Error(modifyEstimate.error);

  const needed = fromBalance ? modifyEstimate.marginAmount : modifyEstimate.depositAmount;

  if (typeof needed !== 'string') throw new Error('PerpsIncompleteData');

  if (fromBalance) {
    applyPerpsLeverageChangeMargin(quote, needed, availableUsdc);
  } else {
    applyPerpsLeverageChangeDeposit(quote, needed, availableUsdc);
  }
  quote.estimatedFees = modifyEstimate.estimatedFees;

  return needed;
}

async function estimatePerpsOrder(
  quote: ApiPerpsQuote, asset: ApiPerpsMarketAsset, position?: ApiPerpsAccountPosition, firstTransferFeeUsdc?: string,
  preview?: PerpsPreviewEstimate, deferSwap = false,
): Promise<void> {
  if (quote.kind === 'unchanged') return;

  const request = estimateRequest(quote, deferSwap);

  // All open paths reach the estimate with their final payment, including any gasless reserve
  const isBuying = isPerpsQuoteBuying(quote);
  let price = asset.context.midPx ?? asset.context.markPx;
  let bookSize: Big | undefined;
  const notifyPriceChange = (fillPrice?: string) => onUpdate?.({
    type: 'updatePerpsPreviewPrice', accountId: quote.accountId, assetId: asset.id, price: fillPrice,
  });
  if (quote.kind !== 'leverage') {
    const notional = (quote.spendBudget ? Big(quote.inputAmount) : Big(quote.paymentAmount).minus(quote.bridgeFee))
      .mul(quote.leverage);
    const order = quote.kind === 'close' || quote.kind === 'reduce'
      ? { isBuying, size: quote.orderSize! }
      : { isBuying, notional: notional.toFixed(), szDecimals: asset.szDecimals };
    const openKey = !preview && quote.kind === 'open' && quote.spendBudget ? openBookKey(quote) : undefined;
    const { price: bookPrice, error } = openKey
      ? await waitForHyperliquidBookPrice(asset.name, order, PERPS_BOOK_WAIT_MS, notifyPriceChange)
      : await waitForHyperliquidBookPrice(asset.name, order, PERPS_BOOK_WAIT_MS);
    if (openKey) {
      failedOpenOrders.delete(openKey);
      if (!bookPrice) {
        if (failedOpenOrders.size >= MAX_REMEMBERED_REVIEWS) {
          failedOpenOrders.delete(failedOpenOrders.keys().next().value!);
        }
        failedOpenOrders.set(openKey, order);
      }
    }
    if (preview) watchHyperliquidPreviewPrice(asset.name, preview.sequence, order, bookPrice, notifyPriceChange);
    if (!bookPrice) {
      if (quote.kind === 'close') return;
      throw new Error(error);
    }
    price = bookPrice;
    applyPerpsWorstPrice(quote, withPerpsMidPx(asset, price), quote.slippage);
    if (quote.kind === 'close' && quote.isCross) return;
    if (quote.kind === 'open') bookSize = notional.div(price).round(asset.szDecimals, Big.roundDown);
  } else if (preview) {
    watchHyperliquidPreviewPrice(asset.name, preview.sequence, undefined, price, notifyPriceChange);
  }

  let isolated: ApiPerpsEstimatePositionRequest['position'];
  if (position) {
    const { coin, leverage, szi, marginUsed, positionValue, maxLeverage } = position.raw;
    if (leverage.type !== 'isolated') throw new Error('PerpsMarketUnavailable');
    isolated = {
      coin, leverage: { type: 'isolated', value: leverage.value }, szi, marginUsed, positionValue, maxLeverage,
    };
  }

  // The order build names the wallet with the same proof, so the quoted service fee is the one the order carries.
  const feeDiscountWallet = await fetchPerpsFeeDiscountWallet(quote.accountId);
  const getEstimate = preview?.estimate ?? perpsEstimatePosition;
  const estimate = await getEstimate({
    ...request,
    price,
    position: isolated,
    feeDiscountAddress: feeDiscountWallet?.address,
    feeDiscountAuthToken: feeDiscountWallet?.authToken,
    firstTransferFeeUsdc: quote.kind === 'reduce' || (quote.kind === 'close' && quote.withdrawToWallet !== false)
      ? firstTransferFeeUsdc : undefined,
  }).catch((error: unknown) => {
    if (quote.kind === 'close') return undefined;
    throw error;
  });

  // A full-close estimate is informational: an unavailable estimate does not prevent exiting a position.
  if (!estimate) return;

  if ('error' in estimate) {
    if (quote.kind === 'close') return;
    throw buildPerpsPaymentError(estimate.error, quote.swapDeposit);
  }

  const size = Big(estimate.size);
  // The ticket rounds the notional and margin to cents. Price its lots at the book price sent for this estimate.
  const openAmounts = quote.spendBudget ? getPerpsOpenAmounts(size, price, quote.leverage) : undefined;
  if (quote.spendBudget) {
    const trading = estimate.estimatedFees?.trading;
    const credit = quote.funding === 'balance'
      ? Big(quote.spendBudget) : Big(quote.paymentAmount).minus(quote.bridgeFee);
    if (trading === undefined || Big(estimate.marginRequired).plus(trading).gt(credit)
      || openAmounts?.collateral.plus(trading).gt(credit)) {
      throw new Error('PerpsReviewChanged');
    }
  }
  if (isPerpsSwapFunding(request.fundingSource)) applySwapDepositMargin(quote, estimate);

  if (quote.kind !== 'leverage') {
    quote.estimatedFees = estimate.estimatedFees;
    quote.builderFee = estimate.builderFee;
  }

  validatePerpsOrderSize(quote, withPerpsMidPx(asset, price), estimate.size);
  if (bookSize && !size.eq(bookSize)) {
    // The book may have moved during the estimate. Only a fill beyond the reviewed limit invalidates it.
    const price = readHyperliquidBookPrice(asset.name, { isBuying, size: estimate.size });
    if (price && (isBuying ? Big(price).gt(quote.worstPrice!) : Big(price).lt(quote.worstPrice!))) {
      throw new Error('PerpsReviewChanged');
    }
  }
  if (quote.kind === 'close') {
    quote.estimatedReceiveAmount = getPerpsReceiveEstimate(quote);
    return;
  }

  if (quote.kind === 'leverage') {
    if (!size.eq(quote.previousSize!)) throw new Error('PerpsPositionChanged');
  } else {
    quote.orderSize = size.toFixed();
    const previousSize = Big(quote.previousSize ?? 0);
    const totalSize = quote.kind === 'reduce' ? previousSize.minus(size) : previousSize.plus(size);

    if (totalSize.lte(0)) throw new Error('PerpsPositionChanged');

    quote.size = totalSize.toFixed();
    // The estimate prices the order where its build will; the catalogue mark can lag that price.
    if (quote.kind === 'open') {
      quote.notional = openAmounts?.notional.toFixed() ?? estimate.orderValue;
    } else {
      const orderValue = Big(estimate.orderValue);
      const price = orderValue.gt(0) ? orderValue.div(size) : Big(quote.markPrice);
      quote.notional = totalSize.mul(price).round(6).toFixed();
    }
    applyPerpsMarginEstimate(quote, openAmounts?.collateral.toFixed() ?? estimate.marginRequired);
    quote.estimatedReceiveAmount = getPerpsReceiveEstimate(quote);
  }
  quote.estimatedLiquidationPrice = positiveLiquidationPrice(estimate.liquidationPrice);
}

/**
 * An order that deposits posts `marginRequired` of the credited USDC as margin. The rest of the credit, less the
 * estimated trading fees, stays free on Hyperliquid. Unknown inputs leave the estimates unset, and an order paid from
 * the balance deposits nothing to leave free.
 */
function applyPerpsMarginEstimate(quote: ApiPerpsQuote, marginRequired: string) {
  if (quote.kind !== 'open' && quote.kind !== 'increase') return;

  const margin = Big(marginRequired);

  if (!margin.gt(0)) return;

  quote.estimatedCollateral = margin.plus(quote.previousCollateral ?? 0).toFixed();
  const trading = quote.estimatedFees?.trading;

  if (trading === undefined || quote.funding === 'balance'
    || (isPerpsSwapFunding(quote.funding) && !quote.spendBudget)) {
    return;
  }

  const remaining = Big(quote.paymentAmount).minus(quote.bridgeFee).minus(margin).minus(trading);

  if (remaining.gte(0)) quote.estimatedRemainingCollateral = remaining.round(6, Big.roundDown).toFixed();
}

/**
 * Prices a resolved quote and sets what it requires from its source. A quote paid from the balance must fit the book's
 * spendable USDC. Any other quote reads `readBalances`, limits a leverage deposit to what the wallet holds, and pays
 * the deposit gas in ETH when that balance covers it, otherwise in USDC.
 */
async function applyPerpsQuoteFunding(
  quote: ApiPerpsQuote,
  { address, availableUsdc, spendableUsdc, openBudget: budget, ...params }: {
    address: string;
    asset: ApiPerpsMarketAsset;
    draft: ApiPerpsDraftRequest;
    position?: ApiPerpsAccountPosition;
    abstractionMode?: string;
    firstTransferFeeUsdc?: string;
    depositLimits: ApiPerpsLimits;
    availableUsdc?: string;
    spendableUsdc?: string;
    openBudget?: Awaited<ReturnType<typeof quoteOpenBudget>>;
  },
  readBalances: () => MaybePromise<FundingBalances>,
  preview?: PerpsPreviewEstimate,
) {
  if (budget) quote.networkFeeLimit = budget.networkFeeLimit;
  const nativeFeeEstimate = budget ? undefined : startPerpsNetworkFee(quote, address);

  const leverageNeed = quote.kind === 'leverage'
    ? await estimatePerpsLeverageChange(quote, params.position!, params.abstractionMode, availableUsdc ?? spendableUsdc)
    : undefined;

  if (spendableUsdc !== undefined) {
    await estimatePerpsOrder(quote, params.asset, params.position, params.firstTransferFeeUsdc, preview);
    assertPerpsBalanceCovers(quote, params.asset, spendableUsdc);
    quote.estimatedBalanceCharge = getPerpsBalanceDebit(quote);

    quote.fundingRequirements = buildFundingRequirements({ ...params, spendableUsdc });

    return;
  }
  // A wallet fraction may shrink after the gasless reserve is known, so its order waits until then
  const isWalletFraction = !budget && params.draft.fraction !== undefined && !params.draft.editing;

  if (!isWalletFraction) {
    await estimatePerpsOrder(quote, params.asset, params.position, params.firstTransferFeeUsdc, preview);
  }
  const balances = await readBalances();

  if (leverageNeed !== undefined && availableUsdc === undefined) {
    limitPerpsLeverageChangeDeposit(quote, leverageNeed, balances.availableUsdc);
  }

  const gas = budget?.gas ?? await resolvePerpsDepositGas(
    quote.accountId,
    address,
    balances.availableEth,
    balances.availableUsdc,
    // The whole wallet is the most a fraction can deposit; its paymaster quote sizes that upper bound
    isWalletFraction ? balances.availableUsdc : quote.paymentAmount,
    nativeFeeEstimate,
  );

  if (isWalletFraction && gas.requiredGasUsdc !== undefined && Big(gas.requiredGasUsdc).gt(0)) {
    Object.assign(quote, resolvePerpsDraft({
      accountId: quote.accountId,
      address,
      asset: params.asset,
      draft: params.draft,
      position: params.position,
      availableUsdc: balances.availableUsdc,
      reservedUsdc: gas.requiredGasUsdc,
      depositLimits: params.depositLimits,
      now: quote.createdAt,
      id: quote.id,
    }));
  }

  if (isWalletFraction) {
    await estimatePerpsOrder(quote, params.asset, params.position, params.firstTransferFeeUsdc, preview);
  }

  applyPerpsDepositGas(quote, gas);
  quote.fundingRequirements = getPerpsFundingRequirements({
    ...params,
    ...balances,
    ...(budget?.reserve ?? gas),
    leverageDepositAmount: budget ? budget.depositAmount : leverageNeed,
  });
}

/** Agent links specify collateral. Convert it once, before the user edits the total spending limit. */
export async function perpsGetOpenBudget(accountId: string, draft: ApiPerpsDraftRequest) {
  if (draft.editing || draft.close || draft.depositFrom || draft.amountIncludesFees || draft.fraction !== undefined
    || draft.marginTopUp || draft.marginTarget || draft.leverageOnly || draft.reset) {
    throw new Error('PerpsInvalidAmount');
  }

  if (draft.funding === 'balance') {
    try {
      const quote = await perpsPreviewOrder(accountId, draft);
      const amount = getLinkedOpenBudget(draft.amount, quote);
      if (quote.fundingRequirements && Big(amount).lte(quote.fundingRequirements.usdcBalance)) {
        return { amount, isFromBalance: true };
      }
    } catch (err) {
      if (!(err instanceof Error) || err.message !== 'PerpsInsufficientBalance') throw err;
    }
  }

  const quote = await perpsPreviewOrder(accountId, { ...draft, funding: undefined });
  return { amount: getLinkedOpenBudget(draft.amount, quote), isFromBalance: false };
}

function getLinkedOpenBudget(collateral: string, quote: ApiPerpsQuote) {
  if (!quote.estimatedFees || !Big(quote.notional).gt(0)) throw new Error('PerpsIncompleteData');
  const margin = Big(collateral);
  const trading = Big(quote.estimatedFees.trading).times(margin).times(quote.leverage).div(quote.notional);
  const credit = margin.plus(trading).times(Big(1).plus(quote.slippage ?? 0)).plus('0.000001');
  let budget = credit.plus(quote.bridgeFee);
  if (quote.funding !== 'balance' && quote.estimatedNetworkFeeEth === undefined) {
    if (quote.estimatedNetworkFeeUsdc === undefined) throw new Error('PerpsIncompleteData');
    budget = budget.plus(reserveOpenFee(quote.estimatedNetworkFeeUsdc, 6));
  }
  return budget.round(2, Big.roundUp).toFixed();
}

/** Display estimate only. Review preparation refreshes funds and creates the executable quote. */
export async function perpsPreviewOrder(
  accountId: string, request: ApiPerpsDraftRequest | ApiPerpsTradeIntent,
): Promise<ApiPerpsQuote> {
  if (!('kind' in request) && (request.marginTopUp || request.marginTarget)) {
    return quoteMarginChange(accountId, request, '');
  }
  const preview = createPerpsPreviewEstimate(accountId, 'kind' in request ? request.kind : 'draft');
  if (!('kind' in request) && request.depositFrom) {
    return quoteTokenPayment(accountId, request, false, () => quoteSwapDeposit(accountId, request, '', preview));
  }

  const { address } = await getPerpsWallet(accountId, true);
  const { asset, limits: depositLimits } = await getPerpsQuoteMarket(request.assetId);
  const isEditing = 'kind' in request ? request.kind !== 'open' : request.editing;
  const fromBalance = !('kind' in request) && request.funding === 'balance';

  // The positions read also carries the spendable USDC a balance draft is checked against.
  const positions = isEditing || fromBalance
    ? await readPerpsAccountPositions(accountId, address, 'preview', 'perpsPreviewOrder') : undefined;
  const position = isEditing ? findPerpsPosition(accountId, asset, positions!) : undefined;

  const draft = resolvePerpsTradeIntent(request, position);

  const state = positions && getPerpsPositionsState(positions);
  const spendableUsdc = fromBalance ? availableOrderBalance(accountId, state!.spendableUsdcByDex, asset) : undefined;

  // A display preview checks the wallet balance only to size a wallet fraction; Review checks it in full.
  const walletFraction = !draft.amountIncludesFees && !fromBalance && draft.fraction !== undefined && !draft.editing;

  const fractionBalances = walletFraction ? await readFundingBalances(accountId, address, false) : undefined;

  const availableUsdc = fractionBalances?.availableUsdc;
  const budget = draft.amountIncludesFees
    ? await quoteOpenBudget(accountId, address, draft, asset, depositLimits, { balances: fractionBalances })
    : undefined;
  const params = {
    address, asset, draft, openBudget: budget, position, depositLimits, availableUsdc, spendableUsdc,
    abstractionMode: state?.abstractionMode, firstTransferFeeUsdc: state?.firstTransferFeeUsdc,
  };
  const quote = resolvePerpsDraft({
    ...params,
    accountId,
    requestedKind: 'kind' in request ? request.kind : undefined,
    now: Date.now(),
    id: '',
  });
  await applyPerpsQuoteFunding(quote, params, () => fractionBalances ?? (Big(quote.paymentAmount).gt(0)
    ? readFundingBalances(accountId, address) : { availableUsdc: '0', availableEth: '0' }), preview);

  return quote;
}

/**
 * With `isConfirmed`, the user has confirmed `previousQuoteId`, which expired: `confirmedWorstPrice` of the new quote then
 * tells that the confirmation can go on with it, and executing it keeps to that price.
 */
export async function perpsPrepareOrder(
  accountId: string,
  request: ApiPerpsDraftRequest | ApiPerpsTradeIntent,
  previousQuoteId?: string,
  isConfirmed?: boolean,
): Promise<ApiPerpsQuote> {
  if (!('kind' in request) && (request.marginTopUp || request.marginTarget)) {
    const quote = await quoteMarginChange(accountId, request, crypto.randomUUID());
    rememberPerpsQuote(quote);
    return quote;
  }
  const previous = previousQuoteId ? quotes.get(previousQuoteId) : undefined;
  const previousBudget = previous && !('kind' in request) && request.amountIncludesFees
    && previous.accountId === accountId && previous.assetId === request.assetId
    && previous.spendBudget === request.amount && previous.swapDeposit?.tokenId === request.depositFrom?.tokenId
    ? previous : undefined;
  if (!('kind' in request) && request.depositFrom) {
    const quote = await quoteTokenPayment(accountId, request, true, () => (
      quoteSwapDeposit(accountId, request, crypto.randomUUID(), undefined, previousBudget)
    ));
    // A routed open is started with its swap by `futuresRouteOrderStart`, so its review is not kept for an execution
    if (quote.route) return quote;
    if (quote.spendBudget) quote.openPayment = getPerpsOpenPayment(quote, getTokenById);
    const swapQuoteId = quote.openFromSwap?.swapQuoteId;
    // Execution may have claimed the reservation while the book refresh was in flight
    if (swapQuoteId && previousBudget?.openFromSwap?.swapQuoteId === swapQuoteId
      && !quotes.has(previousBudget.id)) {
      throw new Error('PerpsQuoteExpired');
    }
    if (isConfirmed && previous) quote.confirmedWorstPrice = getPerpsConfirmedWorstPrice(previous, quote);
    rememberPerpsQuote(quote);
    return quote;
  }

  const { address } = await getPerpsWallet(accountId, true);
  const walletOpen = 'kind' in request ? request.kind === 'open' : !request.editing && request.funding !== 'balance';
  // A wallet-funded open may switch the account. Its review needs every book, including unlisted ones.
  const snapshot = await getPerpsOrderSnapshot(
    accountId, 'perpsPrepareOrder', walletOpen ? 'allDexsReview' : 'review',
  );

  const listedAsset = getTradablePerpsAsset(snapshot.assets, request.assetId, snapshot.unavailableDexs);
  const asset = await readPerpsOrderAsset(listedAsset, snapshot.assetsFetchedAt, true);
  // A balance draft takes its margin from the book's spendable USDC and reads no wallet balance.
  const spendableUsdc = !('kind' in request) && request.funding === 'balance'
    ? availableOrderBalance(accountId, snapshot.spendableUsdcByDex, asset)
    : undefined;

  const position = snapshot.positions.find((p) => p.assetId === request.assetId);
  const draft = resolvePerpsTradeIntent(request, position);
  let balances: FundingBalances | undefined;
  if (spendableUsdc === undefined) {
    // A wallet balance that cannot be read must not keep the user in a position
    balances = isPerpsDraftReleasing({ asset, draft, position })
      ? { availableUsdc: '0', availableEth: '0' } : await readFundingBalances(accountId, address, false);
  }
  const depositLimits = snapshot.limits;
  const availableUsdc = balances?.availableUsdc;
  const budget = draft.amountIncludesFees
    ? await quoteOpenBudget(accountId, address, draft, asset, depositLimits, { balances, previous: previousBudget })
    : undefined;
  const params = {
    address, asset, draft, openBudget: budget, position, depositLimits, availableUsdc, spendableUsdc,
    abstractionMode: snapshot.abstractionMode, firstTransferFeeUsdc: snapshot.firstTransferFeeUsdc,
  };

  const quote = resolvePerpsDraft({
    ...params,
    accountId,
    requestedKind: 'kind' in request ? request.kind : undefined,
    now: Date.now(),
    id: crypto.randomUUID(),
  });

  await applyPerpsQuoteFunding(quote, params, () => balances!);
  if (quote.spendBudget) quote.openPayment = getPerpsOpenPayment(quote, getTokenById);
  if (quote.funding !== 'balance' && Big(quote.paymentAmount).gt(0)) {
    reviewPerpsDepositAccount(quote, asset.dex, snapshot);
  }
  if (quote.fundingRequirements!.needsUsdc) throw new Error('PerpsInsufficientUsdc');

  if (isConfirmed && previous) quote.confirmedWorstPrice = getPerpsConfirmedWorstPrice(previous, quote);
  rememberPerpsQuote(quote);

  return quote;
}

function buildMarginChangeRequest(
  address: string, asset: ApiPerpsListedAsset, marginAmount: string, position: ApiPerpsAccountPosition | undefined,
  state: { abstractionMode?: string; spendableUsdcByDex?: Record<string, string> },
): ApiPerpsMarginTopUpRequest {
  if (!position || position.raw.leverage.type !== 'isolated' || position.raw.coin !== asset.name) {
    throw new Error('PerpsPositionChanged');
  }
  const { abstractionMode, spendableUsdcByDex } = state;
  const spendableUsdc = spendableUsdcByDex?.[asset.dex];
  const {
    coin, szi, leverage, marginUsed, positionValue, entryPx, unrealizedPnl, liquidationPx, maxLeverage,
  } = position.raw;
  if (!abstractionMode || abstractionMode === 'dexAbstraction' || getPerpsWireAssetIndex(asset) === undefined
    || spendableUsdc === undefined || !/^\d+(\.\d+)?$/.test(spendableUsdc)
    || !szi || !marginUsed || !positionValue || entryPx === undefined || !unrealizedPnl) {
    throw new Error('PerpsIncompleteData');
  }

  return {
    chain: asset.chain, address, asset: asset.id, marginAmount,
    buildState: {
      abstractionMode, spendableUsdc,
      position: { coin, szi, leverage, marginUsed, positionValue, entryPx, unrealizedPnl, liquidationPx, maxLeverage },
    },
  };
}

async function estimateMarginChange(
  request: ApiPerpsMarginTopUpRequest, isFromWallet: boolean, payment?: PerpsPaymentToken, isPreview?: boolean,
) {
  if (!isFromWallet && !isPreview && Big(request.marginAmount).gt(request.buildState.spendableUsdc)) {
    throw new Error('PerpsInsufficientBalance');
  }
  const estimate = await perpsEstimateMarginTopUp(request);
  if ('error' in estimate) throw buildPerpsPaymentError(estimate.error, payment);

  const { position, spendableUsdc } = request.buildState;
  const delta = Big(request.marginAmount);
  const equity = Big(position.marginUsed).round(6, Big.roundHalfUp);
  const invested = Big(position.marginUsed).minus(position.unrealizedPnl);
  const after = equity.plus(delta);
  const { maxMarginAmount, maxRemovableMargin } = estimate;
  // Older backends can still quote additions. Never infer a removal limit from the spendable balance.
  const removalRestricted = estimate.removalRestricted || maxRemovableMargin === undefined;
  const removable = Big(maxRemovableMargin ?? '0');
  const maxLeverageAfterRemoval = Math.min(PERPS_MARGIN_REMOVAL_MAX_LEVERAGE, position.leverage.value);
  if (!delta.eq(estimate.marginAmount) || !equity.eq(estimate.collateralBefore)
    || !(after.lt(0) ? Big(0) : after).eq(estimate.collateralAfter)
    || Big(maxMarginAmount).lt(0) || Big(maxMarginAmount).gt(spendableUsdc)
    || removable.lt(0) || !removable.eq(removable.round(6))
    || (removable.gt(0) && (removalRestricted || removable.gte(invested) || removable.gte(equity)
      || equity.minus(removable).mul(maxLeverageAfterRemoval).lt(position.positionValue)))
    || (estimate.estimatedFees && !Big(estimate.estimatedFees.total).eq(0))) {
    throw new Error('PerpsReviewChanged');
  }

  let error: string | undefined;
  if (!isFromWallet && delta.gt(maxMarginAmount)) error = 'PerpsInsufficientBalance';
  if (delta.lt(0)) {
    if (removalRestricted) error = 'PerpsMarketUnavailable';
    else if (delta.abs().gt(removable)) error = 'PerpsInsufficientMargin';
  }
  if (error && !isPreview) throw new Error(error);
  return {
    ...estimate, error, removalRestricted, maxRemovableMargin: removable.toFixed(),
    minimumCollateral: invested.minus(removable).toFixed(),
  };
}

async function quoteMarginChange(accountId: string, draft: ApiPerpsDraftRequest, id: string): Promise<ApiPerpsQuote> {
  const deposit = draft.depositFrom;
  const isFromBalance = draft.funding === 'balance';
  if (!draft.marginTopUp || draft.leverageOnly || (!isFromBalance && !draft.marginTarget)
    || (deposit ? draft.funding !== undefined : !isFromBalance && draft.funding !== 'bridge')
    || draft.close || draft.amountIncludesFees || draft.fraction !== undefined || draft.reset
    || typeof draft.amount !== 'string' || !/^\d+(\.\d{1,6})?$/.test(draft.amount) || !Big(draft.amount).gt(0)
    || Big(draft.amount).mul(1_000_000).gt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('PerpsInvalidAmount');
  }

  const { address } = await getPerpsWallet(accountId, true);
  const [catalogue, positions] = await Promise.all([
    getPerpsTradingAssets(id ? MINUTE : undefined),
    readPerpsAccountPositions(accountId, address, id ? 'allDexsReview' : 'cached', 'quoteMarginChange'),
  ]);
  const asset = withHyperliquidMarketData(getTradablePerpsAsset(catalogue.assetsByChain.hyperliquid, draft.assetId));
  const position = findPerpsPosition(accountId, asset, positions);
  if (!position || position.side !== draft.side || position.raw.leverage.value !== draft.leverage) {
    throw new Error('PerpsPositionChanged');
  }

  const markPrice = getPerpsPositionMark(asset, position.raw);
  if (!markPrice) throw new Error('PerpsIncompleteData');
  const delta = draft.marginTarget ? Big(draft.amount).minus(position.collateral) : Big(draft.amount);
  if (delta.eq(0)) throw new Error('PerpsUnchanged');
  if (!delta.eq(delta.round(6)) || delta.abs().mul(1_000_000).gt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('PerpsInvalidAmount');
  }
  const request = buildMarginChangeRequest(
    address, asset, delta.toFixed(), position, getPerpsPositionsState(positions),
  );
  if (delta.lt(0) && !isFromBalance) throw new Error('PerpsPositionChanged');

  const isBridge = !isFromBalance && !deposit;
  let swap: ApiPerpsQuote['increaseFromSwap'];
  let contract: string | undefined;
  if (deposit) {
    if (!getIsSupportedChain(deposit.blockchain)) throw new Error('PerpsIncompleteData');
    contract = await resolveSwapDepositContract(deposit.blockchain, deposit, Boolean(id));
    const [fundingSource, fromAddress] = await Promise.all([
      resolvePerpsSwapSource(deposit.tokenId), fetchStoredAddress(accountId, deposit.blockchain),
    ]);
    swap = {
      address, chain: asset.chain, asset: asset.id, depositAmount: delta.toFixed(),
      fundingSource, from: deposit.tokenId, fromAddress,
    };
    Object.assign(request, { fundingSource, from: deposit.tokenId, fromAddress, reserveSwapQuote: Boolean(id) });
  } else if (isBridge) {
    request.fundingSource = 'bridge';
  }
  const estimate = await estimateMarginChange(request, !isFromBalance, deposit, !id && draft.marginTarget);
  const { maxMarginAmount, maxRemovableMargin, minimumCollateral, removalRestricted, error } = estimate;
  const createdAt = Date.now();
  const size = Big(position.raw.szi).abs().toFixed();
  const bridgeFee = isBridge ? String(PERPS_CCTP_FORWARD_FEE_USDC) : '0';
  const quote: ApiPerpsQuote = {
    id, accountId, assetId: asset.id, wireAssetIndex: getPerpsWireAssetIndex(asset),
    kind: delta.lt(0) ? 'marginRemoval' : 'marginTopUp',
    side: position.side, leverage: draft.leverage, previousLeverage: draft.leverage, isCross: false,
    inputAmount: draft.amount, paymentAmount: delta.abs().plus(bridgeFee).toFixed(), bridgeFee,
    funding: isFromBalance ? 'balance' : swap?.fundingSource,
    marginTopUp: {
      amount: delta.abs().toFixed(), address, maxMarginAmount, abstractionMode: request.buildState.abstractionMode,
      maxRemovableMargin, minimumCollateral, removalRestricted, error,
    },
    // The estimate and journal include unrealized P&L. The invested amount excludes it.
    previousCollateral: position.collateral, collateral: Big(position.collateral).plus(delta).toFixed(),
    equity: estimate.collateralBefore,
    estimatedFees: isBridge ? { trading: '0', bridge: bridgeFee, total: bridgeFee } : estimate.estimatedFees,
    liquidationPrice: estimate.liquidationPriceBefore, estimatedLiquidationPrice: estimate.liquidationPrice,
    size, previousSize: size, notional: position.raw.positionValue, markPrice,
    entryPrice: position.raw.entryPx ?? undefined, createdAt, expiresAt: createdAt + PERPS_QUOTE_LIFETIME,
  };
  if (isFromBalance) return quote;
  reviewPerpsDepositAccount(quote, asset.dex, request.buildState);
  if (deposit && swap && getIsSupportedChain(deposit.blockchain)) {
    const { tokenId, symbol, decimals, blockchain } = deposit;
    if (!estimate.swapDeposit || !delta.eq(estimate.swapDeposit.amountOut)
      || (id && !estimate.swapDeposit.swapQuoteId)) throw new Error('PerpsReviewChanged');
    quote.increaseFromSwap = swap;
    quote.swapDeposit = { tokenId, symbol, decimals, blockchain, contract, amountIn: '0', amountOut: '0' };
    applySwapDepositMargin(quote, estimate);
    const { amountIn } = quote.swapDeposit;
    if (id) {
      const cost = await getSwapNetworkCost(
        accountId, blockchain, tokenId, contract, fromDecimal(amountIn, decimals), swap.fundingSource,
      );
      quote.originNetworkFee = cost.originNetworkFee;
      quote.networkFeeLimit = cost.networkFeeLimit;
    }
    await assertSwapDepositCovers(accountId, blockchain, swap.fromAddress, deposit, contract, amountIn, quote);
  } else {
    const balances = await readFundingBalances(accountId, address, !id);
    const { gas, reserve, networkFeeLimit } = await getDepositNetworkCost(
      accountId, address, Big(quote.paymentAmount), draft, { balances },
    );
    if (!gas || !networkFeeLimit) throw new Error('PerpsIncompleteData');
    quote.networkFeeLimit = networkFeeLimit;
    applyPerpsDepositGas(quote, gas);
    quote.fundingRequirements = getPerpsFundingRequirements({
      asset, draft, position, depositLimits: catalogue.limitsByChain.hyperliquid, ...balances, ...reserve,
    });
    if (id && quote.fundingRequirements.needsUsdc) throw new Error('PerpsInsufficientUsdc');
  }
  return quote;
}

async function needsPerpsBuilderApproval(address: string) {
  const allowance = await postHyperliquidInfo({
    type: 'maxBuilderFee', user: address, builder: HYPERLIQUID_BUILDER_ADDRESS,
  }, { source: 'public', caller: 'needsPerpsBuilderApproval' });
  if (typeof allowance !== 'number' || !Number.isSafeInteger(allowance) || allowance < 0) {
    throw new Error('PerpsIncompleteData');
  }
  return allowance < HYPERLIQUID_BUILDER_ORDER_FEE;
}

/** A renewed open can carry a tighter price limit from the confirmation that authorized it. */
export function perpsExecuteReviewedOrder(
  accountId: string,
  enclaveToken: string,
  quoteId: string,
  operationId: string,
  confirmedWorstPrice?: string,
): Promise<ApiPerpsOperation> {
  return executeReviewedOrder(accountId, enclaveToken, quoteId, operationId, confirmedWorstPrice);
}

/** How a reviewed open or increase runs as the order of a Futures route order (`futuresRouteOrders.ts`) */
export interface PerpsOrderRouteHandoff {
  /** What the order's record keeps of the route order that pays it */
  route: ApiPerpsOrderRoute;
  /** What the build claims the order of the route with at the backend */
  claim: ApiFuturesRouteOpenClaim;
  /** Runs once the build is checked, before anything is signed. A rejection signs nothing */
  beforeSigning: () => Promise<void>;
  /** The backend accepted the signed order, so its record goes on with the operation from here */
  onAccepted: () => void;
  /** The run failed with this error, which the operation it answers keeps only the message of */
  onFailed: (error: unknown) => void;
  /** The furthest price the user confirmed the order to fill at */
  worstPrice: string;
}

/**
 * Runs a reviewed open paid by the native coin a Futures route order swapped to. It is what the route order's step
 * calls, not a client method: clients start the whole operation with `futuresRouteOrderStart`.
 */
export function executePerpsRouteOrder(
  accountId: string, enclaveToken: string, quoteId: string, operationId: string, handoff: PerpsOrderRouteHandoff,
): Promise<ApiPerpsOperation> {
  return executeReviewedOrder(accountId, enclaveToken, quoteId, operationId, handoff.worstPrice, handoff);
}

async function executeReviewedOrder(
  accountId: string,
  enclaveToken: string,
  quoteId: string,
  operationId: string,
  confirmedWorstPrice?: string,
  handoff?: PerpsOrderRouteHandoff,
): Promise<ApiPerpsOperation> {
  const existing = readExistingOperation(accountId, operationId);

  if (existing) return existing;

  const quote = quotes.get(quoteId);

  if (!quote || quote.accountId !== accountId || quote.expiresAt < Date.now()) {
    throw new Error('PerpsQuoteExpired');
  }

  if (quote.kind === 'unchanged') throw new Error('PerpsUnchanged');
  // Only an open or an increase paid by a swap deposit is the order of a route
  const routeRequest = quote.openFromSwap ?? quote.increaseFromSwap;
  if (handoff && !routeRequest) throw new Error('PerpsReviewChanged');
  if (hasBlockingOperation(accountId, { quote })) throw new Error('PerpsOperationPending');

  const { address } = await getPerpsWallet(accountId, true);
  // Recheck after wallet resolution: another account may have claimed this operation ID.
  const concurrent = readExistingOperation(accountId, operationId);

  if (concurrent) return concurrent;
  if (!getIsFuturesAvailable()) throw new Error('PerpsUnsupportedAccount');
  // Another confirmation can have started while resolving the wallet.
  const canRepeatRouteOrder = !handoff && (quote.kind === 'open' || quote.kind === 'increase');
  if (hasBlockingOperation(accountId, { quote }) || !quotes.has(quoteId)
    || (canRepeatRouteOrder && startingRouteOrders.has(`${accountId} ${quote.assetId}`))) {
    throw new Error('PerpsOperationPending');
  }

  const operation: ApiPerpsOperation = {
    id: operationId,
    accountId,
    assetId: quote.assetId,
    kind: quote.kind,
    withdrawToWallet: quote.withdrawToWallet,
    state: 'running',
    stage: 'preparing',
    createdAt: Date.now(),
    withdrawalRequestedAmount: quote.kind === 'reduce' && quote.modify?.depositAmount !== undefined
      ? String(quote.modify.depositAmount)
      : undefined,
    ...(handoff && { routeOperationId: handoff.route.operationId }),
  };
  operations.set(operationId, operation);
  if (canRepeatRouteOrder) {
    // Read with the market already taken, so a route order that starts meanwhile finds it busy
    try {
      if (await hasStoredRouteOrder(accountId, quote.assetId)) throw new Error('PerpsOperationPending');
    } catch (err) {
      operations.delete(operationId);
      throw err;
    }
  }
  quotes.delete(quoteId);
  const swapQuoteId = quote.openFromSwap?.swapQuoteId;
  if (swapQuoteId) {
    // Book refreshes share a reservation that the backend consumes even on a failed build
    for (const [id, other] of quotes) {
      if (other.openFromSwap?.swapQuoteId === swapQuoteId) quotes.delete(id);
    }
  }

  const depositsFromWallet = isPerpsSwapFunding(quote.funding)
    || (quote.funding !== 'balance' && Big(quote.paymentAmount).gt(0));
  let started = false;
  // The order sent nothing: the SDK refused its deposit, or the backend or the venue rejected it
  let isRefused = false;
  let canFollowActivity = false;
  let depositStatus: ApiPerpsExecutePositionResult['depositStatus'] | 'pending';
  let withdrawal: PerpsWithdrawalResult | undefined;
  const draftRecord = makePerpsOrderRecord(operation, quote, address, depositsFromWallet, handoff?.route);
  // Set once stored, right before the order signs
  let record: PerpsOrderRecord | undefined;
  const settled = new Deferred<PerpsOrderRecord>();
  const updateRecord = (update: (current: PerpsOrderRecord) => PerpsOrderRecord) => {
    if (record) record = savePerpsOrderRecord(update(record));
  };

  // The row of the operation in the wallet feed, shown from the moment the wallet's money moves. The backend
  // transport pushes the journal row that replaces it; without that transport nothing would, so none is shown.
  const localActivity = createLocalFuturesActivityTracker({
    quote,
    getIsEnabled: isBackendTransportEnabled,
    show: (activity) => onUpdate?.({ type: 'newLocalActivities', accountId, activities: [activity] }),
  });

  try {
    // A position can change while builder approval is in flight. Read the trading book after it settles.
    const needsBuilderApproval = quote.kind === 'leverage' || isPerpsMarginChange(quote.kind)
      ? undefined : await needsPerpsBuilderApproval(address);
    const snapshot = await getPerpsOrderSnapshot(accountId, 'perpsExecuteReviewedOrder', quote);

    const asset = snapshot.assets.find((a) => a.id === quote.assetId);
    const position = snapshot.positions.find((p) => p.assetId === quote.assetId);

    if (
      !asset
      || snapshot.unavailableDexs.includes(asset.dex)
      || quote.expiresAt < Date.now()
      || (quote.kind === 'open'
        ? !!position
        : !position || Big(position.raw.szi).abs().toFixed() !== quote.previousSize)
      || (position && (position.side !== quote.side
        || (position.raw.leverage.type === 'cross') !== quote.isCross
        || position.raw.leverage.value !== quote.previousLeverage))
      // Margin moved from another device. Funding changes the invested amount by itself
      || (quote.kind === 'reduce' && !quote.isCross && Big(position!.collateral).minus(position!.funding ?? 0)
        .minus(quote.previousCollateral!).plus(quote.previousFunding ?? 0).abs().gt('0.01'))
    ) {
      throw new Error('PerpsQuoteExpired');
    }
    const availability = getPerpsMarketTradingAvailability(asset);

    if (!availability.isAvailable) throw new Error(availability.reason);
    if (quote.wireAssetIndex !== getPerpsWireAssetIndex(asset)) throw new Error('PerpsReviewChanged');

    const { abstractionMode } = snapshot;
    const buildState = getPerpsBuildState(abstractionMode, position);
    if (quote.funding === 'balance') {
      const spendableUsdc = availableOrderBalance(accountId, snapshot.spendableUsdcByDex, asset);
      assertPerpsBalanceCovers(quote, asset, spendableUsdc);
      if (!isPerpsMarginChange(quote.kind)) buildState.intentId = operation.id;
      buildState.spendableUsdc = spendableUsdc;
      operation.reservedBalance = getPerpsBalanceReserve(quote, asset);
    }
    if (quote.kind === 'open' && depositsFromWallet && abstractionMode === 'default') {
      const { canSwitchToUnified, spendableUsdcByDex } = snapshot;
      // Every book read has a spendable amount, including zero for non-USDC books
      if (canSwitchToUnified === undefined
        || (canSwitchToUnified && snapshot.assets.some(({ dex }) => typeof spendableUsdcByDex?.[dex] !== 'string'))) {
        throw new Error('PerpsIncompleteData');
      }
      buildState.canSwitchToUnified = canSwitchToUnified;
    }

    // Past the reviewed worst price the order would not fill; before it, the build's limit keeps to that price
    let slippage = quote.slippage;
    const confirmedPrice = confirmedWorstPrice ?? quote.confirmedWorstPrice;
    if (confirmedPrice !== undefined && (handoff || (quote.kind === 'open' && quote.spendBudget))) {
      let cap = readPositiveDecimal(confirmedPrice);
      if (!cap || !quote.worstPrice || !quote.referencePrice) throw new Error('PerpsReviewChanged');
      const isBuy = quote.side === 'long';
      const kept = quote.confirmedWorstPrice;
      if (kept && (isBuy ? cap.gt(kept) : cap.lt(kept))) cap = Big(kept);
      if (isBuy ? cap.lt(quote.worstPrice) : cap.gt(quote.worstPrice)) {
        const room = cap.div(quote.referencePrice).minus(1).times(isBuy ? 1 : -1);
        if (!room.gt(0)) throw new Error('PerpsReviewChanged');
        // The build sizes at the refreshed book price, but may spend only the slippage left by the confirmation.
        slippage = room.prec(15, Big.roundDown).toNumber();
        quote.worstPrice = cap.toFixed();
      }
    }
    const buildAsset = quote.worstPrice ? await readPerpsOrderAsset(asset, snapshot.assetsFetchedAt) : asset;
    const buildSlippage = getPerpsBuildSlippage(quote, buildAsset);
    for (const request of [
      quote.open, quote.openFromBalance, quote.openFromSwap,
      quote.modify, quote.close, quote.increaseFromSwap,
    ]) {
      if (!request) continue;
      request.needsBuilderApproval = needsBuilderApproval;
      request.buildState = buildState;
      if (buildSlippage === undefined) continue;
      // The slippage left to a reduction is counted from the mid, so its build prices the limit from the mid too
      const reducing = quote.kind === 'reduce';
      const price = reducing ? buildAsset.context.midPx ?? buildAsset.context.markPx : quote.referencePrice;
      if (!price || !readPositiveDecimal(price)) throw new Error('PerpsReviewChanged');
      request.price = price;
      request.slippage = reducing ? buildSlippage : slippage;
    }

    const marginRequest = isPerpsMarginChange(quote.kind)
      ? buildMarginChangeRequest(
        address, asset, Big(quote.collateral).minus(quote.previousCollateral!).toFixed(), position, snapshot,
      ) : undefined;
    if (marginRequest) {
      const latest = await estimateMarginChange(marginRequest, depositsFromWallet);
      if (quote.marginTopUp?.address !== address || quote.marginTopUp.abstractionMode !== abstractionMode
        || (!depositsFromWallet && quote.marginTopUp.maxMarginAmount !== latest.maxMarginAmount)
        || quote.entryPrice !== (position?.raw.entryPx ?? undefined)
        || quote.previousCollateral !== position?.collateral
        || quote.liquidationPrice !== latest.liquidationPriceBefore
        || quote.estimatedLiquidationPrice !== latest.liquidationPrice) {
        throw new Error('PerpsReviewChanged');
      }
    }

    if (draftRecord) record = await startPerpsOrderRecord(draftRecord, settled.promise);
    // The record is what goes on with a route order once its order is built, so that order needs it stored
    if ((marginRequest || handoff) && !record) throw new Error('PerpsUnavailable');
    if (handoff && routeRequest) routeRequest.operation = handoff.claim;

    const hooks = {
      // The swap of a route is done by now, and its review set no limit on the deposit of an increase. A fee that moved
      // after this quote must not leave the user with the swapped coin and no increase
      networkFeeLimit: handoff && quote.increaseFromSwap ? undefined : quote.networkFeeLimit,
      reviewExpiresAt: quote.expiresAt,
      beforeSigning: handoff?.beforeSigning,
      onOriginFeeExceeded: (fee: bigint) => {
        if (quote.swapDeposit) {
          lastOriginFee = { accountId, tokenId: quote.swapDeposit.tokenId, fee,
            expiresAt: Date.now() + PERPS_QUOTE_TTL_MS };
        }
      },
      validateBuild: (
        build: Parameters<typeof validatePerpsReviewedBuild>[2] & {
          activityId?: string;
          positionId?: string;
          approveBuilderFee?: unknown;
          swapDeposit?: ApiPerpsSwapDeposit;
        },
      ) => {
        // A deposit can be broadcast before execute answers. Require the approval here, before signing anything.
        if (Boolean(needsBuilderApproval) !== Boolean(build.approveBuilderFee)) {
          throw new Error('PerpsReviewChanged');
        }
        validatePerpsReviewedBuild(quote, buildAsset, build);
        localActivity.setBuild(build);
        // The switch changes the whole account, so this read has to agree that nothing it holds could be affected.
        if (build.setAbstraction && !snapshot.canSwitchToUnified) {
          throw new Error('PerpsReviewChanged');
        }

        const orders = build.action?.orders;
        if (Array.isArray(orders) && typeof orders[0]?.s === 'string') operation.submittedOrderSize = orders[0].s;

        const swap = build.swapDeposit;
        if (swap?.correlationId && swap.depositAddress) {
          operation.swapDeposit = {
            source: swap.source,
            correlationId: swap.correlationId,
            depositAddress: swap.depositAddress,
            ...(swap.depositMemo ? { depositMemo: swap.depositMemo } : {}),
          };
        }

        const { activityId } = build;
        // Balance orders have no long operation. Keep the exact activity ID before sending the signed order.
        if (activityId && !draftRecord && quote.kind !== 'close') operation.activityId = activityId;
        // The wallet sends the origin amount of the live quote, which the reviewed one only bounds
        const sentAmount = swap?.amountIn;
        const submittedSize = operation.submittedOrderSize;
        if (activityId || sentAmount || submittedSize) {
          updateRecord(({ order, ...current }) => ({
            ...current,
            order: {
              ...order,
              ...(activityId ? { activityId } : undefined),
              ...(submittedSize ? { submittedSize } : undefined),
              ...(sentAmount && order.deposit ? { deposit: { ...order.deposit, amount: sentAmount } } : undefined),
            },
          }));
        }
      },
      onSubmitting: () => {
        started = true;
        operation.stage = depositsFromWallet ? 'deposit' : 'trade';

        publishOperation(operation);
        handoff?.onAccepted();
      },
      onDepositPending: () => {
        depositStatus = 'pending';
      },
      onDeposit: (hash: string) => {
        const refreshChain = quote.swapDeposit && getIsSupportedChain(quote.swapDeposit.blockchain)
          ? quote.swapDeposit.blockchain
          : 'arbitrum';

        balanceRefreshRequests.runCallbacks(accountId, refreshChain);
        operation.depositTxHash = hash;
        operation.depositChain = refreshChain;
        operation.stage = 'trade';

        publishOperation(operation);
        localActivity.onDeposit(hash, operation.swapDeposit);
        updateRecord((current) => setOperationStep(setOperationStep({
          ...current,
          order: { ...current.order, deposit: current.order.deposit && { ...current.order.deposit, txHash: hash } },
        }, 'deposit', 'done'), 'trade', 'running'));
      },
      onTrade: (result: Partial<ApiPerpsExecutePositionResult>) => {
        if (result.depositStatus) depositStatus = result.depositStatus;
        operation.orderId = result.oid ?? operation.orderId;
        operation.orderStatus = result.status ?? operation.orderStatus;
        const isFilled = result.status === 'filled';
        const fill = readPerpsFill(result.filledSize ?? operation.filledSize,
          isFilled ? operation.submittedOrderSize : undefined);
        operation.filledSize = fill.filledSize;

        if (operation.filledSize && isFilled) {
          operation.positionSize = getPerpsResultingPositionSize(quote, operation.filledSize);
          // A withdrawal can outlive this session, so the trade and its first completed update carry the partial fill
          if (fill.isPartialFill) operation.error = 'PerpsPartialFill';
        }

        operation.averagePrice = result.avgPrice ?? operation.averagePrice;
        // A withdrawal that follows must not leave this record blocking the next order
        const isFilledExit = (quote.kind === 'close' || quote.kind === 'reduce') && isFilled;
        if (isFilledExit) {
          operation.state = 'completed';
          operation.stage = quote.withdrawToWallet === false ? 'finished' : 'withdrawal';
        }

        if (!isFilledExit || quote.withdrawToWallet !== false) publishOperation(operation);
        updateRecord((current) => {
          const updated = {
            ...current,
            order: { ...current.order, result: omitUndefined({
              orderId: operation.orderId, ...fill, averagePrice: operation.averagePrice,
            }) },
          };
          return isFilledExit ? setOperationStep(updated, 'trade', 'done') : updated;
        });
      },
      onWithdrawal: (amount: string) => {
        operation.stage = 'withdrawal';
        operation.withdrawalAmount = amount;

        publishOperation(operation);
        localActivity.onWithdrawal(amount, operation.orderId);
        updateRecord((current) => setOperationStep(setOperationStep(
          { ...current, order: { ...current.order, withdrawalAmount: amount } }, 'trade', 'done',
        ), 'withdrawal', 'running'));
      },
      onWithdrawalResult: (result: PerpsWithdrawalResult) => {
        withdrawal = result;
        if (!result.isSubmitted || result.isRejected) localActivity.onWithdrawalSettled(result.error);
      },
    };
    if (quote.close) {
      const failure = await executePerpsClosePosition(accountId, enclaveToken, {
        ...quote.close, withdrawToWallet: quote.withdrawToWallet,
      }, hooks);

      if (failure) {
        isRefused = failure.error.startsWith('error:');
        throw new Error(failure.error);
      }
      // The close order filled. Proceeds the backend did not withdraw stay on the HyperCore balance, as for a reduce.
      operation.state = 'completed';
    } else {
      let result;
      if (marginRequest) {
        const swap = quote.increaseFromSwap;
        if (swap) {
          marginRequest.fundingSource = swap.fundingSource;
          marginRequest.from = swap.from;
          marginRequest.fromAddress = swap.fromAddress;
          marginRequest.swapQuoteId = swap.swapQuoteId;
        } else if (depositsFromWallet) {
          marginRequest.fundingSource = 'bridge';
        }
        result = await executePerpsMarginTopUp(accountId, enclaveToken, marginRequest, quote.swapDeposit, {
          ...hooks,
          async validateBuild(build) {
            hooks.validateBuild(build);
            operation.activityId = build.activityId;
            // Recover a lost execute response by activity ID even after an immediate restart.
            record = await saveOperation({ ...record!, order: { ...record!.order, activityId: build.activityId } });
          },
        });
      } else if (quote.increaseFromSwap) {
        const origin = quote.swapDeposit;

        if (!origin || !getIsSupportedChain(origin.blockchain)) throw new Error('PerpsIncompleteData');

        result = await executePerpsIncreaseFromSwap(
          accountId, enclaveToken, quote.increaseFromSwap, {
            chain: origin.blockchain,
            decimals: origin.decimals,
            contract: origin.contract,
            reviewedAmountIn: origin.amountIn,
            reviewedAmountOut: origin.amountOut,
          }, hooks,
        );
      } else if (quote.openFromSwap) {
        const origin = quote.swapDeposit;

        if (!origin || !getIsSupportedChain(origin.blockchain)) throw new Error('PerpsIncompleteData');

        result = await executePerpsOpenFromSwap(accountId, enclaveToken, quote.openFromSwap, {
          chain: origin.blockchain,
          decimals: origin.decimals,
          contract: origin.contract,
          reviewedAmountIn: origin.amountIn,
          reviewedAmountOut: origin.amountOut,
        }, hooks);
      } else if (quote.openFromBalance) {
        result = await executePerpsOpenPositionFromBalance(accountId, enclaveToken, quote.openFromBalance, hooks);
      } else if (quote.open) {
        result = await executePerpsOpenPosition(accountId, enclaveToken, quote.open, hooks);
      } else {
        result = await executePerpsModifyPosition(accountId, enclaveToken, quote.modify!, hooks,
          quote.funding === 'balance' && quote.kind === 'leverage' ? quote.paymentAmount : undefined);
      }

      if ('error' in result) {
        // A reduce whose close order ended unfilled without the venue's error may still have filled
        isRefused = quote.kind !== 'reduce' || result.error.startsWith('error:');
        const isUsdcShort = result.error === 'InsufficientBalance' && depositsFromWallet
          && !isPerpsSwapFunding(quote.funding);
        throw new Error(isUsdcShort ? 'PerpsInsufficientUsdc' : result.error);
      }
      // A reduce already reported this fill before requesting its withdrawal signature.
      if (quote.kind !== 'reduce' || operation.orderStatus !== 'filled') hooks.onTrade(result);

      if (result.status.startsWith('error:')) throw new Error(result.status);

      if (marginRequest) {
        operation.state = result.status === 'ok' ? 'completed' : 'running';
      } else {
        operation.state = result.status === 'filled' || (quote.kind === 'leverage' && result.status === 'ok')
          ? 'completed'
          : 'unknown';
        canFollowActivity = true;
      }
    }

    if (operation.state !== 'unknown') {
      operation.stage = 'finished';
      localActivity.onFinished(operation.state === 'completed');
    }
  } catch (error) {
    handoff?.onFailed(error);
    const rejected = operation.orderStatus?.startsWith('error:') === true;

    operation.error = rejected ? getPerpsOrderError(operation.orderStatus!)
      : error instanceof Error ? error.message : String(error);

    if (isRejectedExchangeSignature(operation)) {
      operation.error = `PerpsOrderRejected: ${operation.error}`;
      isRefused = true;
    }
    // The backend gives this answer before it sends an order paid from the Futures balance. A repeated request
    // of a close or a reduce can get it after the first one traded.
    const isBalanceOrderOutdated = quote.funding === 'balance'
      && error instanceof ApiServerError && error.message === 'PerpsReviewChanged';
    if (rejected || isPerpsVenueRejection(error) || isPerpsRegionRefusal(operation.error) || isBalanceOrderOutdated
      || (isPerpsMarginChange(quote.kind) && (operation.error.includes('PerpsReviewChanged')
        || (error instanceof ApiServerError && error.statusCode === 400)))) isRefused = true;
    if (started && !isRefused) {
      operation.state = 'unknown';
      // The backend has not taken an order whose request it refused, whatever the reason
      canFollowActivity = !(error instanceof ApiServerError)
        || classifyFetchFailure(error.statusCode) === 'retryable';
    } else {
      operation.state = 'failed';
      if (started) operation.stage = 'finished';
      localActivity.onFailed();
    }

    logDebugError('perpsExecuteReviewedOrder', operation.kind, operation.state, operation.error, operation.orderStatus);
  } finally {
    if (!isPerpsMarginChange(quote.kind) || depositsFromWallet) {
      balanceRefreshRequests.runCallbacks(accountId, 'arbitrum');
    }

    if (started) requestPerpsPositionsRefresh(accountId);

    const settledRecord = record && await settlePerpsOrderRecord(record, operation, {
      isStarted: started, isRefused, withdrawal, depositStatus,
    });

    if (withdrawal?.error) {
      operation.stage = 'withdrawal';
      operation.state = withdrawal.isSubmitted && !withdrawal.isRejected ? 'unknown' : 'partial';
    }
    if (canFollowActivity && operation.state === 'unknown' && !record && isPerpsOrderFollowable(operation)) {
      operation.state = 'running';
      operation.error = undefined;
      void followPerpsActivity(operation, address);
    }
    // An order that goes on being followed reports as running, so the way this run ended is never reported for it
    if (settledRecord?.state !== 'waiting') publishOperation(operation);
    if (settledRecord) finishPerpsOrderRun(settled, settledRecord);
  }

  // A recorded order still followed reports as running
  return copyOperation(operations.get(operation.id) ?? operation);
}

/**
 * Restores a saved operation into this process. An order recorded as a long operation takes the state of its record,
 * whose run continues it. Without a record, an interruption is no evidence that the order was rejected.
 */
export async function perpsReconcileOperation(
  accountId: string,
  saved: ApiPerpsOperation,
): Promise<ApiPerpsOperation> {
  if (saved.accountId !== accountId) throw new Error('PerpsInvalidOperation');

  const { address } = await getPerpsWallet(accountId);

  // Check the live operation after the storage read: another window can start a retry while it is pending.
  const record = await readPerpsOrderRecord(saved);
  const existing = operations.get(saved.id);
  if (existing && (existing.accountId !== accountId || existing.assetId !== saved.assetId
    || existing.kind !== saved.kind)) throw new Error('PerpsInvalidOperation');
  // A filled exit can still be sending its withdrawal. Mirroring its journal would replace the live operation.
  if (existing && sendingOrderIds.has(saved.id)) return copyOperation(existing);
  if (existing?.state === 'running') {
    // A recorded order waiting on the backend is checked again
    if (record?.state === 'waiting' && !isOperationRunning(saved.id)) {
      resumePerpsOrder(record).catch((error: unknown) => logDebugError('resumePerpsOrder', error));
    }
    return copyOperation(existing);
  }

  if (record?.accountId === accountId && record.order.assetId === saved.assetId && record.order.kind === saved.kind) {
    // A client without the operations list still gets the order followed to its end
    if (record.state === 'running' || record.state === 'waiting') {
      resumePerpsOrder(record).catch((error: unknown) => logDebugError('resumePerpsOrder', error));
    }
    if (existing?.state === 'partial' && record.state === 'needsAuthorization') return copyOperation(existing);
    return mirrorPerpsOrder(record, false, saved);
  }

  const operation = existing ?? { ...saved, canCloseOtherMarkets: undefined };
  // Some clients restore a running order as unknown without an error.
  const isInterrupted = operation.state === 'running' || (operation.state === 'unknown'
    && (!operation.error || operation.error === 'PerpsExecutionUnknown'));
  if (isInterrupted && isPerpsOrderFollowable(operation)) {
    // Holds the next order while the status is read
    operation.state = 'running';
    operation.error = undefined;
    operations.set(operation.id, operation);
    if (!await readPerpsActivityResult(operation, address)) void followPerpsActivity(operation, address);
    requestPerpsPositionsRefresh(accountId);
    return copyOperation(operation);
  }
  // A margin change is recorded before it signs, and its record goes only once it ended: a day later or when dismissed
  if (!record && isPerpsMarginChange(operation.kind) && ['running', 'unknown'].includes(operation.state)) {
    if (!existing && isInterrupted && !operation.activityId && (!operation.stage || operation.stage === 'preparing')
      && Date.now() - operation.createdAt < FINISHED_RETENTION) {
      operation.state = 'failed';
      operation.error = 'PerpsQuoteExpired';
    } else {
      operation.state = 'unknown';
      operation.stage = 'finished';
    }
  }
  if (operation.state === 'running' || (!existing && isPerpsWithdrawalInProgress(operation))) {
    operation.state = 'unknown';
  }
  if (operation.state === 'unknown' && isPerpsOrderFollowable(operation)) {
    await readPerpsActivityResult(operation, address);
  }
  operations.set(operation.id, operation);
  return copyOperation(operation);
}

/**
 * Keeps a sent order running while its outcome is unknown, reserving its market and balance.
 * It goes on after `destroyPerpsTrading`, since the extension worker outlives its popup and still holds the order.
 */
async function followPerpsActivity(operation: ApiPerpsOperation, address: string) {
  followedOrders.add(operation);
  for (;;) {
    // Slow down after the usual trade window. Only a journal answer can release the reserve.
    const slow = Date.now() >= operation.createdAt + PERPS_TRADE_WINDOW_MS;
    const [focused, idle] = periodToMs(PERPS_ORDER_FOLLOW_INTERVAL);
    await focusAwareDelay(slow ? idle : focused, idle);
    // A failed storage read tells us nothing about the owner. Never poll a removed or replaced wallet.
    const stored = await withTimeout(fetchMaybeStoredAccount(operation.accountId).then((account) => ({ account })),
      MINUTE, undefined);
    if (!stored) continue;
    if (stored.account?.byChain[PERPS_CCTP_DEPOSIT_CHAIN]?.address !== address) {
      followedOrders.delete(operation);
      operations.delete(operation.id);
      return;
    }
    if (await readPerpsActivityResult(operation, address)) break;
  }
  followedOrders.delete(operation);
  publishOperation(operation);
  requestPerpsPositionsRefresh(operation.accountId);
}

/** Applies the backend's answer to the order. Returns whether nothing more is to be learned about it. */
async function readPerpsActivityResult(operation: ApiPerpsOperation, address: string) {
  const read = perpsCheckActivityStatus(address, operation.activityId!);
  const result = operation.state === 'running'
    ? await withTimeout(read, MINUTE, undefined)
    : await read.catch(() => undefined);
  if (result?.activityStatus === 'completed'
    && (result.status === 'filled' || (operation.kind === 'leverage' && result.status === 'ok'))) {
    const fill = readPerpsFill(result.filledSize, operation.submittedOrderSize);
    operation.state = 'completed';
    operation.stage = 'finished';
    operation.orderId = result.oid ?? operation.orderId;
    operation.orderStatus = result.status;
    operation.averagePrice = result.avgPrice ?? operation.averagePrice;
    operation.filledSize = fill.filledSize ?? operation.filledSize;
    operation.error = fill.isPartialFill ? 'PerpsPartialFill' : undefined;
    return true;
  }
  if (result?.activityStatus === 'failed' && result.status?.startsWith('error:')) {
    operation.state = 'failed';
    operation.stage = 'finished';
    operation.orderStatus = result.status;
    operation.error = getPerpsOrderError(result.status);
    return true;
  }
  const isEnded = result?.activityStatus === 'completed' || result?.activityStatus === 'failed';
  const neverStarted = result?.activityStatus === 'inited' && Date.now() - operation.createdAt >= PERPS_TRADE_WINDOW_MS;
  if (!isEnded && !neverStarted) return false;
  // Another check may have settled the order meanwhile
  if (operation.state === 'running') operation.state = 'unknown';
  return true;
}

type PerpsOrderRecord = ApiPerpsOrderOperation;
type PerpsOrderStep = PerpsOrderRecord['steps'][number]['id'];
type PerpsWithdrawalResult = Parameters<NonNullable<PerpsExecutionHooks['onWithdrawalResult']>>[0];

// A signature fails with this once the authorization has expired
const INVALID_PASSWORD: string = ApiCommonError.InvalidPassword;
// A resumed order follows the backend this long before it waits; the next resume checks again
const PERPS_ORDER_FOLLOW_WAIT_MS = PERPS_SWAP_DEPOSIT_EXECUTE_TIMEOUT_MS;
// The backend gives up on a deposit well before this, so an activity it never took up by then never places the order
const PERPS_ORDER_ABANDON_MS = 3 * PERPS_SWAP_DEPOSIT_EXECUTE_TIMEOUT_MS;
// A hidden app checks a followed order rarely, and at once when it is shown again
const PERPS_ORDER_FOLLOW_INTERVAL = { focused: PERPS_ACTIVITY_STATUS_POLL_INTERVAL_MS, notFocused: MINUTE };
const LEGACY_FOLLOWED_ORDER_ERRORS = ['The order did not go through.', 'The backend did not take up the order.'];
/** Records whose order this process is sending; the send goes on whatever the record says, so it can't be stopped */
const sendingOrderIds = new Set<string>();

/**
 * The long operation of an order that moves funds between the wallet and the Futures balance: one paid by a deposit
 * from the wallet, or a reduce or close whose proceeds go to the wallet. A standalone margin change also needs
 * a record so an uncertain submission can be followed by activity ID.
 */
function makePerpsOrderRecord(
  operation: ApiPerpsOperation, quote: ApiPerpsQuote, address: string, depositsFromWallet: boolean,
  route?: ApiPerpsOrderRoute,
): PerpsOrderRecord | undefined {
  const shouldWithdraw = quote.kind === 'reduce' || (quote.kind === 'close' && quote.withdrawToWallet !== false);
  const isMarginChange = isPerpsMarginChange(quote.kind);
  if (!depositsFromWallet && !shouldWithdraw && !isMarginChange) return undefined;
  const swap = isPerpsSwapFunding(quote.funding) ? quote.swapDeposit : undefined;
  const amount = depositsFromWallet || isMarginChange
    ? swap?.amountOut ?? Big(quote.paymentAmount).minus(quote.bridgeFee || '0').toFixed()
    : quote.estimatedReceiveAmount ?? '0';
  const deposit: PerpsOrderRecord['order']['deposit'] = !depositsFromWallet ? undefined : swap ? {
    fundingSource: isPerpsSwapFunding(quote.funding) ? quote.funding : undefined,
    tokenId: makeSwapOriginTokenId(swap), symbol: swap.symbol, amount: swap.amountIn,
  } : {
    fundingSource: 'bridge',
    tokenId: ARBITRUM_USDC_MAINNET.tokenId, symbol: ARBITRUM_USDC_MAINNET.symbol, amount: quote.paymentAmount,
  };
  const steps: PerpsOrderStep[] = depositsFromWallet ? ['deposit', 'trade']
    : isMarginChange ? ['trade'] : ['trade', 'withdrawal'];
  return {
    id: operation.id,
    kind: 'perpsOrder',
    accountId: operation.accountId,
    state: 'running',
    steps: steps.map((id, index) => ({ id, state: index === 0 ? 'running' : 'pending' })),
    createdAt: operation.createdAt,
    updatedAt: operation.createdAt,
    order: omitUndefined({
      kind: quote.kind as ApiPerpsOperation['kind'],
      assetId: quote.assetId,
      side: quote.side,
      leverage: quote.leverage,
      address,
      amount,
      spendBudget: quote.spendBudget,
      deposit,
      withdrawalRequestedAmount: operation.withdrawalRequestedAmount,
      reducedCollateral: quote.kind === 'reduce' && quote.previousCollateral
        ? Big(quote.previousCollateral).minus(quote.collateral).toFixed() : undefined,
      route,
    }),
  };
}

/** The wallet's ID of the origin token, as the wallet lists it */
function makeSwapOriginTokenId(swap: NonNullable<ApiPerpsQuote['swapDeposit']>) {
  try {
    return buildTokenId(swap.blockchain, swap.contract);
  } catch {
    return swap.tokenId;
  }
}

/**
 * Stores the record before the order signs, so a restart finds it, and holds it as running until `settled`, so a
 * resume waits for this run. Undefined when it can't be stored, as the order goes on regardless.
 */
async function startPerpsOrderRecord(record: PerpsOrderRecord, settled: Promise<PerpsOrderRecord>) {
  try {
    const stored = await saveOperation(record, true);
    trackPerpsOrderRun(stored, settled);
    return stored;
  } catch (error) {
    logDebugError('startPerpsOrderRecord', error);
    return undefined;
  }
}

function trackPerpsOrderRun(record: PerpsOrderRecord, settled: Promise<PerpsOrderRecord>) {
  void startOperationRun(record, () => settled, (latest) => Promise.resolve(latest));
  sendingOrderIds.add(record.id);
}

/** Ends the run that sent the order, whose record stays as `settled` says; a deposit still out is followed from here */
function finishPerpsOrderRun(settled: Deferred<PerpsOrderRecord>, record: PerpsOrderRecord) {
  sendingOrderIds.delete(record.id);
  settled.resolve(record);
  if (record.state !== 'waiting') return;
  mirrorPerpsOrder(record, true);
  resumePerpsOrder(record).catch((error: unknown) => logDebugError('resumePerpsOrder', error));
}

/** The long operation of a withdrawal of the Futures balance to the wallet */
function makePerpsWithdrawalRecord(
  operation: ApiPerpsOperation, quote: ApiPerpsBalanceWithdrawalQuote, address: string,
): PerpsOrderRecord {
  return {
    id: operation.id,
    kind: 'perpsOrder',
    accountId: operation.accountId,
    state: 'running',
    steps: [{ id: 'withdrawal', state: 'running' }],
    createdAt: operation.createdAt,
    updatedAt: operation.createdAt,
    order: {
      kind: 'withdraw',
      assetId: operation.assetId,
      address,
      amount: quote.receiveAmount,
      withdrawalAmount: quote.amount,
    },
  };
}

/** Saves run in the order they are asked for; one that fails leaves the stored record a step behind */
function savePerpsOrderRecord(record: PerpsOrderRecord) {
  saveOperation(record).catch((error: unknown) => {
    logDebugError('savePerpsOrderRecord', error);
  });
  return record;
}

/** Where the order this process sent ended. One that sent nothing leaves no record. */
async function settlePerpsOrderRecord(
  record: PerpsOrderRecord,
  operation: ApiPerpsOperation,
  outcome: {
    isStarted: boolean;
    isRefused: boolean;
    withdrawal?: PerpsWithdrawalResult;
    depositStatus?: ApiPerpsExecutePositionResult['depositStatus'] | 'pending';
  },
): Promise<PerpsOrderRecord> {
  try {
    if (!outcome.isStarted) return await forgetPerpsOrderRecord(record, operation.error);
    const reason = operation.error ?? '';
    if (operation.state === 'completed') {
      const { withdrawal } = outcome;
      if (!withdrawal?.error) return await completePerpsOrderRecord(record);
      // A withdrawal that moved nothing can be signed again, once the user authorizes it
      if (!withdrawal.isSubmitted || withdrawal.isRejected) {
        return await requestOperationAuthorization(setOperationStep(record, 'trade', 'done'), 'withdrawal');
      }
      return await stopOperation(record, 'needsAttention', 'withdrawal_uncertain', withdrawal.error, 'withdrawal');
    }
    if (isPerpsMarginChange(record.order.kind) && !record.order.deposit && !outcome.isRefused) {
      return await startOperationWaiting(record);
    }
    if (getOperationStepState(record, 'deposit')) {
      if (record.order.deposit?.txHash || outcome.depositStatus) {
        // Older servers only returned the order result, so keep their behavior when the wallet has a receipt.
        if (outcome.isRefused) {
          const credited = outcome.depositStatus === undefined || outcome.depositStatus === 'credited';
          return await stopFollowingPerpsOrder(record, credited, reason);
        }
        return await (record.order.activityId
          ? startOperationWaiting(record)
          : stopOperation(record, 'needsAttention', 'order_uncertain', reason, 'trade'));
      }
      return await (outcome.isRefused
        ? stopOperation(record, 'failed', 'not_sent', reason, 'deposit')
        : stopOperation(record, 'needsAttention', 'deposit_uncertain', reason, 'deposit'));
    }
    return await (outcome.isRefused
      ? stopOperation(record, 'failed', 'order_failed', reason, 'trade')
      : stopOperation(record, 'needsAttention', 'order_uncertain', reason, 'trade'));
  } catch (error) {
    logDebugError('settlePerpsOrderRecord', error);
    return record;
  }
}

/** Where the withdrawal this process sent ended. One that sent nothing leaves no record. */
async function settlePerpsWithdrawalRecord(
  record: PerpsOrderRecord, operation: ApiPerpsOperation, isStarted: boolean, isRejected: boolean,
): Promise<PerpsOrderRecord> {
  try {
    if (!isStarted) return await forgetPerpsOrderRecord(record, operation.error);
    if (operation.state === 'completed') return await completePerpsOrderRecord(record);
    return await (isRejected
      ? stopOperation(record, 'failed', 'withdrawal_failed', operation.error ?? '', 'withdrawal')
      : stopOperation(record, 'needsAttention', 'withdrawal_uncertain', operation.error ?? '', 'withdrawal'));
  } catch (error) {
    logDebugError('settlePerpsWithdrawalRecord', error);
    return record;
  }
}

// An unreadable size cannot turn a confirmed fill into a failed order that the user could retry
function readPerpsFill(filledSize?: string, submittedSize?: string) {
  const filled = readPositiveDecimal(filledSize);
  const submitted = readPositiveDecimal(submittedSize);
  return {
    filledSize: filled ? filledSize : undefined,
    isPartialFill: filled && submitted && filled.lt(submitted) ? true as const : undefined,
  };
}

/** The most a resumed withdrawal may send. An order that filled in part freed that part of what it asked for */
function getPerpsWithdrawalLimit(
  { withdrawalAmount, withdrawalRequestedAmount, submittedSize, result }: Pick<PerpsOrderRecord['order'],
    'withdrawalAmount' | 'withdrawalRequestedAmount' | 'submittedSize' | 'result'>,
) {
  if (withdrawalAmount !== undefined || withdrawalRequestedAmount === undefined) return withdrawalAmount;
  const { filledSize, isPartialFill } = readPerpsFill(result?.filledSize, submittedSize);
  return isPartialFill
    ? Big(withdrawalRequestedAmount).mul(filledSize!).div(submittedSize!).round(6, Big.roundDown).toFixed()
    : withdrawalRequestedAmount;
}

function completePerpsOrderRecord(record: PerpsOrderRecord) {
  return saveOperation({
    ...record, state: 'completed', steps: record.steps.map((step) => ({ ...step, state: 'done' })),
  });
}

/**
 * Continues an order this or an earlier session recorded, from the step that stopped. A deposit-funded order follows
 * the backend, which places it once the deposit is credited. A withdrawal that moved nothing signs with
 * `enclaveToken`, or waits for one. A step the app stopped while sending is never sent again.
 */
export function resumePerpsOrder(record: PerpsOrderRecord, enclaveToken?: string): Promise<PerpsOrderRecord> {
  return resumeOperationRun(record, enclaveToken, continuePerpsOrder, recoverPerpsOrder);
}

/** A run that signs or sends can't be stopped; following the backend can */
export function isPerpsOrderSigning(record: PerpsOrderRecord) {
  const isFollowingBackend = getOperationStepState(record, 'deposit') === 'done'
    && getOperationStepState(record, 'trade') === 'running';
  if (isFollowingBackend) return false;
  return sendingOrderIds.has(record.id)
    || (isOperationRunning(record.id) && record.steps.some(({ state }) => state === 'running'));
}

/** A dismissed order stops holding the next one. A run still sending it settles its `ApiPerpsOperation` itself. */
export function releaseDismissedPerpsOrder(record: PerpsOrderRecord) {
  const state = operations.get(record.id)?.state;
  const isHeld = state === 'running' || (state === 'unknown' && isPerpsMarginChange(record.order.kind));
  if (sendingOrderIds.has(record.id) || !isHeld) return;
  mirrorPerpsOrder(record, true);
}

async function continuePerpsOrder(record: PerpsOrderRecord): Promise<PerpsOrderRecord> {
  mirrorPerpsOrder(record, true);
  const result = await followPerpsOrder(record);
  settleResumedPerpsOrder(result);
  return result;
}

async function recoverPerpsOrder(record: PerpsOrderRecord, error: unknown) {
  const step = record.steps.find(({ state }) => state === 'running')?.id ?? 'trade';
  const code = step === 'deposit' ? 'deposit_uncertain' : step === 'withdrawal' ? 'withdrawal_uncertain'
    : getOperationStepState(record, 'deposit') ? 'order_failed' : 'order_uncertain';
  const result = await stopOperation(record, 'needsAttention', code, error, step);
  settleResumedPerpsOrder(result);
  return result;
}

function settleResumedPerpsOrder(record: PerpsOrderRecord) {
  mirrorPerpsOrder(record, true);
  if (record.state === 'running' || record.state === 'waiting') return;
  if (!isPerpsMarginChange(record.order.kind)) balanceRefreshRequests.runCallbacks(record.accountId, 'arbitrum');
  requestPerpsPositionsRefresh(record.accountId);
}

function followPerpsOrder(record: PerpsOrderRecord): Promise<PerpsOrderRecord> {
  if (isPerpsMarginChange(record.order.kind)) {
    if (!record.order.activityId) return stopOperation(record, 'failed', 'not_sent', 'PerpsOrderNotPlaced', 'trade');
    return followPerpsOrderActivity(record);
  }
  if (getOperationStepState(record, 'deposit') && getOperationStepState(record, 'trade') !== 'done') {
    return followPerpsOrderActivity(record);
  }
  if (getOperationStepState(record, 'trade') === 'running') {
    return stopOperation(record, 'needsAttention', 'order_uncertain',
      'The app stopped while sending the order.', 'trade');
  }
  const withdrawal = getOperationStepState(record, 'withdrawal');
  if (withdrawal === 'running') {
    return stopOperation(record, 'needsAttention', 'withdrawal_uncertain',
      'The app stopped while sending the withdrawal.', 'withdrawal');
  }
  if (withdrawal && withdrawal !== 'done') {
    return record.order.kind === 'withdraw'
      ? stopOperation(record, 'needsAttention', 'withdrawal_failed', 'The withdrawal was not sent.', 'withdrawal')
      : withdrawPerpsOrderProceeds(record);
  }
  return completePerpsOrderRecord(record);
}

/**
 * Follows the backend activity, which places the order once the deposit is credited. Without it, or once the backend
 * gives up, a deposit that may have left is only found in wallet activity and the Futures balance.
 */
async function followPerpsOrderActivity(record: PerpsOrderRecord): Promise<PerpsOrderRecord> {
  const { order } = record;
  const isDeposited = getOperationStepState(record, 'deposit') === 'done';
  if (!order.activityId) {
    return stopOperation(record, 'needsAttention', 'deposit_uncertain', 'The deposit is not followed.', 'deposit');
  }
  const deadline = Date.now() + PERPS_ORDER_FOLLOW_WAIT_MS;
  for (;;) {
    const current = await readLatestOperation(record);
    // A record the user removed is as good as cancelled, and must not hold the next order
    if (!current) return { ...record, state: 'cancelled' };
    if (current.state === 'cancelled') return current;
    // A failed read is retried until the deadline
    const status = await perpsCheckActivityStatus(order.address, order.activityId).catch(() => undefined);
    if (status?.activityStatus === 'completed' || status?.activityStatus === 'failed') {
      const isFilled = isPerpsMarginChange(order.kind) ? status.status === 'ok' || !status.status
        : status.status === 'filled' || (order.kind === 'leverage' && status.status === 'ok');
      if (status.activityStatus === 'completed' && isFilled) {
        return completePerpsOrderRecord({
          ...current,
          order: { ...current.order, result: omitUndefined({
            orderId: status.oid, ...readPerpsFill(status.filledSize, current.order.submittedSize),
            averagePrice: status.avgPrice,
          }) },
        });
      }
      const credited = status.depositStatus ? status.depositStatus === 'credited' : isDeposited;
      logDebugError('followPerpsOrderActivity', order.kind, status.activityStatus, status.status);
      return stopFollowingPerpsOrder(current, credited, getFollowedOrderError(status.status));
    }
    if (status?.activityStatus === 'inited' && Date.now() - record.createdAt >= PERPS_ORDER_ABANDON_MS) {
      return stopFollowingPerpsOrder(current, isDeposited, getFollowedOrderError());
    }
    if (Date.now() >= deadline) return startOperationWaiting(current);
    await focusAwareDelay(...periodToMs(PERPS_ORDER_FOLLOW_INTERVAL));
  }
}

function stopFollowingPerpsOrder(record: PerpsOrderRecord, isDeposited: boolean, reason: string) {
  if (isPerpsMarginChange(record.order.kind) && !record.order.deposit) {
    return stopOperation(record, 'failed', 'order_failed', reason, 'trade');
  }
  // A transfer can be refunded after the wallet returned a hash, or credited despite a lost receipt.
  return isDeposited
    ? stopOperation(setOperationStep(record, 'deposit', 'done'), 'needsAttention', 'order_failed', reason, 'trade')
    : stopOperation(setOperationStep(record, 'trade', 'pending'), 'needsAttention', 'deposit_uncertain', reason,
      'deposit');
}

/** The activity can also fail by a timeout or a refund, which is not a rejection by the exchange */
function getFollowedOrderError(status = '') {
  const code = getPerpsOrderError(status);
  return code === 'PerpsOrderRejected' ? 'PerpsOrderNotPlaced' : code;
}

/**
 * Sends the proceeds a filled reduce or close left in the Futures balance to the wallet: at most what the order
 * prepared or a reduce released, while a close without either sweeps what it released. A second failure leaves them
 * there, where a balance withdrawal can send them.
 */
async function withdrawPerpsOrderProceeds(record: PerpsOrderRecord): Promise<PerpsOrderRecord> {
  const { accountId, order } = record;
  const enclaveToken = getOperationAuthorization(record.id);
  if (!enclaveToken) return requestOperationAuthorization(record, 'withdrawal');
  // Another order or balance action may be spending the same balance. This record already holds the next one.
  if (hasBlockingOperation(accountId, { exceptId: record.id })) {
    return requestOperationAuthorization(record, 'withdrawal');
  }
  if (!getIsFuturesAvailable()) {
    return stopOperation(record, 'needsAttention', 'withdrawal_failed', 'PerpsUnsupportedAccount', 'withdrawal');
  }
  const amountUsdc = getPerpsWithdrawalLimit(order);
  if (order.kind === 'reduce' && !(amountUsdc && Big(amountUsdc).gt(PERPS_CCTP_FORWARD_FEE_USDC))) {
    return completePerpsOrderRecord({ ...record, order: { ...order, withdrawalAmount: undefined } });
  }
  let current = await saveOperation(setOperationStep(record, 'withdrawal', 'running'));
  if (current.state !== 'running') return current;
  const request: ApiPerpsBuildWithdrawalRequest = omitUndefined({
    chain: 'hyperliquid' as const,
    address: order.address,
    asset: order.assetId,
    amountUsdc,
  });
  let isSubmitted = false;
  try {
    const build = await perpsBuildWithdrawal(request);
    // With nothing to withdraw, the proceeds stay in the Futures balance
    if (!build.withdraw) {
      return await completePerpsOrderRecord({ ...current, order: { ...order, withdrawalAmount: undefined } });
    }
    const withdraw = validateWithdrawalReview(request, build);
    current = await saveOperation({ ...current, order: { ...current.order, withdrawalAmount: withdraw.amountUsdc } });
    if (current.state !== 'running') return current;
    const result = await perpsWithdrawReleasedMargin(accountId, enclaveToken, withdraw, () => {
      isSubmitted = true;
    });
    forgetOperationAuthorization(record.id);
    if (isPerpsWithdrawalConfirmed(result)) {
      return await completePerpsOrderRecord(current);
    }
    return await stopOperation(current, 'needsAttention', result.withdrawResult?.status.startsWith('error')
      ? 'withdrawal_failed' : 'withdrawal_uncertain', result.withdrawResult?.status ?? '', 'withdrawal');
  } catch (error) {
    if (error instanceof Error && error.message === INVALID_PASSWORD) {
      return requestOperationAuthorization(current, 'withdrawal');
    }
    return stopOperation(current, 'needsAttention', isSubmitted && !isPerpsVenueRejection(error)
      ? 'withdrawal_uncertain' : 'withdrawal_failed', error, 'withdrawal');
  }
}

/**
 * Keeps the `ApiPerpsOperation` of a recorded order that no run of this process sends in step with the record:
 * running while it is followed, and otherwise as the order itself ended.
 */
function mirrorPerpsOrder(
  record: PerpsOrderRecord, shouldPublish: boolean, saved?: ApiPerpsOperation,
): ApiPerpsOperation {
  const previous = operations.get(record.id) ?? saved;
  const isActive = record.state === 'running' || record.state === 'waiting';
  const isTraded = record.state === 'completed' || getOperationStepState(record, 'trade') === 'done';
  const runningStep = record.steps.find(({ state }) => state === 'running')?.id;
  const needsWithdrawal = record.state === 'needsAuthorization'
    && getOperationStepState(record, 'withdrawal') === 'pending';
  const code = record.error?.code;
  const uncertainStep = code === 'withdrawal_uncertain' ? 'withdrawal'
    : code === 'deposit_uncertain' ? 'deposit' : code === 'order_uncertain' ? 'trade' : undefined;
  const message = record.error?.message;
  // A stored record can hold the raw status or an English sentence instead of a code
  const isLegacyError = code === 'order_failed' && message !== undefined
    && (message.startsWith('error:') || LEGACY_FOLLOWED_ORDER_ERRORS.includes(message));
  const error = isLegacyError ? getFollowedOrderError(message) : message;
  const { order } = record;
  // iOS and Android let no order through while a margin change is unknown, unless its stage is finished. The backend
  // no longer applies an abandoned one
  const isReleased = isPerpsMarginChange(order.kind)
    && (record.state === 'cancelled' || Date.now() - record.createdAt >= PERPS_ORDER_ABANDON_MS);
  const tokenChain = order.deposit && getChainByTokenId(order.deposit.tokenId);
  const depositChain = tokenChain && getIsSupportedChain(tokenChain) ? tokenChain : undefined;
  const operation: ApiPerpsOperation = omitUndefined({
    ...previous,
    id: record.id,
    accountId: record.accountId,
    assetId: order.assetId,
    kind: order.kind,
    routeOperationId: order.route?.operationId,
    createdAt: previous?.createdAt ?? record.createdAt,
    state: isActive ? 'running' : needsWithdrawal ? 'partial' : uncertainStep ? 'unknown'
      : isTraded ? 'completed' : 'failed',
    stage: isActive ? runningStep ?? 'trade' : needsWithdrawal ? 'withdrawal'
      : isReleased ? 'finished' : uncertainStep ?? 'finished',
    depositTxHash: order.deposit?.txHash ?? previous?.depositTxHash,
    depositChain: previous?.depositChain ?? depositChain,
    activityId: isPerpsMarginChange(order.kind) ? order.activityId : undefined,
    orderId: order.result?.orderId ?? previous?.orderId,
    filledSize: order.result?.filledSize ?? previous?.filledSize,
    averagePrice: order.result?.averagePrice ?? previous?.averagePrice,
    withdrawalAmount: order.withdrawalAmount ?? previous?.withdrawalAmount,
    withdrawalRequestedAmount: order.withdrawalRequestedAmount ?? previous?.withdrawalRequestedAmount,
    // An order still followed has not failed, whatever the run that sent it reported
    error: isActive ? undefined
      : error ?? (order.result?.isPartialFill ? 'PerpsPartialFill' : undefined),
  });
  operations.set(record.id, operation);
  if (shouldPublish) publishOperation(operation);
  return copyOperation(operation);
}

/** A margin change relies on the stored activity ID to resolve an interrupted submission. */
async function readPerpsOrderRecord({ id, kind }: ApiPerpsOperation) {
  try {
    const stored = await readOperation(id);
    return stored?.kind === 'perpsOrder' ? stored : undefined;
  } catch (error) {
    if (isPerpsMarginChange(kind)) throw error;
    logDebugError('readPerpsOrderRecord', error);
    return undefined;
  }
}

async function withPerpsBalanceLock<T>(accountId: string, run: (address: string) => Promise<T>): Promise<T> {
  const { address } = await getPerpsWallet(accountId, true);

  if (hasBlockingOperation(accountId)) throw new Error('PerpsOperationPending');

  balanceAccountIds.add(accountId);

  try {
    return await run(address);
  } finally {
    balanceAccountIds.delete(accountId);
  }
}

function assertBalanceDepositEnabled() {
  if (!getIsFuturesAvailable()) throw new Error('PerpsUnavailable');
}

/**
 * A review of crediting `amount` USDC to the account's unified Futures Balance, paid with `asset`.
 * An Arbitrum USDC quote can be submitted at once. Another asset's quote is a preview without `id`:
 * request it again with `isFirm` right before authorization, which asks the provider for its deposit address.
 */
export function perpsPrepareBalanceDeposit(
  accountId: string, amount: string, asset: ApiPerpsDepositPaymentAsset, isFirm: boolean,
): Promise<ApiPerpsBalanceDepositQuote> {
  assertBalanceDepositEnabled();
  const credit = readPositiveDecimal(amount);
  if (!credit || !credit.eq(credit.round(ARBITRUM_USDC_MAINNET.decimals))) throw new Error('PerpsInvalidAmount');

  return asset.tokenId === ARBITRUM_USDC_MAINNET.tokenId
    ? prepareCctpBalanceDeposit(accountId, credit)
    : prepareConvertedBalanceDeposit(accountId, credit, asset, isFirm);
}

/** The bridge fee and the network fee are paid on top of the credit, the latter in ETH when the wallet has it */
async function prepareCctpBalanceDeposit(accountId: string, credit: Big): Promise<ApiPerpsBalanceDepositQuote> {
  const gross = credit.plus(PERPS_CCTP_FORWARD_FEE_USDC);
  const { address } = await getPerpsWallet(accountId, true);
  if (hasBlockingOperation(accountId)) throw new Error('PerpsOperationPending');

  if (await hasPendingProviderPayment('mainnet', address)) {
    throw new Error('EvmUserOperationPending');
  }

  const { availableEth, availableUsdc } = await readFundingBalances(accountId, address, false);
  const nativeFee = await estimatePerpsNetworkFee(accountId, address);
  const maxEthFee = nativeFee && Big(nativeFee.eth).mul(PERPS_BALANCE_DEPOSIT_FEE_BUDGET_FACTOR);
  const shouldPayInEth = maxEthFee && Big(availableEth).gte(maxEthFee);
  // CCTP needs a signed permit for simulation. In USDC the user reviews the paymaster's enforced maximum.
  const maxUsdcFee = toDecimal(
    EVM_PAYMASTER_MAX_DEBIT_BY_CHAIN[PERPS_CCTP_DEPOSIT_CHAIN]!, ARBITRUM_USDC_MAINNET.decimals,
  );
  const networkFee = shouldPayInEth
    ? { amount: maxEthFee.toFixed(), symbol: getChainConfig(PERPS_CCTP_DEPOSIT_CHAIN).nativeToken.symbol }
    : { amount: maxUsdcFee, symbol: ARBITRUM_USDC_MAINNET.symbol };
  if (gross.plus(shouldPayInEth ? 0 : maxUsdcFee).gt(availableUsdc)) throw new Error('PerpsInsufficientUsdc');

  const id = crypto.randomUUID();
  const expiresAt = Date.now() + PERPS_QUOTE_LIFETIME;
  rememberReview(balanceDepositReviews, id, {
    kind: 'cctp', accountId, address, amount: gross.toFixed(), expiresAt, networkFee,
  });
  return {
    id,
    expiresAt,
    address,
    receiveAmount: credit.toFixed(),
    source: { ...toPerpsDepositPaymentAsset(ARBITRUM_USDC_MAINNET), amount: gross.toFixed() },
    bridgeFee: String(PERPS_CCTP_FORWARD_FEE_USDC),
    networkFee: { ...networkFee, isMaximum: true },
  };
}

/** An exact USDC credit on HyperCore. Only the final review asks the provider for a deposit address. */
async function prepareConvertedBalanceDeposit(
  accountId: string, credit: Big, asset: ApiPerpsDepositPaymentAsset, isFirm: boolean,
): Promise<ApiPerpsBalanceDepositQuote> {
  const amount = credit.toFixed();
  const { address } = await getPerpsWallet(accountId, true);
  if (hasBlockingOperation(accountId)) throw new Error('PerpsOperationPending');
  const { tokenId, chain } = asset;
  const contract = await resolveSwapDepositContract(chain, { ...asset, contract: asset.tokenAddress }, isFirm);
  const fromAddress = await fetchStoredAddress(accountId, chain);
  const buildState = await readUnifiedDepositState(address);
  const quoted = await perpsQuoteBalanceDeposit({
    from: tokenId, fromAddress, address, amount, dry: !isFirm, buildState,
  });
  if ('error' in quoted) {
    throw buildPerpsPaymentError(quoted.error, { tokenId, symbol: asset.symbol, blockchain: chain });
  }
  const debit = readPositiveDecimal(quoted.amountIn);
  const destinationAsset = quoted.source === 'relay' ? HYPERCORE_USDC_RELAY_ASSET : HYPERCORE_USDC_NEAR_ASSET_ID;
  if (!debit || !debit.eq(debit.round(asset.decimals)) || !credit.eq(quoted.amountOut)
    || quoted.destinationAsset !== destinationAsset) {
    throw new Error('PerpsReviewChanged');
  }
  await assertSwapDepositCovers(accountId, chain, fromAddress, asset, contract, quoted.amountIn);
  const { symbol, decimals } = asset;
  const review: ApiPerpsBalanceDepositQuote = {
    address,
    receiveAmount: quoted.amountOut,
    source: { tokenId, chain, tokenAddress: contract, decimals, symbol, amount: quoted.amountIn },
  };
  if (!isFirm) return review;

  const origin = { chain, decimals, contract };
  const expiresAt = await checkSwapDepositAddress(accountId, address, origin, quoted, amount);
  const payment = await prepareSwapDepositPayment(
    accountId, address, origin, quoted, expiresAt, { status: 'pending' },
  );
  if ('error' in payment) throw new Error(payment.error);
  const { transfer, draft } = payment;
  const { fee, providerPayment } = transfer;
  if (fee === undefined || !providerPayment) throw new Error('PerpsReviewChanged');

  const native = getChainConfig(chain).nativeToken;
  review.id = crypto.randomUUID();
  review.expiresAt = providerPayment.expiresAt;
  review.depositAddress = transfer.toAddress;
  review.depositMemo = quoted.depositMemo;
  review.networkFee = { amount: toDecimal(fee, native.decimals), symbol: native.symbol };
  void registerDepositWallet(address);
  rememberReview(balanceDepositReviews, review.id, {
    kind: 'converted',
    accountId,
    address,
    expiresAt: providerPayment.expiresAt,
    fromAddress,
    chain,
    recheck: () => checkSwapDepositAddress(accountId, address, origin, quoted, amount),
    transfer: { ...transfer, providerPayment, maxFee: fee, realFee: draft.explainedFee?.realFee?.nativeSum },
  });
  return review;
}

/** Sends the payment of a quote from `perpsPrepareBalanceDeposit` that has an `id` */
export function perpsSubmitBalanceDeposit(
  accountId: string, enclaveToken: string, quoteId: string,
): Promise<ApiPerpsBalanceDepositResult> {
  return withPerpsBalanceLock(accountId, async (address) => {
    assertBalanceDepositEnabled();
    const review = balanceDepositReviews.get(quoteId);
    if (!review || review.accountId !== accountId || review.expiresAt <= Date.now()) {
      throw new Error('PerpsQuoteExpired');
    }
    balanceDepositReviews.delete(quoteId);
    const result = review.kind === 'converted'
      ? await submitConvertedBalanceDeposit(accountId, enclaveToken, review, address)
      : await submitCctpBalanceDepositQuote(accountId, enclaveToken, review, address);
    if ('error' in result) return { error: result.error };

    return omitUndefined({
      isPending: 'isPending' in result ? result.isPending : undefined,
      mfaRequestHash: 'mfaRequestHash' in result ? result.mfaRequestHash : undefined,
    });
  });
}

async function submitConvertedBalanceDeposit(
  accountId: string,
  enclaveToken: string,
  saved: Extract<BalanceDepositReview, { kind: 'converted' }>,
  address: string,
) {
  const [config, source] = await Promise.all([
    callBackendGet<ApiBackendConfig>('/utils/get-config'),
    fetchStoredAddress(accountId, saved.chain),
  ]);
  if (!getIsFuturesEnabled(config.enabledFeatures) || config.perpsRegionAccess !== 'available') {
    throw new Error('PerpsUnavailable');
  }
  await readUnifiedDepositState(address);
  if (saved.address !== address || saved.fromAddress !== source) throw new Error('PerpsReviewChanged');
  // The review may stay open while the address is paid or retired, so the provider is asked again before sending
  const expiresAt = Math.min(saved.expiresAt, await saved.recheck());
  const { submitTransfer } = await import('./transfer');
  if (expiresAt <= Date.now()) throw new Error('PerpsQuoteExpired');
  return submitTransfer(saved.chain, {
    ...saved.transfer,
    providerPayment: { ...saved.transfer.providerPayment, expiresAt },
    enclaveToken,
  });
}

/** A unified balance needs only the CCTP transfer. There is no order to execute or spot-to-perp action to sign. */
async function submitCctpBalanceDepositQuote(
  accountId: string,
  enclaveToken: string,
  quote: Extract<BalanceDepositReview, { kind: 'cctp' }>,
  address: string,
) {
  if (address.toLowerCase() !== quote.address.toLowerCase()) throw new Error('PerpsReviewChanged');

  const buildState = await readUnifiedDepositState(address);

  assertBalanceDepositEnabled();
  const request = { chain: 'hyperliquid' as const, address, amount: quote.amount, buildState };
  return submitPerpsUnifiedBalanceDeposit(accountId, enclaveToken, request, quote);
}

/** A Futures Balance deposit credits the unified account only */
async function readUnifiedDepositState(address: string) {
  const mode = await postHyperliquidInfo(
    { type: 'userAbstraction', user: address }, { source: 'public', caller: 'readUnifiedDepositState' },
  );
  const abstractionMode = readAbstractionMode(mode);
  if (abstractionMode !== 'unifiedAccount') throw new Error('PerpsDepositRequiresUnified');
  return { abstractionMode } as const;
}

/** Send USDC from the perps balance back to the account wallet. Does not change a position. */
export function perpsWithdrawMargin(
  accountId: string,
  enclaveToken: string,
  amount: string,
): Promise<ApiPerpsExecutePositionResult | { error: string }> {
  return withPerpsBalanceLock(accountId, async (address) => {
    const buildState = await fetchHyperliquidWithdrawalState(address);
    return executePerpsWithdrawMargin(accountId, enclaveToken, { chain: 'hyperliquid', address, amount, buildState });
  });
}

async function readBalanceWithdrawal(address: string) {
  const buildState = await fetchHyperliquidWithdrawalState(address);
  const preview = getPerpsBalanceWithdrawalPreview(buildState);
  if (!preview) return undefined;

  // The build prefers native perps whenever it covers the rounded amount and both reserves
  const needed = Big(preview.amount).plus(PERPS_CCTP_WITHDRAW_GAS_RESERVE_USDC).plus(buildState.firstTransferFeeUsdc);
  const sourceDex = Big(buildState.withdrawable).gte(needed) ? '' : 'spot';
  return { buildState, preview, sourceDex };
}

/** Reviews the most one withdrawal can send to the account wallet without reserving a nonce */
export async function perpsPrepareBalanceWithdrawal(accountId: string): Promise<ApiPerpsBalanceWithdrawalQuote> {
  const { address } = await getPerpsWallet(accountId, true);

  if (hasBlockingOperation(accountId)) throw new Error('PerpsOperationPending');

  const withdrawal = await readBalanceWithdrawal(address);
  if (!withdrawal) throw new Error('PerpsNothingToWithdraw');
  const { preview, sourceDex } = withdrawal;
  const quote: ApiPerpsBalanceWithdrawalQuote = {
    ...preview, id: crypto.randomUUID(), accountId, destination: address, expiresAt: Date.now() + PERPS_QUOTE_LIFETIME,
  };

  balanceWithdrawalReviews.set(accountId, { quote, sourceDex });

  return quote;
}

/**
 * Builds the withdrawal once and requires the reviewed amount and source before signing. After submission,
 * only a refusal confirms failure. An uncertain withdrawal is never replayed.
 */
export async function perpsExecuteBalanceWithdrawal(
  accountId: string,
  enclaveToken: string,
  quoteId: string,
  operationId: string,
): Promise<ApiPerpsOperation> {
  const existing = readExistingOperation(accountId, operationId);

  if (existing) return existing;

  if (!readBalanceWithdrawalReview(accountId, quoteId)) throw new Error('PerpsQuoteExpired');

  return withPerpsBalanceLock(accountId, async (address) => {
    const concurrent = readExistingOperation(accountId, operationId);

    if (concurrent) return concurrent;
    if (!getIsFuturesAvailable()) throw new Error('PerpsUnsupportedAccount');
    const review = readBalanceWithdrawalReview(accountId, quoteId);

    if (!review || typeof review.quote.destination !== 'string'
      || chains.arbitrum.normalizeAddress(review.quote.destination) !== chains.arbitrum.normalizeAddress(address)) {
      throw new Error('PerpsQuoteExpired');
    }

    balanceWithdrawalReviews.delete(accountId);
    const operation: ApiPerpsOperation = {
      id: operationId,
      accountId,
      assetId: PERPS_BALANCE_ASSET_ID,
      kind: 'withdraw',
      state: 'running',
      stage: 'preparing',
      createdAt: Date.now(),
      withdrawalAmount: review.quote.amount,
      balanceWithdrawal: review.quote,
    };
    operations.set(operationId, operation);

    const settled = new Deferred<PerpsOrderRecord>();
    const record = await startPerpsOrderRecord(makePerpsWithdrawalRecord(operation, review.quote, address),
      settled.promise);
    let started = false;
    // The venue answered the withdrawal with an error, so it moved nothing
    let isRejected = false;
    try {
      const withdrawal = await readBalanceWithdrawal(address);
      if (!withdrawal || withdrawal.sourceDex !== review.sourceDex) throw new Error('PerpsReviewChanged');
      const { buildState, preview: current } = withdrawal;
      const { balance, amount, firstTransferFee, receiveAmount } = review.quote;
      if (current.balance !== balance || current.amount !== amount
        || current.firstTransferFee !== firstTransferFee || current.receiveAmount !== receiveAmount) {
        throw new Error('PerpsReviewChanged');
      }

      const result = await executePerpsWithdrawMargin(
        accountId,
        enclaveToken,
        { chain: 'hyperliquid', address, amount, buildState },
        {
          validateBuild: (build) => {
            assertHyperliquidExchangeBuildIntegrity(build, { expectedWalletRecipient: address });
            if (build.action?.sourceDex !== review.sourceDex) throw new Error('PerpsReviewChanged');
          },
          onSubmitting: () => {
            started = true;
            operation.stage = 'withdrawal';
            publishOperation(operation);
          },
        },
      );
      if ('error' in result) throw new Error(result.error);

      operation.orderStatus = result.status;
      if (result.activityId) operation.bridgeActivityId = result.activityId;

      if (result.status.startsWith('error')) {
        isRejected = true;
        operation.state = 'failed';
        operation.error = `PerpsWithdrawalRejected: ${result.status}`;
      } else {
        operation.state = result.status === 'success' ? 'completed' : 'unknown';
      }

      operation.stage = 'finished';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (started && isPerpsVenueRejection(error)) {
        isRejected = true;
        operation.state = 'failed';
        operation.stage = 'finished';
        operation.error = `PerpsWithdrawalRejected: ${message}`;
      } else {
        operation.state = started ? 'unknown' : 'failed';
        // The build refuses an amount its source no longer covers.
        operation.error = !started && error instanceof ApiServerError && error.statusCode === 400
          ? 'PerpsReviewChanged'
          : message;
      }
    } finally {
      publishOperation(operation);
      balanceRefreshRequests.runCallbacks(accountId, 'arbitrum');

      if (started) requestPerpsPositionsRefresh(accountId);

      if (record) {
        finishPerpsOrderRun(settled, await settlePerpsWithdrawalRecord(record, operation, started, isRejected));
      }
    }
    return { ...operation };
  });
}

/**
 * Bridge delivery of a completed balance withdrawal to the wallet, read once. `undefined` while the backend does not
 * report it, in which case Hyperliquid accepting the withdrawal is the last known state.
 */
export async function perpsCheckBalanceWithdrawalBridge(
  accountId: string, activityId: string,
): Promise<ApiPerpsAssetWithdrawalStatus | undefined> {
  const { address } = await getPerpsWallet(accountId);

  const { withdrawStatus } = await perpsCheckActivityStatus(address, activityId);

  return withdrawStatus;
}

function readBalanceWithdrawalReview(accountId: string, quoteId: string) {
  const review = balanceWithdrawalReviews.get(accountId);
  return review?.quote.id === quoteId && review.quote.expiresAt >= Date.now() ? review : undefined;
}

/** Open a position using USDC already on the perps balance. Does not bridge a deposit. */
export function perpsOpenFromBalance(
  accountId: string,
  enclaveToken: string,
  order: {
    assetId: string;
    side: ApiPerpsPositionSide;
    amount: string;
    leverage: number;
    isCross: boolean;
  },
): Promise<ApiPerpsExecutePositionResult | { error: string }> {
  return withPerpsBalanceLock(accountId, (address) => {
    const request: ApiPerpsOpenPositionRequest = {
      chain: 'hyperliquid',
      address,
      asset: order.assetId,
      side: order.side,
      amount: order.amount,
      leverage: order.leverage,
      isCross: order.isCross,
    };

    return executePerpsOpenFromBalance(accountId, enclaveToken, request);
  });
}

async function buildWithdrawalReview(
  request: ApiPerpsBuildWithdrawalRequest,
): Promise<ApiPerpsWithdrawPermit> {
  return validateWithdrawalReview(request, await perpsBuildWithdrawal(request));
}

function validateWithdrawalReview(
  request: ApiPerpsBuildWithdrawalRequest,
  result: Awaited<ReturnType<typeof perpsBuildWithdrawal>>,
): ApiPerpsWithdrawPermit {
  const { withdraw } = result;

  if (!withdraw) throw new Error('PerpsWithdrawalPending');

  if (typeof result.address !== 'string'
    || chains.arbitrum.normalizeAddress(result.address) !== chains.arbitrum.normalizeAddress(request.address)) {
    throw new Error('PerpsInvalidOperation');
  }

  assertHyperliquidWithdrawPermitIntegrity(withdraw, request.address);

  if (!Big(withdraw.amountUsdc).gt(PERPS_CCTP_FORWARD_FEE_USDC)
    || !Big(withdraw.amountUsdc).eq(String(withdraw.action.amount))
    || (request.amountUsdc !== undefined && Big(withdraw.amountUsdc).gt(request.amountUsdc))) {
    throw new Error('PerpsReviewChanged');
  }

  return withdraw;
}

export async function perpsPrepareWithdrawal(accountId: string, operationId: string): Promise<string> {
  const operation = operations.get(operationId);

  if (operation?.accountId !== accountId
    || operation.state !== 'partial'
    || !['close', 'reduce'].includes(operation.kind)
  ) {
    throw new Error('PerpsInvalidOperation');
  }

  if (hasBlockingOperation(accountId)) throw new Error('PerpsOperationPending');

  withdrawalReviews.delete(operationId);

  const { address } = await getPerpsWallet(accountId, true);
  const record = await readWithdrawalAuthorization(operation, address);
  // Recovery withdraws at most what the order prepared or a reduce released. Only a close without either sweeps.
  const amountUsdc = (record && getPerpsWithdrawalLimit(record.order)) ?? getPerpsWithdrawalLimit({
    ...operation, submittedSize: operation.submittedOrderSize, result: { filledSize: operation.filledSize },
  });

  const request: ApiPerpsBuildWithdrawalRequest = {
    chain: 'hyperliquid', address, asset: operation.assetId, amountUsdc,
  };
  // With nothing to withdraw the funds stay on the HyperCore balance, and the filled order holds no lock.
  const hasAmount = operation.kind !== 'reduce' || (amountUsdc && Big(amountUsdc).gt(PERPS_CCTP_FORWARD_FEE_USDC));
  const result = hasAmount ? await perpsBuildWithdrawal(request) : undefined;

  if (operation.state !== 'partial' || operations.get(operationId) !== operation || hasBlockingOperation(accountId)) {
    throw new Error('PerpsOperationPending');
  }

  if (!result?.withdraw) {
    const current = await readWithdrawalAuthorization(operation, address);
    if (current) await completePerpsOrderRecord(current);
    operation.state = 'completed';
    operation.stage = 'finished';
    publishOperation(operation);
    throw new Error('PerpsWithdrawalPending');
  }
  const withdraw = validateWithdrawalReview(request, result);

  withdrawalReviews.set(operationId, { request, withdraw, expiresAt: Date.now() + 60_000, hasRecord: Boolean(record) });

  return withdraw.amountUsdc;
}

/** Older partial operations have no journal entry. A recorded withdrawal must still be awaiting authorization. */
async function readWithdrawalAuthorization(operation: ApiPerpsOperation, address: string) {
  const record = await readOperation(operation.id);
  if (!record) return undefined;
  if (record.kind !== 'perpsOrder' || record.accountId !== operation.accountId
    || record.order.assetId !== operation.assetId || record.order.kind !== operation.kind
    || chains.arbitrum.normalizeAddress(record.order.address) !== chains.arbitrum.normalizeAddress(address)
    || record.state !== 'needsAuthorization' || getOperationStepState(record, 'withdrawal') !== 'pending'
    || isOperationRunning(operation.id)) {
    throw new Error('PerpsInvalidOperation');
  }
  return record;
}

export async function perpsRetryWithdrawal(
  accountId: string,
  enclaveToken: string,
  operationId: string,
): Promise<ApiPerpsOperation> {
  const operation = operations.get(operationId);
  const review = withdrawalReviews.get(operationId);
  if (
    operation?.accountId !== accountId
    || operation.state !== 'partial'
    || !review
    || review.expiresAt < Date.now()
  ) {
    throw new Error('PerpsQuoteExpired');
  }
  if (hasBlockingOperation(accountId)) throw new Error('PerpsOperationPending');

  withdrawalReviews.delete(operationId);
  if (!getIsFuturesAvailable()) return { ...operation };
  operation.state = 'running';
  operation.stage = 'preparing';
  operation.withdrawalAmount = review.withdraw.amountUsdc;
  if (operation.error !== 'PerpsPartialFill') operation.error = undefined;
  publishOperation(operation);
  let submitted = false;
  const settled = new Deferred<PerpsOrderRecord>();
  let record: PerpsOrderRecord | undefined;
  try {
    const withdraw = await buildWithdrawalReview(review.request);

    const forwardingFee = withdraw.forwardFeeUsdc ?? PERPS_CCTP_FORWARD_FEE_USDC;
    const reviewedForwardingFee = review.withdraw.forwardFeeUsdc ?? PERPS_CCTP_FORWARD_FEE_USDC;

    if (!Big(withdraw.amountUsdc).eq(review.withdraw.amountUsdc)
      || !Big(forwardingFee).eq(reviewedForwardingFee)
      || withdraw.action.sourceDex !== review.withdraw.action.sourceDex) {
      throw new Error('PerpsReviewChanged');
    }

    // Persist the attempt before signing so a restart cannot offer the same withdrawal again.
    const pending = await readWithdrawalAuthorization(operation, review.request.address);
    if (!pending && review.hasRecord) throw new Error('PerpsExecutionUnknown');
    if (pending) {
      if (isOperationRunning(operationId)) throw new Error('PerpsOperationPending');
      const limit = getPerpsWithdrawalLimit(pending.order);
      if (limit !== undefined && Big(withdraw.amountUsdc).gt(limit)) throw new Error('PerpsReviewChanged');
      if (pending.order.result?.isPartialFill) operation.error = 'PerpsPartialFill';
      trackPerpsOrderRun(pending, settled.promise);
      record = pending;
      record = await saveOperation(setOperationStep({
        ...pending, state: 'running', order: { ...pending.order, withdrawalAmount: withdraw.amountUsdc },
      }, 'withdrawal', 'running'));
      if (record.state !== 'running') throw new Error('PerpsInvalidOperation');
    }
    const result = await perpsWithdrawReleasedMargin(accountId, enclaveToken, withdraw, () => {
      submitted = true;
      operation.stage = 'withdrawal';
      publishOperation(operation);
    });

    const status = result.withdrawResult?.status;
    operation.state = status?.startsWith('error') ? 'partial'
      : isPerpsWithdrawalConfirmed(result) ? 'completed' : 'unknown';
    operation.stage = operation.state === 'completed' ? 'finished' : 'withdrawal';
  } catch (error) {
    operation.error = error instanceof Error ? error.message : String(error);
    operation.state = operation.error === 'PerpsExecutionUnknown' || (submitted && !isPerpsVenueRejection(error))
      ? 'unknown' : 'partial';
    operation.stage = 'withdrawal';
  }
  balanceRefreshRequests.runCallbacks(accountId, 'arbitrum');

  if (submitted) requestPerpsPositionsRefresh(accountId);

  if (record) {
    try {
      if (record.state === 'running') {
        if (operation.state === 'completed') {
          record = await completePerpsOrderRecord(record);
        } else if (operation.state === 'partial') {
          record = await requestOperationAuthorization(record, 'withdrawal');
        } else {
          record = await stopOperation(record, 'needsAttention', 'withdrawal_uncertain', operation.error ?? '',
            'withdrawal');
        }
      }
    } catch (error) {
      logDebugError('perpsRetryWithdrawal', error);
    } finally {
      finishPerpsOrderRun(settled, record);
    }
  }
  publishOperation(operation);

  return { ...operation };
}
