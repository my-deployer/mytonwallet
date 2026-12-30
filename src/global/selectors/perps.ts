import type {
  ApiActivity,
  ApiBaseCurrency,
  ApiFuturesActivity,
  ApiOperation,
  ApiPerpsAccountPosition,
  ApiPerpsFill,
  ApiPerpsFundingSource,
  ApiPerpsListedAsset,
  ApiPerpsLiveContext,
  ApiPerpsMarketAsset,
  ApiPerpsOperation,
  ApiPerpsOperationKind,
} from '../../api/types';
import type {
  Account,
  GlobalState,
  PerpsAccountSnapshot,
  PerpsChartState,
  PerpsCurrency,
  PerpsHistoryState,
  PerpsOpenedTrade,
  PerpsOperationReceipt,
  PerpsTradeState,
} from '../types';
import { AppState } from '../types';

import { IS_PERPS_SUPPORTED } from '../../config';
import { Big } from '../../lib/big.js';
import { getIsActivityPendingForUser } from '../../util/activities';
import { areDeepEqual } from '../../util/areDeepEqual';
import { MINUTE, SECOND } from '../../util/dateFormat';
import { buildCollectionByKey } from '../../util/iteratees';
import memoize from '../../util/memoize';
import { isPerpsMarginChange } from '../../api/common/perps';
import { getPerpsBalanceFundingRequirements } from '../../api/common/perpsPresentation';
import {
  buildFuturesActivityFill,
  getIsPerpsAccountDisabled,
  getPerpsFillKey,
  isPerpsNumber,
  matchFuturesActivityFills,
  matchFuturesActivityQuotes,
  matchFuturesActivityWithdrawalStops,
  mergePerpsFill,
  PERPS_ONBOARDING_BANNER_ID,
} from '../helpers/perps';
import {
  selectAccountState,
  selectCurrentAccount,
  selectCurrentAccountId,
  selectCurrentAccountSettings,
  selectCurrentAccountState,
  selectCurrentNetwork,
  selectIsCurrentAccountViewMode,
  selectIsWalletOverviewShown,
  selectIsWalletTabActive,
  selectNetworkAccounts,
  selectOpenSection,
} from './accounts';
import { resolveReplacedActivityId } from './activities';
import { selectDeveloperSettingsOverrides } from './settings';

const PERPS_OPERATION_PENDING = 'PerpsOperationPending';
const PERPS_SNAPSHOT_PENDING = '';
const PERPS_MULTICHAIN_WALLET_REQUIRED = 'PerpsRequiresMultichainWallet';
const PERPS_OWN_WALLET_REQUIRED = 'PerpsRequiresOwnWallet';
const PERPS_REGION_CLOSE_ONLY = 'PerpsRegionCloseOnly';
const PERPS_REGION_RESTRICTED = 'PerpsRegionRestricted';
// The ages after which the iOS app shows Perps data as stale
const SNAPSHOT_MAX_AGE = 60 * SECOND;
const MARKET_MAX_AGE = 2 * MINUTE;
const HISTORY_MAX_AGE = 5 * MINUTE;
const CHART_MAX_AGE = 5 * MINUTE;

// Activity on Futures Home shows the three newest trades until the user picks another number
const DEFAULT_ACTIVITY_PREVIEW_LIMIT = 3;

const buildPerpsCurrency = memoize((code: ApiBaseCurrency, rate: string): PerpsCurrency => ({ code, rate }));

/** The currency the Futures screens show dollar amounts in */
export function selectPerpsCurrency(global: GlobalState) {
  const { baseCurrency } = global.settings;

  return buildPerpsCurrency(baseCurrency, global.currencyRates[baseCurrency]);
}

/** How many of the newest trades Activity shows on Futures Home */
export function selectPerpsActivityPreviewLimit(global: GlobalState) {
  return global.settings.perpsActivityPreviewLimit ?? DEFAULT_ACTIVITY_PREVIEW_LIMIT;
}

export function selectIsFuturesEnabled(global: GlobalState) {
  return IS_PERPS_SUPPORTED && global.isFuturesEnabled === true;
}

