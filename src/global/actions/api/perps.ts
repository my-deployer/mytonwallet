import type { ApiPerpsAccountSnapshot } from '../../../api/types';
import type { GlobalState, PerpsHistoryState } from '../../types';

import { areDeepEqual } from '../../../util/areDeepEqual';
import { MINUTE } from '../../../util/dateFormat';
import generateUniqueId from '../../../util/generateUniqueId';
import { pick } from '../../../util/iteratees';
import { callApi, onApiReady } from '../../../api';
import {
  isPerpsMarginChange, isPerpsOrderFollowable, isPerpsWithdrawalInProgress,
} from '../../../api/common/perps';
import {
  findPerpsOperationFill,
  findPerpsOrderOperation,
  findPerpsReceiptPosition,
  getIsPerpsTradeSending,
  getPerpsStoppedProceedsWithdrawal,
  getPerpsUncertainStep,
  hasPerpsAmount,
  isPerpsAmountEqual,
  isPerpsNumber,
  PERPS_DEFAULT_LEVERAGE,
} from '../../helpers/perps';
import { endPerpsFeedbackOf } from '../../helpers/perpsFeedback';
import { executingOperationIds, isSameOperation, isSameWithdrawal } from '../../helpers/perpsSubmission';
import { addActionHandler, type getActions, getGlobal, setGlobal } from '../../index';
import {
  MARKET_SNAPSHOT_KEYS,
  markPerpsMarketLoadFailed,
  markPerpsSnapshotLoadFailed,
  mergePerpsHistory,
  mergePerpsHistoryAfterPush,
  setPerpsTrade,
  updateAccountPerps,
  updatePerpsChart,
  updatePerpsMarket,
  updatePerpsMarketAsset,
  updatePerpsMarketDetail,
  updatePerpsReceipt,
  updatePerpsSnapshot,
  updatePerpsTrade,
} from '../../reducers';
import {
  isPerpsChartStale,
  selectAccountPerps,
  selectAccountPerpsOperation,
  selectCanReadPerps,
  selectCurrentAccountId,
  selectCurrentAccountPerps,
  selectCurrentAccountPerpsOperation,
  selectCurrentAccountPerpsPosition,
  selectCurrentAccountState,
  selectIsFuturesEnabled,
  selectIsTransportEnabled,
  selectPerpsAutomaticFundingSource,
  selectPerpsMarketAsset,
} from '../../selectors';

// As often as the iOS app refreshes the catalogue
const PERPS_MARKET_REFRESH_INTERVAL = MINUTE;

let marketRequestId = 0;
let snapshotRequestId = 0;
let lastStreamUpdate: { snapshot: ApiPerpsAccountSnapshot; expiresAt: number } | undefined;
let latestSnapshotLoad: { accountId: string; langCode: string; promise: Promise<void> } | undefined;
const chartRequestIds = new Map<string, number>();
// Keyed by the account and the page, so a refresh of the first page never drops the next page or another account
const historyRequests = new Map<string, { source?: 'public'; hasPush: boolean }>();
const detailRequestIds = new Map<string, number>();
const reconcilingAccountIds = new Set<string>();
// The inputs of the last receipt details by operation, since the snapshot refreshes far more often than they change
const receiptDetailsInputs = new Map<string, unknown[]>();
const SESSION_STARTED_AT = Date.now();

addActionHandler('loadPerpsMarket', async (global, _, payload) => {
  if (!selectIsFuturesEnabled(global)) return;

  // The SDK fetches the catalogue on its own when its cache holds another language
  const { langCode } = global.settings;
  const requestId = ++marketRequestId;
  const { liveContextById } = global.perps;

  const market = await callApi('perpsGetMarketSnapshot', langCode, payload?.force ? { force: true } : undefined);
  if (requestId !== marketRequestId) return;

  global = getGlobal();
  const hasNewerLiveContexts = global.perps.liveContextById !== liveContextById;
  setGlobal(market
    ? updatePerpsMarket(global, market, langCode, hasNewerLiveContexts)
    : markPerpsMarketLoadFailed(global));
});

// A disconnected worker may never settle its request. Let the next poll reach the new worker.
onApiReady(() => {
  latestSnapshotLoad = undefined;
  lastStreamUpdate = undefined;
});

addActionHandler('watchPerpsPrices', (global, _, { isWatching }) => {
  if (isWatching && !selectIsFuturesEnabled(global)) return;

  lastStreamUpdate = undefined;
  // A replacement worker has no prices yet, even when the previous worker never sent a fallback.
  if (global.perps.liveContextById) {
    setGlobal({ ...global, perps: { ...global.perps, liveContextById: undefined } });
  }
  void callApi('perpsWatchPrices', isWatching);
});

