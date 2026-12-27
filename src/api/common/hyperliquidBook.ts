import type { HyperliquidMessage } from './hyperliquidSocket';

import { Big } from '../../lib/big.js';
import { bufferFromBase64 } from '../../util/casting';
import { SEC } from '../constants';
import {
  isHyperliquidSocketConnected, isPositiveDecimal, readSocketInfo, subscribeHyperliquid,
} from './hyperliquidSocket';

export type HyperliquidBookOrder = {
  /** Buys from the asks, sells to the bids */
  isBuying: boolean;
} & ({ size: string } | {
  notional: string;
  szDecimals: number;
  /** Opening budgets price the extra lot needed to reach the venue minimum. */
  minimumNotional?: string;
});

type BookPrice = { price: string; error?: never } | {
  price?: never; error: 'PerpsBookUnavailable' | 'Insufficient liquidity' | 'PerpsOrderSizeRounding';
};

type BookLevel = { px: string; sz: string };

type Book = { bids: BookLevel[]; asks: BookLevel[]; time: number; expiresAt: number };

type Watch = {
  readAt: number;
  startedAt: number;
  depth?: DepthStream;
  book?: Book;
  waiters: Set<NoneToVoidFunction>;
  pendingOpen?: { order: HyperliquidBookOrder; onPrice: (price: string) => void };
  preview?: { sequence: number; order?: HyperliquidBookOrder; price?: string; onChange: (price?: string) => void };
  unsubscribe: NoneToVoidFunction;
};

/** A coin is watched until this long after its last read */
const WATCH_DURATION = 30 * SEC;
/** A fast book is pushed every half a second, so an older one means the stream has stalled */
const BOOK_MAX_AGE = 2 * SEC;
const SUBSCRIPTION_RETRY_DELAY = 3 * SEC;
const EXPIRY_INTERVAL = 5 * SEC;
/** Significant digits of an average price, more than any market quotes */
const AVERAGE_PRICE_PRECISION = 8;

const watches = new Map<string, Watch>();
let expiry: ReturnType<typeof setInterval> | undefined;

/**
 * The price of `coin` on its live order book, which this read starts or keeps watching for half a minute. With an
 * order, the average price its size fills at from the asks when buying or from the bids when selling; without one,
 * the mid. Absent until the book arrives, when it is more than two seconds old, or when it cannot fill the size.
 */
export function readHyperliquidBookPrice(coin: string, order?: HyperliquidBookOrder): string | undefined {
  const book = getFreshBook(watchCoin(coin));
  return book && priceBook(book, order).price;
}

/** The visible preview only changes when the book moves at the depth and side of its order. */
export function watchHyperliquidPreviewPrice(
  coin: string, sequence: number, order: HyperliquidBookOrder | undefined, price: string | undefined,
  onChange: (price?: string) => void,
) {
  const watch = watchCoin(coin);
  if (watch.preview && sequence < watch.preview.sequence) return;
  watch.preview = { sequence, order, price, onChange };
}

// Perps allow five significant figures, at most 6 - szDecimals decimals, and any integer price.
// Above 99,999 the ungrouped unit step is finer than even a five-figure aggregation.
function getPriceSteps(exponent: number, szDecimals: number) {
  const decimals = Math.max(0, Math.min(6 - szDecimals, 4 - exponent));
  const tick = Big(10).pow(-decimals);
  const steps = new Map<string, { nSigFigs: number; mantissa?: number } | undefined>([[tick.toFixed(), undefined]]);
  for (const nSigFigs of [5, 4, 3, 2]) {
    const unit = Big(10).pow(exponent + 1 - nSigFigs);
    for (const mantissa of nSigFigs === 5 ? [1, 2, 5] : [1]) {
      const step = unit.mul(mantissa);
      if (step.gt(tick)) {
        steps.set(step.toFixed(), mantissa === 1 ? { nSigFigs } : { nSigFigs, mantissa });
      }
    }
  }
  return steps;
}

type DepthStream = {
  subscription: { type: 'l2'; c: string; s?: number; m?: number };
  isAcknowledged: boolean;
  snapshotTime?: number;
  startedAt: number;
  book?: Book;
  unsubscribe: NoneToVoidFunction;
};

let fflate: typeof import('fflate') | undefined;
const depthListener = {
  onMessage: handleDepthMessage,
  onDisconnect() {
    for (const { depth } of watches.values()) {
      if (!depth) continue;
      depth.isAcknowledged = false;
      depth.book = undefined;
    }
  },
};

