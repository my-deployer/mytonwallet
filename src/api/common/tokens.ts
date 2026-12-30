import { sha256 } from 'ethers';

import type { BackendTokenPrices, CompactTokenPrices } from '../transport/types';
import {
  type ApiChain,
  type ApiCurrencyRates,
  type ApiSwapAsset,
  type ApiTokenPriceDetails,
  type ApiTokenUpdateKind,
  type ApiTokenWithMaybePrice,
  type ApiTokenWithPrice,
  type OnApiUpdate,
} from '../types';

import { CURRENCIES } from '../../config';
import { throwIfAborted } from '../../util/abortSignal';
import { areDeepEqual } from '../../util/areDeepEqual';
import { pricePrecisionFromUsdPrice } from '../../util/assetPrecision';
import { getChainConfig, getSupportedChains, getTokenInfo, getTradeStablecoinTokenIds } from '../../util/chain';
import { isUsableRate } from '../../util/currencyRates';
import { HOUR, MINUTE } from '../../util/dateFormat';
import Deferred from '../../util/Deferred';
import isEmptyObject from '../../util/isEmptyObject';
import {
  buildCollectionByKey, compact, isLiteralObject, omit, omitUndefined,
} from '../../util/iteratees';
import { logDebugError } from '../../util/logs';
import { buildTokenAddressKey, buildTokenId } from '../../util/tokenId';
import { tokenRepository } from '../db';
import { ApiServerError } from '../errors';
import { isBackendTransportEnabled } from '../transport/config';
import { callBackendGet, callBackendPost } from './backend';
import { getHeldTokenIds } from './heldTokens';
import { pinTokenIdentity } from './tokenIdentity';

import { getBackendTransportSdk } from '../transport/BackendTransportSdk';

/** A backstop for the token details payload, which is normally bounded by the number of the tokens on the device */
const MAX_POST_TOKENS = 1500;
const LEGACY_ASSETS_RETRY_DELAY = HOUR;
const COMPACT_PRICES_RETRY_DELAY = 5 * MINUTE;
const MAX_STABLECOIN_PRICE_DEVIATION = 0.01;

type BackendTokenCatalog = {
  version: string;
  assets: (Omit<ApiTokenWithPrice, 'priceUsd' | 'percentChange24h' | 'chain'> & {
    chain: string;
    shouldNotSwap?: boolean;
    isSwapRestricted?: boolean;
  })[];
};

type LoadedTokenCatalog = BackendTokenCatalog & {
  langCode?: string;
  /** The number of the request that loaded the catalog */
  snapshot: number;
};
/** The backend's tokens with the number of the request that loaded their list, `/assets/catalog` or `/assets` */
type BackendTokenList = {
  rows: ApiTokenWithMaybePrice[];
  snapshot: number;
};

let backendTokenCatalog: LoadedTokenCatalog | undefined;
const backendCatalogRequests = new Map<string, Promise<LoadedTokenCatalog>>();
/**
 * Numbers the requests of the backend's token list, `/assets/catalog` and `/assets`, in the order they start. An older
 * request may answer after a newer one, so a list asked for later replaces one asked for earlier, never the reverse.
 */
let backendTokenListRequestCount = 0;
let backendTokenCatalogRequest = 0;
let legacyAssetsUntil = 0;
let fullPricesUntil = 0;
/** Set once `/assets/prices` returns `swapPolicyVersion` — swap list is driven by catalog. */
let backendSwapPolicyVersion: string | undefined;
/** Last priced catalog rows (all chains) for building `swapTokenInfo`. */
let lastCatalogSwapSource: Array<ApiSwapAsset & {
  shouldNotSwap?: boolean;
  isSwapRestricted?: boolean;
}> | undefined;

export type TokenDetailsOptions = {
  langCode?: string;
  /** Limits the payload to the tokens the polled wallets hold. Off for the runtimes that poll no wallet. */
  shouldNarrowToHeldTokens?: boolean;
};

type TokenDetailsUpdate = Partial<ApiTokenPriceDetails> & Pick<ApiTokenWithPrice, 'tokenId' | 'isPriceFromBackend'>;
export const tokensPreload = new Deferred();
/**
 * TokenIds of the last backend catalog, empty until one loads, reused when the details are requested outside
 * `updateTokensFromBackend`
 */
