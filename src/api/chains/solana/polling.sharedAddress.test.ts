import type { BalanceUpdate } from '../../common/websocket/abstractWsClient';
import type { ApiAccountWithChain, OnApiUpdate } from '../../types';

import { pause } from '../../../util/schedulers';
import { tokensPreload } from '../../common/tokens';
import { MINUTE, SEC } from '../../constants';
import { setupActivePolling, setupInactivePolling } from './polling';
import { fetchAccountAssets, getIsWalletActive } from './wallet';

type FakeWatcher = {
  isConnected: boolean;
  onConnect?: NoneToVoidFunction;
  onDisconnect?: NoneToVoidFunction;
  onBalanceUpdate?: (update: BalanceUpdate) => void;
  destroy: NoneToVoidFunction;
};

const mockWatchers = new Set<FakeWatcher>();
let mockIsConnected = false;

jest.mock('../../common/swap', () => ({ swapReplaceActivities: jest.fn() }));
jest.mock('./activities', () => ({
  getTokenActivitySlice: jest.fn().mockResolvedValue({ activities: [], hasMore: false }),
}));
jest.mock('./util/nftStream', () => ({
  NftStream: jest.fn().mockImplementation(() => ({ onUpdate: jest.fn(), destroy: jest.fn() })),
}));
jest.mock('./util/socket', () => ({
  getHeliusSocket: () => ({
    watchWallets: (_wallets: unknown, callbacks: Partial<FakeWatcher>) => {
      const watcher: FakeWatcher = {
        ...callbacks, isConnected: mockIsConnected, destroy: () => mockWatchers.delete(watcher),
      };
      mockWatchers.add(watcher);
      return watcher;
    },
  }),
}));
jest.mock('./wallet', () => ({
  fetchAccountAssets: jest.fn(),
  getHasTokenAccounts: jest.fn(),
  getIsWalletActive: jest.fn(),
}));

const ACCOUNT_COUNT = 20;
const REQUEST_DURATION = 50;
const SOL = 'solana:native';
const stopFns: NoneToVoidFunction[] = [];

function buildAccount(address = 'SharedAddress') {
  return { type: 'view', byChain: { solana: { address, index: 0 } } } as ApiAccountWithChain<'solana'>;
}

function startInactive(accountId: string, onUpdate: OnApiUpdate = jest.fn(), address?: string) {
  const stop = setupInactivePolling(accountId, buildAccount(address), onUpdate);
  stopFns.push(stop);
  return stop;
}

function startActive(accountId: string, onUpdate: OnApiUpdate = jest.fn(), onStatus = jest.fn()) {
  const stop = setupActivePolling(accountId, buildAccount(), onUpdate, onStatus, { [SOL]: 1 });
  stopFns.push(stop);
  return stop;
}

function connect() {
  mockIsConnected = true;
  for (const watcher of [...mockWatchers]) {
    watcher.isConnected = true;
    watcher.onConnect?.();
  }
}

function disconnect() {
  mockIsConnected = false;
  for (const watcher of [...mockWatchers]) {
    watcher.isConnected = false;
    watcher.onDisconnect?.();
  }
}

function getBalances(onUpdate: jest.Mock, accountId: string) {
  return onUpdate.mock.calls
    .map(([update]) => update)
    .filter((update) => update.type === 'updateBalances' && update.accountId === accountId)
    .map((update) => update.balances[SOL]);
}

