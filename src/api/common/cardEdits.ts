import { createCallbackManager } from '../../util/callbacks';

const pendingCounts = new Map<string, number>();
const { addCallback, runCallbacks } = createCallbackManager<(accountId: string) => void>();

/** Runs the callback each time an edit of any account starts or ends. Returns the unsubscribe function. */
export const onCardEditsChange = addCallback;

export function getPendingCardEditCount(accountId: string) {
  return pendingCounts.get(accountId) ?? 0;
}

/**
 * Call it as soon as the user edits the card, before anything asynchronous: the app already shows the new choice.
 * Until the returned function ends the edit, the card session holds its updates back and stops retrying older edits.
 */
export function startCardEdit(accountId: string) {
  changePendingCount(accountId, 1);
  return () => changePendingCount(accountId, -1);
}

function changePendingCount(accountId: string, change: 1 | -1) {
  const count = getPendingCardEditCount(accountId) + change;
  if (count) {
    pendingCounts.set(accountId, count);
  } else {
    pendingCounts.delete(accountId);
  }
  runCallbacks(accountId);
}
