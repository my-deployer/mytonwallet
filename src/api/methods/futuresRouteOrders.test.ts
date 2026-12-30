import { createHash } from 'node:crypto';

import type {
  ApiFuturesRouteOrderOperation, ApiFuturesRouteQuote, ApiOperationView, ApiPerpsOrderOperation, ApiUpdate,
} from '../types';
import type { PerpsOrderRouteHandoff } from './perpsTrading';

import { Big } from '../../lib/big.js';
import { fetchWithTimeout } from '../../util/fetch';
import chains from '../chains';
import { fetchStoredAccount } from '../common/accounts';
import { callBackendPost } from '../common/backend';
import { ApiServerError } from '../errors';
import { futuresRouteOrderEstimate, futuresRouteOrderStart } from './futuresRouteOrders';
import {
  destroyOperations, initOperations, operationsDismiss, operationsGetAll, operationsResume,
} from './operations';
import {
  executePerpsRouteOrder, perpsPrepareOrder, reservePerpsRouteOrder, resumePerpsOrder,
} from './perpsTrading';
import { swapBuildTransfer, swapEstimate, swapSubmit } from './swap';

jest.mock('./swap', () => ({
  prepareDexSendPath: jest.fn((_accountId: string, estimate: unknown) => Promise.resolve({
    chain: 'ton', needsBatch: false, estimate,
  })),
  swapBuildTransfer: jest.fn(),
  swapCexCreateTransaction: jest.fn(),
  swapCexSubmit: jest.fn(),
  swapEstimate: jest.fn(),
  swapSubmit: jest.fn(),
}));
jest.mock('./perpsTrading', () => ({
  reservePerpsRouteOrder: jest.fn(),
  perpsPrepareOrder: jest.fn(),
  executePerpsRouteOrder: jest.fn(),
  isPerpsOrderSigning: () => false,
  releaseDismissedPerpsOrder: jest.fn(),
  resumePerpsOrder: jest.fn(),
}));
jest.mock('./perps', () => ({
  PERPS_ROUTE_OWNER_UNPROVEN: 'PerpsRouteOwnerUnproven',
  getPerpsWallet: () => Promise.resolve({ address: '0xFutures' }),
  perpsGetDepositAssets: () => Promise.resolve([
    // Listed with no contract as the coin is, and before it: the order deposits the coin the user confirmed all the same
    { tokenId: 'ton:short', symbol: 'SHORT', decimals: 9, blockchain: 'ton', priceUsd: 5, sources: ['relay'] },
    { tokenId: 'ton:native', symbol: 'TON', decimals: 9, blockchain: 'ton', priceUsd: 2, sources: ['relay'] },
    { tokenId: 'ton:usdt', symbol: 'USDT', decimals: 6, blockchain: 'ton', contract: 'EQusdt', priceUsd: 1 },
  ]),
}));
jest.mock('./other', () => ({ getBackendAuthToken: () => Promise.resolve('auth-token') }));
jest.mock('./transfer', () => ({ checkTransactionDraft: jest.fn() }));
jest.mock('../../util/fetch', () => ({ fetchWithTimeout: jest.fn() }));
jest.mock('../common/backend', () => ({ getBackendHeaders: () => ({}), callBackendPost: jest.fn() }));
jest.mock('../common/accounts', () => ({ fetchStoredAccount: jest.fn() }));
jest.mock('../common/cache', () => ({
  getBackendConfigCache: () => Promise.resolve({}),
  getIsFuturesAvailable: () => true,
}));
jest.mock('../common/perpsUsageReports', () => ({ reportPerpsOrder: jest.fn() }));
jest.mock('../chains', () => {
  const chains = { ton: { getWalletBalance: jest.fn() } };
  return { __esModule: true, chains, default: chains };
});
jest.mock('../transport', () => ({ isBackendTransportEnabled: () => false }));
jest.mock('../common/tokens', () => ({
  getTokenByAddress: () => undefined,
  getTokenById: (tokenId: string) => ({
    [DUST]: { symbol: 'DUST', decimals: 9, tokenAddress: 'EQdust', chain: 'ton' },
    'ton:native': { symbol: 'TON', decimals: 9, chain: 'ton' },
  })[tokenId],
}));

let saved: Record<string, any>;
const mockStorage = {
  getItem: jest.fn((key: string) => Promise.resolve(saved[key])),
  setItem: jest.fn((key: string, value: unknown) => {
    saved[key] = value;
    return Promise.resolve();
  }),
  removeItem: jest.fn((key: string) => {
    delete saved[key];
    return Promise.resolve();
  }),
};
jest.mock('../storages', () => ({ ...jest.requireActual('../storages'), getCurrentStorage: () => mockStorage }));

const NOW = 1793700000000;
const accountId = '0-mainnet';
const DUST = 'ton:EQBlqsm144Dq6SjbPI4jjZvA1hqTIP3CvHovbIfW_t-SCALE';
const BTC = 'hyperliquid:hl:BTC';
const ADDRESSES = { ton: 'EQton', ethereum: '0xFutures' };
const BUILD = { id: 'swap-1', chain: 'ton', transfers: [{ toAddress: 'EQrouter', amount: '1', payload: '' }] };
const ORDER = { assetId: BTC, side: 'long' as const, leverage: 5, price: '100000', minAmount: '10' };

/**
 * 1000 DUST quoted at 20 TON on a DEX, of which 0.5 TON stays for the gas of the deposit. Of the 5% of slippage the
 * deposit takes 1%, so the order gets at least 95/99 of the 19.5 TON left
 */
const quote: ApiFuturesRouteQuote = {
  routeId: '11111111-2222-4333-8444-555555555555',
  expiresAt: NOW + 120_000,
  fromAmount: '1000',
  toAmount: '20',
  toMinAmount: '19.212121213',
  impact: 0.2,
  networkFeeByChain: { ton: '0.3' },
  gasReserves: { ton: '0.5' },
  slippage: 5,
  hops: [{ from: DUST, to: 'ton:native', estimate: dexEstimate('1000'), gasReserve: '0.5' }],
  spendAmount: '19.5',
  spendMinAmount: '18.712121213',
};

/** 5 TON before the swap, which then delivers 19.9 and takes 0.2 of gas */
const TON_BEFORE = 5_000_000_000n;
let tonAfter: bigint;
let views: Map<string, ApiOperationView>;
/** What the order of the operations a test starts does, as the backend's view tells it: absent for an open */
let viewOrderKind: 'increase' | undefined;
let viewOrderSide: 'long' | 'short';
let secretHashes: Map<string, string>;
const updates: ApiUpdate[] = [];
/** How the run of the open the app starts ends, which a test settles: with the error it failed with, or none */
let handoffs: (PerpsOrderRouteHandoff & { operationId: string; settle: (error?: string | Error) => void })[];

