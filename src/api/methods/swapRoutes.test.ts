import { createHash } from 'node:crypto';

import type { ApiOperationView, ApiSwapRouteOperation, ApiSwapRouteQuote, ApiUpdate } from '../types';

import { Big } from '../../lib/big.js';
import { fetchWithTimeout } from '../../util/fetch';
import chains from '../chains';
import { fetchStoredAccount } from '../common/accounts';
import { callBackendPost } from '../common/backend';
import * as longOperations from '../common/longOperations';
import { ApiServerError } from '../errors';
import { destroyOperations, initOperations, operationsResume } from './operations';
import {
  prepareDexSendPath, swapBuildTransfer, swapCexCreateTransaction, swapCexFailUnpaid, swapCexSubmit, swapEstimate,
  swapSubmit,
} from './swap';
import { getHopBound, swapRouteEstimate, swapRouteStart } from './swapRoutes';
import { checkTransactionDraft } from './transfer';

jest.mock('./swap', () => ({
  // The send path of a DEX quote changes nothing unless a case says so
  prepareDexSendPath: jest.fn((_accountId: string, estimate: unknown) => Promise.resolve({
    chain: 'ton', needsBatch: false, estimate,
  })),
  swapBuildTransfer: jest.fn(),
  swapCexCreateTransaction: jest.fn(),
  swapCexFailUnpaid: jest.fn(),
  swapCexSubmit: jest.fn(),
  swapEstimate: jest.fn(),
  swapSubmit: jest.fn(),
}));
jest.mock('./other', () => ({ getBackendAuthToken: () => Promise.resolve('auth-token') }));
jest.mock('./transfer', () => ({ checkTransactionDraft: jest.fn() }));
jest.mock('../../util/fetch', () => ({ fetchWithTimeout: jest.fn() }));
jest.mock('../common/backend', () => ({ getBackendHeaders: () => ({}), callBackendPost: jest.fn() }));
jest.mock('../common/accounts', () => ({ fetchStoredAccount: jest.fn() }));
jest.mock('../common/cache', () => ({ getBackendConfigCache: () => Promise.resolve({}) }));
jest.mock('../chains', () => {
  const chains = {
    ton: { getWalletBalance: jest.fn(), fetchTokenDecimals: jest.fn() },
    base: { getWalletBalance: jest.fn() },
  };
  return { __esModule: true, chains, default: chains };
});
jest.mock('../transport', () => ({ isBackendTransportEnabled: () => false }));
jest.mock('../common/tokens', () => ({
  getTokenByAddress: () => undefined,
  getTokenById: (tokenId: string) => ({
    [USDT]: { symbol: 'USDT', decimals: mockCatalogDecimals.usdt, tokenAddress: 'EQusdt', chain: 'ton' },
    [NEW_TOKEN]: { symbol: 'NEW', decimals: 6, tokenAddress: 'EQother', chain: 'ton' },
    'ton:native': { symbol: 'TON', decimals: mockCatalogDecimals.ton, chain: 'ton' },
    [USDC_BASE]: { symbol: 'USDC', decimals: 6, tokenAddress: '0xusdc', chain: 'base' },
    'base:native': { symbol: 'ETH', decimals: 18, chain: 'base' },
    'ethereum:native': { symbol: 'ETH', decimals: 18, chain: 'ethereum' },
  })[tokenId],
}));

