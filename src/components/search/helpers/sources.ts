import type { UiAddonSearchItem } from '../../../addons';
import type { AgentThreadListItemV2 } from '../../../api/agentV2/protocol/types';
import type { StoredDappConnection } from '../../../api/dappProtocols/storage';
import type {
  ApiNetwork,
  ApiNft,
  ApiPerpsAccountPosition,
  ApiPerpsMarketAsset,
  ApiSite,
  ApiWalletWithVersionInfo,
} from '../../../api/types';
import type { Account, AccountState, UserSwapToken, UserToken } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';
import type { SearchDocument, SearchField, SearchFieldValue } from '../../../util/search/searchEngine';
import type { TokenType } from '../../../util/tokenSearch';
import type { SettingsAvailability } from '../../settings/helpers/settingsAvailability';
import type { SearchAppEntry, SearchResult } from '../types';
import type { AddressMatch } from './addressLookup';

import { MYCOIN_MAINNET, MYCOIN_TESTNET } from '../../../config';
import { buildNftCollectionIndex, getIsNftHideable, getIsNftVisible } from '../../../global/helpers/nfts';
import { getAccountTitle } from '../../../util/account';
import { getChainStablecoinTokenIds, getSupportedChains } from '../../../util/chain';
import compareCodePoints from '../../../util/compareCodePoints';
import { buildCollectionByKey, compact, unique } from '../../../util/iteratees';
import { buildSearchFields } from '../../../util/search/searchEngine';
import { findSiteByUrl } from '../../../util/sites';
import { getIsPopularToken, getTokenSearchFields } from '../../../util/tokenSearch';
import { getHostnameFromUrl } from '../../../util/url';
import withCache from '../../../util/withCache';
import { getAgentThreadTitle } from '../../agentV2/agentThreadListSections';
import { isListedAsset } from '../../futures/helpers/buildPerpsSections';
import { getIsSettingAvailable, getIsWalletVersionListed } from '../../settings/helpers/settingsAvailability';
import { getAccountWalletIds } from './addressLookup';
import { SEARCH_ACTION_ENTRIES, SEARCH_SETTING_ENTRIES } from './appEntries';
import { getAppId, getPageId, getResultId } from './resultIdentity';

export type SearchResultDocument = SearchDocument<SearchResult>;

type AppRecord = Pick<
  Extract<SearchResult, { kind: 'app' }>, 'url' | 'name' | 'description' | 'iconUrl' | 'isExternal'
>;

export interface SearchActionAvailability {
  isViewMode: boolean;
  isSwapDisabled?: boolean;
  isStakingDisabled: boolean;
  canBuyWithCard: boolean;
}

export interface SearchSettingAvailability {
  account?: Account;
  isViewMode: boolean;
  isMultichain: boolean;
  hasPassword: boolean;
  hasConnectedApps: boolean;
  hasHiddenNfts: boolean;
  walletVersions?: ApiWalletWithVersionInfo[];
}

const WALLET_ADDRESS_MIN_SUBSTRING_LENGTH = 4;

const getBuiltInTokenIds = withCache((network: ApiNetwork) => new Set(compact([
  (network === 'mainnet' ? MYCOIN_MAINNET : MYCOIN_TESTNET).tokenId,
  ...getSupportedChains().flatMap((chain) => getChainStablecoinTokenIds(chain, network)),
])));

/** Merges the two records of a token that both the catalog and the swap list have */
export function buildTokenDocuments(
  lang: LangFn,
  network: ApiNetwork,
  accountChains: Account['byChain'],
  catalogTokens: UserToken[] = [],
  swapTokens: UserSwapToken[] = [],
): SearchResultDocument[] {
  const documentsByTokenId = new Map<string, SearchResultDocument>();

  for (const token of [...catalogTokens, ...swapTokens]) {
    if (!(token.chain in accountChains) || getIsOtherNetworkToken(token.tokenId, network)) continue;

    const document = documentsByTokenId.get(token.tokenId);
    if (!document) {
      documentsByTokenId.set(token.tokenId, buildDocument({ kind: 'token', token }, getTokenSearchFields(lang, token)));
      continue;
    }

    const extraFields = buildExtraTokenFields(document.fields, token);
    if (extraFields.length) document.fields = [...document.fields, ...extraFields];

    const { payload } = document;
    if (payload.kind === 'token') {
      document.payload = { ...payload, token: mergeSwapToken(payload.token, token), swapToken: token };
    }
  }

  return [...documentsByTokenId.values()];
}

