import type { ApiAccountWithChain, ApiChain, UTXOChain } from '../../types';

import { CircuitOpenError } from '../../../util/circuitBreaker';
import Deferred from '../../../util/Deferred';
import { fetchJson } from '../../../util/fetch';
import ReconnectingWebSocket from '../../../util/reconnectingWebsocket';
import { getBackendSocket } from '../../common/backendSocket';
import { setIsBackendTransportEnabled } from '../../transport/config';
import { setupActivePolling, setupInactivePolling } from './polling';

jest.mock('../../../util/fetch', () => ({ fetchJson: jest.fn() }));
jest.mock('../../common/backend', () => ({ addBackendHeadersToSocketUrl: jest.fn() }));
jest.mock('../../common/accounts', () => ({ fetchStoredWallet: () => Promise.resolve({ address: 'active' }) }));
jest.mock('../../common/tokens', () => ({
  sendUpdateTokens: jest.fn(),
  updateTokens: jest.fn(),
  tokensPreload: { promise: Promise.resolve() },
  getTokenByAddress: jest.fn(),
}));
jest.mock('../../../util/reconnectingWebsocket', () => {
  class FakeSocket {
    static all: FakeSocket[] = [];

    isConnected = true;

    send = jest.fn();

    close = jest.fn();

    receive!: (message: unknown) => void;

    disconnect!: () => void;

    connect!: () => void;

    constructor() {
      FakeSocket.all.push(this);
    }

    onMessage(callback: () => void) {
      this.receive = callback;
    }

    onConnect(callback: () => void) {
      this.connect = callback;
    }

    onDisconnect(callback: () => void) {
      this.disconnect = callback;
    }
  }

  return { __esModule: true, default: FakeSocket };
});

type Socket = {
  send: jest.Mock;
  close: jest.Mock;
  receive: (message: unknown) => void;
  disconnect: NoneToVoidFunction;
  connect: NoneToVoidFunction;
};

const sockets = (ReconnectingWebSocket as unknown as { all: Socket[] }).all;
const stops: NoneToVoidFunction[] = [];
const chain = 'bitcoin';

function watch(
  address: string,
  active = false,
  networkChain: UTXOChain = chain,
  accountId = active ? '0-mainnet' : '1-mainnet',
) {
  const account = {
    type: 'view',
    byChain: { [networkChain]: { address, index: 0 } },
  } as ApiAccountWithChain<UTXOChain>;
  const onUpdate = jest.fn();
  const stop = active
    ? setupActivePolling(networkChain, accountId, account, onUpdate, jest.fn(), {})
    : setupInactivePolling(networkChain, accountId, account, onUpdate);
  stops.push(stop);
  return onUpdate;
}

function acknowledge() {
  const { id, addresses } = sockets[0].send.mock.calls.at(-1)![0];
  sockets[0].receive({ type: 'subscribed', id, utxoCoverage: true });
  for (const wallet of addresses as { chain: ApiChain; address: string }[]) {
    sockets[0].receive({ type: 'utxoCoverage', id, ...wallet, ready: true });
  }
  return id as number;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.mocked(fetchJson).mockImplementation((url) => Promise.resolve(
    String(url).includes('/utxo/') ? [] : { transactions: [] },
  ));
});

afterEach(async () => {
  stops.splice(0).forEach((stop) => stop());
  await jest.advanceTimersByTimeAsync(4000);
  sockets.length = 0;
  jest.clearAllMocks();
  jest.useRealTimers();
});

it('leaves UTXO recovery to backend transport for both active and background accounts when enabled', async () => {
  setIsBackendTransportEnabled(true);
  try {
    watch('active', true);
    watch('other');
    await jest.advanceTimersByTimeAsync(360000);
    expect(sockets).toHaveLength(0);
    expect(fetchJson).not.toHaveBeenCalled();
  } finally {
    setIsBackendTransportEnabled(false);
  }
});

it('shares one backend connection for active and inactive balances without direct Blockbook sockets', async () => {
  watch('active', true);
  const onUpdate = watch('other');
  watch('active');
  await jest.advanceTimersByTimeAsync(1000);
  expect(sockets).toHaveLength(1);
  acknowledge();
  await jest.advanceTimersByTimeAsync(4000);
  expect(sockets).toHaveLength(1);
  expect(sockets[0].send.mock.calls[0][0]).toMatchObject({
    utxoCoverage: true,
    addresses: [{ chain, address: 'active' }, { chain, address: 'other' }],
  });
  expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ type: 'updateBalances' }));
});

it.each(['legacy', 'error', 'timeout', 'unsupported'])('falls back to a direct socket on %s', async (mode) => {
  watch('one');
  await jest.advanceTimersByTimeAsync(1000);
  const { id } = sockets[0].send.mock.calls[0][0];
  if (mode === 'error') sockets[0].receive({ type: 'error', id, error: 'denied' });
  if (mode === 'legacy') sockets[0].receive({ type: 'subscribed', id });
  if (mode === 'unsupported') {
    sockets[0].receive({ type: 'subscribed', id, utxoCoverage: true });
    sockets[0].receive({ type: 'utxoCoverage', id, chain, address: 'one', ready: false });
  }
  await jest.advanceTimersByTimeAsync(mode === 'timeout' ? 3000 : 1000);
  expect(sockets).toHaveLength(2);
  expect(sockets[1].send).toHaveBeenCalledWith(expect.objectContaining({
    method: 'subscribeAddresses', params: { addresses: ['one'] },
  }));
});

