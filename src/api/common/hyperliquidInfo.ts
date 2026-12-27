import { parseJsonWithBigInts } from '@solana/rpc-spec-types';

import { APP_ENV, BRILLIANT_API_BASE_URL, HYPERLIQUID_INFO_URL, IS_STAGING } from '../../config';
import { mergeAbortSignalsWithTimeout } from '../../util/abortSignal';
import { fetchJson, handleFetchErrors } from '../../util/fetch';
import { logDebug } from '../../util/logs';
import { withTimeout } from '../../util/schedulers';
import { ApiServerError } from '../errors';
import { getBackendHeaders } from './backend';
import { getBackendHold } from './backendHold';
import {
  getHyperliquidSocketInfoPosts, isPositiveDecimal, readSocketInfo, readSocketUserAbstraction,
} from './hyperliquidSocket';

const NODE_INFO_TYPES = new Set<unknown>([
  'clearinghouseState', 'spotClearinghouseState', 'meta', 'userAbstraction', 'frontendOpenOrders',
]);
/**
 * Wallet history the backend serves from hl-data. Only the staging backend has the route; the production one still
 * refuses these types with 422, so only staging and development builds ask the backend for them.
 */
const BACKEND_HISTORY_TYPES = new Set<unknown>(IS_STAGING || APP_ENV === 'development'
  ? ['userFills', 'userFillsByTime', 'userNonFundingLedgerUpdates']
  : []);
const HYPERLIQUID_INFO_TIMEOUT_MS = 10_000;

// https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits
const LIGHT_INFO_TYPES = new Set<unknown>(['allMids', 'clearinghouseState', 'spotClearinghouseState']);
const PAGED_INFO_TYPES = new Set<unknown>([
  'userFills', 'userFillsByTime', 'userNonFundingLedgerUpdates', 'candleSnapshot',
]);

// The log buffer folds and evicts entries. Count attempts at the transport boundary for the entire SDK session.
const publicAttempts = new Map<string, number>();
const backendAttempts = new Map<string, number>();
let publicBaseWeight = 0;

function summarizeInfoRequests(requests: ReadonlyMap<string, number>) {
  let total = 0;
  const byCaller = new Map<string, number>();
  const byType = new Map<string, number>();
  for (const [key, count] of requests) {
    const [caller, type] = key.split(':');
    total += count;
    byCaller.set(caller, (byCaller.get(caller) ?? 0) + count);
    byType.set(type, (byType.get(type) ?? 0) + count);
  }
  return {
    total, byCaller: Object.fromEntries(byCaller), byType: Object.fromEntries(byType),
    byCallerAndType: Object.fromEntries(requests),
  };
}

export function getHyperliquidInfoUsage() {
  const direct = summarizeInfoRequests(publicAttempts);
  const backend = summarizeInfoRequests(backendAttempts);
  const socket = summarizeInfoRequests(getHyperliquidSocketInfoPosts());
  return {
    publicRequests: direct.total, publicBaseWeight,
    publicByCaller: direct.byCaller, publicByType: direct.byType, publicByCallerAndType: direct.byCallerAndType,
    backendRequests: backend.total,
    backendByCaller: backend.byCaller, backendByType: backend.byType, backendByCallerAndType: backend.byCallerAndType,
    socketInfoPosts: socket.total,
    socketByCaller: socket.byCaller, socketByType: socket.byType, socketByCallerAndType: socket.byCallerAndType,
  };
}

export type HyperliquidInfoRead = {
  caller: string;
  source?: 'public';
  isStreamFallback?: boolean;
  signal?: AbortSignal;
};

