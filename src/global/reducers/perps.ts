import type {
  ApiPerpsAccountSnapshot,
  ApiPerpsActivityHistory,
  ApiPerpsActivityPageRequest,
  ApiPerpsDepositAsset,
  ApiPerpsFill,
  ApiPerpsMarketAsset,
  ApiPerpsMarketSnapshot,
  ApiPerpsOperation,
  ApiPerpsQuote,
  ApiPerpsSnapshot,
  ApiPriceHistoryPeriod,
  ApiUpdatePerpsPrices,
} from '../../api/types';
import type { PerpsReadCache } from '../helpers/perpsReadCache';
import type {
  AccountPerpsState,
  GlobalState,
  LangCode,
  PerpsChartState,
  PerpsHistoryState,
  PerpsMarketDetailState,
  PerpsNavigation,
  PerpsOpenedActivity,
  PerpsOperationReceipt,
  PerpsTradeState,
} from '../types';

import { areDeepEqual } from '../../util/areDeepEqual';
import { omit, pick } from '../../util/iteratees';
import { getPerpsFillKey, mergePerpsFill, mergePerpsJournalEntries } from '../helpers/perps';
import { selectAccountState, selectIsWalletTabActive } from '../selectors/accounts';
import { selectAccountPerps } from '../selectors/perps';
import { updateAccountState } from './misc';

const CHARTS_LIMIT = 24;
export const MARKET_SNAPSHOT_KEYS: (keyof ApiPerpsMarketSnapshot)[] = [
  'assets', 'marketSections', 'limits', 'assetsFetchedAt', 'onboarding',
];

/**
 * The snapshot has the live data the stream had pushed by the time it was requested, and none from a stream that has
 * ended. Live data that arrived while it was read may be newer, so it stays when `hasNewerLiveContexts` says so.
 */
export function updatePerpsMarket(
  global: GlobalState,
  market: ApiPerpsMarketSnapshot,
  langCode?: LangCode,
  hasNewerLiveContexts?: boolean,
): GlobalState {
  return updatePerps(global, {
    market: { ...market, langCode },
    isMarketLoadFailed: undefined,
    liveContextById: hasNewerLiveContexts ? global.perps.liveContextById : undefined,
  });
}

/** Keep the presentation fields supplied by catalogue sections when the detail omits them. */
export function updatePerpsMarketAsset(global: GlobalState, asset: ApiPerpsMarketAsset): GlobalState {
  const { market } = global.perps;
  const index = market?.assets.findIndex(({ id }) => id === asset.id) ?? -1;
  if (!market || index === -1) return global;

  const assets = [...market.assets];
  const previous = assets[index];
  const updated = {
    ...asset,
    displayName: asset.displayName ?? previous.displayName,
    description: asset.description ?? previous.description,
    label: asset.label ?? previous.label,
    keywords: asset.keywords ?? previous.keywords,
    tintColor: asset.tintColor ?? previous.tintColor,
    sparkline: asset.sparkline ?? previous.sparkline,
  };
  assets[index] = updated;
  const marketSections = market.marketSections.map((section) => {
    const sectionIndex = section.assets.findIndex(({ id }) => id === asset.id);
    if (sectionIndex === -1) return section;

    const sectionAssets = [...section.assets];
    sectionAssets[sectionIndex] = updated;
    return { ...section, assets: sectionAssets };
  });

  return updatePerps(global, { market: { ...market, assets, marketSections } });
}

/** Keeps the live data of the markets apart from the catalogue, so only the views that show it redraw */
export function updatePerpsLiveContexts(global: GlobalState, contexts: ApiUpdatePerpsPrices['prices']): GlobalState {
  return updatePerps(global, { liveContextById: { ...global.perps.liveContextById, ...contexts } });
}

export function markPerpsMarketLoadFailed(global: GlobalState): GlobalState {
  return global.perps.isMarketLoadFailed ? global : updatePerps(global, { isMarketLoadFailed: true });
}

export function updateAccountPerps(
  global: GlobalState,
  accountId: string,
  partial: Partial<AccountPerpsState>,
): GlobalState {
  if (!global.accounts?.byId[accountId]) return global;

  return updateAccountState(global, accountId, { perps: { ...selectAccountPerps(global, accountId), ...partial } });
}

/**
 * A snapshot that misses some books would drop the positions in them and understate the totals, so it replaces only
 * an absent snapshot. The last positions and totals stay with the new `unavailableDexs`, which mark them as
 * incomplete, and with the new `tradingAvailability`, which does not depend on the books.
 */
