import type {
  ApiAccountAny,
  ApiPerpsAccountPosition,
  ApiPerpsAccountSnapshot,
  ApiPerpsClearinghouseState,
  ApiPerpsGetPositionsResult,
  ApiPerpsListedAsset,
  ApiPerpsTradingAvailability,
  OnApiUpdate,
} from '../types';

import { Big } from '../../lib/big.js';
import { parseAccountId } from '../../util/account';
import { areDeepEqual } from '../../util/areDeepEqual';
import { logDebugError } from '../../util/logs';
import { doesAccountHaveChain } from '../common/accounts';
import {
  clearHyperliquidAccountFrames, getHyperliquidAccountFrames, watchHyperliquidAccount,
} from '../common/hyperliquidAccountStream';
import { withHyperliquidMarketData } from '../common/hyperliquidMarketData';
import { invalidateHyperliquidDexBooks, readStreamedHyperliquidPositions } from '../common/hyperliquidPositions';
import { normalizePerpsActivityPage } from '../common/perpsActivities';
import { getPerpsTradingAssets } from '../common/perpsAssets';
import {
  getPerpsBalanceWithdrawalPreview, getPerpsWithdrawalBalance, normalizePerpsPosition,
} from '../common/perpsPresentation';
import { pollingLoop } from '../common/polling/utils';
import { MINUTE, SEC } from '../constants';
import { getEnvironment } from '../environment';
import { getBackendTransportSdk, isBackendTransportEnabled } from '../transport';
import { getPerpsWallet, readPerpsPositions, readPerpsUserFees } from './perps';

/** Open positions change with every price move; while the app is idle they are read rarely. */
const POSITIONS_INTERVAL = { focused: 20 * SEC, notFocused: 5 * MINUTE };
const POSITIONS_MIN_DELAY = { focused: 2 * SEC, notFocused: 10 * SEC };
const POSITIONS_UNAVAILABLE_AFTER = MINUTE;

// A displayed quote can reuse the account read made by a portfolio refresh or Review.
const latestPositions = new Map<string, {
  address: string; read: Promise<ApiPerpsGetPositionsResult>; isStreamed?: true;
}>();

type AccountSource = 'portfolio' | 'public' | 'fresh' | 'review' | 'allDexsReview'
  | { submitDex: string; switchesToUnified?: boolean };

/**
 * `fresh` shares no book read that started before it, such as a preview's: a read after an order settles has to show
 * the positions it left.
 */
export async function readPerpsAccountPositions(
  accountId: string, address: string, source?: AccountSource | 'preview' | 'cached',
  caller = 'readPerpsAccountPositions',
) {
  if (source === 'fresh') {
    clearHyperliquidAccountFrames(address);
    invalidateHyperliquidDexBooks(address);
  }
  // Reassembling live frames may refresh the mode and DEX metadata. Typing only needs the last snapshot.
  if (source === 'cached') {
    const cached = latestPositions.get(accountId);
    if (cached?.address !== address) throw new Error('PerpsIncompleteData');
    return cached.read;
  }
  // A submission reads only the relevant books. It cannot replace a cached portfolio.
  if (typeof source === 'object') {
    return readPerpsPositions({ addressByChain: { hyperliquid: address } }, { caller, source: 'public', ...source });
  }
  const order = source === 'review' || source === 'allDexsReview' ? source : undefined;
  if (source === 'preview' || source === 'portfolio' || order) {
    const previous = latestPositions.get(accountId);
    const live = await readStreamedHyperliquidPositions(address, order);
    if (live) {
      // The first fallback after streaming must read HTTP again instead of reverting to the old HTTP snapshot.
      const result = { positionsByChain: { hyperliquid: live } };
      if (latestPositions.get(accountId) === previous) {
        latestPositions.set(accountId, { address, read: Promise.resolve(result), isStreamed: true });
      }
      return result;
    }
  }
  const previous = latestPositions.get(accountId);
  if (source === 'preview' && previous?.address === address && !previous.isStreamed) return previous.read;

  if (source === 'review') invalidateHyperliquidDexBooks(address);
  const needsAllDexes = source === 'allDexsReview';
  const read = readPerpsPositions({ addressByChain: { hyperliquid: address } }, {
    caller, source: source === 'public' || needsAllDexes ? 'public' : undefined,
    ...(needsAllDexes && { isStreamFallback: true }),
  });
  latestPositions.set(accountId, { address, read });
  void read.catch(() => {
    if (latestPositions.get(accountId)?.read === read) latestPositions.delete(accountId);
  });
  return read;
}

