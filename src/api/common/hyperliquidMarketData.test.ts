/* eslint-disable no-null/no-null -- Hyperliquid sends a null mid for a market without a two-sided book */
import { deflateRawSync } from 'zlib';

import type MockSocket from '../../util/__mocks__/reconnectingWebsocket';
import type { ApiPerpsListedAsset } from '../types';

jest.mock('../../util/reconnectingWebsocket');
jest.mock('./perpsAssets', () => ({ getPerpsAssets: jest.fn() }));

type MarketDataModule = typeof import('./hyperliquidMarketData');

const BTC = buildAsset('hl:BTC', 'BTC', '', '100');
const TSLA = buildAsset('hl:xyz:TSLA', 'xyz:TSLA', 'xyz', '400');

const SUBSCRIPTIONS = [{ type: 'fastAssetCtxs' }, { type: 'assetCtxs', dex: '' }, { type: 'assetCtxs', dex: 'xyz' }];

let prices: MarketDataModule;
let instances: MockSocket[];
let onUpdate: jest.Mock;

function buildAsset(id: string, name: string, dex: string, prevDayPx: string) {
  return {
    id,
    name,
    dex,
    index: 0,
    context: { markPx: prevDayPx, midPx: prevDayPx, prevDayPx },
  } as ApiPerpsListedAsset;
}

function receivePrices(socket: MockSocket, contexts: Record<string, { markPx?: string; midPx?: string | null }>) {
  const data = deflateRawSync(Buffer.from(JSON.stringify(contexts))).toString('base64');
  socket.receive({ channel: 'fastAssetCtxs', data });
}

function readSocket() {
  expect(instances).toHaveLength(1);
  return instances[0];
}

async function watchConnected() {
  await prices.watchHyperliquidMarketData(true);
  const socket = readSocket();
  socket.connect();
  receivePrices(socket, {
    BTC: { markPx: '110', midPx: '110.5' },
    'xyz:TSLA': { markPx: '380', midPx: null },
    ETH: { markPx: '2000', midPx: '2000.5' },
    '@107': { markPx: '0.5', midPx: '0.51' },
  });
  await jest.advanceTimersByTimeAsync(0);
  return socket;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.resetModules();
  prices = jest.requireActual('./hyperliquidMarketData');
  ({ instances } = jest.requireMock('../../util/reconnectingWebsocket').default as { instances: MockSocket[] });
  (jest.requireMock('./perpsAssets').getPerpsAssets as jest.Mock).mockResolvedValue({
    assetsByChain: { hyperliquid: [BTC, TSLA] },
  });
  onUpdate = jest.fn();
  prices.initHyperliquidMarketData(onUpdate);
});

afterEach(() => {
  jest.useRealTimers();
});

it('streams the prices of every coin only while watched, and reuses the socket for a watch soon after', async () => {
  await prices.watchHyperliquidMarketData(true);
  const socket = readSocket();
  expect(socket.url).toBe('wss://api.hyperliquid.xyz/ws');

  socket.connect();
  await prices.watchHyperliquidMarketData(true);
  expect(socket.send.mock.calls).toEqual(SUBSCRIPTIONS.map((subscription) => [{ method: 'subscribe', subscription }]));

  socket.send.mockClear();
  await prices.watchHyperliquidMarketData(false);
  expect(socket.send.mock.calls)
    .toEqual(SUBSCRIPTIONS.map((subscription) => [{ method: 'unsubscribe', subscription }]));

  socket.send.mockClear();
  await jest.advanceTimersByTimeAsync(29_000);
  await prices.watchHyperliquidMarketData(true);
  expect(instances).toHaveLength(1);
  expect(socket.send.mock.calls).toEqual(SUBSCRIPTIONS.map((subscription) => [{ method: 'subscribe', subscription }]));

  await prices.watchHyperliquidMarketData(false);
  await jest.advanceTimersByTimeAsync(29_000);
  expect(socket.close).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1_000);
  expect(socket.close).toHaveBeenCalled();
});

it('closes at once a socket that is not connected when the watch ends', async () => {
  await prices.watchHyperliquidMarketData(true);
  const socket = readSocket();

  await prices.watchHyperliquidMarketData(false);
  expect(socket.close).toHaveBeenCalled();
});

it('closes an idle socket that drops instead of reconnecting it', async () => {
  await prices.watchHyperliquidMarketData(true);
  const socket = readSocket();
  socket.connect();
  await prices.watchHyperliquidMarketData(false);
  expect(socket.close).not.toHaveBeenCalled();

  socket.disconnect();
  expect(socket.close).toHaveBeenCalled();
  await prices.watchHyperliquidMarketData(true);
  expect(instances).toHaveLength(2);
});

it('does not subscribe a watch that ended while the decompressor loaded', async () => {
  const watching = prices.watchHyperliquidMarketData(true);
  await prices.watchHyperliquidMarketData(false);
  await watching;

  expect(instances).toHaveLength(0);
});

it('publishes the compressed snapshot, then the changes, of the catalogue markets only', async () => {
  const socket = await watchConnected();

  expect(onUpdate.mock.calls).toEqual([[{
    type: 'updatePerpsPrices',
    prices: {
      'hl:BTC': { markPx: '110', midPx: '110.5', percentChange24h: 10 },
      'hl:xyz:TSLA': { markPx: '380', midPx: null, percentChange24h: -5 },
    },
  }]]);

  onUpdate.mockClear();
  receivePrices(socket, { BTC: { midPx: '111' }, ETH: { markPx: '2010' } });
  await jest.advanceTimersByTimeAsync(0);

  expect(onUpdate.mock.calls).toEqual([[{
    type: 'updatePerpsPrices',
    prices: { 'hl:BTC': { markPx: '110', midPx: '111', percentChange24h: 10 } },
  }]]);
});

