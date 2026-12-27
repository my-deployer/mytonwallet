import type { ApiActivity } from '../../api/types';

/**
 * Both `pendingTrusted` and `pending` mean the activity is awaiting confirmation by the blockchain.
 * - `pendingTrusted` - awaiting confirmation and trusted (initiated by our app).
 * - `pending` - awaiting confirmation from an external/unauthenticated source.
 */
const PENDING_STATUSES = new Set(['pending', 'pendingTrusted']);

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
