import type { ApiTokenWithPrice } from '../types';
import { ApiCommonError } from '../types';

import { buildTokenId } from '../../util/tokenId';
import { callBackendPost } from '../common/backend';
import { tokensPreload, updateTokens } from '../common/tokens';
import { ApiServerError } from '../errors';
import { getBackendTransportSdk, setIsBackendTransportEnabled } from '../transport';
import { fetchTokenDetails, fetchTokenInfo } from './tokens';

jest.mock('../chains', () => ({}));
jest.mock('../db', () => ({
  tokenRepository: { bulkPut: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../common/backend', () => ({
  addBackendHeadersToSocketUrl: jest.fn(),
  callBackendGet: jest.fn().mockResolvedValue([]),
  callBackendPost: jest.fn(),
}));
jest.mock('../storages', () => ({
  storage: { getItem: jest.fn().mockResolvedValue('en') },
}));

// Tokens with the same former short prefix retain separate full identities.
const CATALOG_TOKEN = makeToken('0x00000000efe302beaa2b3e6e1b18d08d69a9012a');
const SPAM_ADDRESS = '0x00000000f9fd50c832d79facfe6f4e8ce90a5efb';
const SPAM_TOKEN = makeToken(SPAM_ADDRESS);
const OTHER_TOKEN = makeToken('0x11111111d0c5e1b2f3a4958677a8b9c0d1e2f3a4');

describe('fetchTokenDetails', () => {
  it.each([
    ['HTTP 503', new ApiServerError('Unavailable', 503)],
    ['offline', new TypeError('Load failed')],
    ['timeout', new DOMException('Request timed out.', 'TimeoutError')],
  ])('distinguishes %s from a successful retry without details', async (_, failure) => {
    jest.mocked(callBackendPost).mockRejectedValueOnce(failure);
    await expect(fetchTokenDetails([CATALOG_TOKEN.tokenId])).resolves.toEqual({ error: ApiCommonError.ServerError });

    jest.mocked(callBackendPost).mockResolvedValueOnce([]);
    await expect(fetchTokenDetails([CATALOG_TOKEN.tokenId])).resolves.toEqual([]);
  });

  it('returns the same request error when the backend transport disconnects', async () => {
    const request = jest.spyOn(getBackendTransportSdk('mainnet'), 'getNonBackendAssets')
      .mockRejectedValueOnce(new Error('Backend transport: disconnected'));
    setIsBackendTransportEnabled(true);
    try {
      await expect(fetchTokenDetails([CATALOG_TOKEN.tokenId])).resolves.toEqual({ error: ApiCommonError.ServerError });
    } finally {
      setIsBackendTransportEnabled(false);
      request.mockRestore();
    }
  });

  it('keeps unexpected exceptions visible to the caller', async () => {
    const failure = new TypeError('Invalid argument');
    jest.mocked(callBackendPost).mockRejectedValueOnce(failure);

    await expect(fetchTokenDetails([CATALOG_TOKEN.tokenId])).rejects.toBe(failure);
  });
});

describe('fetchTokenInfo', () => {
  beforeAll(async () => {
    tokensPreload.resolve();
    await updateTokens([CATALOG_TOKEN, SPAM_TOKEN, OTHER_TOKEN]);
  });

  beforeEach(() => {
    jest.mocked(callBackendPost).mockClear();
  });

  it('propagates the request error to the token info screen', async () => {
    jest.mocked(callBackendPost).mockRejectedValueOnce(new ApiServerError('Unavailable', 503));

    await expect(fetchTokenInfo([CATALOG_TOKEN.tokenId])).resolves.toEqual({ error: ApiCommonError.ServerError });
  });

  it('requests the tokens in one batch and gives each its own details', async () => {
    jest.mocked(callBackendPost).mockResolvedValue([
      { tokenId: CATALOG_TOKEN.tokenId, tokenInfo: { description: 'Catalog token' } },
      { tokenId: OTHER_TOKEN.tokenId, tokenInfo: { description: 'Other token' } },
    ]);

    const result = await fetchTokenInfo([CATALOG_TOKEN.tokenId, OTHER_TOKEN.tokenId]);

    expect(callBackendPost).toHaveBeenCalledWith(expect.any(String), {
      assets: [CATALOG_TOKEN.tokenId, OTHER_TOKEN.tokenId],
    });
    expect(result).toEqual({
      detailsByTokenId: {
        [CATALOG_TOKEN.tokenId]: expect.objectContaining({ description: 'Catalog token' }),
        [OTHER_TOKEN.tokenId]: expect.objectContaining({ description: 'Other token' }),
      },
    });
  });

  it('keeps full identities separate when the backend omits one token', async () => {
    jest.mocked(callBackendPost).mockResolvedValue([
      { tokenId: CATALOG_TOKEN.tokenId, tokenInfo: { description: 'Catalog token' } },
    ]);

    const result = await fetchTokenInfo([CATALOG_TOKEN.tokenId, SPAM_TOKEN.tokenId]);

    expect(callBackendPost).toHaveBeenCalledWith(
      expect.any(String),
      { assets: [CATALOG_TOKEN.tokenId, SPAM_TOKEN.tokenId] },
    );
    expect(result).toEqual({
      detailsByTokenId: { [CATALOG_TOKEN.tokenId]: expect.objectContaining({ description: 'Catalog token' }) },
    });
  });
});

function makeToken(tokenAddress: string): ApiTokenWithPrice {
  const tokenId = buildTokenId('ethereum', tokenAddress);
  return {
    tokenId, chain: 'ethereum', tokenAddress, name: tokenId, symbol: tokenId,
    decimals: 18, priceUsd: 0, percentChange24h: 0,
  };
}
