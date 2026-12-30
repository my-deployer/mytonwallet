import type {
  ApiBackendConfig,
  ApiNft,
  ApiNftCollection,
  ApiOperation,
  ApiPerpsAccountPosition,
  ApiPerpsAccountSnapshot,
  ApiPerpsMarketAsset,
  ApiPerpsOperation,
  ApiPerpsOperationKind,
  ApiPerpsQuote,
  ApiPerpsSnapshot,
} from '../../api/types';
import type { GlobalState, PerpsAccountSnapshot, PerpsTradeState } from '../types';
import { AppState, ContentTab } from '../types';

import * as config from '../../config';
import { buildPerpsMarketFixture } from '../../../tests/helpers/perpsMarket';
import { INITIAL_STATE } from '../initialState';
import { updateCurrentAccountState } from '../reducers/misc';
import {
  markPerpsSnapshotLoadFailed,
  updateAccountPerps,
  updatePerpsLiveContexts,
  updatePerpsMarket,
  updatePerpsSnapshot,
} from '../reducers/perps';
import { selectOperationBannerKeys } from './operations';
import {
  isPerpsPositionAtRisk,
  isPerpsSnapshotStale,
  selectAccountPerps,
  selectAccountPerpsEquity,
  selectCanReadPerps,
  selectHasOtherPerpsAccount,
  selectIsPerpsOnboardingExpected,
  selectIsPerpsWalletBlockReading,
  selectIsPerpsWalletBlockVisible,
  selectPerpsMarketAssetsById,
  selectPerpsOpenedTrade,
  selectPerpsTradeBlockReason,
  selectPerpsUnavailableReason,
  selectShouldShowPerpsOnboarding,
  selectTotalBalancePerpsReading,
} from './perps';

type RegionAccess = ApiBackendConfig['perpsRegionAccess'];

const ACCOUNT_ID = '0-mainnet';
const BTC_ID = 'hyperliquid:hl:BTC';
const ETH_ID = 'hyperliquid:hl:ETH';

it('updates an open Futures receipt when the withdrawal settles in account history', () => {
  const fill = {
    activityId: 'close', assetId: BTC_ID, coin: 'BTC', time: 1, feeToken: 'USDC',
    eventKind: 'closed', positionSide: 'long',
  } as const;
  const global = buildGlobal();
  global.perps.openedActivity = { fill };
  const settled = {
    ...fill,
    withdrawal: { status: 'completed', amount: '10', receivedAmount: '9.8', bridgeFee: '0.2', txHash: '0xpaid' },
  } as const;
  const updated = updateAccountPerps(global, ACCOUNT_ID, {
    history: { fills: [{ ...fill, activityId: 'other' }, settled] },
  });
  const trade = selectPerpsOpenedTrade(updated);
  expect(trade?.fill.withdrawal).toMatchObject({ receivedAmount: '9.8', txHash: '0xpaid' });
  expect(selectPerpsOpenedTrade(updated)).toBe(trade);

  global.perps.openedActivity = { fill: settled };
  const withoutHash = { ...settled, withdrawal: { ...settled.withdrawal, txHash: undefined } };
  const unchanged = updateAccountPerps(global, ACCOUNT_ID, { history: { fills: [withoutHash] } });
  expect(selectPerpsOpenedTrade(unchanged)).toBe(global.perps.openedActivity);

  const refreshed = updateAccountPerps(global, ACCOUNT_ID, {
    history: { fills: [{ ...withoutHash, fee: '0.12' }] },
  });
  expect(selectPerpsOpenedTrade(refreshed)?.fill).toMatchObject({ fee: '0.12', withdrawal: settled.withdrawal });
});

describe('selectCanReadPerps and selectPerpsTradeBlockReason', () => {
  it.each([
    { name: 'a software wallet', canRead: true, canTrade: true },
    { name: 'testnet', isTestnet: true, canRead: false, canTrade: false },
    { name: 'an account without an Arbitrum address', hasArbitrum: false, canRead: false, canTrade: false },
    { name: 'a view-only or Ledger account', isTradingAvailable: false, canRead: true, canTrade: false },
    { name: 'an account before its snapshot loads', hasSnapshot: false, canRead: true, canTrade: false },
  ])('$name: reads $canRead, trades $canTrade', ({
    canRead, canTrade, ...params
  }) => {
    const global = buildGlobal(params);

    expect(selectCanReadPerps(global)).toBe(canRead);
    expect(selectPerpsTradeBlockReason(global, BTC_ID) === undefined).toBe(canTrade);
  });

  it('reads nothing in a build without Perps', () => {
    const unsupported = jest.replaceProperty(config, 'IS_PERPS_SUPPORTED', false);
    try {
      expect(selectCanReadPerps(buildGlobal())).toBe(false);
    } finally {
      unsupported.restore();
    }
  });
});

