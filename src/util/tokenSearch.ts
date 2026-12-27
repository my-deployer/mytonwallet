import type { UserSwapToken, UserToken } from '../global/types';
import type { LangFn } from './langProvider';
import type { SearchField, SearchFieldKind, SearchFieldValue, SearchMatch } from './search/searchEngine';

import { buildSearchFields, searchDocuments } from './search/searchEngine';
import getChainNetworkName from './swap/getChainNetworkName';
import { getDisplayOrderedChains, getStablecoinTokenIds } from './chain';
import { getChainByTokenId, getIsNativeToken, getTokenName } from './tokens';
import withCache from './withCache';

export type TokenType = UserToken | UserSwapToken;

export enum TokenTrust {
  Unknown,
  Established,
  Curated,
}

enum TokenOwnership {
  None,
  Added,
  Held,
}

const OWN_NAME_FIELD_KINDS = new Set<SearchFieldKind>(['title', 'alias', 'symbol']);

// Fields are built once per token object, since token objects survive between keystrokes. Price and balance updates
// replace the token objects, so the fields of a token ID are also kept while its values stay the same: the search engine
// prepares each fields array once. A language switch replaces the `lang` function, which resets the caches.
let fieldsByToken = new WeakMap<TokenType, SearchField[]>();
let fieldsByTokenId = new Map<string, { key: string; fields: SearchField[] }>();
let fieldsCacheLang: LangFn | undefined;

const getChainPreferences = withCache(() => {
  const chains = getDisplayOrderedChains();

  return new Map(chains.map((chain, index) => [chain, chains.length - index]));
});

/** Follows the universal search, except that the order of the chains gives way to the account's own tokens */
export function findTokensByQuery<T extends TokenType>(
  lang: LangFn,
  tokens: T[],
  query: string,
  trackedTokenIds?: string[],
): T[] {
  const documents = tokens.map((token) => ({
    id: token.tokenId, fields: getTokenSearchFields(lang, token), payload: token,
  }));

  return searchDocuments(documents, query, ({ payload: token }, match) => {
    const chainPreferences = getTokenPreferences(token, match);

    return {
      preferences: chainPreferences.map(Math.sign),
      priorities: [
        getTokenOwnership(token, trackedTokenIds),
        getTokenBalanceValue(token),
        ...chainPreferences,
        getTokenTrust(token),
      ],
    };
  }).map(({ document }) => document.payload);
}

/**
 * Puts trusted stablecoins and native coins above look-alikes, by the display order of the chains. A stablecoin found
 * by its network gets no preference, so `solana` finds SOL first.
 */
export function getTokenPreferences({ tokenId }: TokenType, { fieldKind }: SearchMatch) {
  const chainPreference = getChainPreferences().get(getChainByTokenId(tokenId)) ?? 0;

  return [
    getStablecoinTokenIds().has(tokenId) && OWN_NAME_FIELD_KINDS.has(fieldKind) ? chainPreference : 0,
    getIsNativeToken(tokenId) ? chainPreference : 0,
  ];
}

export function getTokenBalanceValue(token: TokenType) {
  return Math.max(0, Number(token.totalValue)) || 0;
}

export function getTokenTrust(token: TokenType) {
  if (getIsPopularToken(token)) return TokenTrust.Curated;

  return token.priceUsd > 0 ? TokenTrust.Established : TokenTrust.Unknown;
}

export function getTokenSearchFields(lang: LangFn, token: TokenType) {
  if (lang !== fieldsCacheLang) {
    fieldsByToken = new WeakMap();
    fieldsByTokenId = new Map();
    fieldsCacheLang = lang;
  }

  let fields = fieldsByToken.get(token);
  if (fields) return fields;

  fields = buildFields(lang, token);
  const key = fields.map(({ kind, value }) => `${kind}:${value}`).join('\n');
  const cached = fieldsByTokenId.get(token.tokenId);
  if (cached?.key === key) {
    fields = cached.fields;
  } else {
    fieldsByTokenId.set(token.tokenId, { key, fields });
  }

  fieldsByToken.set(token, fields);

  return fields;
}

function getTokenOwnership(token: TokenType, trackedTokenIds: string[] = []) {
  if (token.amount > 0n) return TokenOwnership.Held;

  return trackedTokenIds.includes(token.tokenId) ? TokenOwnership.Added : TokenOwnership.None;
}

function buildFields(lang: LangFn, token: TokenType) {
  const tokenName = getTokenName(lang, token);
  const chainFieldKind = getIsNativeToken(token.tokenId) ? 'alias' : 'keyword';
  const values: SearchFieldValue[] = [
    [token.localizedName || tokenName, 'title'],
    [tokenName, 'alias'],
    [token.name, 'alias'],
    [token.symbol, 'symbol'],
    [token.tokenId, 'identifier'],
    [token.tokenAddress, 'address'],
    [token.label, 'label'],
    [getChainNetworkName(token.chain), chainFieldKind],
    [token.chain, chainFieldKind],
    ...(token.keywords ?? []).map((keyword): SearchFieldValue => [keyword, 'keyword']),
  ];

  return buildSearchFields(values);
}

export function getIsPopularToken(token: TokenType) {
  return 'isPopular' in token && Boolean(token.isPopular);
}