export function updatePerpsSnapshot(
  global: GlobalState, accountId: string, snapshot: ApiPerpsSnapshot | ApiPerpsAccountSnapshot,
) {
  const current = selectAccountPerps(global, accountId)?.snapshot;
  const isIncomplete = snapshot.unavailableDexs.length > 0;

  return updateAccountPerps(global, accountId, {
    snapshot: isIncomplete && current
      ? { ...current, unavailableDexs: snapshot.unavailableDexs, tradingAvailability: snapshot.tradingAvailability }
      : 'assets' in snapshot ? omit(snapshot, MARKET_SNAPSHOT_KEYS) : snapshot,
    isSnapshotLoadFailed: undefined,
  });
}

export function markPerpsSnapshotLoadFailed(global: GlobalState, accountId: string): GlobalState {
  if (selectAccountPerps(global, accountId)?.isSnapshotLoadFailed) return global;

  return updateAccountPerps(global, accountId, { isSnapshotLoadFailed: true });
}

export function updatePerpsChart(
  global: GlobalState,
  assetId: string,
  period: ApiPriceHistoryPeriod,
  chart: PerpsChartState,
): GlobalState {
  const chartsByAssetId = {
    ...global.perps.chartsByAssetId,
    [assetId]: { ...global.perps.chartsByAssetId[assetId], [period]: chart },
  };

  const charts = Object.entries(chartsByAssetId).flatMap(([chartAssetId, byPeriod]) => (
    Object.entries(byPeriod).map(([chartPeriod, state]) => ({
      assetId: chartAssetId,
      period: chartPeriod as ApiPriceHistoryPeriod,
      fetchedAt: state?.fetchedAt ?? 0,
    }))
  ));

  if (charts.length > CHARTS_LIMIT) {
    charts.sort((a, b) => a.fetchedAt - b.fetchedAt);

    for (const stale of charts.slice(0, charts.length - CHARTS_LIMIT)) {
      if (stale.assetId === assetId && stale.period === period) continue;

      const byPeriod = { ...chartsByAssetId[stale.assetId] };
      delete byPeriod[stale.period];
      chartsByAssetId[stale.assetId] = byPeriod;
    }
  }

  return updatePerps(global, { chartsByAssetId });
}

/**
 * Merges a history page into the loaded history. A refresh of the first page keeps the older pages already loaded,
 * so the list does not shrink while it polls. Their cursor stays only while the refreshed page reaches them: after
 * more new fills than a page holds, the next page of the refresh loads the fills between them.
 */
export function mergePerpsHistory(
  page: ApiPerpsActivityHistory,
  current?: PerpsHistoryState,
  nextPage?: ApiPerpsActivityPageRequest,
): PerpsHistoryState {
  const currentFills = current?.fills ?? [];
  // A refresh can open a gap in one list while the other list still needs the requested page.
  // Only advance a cursor that still points to that page.
  const shouldKeepTradeCursor = nextPage
    ? nextPage.cursor !== current?.nextCursor
    : !current?.isRestored && hasCommonFill(currentFills, page.fills);
  const currentIds = new Set(current?.marginTopUps?.map((entry) => entry.activityId));
  const shouldKeepTopUpCursor = !page.marginTopUps || (nextPage
    ? nextPage.marginTopUpCursor !== current?.nextMarginTopUpCursor
    : !current?.isRestored && page.marginTopUps.some((entry) => currentIds.has(entry.activityId)));

  return {
    fills: mergePerpsFills(currentFills, page.fills),
    ...((page.leverageChanges || current?.leverageChanges) && {
      leverageChanges: mergePerpsJournalEntries(current?.leverageChanges, page.leverageChanges),
    }),
    marginTopUps: mergePerpsJournalEntries(current?.marginTopUps, page.marginTopUps),
    nextMarginTopUpCursor: shouldKeepTopUpCursor ? current?.nextMarginTopUpCursor : page.nextMarginTopUpCursor,
    nextCursor: shouldKeepTradeCursor ? current?.nextCursor : page.nextCursor,
    fetchedAt: nextPage ? current?.fetchedAt : Date.now(),
  };
}

/**
 * A venue read can be a full page ahead of a stored push. Merge both journals, prefer pushed fills on a match
 * and follow the newer page's cursor when the two pages do not meet.
 */
export function mergePerpsHistoryAfterPush(
  page: ApiPerpsActivityHistory,
  current: PerpsHistoryState,
): PerpsHistoryState {
  const isPushNewer = current.fills[0]?.time > page.fills[0]?.time;
  const hasGap = page.nextCursor && !isPushNewer && !hasCommonFill(current.fills, page.fills);

  return {
    ...current,
    fills: mergePerpsFills(page.fills, current.fills),
    marginTopUps: mergePerpsJournalEntries(page.marginTopUps, current.marginTopUps),
    leverageChanges: mergePerpsJournalEntries(page.leverageChanges, current.leverageChanges),
    nextCursor: hasGap ? page.nextCursor : current.nextCursor,
  };
}

