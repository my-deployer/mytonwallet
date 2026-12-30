import type {
  ApiSwapActivity, ApiSwapAsset, ApiSwapRouteSummaryHopState, ApiTokenWithPrice,
} from '../../../../../api/types';
import type { OperationStepState } from '../../../../../global/helpers/operationDisplay';
import type { Account } from '../../../../../global/types';
import type { LangFn } from '../../../../../util/langProvider';

import { CEX_WAITING_DEADLINE } from '../../../../../config';
import { resolveSwapAsset } from '../../../../../global/helpers';
import { getIsActivityPendingForUser, getShouldSkipSwapWaitingStatus } from '../../../../../util/activities';

/** The tokens the details of a swap look its coins up in, the swap catalogue first */
export interface SwapActivityTokens {
  swapTokensByTokenId?: Record<string, ApiSwapAsset>;
  tokensByTokenId?: Record<string, ApiTokenWithPrice>;
}

/** How the details of one swap read: the title over them and what they tell of its status */
interface SwapActivityStatus {
  title: string;
  titleBadge?: string;
  isTitleBadgeWarning?: boolean;
  isPending: boolean;
  isError: boolean;
  isCexError: boolean;
  isCexHold: boolean;
  /** The provider waits for a deposit that is sent from outside the wallet */
  isCexWaiting: boolean;
  isCexPending: boolean;
  /** The provider did not finish the swap within the time its deposit has */
  isCountdownFinished: boolean;
  shouldRenderCexInfo: boolean;
  cexErrorMessage?: string;
}

const CEX_EXPIRE_CHECK_STATUSES = new Set(['new', 'waiting']);
const CEX_PENDING_STATUSES = new Set(['new', 'waiting', 'confirming', 'exchanging', 'sending']);
const CEX_ERROR_STATUSES = new Set(['failed', 'expired', 'refunded', 'overdue']);
const ONCHAIN_ERROR_STATUSES = new Set(['failed', 'expired']);

export function resolveSwapActivityToken(
  { swapTokensByTokenId, tokensByTokenId }: SwapActivityTokens, tokenId: string,
) {
  return (swapTokensByTokenId && resolveSwapAsset(swapTokensByTokenId, tokenId))
    ?? (tokensByTokenId && resolveSwapAsset(tokensByTokenId, tokenId));
}

export function getSwapActivityStatus(
  lang: LangFn, activity: ApiSwapActivity, accountChains?: Account['byChain'],
): SwapActivityStatus {
  const { status, cex, lifi, timestamp } = activity;
  let isPending: boolean;
  let isError = false;
  let shouldRenderCexInfo = false;
  let isCexError = false;
  let isCexHold = false;
  let isCexWaiting = false;
  let isCexPending = false;
  let isCountdownFinished = false;
  let title: string;
  let titleBadge: string | undefined;
  let isTitleBadgeWarning = false;
  let cexErrorMessage: string | undefined;

  if (cex) {
    isCountdownFinished = timestamp
      ? (timestamp + CEX_WAITING_DEADLINE - Date.now() < 0)
      : false;
    const isExpired = CEX_EXPIRE_CHECK_STATUSES.has(cex.status) && isCountdownFinished;
    shouldRenderCexInfo = cex.status !== 'finished';
    isPending = !isExpired && CEX_PENDING_STATUSES.has(cex.status);
    isCexPending = isPending;
    isCexError = isExpired || CEX_ERROR_STATUSES.has(cex.status);
    isCexHold = cex.status === 'hold';
    isCexWaiting = cex.status === 'waiting'
      && !isExpired && !getShouldSkipSwapWaitingStatus(activity, accountChains ?? {});
  } else {
    isPending = getIsActivityPendingForUser(activity);
    isError = ONCHAIN_ERROR_STATUSES.has(status);
  }

  if (isPending) {
    title = lang('Swapping');
  } else if (isCexHold) {
    title = lang('$swap_action');
    titleBadge = lang('On Hold');
    isTitleBadgeWarning = true;
  } else if (isCexError) {
    title = lang('$swap_action');
    if (cex?.status === 'expired' || cex?.status === 'overdue') {
      titleBadge = lang('Expired');
      cexErrorMessage = lang('You have not sent the coins to the specified address.');
    } else if (cex?.status === 'refunded') {
      titleBadge = lang('Refunded');
      cexErrorMessage = lang('Exchange failed and coins were refunded to your wallet.');
    } else {
      titleBadge = lang('Failed');
    }
  } else if (lifi?.outcome === 'refunded') {
    title = lang('$swap_action');
    titleBadge = lang('Refunded');
    cexErrorMessage = lang('Exchange failed and coins were refunded to your wallet.');
    shouldRenderCexInfo = true;
  } else if (lifi?.outcome === 'partial') {
    title = lang('Action Partially Completed');
  } else if (isError) {
    title = lang('$swap_action');
    titleBadge = lang('Failed');
  } else {
    title = lang('Swapped');
  }

  return {
    title,
    titleBadge,
    isTitleBadgeWarning,
    isPending,
    isError,
    isCexError,
    isCexHold,
    isCexWaiting,
    isCexPending,
    isCountdownFinished,
    shouldRenderCexInfo,
    cexErrorMessage,
  };
}

/** How a hop of a shown route looks in a list of steps. `isWaitingForUser` is about the hop the route stands at. */
export function getRouteStepState(
  hopState: ApiSwapRouteSummaryHopState, isWaitingForUser?: boolean,
): OperationStepState {
  switch (hopState) {
    case 'waiting':
      return 'pending';
    case 'ready':
    case 'running':
      return isWaitingForUser ? 'needsAction' : 'active';
    default:
      return hopState;
  }
}