it('recovers each address only on a current, positive coverage signal', async () => {
  watch('one');
  await jest.advanceTimersByTimeAsync(1000);
  const firstId = acknowledge();
  sockets[0].disconnect();
  await jest.advanceTimersByTimeAsync(1200);
  const direct = sockets[1];
  direct.receive({ id: direct.send.mock.calls[0][0].id, data: { subscribed: true } });
  sockets[0].connect();
  const { id } = sockets[0].send.mock.calls.at(-1)![0];
  sockets[0].receive({ type: 'subscribed', id, utxoCoverage: true });
  sockets[0].receive({ type: 'utxoCoverage', id: firstId, chain, address: 'one', ready: true });
  sockets[0].receive({ type: 'utxoCoverage', id, chain, address: 'two', ready: true });
  await jest.advanceTimersByTimeAsync(2000);
  expect(direct.close).not.toHaveBeenCalled();
  jest.mocked(fetchJson).mockClear();
  sockets[0].receive({ type: 'utxoCoverage', id, chain, address: 'one', ready: true });
  await jest.advanceTimersByTimeAsync(1200);
  expect(direct.close).toHaveBeenCalledTimes(1);
  expect(fetchJson).toHaveBeenCalledWith(expect.stringContaining('/utxo/one'));
});

it('refreshes an inactive balance for confirmations, reorgs and gap signals without fetching history', async () => {
  const address = 'other';
  const onUpdate = watch(address);
  await jest.advanceTimersByTimeAsync(1000);
  acknowledge();
  await jest.advanceTimersByTimeAsync(300);
  const event = { type: 'utxoActivityUpdate', chain, address, txId: 'tx' };
  for (const [message, balance] of [
    [{ ...event, confirmations: 1, blockHash: 'first' }, 7n],
    [{ ...event, confirmations: 0 }, 0n],
    [{ type: 'newActivity', chain, addresses: [address], blockId: 0 }, 11n],
  ] as const) {
    onUpdate.mockClear();
    jest.mocked(fetchJson).mockResolvedValue([{ confirmations: 1, value: String(balance) }]);
    sockets[0].receive(message);
    await jest.advanceTimersByTimeAsync(150);
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
      type: 'updateBalances', balances: { 'bitcoin:native': balance },
    }));
  }
  expect(jest.mocked(fetchJson).mock.calls.every(([url]) => String(url).includes('/utxo/other'))).toBe(true);
});

it('reserves a slot for active history and falls back for excess distinct addresses', async () => {
  for (let i = 0; i < 100; i++) watch('wallet' + i);
  watch('active', true);
  await jest.advanceTimersByTimeAsync(1000);
  acknowledge();
  await jest.advanceTimersByTimeAsync(3000);
  const { addresses } = sockets[0].send.mock.calls[0][0];
  expect(addresses).toHaveLength(100);
  expect(addresses).toContainEqual({ chain, address: 'active', events: ['activity'] });
  expect(sockets).toHaveLength(2);
  expect(sockets[1].send).toHaveBeenCalledWith(expect.objectContaining({
    method: 'subscribeAddresses', params: { addresses: ['wallet99'] },
  }));
});

it('does not repeat a direct balance fetch on a legacy backend event', async () => {
  watch('one');
  await jest.advanceTimersByTimeAsync(1000);
  const { id } = sockets[0].send.mock.calls[0][0];
  sockets[0].receive({ type: 'subscribed', id });
  await jest.advanceTimersByTimeAsync(1100);
  sockets[1].receive({ id: sockets[1].send.mock.calls[0][0].id, data: { subscribed: true } });
  await jest.advanceTimersByTimeAsync(300);
  jest.mocked(fetchJson).mockClear();
  sockets[0].receive({ type: 'newActivity', chain, addresses: ['one'], blockId: 0 });
  await jest.advanceTimersByTimeAsync(500);
  expect(fetchJson).not.toHaveBeenCalled();
});

it('keeps a covered address on resubscribe and falls back only for an address losing coverage', async () => {
  watch('one');
  await jest.advanceTimersByTimeAsync(1000);
  const firstId = acknowledge();
  await jest.advanceTimersByTimeAsync(200);
  jest.mocked(fetchJson).mockClear();
  watch('two');
  await jest.advanceTimersByTimeAsync(1000);
  const id = acknowledge();
  sockets[0].receive({ type: 'utxoCoverage', id: firstId, chain, address: 'one', ready: false });
  sockets[0].receive({ type: 'utxoCoverage', id, chain, address: 'two', ready: false });
  await jest.advanceTimersByTimeAsync(2200);
  expect(sockets).toHaveLength(2);
  expect(sockets[1].send).toHaveBeenCalledWith(expect.objectContaining({
    method: 'subscribeAddresses', params: { addresses: ['two'] },
  }));
  expect(fetchJson).not.toHaveBeenCalledWith(expect.stringContaining('/utxo/one'));
});

