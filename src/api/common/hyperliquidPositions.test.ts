import type MockSocket from '../../util/__mocks__/reconnectingWebsocket';
import type { ApiPerpsGetAssetsResult, ApiPerpsListedAsset } from '../types';

import { BRILLIANT_API_BASE_URL, HYPERLIQUID_INFO_URL } from '../../config';
import Deferred from '../../util/Deferred';
import { getLogs } from '../../util/logs';
import * as environment from '../environment';
import { getLogs as getSdkLogs } from '../methods/other';
import { getPerpsAccountSnapshot, readPerpsAccountPositions } from '../methods/perpsPositions';
import { fetchStoredChainAccount } from './accounts';
import { watchHyperliquidAccount } from './hyperliquidAccountStream';
import { postHyperliquidInfo, readPerpsLiveMid } from './hyperliquidInfo';
import {
  buildHyperliquidPositions,
  fetchHyperliquidPositions,
  fetchHyperliquidWithdrawalState,
  invalidateFirstTransferFee,
  loadHyperliquidDexBooks,
  resetHyperliquidPositionsCacheForTests,
} from './hyperliquidPositions';
import { closeIdleHyperliquidSocket } from './hyperliquidSocket';
import { getPerpsTradingAssets } from './perpsAssets';

jest.mock('../environment', () => ({ getEnvironment: jest.fn(() => ({ apiHeaders: {} })) }));
jest.mock('../../util/reconnectingWebsocket');
jest.mock('./perpsAssets', () => ({ getPerpsTradingAssets: jest.fn() }));
jest.mock('./accounts', () => ({ ...jest.requireActual('./accounts'), fetchStoredChainAccount: jest.fn() }));

const READ = { caller: 'perpsGetPositions' };
const PUBLIC_READ = { caller: 'perpsExecuteReviewedOrder', source: 'public' } as const;
const originalFetch = global.fetch;
const fetchMock = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
const backendInfoUrl = `${BRILLIANT_API_BASE_URL}/hyperliquid/info`;
const sockets: MockSocket[] = jest.requireMock('../../util/reconnectingWebsocket').default.instances;

function infoTotals() {
  const entry = getSdkLogs().find(({ message }) => message === 'Hyperliquid /info totals')!;
  return JSON.parse(entry.args[0]);
}

function requestUrl(input: RequestInfo | URL) {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status === 200, status, json: () => Promise.resolve(body) } as Response;
}

function answerInfo(read: (body: Record<string, unknown>) => unknown) {
  fetchMock.mockImplementation(async (_url, init) => {
    const body = JSON.parse(init!.body as string) as Record<string, unknown>;
    return jsonResponse(await read(body));
  });
}

const ADDRESS = '0xabc';
const CATALOGUE = {
  assetsByChain: {
    hyperliquid: [
      { id: 'hyperliquid:hl:BTC', dex: '' },
      { id: 'hyperliquid:xyz:TSLA', dex: 'xyz' },
      { id: 'hyperliquid:flx:AAPL', dex: 'flx' },
    ],
  },
  sections: [],
  limitsByChain: { hyperliquid: {} },
} as unknown as ApiPerpsGetAssetsResult;

const BTC_POSITION = {
  type: 'oneWay',
  position: {
    coin: 'BTC',
    szi: '0.01',
    entryPx: '100',
    liquidationPx: null, // eslint-disable-line no-null/no-null
    leverage: { type: 'isolated', value: 5 },
    marginUsed: '10',
    maxLeverage: 20,
    positionValue: '50',
    returnOnEquity: '0.1',
    unrealizedPnl: '1',
    cumFunding: { allTime: '0.2', sinceChange: '0.1', sinceOpen: '0.2' },
  },
};

function clearinghouse(withdrawable: string, positions: unknown[] = []) {
  const summary = { accountValue: withdrawable, totalNtlPos: '0', totalRawUsd: withdrawable, totalMarginUsed: '0' };
  return {
    marginSummary: summary,
    crossMarginSummary: summary,
    crossMaintenanceMarginUsed: '0',
    withdrawable,
    assetPositions: positions,
    time: 10,
  };
}

function mockInfo(params: {
  mode: string;
  spot?: string;
  withdrawable: Record<string, string>;
  fee?: string;
  positions?: unknown[];
  time?: number;
}) {
  const calls: Array<Record<string, unknown>> = [];
  answerInfo(async (body) => {
    calls.push(body);
    if (body.type === 'spotClearinghouseState') {
      return await Promise.resolve({ balances: [{ coin: 'USDC', total: params.spot ?? '0', hold: '0' }] });
    }
    if (body.type === 'userAbstraction') return { abstraction: params.mode };
    if (body.type === 'perpDexs') return [null, { name: 'flx' }, { name: 'xyz' }]; // eslint-disable-line no-null/no-null
    if (body.type === 'meta') return await Promise.resolve({ collateralToken: body.dex === 'flx' ? 360 : 0 });
    if (body.type === 'clearinghouseState') {
      const dex = typeof body.dex === 'string' ? body.dex : '';
      const state = clearinghouse(params.withdrawable[dex] ?? '0', dex === '' ? params.positions ?? [] : []);
      return await Promise.resolve({ ...state, time: params.time ?? state.time });
    }
    if (body.type === 'preTransferCheck') return await Promise.resolve({ fee: params.fee ?? '0' });
    throw new Error(String(body.type));
  });
  return calls;
}

beforeEach(() => {
  jest.clearAllMocks();
  fetchMock.mockReset();
  global.fetch = fetchMock;
  resetHyperliquidPositionsCacheForTests();
  jest.mocked(getPerpsTradingAssets).mockResolvedValue(CATALOGUE);
});

afterEach(() => {
  watchHyperliquidAccount();
  // Each case opens its own socket
  closeIdleHyperliquidSocket();
  global.fetch = originalFetch;
});

async function readPositions(address: string) {
  return fetchHyperliquidPositions(address, await loadHyperliquidDexBooks(address, READ), READ);
}

function replyMode(socket: MockSocket, id: number, mode: string) {
  socket.receive({ channel: 'post', data: { id, response: {
    type: 'info', payload: { type: 'userAbstraction', data: mode },
  } } });
}

function answerSocketInfo(socket: MockSocket, read: (type: string, dex: string) => unknown) {
  socket.send.mockImplementation(({ method, id, request }) => {
    if (method !== 'post') return;
    const { type, dex } = request.payload;
    const data = read(type, dex ?? '');
    socket.receive({ channel: 'post', data: { id, response: { type: 'info', payload: { type, data } } } });
  });
}

function flushReads() {
  return new Promise((resolve) => {
    setTimeout(resolve);
  });
}

