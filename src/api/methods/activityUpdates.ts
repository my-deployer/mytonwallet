import type { ApiActivity, ApiChain, ApiSwapActivity } from '../types';

import { parseAccountId } from '../../util/account';
import { getActivityChains, getIsActivityPendingForUser, isSwapRow, parseTxId } from '../../util/activities';
import { getIsSupportedChain } from '../../util/chain';
import { unique } from '../../util/iteratees';
import { logDebugError } from '../../util/logs';
import { pause } from '../../util/schedulers';
import { fetchStoredAccount } from '../common/accounts';
import { reconcileFuturesUpdate } from '../common/activities/futuresReconciler';
import {
  getSwapRowBackendId,
  getSwapRowKeys,
  normalizeIdentifier,
  preserveActivityStatusProgress,
  reconcileActivityUpdate as projectActivityUpdate,
} from '../common/activities/swapReconciler';
import {
  ARE_SWAP_ROUTES_SHOWN, getSwapHistoryAddressByChain, swapGetHistory, swapGetHistoryByAddresses, swapItemToActivity,
} from '../common/swap';
import { isBackendTransportEnabled, isTransportServingChain } from '../transport/config';
import { isSameTokenAddress } from './activityAddress';
import { requireSwapMethods } from './optional';

export type ReconcileActivityUpdateResult = Awaited<ReturnType<typeof reconcileActivityUpdate>>;

type ActivitiesPatch = {
  accountId: string;
  upsert: ApiActivity[];
  removeIds: string[];
  replacedIds: Record<string, string>;
};

const PRE_RENDER_BACKEND_TIMEOUT_MS = 1500;

/**
 * Projects a live activity update for a platform store. Two backend lookups happen before render so that rows are
 * hidden under their swap in the same commit instead of flickering as separate rows: a pending trace whose hash no
 * known swap row carries (a swap submitted from another device) is looked up by hash, and a new visible raw
 * transaction arriving while a CEX swap is pending refreshes the provider state.
 */
export async function reconcileActivityUpdate(
  accountId: string,
  previousActivities: readonly ApiActivity[],
  confirmedActivities: readonly ApiActivity[],
  pendingActivities?: readonly ApiActivity[],
  options: {
    contextActivities?: readonly ApiActivity[];
    forceCexRefreshTimeoutMs?: number;
    /** The chain the update names (`newActivities`), which tells who sent it when it brings no activity */
    chain?: ApiChain;
  } = {},
) {
  const incomingActivities = [...(pendingActivities ?? []), ...confirmedActivities];
  const contextActivities = options.contextActivities ?? previousActivities;
  const timeoutMs = options.forceCexRefreshTimeoutMs ?? PRE_RENDER_BACKEND_TIMEOUT_MS;
  // The backend transport projects what it sends against the swap rows and follows the swaps itself: nothing is looked
  // up here, and its swap rows are left as they come
  const isProjectedByBackend = getIsProjectedByBackend(accountId, incomingActivities, options.chain);
  const [swapRowsOfPendingTraces, cexPatch] = !isProjectedByBackend ? await Promise.all([
    fetchSwapRowsOfPendingTraces(
      accountId,
      pendingActivities ?? [],
      [...previousActivities, ...contextActivities, ...confirmedActivities],
      timeoutMs,
    ),
    fetchActiveCexPatchBeforeRender(accountId, incomingActivities, contextActivities, timeoutMs),
  ]) : [[], undefined] as const;
  // The perps rows come after the swaps: a local row of this SDK gives way to its backend row, and hides its leg
  // until then
  const result = reconcileFuturesUpdate(
    projectActivityUpdate(
      previousActivities,
      [...confirmedActivities, ...swapRowsOfPendingTraces],
      pendingActivities,
      contextActivities,
      { isProjectedByBackend },
    ),
    previousActivities,
    contextActivities,
    isSameTokenAddress,
  );

  const patch: ActivitiesPatch = {
    accountId,
    upsert: result.upsert,
    removeIds: result.removeIds,
    replacedIds: result.replacedIds,
  };
  if (!cexPatch) {
    return { confirmedActivities: result.confirmedActivities, pendingActivities: result.pendingActivities, patch };
  }

  const mergedPatch = mergeActivityPatches(patch, cexPatch);
  const upsertById = new Map(mergedPatch.upsert.map((activity) => [activity.id, activity]));
  const apply = (activity: ApiActivity) => upsertById.get(activity.id) ?? activity;

  return {
    confirmedActivities: result.confirmedActivities.map(apply),
    pendingActivities: result.pendingActivities?.map(apply),
    patch: mergedPatch,
  };
}

/**
 * Whether the backend transport sent the activities. The wallet reads the chains the transport does not serve on the
 * network of the account (EVM on the testnet) itself, and an update of such a chain is projected as without the
 * transport. An update that names its chain is of that chain.
 */