it.each([true, false])('uses two active and one inactive startup balance reads with coverage %s', async (supported) => {
  watch('active', true);
  watch('other');
  await jest.advanceTimersByTimeAsync(1000);
  if (supported) {
    acknowledge();
  } else {
    sockets[0].receive({ type: 'subscribed', id: sockets[0].send.mock.calls[0][0].id });
    await jest.advanceTimersByTimeAsync(1000);
    sockets[1].receive({ id: sockets[1].send.mock.calls[0][0].id, data: { subscribed: true } });
  }
  await jest.advanceTimersByTimeAsync(5000);
  const urls = jest.mocked(fetchJson).mock.calls.map(([url]) => String(url));
  expect(urls.filter((url) => url.includes('/utxo/active'))).toHaveLength(2);
  expect(urls.filter((url) => url.includes('/utxo/other'))).toHaveLength(1);
  expect(urls.filter((url) => url.includes('/address/active'))).toHaveLength(3);
  expect(urls.filter((url) => url.includes('/address/other'))).toHaveLength(0);
});

it.each([true, false])('uses one shared socket across all five chains with coverage %s', async (supported) => {
  const chains = ['bitcoin', 'litecoin', 'bitcoincash', 'dogecoin', 'zcash'] as const;
  for (const key of chains) watch(key === 'bitcoincash' ? '1BpEi6DfDAUFd7GtittLSdBeYJvcoaVggu' : 'one', false, key);
  await jest.advanceTimersByTimeAsync(1000);
  const { id, addresses } = sockets[0].send.mock.calls[0][0];
  expect(addresses).toHaveLength(5);
  expect(addresses).toContainEqual({
    chain: 'bitcoincash', address: 'qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a', events: ['activity'],
  });
  if (supported) acknowledge();
  else sockets[0].receive({ type: 'subscribed', id });
  await jest.advanceTimersByTimeAsync(3000);
  expect(sockets.slice(1)).toHaveLength(supported ? 0 : 5);
});

it('discards an in-flight snapshot and its queued follow-up when coverage is lost', async () => {
  const onUpdate = watch('one');
  await jest.advanceTimersByTimeAsync(1000);
  const id = acknowledge();
  await jest.advanceTimersByTimeAsync(200);
  const pending = new Deferred<{ confirmations: number; value: string }[]>();
  jest.mocked(fetchJson).mockClear().mockReturnValueOnce(pending.promise);
  onUpdate.mockClear();
  const change = { type: 'newActivity', chain, addresses: ['one'], blockId: 0 };
  sockets[0].receive(change);
  await jest.advanceTimersByTimeAsync(200);
  sockets[0].receive(change);
  await jest.advanceTimersByTimeAsync(200);
  expect(fetchJson).toHaveBeenCalledTimes(1);
  sockets[0].receive({ type: 'utxoCoverage', id, chain, address: 'one', ready: false });
  pending.resolve([{ confirmations: 1, value: '17' }]);
  await jest.advanceTimersByTimeAsync(300);
  expect(onUpdate).not.toHaveBeenCalled();
  expect(fetchJson).toHaveBeenCalledTimes(1);
});

it('catches up after an event between subscription and coverage without a second idle history read', async () => {
  const onUpdate = watch('active', true);
  await jest.advanceTimersByTimeAsync(1000);
  const { id } = sockets[0].send.mock.calls[0][0];
  sockets[0].receive({ type: 'subscribed', id, utxoCoverage: true });
  await jest.advanceTimersByTimeAsync(300);
  jest.mocked(fetchJson).mockClear();
  const update = {
    type: 'utxoActivityUpdate', chain, address: 'active', txId: 'tx', status: 'pending', confirmations: 0,
    rawTransaction: { txid: 'tx', blockTime: 1700000000, fees: '1', vin: [], vout: [] },
  };
  sockets[0].receive(update);
  sockets[0].receive({ type: 'utxoCoverage', id, chain, address: 'active', ready: true });
  await jest.advanceTimersByTimeAsync(250);
  expect(fetchJson).toHaveBeenCalledTimes(1);
  expect(fetchJson).toHaveBeenCalledWith(expect.stringContaining('/utxo/active'));
  expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ type: 'newActivities' }));
  await jest.advanceTimersByTimeAsync(3000);
  jest.mocked(fetchJson).mockClear();
  sockets[0].receive(update);
  await jest.advanceTimersByTimeAsync(3000);
  expect(fetchJson).toHaveBeenCalledTimes(1);
  expect(fetchJson).toHaveBeenCalledWith(expect.stringContaining('/utxo/active'));
});

it('does not open a late fallback or deliver a stale ACK after the account is removed', async () => {
  const onUpdate = watch('one');
  await jest.advanceTimersByTimeAsync(1000);
  stops.pop()!();
  watch('two');
  acknowledge();
  await jest.advanceTimersByTimeAsync(1000);
  acknowledge();
  await jest.advanceTimersByTimeAsync(3000);
  expect(onUpdate).not.toHaveBeenCalled();
  expect(sockets).toHaveLength(1);
  expect(fetchJson).toHaveBeenCalledTimes(1);
  expect(fetchJson).toHaveBeenCalledWith(expect.stringContaining('/utxo/two'));
});

