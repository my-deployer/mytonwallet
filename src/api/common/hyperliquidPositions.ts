import type { ApiPerpsClearinghouseState, ApiPerpsGetAssetsResult, ApiPerpsPosition } from '../types';
import type { HyperliquidInfoRead } from './hyperliquidInfo';

import { Big } from '../../lib/big.js';
import { logDebugError } from '../../util/logs';
import {
  beginHyperliquidAccountRead, getHyperliquidAccountFrames, isHyperliquidSpotState, refreshHyperliquidDexNames,
} from './hyperliquidAccountStream';
import {
  formatHyperliquidUsdcAmount,
  isCollateralToken,
  isUsdcAmount,
  parseHyperliquidUsdcAmount,
  postHyperliquidInfo,
} from './hyperliquidInfo';
import { readSocketInfo } from './hyperliquidSocket';
import { getPerpsTradingAssets } from './perpsAssets';

/** HyperCore spot token index of USDC. A perps book margined in USDC reports this `collateralToken`. */
const USDC_COLLATERAL_TOKEN = 0;
/** System address a `sendToEvmWithData` sends USDC to. `preTransferCheck` addresses it as `user`. */
const USDC_SYSTEM_ADDRESS = '0x2000000000000000000000000000000000000000';
const DEX_COLLATERAL_TTL_MS = 60 * 60 * 1000;
const FIRST_TRANSFER_FEE_LIMIT = 1000;

type BookCollateral = { token: number; expiresAt: number };

const publicCollateralByDex = new Map<string, BookCollateral>();
const collateralByDex = new Map<string, BookCollateral>();
/** The first-transfer fee already read for an address. A later position read uses it. */
const firstTransferFeeByAddress = new Map<string, Promise<string>>();
/** The dex clearinghouses already being read for an address. A second position read waits for them. */
const dexBooksByAddress = new Map<string, Promise<HyperliquidDexBooks>>();

export type HyperliquidDexBooks = {
  dexes: string[];
  states: unknown[];
  usdcBooks: Set<string>;
  finishRefresh?: NoneToVoidFunction;
};

export function resetHyperliquidPositionsCacheForTests() {
  publicCollateralByDex.clear();
  collateralByDex.clear();
  firstTransferFeeByAddress.clear();
  dexBooksByAddress.clear();
}

type MarginSummary = ApiPerpsClearinghouseState['marginSummary'];

type ClearinghouseBook = {
  dex: string;
  isUsdcBook: boolean;
  state: {
    assetPositions: ApiPerpsClearinghouseState['assetPositions'];
    crossMaintenanceMarginUsed: string;
    crossMarginSummary: MarginSummary;
    marginSummary: MarginSummary;
    time: number;
    withdrawable: string;
  };
};

/**
 * One account's positions, in the shape `/perps/positions` returns for a chain.
 * `books` is every catalogue book, native first when it was read.
 */
export function buildHyperliquidPositions(params: {
  address: string;
  books: ClearinghouseBook[];
  spot: unknown;
  abstraction: unknown;
  firstTransferFeeUsdc?: string;
}): ApiPerpsClearinghouseState {
  if (!params.books.length) throw new Error('PerpsIncompleteData');

  const native = params.books.find((book) => book.dex === '') ?? params.books[0];
  const spotClearinghouse = readSpotClearinghouse(params.spot);
  const abstractionMode = readAbstractionMode(params.abstraction);
  const spotUsdcTotal = readSpotUsdcTotal(spotClearinghouse);
  const spotUsdcAvailable = readSpotUsdcAvailable(spotClearinghouse) ?? '0';

  return {
    address: params.address,
    ...native.state,
    assetPositions: params.books.flatMap((book) => book.state.assetPositions),
    spotClearinghouse,
    spotUsdcTotal,
    spotUsdcAvailable,
    abstractionMode,
    canSwitchToUnified: abstractionMode === 'default' && getUnifiedSwitchEligibility(params.books),
    firstTransferFeeUsdc: params.firstTransferFeeUsdc,
    spendableUsdcByDex: Object.fromEntries(params.books.map((book) => [
      book.dex,
      formatHyperliquidUsdcAmount(resolveSpendableUsdc({
        abstractionMode,
        isUsdcBook: book.isUsdcBook,
        withdrawableUsdc: book.state.withdrawable,
        spotUsdcAvailable,
      })),
    ])),
  };
}