function dexEstimate(fromAmount: string, toAmount = '20', toMinAmount = '19') {
  return {
    route: 'dex' as const, from: DUST, to: 'ton:native', fromAmount, toAmount, toMinAmount, impact: 0.1,
    dexRouterLabel: 'stonfi' as never, dieselStatus: 'not-available' as const, networkFee: '0.3', realNetworkFee: '0.2',
    swapFee: '0.1', swapFeePercent: 0.1, ourFee: '0.875', ourFeePercent: 0.875,
  };
}

/** The DEX quotes the swap at `toAmount` now, and holds the slippage asked for */
function quoteSwapAt(toAmount: string) {
  jest.mocked(swapEstimate).mockImplementation((_accountId, { fromAmount, slippage }) => Promise.resolve(
    dexEstimate(fromAmount!, toAmount, Big(toAmount).times(100 - slippage!).div(100).toFixed()),
  ));
}

function respond(status: number, body: unknown) {
  return Promise.resolve({ status, json: () => Promise.resolve(body) } as Response);
}

/** The backend's view: steps by state, and what the swap left for the order once it delivered */
function setView(
  id: string, steps: Record<string, string>, fields: Partial<ApiOperationView> = {}, orderFromAmount?: string,
) {
  jest.setSystemTime(Date.now() + 1);
  if (orderFromAmount) jest.mocked(chains.ton.getWalletBalance).mockResolvedValue(tonAfter);
  views.set(id, {
    id, kind: 'futuresRouteOrder', state: 'running', createdAt: NOW, updatedAt: Date.now(),
    steps: ['hop1', 'hop1Result', 'open'].map((step) => ({
      id: step, actor: step.endsWith('Result') ? 'backend' : 'client', state: steps[step] ?? 'pending',
    })) as ApiOperationView['steps'],
    data: {
      route: {
        from: DUST, to: 'ton:native', fromAmount: '1000', toAmount: '20', toMinAmount: '19.212121213', slippage: 5,
      },
      addresses: ADDRESSES,
      hops: [{
        from: DUST, to: 'ton:native', fromChain: 'ton', toChain: 'ton', toDecimals: 9, isToNative: true,
        quotedFromAmount: '1000', quotedToAmount: '20', quotedToMinAmount: '19.8', gasReserve: '0.5',
        fromAmount: '1000', ...(orderFromAmount && { toAmount: '19.9' }),
      }],
      order: {
        ...(viewOrderKind && { kind: viewOrderKind }),
        chain: 'hyperliquid', address: '0xFutures', asset: BTC, side: viewOrderSide, leverage: 5, price: '100000',
        maxPriceMove: 0.05, from: 'ton:native', fromChain: 'ton',
        ...(orderFromAmount && { fromAmount: orderFromAmount }),
      },
    },
    ...fields,
  });
}

function routeOperationsBackend(url: string | URL, body: AnyLiteral) {
  const path = new URL(String(url)).pathname;
  const isAuthorized = (id: string, secret: string) => (
    secretHashes.get(id) === createHash('sha256').update(secret).digest('hex')
  );
  if (path === '/operations/read') {
    return respond(200, { operations: body.items
      .filter(({ id, secret }: { id: string; secret: string }) => isAuthorized(id, secret))
      .map(({ id }: { id: string }) => views.get(id)) });
  }
  if (!isAuthorized(body.id, body.secret)) return respond(404, { error: 'NOT_FOUND' });
  if (path === '/operations/report') return respond(200, { ok: true });
  if (path === '/operations/cancel') {
    return respond(200, { operation: { ...views.get(body.id), state: 'cancelled', updatedAt: Date.now() + 1 } });
  }
  return respond(404, { error: 'NOT_FOUND' });
}

function getReportedEvents() {
  return jest.mocked(fetchWithTimeout).mock.calls
    .filter(([url]) => new URL(String(url)).pathname === '/operations/report')
    .map(([, init]) => JSON.parse(init!.body as string).event);
}

function getKeptAttempt(id: string) {
  return saved.longOperations?.[id]?.local.attempts?.open;
}

function getLastReported(id: string) {
  return updates.flatMap((update) => (update.type === 'updateOperations' ? update.operations : []))
    .filter((operation) => operation.id === id && operation.kind === 'futuresRouteOrder')
    .at(-1) as ApiFuturesRouteOrderOperation | undefined;
}

function summarize(operation: ApiFuturesRouteOrderOperation | undefined) {
  return operation && {
    id: operation.id, state: operation.state, steps: operation.steps.map(({ id, state }) => `${id}:${state}`),
  };
}

/** Starts the operation, whose swap goes at once and is claimed by its build */
async function start(terms: Partial<Parameters<typeof futuresRouteOrderStart>[3]> = {}) {
  jest.mocked(chains.ton.getWalletBalance).mockResolvedValue(TON_BEFORE);
  const operation = await futuresRouteOrderStart(accountId, 'authorization', quote, { ...ORDER, ...terms });
  await jest.advanceTimersByTimeAsync(0);
  return operation.id;
}

/** Starts an operation whose order adds to the open position, which the backend's view then tells so */
function startIncrease(terms: Partial<Parameters<typeof futuresRouteOrderStart>[3]> = {}) {
  viewOrderKind = 'increase';
  return start({ kind: 'increase', ...terms });
}

/** The swap delivered 19.9 TON, and the next read carries the order ready with 19.4 TON to spend */
async function deliverSwap(id: string, orderFromAmount = '19.4') {
  setView(id, { hop1: 'done', hop1Result: 'done', open: 'ready' }, {}, orderFromAmount);
  await jest.advanceTimersByTimeAsync(3000);
}