it('replays the latest snapshot for imports at 600 and 1200 ms without new balance reads', async () => {
  const onUpdate = watch('active', true);
  const balances = () => onUpdate.mock.calls.filter(([update]) => update.type === 'updateBalances');
  await jest.advanceTimersByTimeAsync(550);
  expect(balances()).toHaveLength(1);
  await jest.advanceTimersByTimeAsync(100);
  expect(balances()).toHaveLength(2);
  await jest.advanceTimersByTimeAsync(550);
  expect(balances()).toHaveLength(3);
  expect(jest.mocked(fetchJson).mock.calls.filter(([url]) => String(url).includes('/utxo/active'))).toHaveLength(1);
});

it('closes the gap at a late ACK and publishes a reorg back to the initial balance', async () => {
  const onUpdate = watch('active', true);
  await jest.advanceTimersByTimeAsync(1400);
  const balances = () => onUpdate.mock.calls
    .filter(([update]) => update.type === 'updateBalances').map(([update]) => update.balances['bitcoin:native']);
  expect(balances().at(-1)).toBe(0n);
  jest.mocked(fetchJson).mockImplementation((url) => Promise.resolve(
    String(url).includes('/utxo/') ? [{ value: '42', confirmations: 1 }] : { transactions: [] },
  ));
  acknowledge();
  await jest.advanceTimersByTimeAsync(300);
  expect(balances().at(-1)).toBe(42n);
  jest.mocked(fetchJson).mockResolvedValue([]);
  sockets[0].receive({ type: 'newActivity', chain, addresses: ['active'], blockId: 0 });
  await jest.advanceTimersByTimeAsync(2500);
  expect(balances().slice(-2)).toEqual([42n, 0n]);
  expect(sockets).toHaveLength(1);
});

it('does not apply UTXO coverage negotiation to the regular backend socket', async () => {
  const regular = getBackendSocket('mainnet');
  const onConnect = jest.fn();
  const onDisconnect = jest.fn();
  const onNewActivities = jest.fn();
  const wallet = { chain: 'ton' as const, address: 'regular', events: ['activity' as const] };
  const watcher = regular.watchWallets([wallet], { onConnect, onDisconnect, onNewActivities });
  stops.push(watcher.destroy);
  await jest.advanceTimersByTimeAsync(1000);
  const { id } = sockets[0].send.mock.calls[0][0];
  expect(sockets[0].send).toHaveBeenCalledWith({ type: 'subscribe', id, addresses: [wallet] });
  sockets[0].receive({ type: 'subscribed', id });
  sockets[0].receive({ type: 'error', id });
  sockets[0].receive({ type: 'utxoCoverage', id, chain, address: 'regular', ready: false });
  sockets[0].receive({ type: 'newActivity', chain: 'ton', addresses: ['regular'], blockId: 1 });
  expect(onConnect).toHaveBeenCalledTimes(1);
  expect(onDisconnect).not.toHaveBeenCalled();
  expect(onNewActivities).toHaveBeenCalledWith({ address: 'regular' });
});

it.each([true, false])('accepts only history from a superseded ACK (coverage %s)', async (supported) => {
  const onUpdate = watch('active', true);
  await jest.advanceTimersByTimeAsync(1000);
  const socket = sockets[0];
  const { id } = socket.send.mock.calls[0][0];
  watch('other');
  await jest.advanceTimersByTimeAsync(1000);
  expect(socket.send.mock.calls.at(-1)![0].id).not.toBe(id);
  socket.receive({ type: 'subscribed', id, ...(supported && { utxoCoverage: true }) });
  socket.receive({ type: 'utxoCoverage', id, chain, address: 'active', ready: true });
  socket.receive({
    type: 'utxoActivityUpdate', chain, address: 'active', txId: 'tx', status: 'pending', confirmations: 0,
    rawTransaction: { txid: 'tx', blockTime: 1700000000, fees: '1', vin: [], vout: [] },
  });
  expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ type: 'newActivities' }));
  await jest.advanceTimersByTimeAsync(1000);
  expect(sockets[1].send).toHaveBeenCalledWith(expect.objectContaining({
    method: 'subscribeAddresses', params: { addresses: expect.arrayContaining(['active']) },
  }));
});

it('retries a missing import snapshot through the regular scheduler', async () => {
  let reads = 0;
  jest.mocked(fetchJson).mockImplementation((url) => {
    if (!String(url).includes('/utxo/')) return Promise.resolve({ transactions: [] });
    if (!reads++) return Promise.reject(new CircuitOpenError('https://utxo.example'));
    return Promise.resolve([{ value: '9', confirmations: 1 }]);
  });
  const onUpdate = watch('active', true);
  await jest.advanceTimersByTimeAsync(1200);
  expect(reads).toBe(2);
  expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ balances: { 'bitcoin:native': 9n } }));
});

