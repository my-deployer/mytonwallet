import { Address } from '@ton/core';

import { ApiCommonError, ApiTransactionDraftError } from '../types';

import { CircuitOpenError } from '../../util/circuitBreaker';
import { tryUpdateKnownAddresses } from '../common/addresses';
import { setEnvironment } from '../environment';
import { checkTransactionDraft } from './transfer';

import { TonClient } from '../chains/ton/util/TonClient';

const OPTIONS = {
  accountId: '0-mainnet',
  toAddress: new Address(0, Buffer.alloc(32, 23)).toString(),
  amount: 1n,
};

const originalFetch = global.fetch;
const mockFetch = jest.fn();

beforeAll(async () => {
  setEnvironment({});
  global.fetch = mockFetch;
  mockFetch.mockResolvedValueOnce(makeJsonResponse({
    knownAddresses: {}, scamMarkers: [], trustedSites: [], trustedCollections: [], tonNftSuperCollections: [],
  }));
  await tryUpdateKnownAddresses();
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(() => {
  global.fetch = originalFetch;
});

it('returns a server error to both callers when the response body is interrupted and rechecks on retry', async () => {
  mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.reject(new TypeError('Load failed')) });

  const first = checkTransactionDraft('ton', OPTIONS);
  const second = checkTransactionDraft('ton', OPTIONS);
  await expect(Promise.all([first, second])).resolves.toEqual([
    { error: ApiCommonError.ServerError },
    { error: ApiCommonError.ServerError },
  ]);

  mockFetch.mockResolvedValueOnce(makeJsonResponse({ result: { state: 'uninitialized', code: '' } }))
    .mockResolvedValueOnce(makeJsonResponse({ transactions: [] }));
  await expect(checkTransactionDraft('ton', OPTIONS)).resolves.toMatchObject({
    error: ApiTransactionDraftError.InactiveContract,
  });
});

it('returns a server error when the provider circuit opens after recipient validation', async () => {
  jest.spyOn(TonClient.prototype, 'callRpc').mockRejectedValueOnce(new CircuitOpenError('toncenter'));

  await expect(checkTransactionDraft('ton', OPTIONS)).resolves.toMatchObject({ error: ApiCommonError.ServerError });
});

it('propagates unexpected exceptions and releases the failed request', async () => {
  const failure = new TypeError('Invalid argument');
  jest.spyOn(TonClient.prototype, 'callRpc').mockRejectedValueOnce(failure);
  await expect(checkTransactionDraft('ton', OPTIONS)).rejects.toBe(failure);

  mockFetch.mockResolvedValueOnce(makeJsonResponse({ error: 'Unavailable' }));
  await expect(checkTransactionDraft('ton', OPTIONS)).resolves.toMatchObject({ error: ApiCommonError.ServerError });
});

function makeJsonResponse(body: unknown) {
  return { ok: true, status: 200, json: () => Promise.resolve(body) };
}
