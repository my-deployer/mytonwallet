import type { WalletWatcher } from '../../../common/websocket/abstractWsClient';
import type { ClientSocketMessage } from '../types';

import { SOLANA_PROGRAM_IDS } from '../constants';
import { getHeliusSocket } from './socket';

const originalWebSocket = global.WebSocket;
const sockets: FakeSocket[] = [];
const watchers: WalletWatcher[] = [];
const client = getHeliusSocket('mainnet');
const A = { chain: 'solana', address: 'WalletA' } as const;
const B = { chain: 'solana', address: 'WalletB' } as const;

class FakeSocket {
  onopen?: NoneToVoidFunction;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  sent: ClientSocketMessage[] = [];
  close = jest.fn();

  constructor() {
    sockets.push(this);
  }

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  receive(message: object) {
    this.onmessage!({ data: JSON.stringify({ jsonrpc: '2.0', ...message }) });
  }

  notify(method: string, subscription: number, value: object) {
    this.receive({ method, params: { subscription, result: { context: { slot: 12 }, value } } });
  }
}

function watch(...args: Parameters<typeof client.watchWallets>) {
  const watcher = client.watchWallets(...args);
  watchers.push(watcher);
  return watcher;
}

async function settle() {
  await jest.advanceTimersByTimeAsync(1100);
}

async function open() {
  await settle();
  const socket = sockets.at(-1)!;
  socket.onopen!();
  return socket;
}

beforeEach(() => {
  jest.useFakeTimers();
  global.WebSocket = FakeSocket as unknown as typeof WebSocket;
});

afterEach(async () => {
  watchers.splice(0).forEach((watcher) => watcher.destroy());
  await jest.advanceTimersByTimeAsync(2500);
  sockets.length = 0;
  global.WebSocket = originalWebSocket;
  jest.useRealTimers();
});

it('moves only the NFT subscription across four account switches', async () => {
  watch([A], { onBalanceUpdate: jest.fn() });
  watch([B], { onBalanceUpdate: jest.fn() });
  let nft = watch([A], { onNftUpdated: jest.fn() });
  const socket = await open();
  let cursor = 0;
  function acknowledge() {
    for (const request of socket.sent.slice(cursor)) {
      socket.receive({ id: request.id, result: request.method.endsWith('Subscribe') ? cursor : true });
      cursor++;
    }
  }
  acknowledge();

  for (const wallet of [B, A, B, A]) {
    nft.destroy();
    nft = watch([wallet], { onNftUpdated: jest.fn() });
    await settle();
    acknowledge();
  }

  const methods = socket.sent.map(({ method }) => method);
  expect([methods.filter((m) => m.endsWith('Subscribe')).length, methods.filter((m) => m === 'logsUnsubscribe').length])
    .toEqual([11, 4]);
  expect(socket.sent.filter((m) => m.method === 'logsSubscribe').map((m) => m.params[0].mentions[0]))
    .toEqual(['WalletA', 'WalletB', 'WalletA', 'WalletB', 'WalletA']);
  expect(socket.sent).toHaveLength(15);
});

it('shares pending and active balances, delivers each update once and keeps NFT readiness separate', async () => {
  const onBalanceUpdate = jest.fn();
  const onConnect = jest.fn();
  const first = watch([A, A], { onBalanceUpdate, onConnect });
  const socket = await open();
  const secondBalance = jest.fn();
  const secondConnect = jest.fn();
  const second = watch([A], { onBalanceUpdate: secondBalance, onConnect: secondConnect });
  const onNftUpdated = jest.fn();
  const nft = watch([A], { onNftUpdated });
  await settle();
  expect(socket.sent).toHaveLength(4);
  expect(socket.sent.filter((m) => m.method === 'programSubscribe').map((m) => m.params[0]))
    .toEqual(SOLANA_PROGRAM_IDS.token);

  const native = socket.sent.find((m) => m.method === 'accountSubscribe')!;
  const logs = socket.sent.find((m) => m.method === 'logsSubscribe')!;
  socket.receive({ id: native.id, result: 0 });
  expect([first.isConnected, second.isConnected, nft.isConnected]).toEqual([true, true, false]);
  const thirdConnect = jest.fn();
  watch([A], { onBalanceUpdate: jest.fn(), onConnect: thirdConnect });
  await settle();
  expect(thirdConnect).toHaveBeenCalledTimes(1);
  expect(socket.sent).toHaveLength(4);

  socket.notify('accountNotification', 0, { lamports: 43 });
  socket.sent.filter((m) => m.method === 'programSubscribe').forEach(({ id }, index) => {
    socket.receive({ id, result: index + 1 });
    socket.notify('programNotification', index + 1, {
      account: { data: { parsed: { info: { mint: 'Mint', tokenAmount: { amount: '7' } } } } },
    });
  });
  socket.receive({ id: logs.id, result: 3 });
  socket.notify('logsNotification', 3, { logs: [SOLANA_PROGRAM_IDS.nft[0]], signature: 'signature' });

  for (const cb of [onBalanceUpdate, secondBalance]) {
    expect(cb.mock.calls.map(([update]) => [update.tokenAddress, update.balance]))
      .toEqual([[undefined, 43n], ['Mint', 7n], ['Mint', 7n]]);
  }
  expect(onNftUpdated).toHaveBeenCalledWith({ signature: 'signature' });
  for (const cb of [onConnect, secondConnect, thirdConnect]) expect(cb).toHaveBeenCalledTimes(1);
});

