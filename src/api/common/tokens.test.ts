import type { ApiCurrencyRates, ApiTokenWithMaybePrice, ApiTokenWithPrice } from '../types';

import { DEFAULT_RETRIES, ETH_USDC_MAINNET } from '../../config';
import { HOUR, MINUTE } from '../../util/dateFormat';
import Deferred from '../../util/Deferred';
import { buildTokenId } from '../../util/tokenId';
import { callBackendGet } from './backend';
import {
  getTokensCache,
  pauseTokenUpdates,
  pickTokensForDetails,
  resetLastTokens,
  resumeTokenUpdates,
  sendUpdateTokens,
  tokensPreload,
  updateTokens,
  updateTokensFromBackend,
} from './tokens';

jest.mock('../db', () => ({
  tokenRepository: {
    bulkPut: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock('./backend', () => ({
  callBackendGet: jest.fn().mockImplementation((path: string) => Promise.resolve(path === '/assets/prices'
    ? { catalogVersion: 'empty', prices: {} }
    : { version: 'empty', assets: [] })),
  callBackendPost: jest.fn().mockResolvedValue([]),
}));

const mockFetch = jest.fn();
const mockRpc = jest.fn();
jest.mock('socket.io-client', () => ({
  io: () => ({ connected: true, on: jest.fn(), timeout: () => ({ emitWithAck: mockRpc }) }),
}));
jest.mock('../../util/ThrottledFetcher', () => ({
  fetchWithThrottledProvider: (...args: unknown[]) => mockFetch(...args),
  getProviderFetchRetryPolicy: () => undefined,
  getRetryAfterMs: () => undefined,
}));
jest.mock('../../util/abortSignal', () => ({
  ...jest.requireActual('../../util/abortSignal'),
  pauseWithAbortSignal: () => Promise.resolve(),
}));
jest.mock('../environment', () => ({ getEnvironment: () => ({ apiHeaders: {} }) }));
jest.mock('./other', () => ({ getClientId: () => 'token-catalog-test' }));

const CURRENCY_RATES: ApiCurrencyRates = { USD: '1', EUR: '0.9', RUB: '90', CNY: '7', BTC: '0.00001', TON: '0.3' };

function makeToken(
  tokenId: string,
  chain: ApiTokenWithPrice['chain'],
  tokenAddress: string,
  rest?: Partial<ApiTokenWithPrice>,
): ApiTokenWithPrice {
  return {
    tokenId,
    chain,
    tokenAddress,
    name: tokenId,
    symbol: tokenId.toUpperCase(),
    decimals: 18,
    priceUsd: 0,
    percentChange24h: 0,
    ...rest,
  };
}

describe('token details payload', () => {
  const held = makeToken(buildTokenId('ton', `0:${'1'.repeat(64)}`), 'ton', `0:${'1'.repeat(64)}`);
  const abandoned = makeToken(buildTokenId('ton', `0:${'2'.repeat(64)}`), 'ton', `0:${'2'.repeat(64)}`);
  const lp = makeToken(buildTokenId('ton', `0:${'3'.repeat(64)}`), 'ton', `0:${'3'.repeat(64)}`, { type: 'lp_token' });
  const unclassifiedLp = makeToken(buildTokenId('ton', `0:${'4'.repeat(64)}`), 'ton', `0:${'4'.repeat(64)}`);
  const published = makeToken(
    buildTokenId('ton', `0:${'5'.repeat(64)}`), 'ton', `0:${'5'.repeat(64)}`, { isFromBackend: true },
  );
  const native = makeToken('ton:native', 'ton', '', { tokenAddress: undefined });

  const backendTokenIds = new Set([published.tokenId]);
  const heldTokenIds = new Set([held.tokenId, lp.tokenId, unclassifiedLp.tokenId, native.tokenId]);
  const allTokens = [held, abandoned, lp, unclassifiedLp, published, native];

  it('requests the held tokens only, LP aside', () => {
    expect(pickTokensForDetails(allTokens, { backendTokenIds, heldTokenIds, maxCount: 100 }))
      .toEqual([held, unclassifiedLp]);
  });

  it('keeps requesting every non-published token when the held ones are unknown', () => {
    expect(pickTokensForDetails(allTokens, { backendTokenIds, maxCount: 100 }))
      .toEqual([held, abandoned, unclassifiedLp]);
  });

  it('requests a token the backend used to publish but stopped', () => {
    const delisted = {
      ...published, tokenId: buildTokenId('ton', `0:${'6'.repeat(64)}`), tokenAddress: `0:${'6'.repeat(64)}`,
    };

    expect(
      pickTokensForDetails([delisted], { backendTokenIds, maxCount: 100 }),
    )
      .toEqual([delisted]);
  });

  it('skips a locally imported token once the backend starts publishing it', () => {
    const adopted = makeToken(published.tokenId, 'ton', `0:${'7'.repeat(64)}`);

    expect(pickTokensForDetails([adopted], { backendTokenIds, maxCount: 100 })).toEqual([]);
  });

  it('never exceeds the cap', () => {
    expect(pickTokensForDetails(allTokens, { backendTokenIds, maxCount: 1 }))
      .toEqual([held]);
  });
});

describe('token updates', () => {
  beforeEach(pauseTokenUpdates);

  it('only sends repeated updates when explicitly requested', async () => {
    const cache = getTokensCache();
    const tokenId = buildTokenId('ton', `0:${'8'.repeat(64)}`);
    const token = makeToken(tokenId, 'ton', `0:${'8'.repeat(64)}`);
    const previousToken = cache.byTokenId[tokenId];
    const sendUpdate = jest.fn();

    delete cache.byTokenId[tokenId];

    try {
      await updateTokens([token], sendUpdate);
      expect(sendUpdate).toHaveBeenCalledTimes(1);

      sendUpdate.mockClear();
      await updateTokens([{ ...token, name: 'Updated name' }], sendUpdate);
      expect(sendUpdate).not.toHaveBeenCalled();

      await updateTokens([{ ...token, codeHash: 'hash' }], sendUpdate, [], true);
      expect(sendUpdate).toHaveBeenCalledTimes(1);
    } finally {
      if (previousToken) {
        cache.byTokenId[tokenId] = previousToken;
      } else {
        delete cache.byTokenId[tokenId];
      }
    }
  });

  it('keeps updates paused while the initial backend update is unavailable', () => {
    const onUpdate = jest.fn();

    sendUpdateTokens(onUpdate);

    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('coalesces updates until the initial backend update succeeds', () => {
    const firstOnUpdate = jest.fn();
    const latestOnUpdate = jest.fn();

    sendUpdateTokens(firstOnUpdate);
    sendUpdateTokens(latestOnUpdate);

    expect(firstOnUpdate).not.toHaveBeenCalled();
    expect(latestOnUpdate).not.toHaveBeenCalled();

    resumeTokenUpdates();

    expect(firstOnUpdate).not.toHaveBeenCalled();
    expect(latestOnUpdate).toHaveBeenCalledTimes(1);
    expect(latestOnUpdate).toHaveBeenCalledWith(expect.objectContaining({
      type: 'updateTokens',
      kind: 'fromCache',
    }));
  });

  it('sends updates immediately after the initial backend update succeeds', () => {
    const onUpdate = jest.fn();
    resumeTokenUpdates();

    sendUpdateTokens(onUpdate);

    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it('sends only the tokens changed since the previous fresh-price update', async () => {
    const onUpdate = jest.fn();
    const cache = getTokensCache();
    const tokenId = buildTokenId('ton', `0:${'9'.repeat(64)}`);
    const lastTokens = () => onUpdate.mock.calls[onUpdate.mock.calls.length - 1][0].tokens;

    tokensPreload.resolve();
    resumeTokenUpdates();
    await updateTokens([makeToken(tokenId, 'ton', `0:${'9'.repeat(64)}`, { priceUsd: 1 })]);
    await updateTokensFromBackend(onUpdate);
    expect(lastTokens()).toBe(cache.byTokenId);
    expect(onUpdate.mock.calls[0][0].kind).toBe('full');

    onUpdate.mockClear();
    await updateTokens(
      [makeToken(tokenId, 'ton', `0:${'9'.repeat(64)}`, { priceUsd: 2 })],
      () => sendUpdateTokens(onUpdate),
      [],
      true,
    );
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(Object.keys(lastTokens())).toEqual([tokenId]);
    expect(onUpdate.mock.calls[0][0].kind).toBe('partial');

    onUpdate.mockClear();
    sendUpdateTokens(onUpdate);
    expect(onUpdate).not.toHaveBeenCalled();

    resetLastTokens();
    sendUpdateTokens(onUpdate);
    expect(lastTokens()).toBe(cache.byTokenId);
    expect(onUpdate.mock.calls[0][0].kind).toBe('full');
  });

  it('sends removed token tokenIds in partial updates', async () => {
    const onUpdate = jest.fn();
    const cache = getTokensCache();
    const tokenId = buildTokenId('ton', `0:${'b'.repeat(64)}`);
    const previousToken = cache.byTokenId[tokenId];

    try {
      tokensPreload.resolve();
      resumeTokenUpdates();
      await updateTokens([makeToken(tokenId, 'ton', `0:${'b'.repeat(64)}`)]);
      await updateTokensFromBackend(onUpdate);
      onUpdate.mockClear();
      delete cache.byTokenId[tokenId];

      sendUpdateTokens(onUpdate);

      expect(onUpdate).toHaveBeenCalledWith({
        type: 'updateTokens',
        kind: 'partial',
        tokens: {},
        removedTokenIds: [tokenId],
      });
    } finally {
      if (previousToken) {
        cache.byTokenId[tokenId] = previousToken;
      } else {
        delete cache.byTokenId[tokenId];
      }
      resetLastTokens();
    }
  });
});

describe('token updates across a UI reconnect', () => {
  const cache = getTokensCache();
  const tokenId = buildTokenId('ton', `0:${'a'.repeat(64)}`);
  const previousToken = cache.byTokenId[tokenId];
  const closedOnUpdate = jest.fn();
  const onUpdate = jest.fn();
  const respond = (index: number, priceUsd: number) => {
    resolvers[index]({ catalogVersion: 'reconnect', prices: { [tokenId]: [priceUsd, 0] } });
  };
  let resolvers: ((prices: { catalogVersion: string; prices: Record<string, [number, number]> }) => void)[];
  let closedRequest: Promise<void>;
  let request: Promise<void>;

  beforeEach(() => {
    resolvers = [];
    (callBackendGet as jest.Mock).mockImplementation((path: string) => {
      if (path === '/assets/prices') return new Promise((resolve) => resolvers.push(resolve));
      return Promise.resolve({ version: 'reconnect', assets: [makeToken(tokenId, 'ton', `0:${'a'.repeat(64)}`)] });
    });
    tokensPreload.resolve();
    pauseTokenUpdates();
    closedRequest = updateTokensFromBackend(closedOnUpdate);
    pauseTokenUpdates();
    request = updateTokensFromBackend(onUpdate);
  });

  afterEach(() => {
    (callBackendGet as jest.Mock).mockImplementation((path: string) => Promise.resolve(path === '/assets/prices'
      ? { catalogVersion: 'empty', prices: {} }
      : { version: 'empty', assets: [] }));
    closedOnUpdate.mockClear();
    onUpdate.mockClear();
    if (previousToken) {
      cache.byTokenId[tokenId] = previousToken;
    } else {
      delete cache.byTokenId[tokenId];
    }
    resetLastTokens();
  });

  it('sends the full list to the new UI when the request of the closed one finishes first', async () => {
    respond(0, 1);
    await closedRequest;
    resumeTokenUpdates();
    respond(1, 1);
    await request;
    resumeTokenUpdates();

    expect(closedOnUpdate).not.toHaveBeenCalled();
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate.mock.calls[0][0].kind).toBe('full');
  });

  it('drops the response of the closed UI request when it arrives after the current one', async () => {
    respond(1, 2);
    await request;
    resumeTokenUpdates();
    respond(0, 1);
    await closedRequest;
    resumeTokenUpdates();
    sendUpdateTokens(onUpdate);

    expect(closedOnUpdate).not.toHaveBeenCalled();
    expect(cache.byTokenId[tokenId].priceUsd).toBe(2);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate.mock.calls[0][0].tokens[tokenId].priceUsd).toBe(2);
  });
});

describe('backend token catalog and prices', () => {
  let transport: typeof import('../transport/config');
  let sdk: typeof import('./tokens');
  let backend: typeof import('./backend');
  type Reply = { body: unknown; status?: number; error?: Error; pending?: Promise<void> };
  let replies: Record<string, Reply>;
  const token = makeToken(
    'ton:EQA-rPSACIW8hJL1IXaYAZUQva_Fb4i81pF1U2XwbbyTTo8Y', 'ton', 'EQA-rPSACIW8hJL1IXaYAZUQva_Fb4i81pF1U2XwbbyTTo8Y',
    { priceUsd: 2, percentChange24h: 3 },
  );
  const { priceUsd, percentChange24h, ...catalogToken } = token;

  beforeEach(() => {
    jest.useFakeTimers();
    mockFetch.mockReset();
    mockRpc.mockReset();
    jest.isolateModules(() => {
      sdk = jest.requireActual('./tokens');
      transport = jest.requireActual('../transport/config');
      backend = jest.requireActual('./backend');
      jest.requireMock('./backend').callBackendGet.mockImplementation(backend.callBackendGet);
      jest.requireMock('./backend').addBackendHeadersToSocketUrl = backend.addBackendHeadersToSocketUrl;
    });
    sdk.tokensPreload.resolve();
    replies = {
      '/assets/prices': { body: { catalogVersion: 'v1', prices: { [token.tokenId]: [priceUsd, percentChange24h] } } },
      '/assets/catalog': { body: { version: 'v1', assets: [catalogToken] } },
      '/assets': { body: [token] },
    };
    mockFetch.mockImplementation(async (url: string | URL) => {
      const { pathname, search } = new URL(url);
      const reply = replies[pathname + search] ?? replies[pathname];
      if (!reply) throw new Error(`Unexpected backend URL: ${url}`);
      if (reply.error) throw reply.error;
      await reply.pending;
      const status = reply.status ?? 200;
      return {
        status,
        ok: status >= 200 && status < 300,
        json: () => Promise.resolve(JSON.parse(JSON.stringify(reply.body))),
        headers: { get: () => undefined },
      };
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const compactPath = '/assets/prices?format=compact-v1';
  const compact = {
    catalogVersion: 'v1',
    pricesHash: 'd35998ba6825f027ff2decf973f50afcb906afb6c4ba3fa0435607eac4ff9755',
    pricesByIndex: JSON.parse('[[2,3],null,[7,null]]') as unknown[],
    rates: CURRENCY_RATES,
    swapPolicyVersion: 'p1',
  };
  const assets = [
    catalogToken,
    { ...catalogToken, tokenId: 'unsupported:gap', chain: 'unsupported' },
    { ...catalogToken, tokenId: 'zcash:native', chain: 'zcash', tokenAddress: undefined },
  ];

  const full = {
    catalogVersion: 'v1',
    prices: { [token.tokenId]: [2, 3], [assets[2].tokenId]: [7, undefined] },
    rates: CURRENCY_RATES,
    swapPolicyVersion: 'p1',
  };

  it('reads indexed prices over the socket once the catalog is loaded and accepts a full map', async () => {
    transport.setIsBackendTransportEnabled(true);
    replies['/assets/catalog'].body = { version: 'v1', assets };
    const rates = jest.fn();
    mockRpc.mockResolvedValueOnce({ ok: true, result: full })
      .mockResolvedValueOnce({ ok: true, result: compact })
      .mockResolvedValueOnce({ ok: true, result: replies['/assets/prices'].body });

    await sdk.fetchBackendTokens('en', rates);
    const { rows } = await sdk.fetchBackendTokens('en', rates);
    expect(rows.map((row) => [row.tokenId, row.priceUsd])).toEqual([
      [token.tokenId, 2], [assets[2].tokenId, 7],
    ]);
    expect(rates.mock.calls).toEqual([[CURRENCY_RATES], [CURRENCY_RATES]]);
    expect(sdk.getCatalogSwapAssets()?.[assets[2].tokenId].priceUsd).toBe(7);
    expect((await sdk.fetchBackendTokens('en')).rows[0].priceUsd).toBe(2);
    expect(mockRpc.mock.calls.map(([, payload]) => payload)).toEqual([
      { method: 'getAssetsPrices', params: undefined },
      { method: 'getAssetsPrices', params: { format: 'compact-v1', catalogVersion: 'v1' } },
      { method: 'getAssetsPrices', params: { format: 'compact-v1', catalogVersion: 'v1' } },
    ]);
    expect(requestCount('/assets/prices')).toBe(0);
  });

  it('starts over the socket with one price request and one catalog even when their versions differ', async () => {
    transport.setIsBackendTransportEnabled(true);
    replies['/assets/catalog'].body = { version: 'v1', assets };
    mockRpc.mockResolvedValue({ ok: true, result: { ...full, catalogVersion: 'v2' } });

    await sdk.fetchBackendTokens('en');
    expect(mockRpc.mock.calls.map(([, payload]) => payload.params)).toEqual([undefined]);
    expect(requestCount('/assets/catalog')).toBe(1);

    replies['/assets/catalog'].body = { version: 'v2', assets };
    expect((await sdk.fetchBackendTokens('en')).rows[0].priceUsd).toBe(2);
    expect(mockRpc).toHaveBeenCalledTimes(2);
    expect(requestCount('/assets/catalog')).toBe(2);
  });

  it('refreshes a stale catalog from a single full reply and keeps compact polling', async () => {
    transport.setIsBackendTransportEnabled(true);
    replies['/assets/catalog'].body = { version: 'v1', assets };
    mockRpc.mockResolvedValueOnce({ ok: true, result: full })
      .mockResolvedValueOnce({ ok: true, result: {
        catalogVersion: 'v2', prices: { [token.tokenId]: [9, 3] }, swapPolicyVersion: 'p1',
      } })
      .mockResolvedValueOnce({ ok: true, result: { ...compact, catalogVersion: 'v2' } });

    await sdk.fetchBackendTokens('en');
    replies['/assets/catalog'].body = { version: 'v2', assets };
    expect((await sdk.fetchBackendTokens('en')).rows[0].priceUsd).toBe(9);
    expect((await sdk.fetchBackendTokens('en')).rows[0].priceUsd).toBe(2);
    expect(requestCount('/assets/catalog')).toBe(2);
    expect(requestCount('/assets/prices')).toBe(0);
    expect(mockRpc.mock.calls.map(([, payload]) => payload.params)).toEqual([
      undefined,
      { format: 'compact-v1', catalogVersion: 'v1' },
      { format: 'compact-v1', catalogVersion: 'v2' },
    ]);
  });

  it('retries a mismatched socket snapshot on the same transport and resumes compact after five minutes', async () => {
    transport.setIsBackendTransportEnabled(true);
    replies['/assets/catalog'].body = { version: 'v1', assets };
    const swapped = { ...compact, pricesByIndex: [...compact.pricesByIndex].reverse() };
    mockRpc.mockResolvedValueOnce({ ok: true, result: full })
      .mockResolvedValueOnce({ ok: true, result: swapped })
      .mockResolvedValue({ ok: true, result: full });

    await sdk.fetchBackendTokens('en');
    expect((await sdk.fetchBackendTokens('en')).rows[0].priceUsd).toBe(2);
    await sdk.fetchBackendTokens('en');
    jest.advanceTimersByTime(5 * MINUTE);
    await sdk.fetchBackendTokens('en');
    expect(mockRpc.mock.calls.map(([, payload]) => payload.params)).toEqual([
      undefined,
      { format: 'compact-v1', catalogVersion: 'v1' },
      { format: 'full-retry' },
      undefined,
      { format: 'compact-v1', catalogVersion: 'v1' },
    ]);
    expect(requestCount('/assets/prices')).toBe(0);
    expect(requestCount('/assets/catalog')).toBe(1);
  });

  it.each([true, false])('ends a load over HTTP when the transport switches from socket=%s', async (socket) => {
    const pending = new Deferred();
    transport.setIsBackendTransportEnabled(socket);
    replies['/assets/catalog'].body = { version: 'v1', assets };
    mockRpc.mockResolvedValue({ ok: true, result: full });
    if (socket) await sdk.fetchBackendTokens('en');

    const mismatch = { ...compact, catalogVersion: 'stale' };
    replies[compactPath] = { body: mismatch, pending: pending.promise };
    if (socket) mockRpc.mockImplementationOnce(() => pending.promise.then(() => ({ ok: true, result: mismatch })));
    const request = sdk.fetchBackendTokens('en');
    await jest.advanceTimersByTimeAsync(0);
    transport.setIsBackendTransportEnabled(!socket);
    pending.resolve();
    expect((await request).rows[0].priceUsd).toBe(2);
    expect(mockRpc.mock.calls.map(([, payload]) => payload.params)).toEqual(
      socket ? [undefined, { format: 'compact-v1', catalogVersion: 'v1' }] : [],
    );
    expect(requestCount('/assets/prices')).toBe(socket ? 1 : 2);
  });

  it('joins compact prices before filtering and keeps holes, rates and swap policy', async () => {
    replies[compactPath] = { body: compact };
    replies['/assets/catalog'].body = { version: 'v1', assets };
    const onRates = jest.fn();
    const { rows } = await sdk.fetchBackendTokens('en', onRates);
    expect(rows.map((row) => [row.tokenId, row.priceUsd, row.percentChange24h])).toEqual([
      [token.tokenId, 2, 3], ['zcash:native', 7, undefined],
    ]);
    expect(sdk.getCatalogSwapAssets()?.['unsupported:gap'].priceUsd).toBe(0);
    expect(sdk.getCatalogSwapAssets()?.['zcash:native'].priceUsd).toBe(7);
    expect(onRates.mock.calls).toEqual([[CURRENCY_RATES]]);
    expect(requestCount('/assets/prices')).toBe(1);
  });

  it.each([
    ['version', { ...compact, catalogVersion: 'other' }, assets],
    ['length', {
      ...compact, pricesByIndex: [[2, 3]],
      pricesHash: 'af803e9eabb0ea77c9b5b236829dbba849dcfd67b98790c5fd665c656f514732',
    }, assets],
    ['catalog order', {
      ...compact, pricesHash: '35207dfe3980747de4134aeb8539e9f227b21098f584aab90ef12a98c4a71f9d',
    }, [...assets].reverse()],
    ['duplicate', {
      ...compact, pricesHash: 'e42e0f1f031675008275d99bc3b4bed65ed83d4306350e0a5470f3b79fbe7e87',
    }, [catalogToken, catalogToken, assets[2]]],
    ['price order', { ...compact, pricesByIndex: [...compact.pricesByIndex].reverse() }, assets],
    ['hash', { ...compact, pricesHash: undefined }, assets],
    ['tuple', {
      ...compact, pricesByIndex: [compact.pricesByIndex[0], [], compact.pricesByIndex[2]],
      pricesHash: '9d3c5763e1be108f268270fcc16ddfd28055181def844e2694fb964381f2ab13',
    }, assets],
  ] as const)('uses one full response on a compact %s mismatch', async (_, body, catalog) => {
    replies[compactPath] = { body: { ...body, rates: undefined } };
    replies['/assets/catalog'].body = { version: 'v1', assets: catalog };
    const onRates = jest.fn();
    const { rows } = await sdk.fetchBackendTokens('en', onRates);
    expect(rows.find((row) => row.tokenId === token.tokenId)?.priceUsd).toBe(2);
    expect(rows.find((row) => row.tokenId === 'zcash:native')?.priceUsd).toBeUndefined();
    expect(onRates.mock.calls).toEqual([[undefined]]);
    expect(mockFetch.mock.calls.map(([url]) => new URL(url)).filter((url) => url.pathname === '/assets/prices')
      .map((url) => url.search)).toEqual(['?format=compact-v1', '']);
  });

  it('reloads swap restrictions when the full retry brings a new policy on cold start', async () => {
    const pending = new Deferred();
    const onRates = jest.fn();
    const rates = { ...CURRENCY_RATES, EUR: '0.8' };
    replies[compactPath] = { body: { ...compact, catalogVersion: 'v2' } };
    replies['/assets/prices'] = {
      body: { catalogVersion: 'v1', prices: { [token.tokenId]: [4, 3] }, swapPolicyVersion: 'p2', rates },
      pending: pending.promise,
    };
    const request = sdk.fetchBackendTokens('en', onRates);
    await jest.advanceTimersByTimeAsync(0);
    expect(requestCount('/assets/prices')).toBe(2);
    replies['/assets/catalog'].body = { version: 'v1', assets: [{ ...catalogToken, isSwapRestricted: true }] };
    pending.resolve();
    expect((await request).rows[0].priceUsd).toBe(4);
    expect(sdk.getCatalogSwapAssets()).toEqual({});
    expect(onRates.mock.calls).toEqual([[CURRENCY_RATES], [rates]]);
    await sdk.fetchBackendTokens('en');
    expect(sdk.getCatalogSwapAssets()).toEqual({});
    expect(requestCount('/assets/catalog')).toBe(2);
  });

  it.each([false, true])('discards an unverified catalog across failures (language change: %s)', async (change) => {
    if (change) {
      replies['/assets/prices'].body = { catalogVersion: 'v1', prices: {}, swapPolicyVersion: 'p2' };
      replies['/assets/catalog'].body = { version: 'v1', assets: [{ ...catalogToken, isSwapRestricted: true }] };
      await sdk.fetchBackendTokens('ru');
      replies['/assets/catalog'].body = { version: 'v1', assets: [catalogToken] };
    }
    const pending = new Deferred();
    replies[compactPath] = { body: { ...compact, catalogVersion: 'v2' } };
    replies['/assets/prices'] = {
      body: { catalogVersion: 'v1', prices: {}, swapPolicyVersion: 'p2' },
      pending: pending.promise,
    };
    const request = sdk.fetchBackendTokens('en');
    await jest.advanceTimersByTimeAsync(0);
    replies['/assets/catalog'].error = new Error('Offline');
    pending.resolve();
    await expect(request).rejects.toThrow('Offline');
    await expect(sdk.fetchBackendTokens('en')).rejects.toThrow('Offline');
    expect(sdk.getCatalogSwapAssets()).toEqual(change ? {} : undefined);
    replies['/assets/catalog'] = { body: { version: 'v1', assets: [{ ...catalogToken, isSwapRestricted: true }] } };
    await sdk.fetchBackendTokens('en');
    expect(sdk.getCatalogSwapAssets()).toEqual({});
  });

  it('keeps a newer parallel catalog if the earlier compact request has to retry', async () => {
    const pending = new Deferred();
    replies[compactPath] = { body: { ...compact, catalogVersion: 'v2' }, pending: pending.promise };
    const first = sdk.fetchBackendTokens('en');
    await jest.advanceTimersByTimeAsync(0);
    replies[compactPath] = { body: compact };
    replies['/assets/catalog'] = { body: { version: 'v1', assets } };
    await sdk.fetchBackendTokens('ru');
    replies['/assets/prices'].error = new Error('Offline');
    pending.resolve();
    await expect(first).rejects.toThrow('Offline');
    replies['/assets/prices'] = { body: { catalogVersion: 'v1', prices: {}, swapPolicyVersion: 'p1' } };
    await sdk.fetchBackendTokens('ru');
    expect(requestCount('/assets/catalog')).toBe(2);
  });

  it('keeps prices fresh with one full request per poll after a mismatch, then retries compact', async () => {
    replies['/assets/catalog'].body = { version: 'v1', assets };
    replies[compactPath] = { body: { ...compact, catalogVersion: 'other' } };
    await sdk.fetchBackendTokens('en');

    for (const price of [4, 5]) {
      replies['/assets/prices'].body = { catalogVersion: 'v1', prices: { [token.tokenId]: [price, 3] } };
      const { rows } = await sdk.fetchBackendTokens('en');
      expect(rows[0].priceUsd).toBe(price);
    }
    await jest.advanceTimersByTimeAsync(5 * MINUTE);
    replies[compactPath] = { body: compact };
    const { rows: refreshed } = await sdk.fetchBackendTokens('en');
    expect(refreshed[0].priceUsd).toBe(2);
    expect(mockFetch.mock.calls.map(([url]) => new URL(url)).filter((url) => url.pathname === '/assets/prices')
      .map((url) => url.search)).toEqual(['?format=compact-v1', '', '', '', '?format=compact-v1']);
  });

  it('publishes fiat rates while the cold compact catalog is pending', async () => {
    const pending = new Deferred();
    replies[compactPath] = { body: compact };
    replies['/assets/catalog'] = { body: { version: 'v1', assets }, pending: pending.promise };
    const onRates = jest.fn();
    const request = sdk.fetchBackendTokens('en', onRates);
    await jest.advanceTimersByTimeAsync(0);
    expect(onRates.mock.calls).toEqual([[CURRENCY_RATES]]);
    pending.resolve();
    await request;
    expect(onRates).toHaveBeenCalledTimes(1);
  });

  it('rejects a second compact response before using its rates or swap policy', async () => {
    replies[compactPath] = { body: { ...compact, rates: undefined } };
    replies['/assets/prices'] = { body: compact };
    const onRates = jest.fn();
    await expect(sdk.fetchBackendTokens('en', onRates)).rejects.toThrow('Invalid full prices');
    expect(requestCount('/assets/prices')).toBe(2);
    expect(onRates).not.toHaveBeenCalled();
    expect(sdk.getCatalogSwapAssets()).toBeUndefined();
  });

  it('requests prices on every update and the unchanged catalog only once', async () => {
    replies['/assets/prices'].body = { ...replies['/assets/prices'].body as object, rates: CURRENCY_RATES };
    const onCurrencyRates = jest.fn();
    for (let i = 0; i < 4; i++) {
      await sdk.updateTokensFromBackend(jest.fn(), { langCode: 'en' }, onCurrencyRates);
    }

    expect(requestCount('/assets/prices')).toBe(4);
    expect(onCurrencyRates.mock.calls).toEqual(Array.from({ length: 4 }, () => [CURRENCY_RATES]));
    expect(requestCount('/assets/catalog')).toBe(1);
    expect(requestCount('/assets')).toBe(0);
    const urls = mockFetch.mock.calls.map(([url]) => new URL(url));
    expect(urls.filter((url) => url.pathname === '/assets/prices').map((url) => url.search))
      .toEqual(Array(4).fill('?format=compact-v1'));
    expect(urls.find((url) => url.pathname === '/assets/catalog')?.searchParams.get('langCode')).toBe('en');
  });

  it.each([
    undefined,
    'invalid',
    { USD: '1' },
    { ...CURRENCY_RATES, EUR: 0.9 },
  ])('reports unavailable currency rates for a missing or malformed prices field: %p', async (rates) => {
    replies['/assets/prices'].body = { ...replies['/assets/prices'].body as object, rates };
    const onCurrencyRates = jest.fn();

    await sdk.updateTokensFromBackend(jest.fn(), {}, onCurrencyRates);

    expect(onCurrencyRates.mock.calls).toEqual([[undefined]]);
  });

  it('counts a token as listed only from the load of a catalog that lists it until one that drops it', async () => {
    expect(sdk.isTokenInBackendCatalog(token.tokenId)).toBe(false);

    await sdk.updateTokensFromBackend(jest.fn());
    expect(sdk.isTokenInBackendCatalog(token.tokenId)).toBe(true);

    replies['/assets/prices'].body = { catalogVersion: 'v2', prices: {} };
    replies['/assets/catalog'].body = { version: 'v2', assets: [] };
    await sdk.updateTokensFromBackend(jest.fn());

    expect(sdk.getTokenById(token.tokenId)?.isFromBackend).toBe(true);
    expect(sdk.isTokenInBackendCatalog(token.tokenId)).toBe(false);
  });

  it('keeps a token dropped by a newer catalog unlisted when an older update finishes after it', async () => {
    await sdk.updateTokensFromBackend(jest.fn());
    const olderPrices = new Deferred();
    replies['/assets/prices'] = { body: replies['/assets/prices'].body, pending: olderPrices.promise };
    const olderUpdate = sdk.updateTokensFromBackend(jest.fn());
    while (requestCount('/assets/prices') < 2) await Promise.resolve();

    replies['/assets/prices'] = { body: { catalogVersion: 'v2', prices: {} } };
    replies['/assets/catalog'].body = { version: 'v2', assets: [] };
    await sdk.updateTokensFromBackend(jest.fn());
    olderPrices.resolve();
    await olderUpdate;

    expect(sdk.isTokenInBackendCatalog(token.tokenId)).toBe(false);
  });

  it('keeps a dropped token unlisted when an older catalog arrives late and the next refresh fails', async () => {
    await sdk.updateTokensFromBackend(jest.fn());
    const olderCatalog = new Deferred();
    replies['/assets/prices'] = { body: { catalogVersion: 'v2', prices: {} } };
    replies['/assets/catalog'] = { body: { version: 'v2', assets: [catalogToken] }, pending: olderCatalog.promise };
    const olderUpdate = sdk.updateTokensFromBackend(jest.fn());
    while (requestCount('/assets/catalog') < 2) await Promise.resolve();

    replies['/assets/prices'] = { body: { catalogVersion: 'v3', prices: {} } };
    replies['/assets/catalog'] = { body: { version: 'v3', assets: [] } };
    await sdk.updateTokensFromBackend(jest.fn());
    olderCatalog.resolve();
    await olderUpdate;

    // The next poll keeps the cached catalog when its refresh fails
    replies['/assets/prices'] = { body: { catalogVersion: 'v4', prices: {} } };
    replies['/assets/catalog'] = { body: {}, error: new Error('Offline') };
    await sdk.updateTokensFromBackend(jest.fn());

    expect(requestCount('/assets/catalog')).toBeGreaterThan(3);
    expect(sdk.isTokenInBackendCatalog(token.tokenId)).toBe(false);
  });

  it.each([
    ['its prices fail', false],
    ['the full prices fail after the compact ones do not match it', true],
  ])('keeps a token unlisted once a catalog in another language drops it and %s', async (_, isColdRetry) => {
    await sdk.updateTokensFromBackend(jest.fn(), { langCode: 'en' });
    replies['/assets/catalog'] = { body: { version: 'v2', assets: [] } };
    replies['/assets/prices'] = { body: {}, error: new Error('Offline') };
    if (isColdRetry) replies[compactPath] = { body: compact };

    await expect(sdk.updateTokensFromBackend(jest.fn(), { langCode: 'ru' })).rejects.toThrow('Offline');
    await jest.advanceTimersByTimeAsync(0);

    expect(requestCount('/assets/catalog')).toBe(2);
    expect(sdk.isTokenInBackendCatalog(token.tokenId)).toBe(false);
  });

  describe.each([
    ['still prices the cached catalog', 'v1', 0],
    ['fails to refresh the cached catalog', 'v3', DEFAULT_RETRIES],
  ])('when an update started during the load of a catalog that drops a token %s', (_, laterVersion, failedCount) => {
    it.each([false, true])('keeps the token unlisted (that update finishes first: %s)', async (isLaterFirst) => {
      await sdk.updateTokensFromBackend(jest.fn());
      const newerCatalog = new Deferred();
      replies['/assets/prices'] = { body: { catalogVersion: 'v2', prices: {} } };
      replies['/assets/catalog'] = { body: { version: 'v2', assets: [] }, pending: newerCatalog.promise };
      const earlierUpdate = sdk.updateTokensFromBackend(jest.fn());
      while (requestCount('/assets/catalog') < 2) await Promise.resolve();

      const laterPrices = new Deferred();
      replies['/assets/prices'] = { body: { catalogVersion: laterVersion, prices: {} }, pending: laterPrices.promise };
      replies['/assets/catalog'] = { body: {}, error: new Error('Offline') };
      const laterUpdate = sdk.updateTokensFromBackend(jest.fn());
      if (isLaterFirst) {
        laterPrices.resolve();
        await laterUpdate;
      }
      newerCatalog.resolve();
      await earlierUpdate;
      laterPrices.resolve();
      await laterUpdate;

      expect(requestCount('/assets/catalog')).toBe(2 + failedCount);
      expect(sdk.isTokenInBackendCatalog(token.tokenId)).toBe(false);
    });
  });

  it('rejects an undefined prices response without reporting valid rates', async () => {
    jest.requireMock('./backend').callBackendGet.mockResolvedValueOnce(undefined);
    const onCurrencyRates = jest.fn();

    await expect(sdk.updateTokensFromBackend(jest.fn(), {}, onCurrencyRates)).rejects.toThrow(TypeError);

    expect(onCurrencyRates).not.toHaveBeenCalled();
  });

  it('refreshes the catalog once for a new version and once for a new language', async () => {
    await sdk.fetchBackendTokens('en');
    replies['/assets/prices'].body = { catalogVersion: 'v2', prices: {} };
    replies['/assets/catalog'].body = { version: 'v2', assets: [catalogToken] };
    await sdk.fetchBackendTokens('en');
    await sdk.fetchBackendTokens('en');
    expect(requestCount('/assets/catalog')).toBe(2);

    replies['/assets/catalog'].body = { version: 'v2', assets: [{ ...catalogToken, localizedName: 'Localized' }] };
    expect((await sdk.fetchBackendTokens('ru')).rows[0].localizedName).toBe('Localized');
    await sdk.fetchBackendTokens('ru');
    expect(requestCount('/assets/catalog')).toBe(3);
    expect(mockFetch.mock.calls.map(([url]) => new URL(url))
      .filter((url) => url.pathname === '/assets/catalog').map((url) => url.searchParams.get('langCode')))
      .toEqual(['en', 'en', 'ru']);
    expect(requestCount('/assets')).toBe(0);
  });

  it('joins the legacy token fields and preserves UI handling of absent prices and null changes', async () => {
    const [nullChangeAddress, unpricedAddress] = [`0:${'c'.repeat(64)}`, `0:${'d'.repeat(64)}`];
    const nullChangeId = buildTokenId('ton', nullChangeAddress);
    const unpricedId = buildTokenId('ton', unpricedAddress);
    const assets = [
      catalogToken,
      { ...catalogToken, tokenId: nullChangeId, tokenAddress: nullChangeAddress },
      { ...catalogToken, tokenId: unpricedId, tokenAddress: unpricedAddress },
    ];
    const legacyTokens: ApiTokenWithMaybePrice[] = [
      { ...token, precision: 2 },
      { ...assets[1], priceUsd: 4, percentChange24h: undefined, precision: 2 },
      { ...assets[2], priceUsd: undefined, percentChange24h: undefined },
    ];
    replies['/assets/catalog'].body = { version: 'v1', assets };
    replies['/assets/prices'].body = {
      catalogVersion: 'v1',
      // eslint-disable-next-line no-null/no-null
      prices: { [token.tokenId]: [2, 3], [nullChangeId]: [4, null], 'unknown-tokenId': [99, 1] },
    };
    // JSON null from the legacy endpoint follows the same nullish merge path as an absent change
    replies['/assets'].body = legacyTokens.map((item) => (
      // eslint-disable-next-line no-null/no-null
      item.tokenId === nullChangeId ? { ...item, percentChange24h: null } : item
    ));

    const { rows: joined } = await sdk.fetchBackendTokens();
    expect(joined).toStrictEqual(legacyTokens);
    const legacy = await backend.callBackendGet<ApiTokenWithPrice[]>('/assets');
    for (const item of legacy) {
      item.isFromBackend = true;
      item.isPriceFromBackend = item.priceUsd !== undefined;
    }
    await sdk.updateTokens([makeToken(nullChangeId, 'ton', nullChangeAddress, { percentChange24h: 7 })]);
    await sdk.updateTokens(legacy);
    const expected = legacy.map(({ tokenId }) => sdk.getTokensCache().byTokenId[tokenId]);
    await sdk.updateTokensFromBackend(jest.fn());
    expect(legacy.map(({ tokenId }) => sdk.getTokensCache().byTokenId[tokenId])).toEqual(expected);
    expect(sdk.getTokensCache().byTokenId[nullChangeId].percentChange24h).toBe(7);
    expect(sdk.getTokensCache().byTokenId[unpricedId].isPriceFromBackend).toBe(false);
    expect(sdk.getTokensCache().byTokenId['unknown-tokenId']).toBeUndefined();
  });

  it.each(['/assets/prices', '/assets/catalog'])('uses legacy data for one hour after a 404 from %s', async (
    path,
  ) => {
    replies[path] = { body: { error: 'Not found' }, status: 404 };
    expect((await sdk.fetchBackendTokens('ru')).rows).toEqual([token]);
    expect(requestCount(path)).toBe(1);
    const pricesCount = requestCount('/assets/prices');
    const catalogCount = requestCount('/assets/catalog');
    await jest.advanceTimersByTimeAsync(HOUR - 1);
    const onCurrencyRates = jest.fn();
    expect((await sdk.fetchBackendTokens('ru', onCurrencyRates)).rows).toEqual([token]);
    expect(onCurrencyRates.mock.calls).toEqual([[undefined]]);
    expect(requestCount('/assets/prices')).toBe(pricesCount);
    expect(requestCount('/assets/catalog')).toBe(catalogCount);
    expect(requestCount('/assets')).toBe(2);

    replies['/assets/prices'] = { body: { catalogVersion: 'v2', prices: {} } };
    replies['/assets/catalog'] = { body: { version: 'v2', assets: [catalogToken] } };
    await jest.advanceTimersByTimeAsync(1);
    await sdk.fetchBackendTokens('ru');
    expect(requestCount('/assets/prices')).toBe(pricesCount + 1);
    expect(requestCount('/assets/catalog')).toBe(catalogCount + 1);
    expect(requestCount('/assets')).toBe(2);
  });

  it('lists the tokens of the unchanged catalog again once the legacy data of a 404 expires', async () => {
    replies['/assets/catalog'].body = { version: 'v1', assets: [] };
    await sdk.updateTokensFromBackend(jest.fn());
    replies['/assets/prices'] = { body: { error: 'Not found' }, status: 404 };
    await sdk.updateTokensFromBackend(jest.fn());
    expect(sdk.isTokenInBackendCatalog(token.tokenId)).toBe(true);

    replies['/assets/prices'] = { body: { catalogVersion: 'v1', prices: {} } };
    await jest.advanceTimersByTimeAsync(HOUR);
    await sdk.updateTokensFromBackend(jest.fn());
    await sdk.updateTokensFromBackend(jest.fn());

    expect(requestCount('/assets/catalog')).toBe(2);
    expect(sdk.isTokenInBackendCatalog(token.tokenId)).toBe(false);
  });

  it.each(['network', '500'])('keeps the cold catalog after a prices %s failure and settles preload', async (
    failure,
  ) => {
    replies['/assets/prices'] = failure === 'network'
      ? { body: {}, error: new Error('Offline') }
      : { body: { error: 'Server unavailable' }, status: 500 };
    sdk.pauseTokenUpdates();
    const onUpdate = jest.fn();
    const onCurrencyRates = jest.fn();
    await expect(sdk.updateTokensFromBackend(onUpdate, {}, onCurrencyRates)).rejects.toMatchObject({
      statusCode: failure === 'network' ? undefined : 500,
    });
    expect(onUpdate).not.toHaveBeenCalled();
    expect(onCurrencyRates).not.toHaveBeenCalled();
    expect(requestCount('/assets/prices')).toBe(DEFAULT_RETRIES);
    expect(requestCount('/assets/catalog')).toBe(1);
    expect(requestCount('/assets')).toBe(0);

    replies['/assets/prices'] = { body: { catalogVersion: 'v1', prices: {} } };
    await sdk.updateTokensFromBackend(onUpdate);
    expect(requestCount('/assets/prices')).toBe(DEFAULT_RETRIES + 1);
    expect(requestCount('/assets/catalog')).toBe(1);
    expect(sdk.isTokenInBackendCatalog(token.tokenId)).toBe(true);
  });

  it('shares an in-flight catalog between parallel updates', async () => {
    const pending = new Deferred();
    const requested = new Deferred();
    replies['/assets/catalog'].pending = pending.promise;
    replies['/assets/prices'].body = { ...replies['/assets/prices'].body as object, rates: CURRENCY_RATES };
    const onCurrencyRates = jest.fn();
    const fetch = mockFetch.getMockImplementation()!;
    mockFetch.mockImplementation((url: string | URL, ...args: unknown[]) => {
      if (new URL(url).pathname === '/assets/catalog') requested.resolve();
      return fetch(url, ...args);
    });
    const first = sdk.updateTokensFromBackend(jest.fn(), { langCode: 'en' }, onCurrencyRates);
    const second = sdk.updateTokensFromBackend(jest.fn(), { langCode: 'en' }, onCurrencyRates);
    await requested.promise;
    await jest.advanceTimersByTimeAsync(0);
    expect(requestCount('/assets/prices')).toBe(2);
    expect(requestCount('/assets/catalog')).toBe(1);
    expect(onCurrencyRates.mock.calls).toEqual([[CURRENCY_RATES], [CURRENCY_RATES]]);
    pending.resolve();
    await Promise.all([first, second]);
    expect(requestCount('/assets/catalog')).toBe(1);
  });

  it('starts a cold catalog request before the pending prices respond', async () => {
    const pending = new Deferred();
    replies['/assets/prices'].pending = pending.promise;
    const request = sdk.fetchBackendTokens('en');
    await jest.advanceTimersByTimeAsync(0);

    expect(requestCount('/assets/prices')).toBe(1);
    expect(requestCount('/assets/catalog')).toBe(1);

    pending.resolve();
    expect((await request).rows).toEqual([{ ...token, precision: 2 }]);
  });

  it('uses legacy after prices return 404 even when the parallel catalog rejects later', async () => {
    const pending = new Deferred();
    const onUnhandledRejection = jest.fn();
    process.on('unhandledRejection', onUnhandledRejection);
    replies['/assets/prices'] = { body: { error: 'Not found' }, status: 404 };
    replies['/assets/catalog'].pending = pending.promise;

    try {
      const request = sdk.fetchBackendTokens('en');
      const result = expect(request).resolves.toHaveProperty('rows', [token]);
      await jest.advanceTimersByTimeAsync(0);
      expect(requestCount('/assets/prices')).toBe(1);
      expect(requestCount('/assets/catalog')).toBe(1);
      pending.reject(new Error('Offline'));
      await result;
      await jest.advanceTimersByTimeAsync(0);

      expect(onUnhandledRejection).not.toHaveBeenCalled();
      expect(requestCount('/assets/catalog')).toBe(DEFAULT_RETRIES);
      expect(requestCount('/assets')).toBe(1);
      await sdk.fetchBackendTokens('en');
      expect(requestCount('/assets/prices')).toBe(1);
      expect(requestCount('/assets/catalog')).toBe(DEFAULT_RETRIES);
      expect(requestCount('/assets')).toBe(2);
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('accepts a different catalog version and checks it again on the next call', async () => {
    replies['/assets/catalog'].body = { version: 'other-pod', assets: [catalogToken] };
    expect((await sdk.fetchBackendTokens()).rows).toStrictEqual([{
      ...catalogToken, priceUsd: undefined, percentChange24h: undefined,
    }]);
    replies['/assets/catalog'].body = { version: 'v1', assets: [catalogToken] };
    await sdk.fetchBackendTokens();
    await sdk.fetchBackendTokens();
    expect(requestCount('/assets/catalog')).toBe(2);
  });

  it('uses a same-language catalog after a refresh failure and retries its version on the next call', async () => {
    await sdk.fetchBackendTokens('en');
    replies['/assets/prices'].body = { catalogVersion: 'v2', prices: { [token.tokenId]: [5, 6] } };
    replies['/assets/catalog'].error = new Error('Offline');
    expect((await sdk.fetchBackendTokens('en')).rows).toStrictEqual([{
      ...catalogToken, priceUsd: undefined, percentChange24h: undefined,
    }]);
    expect(requestCount('/assets/catalog')).toBe(1 + DEFAULT_RETRIES);
    delete replies['/assets/catalog'].error;
    replies['/assets/catalog'].body = { version: 'v2', assets: [catalogToken] };
    await sdk.fetchBackendTokens('en');
    expect(requestCount('/assets/catalog')).toBe(2 + DEFAULT_RETRIES);
    expect(requestCount('/assets')).toBe(0);
  });

  it('loads the catalog of a new swap policy again on the next call when its load failed', async () => {
    replies['/assets/prices'].body = { ...replies['/assets/prices'].body as object, swapPolicyVersion: 'p1' };
    await sdk.fetchBackendTokens('en');
    replies['/assets/prices'].body = { ...replies['/assets/prices'].body as object, swapPolicyVersion: 'p2' };
    replies['/assets/catalog'].error = new Error('Offline');
    await sdk.fetchBackendTokens('en');
    expect(requestCount('/assets/catalog')).toBe(1 + DEFAULT_RETRIES);

    delete replies['/assets/catalog'].error;
    await sdk.fetchBackendTokens('en');
    expect(requestCount('/assets/catalog')).toBe(2 + DEFAULT_RETRIES);
    await sdk.fetchBackendTokens('en');
    expect(requestCount('/assets/catalog')).toBe(2 + DEFAULT_RETRIES);
  });

  it('sends the SDK entry price with catalog swap assets without changing their market price', async () => {
    replies['/assets/prices'].body = {
      catalogVersion: 'v1', prices: { [ETH_USDC_MAINNET.tokenId]: [0.999, 0] }, swapPolicyVersion: 'p1',
    };
    replies['/assets/catalog'].body = { version: 'v1', assets: [ETH_USDC_MAINNET] };
    const onUpdate = jest.fn();
    sdk.resumeTokenUpdates();

    await sdk.updateTokensFromBackend(onUpdate);

    expect(onUpdate).toHaveBeenCalledWith({
      type: 'updateSwapTokens',
      tokens: { [ETH_USDC_MAINNET.tokenId]: expect.objectContaining({ priceUsd: 0.999, priceUsdForTrade: 1 }) },
    });
  });

  it.each([undefined, 'en'])('rejects a catalog failure without a cached ru catalog (cached language: %s)', async (
    langCode,
  ) => {
    if (langCode) await sdk.fetchBackendTokens(langCode);
    replies['/assets/catalog'].error = new Error('Offline');
    const onUpdate = jest.fn();
    await expect(sdk.updateTokensFromBackend(onUpdate, { langCode: 'ru' })).rejects.toThrow('Offline');
    expect(onUpdate).not.toHaveBeenCalled();
    expect(requestCount('/assets')).toBe(0);
  });

  function requestCount(path: string) {
    return mockFetch.mock.calls.filter(([url]) => new URL(url).pathname === path).length;
  }
});
