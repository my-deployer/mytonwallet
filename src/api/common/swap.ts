import type {
  ApiAccountAny, ApiActivity, ApiChain, ApiPerpsEnrichActivitiesResult, ApiSwapActivity, ApiSwapHistoryItem,
  ApiSwapRouteSummary,
} from '../types';
import type { PerpsDepositSource } from './activities/swapReconciler';
import { TOKEN_ADDRESS_FORMAT_BY_CHAIN } from '../types/misc';

import { IS_AIR_APP, SWAP_API_VERSION, TONCOIN } from '../../config';
import { throwIfAborted } from '../../util/abortSignal';
import { parseAccountId } from '../../util/account';
import { buildBackendSwapId, getActivityTokenIds, parseTxId } from '../../util/activities';
import { getOrderedAccountChains, getTokenIdsSupportingCexSwap } from '../../util/chain';
import { omitUndefined, unique } from '../../util/iteratees';
import legacyTokenIds from '../../util/legacyTokenIds.json';
import { logDebugError } from '../../util/logs';
import { getRelayableCexDepositHash } from '../../util/swap/cexDepositFee';
import { getIsPassedByRoute } from '../../util/swap/route';
import { buildTokenId, parseTokenId } from '../../util/tokenId';
import { getChainByTokenId } from '../../util/tokens';
import { labelPerpsDepositActivities, projectSwapActivities } from './activities/swapReconciler';
import { fetchStoredAccount } from './accounts';
import { callBackendGet, callBackendPost } from './backend';
import { getBackendConfigCache } from './cache';
import { isPerpsSwapFunding, PERPS_CCTP_DEPOSIT_CHAIN } from './perps';
import { getTokenByAddress, getTokenById } from './tokens';

type SwapHistoryAddressByChain = Partial<Record<ApiChain, string>>;

// A provider's refusal of a build whose new quote fell under the minimum asked, as Jupiter, Uniswap and Omniston word it
export const PRICE_MOVED_BUILD_ERROR = /quote moved below the requested minimum output$/;

const BACKEND_DEX_CHAINS = new Set<ApiChain>([
  'ton',
  'ethereum',
  'base',
  'bnb',
  'polygon',
  'arbitrum',
  'avalanche',
  'optimism',
  'monad',
  'hyperliquid',
  'robinhood',
  'arc',
]);

/** iOS and Android do not know a route yet, and show every hop as the separate swap it is */
export const ARE_SWAP_ROUTES_SHOWN = !IS_AIR_APP;

export function getSwapHistoryAddressByChain(account: Pick<ApiAccountAny, 'byChain'>) {
  return getOrderedAccountChains(account.byChain).reduce((result, chain) => {
    const address = account.byChain[chain]?.address;
    if (address) result[chain] = address;
    return result;
  }, {} as SwapHistoryAddressByChain);
}

export async function swapGetHistory(address: string, params: {
  fromTimestamp?: number;
  toTimestamp?: number;
  status?: ApiSwapHistoryItem['status'];
  isCex?: boolean;
  asset?: string;
  hashes?: string[];
}, signal?: AbortSignal): Promise<ApiSwapHistoryItem[]> {
  const { swapVersion } = await getBackendConfigCache();

  const items = await callBackendPost<ApiSwapHistoryItem[]>(`/swap/history/${address}`, {
    ...params,
    swapVersion: swapVersion ?? SWAP_API_VERSION,
  }, { signal });

  return items.map(convertSwapItemToTrusted);
}

export async function swapGetHistoryByAddresses(addressByChain: SwapHistoryAddressByChain, params: {
  fromTimestamp?: number;
  toTimestamp?: number;
  isCex?: boolean;
  token?: string;
  hashes?: string[];
}, signal?: AbortSignal): Promise<ApiSwapHistoryItem[]> {
  const { swapVersion } = await getBackendConfigCache();

  const items = await callBackendPost<ApiSwapHistoryItem[]>('/swap/history/by-addresses', {
    ...params,
    addressByChain,
    swapVersion: swapVersion ?? SWAP_API_VERSION,
  }, { signal });

  return items.map(convertSwapItemToTrusted);
}

export async function swapGetHistoryItem(
  address: string,
  id: string,
  options: { authToken?: string; forceProviderRefresh?: boolean } = {},
): Promise<ApiSwapHistoryItem> {
  const { swapVersion } = await getBackendConfigCache();

  const item = await callBackendGet<ApiSwapHistoryItem>(`/swap/history/${address}/${id}`, {
    swapVersion: swapVersion ?? SWAP_API_VERSION,
    forceProviderRefresh: options.forceProviderRefresh || undefined,
  }, options.authToken ? { 'X-Auth-Token': options.authToken } : undefined);

  return convertSwapItemToTrusted(item);
}

