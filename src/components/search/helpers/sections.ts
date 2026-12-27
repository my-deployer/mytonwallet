import type { SearchOrigin } from '../../../global/types';
import type { SearchHit } from '../../../util/search/searchEngine';
import type { SearchLookupTarget, SearchResult, SearchSection, SearchSectionKey } from '../types';
import type { SearchLinkResult } from './links';
import type { ResultRank, ResultRanker } from './ranking';
import type { SearchResultDocument } from './sources';

import { compact } from '../../../util/iteratees';
import {
  getAreSameTexts,
  getIsMultiwordQuery,
  MatchKind,
  rankExactDocuments,
  RelevanceGroup,
  searchDocuments,
} from '../../../util/search/searchEngine';
import { getHasSentSecret } from '../../../util/secretPhrase';
import { buildLinkResult, findPageDocuments, getIsTextQuery } from './links';
import { getIsUnpricedType, SECTION_BY_RESULT_KIND } from './ranking';

type ResultHit = SearchHit<SearchResult, ResultRank>;

export interface SearchRequests {
  areChatsPending?: boolean;
  isAddonPending?: boolean;
  /** Present while the query is an address or a domain to look up */
  lookup?: {
    isPending: boolean;
    isTokenPending: boolean;
    failedTargets: SearchLookupTarget[];
  };
}

interface SearchSectionsOptions {
  documents: SearchResultDocument[];
  query: string;
  getRank: ResultRanker;
  origin?: SearchOrigin;
  /** The chats the Agent found for the query, in its order */
  chats?: SearchResult[];
  /** The items the addon found for the query, in its order */
  foundAddonItems?: SearchResult[];
  requests?: SearchRequests;
}

export const ROWS_PER_COLUMN = 3;
export const MAX_SECTION_RESULTS = 9;

const SECTION_ORDER: SearchSectionKey[] = [
  'chats',
  'tokens',
  'collectibles',
  'apps',
  'futures',
  'addon',
  'viewWallet',
  'wallets',
  'actions',
  'settings',
  'recentSearches',
  'sites',
  'askAgent',
  'searchWeb',
];

// In the order of preference
const ADDRESS_RESULT_KINDS: SearchResult['kind'][] = ['wallet', 'token', 'externalWallet'];

export function buildSearchSections({
  documents, query, getRank, origin, chats = [], foundAddonItems = [], requests = {},
}: SearchSectionsOptions): SearchSection[] {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return [];

  const link = buildLinkResult(trimmedQuery);
  const hits = link
    ? rankExactDocuments(findPageDocuments(documents, link), getRank)
    : searchDocuments(documents, trimmedQuery, getRank);
  const { lookup } = requests;
  const isMultiword = getIsMultiwordQuery(trimmedQuery);
  // A query with a secret gets no row that would send it to the Agent or to Google
  const isOutgoing = !getHasSentSecret(trimmedQuery);
  const askAgent: SearchResult = { kind: 'askAgent', query: trimmedQuery };
  const bestMatch = lookup
    ? (lookup.isPending ? undefined : findAddressMatch(hits))
    : findBestMatch(hits, isMultiword, link) ?? (isMultiword && isOutgoing ? askAgent : undefined);

  const resultsByKey = groupResults(hits, bestMatch);

  if (getIsTextQuery(trimmedQuery)) {
    resultsByKey.set('chats', chats.filter((chat) => chat !== bestMatch).slice(0, MAX_SECTION_RESULTS));
    resultsByKey.set('addon', buildAddonResults(trimmedQuery, isOutgoing, foundAddonItems, resultsByKey.get('addon')));
  }

  if (bestMatch !== askAgent && isOutgoing) resultsByKey.set('askAgent', [askAgent]);
  if (link?.kind !== 'openInApp' && isOutgoing) {
    resultsByKey.set('searchWeb', [{ kind: 'searchWeb', query: trimmedQuery }]);
  }

  for (const target of lookup?.failedTargets ?? []) {
    const key = target === 'wallet' ? 'viewWallet' : 'tokens';
    resultsByKey.set(key, [...resultsByKey.get(key) ?? [], { kind: 'retryLookup', target }]);
  }

  const pendingKeys = new Set(compact<SearchSectionKey | undefined | false>([
    requests.areChatsPending && 'chats', requests.isAddonPending && 'addon', lookup?.isTokenPending && 'tokens',
  ]));

  const sections: SearchSection[] = [];
  if (bestMatch) sections.push({ key: 'bestMatch', results: [bestMatch] });
  if (lookup?.isPending) sections.push({ key: 'bestMatch', results: [], loadingIndex: 0 });

  for (const key of getOrderedSectionKeys(resultsByKey, origin)) {
    const results = resultsByKey.get(key) ?? [];
    if (pendingKeys.has(key)) {
      sections.push({ key, results, loadingIndex: getLoadingIndex(results) });
    } else if (results.length) {
      sections.push({ key, results });
    }
  }

  return sections;
}

