import { addCallback } from '../../../lib/teact/teactn';

import type { GlobalState, PerpsTradeState } from '../../types';

import { IS_PERPS_SUPPORTED } from '../../../config';
import { SECOND } from '../../../util/dateFormat';
import { areSortedArraysEqual } from '../../../util/iteratees';
import { getIsPerpsTradeSending } from '../../helpers/perps';
import { endPerpsFeedbackOf } from '../../helpers/perpsFeedback';
import {
  buildPerpsReadCache, clearPerpsReadCache, loadPerpsReadCache, savePerpsReadCache,
} from '../../helpers/perpsReadCache';
import { addActionHandler, type getActions, getGlobal, setGlobal } from '../../index';
import {
  clearPerpsOpenedActivity,
  clearPerpsTrade,
  hidePerpsOperationBanner,
  resetPerpsAccountScreens,
  restorePerpsReadCache,
  setPerpsOpenedActivity,
  updateCurrentAccountState,
  updatePerpsTrade,
} from '../../reducers';
import {
  selectCurrentAccountId,
  selectCurrentAccountPerpsOperation,
  selectCurrentAccountState,
  selectFuturesRowTrade,
  selectIsFuturesEnabled,
  selectPerpsAutomaticFundingSource,
} from '../../selectors';

// The history of a Futures screen refreshes every 20 seconds, so the saved copy lags behind it by at most this much
const READ_CACHE_SAVE_DELAY = 30 * SECOND;

let prevAccountId: string | undefined;
let isReadCacheRestored = false;
let readCacheSaveTimeout: number | undefined;
let savedReadSources: unknown[] = [];
// The sources change only with these two objects, so most global changes skip building the list
let checkedByAccountId: GlobalState['byAccountId'] | undefined;
let checkedChartsByAssetId: GlobalState['perps']['chartsByAssetId'] | undefined;

// The current account changes on a switch, an import, a removal or a network change, and each of these paths sets it
// differently. Watching the result resets the Futures screens after any of them.
addCallback((global: GlobalState) => {
  const accountId = global.currentAccountId;
  if (accountId === prevAccountId) return;

  const isSwitch = prevAccountId !== undefined;
  prevAccountId = accountId;
  if (!isSwitch) return;

  // In debug builds the global a callback gets is stamped as outdated, so `setGlobal` would throw on it
  global = getGlobal();
  const newGlobal = resetPerpsAccountScreens(global);
  if (newGlobal !== global) setGlobal(newGlobal);
});

addActionHandler('afterInit', async () => {
  if (!IS_PERPS_SUPPORTED) return;

  const cache = await loadPerpsReadCache();
  if (cache) setGlobal(restorePerpsReadCache(getGlobal(), cache));

  savedReadSources = getPerpsReadSources(getGlobal());
  isReadCacheRestored = true;
});

// Saving waits for the restore, which would otherwise be overwritten by the empty state of the launch
addCallback((global: GlobalState) => {
  if (!isReadCacheRestored || readCacheSaveTimeout !== undefined) return;
  if (global.byAccountId === checkedByAccountId && global.perps.chartsByAssetId === checkedChartsByAssetId) return;

  checkedByAccountId = global.byAccountId;
  checkedChartsByAssetId = global.perps.chartsByAssetId;

  const sources = getPerpsReadSources(global);
  if (areSortedArraysEqual(sources, savedReadSources)) return;

  readCacheSaveTimeout = window.setTimeout(() => {
    readCacheSaveTimeout = undefined;
    const latest = getGlobal();
    savedReadSources = getPerpsReadSources(latest);
    void savePerpsReadCache(buildPerpsReadCache(latest));
  }, READ_CACHE_SAVE_DELAY);
});

// A reset removes every wallet, so the saved Futures data goes too. A pending save would bring it back.
addActionHandler('afterSignOut', (global, actions, payload) => {
  if (!IS_PERPS_SUPPORTED || !payload?.shouldReset) return;

  window.clearTimeout(readCacheSaveTimeout);
  readCacheSaveTimeout = undefined;
  void clearPerpsReadCache();
});