describe('Solana balance polling of accounts sharing an address', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    tokensPreload.resolve();
    jest.mocked(getIsWalletActive).mockResolvedValue(true);
    jest.mocked(fetchAccountAssets).mockImplementation(async () => {
      await pause(REQUEST_DURATION);
      return { [SOL]: 5n };
    });
  });

  afterEach(async () => {
    stopFns.splice(0).forEach((stop) => stop());
    expect(mockWatchers.size).toBe(0);
    // The module-level concurrency limiter outlives a test, so its queue must be empty before the timers are reset
    await jest.advanceTimersByTimeAsync(MINUTE);
    mockIsConnected = false;
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  it('requests the address once per socket reconnect', async () => {
    for (let i = 0; i < ACCOUNT_COUNT; i++) startInactive(`${i}-mainnet`);
    connect();
    await jest.advanceTimersByTimeAsync(30 * SEC);
    jest.mocked(fetchAccountAssets).mockClear();

    disconnect();
    connect();
    await jest.advanceTimersByTimeAsync(30 * SEC);

    expect(fetchAccountAssets).toHaveBeenCalledTimes(1);
  });

  it('requests the address once per forced period while the socket is connected', async () => {
    for (let i = 0; i < ACCOUNT_COUNT; i++) startInactive(`${i}-mainnet`);
    connect();
    await jest.advanceTimersByTimeAsync(30 * SEC);
    jest.mocked(fetchAccountAssets).mockClear();

    await jest.advanceTimersByTimeAsync(12 * MINUTE);

    expect(fetchAccountAssets).toHaveBeenCalledTimes(1);
  });

  it('keeps the minimum pause of one inactive wallet under a flapping socket', async () => {
    for (let i = 0; i < ACCOUNT_COUNT; i++) startInactive(`${i}-mainnet`);
    const startedAt: number[] = [];
    jest.mocked(fetchAccountAssets).mockImplementation(async () => {
      startedAt.push(Date.now());
      await pause(REQUEST_DURATION);
      return { [SOL]: BigInt(startedAt.length) };
    });

    for (let i = 0; i < 60; i++) {
      connect();
      for (const { onBalanceUpdate } of mockWatchers) {
        onBalanceUpdate!({ address: 'SharedAddress', balance: BigInt(i), finality: 'confirmed' });
      }
      await jest.advanceTimersByTimeAsync(250);
      disconnect();
      await jest.advanceTimersByTimeAsync(250);
    }

    const pauses = startedAt.slice(1).map((time, i) => time - startedAt[i]);
    expect(pauses.length).toBeGreaterThan(3);
    expect(Math.min(...pauses)).toBeGreaterThanOrEqual(5 * SEC);
  });

  it('delivers the balances to every account, including one added later', async () => {
    const onUpdate = jest.fn();
    startInactive('0-mainnet', onUpdate);
    startInactive('1-mainnet', onUpdate);
    connect();
    await jest.advanceTimersByTimeAsync(SEC);
    startInactive('2-mainnet', onUpdate);

    expect(getBalances(onUpdate, '0-mainnet')).toEqual([5n]);
    expect(getBalances(onUpdate, '1-mainnet')).toEqual([5n]);
    expect(getBalances(onUpdate, '2-mainnet')).toEqual([5n]);
  });

  it('polls through the active account while it shares the address', async () => {
    const onUpdate = jest.fn();
    const onStatus = jest.fn();
    for (let i = 0; i < ACCOUNT_COUNT; i++) startInactive(`${i}-mainnet`, onUpdate);
    const stopActive = startActive('active-mainnet', onUpdate, onStatus);
    connect();
    await jest.advanceTimersByTimeAsync(10 * SEC);

    // The initial request and the catch-up after the first connect of the restarted stream
    expect(fetchAccountAssets).toHaveBeenCalledTimes(2);
    expect(getBalances(onUpdate, 'active-mainnet')).toEqual([5n]);
    expect(getBalances(onUpdate, '7-mainnet')).toEqual([5n]);
    expect(onStatus.mock.calls.filter(([kind]) => kind === 'balance').map(([, isUpdating]) => isUpdating))
      .toEqual([true, false, true, false]);

    stopActive();
    jest.mocked(fetchAccountAssets).mockClear();
    disconnect();
    connect();
    await jest.advanceTimersByTimeAsync(10 * SEC);
    expect(fetchAccountAssets).toHaveBeenCalledTimes(1);
    expect(mockWatchers.size).toBe(1);
  });

  it('keeps the minimum pause while the user switches between the accounts', async () => {
    const startedAt: number[] = [];
    jest.mocked(fetchAccountAssets).mockImplementation(async () => {
      startedAt.push(Date.now());
      await pause(REQUEST_DURATION);
      return { [SOL]: 5n };
    });
    startInactive('0-mainnet');
    startInactive('1-mainnet');

    for (let i = 0; i < 30; i++) {
      const stop = startActive(`${i % 2}-mainnet`);
      await jest.advanceTimersByTimeAsync(200);
      stop();
    }
    const onUpdate = jest.fn();
    startActive('0-mainnet', onUpdate);
    await jest.advanceTimersByTimeAsync(2 * SEC);

    const pauses = startedAt.slice(1).map((time, i) => time - startedAt[i]);
    expect(pauses.length).toBeGreaterThan(3);
    expect(Math.min(...pauses)).toBeGreaterThanOrEqual(SEC);
    expect(getBalances(onUpdate, '0-mainnet')).toEqual([5n]);
  });

  it('keeps polling an address known to be active after the active account leaves it', async () => {
    jest.mocked(getIsWalletActive).mockResolvedValue(false);
    startInactive('0-mainnet');
    connect();
    await jest.advanceTimersByTimeAsync(SEC);
    for (const { onBalanceUpdate } of mockWatchers) {
      onBalanceUpdate!({ address: 'SharedAddress', balance: 5n, finality: 'confirmed' });
    }
    await jest.advanceTimersByTimeAsync(10 * SEC);
    startActive('active-mainnet')();
    jest.mocked(fetchAccountAssets).mockClear();

    disconnect();
    await jest.advanceTimersByTimeAsync(2 * MINUTE);

    expect(fetchAccountAssets).toHaveBeenCalled();
  });

  it('catches up a balance change missed while the active account takes the stream over', async () => {
    const onUpdate = jest.fn();
    startInactive('0-mainnet', onUpdate);
    connect();
    await jest.advanceTimersByTimeAsync(10 * SEC);

    mockIsConnected = false;
    startActive('active-mainnet');
    await jest.advanceTimersByTimeAsync(500);
    jest.mocked(fetchAccountAssets).mockResolvedValue({ [SOL]: 7n });
    await jest.advanceTimersByTimeAsync(500);
    connect();
    await jest.advanceTimersByTimeAsync(2 * SEC);

    expect(getBalances(onUpdate, '0-mainnet').at(-1)).toBe(7n);
  });

  it('does not extend the pause when the system clock goes back', async () => {
    startInactive('0-mainnet');
    connect();
    await jest.advanceTimersByTimeAsync(10 * SEC);
    jest.mocked(fetchAccountAssets).mockClear();
    jest.setSystemTime(Date.now() - 60 * MINUTE);

    disconnect();
    connect();
    await jest.advanceTimersByTimeAsync(5 * SEC);

    expect(fetchAccountAssets).toHaveBeenCalledTimes(1);
  });

  it('keeps polling for the accounts left after one is removed', async () => {
    const onUpdate = jest.fn();
    const stopFirst = startInactive('0-mainnet', onUpdate);
    startInactive('1-mainnet', onUpdate);
    stopFirst();
    connect();
    await jest.advanceTimersByTimeAsync(SEC);

    expect(getBalances(onUpdate, '0-mainnet')).toEqual([]);
    expect(getBalances(onUpdate, '1-mainnet')).toEqual([5n]);
  });

  it('polls different addresses separately', async () => {
    startInactive('0-mainnet', undefined, 'AddressA');
    startInactive('1-mainnet', undefined, 'AddressB');
    connect();
    await jest.advanceTimersByTimeAsync(SEC);

    expect(jest.mocked(fetchAccountAssets).mock.calls.map(([, address]) => address)).toEqual(['AddressA', 'AddressB']);
  });
});