function readCounts() {
  const paths = jest.mocked(fetchJson).mock.calls.map(([url]) => String(url));
  return {
    balances: paths.filter((path) => path.includes('/utxo/')).length,
    history: paths.filter((path) => path.includes('/address/')).length,
  };
}

async function loseCoverage(active = true) {
  const update = watch('active', active);
  await jest.advanceTimersByTimeAsync(1000);
  const backend = sockets[0];
  const id = acknowledge();
  await jest.advanceTimersByTimeAsync(19000);
  const coverage = (ready: boolean) => backend.receive({ type: 'utxoCoverage', id, chain, address: 'active', ready });
  const gap = () => backend.receive({ type: 'newActivity', chain, addresses: ['active'], blockId: 0 });
  jest.mocked(fetchJson).mockClear();
  update.mockClear();
  coverage(false);
  gap();
  await jest.advanceTimersByTimeAsync(1100);
  const direct = sockets[1];
  const directId = direct.send.mock.calls[0][0].id;
  return { update, backend, direct, directId, coverage, gap };
}

it.each(['negative', 'stale', 'error', 'nested error'])('keeps polling after a %s direct ACK', async (kind) => {
  const { direct, directId, update } = await loseCoverage();
  const id = kind === 'stale' ? 'old' : directId;
  if (kind === 'error') direct.receive({ id, error: 'rejected' });
  else if (kind === 'nested error') direct.receive({ id, data: { error: 'rejected', subscribed: true } });
  else direct.receive({ id, data: { subscribed: kind !== 'negative' } });
  await jest.advanceTimersByTimeAsync(500);
  expect(readCounts().balances).toBe(0);
  jest.mocked(fetchJson).mockImplementation((url) => Promise.resolve(
    String(url).includes('/utxo/') ? [{ value: '7', confirmations: 1 }] : { transactions: [] },
  ));
  await jest.advanceTimersByTimeAsync(2200);
  expect(readCounts().balances).toBe(1);
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ balances: { 'bitcoin:native': 7n } }));
});

it('keeps the newer watcher polling until its own direct ACK and retires failed subscriptions', async () => {
  const { direct, directId } = await loseCoverage();
  watch('other');
  await jest.advanceTimersByTimeAsync(2600);
  const id = direct.send.mock.calls.at(-1)![0].id;
  expect(id).not.toBe(directId);
  jest.mocked(fetchJson).mockClear();
  direct.receive({ id: directId, data: { subscribed: true } });
  await jest.advanceTimersByTimeAsync(200);
  expect(fetchJson).not.toHaveBeenCalledWith(expect.stringContaining('/utxo/other'));
  direct.receive({ id, data: { subscribed: true } });
  await jest.advanceTimersByTimeAsync(300);
  expect(fetchJson).toHaveBeenCalledWith(expect.stringContaining('/utxo/other'));
  direct.receive({ id, error: 'refused' });
  jest.mocked(fetchJson).mockClear();
  await jest.advanceTimersByTimeAsync(3800);
  expect(fetchJson).toHaveBeenCalledWith(expect.stringContaining('/utxo/active'));
});

it('merges direct bursts but reads again if another change arrives in flight', async () => {
  const { direct, directId, update } = await loseCoverage(false);
  direct.receive({ id: directId, data: { subscribed: true } });
  await jest.advanceTimersByTimeAsync(800);
  jest.mocked(fetchJson).mockClear();
  const first = new Deferred<{ value: string; confirmations: number }[]>();
  jest.mocked(fetchJson).mockReturnValueOnce(first.promise).mockResolvedValue([{ value: '7', confirmations: 1 }]);
  const event = () => direct.receive({ id: directId, data: { address: 'active', tx: { txid: 'tx' } } });
  event();
  event();
  event();
  await jest.advanceTimersByTimeAsync(200);
  expect(readCounts()).toEqual({ balances: 1, history: 0 });
  event();
  await jest.advanceTimersByTimeAsync(200);
  expect(readCounts().balances).toBe(1);
  first.resolve([]);
  await jest.advanceTimersByTimeAsync(500);
  expect(readCounts()).toEqual({ balances: 2, history: 0 });
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ balances: { 'bitcoin:native': 7n } }));
});

it.each(['pending', 'confirmed', 'inactive'])('checks %s once after the edge cache expires', async (mode) => {
  const { update, direct, directId, coverage, gap } = await loseCoverage(mode !== 'inactive');
  direct.receive({ id: directId, data: { subscribed: true } });
  await jest.advanceTimersByTimeAsync(4600);
  coverage(true);
  gap();
  await jest.advanceTimersByTimeAsync(10000);
  const history = mode === 'inactive' ? 0 : 1;
  expect(readCounts()).toEqual({ balances: 2, history: history * 2 });
  jest.mocked(fetchJson).mockClear();
  const confirmations = mode === 'pending' ? 0 : 1;
  const tx = {
    txid: 'missed', confirmations, blockTime: 1700000000, fees: '1',
    vin: [{ addresses: ['sender'], value: '8' }], vout: [{ addresses: ['active'], value: '7', n: 0 }],
  };
  jest.mocked(fetchJson).mockImplementation((url) => Promise.resolve(
    String(url).includes('/utxo/') ? [{ value: '7', confirmations }] : { transactions: [tx] },
  ));
  await jest.advanceTimersByTimeAsync(1500);
  if (history) {
    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      mainActivities: [expect.objectContaining({ id: 'missed', confirmations })],
    }));
  }
  if (confirmations) {
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ balances: { 'bitcoin:native': 7n } }));
  }
  await jest.advanceTimersByTimeAsync(70000);
  expect(readCounts()).toEqual({ balances: 1, history });
});

