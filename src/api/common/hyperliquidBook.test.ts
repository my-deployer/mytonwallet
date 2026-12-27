import { deflateRawSync } from 'zlib';

import type MockSocket from '../../util/__mocks__/reconnectingWebsocket';

jest.mock('../../util/reconnectingWebsocket');

type BookModule = typeof import('./hyperliquidBook');

const BOOK = {
  bids: [{ px: '99', sz: '1', n: 1 }, { px: '98', sz: '3', n: 2 }],
  asks: [{ px: '100', sz: '1', n: 1 }, { px: '101', sz: '2', n: 3 }],
};

let book: BookModule;
let instances: MockSocket[];

function receiveBook(socket: MockSocket, coin = 'BTC') {
  socket.receive({ channel: 'l2Book', data: { coin, time: Date.now(), levels: [BOOK.bids, BOOK.asks] } });
}

function readSocket() {
  expect(instances).toHaveLength(1);
  return instances[0];
}

function subscription(method: 'subscribe' | 'unsubscribe', coin = 'BTC') {
  return { method, subscription: { type: 'l2Book', coin, fast: true } };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.resetModules();
  book = jest.requireActual('./hyperliquidBook');
  ({ instances } = jest.requireMock('../../util/reconnectingWebsocket').default as { instances: MockSocket[] });
});

afterEach(() => {
  jest.useRealTimers();
});

it('reads nothing until the fast book of the coin arrives on the one socket it opens', () => {
  expect(book.readHyperliquidBookPrice('BTC')).toBeUndefined();
  const socket = readSocket();
  expect(socket.url).toBe('wss://api.hyperliquid.xyz/ws');

  jest.advanceTimersByTime(4_000);
  expect(book.readHyperliquidBookPrice('BTC')).toBeUndefined();
  socket.connect();
  expect(socket.send).toHaveBeenCalledWith(subscription('subscribe'));

  expect(book.readHyperliquidBookPrice('ETH')).toBeUndefined();
  expect(instances).toHaveLength(1);
  expect(socket.send).toHaveBeenCalledWith(subscription('subscribe', 'ETH'));

  receiveBook(socket);
  expect(book.readHyperliquidBookPrice('BTC')).toBe('99.5');
  expect(book.readHyperliquidBookPrice('ETH')).toBeUndefined();
});

function snapshot(socket: MockSocket, bid: string, ask: string, precision?: { s: number; m: number }) {
  socket.receive({ channel: 'subscriptionResponse', data: {
    method: 'subscribe', subscription: { type: 'l2', c: 'BTC', ...precision },
  } });
  socket.receive({ channel: 'l2', data: { s: {
    coin: 'BTC', time: Date.now(), levels: [[{ px: bid, sz: '3' }], [{ px: ask, sz: '4' }]],
  } } });
}