let onUpdate: OnApiUpdate | undefined;
let activePolling: { accountId: string; poll: NoneToVoidFunction } | undefined;
const lastPublished = new Map<string, {
  content: Omit<ApiPerpsAccountSnapshot, 'timestamp'>;
  streamExpiresAt?: number;
  failedRefreshSequence?: number;
}>();
let readSequence = 0;
/** The answered read that started last, per account. An earlier read that answers after it must not overwrite it. */
const newestReads = new Map<string, { sequence: number; snapshot: ApiPerpsAccountSnapshot }>();

type SpendableBalances = NonNullable<ApiPerpsAccountSnapshot['spendableUsdcByDex']>;
let applyReserves: ((accountId: string, balances: SpendableBalances) => SpendableBalances) | undefined;

export function initPerpsPositions(update: OnApiUpdate, reserve?: typeof applyReserves) {
  applyReserves = reserve;
  onUpdate = update;
}

export function getPerpsPositionsState(result: ApiPerpsGetPositionsResult) {
  const state = result.positionsByChain.hyperliquid;
  if (!state) throw new Error('PerpsIncompleteData');
  return state;
}

/**
 * Reads positions after resolving the wallet, while `loadAssets` resolves the catalogue they are matched against.
 * A position whose market is missing from the catalogue makes its book unavailable instead of being dropped silently.
 */
export async function getPerpsAccountSnapshot(
  accountId: string,
  loadAssets: () => Promise<ApiPerpsListedAsset[]>,
  source?: AccountSource,
  caller = 'getPerpsAccountSnapshot',
): Promise<ApiPerpsAccountSnapshot> {
  const { address, tradingAvailability } = await getPerpsWallet(accountId);

  const [assets, result] = await Promise.all([
    loadAssets(),
    readPerpsAccountPositions(accountId, address, source, caller),
  ]);

  const snapshot = buildAccountSnapshot(accountId, tradingAvailability, assets, getPerpsPositionsState(result));
  // Review and submit use the raw book and check reservations immediately before spending.
  if (typeof source !== 'object' && source !== 'review' && source !== 'allDexsReview') {
    applyAccountReserves(accountId, snapshot);
  }
  return snapshot;
}

function applyAccountReserves(accountId: string, snapshot: ApiPerpsAccountSnapshot) {
  if (applyReserves && snapshot.spendableUsdcByDex) {
    snapshot.spendableUsdcByDex = applyReserves(accountId, snapshot.spendableUsdcByDex);
  }
}

function buildAccountSnapshot(
  accountId: string, tradingAvailability: ApiPerpsTradingAvailability,
  assets: ApiPerpsListedAsset[], state: ApiPerpsClearinghouseState, timestamp = Date.now(),
): ApiPerpsAccountSnapshot {
  const unavailableDexs: string[] = [];
  const positions: ApiPerpsAccountPosition[] = [];

  for (const { position } of state.assetPositions) {
    if (Big(position.szi).eq(0)) continue;
    const asset = assets.find((value) => value.name === position.coin);
    if (!asset) {
      unavailableDexs.push(position.coin.includes(':') ? position.coin.split(':')[0] : '');
      continue;
    }
    positions.push(normalizePerpsPosition(accountId, asset, position));
  }

  const unique = [...new Map(positions.map((p) => [p.id, p])).values()].sort((a, b) =>
    Big(b.equity).cmp(a.equity) || a.id.localeCompare(b.id),
  );

  const totalPnl = unique.reduce((sum, p) => sum.plus(p.raw.unrealizedPnl), Big(0));
  const totalCollateral = unique.reduce((sum, p) => sum.plus(p.collateral), Big(0));
  const balanceWithdrawal = getPerpsBalanceWithdrawalPreview(state);
  const balance = balanceWithdrawal || state.firstTransferFeeUsdc === undefined
    ? undefined : getPerpsWithdrawalBalance(state);

  return {
    tradingAvailability,
    abstractionMode: state.abstractionMode,
    canSwitchToUnified: state.canSwitchToUnified,
    firstTransferFeeUsdc: state.firstTransferFeeUsdc,
    spendableUsdcByDex: state.spendableUsdcByDex,
    balanceWithdrawal,
    ...(balance?.gt(0) && { belowMinimumWithdrawalBalance: balance.toFixed() }),
    positions: unique,
    timestamp,
    unavailableDexs: [...new Set(unavailableDexs)],
    totalEquity: unique.reduce((sum, p) => sum.plus(p.equity), Big(0)).toFixed(),
    totalPnl: totalPnl.toFixed(),
    totalReturnOnEquity: totalCollateral.gt(0) ? totalPnl.div(totalCollateral).toFixed() : undefined,
  };
}