/** The order record the open keeps of its own from before it signs, as `perpsTrading` writes it */
function buildOrderRecord(
  id: string, routeId: string, patch: Partial<ApiPerpsOrderOperation> = {},
): ApiPerpsOrderOperation {
  return {
    id, kind: 'perpsOrder', accountId, state: 'running', createdAt: NOW + 5000, updatedAt: NOW + 5000,
    steps: [{ id: 'deposit', state: 'running' }, { id: 'trade', state: 'pending' }],
    order: {
      kind: 'open', assetId: BTC, side: 'long', leverage: 5, address: '0xFutures', amount: '38.5',
      deposit: { tokenId: 'ton:native', symbol: 'TON', amount: '19.4' },
      route: {
        operationId: routeId, from: { tokenId: DUST, symbol: 'DUST' }, to: { tokenId: 'ton:native', symbol: 'TON' },
        fromAmount: '1000', toAmount: '20', toMinAmount: '19.212121213', receivedAmount: '19.9', price: '100000',
        createdAt: NOW,
      },
    },
    ...patch,
  };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['queueMicrotask'] });
  jest.clearAllMocks();
  saved = {};
  tonAfter = 24_700_000_000n;
  jest.mocked(chains.ton.getWalletBalance).mockResolvedValue(TON_BEFORE);
  updates.length = 0;
  views = new Map();
  viewOrderKind = undefined;
  viewOrderSide = 'long';
  secretHashes = new Map();
  handoffs = [];
  jest.mocked(fetchStoredAccount).mockResolvedValue(
    { type: 'bip39', byChain: { ton: { address: 'EQton' }, ethereum: { address: '0xFutures' } } } as never,
  );
  jest.mocked(fetchWithTimeout).mockImplementation((url, init) => (
    routeOperationsBackend(url, JSON.parse(init!.body as string))
  ));
  jest.mocked(callBackendPost).mockImplementation((path, body) => {
    if (path === '/perps/route/start') {
      secretHashes.set(body.operation.id, body.operation.secretHash);
      setView(body.operation.id, { hop1: 'ready' });
      return Promise.resolve({ operation: views.get(body.operation.id) });
    }
    return Promise.resolve(quote);
  });
  quoteSwapAt('20');
  jest.mocked(swapBuildTransfer).mockImplementation((_accountId, _token, _request, claim) => {
    setView(claim!.id, { hop1: 'submitted', hop1Result: 'running' });
    return Promise.resolve(BUILD as never);
  });
  jest.mocked(swapSubmit).mockResolvedValue({ activityId: 'activity', swapId: 'swap-1' });
  jest.mocked(reservePerpsRouteOrder).mockResolvedValue({ price: '100000', release: () => {} });
  // The open is prepared at the reviewed price, and its run ends as the test settles it
  jest.mocked(perpsPrepareOrder).mockResolvedValue(
    { id: 'quote-1', referencePrice: '100000', markPrice: '100000', paymentAmount: '38', openFromSwap: {} } as never,
  );
  jest.mocked(executePerpsRouteOrder).mockImplementation((_accountId, _token, _quoteId, operationId, handoff) => (
    new Promise((resolve) => {
      handoffs.push({
        ...handoff,
        operationId,
        // A run that failed tells its error before it answers the operation that keeps the message
        settle: (error) => {
          const failure = typeof error === 'string' ? new Error(error) : error;
          if (failure) handoff.onFailed(failure);
          resolve({ id: operationId, state: failure ? 'failed' : 'running', error: failure?.message } as never);
        },
      });
    })
  ));
  initOperations((update) => updates.push(update));
});

afterEach(() => {
  destroyOperations();
  jest.useRealTimers();
});

describe('futuresRouteOrderEstimate', () => {
  it('asks for the swap of the token with the wallet\'s addresses and native coins', async () => {
    const result = await futuresRouteOrderEstimate(accountId, {
      from: DUST, fromAmount: '1000', slippage: 5, nativeBalances: { ton: '0.2' },
    });

    expect(callBackendPost).toHaveBeenCalledWith('/perps/route/estimate', expect.objectContaining({
      from: DUST, fromAmount: '1000', slippage: 5, historyAddress: 'EQton', addresses: ADDRESSES,
      nativeBalances: { ton: '0.2' },
    }), { isAllowBadRequest: true });
    expect(result).toEqual(quote);
  });

  it('answers the refusal of the backend as it came', async () => {
    jest.mocked(callBackendPost).mockResolvedValueOnce({ error: 'Too small amount' });

    expect(await futuresRouteOrderEstimate(accountId, { from: DUST, fromAmount: '1', slippage: 1 }))
      .toEqual({ error: 'Too small amount' });
  });

  it.each([
    ['of another token', { hops: [{ ...quote.hops[0], from: 'ton:other' }] }],
    ['to a token that is not the native coin', { hops: [{ ...quote.hops[0], to: 'ton:other' }] }],
    ['of more than asked', { fromAmount: '1001' }],
    ['with a negative gas reserve', { hops: [{ ...quote.hops[0], gasReserve: '-1' }] }],
    ['whose gas reserve takes all it delivers', { hops: [{ ...quote.hops[0], gasReserve: '20' }] }],
  ])('offers no swap %s', async (_, change) => {
    jest.mocked(callBackendPost).mockResolvedValueOnce({ ...quote, ...change });

    expect(await futuresRouteOrderEstimate(accountId, { from: DUST, fromAmount: '1000', slippage: 5 }))
      .toEqual({ error: 'Pair not found' });
  });

  it('counts one slippage off the swap and the deposit, whatever the backend counted', async () => {
    // Its own slippage for each: 5% twice for the swap, and what is left of that for the deposit
    jest.mocked(callBackendPost).mockResolvedValueOnce({ ...quote, toMinAmount: '18.05', spendMinAmount: '17.55' });

    expect(await futuresRouteOrderEstimate(accountId, { from: DUST, fromAmount: '1000', slippage: 5 }))
      .toEqual(quote);
    // The deposit of 18.712121213 TON credits the worth of 18.525 at least, which is 95% of 19.5
    expect(Number(quote.spendMinAmount) * 0.99).toBeCloseTo(18.525, 8);
  });

  it('offers no swap with a slippage the deposit takes whole', async () => {
    expect(await futuresRouteOrderEstimate(accountId, { from: DUST, fromAmount: '1000', slippage: 1 }))
      .toEqual({ error: 'Pair not found' });
  });

  it('holds what the order spends to what the swap is held to', async () => {
    jest.mocked(callBackendPost).mockResolvedValueOnce({
      ...quote, toAmount: '40', toMinAmount: '39', spendAmount: '39.5', spendMinAmount: '38.5',
    });

    expect(await futuresRouteOrderEstimate(accountId, { from: DUST, fromAmount: '1000', slippage: 5 }))
      .toEqual(quote);
  });

  it('offers nothing to a wallet that needs the user for each signature, and asks nothing', async () => {
    jest.mocked(fetchStoredAccount).mockResolvedValue(
      { type: 'ledger', byChain: { ton: { address: 'EQton' } } } as never,
    );

    expect(await futuresRouteOrderEstimate(accountId, { from: DUST, fromAmount: '1000', slippage: 5 }))
      .toEqual({ error: 'Pair not found' });
    expect(callBackendPost).not.toHaveBeenCalled();
  });
});