describe('selectPerpsTradeBlockReason', () => {
  it('lets a tradable market through', () => {
    expect(selectPerpsTradeBlockReason(buildGlobal(), BTC_ID)).toBeUndefined();
  });

  it('gives the account reason first', () => {
    expect(selectPerpsTradeBlockReason(buildGlobal({ isTradingAvailable: false }), BTC_ID))
      .toBe('PerpsUnsupportedAccount');
  });

  it('gives the market reason for a market that cannot be traded', () => {
    expect(selectPerpsTradeBlockReason(buildGlobal(), ETH_ID)).toBe('PerpsTradingUnavailable');
  });

  it.each<[string, Partial<ApiPerpsOperation>, string | undefined]>([
    ['a running operation', { state: 'running' }, 'PerpsOperationPending'],
    ['an unknown outcome', { state: 'unknown' }, undefined],
    ['an acknowledged unknown outcome', { state: 'unknown', acknowledgedAt: 1 }, undefined],
    ['a completed operation', { state: 'completed' }, undefined],
    ['an unfinished withdrawal', { state: 'partial' }, undefined],
  ])('treats %s as blocking: %s', (_, operation, reason) => {
    expect(selectPerpsTradeBlockReason(buildGlobal({ operations: [operation] }), BTC_ID)).toBe(reason);
  });

  it('does not block any order when a filled close is only waiting for its withdrawal', () => {
    const global = buildGlobal({
      operations: [{
        state: 'partial', kind: 'close', assetId: ETH_ID, orderStatus: 'filled', orderId: 1,
      }],
    });

    expect(selectPerpsTradeBlockReason(global, BTC_ID, 'reduce')).toBeUndefined();
    expect(selectPerpsTradeBlockReason(global, BTC_ID, 'open')).toBeUndefined();
    expect(selectPerpsTradeBlockReason(global, BTC_ID, 'close')).toBeUndefined();
  });

  it.each([
    ['close', false, ETH_ID, undefined],
    ['close', true, ETH_ID, 'PerpsOperationPending'],
    ['reduce', undefined, ETH_ID, 'PerpsOperationPending'],
    ['increase', undefined, ETH_ID, 'PerpsOperationPending'],
    ['open', undefined, ETH_ID, 'PerpsOperationPending'],
    ['close', false, BTC_ID, 'PerpsOperationPending'],
  ] as const)('answers a %s (to the wallet: %s) beside an order of unknown outcome on %s with %s', (
    kind, shouldWithdrawToWallet, assetId, reason,
  ) => {
    const global = buildGlobal({
      operations: [{ state: 'running', stage: 'trade', assetId, canCloseOtherMarkets: true }],
    });

    expect(selectPerpsTradeBlockReason(global, BTC_ID, kind, shouldWithdrawToWallet)).toBe(reason);
  });
});

describe('selectPerpsTradeBlockReason in the user\'s region', () => {
  it.each<[RegionAccess, ApiPerpsOperationKind, string | undefined]>([
    [undefined, 'open', undefined],
    ['available', 'open', undefined],
    ['close_only', 'open', 'PerpsRegionCloseOnly'],
    ['close_only', 'increase', 'PerpsRegionCloseOnly'],
    ['close_only', 'leverage', 'PerpsRegionCloseOnly'],
    ['close_only', 'reduce', undefined],
    ['close_only', 'close', undefined],
    ['restricted', 'open', 'PerpsRegionRestricted'],
    ['restricted', 'reduce', 'PerpsRegionRestricted'],
    ['restricted', 'close', 'PerpsRegionRestricted'],
  ])('a region of %s gives %s the reason %s', (regionAccess, kind, reason) => {
    expect(selectPerpsTradeBlockReason(buildGlobal({ regionAccess }), BTC_ID, kind)).toBe(reason);
  });

  it('treats an order of unknown kind as an opening', () => {
    expect(selectPerpsTradeBlockReason(buildGlobal({ regionAccess: 'close_only' }), BTC_ID))
      .toBe('PerpsRegionCloseOnly');
  });

  it('gives the account reason first', () => {
    expect(selectPerpsTradeBlockReason(buildGlobal({ regionAccess: 'restricted', isTradingAvailable: false }), BTC_ID))
      .toBe('PerpsUnsupportedAccount');
  });

  it('takes the developer override over the backend', () => {
    expect(selectPerpsTradeBlockReason(
      buildGlobal({ regionAccess: 'restricted', regionAccessOverride: 'available' }), BTC_ID, 'open',
    )).toBeUndefined();
    expect(selectPerpsTradeBlockReason(buildGlobal({ regionAccessOverride: 'close_only' }), BTC_ID, 'open'))
      .toBe('PerpsRegionCloseOnly');
  });
});

