import type {
  ApiHistoryList, ApiPerpsAssetContext, ApiPerpsFill, ApiPerpsFillReplay, ApiPerpsListedAsset, ApiPerpsLiveContext,
  ApiPerpsReplayCandle,
  ApiPriceHistoryPeriod, ApiUpdatePerpsPrices, OnApiUpdate,
} from '../types';
import type { HyperliquidMessage } from './hyperliquidSocket';

import { Big } from '../../lib/big.js';
import { bufferFromBase64 } from '../../util/casting';
import { DAY, HOUR, MINUTE, SECOND, YEAR } from '../../util/dateFormat';
import { logDebugError } from '../../util/logs';
import { postHyperliquidInfo, readHyperliquidRecords } from './hyperliquidInfo';
import { isPositiveDecimal, readSocketInfo, subscribeHyperliquid } from './hyperliquidSocket';
import { getPerpsAssets } from './perpsAssets';
import { buildPerpsSparkline } from './perpsMarket';
import { getPerpsOpenInterestUsd } from './perpsPresentation';

/** The fields of a market's context that Hyperliquid reports; the SDK derives the rest */
type MarketContext = Partial<Pick<ApiPerpsAssetContext,
  'funding' | 'openInterest' | 'prevDayPx' | 'dayNtlVlm' | 'premium' | 'oraclePx' | 'markPx' | 'midPx' | 'impactPxs'
  | 'dayBaseVlm'
>>;

type FastField = 'markPx' | 'midPx';

type Fflate = typeof import('fflate');

/** The mark and mid of every coin of Hyperliquid. The first message has them all, then about once a second the changes. */
const FAST_SUBSCRIPTION = { type: 'fastAssetCtxs' };
/** The whole context of every market of a dex, in its universe order, every few seconds */
const DEX_SUBSCRIPTION_TYPE = 'assetCtxs';
/** How long a snapshot can supply fields missing from the stream */
const SNAPSHOT_MAX_AGE = 20 * SECOND;
const CATALOGUE_RETRY_DELAY = 30 * SECOND;

const SIGNED_DECIMAL = /^-?\d+(\.\d+)?$/;
const UNSIGNED_DECIMAL = /^\d+(\.\d+)?$/;

/** The streamed contexts by Hyperliquid coin, empty unless the stream is watched and connected */
const streamedContexts = new Map<string, MarketContext>();
/** Keep the catalogue entry for every published market so a disconnect needs no catalogue read */
const publishedAssets = new Map<string, ApiPerpsListedAsset>();
/** The mark and mid fields each coin has from the fast stream, which the slower full contexts do not overwrite */
const fastFields = new Map<string, Set<FastField>>();
/**
 * Replace a dex's whole snapshot so a missing coin never inherits a new timestamp. An HTTP snapshot is the venue's
 * full answer for its dex, so a coin it has no mark for is not requested again until it expires.
 */
const snapshotsByDex = new Map<string, { at: number; contexts: Map<string, MarketContext>; isHttp?: true }>();
const snapshotReads = new Map<string, { coins: Set<string>; read: Promise<void> }>();
/** The coins of each streamed dex by universe index, from the catalogue */
let coinsByDex = new Map<string, string[]>();
let onUpdate: OnApiUpdate | undefined;
const listener = { onMessage: handleMessage, onDisconnect: () => dropStreamedContexts(true) };
let unsubscribeFast: NoneToVoidFunction | undefined;
/** The full-context subscriptions by dex */
const dexUnsubscribers = new Map<string, NoneToVoidFunction>();
let isWatchWanted = false;
/** Loaded with the first watch, so the SDK bundle does not carry it for users who never open the markets */
let fflate: Fflate | undefined;
let unpublishedCoins = new Set<string>();
let catalogueRetryAt = 0;

export function initHyperliquidMarketData(update: OnApiUpdate) {
  onUpdate = update;
}

/**
 * Streams the live data of every market, published as `updatePerpsPrices`, while the markets are on screen. Resolves
 * once the stream is subscribed or stopped.
 */
