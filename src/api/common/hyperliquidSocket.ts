import { HYPERLIQUID_WS_URL } from '../../config';
import { Big } from '../../lib/big.js';
import Deferred from '../../util/Deferred';
import ReconnectingWebSocket from '../../util/reconnectingWebsocket';
import { SEC } from '../constants';

type HyperliquidSubscription = { type: string } & Record<string, unknown>;

export type HyperliquidMessage = { channel?: unknown; data?: unknown };

type HyperliquidListener = {
  onMessage(message: HyperliquidMessage): void;
  /** The socket dropped, so everything the stream had pushed is stale until it pushes again */
  onDisconnect?: NoneToVoidFunction;
};

type InfoRequest = { type: 'userAbstraction' | 'userFees' | 'spotClearinghouseState'; user: string }
  | { type: 'clearinghouseState'; user: string; dex?: string }
  | { type: 'perpDexs' }
  | { type: 'maxBuilderFee'; user: string; builder: string }
  | { type: 'preTransferCheck'; user: string; source: string }
  | { type: 'meta'; dex: string }
  | { type: 'allMids' | 'metaAndAssetCtxs'; dex?: string }
  | { type: 'l2Book'; coin: string; nSigFigs?: number; mantissa?: number }
  | { type: 'candleSnapshot'; req: { coin: string; interval: string; startTime: number; endTime: number } };

type OutMessage = {
  method: 'subscribe' | 'unsubscribe';
  subscription: HyperliquidSubscription;
} | { method: 'ping' } | {
  method: 'post';
  id: number;
  request: { type: 'info'; payload: InfoRequest };
};

type Entry = { subscription: HyperliquidSubscription; listeners: Set<HyperliquidListener> };

const HOUSEKEEPING_INTERVAL = 5 * SEC;
/** Hyperliquid drops a socket that sends nothing for a minute */
const PING_INTERVAL = 30 * SEC;
/** Every ping is answered, so a socket this long without a message has hung */
const SILENCE_TIMEOUT = 2 * PING_INTERVAL;
const POST_TIMEOUT = 3 * SEC;
/** A socket left without streams stays open this long, so a screen that comes back reuses it */
const IDLE_CLOSE_DELAY = 30 * SEC;
const ACCOUNT_MODES = ['default', 'disabled', 'dexAbstraction', 'unifiedAccount', 'portfolioMargin'];

const entries = new Map<string, Entry>();
let socket: ReconnectingWebSocket<OutMessage, HyperliquidMessage> | undefined;
let housekeeping: ReturnType<typeof setInterval> | undefined;
let idleClose: ReturnType<typeof setTimeout> | undefined;
let lastMessageAt = 0;
let lastPingAt = 0;
let nextPostId = 0;
const infoPosts = new Map<string, number>();

export function getHyperliquidSocketInfoPosts(): ReadonlyMap<string, number> {
  return infoPosts;
}

export function isHyperliquidSocketConnected() {
  return Boolean(socket?.isConnected);
}

/** Reads the account mode on the connected socket. An absent reply lets the caller use HTTP. */
export async function readSocketUserAbstraction(user: string, caller: string) {
  const mode = await readSocketInfo({ type: 'userAbstraction', user }, caller);
  return typeof mode === 'string' && ACCOUNT_MODES.includes(mode) ? mode : undefined;
}

/** A request id distinguishes replies even when several clients read different depths for the same coin. */
export async function readSocketInfo(payload: InfoRequest, caller: string, timeoutMs = POST_TIMEOUT) {
  const opened = socket;
  if (!opened?.isConnected) return undefined;

  const id = ++nextPostId;
  const reply = new Deferred<unknown>();
  const stopMessage = opened.onMessage(({ channel, data }) => {
    if (channel !== 'post') return;
    const post = data as { id?: number; response?: { type?: string; payload?: { type?: string; data?: unknown } } };
    if (post?.id !== id) return;
    const response = post.response;
    reply.resolve(response?.type === 'info' && response.payload?.type === payload.type
      ? response.payload.data : undefined);
  });
  const stopDisconnect = opened.onDisconnect(() => reply.resolve(undefined));
  const timeout = setTimeout(() => reply.resolve(undefined), timeoutMs);
  try {
    opened.send({ method: 'post', id, request: { type: 'info', payload } });
    const key = `${caller}:${payload.type}`;
    infoPosts.set(key, (infoPosts.get(key) ?? 0) + 1);
    return await reply.promise;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
    stopDisconnect();
    stopMessage();
  }
}