function watchAccountStream(onTransferCheck?: NoneToVoidFunction) {
  watchHyperliquidAccount(ADDRESS);
  const socket = sockets.at(-1)!;
  socket.connect();
  socket.send.mockImplementation(({ method, id, request }) => {
    if (method !== 'post') return;
    const { type, dex } = request.payload;
    if (type === 'userAbstraction') {
      replyMode(socket, id, 'unifiedAccount');
      return;
    }
    if (type === 'preTransferCheck') onTransferCheck?.();
    const data = type === 'meta' ? { collateralToken: dex === 'flx' ? 360 : 0 }
      : type === 'maxBuilderFee' ? 0 : { fee: '0' };
    socket.receive({ channel: 'post', data: { id, response: { type: 'info', payload: { type, data } } } });
  });
  const sendSpot = (user: string, total = '32') => socket.receive({
    channel: 'spotState', data: { user, spotState: { balances: [{ coin: 'USDC', total, hold: '2' }] } },
  });
  const sendBooks = (dexes: string[], time = Date.now()) => socket.receive({
    channel: 'allDexsClearinghouseState', data: {
      user: ADDRESS,
      clearinghouseStates: dexes.map((dex) => [dex, { ...clearinghouse('4', dex ? [] : [BTC_POSITION]), time }]),
    },
  });
  return { socket, sendSpot, sendBooks };
}