let backendTokenIds = new Set<string>();
/**
 * The `snapshot` of the list `backendTokenIds` holds. A call of `updateTokensFromBackend` may use the cached catalog
 * while another loads a newer one, and either may finish first, so the list of an older request never replaces it.
 */
let backendTokenIdsSnapshot = 0;
let isTokenUpdatePaused = false;
let arePricesFresh = false;
// Initial discovery may not cover tokens persisted separately by the client.
// Cache replays and explicit refreshes after the first fresh send retain normal full-snapshot semantics.
let hasSentFreshTokens = false;
let pendingTokenUpdate: OnApiUpdate | undefined;
const tokensCache: {
  byTokenId: Record<string, ApiTokenWithPrice>;
} = {
  byTokenId: { ...getTokenInfo() },
};
/** Address index for chain-agnostic lookups; ambiguous addresses never select an arbitrary chain */
const tokenIdsByAddressKey = new Map<string, Set<string>>();
Object.values(tokensCache.byTokenId).forEach(indexTokenAddress);
// getTokenInfo fills absent prices with zero; retain which values are placeholders before that conversion.
const unpricedTokenIds = new Set(getSupportedChains().flatMap((chain) => (
  getChainConfig(chain).tokenInfo.filter((token) => token.priceUsd === undefined).map((token) => token.tokenId)
)));
let lastUnpricedTokenIds: Set<string> | undefined;
/**
 * The tokens as the UI last received them, so that a refresh sends only what changed since. Sending the whole cache
 * costs the UI thread megabytes of structured clone on every price tick.
 *
 * The snapshot is not saved while the prices are stale: the UI then keeps its own prices and ignores the sent ones
 * (see `updateTokens` in `global/reducers/misc.ts`). After such a send the worker does not know what the UI really
 * holds, so the next send goes in full.
 *
 */
let lastTokensByTokenId: Record<string, ApiTokenWithPrice> | undefined;
/**
 * Counts the UI connections. A backend request outlives the UI that started it, and its callback then delivers into
 * a closed port without an error, so such a request must not record its send as received by the current UI.
 */
let uiGeneration = 0;

export async function loadTokensCache() {
  try {
    const tokens = await tokenRepository.all();
    await updateTokens(tokens);
  } finally {
    tokensPreload.resolve();
  }
}

export function fetchBackendTokenDetails(assets: string[], langCode?: string): Promise<ApiTokenPriceDetails[]> {
  if (isBackendTransportEnabled()) {
    return getBackendTransportSdk('mainnet').getNonBackendAssets({ assets, langCode }).catch((err) => {
      // The socket rejects connection failures and unsuccessful RPC acknowledgements with a plain `Error`
      if (err instanceof Error && err.constructor === Error) throw new ApiServerError(err.message);
      throw err;
    });
  }

  return callBackendPost<ApiTokenPriceDetails[]>(buildTokenDetailsPath(langCode), { assets });
}

/**
 * Picks the tokens to ask `POST /assets` about. The catalog covers the enabled tokens, so the request is
 * for the rest: the rug pulled, the disabled and whatever the backend does not publish.
 */
export function pickTokensForDetails(tokens: ApiTokenWithPrice[], options: {
  /** TokenIds returned by the backend catalog */
  backendTokenIds: Set<string>;
  /** When given, the payload is limited to the tokens the polled wallets hold */
  heldTokenIds?: Set<string>;
  maxCount: number;
}) {
  const { backendTokenIds, heldTokenIds, maxCount } = options;
  const result: ApiTokenWithPrice[] = [];

  for (const token of tokens) {
    if (!token.tokenAddress || backendTokenIds.has(token.tokenId)) continue;
    // `type` arrives from this very endpoint, so an unclassified LP token is still requested once. Afterwards it is
    // dropped: an LP token has no price of its own and the UI treats it as a service token.
    if (token.type === 'lp_token') continue;
    if (heldTokenIds && !heldTokenIds.has(token.tokenId)) continue;

    result.push(token);

    if (result.length >= maxCount) break;
  }

  return result;
}

