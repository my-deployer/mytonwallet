import type { UserSwapToken } from '../global/types';

import { TON_USDT_MAINNET, TRC20_USDT_MAINNET } from '../config';
import { makeSearchToken as makeToken, searchLang as lang } from '../../tests/helpers/search';
import { getChainConfig } from './chain';
import { getChainByTokenId } from './tokens';
import { findTokensByQuery, getTokenSearchFields } from './tokenSearch';

function findTokenIds(tokens: UserSwapToken[], query: string, trackedTokenIds?: string[]) {
  return findTokensByQuery(lang, tokens, query, trackedTokenIds).map(({ tokenId }) => tokenId);
}

it('ranks a coin, then an exact name, then a name prefix, then a substring', () => {
  const tokens = [
    makeToken('robinhood-coin', { name: 'Coinbase', symbol: 'COIN', chain: 'robinhood' }),
    makeToken('ethereum-based1', { name: 'Based one', symbol: 'BASED1' }),
    makeToken('base-cbeth', { name: 'Coinbase Wrapped Staked ETH', symbol: 'cbETH', chain: 'base', label: 'Base' }),
    makeToken('base:native', { name: 'Ethereum', symbol: 'ETH', chain: 'base', label: 'Base' }),
  ];

  expect(findTokenIds(tokens, 'Base')).toEqual(['base:native', 'base-cbeth', 'ethereum-based1', 'robinhood-coin']);
});

it('puts a coin above an equally relevant held look-alike', () => {
  const tokens = [
    makeToken('ton-lookalike-eth', { name: 'Ether', symbol: 'ETH', chain: 'ton', amount: 1n }),
    makeToken('ethereum:native', { name: 'Ethereum', symbol: 'ETH', chain: 'ethereum' }),
    makeToken('ton-lookalike-toncoin', { name: 'Toncoin', symbol: 'TONCOIN', chain: 'ton', amount: 1n }),
    makeToken('ton:native', { name: 'Toncoin', symbol: 'TON', chain: 'ton' }),
  ];

  expect(findTokenIds(tokens, 'eth')[0]).toBe('ethereum:native');
  expect(findTokenIds(tokens, 'toncoin')[0]).toBe('ton:native');
});

describe('the same coin or stablecoin on several chains', () => {
  const ETH = ['arbitrum:native', 'ethereum:native', 'base:native'];
  const USDT = [TRC20_USDT_MAINNET.tokenId, TON_USDT_MAINNET.tokenId, getChainConfig('ethereum').usdtTokenId.mainnet!];
  const USDC = [getChainConfig('solana').usdcTokenId!.mainnet!, getChainConfig('ethereum').usdcTokenId!.mainnet!];

  function findVariants(tokenIds: string[], symbol: string, overrides: Record<string, Partial<UserSwapToken>> = {}) {
    const tokens = tokenIds.map((tokenId) => makeToken(tokenId, {
      name: symbol, symbol, chain: getChainByTokenId(tokenId), ...overrides[tokenId],
    }));

    return findTokenIds(tokens, symbol.toLowerCase());
  }

  it.each([
    ['ETH', 'Arbitrum', ETH, ['arbitrum:native', 'ethereum:native', 'base:native']],
    ['USDT', 'TRON', USDT, [USDT[0], USDT[2], USDT[1]]],
    ['USDC', 'Solana', USDC, USDC],
  ])('puts %s on %s first when only this one has a balance', (symbol, _, [heldId, ...otherIds], expectedIds) => {
    expect(findVariants([...otherIds, heldId], symbol, { [heldId]: { amount: 1n, totalValue: '1' } }))
      .toEqual(expectedIds);
  });

  it('goes by the balance, and then by the display order of the chains, also before the popular ones', () => {
    expect(findVariants(ETH, 'ETH', {
      'arbitrum:native': { amount: 1n, totalValue: '500' }, 'ethereum:native': { amount: 1n, totalValue: '1' },
    })).toEqual(['arbitrum:native', 'ethereum:native', 'base:native']);
    expect(findVariants(ETH, 'ETH', { 'arbitrum:native': { isPopular: true, priceUsd: 1 } }))
      .toEqual(['ethereum:native', 'base:native', 'arbitrum:native']);
    expect(findVariants(USDT, 'USDT')).toEqual([USDT[2], USDT[1], USDT[0]]);
  });
});

it('finds the coin of a network by its name before a stablecoin labelled with it', () => {
  const tokens = [
    makeToken(TON_USDT_MAINNET.tokenId, { name: 'Tether USD', symbol: 'USD₮', label: 'TON', chain: 'ton', amount: 1n }),
    makeToken('ton:native', { name: 'Gram', symbol: 'GRAM', chain: 'ton' }),
  ];

  expect(findTokenIds(tokens, 'ton')).toEqual(['ton:native', TON_USDT_MAINNET.tokenId]);
});

it('puts held, then tracked, then popular tokens first among equal matches', () => {
  const tokens = [
    makeToken('a-usdt', { symbol: 'USDT' }),
    makeToken('b-usdt', { symbol: 'USDT', isPopular: true }),
    makeToken('c-usdt', { symbol: 'USDT' }),
    makeToken('d-usdt', { symbol: 'USDT', amount: 1n }),
  ];

  expect(findTokenIds(tokens, 'usdt', ['c-usdt'])).toEqual(['d-usdt', 'c-usdt', 'b-usdt', 'a-usdt']);
});

