import type {
  ApiAccountWithChain,
  ApiActivity,
  ApiActivityTimestamps,
  ApiBalanceByTokenId,
  OnApiUpdate,
  OnUpdatingStatusChange,
  UTXOChain,
} from '../../types';
import type { BalanceSignals, SnapshotScope } from './util/balanceSocket';

import { parseAccountId } from '../../../util/account';
import { getActivityTokenIds, getIsActivityPending } from '../../../util/activities';
import { getChainConfig } from '../../../util/chain';
import { focusAwareDelay } from '../../../util/focusAwareDelay';
import { compact } from '../../../util/iteratees';
import { logDebugError } from '../../../util/logs';
import { pause, throttle } from '../../../util/schedulers';
import { createUtxoBalanceSocket } from './util/balanceSocket';
import { fetchStoredWallet } from '../../common/accounts';
import { getUtxoBackendSocket } from '../../common/backendSocket';
import {
  activeWalletTiming,
  inactiveWalletTiming,
  periodToMs,
} from '../../common/polling/utils';
import { swapReplaceActivities } from '../../common/swap';
import { sendUpdateTokens } from '../../common/tokens';
import { txCallbacks } from '../../common/txCallbacks';
import { BalanceStream } from '../../common/websocket/balanceStream';
import { FIRST_TRANSACTIONS_LIMIT } from '../../constants';
import { isBackendTransportEnabled } from '../../transport/config';
import { getTokenActivitySlice, parseUtxoTransaction } from './activities';
import { normalizeAddress } from './address';
import { UTXO_EDGE_CACHE_MS } from './constants';
import { fetchAccountAssets } from './wallet';

/** Blockbook fetches are fast; on import they can finish before the account lands in global state. */
const INITIAL_BALANCE_PUSH_ATTEMPTS = 3;
const INITIAL_BALANCE_PUSH_DELAY_MS = 600;
const RECOVERY_RETRY_MS = 3000;
const FALLBACK_HISTORY_INTERVAL_MS = 30000;

type IsCurrent = () => boolean;

export function setupActivePolling<C extends UTXOChain>(
  chain: C,
  accountId: string,
  account: ApiAccountWithChain<C>,
  onUpdate: OnApiUpdate,
  onUpdatingStatusChange: OnUpdatingStatusChange,
  newestActivityTimestamps: ApiActivityTimestamps,
  _shouldResetBalances?: boolean,
): NoneToVoidFunction {
  if (isBackendTransportEnabled()) {
    return () => {};
  }

  const { address } = account.byChain[chain];

  const activityPolling = setupActivityPolling(
    chain,
    accountId,
    newestActivityTimestamps,
    onUpdate,
    onUpdatingStatusChange.bind(undefined, 'activities'),
  );

  const balancePolling = setupBalancePolling(
    chain,
    accountId,
    address,
    true,
    activityPolling.update,
    activityPolling.onSocketUpdate,
    onUpdatingStatusChange.bind(undefined, 'balance'),
  );

  activityPolling.update();

  return () => {
    activityPolling.stop();
    balancePolling.stop();
  };
}

export function setupInactivePolling<C extends UTXOChain>(
  chain: C,
  accountId: string,
  account: ApiAccountWithChain<C>,
  onUpdate: OnApiUpdate,
): NoneToVoidFunction {
  if (isBackendTransportEnabled()) {
    return () => {};
  }

  const { address } = account.byChain[chain];

  const balancePolling = setupBalancePolling(
    chain,
    accountId,
    address,
    false,
    () => {},
    onUpdate,
  );

  return balancePolling.stop;
}