let mockCatalogDecimals: { ton: number; usdt: number };
let saved: Record<string, any>;
// What a test does as the storage takes a write
let onWrite: ((value: unknown) => void) | undefined;
const mockStorage = {
  getItem: jest.fn((key: string) => Promise.resolve(saved[key])),
  setItem: jest.fn((key: string, value: unknown) => {
    saved[key] = value;
    onWrite?.(value);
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
const USDT = 'ton:EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';
// A token the app's config does not have
const NEW_TOKEN = 'ton:EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c';
const USDC_BASE = 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const ADDRESSES = { ton: 'EQton', base: '0xbase' };
const BUILD = { id: 'swap-1', chain: 'ton', transfers: [{ toAddress: 'EQrouter', amount: '1', payload: '' }] };

/** USDT on TON -> TON on a DEX, then TON -> USDC on Base on an exchange */
const quote: ApiSwapRouteQuote = {
  routeId: '11111111-2222-4333-8444-555555555555',
  expiresAt: NOW + 120_000,
  fromAmount: '100',
  toAmount: '97.5',
  toMinAmount: '96.525',
  impact: 0.2,
  networkFeeByChain: { ton: '0.3' },
  gasReserves: { ton: '0.5' },
  slippage: 1,
  hops: [
    { from: USDT, to: 'ton:native', estimate: dexEstimate('100', '20', '19.8'), gasReserve: '0.5' },
    { from: 'ton:native', to: USDC_BASE, estimate: cexEstimate('19.5', '97.5') },
  ],
};

/** 5 TON before the route; the first hop then delivers 19.9 and takes 0.2 of gas */
const TON_BEFORE = 5_000_000_000n;
let tonAfter: bigint;
let views: Map<string, ApiOperationView>;
let secretHashes: Map<string, string>;
const updates: ApiUpdate[] = [];

function dexEstimate(fromAmount: string, toAmount: string, toMinAmount: string) {
  return {
    route: 'dex' as const, from: USDT, to: 'ton:native', fromAmount, toAmount, toMinAmount, impact: 0.1,
    dexRouterLabel: 'stonfi' as never, dieselStatus: 'not-available' as const, networkFee: '0.3', realNetworkFee: '0.2',
    swapFee: '0.1', swapFeePercent: 0.1, ourFee: '0.875', ourFeePercent: 0.875,
  };
}

/** What a DEX that holds the slippage asked for answers */
function quoteDex(request: { fromAmount?: string; slippage?: number }, toAmount: string) {
  return dexEstimate(
    request.fromAmount!, toAmount, Big(toAmount).times(100 - request.slippage!).div(100).round(9, 0).toFixed(),
  );
}

function cexEstimate(fromAmount: string, toAmount: string) {
  return {
    route: 'cex' as const, cexLabel: 'changelly' as never, from: 'ton:native', to: USDC_BASE, fromAmount, toAmount,
    swapFee: '0', fromMin: '1', fromMax: '1000',
  };
}

function respond(status: number, body: unknown) {
  return Promise.resolve({ status, json: () => Promise.resolve(body) } as Response);
}

/** The backend's view of the route: steps by state, the second hop's amount once the first delivered */
function setView(id: string, steps: Record<string, string>, fields: Partial<ApiOperationView> = {}, hop2From?: string) {
  jest.setSystemTime(Date.now() + 1);
  if (hop2From) jest.mocked(chains.ton.getWalletBalance).mockResolvedValue(tonAfter);
  views.set(id, {
    id, kind: 'swapRoute', state: 'running', createdAt: NOW, updatedAt: Date.now(),
    steps: ['hop1', 'hop1Result', 'hop2', 'hop2Result'].map((step) => ({
      id: step, actor: step.endsWith('Result') ? 'backend' : 'client', state: steps[step] ?? 'pending',
    })) as ApiOperationView['steps'],
    data: {
      route: { from: USDT, to: USDC_BASE, fromAmount: '100', toAmount: '97.5', toMinAmount: '94', slippage: 1 },
      addresses: ADDRESSES,
      hops: [{
        from: USDT, to: 'ton:native', fromChain: 'ton', toChain: 'ton', toDecimals: 9, isToNative: true,
        quotedFromAmount: '100', quotedToAmount: '20', quotedToMinAmount: '19.8', gasReserve: '0.5', fromAmount: '100',
        ...(steps.hop1 !== 'ready' && { swapId: 'swap-1' }),
      }, {
        from: 'ton:native', to: USDC_BASE, fromChain: 'ton', toChain: 'base', toDecimals: 6, isToNative: false,
        quotedFromAmount: '19.5', quotedToAmount: '97.5', quotedToMinAmount: '97.5',
        ...(hop2From && { fromAmount: hop2From }),
      }],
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
  return respond(404, { error: 'NOT_FOUND' });
}

function getReportedEvents() {
  return jest.mocked(fetchWithTimeout).mock.calls
    .filter(([url]) => new URL(String(url)).pathname === '/operations/report')
    .map(([, init]) => JSON.parse(init!.body as string).event);
}

function getKeptAttempt(id: string, step: string) {
  return saved.longOperations?.[id]?.local.attempts?.[step];
}

function getLastReported(id: string) {
  return updates.flatMap((update) => (update.type === 'updateOperations' ? update.operations : []))
    .filter((operation) => operation.id === id).at(-1) as ApiSwapRouteOperation | undefined;
}

/** The first hop delivered, and the next read carries the second one ready */
async function deliverFirstHop(id: string, hop2From = '19.4') {
  setView(id, { hop1: 'done', hop1Result: 'done', hop2: 'ready' }, {}, hop2From);
  await jest.advanceTimersByTimeAsync(3000);
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['queueMicrotask'] });
  jest.clearAllMocks();
  saved = {};
  onWrite = undefined;
  mockCatalogDecimals = { ton: 9, usdt: 6 };
  tonAfter = 24_700_000_000n;
  jest.mocked(chains.ton.getWalletBalance).mockResolvedValue(TON_BEFORE);
  jest.mocked(chains.ton.fetchTokenDecimals).mockReset();
  updates.length = 0;
  views = new Map();
  secretHashes = new Map();
  jest.mocked(fetchStoredAccount).mockResolvedValue(
    { type: 'bip39', byChain: { ton: { address: 'EQton' }, base: { address: '0xbase' } } } as never,
  );
  jest.mocked(fetchWithTimeout).mockImplementation((url, init) => (
    routeOperationsBackend(url, JSON.parse(init!.body as string))
  ));
  jest.mocked(callBackendPost).mockImplementation((path, body) => {
    if (path === '/swap/route/start') {
      secretHashes.set(body.operation.id, body.operation.secretHash);
      setView(body.operation.id, { hop1: 'ready' });
      return Promise.resolve({ operation: views.get(body.operation.id) });
    }
    return Promise.resolve(quote);
  });
  jest.mocked(swapEstimate).mockImplementation((_accountId, request) => Promise.resolve(
    request.from === USDT
      ? quoteDex(request, '20')
      : cexEstimate(request.fromAmount!, '97'),
  ));
  jest.mocked(swapBuildTransfer).mockImplementation((_accountId, _token, _request, claim) => {
    setView(claim!.id, { hop1: 'submitted', hop1Result: 'running' });
    return Promise.resolve(BUILD as never);
  });
  jest.mocked(swapSubmit).mockResolvedValue({ activityId: 'activity', swapId: 'swap-1' });
  jest.mocked(swapCexCreateTransaction).mockImplementation((_accountId, _token, request, claim) => {
    setView(claim!.id, { hop1: 'done', hop1Result: 'done', hop2: 'submitted', hop2Result: 'running' }, {}, '19.4');
    return Promise.resolve({
      swap: {
        id: 'swap-2', from: request.from, to: request.to, fromAmount: request.fromAmount,
        toAmount: request.toAmount, networkFee: '0.01', cexLabel: 'changelly',
        cex: { payinAddress: 'EQpayin', payinExtraId: 'memo-1', payoutAddress: '0xBASE' },
      },
      activity: {},
    } as never);
  });
  jest.mocked(swapCexSubmit).mockResolvedValue({ txId: 'hash' } as never);
  initOperations((update) => updates.push(update));
});

afterEach(() => {
  destroyOperations();
  jest.useRealTimers();
});

describe('getHopBound', () => {
  it('scales the confirmed minimum to the actual input, with one slippage more of room', () => {
    // 97.5 USDC quoted for 19.5 TON; 19.4 TON arrived: 97.5 * 19.4 / 19.5 = 97, less 1%
    expect(getHopBound({ fromAmount: '19.5', toMinAmount: '97.5' }, '19.4', 1, 6)).toBe('96.03');
    expect(getHopBound({ fromAmount: '3', toMinAmount: '1' }, '1', 0, 6)).toBe('0.333333');
  });
});

describe('swapRouteEstimate', () => {
  it('asks with the wallet\'s addresses and native coins by chain', async () => {
    const result = await swapRouteEstimate(accountId, {
      from: USDT, to: USDC_BASE, fromAmount: '100', slippage: 1, nativeBalances: { base: '0.002' },
    });

    expect(callBackendPost).toHaveBeenCalledWith('/swap/route/estimate', expect.objectContaining({
      from: USDT, to: USDC_BASE, fromAmount: '100', slippage: 1, historyAddress: 'EQton', addresses: ADDRESSES,
      nativeBalances: { base: '0.002' },
    }), { isAllowBadRequest: true });
    expect(result).toEqual(quote);
  });

  it('quotes the first DEX hop\'s fee as the wallet\'s own send path needs it, as a pair\'s quote', async () => {
    // An approval in a batch costs more than the swap call the provider priced
    jest.mocked(prepareDexSendPath).mockImplementationOnce((_accountId, estimate) => Promise.resolve({
      chain: 'ton', needsBatch: true, estimate: { ...estimate, networkFee: '0.5', needsBatch: true },
    } as never));

    const result = await swapRouteEstimate(accountId, { from: USDT, to: USDC_BASE, fromAmount: '100', slippage: 1 });

    expect(result).toMatchObject({
      hops: [{ estimate: { networkFee: '0.5', needsBatch: true } }, quote.hops[1]],
      networkFeeByChain: { ton: '0.5' },
    });
  });

  it('proves the wallet to the backend so a tester gets the search\'s diagnostics, also with a refusal', async () => {
    const ton = { address: 'EQton', authToken: 'token', publicKey: 'key' };
    const account = { type: 'bip39', byChain: { ton, base: { address: '0xbase' } } };
    jest.mocked(fetchStoredAccount).mockResolvedValue(account as never);
    const debug = { summary: 'Route USDT → TON → USDC: Too small amount' };
    jest.mocked(callBackendPost).mockResolvedValueOnce({ error: 'Too small amount', debug });

    const result = await swapRouteEstimate(accountId, { from: USDT, to: USDC_BASE, fromAmount: '100', slippage: 1 });

    expect(callBackendPost).toHaveBeenCalledWith(
      '/swap/route/estimate', expect.anything(), { authToken: 'token:key', isAllowBadRequest: true },
    );
    expect(result).toEqual({ error: 'Too small amount', debug });
  });

  it('offers no route through a kind of venue it cannot build for', async () => {
    jest.mocked(callBackendPost).mockResolvedValueOnce({
      ...quote, hops: [quote.hops[0], { ...quote.hops[1], estimate: { ...quote.hops[1].estimate, route: 'bridge' } }],
    });

    expect(await swapRouteEstimate(accountId, { from: USDT, to: USDC_BASE, fromAmount: '100', slippage: 1 }))
      .toEqual({ error: 'Pair not found' });
  });

  it.each<[string, Partial<ApiSwapRouteQuote>]>([
    ['starts with another token', { hops: [{ ...quote.hops[0], from: 'ton:other' }, quote.hops[1]] }],
    ['ends with another token', { hops: [quote.hops[0], { ...quote.hops[1], to: 'base:other' }] }],
    ['takes more than asked', { fromAmount: '100.1' }],
    ['takes more than asked in its first hop', {
      hops: [{ ...quote.hops[0], estimate: dexEstimate('100.1', '20', '19.8') }, quote.hops[1]],
    }],
    ['has a hop of a coin the one before does not deliver', {
      hops: [quote.hops[0], { ...quote.hops[1], from: 'base:native' }],
    }],
    ['passes through a token that is not a native coin', {
      hops: [{ ...quote.hops[0], to: 'ton:other' }, { ...quote.hops[1], from: 'ton:other' }],
    }],
    ['has a hop of more than the one before delivers', {
      hops: [quote.hops[0], { ...quote.hops[1], estimate: cexEstimate('20.1', '97.5') }],
    }],
    ['has a hop of a coin for itself', {
      hops: [
        quote.hops[0],
        { from: 'ton:native', to: 'ton:native', estimate: cexEstimate('19.5', '19.5') },
        quote.hops[1],
      ],
    }],
  ])('offers no route that %s', async (_, change) => {
    jest.mocked(callBackendPost).mockResolvedValueOnce({ ...quote, ...change });

    expect(await swapRouteEstimate(accountId, { from: USDT, to: USDC_BASE, fromAmount: '100', slippage: 1 }))
      .toEqual({ error: 'Pair not found' });
  });

  it.each<[string, Partial<ApiSwapRouteQuote>, Partial<ApiSwapRouteQuote>]>([
    ['totals above its hops', { toAmount: '200', toMinAmount: '190' }, { toAmount: '97.5', toMinAmount: '96.525' }],
    ['totals under its hops', { toAmount: '97', toMinAmount: '90' }, { toAmount: '97', toMinAmount: '96.03' }],
    ['a first hop that may deliver next to nothing', {
      hops: [{ ...quote.hops[0], estimate: dexEstimate('100', '20', '1') }, quote.hops[1]],
    }, { toMinAmount: '96.525' }],
    ['a second hop that may deliver next to nothing', {
      hops: [quote.hops[0], { ...quote.hops[1], estimate: cexEstimate('19.5', '1') }],
    }, { toAmount: '1', toMinAmount: '0.99' }],
    ['a second hop quoted for less than the first delivers', {
      toMinAmount: '1800', hops: [quote.hops[0], { ...quote.hops[1], estimate: cexEstimate('1', '97.5') }],
    }, { toMinAmount: '96.525' }],
    ['a first hop quoted for less than was asked for', {
      toMinAmount: '97', hops: [{ ...quote.hops[0], estimate: dexEstimate('99', '20', '19.8') }, quote.hops[1]],
    }, { toMinAmount: '96.525' }],
  ])('counts one slippage off the output of a route, whatever the backend counted: %s', async (_, change, totals) => {
    jest.mocked(callBackendPost).mockResolvedValueOnce({ ...quote, ...change });

    expect(await swapRouteEstimate(accountId, { from: USDT, to: USDC_BASE, fromAmount: '100', slippage: 1 }))
      .toEqual({ ...quote, ...change, ...totals });
  });

  it('keeps the minimum of a token the app does not know, whatever its decimals', async () => {
    const to = 'base-0xunknown';
    const unknown = {
      ...quote, toAmount: '0.000000000000000002', toMinAmount: '0.00000000000000000198',
      hops: [quote.hops[0], { ...quote.hops[1], to, estimate: cexEstimate('19.5', '0.000000000000000002') }],
    };
    jest.mocked(callBackendPost).mockResolvedValueOnce(unknown);

    expect(await swapRouteEstimate(accountId, { from: USDT, to, fromAmount: '100', slippage: 1 })).toEqual(unknown);
  });

  it.each<[string, ApiSwapRouteQuote['hops'][number]]>([
    ['whose gas reserve may take all the first hop delivers', { ...quote.hops[0], gasReserve: '19.602' }],
    ['with a negative gas reserve', { ...quote.hops[0], gasReserve: '-10' }],
    ['with a hop that swaps nothing', { ...quote.hops[0], estimate: dexEstimate('0', '20', '19.8') }],
  ])('offers no route %s', async (_, first) => {
    jest.mocked(callBackendPost).mockResolvedValueOnce({ ...quote, hops: [first, quote.hops[1]] });

    expect(await swapRouteEstimate(accountId, { from: USDT, to: USDC_BASE, fromAmount: '100', slippage: 1 }))
      .toEqual({ error: 'Pair not found' });
  });

  it('finds no route for a wallet that needs the user for each signature', async () => {
    jest.mocked(fetchStoredAccount).mockResolvedValue(
      { type: 'ledger', byChain: { ton: { address: 'EQton' } } } as never,
    );
    const mfa = { type: 'bip39', byChain: { ton: { address: 'EQton', mfa: { id: 'x' } } } };

    expect(await swapRouteEstimate(accountId, { from: USDT, to: USDC_BASE, fromAmount: '1', slippage: 1 }))
      .toEqual({ error: 'Pair not found' });
    jest.mocked(fetchStoredAccount).mockResolvedValue(mfa as never);
    expect(await swapRouteEstimate(accountId, { from: USDT, to: USDC_BASE, fromAmount: '1', slippage: 1 }))
      .toEqual({ error: 'Pair not found' });
    // One imported from a private key is no mnemonic wallet
    jest.mocked(fetchStoredAccount).mockResolvedValue(
      { type: 'bip39', isPrivateKeyBased: true, byChain: { ton: { address: 'EQton' } } } as never,
    );
    expect(await swapRouteEstimate(accountId, { from: USDT, to: USDC_BASE, fromAmount: '1', slippage: 1 }))
      .toEqual({ error: 'Pair not found' });
    expect(callBackendPost).not.toHaveBeenCalled();
  });
});

describe('hops', () => {
  it('starts the route and sends the first hop, keeping its attempt before the build and its mark before signing',
    async () => {
      let attemptAtBuild: AnyLiteral | undefined;
      let attemptAtSubmit: AnyLiteral | undefined;
      jest.mocked(swapBuildTransfer).mockImplementation((_accountId, _token, _request, claim) => {
        attemptAtBuild = getKeptAttempt(claim!.id, 'hop1');
        setView(claim!.id, { hop1: 'submitted', hop1Result: 'running' });
        return Promise.resolve(BUILD as never);
      });
      jest.mocked(swapSubmit).mockImplementation(() => {
        attemptAtSubmit = getKeptAttempt(Object.keys(saved.longOperations)[0], 'hop1');
        return Promise.resolve({ activityId: 'activity', swapId: 'swap-1' });
      });

      const operation = await swapRouteStart(accountId, 'authorization', quote);
      await jest.advanceTimersByTimeAsync(0);

      expect(callBackendPost).toHaveBeenCalledWith('/swap/route/start', {
        routeId: quote.routeId, historyAddress: 'EQton',
        operation: { id: operation.id, secretHash: expect.stringMatching(/^[\da-f]{64}$/) },
      }, expect.objectContaining({ authToken: 'auth-token' }));
      const [[, token, request, claim]] = jest.mocked(swapBuildTransfer).mock.calls;
      expect(token).toBe('authorization');
      expect(request).toMatchObject({
        // 0.975% of slippage is left for it once the exchange took its part and the gas its 0.5 TON
        from: USDT, to: 'ton:native', fromAmount: '100', toMinAmount: '19.81', slippage: 0.95,
        fromAddress: 'EQton', toAddress: 'EQton',
        historyAddress: 'EQton', shouldTryDiesel: false, swapMode: 'exact_in',
      });
      expect(claim).toEqual({ id: operation.id, step: 'hop1', attemptId: attemptAtBuild!.attemptId });
      expect(attemptAtBuild).not.toHaveProperty('signingStartedAt');
      expect(attemptAtSubmit).toMatchObject({ swapId: 'swap-1', signingStartedAt: expect.any(Number) });
      expect(swapSubmit).toHaveBeenCalledTimes(1);
      expect(getLastReported(operation.id)).toMatchObject({
        kind: 'swapRoute', state: 'running',
        steps: [{ id: 'hop1', state: 'running' }, { id: 'hop2', state: 'pending' }],
        route: { from: { tokenId: USDT, symbol: 'USDT' }, to: { tokenId: USDC_BASE, symbol: 'USDC' } },
      });
    });

  it('has the history show the route on the row of its first swap at once, and no hop beside it', async () => {
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);

    expect(jest.mocked(swapSubmit).mock.calls[0][4]).toMatchObject({
      id: 'swap-1',
      from: USDT,
      to: 'ton:native',
      route: {
        operationId: id,
        revision: 0,
        state: 'running',
        toAmount: '97.5',
        hops: [
          {
            from: USDT, to: 'ton:native', state: 'running', fromAmount: '100', toAmount: '20',
            route: 'dex', label: 'stonfi', swapId: 'swap-1',
          },
          { from: 'ton:native', to: USDC_BASE, state: 'waiting', fromAmount: '19.5', toAmount: '97.5' },
        ],
      },
    });

    await deliverFirstHop(id);

    const buildRouteFields = jest.mocked(swapCexCreateTransaction).mock.calls[0][4]!;
    expect(buildRouteFields('swap-2')).toEqual({ routeSwapId: 'swap-1' });
  });

  it('leaves a hop to another tab that kept its own attempt while this one quoted it, and builds nothing', async () => {
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    jest.mocked(swapEstimate).mockImplementationOnce((_accountId, request) => {
      // The other tab keeps its attempt at the hop between this tab's read of the record and its quote's answer
      saved.longOperations[id].local.attempts.hop2 = {
        attemptId: 'other-tab', build: { route: 'cex', request: {} }, requestedAt: Date.now(),
      };
      return Promise.resolve(cexEstimate(request.fromAmount!, '97'));
    });
    await deliverFirstHop(id);
    await jest.advanceTimersByTimeAsync(5000);

    expect(swapCexCreateTransaction).not.toHaveBeenCalled();
    expect(getKeptAttempt(id, 'hop2').attemptId).toBe('other-tab');
  });

  it('quotes a hop again when its build\'s new quote fell under the minimum, and sends that', async () => {
    jest.mocked(swapBuildTransfer).mockImplementationOnce(() => Promise.reject(
      new ApiServerError('Jupiter quote moved below the requested minimum output', 400),
    ));
    await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(10_000);

    // The refused build claimed nothing, so a new attempt takes the hop with a new quote
    const claims = jest.mocked(swapBuildTransfer).mock.calls.map(([, , , claim]) => claim!.attemptId);
    expect(claims).toHaveLength(2);
    expect(claims[1]).not.toBe(claims[0]);
    expect(getReportedEvents()).toEqual([]);
    expect(swapSubmit).toHaveBeenCalledTimes(1);
  });

  it('forgets its attempt at a hop another device took, and never reports that hop as not sent', async () => {
    jest.mocked(swapBuildTransfer).mockImplementationOnce((_accountId, _token, _request, claim) => {
      // The other device claimed the hop with its own attempt between this one's quote and its build
      setView(claim!.id, { hop1: 'submitted', hop1Result: 'running' });
      return Promise.reject(new ApiServerError('STEP_TAKEN', 409));
    });
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);

    expect(getKeptAttempt(id, 'hop1')).toBeUndefined();
    // Past the period a claim of this instance's would be asked for again in
    setView(id, { hop1: 'submitted', hop1Result: 'running' });
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    expect(getReportedEvents()).toEqual([]);
    expect(swapSubmit).not.toHaveBeenCalled();
  });

  it('builds no hop quoted through a kind of venue it does not know, and reports it once out of tries', async () => {
    jest.mocked(swapEstimate).mockImplementation((_accountId, request) => Promise.resolve(
      { ...quoteDex(request, '20'), route: 'bridge' } as never,
    ));
    await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(10 * 60_000);

    expect(swapBuildTransfer).not.toHaveBeenCalled();
    expect(swapCexCreateTransaction).not.toHaveBeenCalled();
    expect(getReportedEvents()).toEqual([{
      type: 'stepFailed', step: 'hop1', code: 'no_quote',
      message: 'The hop was quoted through an unknown kind of venue.',
    }]);
  });

  it('takes a quote that names TON as the backend wire does, and builds the hop with its own assets', async () => {
    jest.mocked(swapEstimate).mockImplementation((_accountId, request) => Promise.resolve(
      request.from === USDT
        ? { ...quoteDex(request, '20'), to: 'TON' }
        : cexEstimate(request.fromAmount!, '97'),
    ));

    await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);

    expect(getReportedEvents()).toEqual([]);
    const [[, , request]] = jest.mocked(swapBuildTransfer).mock.calls;
    expect(request).toMatchObject({ from: USDT, to: 'ton:native' });
    expect(swapSubmit).toHaveBeenCalledTimes(1);
  });

  it('gives up the claim a lost build answer left when the view showed the hop ready long after it', async () => {
    let claimedWith: string | undefined;
    // The backend claims the hop with the first attempt, and its answers are lost for longer than a reuse lasts while
    // the view still shows the hop ready; a new attempt finds the hop taken
    jest.mocked(swapBuildTransfer).mockImplementation((_accountId, _token, _request, claim) => {
      claimedWith ??= claim!.attemptId;
      return Promise.reject(claim!.attemptId === claimedWith
        ? new ApiServerError('Failed to fetch')
        : new ApiServerError('STEP_TAKEN', 409));
    });
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(3 * 60_000);

    // The attempt that took the hop is still kept, so the claim the view shows next is given up, not lost
    expect(getKeptAttempt(id, 'hop1')).toMatchObject({ attemptId: claimedWith });
    setView(id, { hop1: 'submitted', hop1Result: 'running' });
    await jest.advanceTimersByTimeAsync(5000);

    expect(getReportedEvents()).toEqual([{ type: 'stepAbandoned', step: 'hop1', fingerprint: claimedWith }]);
    expect(swapSubmit).not.toHaveBeenCalled();
  });

  it('waits for Continue on a LayerZero hop whose signing account could not be unlocked', async () => {
    jest.mocked(swapSubmit).mockRejectedValueOnce(new Error('Unable to unlock VT signing account'));
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);

    expect(getReportedEvents()).toEqual([]);
    expect(getKeptAttempt(id, 'hop1')).toMatchObject({ unsignedAt: expect.any(Number) });
    expect(getKeptAttempt(id, 'hop1')).not.toHaveProperty('signingStartedAt');
  });

  it('makes no new attempt at a hop the record\'s view shows claimed meanwhile, and keeps the one it holds',
    async () => {
      let firstAttempt: string | undefined;
      jest.mocked(swapBuildTransfer).mockImplementation((_accountId, _token, _request, claim) => {
        firstAttempt ??= claim!.attemptId;
        return Promise.reject(new ApiServerError('Failed to fetch'));
      });
      const { id } = await swapRouteStart(accountId, 'authorization', quote);
      await jest.advanceTimersByTimeAsync(55_000);
      // The record's view catches up with the claim while the next quote is under way
      jest.mocked(swapEstimate).mockImplementationOnce((_accountId, request) => {
        const record = saved.longOperations[id];
        record.view = { ...record.view, steps: record.view.steps.map((step: { id: string }) => (
          step.id === 'hop1' ? { ...step, state: 'submitted' } : step
        )) };
        return Promise.resolve(quoteDex(request, '20'));
      });
      await jest.advanceTimersByTimeAsync(2 * 60_000);

      const attempts = new Set(jest.mocked(swapBuildTransfer).mock.calls.map(([, , , claim]) => claim!.attemptId));
      expect([...attempts]).toEqual([firstAttempt]);
      expect(getKeptAttempt(id, 'hop1')).toMatchObject({ attemptId: firstAttempt });
    });

  it('answers a route that started as started even when reading it back fails', async () => {
    jest.spyOn(longOperations, 'readLongOperation').mockRejectedValueOnce(new Error('The storage is gone'));

    const operation = await swapRouteStart(accountId, 'authorization', quote);

    expect(operation).toMatchObject({ kind: 'swapRoute', state: 'running' });
  });

  it('answers a route whose start answer was lost as started, and sends its first hop once a read finds it',
    async () => {
      jest.mocked(callBackendPost).mockImplementationOnce((_path, body) => {
      // The backend created the operation, and its answer never came back
        secretHashes.set(body.operation.id, body.operation.secretHash);
        setView(body.operation.id, { hop1: 'ready' });
        return Promise.reject(new ApiServerError('Failed to fetch'));
      });

      // The app follows it rather than offer the swap again
      const operation = await swapRouteStart(accountId, 'authorization', quote);
      expect(operation).toMatchObject({ kind: 'swapRoute', state: 'running' });
      expect(Object.keys(saved.longOperations)).toEqual([operation.id]);
      await jest.advanceTimersByTimeAsync(10_000);

      expect(swapBuildTransfer).toHaveBeenCalledTimes(1);
      expect(swapSubmit).toHaveBeenCalledTimes(1);
    });

  it('forgets a route whose start the backend refused', async () => {
    jest.mocked(callBackendPost).mockRejectedValueOnce(new ApiServerError('ROUTE_RUNNING', 409));

    await expect(swapRouteStart(accountId, 'authorization', quote)).rejects.toThrow('ROUTE_RUNNING');

    expect(saved.longOperations).toEqual({});
  });

  it('leaves the attempt another tab kept alone when its own quote of the hop fails meanwhile', async () => {
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    jest.mocked(swapEstimate).mockImplementationOnce((_accountId, request) => {
      saved.longOperations[id].local.attempts.hop2 = {
        attemptId: 'other-tab', build: { route: 'cex', request: {} }, requestedAt: Date.now(),
      };
      // Under the 96.525 USDC the route was confirmed with
      return Promise.resolve(cexEstimate(request.fromAmount!, '90'));
    });
    await deliverFirstHop(id);
    await jest.advanceTimersByTimeAsync(5000);

    expect(getReportedEvents()).toEqual([]);
    expect(getKeptAttempt(id, 'hop2')).toEqual(expect.objectContaining({ attemptId: 'other-tab' }));
    expect(getKeptAttempt(id, 'hop2')).not.toHaveProperty('failure');
  });

  it('takes no quote through an exchange for a hop confirmed on a DEX, even one naming no exchange', async () => {
    jest.mocked(swapEstimate).mockImplementation((_accountId, request) => Promise.resolve(
      request.from === USDT
        ? { ...cexEstimate(request.fromAmount!, '20'), from: USDT, to: 'ton:native', cexLabel: undefined as never }
        : cexEstimate(request.fromAmount!, '97'),
    ));
    await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(5000);

    expect(swapBuildTransfer).not.toHaveBeenCalled();
    expect(swapCexCreateTransaction).not.toHaveBeenCalled();
  });

  it('builds a hop the best quote names another exchange for through the one the swap was confirmed with', async () => {
    jest.mocked(swapEstimate).mockImplementation((_accountId, request) => Promise.resolve(
      request.from === USDT
        ? quoteDex(request, '20')
        : { ...cexEstimate(request.fromAmount!, '97'), cexLabel: 'near-intents' as never },
    ));
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    await deliverFirstHop(id);
    await jest.advanceTimersByTimeAsync(5000);

    // The confirmed exchange quotes the hop again at the build, which holds it to the bound
    expect(swapCexCreateTransaction).toHaveBeenCalledWith(
      accountId, 'authorization', expect.objectContaining({ cexLabel: 'changelly' }), expect.anything(),
      expect.anything(),
    );
    expect(getReportedEvents()).toEqual([]);
  });

  it('quotes a hop again when the claim finds its build under the bound, and reports the price once out of tries',
    async () => {
      jest.mocked(swapBuildTransfer).mockRejectedValue(new ApiServerError('OPERATION_MISMATCH', 409));
      await swapRouteStart(accountId, 'authorization', quote);
      await jest.advanceTimersByTimeAsync(10 * 60_000);

      expect(jest.mocked(swapBuildTransfer).mock.calls.length).toBeGreaterThan(1);
      expect(getReportedEvents()).toEqual([expect.objectContaining({ type: 'stepFailed', code: 'price_moved' })]);
    });

  it('takes a new quote through the exchange the swap was confirmed with, whether it names Changelly or not',
    async () => {
    // The confirmed quote names Changelly, and the new one names none, as a quote of Changelly may
      jest.mocked(swapEstimate).mockImplementation((_accountId, request) => Promise.resolve(
        request.from === USDT
          ? quoteDex(request, '20')
          : { ...cexEstimate(request.fromAmount!, '97'), cexLabel: undefined as never },
      ));
      const { id } = await swapRouteStart(accountId, 'authorization', quote);
      await jest.advanceTimersByTimeAsync(0);
      await deliverFirstHop(id);
      await jest.advanceTimersByTimeAsync(10_000);

      expect(swapCexCreateTransaction).toHaveBeenCalledTimes(1);
    });

  it('sends the fee of an exchange deposit that pays the native coin of its own chain with its build', async () => {
    // USDT on TON sold for TON through an exchange: the deposit's gas comes out of the TON it pays
    const cexFirst: ApiSwapRouteQuote = {
      ...quote,
      hops: [
        { ...quote.hops[0], estimate: { ...cexEstimate('100', '20'), from: USDT, to: 'ton:native' } },
        quote.hops[1],
      ],
    };
    jest.mocked(swapEstimate).mockImplementation((_accountId, request) => Promise.resolve(
      request.from === USDT
        ? { ...cexEstimate(request.fromAmount!, '20'), from: USDT, to: 'ton:native' }
        : cexEstimate(request.fromAmount!, '97'),
    ));
    jest.mocked(checkTransactionDraft).mockResolvedValue({
      explainedFee: { realFee: { nativeSum: 15_000_000n }, fullFee: { nativeSum: 50_000_000n } },
    } as never);
    jest.mocked(swapCexCreateTransaction).mockImplementationOnce(() => new Promise(() => {}));

    await swapRouteStart(accountId, 'authorization', cexFirst);
    await jest.advanceTimersByTimeAsync(0);

    expect(swapCexCreateTransaction).toHaveBeenCalledWith(accountId, 'authorization', expect.objectContaining({
      from: USDT, to: 'ton:native', networkFee: '0.015',
    }), expect.anything(), expect.anything());
  });

  it('counts an exchange deposit of a native coin with the decimals of its chain, whatever the catalogue names',
    async () => {
      mockCatalogDecimals.ton = 10;
      const { id } = await swapRouteStart(accountId, 'authorization', quote);
      await jest.advanceTimersByTimeAsync(0);
      await deliverFirstHop(id);
      await jest.advanceTimersByTimeAsync(5000);

      expect(jest.mocked(swapCexSubmit).mock.calls.map(([, { amount, tokenAddress }]) => [amount, tokenAddress]))
        .toEqual([[19_400_000_000n, undefined]]);
    });

  describe('a first hop that deposits a token to an exchange', () => {
    async function run(from: string) {
      const estimate = { ...cexEstimate('100', '20'), from, to: 'ton:native' };
      const setHopView = (id: string, steps: Record<string, string>) => {
        setView(id, steps);
        const { hops } = views.get(id)!.data as { hops: { from: string }[] };
        hops[0].from = from;
      };
      jest.mocked(callBackendPost).mockImplementation((_path, body) => {
        secretHashes.set(body.operation.id, body.operation.secretHash);
        setHopView(body.operation.id, { hop1: 'ready' });
        return Promise.resolve({ operation: views.get(body.operation.id) });
      });
      jest.mocked(swapEstimate).mockResolvedValue(estimate);
      jest.mocked(swapCexCreateTransaction).mockImplementation((_accountId, _token, request, claim) => {
        setHopView(claim!.id, { hop1: 'submitted', hop1Result: 'running' });
        return Promise.resolve({
          swap: {
            id: 'swap-1', from, to: 'ton:native', fromAmount: request.fromAmount, toAmount: '20', networkFee: '0.01',
            cexLabel: 'changelly', cex: { payinAddress: 'EQpayin', payoutAddress: 'EQton' },
          },
          activity: {},
        } as never);
      });
      await swapRouteStart(accountId, 'authorization', {
        ...quote, hops: [{ ...quote.hops[0], from, estimate }, quote.hops[1]],
      });
      await jest.advanceTimersByTimeAsync(6000);
    }

    function getDeposits() {
      return jest.mocked(swapCexSubmit).mock.calls.map(([, { amount, tokenAddress }]) => [amount, tokenAddress]);
    }

    const NOT_SENT = [expect.objectContaining({ type: 'stepFailed', step: 'hop1', code: 'hop_not_sent' })];

    it('sends a token of the config by its id, and asks the chain nothing', async () => {
      await run(USDT);

      expect(getDeposits()).toEqual([[100_000_000n, USDT.split(':')[1]]]);
      expect(chains.ton.fetchTokenDecimals).not.toHaveBeenCalled();
    });

    it('orders nothing when the catalogue names other decimals for a token of the config', async () => {
      mockCatalogDecimals.usdt = 7;
      await run(USDT);

      expect(swapCexCreateTransaction).not.toHaveBeenCalled();
      expect(getDeposits()).toEqual([]);
      expect(getReportedEvents()).toEqual(NOT_SENT);
    });

    it('orders nothing when the chain names other decimals for a token the config does not have', async () => {
      jest.mocked(chains.ton.fetchTokenDecimals).mockResolvedValue(5);
      await run(NEW_TOKEN);

      expect(swapCexCreateTransaction).not.toHaveBeenCalled();
      expect(getReportedEvents()).toEqual(NOT_SENT);
    });

    it('waits while the chain does not tell the decimals, then sends the token by its id', async () => {
      jest.mocked(chains.ton.fetchTokenDecimals).mockRejectedValueOnce(new Error('The node is down'))
        .mockResolvedValue(6);
      await run(NEW_TOKEN);
      await jest.advanceTimersByTimeAsync(30_000);

      expect(getDeposits()).toEqual([[100_000_000n, NEW_TOKEN.split(':')[1]]]);
      expect(getReportedEvents()).toEqual([]);
    });

    it('stops once out of tries when the chain never tells the decimals', async () => {
      jest.mocked(chains.ton.fetchTokenDecimals).mockRejectedValue(new Error('The node is down'));
      await run(NEW_TOKEN);
      await jest.advanceTimersByTimeAsync(10 * 60_000);

      expect(swapCexCreateTransaction).not.toHaveBeenCalled();
      expect(getReportedEvents()).toEqual(NOT_SENT);
    });
  });

  it.each([
    ['for other assets than the hop swaps', { to: 'base:0x0000000000000000000000000000000000000001' }],
    ['of another exchange than the one confirmed', { cexLabel: 'near-intents' }],
  ])('pays no exchange order %s, and reports the hop as not sent', async (_, change) => {
    jest.mocked(swapCexCreateTransaction).mockImplementationOnce((_accountId, _token, request, claim) => {
      setView(claim!.id, { hop1: 'done', hop1Result: 'done', hop2: 'submitted', hop2Result: 'running' }, {}, '19.4');
      return Promise.resolve({
        swap: {
          id: 'swap-2', from: request.from, to: request.to, fromAmount: request.fromAmount, toAmount: request.toAmount,
          networkFee: '0.01', cexLabel: 'changelly', cex: { payinAddress: 'EQpayin', payoutAddress: '0xBASE' },
          ...change,
        },
        activity: {},
      } as never);
    });
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    await deliverFirstHop(id);
    await jest.advanceTimersByTimeAsync(10_000);

    expect(swapCexSubmit).not.toHaveBeenCalled();
    expect(getReportedEvents()).toEqual([expect.objectContaining({
      type: 'stepFailed', step: 'hop2', code: 'hop_not_sent', message: 'The exchange order does not match the hop.',
    })]);
    expect(swapCexFailUnpaid).toHaveBeenCalledWith(
      accountId, 'authorization', 'swap-2', 'The exchange order does not match the hop.',
    );
  });

  it('sends a later hop on an exchange, with the memo, to the address the order names', async () => {
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    await deliverFirstHop(id);
    await jest.advanceTimersByTimeAsync(5000);

    expect(jest.mocked(swapEstimate).mock.calls.at(-1)![1]).toMatchObject(
      { from: 'ton:native', to: USDC_BASE, fromAmount: '19.4', fromAddress: 'EQton', toAddress: '0xbase' },
    );
    expect(jest.mocked(swapCexCreateTransaction).mock.calls[0][3]).toMatchObject({ id, step: 'hop2' });
    expect(swapCexSubmit).toHaveBeenCalledWith('ton', expect.objectContaining({
      toAddress: 'EQpayin', amount: 19400000000n, payload: { type: 'comment', text: 'memo-1' },
    }), 'swap-2', undefined, undefined, expect.any(Function));
  });

  it('reports a later hop whose new quote falls below its bound, and builds nothing', async () => {
    jest.mocked(swapEstimate).mockImplementation((_accountId, request) => Promise.resolve(
      // The route was confirmed with at least 96.525 USDC
      request.from === USDT ? quoteDex(request, '20') : cexEstimate(request.fromAmount!, '96.02'),
    ));
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    await deliverFirstHop(id);

    expect(getReportedEvents()).toEqual([{
      type: 'stepFailed', step: 'hop2', code: 'price_moved', message: 'The price moved past the slippage.',
    }]);
    expect(swapCexCreateTransaction).not.toHaveBeenCalled();
  });

  it('never signs a hop again once it started signing, whatever the send answered', async () => {
    jest.mocked(swapSubmit).mockRejectedValue(new Error('Network request failed'));
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    setView(id, { hop1: 'submitted', hop1Result: 'running' });
    await jest.advanceTimersByTimeAsync(10 * 60_000);

    expect(swapBuildTransfer).toHaveBeenCalledTimes(1);
    expect(swapSubmit).toHaveBeenCalledTimes(1);
    expect(getReportedEvents()).toEqual([]);
  });

  describe('a chain that stops answering once a hop is built', () => {
    function goOffline(ms?: number) {
      jest.mocked(chains.ton.getWalletBalance).mockRejectedValue(new Error('Failed to fetch'));
      if (ms) setTimeout(() => jest.mocked(chains.ton.getWalletBalance).mockResolvedValue(tonAfter), ms);
    }

    async function deliverAndGoOffline(ms?: number) {
      const { id } = await swapRouteStart(accountId, 'authorization', quote);
      await jest.advanceTimersByTimeAsync(0);
      const createOrder = jest.mocked(swapCexCreateTransaction).getMockImplementation()!;
      jest.mocked(swapCexCreateTransaction).mockImplementationOnce((...args) => {
        const order = createOrder(...args);
        goOffline(ms);
        return order;
      });
      await deliverFirstHop(id);
      return id;
    }

    it('leaves the exchange deposit unsigned meanwhile, then sends it once', async () => {
      const id = await deliverAndGoOffline(30_000);
      await jest.advanceTimersByTimeAsync(20_000);
      expect(swapCexSubmit).not.toHaveBeenCalled();
      expect(getKeptAttempt(id, 'hop2')).not.toHaveProperty('signingStartedAt');

      await jest.advanceTimersByTimeAsync(5 * 60_000);
      expect(swapCexSubmit).toHaveBeenCalledTimes(1);
      expect(getReportedEvents().filter(({ type }) => type === 'stepFailed')).toEqual([]);
    });

    it('leaves the deposit unsigned as well when the chain does not answer at all', async () => {
      const { id } = await swapRouteStart(accountId, 'authorization', quote);
      await jest.advanceTimersByTimeAsync(0);
      const createOrder = jest.mocked(swapCexCreateTransaction).getMockImplementation()!;
      jest.mocked(swapCexCreateTransaction).mockImplementationOnce((...args) => {
        const order = createOrder(...args);
        jest.mocked(chains.ton.getWalletBalance).mockReturnValueOnce(new Promise(() => {}));
        return order;
      });
      await deliverFirstHop(id);
      await jest.advanceTimersByTimeAsync(10_000);
      expect(swapCexSubmit).not.toHaveBeenCalled();
      expect(getKeptAttempt(id, 'hop2')).not.toHaveProperty('signingStartedAt');

      await jest.advanceTimersByTimeAsync(60_000);
      expect(swapCexSubmit).toHaveBeenCalledTimes(1);
    });

    it('stops the swap once out of tries, as the hop was not sent', async () => {
      await deliverAndGoOffline();
      await jest.advanceTimersByTimeAsync(10 * 60_000);

      expect(swapCexSubmit).not.toHaveBeenCalled();
      expect(getReportedEvents().at(-1)).toMatchObject({ type: 'stepFailed', step: 'hop2', code: 'hop_funds_unknown' });
    });

    it('waits for Continue when the backend is out of reach for the next build too', async () => {
      jest.mocked(swapBuildTransfer).mockImplementationOnce((_accountId, _token, _request, claim) => {
        setView(claim!.id, { hop1: 'submitted', hop1Result: 'running' });
        goOffline();
        return Promise.resolve(BUILD as never);
      }).mockRejectedValue(new ApiServerError('Failed to fetch'));
      const { id } = await swapRouteStart(accountId, 'authorization', quote);
      await jest.advanceTimersByTimeAsync(10 * 60_000);

      expect(swapSubmit).not.toHaveBeenCalled();
      expect(getLastReported(id)).toMatchObject({ state: 'needsAuthorization' });
    });

    it('leaves a hop on a DEX unsigned meanwhile, then sends the build of the same claim', async () => {
      jest.mocked(swapBuildTransfer).mockImplementationOnce((_accountId, _token, _request, claim) => {
        setView(claim!.id, { hop1: 'submitted', hop1Result: 'running' });
        goOffline(3000);
        return Promise.resolve(BUILD as never);
      }).mockResolvedValue(BUILD as never);
      await swapRouteStart(accountId, 'authorization', quote);
      await jest.advanceTimersByTimeAsync(2000);
      expect(swapSubmit).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(40_000);
      const claims = jest.mocked(swapBuildTransfer).mock.calls.map(([, , , claim]) => claim);
      expect(claims.at(-1)).toEqual(claims[0]);
      expect(swapSubmit).toHaveBeenCalledTimes(1);
      expect(getReportedEvents()).toEqual([]);
    });
  });

  it('asks again with the same attempt for a build whose answer was lost, and signs what it answers', async () => {
    jest.mocked(swapBuildTransfer).mockImplementationOnce((_accountId, _token, _request, claim) => {
      setView(claim!.id, { hop1: 'submitted', hop1Result: 'running' });
      return Promise.reject(new ApiServerError('Failed to fetch'));
    });
    await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(5000);

    const claims = jest.mocked(swapBuildTransfer).mock.calls.map(([, , , claim]) => claim);
    expect(claims).toHaveLength(2);
    expect(claims[1]).toEqual(claims[0]);
    expect(swapSubmit).toHaveBeenCalledTimes(1);
  });

  it('asks again with the build it kept while the view has not caught up with the claim', async () => {
    jest.mocked(swapBuildTransfer).mockImplementationOnce(() => Promise.reject(new ApiServerError('Failed to fetch')));
    await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(5000);

    const builds = jest.mocked(swapBuildTransfer).mock.calls.map(([, , request, claim]) => ({ request, claim }));
    expect(builds).toHaveLength(2);
    expect(builds[1]).toEqual(builds[0]);
    expect(swapEstimate).toHaveBeenCalledTimes(1);
    expect(swapSubmit).toHaveBeenCalledTimes(1);
  });

  it('signs nothing once the run is cancelled while the hop is marked as signing', async () => {
    onWrite = (value) => {
      if (JSON.stringify(value).includes('signingStartedAt')) destroyOperations();
    };
    await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);

    expect(swapBuildTransfer).toHaveBeenCalledTimes(1);
    expect(swapSubmit).not.toHaveBeenCalled();
  });

  it('gives up a claim a restart left unsigned once it is stale, waits for Continue, then builds the hop anew',
    async () => {
      let attemptId: string | undefined;
      jest.mocked(swapBuildTransfer).mockImplementationOnce((_accountId, _token, _request, claim) => {
        attemptId = claim!.attemptId;
        setView(claim!.id, { hop1: 'submitted', hop1Result: 'running' });
        // The page reloads before the answer comes
        return new Promise(() => {});
      });
      const { id } = await swapRouteStart(accountId, 'authorization', quote);
      await jest.advanceTimersByTimeAsync(0);
      destroyOperations();
      initOperations((update) => updates.push(update));
      await operationsResume(id);

      // Another tab keeping the same record may still be about to sign it
      await jest.advanceTimersByTimeAsync(30_000);
      expect(getReportedEvents()).toEqual([]);

      await jest.advanceTimersByTimeAsync(2 * 60_000);
      // Given up, never reported as not sent: the route waits for the user rather than stopping
      expect(getReportedEvents()).toEqual([{ type: 'stepAbandoned', step: 'hop1', fingerprint: attemptId }]);
      expect(getKeptAttempt(id, 'hop1')).toMatchObject({
        attemptId, abandonedAt: expect.any(Number), abandonReportedAt: expect.any(Number),
      });
      expect(getLastReported(id)).toMatchObject({ state: 'needsAuthorization' });
      expect(swapSubmit).not.toHaveBeenCalled();

      await operationsResume(id, 'authorization');
      await jest.advanceTimersByTimeAsync(5000);

      // A new quote and a new attempt that takes the hop over from the given-up one
      expect(swapEstimate).toHaveBeenCalledTimes(2);
      const claims = jest.mocked(swapBuildTransfer).mock.calls.map(([, , , claim]) => claim);
      expect(claims).toHaveLength(2);
      expect(claims[1]).toEqual({ id, step: 'hop1', attemptId: expect.any(String), replaces: attemptId });
      expect(claims[1]!.attemptId).not.toBe(attemptId);
      expect(swapSubmit).toHaveBeenCalledTimes(1);
      expect(getReportedEvents()).toHaveLength(1);
    });

  it('builds a hop it gave up anew at once while it holds the authorization', async () => {
    let attemptId: string | undefined;
    jest.mocked(swapBuildTransfer).mockImplementationOnce((_accountId, _token, _request, claim) => {
      attemptId = claim!.attemptId;
      setView(claim!.id, { hop1: 'submitted', hop1Result: 'running' });
      return new Promise(() => {});
    });
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    destroyOperations();
    initOperations((update) => updates.push(update));
    await operationsResume(id, 'authorization');

    await jest.advanceTimersByTimeAsync(3 * 60_000);

    expect(getReportedEvents()).toEqual([{ type: 'stepAbandoned', step: 'hop1', fingerprint: attemptId }]);
    const claims = jest.mocked(swapBuildTransfer).mock.calls.map(([, , , claim]) => claim);
    expect(claims.at(-1)).toMatchObject({ replaces: attemptId });
    expect(swapSubmit).toHaveBeenCalledTimes(1);
  });

  it('never signs a claim it gave up, even from the run that built it', async () => {
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    jest.mocked(swapSubmit).mockClear();
    jest.mocked(swapCexCreateTransaction).mockImplementationOnce((_accountId, _token, request, claim) => {
      // Another tab gives the claim up while this one waits for the exchange's address
      setView(claim!.id, { hop1: 'done', hop1Result: 'done', hop2: 'submitted', hop2Result: 'running' }, {}, '19.4');
      return Promise.resolve({
        swap: {
          id: 'swap-2', fromAmount: request.fromAmount, networkFee: '0.01', cexLabel: 'changelly',
          cex: { payinAddress: 'EQpayin', payinExtraId: 'memo-1', payoutAddress: '0xBASE' },
        },
        activity: {},
      } as never);
    });
    await deliverFirstHop(id);
    const attempt = getKeptAttempt(id, 'hop2');
    saved.longOperations[id].local.attempts.hop2 = { ...attempt, abandonedAt: Date.now() };
    await jest.advanceTimersByTimeAsync(10_000);

    expect(swapCexSubmit).not.toHaveBeenCalled();
    expect(getKeptAttempt(id, 'hop2')).not.toHaveProperty('signingStartedAt');
  });

  it.each([
    ['another tab reported the claim as not sent', (id: string) => {
      const attempt = getKeptAttempt(id, 'hop2');
      const failure = { code: 'hop_not_sent', message: 'The hop was not sent.', fingerprint: attempt.attemptId };
      saved.longOperations[id].local.attempts.hop2 = { ...attempt, failure: { ...failure, reportedAt: Date.now() } };
    }],
    ['the route stopped', (id: string) => setView(
      id,
      { hop1: 'done', hop1Result: 'done', hop2: 'submitted', hop2Result: 'failed' },
      { state: 'needsAttention', error: { code: 'hop_not_sent', message: 'Not sent.' } },
      '19.4',
    )],
  ])('sends no deposit when %s while the exchange made its address ready', async (_, interfere) => {
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    await deliverFirstHop(id);
    expect(swapCexCreateTransaction).toHaveBeenCalledTimes(1);

    interfere(id);
    await jest.advanceTimersByTimeAsync(10_000);

    expect(swapCexSubmit).not.toHaveBeenCalled();
    expect(getKeptAttempt(id, 'hop2')).not.toHaveProperty('signingStartedAt');
  });

  it('reports a hop the wallet refused before anything was sent as not sent', async () => {
    jest.mocked(swapSubmit).mockResolvedValue({ error: 'InsufficientBalance' });
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);

    expect(getReportedEvents()).toEqual([{
      type: 'stepFailed', step: 'hop1', code: 'hop_not_sent', message: 'InsufficientBalance',
      fingerprint: getKeptAttempt(id, 'hop1').attemptId,
    }]);
  });

  it('waits for a fresh authorization for a hop whose secret could not be read, and signs its claim with it',
    async () => {
      jest.mocked(swapSubmit).mockResolvedValueOnce({ error: 'InvalidPassword' });
      const { id } = await swapRouteStart(accountId, 'authorization', quote);
      await jest.advanceTimersByTimeAsync(0);

      // Nothing was signed, so the mark goes and nothing is reported
      expect(getReportedEvents()).toEqual([]);
      expect(getKeptAttempt(id, 'hop1')).not.toHaveProperty('signingStartedAt');
      expect(getLastReported(id)?.state).toBe('needsAuthorization');

      await operationsResume(id, 'fresh-authorization');
      await jest.advanceTimersByTimeAsync(0);
      expect(swapBuildTransfer).toHaveBeenCalledTimes(2);
      expect(jest.mocked(swapBuildTransfer).mock.calls[1][3]).toEqual(jest.mocked(swapBuildTransfer).mock.calls[0][3]);
      expect(jest.mocked(swapSubmit).mock.calls.map((call) => call[2]))
        .toEqual(['authorization', 'fresh-authorization']);
      expect(getKeptAttempt(id, 'hop1').signingStartedAt).toEqual(expect.any(Number));
    });

  it('waits for a fresh authorization for a hop whose build could not read the key after its claim', async () => {
    jest.mocked(swapBuildTransfer).mockImplementationOnce((_accountId, _token, _request, claim) => {
      setView(claim!.id, { hop1: 'submitted', hop1Result: 'running' });
      return Promise.reject(new Error('InvalidPassword'));
    });
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(5000);

    // The claimed hop is not reported as not sent: it waits for Continue
    expect(getReportedEvents()).toEqual([]);
    expect(getKeptAttempt(id, 'hop1').unsignedAt).toEqual(expect.any(Number));
    expect(getLastReported(id)?.state).toBe('needsAuthorization');

    await operationsResume(id, 'fresh-authorization');
    await jest.advanceTimersByTimeAsync(0);
    expect(jest.mocked(swapBuildTransfer).mock.calls[1][3]).toEqual(jest.mocked(swapBuildTransfer).mock.calls[0][3]);
    expect(jest.mocked(swapSubmit).mock.calls.map((call) => call[2])).toEqual(['fresh-authorization']);
  });

  it('spends no more than the confirmed quote allows, whatever the view gives a hop', async () => {
    jest.mocked(swapEstimate).mockImplementation((_accountId, request) => Promise.resolve(
      request.from === USDT ? quoteDex(request, '20') : cexEstimate(request.fromAmount!, '99.5'),
    ));
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    // The second hop was confirmed at 19.5 TON, and the slippage of 1% leaves it room up to 19.89
    await deliverFirstHop(id, '25');
    await jest.advanceTimersByTimeAsync(5000);

    expect(jest.mocked(swapEstimate).mock.calls.at(-1)![1]).toMatchObject({ fromAmount: '19.89' });
    expect(swapCexSubmit).toHaveBeenCalledWith(
      'ton', expect.objectContaining({ amount: 19890000000n }), 'swap-2', undefined, undefined, expect.any(Function),
    );
  });

  it.each([
    // 19.7 TON more in the wallet, and the 0.2 of the fee
    ['what arrived', '0.2', '19.9'],
    ['what arrived and a usual fee, however large the quoted one is', '900', '20.7'],
  ])('spends no more of the wallet\'s own coin than %s', async (_, realNetworkFee, spent) => {
    const large: ApiSwapRouteQuote = {
      ...quote,
      hops: [
        { ...quote.hops[0], estimate: dexEstimate('100', '1000', '19.8') },
        { ...quote.hops[1], estimate: cexEstimate('1000', '97.5') },
      ],
    };
    jest.mocked(swapEstimate).mockResolvedValueOnce({ ...dexEstimate('100', '1000', '995'), realNetworkFee });
    const { id } = await swapRouteStart(accountId, 'authorization', large);
    await jest.advanceTimersByTimeAsync(0);
    await deliverFirstHop(id, '1000');
    await jest.advanceTimersByTimeAsync(5000);

    expect(jest.mocked(swapEstimate).mock.calls.at(-1)![1]).toMatchObject({ from: 'ton:native', fromAmount: spent });
    expect(swapCexSubmit).toHaveBeenCalledTimes(1);
  });

  it('sends a hop in full after one whose fee is above what is counted back', async () => {
    jest.mocked(swapEstimate).mockResolvedValueOnce({ ...dexEstimate('100', '20', '19.81'), realNetworkFee: '1.4' });
    // 19.9 TON delivered less 1.4 of gas: with only 1 TON of it counted, less than the 19.602 the hop had to deliver
    tonAfter = 23_500_000_000n;
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    await deliverFirstHop(id);
    await jest.advanceTimersByTimeAsync(5000);

    expect(jest.mocked(swapEstimate).mock.calls.at(-1)![1]).toMatchObject({ from: 'ton:native', fromAmount: '19.4' });
    expect(swapCexSubmit).toHaveBeenCalledTimes(1);
    expect(getReportedEvents()).toEqual([]);
  });

  it('waits for the delivery the node does not show yet, then sends the hop', async () => {
    tonAfter = TON_BEFORE;
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    await deliverFirstHop(id);
    expect(swapEstimate).toHaveBeenCalledTimes(1);

    tonAfter = 24_700_000_000n;
    jest.mocked(chains.ton.getWalletBalance).mockResolvedValue(tonAfter);
    await jest.advanceTimersByTimeAsync(30_000);

    expect(jest.mocked(swapEstimate).mock.calls.at(-1)![1]).toMatchObject({ fromAmount: '19.4' });
    expect(swapCexSubmit).toHaveBeenCalledTimes(1);
    expect(getReportedEvents()).toEqual([]);
  });

  it.each([
    ['94', []],
    ['94.6', [expect.objectContaining({ type: 'stepFailed', step: 'hop2', code: 'price_moved' })]],
  ])('holds the last hop to the minimum of the route, %s, though a smaller share would allow less', async (
    toMinAmount, events,
  ) => {
    jest.mocked(swapEstimate).mockImplementation((_accountId, request) => Promise.resolve(
      request.from === USDT ? quoteDex(request, '20') : cexEstimate(request.fromAmount!, '94.5'),
    ));
    const { id } = await swapRouteStart(accountId, 'authorization', { ...quote, toMinAmount });
    await jest.advanceTimersByTimeAsync(0);
    // The bound of 18.9 TON alone is 93.555 USDC
    setView(id, { hop1: 'done', hop1Result: 'done', hop2: 'ready' }, {}, '18.9');
    await jest.advanceTimersByTimeAsync(5000);

    expect(swapCexCreateTransaction).toHaveBeenCalledTimes(events.length ? 0 : 1);
    expect(getReportedEvents()).toEqual(events);
  });

  it('stops a hop whose delivery never shows in the wallet, whatever the fee, and builds nothing', async () => {
    jest.mocked(swapEstimate).mockResolvedValueOnce({ ...dexEstimate('100', '20', '19.81'), realNetworkFee: '900' });
    tonAfter = TON_BEFORE;
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    await deliverFirstHop(id);
    await jest.advanceTimersByTimeAsync(10 * 60_000);

    expect(swapCexCreateTransaction).not.toHaveBeenCalled();
    expect(getReportedEvents()).toEqual([expect.objectContaining({
      type: 'stepFailed', step: 'hop2', code: 'hop_not_arrived',
    })]);

    // The backend knows no such reason and stops the route with its own
    setView(
      id, { hop1: 'done', hop1Result: 'done', hop2: 'failed' },
      { state: 'needsAttention', error: { code: 'hop_not_sent', message: 'Not sent.' } }, '19.4',
    );
    await jest.advanceTimersByTimeAsync(60_000);
    expect(getLastReported(id)).toMatchObject({ state: 'needsAttention', error: { code: 'hop_not_arrived' } });
  });

  it('stops a hop without a word of where its coin is when the balance could not be read', async () => {
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    setView(id, { hop1: 'done', hop1Result: 'done', hop2: 'ready' }, {}, '19.4');
    jest.mocked(chains.ton.getWalletBalance).mockRejectedValue(new Error('The node is down'));
    await jest.advanceTimersByTimeAsync(10 * 60_000);

    expect(getReportedEvents()).toEqual([expect.objectContaining({
      type: 'stepFailed', step: 'hop2', code: 'hop_funds_unknown',
    })]);
    setView(
      id, { hop1: 'done', hop1Result: 'done', hop2: 'failed' },
      { state: 'needsAttention', error: { code: 'hop_not_sent', message: 'Not sent.' } }, '19.4',
    );
    await jest.advanceTimersByTimeAsync(60_000);
    expect(getLastReported(id)).toMatchObject({ error: { code: 'hop_funds_unknown' } });
  });

  describe('a coin spent elsewhere while the exchange makes its address ready', () => {
    async function spendBeforeDeposit(amount: bigint) {
      jest.mocked(swapEstimate).mockImplementation((_accountId, request) => Promise.resolve(
        request.from === USDT ? quoteDex(request, '20') : cexEstimate(request.fromAmount!, '99.5'),
      ));
      const createOrder = jest.mocked(swapCexCreateTransaction).getMockImplementation()!;
      jest.mocked(swapCexCreateTransaction).mockImplementation((...args) => {
        const order = createOrder(...args);
        setView(
          args[3]!.id, { hop1: 'done', hop1Result: 'done', hop2: 'submitted', hop2Result: 'running' }, {}, '19.7',
        );
        return order;
      });
      const { id } = await swapRouteStart(accountId, 'authorization', quote);
      await jest.advanceTimersByTimeAsync(0);
      await deliverFirstHop(id, '19.7');
      expect(swapCexCreateTransaction).toHaveBeenCalledTimes(1);
      const { attemptId } = getKeptAttempt(id, 'hop2');

      tonAfter -= amount;
      jest.mocked(chains.ton.getWalletBalance).mockResolvedValue(tonAfter);
      await jest.advanceTimersByTimeAsync(10_000);
      expect(swapCexSubmit).not.toHaveBeenCalled();
      expect(getKeptAttempt(id, 'hop2')).not.toHaveProperty('signingStartedAt');

      await jest.advanceTimersByTimeAsync(5 * 60_000);
      return attemptId;
    }

    it('makes the deposit anew for what is left', async () => {
      const attemptId = await spendBeforeDeposit(250_000_000n);

      expect(jest.mocked(swapCexSubmit).mock.calls.map(([, { amount }]) => amount)).toEqual([19_650_000_000n]);
      expect(jest.mocked(swapCexCreateTransaction).mock.calls.at(-1)![3]).toMatchObject({ replaces: attemptId });
    });

    it('stops the swap when too little is left', async () => {
      await spendBeforeDeposit(1_000_000_000n);

      expect(swapCexSubmit).not.toHaveBeenCalled();
      expect(getReportedEvents().at(-1)).toMatchObject({ type: 'stepFailed', step: 'hop2', code: 'hop_not_arrived' });
    });
  });

  it('leaves the swap of a hop open when its send may have gone, and fails it when it was refused', async () => {
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    await deliverFirstHop(id);
    await jest.advanceTimersByTimeAsync(10_000);

    const isDexSwapOpen = jest.mocked(swapSubmit).mock.calls[0][10]!;
    const isOrderOpen = jest.mocked(swapCexSubmit).mock.calls[0][5]!;
    for (const isOpen of [isDexSwapOpen, isOrderOpen]) {
      expect(isOpen(new Error('Failed to fetch'))).toBe(true);
      expect(isOpen('InvalidPassword')).toBe(true);
      expect(isOpen('InsufficientBalance')).toBe(false);
      expect(isOpen('SwapSafetyCheckFailed')).toBe(false);
      expect(isOpen('EvmGaslessFeeAboveLimit')).toBe(false);
    }
  });

  describe('a second hop of 19.8 TON left unsigned, as its key could not be read', () => {
    let id: string;
    let attemptId: string;

    beforeEach(async () => {
      jest.mocked(swapEstimate).mockImplementation((_accountId, request) => Promise.resolve(
        request.from === USDT ? quoteDex(request, '20') : cexEstimate(request.fromAmount!, '99.5'),
      ));
      jest.mocked(swapCexCreateTransaction).mockImplementation((_accountId, _token, request, claim) => {
        setView(claim!.id, { hop1: 'done', hop1Result: 'done', hop2: 'submitted', hop2Result: 'running' }, {}, '19.8');
        return Promise.resolve({
          swap: {
            id: 'swap-2', from: request.from, to: request.to, fromAmount: request.fromAmount, toAmount: '99.5',
            networkFee: '0.01', cexLabel: 'changelly',
            cex: { payinAddress: 'EQpayin', payinExtraId: 'memo-1', payoutAddress: '0xBASE' },
          },
          activity: {},
        } as never);
      });
      jest.mocked(swapCexSubmit).mockResolvedValueOnce({ error: 'InvalidPassword' } as never);
      ({ id } = await swapRouteStart(accountId, 'authorization', quote));
      await jest.advanceTimersByTimeAsync(0);
      await deliverFirstHop(id, '19.8');
      await jest.advanceTimersByTimeAsync(5000);
      attemptId = getKeptAttempt(id, 'hop2').attemptId;
      expect(getLastReported(id)?.state).toBe('needsAuthorization');
    });

    function getSentAmounts() {
      return jest.mocked(swapCexSubmit).mock.calls.map(([, { amount }]) => amount);
    }

    it('is built anew for what is left once the user spent some of the coin', async () => {
      // 0.25 TON sent elsewhere leaves 19.65 of the 19.9 delivered
      tonAfter = 24_450_000_000n;
      jest.mocked(chains.ton.getWalletBalance).mockResolvedValue(tonAfter);
      await operationsResume(id, 'fresh-authorization');
      await jest.advanceTimersByTimeAsync(3 * 60_000);

      expect(getSentAmounts()).toEqual([19_800_000_000n, 19_650_000_000n]);
      expect(getReportedEvents()).toEqual([{ type: 'stepAbandoned', step: 'hop2', fingerprint: attemptId }]);
      expect(jest.mocked(swapCexCreateTransaction).mock.calls.at(-1)![3]).toMatchObject({ replaces: attemptId });
    });

    it('waits while the balance cannot be read, then goes with the build it kept', async () => {
      jest.mocked(chains.ton.getWalletBalance).mockRejectedValue(new Error('The node is down'));
      await operationsResume(id, 'fresh-authorization');
      // Past the pause before a deposit is sent, and the first try again
      await jest.advanceTimersByTimeAsync(6000);
      expect(getSentAmounts()).toHaveLength(1);

      jest.mocked(chains.ton.getWalletBalance).mockResolvedValue(tonAfter);
      await jest.advanceTimersByTimeAsync(30_000);

      expect(getSentAmounts()).toEqual([19_800_000_000n, 19_800_000_000n]);
      expect(getKeptAttempt(id, 'hop2')).toMatchObject({ attemptId, signingStartedAt: expect.any(Number) });
      expect(getReportedEvents()).toEqual([]);
    });
  });

  describe('a route from USDC on Base to ETH on Base, then to ETH on Ethereum, by a wallet with 10 ETH', () => {
    const FEE = '0.00001';
    const baseQuote: ApiSwapRouteQuote = {
      ...quote,
      fromAmount: '50',
      toAmount: '0.0297',
      toMinAmount: '0.0294',
      hops: [
        baseHop(USDC_BASE, 'base:native', '50', '0.0305'),
        baseHop('base:native', 'ethereum:native', '0.03', '0.0297'),
      ],
    };

    function baseHop(from: string, to: string, fromAmount: string, toAmount: string) {
      const toMinAmount = String(Number(toAmount) * 0.99);
      const estimate = {
        ...dexEstimate(fromAmount, toAmount, toMinAmount), dexRouterLabel: 'lifi' as never, from, to,
        networkFee: FEE, realNetworkFee: FEE,
      };
      return { from, to, estimate };
    }

    function setBaseView(id: string, steps: Record<string, string>, from = USDC_BASE) {
      const isDelivered = steps.hop1Result === 'done';
      jest.mocked(chains.base.getWalletBalance).mockResolvedValue(10_000_000_000_000_000_000n
        + (isDelivered ? 30_000_000_000_000_000n : 0n));
      setView(id, steps, {
        data: {
          route: {
            from, to: 'ethereum:native', fromAmount: '50', toAmount: '0.0297', toMinAmount: '0.0294', slippage: 1,
          },
          addresses: { base: '0xbase', ethereum: '0xethereum' },
          hops: [{
            from, to: 'base:native', fromChain: 'base', toChain: 'base', toDecimals: 18, isToNative: true,
            quotedFromAmount: '50', quotedToAmount: '0.0305', quotedToMinAmount: '0.0301', fromAmount: '50',
          }, {
            from: 'base:native', to: 'ethereum:native', fromChain: 'base', toChain: 'ethereum', toDecimals: 18,
            isToNative: true, quotedFromAmount: '0.03', quotedToAmount: '0.0297', quotedToMinAmount: '0.0294',
            ...(isDelivered && { fromAmount: '0.03' }),
          }],
        },
      });
    }

    /** Runs the route up to its last hop, each hop quoted anew at the fee given for it */
    async function run(fees: { hop1: string; hop2: string }, from = USDC_BASE) {
      const [first, second] = baseQuote.hops;
      jest.mocked(fetchStoredAccount).mockResolvedValue({
        type: 'bip39',
        byChain: { ton: { address: 'EQton' }, base: { address: '0xbase' }, ethereum: { address: '0xethereum' } },
      } as never);
      jest.mocked(callBackendPost).mockImplementation((_path, body) => {
        secretHashes.set(body.operation.id, body.operation.secretHash);
        setBaseView(body.operation.id, { hop1: 'ready' }, from);
        return Promise.resolve({ operation: views.get(body.operation.id) });
      });
      jest.mocked(swapEstimate).mockImplementation((_accountId, request) => Promise.resolve(
        request.from === from
          ? { ...first.estimate, from, fromAmount: request.fromAmount!, realNetworkFee: fees.hop1 } as never
          : { ...second.estimate, fromAmount: request.fromAmount!, realNetworkFee: fees.hop2 } as never,
      ));
      jest.mocked(swapBuildTransfer).mockImplementation((_accountId, _token, _request, claim) => {
        setBaseView(claim!.id, claim!.step === 'hop1'
          ? { hop1: 'submitted', hop1Result: 'running' }
          : { hop1: 'done', hop1Result: 'done', hop2: 'submitted', hop2Result: 'running' }, from);
        return Promise.resolve({ ...BUILD, id: `swap-${claim!.step}`, chain: 'base' } as never);
      });
      jest.mocked(chains.base.getWalletBalance).mockResolvedValue(10_000_000_000_000_000_000n);
      const { id } = await swapRouteStart(accountId, 'authorization', {
        ...baseQuote, hops: [{ ...first, from }, second],
      });
      await jest.advanceTimersByTimeAsync(0);
      if (!getReportedEvents().length) {
        setBaseView(id, { hop1: 'done', hop1Result: 'done', hop2: 'ready' }, from);
      }
      await jest.advanceTimersByTimeAsync(5000);
    }

    function getBuiltFees() {
      return jest.mocked(swapBuildTransfer).mock.calls.map(([, , { networkFee }]) => networkFee);
    }

    it('stops the sale of the ETH that arrived when its new quote asks 9.99 ETH of network fee', async () => {
      await run({ hop1: FEE, hop2: '9.99' });

      expect(getBuiltFees()).toEqual([FEE]);
      expect(swapSubmit).toHaveBeenCalledTimes(1);
      expect(getReportedEvents()).toEqual([{
        type: 'stepFailed', step: 'hop2', code: 'hop_not_sent', message: 'The network fee is too high.',
      }]);
    });

    it('stops the sale of a token when its new quote asks 9.99 ETH of network fee', async () => {
      await run({ hop1: '9.99', hop2: FEE });

      expect(swapBuildTransfer).not.toHaveBeenCalled();
      expect(swapSubmit).not.toHaveBeenCalled();
      expect(getReportedEvents()).toEqual([{
        type: 'stepFailed', step: 'hop1', code: 'hop_not_sent', message: 'The network fee is too high.',
      }]);
    });

    it('stops a hop of a token that names no chain, as nothing tells the limit of its fee', async () => {
      await run({ hop1: FEE, hop2: FEE }, USDC_BASE.split(':')[1]);

      expect(swapBuildTransfer).not.toHaveBeenCalled();
      expect(getReportedEvents()).toEqual([expect.objectContaining({
        type: 'stepFailed', step: 'hop1', code: 'hop_not_sent',
      })]);
    });

    it('sends both hops for the message fee a bridge to Ethereum takes', async () => {
      await run({ hop1: '0.0012', hop2: '0.0012' });

      expect(getBuiltFees()).toEqual(['0.0012', '0.0012']);
      expect(swapSubmit).toHaveBeenCalledTimes(2);
      expect(getReportedEvents()).toEqual([]);
    });
  });

  describe('the slippage of a route, one for all its hops', () => {
    interface Leg {
      from: string;
      to: string;
      fromAmount: string;
      toAmount: string;
      gasReserve?: string;
      isExchange?: boolean;
    }

    const FIRST: Leg = { from: USDT, to: 'ton:native', fromAmount: '100', toAmount: '20.5', gasReserve: '0.5' };
    /** 100 USDT -> 20.5 TON, of which 20 go on -> 100 NEW, each on a DEX */
    const TWO_HOPS: Leg[] = [FIRST, { from: 'ton:native', to: NEW_TOKEN, fromAmount: '20', toAmount: '100' }];
    /** The same with the second hop on an exchange */
    const VIA_EXCHANGE: Leg[] = [
      FIRST, { from: 'ton:native', to: USDC_BASE, fromAmount: '20', toAmount: '100', isExchange: true },
    ];
    /** 100 USDT -> 20.5 TON, of which 20 go on -> 0.031 ETH, of which 0.03 go on -> 100 USDC */
    const THREE_HOPS: Leg[] = [
      FIRST,
      {
        from: 'ton:native', to: 'base:native', fromAmount: '20', toAmount: '0.031', gasReserve: '0.001',
        isExchange: true,
      },
      { from: 'base:native', to: USDC_BASE, fromAmount: '0.03', toAmount: '100' },
    ];

    let legs: Leg[];
    /** What the venue of a hop quotes for its coin now, and what it promises of that at a slippage */
    let outputs: Record<string, string>;
    let promise: (slippage: number) => number;

    beforeEach(() => {
      outputs = {};
      promise = (slippage) => 1 - slippage / 100;
      jest.mocked(swapEstimate).mockImplementation((_accountId, request) => {
        const { isExchange, toAmount } = legs.find(({ from }) => from === request.from)!;
        const estimate = toEstimate(
          { ...request, fromAmount: request.fromAmount!, toAmount: outputs[request.from] ?? toAmount, isExchange },
        );
        return Promise.resolve(estimate.route === 'cex' ? estimate : {
          ...estimate, toMinAmount: Big(estimate.toAmount).times(promise(request.slippage!)).round(9, 0).toFixed(),
        });
      });
      jest.mocked(swapBuildTransfer).mockImplementation((_accountId, _token, request, claim) => {
        setLegsView(claim!.id, getDelivered(claim!.id), true);
        return Promise.resolve({ ...BUILD, chain: request.from.split(':')[0] } as never);
      });
      jest.mocked(swapCexCreateTransaction).mockImplementation((_accountId, _token, request, claim) => {
        setLegsView(claim!.id, getDelivered(claim!.id), true);
        const { from, to, fromAmount } = request;
        return Promise.resolve({
          swap: {
            id: 'swap-cex', from, to, fromAmount, toAmount: outputs.order ?? outputs[from], networkFee: '0.01',
            cexLabel: 'near-intents', cex: { payinAddress: 'EQpayin', payoutAddress: '0xbase' },
          },
          activity: {},
        } as never);
      });
    });

    function toEstimate({ from, to, fromAmount, toAmount, isExchange }: Leg) {
      return isExchange
        ? { ...cexEstimate(fromAmount, toAmount), from, to, cexLabel: 'near-intents' as const }
        : { ...quoteDex({ fromAmount, slippage: 5 }, toAmount), from, to, realNetworkFee: '0.00001' };
    }

    /** The backend's view once each hop of `delivered` left that much for the hop after it */
    function setLegsView(id: string, delivered: string[], isSubmitted = false) {
      const toUnits = (amount: string | undefined, decimals: number) => (
        BigInt(Big(amount ?? 0).plus(delivered.length ? 1 : 0).times(10 ** decimals).toFixed(0))
      );
      jest.mocked(chains.ton.getWalletBalance).mockResolvedValue(TON_BEFORE + toUnits(delivered[0], 9));
      jest.mocked(chains.base.getWalletBalance).mockResolvedValue(toUnits(delivered[1], 18));
      setView(id, {}, {
        steps: legs.flatMap((_, index) => {
          const isDone = index < delivered.length;
          const current = isSubmitted ? 'submitted' : 'ready';
          return [
            {
              id: `hop${index + 1}`, actor: 'client',
              state: isDone ? 'done' : index === delivered.length ? current : 'pending',
            },
            { id: `hop${index + 1}Result`, actor: 'backend', state: isDone ? 'done' : 'pending' },
          ];
        }) as ApiOperationView['steps'],
        data: {
          route: {
            from: USDT, to: legs.at(-1)!.to, fromAmount: '100', toAmount: '100', toMinAmount: '90', slippage: 5,
          },
          addresses: ADDRESSES,
          hops: legs.map(({ from, to, fromAmount, toAmount, gasReserve }, index) => ({
            from, to, fromChain: from.split(':')[0], toChain: to.split(':')[0], toDecimals: 9,
            isToNative: to.endsWith('native'), quotedFromAmount: fromAmount, quotedToAmount: toAmount,
            quotedToMinAmount: toAmount, gasReserve, fromAmount: index ? delivered[index - 1] : '100',
          })),
          delivered,
        },
      });
    }

    function getDelivered(id: string) {
      return (views.get(id)!.data as { delivered: string[] }).delivered;
    }

    async function estimateRoute(slippage = 5) {
      const to = legs.at(-1)!.to;
      jest.mocked(callBackendPost).mockResolvedValueOnce({
        ...quote, toAmount: '100', toMinAmount: '90', slippage,
        hops: legs.map((leg) => (
          { from: leg.from, to: leg.to, estimate: toEstimate(leg), gasReserve: leg.gasReserve }
        )),
      });
      return await swapRouteEstimate(
        accountId, { from: USDT, to, fromAmount: '100', slippage },
      ) as ApiSwapRouteQuote;
    }

    /** Confirms a route as it was shown, and sends its first hop */
    async function confirm(route: Leg[], slippage = 5) {
      legs = route;
      const shown = await estimateRoute(slippage);
      expect(shown).toMatchObject({ toAmount: '100', toMinAmount: slippage === 5 ? '95' : '99.5' });
      jest.mocked(callBackendPost).mockImplementationOnce((_path, body) => {
        secretHashes.set(body.operation.id, body.operation.secretHash);
        setLegsView(body.operation.id, []);
        return Promise.resolve({ operation: views.get(body.operation.id) });
      });
      // The route reads the balances before its first hop
      jest.mocked(chains.base.getWalletBalance).mockResolvedValue(0n);
      const { id } = await swapRouteStart(accountId, 'authorization', shown);
      await jest.advanceTimersByTimeAsync(0);
      return id;
    }

    async function deliver(id: string, ...delivered: string[]) {
      setLegsView(id, delivered);
      await jest.advanceTimersByTimeAsync(10_000);
    }

    function getBuilds() {
      return jest.mocked(swapBuildTransfer).mock.calls
        .map(([, , { from, slippage, toMinAmount }]) => ({ from, slippage, toMinAmount }));
    }

    const PRICE_MOVED = { type: 'stepFailed', code: 'price_moved', message: 'The price moved past the slippage.' };

    it('leaves the first hop what the gas reserve after it does not take', async () => {
      await confirm(TWO_HOPS);

      // 19 TON buy the 95 NEW shown, and 0.5 stay for gas: 19.5 of 20.5 TON is 4.87% less
      expect(getBuilds()).toEqual([{ from: USDT, slippage: 4.77, toMinAmount: '19.52215' }]);
    });

    it('leaves a hop all the slippage when the one before it did better than expected', async () => {
      const id = await confirm(TWO_HOPS);
      outputs['ton:native'] = '102.5';
      await deliver(id, '20.5');

      expect(getBuilds()[1]).toEqual({ from: 'ton:native', slippage: 5, toMinAmount: '97.375' });
    });

    it('leaves a hop what the one before it did not lose', async () => {
      const id = await confirm(TWO_HOPS);
      // 3% less than expected arrived
      outputs['ton:native'] = '97';
      await deliver(id, '19.4');

      expect(getBuilds()[1]).toEqual({ from: 'ton:native', slippage: 1.96, toMinAmount: '95.0988' });
      expect(getReportedEvents()).toEqual([]);
    });

    it('takes a move of the price between the hops out of the same slippage', async () => {
      const id = await confirm(TWO_HOPS);
      outputs['ton:native'] = '96';
      await deliver(id, '20');

      expect(getBuilds()[1]).toEqual({ from: 'ton:native', slippage: 0.94, toMinAmount: '95.0976' });
      expect(getReportedEvents()).toEqual([]);
    });

    it('stops before a hop that nothing is left for, and builds nothing', async () => {
      const id = await confirm(TWO_HOPS);
      outputs['ton:native'] = '94.5';
      await deliver(id, '19.4');

      expect(getBuilds()).toHaveLength(1);
      expect(getReportedEvents()).toEqual([{ ...PRICE_MOVED, step: 'hop2' }]);
    });

    it.each([
      ['exactly the least shown', '95', 1, []],
      ['a unit less', '94.999999', 0, [{ ...PRICE_MOVED, step: 'hop2' }]],
    ])('sends the last hop for %s, and for no less', async (_, output, sent, events) => {
      const id = await confirm(VIA_EXCHANGE);
      outputs['ton:native'] = output;
      await deliver(id, '19.4');

      expect(swapCexSubmit).toHaveBeenCalledTimes(sent);
      expect(getReportedEvents()).toEqual(events);
    });

    it.each([
      'delivers less than the least shown', 'names no amount',
    ])('pays no exchange order that %s', async (reason) => {
      const id = await confirm(VIA_EXCHANGE);
      outputs['ton:native'] = '97';
      outputs.order = reason === 'names no amount' ? '' : '94.999999';
      let reportedBefore: number | undefined;
      jest.mocked(swapCexFailUnpaid).mockImplementationOnce(() => {
        reportedBefore = getReportedEvents().length;
        return Promise.resolve();
      });
      await deliver(id, '19.4');

      expect(swapCexCreateTransaction).toHaveBeenCalledTimes(1);
      expect(swapCexSubmit).not.toHaveBeenCalled();
      expect(getReportedEvents()).toEqual([expect.objectContaining({ ...PRICE_MOVED, step: 'hop2' })]);
      // Nothing returns to the order after the report, so by then it is closed rather than left waiting for its deposit
      expect(reportedBefore).toBe(0);
      expect(swapCexFailUnpaid).toHaveBeenCalledWith(accountId, 'authorization', 'swap-cex', PRICE_MOVED.message);
    });

    it.each([
      ['no more than it takes unless told', '97', '96.5', 1, 1],
      ['half of what is left', '95.5', '95.3', 0.26, 1],
      ['half of what was left, and does not pay an order that leaves less', '95.5', '95.2', 0.26, 0],
    ])('lets an exchange deliver less than its order by %s', async (_, output, order, slippage, sent) => {
      const id = await confirm(VIA_EXCHANGE);
      outputs['ton:native'] = output;
      outputs.order = order;
      await deliver(id, '19.4');

      expect(swapCexCreateTransaction).toHaveBeenCalledWith(
        accountId, 'authorization', expect.objectContaining({ slippage }), expect.anything(), expect.anything(),
      );
      expect(swapCexSubmit).toHaveBeenCalledTimes(sent);
    });

    it.each([
      ['pays an order', '106', 1],
      ['pays no order', '105', 0],
    ])('%s for more than was quoted by what the backend takes for it', async (_, order, sent) => {
      const id = await confirm(VIA_EXCHANGE);
      // The backend refuses less than 104.5 for 22 TON, while an order may deliver 1% less than it names
      outputs['ton:native'] = '110';
      outputs.order = order;
      await deliver(id, '22');

      expect(swapCexSubmit).toHaveBeenCalledTimes(sent);
    });

    it.each(['0', 'invalid'])('offers no route a hop of which promises %s', async (toMinAmount) => {
      legs = TWO_HOPS;
      jest.mocked(callBackendPost).mockResolvedValueOnce({
        ...quote, toAmount: '100', toMinAmount: '90',
        hops: legs.map((leg, index) => ({
          from: leg.from, to: leg.to, gasReserve: leg.gasReserve,
          estimate: { ...toEstimate(leg), ...(index && { toMinAmount }) },
        })),
      });

      const answer = await swapRouteEstimate(accountId, { from: USDT, to: NEW_TOKEN, fromAmount: '100', slippage: 5 })
        .catch((err: Error) => ({ error: err.message }));
      expect(answer).toEqual({ error: expect.any(String) });
    });

    it('adds up what each hop of three lost', async () => {
      const id = await confirm(THREE_HOPS);
      // 2% less than expected arrived from the first hop, and the exchange took all of its 1% off its order
      outputs['ton:native'] = '0.0304';
      await deliver(id, '19.6');
      outputs['base:native'] = '96.986666';
      await deliver(id, '19.6', '0.029096');

      expect(swapCexSubmit).toHaveBeenCalledTimes(1);
      expect(getBuilds()).toEqual([
        // 0.0295 ETH leave 95 USDC past the gas, and take 19.532258065 TON
        { from: USDT, slippage: 4.62, toMinAmount: '19.5529' },
        { from: 'base:native', slippage: 1.94, toMinAmount: '95.105124679' },
      ]);
      expect(getReportedEvents()).toEqual([]);
    });

    it('stops at the second hop of three once the last one could not deliver the least shown', async () => {
      const id = await confirm(THREE_HOPS);
      outputs['ton:native'] = '0.0294';
      await deliver(id, '19.6');

      expect(swapCexCreateTransaction).not.toHaveBeenCalled();
      expect(getReportedEvents()).toEqual([{ ...PRICE_MOVED, step: 'hop2' }]);
    });

    it('holds the hops after a restart to what the route was confirmed with', async () => {
      const id = await confirm(TWO_HOPS);
      destroyOperations();
      initOperations((update) => updates.push(update));
      outputs['ton:native'] = '97';
      await deliver(id, '19.4');
      await operationsResume(id, 'fresh-authorization');
      await jest.advanceTimersByTimeAsync(10_000);

      expect(getBuilds()[1]).toEqual({ from: 'ton:native', slippage: 1.96, toMinAmount: '95.0988' });
    });

    it.each([
      ['', false],
      [', also after an update restarted the app', true],
    ])('sends the hops of a route confirmed with a slippage for each of them as it was%s', async (_, isRestarted) => {
      const id = await confirm(TWO_HOPS);
      // A record an earlier version kept
      const { local } = saved.longOperations[id];
      local.route.toMinAmount = '85.7375';
      for (const hop of local.confirmed.hops) delete hop.floor;
      if (isRestarted) {
        destroyOperations();
        initOperations((update) => updates.push(update));
      }
      outputs['ton:native'] = '94.5';
      await deliver(id, '19.4');
      if (isRestarted) {
        await operationsResume(id, 'fresh-authorization');
        await jest.advanceTimersByTimeAsync(10_000);
      }

      expect(getBuilds()[1]).toEqual({ from: 'ton:native', slippage: 5, toMinAmount: '89.775' });
      expect(getReportedEvents().filter(({ type }) => type === 'stepFailed')).toEqual([]);
    });

    it('sends a hop for as little as is left, though less than a venue is usually left to price it again', async () => {
      const id = await confirm(TWO_HOPS);
      // 0.105% over the least shown
      outputs['ton:native'] = '95.1';
      await deliver(id, '20');

      expect(getBuilds()[1]).toEqual({ from: 'ton:native', slippage: 0.08, toMinAmount: '95.02392' });
      expect(getReportedEvents()).toEqual([]);
    });

    it('sends a hop for the last hundredth of a percent', async () => {
      const id = await confirm(TWO_HOPS);
      // 0.0105% over the least shown
      outputs['ton:native'] = '95.01';
      await deliver(id, '20');

      expect(getBuilds()[1]).toEqual({ from: 'ton:native', slippage: 0.01, toMinAmount: '95.000499' });
      expect(getReportedEvents()).toEqual([]);
    });

    it('leaves a venue its own fee of a small slippage', async () => {
      const id = await confirm(TWO_HOPS, 0.5);
      promise = (slippage) => 0.996 * (1 - slippage / 100);
      await deliver(id, '20');

      // 0.4% of the 0.5% is the fee
      expect(getBuilds()[1]).toEqual({ from: 'ton:native', slippage: 0.09, toMinAmount: '99.51036' });
      expect(getReportedEvents()).toEqual([]);
    });

    it('asks for the least slippage before it stops for a venue that takes a fee and the slippage twice', async () => {
      const id = await confirm(TWO_HOPS, 0.5);
      promise = (slippage) => 0.996 * (1 - slippage / 100) ** 2;
      await deliver(id, '20');

      // 0.49% leaves 98.63 and 0.16% leaves 99.28
      expect(getBuilds()[1]).toEqual({ from: 'ton:native', slippage: 0.01, toMinAmount: '99.580080996' });
      expect(getReportedEvents()).toEqual([]);
    });

    it('sells more than was quoted for no less than the backend takes for it', async () => {
      const id = await confirm(VIA_EXCHANGE);
      // The exchange quoted 100 for 20 TON, so the backend refuses 22 TON for less than 104.5; a DEX is better now
      legs = [FIRST, { ...VIA_EXCHANGE[1], isExchange: false }];
      outputs['ton:native'] = '108';
      await deliver(id, '22');

      expect(getBuilds()[1]).toEqual({ from: 'ton:native', slippage: 3.14, toMinAmount: '104.6088' });
      expect(getReportedEvents()).toEqual([]);
    });

    it.each<[string, (slippage: number) => number, string]>([
      ['takes the slippage on each of its two legs', (slippage) => (1 - slippage / 100) ** 2, '95.140516'],
      ['counts a fee off it once more', (slippage) => 0.9912 * (1 - slippage / 100), '95.10564'],
    ])('asks a venue that %s for less, until it promises the least shown', async (_, venuePromise, toMinAmount) => {
      const id = await confirm(TWO_HOPS);
      promise = venuePromise;
      await deliver(id, '20');

      expect(getBuilds()[1]).toMatchObject({ from: 'ton:native', toMinAmount });
      expect(getReportedEvents()).toEqual([]);
    });

    it('holds a hop to its own quote less the slippage, though the hops after it seem to need less', async () => {
      // A hop after it quoted for next to nothing would let the first one deliver next to nothing as well
      legs = [FIRST, { ...TWO_HOPS[1], fromAmount: '0.01' }];
      const shown = await estimateRoute();
      outputs[USDT] = '19.6';
      jest.mocked(callBackendPost).mockImplementationOnce((_path, body) => {
        secretHashes.set(body.operation.id, body.operation.secretHash);
        setLegsView(body.operation.id, []);
        return Promise.resolve({ operation: views.get(body.operation.id) });
      });
      await swapRouteStart(accountId, 'authorization', shown);
      await jest.advanceTimersByTimeAsync(0);

      // 95% of the 20.5 TON quoted is 19.475
      expect(getBuilds()).toEqual([{ from: USDT, slippage: 0.53, toMinAmount: '19.49612' }]);
    });

    it('offers no route whose gas reserve takes more than the slippage leaves', async () => {
      // 20 TON of 20.5 go on, and 95% of them with 1.6 TON of gas is 20.6
      legs = [{ ...FIRST, gasReserve: '1.6' }, TWO_HOPS[1]];

      expect(await estimateRoute()).toEqual({ error: 'Pair not found' });
    });
  });

  it('stops a later hop of a route that kept no balance from before it', async () => {
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    delete saved.longOperations[id].local.balancesBefore;
    await deliverFirstHop(id);
    await jest.advanceTimersByTimeAsync(5000);

    expect(swapCexCreateTransaction).not.toHaveBeenCalled();
    expect(getReportedEvents()).toEqual([expect.objectContaining({
      type: 'stepFailed', step: 'hop2', code: 'hop_not_sent',
    })]);
  });

  it('sends not even the first hop of a route that kept no balance from before it', async () => {
    onWrite = (value) => {
      for (const record of Object.values<any>(value ?? {})) {
        delete record?.local?.balancesBefore;
      }
    };
    await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(5000);

    expect(swapBuildTransfer).not.toHaveBeenCalled();
    expect(getReportedEvents()).toEqual([expect.objectContaining({
      type: 'stepFailed', step: 'hop1', code: 'hop_not_sent',
    })]);
  });

  it('starts nothing when the balance of a coin on the way cannot be read', async () => {
    jest.mocked(chains.ton.getWalletBalance).mockRejectedValueOnce(new Error('The node is down'));

    await expect(swapRouteStart(accountId, 'authorization', quote)).rejects.toThrow('The node is down');

    expect(callBackendPost).not.toHaveBeenCalled();
    expect(Object.keys(saved.longOperations ?? {})).toEqual([]);
  });

  it('takes no hop of tokens other than the confirmed ones, and builds nothing', async () => {
    jest.mocked(callBackendPost).mockImplementationOnce((_path, body) => {
      secretHashes.set(body.operation.id, body.operation.secretHash);
      setView(body.operation.id, { hop1: 'ready' });
      const view = views.get(body.operation.id)!;
      const data = view.data as { hops: { to: string }[] };
      data.hops[0].to = USDC_BASE;
      return Promise.resolve({ operation: view });
    });
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);

    expect(swapEstimate).not.toHaveBeenCalled();
    expect(swapBuildTransfer).not.toHaveBeenCalled();
    expect(getReportedEvents()).toEqual([{
      type: 'stepFailed', step: 'hop1', code: 'hop_not_sent',
      message: 'The hop is not the one the swap was confirmed with.',
    }]);
    expect(id).toEqual(expect.any(String));
  });

  it('shows one step per hop, and the funds the route received', async () => {
    const { id } = await swapRouteStart(accountId, 'authorization', quote);
    await jest.advanceTimersByTimeAsync(0);
    setView(id, { hop1: 'done', hop1Result: 'done', hop2: 'done', hop2Result: 'done' }, {
      state: 'completed', data: { ...views.get(id)!.data, result: { toAmount: '96.9' } },
    });
    await jest.advanceTimersByTimeAsync(3000);

    expect(getLastReported(id)).toMatchObject({
      state: 'completed',
      steps: [{ id: 'hop1', state: 'done' }, { id: 'hop2', state: 'done' }],
      route: { receivedAmount: '96.9' },
    });
  });
});