export function selectIsFuturesTabActive(global: GlobalState) {
  return Boolean(global.isFuturesOpen && !global.perps.navigation.isOpenedFromWallet);
}

/**
 * Whether Futures is known to be off: this build has none, or the backend config says so. Until the config arrives
 * a build with Futures does not know, and its wallet lists a perps operation as its row meanwhile.
 */
export function selectIsFuturesDisabled(global: GlobalState) {
  return !IS_PERPS_SUPPORTED || global.isFuturesEnabled === false;
}

export function selectCanReadPerps(global: GlobalState) {
  return selectIsFuturesEnabled(global)
    && selectCurrentNetwork(global) === 'mainnet'
    && Boolean(selectCurrentAccount(global)?.byChain.arbitrum);
}

/** The text key that explains why the current account has no Futures, or `undefined` when it has them */
export function selectPerpsUnavailableReason(global: GlobalState) {
  if (selectCanReadPerps(global)) return undefined;

  if (!selectIsFuturesEnabled(global) || selectCurrentNetwork(global) !== 'mainnet') return 'PerpsUnsupportedAccount';

  // On mainnet only the Arbitrum address is missing. A viewed wallet is someone else's, so the text asks for the user's
  // own wallet, while the user's own wallet needs to be swapped for a multichain one.
  return selectIsCurrentAccountViewMode(global) ? PERPS_OWN_WALLET_REQUIRED : PERPS_MULTICHAIN_WALLET_REQUIRED;
}

export function selectPerpsRegionBlockReason(global: GlobalState, kind?: ApiPerpsOperationKind) {
  const access = selectDeveloperSettingsOverrides(global)?.perpsRegionAccess ?? global.perpsRegionAccess;

  if (access === 'restricted') return PERPS_REGION_RESTRICTED;
  if (access === 'close_only' && kind !== 'close' && kind !== 'reduce') return PERPS_REGION_CLOSE_ONLY;

  return undefined;
}

/**
 * The current account can pay into its Futures Balance: the region allows opening, and the latest snapshot shows
 * a unified account that can trade
 */
export function selectCanDepositToPerpsBalance(global: GlobalState) {
  const accountPerps = selectCurrentAccountPerps(global);
  const snapshot = accountPerps?.snapshot;

  return !selectPerpsRegionBlockReason(global, 'open')
    && !accountPerps?.isSnapshotLoadFailed
    && snapshot?.tradingAvailability?.isAvailable === true
    && snapshot.abstractionMode === 'unifiedAccount';
}

export function getIsPerpsRegionReason(reason?: string) {
  return reason === PERPS_REGION_CLOSE_ONLY || reason === PERPS_REGION_RESTRICTED;
}

/** The reason is fixed by switching to another wallet, so the screen explains it even to a viewed wallet */
export function getIsPerpsWalletSwitchReason(reason?: string) {
  return reason === PERPS_MULTICHAIN_WALLET_REQUIRED || reason === PERPS_OWN_WALLET_REQUIRED;
}

const selectHasOtherPerpsAccountMemoized = memoize((accounts?: Record<string, Account>, currentAccountId?: string) => (
  Object.entries(accounts ?? {}).some(([accountId, account]) => (
    accountId !== currentAccountId && !getIsPerpsAccountDisabled(account)
  ))
));

export function selectHasOtherPerpsAccount(global: GlobalState) {
  return selectHasOtherPerpsAccountMemoized(selectNetworkAccounts(global), selectCurrentAccountId(global));
}

/**
 * The Wallet screen is on top with no token opened from it, so its Open Positions block is visible. A token screen
 * covers the block in portrait, and in landscape the overview that holds it stays mounted under the token screen.
 */
export function selectIsPerpsWalletBlockVisible(global: GlobalState) {
  return selectCanReadPerps(global) && selectIsWalletTabActive(global)
    && !selectCurrentAccountState(global)?.currentTokenId;
}

export function selectPerpsPositionsTitle(global: GlobalState) {
  return selectCurrentAccount(global)?.type === 'view' ? 'Open Positions' : 'My Positions';
}