function setupActivityPolling(
  chain: UTXOChain,
  accountId: string,
  newestActivityTimestamps: ApiActivityTimestamps,
  onUpdate: OnApiUpdate,
  onUpdatingStatusChange: (isUpdating: boolean) => void,
) {
  const initialTimestamps = compact(Object.values(newestActivityTimestamps));
  let newestConfirmedActivityTimestamp = initialTimestamps.length ? Math.max(...initialTimestamps) : undefined;

  let pendingRecovery: IsCurrent | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const live = new Map<string, { until: number; pendingTimestamp?: number }>();
  const accept = (activity: ApiActivity) => !stopped && !live.has(activity.id);
  const publish: OnApiUpdate = (event) => {
    if (!stopped) onUpdate(event);
  };

  const onSocketUpdate: OnApiUpdate = (event) => {
    if (event.type === 'newActivities') {
      for (const activity of event.activities) {
        live.set(activity.id, {
          until: Date.now() + UTXO_EDGE_CACHE_MS,
          pendingTimestamp: getIsActivityPending(activity) ? activity.timestamp : undefined,
        });
      }
    }
    onUpdate(event);
  };

  let didEmptyIncrementalRecovery = false;

  async function rawUpdate() {
    if (stopped) return;
    clearTimeout(retry);
    const recovery = pendingRecovery;
    pendingRecovery = undefined;
    // Prune only before a read. A slow cached response must never supersede a push received in flight.
    for (const [id, { until, pendingTimestamp }] of live) {
      if (until >= Date.now()) continue;
      live.delete(id);
      // A later confirmed row may already have advanced the cursor past a reorg.
      if (pendingTimestamp !== undefined && newestConfirmedActivityTimestamp !== undefined) {
        newestConfirmedActivityTimestamp = Math.min(newestConfirmedActivityTimestamp, pendingTimestamp - 1);
      }
    }

    onUpdatingStatusChange(true);

    try {
      if (newestConfirmedActivityTimestamp === undefined) {
        const result = await loadInitialActivities(chain, accountId, publish, accept);
        const timestamps = compact(Object.values(result));

        newestConfirmedActivityTimestamp = timestamps.length ? Math.max(...timestamps) : undefined;
      } else {
        const result = await loadNewActivities(chain, accountId, newestConfirmedActivityTimestamp, publish, accept);
        if (stopped) return;
        const newTimestamps = compact(Object.values(result));

        if (newTimestamps.length && Math.max(...newTimestamps) > newestConfirmedActivityTimestamp) {
          newestConfirmedActivityTimestamp = Math.max(newestConfirmedActivityTimestamp, Math.max(...newTimestamps));
        } else if (!newTimestamps.length && !didEmptyIncrementalRecovery && !recovery) {
          didEmptyIncrementalRecovery = true;
          newestConfirmedActivityTimestamp = undefined;
          const initialResult = await loadInitialActivities(chain, accountId, publish, accept);
          const initialTimestamps = compact(Object.values(initialResult));
          newestConfirmedActivityTimestamp = initialTimestamps.length ? Math.max(...initialTimestamps) : undefined;
        }
      }
    } catch (err) {
      if (recovery?.()) {
        retry = setTimeout(() => {
          if (recovery()) update();
        }, RECOVERY_RETRY_MS);
      }
      logDebugError(`utxo:${chain}:setupActivityPolling`, err);
    } finally {
      onUpdatingStatusChange(false);
    }
  }

  const throttledUpdate = throttle(rawUpdate, () => focusAwareDelay(...periodToMs(activeWalletTiming.minPollDelay)));

  function update(recovery?: IsCurrent) {
    pendingRecovery ??= recovery;
    throttledUpdate();
  }

  function stop() {
    stopped = true;
    clearTimeout(retry);
  }

  return { update, stop, onSocketUpdate };
}