export async function watchHyperliquidMarketData(isWatching: boolean) {
  isWatchWanted = isWatching;

  if (!isWatching) {
    stopStream(true);
    return;
  }

  // Note: it's important to import `inflateSync` exactly this way, otherwise the tree-shaking won't work.
  fflate ??= await import('fflate');
  // The watch may have ended, or another call subscribed, while the decompressor loaded
  if (!isWatchWanted || unsubscribeFast) return;

  // The prices stream whether or not the catalogue loads, and the dexes subscribe once it does
  unsubscribeFast = subscribeHyperliquid(FAST_SUBSCRIPTION, listener);
  let assets: ApiPerpsListedAsset[];
  try {
    assets = (await getPerpsAssets()).assetsByChain.hyperliquid ?? [];
  } catch (err) {
    // The first publish that reads the catalogue subscribes the dexes
    logDebugError('hyperliquidMarketData', err);
    return;
  }
  if (!unsubscribeFast) return;

  coinsByDex = indexCoinsByDex(assets);
  subscribeNewDexes();
}

/** Subscribes the full contexts of each dex of the catalogue that has no subscription yet */
function subscribeNewDexes() {
  for (const dex of coinsByDex.keys()) {
    if (!dexUnsubscribers.has(dex)) {
      dexUnsubscribers.set(dex, subscribeHyperliquid({ type: DEX_SUBSCRIPTION_TYPE, dex }, listener));
    }
  }
}

/** Stops the stream of a destroyed SDK, whose client is gone and takes no update */
export function destroyHyperliquidMarketData() {
  isWatchWanted = false;
  stopStream(false);
  snapshotsByDex.clear();
  charts.clear();
}

/** Live volumes arrive on the stream. Only a missing mark needs a snapshot request. */
export async function refreshHyperliquidMarketData(markets: ApiPerpsListedAsset[] | ApiPerpsListedAsset) {
  const reads = new Set<Promise<void>>();
  for (const asset of Array.isArray(markets) ? markets : [markets]) {
    if (asset.isDelisted || getDexSnapshot(asset.dex)?.isHttp || getHyperliquidMarketContext(asset)?.markPx) continue;
    reads.add(readDexSnapshot(asset.dex, asset.name));
  }
  await Promise.all(reads);
}

/** Only fields received from Hyperliquid, without the catalogue fallback. */
export function getHyperliquidMarketContext(asset: ApiPerpsListedAsset) {
  const snapshot = getDexSnapshot(asset.dex)?.contexts.get(asset.name);
  const streamed = streamedContexts.get(asset.name);
  return snapshot && streamed ? { ...snapshot, ...streamed } : streamed ?? snapshot;
}

/** The market with its live context: the streamed one, else a recent snapshot, else the catalogue's */
export function withHyperliquidMarketData<T extends ApiPerpsListedAsset>(asset: T): T {
  const live = getHyperliquidMarketContext(asset);
  if (!live && asset.context) return asset;
  return { ...asset, context: { ...asset.context, ...live, markPx: live?.markPx ?? asset.context?.markPx ?? '' } };
}

/** The live fields clients show, of a market whose context is already live */
export function getPerpsLiveContext(asset: ApiPerpsListedAsset): ApiPerpsLiveContext {
  const { context } = asset;
  const funding = isSignedDecimal(context.funding) ? context.funding : undefined;

  return {
    markPx: context.markPx,
    midPx: context.midPx,
    percentChange24h: getPerpsPercentChange24h(context),
    openInterestUsd: getPerpsOpenInterestUsd(asset),
    fundingPercent: funding ? Big(funding).mul(100).toFixed() : undefined,
    fundingIntervalHours: funding ? 1 : undefined,
    dayNtlVlm: context.dayNtlVlm,
  };
}

function getPerpsPercentChange24h({ markPx, prevDayPx }: ApiPerpsAssetContext): number | undefined {
  return isPositiveDecimal(prevDayPx) && isPositiveDecimal(markPx)
    ? Number(Big(markPx).div(prevDayPx).minus(1).mul(100))
    : undefined;
}

function stopStream(shouldPublish: boolean) {
  unsubscribeFast?.();
  unsubscribeFast = undefined;
  for (const unsubscribe of dexUnsubscribers.values()) unsubscribe();
  dexUnsubscribers.clear();
  dropStreamedContexts(shouldPublish);
}

/** Drops the streamed contexts and, if asked, publishes the fallback ones in their place so no client keeps stale ones */
function dropStreamedContexts(shouldPublish: boolean) {
  streamedContexts.clear();
  fastFields.clear();
  unpublishedCoins.clear();
  catalogueRetryAt = 0;

  if (shouldPublish && publishedAssets.size) {
    const prices: ApiUpdatePerpsPrices['prices'] = {};
    for (const asset of publishedAssets.values()) {
      const context = getPerpsLiveContext(withHyperliquidMarketData(asset));
      context.isFallbackMark = true;
      prices[asset.id] = context;
    }
    onUpdate?.({ type: 'updatePerpsPrices', prices });
  }
  publishedAssets.clear();
}

