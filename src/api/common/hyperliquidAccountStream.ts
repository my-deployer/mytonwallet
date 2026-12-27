import type { HyperliquidInfoRead } from './hyperliquidInfo';
import type { HyperliquidMessage } from './hyperliquidSocket';

import { SEC } from '../constants';
import { isUsdcAmount, postHyperliquidInfo, readPublicDexNames } from './hyperliquidInfo';
import { subscribeHyperliquid } from './hyperliquidSocket';

// Both account feeds send full snapshots about every five seconds, including for an idle account.
const MAX_AGE = 20 * SEC;
// Orders allow at most two feed intervals, including time spent waiting for the account mode.
const ORDER_MAX_AGE = 10 * SEC;

type AccountStream = {
  address: string;
  books?: { value: Map<string, unknown>; receivedAt: number };
  dexes?: string[];
  reviewDexes?: Promise<string[]>;
  afterTrade?: { exchangeTime?: number; isReadComplete?: true };
  spot?: { value: object; receivedAt: number };
  mode?: { read: Promise<unknown>; requestedAt: number };
  unsubscribe: NoneToVoidFunction[];
};
let active: AccountStream | undefined;

export function watchHyperliquidAccount(address?: string, onFrames?: NoneToVoidFunction) {
  const user = address?.toLowerCase();
  if (active?.address === user) return;
  active?.unsubscribe.forEach((stop) => stop());
  active = undefined;
  if (!user) return;

  const stream: AccountStream = { address: user, unsubscribe: [] };
  active = stream;
  const listener = {
    onMessage({ channel, data }: HyperliquidMessage) {
      if (channel !== 'allDexsClearinghouseState' && channel !== 'spotState') return;
      if (!data || typeof data !== 'object' || !('user' in data)
        || typeof data.user !== 'string' || data.user.toLowerCase() !== user) return;

      const receivedAt = Date.now();
      if (channel === 'spotState') {
        // Spot has no exchange timestamp. After a trade, wait for a later book on this ordered socket first.
        if (stream.afterTrade && !stream.books) return;
        const spot = 'spotState' in data && data.spotState;
        stream.spot = undefined;
        if (isHyperliquidSpotState(spot)) stream.spot = { value: spot, receivedAt };
      } else {
        const entries = 'clearinghouseStates' in data && data.clearinghouseStates;
        stream.books = undefined;
        if (!Array.isArray(entries)) return;
        const books = new Map<string, unknown>();
        for (const entry of entries) {
          if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string'
            || entry[0].trim() !== entry[0] || books.has(entry[0])) return;
          if (!isUsdcAmount(entry[1]?.withdrawable)) return;
          if (stream.afterTrade) {
            const { exchangeTime } = stream.afterTrade;
            const time = readBookTime(entry[1]);
            if (exchangeTime === undefined || time === undefined || time <= exchangeTime) return;
          }
          books.set(entry[0], entry[1]);
        }
        // A partial frame must not hide a position on a previously seen, unlisted book.
        if (!books.has('') || stream.dexes?.some((dex) => !books.has(dex))) return;
        if (stream.dexes?.length !== books.size) {
          stream.dexes = [...books.keys()];
          stream.reviewDexes = undefined;
        }
        stream.books = { value: books, receivedAt };
      }
      if (active === stream && stream.books && stream.spot) onFrames?.();
    },
    onDisconnect() {
      // A reconnect must still cover every DEX seen for this account.
      resetFrames(stream);
      stream.reviewDexes = undefined;
    },
  };
  stream.unsubscribe = ['allDexsClearinghouseState', 'spotState'].map((type) =>
    subscribeHyperliquid({ type, user }, listener));
}

export function isHyperliquidSpotState(spot: unknown): spot is object {
  return Boolean(spot && typeof spot === 'object' && 'balances' in spot && Array.isArray(spot.balances)
    && spot.balances.every((balance) => balance && typeof balance.coin === 'string'
      && typeof balance.total === 'string' && typeof balance.hold === 'string'
      && (balance.coin !== 'USDC' || (isUsdcAmount(balance.total) && isUsdcAmount(balance.hold)))));
}

export function clearHyperliquidAccountFrames(address: string) {
  if (active?.address !== address.toLowerCase()) return;
  active.afterTrade = {};
  resetFrames(active);
}

// Capture the refresh before starting the independent read. An older response cannot unlock a later trade.
export function beginHyperliquidAccountRead(address: string) {
  const refresh = active?.address === address.toLowerCase() ? active.afterTrade : undefined;
  if (!refresh || refresh.isReadComplete) return undefined;
  return {
    setExchangeTime(time: number) {
      if (time > 0) refresh.exchangeTime ??= time;
    },
    finish() {
      refresh.isReadComplete = true;
    },
  };
}

function resetFrames(stream: AccountStream) {
  stream.books = undefined;
  stream.spot = undefined;
  stream.mode = undefined;
}

function readBookTime(book: unknown) {
  if (book && typeof book === 'object' && 'time' in book && typeof book.time === 'number'
    && Number.isFinite(book.time)) return book.time;
  return undefined;
}

export function getHyperliquidAccountFrames(address: string, isOrder = false) {
  const stream = active;
  if (!stream || stream.address !== address.toLowerCase()) return undefined;
  const { books, spot } = stream;
  if (!books || !spot) return undefined;
  const receivedAt = Math.min(books.receivedAt, spot.receivedAt);
  let expiresAt = receivedAt + (isOrder ? ORDER_MAX_AGE : MAX_AGE);
  if (isOrder) {
    // A suspended client can receive a queued frame long after the venue produced it.
    for (const book of books.value.values()) {
      const time = readBookTime(book);
      if (time === undefined || time > Date.now() + ORDER_MAX_AGE) return undefined;
      expiresAt = Math.min(expiresAt, time + ORDER_MAX_AGE);
    }
  }
  if (Date.now() >= expiresAt) return undefined;

  return {
    receivedAt,
    expiresAt,
    books: books.value,
    spot: spot.value,
    readDexNames: () => stream.reviewDexes ?? refreshHyperliquidDexNames(address, {
      source: 'public', caller: 'readStreamedHyperliquidPositions',
    }),
    readMode: () => readAccountMode(stream, isOrder ? ORDER_MAX_AGE : MAX_AGE),
    isCurrent: (mode?: Promise<unknown>) => active === stream && stream.books === books && stream.spot === spot
      && (!mode || stream.mode?.read === mode) && Date.now() < expiresAt,
  };
}

// The account feeds do not include the abstraction mode used to calculate spendable USDC.
function readAccountMode(stream: AccountStream, maxAge: number) {
  const now = Date.now();
  if (!stream.mode || now - stream.mode.requestedAt >= maxAge) {
    const read = postHyperliquidInfo({ type: 'userAbstraction', user: stream.address }, {
      caller: 'readAccountMode',
    });
    stream.mode = { read, requestedAt: now };
    void read.catch(() => {
      if (stream.mode?.read === read) stream.mode = undefined;
    });
  }
  return stream.mode.read;
}

// Submission and fallback reads can discover a DEX that the stream still omits
export function refreshHyperliquidDexNames(address: string, options: HyperliquidInfoRead) {
  const stream = active;
  const read = readPublicDexNames(options);
  if (stream?.address !== address.toLowerCase()) return read;

  stream.reviewDexes = read;
  void read.catch(() => {
    if (stream.reviewDexes === read) stream.reviewDexes = undefined;
  });
  return read;
}