/** Loads backend tokens, tops them up with the details of the tokens the catalog doesn't cover, and caches both */
export async function updateTokensFromBackend(
  onUpdate: OnApiUpdate,
  options: TokenDetailsOptions = {},
  onCurrencyRates?: (rates: ApiCurrencyRates | undefined) => void,
) {
  const { langCode } = options;
  const generation = uiGeneration;

  const { rows, snapshot } = await fetchBackendTokens(langCode, (rates) => {
    if (generation === uiGeneration) onCurrencyRates?.(rates);
  });
  // A row left out must not count as covered by the catalog, or its token would keep an outdated price
  const tokens = compact(rows.map((row) => pinTokenIdentity(row)));

  for (const token of tokens) {
    token.isFromBackend = true;
    token.isPriceFromBackend = token.priceUsd !== undefined;
  }

  await tokensPreload.promise;

  if (snapshot >= backendTokenIdsSnapshot) {
    backendTokenIdsSnapshot = snapshot;
    backendTokenIds = new Set(tokens.map((token) => token.tokenId));
  }

  // A failed top-up must not discard the catalog, which is the part the UI waits for
  const nonBackendTokenDetails = await fetchNonBackendTokenDetails(options).catch((err) => {
    logDebugError('fetchNonBackendTokenDetails', err);
    return undefined;
  });

  // The UI this request was started for is gone; the current one gets the result from its own request, which may
  // have already cached a newer response than this one
  if (generation !== uiGeneration) return;

  const update = updateTokens(tokens, () => {
    if (generation !== uiGeneration) return;
    arePricesFresh = true;
    sendUpdateTokens(onUpdate);
    const swapTokens = getCatalogSwapAssets();
    if (swapTokens) {
      onUpdate({ type: 'updateSwapTokens', tokens: swapTokens });
    }
  }, nonBackendTokenDetails, true);
  await update;
}

/**
 * A cached token keeps `isFromBackend` after the catalog drops it, so only the last loaded catalog tells a listed one.
 * A newer list, such as a catalog whose prices fail, may drop the token before an update lists its tokens, so none
 * counts as listed until one does.
 */
export function isTokenInBackendCatalog(tokenId: string) {
  return backendTokenCatalogRequest <= backendTokenIdsSnapshot && backendTokenIds.has(tokenId);
}

export function isCatalogDrivenSwapEnabled() {
  return backendSwapPolicyVersion !== undefined;
}

export function buildSwapAssetsFromCatalog(
  tokens: Array<ApiSwapAsset & { shouldNotSwap?: boolean; isSwapRestricted?: boolean }>,
): Record<string, ApiSwapAsset> {
  const result: Record<string, ApiSwapAsset> = {};
  for (const { shouldNotSwap, isSwapRestricted, ...asset } of tokens) {
    if (shouldNotSwap || isSwapRestricted) continue;
    const pinnedAsset = pinTokenIdentity(asset);
    if (pinnedAsset) result[asset.tokenId] = pinnedAsset;
  }
  return result;
}

function isWalletCatalogChain(chain: string): chain is ApiChain {
  return getSupportedChains().includes(chain as ApiChain);
}

function decodeCompactPrices(
  { pricesByIndex, pricesHash, ...metadata }: CompactTokenPrices,
  catalog: BackendTokenCatalog,
): BackendTokenPrices | undefined {
  if (!catalog.version || metadata.catalogVersion !== catalog.version
    || !Array.isArray(pricesByIndex) || pricesByIndex.length !== catalog.assets.length) return undefined;

  const ids = catalog.assets.map((token) => token.tokenId);
  const prices: BackendTokenPrices['prices'] = Object.create(null); // eslint-disable-line no-null/no-null
  for (const [index, id] of ids.entries()) {
    if (typeof id !== 'string' || !id || (index > 0 && id <= ids[index - 1])) return undefined;
    const pair = pricesByIndex[index];
    if (pair === null) continue; // eslint-disable-line no-null/no-null
    if (!Array.isArray(pair) || pair.length !== 2 || !Number.isFinite(pair[0]) || pair[0] <= 0
      || (pair[1] !== null && !Number.isFinite(pair[1]))) return undefined; // eslint-disable-line no-null/no-null
    prices[id] = pair;
  }
  // Bind prices to the unfiltered catalog, including chains unsupported by this client.
  const hash = sha256(Buffer.from(JSON.stringify([ids, pricesByIndex]))).slice(2);
  return hash === pricesHash ? { ...metadata, prices } : undefined;
}