function indexCoinsByDex(assets: ApiPerpsListedAsset[]) {
  const result = new Map<string, string[]>();
  for (const { dex, index, name } of assets) {
    if (!Number.isInteger(index) || index < 0) continue;
    const coins = result.get(dex) ?? [];
    coins[index] = name;
    result.set(dex, coins);
  }
  return result;
}

function handleMessage(message: HyperliquidMessage) {
  if (message.channel === 'fastAssetCtxs') handleFastContexts(message.data);
  else if (message.channel === DEX_SUBSCRIPTION_TYPE) handleDexContexts(message.data);
  else return;

  if (unpublishedCoins.size && Date.now() >= catalogueRetryAt) {
    const changedCoins = unpublishedCoins;
    unpublishedCoins = new Set();
    void publish(changedCoins);
  }
}

function handleFastContexts(data: unknown) {
  if (typeof data !== 'string' || !fflate) return;

  let contexts: unknown;
  try {
    contexts = JSON.parse(fflate.strFromU8(fflate.inflateSync(bufferFromBase64(data))));
  } catch (err) {
    logDebugError('hyperliquidMarketData', err);
    return;
  }
  if (!contexts || typeof contexts !== 'object') return;

  for (const [coin, raw] of Object.entries(contexts as Record<string, unknown>)) {
    const { markPx, midPx } = readMarketContext(raw);
    const change: MarketContext = {
      ...(markPx !== undefined && { markPx }),
      ...(midPx !== undefined && { midPx }),
    };
    const fields = Object.keys(change) as FastField[];
    if (!fields.length) continue;
    streamedContexts.set(coin, { ...streamedContexts.get(coin), ...change });
    fastFields.set(coin, new Set([...fastFields.get(coin) ?? [], ...fields]));
    unpublishedCoins.add(coin);
  }
}

function handleDexContexts(data: unknown) {
  const { dex, ctxs } = (data ?? {}) as { dex?: unknown; ctxs?: unknown };
  const coins = typeof dex === 'string' ? coinsByDex.get(dex) : undefined;
  if (!coins || !Array.isArray(ctxs)) return;

  ctxs.forEach((raw, index) => {
    const coin = coins[index];
    if (!coin) return;
    const context = readMarketContext(raw);
    // The fast stream's mark and mid are newer
    for (const field of fastFields.get(coin) ?? []) delete context[field];
    if (!Object.keys(context).length) return;
    streamedContexts.set(coin, { ...streamedContexts.get(coin), ...context });
    unpublishedCoins.add(coin);
  });
}

function getDexSnapshot(dex: string) {
  const snapshot = snapshotsByDex.get(dex);
  return snapshot && Date.now() - snapshot.at < SNAPSHOT_MAX_AGE ? snapshot : undefined;
}

function readDexSnapshot(dex: string, coin: string) {
  const pending = snapshotReads.get(dex);
  if (pending) {
    pending.coins.add(coin);
    return pending.read;
  }

  const coins = new Set([coin]);
  const read = loadDexContexts(dex, coins).finally(() => snapshotReads.delete(dex));
  snapshotReads.set(dex, { coins, read });
  return read;
}

async function loadDexContexts(dex: string, coins: Set<string>) {
  const request = { type: 'metaAndAssetCtxs' as const, ...(dex && { dex }) };
  try {
    const contexts = readDexContexts(await readSocketInfo(request, 'loadDexContexts'));
    if (contexts) snapshotsByDex.set(dex, { at: Date.now(), contexts });

    // A shared DEX response must cover each requested coin. A stream update may have arrived in the meantime.
    if ([...coins].every((coin) => streamedContexts.get(coin)?.markPx || contexts?.get(coin)?.markPx)) return;

    const response = await postHyperliquidInfo(request, { caller: 'loadDexContexts', isStreamFallback: true });
    const fallback = readDexContexts(response);
    if (fallback) snapshotsByDex.set(dex, { at: Date.now(), contexts: fallback, isHttp: true });
  } catch (err) {
    logDebugError('hyperliquidMarketData', err);
  }
}

function readDexContexts(response: unknown) {
  const [meta, ctxs] = Array.isArray(response) ? response as unknown[] : [];
  const universe = (meta as { universe?: unknown } | undefined)?.universe;
  if (!Array.isArray(universe) || !Array.isArray(ctxs) || universe.length !== ctxs.length) return;

  const contexts = new Map<string, MarketContext>();
  universe.forEach((entry, index) => {
    const name = (entry as { name?: unknown } | undefined)?.name;
    if (typeof name === 'string') contexts.set(name, readMarketContext(ctxs[index]));
  });
  return [...contexts.values()].some(({ markPx }) => markPx) ? contexts : undefined;
}