export function selectCurrentAccountPerps(global: GlobalState) {
  return selectCurrentAccountState(global)?.perps;
}

export function selectAccountPerps(global: GlobalState, accountId: string) {
  return selectAccountState(global, accountId)?.perps;
}

/**
 * The equity of the account's open Futures positions in dollars, which its total balance counts. Only the current
 * account's positions are read again, so the cached ones of another account count once it is current again.
 */
export function selectAccountPerpsEquity(global: GlobalState, accountId: string) {
  if (selectIsFuturesDisabled(global) || accountId !== selectCurrentAccountId(global)) return undefined;

  return selectAccountPerps(global, accountId)?.snapshot?.totalEquity;
}

/**
 * The positions block of the wallet's overview reads the current account's positions. Landscape mounts the overview
 * only while it shows, so under a list the block may not exist to read them.
 */
export function selectIsPerpsWalletBlockReading(global: GlobalState) {
  return selectIsPerpsWalletBlockVisible(global) && selectIsWalletOverviewShown(global);
}

/**
 * The current account's positions are loaded once rather than polled. A load that misses some books keeps the last
 * positions and clears the failure of the load before it, so such a load polls too. One load is enough to notice a
 * position opened on another device, which then starts the polling.
 */
export function selectShouldLoadPerpsOnce(global: GlobalState) {
  const { snapshot, isSnapshotLoadFailed } = selectCurrentAccountPerps(global) ?? {};

  return !snapshot?.positions.length && !snapshot?.unavailableDexs.length && !isSnapshotLoadFailed;
}

/**
 * How the app reads the current account's positions that its total balance counts, where neither the positions block
 * of the wallet's overview nor Futures reads them. A wallet being added or imported shows no balance.
 */
export function selectTotalBalancePerpsReading(global: GlobalState): 'poll' | 'once' | undefined {
  if (global.appState !== AppState.Main || !selectCanReadPerps(global) || selectIsPerpsWalletBlockReading(global)
    || selectOpenSection(global) === 'futures') {
    return undefined;
  }

  return selectShouldLoadPerpsOnce(global) ? 'once' : 'poll';
}

const selectPerpsMarketAssetsByIdMemoized = memoize((assets: ApiPerpsMarketAsset[]) => {
  return buildCollectionByKey(assets, 'id');
});

export function selectPerpsMarketAssetsById(global: GlobalState) {
  const assets = global.perps.market?.assets;

  return assets && selectPerpsMarketAssetsByIdMemoized(assets);
}

const selectPerpsMarketAssetsByNameMemoized = memoize((assets: ApiPerpsMarketAsset[]) => {
  return buildCollectionByKey(assets, 'name');
});

/** Catalogue markets by their Hyperliquid wire name, which trades use as `coin` */
export function selectPerpsMarketAssetsByName(global: GlobalState) {
  const assets = global.perps.market?.assets;

  return assets && selectPerpsMarketAssetsByNameMemoized(assets);
}

export function selectPerpsMarketAsset(global: GlobalState, assetId: string): ApiPerpsMarketAsset | undefined {
  return selectPerpsMarketAssetsById(global)?.[assetId];
}

const buildFuturesRowTrade = memoize((
  activity: ApiFuturesActivity,
  asset: ApiPerpsMarketAsset | undefined,
  fill: ApiPerpsFill | undefined,
): PerpsOpenedTrade | undefined => {
  if (!activity.operation) return undefined;

  const trade = fill ?? buildFuturesActivityFill(activity, asset);

  return trade && { fill: trade, isPending: getIsActivityPendingForUser(activity) };
});

const selectFuturesRows = memoize((byId: Record<string, ApiActivity> | undefined) => (
  Object.values(byId ?? {})
    .filter((activity): activity is ApiFuturesActivity => activity.kind === 'perps' && Boolean(activity.operation))
));

const matchFuturesActivityFillsMemoized = memoize((
  byId: Record<string, ApiActivity> | undefined,
  fills: ApiPerpsFill[] | undefined,
) => {
  if (!fills) return undefined;

  return matchFuturesActivityFills(selectFuturesRows(byId), fills);
});