export async function fetchBackendTokens(
  langCode?: string,
  onCurrencyRates?: (rates: ApiCurrencyRates | undefined) => void,
): Promise<BackendTokenList> {
  if (Date.now() < legacyAssetsUntil) {
    onCurrencyRates?.(undefined);
    return fetchLegacyBackendTokens(langCode);
  }

  try {
    let catalog = backendTokenCatalog?.langCode === langCode ? backendTokenCatalog : undefined;
    const isOverSocket = isBackendTransportEnabled();
    // Over the socket, compact prices are asked for only in the token order of a catalog that is already loaded
    const requestCompact = Date.now() >= fullPricesUntil && (Boolean(catalog) || !isOverSocket);
    const pricesRequest = fetchPrices(isOverSocket, requestCompact ? 'compact-v1' : undefined, catalog?.version);

    const catalogRequest = !catalog ? fetchBackendTokenCatalog(langCode).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    ) : undefined;

    let response = await pricesRequest;
    let sentRates: ApiCurrencyRates | undefined;
    let isColdRetry = false;
    if (requestCompact && (!('prices' in response) || 'pricesByIndex' in response)) {
      // Fiat rates do not depend on catalog order. A slow cold catalog must not trigger a second rates poll.
      if (catalogRequest && isCurrencyRates(response.rates)) {
        onCurrencyRates?.(response.rates);
        sentRates = response.rates;
      }
      const result = catalogRequest ? await catalogRequest : { value: catalog! };
      if ('error' in result) throw result.error;
      const decoded = 'prices' in response ? undefined : decodeCompactPrices(response, result.value);
      if (decoded) {
        response = decoded;
      } else {
        fullPricesUntil = Date.now() + COMPACT_PRICES_RETRY_DELAY;
        isColdRetry = Boolean(catalogRequest);
        // A later poll must not reuse the rejected snapshot if the retry fails.
        if (isColdRetry && backendTokenCatalog === result.value) backendTokenCatalog = undefined;
        // A load that began over HTTP ends over HTTP: a socket enabled since may not be connected yet
        response = await fetchPrices(isOverSocket && isBackendTransportEnabled(), 'full-retry');
      }
    }
    if ('pricesByIndex' in response || !isLiteralObject(response.prices) || !response.catalogVersion) {
      throw new TypeError('Invalid full prices response');
    }
    const { catalogVersion, prices, rates, swapPolicyVersion } = response;
    const validRates = isCurrencyRates(rates) ? rates : undefined;
    if (!sentRates || (validRates && !areDeepEqual(sentRates, validRates))) onCurrencyRates?.(validRates);

    if (Date.now() < legacyAssetsUntil) {
      onCurrencyRates?.(undefined);
      return fetchLegacyBackendTokens(langCode);
    }

    const catalogResult = catalogRequest ? await catalogRequest : { value: catalog! };

    if ('error' in catalogResult) throw catalogResult.error;

    catalog = catalogResult.value;

    const policyChanged = swapPolicyVersion !== undefined
      && swapPolicyVersion !== backendSwapPolicyVersion;

    let isCatalogRefreshFailed = false;
    // The initial catalog predates the full retry. Its version does not cover per-client swap restrictions.
    const needsRefresh = isColdRetry || (!catalogRequest && (catalog.version !== catalogVersion || policyChanged));
    if (needsRefresh) {
      try {
        catalog = { ...await fetchBackendTokenCatalog(langCode, catalogVersion), langCode };
      } catch (err) {
        if (isColdRetry || (err instanceof ApiServerError && err.statusCode === 404)) throw err;
        logDebugError('fetchBackendTokenCatalog', err);
        isCatalogRefreshFailed = true;
      }
    }

    // The policy counts as applied once a catalog loaded under it, so a failed load is tried again on the next call
    if (swapPolicyVersion !== undefined && !isCatalogRefreshFailed) {
      backendSwapPolicyVersion = swapPolicyVersion;
    }

    const hasMatchingVersion = catalog.version === catalogVersion;

    const pricedCatalog = catalog.assets.map((token) => {
      const priceUsd = hasMatchingVersion ? prices[token.tokenId]?.[0] : undefined;
      return {
        ...token,
        priceUsd,
        percentChange24h: hasMatchingVersion ? prices[token.tokenId]?.[1] ?? undefined : undefined,
        ...(priceUsd !== undefined && token.precision === undefined && {
          precision: pricePrecisionFromUsdPrice(priceUsd),
        }),
      };
    });

    if (swapPolicyVersion !== undefined) {
      lastCatalogSwapSource = pricedCatalog.map((token) => ({
        name: token.name,
        symbol: token.symbol,
        chain: token.chain,
        tokenId: token.tokenId,
        decimals: token.decimals,
        precision: token.precision,
        isPopular: Boolean(token.isPopular),
        priceUsd: token.priceUsd ?? 0,
        priceUsdForTrade: getTokenPriceUsdForTrade(token.tokenId, token.priceUsd ?? 0),
        image: token.image,
        tokenAddress: token.tokenAddress,
        keywords: token.keywords,
        color: token.color,
        label: token.label,
        shouldNotSwap: token.shouldNotSwap,
        isSwapRestricted: token.isSwapRestricted,
      }));
    }

    const rows = pricedCatalog.flatMap((token) => {
      if (!isWalletCatalogChain(token.chain)) return [];
      // Swap policy flags stay on the catalog swap source, not wallet tokenInfo.
      return [{ ...omit(token, ['shouldNotSwap', 'isSwapRestricted']), chain: token.chain }];
    });

    return { rows, snapshot: catalog.snapshot };
  } catch (err) {
    if (err instanceof ApiServerError && err.statusCode === 404) {
      legacyAssetsUntil = Date.now() + LEGACY_ASSETS_RETRY_DELAY;
    }

    if (Date.now() >= legacyAssetsUntil) throw err;

    onCurrencyRates?.(undefined);
    return fetchLegacyBackendTokens(langCode);
  }
}