addActionHandler('loadPerpsSnapshot', (global, actions, payload) => {
  const accountId = selectCurrentAccountId(global);
  if (!accountId || !selectCanReadPerps(global)) return;
  const account = selectCurrentAccountPerps(global);
  if (payload?.isFallback && lastStreamUpdate && account?.snapshot === lastStreamUpdate.snapshot
    && Date.now() < lastStreamUpdate.expiresAt && !account.isSnapshotLoadFailed && global.perps.market) {
    // The stream only updates the account. Prices and liquidation warnings still need a fresh catalogue.
    if (Date.now() - global.perps.market.assetsFetchedAt >= PERPS_MARKET_REFRESH_INTERVAL) {
      actions.loadPerpsMarket({ force: true });
    }
    return;
  }
  // Regular polls share a slow read. An explicit refresh after a trade still needs a post-trade snapshot.
  const { langCode } = global.settings;
  if (payload?.isFallback && latestSnapshotLoad?.accountId === accountId && latestSnapshotLoad.langCode === langCode) {
    return latestSnapshotLoad.promise;
  }

  const promise = loadPerpsSnapshot(global, actions, accountId, ++snapshotRequestId).finally(() => {
    if (latestSnapshotLoad?.promise === promise) latestSnapshotLoad = undefined;
  });
  latestSnapshotLoad = { accountId, langCode, promise };
  return promise;
});

async function loadPerpsSnapshot(
  global: ReturnType<typeof getGlobal>, actions: ReturnType<typeof getActions>, accountId: string, requestId: number,
): Promise<void> {
  // The positions take mark prices and liquidation warnings from the catalogue, which the SDK keeps until a refresh
  const { market } = global.perps;
  const isMarketOutdated = market && Date.now() - market.assetsFetchedAt >= PERPS_MARKET_REFRESH_INTERVAL;

  const { langCode } = global.settings;
  const { liveContextById } = global.perps;
  const previous = selectAccountPerps(global, accountId)?.snapshot;
  const snapshot = await callApi(
    'perpsGetSnapshot', accountId, langCode, isMarketOutdated ? { forceAssets: true } : undefined,
  );
  // A form waiting on an older request needs the state the newest refresh publishes.
  if (requestId !== snapshotRequestId) return latestSnapshotLoad?.promise;

  global = getGlobal();
  // A push while this read was in flight wins, but the catalogue in the response may still be newer.
  const hasPush = selectAccountPerps(global, accountId)?.snapshot !== previous;
  if (!snapshot) {
    if (!hasPush) setGlobal(markPerpsSnapshotLoadFailed(global, accountId));
    return;
  }

  if (!global.perps.market || snapshot.assetsFetchedAt > global.perps.market.assetsFetchedAt) {
    global = updatePerpsMarket(
      global,
      pick(snapshot, MARKET_SNAPSHOT_KEYS),
      langCode,
      global.perps.liveContextById !== liveContextById,
    );
  }
  if (hasPush) {
    setGlobal(global);
    return;
  }
  applyAccountSnapshot(global, actions, accountId, snapshot);
}

addActionHandler('apiUpdate', (global, actions, update) => {
  if (update.type !== 'updatePerpsPositions' || update.accountId !== selectCurrentAccountId(global)
    || !selectCanReadPerps(global)) return;

  const { type, accountId, streamExpiresAt, ...snapshot } = update;
  if (streamExpiresAt !== undefined && streamExpiresAt <= Date.now()) return;
  lastStreamUpdate = streamExpiresAt ? { snapshot, expiresAt: streamExpiresAt } : undefined;
  applyAccountSnapshot(global, actions, accountId, snapshot);
});