export function markTokenDocumentsAtAddress(
  documents: SearchResultDocument[], { field, tokenIds }: AddressMatch,
): SearchResultDocument[] {
  return documents.map((document) => (
    document.payload.kind === 'token' && tokenIds.has(document.id)
      ? { ...document, fields: [...document.fields, field], payload: { ...document.payload, isAtAddress: true } }
      : document
  ));
}

/** The visible NFTs of the account and the collections they belong to */
export function buildCollectibleDocuments(
  nftsByAddress: Record<string, ApiNft>,
  blacklistedAddresses?: string[],
  whitelistedAddresses?: string[],
  areUnverifiedNftsHidden?: boolean,
): SearchResultDocument[] {
  const blacklistedSet = new Set(blacklistedAddresses);
  const whitelistedSet = new Set(whitelistedAddresses);
  const documents: SearchResultDocument[] = [];

  for (const nft of Object.values(nftsByAddress)) {
    if (!getIsNftVisible(nft, blacklistedSet, whitelistedSet, areUnverifiedNftsHidden)) continue;

    documents.push(buildDocument({ kind: 'nft', nft }, buildSearchFields([
      [nft.name, 'title'],
      [nft.collectionName, 'alias'],
      [nft.address, 'address'],
      [nft.description, 'description'],
    ])));
  }

  const { byKey } = buildNftCollectionIndex(
    nftsByAddress, blacklistedAddresses, whitelistedAddresses, areUnverifiedNftsHidden,
  );
  for (const collection of byKey.values()) {
    const { name, address } = collection;
    if (!name) continue;

    documents.push(buildDocument(
      { kind: 'collection', collection: { ...collection, name } },
      buildSearchFields([[name, 'title'], [address, 'address']]),
    ));
  }

  return documents;
}

/** Whether the Hidden NFTs settings screen has anything to show, as in `SettingsAssets` */
export function getHasHiddenNfts(
  nftsByAddress: Record<string, ApiNft>,
  blacklistedAddresses?: string[],
  areUnverifiedNftsHidden?: boolean,
) {
  const blacklistedSet = new Set(blacklistedAddresses);

  return Object.values(nftsByAddress).some((nft) => getIsNftHideable(nft, blacklistedSet, areUnverifiedNftsHidden));
}

/**
 * The Explore catalog and the connected apps, each app once (`getAppId`). An app opens the first of its catalog links,
 * and without any the first of its connected ones by their text. It is found by what all of its records say.
 */
export function buildAppDocuments(
  catalogSites: ApiSite[] = [], dapps: StoredDappConnection[] = [],
): SearchResultDocument[] {
  const connectedApps = [...dapps].sort((a, b) => compareCodePoints(a.url, b.url));
  const connectedIds = new Set(connectedApps.map(({ url }) => getAppId(url)));
  const recordsById = new Map<string, AppRecord[]>();

  function addRecord(record: AppRecord) {
    const id = getAppId(record.url);
    const records = recordsById.get(id);
    if (records) {
      records.push(record);
    } else {
      recordsById.set(id, [record]);
    }
  }

  catalogSites.forEach(({ url, name, description, icon, isExternal }) => {
    addRecord({ url, name, description, iconUrl: icon, isExternal });
  });
  connectedApps.forEach(({ url, name, iconUrl }) => {
    addRecord({ url, name, iconUrl });
  });

  return [...recordsById].map(([id, records]) => buildDocument({
    ...records[0],
    kind: 'app',
    isConnected: connectedIds.has(id) || undefined,
    pageUrls: unique(records.map(({ url }) => url)),
  }, buildSearchFields([
    ...records.map(({ name }): SearchFieldValue => [name, 'title']),
    ...records.map(({ description }): SearchFieldValue => [description, 'description']),
    ...records.map(({ url }): SearchFieldValue => [url, 'url']),
    ...records.map(({ url }): SearchFieldValue => [getHostnameFromUrl(url), 'domain']),
  ])));
}