function fetchPrices(isOverSocket: boolean, format?: 'compact-v1' | 'full-retry', catalogVersion?: string) {
  if (isOverSocket) {
    const transport = getBackendTransportSdk('mainnet');
    if (format === 'compact-v1') return transport.getAssetsPrices({ format, catalogVersion: catalogVersion! });
    return transport.getAssetsPrices(format ? { format } : undefined);
  }

  return callBackendGet<BackendTokenPrices | CompactTokenPrices>(
    '/assets/prices', format === 'compact-v1' ? { format } : undefined,
  );
}

async function fetchLegacyBackendTokens(langCode?: string): Promise<BackendTokenList> {
  const snapshot = ++backendTokenListRequestCount;
  // The cached catalog is older than this list, so the first call after the legacy period loads the catalog again
  backendTokenCatalog = undefined;
  backendTokenCatalogRequest = snapshot;
  const rows = await callBackendGet<ApiTokenWithPrice[]>('/assets', { langCode });
  return { rows, snapshot };
}

export function getCatalogSwapAssets(): Record<string, ApiSwapAsset> | undefined {
  if (!lastCatalogSwapSource) return undefined;
  return buildSwapAssetsFromCatalog(lastCatalogSwapSource);
}

function isCurrencyRates(rates: unknown): rates is ApiCurrencyRates {
  return isLiteralObject(rates) && Object.keys(CURRENCIES).every((currency) => isUsableRate(rates[currency]));
}

async function fetchBackendTokenCatalog(langCode: string | undefined, version?: string): Promise<LoadedTokenCatalog> {
  const key = JSON.stringify([langCode, version]);
  const pending = backendCatalogRequests.get(key);
  if (pending) return pending;

  const snapshot = ++backendTokenListRequestCount;
  const request = callBackendGet<BackendTokenCatalog>('/assets/catalog', { langCode }).then((catalog) => {
    const result = { ...catalog, langCode, snapshot };
    if (snapshot > backendTokenCatalogRequest) {
      backendTokenCatalogRequest = snapshot;
      backendTokenCatalog = result;
    }
    return result;
  });
  backendCatalogRequests.set(key, request);
  try {
    return await request;
  } catch (err) {
    if (err instanceof ApiServerError && err.statusCode === 404) {
      legacyAssetsUntil = Date.now() + LEGACY_ASSETS_RETRY_DELAY;
    }
    throw err;
  } finally {
    backendCatalogRequests.delete(key);
  }
}

