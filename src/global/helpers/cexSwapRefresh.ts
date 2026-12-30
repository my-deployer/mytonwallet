import type { ApiActivity, ApiSwapActivity } from '../../api/types';
import type { AccountState, GlobalState } from '../types';

import { getIsActivityPendingForUser, getIsBackendSwapId, parseTxId } from '../../util/activities';
import { unique } from '../../util/iteratees';
import { getChainByTokenId } from '../../util/tokens';
import { selectAccountState, selectSwapByBackendId } from '../selectors';

const CEX_SWAP_REFRESH_CONTEXT_LIMIT = 250;

/**
 * CEX and cross-chain swaps settle on the backend after their source transaction, so pending ones are polled. A route is
 * polled whatever its swaps are, and so is a swap a stopped one left pending, which may never have been sent.
 */
export function selectPendingBackendSwapActivities(global: GlobalState, accountId: string) {
  const { activities } = selectAccountState(global, accountId) ?? {};
  if (!activities) return [];

  const swaps = Object.values(activities.byId).filter((activity) => activity.kind === 'swap');
  const stoppedRouteSwapIds = new Set(swaps.flatMap(({ route }) => (
    route?.state === 'stopped' ? route.hops.map(({ swapId }) => swapId) : []
  )));

  return swaps.filter((swap) => {
    const isSettledByBackend = Boolean(swap.cex) || getIsCrossChainBackendSwap(swap)
      || stoppedRouteSwapIds.has(parseTxId(swap.id).hash);

    return (isSettledByBackend && getIsActivityPendingForUser(swap)) || getIsRouteRowOpen(activities, swap);
  });
}

/**
 * Whether the backend may still change what the row says of a route: the row of a route under way, and that of a hop
 * until the route is known to have completed, as a route that stops makes its hops separate swaps
 */
export function getIsRouteRowOpen(
  activities: NonNullable<AccountState['activities']>, { route, routeSwapId }: ApiSwapActivity,
) {
  if (route) return route.state === 'running';

  const shownRoute = routeSwapId ? selectSwapByBackendId(activities, routeSwapId)?.route : undefined;
  return shownRoute !== undefined && shownRoute.state !== 'completed';
}

/**
 * The swaps to ask the backend about again: the pending rows the store holds, the hops of the routes under way, and the
 * swaps of the Futures deposits still on their way. A route and a deposit name their swaps themselves, because those are
 * hidden and are not kept across a restart.
 */
export function getPolledBackendSwapIds(
  activities: NonNullable<AccountState['activities']>,
  pendingSwaps: readonly ApiActivity[],
) {
  return unique([
    ...pendingSwaps.map(({ id }) => parseTxId(id).hash),
    ...pendingSwaps.flatMap((activity) => (
      activity.kind === 'swap' && activity.route?.state === 'running'
        ? activity.route.hops.flatMap(({ swapId }) => swapId ?? [])
        : []
    )),
    ...Object.values(activities.byId).flatMap((activity) => {
      const deposit = activity.extra?.perpsDeposit;
      return deposit?.status === 'pending' && deposit.backendSwapId ? [deposit.backendSwapId] : [];
    }),
  ]);
}

export function getIsCrossChainBackendSwap(activity: ApiSwapActivity) {
  return getIsBackendSwapId(activity.id) && getChainByTokenId(activity.from) !== getChainByTokenId(activity.to);
}

/**
 * The perps rows and the transfers hidden under them, wherever in the history they are. A reconciliation has to see
 * them: a local row is replaced by the backend row of its journal id, and a hidden transfer is given back when its
 * operation stops short.
 */
export function selectFuturesReconciliationActivities(activities: NonNullable<AccountState['activities']>) {
  return Object.values(activities.byId).filter((activity) => (
    activity.kind === 'perps' || activity.extra?.reconciliation?.reason === 'perps-transfer'
  ));
}

export function selectCexSwapRefreshContextActivities(
  activities: NonNullable<AccountState['activities']>,
  pendingCexSwaps: ApiActivity[],
  extraActivities: ApiActivity[] = [],
) {
  const { byId } = activities;
  const ids = new Set<string>();
  const context: ApiActivity[] = [];
  const include = (activity: ApiActivity | undefined) => {
    if (!activity || ids.has(activity.id) || context.length >= CEX_SWAP_REFRESH_CONTEXT_LIMIT) return;
    ids.add(activity.id);
    context.push(activity);
  };
  const includeId = (id: string) => include(byId[id]);

  // Active CEX/local/pending context is needed to decide whether an incoming row requires a forced refresh and to
  // apply the resulting identity-only projection. It must win over a bulk incoming/history slice.
  const activeCexSwaps = [
    ...pendingCexSwaps,
    ...Object.values(byId).filter((activity) => activity.kind === 'swap'
      && Boolean(activity.cex) && getIsActivityPendingForUser(activity)),
  ];
  activeCexSwaps.forEach(include);
  // The projection of a hop is made of the chain activities it hides, which are in no index
  pendingCexSwaps.forEach((activity) => {
    if (activity.kind !== 'swap' || !(activity.route || activity.routeSwapId)) return;
    activity.extra?.reconciliation?.hiddenSourceActionIds.forEach(includeId);
  });
  // The swap of a Futures deposit says nothing without the transfer it is matched to
  Object.values(byId)
    .filter((activity) => activity.extra?.perpsDeposit?.status === 'pending')
    .forEach(include);
  // Hidden SDK-owned CEX sources are intentionally absent from some presentation indexes. Keep them in refresh context
  // so a later provider response can issue an authoritative unhide patch.
  Object.values(byId)
    .filter((activity) => activity.extra?.reconciliation?.reason === 'cex-swap')
    .forEach(include);
  selectFuturesReconciliationActivities(activities).forEach(include);
  (activities.localActivityIds ?? []).forEach(includeId);
  Object.values(activities.pendingActivityIds ?? {}).forEach((pendingIds) => pendingIds?.forEach(includeId));
  // The SDK receives the incoming rows on their own. Here it needs the version the store holds under the same id:
  // that one knows the chain legs a settled swap summary hides, and the incoming copy may not.
  for (const activity of extraActivities) include(byId[activity.id] ?? activity);
  (activities.idsMain ?? []).forEach(includeId);
  Object.values(activities.idsByTokenId ?? {}).forEach((tokenIdIds) => tokenIdIds.forEach(includeId));

  return context;
}