describe('selectHasOtherPerpsAccount', () => {
  const byChain = { arbitrum: { address: '0x2' } };

  it.each([
    ['no other wallet', {}, false],
    ['another wallet that can trade', { '1-mainnet': { type: 'mnemonic', byChain } }, true],
    ['another wallet that is view-only', { '1-mainnet': { type: 'view', byChain } }, false],
    ['a wallet of the other network', { '1-testnet': { type: 'mnemonic', byChain } }, false],
  ])('%s', (_, otherAccounts, expected) => {
    const global = buildGlobal();

    expect(selectHasOtherPerpsAccount({
      ...global,
      accounts: { ...global.accounts!, byId: { ...global.accounts!.byId, ...otherAccounts } },
    } as GlobalState)).toBe(expected);
  });
});

describe('selectOperationBannerKeys', () => {
  const USDC_TOKEN_ID = 'arbitrum:0xaf88d065e77c8cC2239327C5EDb3A432268e5831';

  it('shows the operation in progress and the newest stopped one, and none for a completed one', () => {
    const global = buildGlobal({
      operations: [
        { id: 'running', state: 'running', stage: 'deposit' },
        { id: 'filled', state: 'completed' },
        { id: 'rejected', state: 'failed', error: 'PerpsOrderRejected' },
      ],
    });

    expect(selectOperationBannerKeys(global, {})).toEqual({ inProgress: 'perps:running', stopped: 'perps:rejected' });
    expect(selectOperationBannerKeys(buildGlobal({ operations: [{ state: 'completed' }] }), {})).toEqual({});
  });

  it.each<[string, Partial<ApiPerpsOperation>]>([
    ['a partial fill', { state: 'completed', error: 'PerpsPartialFill' }],
    ['refused proceeds', { kind: 'close', state: 'completed', error: 'PerpsWithdrawalRejected: x' }],
    ['a failed withdrawal', { kind: 'withdraw', assetId: 'USDC', state: 'failed' }],
  ])('counts %s as stopped', (_, operation) => {
    expect(selectOperationBannerKeys(buildGlobal({ operations: [{ id: 'op', ...operation }] }), {}).stopped)
      .toBe('perps:op');
  });

  it('counts a close whose long operation stopped at sending its proceeds as stopped, whatever its own state', () => {
    const longOperations = [{
      id: 'close',
      kind: 'perpsOrder',
      state: 'needsAttention',
      steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'failed' }],
      error: { code: 'withdrawal_failed', message: 'The withdrawal was not sent.' },
      order: { kind: 'close', assetId: BTC_ID, address: '0x1', amount: '10', withdrawalAmount: '9.5' },
    } as unknown as ApiOperation];
    const global = buildGlobal({ operations: [{ id: 'close', kind: 'close', state: 'completed' }], longOperations });

    expect(selectOperationBannerKeys(global, {})).toEqual({ stopped: 'perps:close' });
  });

  it('gives a banner to a refusal of an outdated review unless the review told of it', () => {
    const global = buildGlobal({ operations: [{ id: 'refused', state: 'failed', error: 'PerpsQuoteExpired' }] });

    expect(selectOperationBannerKeys(global, {})).toEqual({ stopped: 'perps:refused' });
    global.perps = { ...global.perps, hiddenOperationStates: { refused: 'failed' } };
    expect(selectOperationBannerKeys(global, {})).toEqual({});
  });

  it('gives no banner to an order that sent nothing, and keeps the banner of an earlier one that stopped', () => {
    const global = buildGlobal({
      operations: [
        { id: 'rejected', state: 'failed', error: 'PerpsOrderRejected' },
        { id: 'unsent', state: 'failed', stage: 'preparing', error: 'PerpsInsufficientUsdc' },
      ],
    });

    expect(selectOperationBannerKeys(global, {})).toEqual({ stopped: 'perps:rejected' });
  });

  it('hides a stopped operation once a later order or withdrawal puts its funds to use', () => {
    const global = buildGlobal({
      operations: [{ id: 'rejected', state: 'failed' }, { id: 'withdrawal', kind: 'withdraw', state: 'completed' }],
    });

    expect(selectOperationBannerKeys(global, {}).stopped).toBeUndefined();
  });

  it('hides an operation whose banner the user closed until its state changes', () => {
    const global = buildGlobal({ operations: [{ id: 'op-1', state: 'failed' }] });

    expect(selectOperationBannerKeys(global, {}).stopped).toBe('perps:op-1');
    expect(selectOperationBannerKeys({
      ...global,
      perps: { ...global.perps, hiddenOperationStates: { 'op-1': 'failed' } },
    }, {}).stopped).toBeUndefined();
    expect(selectOperationBannerKeys({
      ...global,
      perps: { ...global.perps, hiddenOperationStates: { 'op-1': 'running' } },
    }, {}).stopped).toBe('perps:op-1');
  });

  it('keeps the banner of a failure, with its Retry, beside the toast that tells it', () => {
    const global = buildGlobal({ operations: [{ id: 'trade', state: 'failed' }] });
    global.perps.feedback = { accountId: ACCOUNT_ID, operationId: 'trade', phase: 'failed' };
    global.byAccountId[ACCOUNT_ID].perpsReceipts = { trade: { quote: {} as ApiPerpsQuote } };

    expect(selectOperationBannerKeys(global, {}).stopped).toBe('perps:trade');
  });

  it('keeps the banner of a close filled in part, with Close the Rest, beside the toast that tells it', () => {
    const global = buildGlobal({
      operations: [{ id: 'close', kind: 'close', state: 'completed', error: 'PerpsPartialFill' }],
    });
    global.perps.feedback = { accountId: ACCOUNT_ID, operationId: 'close', phase: 'done' };
    global.byAccountId[ACCOUNT_ID].perpsReceipts = { close: { quote: {} as ApiPerpsQuote } };

    expect(selectOperationBannerKeys(global, {}).stopped).toBe('perps:close');
  });

  it('keeps the banner of a close whose withdrawal waits for the user beside the toast that asks for it', () => {
    const global = buildGlobal({
      operations: [{
        id: 'close', kind: 'close', state: 'partial', stage: 'withdrawal', orderId: 1, orderStatus: 'filled',
      }],
    });
    global.perps.feedback = { accountId: ACCOUNT_ID, operationId: 'close', phase: 'authorize' };
    global.byAccountId[ACCOUNT_ID].perpsReceipts = { close: { quote: {} as ApiPerpsQuote } };
    const { inProgress, stopped } = selectOperationBannerKeys(global, {});

    expect([inProgress, stopped]).toContain('perps:close');
  });

  it('leaves an order to the toast of its start while the toast shows, and shows its banner after', () => {
    const global = buildGlobal({ operations: [{ id: 'trade', state: 'running', stage: 'trade' }] });
    const withToast = (operationId: string): GlobalState => ({
      ...global,
      successToast: { tone: 'green', detail: '', assets: [], id: 1, target: { type: 'perpsOperation', operationId } },
    });

    expect(selectOperationBannerKeys(withToast('trade'), {}).inProgress).toBeUndefined();
    expect(selectOperationBannerKeys(withToast('other'), {}).inProgress).toBe('perps:trade');
    expect(selectOperationBannerKeys(global, {}).inProgress).toBe('perps:trade');
  });

  it('keeps the slot of an order its toast tells of empty, rather than giving it to an older order', () => {
    const global = buildGlobal({
      operations: [
        { id: 'older', state: 'running', createdAt: 1 },
        { id: 'newer', state: 'running', createdAt: 2 },
      ],
    });
    global.perps.feedback = { accountId: ACCOUNT_ID, operationId: 'newer', phase: 'done' };
    global.byAccountId[ACCOUNT_ID].perpsReceipts = { newer: { quote: {} as ApiPerpsQuote } };

    expect(selectOperationBannerKeys(global, {}).inProgress).toBeUndefined();
    expect(selectOperationBannerKeys({ ...global, perps: { ...global.perps, feedback: undefined } }, {}).inProgress)
      .toBe('perps:newer');
  });

  it('leaves an order to its confirmation while the confirmation sends it', () => {
    const global = buildGlobal({ operations: [{ id: 'trade', state: 'running' }] });
    const trade = { id: 'confirmation', accountId: ACCOUNT_ID, operationId: 'trade' } as PerpsTradeState;

    expect(selectOperationBannerKeys({
      ...global,
      perps: { ...global.perps, trade: { ...trade, step: 'progress' } },
    }, {}).inProgress).toBeUndefined();
    expect(selectOperationBannerKeys({
      ...global,
      perps: { ...global.perps, trade: { ...trade, step: 'status' } },
    }, {}).inProgress).toBe('perps:trade');
  });

  it('keeps the banner when a toast without its quote cannot show', () => {
    const global = buildGlobal({ operations: [{ id: 'trade', state: 'failed' }] });
    global.perps.feedback = { accountId: ACCOUNT_ID, operationId: 'trade', phase: 'failed' };

    expect(selectOperationBannerKeys(global, {}).stopped).toBe('perps:trade');
  });

  it('shows a market the banners of its own orders, and a wallet token those of the orders that move it', () => {
    const global = buildGlobal({
      operations: [
        { id: 'eth', assetId: ETH_ID, state: 'running' },
        { id: 'withdrawal', kind: 'withdraw', assetId: 'USDC', state: 'failed' },
      ],
    });

    expect(selectOperationBannerKeys(global, { assetId: ETH_ID })).toEqual({ inProgress: 'perps:eth' });
    expect(selectOperationBannerKeys(global, { assetId: BTC_ID })).toBeUndefined();
    expect(selectOperationBannerKeys(global, { isFutures: true }))
      .toEqual({ inProgress: 'perps:eth', stopped: 'perps:withdrawal' });
    expect(selectOperationBannerKeys(global, { tokenId: USDC_TOKEN_ID })).toEqual({ stopped: 'perps:withdrawal' });
  });
});

