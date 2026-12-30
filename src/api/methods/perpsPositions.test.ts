import type { ApiAccountAny, ApiPerpsPosition } from '../types';

import Deferred from '../../util/Deferred';
import { setIsAppFocused } from '../../util/focusAwareDelay';
import { fetchStoredChainAccount } from '../common/accounts';
import { callBackendGet } from '../common/backend';
import { postHyperliquidInfo } from '../common/hyperliquidInfo';
import { subscribeHyperliquid } from '../common/hyperliquidSocket';
import { getPerpsTradingAssets, refreshPerpsAssets } from '../common/perpsAssets';
import { MINUTE, SEC } from '../constants';
import { getEnvironment } from '../environment';
import { perpsGetAssets, readPerpsPositions as perpsGetPositions } from './perps';
import {
  initPerpsPositions,
  perpsRefreshPositions,
  requestPerpsPositionsRefresh,
  setupPerpsPositionsPolling,
  watchPerpsAccount,
} from './perpsPositions';
import { destroyPerpsTrading, perpsGetSnapshot, perpsWatchPrices } from './perpsTrading';

jest.mock('idb-keyval', () => ({ ...jest.requireActual('idb-keyval'), set: jest.fn() }));
jest.mock('../common/backend', () => ({ callBackendGet: jest.fn() }));
jest.mock('../common/hyperliquidInfo', () => ({
  ...jest.requireActual('../common/hyperliquidInfo'),
  postHyperliquidInfo: jest.fn(),
}));
jest.mock('../common/hyperliquidSocket', () => ({
  ...jest.requireActual('../common/hyperliquidSocket'),
  subscribeHyperliquid: jest.fn(), closeIdleHyperliquidSocket: jest.fn(),
}));
jest.mock('../environment', () => ({ getEnvironment: jest.fn() }));
jest.mock('../common/accounts', () => ({
  ...jest.requireActual('../common/accounts'),
  fetchStoredChainAccount: jest.fn(),
}));
jest.mock('../chains', () => {
  const chains = {
    arbitrum: {
      normalizeAddress: (address: string) => address.toLowerCase(),
    },
  };
  return { __esModule: true, chains, default: chains };
});
jest.mock('./perps', () => ({
  getPerpsWallet: jest.requireActual('./perps').getPerpsWallet,
  perpsGetAssets: jest.requireActual('./perps').perpsGetAssets,
  readPerpsPositions: jest.fn(),
  readPerpsUserFees: jest.fn(),
}));

const ADDRESS = '0x00000000000000000000000000000000000000aa';
const asset = {
  id: 'hyperliquid:hl:BTC', index: 0, wireAssetIndex: 0, name: 'BTC', symbol: 'BTC', dex: '', chain: 'hyperliquid',
  provider: 'hyperliquid', szDecimals: 5, maxLeverage: 40, context: { markPx: '100', prevDayPx: '100' },
};
const account = { type: 'mnemonic', byChain: { arbitrum: { address: ADDRESS } } } as unknown as ApiAccountAny;
const onUpdate = jest.fn();
let serial = 0;
let accountId: string;

function position(unrealizedPnl: string): ApiPerpsPosition {
  return {
    coin: 'BTC', entryPx: '100', liquidationPx: '50', leverage: { type: 'isolated', value: 2 },
    marginUsed: '55', positionValue: '110', returnOnEquity: '0.1', szi: '1', unrealizedPnl,
    maxTradeSzs: ['0', '0'],
  };
}

function respondWith(...positions: ApiPerpsPosition[]) {
  const assetPositions = positions.map((value) => ({ position: value, type: 'oneWay' }));
  jest.mocked(perpsGetPositions).mockResolvedValue({
    positionsByChain: {
      hyperliquid: {
        firstTransferFeeUsdc: '0', withdrawable: '10', spendableUsdcByDex: { '': '10', xyz: '0' }, assetPositions,
      },
    },
  } as any);
}

function makeBook(...positions: ApiPerpsPosition[]) {
  const summary = { accountValue: '0', totalNtlPos: '0', totalRawUsd: '0', totalMarginUsed: '0' };
  return {
    marginSummary: summary, crossMarginSummary: summary, crossMaintenanceMarginUsed: '0', withdrawable: '0',
    assetPositions: positions.map((value) => ({ type: 'oneWay', position: value })), time: 10,
  };
}

