import type { ApiNetwork, ApiSite } from '../../../api/types';
import type { SearchEmptySection, SearchEmptySectionMode } from '../../../global/types';
import type { AgentV2StarterHintsView } from '../../agentV2/useAgentSuggestions';
import type { SearchResult, SearchSection } from '../types';
import type { SearchResultDocument } from './sources';

import { MYCOIN_MAINNET } from '../../../config';
import { getChainConfig, getChainStablecoinTokenIds, getDisplayOrderedChains } from '../../../util/chain';
import compareCodePoints from '../../../util/compareCodePoints';
import withCache from '../../../util/withCache';
import { getAppId } from './resultIdentity';
import { MAX_SECTION_RESULTS } from './sections';

export interface SearchEmptyData {
  /** The tokens of the account's networks, so the lists below leave out the networks the account lacks */
  tokenDocuments: SearchResultDocument[];
  appDocuments: SearchResultDocument[];
  futuresMarketDocuments: SearchResultDocument[];
  /** What the addon shows at once, in its order */
  addonItemDocuments: SearchResultDocument[];
  catalogSites?: ApiSite[];
  network: ApiNetwork;
  recentTokenIds?: string[];
  recentPerpsAssetIds?: string[];
  browserHistory?: string[];
  /** The Agent's chats, pinned first, then by their last activity */
  chats: SearchResult[];
  suggestions?: AgentV2StarterHintsView;
  hasSupport?: boolean;
  chosenModes?: Partial<Record<SearchEmptySection, SearchEmptySectionMode>>;
}

const START_CHAT_RESULT: SearchResult = { kind: 'askAgent' };
const MAX_CHAT_SUGGESTIONS = 6;

const getTrendingTokenIds = withCache((network: ApiNetwork) => {
  const chains = getDisplayOrderedChains();

  return [
    network === 'mainnet' ? MYCOIN_MAINNET.tokenId : undefined,
    ...chains.map((chain) => getChainConfig(chain).nativeToken.tokenId),
    ...chains.flatMap((chain) => getChainStablecoinTokenIds(chain, network)),
  ];
});

export function buildSearchEmptySections(data: SearchEmptyData): SearchSection[] {
  return [
    buildChatsSection(data),
    buildTokensSection(data),
    buildAppsSection(data),
    buildFuturesSection(data),
    buildAddonSection(data),
  ].filter(Boolean);
}

// Suggestions need a switch of their own, while Recent always has a row: the chats, or the one that starts a chat
function buildChatsSection({ chats, suggestions, hasSupport, chosenModes }: SearchEmptyData): SearchSection {
  const hasChats = chats.length > 0;
  const recent = hasChats ? chats.slice(0, MAX_SECTION_RESULTS) : [START_CHAT_RESULT];

  if (!suggestions || (!suggestions.hints.length && !hasSupport)) {
    return {
      key: 'chats',
      results: recent,
      emptyMode: { section: 'chats', mode: 'recent', modes: hasChats ? ['recent'] : [] },
    };
  }

  const mode = chosenModes?.chats ?? (hasChats ? 'recent' : 'suggested');
  const hintLimit = hasSupport ? MAX_CHAT_SUGGESTIONS - 1 : MAX_CHAT_SUGGESTIONS;

  return {
    key: 'chats',
    results: mode === 'recent' ? recent : [],
    suggestions: mode === 'suggested' ? {
      starterHints: suggestions.starterHints,
      hints: suggestions.hints.slice(0, hintLimit),
      hasSupport,
    } : undefined,
    emptyMode: { section: 'chats', mode, modes: ['recent', 'suggested'] },
  };
}

function buildTokensSection({
  tokenDocuments, network, recentTokenIds = [], chosenModes,
}: SearchEmptyData) {
  const tokensByTokenId = buildResultsById(tokenDocuments);

  return buildRecentOrTrendingSection(
    'tokens',
    pickResults(recentTokenIds, tokensByTokenId),
    pickResults(getTrendingTokenIds(network), tokensByTokenId),
    chosenModes?.tokens,
  );
}

function buildAppsSection({
  appDocuments, catalogSites = [], browserHistory = [], chosenModes,
}: SearchEmptyData) {
  const appsById = buildResultsById(appDocuments);
  const featuredSites = catalogSites.filter(({ isFeatured }) => isFeatured);

  return buildRecentOrTrendingSection(
    'apps',
    pickResults(browserHistory.map(getAppId), appsById),
    pickResults(featuredSites.map(({ url }) => getAppId(url)), appsById),
    chosenModes?.apps,
  );
}

function buildFuturesSection({ futuresMarketDocuments, recentPerpsAssetIds = [], chosenModes }: SearchEmptyData) {
  const marketsById = buildResultsById(futuresMarketDocuments);

  return buildRecentOrTrendingSection(
    'futures',
    pickResults(recentPerpsAssetIds, marketsById),
    pickResults(getTrendingMarketIds(futuresMarketDocuments), marketsById),
    chosenModes?.futures,
  );
}

function buildAddonSection({ addonItemDocuments }: SearchEmptyData) {
  const itemsById = buildResultsById(addonItemDocuments);

  return buildRecentOrTrendingSection('addon', [], pickResults([...itemsById.keys()], itemsById));
}

function getTrendingMarketIds(documents: SearchResultDocument[]) {
  return documents
    .map(({ id, payload }) => ({
      id, volume: payload.kind === 'futuresMarket' ? Number(payload.asset.context.dayNtlVlm ?? 0) : 0,
    }))
    .filter(({ volume }) => volume > 0)
    .sort((a, b) => b.volume - a.volume || compareCodePoints(a.id, b.id))
    .map(({ id }) => id);
}

function buildResultsById(documents: SearchResultDocument[]) {
  return new Map(documents.map(({ id, payload }) => [id, payload]));
}

function buildRecentOrTrendingSection(
  section: Exclude<SearchEmptySection, 'chats'>,
  recent: SearchResult[],
  trending: SearchResult[],
  chosenMode?: SearchEmptySectionMode,
): SearchSection | undefined {
  const modes: SearchEmptySectionMode[] = [];
  if (recent.length) modes.push('recent');
  if (trending.length) modes.push('suggested');
  if (!modes.length) return undefined;

  const mode = chosenMode && modes.includes(chosenMode) ? chosenMode : modes[0];

  return {
    key: section,
    results: mode === 'recent' ? recent : trending,
    emptyMode: { section, mode, modes },
  };
}

/** The results found by the keys, in their order, each once, up to a section's limit */
function pickResults(keys: (string | undefined)[], resultsByKey: Map<string, SearchResult>) {
  const results: SearchResult[] = [];
  for (const key of keys) {
    const result = key && resultsByKey.get(key);
    if (result && !results.includes(result)) results.push(result);
    if (results.length === MAX_SECTION_RESULTS) break;
  }

  return results;
}