describe('selectPerpsUnavailableReason', () => {
  it.each([
    { name: 'a software wallet', expected: undefined },
    { name: 'a viewed wallet with an Arbitrum address, which reads Futures', isViewAccount: true, expected: undefined },
    { name: 'an account without an Arbitrum address', hasArbitrum: false, expected: 'PerpsRequiresMultichainWallet' },
    {
      name: 'a viewed wallet without an Arbitrum address',
      hasArbitrum: false,
      isViewAccount: true,
      expected: 'PerpsRequiresOwnWallet',
    },
    { name: 'testnet', isTestnet: true, expected: 'PerpsUnsupportedAccount' },
  ])('$name: $expected', ({ name: _, expected, ...params }) => {
    expect(selectPerpsUnavailableReason(buildGlobal(params))).toBe(expected);
  });
});

describe('selectShouldShowPerpsOnboarding', () => {
  it('shows onboarding to an account with no positions that has never traded', () => {
    expect(selectShouldShowPerpsOnboarding(buildGlobal({ positions: [], hasActivityHistory: false }))).toBe(true);
  });

  it.each([
    ['the history has not loaded', { positions: [] }],
    ['the account has traded', { positions: [], hasActivityHistory: true }],
    ['a position is open', { hasActivityHistory: false }],
    ['a trade is pending', { positions: [], hasActivityHistory: false, operations: [{ state: 'running' as const }] }],
    ['a trade of this session has completed', {
      positions: [], hasActivityHistory: false, operations: [{ state: 'completed' as const }],
    }],
    ['the user closed it', { positions: [], hasActivityHistory: false, dismissedHomeBannerIds: ['perps-onboarding'] }],
    ['the region allows only closing', {
      positions: [], hasActivityHistory: false, regionAccess: 'close_only' as const,
    }],
    ['the region allows only withdrawing', {
      positions: [], hasActivityHistory: false, regionAccess: 'restricted' as const,
    }],
  ])('hides onboarding when %s', (_, params) => {
    expect(selectShouldShowPerpsOnboarding(buildGlobal(params))).toBe(false);
  });

  it('expects onboarding before the first snapshot only once the history loads', () => {
    expect(selectIsPerpsOnboardingExpected(buildGlobal({ hasSnapshot: false, hasActivityHistory: false }))).toBe(true);
    expect(selectIsPerpsOnboardingExpected(buildGlobal({ hasSnapshot: false }))).toBe(false);
  });

  it('keeps onboarding after a withdrawal from the balance, which is not a trade', () => {
    expect(selectShouldShowPerpsOnboarding(buildGlobal({
      positions: [], hasActivityHistory: false, operations: [{ kind: 'withdraw', state: 'completed' }],
    }))).toBe(true);
  });

  it('hides onboarding while a withdrawal from the balance is pending', () => {
    expect(selectShouldShowPerpsOnboarding(buildGlobal({
      positions: [], hasActivityHistory: false, operations: [{ kind: 'withdraw', state: 'running' }],
    }))).toBe(false);
  });
});