function serveBooks(readBook: (dex: unknown) => MaybePromise<ReturnType<typeof makeBook>>) {
  jest.mocked(perpsGetPositions).mockImplementation(jest.requireActual('./perps').readPerpsPositions);
  jest.mocked(postHyperliquidInfo).mockImplementation(({ type, dex }) => {
    if (type === 'clearinghouseState') return Promise.resolve(readBook(dex));
    if (type === 'spotClearinghouseState') return Promise.resolve({ balances: [] });
    if (type === 'userAbstraction') return Promise.resolve('default');
    if (type === 'meta') return Promise.resolve({ collateralToken: 0 });
    if (type === 'preTransferCheck') return Promise.resolve({ fee: '0' });
    throw new Error(`Unexpected request: ${String(type)}`);
  });
}

function publishedUpdates() {
  return onUpdate.mock.calls.map(([update]) => update).filter((update) => update.type === 'updatePerpsPositions');
}

beforeEach(async () => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  setIsAppFocused(true);
  accountId = `${++serial}-mainnet`;
  initPerpsPositions(onUpdate);
  jest.mocked(getEnvironment).mockReturnValue({ isIosApp: true } as any);
  jest.mocked(fetchStoredChainAccount).mockResolvedValue({ ...account, byChain: account.byChain } as any);
  jest.mocked(callBackendGet).mockResolvedValue({
    assetsByChain: { hyperliquid: [asset] }, sections: [], limitsByChain: {},
  });
  await refreshPerpsAssets('ru');
  respondWith(position('10'));
});

afterEach(() => {
  jest.useRealTimers();
});

test('publishes positive USDC at the withdrawal threshold without preparing a withdrawal', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue({
    positionsByChain: {
      hyperliquid: { firstTransferFeeUsdc: '0', spotUsdcAvailable: '0.25', withdrawable: '0', assetPositions: [] },
    },
  } as any);
  const snapshot = await perpsRefreshPositions(accountId);

  expect(snapshot.belowMinimumWithdrawalBalance).toBe('0.25');
  expect(snapshot.balanceWithdrawal).toBeUndefined();
});

test('a read is published only when something but its read time changed', async () => {
  await perpsRefreshPositions(accountId);
  jest.setSystemTime(Date.now() + 5 * SEC);
  await perpsRefreshPositions(accountId);
  expect(publishedUpdates()).toHaveLength(1);
  expect(publishedUpdates()[0]).toMatchObject({
    accountId, totalEquity: '55', totalPnl: '10', unavailableDexs: [],
    spendableUsdcByDex: { '': '10', xyz: '0' },
    balanceWithdrawal: { balance: '10', amount: '9.97', bridgeFee: '0.2', receiveAmount: '9.77' },
    positions: [{ id: `${accountId}/${asset.id}`, side: 'long' }],
  });

  respondWith(position('12'));
  await perpsRefreshPositions(accountId);
  expect(publishedUpdates()).toHaveLength(2);
  expect(publishedUpdates()[1]).toMatchObject({ accountId, totalPnl: '12' });
});