export function swapItemToActivity(swap: ApiSwapHistoryItem, chain?: ApiChain): ApiSwapActivity {
  const from = getSwapItemTokenId(swap.from, chain);

  return dropUnknownSwapRoute({
    ...swap,
    id: buildBackendSwapId(swap.id),
    kind: 'swap',
    from,
    to: getSwapItemTokenId(swap.to, chain),
    shouldLoadDetails: !swap.cex || Boolean(getRelayableCexDepositHash({ ...swap, from })),
    ...(swap.route && { route: convertRouteTokenIds(swap.route) }),
    // The swap kept for a Futures deposit, one another swap of a route took over, or a hop of a route that shows on
    // another row never shows, also where a platform stores it without the SDK's projection
    ...((swap.perpsDeposit || swap.isReplaced || swap.routeSwapId) && { shouldHide: true }),
  });
}

function convertRouteTokenIds(route: ApiSwapRouteSummary): ApiSwapRouteSummary {
  return {
    ...route,
    hops: route.hops.map((hop) => ({ ...hop, from: getSwapItemTokenId(hop.from), to: getSwapItemTokenId(hop.to) })),
  };
}

/** Leaves a row as the plain swap it would be without its route, for an app that does not know routes */
export function dropUnknownSwapRoute<T extends ApiActivity>(activity: T): T {
  if (ARE_SWAP_ROUTES_SHOWN || activity.kind !== 'swap' || !(activity.route || activity.routeSwapId)) return activity;

  const isHiddenAnyway = activity.isReplaced
    || activity.extra?.reconciliation?.reason === 'ton-partial-failure-deaggregated';

  return {
    ...activity,
    route: undefined,
    routeSwapId: undefined,
    ...(activity.routeSwapId && !isHiddenAnyway && { shouldHide: undefined }),
  };
}

/**
 * Whether only the route tells that the swap of the row was sent: its hash never came, so the row by itself is an unsent
 * quote. An app that does not know routes is not given such a row, not even hidden: it would hide the chain's own action
 * too, which the local row of the swap knows the hash of.
 */
export function getIsSentByRouteAlone(
  { route, cex, status, msgHash, hashes }: Pick<ApiSwapHistoryItem, 'route' | 'cex' | 'status' | 'msgHash' | 'hashes'>,
) {
  return Boolean(route) && !cex && !msgHash && !hashes.length && status !== 'completed' && status !== 'failed';
}

export function getSwapItemTokenId(asset: string, legacyChain?: ApiChain) {
  if (parseTokenId(asset)) return asset;
  if (asset === 'TON' || asset === TONCOIN.symbol) return TONCOIN.tokenId;
  if (legacyChain && TOKEN_ADDRESS_FORMAT_BY_CHAIN[legacyChain]) {
    try {
      return buildTokenId(legacyChain, asset);
    } catch {
      // The legacy CEX wire can carry a currency ID rather than an address.
    }
  }
  return getTokenByAddress(asset)?.tokenId ?? asset;
}

/**
 * A swap deposit's fill can land after the origin transfer, and the journal row is written before the
 * chain time, so the lookup reaches past both ends of the chain slice
 */
const SWAP_DEPOSIT_ACTIVITY_WINDOW_MS = 10 * 60 * 1000;

/**
 * The swap deposits of Futures the perps journal knows around a chain slice, each with the exchange it names.
 * `hasBackendSwap` tells that the backend keeps a swap for one of them, which the swap history then returns.
 */
// FIXME: move this as other reconcilers to backend as part of transportSDK implementation
async function fetchSwapPerpsDeposits(address: string, fromTime: number, toTime: number, isLive: boolean) {
  let hasBackendSwap = false;
  const deposits: PerpsDepositSource[] = [];

  if (process.env.NO_EXTRA_FEATURES !== '1') {
    try {
      const journal = await callBackendPost<ApiPerpsEnrichActivitiesResult>('/perps/enrichActivities', {
        chain: 'hyperliquid',
        address,
        startTime: Math.max(0, fromTime - SWAP_DEPOSIT_ACTIVITY_WINDOW_MS),
        endTime: toTime + SWAP_DEPOSIT_ACTIVITY_WINDOW_MS,
      });

      for (const { context } of journal?.contexts ?? []) {
        const {
          fundingSource, depositTxHash, correlationId, depositAddress, depositMemo, swapId,
        } = context;
        // A journal row with a deposit address and no source is a Near Intents one
        const source = isPerpsSwapFunding(fundingSource) ? fundingSource : depositAddress ? 'nearIntents' : undefined;
        if (!source || !depositTxHash) continue;

        hasBackendSwap ||= Boolean(swapId);
        // The journal reports a missing memo as `null`
        deposits.push({
          hash: depositTxHash,
          swap: depositAddress ? omitUndefined({
            swapId: correlationId || depositAddress,
            depositAddress,
            depositMemo: depositMemo || undefined,
            source,
            ...(isLive && swapId && { backendSwapId: swapId }),
          }) : undefined,
        });
      }
    } catch (err) {
      logDebugError('fetchSwapPerpsDeposits', err);
    }
  }

  return { deposits, hasBackendSwap };
}