function applyAccountSnapshot(
  global: GlobalState, actions: ReturnType<typeof getActions>, accountId: string, snapshot: ApiPerpsAccountSnapshot,
) {
  global = updatePerpsSnapshot(global, accountId, snapshot);
  const { trade } = global.perps;

  // Until the user picks a source, the form follows the balance: a wallet switch opens the form before the new wallet's
  // balance arrives, and a deposit or a withdrawal elsewhere can change which source covers the order
  const isBalanceComplete = Boolean(snapshot.spendableUsdcByDex) && !snapshot.unavailableDexs.length;
  const isFormIdle = trade?.accountId === accountId && accountId === selectCurrentAccountId(global)
    && trade.step === 'form' && !trade.isPreparing && trade.fraction === undefined;
  const automaticSource = isBalanceComplete && isFormIdle && selectPerpsAutomaticFundingSource(global, trade);
  if (automaticSource) {
    setGlobal(updatePerpsTrade(global, {
      fundingSource: automaticSource,
      depositTokenId: undefined,
      funding: undefined,
      fundingError: undefined,
      preview: undefined,
      error: undefined,
    }));
    actions.loadPerpsFundingRequirements();
    return;
  }

  setGlobal(global);

  // Opens read the live balance directly. An empty edit still gets its balance from the funding requirements.
  const tradeDex = trade && selectPerpsMarketAsset(global, trade.assetId)?.dex;
  const spendableUsdc = tradeDex !== undefined ? snapshot.spendableUsdcByDex?.[tradeDex] : undefined;
  if (
    isFormIdle && trade.kind === 'edit' && !hasPerpsAmount(trade.amount)
    && trade.fundingSource === 'balance' && trade.funding && isPerpsNumber(spendableUsdc)
    && !isPerpsAmountEqual(spendableUsdc, trade.funding.usdcBalance)
  ) {
    actions.loadPerpsFundingRequirements();
  }

  if (
    trade?.accountId === accountId && trade.step === 'balanceWithdrawal' && trade.balanceWithdrawal
    // A refresh that failed for another reason keeps its error, so the next snapshots do not repeat it
    && !trade.isPreparing && (trade.error === 'PerpsDataOutdated'
      || (!trade.error && !isSameWithdrawal(snapshot.balanceWithdrawal, trade.balanceWithdrawal)))
  ) {
    actions.preparePerpsBalanceWithdrawal();
  }
}

addActionHandler('loadPerpsCandles', async (global, _, { assetId, period }) => {
  if (!isPerpsChartStale(global.perps.chartsByAssetId[assetId]?.[period])) return;

  const requestKey = `${assetId}:${period}`;
  const requestId = (chartRequestIds.get(requestKey) ?? 0) + 1;
  chartRequestIds.set(requestKey, requestId);

  const points = await callApi('perpsGetCandles', assetId, period);
  if (chartRequestIds.get(requestKey) !== requestId) return;

  global = getGlobal();
  // `perpsGetCandles` throws unless every point is a pair of a time and a price, so `map` only types them as pairs
  setGlobal(updatePerpsChart(global, assetId, period, points
    ? { points: points.map(([time, price]) => [time, price]), fetchedAt: Date.now() }
    : { ...global.perps.chartsByAssetId[assetId]?.[period], hasError: true }));
});

function getHistoryPage(history?: PerpsHistoryState, isNextPage?: boolean) {
  const cursor = isNextPage ? history?.nextCursor : undefined;
  const marginTopUpCursor = isNextPage ? history?.nextMarginTopUpCursor : undefined;
  if (isNextPage && ((!cursor && !marginTopUpCursor) || history?.isLoading)) return undefined;

  return { cursor, marginTopUpCursor, marginTopUpLimit: !isNextPage || marginTopUpCursor ? 20 : undefined };
}

addActionHandler('loadPerpsMarketDetail', async (global, actions, { assetId, isNextPage }) => {
  const accountId = selectCurrentAccountId(global);
  if (!accountId || !selectCanReadPerps(global)) return;

  const current = selectCurrentAccountPerps(global)?.marketDetailById?.[assetId];
  const page = getHistoryPage(current?.history, isNextPage);
  if (!page) return;

  const catalogueAsset = selectPerpsMarketAsset(global, assetId);
  const requestKey = `${accountId}:${assetId}:${Boolean(isNextPage)}`;
  const requestId = (detailRequestIds.get(requestKey) ?? 0) + 1;
  detailRequestIds.set(requestKey, requestId);

  if (current?.history) {
    setGlobal(updatePerpsMarketDetail(global, accountId, assetId, {
      history: { ...current.history, isLoading: true },
    }));
  }

  const { langCode } = global.settings;
  // Once the market's trades end, read only its journal without another market or exchange read.
  const journalOnly = page.marginTopUpCursor && !page.cursor;
  const detail = journalOnly ? undefined : await callApi('perpsGetAssetDetail', accountId, assetId, page, langCode);
  const history = journalOnly
    ? await callApi('perpsGetActivityHistory', accountId, { ...page, marginTopUpAsset: assetId })
    : detail?.history;
  if (detailRequestIds.get(requestKey) !== requestId) return;

  global = getGlobal();
  const loaded = selectAccountPerps(global, accountId)?.marketDetailById?.[assetId];
  if (!history) {
    setGlobal(updatePerpsMarketDetail(global, accountId, assetId, {
      hasError: true,
      history: loaded?.history && { ...loaded.history, isLoading: undefined },
    }));
    return;
  }

  // History belongs to the requesting wallet. Only the current wallet can update the shared catalogue.
  const isCurrentAccount = selectCurrentAccountId(global) === accountId;
  const hasLanguageChanged = global.settings.langCode !== langCode;
  const hasNewerCatalogueAsset = selectPerpsMarketAsset(global, assetId) !== catalogueAsset;
  const isStalePage = isNextPage && (current?.asset !== loaded?.asset || hasNewerCatalogueAsset);
  const asset = hasLanguageChanged || isStalePage ? undefined : detail?.asset;

  if (isCurrentAccount && !hasNewerCatalogueAsset && asset
    && (!loaded?.asset || Boolean(asset.isDelisted) !== Boolean(catalogueAsset?.isDelisted))) {
    global = updatePerpsMarketAsset(global, asset);
  }
  global = updatePerpsMarketDetail(global, accountId, assetId, {
    ...(asset && { asset }),
    history: mergePerpsHistory(history, loaded?.history, isNextPage ? page : undefined),
    hasError: undefined,
  });
  setGlobal(global);

  if (isCurrentAccount && hasLanguageChanged) actions.loadPerpsMarketDetail({ assetId });
});