function findBestMatch(hits: ResultHit[], isMultiword: boolean, link?: SearchLinkResult) {
  if (link) return hits[0]?.document.payload ?? link;

  // The items of the addon come late and would take Enter from another result
  const candidates = hits.filter((hit) => (
    hit.document.payload.kind !== 'addonItem' && (!isMultiword || getIsEveryWordCovered(hit))
  ));

  return preferTokenOverFuturesMarket(candidates)?.document.payload;
}

function findAddressMatch(hits: ResultHit[]) {
  const exactResults = hits
    .filter(({ matchKind }) => matchKind === MatchKind.ExactIdentifier)
    .map(({ document }) => document.payload);

  for (const kind of ADDRESS_RESULT_KINDS) {
    // An exact match can still be another account: a saved domain may have moved, and the letter case may differ
    const result = exactResults.find((exactResult) => (
      exactResult.kind === kind && (exactResult.kind === 'externalWallet' || getIsAtAddress(exactResult))
    ));
    if (result) return result;
  }

  return undefined;
}

function getIsAtAddress(result: SearchResult) {
  return 'isAtAddress' in result && Boolean(result.isAtAddress);
}

function preferTokenOverFuturesMarket(hits: ResultHit[]) {
  const [first] = hits;
  if (first?.document.payload.kind !== 'futuresMarket') return first;

  const { displayName, symbol } = first.document.payload.asset;

  return hits.find(({ document: { fields, payload }, rank: { type }, group }) => {
    if (payload.kind !== 'token' || group < RelevanceGroup.Term || getIsUnpricedType(type)) return false;

    const records = compact([payload.token, payload.swapToken]);
    const titles = fields.filter(({ kind }) => kind === 'title').map(({ value }) => value);
    const names = [...records.map(({ name }) => name), ...titles];

    return records.some(({ symbol: ticker }) => getAreSameTexts(ticker, symbol))
      || Boolean(displayName && names.some((name) => getAreSameTexts(name, displayName)));
  }) ?? first;
}

function groupResults(hits: ResultHit[], bestMatch?: SearchResult) {
  const leadingHits = hits.filter(getIsHeldWordMatch);
  const otherHits = hits.filter((hit) => !getIsHeldWordMatch(hit));
  const resultsByKey = new Map<SearchSectionKey, SearchResult[]>();

  for (const { document: { payload } } of [...leadingHits, ...otherHits]) {
    if (payload === bestMatch) continue;

    const key = SECTION_BY_RESULT_KIND[payload.kind];
    const results = resultsByKey.get(key);
    if (!results) {
      resultsByKey.set(key, [payload]);
    } else if (results.length < MAX_SECTION_RESULTS) {
      results.push(payload);
    }
  }

  return resultsByKey;
}

function getIsHeldWordMatch(hit: ResultHit) {
  const { payload } = hit.document;

  return payload.kind === 'token'
    && payload.token.amount > 0n
    && payload.token.priceUsd > 0
    && getIsEveryWordCovered(hit);
}

function getIsEveryWordCovered({ isEveryWordMatched, group }: ResultHit) {
  return isEveryWordMatched && group >= RelevanceGroup.Term;
}

function buildAddonResults(
  query: string, isOutgoing: boolean, foundItems: SearchResult[], shownItems: SearchResult[] = [],
): SearchResult[] {
  const otherItems = foundItems.filter((item) => !shownItems.includes(item));
  const items = [
    ...shownItems,
    ...otherItems.filter(getIsFeaturedItem),
    ...otherItems.filter((item) => !getIsFeaturedItem(item)),
  ].slice(0, MAX_SECTION_RESULTS);

  return items.length && isOutgoing ? [...items, { kind: 'addonSearch', query }] : items;
}

function getIsFeaturedItem(result: SearchResult) {
  return result.kind === 'addonItem' && Boolean(result.isFeatured);
}

function getOrderedSectionKeys(resultsByKey: Map<SearchSectionKey, SearchResult[]>, origin?: SearchOrigin) {
  if (!origin || !resultsByKey.get(origin)?.length) return SECTION_ORDER;

  return [origin, ...SECTION_ORDER.filter((key) => key !== origin)];
}

function getLoadingIndex(results: SearchResult[]) {
  return results.at(-1)?.kind === 'addonSearch' ? results.length - 1 : results.length;
}