describe('futuresRouteOrderStart', () => {
  it('starts the operation with the order the user confirmed and the review tolerance of its price', async () => {
    const operation = await futuresRouteOrderStart(accountId, 'authorization', quote, ORDER);

    expect(callBackendPost).toHaveBeenCalledWith('/perps/route/start', {
      routeId: quote.routeId,
      historyAddress: 'EQton',
      order: {
        kind: 'open', chain: 'hyperliquid', address: '0xFutures', asset: BTC, side: 'long', leverage: 5,
        price: '100000', maxPriceMove: 0.05,
      },
      operation: { id: operation.id, secretHash: secretHashes.get(operation.id) },
    }, expect.objectContaining({ authToken: 'auth-token' }));
    expect(operation).toMatchObject({
      kind: 'futuresRouteOrder',
      state: 'running',
      steps: [{ id: 'swap', state: 'running' }, { id: 'deposit', state: 'pending' }, { id: 'trade', state: 'pending' }],
      route: {
        from: { tokenId: DUST, symbol: 'DUST' }, to: { tokenId: 'ton:native', symbol: 'TON' }, fromAmount: '1000',
        toAmount: '20', toMinAmount: '19.212121213',
      },
      order: { kind: 'open', assetId: BTC, side: 'long', leverage: 5, price: '100000' },
    });
  });

  it('sends the swap as the hop of a swap route, claimed by its build', async () => {
    const id = await start();

    expect(swapBuildTransfer).toHaveBeenCalledWith(
      accountId, 'authorization', expect.objectContaining({ from: DUST, to: 'ton:native', fromAmount: '1000' }),
      expect.objectContaining({ id, step: 'hop1' }),
    );
    expect(swapSubmit).toHaveBeenCalledTimes(1);
    expect(perpsPrepareOrder).not.toHaveBeenCalled();
  });

  it('refuses a quote that expired, and starts nothing', async () => {
    await expect(futuresRouteOrderStart(accountId, 'authorization', { ...quote, expiresAt: NOW - 1 }, ORDER))
      .rejects.toThrow('The quote has expired');
    expect(callBackendPost).not.toHaveBeenCalled();
  });

  it.each([undefined, '', '0'])('swaps nothing for an order whose least deposit is %p', async (minAmount) => {
    await expect(futuresRouteOrderStart(accountId, 'authorization', quote, { ...ORDER, minAmount }))
      .rejects.toThrow('PerpsReviewChanged');
    expect(callBackendPost).not.toHaveBeenCalled();
    expect(swapBuildTransfer).not.toHaveBeenCalled();
  });

  it('swaps nothing for an order that could not be sent after the swap', async () => {
    jest.mocked(reservePerpsRouteOrder).mockRejectedValueOnce(new Error('PerpsPositionChanged'));

    await expect(futuresRouteOrderStart(accountId, 'authorization', quote, { ...ORDER, kind: 'increase' }))
      .rejects.toThrow('PerpsPositionChanged');
    expect(reservePerpsRouteOrder).toHaveBeenCalledWith(accountId, { ...ORDER, kind: 'increase' });
    expect(callBackendPost).not.toHaveBeenCalled();
    expect(swapBuildTransfer).not.toHaveBeenCalled();
  });

  it('swaps nothing where the market is past the slippage already, and gives the market back', async () => {
    const release = jest.fn();
    jest.mocked(reservePerpsRouteOrder).mockResolvedValueOnce({ price: '101000', release });

    await expect(futuresRouteOrderStart(accountId, 'authorization', quote, { ...ORDER, slippage: 0.01 }))
      .rejects.toThrow('PerpsReviewChanged');
    expect(callBackendPost).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('holds the market until the operation is recorded', async () => {
    let recorded: number | undefined;
    const release = jest.fn(() => {
      recorded = Object.keys(saved.longOperations ?? {}).length;
    });
    jest.mocked(reservePerpsRouteOrder).mockResolvedValueOnce({ price: '100000', release });

    await futuresRouteOrderStart(accountId, 'authorization', quote, ORDER);

    expect(recorded).toBe(1);
  });
});

describe('the swap before the order', () => {
  it('is sent with the slippage the deposit does not take', async () => {
    await start();

    // 19.212121213 of 20 TON is 3.94% less
    expect(jest.mocked(swapBuildTransfer).mock.calls.map(([, , request]) => request)).toEqual([
      expect.objectContaining({ slippage: 3.83, toMinAmount: '19.234' }),
    ]);
  });

  it('is not sent once its price leaves the deposit less than its part', async () => {
    quoteSwapAt('19.21');
    await start();

    expect(swapBuildTransfer).not.toHaveBeenCalled();
    expect(getReportedEvents()).toEqual([expect.objectContaining({
      type: 'stepFailed', step: 'hop1', code: 'price_moved',
    })]);
  });

  it.each([
    ['with', '34.749'], ['without', undefined],
  ])('goes as it was confirmed in an operation that gave the swap a slippage of its own, %s a least deposit', async (
    _, minAmount,
  ) => {
    jest.mocked(swapEstimate).mockRejectedValueOnce(new Error('Failed to fetch'));
    const id = await start();
    // A record an earlier version kept
    const { local } = saved.longOperations[id];
    local.route.toMinAmount = '18.05';
    delete local.confirmed.hops[0].floor;
    local.order.minAmount = minAmount;
    quoteSwapAt('19.21');
    await jest.advanceTimersByTimeAsync(10_000);

    expect(jest.mocked(swapBuildTransfer).mock.calls.map(([, , request]) => request)).toEqual([
      expect.objectContaining({ slippage: 5, toMinAmount: '18.2495' }),
    ]);

    // Less than a new operation lets the order spend, and enough for the least this one was confirmed with
    jest.mocked(perpsPrepareOrder).mockResolvedValue(
      { id: 'quote-1', referencePrice: '100000', paymentAmount: '34.749', openFromSwap: {} } as never,
    );
    await deliverSwap(id, '17.55');

    expect(handoffs).toHaveLength(1);
    expect(getReportedEvents()).toEqual([]);
  });
});

describe('the order', () => {
  it('opens for exactly what the swap left of the native coin, with a build that claims it', async () => {
    const id = await start();

    await deliverSwap(id);

    // 19.4 TON at 2 dollars each
    expect(perpsPrepareOrder).toHaveBeenCalledWith(accountId, {
      assetId: BTC, side: 'long', leverage: 5, amountIncludesFees: true, amount: '38.8',
      depositFrom: {
        tokenId: 'ton:native', symbol: 'TON', decimals: 9, blockchain: 'ton', priceUsd: 2, exactAmount: '19.4',
      },
    });
    expect(handoffs).toHaveLength(1);
    const [{ operationId, claim, route }] = handoffs;
    expect(executePerpsRouteOrder).toHaveBeenCalledWith(accountId, 'authorization', 'quote-1', operationId,
      expect.anything());
    // The attempt, kept before the build, is what claims the order and names its record
    expect(claim).toEqual({ id, step: 'open', attemptId: operationId });
    expect(getKeptAttempt(id)).toMatchObject({ attemptId: operationId });
    expect(route).toEqual({
      operationId: id, from: { tokenId: DUST, symbol: 'DUST' }, to: { tokenId: 'ton:native', symbol: 'TON' },
      fromAmount: '1000', toAmount: '20', toMinAmount: '19.212121213', receivedAmount: '19.9', price: '100000',
      createdAt: NOW,
    });
  });

  it('adds to the open position for exactly what the swap left, when it was confirmed as an increase', async () => {
    const id = await startIncrease();
    // The increase is prepared for the side the position has, and for the 19.4 TON as an exact amount
    jest.mocked(perpsPrepareOrder).mockResolvedValue({
      id: 'quote-1', side: 'long', referencePrice: '100000', paymentAmount: '38',
      increaseFromSwap: { originAmount: '19.4' },
    } as never);

    await deliverSwap(id);

    expect(callBackendPost).toHaveBeenCalledWith('/perps/route/start', expect.objectContaining({
      order: expect.objectContaining({ kind: 'increase', side: 'long', leverage: 5 }),
    }), expect.anything());
    expect(perpsPrepareOrder).toHaveBeenCalledWith(accountId, {
      assetId: BTC, side: 'long', leverage: 5, editing: true, amount: '38.8',
      depositFrom: {
        tokenId: 'ton:native', symbol: 'TON', decimals: 9, blockchain: 'ton', priceUsd: 2, exactAmount: '19.4',
      },
    });
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0].claim).toEqual({ id, step: 'open', attemptId: handoffs[0].operationId });
    expect(getLastReported(id)?.order).toMatchObject({ kind: 'increase', fromAmount: '19.4' });
  });

  it.each([
    ['a position that turned to the other side', { side: 'short' }],
    ['an order prepared for no exact amount of the coin', { increaseFromSwap: {} }],
    ['an open in place of the increase', { increaseFromSwap: undefined, openFromSwap: {} }],
  ])('does not add to %s', async (_, change) => {
    const id = await startIncrease();
    jest.mocked(perpsPrepareOrder).mockResolvedValue({
      id: 'quote-1', side: 'long', referencePrice: '100000', paymentAmount: '38',
      increaseFromSwap: { originAmount: '19.4' }, ...change,
    } as never);

    await deliverSwap(id);

    expect(executePerpsRouteOrder).not.toHaveBeenCalled();
    expect(getReportedEvents()).toEqual([expect.objectContaining({
      type: 'stepFailed', step: 'open', code: 'open_not_sent',
    })]);
  });

  it.each([
    ['got smaller than its review showed', { previousSize: '0.01' }, '0.02', '0.009', false],
    ['got smaller than at the start', {}, '0.01', '0.009', false],
    ['stayed the same', { previousSize: '0.01' }, '0.01', '0.010', true],
    ['grew', { previousSize: '0.01' }, '0.01', '0.02', true],
  ])('adds to a position only while it is not smaller: it %s', async (_, terms, positionSize, previousSize, isSent) => {
    jest.mocked(reservePerpsRouteOrder).mockResolvedValue({ price: '100000', positionSize, release: () => {} });
    const id = await startIncrease(terms);
    jest.mocked(perpsPrepareOrder).mockResolvedValue({
      id: 'quote-1', side: 'long', referencePrice: '100000', paymentAmount: '38', previousSize,
      increaseFromSwap: { originAmount: '19.4' },
    } as never);

    await deliverSwap(id);

    expect(handoffs).toHaveLength(isSent ? 1 : 0);
    if (!isSent) {
      expect(getReportedEvents()).toEqual([expect.objectContaining({ step: 'open', code: 'open_not_sent' })]);
    }
  });

  it('is not sent when its deposit credits less than the review promised, and the coin stays in the wallet',
    async () => {
      // The review showed no less than 38 USDC; by the time the swap delivered, the coin buys 37.99
      const id = await start({ minAmount: '38' });
      jest.mocked(perpsPrepareOrder).mockResolvedValue(
        { id: 'quote-1', referencePrice: '100000', paymentAmount: '37.99', openFromSwap: {} } as never,
      );

      await deliverSwap(id);

      expect(executePerpsRouteOrder).not.toHaveBeenCalled();
      expect(getReportedEvents()).toEqual([expect.objectContaining({
        type: 'stepFailed', step: 'open', code: 'price_moved',
      })]);
    });

  it('is sent when its deposit credits what the review promised', async () => {
    const id = await start({ minAmount: '38' });
    jest.mocked(perpsPrepareOrder).mockResolvedValue(
      { id: 'quote-1', referencePrice: '100000', paymentAmount: '38', openFromSwap: {} } as never,
    );

    await deliverSwap(id);

    expect(handoffs).toHaveLength(1);
    expect(getReportedEvents()).toEqual([]);
  });

  it('spends no more than the confirmed swap could deliver, whatever the view gives the order', async () => {
    const id = await start();

    // 20 TON quoted with 5% of slippage: at most 22 TON, though 25 arrived
    tonAfter = 30_000_000_000n;
    await deliverSwap(id, '30');

    expect(jest.mocked(perpsPrepareOrder).mock.calls[0][1])
      .toMatchObject({ amount: '44', depositFrom: { exactAmount: '22' } });
  });

  it('spends no more than arrived in the wallet, whatever the quote and the view say', async () => {
    const large = {
      ...quote, toAmount: '1000', hops: [{ ...quote.hops[0], estimate: { ...dexEstimate('1000'), toAmount: '1000' } }],
    };
    const { id } = await futuresRouteOrderStart(accountId, 'authorization', large, ORDER);
    await jest.advanceTimersByTimeAsync(0);

    // 19.7 TON more in the wallet, and the 0.2 of the fee
    await deliverSwap(id, '1000');

    expect(jest.mocked(perpsPrepareOrder).mock.calls[0][1]).toMatchObject({ depositFrom: { exactAmount: '19.9' } });
  });

  it('is not sent while the wallet does not show the delivery, and stops once out of tries', async () => {
    tonAfter = TON_BEFORE;
    const id = await start();
    await deliverSwap(id);
    expect(getReportedEvents()).toEqual([]);
    await jest.advanceTimersByTimeAsync(10 * 60_000);

    expect(perpsPrepareOrder).not.toHaveBeenCalled();
    expect(getReportedEvents()).toEqual([expect.objectContaining({
      type: 'stepFailed', step: 'open', code: 'open_not_sent',
    })]);
  });

  it('is not sent when the operation kept no balance from before the swap', async () => {
    const id = await start();
    delete saved.longOperations[id].local.balancesBefore;

    await deliverSwap(id);

    expect(perpsPrepareOrder).not.toHaveBeenCalled();
    expect(getReportedEvents()).toEqual([expect.objectContaining({
      type: 'stepFailed', step: 'open', code: 'open_not_sent',
    })]);
  });

  it('is not sent once the price left the confirmed move, and the operation stops there', async () => {
    const id = await start();
    // 5% of 100000 is 5000
    jest.mocked(perpsPrepareOrder).mockResolvedValue(
      { id: 'quote-1', referencePrice: '105000.01', paymentAmount: '38', openFromSwap: {} } as never,
    );

    await deliverSwap(id);

    expect(executePerpsRouteOrder).not.toHaveBeenCalled();
    expect(getReportedEvents()).toEqual([expect.objectContaining({
      type: 'stepFailed', step: 'open', code: 'price_moved',
    })]);
  });

  it('is sent at a price within the confirmed move', async () => {
    const id = await start();
    jest.mocked(perpsPrepareOrder).mockResolvedValue(
      { id: 'quote-1', referencePrice: '95000', paymentAmount: '38', openFromSwap: {} } as never,
    );

    await deliverSwap(id);

    expect(executePerpsRouteOrder).toHaveBeenCalledTimes(1);
  });

  it.each([
    // 1% against a long of 100000 is 101000, and against a short 99000
    { side: 'long' as const, referencePrice: '100999', worstPrice: '101000', isSent: true },
    { side: 'long' as const, referencePrice: '101000', worstPrice: '101000', isSent: false },
    { side: 'long' as const, referencePrice: '97000', worstPrice: '101000', isSent: true },
    { side: 'short' as const, referencePrice: '99001', worstPrice: '99000', isSent: true },
    { side: 'short' as const, referencePrice: '99000', worstPrice: '99000', isSent: false },
  ])('counts the slippage from the reviewed price: a $side at $referencePrice', async ({
    side, referencePrice, worstPrice, isSent,
  }) => {
    viewOrderSide = side;
    const id = await start({ side, slippage: 0.01 });
    jest.mocked(perpsPrepareOrder).mockResolvedValue(
      { id: 'quote-1', referencePrice, paymentAmount: '38', openFromSwap: {} } as never,
    );

    await deliverSwap(id);

    expect(handoffs.map((handoff) => handoff.worstPrice)).toEqual(isSent ? [worstPrice] : []);
    expect(getReportedEvents().map(({ code }) => code)).toEqual(isSent ? [] : ['price_moved']);
  });

  it('is not sent for another market, side or leverage than the confirmed ones', async () => {
    const id = await start();
    const view = (patch: AnyLiteral) => {
      setView(id, { hop1: 'done', hop1Result: 'done', open: 'ready' }, {}, '19.4');
      const current = views.get(id)!;
      views.set(id, { ...current, data: { ...current.data, order: { ...current.data.order, ...patch } } });
    };

    view({ asset: 'hyperliquid:hl:ETH' });
    await jest.advanceTimersByTimeAsync(3000);

    expect(perpsPrepareOrder).not.toHaveBeenCalled();
    expect(getReportedEvents()).toEqual([expect.objectContaining({
      type: 'stepFailed', step: 'open', code: 'open_not_sent',
    })]);
  });

  it('marks its attempt as signing right before it signs, and signs nothing once the operation stopped', async () => {
    const id = await start();
    await deliverSwap(id);
    const [{ beforeSigning }] = handoffs;
    expect(getKeptAttempt(id).signingStartedAt).toBeUndefined();

    await beforeSigning();
    expect(getKeptAttempt(id).signingStartedAt).toEqual(expect.any(Number));

    const other = await start2();
    await deliverSwap(other);
    setView(other, { hop1: 'done', hop1Result: 'done', open: 'failed' }, {
      state: 'needsAttention', error: { code: 'open_expired', message: 'Expired.' },
    }, '19.4');
    await jest.advanceTimersByTimeAsync(3000);
    await expect(handoffs[1].beforeSigning()).rejects.toThrow();
    expect(getKeptAttempt(other).signingStartedAt).toBeUndefined();
  });

  it('ends its step once the backend accepted the signed order, and leaves the rest to the order\'s record',
    async () => {
      const id = await start();
      await deliverSwap(id);
      const [{ beforeSigning, onAccepted, settle }] = handoffs;
      await beforeSigning();

      onAccepted();
      await jest.advanceTimersByTimeAsync(0);
      // The open goes on after the step: a later end of its run reports nothing
      settle('PerpsDepositFailed');
      await jest.advanceTimersByTimeAsync(3000);

      expect(getReportedEvents()).toEqual([]);
      expect(getKeptAttempt(id)).toMatchObject({ signingStartedAt: expect.any(Number) });
      expect(getKeptAttempt(id).failure).toBeUndefined();
    });

  it('reports an order the backend accepted nothing of as not sent, under the attempt that claimed it', async () => {
    const id = await start();
    await deliverSwap(id);
    const [{ beforeSigning, settle, operationId }] = handoffs;
    await beforeSigning();

    settle('PerpsOrderRejected');
    await jest.advanceTimersByTimeAsync(0);

    expect(getReportedEvents()).toEqual([{
      type: 'stepFailed', step: 'open', code: 'open_not_sent', message: 'PerpsOrderRejected', fingerprint: operationId,
    }]);
  });

  it('leaves an order another attempt took to that attempt, and reports nothing', async () => {
    const id = await start();
    await deliverSwap(id);

    handoffs[0].settle('STEP_TAKEN');
    await jest.advanceTimersByTimeAsync(0);

    expect(getReportedEvents()).toEqual([]);
    expect(getKeptAttempt(id)).toBeUndefined();
  });

  it('stops at once for a refusal no new quote passes, and tries again for one that may pass', async () => {
    const id = await start();
    jest.mocked(perpsPrepareOrder).mockRejectedValueOnce(new Error('PerpsQuoteExpired'));
    await deliverSwap(id);
    expect(getReportedEvents()).toEqual([]);

    // The first try again comes 5 s later
    await jest.advanceTimersByTimeAsync(5000);
    expect(handoffs).toHaveLength(1);

    const other = await start2();
    jest.mocked(perpsPrepareOrder).mockRejectedValueOnce(new Error('PerpsPositionExists'));
    await deliverSwap(other);
    expect(getReportedEvents()).toEqual([expect.objectContaining({
      type: 'stepFailed', step: 'open', code: 'open_not_sent', message: 'PerpsPositionExists',
    })]);
  });

  it('gives up a build whose quote expired before it signed, and builds again with an attempt that takes it over',
    async () => {
      const id = await start();
      await deliverSwap(id);
      const [first] = handoffs;
      // The build claimed the order before the open found its review changed
      setView(id, { hop1: 'done', hop1Result: 'done', open: 'submitted' }, {}, '19.4');
      await jest.advanceTimersByTimeAsync(3000);

      first.settle('PerpsReviewChanged');
      await jest.advanceTimersByTimeAsync(0);
      expect(getReportedEvents()).toEqual([{ type: 'stepAbandoned', step: 'open', fingerprint: first.operationId }]);

      await jest.advanceTimersByTimeAsync(5000);
      expect(handoffs).toHaveLength(2);
      expect(handoffs[1].claim).toEqual({
        id, step: 'open', attemptId: handoffs[1].operationId, replaces: first.operationId,
      });
    });

  it('waits for a fresh authorization when the key could not be read, and then builds the order', async () => {
    const id = await start();
    await deliverSwap(id);
    const [first] = handoffs;

    // The owner is proven before the build, so the order is still ready: nothing claimed it
    first.settle('PerpsRouteOwnerUnproven');
    await jest.advanceTimersByTimeAsync(3000);

    // The attempt is given up, and the backend is told that the app cannot take the ready step without the user
    expect(getReportedEvents()).toEqual([
      { type: 'stepAbandoned', step: 'open', fingerprint: first.operationId }, { type: 'unable' },
    ]);
    expect(summarize(getLastReported(id))).toEqual({
      id, state: 'needsAuthorization', steps: ['swap:done', 'deposit:running', 'trade:pending'],
    });
    expect(handoffs).toHaveLength(1);

    await operationsResume(id, 'fresh-authorization');
    await jest.advanceTimersByTimeAsync(0);

    expect(handoffs).toHaveLength(2);
    expect(jest.mocked(executePerpsRouteOrder).mock.calls[1][1]).toBe('fresh-authorization');
    expect(handoffs[1].claim).toEqual({ id, step: 'open', attemptId: handoffs[1].operationId });
  });

  it.each([
    ['the wallet does not show the delivery of the swap yet', 'PerpsInsufficientDeposit'],
    ['no provider quotes the deposit of the coin', 'PerpsRouteUnavailable'],
  ])('tries again while %s', async (_, error) => {
    const id = await start();
    jest.mocked(perpsPrepareOrder).mockRejectedValueOnce(new Error(error));

    await deliverSwap(id);
    expect(getReportedEvents()).toEqual([]);
    expect(handoffs).toHaveLength(0);

    await jest.advanceTimersByTimeAsync(5000);
    expect(handoffs).toHaveLength(1);
  });

  it('builds again after a request of its build failed on its way, and stops for a refusal of the backend',
    async () => {
      const id = await start();
      await deliverSwap(id);
      const [first] = handoffs;

      first.settle(new TypeError('Failed to fetch'));
      await jest.advanceTimersByTimeAsync(0);
      // Nothing was signed, so the attempt is given up and the order is not failed
      expect(getReportedEvents()).toEqual([{ type: 'stepAbandoned', step: 'open', fingerprint: first.operationId }]);
      expect(getKeptAttempt(id).failure).toBeUndefined();

      await jest.advanceTimersByTimeAsync(5000);
      expect(handoffs).toHaveLength(2);
      const [, second] = handoffs;

      second.settle(new ApiServerError('OPERATION_MISMATCH', 409));
      await jest.advanceTimersByTimeAsync(0);
      expect(getReportedEvents().at(-1)).toEqual({
        type: 'stepFailed', step: 'open', code: 'open_not_sent', message: 'OPERATION_MISMATCH',
        fingerprint: second.operationId,
      });
    });

  it('tells a failed takeover under the claim it was to take over as well, until the backend took both', async () => {
    const id = await start();
    await deliverSwap(id);
    const [first] = handoffs;
    // The build claimed the order, which the app then gave up, and a second attempt is to take it over
    setView(id, { hop1: 'done', hop1Result: 'done', open: 'submitted' }, {}, '19.4');
    await jest.advanceTimersByTimeAsync(3000);
    first.settle('PerpsReviewChanged');
    await jest.advanceTimersByTimeAsync(5000);
    const [, second] = handoffs;
    expect(second.claim.replaces).toBe(first.operationId);

    // The takeover fails with the device offline, so no report goes
    const online = jest.mocked(fetchWithTimeout).getMockImplementation()!;
    jest.mocked(fetchWithTimeout).mockImplementation((url, init) => (
      new URL(String(url)).pathname === '/operations/report'
        ? Promise.reject(new TypeError('Failed to fetch')) : online(url, init)
    ));
    second.settle(new ApiServerError('OPERATION_MISMATCH', 409));
    await jest.advanceTimersByTimeAsync(10_000);
    expect(getKeptAttempt(id).failure).toMatchObject({ code: 'open_not_sent', fingerprint: second.operationId });
    expect(getKeptAttempt(id).failure.reportedAt).toBeUndefined();

    // Back online, the backend may hold the order under either attempt, and takes the failure only under that one
    const sent = getReportedEvents().length;
    jest.mocked(fetchWithTimeout).mockImplementation(online);
    await jest.advanceTimersByTimeAsync(60_000);

    const failed = { type: 'stepFailed', step: 'open', code: 'open_not_sent', message: 'OPERATION_MISMATCH' };
    expect(getReportedEvents().slice(sent)).toEqual([
      { ...failed, fingerprint: first.operationId }, { ...failed, fingerprint: second.operationId },
    ]);
    expect(getKeptAttempt(id).failure.reportedAt).toEqual(expect.any(Number));
  });

  it('gives up a claim a restart left unsigned, and asks the user to continue', async () => {
    const id = await start();
    await deliverSwap(id);
    const kept = getKeptAttempt(id);
    setView(id, { hop1: 'done', hop1Result: 'done', open: 'submitted' }, {}, '19.4');
    await jest.advanceTimersByTimeAsync(3000);

    // The app starts again: nothing runs the open, and no authorization is held. The claim is left alone while it is
    // under a minute old, as another instance could be signing it
    destroyOperations();
    initOperations((update) => updates.push(update));
    await jest.advanceTimersByTimeAsync(30_000);
    expect(getReportedEvents()).toEqual([]);

    await jest.advanceTimersByTimeAsync(90_000);

    expect(getReportedEvents()).toEqual([{ type: 'stepAbandoned', step: 'open', fingerprint: kept.attemptId }]);
    expect(getLastReported(id)?.state).toBe('needsAuthorization');
    expect(handoffs).toHaveLength(1);
  });
});

