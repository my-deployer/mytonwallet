import type { ApiTokenWithPrice } from '../types';

jest.mock('../db', () => ({
  tokenRepository: {
    all: jest.fn().mockResolvedValue([]),
    bulkPut: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('./backend', () => ({
  callBackendGet: jest.fn(),
  callBackendPost: jest.fn().mockResolvedValue([]),
}));

const TON_TOKEN = 'EQA-rPSACIW8hJL1IXaYAZUQva_Fb4i81pF1U2XwbbyTTo8Y';
const TON_OTHER = 'EQBg57HDLFd920lqfPTXvGMENLD2oSmtraT3RDefici8x17g';
const SOLANA_TOKEN = '1NJMqVM4PadjuzYmeB7zV7q7DV8oB3ExaQCd9x6KsLz';
const SOLANA_OTHER = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const EVM_TOKEN = '0x82e3A8F066a6989666b031d916c43672085b1582';
const TRON_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
/** As long as a friendly TON address, with no valid checksum */
const TON_LIKE_ID = 'a'.repeat(48);
const BNB_USDT = '0x55d398326f99059fF775485246999027B3197955';

type CatalogRow = Pick<ApiTokenWithPrice, 'tokenId' | 'tokenAddress' | 'decimals'> & { chain: string };

describe('identity of token rows', () => {
  let sdk: typeof import('./tokens');

  beforeEach(async () => {
    jest.resetModules();
    sdk = await import('./tokens');
    sdk.tokensPreload.resolve();
  });

  it.each<[string, CatalogRow]>([
    ['another TON contract', { tokenId: `ton:${TON_TOKEN}`, chain: 'ton', tokenAddress: TON_OTHER, decimals: 9 }],
    ['another letter case of a Solana mint', {
      tokenId: `solana:${SOLANA_TOKEN}`, chain: 'solana', tokenAddress: SOLANA_TOKEN.toLowerCase(), decimals: 9,
    }],
    ['another chain', { tokenId: `arbitrum:${EVM_TOKEN}`, chain: 'base', tokenAddress: EVM_TOKEN, decimals: 18 }],
    ['no contract', { tokenId: `arbitrum:${EVM_TOKEN}`, chain: 'arbitrum', decimals: 18 }],
    ['no ID', { tokenId: undefined!, chain: 'ton', tokenAddress: TON_TOKEN, decimals: 9 }],
    ['no chain in the ID', { tokenId: 'token', chain: 'ton', tokenAddress: TON_TOKEN, decimals: 9 }],
  ])('leaves out a catalog row with %s and keeps the next one', async (_, row) => {
    const next = { tokenId: `ton:${TON_OTHER}`, chain: 'ton', tokenAddress: TON_OTHER, decimals: 9 };

    const { swapTokens } = await loadCatalog([row, next]);

    expect(sdk.getTokenById(row.tokenId)).toBeUndefined();
    expect(sdk.getTokenById(next.tokenId)?.tokenAddress).toBe(TON_OTHER);
    expect(Object.keys(swapTokens)).toEqual([next.tokenId]);
  });

  it.each<[string, CatalogRow]>([
    ['TON', { tokenId: 'ton:native', chain: 'ton', tokenAddress: TON_TOKEN, decimals: 9 }],
    ['LTC, whose chain has no tokens', {
      tokenId: 'litecoin:native', chain: 'litecoin', tokenAddress: TRON_USDT, decimals: 8,
    }],
  ])('keeps %s native when its row names a contract', async (_, row) => {
    const { swapTokens } = await loadCatalog([row]);

    expect(sdk.getTokenById(row.tokenId)).toMatchObject({ chain: row.chain, decimals: row.decimals });
    expect(sdk.getTokenById(row.tokenId)?.tokenAddress).toBeUndefined();
    expect(swapTokens).toEqual({});
  });

  it.each<[string, CatalogRow]>([
    ['a native coin', { tokenId: 'solana:native', chain: 'solana', decimals: 9 }],
    ['a TON token', { tokenId: `ton:${TON_TOKEN}`, chain: 'ton', tokenAddress: TON_TOKEN, decimals: 9 }],
    ['a TON token in the testnet spelling', {
      tokenId: 'ton:EQD0GKBM8ZbryVk2aESmzfU6b9b_8era_IkvBSELujFZPnc4', chain: 'ton',
      tokenAddress: 'kQD0GKBM8ZbryVk2aESmzfU6b9b_8era_IkvBSELujFZPsyy', decimals: 6,
    }],
    ['a Solana token', { tokenId: `solana:${SOLANA_TOKEN}`, chain: 'solana', tokenAddress: SOLANA_TOKEN, decimals: 9 }],
    ['a Tron token', { tokenId: `tron:${TRON_USDT}`, chain: 'tron', tokenAddress: TRON_USDT, decimals: 6 }],
    ['an EVM token in lower case', {
      tokenId: `arbitrum:${EVM_TOKEN}`, chain: 'arbitrum', tokenAddress: EVM_TOKEN.toLowerCase(), decimals: 18,
    }],
    ['an EVM token without the prefix', {
      tokenId: `arbitrum:${EVM_TOKEN}`, chain: 'arbitrum', tokenAddress: EVM_TOKEN.slice(2), decimals: 18,
    }],
  ])('keeps %s as the catalog gives it', async (_, row) => {
    const { swapTokens } = await loadCatalog([row]);

    expect(sdk.getTokenById(row.tokenId)).toMatchObject(row);
    expect(swapTokens[row.tokenId]).toMatchObject(row);
  });

  it('gives a native coin no address when its row spells one as native', async () => {
    const { swapTokens } = await loadCatalog([
      { tokenId: 'solana:native', chain: 'solana', tokenAddress: 'native', decimals: 9 },
    ]);

    expect(sdk.getTokenById('solana:native')).toMatchObject({ priceUsd: 1 });
    expect(sdk.getTokenById('solana:native')?.tokenAddress).toBeUndefined();
    expect(swapTokens['solana:native'].tokenAddress).toBeUndefined();
  });

  it('keeps the exchange assets of the chains the wallet does not support', async () => {
    const { swapTokens } = await loadCatalog([
      { tokenId: 'cardano:native', chain: 'cardano', decimals: 6 },
      { tokenId: 'cosmos:atom', chain: 'cosmos', tokenAddress: 'uatom', decimals: 6 },
      { tokenId: `cosmos:${TON_LIKE_ID}`, chain: 'cosmos', tokenAddress: TON_LIKE_ID, decimals: 6 },
    ]);

    expect(Object.keys(swapTokens)).toEqual(['cardano:native', 'cosmos:atom', `cosmos:${TON_LIKE_ID}`]);
  });

  it.each<[string, CatalogRow, number]>([
    ['TON', { tokenId: 'ton:native', chain: 'ton', decimals: 6 }, 9],
    ['USDT on Tron', { tokenId: `tron:${TRON_USDT}`, chain: 'tron', tokenAddress: TRON_USDT, decimals: 18 }, 6],
    ['USDT on BNB Chain', { tokenId: `bnb:${BNB_USDT}`, chain: 'bnb', tokenAddress: BNB_USDT, decimals: 6 }, 18],
    ['a token absent from the config', {
      tokenId: `ton:${TON_TOKEN}`, chain: 'ton', tokenAddress: TON_TOKEN, decimals: 4,
    }, 4],
  ])('takes the decimals of %s from the app config if it has them', async (_, row, expected) => {
    const { swapTokens } = await loadCatalog([row]);

    expect(sdk.getTokenById(row.tokenId)?.decimals).toBe(expected);
    expect(swapTokens[row.tokenId].decimals).toBe(expected);
  });

  it('does not take the program of a cached token from a row with another contract', async () => {
    const tokenId = `solana:${SOLANA_TOKEN}`;
    await loadCatalog([{ tokenId, chain: 'solana', tokenAddress: SOLANA_TOKEN, decimals: 9 }]);
    const row = { ...sdk.getTokenById(tokenId)!, isFromBackend: undefined, type: 'token_2022' as const };

    await sdk.updateOffCatalogTokens([{ ...row, tokenAddress: SOLANA_OTHER }]);
    expect(sdk.getTokenById(tokenId)?.type).toBeUndefined();

    await sdk.updateOffCatalogTokens([row]);
    expect(sdk.getTokenById(tokenId)?.type).toBe('token_2022');
  });

  it('asks for the price of a cached token whose catalog row names another contract', async () => {
    const { callBackendPost } = await import('./backend');
    const tokenId = `ton:${TON_TOKEN}`;
    await loadCatalog([{ tokenId, chain: 'ton', tokenAddress: TON_TOKEN, decimals: 9 }]);
    jest.mocked(callBackendPost).mockClear();
    jest.mocked(callBackendPost).mockResolvedValueOnce([{ tokenId, priceUsd: 5, percentChange24h: 0 }]);

    await loadCatalog([{ tokenId, chain: 'ton', tokenAddress: TON_OTHER, decimals: 9 }], 'v2');

    expect(callBackendPost).toHaveBeenCalledWith(
      expect.any(String), { assets: expect.arrayContaining([tokenId]) },
    );
    expect(sdk.getTokenById(tokenId)).toMatchObject({ tokenAddress: TON_TOKEN, priceUsd: 5 });
  });

  it('does not let token details move a token to another contract', async () => {
    const tokenId = `ton:${TON_TOKEN}`;
    await loadCatalog([{ tokenId, chain: 'ton', tokenAddress: TON_TOKEN, decimals: 9 }]);
    const details = { tokenId, priceUsd: 5, percentChange24h: 0, tokenAddress: TON_OTHER };

    await sdk.updateTokens([], undefined, [details]);

    expect(sdk.getTokenById(tokenId)).toMatchObject({ tokenAddress: TON_TOKEN, priceUsd: 1 });
  });

  it('leaves out a stored row with another contract and loads the rest', async () => {
    const { tokenRepository } = await import('../db');
    jest.mocked(tokenRepository.all).mockResolvedValueOnce([
      makeStoredToken({ tokenId: `ton:${TON_TOKEN}`, tokenAddress: TON_OTHER }),
      makeStoredToken({ tokenId: `ton:${TON_OTHER}`, tokenAddress: TON_OTHER }),
    ]);

    await sdk.loadTokensCache();

    expect(sdk.getTokenById(`ton:${TON_TOKEN}`)).toBeUndefined();
    expect(sdk.getTokenById(`ton:${TON_OTHER}`)?.tokenAddress).toBe(TON_OTHER);
  });

  async function loadCatalog(rows: CatalogRow[], version = 'v1') {
    const { callBackendGet } = await import('./backend');
    const assets = rows.map((row) => ({ name: 'Token', symbol: 'TKN', ...row }));
    const prices = Object.fromEntries(rows.map(({ tokenId }) => [tokenId, [1, 0]]));
    jest.mocked(callBackendGet).mockImplementation((path: string) => Promise.resolve(path === '/assets/prices'
      ? { catalogVersion: version, prices, swapPolicyVersion: 'p1' }
      : { version, assets }));
    await sdk.updateTokensFromBackend(jest.fn());

    return { swapTokens: sdk.getCatalogSwapAssets()! };
  }
});

function makeStoredToken(rest: Pick<ApiTokenWithPrice, 'tokenId' | 'tokenAddress'>): ApiTokenWithPrice {
  return { name: 'Token', symbol: 'TKN', chain: 'ton', decimals: 9, priceUsd: 1, percentChange24h: 0, ...rest };
}