/** The wire format identifies diffs by coin only. Switch precision at the subscription acknowledgement. */
export async function readHyperliquidDepth(coin: string, szDecimals: number, requestedStep?: string | null) {
  const watch = watchCoin(coin);
  fflate ??= await import('fflate');
  if (watch !== watches.get(coin)) return undefined;
  const raw = getFreshBook(watch);
  const previous = watch.depth;
  const depth = previous && getFreshBook(previous);
  const best = previous?.subscription.s ? raw : depth ?? raw;
  if (requestedStep && (!best?.bids.length || !best.asks.length)) return undefined;
  const options = best?.bids.length && best.asks.length
    ? getPriceSteps(Big(best.bids[0].px).plus(best.asks[0].px).div(2).e, szDecimals) : undefined;
  const steps = options ? [...options.keys()] : [];
  const step = requestedStep && options?.has(requestedStep) ? requestedStep : steps[0];
  const grouping = options?.get(step);
  const s = grouping?.nSigFigs;
  const m = grouping?.mantissa;
  if (!previous || previous.subscription.s !== s || previous.subscription.m !== m || isStalled(previous)) {
    previous?.unsubscribe();
    const subscription = { type: 'l2' as const, c: coin, s, m };
    watch.depth = {
      subscription, startedAt: Date.now(), isAcknowledged: false,
      unsubscribe: subscribeHyperliquid(subscription, depthListener),
    };
    return undefined;
  }
  if (!best?.bids.length || !best.asks.length || !depth?.bids.length || !depth.asks.length) return undefined;
  return {
    steps, step, bestBid: best.bids[0].px, bestAsk: best.asks[0].px,
    bids: depth.bids, asks: depth.asks, time: depth.time, expiresAt: Math.min(depth.expiresAt, best.expiresAt),
  };
}

/** Never match against grouped prices. Only a grouped display needs a separate ungrouped snapshot for preview. */
export async function readHyperliquidExecutionBook(coin: string) {
  const watch = watches.get(coin);
  const stream = watch?.depth;
  if (!watch || !stream || !getFreshBook(stream)) return undefined;
  const book = stream.subscription.s
    ? readBook(coin, await readSocketInfo({ type: 'l2Book', coin }, 'readHyperliquidExecutionBook'))
    : stream.book;
  const depth = getFreshBook(stream);
  if (!book || !depth || watches.get(coin) !== watch || watch.depth !== stream
    || book.time < depth.time || book.time < (watch.book?.time ?? 0)) {
    return undefined;
  }
  return book;
}

function handleDepthMessage({ channel, data }: HyperliquidMessage) {
  if (channel === 'subscriptionResponse') {
    const ack = data as { method?: string; subscription?: DepthStream['subscription'] };
    const sub = ack?.subscription;
    if (ack?.method !== 'subscribe' || sub?.type !== 'l2') return;
    const stream = watches.get(sub.c)?.depth;
    if (!stream || stream.isAcknowledged || (sub.s ?? undefined) !== stream.subscription.s
      || (sub.m ?? undefined) !== stream.subscription.m) return;
    stream.isAcknowledged = true;
    stream.startedAt = Date.now();
    return;
  }
  if (channel !== 'l2') return;
  const frame = data as { s?: { coin?: string }; u?: DepthDiff; c?: string };
  let diff = frame?.u;
  if (typeof frame?.c === 'string' && fflate) {
    try {
      diff = JSON.parse(fflate.strFromU8(fflate.inflateSync(bufferFromBase64(frame.c))));
    } catch {
      diff = undefined;
    }
  }
  const coin = frame?.s?.coin ?? diff?.c;
  if (typeof coin !== 'string' || !coin) {
    // An unreadable change may affect any book. Subsequent indexes need a new snapshot.
    for (const { depth } of watches.values()) {
      if (depth) depth.book = undefined;
    }
    return;
  }
  const stream = watches.get(coin)?.depth;
  if (!stream?.isAcknowledged) return;
  const previous = stream.book;
  if (frame.s) {
    const snapshot = readBook(coin, frame.s);
    if (previous && snapshot && snapshot.time <= previous.time) return;
    stream.book = snapshot;
    stream.snapshotTime = snapshot?.time;
  } else if (previous && diff) {
    stream.book = applyDiff(previous, diff, stream.snapshotTime);
    stream.snapshotTime = undefined;
  }
}

type DepthDiff = { c: string; t: number; r: unknown[]; l: unknown[] };