it('keeps grouped diffs out of execution prices and switches only after the new snapshot', async () => {
  book.readHyperliquidBookPrice('BTC');
  const socket = readSocket();
  socket.connect();
  function update(bid: string, ask: string) {
    jest.advanceTimersByTime(10);
    socket.receive({ channel: 'l2Book', data: {
      coin: 'BTC', time: Date.now(), levels: [[{ px: bid, sz: '1' }], [{ px: ask, sz: '1' }]],
    } });
  }
  update('97539', '97541');
  await book.readHyperliquidDepth('BTC', 5, '2');
  expect(socket.send).toHaveBeenCalledWith({
    method: 'subscribe', subscription: { type: 'l2', c: 'BTC', s: 5, m: 2 },
  });
  snapshot(socket, '97538', '97542', { s: 5, m: 2 });
  expect(await book.readHyperliquidDepth('BTC', 5, '2')).toMatchObject({
    steps: ['1', '2', '5', '10', '100', '1000'], step: '2', bestBid: '97539', bestAsk: '97541',
    bids: [{ px: '97538' }], asks: [{ px: '97542' }],
  });
  expect(book.readHyperliquidBookPrice('BTC', { isBuying: true, size: '1' })).toBe('97541');
  const preview = book.readHyperliquidExecutionBook('BTC');
  const { id, request } = socket.send.mock.calls.at(-1)![0];
  expect(request.payload).toEqual({ type: 'l2Book', coin: 'BTC' });
  socket.receive({ channel: 'post', data: { id, response: {
    type: 'info', payload: { type: 'l2Book', data: {
      coin: 'BTC', time: Date.now() - 30000, levels: [BOOK.bids, BOOK.asks],
    } },
  } } });
  expect(await preview).toBeUndefined();

  const pending = book.readHyperliquidExecutionBook('BTC');
  const pendingId = socket.send.mock.calls.at(-1)![0].id;
  const time = Date.now();
  jest.advanceTimersByTime(500);
  socket.receive({ channel: 'l2', data: { u: {
    c: 'BTC', t: Date.now(), r: [[], [0]], l: [[], [{ p: '97544', s: '4' }]],
  } } });
  socket.receive({ channel: 'post', data: { id: pendingId, response: {
    type: 'info', payload: { type: 'l2Book', data: {
      coin: 'BTC', time, levels: [[{ px: '97539', sz: '3' }], [{ px: '97541', sz: '4' }]],
    } },
  } } });
  expect(await pending).toBeUndefined();

  update('99999', '100001');
  expect(await book.readHyperliquidDepth('BTC', 5, '2')).toBeUndefined();
  snapshot(socket, '97538', '97542', { s: 5, m: 2 });
  expect(await book.readHyperliquidDepth('BTC', 5, '2')).toBeUndefined();
  snapshot(socket, '99999', '100001');
  socket.receive({ channel: 'subscriptionResponse', data: {
    method: 'unsubscribe', subscription: { type: 'l2', c: 'BTC', s: 5, m: 2 },
  } });
  socket.receive({ channel: 'subscriptionResponse', data: {
    method: 'subscribe', subscription: { type: 'l2', c: 'BTC', s: 5, m: 2 },
  } });
  expect(await book.readHyperliquidDepth('BTC', 5, '2')).toMatchObject({
    steps: ['1', '10', '20', '50', '100', '1000', '10000'], step: '1',
  });
  update('3174.1', '3174.3');
  snapshot(socket, '3174.1', '3174.3');
  expect((await book.readHyperliquidDepth('BTC', 5))?.steps).toEqual(['0.1', '0.2', '0.5', '1', '10', '100']);
  update('57.3', '57.5');
  snapshot(socket, '57.3', '57.5');
  expect((await book.readHyperliquidDepth('BTC', 5))?.steps).toEqual(['0.1', '1']);
});

it('applies compressed and plain diffs by old index and price, then recovers after a disconnect', async () => {
  await book.readHyperliquidDepth('BTC', 5);
  const socket = readSocket();
  socket.connect();
  snapshot(socket, '99', '101');
  // The first diff already appears in the snapshot. Reapplying its removal would drop the bid.
  socket.receive({ channel: 'l2', data: { u: {
    c: 'BTC', t: Date.now(), r: [[0], []], l: [[], [{ p: '101', s: '4' }]],
  } } });
  jest.advanceTimersByTime(500);
  const change = { c: 'BTC', t: Date.now(), r: [[], []], l: [[{ p: '98', s: '2' }, { p: '97', s: '4' }], []] };
  const data = { c: deflateRawSync(Buffer.from(JSON.stringify(change))).toString('base64') };
  socket.receive({ channel: 'l2', data });
  socket.receive({ channel: 'l2', data: { u: {
    c: 'BTC', t: change.t, r: [[0, 2], []], l: [[{ p: '98.0', s: '5' }, { p: '100', s: '2' }], []],
  } } });
  const execution = await book.readHyperliquidExecutionBook('BTC');
  expect(execution?.bids).toEqual([{ px: '100', sz: '2' }, { px: '98', sz: '5' }]);
  expect(socket.send).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'post' }));
  socket.receive({ channel: 'l2', data: { u: { t: Date.now(), r: [[], []], l: [[], []] } } });
  expect(await book.readHyperliquidExecutionBook('BTC')).toBeUndefined();
  snapshot(socket, '100', '101');
  jest.advanceTimersByTime(500);
  receiveBook(socket);
  expect(await book.readHyperliquidExecutionBook('BTC')).toBeUndefined();
  socket.disconnect();
  socket.connect();
  socket.receive({ channel: 'l2', data });
  expect(await book.readHyperliquidDepth('BTC', 5)).toBeUndefined();
  snapshot(socket, '101', '102');
  expect((await book.readHyperliquidDepth('BTC', 5))?.bestAsk).toBe('102');
  jest.advanceTimersByTime(3100);
  socket.receive({ channel: 'pong' });
  receiveBook(socket);
  expect(await book.readHyperliquidDepth('BTC', 5)).toBeUndefined();
  expect(socket.send).toHaveBeenLastCalledWith({ method: 'subscribe', subscription: { type: 'l2', c: 'BTC' } });
  snapshot(socket, '102', '103');
  expect((await book.readHyperliquidDepth('BTC', 5))?.bestAsk).toBe('103');
  jest.advanceTimersByTime(500);
  socket.receive({ channel: 'l2', data: { u: { ...change, t: Date.now(), r: [[3], []] } } });
  expect(await book.readHyperliquidExecutionBook('BTC')).toBeUndefined();
});