test('display snapshots use matching feeds and explicit HTTP reads stay independent', async () => {
  const calls = mockInfo({ mode: 'unifiedAccount', spot: '8', withdrawable: {} });
  const { socket, sendSpot, sendBooks } = watchAccountStream();
  expect(socket.send.mock.calls).toEqual([
    [{ method: 'subscribe', subscription: { type: 'allDexsClearinghouseState', user: ADDRESS } }],
    [{ method: 'subscribe', subscription: { type: 'spotState', user: ADDRESS } }],
  ]);
  const read = () => readPerpsAccountPositions('ws-test', ADDRESS, 'preview');
  sendBooks(['', 'flx', 'xyz']);
  sendSpot('0xdef');
  expect((await read()).positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('8');

  sendSpot(ADDRESS.toUpperCase());
  calls.length = 0;
  socket.send.mockClear();
  expect((await read()).positionsByChain.hyperliquid).toMatchObject({
    assetPositions: [expect.objectContaining({ position: expect.objectContaining({ coin: 'BTC' }) })],
    spendableUsdcByDex: { '': '30', flx: '0', xyz: '30' },
  });
  await read();
  expect(socket.send.mock.calls).toEqual([[{
    method: 'post', id: expect.any(Number),
    request: { type: 'info', payload: { type: 'userAbstraction', user: ADDRESS } },
  }]]);
  expect(calls.some(({ type }) => type === 'userAbstraction')).toBe(false);
  expect(calls.some(({ type }) => type === 'clearinghouseState' || type === 'spotClearinghouseState')).toBe(false);
  const fresh = await readPerpsAccountPositions('ws-test', ADDRESS);
  expect(fresh.positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('8');

  sendBooks(['', 'flx']);
  expect((await read()).positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('8');
  socket.disconnect();
  socket.connect();
  sendBooks(['', 'flx', 'xyz']);
  expect((await read()).positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('8');
  sendSpot(ADDRESS);
  expect((await read()).positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('30');
  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 20_001);
  try {
    sendBooks(['', 'flx', 'xyz']);
    expect((await read()).positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('8');
  } finally {
    clock.mockRestore();
  }
  // Another account reuses the socket
  watchHyperliquidAccount('0xdef');
  expect(socket.send.mock.calls.slice(-4)).toEqual([
    [{ method: 'unsubscribe', subscription: { type: 'allDexsClearinghouseState', user: ADDRESS } }],
    [{ method: 'unsubscribe', subscription: { type: 'spotState', user: ADDRESS } }],
    [{ method: 'subscribe', subscription: { type: 'allDexsClearinghouseState', user: '0xdef' } }],
    [{ method: 'subscribe', subscription: { type: 'spotState', user: '0xdef' } }],
  ]);
  expect((await read()).positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('8');
});

test('the live mid uses the connected socket and falls back when the coin is missing', async () => {
  const { socket } = watchAccountStream();
  socket.send.mockImplementationOnce(({ id }) => {
    socket.receive({ channel: 'post', data: { id, response: {
      type: 'info', payload: { type: 'allMids', data: { 'xyz:INTC': '56.909' } },
    } } });
  });
  expect(await readPerpsLiveMid('xyz', 'xyz:INTC')).toBe('56.909');
  expect(fetchMock).not.toHaveBeenCalled();

  fetchMock.mockResolvedValueOnce(jsonResponse({ 'xyz:INTC': '57' }));
  expect(await readPerpsLiveMid('xyz', 'xyz:INTC')).toBe('57');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('the socket and HTTP fallback share the three-second live mid deadline', async () => {
  jest.useFakeTimers();
  try {
    const { socket } = watchAccountStream();
    socket.send.mockReset();
    fetchMock.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
    }));
    const result = jest.fn();
    void readPerpsLiveMid('', 'BTC').then(result);

    await jest.advanceTimersByTimeAsync(1500);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1500);
    expect(result).toHaveBeenCalledWith(undefined);
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

test('invalid socket fees and collateral use the independent HTTP response', async () => {
  const { socket } = watchAccountStream();
  socket.send.mockImplementation(({ method, id, request }) => {
    if (method !== 'post') return;
    const { type } = request.payload;
    const data = type === 'preTransferCheck' ? { fee: 'NaN' }
      : type === 'meta' ? { collateralToken: -1 } : { userCrossRate: '2', activeReferralDiscount: '0' };
    socket.receive({ channel: 'post', data: { id, response: { type: 'info', payload: { type, data } } } });
  });
  const fees = { userCrossRate: '0.00045', activeReferralDiscount: '0' };
  fetchMock.mockResolvedValueOnce(jsonResponse({ fee: '1' }))
    .mockResolvedValueOnce(jsonResponse(fees))
    .mockResolvedValueOnce(jsonResponse({ collateralToken: 0 }));
  await expect(postHyperliquidInfo({ type: 'preTransferCheck', user: ADDRESS, source: ADDRESS }, READ))
    .resolves.toEqual({ fee: '1' });
  await expect(postHyperliquidInfo({ type: 'userFees', user: ADDRESS }, READ)).resolves.toEqual(fees);
  await expect(postHyperliquidInfo({ type: 'meta', dex: 'xyz' }, READ)).resolves.toEqual({ collateralToken: 0 });
  expect(fetchMock.mock.calls.map(([url]) => requestUrl(url))).toEqual([
    HYPERLIQUID_INFO_URL, HYPERLIQUID_INFO_URL, backendInfoUrl,
  ]);
});

test('review reuses frames and submission refreshes the traded book and balance without HTTP', async () => {
  const before = infoTotals();
  const { socket, sendBooks, sendSpot } = watchAccountStream(() => sendSpot(ADDRESS, '32'));
  const dexes = ['', 'flx', 'xyz', 'outside'];
  sendBooks(dexes);
  sendSpot(ADDRESS, '22');
  fetchMock.mockResolvedValue(jsonResponse({ error: 'Unexpected HTTP read' }, 422));
  for (const source of ['allDexsReview', 'review', 'allDexsReview'] as const) {
    const result = await readPerpsAccountPositions('ws-order', ADDRESS, source);
    expect(result.positionsByChain.hyperliquid?.spendableUsdcByDex).toEqual({
      '': '30', flx: '0', xyz: '30', outside: '30',
    });
  }

  socket.send.mockClear();
  answerSocketInfo(socket, (type) => {
    if (type === 'clearinghouseState') return clearinghouse('0');
    if (type === 'spotClearinghouseState') return { balances: [{ coin: 'USDC', total: '12', hold: '2' }] };
    return type === 'userAbstraction' ? 'unifiedAccount' : 0;
  });
  const result = await readPerpsAccountPositions('ws-order', ADDRESS, { submitDex: 'xyz' });
  expect(socket.send.mock.calls.map(([post]) => post.request.payload)).toEqual(expect.arrayContaining([
    { type: 'clearinghouseState', dex: 'xyz', user: ADDRESS },
    { type: 'spotClearinghouseState', user: ADDRESS },
    { type: 'userAbstraction', user: ADDRESS },
  ]));
  expect(socket.send).toHaveBeenCalledTimes(3);
  expect(result.positionsByChain.hyperliquid?.spendableUsdcByDex?.xyz).toBe('10');
  const allowance = await postHyperliquidInfo(
    { type: 'maxBuilderFee', user: ADDRESS, builder: '0xdef' },
    { source: 'public', caller: 'needsPerpsBuilderApproval' },
  );
  expect(allowance).toBe(0);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(infoTotals().publicRequests).toBe(before.publicRequests);
  // One mode, three collateral tokens and one transfer fee across all reviews, then four independent checks
  const after = infoTotals();
  expect(after.socketInfoPosts - before.socketInfoPosts).toBe(9);
  expect(after.socketByCaller.perpsExecuteReviewedOrder - (before.socketByCaller.perpsExecuteReviewedOrder ?? 0))
    .toBe(3);
  expect(after.socketByType.userAbstraction - (before.socketByType.userAbstraction ?? 0)).toBe(2);
  const key = 'perpsExecuteReviewedOrder:userAbstraction';
  expect(after.socketByCallerAndType[key] - (before.socketByCallerAndType[key] ?? 0)).toBe(1);
});

test('a balance discovered at submission prevents a Unified switch on subsequent reviews', async () => {
  const { socket, sendSpot, sendBooks } = watchAccountStream();
  const venueDexes = [null, { name: 'flx' }, { name: 'xyz' }]; // eslint-disable-line no-null/no-null
  answerSocketInfo(socket, (type, dex) => {
    if (type === 'perpDexs') return venueDexes;
    if (type === 'clearinghouseState') return clearinghouse(dex === 'outside' ? '42' : '0');
    if (type === 'spotClearinghouseState') return { balances: [] };
    if (type === 'meta') return { collateralToken: 0 };
    return type === 'userAbstraction' ? 'default' : { fee: '0' };
  });
  const pushBooks = () => {
    const book = { ...clearinghouse('0'), time: Date.now() };
    socket.receive({ channel: 'allDexsClearinghouseState', data: {
      user: ADDRESS, clearinghouseStates: [['', book], ['flx', book], ['xyz', book]],
    } });
  };
  const refresh = () => readPerpsAccountPositions('ws-switch', ADDRESS, 'allDexsReview');
  const books = () => socket.send.mock.calls.flatMap(([{ request }]) =>
    request?.payload.type === 'clearinghouseState' ? [request.payload.dex ?? ''] : []);
  const dexLists = () => socket.send.mock.calls.filter(([{ request }]) => request?.payload.type === 'perpDexs');
  pushBooks();
  sendSpot(ADDRESS);
  expect((await refresh()).positionsByChain.hyperliquid?.canSwitchToUnified).toBe(true);
  expect(dexLists()).toHaveLength(1);

  venueDexes.push({ name: 'outside' });
  const submit = await readPerpsAccountPositions('ws-switch', ADDRESS, { submitDex: '', switchesToUnified: true });
  expect(submit.positionsByChain.hyperliquid?.canSwitchToUnified).toBe(false);
  expect(dexLists()).toHaveLength(2);
  expect(books()).toEqual(['', 'flx', 'xyz', 'outside']);

  socket.send.mockClear();
  pushBooks();
  const review = await refresh();
  expect(review.positionsByChain.hyperliquid).toMatchObject({
    canSwitchToUnified: false, spendableUsdcByDex: { outside: '42' },
  });
  expect(books()).toEqual(['outside']);
  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
  try {
    pushBooks();
    sendSpot(ADDRESS);
    await refresh();
  } finally {
    clock.mockRestore();
  }
  expect(books()).toEqual(['outside', 'outside']);
  expect(dexLists()).toHaveLength(0);

  socket.disconnect();
  socket.connect();
  pushBooks();
  sendSpot(ADDRESS);
  await Promise.all([refresh(), refresh()]);
  expect(dexLists()).toHaveLength(1);

  sendBooks(['', 'flx', 'xyz', 'outside']);
  await refresh();
  expect(dexLists()).toHaveLength(2);
  expect(fetchMock).not.toHaveBeenCalled();
});

test('invalid withdrawable in a push or socket reply requires an independent read', async () => {
  const { socket, sendSpot } = watchAccountStream();
  const calls = mockInfo({ mode: 'default', withdrawable: { '': '4' } });
  const book = { ...clearinghouse('0'), time: Date.now() };
  const invalid = { ...book, withdrawable: '100xxx' };
  socket.receive({ channel: 'allDexsClearinghouseState', data: {
    user: ADDRESS, clearinghouseStates: [['', invalid], ['flx', book], ['xyz', book]],
  } });
  sendSpot(ADDRESS);
  answerSocketInfo(socket, (type) => {
    if (type === 'clearinghouseState') return invalid;
    if (type === 'spotClearinghouseState') return { balances: [] };
    if (type === 'meta') return { collateralToken: 0 };
    return type === 'userAbstraction' ? 'default' : { fee: '0' };
  });
  const review = await readPerpsAccountPositions('ws-invalid', ADDRESS, 'review');
  expect(review.positionsByChain.hyperliquid?.spendableUsdcByDex?.['']).toBe('4');
  calls.length = 0;
  const submit = await readPerpsAccountPositions('ws-invalid', ADDRESS, { submitDex: '' });
  expect(submit.positionsByChain.hyperliquid?.spendableUsdcByDex?.['']).toBe('4');
  expect(calls).toEqual([{ type: 'clearinghouseState', user: ADDRESS }]);
  expect(requestUrl(fetchMock.mock.calls.at(-1)![0])).toBe(HYPERLIQUID_INFO_URL);
});

test('incomplete, delayed or invalid account frames require an independent order snapshot', async () => {
  const { socket, sendBooks, sendSpot } = watchAccountStream();
  const dexes = ['', 'flx', 'xyz', 'outside'];
  sendBooks(dexes);
  sendSpot(ADDRESS);
  const calls = mockInfo({ mode: 'unifiedAccount', spot: '8', withdrawable: {} });
  const review = () => readPerpsAccountPositions('ws-fallback', ADDRESS, 'allDexsReview', 'perpsPrepareOrder');
  sendBooks(['', 'flx', 'xyz']);
  expect((await review()).positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('8');
  socket.disconnect();
  socket.connect();
  sendBooks(['', 'flx', 'xyz']);
  sendSpot(ADDRESS);
  expect((await review()).positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('8');
  sendBooks(dexes, Date.now() - 30_000);
  expect((await review()).positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('8');
  sendBooks(dexes);
  sendSpot(ADDRESS, 'NaN');
  expect((await review()).positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('8');
  sendSpot(ADDRESS);
  expect((await review()).positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('30');
  expect(calls.filter(({ type }) => type === 'perpDexs')).toHaveLength(4);
  const logs = getLogs().filter(({ message }) => message === 'Hyperliquid public /info');
  expect(logs.map(({ args }) => JSON.parse(args[0]))).toContainEqual({
    caller: 'perpsPrepareOrder', type: 'perpDexs', reason: 'stream-unavailable',
    attempts: 1, status: 'ok', baseWeight: 20,
  });
});

test('a trade invalidates queued books and spot until both feeds advance past it', async () => {
  const { socket, sendBooks, sendSpot } = watchAccountStream();
  const dexes = ['', 'flx', 'xyz'];
  // The client is five seconds behind the exchange. A queued pre-trade book is ahead of the client clock.
  const exchangeTime = Date.now() + 5000;
  const beforeTrade = exchangeTime - 1000;
  sendBooks(dexes, beforeTrade);
  sendSpot(ADDRESS);
  // The backend node also trails the exchange by two seconds.
  const calls = mockInfo({ mode: 'unifiedAccount', spot: '8', withdrawable: {}, time: exchangeTime - 2000 });
  socket.send.mockImplementationOnce(({ id }) => {
    const data = { ...clearinghouse('0'), time: exchangeTime };
    socket.receive({ channel: 'post', data: { id, response: {
      type: 'info', payload: { type: 'clearinghouseState', data },
    } } });
  });
  const review = () => readPerpsAccountPositions('ws-settled', ADDRESS, 'allDexsReview');

  const fresh = await readPerpsAccountPositions('ws-settled', ADDRESS, 'fresh');
  expect(fresh.positionsByChain.hyperliquid?.time).toBe(exchangeTime);
  expect(calls.some(({ type, dex }) => type === 'clearinghouseState' && !dex)).toBe(false);
  sendBooks(dexes, beforeTrade);
  sendSpot(ADDRESS);
  expect((await review()).positionsByChain.hyperliquid).toMatchObject({
    assetPositions: [], spotUsdcAvailable: '8',
  });

  // An untimestamped balance delivered before the first post-trade book can still be pre-trade.
  sendBooks(dexes, exchangeTime + 1);
  expect((await review()).positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('8');
  sendSpot(ADDRESS, '14');
  expect((await review()).positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('12');
  expect(calls.filter(({ type }) => type === 'perpDexs')).toHaveLength(2);

  socket.disconnect();
  fetchMock.mockClear();
  await readPerpsAccountPositions('ws-settled', ADDRESS, 'fresh');
  const native = fetchMock.mock.calls.filter(([, init]) => {
    const { type, dex } = JSON.parse(init!.body as string);
    return type === 'clearinghouseState' && !dex;
  });
  expect(native.map(([url]) => requestUrl(url))).toEqual([HYPERLIQUID_INFO_URL]);
});

test.each(['fails', 'is slow'])('the account stream resumes after a trade while another book %s', async (outcome) => {
  const { socket, sendBooks, sendSpot } = watchAccountStream();
  const dexes = ['', 'flx', 'xyz'];
  const exchangeTime = Date.now();
  answerSocketInfo(socket, (type) => {
    if (type === 'clearinghouseState') return { ...clearinghouse('0'), time: exchangeTime };
    if (type === 'meta') return { collateralToken: 0 };
    return type === 'userAbstraction' ? 'unifiedAccount' : { fee: '0' };
  });
  mockInfo({ mode: 'unifiedAccount', spot: '8', withdrawable: {} });
  const answer = fetchMock.getMockImplementation()!;
  const xyz = new Deferred<Response>();
  fetchMock.mockImplementation((url, init) => {
    const { type, dex } = JSON.parse(init!.body as string);
    return type === 'clearinghouseState' && dex === 'xyz' ? xyz.promise : answer(url, init);
  });
  const failXyz = () => xyz.resolve(jsonResponse({ error: 'xyz is down' }, 500));
  const read = (source: 'fresh' | 'portfolio' | 'review') =>
    readPerpsAccountPositions('ws-failed-book', ADDRESS, source);

  if (outcome === 'fails') failXyz();
  const fresh = expect(read('fresh')).rejects.toThrow('xyz is down');
  await flushReads();

  sendBooks(dexes, exchangeTime);
  sendSpot(ADDRESS);
  const queued = expect(read('portfolio')).rejects.toThrow('xyz is down');

  sendBooks(dexes, exchangeTime + 1);
  sendSpot(ADDRESS, '14');
  for (const source of ['portfolio', 'review'] as const) {
    expect((await read(source)).positionsByChain.hyperliquid).toMatchObject({
      assetPositions: [expect.objectContaining({ position: expect.objectContaining({ coin: 'BTC' }) })],
      spotUsdcAvailable: '12',
    });
  }

  failXyz();
  await Promise.all([fresh, queued]);
});

test.each([
  { type: 'clearinghouseState', dex: 'xyz' },
  { type: 'spotClearinghouseState' },
])('a retry after a failed $type does not bring back a position closed on the venue', async (failed) => {
  const { socket } = watchAccountStream();
  answerSocketInfo(socket, (type) => {
    if (type === 'clearinghouseState') return clearinghouse('0');
    if (type === 'meta') return { collateralToken: 0 };
    return type === 'userAbstraction' ? 'unifiedAccount' : { fee: '0' };
  });
  // The wallet node still has the closed position
  mockInfo({ mode: 'unifiedAccount', withdrawable: {}, positions: [BTC_POSITION] });
  const answer = fetchMock.getMockImplementation()!;
  let isDown = true;
  fetchMock.mockImplementation((url, init) => {
    const { type, dex } = JSON.parse(init!.body as string);
    return isDown && type === failed.type && dex === failed.dex
      ? Promise.resolve(jsonResponse({ error: 'Read failed' }, 500)) : answer(url, init);
  });

  await expect(readPerpsAccountPositions('ws-retry', ADDRESS, 'fresh')).rejects.toThrow('Read failed');
  await flushReads();
  isDown = false;

  const readCoins = async () => {
    const { positionsByChain } = await readPerpsAccountPositions('ws-retry', ADDRESS, 'portfolio');
    return positionsByChain.hyperliquid?.assetPositions.map(({ position }) => position.coin);
  };
  expect(await readCoins()).toEqual([]);
  // After a complete read, the next one returns to the wallet node
  expect(await readCoins()).toEqual(['BTC']);
});

test('a read of an earlier trade does not send the retry after the next one to the wallet node', async () => {
  const { socket } = watchAccountStream();
  answerSocketInfo(socket, (type) => {
    if (type === 'clearinghouseState') return clearinghouse('0');
    if (type === 'meta') return { collateralToken: 0 };
    return type === 'userAbstraction' ? 'unifiedAccount' : { fee: '0' };
  });
  // The wallet node still has the closed position
  mockInfo({ mode: 'unifiedAccount', withdrawable: {}, positions: [BTC_POSITION] });
  const answer = fetchMock.getMockImplementation()!;
  const firstSpot = new Deferred<Response>();
  const spotReplies = [firstSpot.promise, Promise.resolve(jsonResponse({ error: 'Read failed' }, 500))];
  fetchMock.mockImplementation((url, init) => {
    const { type } = JSON.parse(init!.body as string);
    return (type === 'spotClearinghouseState' && spotReplies.shift()) || answer(url, init);
  });
  const read = (source: 'fresh' | 'portfolio') => readPerpsAccountPositions('ws-late-read', ADDRESS, source);

  const first = read('fresh');
  await flushReads();
  await expect(read('fresh')).rejects.toThrow('Read failed');
  firstSpot.resolve(jsonResponse({ balances: [] }));
  await first;

  expect((await read('portfolio')).positionsByChain.hyperliquid?.assetPositions).toEqual([]);
});

test('a late native book of an earlier trade does not resume the stream after the next one', async () => {
  const { socket, sendBooks, sendSpot } = watchAccountStream();
  const exchangeTime = Date.now();
  const replies: ((time: number) => void)[] = [];
  answerSocketInfo(socket, (type) => {
    if (type === 'meta') return { collateralToken: 0 };
    return type === 'userAbstraction' ? 'unifiedAccount' : { fee: '0' };
  });
  const answer = socket.send.getMockImplementation()!;
  socket.send.mockImplementation((message) => {
    if (message.request?.payload.type !== 'clearinghouseState') {
      answer(message);
      return;
    }
    replies.push((time) => socket.receive({ channel: 'post', data: { id: message.id, response: {
      type: 'info', payload: { type: 'clearinghouseState', data: { ...clearinghouse('0'), time } },
    } } }));
  });
  mockInfo({ mode: 'unifiedAccount', spot: '8', withdrawable: {} });
  const read = (source: 'fresh' | 'portfolio') => readPerpsAccountPositions('ws-two-trades', ADDRESS, source);

  const first = read('fresh');
  await flushReads();
  const second = read('fresh');
  await flushReads();
  expect(replies).toHaveLength(2);

  replies[0](exchangeTime);
  await first;
  sendBooks(['', 'flx', 'xyz'], exchangeTime + 1);
  sendSpot(ADDRESS, '14');
  const portfolio = read('portfolio');
  await flushReads();
  replies.slice(1).forEach((reply) => reply(exchangeTime + 10));
  await second;

  expect((await portfolio).positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('8');
});

test('a portfolio with a missing streamed dex reads the abstraction mode only once on the open socket', async () => {
  const calls = mockInfo({ mode: 'unifiedAccount', spot: '8', withdrawable: {} });
  const { socket, sendBooks, sendSpot } = watchAccountStream();
  sendBooks(['', 'flx']);
  sendSpot(ADDRESS);

  const { positionsByChain } = await readPerpsAccountPositions('ws-partial', ADDRESS, 'portfolio');
  expect(positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('8');
  expect(socket.send.mock.calls.filter(([message]) => message.request?.payload.type === 'userAbstraction'))
    .toHaveLength(1);
  expect(calls.some(({ type }) => type === 'userAbstraction')).toBe(false);
});

test.each(['books', 'spot'])('a portfolio drops a %s frame replaced during the mode request', async (feed) => {
  const { socket, sendBooks, sendSpot } = watchAccountStream();
  sendBooks(['', 'flx', 'xyz']);
  sendSpot(ADDRESS);
  mockInfo({ mode: 'unifiedAccount', spot: '8', withdrawable: {} });
  socket.send.mockImplementationOnce(({ id }) => {
    if (feed === 'books') sendBooks(['', 'flx']);
    else sendSpot(ADDRESS, '11');
    replyMode(socket, id, 'unifiedAccount');
  });

  const { positionsByChain } = await readPerpsAccountPositions('ws-replaced', ADDRESS, 'portfolio');
  expect(positionsByChain.hyperliquid?.spotUsdcAvailable).toBe('8');
});

test('concurrent public mode reads match their socket replies by ID', async () => {
  const { socket } = watchAccountStream();
  socket.send.mockReset();
  fetchMock.mockResolvedValue(jsonResponse('disabled'));
  const request = { type: 'userAbstraction', user: ADDRESS };
  const first = postHyperliquidInfo(request, PUBLIC_READ);
  const second = postHyperliquidInfo({ ...request, user: '0xdef' }, PUBLIC_READ);
  const [[one], [two]] = socket.send.mock.calls;
  expect(one.id).not.toBe(two.id);
  replyMode(socket, two.id, 'portfolioMargin');
  replyMode(socket, one.id, 'default');
  await expect(Promise.all([first, second])).resolves.toEqual(['default', 'portfolioMargin']);
  expect(fetchMock).not.toHaveBeenCalled();
});

test.each(['unavailable', 'error', 'malformed', 'disconnect', 'timeout', 'send failure'])(
  '%s falls back to HTTP for userAbstraction', async (failure) => {
    jest.useFakeTimers();
    try {
      const request = { type: 'userAbstraction', user: ADDRESS };
      const { socket } = watchAccountStream();
      socket.send.mockReset();
      if (failure === 'unavailable') socket.disconnect();
      if (failure === 'send failure') {
        socket.send.mockImplementationOnce(() => {
          throw new Error('Closed');
        });
      }
      fetchMock.mockResolvedValue(jsonResponse('disabled'));
      const before = infoTotals().socketInfoPosts;
      const read = postHyperliquidInfo(request, PUBLIC_READ);
      if (failure !== 'unavailable') {
        expect(socket.send).toHaveBeenCalledTimes(1);
        const { id } = socket.send.mock.calls[0][0];
        if (failure === 'disconnect') socket.disconnect();
        if (failure === 'timeout') await jest.advanceTimersByTimeAsync(5000);
        if (failure === 'error') socket.receive({ channel: 'post', data: { id, response: { type: 'error' } } });
        if (failure === 'malformed') replyMode(socket, id, 'unexpected');
      }
      await expect(read).resolves.toBe('disabled');
      expect(fetchMock.mock.calls.map(([url, init]) => [requestUrl(url), JSON.parse(init!.body as string)]))
        .toEqual([[HYPERLIQUID_INFO_URL, request]]);
      if (failure === 'unavailable') expect(socket.send).not.toHaveBeenCalled();
      const isPostSent = failure !== 'unavailable' && failure !== 'send failure';
      expect(infoTotals().socketInfoPosts - before).toBe(isPostSent ? 1 : 0);
    } finally {
      jest.useRealTimers();
    }
  },
);

test.each([
  ['unifiedAccount', { '': '80', xyz: '80', flx: '0' }],
  ['portfolioMargin', { '': '80', xyz: '80', flx: '0' }],
  ['disabled', { '': '12.5', xyz: '7', flx: '0' }],
  ['default', { '': '12.5', xyz: '7', flx: '0' }],
  ['dexAbstraction', { '': '0', xyz: '0', flx: '0' }],
] as const)('%s accounts spend only USDC an order in that book can post', async (mode, expected) => {
  mockInfo({ mode, spot: '80', withdrawable: { '': '12.5', xyz: '7', flx: '9' } });

  const state = await readPositions(ADDRESS);

  expect(state.canSwitchToUnified).toBe(false);
  expect(state.spendableUsdcByDex).toEqual(expected);
  expect(state.abstractionMode).toBe(mode);
  expect(state.spotUsdcTotal).toBe('80');
  expect(state.spotUsdcAvailable).toBe('80');
});

test('positions from every book are kept and a missing max trade size is filled in', async () => {
  mockInfo({
    mode: 'default', spot: '0', withdrawable: { '': '1', xyz: '0', flx: '0' },
    positions: [BTC_POSITION], fee: '1',
  });

  const state = await readPositions(ADDRESS);

  expect(state.assetPositions).toEqual([{
    type: 'oneWay',
    position: {
      coin: 'BTC', szi: '0.01', entryPx: '100', liquidationPx: null, // eslint-disable-line no-null/no-null
      leverage: { type: 'isolated', value: 5 }, marginUsed: '10', maxLeverage: 20, maxTradeSzs: ['0', '0'],
      positionValue: '50', returnOnEquity: '0.1', unrealizedPnl: '1',
      cumFunding: { allTime: '0.2', sinceChange: '0.1', sinceOpen: '0.2' },
    },
  }]);
  expect(state.firstTransferFeeUsdc).toBe('1');
  expect(state.marginSummary.accountValue).toBe('1');
});

test('an empty account skips the first-transfer check, and a paid fee is remembered', async () => {
  const socketCount = sockets.length;
  let calls = mockInfo({ mode: 'default', withdrawable: { '': '0', xyz: '0', flx: '0' } });
  expect(await readPositions(ADDRESS)).toMatchObject({ firstTransferFeeUsdc: '0', canSwitchToUnified: true });
  expect(sockets).toHaveLength(socketCount);
  expect(await fetchHyperliquidWithdrawalState(ADDRESS)).toEqual({
    withdrawable: '0', spotUsdcAvailable: '0', firstTransferFeeUsdc: '0',
  });
  expect(calls.some((call) => call.type === 'preTransferCheck')).toBe(false);

  fetchMock.mockClear();
  calls = mockInfo({ mode: 'default', withdrawable: { '': '3', xyz: '0', flx: '0' }, fee: '0.0' });
  expect((await readPositions(ADDRESS)).firstTransferFeeUsdc).toBe('0');
  expect(calls.filter((call) => call.type === 'preTransferCheck')).toEqual([{
    type: 'preTransferCheck',
    user: '0x2000000000000000000000000000000000000000',
    source: ADDRESS,
  }]);

  expect(fetchMock.mock.calls.filter(([url]) => requestUrl(url) === HYPERLIQUID_INFO_URL)).toHaveLength(1);

  calls = mockInfo({ mode: 'default', withdrawable: { '': '3', xyz: '0', flx: '0' }, fee: '1' });
  expect((await readPositions(ADDRESS)).firstTransferFeeUsdc).toBe('0');
  expect(calls.some((call) => call.type === 'preTransferCheck')).toBe(false);

  fetchMock.mockClear();
  calls = mockInfo({ mode: 'default', withdrawable: { '': '3', xyz: '50' }, spot: '12', fee: '1' });
  expect(await fetchHyperliquidWithdrawalState(ADDRESS)).toEqual({
    withdrawable: '3', spotUsdcAvailable: '12', firstTransferFeeUsdc: '1',
  });
  expect(calls.map(({ type }) => type).sort()).toEqual([
    'clearinghouseState', 'preTransferCheck', 'spotClearinghouseState',
  ]);
  expect(fetchMock.mock.calls.every(([url]) => requestUrl(url) === HYPERLIQUID_INFO_URL)).toBe(true);
});

test('an unpaid first-transfer fee is read once and reused', async () => {
  const calls = mockInfo({ mode: 'default', withdrawable: { '': '3', xyz: '0', flx: '0' }, fee: '1' });

  expect((await readPositions(ADDRESS)).firstTransferFeeUsdc).toBe('1');
  expect((await readPositions(ADDRESS)).firstTransferFeeUsdc).toBe('1');
  expect(calls.filter((call) => call.type === 'preTransferCheck')).toHaveLength(1);

  const fresh = mockInfo({ mode: 'default', withdrawable: {}, spot: '1.0000006', fee: '0' });
  expect(await fetchHyperliquidWithdrawalState(ADDRESS)).toEqual({
    withdrawable: '0', spotUsdcAvailable: '1', firstTransferFeeUsdc: '0',
  });
  expect(await readPositions(ADDRESS)).toMatchObject({ spotUsdcAvailable: '1', firstTransferFeeUsdc: '0' });
  expect(fresh.filter((call) => call.type === 'preTransferCheck')).toHaveLength(1);

  invalidateFirstTransferFee(ADDRESS);
  mockInfo({ mode: 'default', withdrawable: { '': '3' }, fee: 'unknown' });
  expect((await readPositions(ADDRESS)).firstTransferFeeUsdc).toBeUndefined();
  mockInfo({ mode: 'default', withdrawable: { '': '3' }, fee: '0' });
  expect((await readPositions(ADDRESS)).firstTransferFeeUsdc).toBe('0');
});

test('the native book is requested without a dex, and HIP-3 books name theirs', async () => {
  const calls = mockInfo({ mode: 'default', withdrawable: { '': '0', xyz: '0', flx: '0' } });
  const books = await loadHyperliquidDexBooks(ADDRESS, READ);
  await fetchHyperliquidPositions(ADDRESS, books, READ);

  const clearinghouse = calls.filter((call) => call.type === 'clearinghouseState');
  expect(clearinghouse).toEqual([
    { type: 'clearinghouseState', user: ADDRESS },
    { type: 'clearinghouseState', user: ADDRESS, dex: 'flx' },
    { type: 'clearinghouseState', user: ADDRESS, dex: 'xyz' },
  ]);
  expect(fetchMock.mock.calls.map(([url]) => requestUrl(url))).toEqual(calls.map(() => backendInfoUrl));
});

test('a blank HIP-3 balance leaves Unified eligibility unknown', async () => {
  mockInfo({ mode: 'default', withdrawable: { xyz: ' ' } });
  expect((await readPositions(ADDRESS)).canSwitchToUnified).toBeUndefined();
});

test('the public book list must identify distinct DEXes', async () => {
  answerInfo(() => [null, { name: 'xyz' }, { name: 'xyz' }]); // eslint-disable-line no-null/no-null
  await expect(loadHyperliquidDexBooks(ADDRESS, PUBLIC_READ)).rejects.toThrow('PerpsIncompleteData');
});

test('signing reads all public books even when the wallet catalogue omits one', async () => {
  mockInfo({ mode: 'default', withdrawable: {} });
  await loadHyperliquidDexBooks(ADDRESS, READ);
  fetchMock.mockClear();
  jest.mocked(getPerpsTradingAssets).mockClear();

  answerInfo((body) => {
    if (body.type === 'perpDexs') return [null, { name: 'flx' }, { name: 'new' }]; // eslint-disable-line no-null/no-null
    if (body.type === 'clearinghouseState') return clearinghouse('0', body.dex === 'new' ? [BTC_POSITION] : []);
    if (body.type === 'meta') return { collateralToken: 0 };
    if (body.type === 'spotClearinghouseState') return { balances: [] };
    if (body.type === 'userAbstraction') return 'default';
    if (body.type === 'preTransferCheck') return { fee: '0' };
    throw new Error(String(body.type));
  });
  const books = await loadHyperliquidDexBooks(ADDRESS, PUBLIC_READ);
  expect(books.usdcBooks.has('flx')).toBe(true);
  const entries = getLogs().filter(({ message }) => message === 'Hyperliquid public /info');
  expect(entries.map(({ args }) => JSON.parse(args[0]))).toContainEqual({
    caller: 'perpsExecuteReviewedOrder', type: 'clearinghouseState', dex: 'new', reason: 'explicit',
    attempts: 1, status: 'ok', baseWeight: 2,
  });
  const state = await fetchHyperliquidPositions(ADDRESS, books, PUBLIC_READ);
  expect(state.assetPositions).toMatchObject([BTC_POSITION]);
  expect(getPerpsTradingAssets).not.toHaveBeenCalled();
  expect(new Set(fetchMock.mock.calls.map(([url]) => requestUrl(url)))).toEqual(new Set([HYPERLIQUID_INFO_URL]));
});

test.each([
  '503', new TypeError('Failed to fetch'), new DOMException('Offline', 'NetworkError'),
  new DOMException('Request timed out', 'TimeoutError'),
])('repeats the same account read directly after %s', async (failure) => {
  const request = { type: 'clearinghouseState', user: ADDRESS, dex: 'xyz' };
  const state = clearinghouse('7', [BTC_POSITION]);
  const cancel = jest.fn();
  if (failure === '503') {
    fetchMock.mockResolvedValueOnce({
      ...jsonResponse({ error: 'Node unavailable' }, 503), body: new ReadableStream({ cancel }),
    } as Response);
  } else {
    fetchMock.mockRejectedValueOnce(failure);
  }
  fetchMock.mockResolvedValueOnce(jsonResponse(state));

  await expect(postHyperliquidInfo(request, READ)).resolves.toEqual(state);
  expect(fetchMock.mock.calls.map(([url, init]) => [requestUrl(url), init?.method, init?.body])).toEqual([
    [backendInfoUrl, 'POST', JSON.stringify(request)],
    [HYPERLIQUID_INFO_URL, 'POST', JSON.stringify(request)],
  ]);
  expect(fetchMock.mock.calls[1][1]?.headers).toEqual({ 'Content-Type': 'application/json' });
  if (failure === '503') expect(cancel).toHaveBeenCalledTimes(1);
});

test('falls back when the backend sends headers but stalls reading the positions', async () => {
  jest.useFakeTimers();
  try {
    fetchMock.mockImplementationOnce((_url, init) => Promise.resolve({
      ...jsonResponse({}),
      json: () => new Promise((_resolve, reject) => {
        const signal = init!.signal!;
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
    } as Response));
    const state = clearinghouse('7', [BTC_POSITION]);
    fetchMock.mockResolvedValueOnce(jsonResponse(state));

    const result = postHyperliquidInfo({ type: 'clearinghouseState', user: ADDRESS }, READ);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(fetchMock.mock.calls.map(([url]) => requestUrl(url))).toEqual([backendInfoUrl, HYPERLIQUID_INFO_URL]);
    await expect(result).resolves.toEqual(state);
  } finally {
    jest.useRealTimers();
  }
});

test.each([true, false])('reads ordinary and trigger orders with exact IDs (fallback: %s)', async (fallback) => {
  const request = { type: 'frontendOpenOrders', user: ADDRESS, dex: 'xyz' };
  const raw = '[{"oid":42,"coin":"xyz:GRAM","isTrigger":false},{"oid":9007199254740993,"isTrigger":true}]';
  if (fallback) fetchMock.mockResolvedValueOnce(jsonResponse({}, 503));
  fetchMock.mockResolvedValueOnce({ ...jsonResponse(JSON.parse(raw)), text: () => Promise.resolve(raw) } as Response);

  await expect(postHyperliquidInfo(request, READ)).resolves.toEqual([
    { oid: 42n, coin: 'xyz:GRAM', isTrigger: false }, { oid: 9007199254740993n, isTrigger: true },
  ]);
  expect(fetchMock.mock.calls.map(([url, init]) => [requestUrl(url), init?.body])).toEqual(
    (fallback ? [backendInfoUrl, HYPERLIQUID_INFO_URL] : [backendInfoUrl]).map((url) => [url, JSON.stringify(request)]),
  );
});

test('an error preparing the backend request stays local', async () => {
  const error = new TypeError('Client environment unavailable');
  jest.mocked(environment.getEnvironment).mockImplementationOnce(() => {
    throw error;
  });

  await expect(postHyperliquidInfo({ type: 'userAbstraction', user: ADDRESS }, READ)).rejects.toBe(error);
  expect(fetchMock).not.toHaveBeenCalled();
});

test('a rate-limited builder check reports every attempt without logging the wallet or builder', async () => {
  jest.useFakeTimers();
  try {
    fetchMock.mockResolvedValue(jsonResponse(null, 429)); // eslint-disable-line no-null/no-null
    const before = infoTotals();
    const read = postHyperliquidInfo(
      { type: 'maxBuilderFee', user: ADDRESS, builder: '0xdef' },
      { caller: 'needsPerpsBuilderApproval', source: 'public' },
    );
    const rejected = expect(read).rejects.toMatchObject({ statusCode: 429, attempts: 3 });
    await jest.advanceTimersByTimeAsync(5000);
    await rejected;
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(infoTotals()).toMatchObject({
      publicRequests: before.publicRequests + 3,
      publicBaseWeight: before.publicBaseWeight + 60,
      publicByCaller: { needsPerpsBuilderApproval: (before.publicByCaller.needsPerpsBuilderApproval ?? 0) + 3 },
      publicByType: { maxBuilderFee: (before.publicByType.maxBuilderFee ?? 0) + 3 },
      backendRequests: before.backendRequests,
      socketInfoPosts: before.socketInfoPosts,
    });
    const entry = getLogs().filter(({ message }) => message === 'Hyperliquid public /info').at(-1)!;
    expect(JSON.parse(entry.args[0])).toEqual({
      caller: 'needsPerpsBuilderApproval', type: 'maxBuilderFee', reason: 'socket-fallback',
      attempts: 3, status: 429, baseWeight: 60,
    });
  } finally {
    jest.useRealTimers();
  }
});

test('a failed public fallback ends the read after one request to each source', async () => {
  const before = infoTotals();
  fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Node unavailable' }, 503));
  fetchMock.mockRejectedValue(new TypeError('Load failed'));

  await expect(postHyperliquidInfo({ type: 'spotClearinghouseState', user: ADDRESS }, READ))
    .rejects.toThrow('Load failed');
  expect(fetchMock.mock.calls.map(([url]) => requestUrl(url))).toEqual([backendInfoUrl, HYPERLIQUID_INFO_URL]);
  const key = 'perpsGetPositions:spotClearinghouseState';
  expect(infoTotals()).toMatchObject({
    backendRequests: before.backendRequests + 1,
    backendByCallerAndType: { [key]: (before.backendByCallerAndType[key] ?? 0) + 1 },
    publicRequests: before.publicRequests + 1,
    publicByCallerAndType: { [key]: (before.publicByCallerAndType[key] ?? 0) + 1 },
  });
});

test.each([422, 500])('a backend %i is returned without a public request', async (status) => {
  fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Request refused' }, status));

  await expect(postHyperliquidInfo({ type: 'spotClearinghouseState', user: ADDRESS }, READ)).rejects.toMatchObject({
    statusCode: status,
  });
  expect(fetchMock.mock.calls.map(([url]) => requestUrl(url))).toEqual([backendInfoUrl]);
});

test('a clearinghouse without margin is refused', async () => {
  answerInfo(async (body) => {
    if (body.type === 'clearinghouseState') return await Promise.resolve({ assetPositions: [] });
    if (body.type === 'spotClearinghouseState') return await Promise.resolve({ balances: [] });
    if (body.type === 'userAbstraction') return await Promise.resolve({ abstraction: 'default' });
    if (body.type === 'meta') return await Promise.resolve({ collateralToken: 0 });
    return await Promise.resolve({});
  });

  await expect(readPositions(ADDRESS)).rejects.toThrow('PerpsIncompleteData');
});

test('overlapping position reads share one clearinghouse request per dex', async () => {
  let releaseXyz: (value: unknown) => void = () => undefined;
  const xyzGate = new Promise((resolve) => {
    releaseXyz = resolve;
  });
  const calls: Array<Record<string, unknown>> = [];
  answerInfo(async (body) => {
    calls.push(body);
    if (body.type === 'clearinghouseState' && body.dex === 'xyz') {
      await xyzGate;
      return clearinghouse('0');
    }
    if (body.type === 'clearinghouseState') return clearinghouse('0');
    if (body.type === 'meta') return { collateralToken: 0 };
    if (body.type === 'spotClearinghouseState') return { balances: [] };
    if (body.type === 'userAbstraction') return { abstraction: 'default' };
    return {};
  });

  const first = loadHyperliquidDexBooks(ADDRESS, READ);
  const second = loadHyperliquidDexBooks(ADDRESS, READ);
  await Promise.resolve();
  releaseXyz(undefined);
  const books = await first;

  expect(second).toBe(first);
  expect(await second).toBe(books);
  await fetchHyperliquidPositions(ADDRESS, books, READ);
  await fetchHyperliquidPositions(ADDRESS, books, READ);

  expect(calls.filter((call) => call.type === 'clearinghouseState')).toEqual([
    { type: 'clearinghouseState', user: ADDRESS },
    { type: 'clearinghouseState', user: ADDRESS, dex: 'flx' },
    { type: 'clearinghouseState', user: ADDRESS, dex: 'xyz' },
  ]);
});

test('a fresh snapshot after a close shares no books with a read before it whose catalogue failed', async () => {
  let isClosed = false;
  let requestXyz: () => void = () => undefined;
  const xyzRequested = new Promise<void>((resolve) => {
    requestXyz = resolve;
  });
  let releaseXyz: (value: unknown) => void = () => undefined;
  const xyzGate = new Promise((resolve) => {
    releaseXyz = resolve;
  });
  answerInfo(async (body) => {
    if (body.type === 'clearinghouseState' && body.dex === 'xyz' && !isClosed) {
      requestXyz();
      await xyzGate;
      return clearinghouse('0');
    }
    if (body.type === 'clearinghouseState') return clearinghouse('0', body.dex || isClosed ? [] : [BTC_POSITION]);
    if (body.type === 'meta') return { collateralToken: 0 };
    if (body.type === 'spotClearinghouseState') return { balances: [] };
    if (body.type === 'userAbstraction') return { abstraction: 'default' };
    return {};
  });
  jest.mocked(fetchStoredChainAccount).mockResolvedValue({
    type: 'mnemonic', byChain: { arbitrum: { address: ADDRESS } },
  } as any);
  const btc = {
    id: 'hyperliquid:hl:BTC', name: 'BTC', dex: '', szDecimals: 5, maxLeverage: 20,
    context: { markPx: '5000', prevDayPx: '5000' },
  } as unknown as ApiPerpsListedAsset;
  const accountId = '17004-mainnet';

  // The native book answers with the open position, another book is still loading, and the catalogue fails
  await expect(getPerpsAccountSnapshot(accountId, () => Promise.reject(new Error('catalogue')), 'portfolio'))
    .rejects.toThrow('catalogue');
  await xyzRequested;
  isClosed = true;

  const settled = getPerpsAccountSnapshot(accountId, () => Promise.resolve([btc]), 'fresh');
  releaseXyz(undefined);

  expect(await settled).toMatchObject({ positions: [], unavailableDexs: [], totalEquity: '0' });
});

test('merged books keep the native margin and every open position', () => {
  const native = clearinghouse('4', [BTC_POSITION]);
  const hip3 = clearinghouse('2', [{
    type: 'oneWay',
    position: {
      ...BTC_POSITION.position, coin: 'xyz:TSLA',
    },
  }]);
  const parsed = (state: ReturnType<typeof clearinghouse>) => ({
    assetPositions: state.assetPositions as never,
    crossMaintenanceMarginUsed: state.crossMaintenanceMarginUsed,
    crossMarginSummary: state.crossMarginSummary,
    marginSummary: state.marginSummary,
    time: state.time,
    withdrawable: state.withdrawable,
  });

  const state = buildHyperliquidPositions({
    address: ADDRESS,
    books: [
      { dex: '', isUsdcBook: true, state: parsed(native) },
      { dex: 'xyz', isUsdcBook: true, state: parsed(hip3) },
    ],
    spot: { balances: [{ coin: 'USDC', total: '1.500001', hold: '0.5000004' }] },
    abstraction: { abstraction: 'unifiedAccount' },
    firstTransferFeeUsdc: '0',
  });

  expect(state.withdrawable).toBe('4');
  expect(state.assetPositions.map(({ position }) => position.coin)).toEqual(['BTC', 'xyz:TSLA']);
  expect(state.abstractionMode).toBe('unifiedAccount');
  expect(state.spotUsdcAvailable).toBe('1');
  expect(state.spendableUsdcByDex).toEqual({ '': '1', xyz: '1' });
});