/**
 * The trade of a row of the wallet feed, by the row ID, for every perps row of the current account whose trade the
 * Futures history has loaded (`matchFuturesActivityFills`)
 */
export function selectFuturesActivityFills(global: GlobalState) {
  return matchFuturesActivityFillsMemoized(
    selectCurrentAccountState(global)?.activities?.byId,
    selectCurrentAccountPerps(global)?.history?.fills,
  );
}

const matchFuturesActivityQuotesMemoized = memoize((
  byId: Record<string, ApiActivity> | undefined,
  operations: Record<string, ApiPerpsOperation> | undefined,
  receipts: Record<string, PerpsOperationReceipt> | undefined,
) => {
  if (!operations || !receipts) return undefined;

  return matchFuturesActivityQuotes(selectFuturesRows(byId), operations, receipts);
});

const matchFuturesActivityWithdrawalStopsMemoized = memoize((
  byId: Record<string, ApiActivity> | undefined,
  operations: Record<string, ApiPerpsOperation> | undefined,
  longOperations: ApiOperation[] | undefined,
) => {
  if (!operations) return undefined;

  return matchFuturesActivityWithdrawalStops(selectFuturesRows(byId), operations, longOperations);
});

/**
 * How the withdrawal of the proceeds stopped, by the row ID, for the perps rows of the current account whose close or
 * reduce of this app traded and brought the wallet nothing (`matchFuturesActivityWithdrawalStops`)
 */
export function selectFuturesActivityWithdrawalStops(global: GlobalState) {
  const accountState = selectCurrentAccountState(global);

  return matchFuturesActivityWithdrawalStopsMemoized(
    accountState?.activities?.byId,
    accountState?.perpsOperations,
    accountState?.operations,
  );
}

/**
 * The reviewed quote of the order of a row of the wallet feed, by the row ID, for every perps row of the current account
 * that closes or reduces a position with an order this app placed (`matchFuturesActivityQuotes`)
 */
export function selectFuturesActivityQuotes(global: GlobalState) {
  const accountState = selectCurrentAccountState(global);

  return matchFuturesActivityQuotesMemoized(
    accountState?.activities?.byId,
    accountState?.perpsOperations,
    accountState?.perpsReceipts,
  );
}

const refreshOpenedTrade = memoize((
  opened: PerpsOpenedTrade, accountFills?: ApiPerpsFill[], marketFills?: ApiPerpsFill[],
): PerpsOpenedTrade => {
  const key = getPerpsFillKey(opened.fill);
  const matches = (item: ApiPerpsFill) => getPerpsFillKey(item) === key;
  const account = accountFills?.find(matches);
  const market = marketFills?.find(matches);
  const marketFill = market ? mergePerpsFill(opened.fill, market) : opened.fill;
  const fill = account ? mergePerpsFill(marketFill, account) : marketFill;
  return areDeepEqual(fill, opened.fill) ? opened : { fill };
});

/**
 * The trade whose receipt is open, and whether its operation is still under way. A row of the wallet feed is read as
 * it is now: the backend settles a row that another device sent, which no operation of this app follows, and a local
 * row gives way to the backend row of its operation.
 */
export function selectPerpsOpenedTrade(global: GlobalState): PerpsOpenedTrade | undefined {
  const openedActivity = global.perps.openedActivity;
  if (!openedActivity || 'marginTopUp' in openedActivity) return undefined;
  if ('fill' in openedActivity) {
    const account = selectCurrentAccountPerps(global);
    const { assetId } = openedActivity.fill;
    const market = assetId ? account?.marketDetailById?.[assetId] : undefined;
    return refreshOpenedTrade(openedActivity, account?.history?.fills, market?.history?.fills);
  }

  const activities = selectCurrentAccountState(global)?.activities;
  const activity = activities?.byId[resolveReplacedActivityId(activities, openedActivity.walletActivityId)];

  return activity?.kind === 'perps' ? selectFuturesRowTrade(global, activity) : undefined;
}