addActionHandler('apiUpdate', (global, actions, update) => {
  if (update.type !== 'updatePerpsHistory' || !selectIsTransportEnabled(global)
    || update.accountId !== selectCurrentAccountId(global) || !selectCanReadPerps(global)) return;

  const { accountId, history } = update;
  const current = selectCurrentAccountPerps(global);
  const refresh = historyRequests.get(`${accountId}:false`);
  if (refresh) refresh.hasPush = true;
  setGlobal(updateAccountPerps(global, accountId, {
    history: mergePerpsHistory(history, current?.history),
    hasActivityHistory: current?.hasActivityHistory || history.hasActivity,
  }));

  const { assetId } = global.perps.navigation;
  if (assetId && current?.marketDetailById?.[assetId]) actions.loadPerpsMarketDetail({ assetId });
});

addActionHandler('loadPerpsHistory', async (global, _, payload) => {
  const accountId = selectCurrentAccountId(global);
  if (!accountId || !selectCanReadPerps(global)) return;

  const isNextPage = payload?.isNextPage;
  const current = selectCurrentAccountPerps(global)?.history;
  const options = getHistoryPage(current, isNextPage);
  if (!options) return;

  const requestKey = `${accountId}:${Boolean(isNextPage)}`;
  // Keep the public source for an overlapping poll. A worker restart can leave the earlier request unanswered.
  const request = { source: payload?.source ?? historyRequests.get(requestKey)?.source, hasPush: false };
  historyRequests.set(requestKey, request);

  if (current) {
    setGlobal(updateAccountPerps(global, accountId, { history: { ...current, isLoading: true } }));
  }

  const page = await callApi(
    'perpsGetActivityHistory', accountId, options, request.source,
  );
  if (historyRequests.get(requestKey) !== request) return;
  historyRequests.delete(requestKey);

  global = getGlobal();
  const accountPerps = selectAccountPerps(global, accountId);
  const loaded = accountPerps?.history;
  if (!page) {
    if (request.hasPush) return;

    setGlobal(updateAccountPerps(global, accountId, {
      history: loaded
        ? { ...loaded, isLoading: undefined, hasError: true }
        : { fills: [], hasError: true },
    }));
    return;
  }

  const history = request.hasPush && loaded
    ? mergePerpsHistoryAfterPush(page, loaded)
    : mergePerpsHistory(page, loaded, isNextPage ? options : undefined);
  // The exchange can return trades even when the independent journal read fails
  const isJournalMissing = !request.hasPush && options.marginTopUpLimit !== undefined && !page.marginTopUps;
  setGlobal(updateAccountPerps(global, accountId, {
    history: isJournalMissing ? { ...history, hasError: true } : history,
    // Past trades are never forgotten, so a page without them cannot bring the onboarding back
    hasActivityHistory: accountPerps?.hasActivityHistory || page.hasActivity,
  }));
});

/**
 * Reading an order before the SDK registers it can prevent submission. A margin transfer can be reconciled once
 * its execution call settles, including when the worker disconnected before reporting the outcome.
 */