export async function fetchNonBackendTokenDetails(
  options: TokenDetailsOptions = {},
): Promise<TokenDetailsUpdate[] | undefined> {
  const { langCode, shouldNarrowToHeldTokens } = options;
  // POST is used to retrieve data because the addresses may not fit into a URL
  const requestedTokens = pickTokensForDetails(Object.values(tokensCache.byTokenId), {
    backendTokenIds,
    heldTokenIds: shouldNarrowToHeldTokens ? getHeldTokenIds() : undefined,
    maxCount: MAX_POST_TOKENS,
  });

  if (!requestedTokens.length) return undefined;

  const details = await fetchBackendTokenDetails(requestedTokens.map((token) => token.tokenId), langCode);
  const detailsByTokenId = buildCollectionByKey(details, 'tokenId');
  // A newer catalog can start pricing a token while its details request is in flight
  const updates: TokenDetailsUpdate[] = details.filter(({ tokenId }) => !backendTokenIds.has(tokenId));
  // A successful omission releases price ownership without discarding the last quote. Failed requests never get here.
  for (const { tokenId, isPriceFromBackend } of requestedTokens) {
    if (isPriceFromBackend && !backendTokenIds.has(tokenId) && detailsByTokenId[tokenId]?.priceUsd === undefined) {
      updates.push({ tokenId, isPriceFromBackend: false });
    }
  }

  return updates;
}

function buildTokenDetailsPath(langCode?: string) {
  if (!langCode) {
    return '/assets';
  }

  return `/assets?${new URLSearchParams({ langCode }).toString()}`;
}

export async function updateTokens(
  tokens: ApiTokenWithMaybePrice[],
  sendUpdate?: NoneToVoidFunction,
  tokenDetails?: TokenDetailsUpdate[],
  shouldSendUpdate?: boolean,
) {
  const tokensForDb: ApiTokenWithPrice[] = [];
  const detailsByTokenId = buildCollectionByKey(tokenDetails ?? [], 'tokenId');

  for (const { tokenId, ...details } of tokenDetails ?? []) {
    const cachedToken = tokensCache.byTokenId[tokenId] as ApiTokenWithPrice | undefined;
    if (cachedToken) {
      const token = pinTokenIdentity({
        ...cachedToken,
        ...details,
        ...(details.priceUsd !== undefined && { isPriceFromBackend: true }),
      });
      if (!token) continue;

      cacheToken(token);
      tokensForDb.push(token);
      if (details.priceUsd !== undefined) unpricedTokenIds.delete(tokenId);
    }
  }

  for (const row of tokens) {
    // Before the merge, which would put the cached address over the one of the row
    const token = pinTokenIdentity(row);
    if (!token) continue;

    const { tokenId } = token;
    const cachedToken = tokensCache.byTokenId[tokenId] as ApiTokenWithPrice | undefined;
    const mergedToken = pinTokenIdentity(mergeTokenWithCache(token, detailsByTokenId, cachedToken));
    if (!mergedToken) continue;

    if (cachedToken === undefined) {
      shouldSendUpdate = true;
      unpricedTokenIds.add(tokenId);
    }
    if (token.priceUsd !== undefined || detailsByTokenId[tokenId]?.priceUsd !== undefined) {
      unpricedTokenIds.delete(
        tokenId,
      );
    }

    cacheToken(mergedToken);
    if (token.tokenAddress) {
      tokensForDb.push(mergedToken);
    }
  }

  await tokenRepository.bulkPut(tokensForDb);

  if (shouldSendUpdate && sendUpdate) {
    sendUpdate();
  }
}

/**
 * Caches the off-catalog tokens of a source that keeps their data current, as the backend transport does: a token the
 * cache lacks is added, and one it holds takes a new price, and an image when it has none. The price stays when the
 * backend prices the token (`isPriceFromBackend`), and a token of the backend catalog stays as the catalog gives it.
 * A held image stays, as `mergeTokenWithCache` keeps it: the balances and the activities of one chain may name the same
 * image through different proxies, and taking each in turn would swap the icon on every update.
 */
