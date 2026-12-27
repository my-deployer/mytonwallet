import type { AgentThreadListItemV2 } from '../../src/api/agentV2/protocol/types';
import type { ApiNft, ApiPerpsMarketAsset, ApiSite } from '../../src/api/types';
import type { SearchRankingContext } from '../../src/components/search/helpers/ranking';
import type { SearchRequests } from '../../src/components/search/helpers/sections';
import type { SearchResultDocument } from '../../src/components/search/helpers/sources';
import type { SearchResult, SearchSection } from '../../src/components/search/types';
import type { UserSwapToken } from '../../src/global/types';
import type { LangFn } from '../../src/util/langProvider';

import { buildResultRanker } from '../../src/components/search/helpers/ranking';
import { buildSearchSections } from '../../src/components/search/helpers/sections';
import { buildTokenDocuments } from '../../src/components/search/helpers/sources';
import { getSupportedChains } from '../../src/util/chain';

export const SEARCH_NOW = 1_700_000_000_000;

export const searchLang = ((key: string) => key) as unknown as LangFn;

interface SearchOptions extends Partial<SearchRankingContext> {
  chats?: SearchResult[];
  foundAddonItems?: SearchResult[];
  requests?: SearchRequests;
}

export function searchSections(
  documents: SearchResultDocument[],
  query: string,
  { chats, foundAddonItems, requests, ...context }: SearchOptions = {},
) {
  return buildSearchSections({
    documents,
    query,
    getRank: buildResultRanker({ queriedAt: SEARCH_NOW, ...context }),
    origin: context.origin,
    chats,
    foundAddonItems,
    requests,
  });
}

export function getBestMatchName(sections: SearchSection[]) {
  const bestMatch = getBestMatch(sections);

  return bestMatch && getResultName(bestMatch);
}

export function getBestMatch(sections: SearchSection[]) {
  return getSectionResults(sections, 'bestMatch')[0];
}

export function getSectionNames(sections: SearchSection[], key: SearchSection['key']) {
  return getSectionResults(sections, key).map(getResultName);
}

export function getSectionResults(sections: SearchSection[], key: SearchSection['key']) {
  return sections.find((section) => section.key === key)?.results ?? [];
}

export function getSectionKeys(sections: SearchSection[]) {
  return sections.map(({ key }) => key);
}

function getResultName(result: SearchResult) {
  switch (result.kind) {
    case 'token':
      return result.token.tokenId;
    case 'app':
      return result.name;
    case 'nft':
      return result.nft.name;
    case 'collection':
      return result.collection.name;
    case 'wallet':
      return result.account.title;
    case 'futuresMarket':
      return result.asset.id;
    case 'addonItem':
      return result.item.title;
    case 'site':
      return result.url;
    case 'chat':
      return result.item.thread.title;
    case 'recentSearch':
      return result.query;
    case 'action':
    case 'setting':
      return result.entry.id;
    default:
      return result.kind;
  }
}

/** The tokens of a wallet that has every chain */
export function buildSearchTokens(...tokens: UserSwapToken[]) {
  const accountChains = Object.fromEntries(getSupportedChains().map((chain) => [chain, { address: chain }]));

  return buildTokenDocuments(searchLang, 'mainnet', accountChains, undefined, tokens);
}

export function makeSearchToken(tokenId: string, overrides: Partial<UserSwapToken> = {}): UserSwapToken {
  return {
    tokenId,
    name: tokenId,
    symbol: tokenId.toUpperCase(),
    chain: 'ton',
    amount: 0n,
    price: 1,
    priceUsd: 1,
    decimals: 9,
    totalValue: '0',
    isPopular: false,
    ...overrides,
  };
}

export function makeSearchNft(partial: Partial<ApiNft> = {}): ApiNft {
  return {
    chain: 'ton',
    interface: 'default',
    index: 0,
    address: 'EQ-nft',
    isOnSale: false,
    metadata: {},
    ...partial,
  };
}

export function makeSearchSite(url: string, name: string, partial: Partial<ApiSite> = {}) {
  return { url, name, description: '', icon: '', isExternal: false, ...partial } as ApiSite;
}

export function makeSearchMarket(id: string, symbol: string, partial: Partial<ApiPerpsMarketAsset> = {}) {
  return { id, symbol, chain: 'hyperliquid', context: { markPx: '1' }, ...partial } as ApiPerpsMarketAsset;
}

export function makeSearchChat(id: string, title: string, preview?: string) {
  return { thread: { id, title }, preview } as AgentThreadListItemV2;
}