it('never schedules a recovery read for healthy startup, or after removal', async () => {
  watch('active', true);
  await jest.advanceTimersByTimeAsync(1000);
  acknowledge();
  await jest.advanceTimersByTimeAsync(5000);
  jest.mocked(fetchJson).mockClear();
  await jest.advanceTimersByTimeAsync(30000);
  expect(fetchJson).not.toHaveBeenCalled();
  sockets[0].disconnect();
  await jest.advanceTimersByTimeAsync(2000);
  sockets[0].connect();
  acknowledge();
  await jest.advanceTimersByTimeAsync(3000);
  stops.pop()!();
  jest.mocked(fetchJson).mockClear();
  await jest.advanceTimersByTimeAsync(30000);
  expect(fetchJson).not.toHaveBeenCalled();
});

it('recovers a reorg after repeated disconnects with one fresh read per resource', async () => {
  let confirmations = 6;
  jest.mocked(fetchJson).mockImplementation((url) => Promise.resolve(
    String(url).includes('/utxo/') ? [{ value: '7', confirmations }] : {
      transactions: [{
        txid: 'reorg', confirmations, blockTime: 1700000000, fees: '1',
        vin: [{ addresses: ['sender'], value: '8' }], vout: [{ addresses: ['active'], value: '7', n: 0 }],
      }],
    },
  ));
  const { update, direct, directId, backend } = await loseCoverage();
  direct.receive({ id: directId, data: { subscribed: true } });
  await jest.advanceTimersByTimeAsync(1000);
  direct.disconnect();
  direct.connect();
  direct.receive({ id: direct.send.mock.calls.at(-1)![0].id, data: { subscribed: true } });
  await jest.advanceTimersByTimeAsync(1000);
  backend.disconnect();
  backend.connect();
  acknowledge();
  await jest.advanceTimersByTimeAsync(2000);
  jest.mocked(fetchJson).mockClear();
  update.mockClear();
  await jest.advanceTimersByTimeAsync(8000);
  expect(fetchJson).not.toHaveBeenCalled();
  confirmations = 0;
  await jest.advanceTimersByTimeAsync(1500);
  expect(readCounts()).toEqual({ balances: 1, history: 1 });
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ balances: { 'bitcoin:native': 0n } }));
  expect(update).toHaveBeenCalledWith(expect.objectContaining({
    activities: [expect.objectContaining({ id: 'reorg', confirmations: 0 })],
  }));
});

it('accepts the replacement direct ACK even if the previous subscription fails in flight', async () => {
  const { direct, directId } = await loseCoverage(false);
  direct.receive({ id: directId, data: { subscribed: true } });
  watch('other');
  await jest.advanceTimersByTimeAsync(2600);
  const id = direct.send.mock.calls.at(-1)![0].id;
  expect(id).not.toBe(directId);
  jest.mocked(fetchJson).mockClear();
  direct.receive({ id: directId, error: 'superseded' });
  direct.receive({ id, data: { subscribed: true } });
  await jest.advanceTimersByTimeAsync(300);
  expect(fetchJson).toHaveBeenCalledWith(expect.stringContaining('/utxo/other'));
});

it('discards a direct read crossing the promotion and ignores events after the handoff', async () => {
  const { direct, directId, coverage, update } = await loseCoverage(false);
  direct.receive({ id: directId, data: { subscribed: true } });
  await jest.advanceTimersByTimeAsync(500);
  jest.mocked(fetchJson).mockClear();
  const pending = new Deferred<{ value: string; confirmations: number }[]>();
  jest.mocked(fetchJson).mockReturnValueOnce(pending.promise).mockResolvedValue([{ value: '9', confirmations: 1 }]);
  const event = () => direct.receive({ id: directId, data: { address: 'active', tx: { txid: 'tx' } } });
  event();
  await jest.advanceTimersByTimeAsync(200);
  coverage(true);
  event();
  await jest.advanceTimersByTimeAsync(200);
  pending.resolve([{ value: '7', confirmations: 1 }]);
  await jest.advanceTimersByTimeAsync(500);
  expect(readCounts()).toEqual({ balances: 2, history: 0 });
  expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ balances: { 'bitcoin:native': 7n } }));
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ balances: { 'bitcoin:native': 9n } }));
});

