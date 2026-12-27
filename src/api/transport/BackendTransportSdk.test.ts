import type { ApiOperationView, ApiUpdate } from '../types';
import type {
  AccountInitData,
  BackendTransportPushEventMap,
  TransportAccountSubscription,
} from './types';

import { BackendTransportSdk } from './BackendTransportSdk';

type PushListeners = {
  [E in keyof BackendTransportPushEventMap]?: (update: BackendTransportPushEventMap[E]) => void;
};

/** The last listener of each event, to push to one subscription */
const mockPushListeners: PushListeners = {};
const mockListenersByEvent = new Map<string, Set<(update: any) => void>>();
const mockConnectListeners = new Set<NoneToVoidFunction>();
const mockDisconnectListeners = new Set<NoneToVoidFunction>();

/** Pushes an event from the backend to every listener of it */
function pushFromBackend<E extends keyof BackendTransportPushEventMap>(
  event: E,
  update: BackendTransportPushEventMap[E],
) {
  for (const listener of mockListenersByEvent.get(event) ?? []) listener(update);
}

const mockSocket = {
  ensureConnected: jest.fn().mockResolvedValue(undefined),
  onPush: jest.fn((event: keyof PushListeners, listener: (update: any) => void) => {
    mockPushListeners[event] = listener;
    if (!mockListenersByEvent.has(event)) mockListenersByEvent.set(event, new Set());
    mockListenersByEvent.get(event)!.add(listener);
    return () => {
      mockListenersByEvent.get(event)!.delete(listener);
    };
  }),
  onConnect: jest.fn((listener: NoneToVoidFunction) => {
    mockConnectListeners.add(listener);
    return () => {
      mockConnectListeners.delete(listener);
    };
  }),
  onDisconnect: jest.fn((listener: NoneToVoidFunction) => {
    mockDisconnectListeners.add(listener);
    return () => {
      mockDisconnectListeners.delete(listener);
    };
  }),
  subscribe: jest.fn().mockResolvedValue({}),
  unsubscribe: jest.fn().mockResolvedValue(undefined),
  request: jest.fn().mockResolvedValue(undefined),
};

jest.mock('./socket', () => ({
  BackendTransportSocket: jest.fn(() => mockSocket),
}));

const ACCOUNT_ID = '0-mainnet';
const SCOPE: TransportAccountSubscription = {
  accountId: ACCOUNT_ID,
  wallets: [{ chain: 'ton', address: 'UQTonWallet' }],
};

const ACTIVITIES_PUSH: BackendTransportPushEventMap['activities'] = {
  type: 'newActivities',
  accountId: ACCOUNT_ID,
  chain: 'ton',
  activities: [],
};
const BALANCES_PUSH: BackendTransportPushEventMap['balances'] = {
  type: 'updateBalances',
  accountId: ACCOUNT_ID,
  chain: 'ton',
  balances: {},
};
const NFTS_PUSH: BackendTransportPushEventMap['nfts'] = {
  accountId: ACCOUNT_ID,
  chain: 'ton',
  nfts: [],
  removedAddresses: ['EQGivenAwayNft'],
};

const SNAPSHOT: AccountInitData = {
  accountId: ACCOUNT_ID,
  balancesByChain: {},
  nftsByChain: {},
  activities: { activities: [], hasMore: false },
};

const flushAsyncWork = () => new Promise<void>((resolve) => {
  setTimeout(resolve, 0);
});

/** The connection to the backend comes back, as after a network outage */
function reconnect() {
  for (const listener of mockConnectListeners) listener();
}

/** The connection to the backend drops */
function disconnectFromBackend() {
  for (const listener of mockDisconnectListeners) listener();
}