test('a catalogue without Hyperliquid cannot clear a position on a secondary book', async () => {
  const market = {
    ...asset, id: 'hyperliquid:xyz:TSLA', dex: 'xyz', name: 'xyz:TSLA', symbol: 'TSLA', wireAssetIndex: 110000,
  };
  const markets = { hyperliquid: [asset, market] };

  function replaceCatalogue(assetsByChain: Partial<typeof markets>) {
    jest.mocked(callBackendGet).mockResolvedValueOnce({
      assetsByChain, sections: [], limitsByChain: { hyperliquid: {} },
    });
    return perpsGetAssets('ru', { force: true });
  }

  let native = makeBook();
  let secondary = makeBook({ ...position('10'), coin: market.name });
  const open = { positions: [{ assetId: market.id }], totalEquity: '55', unavailableDexs: [] };
  const recovered = { ...open, totalEquity: '57' };
  serveBooks((dex) => (dex === 'xyz' ? secondary : native));

  await replaceCatalogue(markets);
  const watch = setupPerpsPositionsPolling(accountId, account)!;
  try {
    await jest.advanceTimersByTimeAsync(0);
    expect(publishedUpdates()).toMatchObject([open]);
    jest.mocked(subscribeHyperliquid).mockReturnValue(jest.fn());
    await perpsWatchPrices(true);
    const listener = jest.mocked(subscribeHyperliquid).mock.calls[0][1];
    const pushBooks = () => listener.onMessage({
      channel: 'allDexsClearinghouseState',
      data: { user: ADDRESS, clearinghouseStates: [['', native], ['xyz', secondary]] },
    });

    await replaceCatalogue({});
    await expect(perpsRefreshPositions(accountId)).rejects.toThrow('PerpsIncompleteData');
    pushBooks();
    listener.onMessage({ channel: 'spotState', data: { user: ADDRESS, spotState: { balances: [] } } });
    await jest.advanceTimersByTimeAsync(0);
    expect(publishedUpdates()).toMatchObject([open]);

    await replaceCatalogue(markets);
    secondary = makeBook({ ...position('12'), coin: market.name, marginUsed: '57' });
    pushBooks();
    await jest.advanceTimersByTimeAsync(0);
    expect(publishedUpdates()).toMatchObject([open, { ...recovered, streamExpiresAt: expect.any(Number) }]);
  } finally {
    await perpsWatchPrices(false);
    watch.stop();
  }

  await expect(perpsRefreshPositions(accountId)).resolves.toMatchObject(recovered);
  secondary = makeBook();
  await expect(perpsRefreshPositions(accountId)).resolves.toMatchObject({
    positions: [], totalEquity: '0', unavailableDexs: [],
  });
  expect(publishedUpdates().at(-1)).toMatchObject({ positions: [], unavailableDexs: [] });

  await replaceCatalogue({ hyperliquid: [] });
  native = makeBook(position('10'));
  await expect(perpsRefreshPositions(accountId)).resolves.toMatchObject({ positions: [], unavailableDexs: [''] });
});

test('positions are listed by their value, largest first', async () => {
  const eth = { ...asset, id: 'hyperliquid:hl:ETH', index: 1, wireAssetIndex: 1, name: 'ETH', symbol: 'ETH' };
  jest.mocked(callBackendGet).mockResolvedValue({
    assetsByChain: { hyperliquid: [asset, eth] }, sections: [], limitsByChain: {},
  });
  await refreshPerpsAssets();
  respondWith(position('10'), { ...position('40'), coin: 'ETH', marginUsed: '300' });

  const { positions } = await perpsRefreshPositions(accountId);

  expect(positions.map(({ assetId, equity }) => ({ assetId, equity }))).toEqual([
    { assetId: eth.id, equity: '300' },
    { assetId: asset.id, equity: '55' },
  ]);
});

test('a position near liquidation uses the position value without live prices', async () => {
  const { context: _context, ...market } = asset;
  jest.mocked(callBackendGet).mockResolvedValueOnce({
    assetsByChain: { hyperliquid: [market] }, sections: [], limitsByChain: {},
  });
  await getPerpsTradingAssets(0);
  respondWith({ ...position('-41'), positionValue: '59', marginUsed: '11' });

  const { positions } = await perpsRefreshPositions(accountId);
  expect(positions[0].isNearLiquidation).toBe(true);
  const snapshot = await perpsGetSnapshot(accountId, 'ru');
  expect(snapshot.positions[0].isNearLiquidation).toBe(true);
  expect(callBackendGet).toHaveBeenCalledTimes(2);
});

test('a withdrawal that empties the balance publishes the snapshot without its preview', async () => {
  await perpsRefreshPositions(accountId);
  jest.mocked(perpsGetPositions).mockResolvedValue({
    positionsByChain: {
      hyperliquid: {
        firstTransferFeeUsdc: '0',
        withdrawable: '0.03',
        spendableUsdcByDex: { '': '10', xyz: '0' },
        assetPositions: [{ position: position('10'), type: 'oneWay' }],
      },
    },
  } as any);
  await perpsRefreshPositions(accountId);
  expect(publishedUpdates()).toHaveLength(2);
  expect(publishedUpdates()[1].balanceWithdrawal).toBeUndefined();
});