async function publish(changedCoins: Set<string>) {
  let catalogue;
  try {
    catalogue = await getPerpsAssets();
  } catch (err) {
    logDebugError('hyperliquidMarketData', err);
    // A later message publishes them, unless the stream dropped meanwhile
    if (streamedContexts.size) {
      catalogueRetryAt = Date.now() + CATALOGUE_RETRY_DELAY;
      for (const coin of changedCoins) unpublishedCoins.add(coin);
    }
    return;
  }

  if (!streamedContexts.size) return;

  const assets = catalogue.assetsByChain.hyperliquid ?? [];
  // A market or a dex listed since the watch started streams from now on
  coinsByDex = indexCoinsByDex(assets);
  subscribeNewDexes();

  const prices: ApiUpdatePerpsPrices['prices'] = {};
  for (const asset of assets) {
    if (!changedCoins.has(asset.name) || !streamedContexts.has(asset.name)) continue;
    publishedAssets.set(asset.id, asset);
    const context = getPerpsLiveContext(withHyperliquidMarketData(asset));
    if (!streamedContexts.get(asset.name)?.markPx) context.isFallbackMark = true;
    prices[asset.id] = context;
  }

  const movers = catalogue.sections?.find(({ id }) => id === 'movers');
  for (const { id, dailyCloses } of movers?.assets ?? []) {
    const context = prices[id];
    if (context && dailyCloses) context.sparkline = buildPerpsSparkline(dailyCloses, context.markPx);
  }

  if (Object.keys(prices).length) onUpdate?.({ type: 'updatePerpsPrices', prices });
}

/** The fields of a reported context that hold valid values. `midPx` is null for a market without a two-sided book. */
function readMarketContext(raw: unknown): MarketContext {
  const value = (raw ?? {}) as Record<string, unknown>;
  const context: MarketContext = {};

  if (isPositiveDecimal(value.markPx)) context.markPx = value.markPx;
  // eslint-disable-next-line no-null/no-null -- The context of a market without a two-sided book has a null mid
  if (value.midPx === null || isPositiveDecimal(value.midPx)) context.midPx = value.midPx;
  if (isSignedDecimal(value.funding)) context.funding = value.funding;
  if (isSignedDecimal(value.premium)) context.premium = value.premium;
  if (isUnsignedDecimal(value.openInterest)) context.openInterest = value.openInterest;
  if (isUnsignedDecimal(value.prevDayPx)) context.prevDayPx = value.prevDayPx;
  if (isUnsignedDecimal(value.dayNtlVlm)) context.dayNtlVlm = value.dayNtlVlm;
  if (isUnsignedDecimal(value.dayBaseVlm)) context.dayBaseVlm = value.dayBaseVlm;
  if (isUnsignedDecimal(value.oraclePx)) context.oraclePx = value.oraclePx;
  const { impactPxs } = value;
  const isImpactPair = Array.isArray(impactPxs) && impactPxs.length === 2 && impactPxs.every(isPositiveDecimal);
  // eslint-disable-next-line no-null/no-null -- A market without depth on a side has null impact prices
  if (impactPxs === null || isImpactPair) {
    context.impactPxs = impactPxs as ApiPerpsAssetContext['impactPxs'];
  }

  return context;
}

function isSignedDecimal(value: unknown): value is string {
  return typeof value === 'string' && SIGNED_DECIMAL.test(value);
}

function isUnsignedDecimal(value: unknown): value is string {
  return typeof value === 'string' && UNSIGNED_DECIMAL.test(value);
}

const CHART_PERIODS: Record<ApiPriceHistoryPeriod, [string, number]> = {
  '1D': ['5m', DAY],
  '7D': ['1h', 7 * DAY],
  '1M': ['4h', 30 * DAY],
  '3M': ['1d', 90 * DAY],
  '1Y': ['1d', YEAR],
  ALL: ['1d', 10 * YEAR],
};
const charts = new Map<string, { expiresAt: number; points: Promise<ApiHistoryList> }>();

async function fetchCandles(coin: string, interval: string, startTime: number, endTime: number) {
  const request = {
    type: 'candleSnapshot' as const,
    req: { coin, interval, startTime, endTime },
  };
  const response = await readSocketInfo(request, 'readCandles')
    ?? await postHyperliquidInfo(request, { source: 'public', caller: 'readCandles', isStreamFallback: true });
  return readHyperliquidRecords(response);
}

