import { BRILLIANT_API_BASE_URL, HYPERLIQUID_INFO_URL } from '../../config';
import { getLogs } from '../../util/logs';
import { fetchHyperliquidActivities } from './hyperliquidActivities';
import { postHyperliquidInfo } from './hyperliquidInfo';
import { getPerpsAssets } from './perpsAssets';

jest.mock('../../config', () => ({ ...jest.requireActual('../../config'), IS_STAGING: true }));
jest.mock('../environment', () => ({ getEnvironment: jest.fn(() => ({ apiHeaders: {} })) }));
jest.mock('./perpsAssets', () => ({ getPerpsAssets: jest.fn() }));

const READ = { caller: 'fetchHyperliquidActivities' };
const PUBLIC_READ = { caller: 'fetchHyperliquidActivities', source: 'public' } as const;
const originalFetch = global.fetch;
const fetchMock = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
const backendInfoUrl = `${BRILLIANT_API_BASE_URL}/hyperliquid/info`;
const ADDRESS = '0xabc';
const FILLS = [{ coin: 'BTC', px: '97000.5', time: 1765000000000, tid: 2, oid: 1 }];

function makeJsonResponse(body: unknown, status = 200): Response {
  return { ok: status === 200, status, json: () => Promise.resolve(body) } as Response;
}

function getRequestUrl(input: RequestInfo | URL) {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

function getRequestedUrls() {
  return fetchMock.mock.calls.map(([url]) => getRequestUrl(url));
}

beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock;
});

afterEach(() => {
  global.fetch = originalFetch;
});

test.each([
  { type: 'userFills', user: ADDRESS },
  { type: 'userFillsByTime', user: ADDRESS, startTime: 0 },
  { type: 'userNonFundingLedgerUpdates', user: ADDRESS },
])('reads $type from the backend', async (request) => {
  fetchMock.mockResolvedValueOnce(makeJsonResponse(FILLS));
  const before = getLogs().filter(({ message }) => message === 'Hyperliquid public /info').length;

  await expect(postHyperliquidInfo(request, READ)).resolves.toEqual(FILLS);
  expect(getLogs().filter(({ message }) => message === 'Hyperliquid public /info')).toHaveLength(before);
  expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.body])).toEqual([
    [backendInfoUrl, JSON.stringify(request)],
  ]);
});

test.each([503, 422])('reads the newest fills from the public API after a backend %i', async (status) => {
  const cancel = jest.fn(() => Promise.resolve());
  fetchMock.mockResolvedValueOnce({
    ...makeJsonResponse({ error: 'Hyperliquid node unavailable' }, status), body: { cancel },
  } as unknown as Response);
  fetchMock.mockResolvedValueOnce(makeJsonResponse(FILLS));

  await expect(postHyperliquidInfo({ type: 'userFills', user: ADDRESS }, READ)).resolves.toEqual(FILLS);
  expect(getRequestedUrls()).toEqual([backendInfoUrl, HYPERLIQUID_INFO_URL]);
  expect(cancel).toHaveBeenCalledTimes(1);
  const entry = getLogs().filter(({ message }) => message === 'Hyperliquid public /info').at(-1)!;
  expect(JSON.parse(entry.args[0])).toEqual({
    caller: 'fetchHyperliquidActivities', type: 'userFills', reason: `backend-${status}`, attempts: 1,
    status: 'ok', baseWeight: 20, items: 1,
  });
});

test('a backend 500 for the newest fills is returned without a public request', async () => {
  fetchMock.mockResolvedValueOnce(makeJsonResponse({ error: 'Internal error' }, 500));

  await expect(postHyperliquidInfo({ type: 'userFills', user: ADDRESS }, READ))
    .rejects.toMatchObject({ statusCode: 500 });
  expect(getRequestedUrls()).toEqual([backendInfoUrl]);
});

test.each([
  { type: 'userFillsByTime', user: ADDRESS, startTime: 0 },
  { type: 'userNonFundingLedgerUpdates', user: ADDRESS },
  { type: 'userFills', user: ADDRESS },
])('reads $type from the public API when the request names it', async (request) => {
  fetchMock.mockResolvedValueOnce(makeJsonResponse([]));

  await expect(postHyperliquidInfo(request, PUBLIC_READ)).resolves.toEqual([]);
  expect(getRequestedUrls()).toEqual([HYPERLIQUID_INFO_URL]);
});

test('history asked from the public API reads both of its requests there', async () => {
  jest.mocked(getPerpsAssets).mockResolvedValue({
    assetsByChain: { hyperliquid: [] }, sections: [], limitsByChain: { hyperliquid: {} },
  } as unknown as Awaited<ReturnType<typeof getPerpsAssets>>);
  fetchMock.mockImplementation(() => Promise.resolve(makeJsonResponse([])));

  await fetchHyperliquidActivities(ADDRESS, {}, 'public');
  expect(getRequestedUrls()).toEqual([HYPERLIQUID_INFO_URL, HYPERLIQUID_INFO_URL]);
});