it('unsubscribes a late ACK including zero and ignores the unsubscribe response after re-adding', async () => {
  watch([A], { onBalanceUpdate: jest.fn() });
  const old = watch([A], { onNftUpdated: jest.fn() });
  const socket = await open();
  const logs = socket.sent.find((m) => m.method === 'logsSubscribe')!;
  old.destroy();
  await settle();
  socket.receive({ id: logs.id, result: 0 });
  const unsubscribe = socket.sent.at(-1)!;
  expect(unsubscribe).toMatchObject({ method: 'logsUnsubscribe', params: [0] });

  const next = watch([A], { onNftUpdated: jest.fn() });
  await settle();
  const added = socket.sent.at(-1)!;
  expect(added.method).toBe('logsSubscribe');
  socket.receive({ id: unsubscribe.id, result: true });
  expect(next.isConnected).toBe(false);
  socket.receive({ id: added.id, result: 1 });
  expect(next.isConnected).toBe(true);
});

it('reuses a pending request when demand returns and drops all three balance types while keeping NFTs', async () => {
  const first = watch([A], { onBalanceUpdate: jest.fn() });
  watch([A], { onNftUpdated: jest.fn() });
  const socket = await open();
  first.destroy();
  await settle();
  const second = watch([A], { onBalanceUpdate: jest.fn() });
  await settle();
  expect(socket.sent).toHaveLength(4);
  socket.sent.forEach(({ id }, index) => socket.receive({ id, result: index }));
  expect(second.isConnected).toBe(true);
  second.destroy();
  await settle();
  expect(socket.sent.slice(4).map(({ method }) => method).sort())
    .toEqual(['accountUnsubscribe', 'programUnsubscribe', 'programUnsubscribe']);
});

it('retries only the rejected subscription, then rebuilds once after an unexpected disconnect', async () => {
  const onDisconnect = jest.fn();
  const onConnect = jest.fn();
  watch([A], { onBalanceUpdate: jest.fn(), onConnect, onDisconnect });
  const socket = await open();
  const native = socket.sent.find((m) => m.method === 'accountSubscribe')!;
  socket.receive({ id: native.id, error: { code: -32000, message: 'Unavailable' } });
  socket.sent.filter((m) => m.method === 'programSubscribe')
    .forEach(({ id }, index) => socket.receive({ id, result: index }));
  await jest.advanceTimersByTimeAsync(60_000);
  expect(socket.sent.slice(3).map(({ method }) => method).sort()).toEqual(['accountSubscribe', 'accountUnsubscribe']);
  socket.onclose!({ code: 1006 });
  expect(onDisconnect).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(2500);
  const next = await open();
  await jest.advanceTimersByTimeAsync(2000);
  expect(sockets).toHaveLength(2);
  next.sent.forEach(({ id }, index) => next.receive({ id, result: index }));
  await jest.advanceTimersByTimeAsync(6000);
  expect(next.sent).toHaveLength(3);
  expect(onConnect).toHaveBeenCalledTimes(2);
  expect(sockets).toHaveLength(2);
});

it('recovers when an ACK is lost even if the server still answers pings', async () => {
  watch([A], { onNftUpdated: jest.fn() });
  const socket = await open();
  await jest.advanceTimersByTimeAsync(60_000);
  socket.receive({ id: 'pingId', result: false });
  await jest.advanceTimersByTimeAsync(60_000);
  expect(sockets).toHaveLength(2);
  const next = await open();
  expect(next.sent.map(({ method }) => method)).toEqual(['logsSubscribe']);
});

it('keeps a quiet connection that answers and replaces one that does not', async () => {
  watch([A], { onNftUpdated: jest.fn() });
  const socket = await open();
  let answeredCount = 0;
  // Helius answers every request but `ping`
  function answer() {
    for (const { id, method } of socket.sent.slice(answeredCount) as { id: string; method: string }[]) {
      answeredCount++;
      if (method === 'ping') continue;
      socket.receive({ id, result: method.endsWith('Unsubscribe') ? false : answeredCount });
    }
  }
  answer();
  for (let minute = 0; minute < 3; minute++) {
    await jest.advanceTimersByTimeAsync(60_000);
    answer();
  }
  await jest.advanceTimersByTimeAsync(10_000);
  expect(sockets).toHaveLength(1);

  await jest.advanceTimersByTimeAsync(60_000);
  expect(sockets).toHaveLength(2);
});