export async function updateOffCatalogTokens(tokens: ApiTokenWithMaybePrice[], sendUpdate?: NoneToVoidFunction) {
  const changedTokens = compact(tokens.map((token) => pinTokenIdentity(token))).filter((token) => {
    const cachedToken = tokensCache.byTokenId[token.tokenId] as ApiTokenWithPrice | undefined;
    if (!cachedToken) return true;
    // The catalog lacks the token program, which a transfer of a Solana Token-2022 token needs, and the code hash of a
    // TON minter, which tells a priceless or service token; a catalog token takes only these (`mergeTokenWithCache`),
    // as from the chain data the wallet read itself
    if (token.type !== undefined && cachedToken.type === undefined) return true;
    if (token.codeHash !== undefined && cachedToken.codeHash === undefined) return true;
    if (cachedToken.isFromBackend) return false;

    return (token.image !== undefined && !cachedToken.image)
      || (token.priceUsd !== undefined && token.priceUsd !== cachedToken.priceUsd && !cachedToken.isPriceFromBackend);
  });
  if (!changedTokens.length) return;

  // A token found again keeps the image the cache holds (`mergeTokenWithCache`), so an image for a token held without
  // one goes in first
  for (const { tokenId, image } of changedTokens) {
    const cachedToken = tokensCache.byTokenId[tokenId] as ApiTokenWithPrice | undefined;
    if (cachedToken && !cachedToken.isFromBackend && !cachedToken.image && image !== undefined) {
      cacheToken({ ...cachedToken, image });
    }
  }

  await updateTokens(changedTokens, sendUpdate, undefined, true);
}

function mergeTokenWithCache(
  token: ApiTokenWithMaybePrice,
  detailsByTokenId: Record<string, TokenDetailsUpdate>,
  cachedToken?: ApiTokenWithPrice,
): ApiTokenWithPrice {
  if (cachedToken) {
    const priceSource = cachedToken.isPriceFromBackend && !token.isPriceFromBackend ? cachedToken : token;
    // Metadata from backend takes priority (e.g., image)
    return {
      ...omitUndefined(token.isFromBackend ? cachedToken : token),
      ...omitUndefined(token.isFromBackend ? token : cachedToken),
      ...(token.isFromBackend && { localizedName: token.localizedName }),
      priceUsd: priceSource.priceUsd ?? cachedToken.priceUsd,
      percentChange24h: priceSource.percentChange24h ?? cachedToken.percentChange24h,
      // For the scenario where the token was cached previously, but now it's disabled
      ...omitUndefined((detailsByTokenId[token.tokenId] as TokenDetailsUpdate | undefined) ?? {}),
      ...(token.tokenId in detailsByTokenId && { isFromBackend: undefined }),
    };
  } else if (token.tokenId in detailsByTokenId) {
    return {
      ...token,
      ...detailsByTokenId[token.tokenId],
      priceUsd: detailsByTokenId[token.tokenId]?.priceUsd ?? token.priceUsd ?? 0,
      percentChange24h: detailsByTokenId[token.tokenId]?.percentChange24h ?? token.percentChange24h ?? 0,
      isFromBackend: undefined,
      ...(detailsByTokenId[token.tokenId]?.priceUsd !== undefined && { isPriceFromBackend: true }),
    };
  } else {
    return {
      ...token,
      priceUsd: token.priceUsd ?? 0,
      percentChange24h: token.percentChange24h ?? 0,
    };
  }
}

function cacheToken(token: ApiTokenWithPrice) {
  token.priceUsdForTrade = getTokenPriceUsdForTrade(token.tokenId, token.priceUsd);
  tokensCache.byTokenId[token.tokenId] = token;
  indexTokenAddress(token);
}

export function getTokenPriceUsdForTrade(tokenId: string, priceUsd: number) {
  return getTradeStablecoinTokenIds().has(tokenId)
    && priceUsd > 1 - MAX_STABLECOIN_PRICE_DEVIATION
    && priceUsd < 1 + MAX_STABLECOIN_PRICE_DEVIATION
    ? 1 : priceUsd;
}

function indexTokenAddress({ tokenId, tokenAddress }: ApiTokenWithPrice) {
  if (!tokenAddress) return;

  const addressKey = buildTokenAddressKey(tokenAddress);
  const tokenIds = tokenIdsByAddressKey.get(addressKey);
  if (tokenIds) {
    tokenIds.add(tokenId);
  } else {
    tokenIdsByAddressKey.set(addressKey, new Set([tokenId]));
  }
}

export function getTokensCache() {
  return tokensCache;
}

/** Note that this function may return `undefined` if the token is not found (e.g. pTON) */
export function getTokenById(tokenId: string): ApiTokenWithPrice | undefined {
  return tokensCache.byTokenId[tokenId];
}

