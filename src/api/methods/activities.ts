import type {
  ApiActivity,
  ApiChain,
  ApiFetchActivitySliceOptions,
  ApiFetchTransactionByIdOptions,
  ApiTransactionActivity,
  OnApiUpdate,
} from '../types';

import { DEBUG } from '../../config';
import { throwIfAborted } from '../../util/abortSignal';
import { getActivityChains, getBackendRowId, isSwapRow, parseTxId } from '../../util/activities';
import {
  areActivitiesSortedAndUnique,
  mergeSortedActivities,
  mergeSortedActivitiesToMaxTime,
} from '../../util/activities/order';
import { getChainConfig, getOrderedAccountChains } from '../../util/chain';
import { unique } from '../../util/iteratees';
import { logDebug, logDebugError } from '../../util/logs';
import { getChainByTokenId } from '../../util/tokens';
import chains from '../chains';
import { fetchStoredAccount, getAccountChainWallet } from '../common/accounts';
import { swapReplaceActivities } from '../common/swap';
import {
  fetchActivityDetailsViaDataSource,
  fetchActivitySliceViaDataSource,
  refreshHeldActivitiesViaTransport,
} from '../transport';

export type ActivitySliceResult = {
  activities: ApiActivity[];
  hasMore: boolean;
  /**
   * Activities at or before this time can be missing from `activities`, and every newer one is there. A chain's slice
   * that hit the limit stops at its oldest activity. A shorter one stops just before its oldest activity: some chains
   * drop entries they cannot show, so a full page of entries can come back short, and its oldest second incomplete.
   * Unset when no chain returned an activity.
   */
  completeAfter?: number;
  /** Set when a chain's slice failed to load; none of its activities are in `activities` */
  hasFailedChain?: boolean;
};

let onUpdate: OnApiUpdate | undefined;

export function initActivities(_onUpdate: OnApiUpdate) {
  onUpdate = _onUpdate;
}

/**
 * `requiredChains` are the chains whose rows the caller needs, every chain by default. The others are still read, as the
 * row of a swap paid from outside the wallet comes with the history of the chain it pays out on, but their outage
 * neither fails the read nor sets `hasFailedChain`.
 */
export async function fetchPastActivities(
  accountId: string,
  limit: number,
  tokenId?: string,
  toTimestamp?: number,
  options?: { signal?: AbortSignal; shouldThrowOnError?: boolean; requiredChains?: ApiChain[] },
): Promise<ActivitySliceResult | undefined> {
  const { signal, shouldThrowOnError = false, requiredChains } = options ?? {};
  try {
    if (tokenId) {
      const { activities, hasMore, completeAfter } = await fetchTokenActivitySlice(
        accountId, limit, tokenId, toTimestamp, signal,
      );

      return { activities, hasMore, completeAfter };
    }

    const result = await fetchAllActivitySlice(accountId, limit, toTimestamp, signal, requiredChains);
    return result;
  } catch (err) {
    throwIfAborted(signal);
    logDebugError('fetchPastActivities', tokenId, err);
    if (shouldThrowOnError) throw err;
    return undefined;
  }
}

/**
 * To be called after an `initialAccountActivities` update is applied, with the pending rows of the backend the app
 * still holds that the update did not carry: its swaps (`::backend-swap`) and perps operations (`::backend-perps`).
 * The backend transport answers with `newActivities` updates of those rows as they are now.
 *
 * The backend deletes an exchange nobody paid once it expired, so a held exchange it has no row of comes back expired
 * in a `newActivities` update, as `fetchSwaps` ended one the swap history answered 404 for.
 *
 * One call names 100 rows at most, and the backend refuses more. An app that holds more has a stale history: it
 * forgets what it holds beyond the update instead, and reads it again as the user scrolls.
 */
export async function refreshHeldActivities(accountId: string, activities: ApiActivity[]) {
  // A local row is named by the backend row that replaces it
  const backendIds = activities.map((activity) => getBackendRowId(activity) ?? activity.id);
  const missingIds = new Set(await refreshHeldActivitiesViaTransport(accountId, unique(backendIds)));
  const expired: ApiActivity[] = activities.flatMap((activity, index) => (
    missingIds.has(backendIds[index]) && isSwapRow(activity) && activity.cex ? [{ ...activity, status: 'expired' }] : []
  ));

  if (expired.length) onUpdate?.({ type: 'newActivities', accountId, activities: expired });
}