export function getSwapHistoryTokenFilter(tokenId: string) {
  if (tokenId.endsWith(':native') && tokenId !== TONCOIN.tokenId) {
    return Object.entries(legacyTokenIds).find(([, id]) => id === tokenId)?.[0] ?? tokenId;
  }
  return getBackendDexHistoryAssetFilter(tokenId);
}

export async function patchSwapItem(options: {
  address: string;
  swapId: string;
  authToken: string;
  msgHash?: string;
  msgHashNormalized?: string;
  /** `msgHash` is the hash of the body of a W5 request our relay delivers, not of a message */
  withW5Gasless?: boolean;
  error?: string;
}) {
  const {
    address, swapId, authToken, msgHash, msgHashNormalized, withW5Gasless, error,
  } = options;

  const { swapVersion } = await getBackendConfigCache();

  return callBackendPost<ApiSwapHistoryItem | undefined>(`/swap/history/${address}/${swapId}/update`, {
    swapVersion: swapVersion ?? SWAP_API_VERSION,
    msgHash,
    msgHashNormalized,
    withW5Gasless,
    error,
  }, {
    method: 'PATCH',
    authToken,
  });
}

/**
 * Merges backend swaps into a sorted slice of chain activities. History loads include rows of the slice's time window
 * as well as its hashes; live updates ask by hash alone and only admit rows with an identified source in the slice.
 * Cross-chain rows are read by every account address, backend DEX rows by the TON history address.
 * The perps journal of the same window names the Near Intents deposits of Futures: one the backend keeps a swap for
 * is followed by that swap, any other is only labelled. The label holds when the swap history gives no answer.
 */
export async function swapReplaceActivities(
  accountId: string,
  /** Must be sorted */
  activities: ApiActivity[],
  tokenId?: string,
  isToNow?: boolean,
  signal?: AbortSignal,
  mode: 'history' | 'live' = 'history',
): Promise<ApiActivity[]> {
  if (!activities.length || parseAccountId(accountId).network === 'testnet') {
    return activities;
  }

  let deposits: PerpsDepositSource[] = [];

  try {
    const addressByChain = getSwapHistoryAddressByChain(await fetchStoredAccount(accountId));
    const tonAddress = addressByChain.ton;

    const timestamps = activities.map(({ timestamp }) => timestamp);
    const fromTime = Math.min(...timestamps);
    const toTime = isToNow ? Date.now() : Math.max(...timestamps);
    const hashes = unique(activities.flatMap((activity) => [
      parseTxId(activity.id).hash,
      activity.externalMsgHashNorm,
    ].filter((hash): hash is string => Boolean(hash))));

    const isLive = mode === 'live';
    const perpsAddress = addressByChain[PERPS_CCTP_DEPOSIT_CHAIN];
    const journal = perpsAddress
      ? await fetchSwapPerpsDeposits(perpsAddress, fromTime, toTime, isLive)
      : { deposits: [], hasBackendSwap: false };
    const { hasBackendSwap } = journal;
    deposits = journal.deposits;
    const sourceActivities = isLive ? labelPerpsDepositActivities(activities, deposits) : activities;
    // Both history endpoints answer with rows matching either the hashes or a time window, so a live lookup by hash
    // collapses the window to the current moment
    const now = Date.now();
    const timeFilter = isLive
      ? { fromTimestamp: now, toTimestamp: now }
      : { fromTimestamp: fromTime, toTimestamp: toTime };

    const hasDexSwaps = canHaveBackendDexSwap(tokenId, activities);
    // The DEX swaps of the other chains show as the chain tells them, except the hops of a route, which takes any chain
    const dexFilter = hasDexSwaps
      ? { asset: tokenId ? getBackendDexHistoryAssetFilter(tokenId) : undefined, isCex: false }
      : ARE_SWAP_ROUTES_SHOWN
        ? { asset: tokenId ? getSwapHistoryTokenFilter(tokenId) : undefined }
        : undefined;

    const [cexRows, dexRows] = await Promise.all([
      // A Futures deposit is paid in any token, so the swap kept for it is asked for past the token gate
      Object.keys(addressByChain).length && (hasBackendSwap || canHaveCexSwap(tokenId, activities))
        ? swapGetHistoryByAddresses(addressByChain, {
          ...timeFilter,
          token: tokenId ? getSwapHistoryTokenFilter(tokenId) : undefined,
          hashes,
          isCex: true,
        }, signal)
        : [],
      tonAddress && dexFilter
        ? swapGetHistory(tonAddress, { ...timeFilter, ...dexFilter, hashes }, signal)
        : [],
    ]);

    const routeRowIds = getRouteRowIds(dexRows);
    const rowsById = new Map([
      ...cexRows,
      // A hop brings the row that shows its route along, which may be an exchange's
      ...dexRows.filter((swap) => (hasDexSwaps && !swap.cex) || routeRowIds.has(swap.id)),
    ].map((swap) => [swap.id, swap]));

    if (isLive && tonAddress) {
      // The journal names these swaps by ID even before the provider knows the transfer's hash
      const missingIds = unique(sourceActivities.flatMap((activity) => (
        activity.extra?.perpsDeposit?.backendSwapId ?? []
      ))).filter((id) => !rowsById.has(id));
      await Promise.all(missingIds.map(async (id) => {
        try {
          rowsById.set(id, await swapGetHistoryItem(tonAddress, id));
        } catch (err) {
          throwIfAborted(signal);
          logDebugError('swapReplaceActivities', err);
        }
      }));
    }

    const swapRows = [...rowsById.values()].flatMap((swap) => {
      const row = swapItemToActivity(swap);
      return !ARE_SWAP_ROUTES_SHOWN && getIsReadForRouteAlone(swap, row, tokenId) ? [] : [row];
    });
    const projected = swapRows.length
      ? projectSwapActivities(sourceActivities, swapRows, isLive ? undefined : { fromTime, toTime })
      : sourceActivities;

    return labelPerpsDepositActivities(projected, deposits);
  } catch (err) {
    throwIfAborted(signal);
    logDebugError('swapReplaceActivities', err);
    // The deposits the journal named keep their label when the swap history gives no answer
    return labelPerpsDepositActivities(activities, deposits);
  }
}