function createGate() {
  let open!: NoneToVoidFunction;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

beforeEach(() => {
  mockConnectListeners.clear();
  mockDisconnectListeners.clear();
  mockListenersByEvent.clear();
});

describe('BackendTransportSdk.subscribe', () => {
  const onUpdate = jest.fn<void, [ApiUpdate]>();

  const getUpdateTypes = () => onUpdate.mock.calls.map(([update]) => update.type);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('restores Futures after account subscribe and drops foreign and late pages', async () => {
    const sdk = new BackendTransportSdk('mainnet');
    const onPage = jest.fn();
    const stop = sdk.watchPerpsHistory(ACCOUNT_ID, onPage);
    const gate = createGate();
    mockSocket.subscribe.mockReturnValueOnce(gate.promise.then(() => SNAPSHOT));
    const subscription = sdk.subscribe({ ...SCOPE, isActive: true });
    await flushAsyncWork();
    expect(mockSocket.request).not.toHaveBeenCalled();

    gate.open();
    await flushAsyncWork();
    const snapshot = { address: '0x1', activities: [], marginTopUps: [], leverageChanges: [] };
    pushFromBackend('perpsHistory', { accountId: '1-mainnet', snapshot });
    pushFromBackend('perpsHistory', { accountId: ACCOUNT_ID, snapshot });
    reconnect();
    await flushAsyncWork();
    stop();
    pushFromBackend('perpsHistory', { accountId: ACCOUNT_ID, snapshot });
    await flushAsyncWork();
    subscription.destroy();

    expect(onPage.mock.calls).toEqual([[snapshot]]);
    expect(mockSocket.request.mock.calls).toEqual([true, true, false].map((isWatching) => [
      'watchPerpsHistory', { accountId: ACCOUNT_ID, isWatching, includeMarginRemovals: true },
    ]));
  });

  it('applies an activity push, and the pushes that came after it, once the subscriber lets it through', async () => {
    const gate = createGate();
    new BackendTransportSdk('mainnet').subscribe(SCOPE, {
      onActivitiesPush: async (update) => {
        await gate.promise;
        onUpdate(update);
      },
      onBalancesPush: onUpdate,
    });
    await flushAsyncWork();

    mockPushListeners.activities!(ACTIVITIES_PUSH);
    mockPushListeners.balances!(BALANCES_PUSH);
    await flushAsyncWork();

    expect(onUpdate).not.toHaveBeenCalled();

    gate.open();
    await flushAsyncWork();

    expect(getUpdateTypes()).toEqual(['newActivities', 'updateBalances']);
  });

  it.each<[string, keyof BackendTransportPushEventMap, unknown]>([
    ['a balances push of another type', 'balances', { ...BALANCES_PUSH, type: 'updateStaking', states: [] }],
    ['a balances push of no type', 'balances', { ...BALANCES_PUSH, type: undefined }],
    ['a balances push of a chain the wallet has not', 'balances', { ...BALANCES_PUSH, chain: 'nochain' }],
    ['a balances push with no balances', 'balances', { ...BALANCES_PUSH, balances: undefined }],
    ['a balances push with a balance that is no amount', 'balances', {
      ...BALANCES_PUSH,
      balances: { toncoin: '5' },
    }],
    ['a balances push with tokens that are no dictionary', 'balances', { ...BALANCES_PUSH, tokens: [undefined] }],
    ['a balances push that is no object', 'balances', undefined],
    ['an activities push of another type', 'activities', { ...ACTIVITIES_PUSH, type: 'updateStaking', states: [] }],
    ['an activities push of a chain the wallet has not', 'activities', { ...ACTIVITIES_PUSH, chain: 'nochain' }],
    ['an activities push with no activities', 'activities', { ...ACTIVITIES_PUSH, activities: undefined }],
    ['an activities push with an activity that is no object', 'activities', {
      ...ACTIVITIES_PUSH,
      activities: ['activity'],
    }],
    ['an activities push with pending activities that are no list', 'activities', {
      ...ACTIVITIES_PUSH,
      pendingActivities: {},
    }],
    ['an activities push with NFTs that are no dictionary', 'activities', { ...ACTIVITIES_PUSH, nfts: 'nfts' }],
    ['an NFT push of a chain the wallet has not', 'nfts', { ...NFTS_PUSH, chain: 'nochain' }],
    ['an NFT push with removed addresses that are no list', 'nfts', { ...NFTS_PUSH, removedAddresses: 'EQNft' }],
    ['an NFT push with an NFT that is no object', 'nfts', { ...NFTS_PUSH, nfts: ['EQNft'] }],
    ['an NFT push that neither lists a change nor resets', 'nfts', { accountId: ACCOUNT_ID, chain: 'ton', isReset: 1 }],
  ])('ignores %s', async (_, event, push) => {
    const onNftsPush = jest.fn();
    new BackendTransportSdk('mainnet').subscribe(SCOPE, {
      onBalancesPush: onUpdate,
      onActivitiesPush: onUpdate,
      onNftsPush,
    });
    await flushAsyncWork();

    pushFromBackend(event, push as never);
    await flushAsyncWork();

    expect(onUpdate).not.toHaveBeenCalled();
    expect(onNftsPush).not.toHaveBeenCalled();
  });

  it('tells the subscriber when each subscribe starts, after the snapshot of the one before', async () => {
    const applied: string[] = [];
    new BackendTransportSdk('mainnet').subscribe(SCOPE, {
      onSubscribe: () => applied.push('subscribe'),
      onInit: () => {
        applied.push('snapshot');
      },
    });
    await flushAsyncWork();

    reconnect();
    await flushAsyncWork();

    expect(applied).toEqual(['subscribe', 'snapshot', 'subscribe', 'snapshot']);
  });

  it('hands the subscriber the NFT pushes of its account, after the snapshot they follow', async () => {
    const snapshot = createGate();
    const onNftsPush = jest.fn();
    new BackendTransportSdk('mainnet').subscribe(SCOPE, {
      onInit: () => snapshot.promise,
      onNftsPush,
    });
    await flushAsyncWork();

    pushFromBackend('nfts', NFTS_PUSH);
    pushFromBackend('nfts', { ...NFTS_PUSH, accountId: '1-mainnet' });
    await flushAsyncWork();

    expect(onNftsPush).not.toHaveBeenCalled();

    snapshot.open();
    await flushAsyncWork();

    expect(onNftsPush.mock.calls).toEqual([[NFTS_PUSH]]);
  });

  it('drops an activity push queued behind a snapshot when the subscription is destroyed', async () => {
    const gate = createGate();
    const subscription = new BackendTransportSdk('mainnet').subscribe(SCOPE, {
      onInit: () => gate.promise,
      onActivitiesPush: onUpdate,
    });
    await flushAsyncWork();

    mockPushListeners.activities!(ACTIVITIES_PUSH);
    await flushAsyncWork();
    subscription.destroy();
    gate.open();
    await flushAsyncWork();

    expect(onUpdate).not.toHaveBeenCalled();
  });
});

describe('BackendTransportSdk.refreshHeldActivities', () => {
  const PARAMS = { accountId: ACCOUNT_ID, activityIds: ['2078::backend-swap', 'journal-1::backend-perps'] };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('names the held activities to the backend only once the account is subscribed there', async () => {
    const subscribed = createGate();
    mockSocket.subscribe.mockReturnValueOnce(subscribed.promise.then(() => ({})));
    const sdk = new BackendTransportSdk('mainnet');
    sdk.subscribe(SCOPE);

    const request = sdk.refreshHeldActivities(PARAMS);
    await flushAsyncWork();
    // The backend has no feed of the account to push the rows through yet
    expect(mockSocket.request).not.toHaveBeenCalled();

    subscribed.open();
    await request;

    expect(mockSocket.request).toHaveBeenCalledWith('refreshHeldActivities', PARAMS);
  });
});

describe('BackendTransportSdk.watchOperations', () => {
  const ITEMS = [{ id: 'operation-1', secret: 'ab'.repeat(32) }];
  const VIEW: ApiOperationView = {
    id: 'operation-1', kind: 'testTransfer', state: 'running', steps: [], createdAt: 1, updatedAt: 2, data: {},
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('watches once the account is subscribed and again on every subscribe, and hands over its account\'s pushes',
    async () => {
      const subscribed = createGate();
      mockSocket.subscribe.mockReturnValueOnce(subscribed.promise.then(() => SNAPSHOT));
      const sdk = new BackendTransportSdk('mainnet');
      sdk.subscribe(SCOPE);
      const onOperations = jest.fn();
      sdk.watchOperations(ACCOUNT_ID, ITEMS, onOperations);
      await flushAsyncWork();
      expect(mockSocket.request).not.toHaveBeenCalled();
      expect(sdk.isWatchingOperations(ACCOUNT_ID)).toBe(false);

      subscribed.open();
      await flushAsyncWork();
      expect(sdk.isWatchingOperations(ACCOUNT_ID)).toBe(true);
      pushFromBackend('operations', { accountId: '1-mainnet', operations: [VIEW] });
      pushFromBackend('operations', { accountId: ACCOUNT_ID, operations: [VIEW] });

      disconnectFromBackend();
      expect(sdk.isWatchingOperations(ACCOUNT_ID)).toBe(false);
      reconnect();
      await flushAsyncWork();
      expect(sdk.isWatchingOperations(ACCOUNT_ID)).toBe(true);

      sdk.watchOperations(ACCOUNT_ID, [], onOperations);
      pushFromBackend('operations', { accountId: ACCOUNT_ID, operations: [VIEW] });

      expect(onOperations.mock.calls).toEqual([[[VIEW]]]);
      expect(mockSocket.request.mock.calls).toEqual([
        ['watchOperations', { accountId: ACCOUNT_ID, items: ITEMS }],
        ['watchOperations', { accountId: ACCOUNT_ID, items: ITEMS }],
        ['watchOperations', { accountId: ACCOUNT_ID, items: [] }],
      ]);
    });

  it('hands over no push once the account is no longer subscribed, and those of its next subscribe from the first',
    async () => {
      mockSocket.subscribe.mockResolvedValueOnce(SNAPSHOT);
      const sdk = new BackendTransportSdk('mainnet');
      const onOperations = jest.fn();
      const subscription = sdk.subscribe(SCOPE);
      sdk.watchOperations(ACCOUNT_ID, ITEMS, onOperations);
      await flushAsyncWork();
      subscription.destroy();
      pushFromBackend('operations', { accountId: ACCOUNT_ID, operations: [VIEW] });
      expect(onOperations).not.toHaveBeenCalled();

      // The backend pushes the watched operations before it answers the watch
      const watched = createGate();
      mockSocket.subscribe.mockResolvedValueOnce(SNAPSHOT);
      mockSocket.request.mockReturnValueOnce(watched.promise);
      sdk.subscribe(SCOPE);
      await flushAsyncWork();
      pushFromBackend('operations', { accountId: ACCOUNT_ID, operations: [VIEW] });
      expect(onOperations.mock.calls).toEqual([[[VIEW]]]);

      watched.open();
      await flushAsyncWork();
      expect(sdk.isWatchingOperations(ACCOUNT_ID)).toBe(true);
      sdk.watchOperations(ACCOUNT_ID, [], jest.fn());
    });

  it('is not live while the backend refuses the watch', async () => {
    mockSocket.subscribe.mockResolvedValueOnce(SNAPSHOT);
    mockSocket.request.mockRejectedValueOnce(new Error('Backend transport RPC failed'));
    const sdk = new BackendTransportSdk('mainnet');
    sdk.subscribe(SCOPE);
    sdk.watchOperations(ACCOUNT_ID, ITEMS, jest.fn());
    await flushAsyncWork();

    expect(mockSocket.request).toHaveBeenCalledWith('watchOperations', { accountId: ACCOUNT_ID, items: ITEMS });
    expect(sdk.isWatchingOperations(ACCOUNT_ID)).toBe(false);
    // Stops the retry
    sdk.watchOperations(ACCOUNT_ID, [], jest.fn());
  });
});

describe('BackendTransportSdk.refreshWallet', () => {
  const PARAMS = { accountId: ACCOUNT_ID, chain: 'ton' as const };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('asks the backend to read the wallet again only once the account is subscribed there', async () => {
    const subscribed = createGate();
    mockSocket.subscribe.mockReturnValueOnce(subscribed.promise.then(() => SNAPSHOT));
    const sdk = new BackendTransportSdk('mainnet');
    sdk.subscribe(SCOPE);

    const request = sdk.refreshWallet(PARAMS);
    await flushAsyncWork();
    // The backend knows the wallets of the account from its subscription only
    expect(mockSocket.request).not.toHaveBeenCalled();

    subscribed.open();
    await request;

    expect(mockSocket.request).toHaveBeenCalledWith('refreshWallet', PARAMS);
  });
});

describe('BackendTransportSdk chain events', () => {
  const OTHER_ACCOUNT_ID = '1-mainnet';

  beforeEach(() => {
    jest.clearAllMocks();
    mockListenersByEvent.clear();
  });

  it('gives a TON event to the listener of its account, until the listener stops', () => {
    const sdk = new BackendTransportSdk('mainnet');
    const onAccount = jest.fn();
    const stop = sdk.ton.onEvent(ACCOUNT_ID, 'account', onAccount);

    pushFromBackend('ton:account', { accountId: OTHER_ACCOUNT_ID, domain: 'other.ton', isInitialized: true });
    pushFromBackend('ton:account', { accountId: ACCOUNT_ID, domain: 'wallet.ton', isInitialized: true });
    stop();
    pushFromBackend('ton:account', { accountId: ACCOUNT_ID, domain: false, isInitialized: true });

    expect(onAccount.mock.calls).toEqual([
      [{ accountId: ACCOUNT_ID, domain: 'wallet.ton', isInitialized: true }],
    ]);
  });

  it('gives a TON event of a subscribed account after the snapshot it follows', async () => {
    const snapshot = createGate();
    const applied: string[] = [];
    const sdk = new BackendTransportSdk('mainnet');
    sdk.subscribe(SCOPE, {
      onInit: () => snapshot.promise.then(() => {
        applied.push('snapshot');
      }),
    });
    sdk.ton.onEvent(ACCOUNT_ID, 'account', ({ domain }) => applied.push(`domain ${domain}`));
    await flushAsyncWork();

    pushFromBackend('ton:account', { accountId: ACCOUNT_ID, domain: 'wallet.ton', isInitialized: true });
    await flushAsyncWork();
    expect(applied).toEqual([]);

    snapshot.open();
    await flushAsyncWork();
    expect(applied).toEqual(['snapshot', 'domain wallet.ton']);
  });

  it('gives no TON event that waited for a snapshot to a listener that stopped meanwhile', async () => {
    const snapshot = createGate();
    const sdk = new BackendTransportSdk('mainnet');
    sdk.subscribe(SCOPE, { onInit: () => snapshot.promise });
    const onAccount = jest.fn();
    const stop = sdk.ton.onEvent(ACCOUNT_ID, 'account', onAccount);
    await flushAsyncWork();

    pushFromBackend('ton:account', { accountId: ACCOUNT_ID, domain: 'wallet.ton', isInitialized: true });
    stop();
    snapshot.open();
    await flushAsyncWork();

    expect(onAccount).not.toHaveBeenCalled();
  });
});

describe('BackendTransportSdk snapshot that a chain failed', () => {
  const PARTIAL_SNAPSHOT: AccountInitData = { ...SNAPSHOT, failedChains: ['ton'] };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('is applied, and the account subscribed again ever later until a snapshot carries every chain', async () => {
    mockSocket.subscribe
      .mockResolvedValueOnce(PARTIAL_SNAPSHOT)
      .mockResolvedValueOnce(PARTIAL_SNAPSHOT)
      .mockResolvedValueOnce(SNAPSHOT);
    const onInit = jest.fn();
    new BackendTransportSdk('mainnet').subscribe(SCOPE, { onInit });

    await jest.advanceTimersByTimeAsync(1_999);
    expect(onInit.mock.calls).toEqual([[PARTIAL_SNAPSHOT]]);

    await jest.advanceTimersByTimeAsync(1);
    expect(mockSocket.subscribe).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(3_999);
    expect(mockSocket.subscribe).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(1);
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    expect(mockSocket.subscribe).toHaveBeenCalledTimes(3);
    expect(onInit.mock.calls).toEqual([[PARTIAL_SNAPSHOT], [PARTIAL_SNAPSHOT], [SNAPSHOT]]);
  });

  it('is no longer retried once the subscription is destroyed', async () => {
    mockSocket.subscribe.mockResolvedValueOnce(PARTIAL_SNAPSHOT);
    const subscription = new BackendTransportSdk('mainnet').subscribe(SCOPE);
    await jest.advanceTimersByTimeAsync(0);

    subscription.destroy();
    await jest.advanceTimersByTimeAsync(10 * 60_000);

    expect(mockSocket.subscribe).toHaveBeenCalledTimes(1);
  });
});

describe('BackendTransportSdk subscriptions of one account', () => {
  const ACTIVE_SCOPE: TransportAccountSubscription = { ...SCOPE, isActive: true };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('leave the subscribe to the latest one, as the backend keeps the subscribe that came last', async () => {
    const sdk = new BackendTransportSdk('mainnet');
    // The account the user opens is subscribed as the active one before its inactive subscription is destroyed
    sdk.subscribe(SCOPE);
    sdk.subscribe(ACTIVE_SCOPE);
    await flushAsyncWork();
    mockSocket.subscribe.mockClear();

    reconnect();
    await flushAsyncWork();

    expect(mockSocket.subscribe.mock.calls).toEqual([[ACTIVE_SCOPE]]);
  });

  it('leave a failed subscribe of an earlier one unretried once a later one exists', async () => {
    jest.useFakeTimers();
    mockSocket.subscribe.mockRejectedValueOnce(new Error('Backend transport subscribe failed'));
    const sdk = new BackendTransportSdk('mainnet');
    sdk.subscribe(SCOPE);
    await jest.advanceTimersByTimeAsync(0);
    sdk.subscribe(ACTIVE_SCOPE);

    await jest.advanceTimersByTimeAsync(60_000);
    jest.useRealTimers();

    expect(mockSocket.subscribe.mock.calls).toEqual([[SCOPE], [ACTIVE_SCOPE]]);
  });
});
