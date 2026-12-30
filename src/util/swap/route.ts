import type {
  ApiSwapActivity, ApiSwapRouteSummary, ApiSwapRouteSummaryHop, ApiSwapRouteSummaryHopState,
} from '../../api/types';

import { getIsSwapFailed, getIsSwapPendingForUser } from '../activities/status';
import { unique } from '../iteratees';
import { getSwapVenueName } from './venue';

type CexStatus = NonNullable<ApiSwapActivity['cex']>['status'];

/** The swap the user made: the whole route on the row that shows one, the row's own swap on any other */
interface SwapDisplay {
  from: string;
  to: string;
  fromAmount: string;
  toAmount: string;
  status: ApiSwapActivity['status'];
  isPending: boolean;
  /** The exchange holds the swap, or the hop under way, for review. It is pending as well. */
  isOnHold: boolean;
  isFailed: boolean;
}

/** A hop as the overview of a route lists it */
export interface SwapRouteHopDisplay {
  from: string;
  to: string;
  fromAmount: string;
  isFromAmountEstimated: boolean;
  toAmount: string;
  isToAmountEstimated: boolean;
  /** None until the hop's swap is made */
  venueName?: string;
  state: ApiSwapRouteSummaryHopState;
}

/** The statuses of an exchange that got the deposit and works on it, which a hop under way shows as they are */
const CEX_WORKING_STATUSES = new Set<CexStatus>(['confirming', 'exchanging', 'sending', 'hold']);

/** The route the row stands for. One that stopped short is shown no more: its hops are separate swaps again. */
export function getShownRoute({ route }: Pick<ApiSwapActivity, 'route'>) {
  return route && route.state !== 'stopped' ? route : undefined;
}

/** Whether the swap is in the history of the token only for the route it shows, which passes through the token */
export function getIsPassedByRoute(swap: Pick<ApiSwapActivity, 'from' | 'to' | 'route'>, tokenId: string) {
  return Boolean(getShownRoute(swap)) && swap.from !== tokenId && swap.to !== tokenId;
}

/** Every token the route passes through, its ends included */
export function getRouteTokenIds({ hops }: ApiSwapRouteSummary) {
  return unique(hops.flatMap(({ from, to }) => [from, to]));
}

/**
 * What the row says of the swap the user made. The own fields of a row that shows a route are those of its first hop
 * alone, so whatever is about the user's swap reads this, and whatever is about its transaction reads the row.
 */
export function getSwapDisplay(activity: ApiSwapActivity): SwapDisplay {
  const { from, to, fromAmount, toAmount, status, cex } = activity;
  const route = getShownRoute(activity);

  if (!route) {
    return {
      from,
      to,
      fromAmount,
      toAmount,
      status,
      isPending: getIsSwapPendingForUser(activity),
      isOnHold: cex?.status === 'hold',
      isFailed: getIsSwapFailed(activity),
    };
  }

  const isPending = route.state === 'running';

  return {
    from,
    to: route.hops[route.hops.length - 1].to,
    fromAmount,
    toAmount: route.toAmount,
    status: isPending ? 'pendingTrusted' : 'completed',
    isPending,
    isOnHold: isPending && route.hops.some(getIsHopOnHold),
    isFailed: false,
  };
}

export function getRouteHopDisplays({ hops }: ApiSwapRouteSummary): SwapRouteHopDisplay[] {
  return hops.map(({ from, to, fromAmount, toAmount, state, route, label }) => ({
    from,
    to,
    fromAmount,
    isFromAmountEstimated: state === 'waiting',
    toAmount,
    isToAmountEstimated: state !== 'done',
    venueName: getSwapVenueName(route, label),
    state,
  }));
}

/**
 * The swap of a hop as the details of its route show it: a plain swap that reads as the route says the hop stands.
 * `hopSwap` is the stored swap of the hop, which the first one does not need, as the route is on it.
 *
 * Returns `undefined` for a hop that has no swap to show yet, `waiting` or `ready`, and for one whose swap is not loaded.
 */
export function getRouteHopActivity(
  activity: ApiSwapActivity, index: number, hopSwap?: ApiSwapActivity,
): ApiSwapActivity | undefined {
  const hop = getShownRoute(activity)?.hops[index];
  const swap = index === 0 ? activity : hopSwap;
  if (!hop || !swap || hop.state === 'waiting' || hop.state === 'ready') return undefined;

  const { route, routeSwapId, shouldHide, ...hopActivity } = swap;
  const { cex, lifi } = hopActivity;

  switch (hop.state) {
    case 'running':
      // The backend still finds out how the hop ends, whatever its swap says: one that expired with no hash may have
      // gone, and the deposit of an exchange that waits for it is the wallet's own, never the user's to send
      return {
        ...hopActivity,
        status: 'pendingTrusted',
        ...(cex && { cex: { ...cex, status: getRunningCexStatus(cex.status, hop) } }),
        ...(lifi && { lifi: { ...lifi, outcome: undefined } }),
      };
    case 'done':
      // The balances can tell a hop went where its swap never learned it did
      return {
        ...hopActivity,
        status: 'completed',
        toAmount: hop.toAmount,
        ...(cex && { cex: { ...cex, status: 'finished' } }),
        ...(lifi && { lifi: { ...lifi, outcome: 'completed' } }),
      };
    default:
      return hopActivity;
  }
}

function getRunningCexStatus(status: CexStatus, hop: ApiSwapRouteSummaryHop): CexStatus {
  if (hop.isOnHold) return 'hold';
  return CEX_WORKING_STATUSES.has(status) ? status : 'confirming';
}

function getIsHopOnHold({ state, isOnHold }: ApiSwapRouteSummaryHop) {
  return state === 'running' && Boolean(isOnHold);
}