describe('isPerpsSnapshotStale', () => {
  const snapshot = { positions: [], unavailableDexs: [] } as unknown as PerpsAccountSnapshot;

  it('treats positions as fresh for a minute after a complete read', () => {
    expect(isPerpsSnapshotStale({ ...snapshot, timestamp: Date.now() - 30_000 })).toBe(false);
    expect(isPerpsSnapshotStale({ ...snapshot, timestamp: Date.now() - 61_000 })).toBe(true);
  });

  it('treats a read that missed a book as stale at once', () => {
    const partial = { ...snapshot, timestamp: Date.now(), unavailableDexs: ['xyz'] };
    expect(isPerpsSnapshotStale(partial)).toBe(true);
    expect(isPerpsSnapshotStale(partial, 'xyz')).toBe(true);
    expect(isPerpsSnapshotStale(partial, '')).toBe(false);
    expect(isPerpsSnapshotStale({ ...partial, timestamp: Date.now() - 61_000 }, '')).toBe(true);
  });
});

it('uses live marks only while the position snapshot and stream are current', () => {
  const position = { ...buildPosition(BTC_ID), side: 'short' as const, liquidationWarningPrice: '116' };
  const live = { markPx: '116', midPx: '116', dayNtlVlm: '1000' };
  expect(isPerpsPositionAtRisk(position, live, true)).toBe(false);
  expect(isPerpsPositionAtRisk(position, live, false)).toBe(true);
  const warned = { ...position, isNearLiquidation: true };
  const safe = { ...live, markPx: '115.99999999999999999' };
  expect(isPerpsPositionAtRisk(warned, safe, false)).toBe(false);
  expect(isPerpsPositionAtRisk(warned, safe, true)).toBe(true);
  const disconnected = updatePerpsLiveContexts(buildGlobal(), { [BTC_ID]: { ...safe, isFallbackMark: true } });
  expect(isPerpsPositionAtRisk(warned, disconnected.perps.liveContextById?.[BTC_ID], false)).toBe(true);
  const reconnected = updatePerpsLiveContexts(disconnected, { [BTC_ID]: safe });
  expect(isPerpsPositionAtRisk(warned, reconnected.perps.liveContextById?.[BTC_ID], false)).toBe(false);
  expect(isPerpsPositionAtRisk(position, { ...live, markPx: '117', isFallbackMark: true }, false)).toBe(false);
});