describe('one operation from the swap to the position', () => {
  it('keeps its id and its three steps from the start to the open position', async () => {
    const id = await start();
    const seen = [summarize(getLastReported(id))];

    await deliverSwap(id);
    seen.push(summarize(getLastReported(id)));

    // The order's record is stored before the order signs, then the backend accepts the order and ends its part
    const [{ operationId, beforeSigning, onAccepted }] = handoffs;
    saved.operations = { [operationId]: buildOrderRecord(operationId, id) };
    await beforeSigning();
    onAccepted();
    setView(id, { hop1: 'done', hop1Result: 'done', open: 'done' }, { state: 'completed' }, '19.4');
    await jest.advanceTimersByTimeAsync(3000);
    seen.push(summarize(getLastReported(id)));

    // The deposit arrived, and the order is placed
    saved.operations = {
      [operationId]: buildOrderRecord(operationId, id, {
        steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'running' }],
      }),
    };
    seen.push(summarize((await operationsGetAll(accountId)).find((item) => item.id === id) as never));

    saved.operations = {
      [operationId]: buildOrderRecord(operationId, id, {
        state: 'completed', steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'done' }],
      }),
    };
    seen.push(summarize((await operationsGetAll(accountId)).find((item) => item.id === id) as never));

    expect(seen).toEqual([
      { id, state: 'running', steps: ['swap:running', 'deposit:pending', 'trade:pending'] },
      { id, state: 'running', steps: ['swap:done', 'deposit:running', 'trade:pending'] },
      { id, state: 'running', steps: ['swap:done', 'deposit:running', 'trade:pending'] },
      { id, state: 'running', steps: ['swap:done', 'deposit:done', 'trade:running'] },
      { id, state: 'completed', steps: ['swap:done', 'deposit:done', 'trade:done'] },
    ]);
  });

  it('is told by the order\'s record alone once the order started signing, in place of the backend\'s operation',
    async () => {
      const id = await start();
      await deliverSwap(id);
      const [{ operationId, beforeSigning }] = handoffs;
      saved.operations = { [operationId]: buildOrderRecord(operationId, id, { updatedAt: NOW + 9000 }) };

      // The record is stored before the order is built: until the order signs, the backend's operation stands
      const unsigned = (await operationsGetAll(accountId)).find((item) => item.id === id);
      expect(unsigned).toMatchObject({ kind: 'futuresRouteOrder', order: { fromAmount: '19.4' } });
      expect(unsigned).not.toHaveProperty('orderId');
      expect(unsigned).not.toHaveProperty('order.amount');

      await beforeSigning();
      const operations = await operationsGetAll(accountId);

      // The record stays listed, as the order's own state is read from it
      expect(operations.map(({ id: itemId, kind }) => [itemId, kind]).sort()).toEqual([
        [id, 'futuresRouteOrder'], [operationId, 'perpsOrder'],
      ].sort());
      expect(operations.find((item) => item.id === id)).toEqual({
        id,
        kind: 'futuresRouteOrder',
        accountId,
        state: 'running',
        steps: [{ id: 'swap', state: 'done' }, { id: 'deposit', state: 'running' }, { id: 'trade', state: 'pending' }],
        createdAt: NOW,
        updatedAt: NOW + 9000,
        route: {
          from: { tokenId: DUST, symbol: 'DUST' }, to: { tokenId: 'ton:native', symbol: 'TON' }, fromAmount: '1000',
          toAmount: '20', toMinAmount: '19.212121213', receivedAmount: '19.9',
        },
        order: {
          kind: 'open', assetId: BTC, side: 'long', leverage: 5, price: '100000', fromAmount: '19.4', amount: '38.5',
        },
        orderId: operationId,
      });
    });

  it('stays the backend\'s operation when a restart cut the order before it signed, and forgets the record left',
    async () => {
      const id = await start();
      await deliverSwap(id);
      const [{ operationId }] = handoffs;
      // The open stored its record, and its build claimed the order. Then the app was closed, with nothing signed.
      saved.operations = { [operationId]: buildOrderRecord(operationId, id) };
      setView(id, { hop1: 'done', hop1Result: 'done', open: 'submitted' }, {}, '19.4');
      await jest.advanceTimersByTimeAsync(3000);
      destroyOperations();
      initOperations((update) => updates.push(update));

      // Under a minute old, the claim could be another instance's that is about to sign: its record is left alone
      await jest.advanceTimersByTimeAsync(30_000);
      expect(saved.operations[operationId]).toMatchObject({ state: 'running' });
      expect(summarize(getLastReported(id))).toEqual({
        id, state: 'running', steps: ['swap:done', 'deposit:running', 'trade:pending'],
      });

      // Then the claim is given up, and the operation asks the user to continue with the coin still in the wallet
      await jest.advanceTimersByTimeAsync(6 * 60_000);

      expect(getReportedEvents()).toEqual([{ type: 'stepAbandoned', step: 'open', fingerprint: operationId }]);
      expect(summarize(getLastReported(id))).toEqual({
        id, state: 'needsAuthorization', steps: ['swap:done', 'deposit:running', 'trade:pending'],
      });
      // The record signed nothing, so it is never followed as an order, and is forgotten
      expect(resumePerpsOrder).not.toHaveBeenCalled();
      expect((await operationsGetAll(accountId)).map(({ id: itemId, kind }) => [itemId, kind])).toEqual([
        [id, 'futuresRouteOrder'],
      ]);
    });

  it('goes on by the order\'s record after the backend\'s operation is forgotten', async () => {
    saved.operations = { 'order-1': buildOrderRecord('order-1', 'route-gone', {
      state: 'needsAttention',
      steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'failed' }],
      error: { code: 'order_failed', message: 'The order was rejected.' },
    }) };

    const operation = (await operationsGetAll(accountId)).find((item) => item.id === 'route-gone');

    expect(operation).toMatchObject({
      kind: 'futuresRouteOrder', state: 'needsAttention', orderId: 'order-1',
      steps: [{ id: 'swap', state: 'done' }, { id: 'deposit', state: 'done' }, { id: 'trade', state: 'failed' }],
      error: { code: 'order_failed', message: 'The order was rejected.' },
    });
  });

  it('reads an order that moved nothing as stopped with the native coin in the wallet, since the swap delivered',
    async () => {
      saved.operations = { 'order-1': buildOrderRecord('order-1', 'route-1', {
        state: 'failed',
        steps: [{ id: 'deposit', state: 'failed' }, { id: 'trade', state: 'pending' }],
        error: { code: 'not_sent', message: 'InsufficientBalance' },
      }) };

      const operation = (await operationsGetAll(accountId)).find((item) => item.id === 'route-1');

      expect(operation).toMatchObject({
        state: 'needsAttention',
        steps: [{ id: 'swap', state: 'done' }, { id: 'deposit', state: 'failed' }, { id: 'trade', state: 'pending' }],
        error: { code: 'open_not_sent', message: 'InsufficientBalance' },
      });
    });

  it('sends no order once it was dismissed with its swap late, though the swap delivers after that', async () => {
    const id = await start();
    setView(id, { hop1: 'submitted', hop1Result: 'running', open: 'pending' });
    views.set(id, { ...views.get(id)!, warning: { code: 'hop_uncertain', message: 'Not known yet.' } });
    await jest.advanceTimersByTimeAsync(3000);

    await operationsDismiss(id);
    await deliverSwap(id);

    expect(saved.longOperations[id].view.steps.at(-1)).toMatchObject({ id: 'open', state: 'ready' });
    expect(handoffs).toEqual([]);
  });

  it('is dismissed as a whole: the order\'s record stops being followed and the backend\'s part is forgotten',
    async () => {
      const id = await start();
      await deliverSwap(id);
      const [{ operationId, beforeSigning, onAccepted }] = handoffs;
      saved.operations = { [operationId]: buildOrderRecord(operationId, id) };
      await beforeSigning();
      onAccepted();
      setView(id, { hop1: 'done', hop1Result: 'done', open: 'done' }, { state: 'completed' }, '19.4');
      await jest.advanceTimersByTimeAsync(3000);

      await operationsDismiss(id);

      expect(saved.longOperations?.[id]).toBeUndefined();
      expect(saved.operations[operationId].state).toBe('cancelled');
      expect((await operationsGetAll(accountId)).find((item) => item.id === id)?.state).toBe('cancelled');
    });
});

/** A second operation, started after the first one ended */
async function start2() {
  for (const [id, view] of views) views.set(id, { ...view, state: 'cancelled', updatedAt: Date.now() + 1 });
  await jest.advanceTimersByTimeAsync(3000);
  jest.mocked(fetchWithTimeout).mockClear();
  return start();
}