function hasCommonFill(current: ApiPerpsFill[], next: ApiPerpsFill[]) {
  const keys = new Set(current.map(getPerpsFillKey));

  return next.some((fill) => keys.has(getPerpsFillKey(fill)));
}

function mergePerpsFills(current: ApiPerpsFill[], next: ApiPerpsFill[]) {
  const byKey = new Map(current.map((fill) => [getPerpsFillKey(fill), fill]));
  for (const fill of next) {
    const key = getPerpsFillKey(fill);
    byKey.set(key, mergePerpsFill(byKey.get(key), fill));
  }

  return [...byKey.values()].sort((a, b) => b.time - a.time);
}

/** Puts the data of the last launch where the network has not brought fresher data yet */
export function restorePerpsReadCache(global: GlobalState, cache: PerpsReadCache): GlobalState {
  const chartsByAssetId = { ...global.perps.chartsByAssetId };
  for (const [assetId, byPeriod] of Object.entries(cache.chartsByAssetId ?? {})) {
    for (const [period, chart] of Object.entries(byPeriod)) {
      if (!chart?.points || chartsByAssetId[assetId]?.[period as ApiPriceHistoryPeriod]) continue;

      chartsByAssetId[assetId] = { ...chartsByAssetId[assetId], [period]: chart };
    }
  }

  global = updatePerps(global, { chartsByAssetId });

  for (const [accountId, { address, ...history }] of Object.entries(cache.historyByAccountId ?? {})) {
    if (global.accounts?.byId[accountId]?.byChain.arbitrum?.address !== address) continue;
    const perps = selectAccountState(global, accountId)?.perps;
    if (perps?.history) continue;

    global = updateAccountState(global, accountId, { perps: { ...perps, history: { ...history, isRestored: true } } });
  }

  return global;
}

export function updatePerpsMarketDetail(
  global: GlobalState,
  accountId: string,
  assetId: string,
  partial: PerpsMarketDetailState,
): GlobalState {
  const marketDetailById = selectAccountPerps(global, accountId)?.marketDetailById;

  return updateAccountPerps(global, accountId, {
    marketDetailById: {
      ...marketDetailById,
      [assetId]: { ...marketDetailById?.[assetId], ...partial },
    },
  });
}

export function updatePerpsNavigation(global: GlobalState, navigation: PerpsNavigation): GlobalState {
  return updatePerps(global, { navigation });
}

/**
 * Opens the market or the position of `assetId`. Back from it returns to the section or the Wallet screen it was opened
 * from. The market and the position of one asset are two states of one screen, so a switch between them keeps the way
 * back.
 */
export function updatePerpsAssetNavigation(
  global: GlobalState,
  screen: 'market' | 'position',
  assetId: string,
): GlobalState {
  const { navigation } = global.perps;
  const isOtherStateOfScreen = (navigation.screen === 'market' || navigation.screen === 'position')
    && navigation.screen !== screen
    && navigation.assetId === assetId;

  if (isOtherStateOfScreen) {
    return updatePerpsNavigation(global, { ...navigation, screen });
  }

  if (selectIsWalletTabActive(global)) {
    return updatePerpsNavigation(global, { screen, assetId, isOpenedFromWallet: true });
  }

  if (navigation.screen === 'section') {
    return updatePerpsNavigation(global, { ...navigation, screen, assetId });
  }

  return updatePerpsNavigation(global, { screen, assetId });
}

export function addPerpsReceipt(
  global: GlobalState,
  accountId: string,
  operationId: string,
  quote: ApiPerpsQuote,
): GlobalState {
  const perpsReceipts = selectAccountState(global, accountId)?.perpsReceipts;

  const receipt = { quote: omit(quote, ['liquidationPrice', 'estimatedLiquidationPrice']) };

  return updateAccountState(global, accountId, { perpsReceipts: { ...perpsReceipts, [operationId]: receipt } });
}

export function updatePerpsReceipt(
  global: GlobalState,
  accountId: string,
  operationId: string,
  update: Partial<PerpsOperationReceipt>,
): GlobalState {
  const perpsReceipts = selectAccountState(global, accountId)?.perpsReceipts;
  const receipt = perpsReceipts?.[operationId];
  if (!receipt) return global;

  return updateAccountState(global, accountId, {
    perpsReceipts: { ...perpsReceipts, [operationId]: { ...receipt, ...update } },
  });
}