test('a read that answers after a newer one neither publishes nor returns its older positions', async () => {
  let answerOlderRead: (() => void) | undefined;
  const olderResponse = await new Promise((resolve) => {
    respondWith(position('10'));
    resolve(jest.mocked(perpsGetPositions)({} as any, { caller: 'perpsRefreshPositions' }));
  });
  jest.mocked(perpsGetPositions).mockImplementationOnce(() => new Promise((resolve) => {
    answerOlderRead = () => resolve(olderResponse as any);
  }));
  const olderRead = perpsRefreshPositions(accountId);
  await jest.advanceTimersByTimeAsync(0);

  respondWith(position('12'));
  const newest = await perpsRefreshPositions(accountId);
  answerOlderRead!();

  expect(await olderRead).toBe(newest);
  expect(publishedUpdates()).toHaveLength(1);
  expect(publishedUpdates()[0]).toMatchObject({ accountId, totalPnl: '12' });
});

test('polling publishes the first read after activation, then reads at the focused cadence', async () => {
  await perpsRefreshPositions(accountId);
  const polling = setupPerpsPositionsPolling(accountId, account)!;
  await jest.advanceTimersByTimeAsync(0);
  expect(perpsGetPositions).toHaveBeenCalledTimes(2);
  expect(publishedUpdates()).toHaveLength(2);

  await jest.advanceTimersByTimeAsync(20 * SEC);
  expect(perpsGetPositions).toHaveBeenCalledTimes(3);
  expect(publishedUpdates()).toHaveLength(2);
  polling.stop();
});

test('the next poll after a failed direct refresh republishes unchanged positions once', async () => {
  let isOffline = false;
  serveBooks(() => (isOffline ? Promise.reject(new Error('offline')) : makeBook(position('10'))));
  const open = { accountId, positions: [{ assetId: asset.id }], totalEquity: '55', unavailableDexs: [] };
  const polling = setupPerpsPositionsPolling(accountId, account)!;
  try {
    await jest.advanceTimersByTimeAsync(0);
    expect(publishedUpdates()).toMatchObject([open]);

    isOffline = true;
    await expect(perpsRefreshPositions(accountId)).rejects.toThrow('offline');
    expect(publishedUpdates()).toHaveLength(1);

    isOffline = false;
    await jest.advanceTimersByTimeAsync(20 * SEC);
    expect(publishedUpdates()).toMatchObject([open, { ...open, timestamp: Date.now() }]);
    await jest.advanceTimersByTimeAsync(20 * SEC);
    expect(publishedUpdates()).toHaveLength(2);
  } finally {
    polling.stop();
  }
});

test('a late direct failure cannot repeat a newer positions update', async () => {
  let pnl = '10';
  serveBooks(() => makeBook(position(pnl)));
  const polling = setupPerpsPositionsPolling(accountId, account)!;
  try {
    await jest.advanceTimersByTimeAsync(0);
    const pending = new Deferred<never>();
    jest.mocked(fetchStoredChainAccount).mockReturnValueOnce(pending.promise);
    const direct = perpsRefreshPositions(accountId);
    pnl = '12';
    await jest.advanceTimersByTimeAsync(20 * SEC);
    expect(publishedUpdates()).toMatchObject([{ totalPnl: '10' }, { totalPnl: '12' }]);

    pending.reject(new Error('unavailable'));
    await expect(direct).rejects.toThrow('unavailable');
    await jest.advanceTimersByTimeAsync(20 * SEC);
    expect(publishedUpdates()).toHaveLength(2);
  } finally {
    polling.stop();
  }
});

test('a minute of failed reads reports positions unavailable once, and the next read publishes again', async () => {
  let isOffline = false;
  serveBooks(() => (isOffline ? Promise.reject(new Error('offline')) : makeBook(position('10'))));
  const unavailable = () => onUpdate.mock.calls.map(([update]) => update)
    .filter((update) => update.type === 'updatePerpsPositionsUnavailable');
  const polling = setupPerpsPositionsPolling(accountId, account)!;
  await jest.advanceTimersByTimeAsync(0);
  expect(publishedUpdates()).toHaveLength(1);

  isOffline = true;
  await jest.advanceTimersByTimeAsync(40 * SEC);
  expect(unavailable()).toHaveLength(0);
  await expect(perpsRefreshPositions(accountId)).rejects.toThrow('offline');
  await jest.advanceTimersByTimeAsync(40 * SEC);
  expect(unavailable()).toEqual([{ type: 'updatePerpsPositionsUnavailable', accountId }]);
  await jest.advanceTimersByTimeAsync(60 * SEC);
  expect(unavailable()).toHaveLength(1);

  isOffline = false;
  await jest.advanceTimersByTimeAsync(20 * SEC);
  expect(publishedUpdates()).toHaveLength(2);
  polling.stop();
});