/**
 * Whether the swap history has the row only for its route: on the page of a token the route passes through, or after the
 * swap expired as an unsent quote. An app that does not know routes reads the history without such rows.
 */
function getIsReadForRouteAlone(swap: ApiSwapHistoryItem, { from, to }: ApiSwapActivity, tokenId?: string) {
  return (swap.status === 'expired' && getIsSentByRouteAlone(swap))
    || Boolean(tokenId && getIsPassedByRoute({ from, to, route: swap.route }, tokenId));
}

/**
 * The rows that show routes and those of their hops, a route that stopped included: its hops are rows of the backend
 * in the store, and the chain's own actions would show beside them
 */
function getRouteRowIds(rows: readonly ApiSwapHistoryItem[]) {
  return new Set(rows.flatMap(({ id, route, routeSwapId }) => (
    route ? [id, ...route.hops.flatMap(({ swapId }) => swapId ?? [])] : routeSwapId ? [id] : []
  )));
}

export function canHaveBackendDexSwap(tokenId: string | undefined, activities: ApiActivity[]) {
  if (tokenId) return isBackendDexTokenId(tokenId);

  return activities.some((activity) => {
    return getActivityTokenIds(activity).some(isBackendDexTokenId);
  });
}

export function isBackendDexTokenId(tokenId: string) {
  return Boolean(parseTokenId(tokenId) && BACKEND_DEX_CHAINS.has(getChainByTokenId(tokenId)));
}

export function getBackendDexHistoryAssetFilter(tokenId: string) {
  if (tokenId === TONCOIN.tokenId) return 'TON';
  const token = getTokenById(tokenId);
  if (token?.tokenAddress) return token.tokenAddress;

  return token?.symbol ?? tokenId;
}

function canHaveCexSwap(tokenId: string | undefined, activities: ApiActivity[]): boolean {
  // In cross-chain swaps, only a few tokens are available.
  // It’s not optimal to request swap history for all the others.
  const tokenIdsSupportingCexSwap = getTokenIdsSupportingCexSwap();

  if (tokenId) {
    return tokenIdsSupportingCexSwap.has(tokenId);
  }

  return activities.some((activity) => {
    return getActivityTokenIds(activity).some((activityTokenId) => {
      return tokenIdsSupportingCexSwap.has(activityTokenId);
    });
  });
}

export function convertSwapItemToTrusted(swap: ApiSwapHistoryItem): ApiSwapHistoryItem {
  return {
    ...swap,
    status: swap.status === 'pending' ? 'pendingTrusted' : swap.status,
  };
}