it('rejects expired, out-of-order, duplicate and crossed prices before quoting', () => {
  book.readHyperliquidBookPrice('BTC');
  const socket = readSocket();
  socket.connect();
  const send = (time: number, bids: string[]) => socket.receive({ channel: 'l2Book', data: {
    coin: 'BTC', time, levels: [bids.map((px) => ({ px, sz: '1' })), BOOK.asks],
  } });
  send(Date.now() - 30000, ['92']);
  expect(book.readHyperliquidBookPrice('BTC')).toBeUndefined();
  receiveBook(socket);
  send(Date.now() - 500, ['91']);
  jest.advanceTimersByTime(100);
  send(Date.now(), ['101']);
  send(Date.now(), ['96', '97']);
  send(Date.now(), ['98', '98.0']);
  expect(book.readHyperliquidBookPrice('BTC')).toBe('99.5');
});

it('prices an order at the average of the asks it buys or the bids it sells', () => {
  book.readHyperliquidBookPrice('BTC');
  const socket = readSocket();
  socket.connect();
  receiveBook(socket);

  // 1 at 100 and 1 at 101
  expect(book.readHyperliquidBookPrice('BTC', { isBuying: true, size: '2' })).toBe('100.5');
  // 1 at 99 and 2 at 98
  expect(book.readHyperliquidBookPrice('BTC', { isBuying: false, size: '3' })).toBe('98.333333');
  expect(book.readHyperliquidBookPrice('BTC', { isBuying: true, size: '0.5' })).toBe('100');
  const sell = { isBuying: false, notional: '150', szDecimals: 0 };
  expect(book.readHyperliquidBookPrice('BTC', sell)).toBe('99');
  // The minimum needs a second lot on the next level. An actual $150 order can only spend one lot.
  const minimum = { ...sell, minimumNotional: '150' };
  expect(book.readHyperliquidBookPrice('BTC', minimum)).toBe('98.5');
  expect(book.readHyperliquidBookPrice('BTC', { ...minimum, isBuying: true })).toBe('100.5');
});

it('can price the opening minimum even if the average would size one extra lot', async () => {
  book.readHyperliquidBookPrice('BTC');
  const socket = readSocket();
  socket.connect();
  socket.receive({ channel: 'l2Book', data: {
    coin: 'BTC', time: Date.now(), levels: [
      [{ px: '0.999', sz: '100' }], [{ px: '1', sz: '19' }, { px: '1.001', sz: '100' }],
    ],
  } });

  const order = { isBuying: true, notional: '20', szDecimals: 0 };
  expect(book.readHyperliquidBookPrice('BTC', { ...order, minimumNotional: '10' })).toBe('1');
  expect(book.readHyperliquidBookPrice('BTC', order)).toBeUndefined();
  await expect(book.waitForHyperliquidBookPrice('BTC', order, 1_500))
    .resolves.toEqual({ error: 'PerpsOrderSizeRounding' });
  expect(book.readHyperliquidBookPrice('BTC', { ...order, notional: '40' })).toBe('1.0005128');
});

it('reads no price for an order deeper than the book or from a book older than two seconds', () => {
  book.readHyperliquidBookPrice('BTC');
  const socket = readSocket();
  socket.connect();
  receiveBook(socket);

  expect(book.readHyperliquidBookPrice('BTC', { isBuying: true, size: '3.5' })).toBeUndefined();
  expect(book.readHyperliquidBookPrice('BTC', { isBuying: false, size: '4.1' })).toBeUndefined();

  jest.advanceTimersByTime(2_100);
  expect(book.readHyperliquidBookPrice('BTC')).toBeUndefined();

  receiveBook(socket);
  expect(book.readHyperliquidBookPrice('BTC')).toBe('99.5');
});