function getUnifiedSwitchEligibility(books: ClearinghouseBook[]) {
  for (const { dex, state } of books) {
    if (state.assetPositions.length) return false;
    if (!dex) continue;
    for (const amount of [state.withdrawable, state.marginSummary.accountValue]) {
      const value = Number(amount);
      if (!amount.trim() || !Number.isFinite(value)) return undefined;
      if (value > 0) return false;
    }
  }
  return true;
}

/** Review starts a new read, even while a display preview is still waiting for its DEX books. */
export function invalidateHyperliquidDexBooks(address: string) {
  dexBooksByAddress.delete(address.toLowerCase());
}

/**
 * Clearinghouse of every catalogue dex for one address.
 * Overlapping position reads share this and pass the result into `fetchHyperliquidPositions`.
 * A read that starts after this one has answered asks again.
 */
export function loadHyperliquidDexBooks(address: string, read: HyperliquidInfoRead): Promise<HyperliquidDexBooks> {
  if (read.source) return readDexBooks(address, read);
  const key = address.toLowerCase();
  const current = dexBooksByAddress.get(key);
  if (current) return current;

  const request = readDexBooks(address, read).finally(() => {
    if (dexBooksByAddress.get(key) === request) dexBooksByAddress.delete(key);
  });
  dexBooksByAddress.set(key, request);
  return request;
}

async function readDexBooks(address: string, read: HyperliquidInfoRead): Promise<HyperliquidDexBooks> {
  const refresh = beginHyperliquidAccountRead(address);
  const dexes = read.source
    ? await refreshHyperliquidDexNames(address, read)
    : listPerpsDexes(await getPerpsTradingAssets());
  if (!dexes) throw new Error('PerpsIncompleteData');

  async function readBook(dex: string) {
    if (dex || !refresh) return postHyperliquidInfo(clearinghouseBody(address, dex), read);
    const book = await readPublicBook(address, dex, read.caller);
    // A slow or failed read of another book must not hold back the account feed
    refresh.setExchangeTime(readClearinghouseState(book).time);
    return book;
  }

  const [states, usdcBooks] = await Promise.all([
    Promise.all(dexes.map(readBook)),
    readUsdcBooks(dexes, read),
  ]);
  return { dexes, states, usdcBooks, finishRefresh: refresh?.finish };
}

// The wallet node can lag by three seconds. Only the venue can supply the post-trade time for the account feed.
async function readPublicBook(address: string, dex: string, caller: string) {
  const request = clearinghouseBody(address, dex);
  const book = await readSocketInfo(request, caller);
  if (book !== undefined) {
    try {
      const state = readClearinghouseState(book);
      if (state.time > 0 && isUsdcAmount(state.withdrawable)) return book;
    } catch {
      // An incomplete socket response needs the same independent HTTP read as a disconnected socket.
    }
  }
  const fallback = await postHyperliquidInfo(request, { source: 'public', caller, isStreamFallback: true });
  const state = readClearinghouseState(fallback);
  if (state.time <= 0 || !isUsdcAmount(state.withdrawable)) throw new Error('PerpsIncompleteData');
  return fallback;
}

async function readPublicSpot(address: string, caller: string) {
  const request = { type: 'spotClearinghouseState' as const, user: address };
  const spot = await readSocketInfo(request, caller);
  if (isHyperliquidSpotState(spot)) return spot;
  const fallback = await postHyperliquidInfo(request, { source: 'public', caller, isStreamFallback: true });
  if (!isHyperliquidSpotState(fallback)) throw new Error('PerpsIncompleteData');
  return fallback;
}