export function setupUtxoBackendActivityTracking(
  chain: UTXOChain,
  accountId: string,
  address: string,
  activityUpdate: NoneToVoidFunction,
  onUpdate: OnApiUpdate,
  balance?: BalanceSignals,
  isActive = true,
) {
  const { network } = parseAccountId(accountId);
  const subscriptionAddress = normalizeAddress(chain, address, network);
  const watcher = getUtxoBackendSocket(network).watchWallets([{
    chain,
    address: subscriptionAddress,
    events: ['activity'],
    ...(balance && { isActive, onCoverage: balance.onCoverage }),
  }], {
    onConnect: balance ? () => balance.onSubscribed(activityUpdate) : activityUpdate,
    onNewActivities: ({ utxoActivityUpdate, isUtxoResync }) => {
      const willRefresh = balance?.onChange(!utxoActivityUpdate, isUtxoResync);
      if (!isActive) return;
      if (!utxoActivityUpdate) {
        if (!willRefresh) activityUpdate();
        return;
      }

      const activity = parseUtxoTransaction(
        utxoActivityUpdate.chain,
        network,
        subscriptionAddress,
        utxoActivityUpdate.rawTransaction,
      );

      onUpdate({
        type: 'newActivities',
        accountId,
        chain: utxoActivityUpdate.chain,
        activities: [{
          ...activity,
          confirmations: utxoActivityUpdate.confirmations,
          maxConfirmations: utxoActivityUpdate.maxConfirmations,
          etaSeconds: utxoActivityUpdate.etaSeconds,
          status: utxoActivityUpdate.status,
        }],
      });
    },
  });

  return () => watcher.destroy();
}

function setupBalancePolling(
  chain: UTXOChain,
  accountId: string,
  address: string,
  isActive: boolean,
  activityUpdate: (recovery?: IsCurrent) => void,
  onUpdate: OnApiUpdate,
  onUpdatingStatusChange?: (isUpdating: boolean) => void,
) {
  const { network } = parseAccountId(accountId);

  let latestBalances: ApiBalanceByTokenId | undefined;
  let lastHistoryAt = Date.now();
  let isConnected = () => false;

  function requestHistory(recovery?: IsCurrent) {
    lastHistoryAt = Date.now();
    activityUpdate(recovery);
  }

  let pending: { isCurrent: IsCurrent; scope: SnapshotScope | 'retry' } | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let fetchingHistory = false;
  const balanceStream = new BalanceStream({
    chain,
    wsClient: createUtxoBalanceSocket(network, chain, {
      accountId,
      isActive,
      watchBackend: (signals) => {
        isConnected = signals.isConnected;
        return setupUtxoBackendActivityTracking(chain, accountId, address, requestHistory, onUpdate, signals, isActive);
      },
      refresh: (isCurrent, scope) => {
        if (!pending?.isCurrent() || pending.scope === 'balance' || scope === 'recovery') {
          pending = { isCurrent, scope };
        }
        balanceStream.refreshFromSocket(isCurrent);
      },
    }),
    network,
    address,
    sendUpdateTokens: () => sendUpdateTokens(onUpdate),
    fallbackPollingOptions: isActive ? { ...activeWalletTiming, pollOnEverySocketConnect: true } : inactiveWalletTiming,
    fetchBalancesCb: async (...args) => {
      // Polls run serially. A recovery must fetch history even if the balance is unchanged, but only once.
      clearTimeout(retry);
      const snapshot = pending?.isCurrent() ? pending : undefined;
      pending = undefined;
      const recovery = snapshot?.scope === 'recovery' ? snapshot.isCurrent : undefined;
      const needsFallback = isActive && !isConnected() && Date.now() - lastHistoryAt >= FALLBACK_HISTORY_INTERVAL_MS;
      fetchingHistory = needsFallback || Boolean(snapshot && snapshot.scope !== 'balance');
      if (fetchingHistory && snapshot?.scope !== 'retry') requestHistory(recovery);
      try {
        return { balances: await fetchAccountAssets(chain, ...args) };
      } catch (error) {
        if (!recovery?.()) throw error;
        retry = setTimeout(() => {
          if (!recovery() || pending) return;
          pending = { isCurrent: recovery, scope: 'retry' };
          balanceStream.refreshFromSocket(recovery);
        }, RECOVERY_RETRY_MS);
        logDebugError(`utxo:${chain}:recovery`, error);
        throw error;
      }
    },
  });

  function publishBalances(balances: ApiBalanceByTokenId) {
    onUpdate({
      type: 'updateBalances',
      accountId,
      chain,
      balances,
    });
  }

  balanceStream.onUpdate((balances) => {
    latestBalances = balances;
    publishBalances(balances);
    if (!fetchingHistory) requestHistory();
  });

  if (onUpdatingStatusChange) {
    balanceStream.onLoadingChange(onUpdatingStatusChange);
  }

  balanceStream.start();

  let stopped = false;

  async function pushInitialBalances() {
    for (let attempt = 1; attempt < INITIAL_BALANCE_PUSH_ATTEMPTS; attempt++) {
      await pause(INITIAL_BALANCE_PUSH_DELAY_MS);
      if (stopped) return;

      if (latestBalances) {
        publishBalances(latestBalances);
      } else {
        balanceStream.markWalletActiveAndForcePoll();
      }
    }

    if (latestBalances) requestHistory();
  }

  if (isActive) {
    void pushInitialBalances();
  }

  return {
    stop() {
      stopped = true;
      clearTimeout(retry);
      balanceStream.destroy();
    },
  };
}

