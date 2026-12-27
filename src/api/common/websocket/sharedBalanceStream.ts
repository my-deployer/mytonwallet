import type { ApiBalanceByTokenId, StampedBalances } from '../../types';
import type { BalanceStream, OnLoadingChange } from './balanceStream';

import { pause } from '../../../util/schedulers';
import { SEC } from '../../constants';

const MIN_FETCH_PAUSE = SEC;

type FetchBalances = () => Promise<StampedBalances>;

interface SharedStreamOptions {
  isActive: boolean;
  /** Socket updates are missed until the new stream connects, so a restarted stream must poll on its first connect */
  isRestart: boolean;
  /** Every request must go through it to keep the pause between the requests across stream restarts */
  paceFetch: (fetch: FetchBalances) => Promise<StampedBalances>;
}

interface SharedBalanceSubscriber {
  /** The stream has the active timing while at least one of its subscribers is active */
  isActive: boolean;
  createStream: (options: SharedStreamOptions) => BalanceStream;
  onUpdate: (balances: ApiBalanceByTokenId) => void;
  onLoadingChange?: OnLoadingChange;
}

interface SharedBalanceEntry {
  subscribers: Set<SharedBalanceSubscriber>;
  stream?: BalanceStream;
  isStreamActive?: boolean;
  balances?: ApiBalanceByTokenId;
  lastFetchAt?: number;
  queuedFetch?: Promise<StampedBalances>;
}

const entries = new Map<string, SharedBalanceEntry>();

/**
 * Lets any number of accounts with the same address share one balance stream, so the address is requested as often as
 * for a single account. `key` must identify the chain, the network and the address.
 */
export function subscribeToSharedBalances(key: string, subscriber: SharedBalanceSubscriber) {
  const entry: SharedBalanceEntry = entries.get(key) ?? { subscribers: new Set() };
  entries.set(key, entry);
  entry.subscribers.add(subscriber);

  if (!entry.stream || (subscriber.isActive && !entry.isStreamActive)) {
    restartStream(entry, subscriber);
  } else if (entry.balances) {
    subscriber.onUpdate(entry.balances);
  }

  return {
    stop() {
      if (!entry.subscribers.delete(subscriber)) return;

      const [nextSubscriber] = entry.subscribers;
      if (!nextSubscriber) {
        entry.stream?.destroy();
        entries.delete(key);
      } else if (entry.isStreamActive && !hasActiveSubscriber(entry)) {
        restartStream(entry, nextSubscriber);
      }
    },
    markWalletActiveAndForcePoll() {
      if (entry.subscribers.has(subscriber)) entry.stream?.markWalletActiveAndForcePoll();
    },
  };
}

function restartStream(entry: SharedBalanceEntry, { createStream }: SharedBalanceSubscriber) {
  const wasWalletActive = entry.stream?.isWalletActive();
  entry.stream?.destroy();

  const isActive = hasActiveSubscriber(entry);
  const stream = createStream({
    isActive,
    isRestart: Boolean(entry.stream),
    paceFetch: (fetch) => paceFetch(entry, fetch),
  });
  entry.stream = stream;
  entry.isStreamActive = isActive;
  entry.balances = undefined;

  stream.onUpdate((balances) => {
    entry.balances = balances;
    for (const subscriber of [...entry.subscribers]) subscriber.onUpdate(balances);
  });
  stream.onLoadingChange((isLoading) => {
    for (const subscriber of [...entry.subscribers]) subscriber.onLoadingChange?.(isLoading);
  });
  // The backend may still report a freshly funded wallet as inactive, which would stop the polling of all the accounts
  if (wasWalletActive) stream.markWalletActiveAndForcePoll();
  stream.start();
}

/** A request that has to wait is shared by everyone who asks before it starts */
function paceFetch(entry: SharedBalanceEntry, fetch: FetchBalances) {
  if (entry.queuedFetch) return entry.queuedFetch;

  const startFetch = () => {
    entry.queuedFetch = undefined;
    entry.lastFetchAt = Date.now();
    return fetch();
  };

  // The cap covers a system clock that goes back
  const delay = Math.min((entry.lastFetchAt ?? -Infinity) + MIN_FETCH_PAUSE - Date.now(), MIN_FETCH_PAUSE);
  if (delay <= 0) return startFetch();

  entry.queuedFetch = pause(delay).then(startFetch);
  return entry.queuedFetch;
}

function hasActiveSubscriber(entry: SharedBalanceEntry) {
  return [...entry.subscribers].some(({ isActive }) => isActive);
}