/**
 * The Futures markets of the catalog, by their names, tickers, labels and keywords. A delisted market is left out,
 * unless the account holds a position in it, so the position can still be found and closed.
 */
export function buildFuturesMarketDocuments(
  assets: ApiPerpsMarketAsset[],
  positions: ApiPerpsAccountPosition[] = [],
): SearchResultDocument[] {
  const positionsByAssetId = buildCollectionByKey(positions, 'assetId');
  const documents: SearchResultDocument[] = [];

  for (const asset of assets) {
    const position = positionsByAssetId[asset.id];
    if (!position && !isListedAsset(asset)) continue;

    const values: SearchFieldValue[] = [[asset.displayName, 'title'], [asset.symbol, 'symbol'], [asset.label, 'alias']];
    for (const keyword of asset.keywords ?? []) {
      values.push([keyword, 'keyword']);
    }

    documents.push(buildDocument({ kind: 'futuresMarket', asset, position }, buildSearchFields(values)));
  }

  return documents;
}

/** The items the addon shows at once, by their titles. Several of its sections can show one item. */
export function buildAddonItemDocuments(items: UiAddonSearchItem[]): SearchResultDocument[] {
  const documentsById = new Map<string, SearchResultDocument>();
  for (const item of items) {
    if (documentsById.has(item.key)) continue;

    documentsById.set(item.key, buildDocument(
      { kind: 'addonItem', item, isFeatured: true },
      buildSearchFields([[item.title, 'title'], [item.originalTitle, 'title']]),
    ));
  }

  return [...documentsById.values()];
}

/**
 * The items the addon found, in its order. They are never searched, and one that the addon shows at once too is the same
 * result as among `featuredDocuments`, so it shows once.
 */
export function buildFoundAddonItemResults(
  items: UiAddonSearchItem[], featuredDocuments: SearchResultDocument[],
): SearchResult[] {
  const featuredById = buildCollectionByKey(featuredDocuments, 'id');

  return items.map((item) => featuredById[item.key]?.payload ?? { kind: 'addonItem', item });
}

export function buildWalletDocuments(
  accounts: Array<[string, Account]>, addressMatch?: AddressMatch,
): SearchResultDocument[] {
  return accounts.map(([accountId, account]) => {
    const chainWallets = Object.values(account.byChain);
    const isAtAddress = addressMatch && getAccountWalletIds(account).some((id) => addressMatch.walletIds.has(id));
    const fields: SearchField[] = [
      ...buildSearchFields([[getAccountTitle(account), 'title']]),
      ...unique(compact(chainWallets.map(({ domain }) => domain))).map((domain): SearchField => (
        { kind: 'domain', value: domain, isText: true }
      )),
      ...unique(chainWallets.map(({ address }) => address)).map((address): SearchField => (
        { kind: 'address', value: address, minSubstringLength: WALLET_ADDRESS_MIN_SUBSTRING_LENGTH }
      )),
      ...(isAtAddress ? [addressMatch.field] : []),
    ];
    const payload: SearchResult = { kind: 'wallet', accountId, account, ...(isAtAddress && { isAtAddress }) };

    return { ...buildDocument(payload, fields), isFoundByLongTitle: true };
  });
}

export function buildExternalWalletDocuments(
  wallets: Extract<SearchResult, { kind: 'externalWallet' }>[], { field }: AddressMatch,
): SearchResultDocument[] {
  return wallets.map((wallet) => buildDocument(wallet, [field]));
}

/** The actions of the home screen buttons. A view-only wallet has none. */
export function buildActionDocuments(
  lang: LangFn,
  { isViewMode, isSwapDisabled, isStakingDisabled, canBuyWithCard }: SearchActionAvailability,
): SearchResultDocument[] {
  if (isViewMode) return [];

  return SEARCH_ACTION_ENTRIES
    .filter(({ id }) => {
      switch (id) {
        case 'swap':
          return !isSwapDisabled;
        case 'earn':
          return !isStakingDisabled;
        case 'buyWithCard':
          return canBuyWithCard;
        default:
          return true;
      }
    })
    .map((entry) => buildDocument({ kind: 'action', entry }, buildAppEntryFields(lang, entry)));
}