/** Only a reviewed Unified switch can affect books other than the order's own. Never cache a partial portfolio. */
export async function readHyperliquidSubmission(address: string, dex: string, switchesToUnified = false) {
  const read = { caller: 'perpsExecuteReviewedOrder', source: 'public' } as const;
  const dexes = switchesToUnified ? await refreshHyperliquidDexNames(address, read) : [dex];
  if (!dexes.includes(dex)) throw new Error('PerpsIncompleteData');
  const [states, spot, abstraction, usdcBooks] = await Promise.all([
    Promise.all(dexes.map((name) => readPublicBook(address, name, read.caller))),
    readPublicSpot(address, read.caller),
    postHyperliquidInfo({ type: 'userAbstraction', user: address }, read),
    readUsdcBooks([dex], { caller: read.caller }),
  ]);
  const snapshot = await resolveHyperliquidPositions(address, { dexes, states, usdcBooks }, spot, abstraction);
  if (!switchesToUnified) snapshot.canSwitchToUnified = false;
  return snapshot;
}

/** Only native perps and free spot USDC can fund a withdrawal. Recheck the fee with those balances. */
export async function fetchHyperliquidWithdrawalState(address: string) {
  const read: HyperliquidInfoRead = { caller: 'fetchHyperliquidWithdrawalState', source: 'public' };
  const [native, spot] = await Promise.all([
    postHyperliquidInfo(clearinghouseBody(address, ''), read),
    postHyperliquidInfo({ type: 'spotClearinghouseState', user: address }, read),
  ]);
  const { withdrawable } = readClearinghouseState(native);
  const spotUsdcAvailable = readSpotUsdcAvailable(readSpotClearinghouse(spot));
  if (!isUsdcAmount(withdrawable) || spotUsdcAvailable === undefined) throw new Error('PerpsIncompleteData');

  // The next position snapshot must use the same fee as the withdrawal review
  invalidateFirstTransferFee(address);
  const holdsFunds = Number(withdrawable) > 0 || Number(spotUsdcAvailable) > 0;
  const firstTransferFeeUsdc = await readFirstTransferFeeUsdc(address, holdsFunds);
  return { withdrawable, spotUsdcAvailable, firstTransferFeeUsdc };
}

/** Spot, abstraction mode and the first-transfer fee. The dex books are the ones already read for this address. */
export async function fetchHyperliquidPositions(
  address: string,
  dexBooks: HyperliquidDexBooks,
  read: HyperliquidInfoRead,
): Promise<ApiPerpsClearinghouseState> {
  const [spot, abstraction] = await Promise.all([
    postHyperliquidInfo({ type: 'spotClearinghouseState', user: address }, read),
    postHyperliquidInfo({ type: 'userAbstraction', user: address }, read),
  ]);
  const positions = await resolveHyperliquidPositions(address, dexBooks, spot, abstraction);
  // Until a read succeeds in full, its retry must not take the native book from the lagging wallet node
  dexBooks.finishRefresh?.();
  return positions;
}

/** Orders check every streamed book. A position outside the catalogue can prevent a switch to Unified. */
export async function readStreamedHyperliquidPositions(address: string, order?: 'review' | 'allDexsReview') {
  const initial = getHyperliquidAccountFrames(address, Boolean(order));
  if (!initial) return undefined;
  try {
    const listed = listPerpsDexes(await getPerpsTradingAssets());
    const frames = order && !initial.isCurrent() ? getHyperliquidAccountFrames(address, true) : initial;
    if (!frames?.isCurrent() || listed?.some((dex) => !frames.books.has(dex))) return undefined;
    const dexes = order ? [...frames.books.keys()] : listed;
    if (!dexes) return undefined;
    const mode = frames.readMode();
    const caller = 'readStreamedHyperliquidPositions';
    // The first push can omit a DEX that the wallet does not list. Read only the missing books.
    let missing: string[] = [];
    if (order === 'allDexsReview' && readAbstractionMode(await mode) === 'default') {
      missing = (await frames.readDexNames()).filter((dex) => !frames.books.has(dex));
    }
    const allDexes = missing.length ? [...dexes, ...missing] : dexes;
    const [abstraction, usdcBooks, extraStates] = await Promise.all([
      mode, readUsdcBooks(allDexes, { caller }),
      Promise.all(missing.map((dex) => readPublicBook(address, dex, caller))),
    ]);
    // A new push can arrive while the first-transfer fee is in flight. Rebuild once with the cached fee.
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = order ? getHyperliquidAccountFrames(address, true) : frames;
      if (!current?.isCurrent(mode) || (order && current.books.size !== dexes.length)) return undefined;
      const snapshot = await resolveHyperliquidPositions(address, {
        dexes: allDexes,
        states: dexes.map((dex) => current.books.get(dex)).concat(extraStates),
        usdcBooks,
      }, current.spot, abstraction);
      if (current.isCurrent(mode)) return snapshot;
      if (!order) return undefined;
    }
    return undefined;
  } catch (err) {
    logDebugError('readStreamedHyperliquidPositions', err);
    return undefined;
  }
}