async function readCandles(coin: string, interval: string, windowMs: number): Promise<ApiHistoryList> {
  const endTime = Date.now();
  const candles = await fetchCandles(coin, interval, endTime - windowMs, endTime);
  const points: ApiHistoryList = [];
  for (const { t, c } of candles) {
    if (typeof t !== 'number' || !Number.isSafeInteger(t) || t < SECOND || !isPositiveDecimal(c)) continue;
    const price = Number(c);
    if (Number.isFinite(price) && price > 0) points.push([Math.floor(t / SECOND), price]);
  }
  if (!points.length && candles.length) throw new Error('PerpsIncompleteData');
  return points.sort(([a], [b]) => a - b);
}

const REPLAY_INTERVALS: [string, number][] = [
  ['1m', MINUTE], ['5m', 5 * MINUTE], ['15m', 15 * MINUTE], ['1h', HOUR], ['4h', 4 * HOUR], ['1d', DAY],
];
const REPLAY_LEAD = 12;
const REPLAY_REVEAL = 6;
const MAX_REPLAY_STEPS = 300;
const CANDLE_RETENTION = 5000;

/** Choose the finest interval that fits both the position and the venue's rolling candle history. */
export async function getHyperliquidTradeReplay(fill: ApiPerpsFill): Promise<ApiPerpsFillReplay | undefined> {
  const now = Date.now();
  const { coin, time, positionOpenedAt } = fill;
  if (!fill.assetId || !coin || fill.status === 'failed' || !isPositiveDecimal(fill.px)
    || !Number.isSafeInteger(time) || time <= 0 || time > now) return undefined;
  const start = positionOpenedAt ?? time;
  if (!Number.isSafeInteger(start) || start <= 0 || start > time) throw new Error('PerpsIncompleteData');

  const period = REPLAY_INTERVALS.find(([, step]) => (
    time - start <= MAX_REPLAY_STEPS * step && now - start < (CANDLE_RETENTION - REPLAY_LEAD - 1) * step
  ));
  if (!period) return undefined;
  const [interval, intervalMs] = period;
  const startTime = Math.floor(start / intervalMs) * intervalMs - REPLAY_LEAD * intervalMs;
  const stop = Math.floor(time / intervalMs) * intervalMs;
  const endTime = Math.min(Math.floor(now / intervalMs) * intervalMs, stop + REPLAY_REVEAL * intervalMs);
  const rows = await fetchCandles(coin, interval, startTime, endTime - 1);
  const before: ApiPerpsReplayCandle[] = [];
  const reveal: ApiPerpsReplayCandle[] = [];
  const seen = new Set<number>();
  for (const { t, T, s, i, o, h, l, c } of rows) {
    if (typeof t !== 'number' || !Number.isSafeInteger(t)) throw new Error('PerpsIncompleteData');
    if (t < startTime || t >= endTime) continue;
    if (s !== coin || i !== interval || t % intervalMs || T !== t + intervalMs - 1 || seen.has(t)
      || !isPositiveDecimal(o) || !isPositiveDecimal(h) || !isPositiveDecimal(l) || !isPositiveDecimal(c)
      || Big(l).gt(o) || Big(l).gt(c) || Big(h).lt(o) || Big(h).lt(c)) throw new Error('PerpsIncompleteData');
    seen.add(t);
    // Even the high and low of the trade's own candle can give away what happened after the fill.
    const target = t < stop ? before : reveal;
    target.push({ time: t, open: o, high: h, low: l, close: c });
  }
  if (!before.length) return undefined;
  before.sort((a, b) => a.time - b.time);
  reveal.sort((a, b) => a.time - b.time);
  return { fill, intervalMs, before, reveal };
}

export function getHyperliquidChart(coin: string, period: ApiPriceHistoryPeriod) {
  if (!Object.hasOwn(CHART_PERIODS, period)) throw new Error('PerpsMarketUnavailable');
  const now = Date.now();
  for (const [key, chart] of charts) {
    if (chart.expiresAt <= now) charts.delete(key);
  }

  const key = `${coin}:${period}`;
  const cached = charts.get(key);
  if (cached) return cached.points;

  const points = readCandles(coin, ...CHART_PERIODS[period]).catch((err: unknown) => {
    if (charts.get(key)?.points === points) charts.delete(key);
    throw err;
  });
  charts.set(key, { expiresAt: now + MINUTE, points });
  return points;
}