async function fetchTokenActivitySlice(
  accountId: string,
  limit: number,
  tokenId: string,
  toTimestamp?: number,
  signal?: AbortSignal,
): Promise<ActivitySliceResult> {
  const chain = getChainByTokenId(tokenId);

  // The backend transport answers with the swap rows already merged
  return fetchActivitySliceViaDataSource(
    {
      accountId,
      tokenId,
      toTimestamp,
      limit,
      ...(signal && { signal }),
    },
    [chain],
    async (options) => {
      // An account without a wallet in the token's network has no history there, and the network's history loader
      // throws without a wallet
      if (!getAccountChainWallet(await fetchStoredAccount(options.accountId), chain)) {
        return { activities: [], hasMore: false };
      }

      const slice = await fetchAndCheckActivitySlice(chain, options);
      const activities = await swapReplaceActivities(accountId, slice.activities, tokenId, undefined, signal);

      return { ...slice, activities };
    },
    onUpdate,
  );
}

async function fetchAllActivitySlice(
  accountId: string,
  limit: number,
  toTimestamp?: number,
  signal?: AbortSignal,
  requiredChains?: ApiChain[],
): Promise<ActivitySliceResult> {
  // An account with a wallet the transport does not serve reads its whole history from the chains, as one merged list
  const accountChains = getOrderedAccountChains((await fetchStoredAccount(accountId)).byChain);

  return fetchActivitySliceViaDataSource(
    {
      accountId,
      limit,
      toTimestamp,
      ...(signal && { signal }),
    },
    accountChains,
    (options) => fetchAllActivitySliceFromChains(
      options.accountId,
      options.limit!,
      options.toTimestamp,
      options.signal,
      requiredChains,
    ),
    onUpdate,
  );
}

async function fetchAllActivitySliceFromChains(
  accountId: string,
  limit: number,
  toTimestamp?: number,
  signal?: AbortSignal,
  requiredChains?: ApiChain[],
): Promise<ActivitySliceResult> {
  const account = await fetchStoredAccount(accountId);
  // `getOrderedAccountChains` drops stored keys absent from CHAIN_CONFIG; without it a stale
  // chain crashes `getChainConfig(...).chainStandard` and silently aborts the whole slice.
  const accountChains = getOrderedAccountChains(account.byChain);

  const deduplicatedChains = unique(accountChains.map(getSliceChain));
  // The account can store a wallet for only some of the chains that share a slice
  const requiredSliceChains = requiredChains?.map(getSliceChain);

  // `Promise.allSettled` so a single chain failure (transient API error, unknown token, stale account)
  // does not erase the whole batch. Failed chains contribute an empty slice; the rest stay visible.
  const settled = await Promise.allSettled(
    // The `fetchActivitySlice` method of all chains must return sorted activities
    deduplicatedChains.map((chain) =>
      fetchAndCheckActivitySlice(chain, {
        accountId,
        toTimestamp,
        limit,
        ...(signal && { signal }),
      }, { shouldFetchCrossChain: true }),
    ),
  );
  throwIfAborted(signal);

  let firstRejection: Error | undefined;
  let hasFailedChain: true | undefined;
  const results: ActivitySliceResult[] = settled.map((settledResult, index) => {
    if (settledResult.status === 'fulfilled') {
      return settledResult.value;
    }
    logDebugError(`fetchAllActivitySlice ${deduplicatedChains[index]}`, settledResult.reason);
    if (!requiredSliceChains || requiredSliceChains.includes(deduplicatedChains[index])) {
      firstRejection ??= settledResult.reason;
      hasFailedChain = true;
    }
    return { activities: [], hasMore: false };
  });

  // If every chain came back empty and at least one failed, we cannot tell "real end of history"
  // from "transient outage". Surface the failure so `fetchPastActivities` returns `undefined` and
  // the UI retries on the next scroll instead of marking the history as ended.
  if (firstRejection && results.every((r) => !r.activities.length)) {
    throw firstRejection;
  }

  const activityLists = results.map((r) => r.activities);
  // Initial fetch aligns chains to the newest shared floor.
  // Past pagination keeps every chain's older slice.
  const rawActivities = toTimestamp !== undefined
    ? mergeSortedActivities(...activityLists)
    : mergeSortedActivitiesToMaxTime(...activityLists);
  const activities = await swapReplaceActivities(accountId, rawActivities, undefined, undefined, signal);
  const hasMore = results.some((r) => r.hasMore);
  const boundaries = results.flatMap(({ completeAfter }) => (completeAfter === undefined ? [] : [completeAfter]));
  const completeAfter = boundaries.length ? Math.max(...boundaries) : undefined;

  return { activities, hasMore, completeAfter, hasFailedChain };
}

