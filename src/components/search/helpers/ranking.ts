import type { SearchOrigin, SearchRankingSnapshot } from '../../../global/types';
import type { DocumentRank, SearchMatch } from '../../../util/search/searchEngine';
import type { TokenType } from '../../../util/tokenSearch';
import type { SearchResult, SearchSectionKey } from '../types';
import type { SearchResultDocument } from './sources';

import { SEARCH_SELECTION_LIFETIME_MS } from '../../../global/reducers/search';
import isViewAccount from '../../../util/isViewAccount';
import { buildResultKey } from '../../../util/search/resultKey';
import {
  getTokenBalanceValue, getTokenPreferences, getTokenTrust, TokenTrust,
} from '../../../util/tokenSearch';

export interface SearchRankingContext extends SearchRankingSnapshot {
  trackedTokenIds?: string[];
  origin?: SearchOrigin;
}

interface SelectionStats {
  count: number;
  lastSelectedAt: number;
}

export const SECTION_BY_RESULT_KIND: Record<SearchResult['kind'], SearchSectionKey> = {
  token: 'tokens',
  nft: 'collectibles',
  collection: 'collectibles',
  app: 'apps',
  futuresMarket: 'futures',
  addonItem: 'addon',
  addonSearch: 'addon',
  wallet: 'wallets',
  externalWallet: 'wallets',
  action: 'actions',
  setting: 'settings',
  chat: 'chats',
  askAgent: 'askAgent',
  recentSearch: 'recentSearches',
  site: 'sites',
  searchWeb: 'searchWeb',
  // The links come only as the best match
  openWebsite: 'sites',
  openInApp: 'sites',
  retryLookup: 'viewWallet',
};

// The order of equally matching results
const RESULT_TYPES = [
  'externalWallet', 'connectedApp', 'heldToken', 'trackedToken',
  'nft', 'collection', 'ownWallet', 'viewWallet', 'chat',
  'action', 'setting', 'recentToken', 'popularToken', 'catalogApp',
  'site', 'recentSearch', 'otherToken',
  'heldFuturesMarket', 'futuresMarket',
  'unpricedHeldToken', 'unpricedToken',
] as const;

type ResultType = typeof RESULT_TYPES[number];

export interface ResultRank extends DocumentRank {
  type?: ResultType;
}

export type ResultRanker = (document: SearchResultDocument, match: SearchMatch) => ResultRank;

const NO_PREFERENCES = [0, 0];
const NO_SELECTIONS: SelectionStats = { count: 0, lastSelectedAt: 0 };

export function buildResultRanker({
  trackedTokenIds, selections, origin, queriedAt,
}: SearchRankingContext): ResultRanker {
  const statsByKey = buildSelectionStats(queriedAt, selections);

  return ({ id, payload }, match) => {
    const { count, lastSelectedAt } = statsByKey.get(buildResultKey(payload.kind, id)) ?? NO_SELECTIONS;
    const token = payload.kind === 'token' ? payload.token : undefined;
    const type = getResultType(payload, count > 0, trackedTokenIds);

    return {
      type,
      preferences: token ? getTokenPreferences(token, match) : NO_PREFERENCES,
      priorities: [
        Number(SECTION_BY_RESULT_KIND[payload.kind] === origin && !getIsUnpricedType(type)),
        type ? RESULT_TYPES.length - RESULT_TYPES.indexOf(type) : 0,
        count,
        lastSelectedAt,
        token ? getTokenBalanceValue(token) : 0,
        token ? getTokenTrust(token) : TokenTrust.Unknown,
      ],
    };
  };
}

export function getIsUnpricedType(type?: ResultType) {
  return type === 'unpricedHeldToken' || type === 'unpricedToken';
}

function buildSelectionStats(queriedAt: number, selections: SearchRankingContext['selections'] = {}) {
  const statsByKey = new Map<string, SelectionStats>();

  for (const [key, dates] of Object.entries(selections)) {
    const recentDates = dates.filter((date) => queriedAt - date < SEARCH_SELECTION_LIFETIME_MS);
    if (!recentDates.length) continue;

    statsByKey.set(key, { count: recentDates.length, lastSelectedAt: Math.max(...recentDates) });
  }

  return statsByKey;
}

function getResultType(
  result: SearchResult, isSelected: boolean, trackedTokenIds?: string[],
): ResultType | undefined {
  switch (result.kind) {
    case 'token':
      return getTokenResultType(result.token, isSelected, trackedTokenIds);
    case 'app':
      return result.isConnected ? 'connectedApp' : 'catalogApp';
    case 'wallet':
      return isViewAccount(result.account.type) ? 'viewWallet' : 'ownWallet';
    case 'futuresMarket':
      return result.position ? 'heldFuturesMarket' : 'futuresMarket';
    case 'externalWallet':
    case 'nft':
    case 'collection':
    case 'chat':
    case 'action':
    case 'setting':
    case 'site':
    case 'recentSearch':
      return result.kind;
    default:
      return undefined;
  }
}

// Anyone can send a worthless copy to the wallet, so a held token also needs a price
function getTokenResultType(token: TokenType, isSelected: boolean, trackedTokenIds: string[] = []): ResultType {
  const isHeld = token.amount > 0n;
  const isTracked = trackedTokenIds.includes(token.tokenId);
  const trust = getTokenTrust(token);
  if (isHeld && (isTracked || trust !== TokenTrust.Unknown)) return 'heldToken';
  if (isTracked) return 'trackedToken';
  if (isSelected) return 'recentToken';
  if (trust === TokenTrust.Curated) return 'popularToken';
  if (trust === TokenTrust.Established) return 'otherToken';

  return isHeld ? 'unpricedHeldToken' : 'unpricedToken';
}