async function loadInitialActivities(
  chain: UTXOChain,
  accountId: string,
  onUpdate: OnApiUpdate,
  accept: (activity: ApiActivity) => boolean,
): Promise<ApiActivityTimestamps> {
  try {
    const { network } = parseAccountId(accountId);
    const { address } = await fetchStoredWallet(accountId, chain);

    const { activities: rawActivities, hasMore: mainHistoryHasMore } = await getTokenActivitySlice(
      chain,
      network,
      address,
      undefined,
      undefined,
      FIRST_TRANSACTIONS_LIMIT,
    );

    const activities = (await swapReplaceActivities(accountId, rawActivities, undefined, true)).filter(accept);

    activities
      .slice()
      .reverse()
      .forEach((activity) => {
        txCallbacks.runCallbacks(activity);
      });

    const result: ApiActivityTimestamps = {};
    const byTokenId: Record<string, ApiActivity[]> = {};
    for (const activity of activities) {
      for (const tokenId of getActivityTokenIds(activity)) {
        (byTokenId[tokenId] ??= []).push(activity);
        if (!getIsActivityPending(activity)) {
          result[tokenId] ??= activity.timestamp;
        }
      }
    }

    const newestConfirmedActivity = activities.find((activity) => !getIsActivityPending(activity));
    if (!Object.keys(result).length && newestConfirmedActivity) {
      result[getChainConfig(chain).nativeToken.tokenId] = newestConfirmedActivity.timestamp;
    }

    onUpdate({
      type: 'initialActivities',
      chain,
      accountId,
      mainActivities: activities,
      mainHistoryHasMore,
      byTokenId,
    });

    return result;
  } catch (err) {
    // Ensure `areInitialActivitiesLoaded[chain] = true` even on failure so
    // `waitInitialActivityLoading` unblocks and other chains stay visible.
    onUpdate({
      type: 'initialActivities',
      chain,
      accountId,
      mainActivities: [],
      byTokenId: {},
    });
    throw err;
  }
}

async function loadNewActivities(
  chain: UTXOChain,
  accountId: string,
  newestActivityTimestamp: number,
  onUpdate: OnApiUpdate,
  accept: (activity: ApiActivity) => boolean,
): Promise<ApiActivityTimestamps> {
  const { network } = parseAccountId(accountId);
  const { address } = await fetchStoredWallet(accountId, chain);

  const { activities: rawActivities } = await getTokenActivitySlice(
    chain,
    network,
    address,
    undefined,
    newestActivityTimestamp,
    FIRST_TRANSACTIONS_LIMIT,
  );

  const result: ApiActivityTimestamps = {};
  if (!rawActivities.length) return result;

  const replaced = await swapReplaceActivities(accountId, rawActivities, undefined, true, undefined, 'live');
  const activities = replaced.filter(accept);
  const confirmed = rawActivities.find((activity) => accept(activity) && !getIsActivityPending(activity));
  if (confirmed) {
    result[getChainConfig(chain).nativeToken.tokenId] = confirmed.timestamp;
  }

  activities
    .slice()
    .reverse()
    .forEach((activity) => {
      txCallbacks.runCallbacks(activity);
    });

  if (activities.length > 0) {
    onUpdate({
      type: 'newActivities',
      chain,
      activities,
      accountId,
    });
  }

  return result;
}