/**
 * Subscribes `listener` to a stream of the Hyperliquid WebSocket. All streams share one socket, which subscribes them
 * again after a reconnect. Once the last stream ends, a connected socket stays open for half a minute, so a stream that
 * starts meanwhile reuses it, and a socket that is not connected closes at once.
 * Every message of the socket reaches every listener once, however many streams it is subscribed to.
 */
export function subscribeHyperliquid(
  subscription: HyperliquidSubscription, listener: HyperliquidListener,
): NoneToVoidFunction {
  const key = JSON.stringify(subscription);
  let entry = entries.get(key);

  if (!entry) {
    entry = { subscription, listeners: new Set() };
    entries.set(key, entry);
    clearTimeout(idleClose);
    idleClose = undefined;

    if (!socket) {
      openSocket();
    } else if (socket.isConnected) {
      socket.send({ method: 'subscribe', subscription });
    }
  }

  entry.listeners.add(listener);

  return () => unsubscribe(key, listener);
}

function unsubscribe(key: string, listener: HyperliquidListener) {
  const entry = entries.get(key);
  if (!entry?.listeners.delete(listener) || entry.listeners.size) return;

  entries.delete(key);
  if (socket?.isConnected) socket.send({ method: 'unsubscribe', subscription: entry.subscription });
  if (entries.size) return;

  // Only a connected socket is worth keeping for a screen that comes back
  if (socket?.isConnected) {
    idleClose = setTimeout(closeSocket, IDLE_CLOSE_DELAY);
  } else {
    closeSocket();
  }
}

/** Closes the socket now if no stream is left, as when its SDK client is gone */
export function closeIdleHyperliquidSocket() {
  if (socket && !entries.size) closeSocket();
}

function openSocket() {
  const opened = new ReconnectingWebSocket<OutMessage, HyperliquidMessage>(HYPERLIQUID_WS_URL);
  socket = opened;
  lastMessageAt = Date.now();
  lastPingAt = lastMessageAt;

  opened.onConnect(() => {
    lastMessageAt = Date.now();
    for (const { subscription } of entries.values()) opened.send({ method: 'subscribe', subscription });
  });
  opened.onDisconnect((isUnexpected) => {
    // An idle socket that drops is closed instead of reconnected
    if (isUnexpected && !entries.size) {
      closeSocket();
      return;
    }
    forEachListener((listener) => listener.onDisconnect?.());
  });
  opened.onMessage((message) => {
    lastMessageAt = Date.now();
    forEachListener((listener) => listener.onMessage(message));
  });

  housekeeping = setInterval(keepSocket, HOUSEKEEPING_INTERVAL);
}

function forEachListener(callback: (listener: HyperliquidListener) => void) {
  const listeners = new Set([...entries.values()].flatMap((entry) => [...entry.listeners]));
  for (const listener of listeners) callback(listener);
}

function keepSocket() {
  if (!socket?.isConnected) return;

  const now = Date.now();
  if (now - lastMessageAt >= SILENCE_TIMEOUT) {
    lastMessageAt = now;
    if (entries.size) socket.reconnect();
    else closeSocket();
  } else if (now - lastPingAt >= PING_INTERVAL) {
    lastPingAt = now;
    socket.send({ method: 'ping' });
  }
}

function closeSocket() {
  clearTimeout(idleClose);
  idleClose = undefined;
  clearInterval(housekeeping);
  housekeeping = undefined;
  socket?.close();
  socket = undefined;
}

/** A price or size as Hyperliquid writes it, above zero */
export function isPositiveDecimal(value: unknown): value is string {
  return typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) && Big(value).gt(0);
}
