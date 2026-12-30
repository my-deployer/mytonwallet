import type { ApiNetwork, ApiOperationView } from '../types';
import type {
  AccountInitData,
  BackendTransportChainEventMaps,
  BackendTransportChainSubscriptions,
  BackendTransportEthereumEventMap,
  BackendTransportPushEvent,
  BackendTransportPushEventMap,
  BackendTransportRpcMap,
  BackendTransportRpcMethod,
  BackendTransportTonEventMap,
  BackendTransportTronEventMap,
  TransportAccountSubscription,
  TransportFetchActivityDetailsParams,
  TransportFetchActivitySliceParams,
  TransportGetAccountNftsParams,
  TransportGetMarketDataParams,
  TransportGetNonBackendAssetsParams,
  TransportGetWalletAssetsParams,
  TransportGetWalletBalanceParams,
  TransportOperationItem,
  TransportRefreshHeldActivitiesParams,
  TransportRefreshWalletParams,
  TransportSubscription,
  TransportSubscriptionHandlers,
  TransportTonResolveMfaExtensionAddressParams,
} from './types';

import { logDebugError } from '../../util/logs';
import { pause } from '../../util/schedulers';
import { isActivitiesPush, isBalancesPush, isNftsPush } from './pushValidation';
import { BackendTransportSocket } from './socket';

/**
 * Opens once the backend acknowledged the subscription of an account on the current connection. The backend knows the
 * wallets of an account only from that subscription, so the account-scoped RPCs wait for it.
 */
type AccountGate = {
  promise: Promise<void>;
  isOpen: boolean;
  open: NoneToVoidFunction;
  fail: (error: Error) => void;
};

/** A subscription of an account while it lives, as the SDK keeps it */
type LiveSubscription = {
  /** What the subscribe sends, which a chain of the account the user has open may change (`updateChainSubscription`) */
  scope: TransportAccountSubscription;
  /** Applies in turn with the snapshots and the pushes of the subscription, unless it is destroyed by then */
  enqueueApply: (apply: () => MaybePromise<void>) => void;
  /** Subscribes the account anew, in place of a subscribe still running */
  sync: () => Promise<void>;
};

/** The operations the subscription of an account watches, which every subscribe of the account sends again */
type OperationsWatch = {
  items: TransportOperationItem[];
  onOperations: (operations: ApiOperationView[]) => void;
  /** The backend took the watch on the current connection */
  isLive: boolean;
  /** Counts the watches sent, so that the answer to a replaced one changes nothing */
  generation: number;
  retry?: ReturnType<typeof setTimeout>;
};

/** How long an account-scoped RPC waits for subscribe before failing. */
const SUBSCRIBE_WAIT_TIMEOUT_MS = 15_000;
/** The pause before the first retry of a subscribe that failed; it doubles with every retry up to the maximum */
const SUBSCRIBE_RETRY_MIN_DELAY_MS = 1_000;
const SUBSCRIBE_RETRY_MAX_DELAY_MS = 30_000;
/** The pause before the account is subscribed again for a snapshot that a chain failed; it doubles the same way */
const PARTIAL_SNAPSHOT_RETRY_MIN_DELAY_MS = 2_000;
const PARTIAL_SNAPSHOT_RETRY_MAX_DELAY_MS = 60_000;

export class BackendTransportSdk {
  readonly network: ApiNetwork;

  #socket: BackendTransportSocket;
  #perpsWatch?: { accountId: string; start: NoneToVoidFunction; stop: NoneToVoidFunction };
  #operationsWatches = new Map<string, OperationsWatch>();
  #isListeningToOperations = false;
  #accountGates = new Map<string, AccountGate>();
  /**
   * The live subscriptions of each account, the latest last. The backend keeps the subscribe of an account that came
   * last, so only the latest subscription subscribes.
   */
  #subscriptionsByAccount = new Map<string, LiveSubscription[]>();