/** Drops the receipts of operations the account no longer keeps, since the journal forgets old resolved operations */
export function prunePerpsReceipts(global: GlobalState, accountId: string): GlobalState {
  const accountState = selectAccountState(global, accountId);
  const perpsReceipts = accountState?.perpsReceipts;
  if (!perpsReceipts) return global;

  const operationIds = Object.keys(perpsReceipts);
  const keptIds = operationIds.filter((id) => accountState.perpsOperations?.[id]);
  if (keptIds.length === operationIds.length) return global;

  return updateAccountState(global, accountId, { perpsReceipts: pick(perpsReceipts, keptIds) });
}

export function hidePerpsOperationBanner(global: GlobalState, operation: ApiPerpsOperation): GlobalState {
  const { hiddenOperationStates } = global.perps;
  if (hiddenOperationStates?.[operation.id] === operation.state) return global;

  return updatePerps(global, {
    hiddenOperationStates: { ...hiddenOperationStates, [operation.id]: operation.state },
  });
}

export function setPerpsOpenedActivity(global: GlobalState, openedActivity: PerpsOpenedActivity): GlobalState {
  return updatePerps(global, { openedActivity });
}

export function clearPerpsOpenedActivity(global: GlobalState): GlobalState {
  return global.perps.openedActivity ? updatePerps(global, { openedActivity: undefined }) : global;
}

export function setPerpsTrade(global: GlobalState, trade: PerpsTradeState): GlobalState {
  return updatePerps(global, { trade });
}

/** Replaces the Near Intents deposit list. A selected token that left the list returns the form to the wallet. */
export function setPerpsDepositAssets(global: GlobalState, assets: ApiPerpsDepositAsset[]): GlobalState {
  const selected = global.perps.trade?.depositTokenId;
  const keepsSelection = !selected || assets.some((asset) => asset.tokenId === selected);

  if (keepsSelection && global.perps.depositAssets && areDeepEqual(global.perps.depositAssets, assets)) {
    return global;
  }

  const next = updatePerps(global, { depositAssets: assets });
  const trade = next.perps.trade;
  if (!trade || !selected) return next;
  if (!keepsSelection) {
    // An edit then pays with the USDC on Arbitrum, which a change of the margin has to name
    return updatePerpsTrade(next, {
      depositTokenId: undefined, preview: undefined, error: undefined,
      ...(trade.kind === 'margin' && { fundingSource: 'bridge' }),
    });
  }
  const previous = global.perps.depositAssets?.find((asset) => asset.tokenId === selected);
  const current = assets.find((asset) => asset.tokenId === selected);
  if (trade.step === 'form' && trade.kind === 'open' && previous?.priceUsd !== current?.priceUsd) {
    return updatePerpsTrade(next, { preview: undefined, error: undefined });
  }
  return next;
}

export function clearPerpsTrade(global: GlobalState): GlobalState {
  return global.perps.trade ? updatePerps(global, { trade: undefined }) : global;
}

/** Futures screens show the data of one account, so another account starts on the Futures home screen */
export function resetPerpsAccountScreens(global: GlobalState): GlobalState {
  const { navigation, trade, openedActivity } = global.perps;
  if (navigation.screen === 'home' && !trade && !openedActivity) return global;
  // The form that switches the wallet moves to it first, and the market under the form stays on screen
  if (trade && trade.accountId === global.currentAccountId) return global;

  return updatePerps(global, { navigation: { screen: 'home' }, trade: undefined, openedActivity: undefined });
}

export function updatePerpsTrade(global: GlobalState, update: Partial<PerpsTradeState>): GlobalState {
  const { trade } = global.perps;
  if (!trade) return global;

  const isErrorDetailsOutdated = 'error' in update && !('errorDetails' in update);

  return setPerpsTrade(global, { ...trade, ...update, ...(isErrorDetailsOutdated && { errorDetails: undefined }) });
}

export function updatePerpsOperation(global: GlobalState, operation: ApiPerpsOperation): GlobalState {
  const { accountId } = operation;
  if (!global.accounts?.byId[accountId]) return global;

  const operations = {
    ...global.byAccountId[accountId]?.perpsOperations,
    [operation.id]: operation,
  };
  const resolved = Object.values(operations)
    .filter((value) =>
      value.state === 'completed'
      || value.state === 'failed'
      || value.state === 'unknown'
      || value.acknowledgedAt !== undefined,
    )
    .sort((a, b) => b.createdAt - a.createdAt);
  for (const value of resolved.slice(20)) delete operations[value.id];

  return updateAccountState(global, accountId, { perpsOperations: operations });
}

function updatePerps(global: GlobalState, update: Partial<GlobalState['perps']>): GlobalState {
  return { ...global, perps: { ...global.perps, ...update } };
}