function applyDiff(previous: Book, diff: DepthDiff, snapshotTime?: number) {
  if (!Array.isArray(diff.r) || diff.r.length !== 2 || !Array.isArray(diff.l) || diff.l.length !== 2
    || diff.t < previous.time) return undefined;
  // Only the first diff can replay the snapshot. Later diffs may share a timestamp.
  let isReplay = snapshotTime !== undefined && diff.t === snapshotTime;
  const sides = [previous.bids, previous.asks].map((levels, side) => {
    const removed = diff.r[side];
    const changes = diff.l[side];
    if (!Array.isArray(removed) || !Array.isArray(changes) || changes.length > 20
      || removed.some((i) => !Number.isInteger(i) || i < 0 || i >= levels.length)
      || new Set(removed).size !== removed.length) return undefined;

    // All indexes refer to the old side. Apply replacements only after all removals.
    const prices = new Map(levels.filter((_, i) => !removed.includes(i)).map((level) => [level.px, level]));
    const seen = new Set<string>();
    for (const change of changes) {
      if (!isPositiveDecimal(change?.p) || !isPositiveDecimal(change.s)) return undefined;
      const px = Big(change.p).toFixed();
      if (seen.has(px)) return undefined;
      seen.add(px);
      if (isReplay && !levels.some((level) => level.px === px && Big(level.sz).eq(change.s))) isReplay = false;
      prices.set(px, { px, sz: change.s });
    }
    return [...prices.values()].sort((a, b) => (side ? 1 : -1) * Big(a.px).cmp(b.px));
  });
  if (!sides[0] || !sides[1]) return undefined;
  if (isReplay) {
    // Removals alone carry no prices to compare with the snapshot. Wait for a new snapshot if ambiguous.
    if (!diff.l.flat().length && diff.r.flat().length) return undefined;
    return previous;
  }
  return checkedBook(diff.t, sides[0], sides[1]);
}

function getFreshBook({ book }: { book?: Book }) {
  return book && Date.now() <= book.expiresAt ? book : undefined;
}

function isStalled(stream: { startedAt: number; book?: Book }) {
  // Removing the last subscription while the socket is opening would cancel the connection attempt
  return !getFreshBook(stream) && Date.now() - stream.startedAt >= SUBSCRIPTION_RETRY_DELAY
    && isHyperliquidSocketConnected();
}

/** A stale or missing snapshot says nothing about the available depth. */
export async function waitForHyperliquidBookPrice(
  coin: string, order: HyperliquidBookOrder | undefined, timeout: number, onOpenPrice?: (price: string) => void,
): Promise<BookPrice> {
  const watch = watchCoin(coin);
  if (!getFreshBook(watch)) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(finish, timeout);
      watch.waiters.add(finish);

      function finish() {
        clearTimeout(timer);
        watch.waiters.delete(finish);
        resolve();
      }
    });
  }

  const book = getFreshBook(watch);
  const result: BookPrice = book ? priceBook(book, order) : { error: 'PerpsBookUnavailable' };
  if (order && onOpenPrice) {
    // An opening budget only needs the first usable price after a failure, not every market tick.
    watch.pendingOpen = result.price ? undefined : { order, onPrice: onOpenPrice };
  }
  return result;
}

function watchCoin(coin: string): Watch {
  const now = Date.now();
  const watch = watches.get(coin);

  if (watch) {
    watch.readAt = now;
    if (isStalled(watch)) {
      watch.unsubscribe();
      subscribeFast(coin, watch);
    }
    return watch;
  }

  const created: Watch = { readAt: now, startedAt: now, waiters: new Set(), unsubscribe: () => undefined };
  watches.set(coin, created);
  expiry ??= setInterval(expireWatches, EXPIRY_INTERVAL);
  subscribeFast(coin, created);
  return created;
}

function subscribeFast(coin: string, created: Watch) {
  created.startedAt = Date.now();
  created.unsubscribe = subscribeHyperliquid({ type: 'l2Book', coin, fast: true }, {
    onMessage: (message) => handleMessage(coin, created, message),
    onDisconnect: () => {
      created.book = undefined;
    },
  });
}

function handleMessage(coin: string, watch: Watch, message: HyperliquidMessage) {
  if (message.channel !== 'l2Book') return;

  const book = readBook(coin, message.data);
  if (!book || (watch.book && watch.book.time >= book.time)) return;
  watch.book = book;
  if (watch.pendingOpen) {
    const { price } = priceBook(book, watch.pendingOpen.order);
    if (price) {
      const { onPrice } = watch.pendingOpen;
      watch.pendingOpen = undefined;
      onPrice(price);
    }
  }
  if (watch.preview) {
    const { price } = priceBook(watch.book, watch.preview.order);
    if (price !== watch.preview.price) {
      watch.preview.price = price;
      watch.preview.onChange(price);
    }
  }
  watch.waiters.forEach((resolve) => resolve());
}