addActionHandler('hidePerpsOperationBanner', (global, _, { operationId }) => {
  const operation = selectCurrentAccountPerpsOperation(global, operationId);
  if (!operation || operation.state === 'running') return undefined;

  return hidePerpsOperationBanner(endPerpsFeedbackOf(global, operationId), operation);
});

addActionHandler('setPerpsTradeAmount', (global, actions, { amount, fraction, typedAmount }) => {
  const { trade } = global.perps;
  if (trade?.step !== 'form' || (trade.kind === 'margin' && trade.isPreparing)) return undefined;
  if (trade.amount === amount && trade.fraction === fraction) {
    return trade.typedAmount === typedAmount ? undefined : updatePerpsTrade(global, { typedAmount });
  }

  // A percentage spends a share of the selected balance, so it keeps that source
  if (fraction && trade.kind === 'open') {
    return updatePerpsTrade(global, { amount, fraction, preview: undefined, isPreparing: undefined, error: undefined });
  }

  if (trade.kind === 'margin') {
    return updatePerpsTrade(global, {
      amount, typedAmount, preview: undefined, funding: undefined, error: undefined, isPreviewLoading: undefined,
    });
  }
  return updatePerpsTradeInput(global, actions, { amount, typedAmount, fraction: undefined });
});

addActionHandler('setPerpsTradeLeverage', (global, actions, { leverage }) => {
  const { trade } = global.perps;
  if (trade?.step !== 'form' || trade.kind === 'margin' || trade.leverage === leverage) return undefined;

  return updatePerpsTradeInput(global, actions, { leverage });
});

addActionHandler('setPerpsTradeFundingSource', (global, actions, payload) => {
  const { trade } = global.perps;
  if (trade?.step !== 'form' || (trade.kind === 'margin' && trade.isPreparing)) return;

  // Until the tokens that can pay are read for this trade, an automatic choice may still give way to one of them. The
  // list from before can be of another account.
  const selection = payload.isAutomatic
    ? trade.kind !== 'open' && trade.hasLoadedDepositAssets && { isFundingPreselected: true as const }
    : { hasSelectedFundingSource: true as const };
  // The source chosen again stays as it is, with its quote, and from now on keeps its place as balances change
  const keepSource = () => {
    if (selection && (payload.isAutomatic ? !trade.isFundingPreselected : !trade.hasSelectedFundingSource)) {
      setGlobal(updatePerpsTrade(global, selection));
    }
  };

  if ('depositTokenId' in payload) {
    // A reduce and a close release margin. An open and an increase can fund the deposit with a Near Intents swap.
    if (trade.kind !== 'open' && trade.kind !== 'edit' && trade.kind !== 'margin') return;

    if (trade.depositTokenId === payload.depositTokenId) {
      keepSource();
      return;
    }

    // The wallet estimate prices USDC on Arbitrum, so it says nothing about this token
    setGlobal(updatePerpsTrade(global, {
      depositTokenId: payload.depositTokenId,
      isPreparing: undefined,
      ...selection,
      fraction: undefined,
      fundingSource: undefined,
      funding: undefined,
      fundingError: undefined,
      preview: undefined,
      isPreviewLoading: undefined,
      error: undefined,
    }));
    return;
  }

  if ((trade.fundingSource ?? 'bridge') === payload.fundingSource && !trade.depositTokenId) {
    keepSource();
    return;
  }

  // The requirements and the estimates of one source say nothing about the other
  setGlobal(updatePerpsTrade(global, {
    fundingSource: payload.fundingSource,
    isPreparing: undefined,
    ...selection,
    depositTokenId: undefined,
    ...(trade.depositTokenId ? { fraction: undefined } : undefined),
    funding: undefined,
    fundingError: undefined,
    preview: undefined,
    isPreviewLoading: trade.kind === 'edit' ? true : undefined,
    error: undefined,
  }));
  actions.loadPerpsFundingRequirements();
});