/** Match positions by catalogue identity and apply any mark already received from the venue. */
export async function getPerpsPositionAssets() {
  const { assetsByChain } = await getPerpsTradingAssets();
  return (assetsByChain.hyperliquid ?? []).map(withHyperliquidMarketData);
}

/** A direct read failure leaves iOS waiting for a complete positions update, even if only the read time changes. */
export async function perpsRefreshPositions(accountId: string): Promise<ApiPerpsAccountSnapshot> {
  const sequence = ++readSequence;
  const published = activePolling?.accountId === accountId ? lastPublished.get(accountId) : undefined;
  try {
    return await readAndPublishPositions(accountId, sequence);
  } catch (err) {
    // A push during this read replaces the captured entry. Polling needs the entry to report a minute of failures.
    if (published) published.failedRefreshSequence = Math.max(sequence, published.failedRefreshSequence ?? 0);
    throw err;
  }
}

async function readAndPublishPositions(accountId: string, sequence: number) {
  const snapshot = await getPerpsAccountSnapshot(
    accountId, getPerpsPositionAssets, 'portfolio', 'perpsRefreshPositions',
  );

  return publishPositions(accountId, sequence, snapshot);
}

function publishPositions(
  accountId: string, sequence: number, snapshot: ApiPerpsAccountSnapshot, streamExpiresAt?: number,
) {
  const newest = newestReads.get(accountId);
  if (newest && newest.sequence > sequence) return newest.snapshot;

  newestReads.set(accountId, { sequence, snapshot });
  const { timestamp, ...content } = snapshot;

  // A new deadline keeps a quiet stream live. The first fallback must also reach a client that dropped an expired push.
  const previous = lastPublished.get(accountId);
  const isRecovery = previous?.failedRefreshSequence !== undefined
    && sequence > previous.failedRefreshSequence && !snapshot.unavailableDexs.length;
  if (isRecovery || streamExpiresAt !== previous?.streamExpiresAt || !areDeepEqual(content, previous?.content)) {
    lastPublished.set(accountId, { content, streamExpiresAt });
    onUpdate?.({ type: 'updatePerpsPositions', accountId, ...snapshot, streamExpiresAt });
  }

  return snapshot;
}

type WatchedAccount = { accountId: string; address: string; streamExpiresAt?: number; lastReadAt: number };
let watchedAccount: WatchedAccount | undefined;
let isWatching = false;
let stopHistory: NoneToVoidFunction | undefined;

// Native clients still own their history refresh and do not consume the new update yet.
export function isPerpsHistoryTransportEnabled() {
  const environment = getEnvironment();
  return isBackendTransportEnabled() && !environment?.isIosApp && !environment?.isAndroidApp;
}

export function watchPerpsAccount(isVisible: boolean) {
  isWatching = isVisible;
  stopHistory?.();
  stopHistory = undefined;
  const account = isVisible ? watchedAccount : undefined;
  const address = account?.address;
  if (account && isPerpsHistoryTransportEnabled()) {
    const { accountId } = account;
    stopHistory = getBackendTransportSdk('mainnet').watchPerpsHistory(accountId, (snapshot) => {
      if (account !== watchedAccount || !isWatching || !isBackendTransportEnabled()) return;
      const history = normalizePerpsActivityPage(snapshot, account.address);
      onUpdate?.({ type: 'updatePerpsHistory', accountId, history });
    });
  }
  if (!isVisible && watchedAccount) watchedAccount.streamExpiresAt = undefined;
  watchHyperliquidAccount(address, account ? () => {
    void publishStreamedPositions(account).catch((err) => logDebugError('publishStreamedPositions', err));
  } : undefined);
  if (address) void readPerpsUserFees(address);
}