async function resolveHyperliquidPositions(
  address: string, dexBooks: HyperliquidDexBooks, spot: unknown, abstraction: unknown,
) {
  const books = dexBooks.dexes.map((dex, index) => ({
    dex,
    isUsdcBook: dexBooks.usdcBooks.has(dex),
    state: readClearinghouseState(dexBooks.states[index]),
  }));
  const holdsFunds = accountHoldsFunds(books, spot);

  return buildHyperliquidPositions({
    address,
    books,
    spot,
    abstraction,
    firstTransferFeeUsdc: await readFirstTransferFeeUsdc(address, holdsFunds).catch((err: unknown) => {
      logDebugError('readFirstTransferFeeUsdc', err);
      return undefined;
    }),
  });
}

function listPerpsDexes(assets: ApiPerpsGetAssetsResult): string[] | undefined {
  const markets = assets.assetsByChain.hyperliquid;
  // Only an explicit list tells us which books the portfolio must cover beyond the native one
  if (!markets) return undefined;
  const dexes = new Set(markets.map((asset) => asset.dex));
  dexes.add('');
  return [...dexes].sort((left, right) => left.localeCompare(right));
}

function clearinghouseBody(address: string, dex: string) {
  return { type: 'clearinghouseState' as const, user: address, ...(dex && { dex }) };
}

/** The native book is always USDC. A HIP-3 book is USDC when its meta says so, and is remembered for an hour. */
async function readUsdcBooks(dexes: string[], read: HyperliquidInfoRead): Promise<Set<string>> {
  const cache = read.source ? publicCollateralByDex : collateralByDex;
  const now = Date.now();
  const missing = dexes.filter((dex) => {
    if (dex === '') return false;
    const cached = cache.get(dex);
    return !cached || cached.expiresAt <= now;
  });

  await Promise.all(missing.map(async (dex) => {
    try {
      const meta = await postHyperliquidInfo({ type: 'meta', dex }, read);
      const token = meta && typeof meta === 'object'
        ? (meta as Record<string, unknown>).collateralToken
        : undefined;
      if (isCollateralToken(token)) {
        cache.set(dex, { token, expiresAt: Date.now() + DEX_COLLATERAL_TTL_MS });
      }
    } catch (err) {
      logDebugError('hyperliquidDexMeta', err);
    }
  }));

  const usdc = new Set<string>();
  if (dexes.includes('')) usdc.add('');
  const freshAt = Date.now();
  for (const dex of dexes) {
    const cached = cache.get(dex);
    if (cached && cached.expiresAt > freshAt && cached.token === USDC_COLLATERAL_TOKEN) usdc.add(dex);
  }
  return usdc;
}

function accountHoldsFunds(books: Array<{ state: ClearinghouseBook['state'] }>, spot: unknown): boolean {
  const spotTotal = parseHyperliquidUsdcAmount(readSpotUsdcTotal(readSpotClearinghouse(spot)));
  return spotTotal > 0 || books.some((book) => (
    parseHyperliquidUsdcAmount(book.state.withdrawable) > 0 || book.state.assetPositions.length > 0
  ));
}

export function invalidateFirstTransferFee(address: string) {
  firstTransferFeeByAddress.delete(address.toLowerCase());
}