addActionHandler('setPerpsTradeStep', (global, _, { step }) => {
  const { trade } = global.perps;
  // During a wallet switch the trade already belongs to the new wallet, and it opens its form once the switch ends
  if (!trade || getIsPerpsTradeSending(trade) || trade.accountId !== selectCurrentAccountId(global)) return undefined;

  if (step === 'balanceDeposit' && trade.balanceDeposit) {
    return updatePerpsTrade(global, {
      step, balanceDeposit: { asset: trade.balanceDeposit.asset }, isPreparing: undefined,
      error: undefined, errorDetails: undefined, reviewNotice: undefined,
    });
  }

  // Going back or picking another wallet discards the quote, including a request still in flight.
  if ((trade.kind === 'open' && (step === 'form' || step === 'selectAccount'))
    || (trade.kind === 'margin' && step === 'form' && trade.step === 'review')) {
    return updatePerpsTrade(global, {
      step, quote: undefined, isPreparing: undefined, error: undefined, reviewNotice: undefined,
      previousReviewSize: undefined, previousReviewFeeLimit: undefined, preview: undefined,
    });
  }

  return updatePerpsTrade(global, { step, error: undefined, reviewNotice: undefined });
});

addActionHandler('cancelPerpsTrade', (global) => {
  // A running operation or a deposit being sent cannot be stopped, so its modal stays until the result arrives
  if (getIsPerpsTradeSending(global.perps.trade)) return undefined;

  return clearPerpsTrade(global);
});

addActionHandler('openPerpsActivity', (global, _, activity) => {
  return setPerpsOpenedActivity(global, activity);
});

addActionHandler('closePerpsActivity', (global) => {
  return clearPerpsOpenedActivity(global);
});

/**
 * The receipt of a perps row of the wallet feed. The trade of the Futures history is shown when it has loaded: it
 * carries what the venue reported. Until then the row itself tells the receipt what the journal knows, and whether
 * the operation is still under way.
 *
 * A row with no receipt opens the transfer hidden under it: a leverage change is no trade, a bare transfer belongs
 * to no market, and a wallet whose Futures is not on has no receipts at all.
 */
addActionHandler('openFuturesWalletActivity', (global, _, { id }) => {
  const byId = selectCurrentAccountState(global)?.activities?.byId;
  const activity = byId?.[id];
  if (activity?.kind !== 'perps') return undefined;

  if (selectIsFuturesEnabled(global) && selectFuturesRowTrade(global, activity)) {
    return setPerpsOpenedActivity(global, { walletActivityId: id });
  }

  const transferId = activity.extra?.reconciliation?.hiddenSourceActionIds.find((sourceId) => byId![sourceId]);

  return transferId ? updateCurrentAccountState(global, { currentActivityId: transferId }) : undefined;
});

function updatePerpsTradeInput(
  global: GlobalState, actions: ReturnType<typeof getActions>, update: Partial<PerpsTradeState>,
) {
  const trade = global.perps.trade!;
  const fundingSource = selectPerpsAutomaticFundingSource(global, { ...trade, ...update });

  // Nested actions read the new source after this input update
  if (fundingSource === 'bridge') actions.loadPerpsFundingRequirements();

  return updatePerpsTrade(global, {
    ...update,
    isPreparing: undefined,
    preview: undefined,
    isPreviewLoading: trade.kind === 'edit' ? true : undefined,
    error: undefined,
    ...(fundingSource && { fundingSource, depositTokenId: undefined, fraction: undefined, funding: undefined }),
  });
}

// The parts of the state the saved copy is built from, compared by reference to tell that it changed
function getPerpsReadSources(global: GlobalState): unknown[] {
  return [
    global.perps.chartsByAssetId,
    ...Object.values(global.byAccountId).map(({ perps }) => perps?.history),
  ];
}
