import type { ApiAccountAny } from '../types';

import Deferred from '../../util/Deferred';
import { orderBy } from '../../util/iteratees';

const mockActive = new Set<string>();
const mockInactive = new Set<string>();
const mockStorage = {
  getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn(), mutateItem: jest.fn(),
};
const mockRemoveDapps = jest.fn();

jest.mock('../../config', () => ({
  ...jest.requireActual('../../config'), NO_EXTRA_FEATURES: true, IS_GRAMWALLET: false,
}));
jest.mock('../chains', () => ({
  __esModule: true,
  default: { ton: {
    setupActivePolling: (id: string) => {
      mockActive.add(id);
      return () => mockActive.delete(id);
    },
    setupInactivePolling: (id: string) => {
      mockInactive.add(id);
      return () => mockInactive.delete(id);
    },
  } },
}));
jest.mock('../chains/ton', () => ({}));
jest.mock('../common/mnemonic', () => ({}));
jest.mock('../common/operations', () => ({ removeOperations: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../common/longOperations', () => ({
  clearLongOperations: jest.fn().mockResolvedValue(undefined),
  removeLongOperations: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../common/nftSync', () => ({ removeNftSyncSnapshots: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../common/addresses', () => ({ tryUpdateKnownAddresses: jest.fn() }));
jest.mock('../common/backend', () => ({ callBackendGet: jest.fn(), callBackendPost: jest.fn() }));
jest.mock('../common/heldTokens', () => ({
  forgetAllHeldTokens: jest.fn(), forgetHeldTokens: jest.fn(), forgetNetworkHeldTokens: jest.fn(),
  forgetOtherNetworksHeldTokens: jest.fn(), recordHeldTokens: jest.fn(),
}));
jest.mock('../common/polling/utils', () => ({ pollingLoop: () => ({ poll: jest.fn(), stop: jest.fn() }) }));
jest.mock('../common/tokens', () => ({
  fetchNonBackendTokenDetails: jest.fn().mockResolvedValue([]), loadTokensCache: jest.fn(),
  pauseTokenUpdates: jest.fn(), resumeTokenUpdates: jest.fn(), sendUpdateTokens: jest.fn(),
  tokensPreload: { promise: Promise.resolve() }, updateTokens: jest.fn(), updateTokensFromBackend: jest.fn(),
}));
jest.mock('../db', () => ({ tokenRepository: { clear: jest.fn() } }));
jest.mock('../environment', () => ({ getEnvironment: () => ({ isDappSupported: true }) }));
jest.mock('../hooks', () => ({ callHook: jest.fn() }));
jest.mock('../storages', () => ({ storage: mockStorage, getCurrentStorage: () => mockStorage }));
jest.mock('./dapps', () => ({
  removeAccountDapps: (...args: unknown[]) => mockRemoveDapps(...args),
  removeNetworkDapps: (...args: unknown[]) => mockRemoveDapps(...args),
  removeAllDapps: (...args: unknown[]) => mockRemoveDapps(...args),
}));
jest.mock('./agentV2Lifecycle', () => ({ resetAgentV2: jest.fn() }));
jest.mock('./preload', () => ({ resolveDataPreloadPromise: jest.fn() }));
jest.mock('../../util/logs', () => ({
  ...jest.requireActual('../../util/logs'), logDebugError: jest.fn(), logDebug: jest.fn(),
}));

const A = '0-ton-mainnet';
const B = '1-ton-mainnet';
const TEST = '0-ton-testnet';
const REMOVED = '1-mainnet';
const account = (address: string): ApiAccountAny => ({ type: 'ton', byChain: { ton: { address } } }) as ApiAccountAny;
let values: Map<string, any>;
let polling: typeof import('./polling');
let accounts: typeof import('./accounts');
let stored: typeof import('../common/accounts');
let auth: typeof import('./auth');

beforeEach(async () => {
  jest.resetModules();
  mockActive.clear();
  mockInactive.clear();
  mockRemoveDapps.mockReset().mockResolvedValue(undefined);
  values = new Map([
    ['accounts', { [A]: account('EQa'), [B]: account('EQb'), [TEST]: account('kQt') }],
    ['currentAccountId', A],
  ] as [string, any][]);
  mockStorage.getItem.mockReset().mockImplementation((key: string) => {
    const value = values.get(key);
    return Promise.resolve(value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  });
  mockStorage.setItem.mockReset().mockImplementation((key: string, value: unknown) => {
    values.set(key, value);
    return Promise.resolve();
  });
  mockStorage.removeItem.mockReset().mockImplementation((key: string) => {
    values.delete(key);
    return Promise.resolve();
  });
  mockStorage.mutateItem.mockReset().mockImplementation((key: string, mutate: AnyFunction) => {
    const result = mutate(values.get(key));
    values.set(key, result);
    return Promise.resolve(result);
  });
  polling = await import('./polling');
  accounts = await import('./accounts');
  stored = await import('../common/accounts');
  auth = await import('./auth');
  polling.initPolling(jest.fn());
  accounts.initAccounts(jest.fn());
});

afterEach(() => jest.restoreAllMocks());

it.each(['account', 'all'] as const)(
  'orders the unsubscribe after a pending subscription without delaying %s removal',
  async (scope) => {
    const hyperAddress = `0x${'a'.repeat(40)}`;
    values.get('accounts')[A].byChain.hyperliquid = { address: hyperAddress, index: 0 };
    const { callBackendPost } = await import('../common/backend');
    const { subscribeNotifications } = await import('./notifications');
    const entered = new Deferred<void>();
    const release = new Deferred<void>();
    const unsubscribed = new Deferred<void>();
    const server = new Set<string>();
    jest.mocked(callBackendPost).mockReset().mockImplementation(async (path, body) => {
      const addresses = body?.addresses as { address: string }[];
      if (path === '/notifications/subscribe') {
        entered.resolve();
        await release.promise;
        addresses.forEach(({ address }) => server.add(address));
        return { ok: true, addressKeys: { EQa: { key: 'subscribed' } } };
      }
      expect(path).toBe('/notifications/unsubscribe');
      addresses.forEach(({ address }) => server.delete(address));
      unsubscribed.resolve();
      return { ok: true };
    });
    const subscription = subscribeNotifications({
      userToken: 'device-token', platform: 'android', langCode: 'en', accountIds: [A], accountTitles: {},
    });
    await entered.promise;

    if (scope === 'account') await auth.removeAccount(A, undefined, undefined, false, { userToken: 'device-token' });
    else await auth.resetAccounts({ userToken: 'device-token' });
    expect(values.get('accounts')?.[A]).toBeUndefined();
    const finished = jest.fn();
    const completion = scope === 'all' ? auth.waitForResetNotifications().then(finished) : undefined;
    await drain();
    expect(callBackendPost).toHaveBeenCalledTimes(1);
    if (scope === 'all') expect(finished).not.toHaveBeenCalled();

    release.resolve();
    await expect(subscription).resolves.toEqual({ ok: true, accountIds: [A] });
    await unsubscribed.promise;
    await completion;
    expect(server.size).toBe(0);
    expect(values.get('accounts')?.[A]).toBeUndefined();
    expect(jest.mocked(callBackendPost).mock.calls.map(([path]) => path))
      .toEqual(['/notifications/subscribe', '/notifications/unsubscribe']);
    for (const [, body] of jest.mocked(callBackendPost).mock.calls) {
      const addresses = body?.addresses as { chain: string; address: string; title: string }[];
      expect(addresses.filter(({ chain }) => chain === 'hyperliquid')).toEqual([
        { chain: 'hyperliquid', address: hyperAddress, title: '' },
      ]);
    }
    if (scope === 'all') expect(finished).toHaveBeenCalledTimes(1);
  },
);

it.each(['account', 'network', 'all'] as const)(
  'unsubscribes in a cold session during %s removal without waiting for HTTP',
  async (scope) => {
    const { callBackendPost } = await import('../common/backend');
    const { logDebugError } = await import('../../util/logs');
    values.get('accounts')[A].type = 'view';
    const notifications = { userToken: 'device-token' };
    const request = new Deferred<{ ok: true }>();
    jest.mocked(callBackendPost).mockClear().mockReturnValueOnce(request.promise);

    if (scope === 'account') await auth.removeAccount(A, JSON.parse('null'), undefined, false, notifications);
    else if (scope === 'network') await auth.removeNetworkAccounts('mainnet', notifications);
    else await auth.resetAccounts(notifications);

    expect(values.get('accounts')?.[A]).toBeUndefined();
    expect(callBackendPost).toHaveBeenCalledTimes(1);
    expect(callBackendPost).toHaveBeenCalledWith('/notifications/unsubscribe', {
      userToken: 'device-token', addresses: [
        { chain: 'ton', address: 'EQa', title: '' },
        ...(scope !== 'account' ? [{ chain: 'ton', address: 'EQb', title: '' }] : []),
        ...(scope === 'all' ? [{ chain: 'ton', address: 'kQt', title: '' }] : []),
      ],
    }, { shouldRetry: true });
    const error = new Error('offline');
    request.reject(error);
    await drain();
    expect(logDebugError).toHaveBeenCalledWith('unsubscribeNotifications', error);
  },
);

it('subscribes a multichain wallet on every push chain and unsubscribes them all with its removal', async () => {
  const { callBackendPost } = await import('../common/backend');
  const { subscribeNotifications } = await import('./notifications');
  const evmAddress = '0xAbCd000000000000000000000000000000000000';
  const evmWallet = { address: evmAddress, index: 0 };
  values.get('accounts')[A] = {
    type: 'view',
    byChain: {
      ton: { address: 'EQa', index: 0 },
      bitcoin: { address: 'bc1-a', index: 0 },
      solana: { address: 'SoLaNaA', index: 0 },
      tron: { address: 'TRON-a', index: 0 },
      ethereum: evmWallet,
      base: evmWallet,
      bnb: evmWallet,
      polygon: evmWallet,
      arbitrum: evmWallet,
      optimism: evmWallet,
      monad: evmWallet,
      avalanche: evmWallet,
      hyperliquid: evmWallet,
    },
  };
  const expectedPairs = [
    ['arbitrum', evmAddress],
    ['avalanche', evmAddress],
    ['base', evmAddress],
    ['bitcoin', 'bc1-a'],
    ['bnb', evmAddress],
    ['ethereum', evmAddress],
    ['hyperliquid', evmAddress],
    ['monad', evmAddress],
    ['optimism', evmAddress],
    ['polygon', evmAddress],
    ['solana', 'SoLaNaA'],
    ['ton', 'EQa'],
  ];
  const preferences = { incomingTransfers: true, swaps: false };
  jest.mocked(callBackendPost).mockReset().mockResolvedValue({ ok: true, addressKeys: {} });

  await subscribeNotifications({
    userToken: 'device-token',
    platform: 'android',
    langCode: 'en',
    accountIds: [A, B],
    accountTitles: { [A]: 'Main', [B]: 'Second' },
    preferencesByAccountId: { [A]: preferences, [B]: { swaps: true } },
    isMarketingEnabled: false,
    replaceAll: true,
  });
  await auth.removeAccount(A, B, undefined, false, { userToken: 'device-token' });
  await drain();

  const requests = jest.mocked(callBackendPost).mock.calls.map(([path, body]) => [path, {
    ...body, addresses: orderBy(body?.addresses as { chain: string; address: string }[], ['chain', 'address']),
  }]);
  expect(requests).toEqual([
    ['/notifications/subscribe', {
      userToken: 'device-token',
      platform: 'android',
      langCode: 'en',
      isMarketingEnabled: false,
      replaceAll: true,
      addresses: [
        ...expectedPairs.map(([chain, address]) => ({ chain, address, title: 'Main', preferences })),
        { chain: 'ton', address: 'EQb', title: 'Second', preferences: { swaps: true } },
      ],
    }],
    ['/notifications/unsubscribe', {
      userToken: 'device-token',
      addresses: expectedPairs.map(([chain, address]) => ({ chain, address, title: '' })),
    }],
  ]);
});

it('keeps reset notification completion pending after local cleanup until HTTP settles', async () => {
  const { callBackendPost } = await import('../common/backend');
  const request = new Deferred<{ ok: true }>();
  jest.mocked(callBackendPost).mockReset().mockReturnValueOnce(request.promise);

  await auth.resetAccounts({ userToken: 'device-token' });
  expect(values.has('accounts')).toBe(false);
  const finished = jest.fn();
  const completion = auth.waitForResetNotifications().then(finished);
  await drain();
  expect(finished).not.toHaveBeenCalled();

  request.resolve({ ok: true });
  await completion;
  expect(finished).toHaveBeenCalledTimes(1);
});

it.each(['account', 'network', 'all'] as const)(
  'excludes temporary previews but retains saved watch-only accounts during %s removal',
  async (scope) => {
    const { callBackendPost } = await import('../common/backend');
    const { subscribeNotifications } = await import('./notifications');
    values.get('accounts')[A].type = 'view';
    values.get('accounts')[B] = { type: 'view', byChain: { bitcoin: { address: 'bc1-preview', index: 0 } } };
    jest.mocked(callBackendPost).mockReset().mockResolvedValue({ ok: true, addressKeys: {} });
    await subscribeNotifications({
      userToken: 'device-token', platform: 'ios', langCode: 'en', accountIds: [A], accountTitles: {},
    });
    jest.mocked(callBackendPost).mockClear();
    const notifications = { userToken: 'device-token', temporaryAccountIds: [B] };
    if (scope === 'account') await auth.removeAccount(B, undefined, undefined, false, notifications);
    else if (scope === 'network') await auth.removeNetworkAccounts('mainnet', notifications);
    else await auth.resetAccounts(notifications);
    await drain();

    expect(values.get('accounts')?.[B]).toBeUndefined();
    if (scope === 'account') {
      expect(callBackendPost).not.toHaveBeenCalled();
    } else {
      expect(jest.mocked(callBackendPost).mock.calls).toEqual([
        ['/notifications/unsubscribe', { userToken: 'device-token', addresses: [
          { chain: 'ton', address: 'EQa', title: '' },
          ...(scope === 'all' ? [{ chain: 'ton', address: 'kQt', title: '' }] : []),
        ] }, { shouldRetry: true }],
      ]);
    }
  },
);

it.each(['account', 'network', 'all'] as const)(
  'retires a delayed previous-account poller during %s removal',
  async (scope) => {
    await polling.setActivePollingAccount(A, {});
    const held = holdRead(stored, 'fetchMaybeStoredAccount', A);
    await accounts.activateAccount(B);
    await waitFor(() => held.entered);

    const removal = scope === 'all' ? auth.resetAccounts()
      : scope === 'network' ? auth.removeNetworkAccounts('mainnet') : auth.removeAccount(A, B);
    await waitFor(() => !values.get('accounts')?.[A]);
    held.release();
    await removal;
    await drain();

    expect(mockInactive.has(A)).toBe(false);
    expect(values.get('accounts')?.[A]).toBeUndefined();
    expect(values.get('currentAccountId')).toBe(scope === 'account' ? B : undefined);
    expect([...mockActive]).toEqual(scope === 'account' ? [B] : []);
  },
);

it('removes an inactive wallet while cold resume is reading an older account map', async () => {
  const held = holdRead(stored, 'fetchStoredAccounts');
  const resume = polling.resumeCurrentAccountPollingAfterWorkerStart();
  await waitFor(() => held.entered);
  const removal = auth.removeAccount(B, A);
  await waitFor(() => !values.get('accounts')?.[B]);
  held.release();
  await Promise.all([resume, removal]);
  await drain();

  expect(mockInactive.has(B)).toBe(false);
  expect(values.get('accounts')?.[B]).toBeUndefined();
  expect(values.get('currentAccountId')).toBe(A);
  expect([...mockActive]).toEqual([A]);
});

it('keeps a valid inactive wallet polling when its storage deletion fails', async () => {
  const { callBackendPost } = await import('../common/backend');
  jest.mocked(callBackendPost).mockClear();
  await polling.setActivePollingAccount(A, {});
  mockStorage.mutateItem.mockRejectedValueOnce(new Error('Storage write failed'));

  await expect(auth.removeAccount(B, A, undefined, false, { userToken: 'device-token' }))
    .rejects.toThrow('Storage write failed');
  await drain();
  expect(callBackendPost).not.toHaveBeenCalled();
  await drain();

  expect(values.get('accounts')[B]).toBeDefined();
  expect([...mockInactive]).toEqual([B]);
  expect([...mockActive]).toEqual([A]);
});

it('keeps the removed wallet absent when another activation follows cleanup', async () => {
  await polling.setActivePollingAccount(A, {});
  await auth.removeAccount(B, A);
  await polling.setActivePollingAccount(TEST, {});
  await polling.setActivePollingAccount(A, {});

  expect(values.get('accounts')[B]).toBeUndefined();
  expect(mockInactive.has(B)).toBe(false);
  expect([...mockActive]).toEqual([A]);
});

it.each([false, true])('returns from a closed preview only if it is still active (switched: %s)', async (switched) => {
  await accounts.activateAccount(B);
  const held = holdRead(stored, 'fetchMaybeStoredAccount', B);
  const removal = auth.removeAccount(B, A, undefined, true);
  await waitFor(() => held.entered);
  if (switched) await accounts.activateAccount(TEST);
  held.release();
  await removal;
  await drain();

  const expected = switched ? TEST : A;
  expect(values.get('accounts')[B]).toBeUndefined();
  expect(values.get('currentAccountId')).toBe(expected);
  expect([...mockActive]).toEqual([expected]);
});

it('cleans a poller recreated while SDK deletion is pending', async () => {
  await polling.setActivePollingAccount(A, {});
  const mutate = mockStorage.mutateItem.getMockImplementation()!;
  let release!: VoidFunction;
  const write = new Promise<void>((resolve) => {
    release = resolve;
  });
  let isWriting = false;
  mockStorage.mutateItem.mockImplementationOnce(async (...args) => {
    isWriting = true;
    await write;
    return mutate(...args);
  });
  const removal = auth.removeAccount(A, B);
  await waitFor(() => isWriting);
  await accounts.activateAccount(B);
  await waitFor(() => mockInactive.has(A));
  release();
  await removal;
  await drain();

  expect(values.get('accounts')[A]).toBeUndefined();
  expect(mockInactive.has(A)).toBe(false);
  expect([...mockActive]).toEqual([B]);
});

it('completes the removal of an account whose dApp cleanup fails and keeps that cleanup for a retry', async () => {
  await polling.setActivePollingAccount(A, {});
  const held = holdRead(stored, 'fetchMaybeStoredAccount', A);
  await accounts.activateAccount(B);
  await waitFor(() => held.entered);
  mockRemoveDapps.mockRejectedValueOnce(new Error('dApp cleanup failed'));
  const removal = auth.removeAccount(A, B);
  await waitFor(() => !values.get('accounts')?.[A]);
  held.release();
  await expect(removal).resolves.toBeUndefined();
  await drain();

  expect(values.get('accounts')[A]).toBeUndefined();
  expect(mockInactive.has(A)).toBe(false);
  expect(values.get('pendingWalletCleanups')).toEqual([expect.objectContaining({ scope: 'account', accountId: A })]);
});

it.each([
  ['account removal', 'setItem', () => auth.removeAccount(A, B)],
  ['network sign-out', 'removeItem', () => auth.removeNetworkAccounts('mainnet')],
  ['account reset', 'removeItem', () => auth.resetAccounts()],
] as const)('completes the %s when the current account cannot be switched', async (_name, method, remove) => {
  failCurrentAccountWrite(method);

  await expect(remove()).resolves.toBeUndefined();

  expect(values.get('accounts')?.[A]).toBeUndefined();
  expect(values.has('pendingWalletCleanups')).toBe(false);
});

it('does not restart active polling after a delayed activation loses its removed account', async () => {
  const held = holdRead(stored, 'fetchStoredAccount', A);
  const activation = polling.setActivePollingAccount(A, {});
  await waitFor(() => held.entered);
  await auth.removeAccount(A, B);
  held.release();

  await expect(activation).resolves.toBe(false);
  await drain();
  expect(values.get('accounts')[A]).toBeUndefined();
  expect([...mockActive]).toEqual([B]);
  expect(mockInactive.has(A)).toBe(false);
});

it('preserves the active other-network wallet when removing a network', async () => {
  await accounts.activateAccount(TEST);
  await drain();
  await auth.removeNetworkAccounts('mainnet');

  expect(Object.keys(values.get('accounts'))).toEqual([TEST]);
  expect(values.get('currentAccountId')).toBe(TEST);
  expect([...mockActive]).toEqual([TEST]);
  expect(mockInactive.size).toBe(0);
});

it('repeats a failed cleanup of removed wallets after a restart', async () => {
  mockRemoveDapps.mockRejectedValueOnce(new Error('IndexedDB write failed'));
  await auth.resetAccounts().catch(() => undefined);
  expect(values.get('accounts')).toBeUndefined();

  jest.resetModules();
  const cleanup = await import('./walletCleanup');
  await cleanup.runPendingWalletCleanups();

  expect(mockRemoveDapps).toHaveBeenCalledTimes(2);
  expect(values.has('pendingWalletCleanups')).toBe(false);
});

it('cleans the records of a removed account before a new wallet takes its ID', async () => {
  const cleaned: string[] = [];
  values.set('accounts', { [A]: account('EQa'), [REMOVED]: account('EQb') });
  mockRemoveDapps.mockRejectedValueOnce(new Error('IndexedDB write failed'))
    .mockImplementation((id: string) => {
      cleaned.push(id);
      return Promise.resolve();
    });
  await auth.removeAccount(REMOVED, A).catch(() => undefined);
  expect(values.get('accounts')?.[REMOVED]).toBeUndefined();

  const { accountId } = await auth.importLedgerAccount('mainnet', {
    byChain: { ton: { address: 'EQnew', index: 0 } }, driver: 'HID',
  } as any);

  expect(accountId).toBe(REMOVED);
  expect(cleaned).toEqual([REMOVED]);
  expect(values.get('accounts')?.[REMOVED]?.byChain.ton.address).toBe('EQnew');
  expect(values.has('pendingWalletCleanups')).toBe(false);
});

it('imports a new wallet under a fresh ID while the cleanup of a removed account keeps failing', async () => {
  values.set('accounts', { [A]: account('EQa'), [REMOVED]: account('EQb') });
  mockRemoveDapps.mockRejectedValue(new Error('IndexedDB write failed'));
  await auth.removeAccount(REMOVED, A).catch(() => undefined);

  const { accountId } = await auth.importLedgerAccount('mainnet', {
    byChain: { ton: { address: 'EQnew', index: 0 } }, driver: 'HID',
  } as any);

  expect(accountId).toBe('2-mainnet');
  expect(values.get('accounts')?.[accountId]?.byChain.ton.address).toBe('EQnew');
  expect(values.get('pendingWalletCleanups')).toEqual([expect.objectContaining({ accountId: REMOVED })]);
});

it('gives a preview an ID that the client has not reserved for wallets missing from the storage', async () => {
  values.delete('accounts');

  const result = await auth.importViewAccount('mainnet', {}, true, true, ['0-mainnet', '2-testnet']);

  expect(result).toMatchObject({ accountId: '3-mainnet' });
  expect(Object.keys(values.get('accounts'))).toEqual(['3-mainnet']);
});

it.each([
  ['account reset', () => auth.resetAccounts()],
  ['network sign-out', () => auth.removeNetworkAccounts('mainnet')],
])('refuses an import after a failed %s so the cleanup cannot wipe the new wallet', async (_name, remove) => {
  values.set('accounts', { [A]: account('EQa') });
  mockRemoveDapps.mockRejectedValue(new Error('IndexedDB write failed'));
  await remove().catch(() => undefined);

  await expect(auth.importLedgerAccount('mainnet', {
    byChain: { ton: { address: 'EQnew', index: 0 } }, driver: 'HID',
  } as any)).rejects.toThrow('IndexedDB write failed');

  expect(Object.keys(values.get('accounts') ?? {})).toEqual([]);
  expect(values.get('pendingWalletCleanups')).toEqual([expect.objectContaining({ accountIds: [A] })]);
});

it('runs the cleanup of all wallets although the cleanup of a removed account keeps failing', async () => {
  values.set('accounts', { [A]: account('EQa'), [REMOVED]: account('EQb') });
  mockRemoveDapps.mockImplementation((id?: string) => (
    id ? Promise.reject(new Error('IndexedDB write failed')) : Promise.resolve()
  ));
  await auth.removeAccount(REMOVED, A).catch(() => undefined);
  await auth.resetAccounts().catch(() => undefined);

  const { accountId } = await auth.importLedgerAccount('mainnet', {
    byChain: { ton: { address: 'EQnew', index: 0 } }, driver: 'HID',
  } as any);

  expect(accountId).toBe('2-mainnet');
  expect(values.get('pendingWalletCleanups')).toEqual([expect.objectContaining({ accountId: REMOVED })]);
});

it('reports a removal as done although the cleanup of an older removal keeps failing', async () => {
  values.set('accounts', { [A]: account('EQa'), [REMOVED]: account('EQb'), [B]: account('EQc') });
  mockRemoveDapps.mockImplementation((id?: string) => (
    id === REMOVED ? Promise.reject(new Error('IndexedDB write failed')) : Promise.resolve()
  ));
  await auth.removeAccount(REMOVED, A);

  await expect(auth.removeAccount(B, A)).resolves.toBeUndefined();

  expect(values.get('accounts')?.[B]).toBeUndefined();
  expect(values.get('pendingWalletCleanups')).toEqual([expect.objectContaining({ accountId: REMOVED })]);
});

it('lets a new wallet take a removed ID only after the cleanup of the removed account', async () => {
  const events: string[] = [];
  values.set('accounts', { [A]: account('EQa'), [REMOVED]: account('EQb') });
  mockRemoveDapps.mockImplementation((id: string) => {
    events.push(`cleanup ${id}`);
    return Promise.resolve();
  });
  const mutate = mockStorage.mutateItem.getMockImplementation()!;
  mockStorage.mutateItem.mockImplementation(async (key: string, update: AnyFunction) => {
    const result = await mutate(key, update);
    if (key === 'accounts' && result?.[REMOVED]?.byChain.ton.address === 'EQnew') events.push(`write ${REMOVED}`);
    return result;
  });
  const cleanup = holdStorageRead('pendingWalletCleanups', () => values.has('pendingWalletCleanups'));
  const removal = auth.removeAccount(REMOVED, A);
  await waitFor(() => cleanup.entered);
  const imported = auth.importLedgerAccount('mainnet', {
    byChain: { ton: { address: 'EQnew', index: 0 } }, driver: 'HID',
  } as any);
  await drain();
  cleanup.release();
  const [{ accountId }] = await Promise.all([imported, removal]);

  expect(accountId).toBe(REMOVED);
  expect(events).toEqual([`cleanup ${REMOVED}`, `write ${REMOVED}`]);
  expect(values.get('accounts')?.[accountId]?.byChain.ton.address).toBe('EQnew');
});

it('cleans an account whose removal another cleanup run meets halfway', async () => {
  const cleanup = await import('./walletCleanup');
  const releaseWrite = holdAccountsWrite();
  const removal = auth.removeAccount(B, A);
  await waitFor(() => values.has('pendingWalletCleanups'));
  const otherRun = cleanup.runPendingWalletCleanups();
  await drain();
  releaseWrite();
  await Promise.all([removal, otherRun]);

  expect(mockRemoveDapps).toHaveBeenCalledWith(B);
  expect(values.has('pendingWalletCleanups')).toBe(false);
});

it('keeps neither the legacy secret nor the backend token in a pending cleanup', async () => {
  const removed = {
    type: 'bip39',
    byChain: { ton: { address: 'EQb', authToken: 'backend-credential', publicKey: 'key' } },
    mnemonicEncrypted: 'legacy-ciphertext',
  };
  values.set('accounts', { [A]: account('EQa'), [B]: removed });
  mockRemoveDapps.mockRejectedValueOnce(new Error('IndexedDB write failed'));

  await auth.removeAccount(B, A);

  expect(values.get('pendingWalletCleanups')).toEqual([expect.objectContaining({ accountId: B })]);
  const journal = JSON.stringify(values.get('pendingWalletCleanups'));
  expect(journal).not.toContain('legacy-ciphertext');
  expect(journal).not.toContain('backend-credential');
  expect(values.get('pendingWalletCleanups')[0].account.byChain.ton.address).toBe('EQb');
});

it('drops the cleanup of a removal that was not committed and keeps the records of its accounts', async () => {
  values.set('pendingWalletCleanups', [{ scope: 'account', accountId: B }]);

  const cleanup = await import('./walletCleanup');
  await cleanup.runPendingWalletCleanups();

  expect(mockRemoveDapps).not.toHaveBeenCalled();
  expect(values.has('pendingWalletCleanups')).toBe(false);
});

function failCurrentAccountWrite(method: 'setItem' | 'removeItem') {
  const write = mockStorage[method].getMockImplementation()!;
  mockStorage[method].mockImplementation((key: string, ...args: unknown[]) => (
    key === 'currentAccountId' ? Promise.reject(new Error('Storage write failed')) : write(key, ...args)
  ));
}

function holdAccountsWrite() {
  let release!: NoneToVoidFunction;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const mutate = mockStorage.mutateItem.getMockImplementation()!;
  mockStorage.mutateItem.mockImplementation(async (key: string, update: AnyFunction) => {
    if (key === 'accounts') await gate;
    return mutate(key, update);
  });
  return release;
}

function holdStorageRead(key: string, shouldHold = () => true) {
  let release!: NoneToVoidFunction;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = { entered: false, release };
  const read = mockStorage.getItem.getMockImplementation()!;
  mockStorage.getItem.mockImplementation(async (name: string) => {
    if (name === key && !held.entered && shouldHold()) {
      held.entered = true;
      await gate;
    }
    return read(name);
  });
  return held;
}

function holdRead(
  target: typeof stored,
  name: 'fetchMaybeStoredAccount' | 'fetchStoredAccounts' | 'fetchStoredAccount',
  id?: string,
) {
  let release!: VoidFunction;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = target[name];
  const held = { entered: false, release };
  jest.spyOn(target, name).mockImplementation((async (...args: any[]) => {
    const result = await (original as AnyFunction)(...args);
    if (!held.entered && (id === undefined || args[0] === id)) {
      held.entered = true;
      await gate;
    }
    return result;
  }) as any);
  return held;
}

async function drain() {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function waitFor(predicate: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('Timed out waiting for the test boundary');
}
