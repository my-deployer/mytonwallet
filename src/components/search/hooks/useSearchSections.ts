import { useEffect, useMemo, useRef } from '../../../lib/teact/teact';
import { getGlobal } from '../../../global';

import type { UiAddonSearchItem } from '../../../addons';
import type { StoredDappConnection } from '../../../api/dappProtocols/storage';
import type {
  ApiNetwork,
  ApiNft,
  ApiPerpsAccountPosition,
  ApiPerpsMarketAsset,
  ApiSite,
  ApiWalletWithVersionInfo,
} from '../../../api/types';
import type {
  Account,
  AccountState,
  SearchEmptySection,
  SearchEmptySectionMode,
  SearchOrigin,
  SearchRankingSnapshot,
  UserSwapToken,
  UserToken,
} from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';
import type { SearchActionAvailability } from '../helpers/sources';

import { selectCurrentAccountState } from '../../../global/selectors';
import memoize from '../../../util/memoize';
import { prepareDocumentsWhenIdle } from '../../../util/search/searchEngine';
import useAgentSuggestions from '../../agentV2/useAgentSuggestions';
import { buildAddressMatch, buildExternalWallets, parseAddressQuery } from '../helpers/addressLookup';
import { buildSearchEmptySections } from '../helpers/emptySections';
import { getIsTextQuery } from '../helpers/links';
import { buildResultRanker } from '../helpers/ranking';
import { buildSearchSections } from '../helpers/sections';
import {
  buildActionDocuments,
  buildAddonItemDocuments,
  buildAppDocuments,
  buildChatDocuments,
  buildCollectibleDocuments,
  buildExternalWalletDocuments,
  buildFoundAddonItemResults,
  buildFuturesMarketDocuments,
  buildRecentSearchDocuments,
  buildSettingDocuments,
  buildSiteDocuments,
  buildTokenDocuments,
  buildWalletDocuments,
  getHasHiddenNfts,
  markTokenDocumentsAtAddress,
} from '../helpers/sources';
import useAddonSearchFound from './useAddonSearchFound';
import useAddressLookup from './useAddressLookup';
import useSearchChats from './useSearchChats';

import useDebouncedValue from '../../../hooks/useDebouncedValue';
import useSyncEffect from '../../../hooks/useSyncEffect';

export interface SearchData extends SearchActionAvailability {
  account?: Account;
  catalogTokens?: UserToken[];
  swapTokens?: UserSwapToken[];
  trackedTokenIds?: string[];
  nftsByAddress?: Record<string, ApiNft>;
  blacklistedNftAddresses?: string[];
  whitelistedNftAddresses?: string[];
  areUnverifiedNftsHidden?: boolean;
  catalogSites?: ApiSite[];
  dapps?: StoredDappConnection[];
  /** Present only while the current account can read Futures */
  perpsAssets?: ApiPerpsMarketAsset[];
  perpsPositions?: ApiPerpsAccountPosition[];
  isAddonEnabled: boolean;
  /** The items the addon shows at once, which match as soon as a query is typed */
  addonFeaturedItems?: UiAddonSearchItem[];
  accounts: Array<[string, Account]>;
  hasPassword: boolean;
  isMultichain: boolean;
  walletVersions?: ApiWalletWithVersionInfo[];
  browserHistory?: string[];
  browserHistoryDatesByUrl?: Record<string, number>;
  searchHistory?: AccountState['searchHistory'];
  network: ApiNetwork;
  recentTokenIds?: string[];
  recentPerpsAssetIds?: string[];
  hasSupport?: boolean;
  searchEmptySectionModes?: Partial<Record<SearchEmptySection, SearchEmptySectionMode>>;
}

interface QueryContext {
  query: string;
  origin?: SearchOrigin;
  rankingSnapshot: SearchRankingSnapshot;
}

const LOCAL_SEARCH_DEBOUNCE_MS = 40;

// The panel mounts anew with each opening of the search, while the token catalog rarely changes in between
const buildCachedTokenDocuments = memoize(buildTokenDocuments);

/**
 * `searchedQuery` is the query that the sections belong to. The previous sections stay on the screen until the typing
 * pauses. The documents of each source are built once per change of its data, as the engine caches their fields.
 */