it('puts trusted USDT in the display chain order above an equally relevant held look-alike', () => {
  const tokens = [
    makeToken('ton-lookalike', { symbol: 'USDT', chain: 'ton', amount: 1n }),
    makeToken(TRC20_USDT_MAINNET.tokenId, { symbol: 'USDT', chain: 'tron' }),
    makeToken(TON_USDT_MAINNET.tokenId, { symbol: 'USDT', chain: 'ton' }),
    makeToken('ton:native', { name: 'Toncoin', symbol: 'TON', chain: 'ton' }),
  ];

  expect(findTokenIds(tokens, 'usdt')).toEqual([TON_USDT_MAINNET.tokenId, TRC20_USDT_MAINNET.tokenId, 'ton-lookalike']);
  expect(findTokenIds(tokens, 'ton')[0]).toBe('ton:native');
});

it('puts trusted USDT and USDC above equally matching tokens that are not stablecoins', () => {
  const usdcTokenId = getChainConfig('ethereum').usdcTokenId!.mainnet!;
  const tokens = [
    makeToken('ethereum:usual', { name: 'Usual', symbol: 'USUAL', amount: 1n, isPopular: true, priceUsd: 1 }),
    makeToken(TON_USDT_MAINNET.tokenId, { name: 'Tether USD', symbol: 'USDT', chain: 'ton' }),
    makeToken(usdcTokenId, { name: 'USD Coin', symbol: 'USDC', chain: 'ethereum' }),
    makeToken('ethereum:fake-usdc', { name: 'USD Coin', symbol: 'USDC', amount: 1n }),
  ];

  expect(findTokenIds(tokens, 'us').slice(0, 2)).toEqual([usdcTokenId, TON_USDT_MAINNET.tokenId]);
});

it('finds the trusted USD₮ by `usdt` and puts it above a held look-alike', () => {
  const tokens = [
    makeToken('ton-lookalike', { symbol: 'USDT', chain: 'ton', amount: 1n }),
    makeToken(TON_USDT_MAINNET.tokenId, { symbol: TON_USDT_MAINNET.symbol, chain: 'ton' }),
  ];

  expect(findTokenIds(tokens, 'usdt')).toEqual([TON_USDT_MAINNET.tokenId, 'ton-lookalike']);
});

it('breaks full ties by tokenId', () => {
  const tokens = ['c-dai', 'a-dai', 'b-dai'].map((tokenId) => makeToken(tokenId, { symbol: 'DAI' }));

  expect(findTokenIds(tokens, 'dai')).toEqual(['a-dai', 'b-dai', 'c-dai']);
});

it('recovers one typo, including in the leading characters', () => {
  const tokens = [makeToken('bitcoin', { name: 'Bitcoin', symbol: 'BTC' })];

  expect(findTokenIds(tokens, 'xitcoin')).toEqual(['bitcoin']);
  expect(findTokenIds(tokens, 'bitcon')).toEqual(['bitcoin']);
  expect(findTokenIds(tokens, 'bitcoiin')).toEqual(['bitcoin']);
  expect(findTokenIds(tokens, 'bitocin')).toEqual([]);
});

it('requires stop words of a multiword query to match whole words', () => {
  const tokens = [
    makeToken('ton:native', { name: 'Toncoin', symbol: 'TON', chain: 'ton' }),
    makeToken('isle', { name: 'Isle', symbol: 'ISL' }),
  ];

  expect(findTokenIds(tokens, 'what is toncoin')).toEqual(['ton:native']);
  expect(findTokenIds(tokens, 'is')).toEqual(['isle']);
});

it('matches a long unbroken query only as an exact address', () => {
  const address = 'EQBynBO23ywHy_CgarY9NK9FTz0yDsG82PtcbSTQgGoXwiuA';
  const tokens = [makeToken('ton-jetton', { name: 'Jetton', chain: 'ton', tokenAddress: address })];

  expect(findTokenIds(tokens, address)).toEqual(['ton-jetton']);
  expect(findTokenIds(tokens, address.slice(0, 30))).toEqual([]);
});

it('matches Cyrillic queries through transliteration', () => {
  const tokens = [
    makeToken('ton:native', { name: 'Toncoin', symbol: 'TON', chain: 'ton' }),
    makeToken('bitcoin', { name: 'Bitcoin', symbol: 'BTC', chain: 'bitcoin' }),
  ];

  expect(findTokenIds(tokens, 'тон')).toEqual(['ton:native']);
  expect(findTokenIds(tokens, 'биткоин')).toEqual(['bitcoin']);
});

it('finds nothing for a query without letters or digits', () => {
  expect(findTokenIds([makeToken('ton:native')], ' $ ')).toEqual([]);
});

it('keeps the fields of a token whose price or balance update replaces the token object', () => {
  const token = makeToken('ton:native', { name: 'Toncoin', symbol: 'TON', chain: 'ton' });
  const fields = getTokenSearchFields(lang, token);

  expect(getTokenSearchFields(lang, { ...token, price: 3.2, amount: 5n })).toBe(fields);
  expect(getTokenSearchFields(lang, { ...token, name: 'Gram' })).not.toBe(fields);
});