export function selectPerpsOpenedMarginTopUp(global: GlobalState) {
  const activity = global.perps.openedActivity;
  if (!activity || !('marginTopUp' in activity)) return undefined;
  const { marginTopUp } = activity;
  if (marginTopUp.status !== 'pending') return marginTopUp;

  const account = selectCurrentAccountPerps(global);
  const market = account?.marketDetailById?.[marginTopUp.assetId];
  return account?.history?.marginTopUps?.find((item) => (
    item.activityId === marginTopUp.activityId && item.status !== 'pending'
  )) ?? market?.history?.marginTopUps?.find((item) => item.activityId === marginTopUp.activityId) ?? marginTopUp;
}

/** The trade of a perps row of the wallet feed: the one the Futures history has loaded, or what the row knows of it */
export function selectFuturesRowTrade(global: GlobalState, activity: ApiFuturesActivity) {
  const assetId = activity.operation?.assetId;
  const asset = assetId ? selectPerpsMarketAsset(global, assetId) : undefined;

  return buildFuturesRowTrade(activity, asset, selectFuturesActivityFills(global)?.[activity.id]);
}

/** The description of the market. The catalogue may leave it out, and the market detail brings it then. */
export function selectPerpsAssetDescription(global: GlobalState, assetId: string) {
  return selectPerpsMarketAsset(global, assetId)?.description
    || selectCurrentAccountPerps(global)?.marketDetailById?.[assetId]?.asset?.description;
}

const selectPerpsPositionsByAssetIdMemoized = memoize((positions: ApiPerpsAccountPosition[]) => {
  return buildCollectionByKey(positions, 'assetId');
});

export function selectCurrentAccountPerpsPosition(
  global: GlobalState,
  assetId: string,
): ApiPerpsAccountPosition | undefined {
  const positions = selectCurrentAccountPerps(global)?.snapshot?.positions;

  return positions && selectPerpsPositionsByAssetIdMemoized(positions)[assetId];
}

export function selectAccountPerpsOperation(global: GlobalState, accountId: string, operationId: string) {
  return selectAccountState(global, accountId)?.perpsOperations?.[operationId];
}

export function selectCurrentAccountPerpsOperation(global: GlobalState, operationId: string) {
  return selectCurrentAccountState(global)?.perpsOperations?.[operationId];
}

/** An order this session is still sending. A finished, failed or uncertain record does not block the next one. */
export function isPerpsOperationBlocking(operation: ApiPerpsOperation) {
  return operation.state === 'running';
}

/** Blocking operations, newest first. Many containers read them on every global change, so the list is built once. */
const selectBlockingOperationsMemoized = memoize((operations: Record<string, ApiPerpsOperation>) => {
  return Object.values(operations)
    .filter(isPerpsOperationBlocking)
    .sort((a, b) => b.createdAt - a.createdAt);
});

// A partly filled trade is not listed here, since it blocks the onboarding as an unfinished operation
const selectHasPerpsTradeMemoized = memoize((operations: Record<string, ApiPerpsOperation>) => {
  return Object.values(operations).some(({ kind, state }) => kind !== 'withdraw' && state === 'completed');
});

/** Prefer a conflict on the selected market over a newer one on another market */
export function selectPerpsBlockingOperation(
  global: GlobalState,
  assetId?: string,
  kind?: ApiPerpsOperationKind,
  shouldWithdrawToWallet?: boolean,
): ApiPerpsOperation | undefined {
  const running = selectBlockingOperations(global);
  if (!assetId || !running?.length) return running?.[0];

  const sameMarket = running.find((operation) => operation.assetId === assetId);
  if (sameMarket) return sameMarket;
  if (kind === 'open') return running.find((operation) => !operation.canOpenOtherMarkets);
  if (kind === 'increase') {
    return running.find((operation) => !operation.canOpenOtherMarkets || operation.reservedBalance === undefined);
  }
  if (kind === 'close' && !shouldWithdrawToWallet) {
    return running.find((operation) => !operation.canCloseOtherMarkets);
  }
  return running[0];
}