it('lays the streamed prices over a market until the watch ends', async () => {
  await watchConnected();

  expect(prices.withHyperliquidMarketData(BTC).context).toEqual({ markPx: '110', midPx: '110.5', prevDayPx: '100' });
  expect(prices.withHyperliquidMarketData(TSLA).context).toEqual({ markPx: '380', midPx: null, prevDayPx: '400' });

  await prices.watchHyperliquidMarketData(false);
  expect(prices.withHyperliquidMarketData(BTC)).toBe(BTC);
});

it('subscribes again after a reconnect and drops the prices of the lost connection', async () => {
  const socket = await watchConnected();
  socket.send.mockClear();

  onUpdate.mockClear();
  (jest.requireMock('./perpsAssets').getPerpsAssets as jest.Mock).mockRejectedValue(new Error('offline'));
  socket.disconnect();
  expect(prices.withHyperliquidMarketData(BTC)).toBe(BTC);
  await jest.advanceTimersByTimeAsync(0);

  // The clients get the catalogue prices back instead of keeping the last streamed ones
  expect(onUpdate.mock.calls).toEqual([[{
    type: 'updatePerpsPrices',
    prices: {
      'hl:BTC': { markPx: '100', midPx: '100', percentChange24h: 0, isFallbackMark: true },
      'hl:xyz:TSLA': { markPx: '400', midPx: '400', percentChange24h: 0, isFallbackMark: true },
    },
  }]]);

  socket.connect();
  expect(socket.send.mock.calls).toEqual(SUBSCRIPTIONS.map((subscription) => [{ method: 'subscribe', subscription }]));
  (jest.requireMock('./perpsAssets').getPerpsAssets as jest.Mock).mockResolvedValue({
    assetsByChain: { hyperliquid: [BTC, TSLA] },
  });
  receivePrices(socket, { BTC: { markPx: '111' } });
  await jest.advanceTimersByTimeAsync(0);
  const reconnected = onUpdate.mock.lastCall![0].prices['hl:BTC'];
  expect(reconnected.markPx).toBe('111');
  expect(reconnected.isFallbackMark).toBeFalsy();
});

it('publishes the catalogue prices when the watch ends', async () => {
  await watchConnected();
  onUpdate.mockClear();

  await prices.watchHyperliquidMarketData(false);
  await jest.advanceTimersByTimeAsync(0);

  expect(onUpdate).toHaveBeenCalledTimes(1);
  expect(onUpdate.mock.calls[0][0].prices['hl:BTC']).toMatchObject({ markPx: '100', midPx: '100' });
});

it('publishes nothing when the SDK is destroyed', async () => {
  await watchConnected();
  onUpdate.mockClear();

  prices.destroyHyperliquidMarketData();
  await jest.advanceTimersByTimeAsync(0);

  expect(onUpdate).not.toHaveBeenCalled();
  expect(readSocket().send).toHaveBeenCalledWith({ method: 'unsubscribe', subscription: { type: 'fastAssetCtxs' } });
});

it('keeps price changes while waiting to retry the catalogue', async () => {
  const getPerpsAssets = jest.requireMock('./perpsAssets').getPerpsAssets as jest.Mock;
  // The watch reads the catalogue to map the dexes, then the first publish fails to read it
  getPerpsAssets
    .mockResolvedValueOnce({ assetsByChain: { hyperliquid: [BTC, TSLA] } })
    .mockRejectedValueOnce(new Error('offline'));
  await prices.watchHyperliquidMarketData(true);
  const socket = readSocket();
  socket.connect();

  receivePrices(socket, { BTC: { markPx: '110' }, 'xyz:TSLA': { markPx: '380' } });
  await jest.advanceTimersByTimeAsync(0);
  expect(onUpdate).not.toHaveBeenCalled();

  receivePrices(socket, { BTC: { midPx: '111' } });
  await jest.advanceTimersByTimeAsync(1_000);
  expect(getPerpsAssets).toHaveBeenCalledTimes(2);
  expect(onUpdate).not.toHaveBeenCalled();

  await jest.advanceTimersByTimeAsync(30_000);
  receivePrices(socket, { ETH: { markPx: '2010' } });
  await jest.advanceTimersByTimeAsync(0);

  expect(Object.keys(onUpdate.mock.calls[0][0].prices)).toEqual(['hl:BTC', 'hl:xyz:TSLA']);
  expect(onUpdate.mock.calls[0][0].prices['hl:BTC'].midPx).toBe('111');
});

it('puts the open interest in USD at the streamed mark price', async () => {
  const getPerpsAssets = jest.requireMock('./perpsAssets').getPerpsAssets as jest.Mock;
  getPerpsAssets.mockResolvedValue({
    assetsByChain: { hyperliquid: [{ ...BTC, context: { ...BTC.context, openInterest: '2' } }] },
  });
  await watchConnected();

  expect(onUpdate.mock.calls[0][0].prices['hl:BTC'].openInterestUsd).toBe('220');
});