it.each(['utxo', 'address'])('retries only a failed post-cache /%s check and stops after one retry', async (path) => {
  const { coverage } = await loseCoverage();
  coverage(true);
  await jest.advanceTimersByTimeAsync(10000);
  jest.mocked(fetchJson).mockClear().mockImplementation((url) => {
    if (String(url).includes('/' + path + '/')) return Promise.reject(new CircuitOpenError('https://utxo.example'));
    return Promise.resolve(String(url).includes('/utxo/') ? [] : { transactions: [] });
  });
  await jest.advanceTimersByTimeAsync(30000);
  expect(readCounts()).toEqual(path === 'utxo' ? { balances: 2, history: 1 } : { balances: 1, history: 2 });
});

it.each([false, true])('keeps newer pushes over stale recovery history (delayed response %s)', async (delayed) => {
  const { backend, coverage, update } = await loseCoverage();
  coverage(true);
  await jest.advanceTimersByTimeAsync(10000);
  const tx = {
    txid: 'reorg', confirmations: 0, blockTime: 1700000000, fees: '1',
    vin: [{ addresses: ['sender'], value: '8' }], vout: [{ addresses: ['active'], value: '7', n: 0 }],
  };
  const history = new Deferred<{ transactions: unknown[] }>();
  jest.mocked(fetchJson).mockClear().mockImplementation((url) => (
    String(url).includes('/utxo/') ? Promise.resolve([]) : history.promise
  ));
  if (delayed) await jest.advanceTimersByTimeAsync(1500);
  backend.receive({
    type: 'utxoActivityUpdate', chain, address: 'active', txId: tx.txid, rawTransaction: tx,
    confirmations: 0, status: 'pending', maxConfirmations: 2,
  });
  expect(update).toHaveBeenCalledWith(expect.objectContaining({
    activities: [expect.objectContaining({ id: tx.txid, confirmations: 0 })],
  }));
  update.mockClear();
  await jest.advanceTimersByTimeAsync(delayed ? 12000 : 1500);
  const missed = { ...tx, txid: 'missed' };
  history.resolve({ transactions: [{ ...tx, confirmations: 6 }, missed] });
  await jest.advanceTimersByTimeAsync(1000);
  const rows = update.mock.calls.flatMap(([event]) => event.mainActivities ?? event.activities ?? []);
  expect(rows).toContainEqual(expect.objectContaining({ id: missed.txid }));
  expect(rows).not.toContainEqual(expect.objectContaining({ id: tx.txid, confirmations: 6 }));
});

it('checks history on activation within the cache lifetime of an inactive push', async () => {
  const { backend, coverage } = await loseCoverage(false);
  coverage(true);
  await jest.advanceTimersByTimeAsync(13000);
  const tx = {
    txid: 'incoming', confirmations: 0, blockTime: 1700000000, fees: '1',
    vin: [{ addresses: ['sender'], value: '8' }], vout: [{ addresses: ['active'], value: '7', n: 0 }],
  };
  backend.receive({
    type: 'utxoActivityUpdate', chain, address: 'active', txId: tx.txid, rawTransaction: tx,
    confirmations: 0, status: 'pending', maxConfirmations: 2,
  });
  await jest.advanceTimersByTimeAsync(300);
  expect(readCounts().history).toBe(0);
  stops.pop()!();
  const update = watch('active', true, chain, '1-mainnet');
  await jest.advanceTimersByTimeAsync(1000);
  acknowledge();
  await jest.advanceTimersByTimeAsync(9000);
  jest.mocked(fetchJson).mockClear().mockImplementation((url) => Promise.resolve(
    String(url).includes('/utxo/') ? [] : { transactions: [tx] },
  ));
  await jest.advanceTimersByTimeAsync(20000);
  expect(readCounts().history).toBe(1);
  expect(update).toHaveBeenCalledWith(expect.objectContaining({
    mainActivities: [expect.objectContaining({ id: tx.txid, confirmations: 0 })],
  }));
});

it('checks once after a direct burst when the shared subscription stays down', async () => {
  const { direct, directId, update } = await loseCoverage();
  direct.receive({ id: directId, data: { subscribed: true } });
  await jest.advanceTimersByTimeAsync(15000);
  jest.mocked(fetchJson).mockClear();
  const tx = {
    txid: 'direct', confirmations: 0, blockTime: 1700000000, fees: '1',
    vin: [{ addresses: ['sender'], value: '8' }], vout: [{ addresses: ['active'], value: '7', n: 0 }],
  };
  for (let i = 0; i < 3; i++) direct.receive({ id: directId, data: { address: 'active', tx } });
  await jest.advanceTimersByTimeAsync(10000);
  expect(readCounts()).toEqual({ balances: 1, history: 1 });
  jest.mocked(fetchJson).mockImplementation((url) => Promise.resolve(
    String(url).includes('/utxo/') ? [] : { transactions: [tx] },
  ));
  await jest.advanceTimersByTimeAsync(50000);
  expect(readCounts()).toEqual({ balances: 2, history: 2 });
  expect(update).toHaveBeenCalledWith(expect.objectContaining({
    mainActivities: [expect.objectContaining({ id: tx.txid, confirmations: 0 })],
  }));
});