const selectOperationsMemoized = memoize((operations: Record<string, ApiPerpsOperation>) => (
  Object.values(operations).sort((a, b) => b.createdAt - a.createdAt)
));

export function selectPerpsOperations(global: GlobalState) {
  const operations = selectCurrentAccountState(global)?.perpsOperations;
  return operations && selectOperationsMemoized(operations);
}

export function selectPerpsToastFeedback(global: GlobalState) {
  const { feedback, trade } = global.perps;
  const isOtherAccount = feedback?.accountId !== selectCurrentAccountId(global);
  if (!feedback || isOtherAccount || trade?.operationId === feedback.operationId) return undefined;

  const account = selectCurrentAccountState(global);
  const operation = account?.perpsOperations?.[feedback.operationId];
  if (!operation || operation.kind === 'leverage' || isPerpsMarginChange(operation.kind)) return undefined;
  // A failure tells in the toast on every screen, Futures included, beside its banner, as on iOS and Android
  return operation.kind === 'withdraw' || account?.perpsReceipts?.[feedback.operationId]?.quote ? feedback : undefined;
}

/** A pending operation leaves the trade buttons enabled, so that a tap opens the status of that operation */
export function isPerpsTradeDisabledBy(reason?: string) {
  return reason !== undefined && reason !== PERPS_OPERATION_PENDING;
}

/**
 * The text key that explains why the market cannot be traded now, or `undefined` when it can. Until the first snapshot
 * tells whether the account can trade, the key is empty, so the buttons are disabled without a text.
 */
export function selectPerpsTradeBlockReason(
  global: GlobalState,
  assetId: string,
  kind?: ApiPerpsOperationKind,
  shouldWithdrawToWallet?: boolean,
): string | undefined {
  const unavailableReason = selectPerpsUnavailableReason(global);
  if (unavailableReason) return unavailableReason;

  // A viewed wallet reads its Futures but cannot sign, so the screen offers to import it or to switch to the user's own
  if (selectIsCurrentAccountViewMode(global)) return PERPS_OWN_WALLET_REQUIRED;

  if (selectCurrentAccountPerps(global)?.isSnapshotLoadFailed) return 'PerpsDataOutdated';

  if (!selectCanTradePerps(global)) {
    const accountPerps = selectCurrentAccountPerps(global);
    if (!accountPerps?.snapshot && !accountPerps?.isSnapshotLoadFailed) return PERPS_SNAPSHOT_PENDING;

    return accountPerps?.snapshot?.tradingAvailability?.reason ?? 'PerpsUnavailable';
  }

  const regionReason = selectPerpsRegionBlockReason(global, kind);
  if (regionReason) return regionReason;

  const availability = selectPerpsMarketAsset(global, assetId)?.tradingAvailability;
  if (!availability?.isAvailable) return availability?.reason ?? 'PerpsUnavailable';

  if (selectPerpsBlockingOperation(global, assetId, kind, shouldWithdrawToWallet)) return PERPS_OPERATION_PENDING;

  return undefined;
}

export function selectShouldShowPerpsOnboarding(global: GlobalState) {
  const snapshot = selectCurrentAccountPerps(global)?.snapshot;
  if (!snapshot || snapshot.unavailableDexs.length || snapshot.positions.length
    || snapshot.balanceWithdrawal || snapshot.belowMinimumWithdrawalBalance) return false;

  return selectIsPerpsOnboardingExpected(global);
}

/**
 * The account has never traded and the user has not closed the onboarding, so it shows unless the snapshot finds
 * a position. A trade of this session counts before the history shows it. A withdrawal from the balance is not a trade
 * and leaves the onboarding in place.
 */
export function selectIsPerpsOnboardingExpected(global: GlobalState) {
  if (selectPerpsRegionBlockReason(global, 'open')) return false;
  if (selectCurrentAccountPerps(global)?.hasActivityHistory !== false) return false;
  if (selectCurrentAccountSettings(global)?.dismissedHomeBannerIds?.includes(PERPS_ONBOARDING_BANNER_ID)) return false;

  const operations = selectCurrentAccountState(global)?.perpsOperations;
  if (operations && selectHasPerpsTradeMemoized(operations)) return false;

  return !selectPerpsBlockingOperation(global);
}

