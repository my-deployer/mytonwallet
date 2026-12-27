import * as idb from 'idb-keyval';

import type { ApiPerpsGetAssetsResult, OnApiUpdate } from '../types';

import { INDEXED_DB_NAME } from '../../config';
import { logDebugError } from '../../util/logs';
import { callBackendGet } from './backend';

type StoredPerpsAssets = {
  langCode?: string;
  fetchedAt: number;
  result: ApiPerpsGetAssetsResult;
};

const CACHE_KEY = 'perpsAssets';

const cacheStore = idb.createStore(`${INDEXED_DB_NAME}-perps-assets`, 'catalogue');

let cached: StoredPerpsAssets | undefined;
let trading: (StoredPerpsAssets & { requestId: number }) | undefined;
let pendingTrading: { requestId: number; promise: Promise<ApiPerpsGetAssetsResult> } | undefined;
let pending: { requestId: number; langCode?: string; promise: Promise<ApiPerpsGetAssetsResult> } | undefined;
let onUpdate: OnApiUpdate | undefined;
let requestGeneration = 0;

export function setPerpsAssetsUpdater(update: OnApiUpdate) {
  onUpdate = update;
}

/** Restores the last catalogue so the first read does not wait for the network. */
export async function loadPerpsAssetsCache() {
  if (cached) return;

  const stored = await readStoredCache();
  // A request that finished while the disk read was in flight is newer than this snapshot
  if (cached) return;
  if (!stored?.result?.assetsByChain || !stored.result.sections || !stored.result.limitsByChain?.hyperliquid) return;

  cached = stored;
  publish();
}

/**
 * Returns the cached `GET /perps/assets` response. A missing catalogue, or one stored for another
 * language, is fetched once and then reused until a refresh replaces it.
 */
export function getPerpsAssets(langCode?: string): Promise<ApiPerpsGetAssetsResult> {
  const hit = readCache(langCode);
  if (hit) return Promise.resolve(hit);

  if (pending && (langCode === undefined || pending.langCode === langCode)) {
    return pending.promise;
  }

  return refreshPerpsAssets(langCode);
}

/** Orders and position reads share market metadata and limits without replacing the localized catalogue. */
export async function getPerpsTradingAssets(maxAgeMs?: number): Promise<ApiPerpsGetAssetsResult> {
  if (maxAgeMs !== 0) {
    if (pendingTrading) {
      try {
        return await pendingTrading.promise;
      } catch (err) {
        if (maxAgeMs !== undefined || (!trading && !cached)) throw err;
      }
    }
    const hit = trading ?? cached;
    if (hit) {
      const age = Date.now() - hit.fetchedAt;
      if (maxAgeMs === undefined || (age >= 0 && age < maxAgeMs)) return hit.result;
    }
    if (pending) return pending.promise;
  }

  const requestId = ++requestGeneration;
  const promise = requestPerpsAssets({});
  pendingTrading = { requestId, promise };
  try {
    const result = await promise;
    if (!trading || requestId > trading.requestId) trading = { requestId, result, fetchedAt: Date.now() };
    return result;
  } finally {
    if (pendingTrading?.requestId === requestId) pendingTrading = undefined;
  }
}

/** Timestamp of this exact cached catalogue, or zero when its freshness is unknown. */
export function getPerpsAssetsFetchedAt(result: ApiPerpsGetAssetsResult, langCode?: string): number {
  if (langCode === undefined && trading?.result === result) return trading.fetchedAt;
  return readCache(langCode) === result && Number.isFinite(cached?.fetchedAt) ? cached!.fetchedAt : 0;
}

/** Always requests `GET /perps/assets` and replaces the cache. */
export function refreshPerpsAssets(langCode?: string): Promise<ApiPerpsGetAssetsResult> {
  const requestId = ++requestGeneration;
  const promise = fetchPerpsAssets(langCode, requestId).finally(() => {
    if (pending?.promise === promise) pending = undefined;
  });

  pending = { requestId, langCode, promise };

  return promise;
}

async function readStoredCache() {
  try {
    return await idb.get<StoredPerpsAssets>(CACHE_KEY, cacheStore);
  } catch (err) {
    logDebugError('perpsAssetsCache', err);
    return undefined;
  }
}

function readCache(langCode?: string) {
  if (!cached?.result.assetsByChain) return undefined;
  if (langCode !== undefined && cached.langCode !== langCode) return undefined;

  return cached.result;
}

async function requestPerpsAssets(params?: { langCode?: string }) {
  const result = await callBackendGet<ApiPerpsGetAssetsResult>('/perps/assets', params);

  if (!result?.assetsByChain) {
    throw new Error('Invalid perps assets response');
  }

  // The backend only supplies metadata. Keep the SDK shape even before the first market data arrives.
  for (const asset of result.assetsByChain.hyperliquid ?? []) asset.context ??= { markPx: '' };
  for (const section of result.sections ?? []) {
    for (const asset of section.assets) asset.context ??= { markPx: '' };
  }
  return result;
}

async function fetchPerpsAssets(langCode: string | undefined, requestId: number) {
  const result = await requestPerpsAssets(langCode ? { langCode } : undefined);

  // A newer refresh owns the cache. This caller still receives the response it asked for.
  if (requestId !== pending?.requestId) return result;

  cached = { langCode, fetchedAt: Date.now(), result };
  if (!trading || requestId > trading.requestId) trading = { requestId, ...cached };
  if (pendingTrading && requestId > pendingTrading.requestId) pendingTrading = undefined;
  publish();

  try {
    await idb.set(CACHE_KEY, cached, cacheStore);
  } catch (err) {
    logDebugError('perpsAssetsCache', err);
  }

  return result;
}

function publish() {
  if (!onUpdate || !cached) return;

  onUpdate({
    type: 'updatePerpsAssets',
    assets: cached.result,
    langCode: cached.langCode,
    fetchedAt: cached.fetchedAt,
  });
}