function getIsProjectedByBackend(accountId: string, activities: readonly ApiActivity[], chain?: ApiChain) {
  if (!isBackendTransportEnabled()) return false;

  const { network } = parseAccountId(accountId);
  if (chain) return isTransportServingChain(chain, network);

  // The far side of a swap can be an asset of no chain the wallet has
  return activities.every((activity) => getActivityChains(activity).every((activityChain) => (
    !getIsSupportedChain(activityChain) || isTransportServingChain(activityChain, network)
  )));
}

/**
 * The socket delivers a pending trace before any history enrichment. When no known swap row carries its hash, the
 * swap was submitted elsewhere (another device) and its row is fetched by hash so the trace is projected under it
 * from the first render. Both history endpoints answer with rows matching either the hashes or a time window, so
 * the window is collapsed to the current moment.
 */
async function fetchSwapRowsOfPendingTraces(
  accountId: string,
  pendingActivities: readonly ApiActivity[],
  knownActivities: readonly ApiActivity[],
  timeoutMs: number,
): Promise<ApiSwapActivity[]> {
  const knownKeys = new Set(knownActivities.filter(isSwapRow).flatMap(getSwapRowKeys));
  const hashes = unique(pendingActivities
    .filter((activity) => !isSwapRow(activity))
    .flatMap((activity) => [activity.externalMsgHashNorm, parseTxId(activity.id).hash])
    .map(normalizeIdentifier)
    .filter((hash): hash is string => Boolean(hash) && !knownKeys.has(hash)));
  if (!hashes.length) return [];

  const rows = await Promise.race([
    (async () => {
      const addressByChain = getSwapHistoryAddressByChain(await fetchStoredAccount(accountId));
      const now = Date.now();
      const params = { fromTimestamp: now, toTimestamp: now, hashes };
      const [cexRows, dexRows] = await Promise.all([
        Object.keys(addressByChain).length
          ? swapGetHistoryByAddresses(addressByChain, { ...params, isCex: true })
          : [],
        addressByChain.ton ? swapGetHistory(addressByChain.ton, { ...params, isCex: false }) : [],
      ]);
      return [...cexRows, ...dexRows];
    })().catch((err) => {
      logDebugError('fetchSwapRowsOfPendingTraces', err);
      return [];
    }),
    pause(timeoutMs).then(() => []),
  ]);

  return rows.map((row) => swapItemToActivity(row))
    // The history adds the row of the route to a hop, which an app that does not know routes did not ask for
    .filter((row) => ARE_SWAP_ROUTES_SHOWN || getSwapRowKeys(row).some((key) => hashes.includes(key)));
}

async function fetchActiveCexPatchBeforeRender(
  accountId: string,
  incomingActivities: readonly ApiActivity[],
  contextActivities: readonly ApiActivity[],
  timeoutMs: number,
) {
  const hasVisibleRawTransaction = incomingActivities.some((activity) => {
    return activity.kind === 'transaction' && activity.shouldHide !== true;
  });
  if (!hasVisibleRawTransaction) return undefined;

  const pendingCexSwaps = contextActivities.filter((activity): activity is ApiSwapActivity => {
    return isSwapRow(activity) && Boolean(activity.cex) && getIsActivityPendingForUser(activity);
  });
  if (!pendingCexSwaps.length) return undefined;

  const projectionContext = uniqueActivitiesById([...contextActivities, ...incomingActivities]);
  const result = await Promise.race([
    requireSwapMethods().fetchSwaps(
      accountId,
      unique(pendingCexSwaps.map(getSwapRowBackendId)).map((id) => ({ id, chain: 'ton' as const })),
      projectionContext,
      { forceProviderRefresh: true },
    ).catch(() => undefined),
    pause(timeoutMs).then(() => undefined),
  ]);

  const patch = result?.patch;
  return patch && (patch.upsert.length || patch.removeIds.length) ? patch : undefined;
}

function mergeActivityPatches(first: ActivitiesPatch, second: ActivitiesPatch): ActivitiesPatch {
  const upsertById = new Map<string, ApiActivity>();
  for (const activity of first.upsert) upsertById.set(activity.id, activity);
  for (const activity of second.upsert) {
    upsertById.set(activity.id, preserveActivityStatusProgress(upsertById.get(activity.id), activity));
  }

  return {
    ...first,
    upsert: Array.from(upsertById.values()),
    removeIds: unique([...first.removeIds, ...second.removeIds]),
    replacedIds: { ...first.replacedIds, ...second.replacedIds },
  };
}

function uniqueActivitiesById(activities: readonly ApiActivity[]) {
  const byId = new Map<string, ApiActivity>();
  for (const activity of activities) byId.set(activity.id, activity);
  return Array.from(byId.values());
}