it('subscribes the watched coins again after a reconnect', () => {
  book.readHyperliquidBookPrice('BTC');
  book.readHyperliquidBookPrice('xyz:TSLA');
  const socket = readSocket();
  socket.connect();
  socket.send.mockClear();

  socket.disconnect();
  socket.connect();

  expect(socket.send.mock.calls).toEqual([
    [subscription('subscribe')],
    [subscription('subscribe', 'xyz:TSLA')],
  ]);
});

it('stops watching a coin half a minute after its last read and closes the idle socket half a minute later', () => {
  book.readHyperliquidBookPrice('BTC');
  const socket = readSocket();
  socket.connect();
  jest.advanceTimersByTime(20_000);
  book.readHyperliquidBookPrice('ETH');

  jest.advanceTimersByTime(15_000);
  expect(socket.send).toHaveBeenCalledWith(subscription('unsubscribe'));
  expect(socket.send).not.toHaveBeenCalledWith(subscription('unsubscribe', 'ETH'));
  expect(socket.close).not.toHaveBeenCalled();

  jest.advanceTimersByTime(20_000);
  expect(socket.send).toHaveBeenCalledWith(subscription('unsubscribe', 'ETH'));
  expect(socket.close).not.toHaveBeenCalled();

  jest.advanceTimersByTime(30_000);
  expect(socket.close).toHaveBeenCalled();

  book.readHyperliquidBookPrice('BTC');
  expect(instances).toHaveLength(2);
});

it('ends every watch of a destroyed SDK, so its socket can close at once', () => {
  book.readHyperliquidBookPrice('BTC');
  book.readHyperliquidBookPrice('ETH');
  const socket = readSocket();
  socket.connect();

  book.destroyHyperliquidBook();
  expect(socket.send).toHaveBeenCalledWith(subscription('unsubscribe'));
  expect(socket.send).toHaveBeenCalledWith(subscription('unsubscribe', 'ETH'));

  jest.requireActual<typeof import('./hyperliquidSocket')>('./hyperliquidSocket').closeIdleHyperliquidSocket();
  expect(socket.close).toHaveBeenCalled();
});

it('notifies the preview only when the price at its depth changes', () => {
  const onChange = jest.fn();
  book.watchHyperliquidPreviewPrice('BTC', 2, { isBuying: true, size: '2' }, '100.5', onChange);
  book.watchHyperliquidPreviewPrice('BTC', 1, { isBuying: true, size: '1' }, '100', jest.fn());
  const socket = readSocket();
  socket.connect();
  receiveBook(socket);
  expect(onChange).not.toHaveBeenCalled();

  const asks = [BOOK.asks[0], { ...BOOK.asks[1], px: '103' }];
  jest.advanceTimersByTime(1);
  socket.receive({ channel: 'l2Book', data: { coin: 'BTC', time: Date.now(), levels: [BOOK.bids, asks] } });
  jest.advanceTimersByTime(1);
  socket.receive({ channel: 'l2Book', data: { coin: 'BTC', time: Date.now(), levels: [[], asks] } });
  expect(onChange.mock.calls).toEqual([['101.5']]);
});

it('waits for the first book of a coin, but no longer than asked', async () => {
  const waited = book.waitForHyperliquidBookPrice('BTC', { isBuying: true, size: '2' }, 1_500);
  const socket = readSocket();
  socket.connect();
  await jest.advanceTimersByTimeAsync(500);
  receiveBook(socket);
  await expect(waited).resolves.toEqual({ price: '100.5' });

  const onPrice = jest.fn();
  const sell = { isBuying: false, size: '1' };
  const timedOut = book.waitForHyperliquidBookPrice('ETH', sell, 1_500, onPrice);
  await jest.advanceTimersByTimeAsync(1_500);
  await expect(timedOut).resolves.toEqual({ error: 'PerpsBookUnavailable' });

  socket.receive({ channel: 'l2Book', data: { coin: 'ETH', time: Date.now(), levels: [[], BOOK.asks] } });
  await expect(book.waitForHyperliquidBookPrice('ETH', sell, 1_500))
    .resolves.toEqual({ error: 'Insufficient liquidity' });
  jest.advanceTimersByTime(1);
  receiveBook(socket, 'ETH');
  jest.advanceTimersByTime(1);
  socket.receive({ channel: 'l2Book', data: {
    coin: 'ETH', time: Date.now(), levels: [BOOK.bids.slice(1), BOOK.asks],
  } });
  expect(onPrice.mock.calls).toEqual([['99']]);
});