export function getTokenByAddress(tokenAddress: string, chain?: ApiChain) {
  if (chain) return getTokenById(buildTokenId(chain, tokenAddress));

  const addressKey = buildTokenAddressKey(tokenAddress);
  const matches = [...tokenIdsByAddressKey.get(addressKey) ?? []].flatMap((tokenId) => {
    const token = getTokenById(tokenId);
    return token?.tokenAddress && buildTokenAddressKey(token.tokenAddress) === addressKey ? [token] : [];
  });

  const matchedToken = matches[0];
  if (!matchedToken || matches.some((token) => token.chain !== matchedToken.chain)) return undefined;

  return matchedToken;
}

export function sendUpdateTokens(onUpdate: OnApiUpdate) {
  if (isTokenUpdatePaused) {
    pendingTokenUpdate = onUpdate;
    return;
  }

  const kind: ApiTokenUpdateKind = !arePricesFresh ? 'fromCache' : lastTokensByTokenId ? 'partial' : 'full';
  const isIncomplete = !hasSentFreshTokens;
  const { tokens, removedTokenIds } = kind === 'partial'
    ? pickChangedTokens(tokensCache.byTokenId, lastTokensByTokenId!)
    : { tokens: tokensCache.byTokenId, removedTokenIds: undefined };
  lastTokensByTokenId = arePricesFresh ? { ...tokensCache.byTokenId } : undefined;
  lastUnpricedTokenIds = arePricesFresh ? new Set(unpricedTokenIds) : undefined;
  if (arePricesFresh) hasSentFreshTokens = true;

  if (kind === 'partial' && isEmptyObject(tokens) && !removedTokenIds?.length) return;

  const includedUnpricedTokenIds = Object.keys(tokens).filter((tokenId) => unpricedTokenIds.has(tokenId));
  onUpdate({
    type: 'updateTokens',
    kind,
    tokens,
    ...(isIncomplete && { isIncomplete }),
    ...(includedUnpricedTokenIds.length && { unpricedTokenIds: includedUnpricedTokenIds }),
    ...(removedTokenIds?.length && { removedTokenIds }),
  });
}

/** Forgets what the UI holds, so that a new UI connection receives the complete token list first */
export function resetLastTokens() {
  lastTokensByTokenId = undefined;
  lastUnpricedTokenIds = undefined;
}

function pickChangedTokens(
  tokensByTokenId: Record<string, ApiTokenWithPrice>,
  sentByTokenId: Record<string, ApiTokenWithPrice>,
) {
  const tokens: Record<string, ApiTokenWithPrice> = {};

  for (const tokenId in tokensByTokenId) {
    const token = tokensByTokenId[tokenId];
    const sentToken = sentByTokenId[tokenId];
    const hasNewPrice = unpricedTokenIds.has(tokenId) !== lastUnpricedTokenIds?.has(tokenId);
    if (!sentToken || hasNewPrice || (sentToken !== token && !areDeepEqual(sentToken, token))) {
      tokens[tokenId] = token;
    }
  }

  const removedTokenIds = Object.keys(sentByTokenId).filter((tokenId) => !(tokenId in tokensByTokenId));

  return { tokens, removedTokenIds };
}

/** Called when a UI connects: holds the sends until its first backend request settles */
export function pauseTokenUpdates() {
  uiGeneration += 1;
  isTokenUpdatePaused = true;
  arePricesFresh = false;
  resetLastTokens();
  pendingTokenUpdate = undefined;
}

export function resumeTokenUpdates() {
  isTokenUpdatePaused = false;

  const onUpdate = pendingTokenUpdate;
  pendingTokenUpdate = undefined;
  if (onUpdate) {
    sendUpdateTokens(onUpdate);
  }
}

/** Caches discovered assets under their complete identities, independently of catalog or discovery order */
export async function updateFetchedTokens(tokens: Omit<ApiTokenWithMaybePrice, 'tokenId'>[], options: {
  signal?: AbortSignal;
  sendUpdate?: NoneToVoidFunction;
  shouldSendUpdate?: boolean;
} = {}) {
  const { signal, sendUpdate, shouldSendUpdate } = options;
  throwIfAborted(signal);
  const tokensWithTokenIds = tokens.map((token): ApiTokenWithMaybePrice => ({
    ...token,
    tokenId: buildTokenId(token.chain, token.tokenAddress),
  }));
  await updateTokens(tokensWithTokenIds, sendUpdate, undefined, shouldSendUpdate);

  return tokensWithTokenIds;
}