export default function useSearchSections(lang: LangFn, query: string, {
  account,
  catalogTokens,
  swapTokens,
  trackedTokenIds,
  nftsByAddress,
  blacklistedNftAddresses,
  whitelistedNftAddresses,
  areUnverifiedNftsHidden,
  catalogSites,
  dapps,
  perpsAssets,
  perpsPositions,
  isAddonEnabled,
  addonFeaturedItems,
  accounts,
  isViewMode,
  isSwapDisabled,
  isStakingDisabled,
  canBuyWithCard,
  hasPassword,
  isMultichain,
  walletVersions,
  browserHistory,
  browserHistoryDatesByUrl,
  searchHistory,
  network,
  recentTokenIds,
  recentPerpsAssetIds,
  hasSupport,
  searchEmptySectionModes,
}: SearchData) {
  const searchedQuery = useDebouncedValue(query, LOCAL_SEARCH_DEBOUNCE_MS);
  const isQueryEmpty = !searchedQuery.trim();

  // Frozen for a query, so the rows keep their order when a result is opened and the search closes. Only the first query
  // of a resumed search takes the stored snapshot.
  const queryContextRef = useRef<QueryContext>();
  useSyncEffect(() => {
    const global = getGlobal();
    const resumedSnapshot = queryContextRef.current ? undefined : global.search?.rankingSnapshot;

    queryContextRef.current = {
      query: searchedQuery,
      origin: global.search?.origin,
      rankingSnapshot: resumedSnapshot ?? {
        queriedAt: Date.now(), selections: selectCurrentAccountState(global)?.searchSelections,
      },
    };
  }, [searchedQuery]);
  const queryContext = queryContextRef.current!;

  const accountChains = account?.byChain;
  const isRequestable = useMemo(() => getIsTextQuery(searchedQuery.trim()), [searchedQuery]);
  const { recentChats, foundChats, areFoundChatsPending } = useSearchChats(searchedQuery, isRequestable);
  const {
    foundItems: foundAddonItems, isPending: isAddonPending,
  } = useAddonSearchFound(searchedQuery, isAddonEnabled && isRequestable);

  // Each showing of the empty query picks the suggestions anew. It counts as a showing even while Chats shows its
  // Recent list, because the switch to the suggestions appears only once they have loaded.
  const suggestions = useAgentSuggestions(lang, isQueryEmpty, true);

  const tokenDocuments = useMemo(
    () => (accountChains
      ? buildCachedTokenDocuments(lang, network, accountChains, catalogTokens, swapTokens)
      : []),
    [lang, network, accountChains, catalogTokens, swapTokens],
  );

  const collectibleDocuments = useMemo(
    () => (nftsByAddress ? buildCollectibleDocuments(
      nftsByAddress, blacklistedNftAddresses, whitelistedNftAddresses, areUnverifiedNftsHidden,
    ) : []),
    [nftsByAddress, blacklistedNftAddresses, whitelistedNftAddresses, areUnverifiedNftsHidden],
  );

  const hasHiddenNfts = useMemo(
    () => (nftsByAddress ? getHasHiddenNfts(nftsByAddress, blacklistedNftAddresses, areUnverifiedNftsHidden) : false),
    [nftsByAddress, blacklistedNftAddresses, areUnverifiedNftsHidden],
  );

  const appDocuments = useMemo(() => buildAppDocuments(catalogSites, dapps), [catalogSites, dapps]);

  const futuresMarketDocuments = useMemo(
    () => (perpsAssets ? buildFuturesMarketDocuments(perpsAssets, perpsPositions) : []),
    [perpsAssets, perpsPositions],
  );

  // A backend configuration that turns the addon off takes its items out at once
  const addonItemDocuments = useMemo(() => (
    isAddonEnabled && addonFeaturedItems ? buildAddonItemDocuments(addonFeaturedItems) : []
  ), [isAddonEnabled, addonFeaturedItems]);

  const foundAddonItemResults = useMemo(
    () => (foundAddonItems ? buildFoundAddonItemResults(foundAddonItems, addonItemDocuments) : undefined),
    [foundAddonItems, addonItemDocuments],
  );

  const actionDocuments = useMemo(
    () => buildActionDocuments(lang, { isViewMode, isSwapDisabled, isStakingDisabled, canBuyWithCard }),
    [lang, isViewMode, isSwapDisabled, isStakingDisabled, canBuyWithCard],
  );

  const hasConnectedApps = Boolean(dapps?.length);
  const settingDocuments = useMemo(
    () => buildSettingDocuments(lang, {
      account, isViewMode, isMultichain, hasPassword, hasConnectedApps, hasHiddenNfts, walletVersions,
    }),
    [lang, account, isViewMode, isMultichain, hasPassword, hasConnectedApps, hasHiddenNfts, walletVersions],
  );

  const siteDocuments = useMemo(
    () => (browserHistory ? buildSiteDocuments(browserHistory, browserHistoryDatesByUrl, catalogSites) : []),
    [browserHistory, browserHistoryDatesByUrl, catalogSites],
  );

  const recentSearchDocuments = useMemo(
    () => (searchHistory ? buildRecentSearchDocuments(searchHistory) : []),
    [searchHistory],
  );

  const chatDocuments = useMemo(() => (foundChats ? buildChatDocuments(lang, foundChats) : []), [lang, foundChats]);
  const chatResults = useMemo(() => chatDocuments.map(({ payload }) => payload), [chatDocuments]);

  const addressQuery = useMemo(() => parseAddressQuery(searchedQuery, network), [searchedQuery, network]);
  const { requests: lookup, infoByChain, retry: retryLookup } = useAddressLookup(network, addressQuery, accountChains);

  const addressMatch = useMemo(
    () => (addressQuery ? buildAddressMatch(addressQuery, infoByChain, accountChains) : undefined),
    [addressQuery, infoByChain, accountChains],
  );

  const walletDocuments = useMemo(() => [
    ...buildWalletDocuments(accounts, addressMatch),
    ...(addressQuery && addressMatch
      ? buildExternalWalletDocuments(buildExternalWallets(addressQuery, infoByChain, accounts), addressMatch)
      : []),
  ], [accounts, addressMatch, addressQuery, infoByChain]);

  const foundTokenDocuments = useMemo(
    () => (addressMatch ? markTokenDocumentsAtAddress(tokenDocuments, addressMatch) : tokenDocuments),
    [tokenDocuments, addressMatch],
  );

  const documents = useMemo(() => [
    ...foundTokenDocuments,
    ...collectibleDocuments,
    ...appDocuments,
    ...futuresMarketDocuments,
    ...addonItemDocuments,
    ...walletDocuments,
    ...actionDocuments,
    ...settingDocuments,
    ...siteDocuments,
    ...recentSearchDocuments,
    ...chatDocuments,
  ], [
    foundTokenDocuments, collectibleDocuments, appDocuments, futuresMarketDocuments, addonItemDocuments,
    walletDocuments, actionDocuments, settingDocuments, siteDocuments, recentSearchDocuments, chatDocuments,
  ]);

  // The first search of a session prepares the fields of the whole token catalog. The panel prepares them while it
  // waits for the typing, so the first keystroke finds them ready.
  useEffect(() => prepareDocumentsWhenIdle(documents), [documents]);

  const sections = useMemo(() => buildSearchSections({
    documents,
    query: queryContext.query,
    getRank: buildResultRanker({
      ...queryContext.rankingSnapshot, origin: queryContext.origin, trackedTokenIds,
    }),
    origin: queryContext.origin,
    chats: chatResults,
    foundAddonItems: foundAddonItemResults,
    requests: { areChatsPending: areFoundChatsPending, isAddonPending, lookup },
  }), [
    documents, queryContext, trackedTokenIds, chatResults, foundAddonItemResults, areFoundChatsPending, isAddonPending,
    lookup,
  ]);

  const recentChatResults = useMemo(
    () => (recentChats ? buildChatDocuments(lang, recentChats).map(({ payload }) => payload) : []),
    [lang, recentChats],
  );

  const emptySections = useMemo(() => (isQueryEmpty ? buildSearchEmptySections({
    tokenDocuments,
    appDocuments,
    futuresMarketDocuments,
    addonItemDocuments,
    catalogSites,
    network,
    recentTokenIds,
    recentPerpsAssetIds,
    browserHistory,
    chats: recentChatResults,
    suggestions,
    hasSupport,
    chosenModes: searchEmptySectionModes,
  }) : undefined), [
    isQueryEmpty, tokenDocuments, appDocuments, futuresMarketDocuments, addonItemDocuments, catalogSites, network,
    recentTokenIds, recentPerpsAssetIds, browserHistory, recentChatResults, suggestions, hasSupport,
    searchEmptySectionModes,
  ]);

  return {
    sections: emptySections ?? sections,
    searchedQuery,
    rankingSnapshot: queryContext.rankingSnapshot,
    lookup,
    areFoundChatsPending,
    retryLookup,
  };
}