test('while the app is idle, positions are read at the idle cadence', async () => {
  const polling = setupPerpsPositionsPolling(accountId, account)!;
  await jest.advanceTimersByTimeAsync(0);
  expect(perpsGetPositions).toHaveBeenCalledTimes(1);
  setIsAppFocused(false);

  await jest.advanceTimersByTimeAsync(MINUTE);
  expect(perpsGetPositions).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(5 * MINUTE);
  expect(perpsGetPositions).toHaveBeenCalledTimes(2);
  polling.stop();
});

test('an operation refreshes its active account right away and any other account once', async () => {
  const polling = setupPerpsPositionsPolling(accountId, account)!;
  await jest.advanceTimersByTimeAsync(0);
  respondWith(position('20'));

  await jest.advanceTimersByTimeAsync(2 * SEC);
  requestPerpsPositionsRefresh(accountId);
  await jest.advanceTimersByTimeAsync(0);
  expect(perpsGetPositions).toHaveBeenCalledTimes(2);
  expect(publishedUpdates().at(-1)).toMatchObject({ accountId, totalPnl: '20' });

  const other = `${++serial}-mainnet`;
  requestPerpsPositionsRefresh(other);
  await jest.advanceTimersByTimeAsync(0);
  expect(publishedUpdates().at(-1)).toMatchObject({ accountId: other });
  polling.stop();
});

test('clients without a positions screen and unsupported accounts do not poll', async () => {
  expect(setupPerpsPositionsPolling(`${++serial}-testnet`, account)).toBeUndefined();
  expect(setupPerpsPositionsPolling(accountId, { ...account, byChain: {} } as ApiAccountAny)).toBeUndefined();
  jest.mocked(getEnvironment).mockReturnValue({ isIosApp: false } as any);
  const stop = jest.fn();
  jest.mocked(subscribeHyperliquid).mockReturnValue(stop);
  const watch = setupPerpsPositionsPolling(accountId, account)!;
  expect(subscribeHyperliquid).not.toHaveBeenCalled();
  watchPerpsAccount(true);
  expect(subscribeHyperliquid).toHaveBeenCalledTimes(2);
  watchPerpsAccount(false);
  expect(stop).toHaveBeenCalledTimes(2);
  requestPerpsPositionsRefresh(accountId);
  await jest.advanceTimersByTimeAsync(MINUTE);
  expect(perpsGetPositions).not.toHaveBeenCalled();
  watch.stop();
});