/** Account totals require every book, while an isolated margin change needs only its own DEX */
export function isPerpsSnapshotStale(snapshot?: PerpsAccountSnapshot, dex?: string) {
  if (!snapshot || !isFresh(SNAPSHOT_MAX_AGE, snapshot.timestamp)) return true;

  return dex === undefined ? snapshot.unavailableDexs.length > 0 : snapshot.unavailableDexs.includes(dex);
}

/** Keep the account warning until the stream has a mark for this market. */
export function isPerpsPositionAtRisk(
  position: ApiPerpsAccountPosition, live: ApiPerpsLiveContext | undefined, isSnapshotStale: boolean,
) {
  const threshold = position.liquidationWarningPrice;
  if (isSnapshotStale || !live || live.isFallbackMark || !isPerpsNumber(threshold) || !isPerpsNumber(live.markPx)) {
    return Boolean(position.isNearLiquidation);
  }

  const mark = Big(live.markPx);
  if (mark.lte(0) || Big(threshold).lte(0)) return Boolean(position.isNearLiquidation);

  return position.side === 'long' ? mark.lte(threshold) : mark.gte(threshold);
}

export function selectIsPerpsMarketStale(global: GlobalState) {
  return !isFresh(MARKET_MAX_AGE, global.perps.market?.assetsFetchedAt);
}

export function isPerpsHistoryStale(history?: PerpsHistoryState) {
  return !isFresh(HISTORY_MAX_AGE, history?.fetchedAt);
}

export function isPerpsChartStale(chart?: PerpsChartState) {
  return !isFresh(CHART_MAX_AGE, chart?.fetchedAt);
}

function selectCanTradePerps(global: GlobalState) {
  return selectCanReadPerps(global)
    && selectCurrentAccountPerps(global)?.snapshot?.tradingAvailability?.isAvailable === true;
}

function selectBlockingOperations(global: GlobalState) {
  const operations = selectCurrentAccountState(global)?.perpsOperations;

  return operations && selectBlockingOperationsMemoized(operations);
}

const isPerpsBalanceEnough = memoize((
  asset: ApiPerpsListedAsset, value: string | undefined, leverage: number, minimum: string, amount?: string,
) => {
  const { availableCollateral } = getPerpsBalanceFundingRequirements(
    asset, leverage, isPerpsNumber(value) ? value : '0',
  );
  if (!isPerpsNumber(availableCollateral)) return false;

  const collateral = Big(availableCollateral);
  return collateral.gte(minimum) && (!isPerpsNumber(amount) || Big(value ?? 0).gte(amount));
});

/**
 * Until the user picks a source, an open pays from the Futures Balance when it covers the order, and from the wallet
 * otherwise, with the token the form picked. Returns the source the trade should switch to, or `undefined` when it
 * keeps its own.
 */
export function selectPerpsAutomaticFundingSource(
  global: GlobalState, trade: PerpsTradeState,
): ApiPerpsFundingSource | undefined {
  if (trade.kind !== 'open' || trade.hasSelectedFundingSource) return undefined;

  const source = selectIsPerpsBalanceEnough(global, trade.assetId, trade.leverage, trade.amount) ? 'balance' : 'bridge';
  return source === (trade.fundingSource ?? 'bridge') ? undefined : source;
}

export function selectIsPerpsBalanceEnough(global: GlobalState, assetId: string, leverage: number, amount?: string) {
  const asset = selectPerpsMarketAsset(global, assetId);
  const minimum = global.perps.market?.limits?.minPositionMarginUsdc;
  const balances = selectCurrentAccountPerps(global)?.snapshot?.spendableUsdcByDex;

  return Boolean(asset && isPerpsNumber(minimum) && isPerpsBalanceEnough(
    asset, balances?.[asset.dex], leverage, minimum, amount,
  ));
}

function isFresh(maxAge: number, fetchedAt?: number) {
  if (!fetchedAt) return false;

  const age = Date.now() - fetchedAt;

  return age >= 0 && age < maxAge;
}