function readFirstTransferFeeUsdc(address: string, holdsFunds: boolean): Promise<string> {
  if (!holdsFunds) return Promise.resolve('0');

  const key = address.toLowerCase();
  const current = firstTransferFeeByAddress.get(key);
  if (current) return current;

  if (firstTransferFeeByAddress.size >= FIRST_TRANSFER_FEE_LIMIT) {
    const oldest = firstTransferFeeByAddress.keys().next().value;
    if (oldest !== undefined) firstTransferFeeByAddress.delete(oldest);
  }

  const request = readTransferFee(address).catch((err: unknown) => {
    if (firstTransferFeeByAddress.get(key) === request) firstTransferFeeByAddress.delete(key);
    throw err;
  });
  firstTransferFeeByAddress.set(key, request);
  return request;
}

async function readTransferFee(address: string): Promise<string> {
  const payload = await postHyperliquidInfo({
    type: 'preTransferCheck',
    user: USDC_SYSTEM_ADDRESS,
    source: address,
  }, { caller: 'readTransferFee' });
  const fee = payload && typeof payload === 'object' ? (payload as Record<string, unknown>).fee : undefined;
  if (!isUsdcAmount(fee)) throw new Error('PerpsIncompleteData');
  return formatHyperliquidUsdcAmount(Number(fee));
}

function readClearinghouseState(value: unknown): ClearinghouseBook['state'] {
  if (!value || typeof value !== 'object') throw new Error('PerpsIncompleteData');
  const state = value as Record<string, unknown>;
  if (!Array.isArray(state.assetPositions)) throw new Error('PerpsIncompleteData');
  if (typeof state.time !== 'number' || !Number.isFinite(state.time)) throw new Error('PerpsIncompleteData');

  return {
    assetPositions: state.assetPositions.map(readAssetPosition),
    crossMaintenanceMarginUsed: readRequiredString(state.crossMaintenanceMarginUsed),
    crossMarginSummary: readMarginSummary(state.crossMarginSummary),
    marginSummary: readMarginSummary(state.marginSummary),
    time: state.time,
    withdrawable: readRequiredString(state.withdrawable),
  };
}

function readAssetPosition(value: unknown): ApiPerpsClearinghouseState['assetPositions'][number] {
  if (!value || typeof value !== 'object') throw new Error('PerpsIncompleteData');
  const entry = value as Record<string, unknown>;
  const position = entry.position;
  if (!position || typeof position !== 'object') throw new Error('PerpsIncompleteData');
  const raw = position as Record<string, unknown>;
  const leverage = raw.leverage;
  if (!leverage || typeof leverage !== 'object') throw new Error('PerpsIncompleteData');
  const leverageRecord = leverage as Record<string, unknown>;
  if (typeof leverageRecord.type !== 'string' || typeof leverageRecord.value !== 'number'
    || !Number.isFinite(leverageRecord.value)) {
    throw new Error('PerpsIncompleteData');
  }

  const mapped: ApiPerpsPosition = {
    coin: readRequiredString(raw.coin),
    entryPx: readNullableString(raw.entryPx),
    leverage: { type: leverageRecord.type, value: leverageRecord.value },
    liquidationPx: readNullableString(raw.liquidationPx),
    marginUsed: readRequiredString(raw.marginUsed),
    ...(typeof raw.maxLeverage === 'number' && { maxLeverage: raw.maxLeverage }),
    maxTradeSzs: readMaxTradeSzs(raw.maxTradeSzs),
    positionValue: readRequiredString(raw.positionValue),
    returnOnEquity: readRequiredString(raw.returnOnEquity),
    szi: readRequiredString(raw.szi),
    unrealizedPnl: readRequiredString(raw.unrealizedPnl),
  };
  const cumFunding = readCumFunding(raw.cumFunding);
  if (cumFunding) mapped.cumFunding = cumFunding;

  return {
    position: mapped,
    type: typeof entry.type === 'string' ? entry.type : 'oneWay',
  };
}

function readCumFunding(value: unknown): ApiPerpsPosition['cumFunding'] | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const funding = value as Record<string, unknown>;
  if (typeof funding.allTime !== 'string' || typeof funding.sinceChange !== 'string'
    || typeof funding.sinceOpen !== 'string') {
    return undefined;
  }
  return { allTime: funding.allTime, sinceChange: funding.sinceChange, sinceOpen: funding.sinceOpen };
}