/** The settings screens, each available under the same conditions as its item in Settings */
export function buildSettingDocuments(
  lang: LangFn,
  { account, walletVersions, ...availability }: SearchSettingAvailability,
): SearchResultDocument[] {
  const settingsAvailability: SettingsAvailability = {
    ...availability,
    accountType: account?.type,
    isTemporaryAccount: account?.isTemporary,
    hasWalletVersions: Boolean(walletVersions?.some(getIsWalletVersionListed)),
  };

  return SEARCH_SETTING_ENTRIES
    .filter(({ state }) => getIsSettingAvailable(state, settingsAvailability))
    .map((entry) => buildDocument({ kind: 'setting', entry }, buildAppEntryFields(lang, entry, entry.subtitleKey)));
}

export function buildSiteDocuments(
  urls: string[],
  visitDatesByUrl?: Record<string, number>,
  catalogSites?: ApiSite[],
): SearchResultDocument[] {
  const documentsById = new Map<string, SearchResultDocument>();

  for (const url of urls) {
    const id = getPageId(url);
    if (documentsById.has(id)) continue;

    const site = findSiteByUrl(catalogSites, url);
    const title = site?.name ?? getHostnameFromUrl(url);
    documentsById.set(id, buildDocument(
      { kind: 'site', url, title, isExternal: site?.isExternal, visitedAt: visitDatesByUrl?.[url] },
      buildSearchFields([[title, 'title'], [url, 'url']]),
    ));
  }

  return [...documentsById.values()];
}

export function buildRecentSearchDocuments(
  searchHistory: NonNullable<AccountState['searchHistory']>,
): SearchResultDocument[] {
  return searchHistory.map(({ query, date }) => buildDocument(
    { kind: 'recentSearch', query, searchedAt: date }, buildSearchFields([[query, 'title']]),
  ));
}

/** The Agent's chats that its own search found, by their titles and previews */
export function buildChatDocuments(lang: LangFn, items: AgentThreadListItemV2[]): SearchResultDocument[] {
  return items.map((item) => buildDocument({ kind: 'chat', item }, buildSearchFields([
    [getAgentThreadTitle(lang, item), 'title'], [item.preview, 'description'],
  ])));
}

function buildDocument(payload: SearchResult, fields: SearchField[]): SearchResultDocument {
  return { id: getResultId(payload)!, fields, payload };
}

// The catalog holds the built-in tokens of both networks, and some of them share an ID
function getIsOtherNetworkToken(tokenId: string, network: ApiNetwork) {
  return !getBuiltInTokenIds(network).has(tokenId)
    && getBuiltInTokenIds(network === 'mainnet' ? 'testnet' : 'mainnet').has(tokenId);
}

function mergeSwapToken(token: TokenType, swapToken: TokenType): TokenType {
  const hasOnlySwapPrice = !token.priceUsd && swapToken.priceUsd > 0;
  const isOnlySwapPopular = !getIsPopularToken(token) && getIsPopularToken(swapToken);
  if (!hasOnlySwapPrice && !isOnlySwapPopular) return token;

  const { price, priceUsd, totalValue } = hasOnlySwapPrice ? swapToken : token;

  return {
    ...token, price, priceUsd, totalValue, ...(isOnlySwapPopular && { isPopular: true }),
  };
}

function buildExtraTokenFields(fields: SearchField[], { name, symbol, label, keywords = [] }: TokenType) {
  return buildSearchFields([
    [symbol, 'symbol'],
    [name, 'alias'],
    [label, 'label'],
    ...keywords.map((keyword): SearchFieldValue => [keyword, 'keyword']),
  ], fields);
}

/** The fields of the iOS `UniversalSearchAppEntries`: the title, then each key and alias in English and translated */
function buildAppEntryFields(
  lang: LangFn,
  { titleKey, aliasKeys = [], keywords = [] }: SearchAppEntry,
  subtitleKey?: string,
) {
  const values: SearchFieldValue[] = [[lang(titleKey), 'title']];
  for (const key of [titleKey, ...aliasKeys]) {
    values.push([key, 'alias'], [lang(key), 'alias']);
  }
  for (const keyword of keywords) {
    values.push([keyword, 'keyword']);
  }
  if (subtitleKey) values.push([lang(subtitleKey), 'description']);

  return buildSearchFields(values);
}