  constructor(network: ApiNetwork) {
    this.network = network;
    this.#socket = new BackendTransportSocket(network);
    // A new connection starts with no subscription on the backend
    this.#socket.onDisconnect(() => {
      this.#closeAccountGates();
      this.#pauseOperationsWatches();
    });
  }

  watchCard(key: string, onChange: NoneToVoidFunction) {
    return this.#socket.watchCard(key, onChange);
  }

  #request<K extends BackendTransportRpcMethod>(
    method: K,
    params: BackendTransportRpcMap[K]['params'],
  ): Promise<BackendTransportRpcMap[K]['result']> {
    return this.#socket.request(method, params);
  }

  async #requestAfterSubscribe<K extends BackendTransportRpcMethod>(
    accountId: string,
    method: K,
    params: BackendTransportRpcMap[K]['params'],
  ): Promise<BackendTransportRpcMap[K]['result']> {
    await this.#waitForAccountSubscribe(accountId);

    return this.#request(method, params);
  }

  getWalletBalance(params: TransportGetWalletBalanceParams) {
    return this.#request('getWalletBalance', params);
  }

  getWalletAssets(params: TransportGetWalletAssetsParams) {
    return this.#request('getWalletAssets', params);
  }

  getPerpsHistory(params: BackendTransportRpcMap['getPerpsHistory']['params']) {
    return this.#requestAfterSubscribe(params.accountId, 'getPerpsHistory', params);
  }

  getPerpsAsset(params: BackendTransportRpcMap['getPerpsAsset']['params']) {
    return this.#requestAfterSubscribe(params.accountId, 'getPerpsAsset', params);
  }

  /** Futures is visible for one active account. A new account snapshot replaces its feed even on the same socket. */
  watchPerpsHistory(
    accountId: string, onPage: (snapshot: BackendTransportPushEventMap['perpsHistory']['snapshot']) => void,
  ) {
    this.#perpsWatch?.stop();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    const unsubscribe = this.#socket.onPush('perpsHistory', (event) => {
      if (event.accountId !== accountId) return;
      try {
        onPage(event.snapshot);
      } catch (error) {
        logDebugError('Backend transport Futures history', error);
      }
    });

    const start = () => {
      clearTimeout(retry);
      const current = ++generation;
      void this.#request('watchPerpsHistory', {
        accountId, isWatching: true, includeMarginRemovals: true,
      }).catch((error) => {
        if (generation !== current || !this.#accountGates.get(accountId)?.isOpen) return;
        logDebugError('Backend transport watch Futures', error);
        retry = setTimeout(start, SUBSCRIBE_RETRY_MAX_DELAY_MS);
      });
    };
    const stop = () => {
      if (this.#perpsWatch?.stop !== stop) return;
      this.#perpsWatch = undefined;
      generation++;
      clearTimeout(retry);
      unsubscribe();
      if (this.#accountGates.get(accountId)?.isOpen) {
        void this.#request('watchPerpsHistory', {
          accountId, isWatching: false, includeMarginRemovals: true,
        }).catch(() => undefined);
      }
    };
    this.#perpsWatch = { accountId, start, stop };
    if (this.#accountGates.get(accountId)?.isOpen) start();

    return stop;
  }

  /**
   * Watches operations the backend follows, of any subscribed account: the backend pushes them all after each watch,
   * and then each one that changes, to `onOperations`. Every subscribe of the account sends the watch again, since a
   * new connection starts without one. A call replaces what the account watches, and empty `items` stop the watch.
   */
  watchOperations(
    accountId: string, items: TransportOperationItem[], onOperations: (operations: ApiOperationView[]) => void,
  ) {
    this.#listenToOperations();
    const previous = this.#operationsWatches.get(accountId);
    clearTimeout(previous?.retry);
    const isSubscribed = Boolean(this.#accountGates.get(accountId)?.isOpen);
    if (!items.length) {
      this.#operationsWatches.delete(accountId);
      if (previous && isSubscribed) {
        void this.#request('watchOperations', { accountId, items: [] }).catch(() => undefined);
      }
      return;
    }

    this.#operationsWatches.set(accountId, { items, onOperations, isLive: false, generation: 0 });
    if (isSubscribed) this.#sendOperationsWatch(accountId);
  }

  /** Whether the backend took the latest watch of the account's operations on the current connection */
  isWatchingOperations(accountId: string) {
    return Boolean(this.#operationsWatches.get(accountId)?.isLive);
  }

  #listenToOperations() {
    if (this.#isListeningToOperations) return;
    this.#isListeningToOperations = true;
    this.#socket.onPush('operations', ({ accountId, operations }) => {
      const watch = this.#operationsWatches.get(accountId);
      // A push that crossed the account's unsubscribe belongs to a watch the backend dropped with the subscription.
      // The watch itself stays, to go with the account's next subscribe.
      if (!watch || !this.#subscriptionsByAccount.has(accountId)) return;
      try {
        watch.onOperations(operations);
      } catch (error) {
        logDebugError('Backend transport operations', error);
      }
    });
  }

  #sendOperationsWatch(accountId: string) {
    const watch = this.#operationsWatches.get(accountId);
    if (!watch) return;

    clearTimeout(watch.retry);
    const generation = ++watch.generation;
    const isCurrent = () => this.#operationsWatches.get(accountId) === watch && watch.generation === generation;
    watch.isLive = false;
    this.#request('watchOperations', { accountId, items: watch.items }).then(() => {
      if (isCurrent()) watch.isLive = true;
    }, (error) => {
      if (!isCurrent() || !this.#accountGates.get(accountId)?.isOpen) return;
      logDebugError('Backend transport watch operations', error);
      watch.retry = setTimeout(() => this.#sendOperationsWatch(accountId), SUBSCRIBE_RETRY_MAX_DELAY_MS);
    });
  }

  #pauseOperationsWatches(watches: Iterable<OperationsWatch> = this.#operationsWatches.values()) {
    for (const watch of watches) {
      watch.generation++;
      watch.isLive = false;
      clearTimeout(watch.retry);
    }
  }

  getAccountNfts(params: TransportGetAccountNftsParams) {
    return this.#requestAfterSubscribe(params.accountId, 'getAccountNfts', params);
  }

  fetchActivitySlice(params: TransportFetchActivitySliceParams) {
    return this.#requestAfterSubscribe(params.accountId, 'fetchActivitySlice', params);
  }

  fetchActivityDetails(params: TransportFetchActivityDetailsParams) {
    return this.#requestAfterSubscribe(params.accountId, 'fetchActivityDetails', params);
  }

  /**
   * The rows come as `activities` pushes of the account's feed, which exists once the account is subscribed. The answer
   * names the swaps the backend has no row of.
   */
  refreshHeldActivities(params: TransportRefreshHeldActivitiesParams) {
    return this.#requestAfterSubscribe(params.accountId, 'refreshHeldActivities', params);
  }

  /** The backend knows the wallets of the account from its subscription, and pushes what it reads as it does then */
  refreshWallet(params: TransportRefreshWalletParams) {
    return this.#requestAfterSubscribe(params.accountId, 'refreshWallet', params);
  }

  getMarketData(params?: TransportGetMarketDataParams) {
    return this.#request('getMarketData', params);
  }

  getAssetsPrices(params?: BackendTransportRpcMap['getAssetsPrices']['params']) {
    return this.#request('getAssetsPrices', params);
  }

  getNonBackendAssets(params: TransportGetNonBackendAssetsParams) {
    return this.#request('getNonBackendAssets', params);
  }

  readonly ton = {
    getCommonData: () => (
      this.#request('ton:getCommonData', undefined)
    ),

    resolveMfaExtensionAddress: (params: TransportTonResolveMfaExtensionAddressParams) => (
      this.#request('ton:resolveMfaExtensionAddress', params)
    ),

    /** Returns a function that stops listening */
    onEvent: <E extends keyof BackendTransportTonEventMap>(
      accountId: string,
      event: E,
      listener: (payload: BackendTransportTonEventMap[E]) => void,
    ) => this.#onChainEvent('ton', accountId, event, listener),
  };

  readonly tron = {
    /** Returns a function that stops listening */
    onEvent: <E extends keyof BackendTransportTronEventMap>(
      accountId: string,
      event: E,
      listener: (payload: BackendTransportTronEventMap[E]) => void,
    ) => this.#onChainEvent('tron', accountId, event, listener),
  };

  readonly ethereum = {
    /** Returns a function that stops listening */
    onEvent: <E extends keyof BackendTransportEthereumEventMap>(
      accountId: string,
      event: E,
      listener: (payload: BackendTransportEthereumEventMap[E]) => void,
    ) => this.#onChainEvent('ethereum', accountId, event, listener),
  };

  /**
   * Listens to an event of a chain for one account. The backend sends the events of the account that is subscribed as
   * the active one, so the listener hears nothing while it is not. An event is heard in turn with the snapshot and the
   * pushes of the latest subscription of the account.
   */
  #onChainEvent<C extends keyof BackendTransportChainEventMaps, E extends keyof BackendTransportChainEventMaps[C]>(
    chain: C,
    accountId: string,
    event: E,
    listener: (payload: BackendTransportChainEventMaps[C][E]) => void,
  ) {
    const wireName = `${chain}:${String(event)}` as BackendTransportPushEvent;
    let isListening = true;

    const stopListening = this.#socket.onPush(wireName, (payload) => {
      if (payload.accountId !== accountId) return;

      const deliver = () => {
        if (isListening) listener(payload as BackendTransportChainEventMaps[C][E]);
      };
      // An event comes after the snapshot of the subscribe it follows, which may still be being applied
      const subscription = this.#subscriptionsByAccount.get(accountId)?.at(-1);
      if (subscription) subscription.enqueueApply(deliver);
      else deliver();
    });

    return () => {
      isListening = false;
      stopListening();
    };
  }

  /**
   * Subscribes the account the user has open again, with what a chain now asks to send with it: a value the chain
   * learned since the subscription was made. Does nothing while the account is not subscribed as the active one.
   */
  updateChainSubscription<C extends keyof BackendTransportChainSubscriptions>(
    accountId: string,
    chain: C,
    chainSubscription: BackendTransportChainSubscriptions[C],
  ) {
    const subscription = this.#subscriptionsByAccount.get(accountId)?.at(-1);
    if (!subscription?.scope.isActive) return;

    const { scope } = subscription;
    subscription.scope = { ...scope, chains: { ...scope.chains, [chain]: chainSubscription } };
    void subscription.sync();
  }

  disconnect() {
    this.#perpsWatch?.stop();
    this.#pauseOperationsWatches();
    this.#socket.disconnect();
  }

  subscribe(
    scope: TransportAccountSubscription,
    handlers: TransportSubscriptionHandlers = {},
  ): TransportSubscription {
    const removeListeners: NoneToVoidFunction[] = [];
    let isDestroyed = false;
    const { accountId } = scope;

    // The snapshot and the pushes are applied one after another, in the order they came: sidecar ingestion is async,
    // and a push applied before the snapshot it follows would be overwritten by it
    let applyQueue = Promise.resolve();
    const enqueueApply = (apply: () => MaybePromise<void>) => {
      applyQueue = applyQueue.then(() => {
        if (!isDestroyed) return apply();
      }).catch((err) => logDebugError('Backend transport apply', err));
    };
    const applyInit = (initData: AccountInitData) => {
      if (handlers.onInit) enqueueApply(() => handlers.onInit!(initData));
    };

    const subscription: TransportSubscription = {
      destroy: () => {
        if (isDestroyed) return;

        isDestroyed = true;

        for (const remove of removeListeners) {
          remove();
        }

        const isLastOfAccount = this.#releaseAccountSubscribe(accountId, live);

        // Another subscription of the account (the active one replacing the inactive one, or back) still needs the
        // backend feed and the session wallets the account-scoped RPCs read
        if (isLastOfAccount) {
          void this.#socket.unsubscribe(live.scope).catch(() => undefined);
        }
      },
    };

    // The gate exists before the async subscribe work, so an RPC that races ahead waits for it
    this.#getAccountGate(accountId);
    const live: LiveSubscription = { scope, enqueueApply, sync: () => syncSubscription() };
    this.#subscriptionsByAccount.set(accountId, [...this.#subscriptionsByAccount.get(accountId) ?? [], live]);

    /**
     * Subscribes the account on the current connection, and retries until it succeeds and the snapshot carries every
     * chain. Every connection starts one, the first and each reconnection alike, and an attempt still running gives
     * way to it.
     */
    let lastSyncId = 0;
    const syncSubscription = async () => {
      const syncId = ++lastSyncId;
      const isStale = () => (
        isDestroyed || syncId !== lastSyncId || this.#subscriptionsByAccount.get(accountId)!.at(-1) !== live
      );
      let failureCount = 0;
      let partialSnapshotCount = 0;

      while (!isStale()) {
        let retryDelay: number;

        if (handlers.onSubscribe) enqueueApply(handlers.onSubscribe);

        try {
          await this.#socket.ensureConnected();
          if (isStale()) return;

          const initData = await this.#socket.subscribe(live.scope);
          if (isStale()) return;

          applyInit(initData);
          this.#openAccountGate(accountId);
          if (live.scope.isActive && this.#perpsWatch?.accountId === accountId) this.#perpsWatch.start();
          this.#sendOperationsWatch(accountId);
          if (!initData.failedChains?.length) return;

          retryDelay = Math.min(
            PARTIAL_SNAPSHOT_RETRY_MIN_DELAY_MS * 2 ** partialSnapshotCount++,
            PARTIAL_SNAPSHOT_RETRY_MAX_DELAY_MS,
          );
        } catch (err) {
          if (isStale()) return;

          logDebugError('Backend transport subscribe', accountId, err);
          handlers.onDisconnect?.();

          retryDelay = Math.min(SUBSCRIBE_RETRY_MIN_DELAY_MS * 2 ** failureCount++, SUBSCRIBE_RETRY_MAX_DELAY_MS);
        }

        await pause(retryDelay);
      }
    };

    // The socket is shared by every subscribed account, so each subscription takes only its account's pushes
    const onAccountPush = <E extends 'balances' | 'nfts' | 'activities'>(
      event: E,
      isValid: (push: unknown) => push is BackendTransportPushEventMap[E],
      apply: ((push: BackendTransportPushEventMap[E]) => MaybePromise<void>) | undefined,
    ) => this.#socket.onPush(event, (push: unknown) => {
      if (!isValid(push)) {
        logDebugError('Backend transport push', event, 'Unexpected payload, likely a malicious activity');
        return;
      }
      if (push.accountId !== accountId) return;

      enqueueApply(() => apply?.(push));
    });

    removeListeners.push(
      onAccountPush('balances', isBalancesPush, handlers.onBalancesPush),
      onAccountPush('nfts', isNftsPush, handlers.onNftsPush),
      onAccountPush('activities', isActivitiesPush, handlers.onActivitiesPush),
      this.#socket.onConnect(() => {
        void syncSubscription();
      }),
    );

    if (handlers.onDisconnect) {
      removeListeners.push(this.#socket.onDisconnect(handlers.onDisconnect));
    }

    void syncSubscription();

    return subscription;
  }

  async #waitForAccountSubscribe(accountId: string) {
    const ready = this.#getAccountGate(accountId).promise;
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      await Promise.race([
        ready,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(
              `Backend transport: timed out waiting for subscribe of ${accountId}`,
            ));
          }, SUBSCRIBE_WAIT_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  #getAccountGate(accountId: string) {
    const existing = this.#accountGates.get(accountId);
    if (existing) {
      return existing;
    }

    let resolve!: NoneToVoidFunction;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // Nobody may be awaiting yet; swallow so a failed subscribe does not become unhandled.
    promise.catch(() => undefined);

    const gate: AccountGate = {
      promise,
      isOpen: false,
      open: () => {
        gate.isOpen = true;
        resolve();
      },
      fail: reject,
    };
    this.#accountGates.set(accountId, gate);

    return gate;
  }

  #openAccountGate(accountId: string) {
    this.#getAccountGate(accountId).open();
  }

  /** The RPCs of the accounts wait until each is subscribed again on the next connection */
  #closeAccountGates() {
    for (const [accountId, gate] of this.#accountGates) {
      if (gate.isOpen) this.#accountGates.delete(accountId);
    }
  }

  /** Returns whether that was the last subscription of the account */
  #releaseAccountSubscribe(accountId: string, subscription: LiveSubscription) {
    const remaining = this.#subscriptionsByAccount.get(accountId)!.filter((other) => other !== subscription);
    if (remaining.length) {
      this.#subscriptionsByAccount.set(accountId, remaining);
      return false;
    }

    this.#subscriptionsByAccount.delete(accountId);
    this.#accountGates.get(accountId)?.fail(
      new Error(`Backend transport: subscription for ${accountId} was destroyed`),
    );
    this.#accountGates.delete(accountId);
    // The backend drops the watch with the subscription
    const watch = this.#operationsWatches.get(accountId);
    if (watch) this.#pauseOperationsWatches([watch]);
    return true;
  }
}

const sdkByNetwork: Partial<Record<ApiNetwork, BackendTransportSdk>> = {};

export function getBackendTransportSdk(network: ApiNetwork) {
  sdkByNetwork[network] ??= new BackendTransportSdk(network);

  return sdkByNetwork[network];
}

/** Closes the connections of a transport that was turned off. Turning it on again connects anew. */
export function disconnectBackendTransport() {
  for (const sdk of Object.values(sdkByNetwork)) {
    sdk.disconnect();
  }
}
