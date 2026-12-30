import type { ApiActivity } from '../../types';

import { getIsActivityPending, getIsActivityWithHash } from '../../../util/activities';
import { createCallbackManager } from '../../../util/callbacks';
import { setCancellableTimeout } from '../../../util/schedulers';
import { getChainByTokenId } from '../../../util/tokens';
import { receivedActivities, sentActivities } from '../../common/activities/activityEvents';
import { normalizeIdentifier } from '../../common/activities/swapReconciler';
import { MINUTE, SEC } from '../../constants';

type SentWatch = {
  accountId: string;
  /** The messages that nothing has confirmed yet */
  hashes: Set<string>;
  cancelRead?: NoneToVoidFunction;
};

/** The pauses before each read of the wallet, while a transaction stays unconfirmed */
const READ_PAUSES = [15 * SEC, 15 * SEC, 30 * SEC, MINUTE];

const CONFIRMED_MEMORY_SIZE = 100;

const watches = new Set<SentWatch>();
/** Part of a batch may be confirmed while the rest is being broadcast, that is before the app tells of its sending */
const confirmedKeys = new Set<string>();
const readRequests = createCallbackManager<(accountId: string, msgHashes: string[]) => void>();

// Not by the polling of the account, as another account may be opened before the broadcast ends
sentActivities.addCallback(watchSent);
receivedActivities.addCallback(settle);

/**
 * Has the wallet read again while a transaction sent from it stays unconfirmed. A Toncenter socket that is up and
 * silent looks like a wallet where nothing happens, which is polled every 5 minutes; only the sender knows better.
 */
export function setupSentActivityWatch(
  accountId: string,
  readWallet: (msgHashes: string[]) => void,
): NoneToVoidFunction {
  return readRequests.addCallback((requestedAccountId, msgHashes) => {
    if (requestedAccountId === accountId) readWallet(msgHashes);
  });
}

function watchSent(accountId: string, activities: readonly ApiActivity[]) {
  const watch: SentWatch = { accountId, hashes: new Set() };

  for (const activity of activities) {
    if (activity.kind !== 'transaction' || getChainByTokenId(activity.tokenId) !== 'ton') continue;

    const hash = normalizeIdentifier(activity.externalMsgHashNorm);
    // The relayer of a W5 gasless transfer sends a message of its own, so no confirmation carries the hash known here
    if (
      hash && getIsActivityPending(activity) && getIsActivityWithHash(activity)
      && !confirmedKeys.has(getKey(accountId, hash))
    ) {
      watch.hashes.add(hash);
    }
  }

  if (!watch.hashes.size) return;
  watches.add(watch);
  scheduleRead(watch);
}

function scheduleRead(watch: SentWatch, attempt = 0) {
  if (attempt === READ_PAUSES.length) {
    watches.delete(watch);
    return;
  }

  watch.cancelRead = setCancellableTimeout(READ_PAUSES[attempt], () => {
    scheduleRead(watch, attempt + 1);
    readRequests.runCallbacks(watch.accountId, [...watch.hashes]);
  });
}

function settle(accountId: string, activities: readonly ApiActivity[]) {
  const hashes = activities
    .filter(({ status }) => status === 'completed' || status === 'failed')
    .map(({ externalMsgHashNorm }) => normalizeIdentifier(externalMsgHashNorm))
    .filter(Boolean);

  rememberConfirmed(accountId, hashes);

  for (const watch of watches) {
    if (watch.accountId !== accountId) continue;

    for (const hash of hashes) watch.hashes.delete(hash);
    if (!watch.hashes.size) {
      watch.cancelRead?.();
      watches.delete(watch);
    }
  }
}

function rememberConfirmed(accountId: string, hashes: string[]) {
  // The activities come from the newest, and the memory loses what got there first
  for (const hash of [...hashes].reverse()) confirmedKeys.add(getKey(accountId, hash));

  for (const key of confirmedKeys) {
    if (confirmedKeys.size <= CONFIRMED_MEMORY_SIZE) break;
    confirmedKeys.delete(key);
  }
}

/** The recipient of a transaction may be another account of the app, and it is confirmed there on its own */
function getKey(accountId: string, hash: string) {
  return `${accountId} ${hash}`;
}