describe('selectPerpsMarketAssetsById', () => {
  it('returns the same object while the catalogue stays the same', () => {
    const global = buildGlobal();

    expect(selectPerpsMarketAssetsById({ ...global, isFuturesOpen: true })).toBe(selectPerpsMarketAssetsById(global));
  });
});

describe('selectAccountPerpsEquity', () => {
  it('gives the equity of the current account\'s open positions unless Futures is known to be off', () => {
    const global = buildGlobal();
    const snapshot = selectAccountPerps(global, ACCOUNT_ID)!.snapshot!;
    const withEquity = updatePerpsSnapshot(global, ACCOUNT_ID, { ...snapshot, totalEquity: '1234567' });

    expect(selectAccountPerpsEquity(withEquity, ACCOUNT_ID)).toBe('1234567');
    expect(selectAccountPerpsEquity({ ...withEquity, isFuturesEnabled: undefined }, ACCOUNT_ID)).toBe('1234567');
    expect(selectAccountPerpsEquity({ ...withEquity, isFuturesEnabled: false }, ACCOUNT_ID)).toBeUndefined();
  });

  it('leaves out the cached positions of an account that is not current', () => {
    const global = buildGlobal();
    const snapshot = selectAccountPerps(global, ACCOUNT_ID)!.snapshot!;
    const withEquity = updatePerpsSnapshot(global, ACCOUNT_ID, { ...snapshot, totalEquity: '1234567' });

    expect(selectAccountPerpsEquity({ ...withEquity, currentAccountId: '1-mainnet' }, ACCOUNT_ID)).toBeUndefined();
  });
});