export function decryptComment(accountId: string, activity: ApiTransactionActivity, enclaveToken?: string) {
  const { encryptedComment } = activity;
  if (!encryptedComment) {
    return activity.comment ?? '';
  }

  const chain = getActivityChains(activity)[0];
  if (chain) {
    return chains[chain].decryptComment({ accountId, activity: { ...activity, encryptedComment }, enclaveToken });
  }

  return '';
}

export async function fetchActivityDetails(accountId: string, activity: ApiActivity, signal?: AbortSignal) {
  return fetchActivityDetailsViaDataSource(
    accountId,
    activity,
    signal,
    async (resolvedAccountId, resolvedActivity, resolvedSignal) => {
      for (const chain of getActivityChains(resolvedActivity)) {
        const newActivity = await chains[chain].fetchActivityDetails(
          resolvedAccountId,
          resolvedActivity,
          resolvedSignal,
        );
        throwIfAborted(resolvedSignal);
        if (newActivity) {
          return newActivity;
        }
      }

      // No chain has details to add, so the activity stops waiting for them
      return { ...resolvedActivity, shouldLoadDetails: undefined };
    },
  );
}

export async function fetchTransactionById(
  { chain, network, walletAddress, ...restOptions }: ApiFetchTransactionByIdOptions & { chain: ApiChain },
): Promise<ApiActivity[]> {
  const isTxId = 'txId' in restOptions;
  const options = isTxId
    ? { chain, network, txId: restOptions.txId, walletAddress }
    : { chain, network, txHash: restOptions.txHash, walletAddress };

  logDebug('fetchTransactionById', options);

  return chains[chain].fetchTransactionById(options);
}

function getSliceChain(chain: ApiChain) {
  return getChainConfig(chain).chainStandard || chain;
}

async function fetchAndCheckActivitySlice(
  chain: ApiChain,
  options: ApiFetchActivitySliceOptions,
  {
    shouldFetchCrossChain = false,
  }: { shouldFetchCrossChain?: boolean } = {},
): Promise<ActivitySliceResult> {
  const chainStandard = getChainConfig(chain).chainStandard;

  let activities: ApiActivity[] = [];

  if (shouldFetchCrossChain && chainStandard && !options.tokenId) {
    activities = await chains[chain].crosschain!.fetchCrossChainActivitySlice(options);
  } else {
    activities = await chains[chain].fetchActivitySlice(options);
  }
  throwIfAborted(options.signal);

  // Sorting is important for `mergeSortedActivities`, so it's checked in the debug mode
  if (DEBUG && !areActivitiesSortedAndUnique(activities)) {
    logDebugError(`The all activity slice of ${chain} is not sorted properly or has duplicates`, options);
  }

  // A page that hits the limit may cut the last trace (e.g. some swap legs without the rest). The cut trace is
  // trimmed so that the next page loads it whole and the swap summary nets every leg.
  if (options.limit && activities.length === options.limit) {
    const trimmed = trimPageBoundaryTrace(activities);

    return { activities: trimmed, hasMore: true, completeAfter: trimmed[trimmed.length - 1].timestamp };
  }

  return {
    activities,
    hasMore: false,
    completeAfter: activities.length ? activities[activities.length - 1].timestamp - 1 : undefined,
  };
}

const MAX_TRIMMED_BOUNDARY_ACTIVITIES = 10;

function trimPageBoundaryTrace(activities: readonly ApiActivity[]): ApiActivity[] {
  const traceIdOf = (activity: ApiActivity) => parseTxId(activity.id).hash;
  const boundaryTraceId = activities.length ? traceIdOf(activities[activities.length - 1]) : undefined;
  if (!boundaryTraceId) return [...activities];

  let firstTrimmedIndex = activities.length;
  while (firstTrimmedIndex > 0 && traceIdOf(activities[firstTrimmedIndex - 1]) === boundaryTraceId) {
    firstTrimmedIndex--;
  }

  const trimmedCount = activities.length - firstTrimmedIndex;
  // An empty page would stall pagination, and a trace larger than the limit cannot be completed by paging anyway
  if (firstTrimmedIndex === 0 || trimmedCount >= MAX_TRIMMED_BOUNDARY_ACTIVITIES) return [...activities];

  return activities.slice(0, firstTrimmedIndex);
}