test.each(['Classic', 'iOS', 'Android'])('%s receives live balances and positions', async (client) => {
  jest.mocked(getEnvironment).mockReturnValue({
    isIosApp: client === 'iOS', isAndroidApp: client === 'Android',
  } as any);
  jest.mocked(subscribeHyperliquid).mockReturnValue(jest.fn());
  jest.mocked(postHyperliquidInfo).mockImplementation(({ type }) =>
    Promise.resolve(type === 'userAbstraction' ? 'unifiedAccount' : { fee: '0' }));
  const watch = setupPerpsPositionsPolling(accountId, account)!;
  watchPerpsAccount(true);
  const listener = jest.mocked(subscribeHyperliquid).mock.calls[0][1];
  const spot = (total: string) => listener.onMessage({
    channel: 'spotState', data: { user: ADDRESS, spotState: { balances: [{ coin: 'USDC', total, hold: '2' }] } },
  });
  const summary = { accountValue: '10', totalNtlPos: '0', totalRawUsd: '10', totalMarginUsed: '0' };
  const book = (pnl: string) => ({
    marginSummary: summary, crossMarginSummary: summary, crossMaintenanceMarginUsed: '0',
    withdrawable: '10', assetPositions: [{ type: 'oneWay', position: position(pnl) }], time: 10,
  });
  const books = (pnl: string) => listener.onMessage({
    channel: 'allDexsClearinghouseState', data: { user: ADDRESS, clearinghouseStates: [['', book(pnl)]] },
  });

  try {
    // Let the iOS activation read finish before the first frame.
    await jest.advanceTimersByTimeAsync(0);
    onUpdate.mockClear();
    jest.mocked(perpsGetPositions).mockClear();
    const receivedAt = Date.now();
    books('10');
    spot('32');
    await jest.advanceTimersByTimeAsync(0);
    expect(publishedUpdates()).toMatchObject([{ accountId, totalPnl: '10', spendableUsdcByDex: { '': '30' } }]);

    await jest.advanceTimersByTimeAsync(5 * SEC);
    spot('42');
    await jest.advanceTimersByTimeAsync(0);
    expect(publishedUpdates().at(-1)).toMatchObject({
      timestamp: receivedAt, streamExpiresAt: receivedAt + 20 * SEC, spendableUsdcByDex: { '': '40' },
    });

    spot('42');
    await jest.advanceTimersByTimeAsync(0);
    expect(publishedUpdates()).toHaveLength(2);

    books('10');
    await jest.advanceTimersByTimeAsync(0);
    expect(publishedUpdates().at(-1)?.streamExpiresAt).toBe(receivedAt + 25 * SEC);

    listener.onDisconnect!();
    books('12');
    await jest.advanceTimersByTimeAsync(0);
    expect(publishedUpdates()).toHaveLength(3);
    spot('42');
    await jest.advanceTimersByTimeAsync(0);
    expect(publishedUpdates().at(-1)).toMatchObject({ totalPnl: '12' });

    // The bridge may discard the last frame if it arrives after its deadline.
    // The first fallback must publish the same account data again, then resume deduplication.
    jest.mocked(perpsGetPositions).mockResolvedValue({
      positionsByChain: {
        hyperliquid: {
          ...book('12'), abstractionMode: 'unifiedAccount', canSwitchToUnified: false,
          firstTransferFeeUsdc: '0', spotUsdcAvailable: '40', spendableUsdcByDex: { '': '40' },
        },
      },
    });
    const streamed = publishedUpdates().at(-1);
    const beforeFallback = publishedUpdates().length;

    // At the first tick the new pair is still fresh. At the second it has expired.
    jest.mocked(fetchStoredChainAccount).mockClear();
    await jest.advanceTimersByTimeAsync(15 * SEC);
    expect(fetchStoredChainAccount).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(20 * SEC);
    expect(perpsGetPositions).toHaveBeenCalledTimes(client === 'iOS' ? 1 : 0);

    if (client === 'iOS') {
      expect(publishedUpdates()).toHaveLength(beforeFallback + 1);
      expect(publishedUpdates().at(-1)).toEqual({ ...streamed, timestamp: Date.now(), streamExpiresAt: undefined });
      await jest.advanceTimersByTimeAsync(20 * SEC);
      expect(publishedUpdates()).toHaveLength(beforeFallback + 1);
    }

    const count = publishedUpdates().length;
    books('14');
    spot('52');
    watch.stop();
    await jest.advanceTimersByTimeAsync(0);
    expect(publishedUpdates()).toHaveLength(count);
  } finally {
    watchPerpsAccount(false);
    watch.stop();
  }
});

test('restarting account polling after SDK teardown waits for Futures to become visible again', () => {
  jest.mocked(getEnvironment).mockReturnValue({ isIosApp: false } as any);
  jest.mocked(subscribeHyperliquid).mockReturnValue(jest.fn());
  const first = setupPerpsPositionsPolling(accountId, account)!;
  watchPerpsAccount(true);
  expect(subscribeHyperliquid).toHaveBeenCalledTimes(2);
  first.stop();
  destroyPerpsTrading();

  jest.mocked(subscribeHyperliquid).mockClear();
  const reopened = setupPerpsPositionsPolling(accountId, account)!;
  try {
    expect(subscribeHyperliquid).not.toHaveBeenCalled();
    watchPerpsAccount(true);
    expect(subscribeHyperliquid).toHaveBeenCalledTimes(2);
  } finally {
    reopened.stop();
    destroyPerpsTrading();
  }
});