describe('selectTotalBalancePerpsReading', () => {
  it('polls the open positions where neither Home\'s positions block nor Futures reads them', () => {
    const global = buildGlobal();

    expect(selectTotalBalancePerpsReading(global)).toBeUndefined();
    expect(selectTotalBalancePerpsReading({ ...global, isFuturesOpen: true })).toBeUndefined();
    expect(selectTotalBalancePerpsReading({ ...global, areSettingsOpen: true })).toBe('poll');
    expect(selectTotalBalancePerpsReading({ ...global, isExploreOpen: true })).toBe('poll');
    expect(selectTotalBalancePerpsReading({ ...global, isPortfolioOpen: true })).toBe('poll');
    // Adding or importing a wallet, which may leave Settings open under it in landscape
    expect(selectTotalBalancePerpsReading({ ...global, appState: AppState.Auth, areSettingsOpen: true }))
      .toBeUndefined();
    expect(selectTotalBalancePerpsReading({ ...global, isFuturesEnabled: false, areSettingsOpen: true }))
      .toBeUndefined();
  });

  it('loads them once for an account without open positions, and polls again after a failed load', () => {
    const empty = { ...buildGlobal({ positions: [] }), isExploreOpen: true };
    const missing = { ...buildGlobal({ hasSnapshot: false }), isExploreOpen: true };

    expect(selectTotalBalancePerpsReading(empty)).toBe('once');
    expect(selectTotalBalancePerpsReading(missing)).toBe('once');
    expect(selectTotalBalancePerpsReading(markPerpsSnapshotLoadFailed(missing, ACCOUNT_ID))).toBe('poll');
  });

  it('polls them while a load misses some books, which may hold positions the balance leaves out', () => {
    const empty = { ...buildGlobal({ positions: [] }), isExploreOpen: true };
    const failed = markPerpsSnapshotLoadFailed(empty, ACCOUNT_ID);
    const incompleteLoad = {
      positions: [],
      totalEquity: '0',
      totalPnl: '0',
      timestamp: 2,
      unavailableDexs: ['xyz'],
    } as ApiPerpsAccountSnapshot;

    expect(selectTotalBalancePerpsReading(updatePerpsSnapshot(empty, ACCOUNT_ID, incompleteLoad))).toBe('poll');
    // Such a load clears the failure of the one before it, and keeps polling all the same
    const afterFailure = updatePerpsSnapshot(failed, ACCOUNT_ID, incompleteLoad);
    expect(selectAccountPerps(afterFailure, ACCOUNT_ID)?.isSnapshotLoadFailed).toBeUndefined();
    expect(selectTotalBalancePerpsReading(afterFailure)).toBe('poll');
    expect(selectTotalBalancePerpsReading(updatePerpsSnapshot(
      { ...buildGlobal({ hasSnapshot: false }), isExploreOpen: true }, ACCOUNT_ID, incompleteLoad,
    ))).toBe('poll');
  });

  it('reads them under a token opened from the wallet, which hides the positions block in either layout', () => {
    const global = updateCurrentAccountState(buildGlobal(), { currentTokenId: 'toncoin' });

    expect(selectIsPerpsWalletBlockVisible(global)).toBe(false);
    expect(selectTotalBalancePerpsReading(global)).toBe('poll');
  });

  it('reads them on a list of the wallet, where landscape may never have mounted the overview with the block', () => {
    const global = buildGlobal({ positions: [] });
    const buildWithState = (partial: Parameters<typeof updateCurrentAccountState>[1]) => (
      updateCurrentAccountState(global, partial)
    );
    const collection = { address: 'collection' } as ApiNftCollection;
    const lists = [
      buildWithState({ activeContentTab: ContentTab.Assets }),
      buildWithState({ activeContentTab: ContentTab.Activity }),
      buildWithState({ activeContentTab: ContentTab.Nft }),
      buildWithState({ activeContentTab: ContentTab.Overview, nfts: { currentCollection: collection } }),
      buildWithState({ activeContentTab: ContentTab.Nft, nfts: { selectedNfts: [{ address: 'nft' } as ApiNft] } }),
    ];

    expect(selectIsPerpsWalletBlockReading(buildWithState({ activeContentTab: ContentTab.Overview }))).toBe(true);
    expect(selectTotalBalancePerpsReading(buildWithState({ activeContentTab: ContentTab.Overview }))).toBeUndefined();
    for (const list of lists) {
      // In portrait the block stays under the list, and only stops reading
      expect(selectIsPerpsWalletBlockVisible(list)).toBe(true);
      expect(selectIsPerpsWalletBlockReading(list)).toBe(false);
      expect(selectTotalBalancePerpsReading(list)).toBe('once');
    }
  });
});