/** Ends every watch of a destroyed SDK, whose client reads no price */
export function destroyHyperliquidBook() {
  for (const watch of watches.values()) {
    watch.depth?.unsubscribe();
    watch.unsubscribe();
  }
  watches.clear();
  clearInterval(expiry);
  expiry = undefined;
}

/** Ends the watches nobody read for half a minute */
function expireWatches() {
  const now = Date.now();

  for (const [coin, watch] of watches) {
    if (now - watch.readAt < WATCH_DURATION) continue;
    watches.delete(coin);
    watch.depth?.unsubscribe();
    watch.unsubscribe();
  }

  if (!watches.size) {
    clearInterval(expiry);
    expiry = undefined;
  }
}

function priceBook({ bids, asks }: Book, order?: HyperliquidBookOrder): BookPrice {
  if (!order || ('size' in order && !Big(order.size).gt(0))) {
    return bids.length && asks.length
      ? { price: Big(bids[0].px).plus(asks[0].px).div(2).toFixed() }
      : { error: 'Insufficient liquidity' };
  }

  const target = Big('size' in order ? order.size : order.notional);
  let size = Big(0);
  let cost = Big(0);

  for (const { px, sz } of order.isBuying ? asks : bids) {
    const levelCost = Big(sz).mul(px);
    const remaining = target.minus('size' in order ? size : cost);
    if (remaining.lte('size' in order ? sz : levelCost)) {
      // Only whole lots contribute to the average fill of an order sized from its notional.
      const taken = 'size' in order ? remaining : remaining.div(px).round(order.szDecimals, Big.roundDown);
      size = size.plus(taken);
      cost = cost.plus(taken.mul(px));
      if ('notional' in order && order.minimumNotional && cost.round(2).lt(order.minimumNotional)) {
        const lot = Big(10).pow(-order.szDecimals);
        if (taken.plus(lot).gt(sz)) return { error: 'Insufficient liquidity' };
        const price = cost.plus(lot.mul(px)).div(size.plus(lot)).prec(AVERAGE_PRICE_PRECISION, Big.roundUp);
        return { price: price.toFixed() };
      }
      if (!size.gt(0)) return { error: 'PerpsOrderSizeRounding' };
      const average = cost.div(size);
      if ('size' in order) return { price: average.prec(AVERAGE_PRICE_PRECISION).toFixed() };

      const price = average.prec(AVERAGE_PRICE_PRECISION, Big.roundDown);
      // The budget only needs a reference price. Only an actual order must reproduce the exact lot count.
      if (!order.minimumNotional && !target.div(price).round(order.szDecimals, Big.roundDown).eq(size)) {
        return { error: 'PerpsOrderSizeRounding' };
      }
      return { price: price.toFixed() };
    }
    size = size.plus(sz);
    cost = cost.plus(levelCost);
  }

  return { error: 'Insufficient liquidity' };
}

function readBook(coin: string, data: unknown) {
  const book = data as { coin?: unknown; levels?: unknown; time?: unknown } | undefined;
  if (book?.coin !== coin || !Array.isArray(book.levels) || book.levels.length !== 2) return undefined;
  const [bids, asks] = book.levels.map(readLevels);
  return checkedBook(book.time, bids, asks);
}

function checkedBook(time: unknown, bids?: BookLevel[], asks?: BookLevel[]): Book | undefined {
  const now = Date.now();
  // Allow a small clock offset but never extend the local lifetime of a delayed or future frame.
  if (typeof time !== 'number' || !Number.isSafeInteger(time) || time > now + SEC || now - time > BOOK_MAX_AGE + SEC
    || !bids || !asks || bids.length > 20 || asks.length > 20
    || (bids.length && asks.length && Big(bids[0].px).gte(asks[0].px))) return undefined;
  return { bids, asks, time, expiresAt: Math.min(now, time + SEC) + BOOK_MAX_AGE };
}

function readLevels(levels: unknown, side: number): BookLevel[] | undefined {
  if (!Array.isArray(levels) || levels.length > 20) return undefined;
  const result: BookLevel[] = [];
  for (const level of levels) {
    const { px, sz } = (level ?? {}) as { px?: unknown; sz?: unknown };
    if (!isPositiveDecimal(px) || !isPositiveDecimal(sz)) return undefined;
    const price = Big(px);
    const previous = result.at(-1);
    if (previous && (side ? price.lte(previous.px) : price.gte(previous.px))) return undefined;
    result.push({ px: price.toFixed(), sz });
  }
  return result;
}