/** The account feeds omit the account mode, fees and collateral token. Ask the same socket for those. */
export async function postHyperliquidInfo(
  body: Record<string, unknown>, { caller, source, isStreamFallback, signal: requestSignal }: HyperliquidInfoRead,
): Promise<unknown> {
  const { type, user, builder, dex } = body;
  let reason = isStreamFallback ? 'stream-unavailable' : source ? 'explicit' : 'unsupported';
  if (type === 'userAbstraction' && typeof user === 'string') {
    const mode = await readSocketUserAbstraction(user, caller);
    if (mode !== undefined) return mode;
    reason = 'socket-fallback';
  } else if (type === 'maxBuilderFee' && typeof user === 'string' && typeof builder === 'string') {
    const fee = await readSocketInfo({ type, user, builder }, caller);
    if (typeof fee === 'number' && Number.isSafeInteger(fee) && fee >= 0) return fee;
    reason = 'socket-fallback';
  } else if (type === 'userFees' && typeof user === 'string') {
    const fees = await readSocketInfo({ type, user }, caller);
    if (readHyperliquidUserFees(fees)) return fees;
    reason = 'socket-fallback';
  } else if (type === 'preTransferCheck' && typeof user === 'string' && typeof body.source === 'string') {
    const check = await readSocketInfo({ type, user, source: body.source }, caller);
    if (check && typeof check === 'object' && 'fee' in check && isUsdcAmount(check.fee)) return check;
    reason = 'socket-fallback';
  } else if (type === 'meta' && typeof dex === 'string') {
    const meta = await readSocketInfo({ type, dex }, caller);
    if (meta && typeof meta === 'object' && 'collateralToken' in meta
      && isCollateralToken(meta.collateralToken)) return meta;
    reason = 'socket-fallback';
  }

  const init = {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    ...(requestSignal && { signal: requestSignal }),
  };
  const method = typeof type === 'string' ? type : 'unknown';
  const key = `${caller}:${method}`;
  const isHistoryRead = !source && BACKEND_HISTORY_TYPES.has(body.type);
  const isBackendRead = isHistoryRead || (!source && NODE_INFO_TYPES.has(body.type));
  if (isBackendRead) {
    await getBackendHold();
    const backendInit = { ...init, headers: { ...init.headers, ...getBackendHeaders() } };
    const { signal, cleanup } = mergeAbortSignalsWithTimeout(HYPERLIQUID_INFO_TIMEOUT_MS, requestSignal);
    try {
      backendAttempts.set(key, (backendAttempts.get(key) ?? 0) + 1);
      const response = await fetch(`${BRILLIANT_API_BASE_URL}/hyperliquid/info`, { ...backendInit, signal });
      // A 503 is the backend's signal to read the public API. For history so is a 422 from a backend without its route.
      if (response.status !== 503 && !(isHistoryRead && response.status === 422)) {
        await handleFetchErrors(response);
        if (body.type === 'frontendOpenOrders') return parseJsonWithBigInts(await response.text());
        return await response.json() as unknown;
      }
      reason = `backend-${response.status}`;
      void response.body?.cancel().catch(() => undefined);
    } catch (err) {
      const isNetworkFailure = err instanceof TypeError || (err instanceof DOMException
        && ['NetworkError', 'TimeoutError', 'AbortError'].includes(err.name));
      if (!isNetworkFailure) throw err;
      reason = signal.aborted || err.name === 'TimeoutError' ? 'backend-timeout' : 'backend-network';
    } finally {
      cleanup();
    }
  }

  const weight = LIGHT_INFO_TYPES.has(type) ? 2 : 20;
  let attempts = 0;
  const options = {
    timeouts: HYPERLIQUID_INFO_TIMEOUT_MS,
    ...(isBackendRead && { retries: 1 }),
    onAttempt: (attempt: number) => {
      attempts = attempt;
      publicAttempts.set(key, (publicAttempts.get(key) ?? 0) + 1);
      publicBaseWeight += weight;
    },
  };
  let result: unknown;
  let status: number | 'ok' | 'error' = 'ok';
  try {
    if (body.type === 'frontendOpenOrders') {
      const text = await fetchJson(HYPERLIQUID_INFO_URL, undefined, init, { ...options, shouldReturnText: true });
      result = parseJsonWithBigInts(text);
    } else {
      result = await fetchJson(HYPERLIQUID_INFO_URL, undefined, init, options);
    }
    return result;
  } catch (err) {
    status = err instanceof ApiServerError && err.statusCode !== undefined ? err.statusCode : 'error';
    throw err;
  } finally {
    // An open circuit rejects before the first attempt and consumes no public API quota
    if (attempts) {
      // Only include safe metadata. History and candles also incur a charge for the returned items.
      logDebug('Hyperliquid public /info', {
        caller, type: method, reason, attempts, status,
        baseWeight: attempts * weight,
        ...(typeof dex === 'string' && /^[a-z0-9]{1,12}$/iu.test(dex) && { dex }),
        ...(PAGED_INFO_TYPES.has(type) && Array.isArray(result) && { items: result.length }),
      });
    }
  }
}