function readMaxTradeSzs(value: unknown): [string, string] {
  if (Array.isArray(value) && typeof value[0] === 'string' && typeof value[1] === 'string') {
    return [value[0], value[1]];
  }
  return ['0', '0'];
}

function readMarginSummary(value: unknown): MarginSummary {
  if (!value || typeof value !== 'object') throw new Error('PerpsIncompleteData');
  const margin = value as Record<string, unknown>;
  return {
    accountValue: readRequiredString(margin.accountValue),
    totalMarginUsed: readRequiredString(margin.totalMarginUsed),
    totalNtlPos: readRequiredString(margin.totalNtlPos),
    totalRawUsd: readRequiredString(margin.totalRawUsd),
  };
}

function readSpotClearinghouse(value: unknown): NonNullable<ApiPerpsClearinghouseState['spotClearinghouse']> {
  if (!value || typeof value !== 'object') throw new Error('PerpsIncompleteData');
  const balances = (value as Record<string, unknown>).balances;
  if (!Array.isArray(balances)) throw new Error('PerpsIncompleteData');

  return {
    balances: balances.flatMap((balance) => {
      if (!balance || typeof balance !== 'object') return [];
      const record = balance as Record<string, unknown>;
      if (typeof record.coin !== 'string') return [];
      return [{
        coin: record.coin,
        ...(typeof record.total === 'string' ? { total: record.total } : {}),
        ...(typeof record.hold === 'string' ? { hold: record.hold } : {}),
      }];
    }),
  };
}

function readSpotUsdcTotal(spot: NonNullable<ApiPerpsClearinghouseState['spotClearinghouse']>): string {
  return spot.balances?.find((balance) => balance.coin === 'USDC')?.total ?? '0';
}

function readSpotUsdcAvailable(spot: NonNullable<ApiPerpsClearinghouseState['spotClearinghouse']>) {
  const usdc = spot.balances?.find((balance) => balance.coin === 'USDC');
  if (!usdc) return '0';
  if (!isUsdcAmount(usdc.total) || !isUsdcAmount(usdc.hold)) return undefined;
  const available = Big(usdc.total).minus(usdc.hold);
  return available.gt(0) ? available.round(6, Big.roundDown).toFixed() : '0';
}

export function readAbstractionMode(abstraction: unknown): string {
  if (typeof abstraction === 'string') return abstraction;
  if (abstraction && typeof abstraction === 'object') {
    const record = abstraction as Record<string, unknown>;
    if (typeof record.abstraction === 'string') return record.abstraction;
    if (typeof record.mode === 'string') return record.mode;
  }
  return '';
}

/**
 * USDC an order in one book can post without a wallet deposit.
 * Unified and portfolio-margin accounts trade from free spot USDC. Standard accounts use that book's withdrawable.
 */
function resolveSpendableUsdc(params: {
  abstractionMode: string;
  isUsdcBook: boolean;
  withdrawableUsdc: string;
  spotUsdcAvailable: string;
}): number {
  if (!params.isUsdcBook) return 0;
  if (params.abstractionMode === 'unifiedAccount' || params.abstractionMode === 'portfolioMargin') {
    return Math.max(0, parseHyperliquidUsdcAmount(params.spotUsdcAvailable));
  }
  if (params.abstractionMode === 'disabled' || params.abstractionMode === 'default') {
    return isUsdcAmount(params.withdrawableUsdc) ? Number(params.withdrawableUsdc) : 0;
  }
  return 0;
}

function readRequiredString(value: unknown): string {
  if (typeof value !== 'string') throw new Error('PerpsIncompleteData');
  return value;
}

function readNullableString(value: unknown): string | null {
  if (typeof value === 'string') return value;
  // Hyperliquid reports an unknown entry or liquidation price as JSON null.
  if (value === null) return null; // eslint-disable-line no-null/no-null
  throw new Error('PerpsIncompleteData');
}