addActionHandler('reconcilePerpsOperations', async (global, actions) => {
  const accountId = selectCurrentAccountId(global);
  if (!accountId || reconcilingAccountIds.has(accountId)) return;

  const account = selectCurrentAccountState(global);
  const operations = Object.values(account?.perpsOperations ?? {}).filter((operation) => (
    (operation.state !== 'completed' || isPerpsWithdrawalInProgress(operation)
      || findPerpsOrderOperation(operation, account?.operations)?.state === 'needsAuthorization'
      || getPerpsUncertainStep(operation, account?.operations) === 'withdrawal')
    && operation.state !== 'failed'
    && (isPerpsMarginChange(operation.kind) || isPerpsOrderFollowable(operation)
      || operation.state !== 'running' || operation.createdAt < SESSION_STARTED_AT)
    && !executingOperationIds.has(operation.id)
  ));
  if (!operations.length) return;

  reconcilingAccountIds.add(accountId);
  try {
    for (const operation of operations) {
      // The SDK reads a running operation it does not execute as unknown. In the extension it may still execute one
      // that an earlier popup started, so the state changes only with its answer.
      const restored = await callApi('perpsReconcileOperation', accountId, operation);
      // The user may have changed the operation meanwhile, and that change wins
      const current = selectAccountPerpsOperation(getGlobal(), accountId, operation.id);
      if (
        restored && current === operation && isSameOperation(restored, operation) && !areDeepEqual(restored, operation)
      ) {
        actions.apiUpdate({ type: 'perpsOperationUpdated', operation: restored });
      }
    }
  } finally {
    reconcilingAccountIds.delete(accountId);
  }
});

addActionHandler('openPerpsOperation', (global, actions, { operationId }) => {
  const accountId = selectCurrentAccountId(global);
  const operation = selectCurrentAccountPerpsOperation(global, operationId);
  if (!accountId || !operation || getIsPerpsTradeSending(global.perps.trade)) return;

  // Its toast goes as it opens, which the trade set below carries, and its trade in Activity sets on its own
  global = endPerpsFeedbackOf(global, operationId);

  // An order whose withdrawal of proceeds stopped shows that failure in its status, not its trade
  const isWithdrawalStopped = Boolean(
    getPerpsStoppedProceedsWithdrawal(operation, selectCurrentAccountState(global)?.operations),
  );
  const fill = operation.state === 'completed' && !operation.error && !isWithdrawalStopped
    ? findPerpsOperationFill(
      operation, selectCurrentAccountPerps(global)?.history?.fills, selectCurrentAccountState(global)?.operations,
    )
    : undefined;
  const asset = fill && selectPerpsMarketAsset(global, operation.assetId);
  if (fill?.eventKind && asset && fill.coin === asset.name) {
    setGlobal(global);
    actions.openPerpsActivity({ fill });
    return;
  }

  const position = selectCurrentAccountPerpsPosition(global, operation.assetId);
  const isEndedBalanceWithdrawal = operation.kind === 'withdraw' && operation.state !== 'running'
    && Boolean(operation.balanceWithdrawal)
    && !getPerpsUncertainStep(operation, selectCurrentAccountState(global)?.operations);

  setGlobal(setPerpsTrade(global, {
    id: generateUniqueId(),
    accountId,
    step: isEndedBalanceWithdrawal || (isPerpsMarginChange(operation.kind)
      && selectCurrentAccountState(global)?.perpsReceipts?.[operationId]) ? 'receipt' : 'status',
    assetId: operation.assetId,
    // The status screen reads only the operation, so without a position the side and the leverage are placeholders
    side: position?.side ?? 'long',
    amount: '',
    leverage: position?.raw.leverage.value ?? PERPS_DEFAULT_LEVERAGE,
    operationId,
  }));
});

addActionHandler('loadPerpsReceiptDetails', async (global, _, { operationId }) => {
  const accountId = selectCurrentAccountId(global);
  const accountState = selectCurrentAccountState(global);
  const operation = accountState?.perpsOperations?.[operationId];
  const receipt = accountState?.perpsReceipts?.[operationId];
  if (!accountId || !operation || !receipt) return;

  const perps = selectAccountPerps(global, accountId);
  const fill = findPerpsOperationFill(operation, perps?.history?.fills, accountState.operations);
  const position = receipt.position
    ?? findPerpsReceiptPosition(operation, receipt.quote, perps?.snapshot, fill);
  if (position !== receipt.position) {
    setGlobal(updatePerpsReceipt(global, accountId, operationId, { position }));
  }

  // The inputs are compared by content, since each reload of the history and the snapshot brings new objects
  const inputs = [operation, position, fill];
  if (receipt.details && areDeepEqual(receiptDetailsInputs.get(operationId), inputs)) return;

  const details = await callApi('perpsGetReceiptDetails', {
    quote: receipt.quote,
    operation,
    position,
    fill,
  });
  if (!details) return;

  receiptDetailsInputs.set(operationId, inputs);
  setGlobal(updatePerpsReceipt(getGlobal(), accountId, operationId, { details }));
});