export async function readPublicDexNames(read: HyperliquidInfoRead): Promise<string[]> {
  const request = { type: 'perpDexs' as const };
  const books = await readSocketInfo(request, read.caller);
  if (books !== undefined) {
    try {
      return parseDexNames(books);
    } catch {
      // A malformed list cannot establish coverage for a Unified switch
    }
  }
  return parseDexNames(await postHyperliquidInfo(request, read));
}

function parseDexNames(books: unknown) {
  if (!Array.isArray(books) || books[0] !== null) throw new Error('PerpsIncompleteData'); // eslint-disable-line no-null/no-null
  const dexes = ['', ...books.slice(1).map((book: unknown) => {
    if (!book || typeof book !== 'object' || !('name' in book) || typeof book.name !== 'string'
      || !book.name || book.name.trim() !== book.name) {
      throw new Error('PerpsIncompleteData');
    }
    return book.name;
  })];
  if (new Set(dexes).size !== dexes.length) throw new Error('PerpsIncompleteData');
  return dexes;
}

const PERPS_LIVE_MID_TIMEOUT_MS = 3_000;

/**
 * The book's live mid of `coin`, which the backend's build also reads; its asset catalogue lags it by up to a minute.
 * Absent when the read fails or takes longer than a few seconds.
 */
export async function readPerpsLiveMid(dex: string, coin: string): Promise<string | undefined> {
  const request = { type: 'allMids' as const, ...(dex && { dex }) };
  // Reserve two seconds for HTTP if the socket stalls. An unavailable socket leaves the entire budget.
  const deadline = Date.now() + PERPS_LIVE_MID_TIMEOUT_MS;
  const live = readMid(await readSocketInfo(request, 'readPerpsLiveMid', 1000), coin);
  if (live) return live;

  const remaining = deadline - Date.now();
  if (remaining <= 0) return undefined;
  const controller = new AbortController();
  const fallback = postHyperliquidInfo(request, {
    caller: 'readPerpsLiveMid', isStreamFallback: true, signal: controller.signal,
  });
  const mids = await withTimeout(fallback, remaining, undefined, () => controller.abort());
  return readMid(mids, coin);
}

function readMid(mids: unknown, coin: string) {
  const mid = mids && typeof mids === 'object' ? (mids as Record<string, unknown>)[coin] : undefined;
  return isPositiveDecimal(mid) ? mid : undefined;
}

/** USDC with up to 6 decimal places, trailing zeros removed. Non-positive amounts are `0`. */
export function formatHyperliquidUsdcAmount(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '0';

  const micros = Math.round(amount * 1_000_000);
  const whole = Math.floor(micros / 1_000_000);
  const frac = micros % 1_000_000;
  if (frac === 0) return String(whole);

  const fracStr = String(frac).padStart(6, '0').replace(/0+$/, '');
  return `${whole}.${fracStr}`;
}

export function readHyperliquidUserFees(fees: unknown) {
  if (!fees || typeof fees !== 'object') return undefined;
  const { userCrossRate, activeReferralDiscount } = fees as Record<string, unknown>;
  const isRate = (value: unknown): value is string => typeof value === 'string'
    && /^(?:0(?:\.\d{1,18})?|1(?:\.0{1,18})?)$/u.test(value);
  if (!isRate(userCrossRate) || !isRate(activeReferralDiscount)) return undefined;
  return { userCrossRate, activeReferralDiscount };
}

export function isCollateralToken(token: unknown): token is number {
  return typeof token === 'number' && Number.isSafeInteger(token) && token >= 0;
}

export function isUsdcAmount(value: unknown): value is string {
  return typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value));
}

export function parseHyperliquidUsdcAmount(amount: string | undefined): number {
  const value = Number.parseFloat(amount ?? '0');
  return Number.isFinite(value) ? value : 0;
}

/** Signed decimal for a fill or a ledger amount. Non-positive magnitudes stay `0`. */
export function formatHyperliquidDecimal(amount: number): string | undefined {
  if (!Number.isFinite(amount)) return undefined;
  if (amount === 0) return '0';

  const sign = amount < 0 ? '-' : '';
  const body = formatHyperliquidUsdcAmount(Math.abs(amount));
  return body === '0' ? '0' : `${sign}${body}`;
}

export function readHyperliquidRecords(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) throw new Error('PerpsIncompleteData');

  return value.map((item) => {
    if (!item || typeof item !== 'object') throw new Error('PerpsIncompleteData');
    return item as Record<string, unknown>;
  });
}