// A partial frame must not fan out into HTTP reads. The screen retries if the stream stays incomplete.
async function publishStreamedPositions(account: WatchedAccount) {
  const { address, accountId } = account;
  const frames = getHyperliquidAccountFrames(address);
  if (!frames) return;

  const sequence = ++readSequence;
  const [state, assets, wallet] = await Promise.all([
    readStreamedHyperliquidPositions(address), getPerpsPositionAssets(), getPerpsWallet(accountId),
  ]);
  if (!state || !frames.isCurrent() || account !== watchedAccount || !isWatching) return;

  // One feed alone cannot postpone the fallback for the other
  const snapshot = buildAccountSnapshot(accountId, wallet.tradingAvailability, assets, state, frames.receivedAt);
  if (snapshot.unavailableDexs.length) return;
  applyAccountReserves(accountId, snapshot);
  if (publishPositions(accountId, sequence, snapshot, frames.expiresAt) !== snapshot) return;

  account.streamExpiresAt = frames.expiresAt;
  account.lastReadAt = Date.now();
  const read = Promise.resolve({ positionsByChain: { hyperliquid: state } });
  latestPositions.set(accountId, { address, read, isStreamed: true });
}

/** Classic and Android run their fallback timers in the UI. iOS uses the SDK's account poll. */
function usesSdkPositionsPolling() {
  // The environment is set by `initApi`; reads made before it never publish.
  return getEnvironment()?.isIosApp === true;
}

/** Polls the active account's positions. The first read after activation is always published. */
export function setupPerpsPositionsPolling(accountId: string, account: ApiAccountAny) {
  if (parseAccountId(accountId).network !== 'mainnet'
    || !doesAccountHaveChain(account, 'arbitrum')) return undefined;

  const scope: WatchedAccount = { accountId, address: account.byChain.arbitrum.address, lastReadAt: Date.now() };
  watchedAccount = scope;
  if (isWatching) watchPerpsAccount(true);
  function stopWatch() {
    if (watchedAccount !== scope) return;
    stopHistory?.();
    stopHistory = undefined;
    watchedAccount = undefined;
    watchHyperliquidAccount();
  }
  if (!usesSdkPositionsPolling()) return { stop: stopWatch };

  lastPublished.delete(accountId);

  const polling = pollingLoop({
    period: POSITIONS_INTERVAL,
    minDelay: POSITIONS_MIN_DELAY,
    async poll() {
      if (scope.streamExpiresAt && Date.now() < scope.streamExpiresAt) return;
      try {
        await readAndPublishPositions(accountId, ++readSequence);
        scope.lastReadAt = Date.now();
      } catch (err) {
        logDebugError('perpsPositionsPolling', err);
        // With nothing published, the next successful read publishes whether or not anything changed.
        if (Date.now() - scope.lastReadAt >= POSITIONS_UNAVAILABLE_AFTER && lastPublished.delete(accountId)) {
          onUpdate?.({ type: 'updatePerpsPositionsUnavailable', accountId });
        }
      }
    },
  });
  const entry = { accountId, poll: polling.poll };
  activePolling = entry;

  return {
    stop() {
      stopWatch();
      polling.stop();
      if (activePolling === entry) activePolling = undefined;
    },
  };
}

/** Reads the account right away after an operation changed it: through its polling when active, otherwise once. */
export function requestPerpsPositionsRefresh(accountId: string) {
  if (watchedAccount?.accountId === accountId) {
    watchedAccount.streamExpiresAt = undefined;
    clearHyperliquidAccountFrames(watchedAccount.address);
    invalidateHyperliquidDexBooks(watchedAccount.address);
  }
  latestPositions.delete(accountId);
  if (!usesSdkPositionsPolling()) return;

  if (activePolling?.accountId === accountId) {
    activePolling.poll();
  } else {
    perpsRefreshPositions(accountId).catch((err) => logDebugError('requestPerpsPositionsRefresh', err));
  }
}