function buildGlobal({
  isTestnet = false,
  hasArbitrum = true,
  isViewAccount = false,
  hasSnapshot = true,
  isTradingAvailable = true,
  positions = [buildPosition(BTC_ID)],
  operations = [],
  longOperations,
  hasActivityHistory,
  dismissedHomeBannerIds,
  regionAccess,
  regionAccessOverride,
}: {
  isTestnet?: boolean;
  hasArbitrum?: boolean;
  isViewAccount?: boolean;
  hasSnapshot?: boolean;
  isTradingAvailable?: boolean;
  positions?: ApiPerpsAccountPosition[];
  operations?: Partial<ApiPerpsOperation>[];
  longOperations?: ApiOperation[];
  hasActivityHistory?: boolean;
  dismissedHomeBannerIds?: string[];
  regionAccess?: RegionAccess;
  regionAccessOverride?: NonNullable<RegionAccess>;
} = {}): GlobalState {
  let global: GlobalState = {
    ...INITIAL_STATE,
    appState: AppState.Main,
    isFuturesEnabled: true,
    perpsRegionAccess: regionAccess,
    currentAccountId: ACCOUNT_ID,
    accounts: {
      byId: {
        [ACCOUNT_ID]: {
          type: isViewAccount ? 'view' : 'mnemonic',
          byChain: {
            ton: { address: 'ton-address' },
            ...(hasArbitrum && { arbitrum: { address: '0x1' } }),
          },
        },
      },
    },
    settings: {
      ...INITIAL_STATE.settings,
      isTestnet,
      byAccountId: { [ACCOUNT_ID]: { dismissedHomeBannerIds } },
      ...(regionAccessOverride && { developerSettingsOverrides: { perpsRegionAccess: regionAccessOverride } }),
    },
    byAccountId: {
      [ACCOUNT_ID]: {
        operations: longOperations,
        perpsOperations: Object.fromEntries(operations.map((operation, index) => {
          const id = operation.id ?? `op-${index}`;
          return [id, {
            id,
            accountId: ACCOUNT_ID,
            assetId: BTC_ID,
            kind: 'open',
            state: 'running',
            stage: operation.state === 'failed' ? 'finished' : 'preparing',
            createdAt: index,
            ...operation,
          } as ApiPerpsOperation];
        })),
      },
    },
  };

  global = updatePerpsMarket(global, buildPerpsMarketFixture([
    buildAsset(BTC_ID, true),
    buildAsset(ETH_ID, false),
  ]));

  if (hasSnapshot) {
    global = updatePerpsSnapshot(global, ACCOUNT_ID, {
      ...buildPerpsMarketFixture(),
      positions,
      totalEquity: '0',
      totalPnl: '0',
      timestamp: 1,
      unavailableDexs: [],
      tradingAvailability: isTradingAvailable
        ? { isAvailable: true }
        : { isAvailable: false, reason: 'PerpsUnsupportedAccount' },
    } as ApiPerpsSnapshot);
  }

  return updateAccountPerps(global, ACCOUNT_ID, { hasActivityHistory });
}

function buildAsset(id: string, isAvailable: boolean) {
  return {
    id,
    tradingAvailability: isAvailable ? { isAvailable } : { isAvailable, reason: 'PerpsTradingUnavailable' },
  } as ApiPerpsMarketAsset;
}

function buildPosition(assetId: string) {
  return { id: `${ACCOUNT_ID}/${assetId}`, assetId } as ApiPerpsAccountPosition;
}