it('discards history still in flight when the account is removed', async () => {
  const { coverage, update } = await loseCoverage();
  coverage(true);
  await jest.advanceTimersByTimeAsync(10000);
  const history = new Deferred<{ transactions: unknown[] }>();
  jest.mocked(fetchJson).mockImplementation((url) => (
    String(url).includes('/utxo/') ? Promise.resolve([]) : history.promise
  ));
  await jest.advanceTimersByTimeAsync(1500);
  stops.pop()!();
  update.mockClear();
  history.resolve({ transactions: [] });
  await jest.advanceTimersByTimeAsync(5000);
  expect(update).not.toHaveBeenCalled();
});

it('can reconfirm a pending push even if stale REST also returned a newer confirmed transaction', async () => {
  const { backend, coverage, update, gap } = await loseCoverage();
  coverage(true);
  await jest.advanceTimersByTimeAsync(10000);
  const tx = {
    txid: 'reorg', confirmations: 0, blockTime: 1700000000, fees: '1',
    vin: [{ addresses: ['sender'], value: '8' }], vout: [{ addresses: ['active'], value: '7', n: 0 }],
  };
  const confirmed = { ...tx, confirmations: 6 };
  const newer = { ...confirmed, txid: 'newer', blockTime: tx.blockTime + 60 };
  backend.receive({
    type: 'utxoActivityUpdate', chain, address: 'active', txId: tx.txid, rawTransaction: tx,
    confirmations: 0, status: 'pending', maxConfirmations: 2,
  });
  jest.mocked(fetchJson).mockImplementation((url) => Promise.resolve(
    String(url).includes('/utxo/') ? [] : { transactions: [newer, confirmed] },
  ));
  await jest.advanceTimersByTimeAsync(13000);
  expect(update).toHaveBeenCalledWith(expect.objectContaining({
    mainActivities: [expect.objectContaining({ id: newer.txid })],
  }));
  update.mockClear();
  jest.mocked(fetchJson).mockClear();
  gap();
  await jest.advanceTimersByTimeAsync(1500);
  expect(readCounts()).toEqual({ balances: 1, history: 1 });
  expect(update).toHaveBeenCalledWith(expect.objectContaining({
    activities: expect.arrayContaining([expect.objectContaining({ id: tx.txid, confirmations: 6 })]),
  }));
});

it('checks active history at most every 30s on existing balance polls when neither provider subscribes', async () => {
  const update = watch('active', true);
  await jest.advanceTimersByTimeAsync(1000);
  sockets[0].receive({ type: 'subscribed', id: sockets[0].send.mock.calls[0][0].id });
  await jest.advanceTimersByTimeAsync(1100);
  sockets[1].receive({ id: sockets[1].send.mock.calls[0][0].id, data: { subscribed: false } });
  await jest.advanceTimersByTimeAsync(5000);
  jest.mocked(fetchJson).mockClear();
  const tx = {
    txid: 'missed', confirmations: 0, blockTime: 1700000000, fees: '1',
    vin: [{ addresses: ['sender'], value: '8' }], vout: [{ addresses: ['active'], value: '7', n: 0 }],
  };
  jest.mocked(fetchJson).mockImplementation((url) => Promise.resolve(
    String(url).includes('/utxo/') ? [] : { transactions: [tx] },
  ));
  await jest.advanceTimersByTimeAsync(20000);
  expect(readCounts().history).toBe(0);
  await jest.advanceTimersByTimeAsync(10000);
  expect(readCounts().history).toBe(1);
  expect(readCounts().balances).toBeLessThanOrEqual(10);
  expect(update).toHaveBeenCalledWith(expect.objectContaining({
    mainActivities: [expect.objectContaining({ id: tx.txid, confirmations: 0 })],
  }));
  await jest.advanceTimersByTimeAsync(35000);
  expect(readCounts().history).toBe(2);
});

it('skips a late resync during recovery but still reads on a real block and after verification', async () => {
  const { coverage, backend, gap } = await loseCoverage();
  jest.mocked(fetchJson).mockClear();
  coverage(true);
  await jest.advanceTimersByTimeAsync(300);
  expect(readCounts()).toEqual({ balances: 1, history: 1 });
  jest.mocked(fetchJson).mockClear();
  gap();
  await jest.advanceTimersByTimeAsync(1500);
  expect(fetchJson).not.toHaveBeenCalled();
  backend.receive({ type: 'newActivity', chain, addresses: ['active'], blockId: 42 });
  await jest.advanceTimersByTimeAsync(1500);
  expect(readCounts()).toEqual({ balances: 1, history: 1 });
  await jest.advanceTimersByTimeAsync(10000);
  expect(readCounts()).toEqual({ balances: 2, history: 2 });
  gap();
  await jest.advanceTimersByTimeAsync(1500);
  expect(readCounts()).toEqual({ balances: 3, history: 3 });
});

it('shares one catch-up read between subscribed and coverage after a backend reconnect', async () => {
  const { backend } = await loseCoverage();
  backend.disconnect();
  jest.mocked(fetchJson).mockClear();
  backend.connect();
  acknowledge();
  await jest.advanceTimersByTimeAsync(2500);
  expect(readCounts()).toEqual({ balances: 1, history: 1 });
});
