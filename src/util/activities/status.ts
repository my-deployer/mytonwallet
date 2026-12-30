import type { ApiActivity, ApiSwapActivity } from '../../api/types';

/**
 * Both `pendingTrusted` and `pending` mean the activity is awaiting confirmation by the blockchain.
 * - `pendingTrusted` - awaiting confirmation and trusted (initiated by our app).
 * - `pending` - awaiting confirmation from an external/unauthenticated source.
 */
const PENDING_STATUSES = new Set(['pending', 'pendingTrusted']);
const SWAP_CEX_PENDING_STATUSES = new Set(['new', 'waiting', 'confirming', 'exchanging', 'sending', 'hold']);
const SWAP_CEX_ERROR_STATUSES = new Set(['failed', 'expired', 'refunded', 'overdue']);
const SWAP_ONCHAIN_ERROR_STATUSES = new Set(['expired', 'failed']);

export function getIsBackendSwapId(id: string) {
  return id.endsWith(':backend-swap');
}

/** A perps row the backend built from its journal (`<journalId>::backend-perps`) */
export function getIsBackendPerpsId(id: string) {
  return id.endsWith(':backend-perps');
}

export function getIsActivityPending(activity: ApiActivity) {
  // "Pending" is a blockchain term. The activities originated by our backend are never considered pending in this sense.
  return PENDING_STATUSES.has(activity.status)
    && !getIsBackendSwapId(activity.id)
    && !getIsBackendPerpsId(activity.id);
}

/**
 * Whether the user is still waiting for the activity. A Futures deposit paid through NEAR Intents is waited for
 * after the chain has confirmed its transfer, until the exchange credits the Futures balance or gives it up.
 */
export function getIsActivityPendingForUser(activity: ApiActivity) {
  return PENDING_STATUSES.has(activity.status) || activity.extra?.perpsDeposit?.status === 'pending';
}

/** How the swap of the row itself stands. A row that shows a whole route reads as `getSwapDisplay` tells instead. */
export function getIsSwapPendingForUser(activity: ApiSwapActivity) {
  return getIsActivityPendingForUser(activity) || SWAP_CEX_PENDING_STATUSES.has(activity.cex?.status ?? '');
}

export function getIsSwapFailed({ status, cex }: ApiSwapActivity) {
  return SWAP_ONCHAIN_ERROR_STATUSES.has(status) || SWAP_CEX_ERROR_STATUSES.has(cex?.status ?? '');
}
