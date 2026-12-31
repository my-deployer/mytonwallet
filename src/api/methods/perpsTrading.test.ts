import { deflateRawSync } from 'zlib';

import type MockSocket from '../../util/__mocks__/reconnectingWebsocket';
import type {
  ApiPerpsBuildBalanceWithdrawResult, ApiPerpsDraftRequest, ApiPerpsEstimatePositionResult, ApiPerpsExchangeTypedData,
  ApiPerpsOperation, ApiPerpsOrderOperation, ApiPerpsTradeIntent, ApiUpdate,
} from '../types';
import { ApiCommonError, ApiTransactionError, EvmSmartAccountError } from '../types';

import { ARBITRUM_USDC_MAINNET, BRILLIANT_API_BASE_URL, TON_USDT_MAINNET } from '../../config';
import { Big } from '../../lib/big.js';
import { getChainConfig } from '../../util/chain';
import Deferred from '../../util/Deferred';
import { explainApiTransferFee } from '../../util/fee/transferFee';
import { fetchWithRetry, fetchWithTimeout } from '../../util/fetch';
import { focusAwareDelay } from '../../util/focusAwareDelay';
import { pause } from '../../util/schedulers';
import { buildTokenId } from '../../util/tokenId';
import depositFixture from '../../../tests/fixtures/perpsDeposit.json';
import { perpsWithdrawalFixture } from '../../../tests/helpers/perpsWithdrawal';
import { mockWebLocks } from '../../../tests/helpers/webLocks';
import { chains } from '../chains';
import * as perpsSigner from '../chains/evm/perps';
import { fetchMaybeStoredAccount, fetchStoredAddress, fetchStoredChainAccount } from '../common/accounts';
import * as backend from '../common/backend';
import { setBackendConfigCache } from '../common/cache';
import { watchHyperliquidAccount } from '../common/hyperliquidAccountStream';
import { readHyperliquidBookPrice, waitForHyperliquidBookPrice } from '../common/hyperliquidBook';
import { postHyperliquidInfo, readPerpsLiveMid } from '../common/hyperliquidInfo';
import { fetchHyperliquidWithdrawalState } from '../common/hyperliquidPositions';
import { registerOperationKind } from '../common/longOperations';
import { assertNearIntentsDepositIntegrity } from '../common/nearIntentsDeposit';
import { setOperationsUpdater } from '../common/operations';
import { PERPS_SWAP_DEPOSIT_EXECUTE_TIMEOUT_MS } from '../common/perps';
import { getPerpsAssets, getPerpsAssetsFetchedAt, getPerpsTradingAssets } from '../common/perpsAssets';
import { isPerpsFeeWithinLimit } from '../common/perpsPresentation';
import { balanceRefreshRequests } from '../common/polling/balanceRefresh';
import { getTokenById } from '../common/tokens';
import { ApiServerError } from '../errors';
import { setIsBackendTransportEnabled } from '../transport';
import { futuresRouteOrderEstimate } from './futuresRouteEstimate';
import { futuresRouteOrderKind } from './futuresRouteOrders';
import {
  destroyOperations, initOperations, operationsDismiss, operationsGetAll, operationsResume,
} from './operations';
import {
  estimatePerpsDepositFundingGasUsdc,
  executePerpsClosePosition,
  executePerpsIncreaseFromSwap,
  executePerpsModifyPosition,
  executePerpsOpenFromBalance,
  executePerpsOpenFromSwap,
  executePerpsOpenPosition,
  executePerpsOpenPositionFromBalance,
  executePerpsWithdrawMargin,
  findPerpsNativeDepositAsset,
  hasPerpsDepositMovedToRoute,
  isPerpsRouteDeposit,
  perpsBuildWithdrawal,
  perpsCheckActivityStatus,
  perpsEstimateModifyPosition,
  perpsEstimatePosition,
  perpsGetActivities,
  perpsGetAsset,
  perpsGetAssets,
  perpsQuoteBalanceDeposit,
  perpsQuoteOpenBudget,
  perpsWithdrawReleasedMargin,
  readPerpsPositions as perpsGetPositions,
  resolvePerpsSwapSource,
  submitPerpsUnifiedBalanceDeposit,
} from './perps';
import { requestPerpsPositionsRefresh } from './perpsPositions';
import {
  destroyPerpsTrading,
  executePerpsRouteOrder,
  initPerpsTrading,
  perpsCheckBalanceWithdrawalBridge,
  perpsExecuteBalanceWithdrawal,
  perpsExecuteReviewedOrder,
  perpsGetActivityHistory,
  perpsGetAssetDetail,
  perpsGetCandles,
  perpsGetFundingRequirements,
  perpsGetLeverageEstimate,
  perpsGetMarketSnapshot,
  perpsGetOpenBudget,
  perpsGetSnapshot,
  perpsOpenFromBalance,
  perpsPrepareBalanceDeposit,
  perpsPrepareBalanceWithdrawal,
  perpsPrepareOrder,
  perpsPrepareWithdrawal,
  perpsPreviewOpen,
  perpsPreviewOrder,
  perpsReconcileOperation,
  perpsRetryWithdrawal,
  perpsSubmitBalanceDeposit,
  perpsWatchPrices,
  perpsWithdrawMargin,
  reservePerpsRouteOrder,
} from './perpsTrading';

jest.mock('../../config', () => ({ ...jest.requireActual('../../config') }));
jest.mock('../chains', () => {
  const chains = {
    arbitrum: {
      fetchPrivateKeyString: jest.fn(),
      fetchTokenDecimals: jest.fn(),
      getWalletAssets: jest.fn(),
      estimatePerpsDepositNetworkFee: jest.fn(),
      normalizeAddress: (address: string) => address.toLowerCase(),
    },
    ton: {
      checkTransactionDraft: jest.fn(),
      fetchTokenDecimals: jest.fn(),
      getWalletAssets: jest.fn(),
      normalizeAddress: (address: string) => address,
      submitGasfullTransfer: jest.fn(),
    },
  };
  return { __esModule: true, chains, default: chains };
});
jest.mock('../common/tokens', () => ({ ...jest.requireActual('../common/tokens'), getTokenById: jest.fn() }));
jest.mock('../common/accounts', () => ({
  fetchMaybeStoredAccount: jest.fn(),
  fetchStoredChainAccount: jest.fn(),
  fetchStoredAddress: jest.fn(),
}));
jest.mock('../common/nearIntentsDeposit', () => ({ assertNearIntentsDepositIntegrity: jest.fn() }));
jest.mock('../common/perpsAssets', () => ({
  getPerpsAssets: jest.fn(),
  getPerpsAssetsFetchedAt: jest.fn(),
  getPerpsTradingAssets: jest.fn(),
}));
jest.mock('../environment', () => ({ getEnvironment: () => ({ apiHeaders: {} }) }));
const mockGetPerpsAsset = jest.fn();
jest.mock('../transport/BackendTransportSdk', () => ({
  getBackendTransportSdk: () => ({ getPerpsAsset: mockGetPerpsAsset }),
}));
jest.mock('../../util/reconnectingWebsocket');
jest.mock('../common/hyperliquidBook', () => ({
  destroyHyperliquidBook: jest.fn(),
  readHyperliquidBookPrice: jest.fn(),
  waitForHyperliquidBookPrice: jest.fn(),
  watchHyperliquidPreviewPrice: jest.fn(),
}));
jest.mock('../common/hyperliquidInfo', () => ({
  ...jest.requireActual('../common/hyperliquidInfo'),
  postHyperliquidInfo: jest.fn(),
  readPerpsLiveMid: jest.fn(),
}));
jest.mock('../../util/fetch', () => ({
  ...jest.requireActual('../../util/fetch'),
  fetchWithRetry: jest.fn(), fetchWithTimeout: jest.fn(), handleFetchErrors: jest.fn(),
}));
jest.mock('../common/hyperliquidPositions', () => ({
  ...jest.requireActual('../common/hyperliquidPositions'),
  fetchHyperliquidWithdrawalState: jest.fn(),
}));
jest.mock('./perpsPositions', () => ({
  ...jest.requireActual('./perpsPositions'),
  requestPerpsPositionsRefresh: jest.fn(),
}));
jest.mock('./futuresRouteEstimate', () => ({ futuresRouteOrderEstimate: jest.fn() }));
jest.mock('./perps', () => ({
  perpsBuildWithdrawal: jest.fn(),
  perpsCheckActivityStatus: jest.fn(),
  perpsEstimateModifyPosition: jest.fn(),
  perpsEstimateMarginTopUp: jest.requireActual('./perps').perpsEstimateMarginTopUp,
  executePerpsMarginTopUp: jest.requireActual('./perps').executePerpsMarginTopUp,
  perpsGetActivities: jest.fn(),
  perpsQuoteBalanceDeposit: jest.fn(),
  perpsGetAsset: jest.fn(),
  perpsGetAssets: jest.fn(),
  perpsGetAssetChart: jest.requireActual('./perps').perpsGetAssetChart,
  perpsEstimatePosition: jest.fn(),
  perpsQuoteOpenBudget: jest.fn(),
  readPerpsPositions: jest.fn(),
  estimatePerpsDepositFundingGasUsdc: jest.fn().mockResolvedValue('0'),
  executePerpsOpenPosition: jest.fn(),
  executePerpsModifyPosition: jest.fn(),
  executePerpsClosePosition: jest.fn(),
  submitPerpsUnifiedBalanceDeposit: jest.fn(),
  executePerpsWithdrawMargin: jest.fn(),
  executePerpsOpenFromBalance: jest.fn(),
  executePerpsIncreaseFromSwap: jest.fn(),
  executePerpsOpenFromSwap: jest.fn(),
  executePerpsOpenPositionFromBalance: jest.fn(),
  fetchPerpsFeeDiscountWallet: jest.requireActual('./perps').fetchPerpsFeeDiscountWallet,
  resolvePerpsSwapSource: jest.fn(),
  hasPerpsDepositMovedToRoute: jest.fn(),
  isPerpsRouteDeposit: jest.fn(),
  findPerpsNativeDepositAsset: jest.fn(),
  getPerpsWallet: jest.requireActual('./perps').getPerpsWallet,
  perpsWithdrawReleasedMargin: jest.fn(),
  checkSwapDepositAddress: jest.requireActual('./perps').checkSwapDepositAddress,
  prepareSwapDepositPayment: jest.requireActual('./perps').prepareSwapDepositPayment,
}));

let stored: Record<string, any> = {};
const mockStorage = {
  getItem: (key: string) => Promise.resolve(stored[key]),
  setItem: (key: string, value: unknown) => {
    stored[key] = value;
    return Promise.resolve();
  },
  removeItem: (key: string) => {
    delete stored[key];
    return Promise.resolve();
  },
};
jest.mock('../storages', () => ({
  ...jest.requireActual('../storages'),
  getCurrentStorage: () => mockStorage,
  storage: {
    getItem: (key: string) => mockStorage.getItem(key),
    setItem: (key: string, value: unknown) => mockStorage.setItem(key, value),
    removeItem: (key: string) => mockStorage.removeItem(key),
  },
}));
// The backend answers every status read at once, so a run following it needs no real wait
jest.mock('../../util/schedulers', () => ({ ...jest.requireActual('../../util/schedulers'), pause: jest.fn() }));
jest.mock('../../util/focusAwareDelay', () => ({
  ...jest.requireActual('../../util/focusAwareDelay'), focusAwareDelay: jest.fn(() => Promise.resolve()),
}));

const WALLET = depositFixture.permitData.values.from;
const signatureRejection = '[HL_EXCHANGE_ERROR] User or API Wallet '
  + '0x1111111111111111111111111111111111111111 does not exist.';

const asset = {
  id: 'hyperliquid:hl:BTC',
  index: 0,
  name: 'BTC',
  symbol: 'BTC',
  dex: '',
  wireAssetIndex: 0,
  chain: 'hyperliquid',
  provider: 'hyperliquid',
  szDecimals: 5,
  maxLeverage: 40,
  context: { markPx: '100000', prevDayPx: '99000', openInterest: '2.5', funding: '0.0000125' },
};
const buildPosition = {
  coin: 'BTC',
  leverage: { type: 'isolated', value: 10 },
  szi: '0.01',
  marginUsed: '110',
  unrealizedPnl: '10',
  entryPx: '99000',
  positionValue: '1000',
};
const position = { ...buildPosition, liquidationPx: '90500' };
const state = (positions: unknown[] = []) => ({
  positionsByChain: {
    hyperliquid: {
      abstractionMode: 'unifiedAccount',
      withdrawable: '100', firstTransferFeeUsdc: '0', assetPositions: positions.map((position) => ({ position })),
    },
  },
});
const withdrawalState = { withdrawable: '100', spotUsdcAvailable: '0', firstTransferFeeUsdc: '0' };
const hyperliquidLimits = {
  minOpenDepositUsdc: '10.2',
  minIncreaseDepositUsdc: '0.2',
  minPositionMarginUsdc: '10',
};

function assetsResult(assets: unknown[], extra: Record<string, unknown> = {}) {
  return {
    assetsByChain: { hyperliquid: assets },
    sections: [],
    limitsByChain: { hyperliquid: hyperliquidLimits },
    ...extra,
  };
}

const draft = {
  assetId: asset.id,
  side: 'long' as const,
  amount: '50',
  leverage: 10,
};
let serial = 0;
let account: string;
const onUpdate = jest.fn();

function savedOperation(state: ApiPerpsOperation['state'], id = `saved-${++serial}`): ApiPerpsOperation {
  return { id, accountId: account, assetId: asset.id, kind: 'close', state, stage: 'withdrawal', createdAt: 1 };
}

test.each(['running', 'unknown', 'completed'] as const)(
  'restoring a %s operation preserves uncertainty and allows the next order',
  async (state) => {
    const saved = savedOperation(state);
    expect(await perpsReconcileOperation(account, saved)).toMatchObject({
      id: saved.id, state: 'unknown', stage: 'withdrawal',
    });
    expect(perpsGetActivities).not.toHaveBeenCalled();
    const quote = await perpsPrepareOrder(account, draft);
    jest.mocked(executePerpsOpenPosition).mockResolvedValueOnce({
      address: WALLET, rawResponse: {}, status: 'filled', depositTxHash: '0xnext',
    });
    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `next-${++serial}`))
      .toMatchObject({ state: 'completed' });
  },
);

test.each([
  ['marginTopUp', undefined], ['marginTopUp', 'preparing'], ['marginRemoval', undefined],
] as const)('a %s interrupted at stage %s before it was recorded fails', async (kind, stage) => {
  // Air saves the operation before the SDK gives it a stage
  const saved = { ...savedOperation('unknown'), kind, stage, createdAt: Date.now() } as ApiPerpsOperation;
  expect(await perpsReconcileOperation(account, saved)).toMatchObject({ state: 'failed', error: 'PerpsQuoteExpired' });
});

test.each([
  { stage: 'trade' as const }, { stage: 'deposit' as const }, { stage: 'preparing' as const, activityId: 'activity' },
])('a margin change that may have been sent stays unknown: %j', async (progress) => {
  const saved = {
    ...savedOperation('running'), kind: 'marginTopUp' as const, createdAt: Date.now(), ...progress,
  };
  expect(await perpsReconcileOperation(account, saved)).toMatchObject({ state: 'unknown' });
});

test.each([
  ['expired', { createdAt: 1 }],
  ['expired before the app saw it sent', { createdAt: 1, stage: 'preparing' as const, activityId: undefined }],
  ['was dismissed', { createdAt: Date.now() }],
  ['was dismissed after an error', { createdAt: Date.now(), error: 'PerpsOrderNotPlaced' }],
])('a margin change whose record %s stays unknown and stops blocking trading', async (_, progress) => {
  const saved = {
    ...savedOperation('unknown'), kind: 'marginTopUp' as const, stage: 'trade' as const, activityId: 'activity',
    ...progress,
  };
  // iOS and Android let the next order through by this stage
  const released = { state: 'unknown', stage: 'finished' };
  expect(await perpsReconcileOperation(account, saved)).toMatchObject(released);
  expect(await perpsReconcileOperation(account, saved)).toMatchObject(released);
});

test('reconciliation leaves an order this session is still sending running', async () => {
  const quote = await perpsPrepareOrder(account, draft);
  const id = `running-${++serial}`;
  let finish: (() => void) | undefined;
  jest.mocked(executePerpsOpenPosition).mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ address: WALLET, rawResponse: {}, status: 'filled', depositTxHash: '0xdeposit' });
  }));
  const execution = perpsExecuteReviewedOrder(account, 'token', quote.id, id);
  while (!finish) await Promise.resolve();
  expect(await perpsReconcileOperation(account, { ...savedOperation('running', id), kind: 'open' }))
    .toMatchObject({ state: 'running' });
  finish();
  expect((await execution).state).toBe('completed');
});

test('withdrawal authentication failures keep partial recovery available with a new review', async () => {
  const partial = await perpsReconcileOperation(account, savedOperation('partial'));
  await perpsPrepareWithdrawal(account, partial.id);
  jest.mocked(perpsWithdrawReleasedMargin).mockRejectedValueOnce(new Error(ApiCommonError.InvalidPassword));
  expect(await perpsRetryWithdrawal(account, 'expired-token', partial.id)).toMatchObject({
    state: 'partial', stage: 'withdrawal', error: ApiCommonError.InvalidPassword,
  });
  await expect(perpsRetryWithdrawal(account, 'fresh-token', partial.id)).rejects.toThrow('PerpsQuoteExpired');
  await perpsPrepareWithdrawal(account, partial.id);
  jest.mocked(perpsWithdrawReleasedMargin).mockResolvedValueOnce({
    phase: 'completed', withdrawResult: { status: 'ok' },
  } as any);
  expect(await perpsRetryWithdrawal(account, 'fresh-token', partial.id)).toMatchObject({
    state: 'completed', error: undefined,
  });
});

test('withdrawing Futures after a withdrawal review leaves the released margin recoverable', async () => {
  const partial = await perpsReconcileOperation(account, savedOperation('partial'));
  await perpsPrepareWithdrawal(account, partial.id);
  setBackendConfigCache({ country: 'DE', isLimited: false, isUpdateRequired: false, now: 0 });
  expect(await perpsRetryWithdrawal(account, 'token', partial.id)).toEqual(partial);
  expect(perpsWithdrawReleasedMargin).not.toHaveBeenCalled();
});

test('a venue rejection of a withdrawal retry moved no funds, so recovery stays available', async () => {
  const partial = await perpsReconcileOperation(account, savedOperation('partial'));
  await perpsPrepareWithdrawal(account, partial.id);
  jest.mocked(perpsWithdrawReleasedMargin).mockImplementationOnce((_a, _t, _amount, onSubmitting) => {
    onSubmitting?.();
    return Promise.reject(new ApiServerError('[HL_EXCHANGE_ERROR] Insufficient USDC or HYPE balance', 500));
  });
  expect(await perpsRetryWithdrawal(account, 'token', partial.id)).toMatchObject({ state: 'partial' });
});

test('a withdrawal timeout after submission remains unknown and cannot be replayed', async () => {
  const partial = await perpsReconcileOperation(account, savedOperation('partial'));
  await perpsPrepareWithdrawal(account, partial.id);
  jest.mocked(perpsWithdrawReleasedMargin).mockImplementationOnce((_a, _t, _amount, onSubmitting) => {
    onSubmitting?.();
    return Promise.reject(new Error('timeout'));
  });
  expect(await perpsRetryWithdrawal(account, 'token', partial.id)).toMatchObject({ state: 'unknown' });
  await expect(perpsPrepareWithdrawal(account, partial.id)).rejects.toThrow('PerpsInvalidOperation');
});

test('a restored uncertain operation does not block the next order after a withdrawal finishes', async () => {
  const partial = await perpsReconcileOperation(account, savedOperation('partial'));
  await perpsReconcileOperation(account, savedOperation('unknown'));
  await perpsPrepareWithdrawal(account, partial.id);
  jest.mocked(perpsWithdrawReleasedMargin).mockResolvedValueOnce({
    phase: 'completed', withdrawResult: { status: 'ok' },
  } as any);
  await perpsRetryWithdrawal(account, 'token', partial.id);
  const quote = await perpsPrepareOrder(account, draft);
  jest.mocked(executePerpsOpenPosition).mockResolvedValueOnce({
    address: WALLET, rawResponse: {}, status: 'filled', depositTxHash: '0xnext',
  });
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `next-${++serial}`))
    .toMatchObject({ state: 'completed' });
});

test('an old catalogue alone cannot validate a fill when the live mark is unavailable', async () => {
  jest.mocked(getPerpsAssetsFetchedAt).mockReturnValue(0);
  await expect(perpsPreviewOrder(account, draft)).rejects.toThrow('PerpsQuoteExpired');
  expect(perpsEstimatePosition).not.toHaveBeenCalled();
});

test('a preview prices a book fill even when the mark is far from the book', async () => {
  jest.mocked(readHyperliquidBookPrice).mockImplementation((_coin, order) => (order ? '130000' : '129990'));
  jest.mocked(perpsEstimatePosition).mockResolvedValueOnce({
    size: '0.00384', orderValue: '499.20', marginRequired: '49.92', liquidationPrice: '118000',
  });
  await expect(perpsPreviewOrder(account, draft)).resolves.toMatchObject({ referencePrice: '130000' });
  expect(perpsEstimatePosition).toHaveBeenCalledWith(expect.objectContaining({ price: '130000' }));
});

test('an estimate proves the account\'s TON wallet as its order build does, and the review keeps its fee', async () => {
  jest.mocked(fetchMaybeStoredAccount).mockResolvedValueOnce({
    byChain: { ton: { address: 'UQBfeeDiscountOwner', authToken: 'stored-token', publicKey: 'ab12' } },
  } as any);
  const estimate = jest.mocked(perpsEstimatePosition).getMockImplementation()!;
  jest.mocked(perpsEstimatePosition).mockImplementationOnce(async (request) => ({
    ...await estimate(request) as ApiPerpsEstimatePositionResult, builderFee: 0,
  }));
  jest.mocked(readHyperliquidBookPrice).mockImplementation((_coin, order) => (order ? '100500' : '100100'));

  const quote = await perpsPreviewOrder(account, draft);

  expect(fetchMaybeStoredAccount).toHaveBeenCalledWith(account);
  expect(perpsEstimatePosition).toHaveBeenCalledWith(expect.objectContaining({
    feeDiscountAddress: 'UQBfeeDiscountOwner', feeDiscountAuthToken: 'stored-token:ab12',
  }));
  expect(quote.builderFee).toBe(0);
});

test('an estimate quotes the standard fee for a TON wallet whose order build cannot prove it', async () => {
  jest.mocked(fetchMaybeStoredAccount)
    .mockResolvedValueOnce({ byChain: { ton: { address: 'UQBfeeDiscountOwner' } } } as any);
  jest.mocked(readHyperliquidBookPrice).mockImplementation((_coin, order) => (order ? '100500' : '100100'));

  await perpsPreviewOrder(account, draft);

  expect(fetchMaybeStoredAccount).toHaveBeenCalledWith(account);
  expect(perpsEstimatePosition).toHaveBeenCalled();
  expect(jest.mocked(perpsEstimatePosition).mock.calls[0][0].feeDiscountAddress).toBeUndefined();
});

test('a preview prices an open at the average of the asks its size takes on the live book', async () => {
  jest.mocked(readHyperliquidBookPrice).mockImplementation((_coin, order) => (order ? '100500' : '100100'));

  const quote = await perpsPreviewOrder(account, draft);

  expect(waitForHyperliquidBookPrice).toHaveBeenCalledWith('BTC', {
    isBuying: true, notional: '500', szDecimals: 5,
  }, 1_500);
  expect(perpsEstimatePosition).toHaveBeenCalledWith(expect.objectContaining({ price: '100500' }));
  expect(quote).toMatchObject({ referencePrice: '100500', worstPrice: '105520' });
  expect(readPerpsLiveMid).not.toHaveBeenCalled();
});

test('a quote to sign waits for the live book and takes its worst price from the average fill', async () => {
  jest.mocked(waitForHyperliquidBookPrice).mockResolvedValueOnce({ price: '100100' });
  jest.mocked(readHyperliquidBookPrice).mockImplementation((_coin, order) => (order ? '100500' : '100100'));

  const quote = await perpsPrepareOrder(account, draft);

  expect(waitForHyperliquidBookPrice).toHaveBeenCalledWith('BTC', undefined, 1_500);
  expect(quote).toMatchObject({ referencePrice: '100500', worstPrice: '105520' });
  expect(readPerpsLiveMid).not.toHaveBeenCalled();
});

test('an open cannot be estimated without a fill price even when the mid is known', async () => {
  jest.mocked(waitForHyperliquidBookPrice).mockResolvedValue({ error: 'Insufficient liquidity' });
  jest.mocked(readPerpsLiveMid).mockResolvedValue('101000');
  await expect(perpsPrepareOrder(account, draft)).rejects.toThrow('Insufficient liquidity');
  expect(perpsEstimatePosition).not.toHaveBeenCalled();
});

test('an existing cross position can only be closed and has no estimate', async () => {
  const cross = { ...position, leverage: { ...position.leverage, type: 'cross' } };
  jest.mocked(perpsGetPositions).mockResolvedValue(state([cross]) as any);
  await expect(perpsPrepareOrder(account, { ...draft, amount: '120', editing: true }))
    .rejects.toThrow('PerpsMarketUnavailable');
  await expect(perpsPrepareOrder(account, { ...draft, editing: true, leverageOnly: true, leverage: 5 }))
    .rejects.toThrow('PerpsMarketUnavailable');
  jest.mocked(readHyperliquidBookPrice).mockImplementation((_coin, order) => (order ? '98000' : '100000'));
  const close = await perpsPrepareOrder(account, { ...draft, editing: true, close: true, slippage: 0.01 });
  expect(close).toMatchObject({ kind: 'close', referencePrice: '98000', worstPrice: '97020' });
  expect(waitForHyperliquidBookPrice).toHaveBeenCalledWith('BTC', { isBuying: false, size: '0.01' }, 1_500);
  expect(close.estimatedFees).toBeUndefined();
  jest.mocked(executePerpsClosePosition).mockResolvedValueOnce(undefined);
  expect(await perpsExecuteReviewedOrder(account, 'token', close.id, `cross-close-${++serial}`))
    .toMatchObject({ state: 'completed' });
  expect(executePerpsClosePosition).toHaveBeenCalledWith(account, 'token',
    expect.objectContaining({ price: '98000', slippage: 0.01 }), expect.any(Object));
  expect(perpsEstimatePosition).not.toHaveBeenCalled();
});

test.each([
  ['110.44', '100400'],
  ['110.0000', '100000'],
])('an isolated increase tolerates collateral moving to %s at mark %s', async (marginUsed, markPx) => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, amount: '120', editing: true });
  jest.mocked(perpsGetPositions).mockResolvedValue(state([{ ...position, marginUsed }]) as any);
  jest.mocked(perpsGetAssets).mockResolvedValue(
    assetsResult([{ ...asset, context: { ...asset.context, markPx } }]) as any,
  );
  jest.mocked(executePerpsModifyPosition).mockResolvedValueOnce({ address: WALLET, rawResponse: {}, status: 'filled' });
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `increase-${++serial}`))
    .toMatchObject({ state: 'completed' });
  expect(executePerpsModifyPosition).toHaveBeenCalledWith(account, 'token',
    expect.objectContaining({
      price: '100000', slippage: 0.05,
      buildState: { abstractionMode: 'unifiedAccount', position: {
        coin: 'BTC', szi: '0.01', leverage: { type: 'isolated', value: 10 }, marginUsed,
        entryPx: '99000', positionValue: '1000', unrealizedPnl: '10',
      } },
    }), expect.any(Object), undefined);
});

test('snapshot forwards locale and returns normalized prices in backend section order', async () => {
  jest.mocked(getPerpsAssetsFetchedAt).mockReturnValue(1000);
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset], {
    sections: [{ id: 'featured', title: 'منتخب', layout: 'largeHorizontal', limit: 1, hasMore: false,
      assets: [{ ...asset, displayName: 'Bitcoin', description: 'Catalogue description', tintColor: '#F7931A' }] }],
  }) as any);
  const snapshot = await perpsGetSnapshot(account, 'fa');
  expect(perpsGetAssets).toHaveBeenCalledWith('fa', undefined);
  expect(snapshot.assetsFetchedAt).toBe(1000);
  expect(snapshot.timestamp).toBeGreaterThan(snapshot.assetsFetchedAt);
  expect(snapshot.marketSections?.[0]).toMatchObject({ id: 'featured', title: 'منتخب', limit: 1 });
  expect(snapshot.marketSections?.[0].assets[0]).toEqual(snapshot.assets[0]);
  expect(snapshot.assets[0].context.percentChange24h).toBeCloseTo(1.010101);
  expect(snapshot.assets[0].displayName).toBe('Bitcoin');
  expect(snapshot.assets[0].tintColor).toBe('#F7931A');
  expect(snapshot.assets[0].description).toBe('Catalogue description');
  expect(snapshot.assets[0].context).toMatchObject({
    openInterestUsd: '250000', fundingPercent: '0.00125', fundingIntervalHours: 1,
  });
});

test('market updates normalize cached catalogue without requesting account positions', async () => {
  jest.mocked(getPerpsAssetsFetchedAt).mockReturnValue(1000);
  const market = await perpsGetMarketSnapshot('en');
  expect(market.assets[0].context.openInterestUsd).toBe('250000');
  expect(market.assetsFetchedAt).toBe(1000);
  expect(market.limits).toEqual(hyperliquidLimits);
  expect(perpsGetAssets).toHaveBeenCalledWith('en', undefined);
  expect(fetchStoredChainAccount).not.toHaveBeenCalled();
  expect(perpsGetPositions).not.toHaveBeenCalled();
});

test('Movers keep their order and replace only the live point as prices arrive', async () => {
  const { context: _context, ...listed } = asset;
  const eth = { ...listed, id: 'hyperliquid:hl:ETH', name: 'ETH', symbol: 'ETH', index: 1 };
  const sol = { ...listed, id: 'hyperliquid:hl:SOL', name: 'SOL', symbol: 'SOL', index: 2 };
  const sections = [
    { id: 'movers', layout: 'largeHorizontal',
      assets: [{ ...eth, dailyCloses: [100, 101] }, { ...listed, sparkline: [98, 99] }, { ...sol, dailyCloses: [] }] },
    { id: 'all', layout: 'rows', assets: [eth, listed] },
  ];
  const catalogue = assetsResult([listed, eth, sol], { sections });
  jest.mocked(perpsGetAssets).mockResolvedValue(catalogue as any);
  jest.mocked(getPerpsAssets).mockResolvedValue(catalogue as any);
  const { instances } = jest.requireMock('../../util/reconnectingWebsocket').default as { instances: MockSocket[] };
  await perpsWatchPrices(true);
  try {
    const socket = instances[instances.length - 1];
    socket.connect();
    const contexts = { BTC: { markPx: '102' }, ETH: { markPx: '103' }, SOL: { markPx: '50' } };
    socket.receive({
      channel: 'fastAssetCtxs',
      data: deflateRawSync(Buffer.from(JSON.stringify(contexts))).toString('base64'),
    });
    const market = await perpsGetMarketSnapshot('en');
    expect(market.marketSections?.map((row) => row.assets.map(({ name }) => name)))
      .toEqual([['ETH', 'BTC', 'SOL'], ['ETH', 'BTC']]);
    expect(market.marketSections?.[0].assets[0]).toMatchObject({
      context: { markPx: '103' }, sparkline: [100, 101, 103],
    });
    expect(market.marketSections?.[0].assets[1].sparkline).toEqual([98, 99]);
    expect(market.marketSections?.[0].assets[2].sparkline).toEqual([50]);
    const updates = { ETH: { markPx: '104' }, SOL: { markPx: '51' } };
    socket.receive({
      channel: 'fastAssetCtxs',
      data: deflateRawSync(Buffer.from(JSON.stringify(updates))).toString('base64'),
    });
    await Promise.resolve();
    expect(onUpdate.mock.lastCall?.[0].prices[sol.id].sparkline).toEqual([51]);
    expect(onUpdate.mock.lastCall?.[0].prices[eth.id].sparkline).toEqual([100, 101, 104]);
    expect(market.marketSections?.[0].assets[0].sparkline).toEqual([100, 101, 103]);
    expect(postHyperliquidInfo).not.toHaveBeenCalled();
    expect(socket.send.mock.calls.filter(([message]) => message.method === 'post')).toHaveLength(0);
    expect(listed).not.toHaveProperty('context');
  } finally {
    destroyPerpsTrading();
  }
});

test('streams the live data into market snapshots', async () => {
  jest.mocked(getPerpsAssets).mockImplementation(() => perpsGetAssets());
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset], {
    sections: [{ id: 'featured', title: 'Featured', layout: 'largeHorizontal', limit: 1, hasMore: false,
      assets: [asset] }],
  }) as any);
  const { instances } = jest.requireMock('../../util/reconnectingWebsocket').default as { instances: MockSocket[] };

  await perpsWatchPrices(true);
  try {
    const socket = instances[instances.length - 1];
    socket.connect();
    const contexts = { BTC: { markPx: '108900', midPx: '108910' } };
    socket.receive({
      channel: 'fastAssetCtxs',
      data: deflateRawSync(Buffer.from(JSON.stringify(contexts))).toString('base64'),
    });

    const market = await perpsGetMarketSnapshot('en');
    expect(market.assets[0].context).toMatchObject({ markPx: '108900', midPx: '108910', percentChange24h: 10 });
    expect(market.marketSections?.[0].assets[0]).toEqual(market.assets[0]);
  } finally {
    await perpsWatchPrices(false);
  }

  // A stopped watch leaves its socket open briefly. Missing prices can still use that connection.
  const socket = instances[instances.length - 1];
  const meta = { universe: [{ name: 'BTC' }, { name: 'ETH' }] };
  socket.send.mockImplementation(({ id, method }) => {
    if (method !== 'post') return;
    const data = [meta, [{ markPx: '100100' }, { markPx: '0' }]];
    socket.receive({ channel: 'post', data: { id, response: {
      type: 'info', payload: { type: 'metaAndAssetCtxs', data },
    } } });
  });
  expect((await perpsGetMarketSnapshot('en')).assets[0].context.markPx).toBe('100100');
  expect(postHyperliquidInfo).not.toHaveBeenCalled();

  // The cached BTC mark and a partial socket response do not cover ETH on the same DEX.
  const eth = { ...asset, id: 'hyperliquid:hl:ETH', name: 'ETH', symbol: 'ETH', index: 1 };
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset, eth]) as any);
  jest.mocked(postHyperliquidInfo).mockResolvedValueOnce([meta, [{ markPx: '100120' }, { markPx: '3500' }]]);
  const market = await perpsGetMarketSnapshot('en');
  expect(market.assets.find(({ name }) => name === 'ETH')?.context.markPx).toBe('3500');
  expect(postHyperliquidInfo).toHaveBeenCalledTimes(1);

  // A market the venue has no mark for is not requested again while the HTTP snapshot of its DEX is recent.
  const sol = { ...asset, id: 'hyperliquid:hl:SOL', name: 'SOL', symbol: 'SOL', index: 2 };
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset, eth, sol]) as any);
  const countPosts = () => socket.send.mock.calls.filter(([message]) => message.method === 'post').length;
  const posts = countPosts();
  await perpsGetMarketSnapshot('en');
  await perpsGetMarketSnapshot('en');
  expect(postHyperliquidInfo).toHaveBeenCalledTimes(1);
  expect(countPosts()).toBe(posts);
});

test('destroying the SDK stops the price stream', async () => {
  const { instances } = jest.requireMock('../../util/reconnectingWebsocket').default as { instances: MockSocket[] };

  jest.mocked(getPerpsAssets).mockResolvedValue(assetsResult([asset]) as any);
  await perpsWatchPrices(true);
  const socket = instances[instances.length - 1];
  destroyPerpsTrading();

  expect(socket.close).toHaveBeenCalled();
});

test('market snapshots carry the onboarding stories of the catalogue', async () => {
  const onboarding = { stories: [{
    id: 'intro',
    url: 'https://s3.mywallet.io/public/perps/stories/h/01-intro.mp4',
    preview: 'https://s3.mywallet.io/public/perps/stories/h/01-intro.webp',
    duration: 7,
    bytes: 625842,
  }] };
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset], { onboarding }) as any);
  expect((await perpsGetMarketSnapshot()).onboarding).toEqual(onboarding);

  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset]) as any);
  expect((await perpsGetMarketSnapshot()).onboarding).toBeUndefined();
});

test('market snapshots retain unsupported markets for browsing with SDK-owned trading availability', async () => {
  const custom = { ...asset, id: 'hyperliquid:xyz:BTC', name: 'xyz:BTC', dex: 'xyz',
    tradingAvailability: { isAvailable: true } };
  const delisted = { ...asset, id: 'hyperliquid:hl:OLD', name: 'OLD', isDelisted: true };
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset, custom, delisted], {
    sections: [{ id: 'markets', title: 'Markets', layout: 'rows', hasMore: false, assets: [asset, custom] }],
  }) as any);
  const market = await perpsGetMarketSnapshot();
  expect(market.assets).toHaveLength(3);
  expect(market.assets[0].tradingAvailability).toEqual({ isAvailable: true });
  expect(market.assets[1].tradingAvailability).toEqual({ isAvailable: true });
  expect(market.assets[2].tradingAvailability).toEqual({ isAvailable: false, reason: 'PerpsTradingUnavailable' });
  expect(market.marketSections?.[0].assets[1].tradingAvailability).toEqual({ isAvailable: true });
  expect(fetchStoredChainAccount).not.toHaveBeenCalled();
});

test.each(['view', 'ledger'] as const)('%s accounts remain browsable with trading unavailable', async (type) => {
  jest.mocked(fetchStoredChainAccount).mockResolvedValue({ type, byChain: { arbitrum: { address: WALLET } } } as any);
  const snapshot = await perpsGetSnapshot(account);
  expect(snapshot.tradingAvailability).toEqual({ isAvailable: false, reason: 'PerpsUnsupportedAccount' });
  expect(snapshot.assets[0].tradingAvailability).toEqual({ isAvailable: true });
  await expect(perpsGetFundingRequirements(account, draft)).rejects.toThrow('PerpsUnsupportedAccount');
  await expect(perpsGetLeverageEstimate(account, draft)).rejects.toThrow('PerpsUnsupportedAccount');
  await expect(perpsPrepareOrder(account, draft)).rejects.toThrow('PerpsUnsupportedAccount');
  expect(perpsEstimatePosition).not.toHaveBeenCalled();
  expect(executePerpsOpenPosition).not.toHaveBeenCalled();
});

test('expired trading metadata cannot authorize a delisted market', async () => {
  const cache = jest.requireActual('../common/perpsAssets');
  jest.mocked(getPerpsTradingAssets).mockImplementation(cache.getPerpsTradingAssets);
  jest.mocked(getPerpsAssetsFetchedAt).mockImplementation(cache.getPerpsAssetsFetchedAt);
  const get = jest.spyOn(backend, 'callBackendGet')
    .mockResolvedValueOnce(assetsResult([asset]))
    .mockResolvedValueOnce(assetsResult([{ ...asset, isDelisted: true }]));
  const past = Date.now() - 61_000;
  const clock = jest.spyOn(Date, 'now').mockReturnValue(past);
  try {
    await cache.getPerpsTradingAssets(0);
    clock.mockRestore();
    await expect(perpsPrepareOrder(account, draft)).rejects.toThrow('PerpsTradingUnavailable');
  } finally {
    clock.mockRestore();
    get.mockRestore();
  }
});

test('a mark change alone leaves the reviewed book price and slippage intact', async () => {
  const cache = jest.requireActual('../common/perpsAssets');
  jest.mocked(getPerpsTradingAssets).mockImplementation(cache.getPerpsTradingAssets);
  jest.mocked(getPerpsAssetsFetchedAt).mockImplementation(cache.getPerpsAssetsFetchedAt);
  const stale = { ...asset, context: { ...asset.context, markPx: '60000' } };
  const get = jest.spyOn(backend, 'callBackendGet').mockResolvedValue(assetsResult([stale]));
  jest.mocked(getPerpsAssets).mockResolvedValue(assetsResult([stale]) as any);
  await cache.getPerpsTradingAssets(0);
  const { instances } = jest.requireMock('../../util/reconnectingWebsocket').default as { instances: MockSocket[] };
  await perpsWatchPrices(true);
  try {
    const socket = instances[instances.length - 1];
    socket.connect();
    const publishMark = (markPx: string) => socket.receive({
      channel: 'fastAssetCtxs',
      data: deflateRawSync(Buffer.from(JSON.stringify({ BTC: { markPx, midPx: '100000' } }))).toString('base64'),
    });
    publishMark('100000');
    const quote = await perpsPrepareOrder(account, draft);
    expect(get).toHaveBeenCalledWith('/perps/assets', {});
    publishMark('90000');
    jest.mocked(executePerpsOpenPosition).mockResolvedValueOnce({
      address: WALLET, rawResponse: {}, depositTxHash: '0xdeposit', status: 'filled',
    });
    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `fresh-prices-${++serial}`))
      .toMatchObject({ state: 'completed' });
    expect(executePerpsOpenPosition).toHaveBeenCalledWith(account, 'token',
      expect.objectContaining({ price: '100000', slippage: quote.slippage }), expect.any(Object));
    expect(get).toHaveBeenCalledTimes(1);
  } finally {
    await perpsWatchPrices(false);
    get.mockRestore();
  }
});

let restoreLocks: NoneToVoidFunction;
beforeAll(() => {
  restoreLocks = mockWebLocks();
});

afterAll(() => {
  restoreLocks();
});

// `crypto` is the worker's Node webcrypto, which the test files that run after this one in the same worker share
afterEach(() => {
  Reflect.deleteProperty(globalThis.crypto, 'randomUUID');
  destroyPerpsTrading();
});

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(fetchWithTimeout).mockResolvedValue({ ok: true, status: 200 } as Response);
  jest.mocked(resolvePerpsSwapSource).mockResolvedValue('nearIntents');
  jest.mocked(assertNearIntentsDepositIntegrity).mockResolvedValue(Infinity);
  jest.mocked(postHyperliquidInfo).mockResolvedValue(88);
  jest.mocked(fetchHyperliquidWithdrawalState).mockResolvedValue(withdrawalState);
  jest.mocked(pause).mockResolvedValue(undefined);
  jest.mocked(waitForHyperliquidBookPrice).mockImplementation((coin, order) => {
    const price = readHyperliquidBookPrice(coin, order);
    return Promise.resolve(price ? { price } : { error: 'PerpsBookUnavailable' as const });
  });
  jest.mocked(readHyperliquidBookPrice).mockImplementation((_coin, order) => (order ? '100000' : undefined));
  stored = {};
  initPerpsTrading(onUpdate);
  setBackendConfigCache({
    country: 'DE', isLimited: false, isUpdateRequired: false, now: 0, enabledFeatures: ['futures'],
  });
  jest.mocked(perpsBuildWithdrawal).mockResolvedValue({ address: WALLET, withdraw: perpsWithdrawalFixture(WALLET) });
  account = `${++serial}-mainnet`;
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    value: () => `quote-${++serial}`,
    configurable: true,
  });
  jest.mocked(fetchStoredChainAccount).mockResolvedValue({
    type: 'mnemonic', byChain: { arbitrum: { address: WALLET } },
  } as any);
  jest.mocked(getPerpsAssetsFetchedAt).mockImplementation(() => Date.now());
  jest.mocked(getPerpsTradingAssets).mockImplementation(() => perpsGetAssets());
  jest.mocked(chains.arbitrum.estimatePerpsDepositNetworkFee).mockResolvedValue(12_000_000_000_000n);
  jest.mocked(getTokenById).mockReturnValue({ priceUsd: 2000 } as any);
  jest.mocked(estimatePerpsDepositFundingGasUsdc).mockResolvedValue('0.024');
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({
    [ARBITRUM_USDC_MAINNET.tokenId]: 200_000000n,
    [getChainConfig('arbitrum').nativeToken.tokenId]: 1_000_000_000_000_000n,
  });
  jest.mocked(perpsEstimatePosition).mockImplementation((request) => Promise.resolve({
    orderValue: '0', marginRequired: '0',
    size: request.size ?? (request.depositAmount !== undefined
      ? Big(request.depositAmount).minus(request.fundingSource === 'balance' ? 0 : '0.2')
        .mul(request.leverage ?? 10).div(100000).round(5, Big.roundDown).toFixed()
      : '0.01'),
    liquidationPrice: '90501',
  }));
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset]) as any);
  jest.mocked(perpsGetPositions).mockResolvedValue(state() as any);
  jest.mocked(fetchStoredAddress).mockResolvedValue('UQANRqNrU5oCLPdPjY90Pv_DfZvzwLUuKiPec_hr7WmED59M');
});

describe('opening from a total spending budget', () => {
  const fees = { trading: '0.63574', exchange: '0.2151', service: '0.42064', bridge: '0.2', total: '0.83574' };
  beforeEach(() => {
    jest.mocked(perpsQuoteOpenBudget).mockImplementation(({ amount }) => Promise.resolve({
      depositAmount: amount, orderMargin: '47.846', minimumCredit: '10.5',
    }));
    jest.mocked(perpsEstimatePosition).mockResolvedValue({
      size: '0.00478', orderValue: '478', marginRequired: '47.8', estimatedFees: fees,
    });
  });

  test('an unavailable book at review invalidates the cached minimum until recovery', async () => {
    const order = { ...draft, amountIncludesFees: true };
    await perpsPreviewOpen(account, order);
    jest.mocked(perpsQuoteOpenBudget).mockClear();
    jest.mocked(waitForHyperliquidBookPrice).mockResolvedValue({ error: 'PerpsBookUnavailable' });
    await expect(perpsPrepareOrder(account, order)).rejects.toThrow('PerpsBookUnavailable');
    await expect(perpsPreviewOpen(account, order)).rejects.toThrow('PerpsBookUnavailable');
    expect(perpsQuoteOpenBudget).not.toHaveBeenCalled();

    jest.mocked(waitForHyperliquidBookPrice).mockResolvedValue({ price: '100000' });
    await expect(perpsPreviewOpen(account, order)).resolves.toMatchObject({ spendBudget: '50' });
  });

  test('a cached minimum cannot clear a failed review until the full order fits', async () => {
    const tokenId = 'ton:native';
    const order = { ...draft, amountIncludesFees: true,
      depositFrom: { tokenId, symbol: 'GRAM', blockchain: 'ton', decimals: 9, priceUsd: 1 } };
    jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ [tokenId]: 50_000_000_000n });
    jest.mocked(chains.ton.checkTransactionDraft).mockResolvedValue({
      explainedFee: explainApiTransferFee({ tokenId, fee: 1_029_562n }),
    });
    jest.mocked(perpsQuoteOpenBudget).mockImplementation(({ amount, amountUnit }) => Promise.resolve({
      depositAmount: amount, orderMargin: Big(amount).lt(12) ? '10' : '47.846', minimumCredit: '10.5',
      ...(amountUnit && { originAmount: '11' }),
    }));
    await perpsPreviewOpen(account, order);
    // The minimum fits, but the reviewed margin of 47.846 at 10x needs 478.46 of depth.
    jest.mocked(waitForHyperliquidBookPrice).mockImplementation((_, request) => Promise.resolve(
      request && 'notional' in request && request.notional === '478.46'
        ? { error: 'Insufficient liquidity' as const } : { price: '100000' },
    ));
    await expect(perpsPrepareOrder(account, order)).rejects.toThrow('Insufficient liquidity');
    jest.mocked(perpsQuoteOpenBudget).mockClear();
    await expect(perpsPreviewOpen(account, order)).rejects.toThrow('Insufficient liquidity');
    await expect(perpsPreviewOpen(account, { ...order, amount: '25' })).resolves.toMatchObject({ spendBudget: '25' });
    jest.mocked(waitForHyperliquidBookPrice).mockResolvedValue({ price: '100000' });
    await expect(perpsPreviewOpen(account, order)).resolves.toMatchObject({ spendBudget: '50' });
    expect(perpsQuoteOpenBudget).not.toHaveBeenCalled();
  });

  test.each([true, false])('preview and review reserve the same wallet fee (paymaster %s)', async (gasless) => {
    if (gasless) {
      jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({
        [ARBITRUM_USDC_MAINNET.tokenId]: 50_000000n,
      });
    }
    const depositAmount = gasless ? '49.97576' : '50';
    const order = { ...draft, amountIncludesFees: true, slippage: 0.02 };
    jest.mocked(readHyperliquidBookPrice).mockImplementation((_coin, order) => {
      if (!order) return '99980';
      return order.isBuying && 'notional' in order && order.notional === '100' ? '99990' : '100000';
    });
    for (const quoteOrder of [perpsPreviewOrder, perpsPrepareOrder]) {
      const quote = await quoteOrder(account, order);
      expect(quote).toMatchObject({
        spendBudget: '50', paymentAmount: depositAmount, estimatedCollateral: '47.8', notional: '478',
        open: { depositAmount, orderMargin: '47.846' },
        fundingRequirements: { needsUsdc: false, requiredUsdc: depositAmount },
        networkFeeLimit: { isUsdc: gasless, amount: gasless ? '24240' : '12120000000000' },
      });
      if (quoteOrder === perpsPrepareOrder) {
        expect(quote.openPayment).toMatchObject({
          transferAmount: depositAmount,
          breakdown: gasless
            ? { feesUsdc: '0.85974', remaining: '1.34002' }
            : { feesUsdc: '0.83574', nativeFee: { amount: '0.000012', symbol: 'ETH' }, remaining: '1.36426' },
          networkFee: { requiredBalance: gasless ? '50000000' : '12120000000000', canHideIfCovered: true },
        });
      }
      expect(perpsQuoteOpenBudget).toHaveBeenLastCalledWith(expect.objectContaining({
        amount: depositAmount, slippage: 0.02, price: '99990',
      }));
      expect(waitForHyperliquidBookPrice).toHaveBeenCalledWith(asset.name,
        { isBuying: true, notional: '478.46', szDecimals: asset.szDecimals }, expect.any(Number));
      expect(perpsEstimatePosition).toHaveBeenLastCalledWith(expect.objectContaining({
        depositAmount, orderMargin: '47.846', price: '100000',
      }));
    }
  });

  test.each([
    ['long', '101000', 0.01], ['short', '99000', 0.01], ['long', '108000', 0.05],
    ['long', '99999', undefined], ['short', '100001', undefined],
  ] as const)('a refreshed %s open respects the confirmed price limit %s', async (side, limit, slippage) => {
    const quote = await perpsPrepareOrder(account, { ...draft, side, amountIncludesFees: true, slippage: 0.05 });
    jest.mocked(executePerpsOpenPosition).mockResolvedValue({
      address: WALLET, rawResponse: {}, status: 'filled', depositTxHash: '0xdeposit',
    });
    const result = await perpsExecuteReviewedOrder(account, 'token', quote.id, `price-cap-${++serial}`, limit);
    if (slippage === undefined) {
      expect(result).toMatchObject({ state: 'failed', stage: 'preparing', error: 'PerpsReviewChanged' });
      expect(executePerpsOpenPosition).not.toHaveBeenCalled();
      return;
    }
    expect(result.state).toBe('completed');
    expect(executePerpsOpenPosition).toHaveBeenCalledWith(account, 'token',
      expect.objectContaining({ price: '100000', slippage, orderMargin: '47.846' }), expect.any(Object));
  });

  test.each([
    ['long', '101000'], ['short', '99000'],
  ] as const)('a confirmed %s open that expired goes on within its price', async (side, price) => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const order = { ...draft, side, amountIncludesFees: true, slippage: 0.05 };
      const reviewed = await perpsPrepareOrder(account, order);
      expect(reviewed.confirmedWorstPrice).toBeUndefined();
      jest.setSystemTime(reviewed.expiresAt + 1);
      jest.mocked(readHyperliquidBookPrice).mockReturnValue(price);
      jest.mocked(waitForHyperliquidBookPrice).mockResolvedValue({ price });

      const renewed = await perpsPrepareOrder(account, order, reviewed.id, true);
      expect(renewed.id).not.toBe(reviewed.id);
      expect(renewed.worstPrice).not.toBe(reviewed.worstPrice);
      expect(renewed.confirmedWorstPrice).toBe(reviewed.worstPrice);

      jest.mocked(executePerpsOpenPosition).mockResolvedValue({
        address: WALLET, rawResponse: {}, status: 'filled', depositTxHash: '0xdeposit',
      });
      const result = await perpsExecuteReviewedOrder(account, 'token', renewed.id, `renewed-${++serial}`);
      expect(result.state).toBe('completed');
      const { slippage } = jest.mocked(executePerpsOpenPosition).mock.lastCall![2];
      const factor = side === 'long' ? 1 + slippage! : 1 - slippage!;
      expect(Number(price) * factor).toBeCloseTo(Number(reviewed.worstPrice), 3);
    } finally {
      jest.useRealTimers();
    }
  });

  test.each([
    ['106000', 0.0396], ['103000', 0.0198], ['0', undefined],
  ])('a price given at execution only tightens the confirmed one (%s)', async (limit, slippage) => {
    const order = { ...draft, side: 'long', amountIncludesFees: true, slippage: 0.05 } as const;
    const reviewed = await perpsPrepareOrder(account, order);
    jest.mocked(readHyperliquidBookPrice).mockReturnValue('101000');
    jest.mocked(waitForHyperliquidBookPrice).mockResolvedValue({ price: '101000' });
    const renewed = await perpsPrepareOrder(account, order, reviewed.id, true);
    expect(renewed.confirmedWorstPrice).toBe(reviewed.worstPrice);
    jest.mocked(executePerpsOpenPosition).mockResolvedValue({
      address: WALLET, rawResponse: {}, status: 'filled', depositTxHash: '0xdeposit',
    });
    const result = await perpsExecuteReviewedOrder(account, 'token', renewed.id, `tightened-${++serial}`, limit);
    if (slippage === undefined) {
      expect(result).toMatchObject({ state: 'failed', error: 'PerpsReviewChanged' });
      return;
    }
    expect(jest.mocked(executePerpsOpenPosition).mock.lastCall![2].slippage).toBeCloseTo(slippage, 3);
  });

  test('a refresh nobody confirmed does not carry a confirmation', async () => {
    const order = { ...draft, amountIncludesFees: true, slippage: 0.05 };
    const reviewed = await perpsPrepareOrder(account, order);
    expect((await perpsPrepareOrder(account, order, reviewed.id)).confirmedWorstPrice).toBeUndefined();
    expect((await perpsPrepareOrder(account, order, reviewed.id, true)).confirmedWorstPrice).toBe(reviewed.worstPrice);
    expect((await perpsPrepareOrder(account, order, 'forgotten', true)).confirmedWorstPrice).toBeUndefined();
  });

  test('review retains the allocation up to its fee limit, then reserves for the new estimate', async () => {
    jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({ [ARBITRUM_USDC_MAINNET.tokenId]: 50_000000n });
    const order = { ...draft, amountIncludesFees: true };
    const original = await perpsPrepareOrder(account, order);
    jest.mocked(estimatePerpsDepositFundingGasUsdc).mockResolvedValue('0.02424');
    const within = await perpsPrepareOrder(account, order, original.id);
    expect(within.paymentAmount).toBe(original.paymentAmount);
    expect(within.networkFeeLimit).toEqual(original.networkFeeLimit);
    expect(within.estimatedNetworkFeeUsdc).toBe('0.02424');
    jest.mocked(estimatePerpsDepositFundingGasUsdc).mockResolvedValue('0.024241');
    const exceeded = await perpsPrepareOrder(account, order, within.id);
    expect(exceeded.paymentAmount).toBe('49.975516');
    expect(exceeded.networkFeeLimit).toEqual({ isUsdc: true, amount: '24484' });

    jest.mocked(estimatePerpsDepositFundingGasUsdc).mockResolvedValue('0.024');
    const recovered = await perpsPrepareOrder(account, order, exceeded.id);
    expect(recovered.estimatedNetworkFeeUsdc).toBe(original.estimatedNetworkFeeUsdc);
    expect(recovered.networkFeeLimit).toEqual(exceeded.networkFeeLimit);
    expect(isPerpsFeeWithinLimit(exceeded, original.networkFeeLimit!)).toBe(false);
    expect(isPerpsFeeWithinLimit(recovered, original.networkFeeLimit!)).toBe(true);
  });

  test('the minimum includes the bridge but excludes gas paid separately in ETH', async () => {
    jest.mocked(perpsQuoteOpenBudget).mockResolvedValue({
      depositAmount: '9.97576', orderMargin: '9.2', minimumCredit: '10.6',
    });
    await expect(perpsPreviewOrder(account, { ...draft, amount: '10', amountIncludesFees: true }))
      .rejects.toMatchObject({ message: 'PerpsAmountTooSmall', minimumAmount: '10.8' });
    expect(perpsEstimatePosition).not.toHaveBeenCalled();
  });

  test('a budget-funded balance order sends its gross cap and its reviewed margin', async () => {
    const { hyperliquid } = state().positionsByChain;
    jest.mocked(perpsGetPositions).mockResolvedValue({ positionsByChain: {
      hyperliquid: { ...hyperliquid, spendableUsdcByDex: { '': '50' } },
    } } as any);
    const quote = await perpsPrepareOrder(account, { ...draft, funding: 'balance', amountIncludesFees: true });
    expect(quote.openFromBalance).toMatchObject({ amount: '50', orderMargin: '47.846' });
    expect(quote.estimatedCollateral).toBe('47.8');
    expect(chains.arbitrum.getWalletAssets).not.toHaveBeenCalled();
  });

  test('a balance open uses the quoted XMR size and price before rounding the margin to cents', async () => {
    const xmr = { ...asset, id: 'hyperliquid:hl:XMR', name: 'XMR', symbol: 'XMR', szDecimals: 3, maxLeverage: 5,
      context: { ...asset.context, markPx: '333.25' } };
    jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([xmr]) as any);
    jest.mocked(readHyperliquidBookPrice).mockReturnValue('333.26');
    jest.mocked(perpsGetPositions).mockResolvedValue({ positionsByChain: {
      hyperliquid: { ...state().positionsByChain.hyperliquid, spendableUsdcByDex: { '': '11' } },
    } } as any);
    jest.mocked(perpsQuoteOpenBudget).mockResolvedValue({
      depositAmount: '11', orderMargin: '10.448396', minimumCredit: '10.5',
    });
    jest.mocked(perpsEstimatePosition).mockResolvedValue({
      size: '0.062', orderValue: '20.66', marginRequired: '10.33', liquidationPrice: '185.14',
      estimatedFees: { trading: '0.027481', total: '0.027481' },
    });

    const order = {
      ...draft, assetId: xmr.id, amount: '11', leverage: 2, slippage: 0.05,
      funding: 'balance' as const, amountIncludesFees: true,
    };
    await expect(perpsPreviewOpen(account, order)).resolves.toMatchObject({
      openPayment: { balanceBudget: '11' },
    });
    const quote = await perpsPrepareOrder(account, order);
    expect(quote).toMatchObject({
      openPayment: {
        balanceBudget: '11', amount: '10.358541', transferAmount: '10.358541',
        breakdown: { remaining: '0.641459', feesUsdc: '0.027481' },
      },
      notional: '20.66212', estimatedCollateral: '10.33106', estimatedBalanceCharge: '10.358541',
      estimatedLiquidationPrice: '185.14', openFromBalance: { amount: '11', orderMargin: '10.448396' },
    });
  });

  test('a linked $50 margin includes trading fees, slippage and the bridge', async () => {
    jest.mocked(perpsEstimatePosition).mockResolvedValue({
      size: '0.005', orderValue: '500', marginRequired: '50', estimatedFees: { trading: '0.5', total: '0.7' },
    });
    // $50.50 at 1% slippage, plus $0.20 bridge, rounds up to $51.21
    const wallet = { amount: '51.21', isFromBalance: false };
    await expect(perpsGetOpenBudget(account, { ...draft, slippage: 0.01 })).resolves.toEqual(wallet);

    const { hyperliquid } = state().positionsByChain;
    const order = { ...draft, slippage: 0.01, funding: 'balance' as const };
    jest.mocked(perpsGetPositions).mockResolvedValue({ positionsByChain: {
      hyperliquid: { ...hyperliquid, spendableUsdcByDex: { '': '50' } },
    } } as any);
    await expect(perpsGetOpenBudget(account, order)).resolves.toEqual(wallet);
  });

  test('a payment token no provider quotes is named with its network as the wallet shows it', async () => {
    const { tokenId, decimals } = TON_USDT_MAINNET;
    const transfer = jest.spyOn(await import('./transfer'), 'checkTransactionDraft')
      .mockResolvedValue({ explainedFee: { fullFee: { nativeSum: 100_000_000n } } } as any);
    jest.mocked(fetchStoredAddress).mockResolvedValue(WALLET);
    jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ [tokenId]: 50_000_000n });
    jest.mocked(perpsQuoteOpenBudget).mockImplementation(({ from }) => Promise.resolve(from
      ? { error: 'PerpsRouteUnavailable' }
      : { depositAmount: '10.5', orderMargin: '10', minimumCredit: '10.5' }));

    try {
      await expect(perpsPreviewOpen(account, {
        ...draft, amountIncludesFees: true,
        depositFrom: { tokenId, blockchain: 'ton', symbol: 'USDT', decimals, priceUsd: 1 },
      })).rejects.toMatchObject({ message: 'PerpsRouteUnavailable', symbol: 'USD₮', network: 'TON' });
    } finally {
      transfer.mockRestore();
    }
  });

  test('the swap spends the entered stablecoin amount and reserves ETH separately', async () => {
    const transfer = jest.spyOn(await import('./transfer'), 'checkTransactionDraft')
      .mockResolvedValue({ explainedFee: { fullFee: { nativeSum: 500000000000000n } } } as any);
    try {
      const contract = '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9';
      const tokenId = `arbitrum:${contract}`;
      const eth = getChainConfig('arbitrum').nativeToken.tokenId;
      jest.mocked(fetchStoredAddress).mockResolvedValue(WALLET);
      jest.mocked(chains.arbitrum.fetchTokenDecimals).mockResolvedValue(6);
      jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({
        [tokenId]: 50_000000n, [eth]: 1000000000000000n,
      });
      jest.mocked(perpsQuoteOpenBudget).mockImplementation(({ amountUnit, reserveSwapQuote }) => Promise.resolve({
        depositAmount: '48.99', orderMargin: '46', minimumCredit: '10.5',
        ...(amountUnit && { originAmount: '10.5' }),
        ...(reserveSwapQuote && { swapQuoteId: 'live' }),
      }));
      const order = { ...draft, amountIncludesFees: true,
        depositFrom: { tokenId, blockchain: 'arbitrum', symbol: 'USDT0', decimals: 6, priceUsd: 0.999 } };
      jest.mocked(perpsEstimatePosition).mockResolvedValue({
        size: '0.0046', orderValue: '460', marginRequired: '46',
        estimatedFees: { ...fees, bridge: '0', total: '0.63574' },
      });
      const payment = {
        amount: '50', transferAmount: '50', fee: { amount: '0.0005', symbol: 'ETH' },
        networkFee: {
          tokenId: eth, amount: '0.0005', symbol: 'ETH', requiredBalance: '505000000000000', canHideIfCovered: false,
        },
      };
      await expect(perpsPreviewOpen(account, order)).resolves.toMatchObject({
        openPayment: payment, swapDeposit: { contract }, networkFeeLimit: { amount: '505000000000000', isUsdc: false },
      });
      await expect(perpsPrepareOrder(account, order)).resolves.toMatchObject({
        openPayment: {
          ...payment,
          breakdown: { feesUsdc: '0.63574', nativeFee: { amount: '0.0005', symbol: 'ETH' }, remaining: '2.35426' },
        },
        openFromSwap: { originAmount: '50' }, paymentAmount: '48.99',
      });
      jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({ [tokenId]: 50_000000n });
      await expect(perpsPrepareOrder(account, order)).rejects.toMatchObject({
        message: 'PerpsInsufficientDeposit', feeTokenId: eth, requiredBalance: '0.000505',
      });
    } finally {
      transfer.mockRestore();
    }
  });

  test('the form adds only the bridge to the minimum when the wallet pays gas in ETH', async () => {
    const order = { ...draft, amountIncludesFees: true, amount: '10.50' };
    jest.mocked(readHyperliquidBookPrice).mockImplementation((_coin, order) => {
      if (!order || !('notional' in order) || order.notional !== '100') return undefined;
      return order.isBuying ? '100010' : '99990';
    });
    await expect(perpsPreviewOpen(account, { ...order, funding: 'balance' })).resolves.toMatchObject({
      spendBudget: '10.50', funding: 'balance',
    });
    expect(perpsQuoteOpenBudget).toHaveBeenLastCalledWith(expect.objectContaining({ price: '100010' }));
    await perpsPreviewOpen(account, { ...order, side: 'short', funding: 'balance' });
    expect(perpsQuoteOpenBudget).toHaveBeenLastCalledWith(expect.objectContaining({ price: '99990' }));
    await expect(perpsPreviewOpen(account, order)).rejects.toMatchObject({
      message: 'PerpsAmountTooSmall', minimumAmount: '10.7',
    });
  });

  test.each([
    ['relay', '0.001114963', '1126113', '49.998873887'],
    ['nearIntents', '0.001029562', '1039858', '49.998960142'],
  ] as const)('the form and review reserve the GRAM transfer fee for %s', async (source, fee, limit, amountIn) => {
    const tokenId = 'ton:native';
    const order = { ...draft, amountIncludesFees: true,
      depositFrom: { tokenId, symbol: 'GRAM', blockchain: 'ton', decimals: 9, priceUsd: 1 } };
    jest.mocked(resolvePerpsSwapSource).mockResolvedValue(source);
    jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ [tokenId]: 50_000_000_000n });
    jest.mocked(chains.ton.checkTransactionDraft).mockImplementation(({ payload }) => {
      // W5 estimates with Relay's 66-byte order comment and without it.
      const hasOrderId = payload?.type === 'comment' && /^0x[\da-f]{64}$/i.test(payload.text);
      const explainedFee = explainApiTransferFee({ tokenId, fee: hasOrderId ? 1_114_963n : 1_029_562n });
      return Promise.resolve({ explainedFee });
    });

    for (const quoteOrder of [perpsPreviewOpen, perpsPrepareOrder]) {
      await expect(quoteOrder(account, order)).resolves.toMatchObject({
        originNetworkFee: { amount: fee }, networkFeeLimit: { amount: limit }, swapDeposit: { amountIn },
      });
    }
  });

  test('a full GRAM balance through Relay covers the 2FA refill before reserving the swap', async () => {
    const tokenId = 'ton:native';
    const balance = 50_000_000_000n;
    const order = { ...draft, amountIncludesFees: true,
      depositFrom: { tokenId, symbol: 'GRAM', blockchain: 'ton', decimals: 9, priceUsd: 1 } };
    jest.mocked(resolvePerpsSwapSource).mockResolvedValue('relay');
    jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ [tokenId]: balance });
    jest.mocked(chains.ton.checkTransactionDraft).mockImplementation(({ amount = 0n, payload }) => {
      // The W5 wallet skips the refill when a commented transfer consumes the full balance.
      const mfaRefill = { toAddress: 'extension', amount: 103_000_002n };
      if (payload && amount + mfaRefill.amount > balance) {
        return Promise.resolve({ error: ApiTransactionError.InsufficientBalance });
      }
      const hasOrderId = payload?.type === 'comment' && /^0x[\da-f]{64}$/i.test(payload.text);
      const explainedFee = explainApiTransferFee({ tokenId, fee: hasOrderId ? 103_000_422n : 103_000_400n });
      return Promise.resolve({ explainedFee, mfaRefill });
    });

    await expect(perpsPrepareOrder(account, order)).resolves.toMatchObject({
      originNetworkFee: { amount: '0.103000422' }, networkFeeLimit: { amount: '104030427' },
      swapDeposit: { amountIn: '49.895969573' }, openFromSwap: { originAmount: '49.895969573' },
    });
    jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ [tokenId]: balance - 1n });
    await expect(perpsPrepareOrder(account, order)).rejects.toMatchObject({
      message: 'PerpsInsufficientDeposit', requiredBalance: '50',
    });
  });

  test('the form prices the minimum by what the swap guarantees, and again once the review refused it', async () => {
    const transfer = jest.spyOn(await import('./transfer'), 'checkTransactionDraft')
      .mockResolvedValue({ explainedFee: { fullFee: { nativeSum: 500000000000000n } } } as any);
    try {
      const contract = '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9';
      const tokenId = `arbitrum:${contract}`;
      jest.mocked(fetchStoredAddress).mockResolvedValue(WALLET);
      jest.mocked(chains.arbitrum.fetchTokenDecimals).mockResolvedValue(6);
      jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({
        [tokenId]: 50_000000n, [getChainConfig('arbitrum').nativeToken.tokenId]: 1000000000000000n,
      });
      jest.mocked(perpsEstimatePosition).mockResolvedValue({
        size: '0.0002', orderValue: '20', marginRequired: '10', estimatedFees: { ...fees, trading: '0.0266' },
      });
      // 11 USDT0 are expected to credit the 10.5 USDC an order takes. A USDT0 is guaranteed to credit 0.875 USDC, so
      // the order takes 12 of them, and 12.5 once a USDT0 is guaranteed to credit 0.84.
      let guaranteed = '0.875';
      jest.mocked(perpsQuoteOpenBudget).mockImplementation(({ amount, amountUnit, from }) => {
        const credit = from && !amountUnit ? Big(amount).times(guaranteed) : Big(amount);
        return Promise.resolve({
          depositAmount: credit.toFixed(6), orderMargin: credit.div('1.05').toFixed(6), minimumCredit: '10.5',
          ...(amountUnit && { originAmount: '11' }),
        });
      });
      const order = { ...draft, leverage: 2, amountIncludesFees: true,
        depositFrom: { tokenId, blockchain: 'arbitrum', symbol: 'USDT0', decimals: 6, priceUsd: 1 } };

      for (const amount of ['11.8', '5']) {
        for (const quoteOrder of [perpsPreviewOpen, perpsPrepareOrder]) {
          await expect(quoteOrder(account, { ...order, amount })).rejects.toMatchObject({
            message: 'PerpsAmountTooSmall', minimumAmount: '12',
          });
        }
      }
      for (const quoteOrder of [perpsPreviewOpen, perpsPrepareOrder]) {
        await expect(quoteOrder(account, { ...order, amount: '12' })).resolves.toMatchObject({ spendBudget: '12' });
      }

      guaranteed = '0.84';
      await expect(perpsPrepareOrder(account, { ...order, amount: '12' })).rejects.toThrow('PerpsAmountTooSmall');
      await expect(perpsPreviewOpen(account, { ...order, amount: '5' })).rejects.toMatchObject({
        message: 'PerpsAmountTooSmall', minimumAmount: '12.5',
      });
    } finally {
      transfer.mockRestore();
    }
  });

  test.each([
    ['is refused', () => Promise.resolve({ error: 'PerpsRouteUnavailable' })],
    ['times out', () => Promise.reject(new Error('Request timed out'))],
  ])('the form keeps the expected minimum when the quote of the guaranteed one %s', async (_, answer) => {
    const transfer = jest.spyOn(await import('./transfer'), 'checkTransactionDraft')
      .mockResolvedValue({ explainedFee: { fullFee: { nativeSum: 100000000n } } } as any);
    try {
      jest.mocked(perpsQuoteOpenBudget).mockImplementation(({ from, amountUnit, amount }) => (from && !amountUnit
        ? answer() : Promise.resolve({
          depositAmount: amount, orderMargin: '10', minimumCredit: '10.5', ...(from && { originAmount: '11.02' }),
        })));
      const order = { ...draft, amountIncludesFees: true,
        depositFrom: { tokenId: 'ton:native', symbol: 'TON', blockchain: 'ton', decimals: 9, priceUsd: 1 } };

      for (const amount of ['50', '50', '40']) {
        await expect(perpsPreviewOpen(account, { ...order, amount })).resolves.toMatchObject({ spendBudget: amount });
      }
      await expect(perpsPreviewOpen(account, { ...order, amount: '5' })).rejects.toMatchObject({
        message: 'PerpsAmountTooSmall', minimumAmount: '11.121',
      });
      const swapQuotes = jest.mocked(perpsQuoteOpenBudget).mock.calls.filter(([{ from }]) => from);
      expect(swapQuotes).toHaveLength(2);
    } finally {
      transfer.mockRestore();
    }
  });

  test('the form does not wait for a slow quote of the guaranteed minimum and takes it once it arrives', async () => {
    const transfer = jest.spyOn(await import('./transfer'), 'checkTransactionDraft')
      .mockResolvedValue({ explainedFee: { fullFee: { nativeSum: 100000000n } } } as any);
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const guaranteed = new Deferred<any>();
      jest.mocked(perpsQuoteOpenBudget).mockImplementation(({ from, amountUnit, amount }) => (from && !amountUnit
        ? guaranteed.promise : Promise.resolve({
          depositAmount: amount, orderMargin: '10', minimumCredit: '10.5', ...(from && { originAmount: '11' }),
        })));
      const order = { ...draft, amount: '12', amountIncludesFees: true,
        depositFrom: { tokenId: 'ton:native', symbol: 'TON', blockchain: 'ton', decimals: 9, priceUsd: 1 } };

      const first = perpsPreviewOpen(account, order);
      await jest.advanceTimersByTimeAsync(3_000);
      await expect(first).resolves.toMatchObject({ spendBudget: '12' });
      await expect(perpsPreviewOpen(account, order)).resolves.toMatchObject({ spendBudget: '12' });

      // 11 TON are guaranteed to credit 9.24 USDC, so 10.5 USDC take 12.5 of them and the fee of 0.101
      guaranteed.resolve({ depositAmount: '9.24', orderMargin: '8.8', minimumCredit: '10.5' });
      await jest.advanceTimersByTimeAsync(0);
      await expect(perpsPreviewOpen(account, { ...order, amount: '11.9' })).rejects.toMatchObject({
        message: 'PerpsAmountTooSmall', minimumAmount: '12.601',
      });
    } finally {
      jest.useRealTimers();
      transfer.mockRestore();
    }
  });

  test('a review refused after another form opened leaves the minimum of that form alone', async () => {
    const transfer = jest.spyOn(await import('./transfer'), 'checkTransactionDraft')
      .mockResolvedValue({ explainedFee: { fullFee: { nativeSum: 100000000n } } } as any);
    try {
      const isReviewing = new Deferred();
      const refusal = new Deferred<any>();
      jest.mocked(perpsQuoteOpenBudget).mockImplementation(({ reserveSwapQuote, amount }) => {
        if (reserveSwapQuote) isReviewing.resolve();
        return reserveSwapQuote ? refusal.promise : Promise.resolve({
          depositAmount: amount, orderMargin: '10.6', minimumCredit: '10.5', originAmount: '11.02',
        });
      });
      const order = { ...draft, amount: '50', amountIncludesFees: true,
        depositFrom: { tokenId: 'ton:native', symbol: 'TON', blockchain: 'ton', decimals: 9, priceUsd: 1 } };

      const review = perpsPrepareOrder(account, order);
      await isReviewing.promise;
      await perpsPreviewOpen(account, { ...order, leverage: 3 });
      refusal.resolve({ depositAmount: '9', orderMargin: '8.6', minimumCredit: '10.5' });
      await expect(review).rejects.toThrow('PerpsAmountTooSmall');
      await perpsPreviewOpen(account, { ...order, leverage: 3 });

      const swapQuotes = jest.mocked(perpsQuoteOpenBudget).mock.calls
        .filter(([{ from, leverage }]) => from && leverage === 3);
      expect(swapQuotes).toHaveLength(2);
    } finally {
      transfer.mockRestore();
    }
  });

  test('typing reuses a dry TON minimum, checks the boundary and never reserves a swap', async () => {
    const transfer = jest.spyOn(await import('./transfer'), 'checkTransactionDraft')
      .mockResolvedValue({ explainedFee: { fullFee: { nativeSum: 100000000n } } } as any);
    try {
      const order = { ...draft, leverage: 2, amountIncludesFees: true,
        depositFrom: { tokenId: 'ton:native', symbol: 'TON', blockchain: 'ton', decimals: 9, priceUsd: 1 } };
      jest.mocked(perpsQuoteOpenBudget)
        .mockResolvedValueOnce({ depositAmount: '10', orderMargin: '9', minimumCredit: '10.5' })
        .mockResolvedValueOnce({
          depositAmount: '10.5', originAmount: '11.089', orderMargin: '10', minimumCredit: '10.5',
        })
        // 11.089 TON are guaranteed to credit 10.3959375 USDC, so 10.5 USDC take 11.2 of them and the fee of 0.101
        .mockResolvedValueOnce({ depositAmount: '10.3959375', orderMargin: '9.9', minimumCredit: '10.5' })
        .mockResolvedValueOnce({ depositAmount: '10.49', orderMargin: '9.99', minimumCredit: '10.5' });
      const { priceUsd, ...token } = order.depositFrom;
      jest.mocked(readHyperliquidBookPrice).mockImplementation((_coin, order) =>
        order?.isBuying && 'notional' in order && order.notional === '20' ? '99980' : undefined);
      await perpsGetFundingRequirements(account, { ...order, amount: '' });
      for (const amount of ['1', '10.32']) {
        await expect(perpsPreviewOpen(account, { ...order, amount, depositFrom: { priceUsd, ...token } }))
          .rejects.toMatchObject({ message: 'PerpsAmountTooSmall', minimumAmount: '11.301' });
      }
      expect(perpsQuoteOpenBudget).toHaveBeenCalledTimes(3);
      expect(perpsQuoteOpenBudget).toHaveBeenNthCalledWith(1, expect.objectContaining({ price: '99980' }));
      expect(perpsQuoteOpenBudget).toHaveBeenNthCalledWith(2, expect.objectContaining({
        amountUnit: 'usdc', amount: '10.5', from: 'ton:native', price: '99980',
      }));
      expect(perpsQuoteOpenBudget).toHaveBeenLastCalledWith(expect.objectContaining({
        amount: '11.089', price: '99980',
      }));
      await expect(perpsPreviewOpen(account, { ...order, amount: '11.31' })).rejects.toThrow('PerpsAmountTooSmall');
      expect(perpsQuoteOpenBudget).toHaveBeenLastCalledWith(expect.objectContaining({
        amount: '11.209', price: '99980',
      }));
      await expect(perpsPreviewOpen(account, { ...order, amount: '15' })).resolves.toMatchObject({
        spendBudget: '15', id: '', openPayment: { amount: '14.999' },
      });
      expect(perpsQuoteOpenBudget).toHaveBeenCalledTimes(4);
      expect(perpsQuoteOpenBudget).not.toHaveBeenCalledWith(expect.objectContaining({ reserveSwapQuote: true }));
      expect(perpsEstimatePosition).not.toHaveBeenCalled();
    } finally {
      transfer.mockRestore();
    }
  });

  test('a budgeted open given an exact amount of the token sends it whole, its network fee beside it', async () => {
    const transfer = jest.spyOn(await import('./transfer'), 'checkTransactionDraft')
      .mockResolvedValue({ explainedFee: { fullFee: { nativeSum: 160719256n } } } as any);
    try {
      jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 20_000000000n });
      jest.mocked(perpsQuoteOpenBudget).mockResolvedValue({
        depositAmount: '14.304052', orderMargin: '13.586764', minimumCredit: '10.527931',
      });
      jest.mocked(perpsEstimatePosition).mockResolvedValue({
        size: '0.00027', orderValue: '27', marginRequired: '13.5', estimatedFees: fees,
      });
      // The budget alone would buy (15 - the fee reserve) / 0.75 = 19.837673551 GRAM
      const order = { ...draft, amount: '15', leverage: 2, slippage: 0.02, amountIncludesFees: true,
        depositFrom: { tokenId: 'ton:native', symbol: 'GRAM', blockchain: 'ton', decimals: 9, priceUsd: 0.75,
          exactAmount: '19.4' } };

      const quote = await perpsPrepareOrder(account, order);

      expect(perpsQuoteOpenBudget).toHaveBeenCalledWith(expect.objectContaining({ amount: '19.4' }));
      expect(quote).toMatchObject({
        swapDeposit: { amountIn: '19.4' }, openFromSwap: { originAmount: '19.4' },
        originNetworkFee: { amount: '0.160719256' },
      });

      await expect(perpsPrepareOrder(account, {
        ...order, depositFrom: { ...order.depositFrom, exactAmount: '0' },
      })).rejects.toThrow('PerpsInvalidAmount');
    } finally {
      transfer.mockRestore();
    }
  });

  describe('paid by a token no swap deposit takes', () => {
    const gram = {
      tokenId: 'ton:native', symbol: 'GRAM', name: 'Gram', decimals: 9, blockchain: 'ton', image: '',
      priceUsd: 0.75, openPriceUsd: 0.75, sources: ['nearIntents' as const],
    };
    // $20 of DUST at $0.02 is 1000 DUST, which swaps to 20 GRAM and to no less than 19; the swap keeps 0.5 GRAM of
    // either for the gas of the deposit
    const route = {
      routeId: 'route-1', expiresAt: 0, fromAmount: '1000', toAmount: '20', toMinAmount: '19', impact: 0.4,
      networkFeeByChain: { ton: '0.3' }, gasReserves: { ton: '0.5' }, slippage: 5,
      hops: [{ from: 'ton:EQDUST', to: 'ton:native', estimate: { route: 'dex' } as any, gasReserve: '0.5' }],
      spendAmount: '19.5', spendMinAmount: '18.5',
    };
    const order = { ...draft, amount: '20', leverage: 2, slippage: 0.02, amountIncludesFees: true,
      depositFrom: { tokenId: 'ton:EQDUST', symbol: 'DUST', blockchain: 'ton', decimals: 9, priceUsd: 0.02 } };
    let transfer: jest.SpyInstance;

    beforeEach(async () => {
      transfer = jest.spyOn(await import('./transfer'), 'checkTransactionDraft')
        .mockResolvedValue({ explainedFee: { fullFee: { nativeSum: 160719256n } } } as any);
      jest.mocked(isPerpsRouteDeposit).mockResolvedValue(true);
      jest.mocked(findPerpsNativeDepositAsset).mockResolvedValue(gram);
      jest.mocked(futuresRouteOrderEstimate).mockResolvedValue({ ...route, expiresAt: Date.now() + 120_000 });
      // The wallet holds 1 GRAM: the order's 19.5 arrive only with the swap
      jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 1_000000000n });
      jest.mocked(perpsQuoteOpenBudget).mockImplementation(({ amount }) => Promise.resolve(amount === '19.5'
        ? { depositAmount: '14.304052', orderMargin: '13.586764', minimumCredit: '10.527931' }
        : { depositAmount: '13.570511', orderMargin: '12.889999', minimumCredit: '10.527931' }));
      jest.mocked(perpsEstimatePosition).mockImplementation(({ orderMargin }) => Promise.resolve(
        orderMargin === '13.586764'
          ? { size: '0.00027', orderValue: '27', marginRequired: '13.5', estimatedFees: fees }
          : { size: '0.00025', orderValue: '25', marginRequired: '12.5', estimatedFees: fees },
      ));
    });

    afterEach(() => {
      transfer.mockRestore();
      jest.mocked(isPerpsRouteDeposit).mockReset();
      jest.mocked(hasPerpsDepositMovedToRoute).mockReset();
      jest.mocked(findPerpsNativeDepositAsset).mockReset();
      jest.mocked(futuresRouteOrderEstimate).mockReset();
    });

    test('the review quotes the swap to the native coin and the order for what the swap leaves of it', async () => {
      const quote = await perpsPrepareOrder(account, order);

      expect(futuresRouteOrderEstimate).toHaveBeenCalledWith(account, {
        from: 'ton:EQDUST', fromAmount: '1000', slippage: 5, nativeBalances: { ton: '1' },
      });
      // Exactly what the swap leaves is quoted, at the least delivery and at the quoted one, and nothing is reserved
      expect(jest.mocked(perpsQuoteOpenBudget).mock.calls.map(([request]) => request)).toEqual([
        expect.objectContaining({ amount: '18.5', from: 'ton:native' }),
        expect.objectContaining({ amount: '19.5', from: 'ton:native' }),
      ]);
      expect(jest.mocked(perpsQuoteOpenBudget).mock.calls.some(([request]) => request.reserveSwapQuote)).toBe(false);
      expect(quote).toMatchObject({
        kind: 'open',
        spendBudget: '20',
        orderSize: '0.00027',
        swapDeposit: { tokenId: 'ton:native', amountIn: '19.5', amountOut: '14.304052' },
        route: {
          tokenId: 'ton:EQDUST', symbol: 'DUST', decimals: 9, amountIn: '1000',
          quote: { routeId: 'route-1', spendAmount: '19.5' },
          // The least delivery credits 13.570511 USDC, and the order is not sent for less
          minimum: { amountIn: '18.5', depositAmount: '13.570511', orderSize: '0.00025', notional: '25' },
        },
        // The user pays the token, and the gas of the swap beside it
        openPayment: {
          amount: '1000',
          networkFee: { tokenId: 'ton:native', amount: '0.3', requiredBalance: '300000000' },
        },
      });
      expect(quote.openFromSwap).toBeUndefined();
      expect(quote.expiresAt).toBeLessThanOrEqual(quote.createdAt + 60_000);

      // The review is started with its swap, never executed as an order of the native coin
      await expect(perpsExecuteReviewedOrder(account, 'token', quote.id, 'route-op')).rejects.toThrow();
      expect(executePerpsOpenFromSwap).not.toHaveBeenCalled();
    });

    test('an increase spends the dollars it adds on the token, and adds the least its deposit credits', async () => {
      // The position has $100 of collateral and the form asks for $120: the $20 it adds buy 1000 DUST. The swap leaves
      // 19.5 GRAM for the order, or 18.5 at the least, whose deposits credit no less than 14.3 and 13.5 USDC. At the
      // position's 10x and $100,000 a coin they buy 0.00143 and 0.00135 of it.
      jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
      jest.mocked(perpsEstimatePosition).mockImplementation(({ originAmount }) => Promise.resolve(
        originAmount === '19.5' ? {
          size: '0.00143', orderValue: '143', marginRequired: '14.3', estimatedFees: fees,
          swapDeposit: {
            source: 'nearIntents', amountIn: '19.5', amountOut: '14.6', minAmountOut: '14.3',
            originAsset: 'nep141:ton', destinationAsset: 'usdc',
          },
        } : {
          size: '0.00135', orderValue: '135', marginRequired: '13.5', estimatedFees: fees,
          swapDeposit: {
            source: 'nearIntents', amountIn: '18.5', amountOut: '13.8', minAmountOut: '13.5',
            originAsset: 'nep141:ton', destinationAsset: 'usdc',
          },
        },
      ));
      const increase = { ...draft, editing: true, amount: '120', depositFrom: order.depositFrom };

      const quote = await perpsPrepareOrder(account, increase);

      expect(futuresRouteOrderEstimate).toHaveBeenCalledWith(account, expect.objectContaining({
        from: 'ton:EQDUST', fromAmount: '1000',
      }));
      // Each deposit is of exactly what the swap leaves, so no USDC amount is asked for and no quote is reserved
      const estimates = jest.mocked(perpsEstimatePosition).mock.calls.map(([request]) => request);
      expect(estimates).toEqual([
        expect.objectContaining({ fundingSource: 'nearIntents', from: 'ton:native', originAmount: '18.5' }),
        expect.objectContaining({ fundingSource: 'nearIntents', from: 'ton:native', originAmount: '19.5' }),
      ]);
      expect(estimates.some((request) => request.depositAmount !== undefined || request.reserveSwapQuote)).toBe(false);
      expect(quote).toMatchObject({
        kind: 'increase', previousCollateral: '100', paymentAmount: '14.3', inputAmount: '114.3',
        orderSize: '0.00143', estimatedCollateral: '114.3',
        swapDeposit: { tokenId: 'ton:native', amountIn: '19.5', amountOut: '14.3' },
        route: {
          tokenId: 'ton:EQDUST', amountIn: '1000',
          minimum: { amountIn: '18.5', depositAmount: '13.5', orderSize: '0.00135', collateral: '113.5',
            // Where the price rises by the 5% of slippage, 135 dollars buy 0.00128 beside the 0.01 the position has
            notional: '1128' },
        },
      });
      // The review names the network fee of the deposit beside the swap's, as the review of an open does
      expect(quote.originNetworkFee).toMatchObject({ amount: '0.160719256' });
      // The review is started with its swap, and is no budget of an open
      expect(quote.increaseFromSwap).toBeUndefined();
      expect(quote.spendBudget).toBeUndefined();
      expect(quote.openPayment).toBeUndefined();
    });

    test('the least collateral of an increase counts from the position the review shows', async () => {
      // Less its $10 of profit, the position has $110 of collateral for the least deposit and $100 for the other quote
      let marginUsed = '120';
      jest.mocked(perpsGetPositions).mockImplementation(
        () => Promise.resolve(state([{ ...position, marginUsed }]) as any),
      );
      jest.mocked(perpsEstimatePosition).mockImplementation(({ originAmount }) => {
        const isLeast = originAmount === '18.5';
        marginUsed = '110';
        return Promise.resolve({
          size: isLeast ? '0.00135' : '0.00143', orderValue: isLeast ? '135' : '143',
          marginRequired: isLeast ? '13.5' : '14.3', estimatedFees: fees,
          swapDeposit: {
            source: 'nearIntents', amountIn: originAmount!, amountOut: '14.6', minAmountOut: isLeast ? '13.5' : '14.3',
            originAsset: 'nep141:ton', destinationAsset: 'usdc',
          },
        });
      });

      const increase = { ...draft, editing: true, amount: '120', depositFrom: order.depositFrom };
      await expect(perpsPrepareOrder(account, increase)).resolves.toMatchObject({
        previousCollateral: '100', route: { minimum: { depositAmount: '13.5', collateral: '113.5' } },
      });
    });

    test.each([
      ['more than the quoted one', '1.19'],
      ['4 cents less than the slippage takes of it', '1.08'],
    ])('a small increase whose least delivery credits %s is refused', async (_, minAmountOut) => {
      jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
      jest.mocked(futuresRouteOrderEstimate).mockResolvedValue(
        { ...route, spendAmount: '1.6', spendMinAmount: '1.52', expiresAt: Date.now() + 120_000 },
      );
      // 1.52 of the 1.6 GRAM, worth $1.2, make 1.121 of the 1.18 USDC
      jest.mocked(perpsEstimatePosition).mockImplementation(({ originAmount }) => {
        const credit = originAmount === '1.6' ? '1.18' : minAmountOut;
        return Promise.resolve({
          size: Big(credit).div(10_000).round(5, Big.roundDown).toFixed(), orderValue: '10', marginRequired: '1',
          estimatedFees: fees,
          swapDeposit: {
            source: 'nearIntents', amountIn: originAmount!, amountOut: '1.2', minAmountOut: credit,
            originAsset: 'nep141:ton', destinationAsset: 'usdc',
          },
        });
      });

      const increase = { ...draft, editing: true, amount: '120', depositFrom: order.depositFrom };
      await expect(perpsPrepareOrder(account, increase)).rejects.toThrow('PerpsRouteUnavailable');
    });

    test('the least size of an increase is told at the price the review shows, not at that of its other quote',
      async () => {
        jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
        let price = '101000';
        jest.mocked(waitForHyperliquidBookPrice).mockImplementation(() => Promise.resolve({ price }));
        jest.mocked(perpsEstimatePosition).mockImplementation(({ originAmount }) => {
          const isLeast = originAmount === '18.5';
          price = '100000';
          return Promise.resolve({
            size: isLeast ? '0.00133' : '0.00143', orderValue: '135', marginRequired: '13.5', estimatedFees: fees,
            swapDeposit: {
              source: 'nearIntents', amountIn: originAmount!, amountOut: '14.6',
              minAmountOut: isLeast ? '13.5' : '14.3', originAsset: 'nep141:ton', destinationAsset: 'usdc',
            },
          });
        });

        const quote = await perpsPrepareOrder(account, {
          ...draft, editing: true, amount: '120', depositFrom: order.depositFrom,
        });

        // 0.00133 at 101000 is 134.33 dollars, which at 105000 buy 0.00127 beside the 0.01 of the position
        expect(quote.referencePrice).toBe('100000');
        expect(quote.route!.minimum!.notional).toBe('1127');
      });

    test('the leverage estimate of an increase is of the coin the swap delivers, never of the token', async () => {
      jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
      jest.mocked(perpsEstimatePosition).mockImplementation(({ originAmount }) => Promise.resolve({
        size: '0.00143', orderValue: '143', marginRequired: '14.3', estimatedFees: fees,
        swapDeposit: {
          source: 'nearIntents', amountIn: originAmount!, amountOut: '14.6', minAmountOut: '14.3',
          originAsset: 'nep141:ton', destinationAsset: 'usdc',
        },
      }));

      await perpsGetLeverageEstimate(account, {
        ...draft, editing: true, amount: '120', depositFrom: order.depositFrom,
      });

      expect(futuresRouteOrderEstimate).toHaveBeenCalledTimes(1);
      expect(perpsEstimatePosition).toHaveBeenCalledWith(expect.objectContaining({
        fundingSource: 'nearIntents', from: 'ton:native', originAmount: '19.5',
      }));
      expect(perpsEstimatePosition).not.toHaveBeenCalledWith(expect.objectContaining({ from: 'ton:EQDUST' }));
    });

    test('an increase whose least delivery adds too little is refused with the collateral that adds enough',
      async () => {
        // The deposit of 18.5 GRAM credits $0.50, which at 10x buys $5 of the coin: an order has to be of $10, so the
        // least addition is $1. That takes 37 GRAM past the 0.5 GRAM the swap keeps, and of the 19 GRAM that $20 of
        // DUST buy at the least, 37.5 GRAM cost $39.48: the collateral to ask for is $139.48.
        jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
        jest.mocked(perpsEstimatePosition).mockImplementation(({ originAmount }) => Promise.resolve({
          size: '0.00005', orderValue: '5', marginRequired: '0.5', estimatedFees: fees,
          swapDeposit: {
            source: 'nearIntents', amountIn: originAmount!, amountOut: '0.6', minAmountOut: '0.5',
            originAsset: 'nep141:ton', destinationAsset: 'usdc',
          },
        }));

        const refusal = await perpsPrepareOrder(account, {
          ...draft, editing: true, amount: '120', depositFrom: order.depositFrom,
        }).catch((err) => err);

        expect(refusal).toMatchObject({ message: 'PerpsAmountTooSmall', minimumAmount: '139.48' });
      });

    test('the form checks the least delivery once and previews the order at the quoted one', async () => {
      const preview = await perpsPreviewOpen(account, order);

      const getQuotedAmounts = () => jest.mocked(perpsQuoteOpenBudget).mock.calls.map(([{ amount }]) => amount);
      expect(getQuotedAmounts()).toEqual(['18.5', '19.5']);
      expect(preview).toMatchObject({
        spendBudget: '20', swapDeposit: { amountIn: '19.5' }, route: { amountIn: '1000' },
        openPayment: { amount: '1000' },
      });
      expect(preview.route!.minimum).toBeUndefined();

      // $20 opens an order at the least delivery, so $25 does too, while $19 is yet to be checked
      jest.mocked(perpsQuoteOpenBudget).mockClear();
      await perpsPreviewOpen(account, { ...order, amount: '25' });
      expect(getQuotedAmounts()).toEqual(['19.5']);
      await perpsPreviewOpen(account, { ...order, amount: '19' });
      expect(getQuotedAmounts()).toEqual(['19.5', '18.5', '19.5']);
    });

    test('the form refuses what the review refuses, and both take the minimum the form shows', async () => {
      // A dollar buys 1.33 GRAM and no less than 1.200325, of which the swap keeps 0.5 GRAM. A GRAM credits 0.7425
      // USDC, so 10.527931 USDC take 14.18 GRAM. With the reserve and the fee they cost $11.05 at the quoted delivery
      // and $12.24 at the least one.
      const { tokenId, decimals } = TON_USDT_MAINNET;
      transfer.mockResolvedValue({ explainedFee: { fullFee: { nativeSum: 10_000_000n } } } as any);
      jest.mocked(futuresRouteOrderEstimate).mockImplementation((_, { fromAmount }) => {
        const toAmount = Big(fromAmount).times('1.33');
        const toMinAmount = Big(fromAmount).times('1.200325');
        return Promise.resolve({
          ...route, expiresAt: Date.now() + 120_000, fromAmount,
          toAmount: toAmount.toFixed(), toMinAmount: toMinAmount.toFixed(),
          spendAmount: toAmount.minus('0.5').toFixed(), spendMinAmount: toMinAmount.minus('0.5').toFixed(),
        });
      });
      jest.mocked(perpsQuoteOpenBudget).mockImplementation(({ amount }) => {
        const credit = Big(amount).times('0.7425');
        return Promise.resolve({
          depositAmount: credit.toFixed(6), orderMargin: credit.div('1.0527931').toFixed(6), minimumCredit: '10.527931',
        });
      });
      jest.mocked(perpsEstimatePosition).mockImplementation(({ orderMargin }) => Promise.resolve({
        ...(Big(orderMargin!).gt('10.5')
          ? { size: '0.00022', orderValue: '22', marginRequired: '11' }
          : { size: '0.0002', orderValue: '20', marginRequired: '10' }),
        estimatedFees: { ...fees, trading: '0.0293' },
      }));
      const usdt = { tokenId, symbol: 'USDT', blockchain: 'ton', decimals, priceUsd: 1 };
      const open = { ...order, depositFrom: usdt };
      const refusal = { message: 'PerpsAmountTooSmall', minimumAmount: '12.24' };

      for (const amount of ['12', '5']) {
        await expect(perpsPreviewOpen(account, { ...open, amount })).rejects.toMatchObject(refusal);
        await expect(perpsPrepareOrder(account, { ...open, amount })).rejects.toMatchObject(refusal);
      }
      await expect(perpsPreviewOpen(account, { ...open, amount: '12.24' })).resolves.toMatchObject({
        orderSize: '0.00022',
      });
      await expect(perpsPrepareOrder(account, { ...open, amount: '12.24' })).resolves.toMatchObject({
        orderSize: '0.00022', route: { minimum: { orderSize: '0.0002' } },
      });
    });

    test.each([
      ['more than the quoted delivery', '14.4'],
      ['less than the slippage takes of it', '13.48'],
      ['almost all of the quoted delivery', '14.2'],
    ])('a review whose least delivery credits %s asks for it again, three times at most', async (_, depositAmount) => {
      // 18.5 of the 19.5 GRAM are worth 13.570511 of the 14.304052 USDC, give or take 0.5%. The deposit costs $0.32 of
      // the $14.625 the coin is worth, and the least one may credit 1/19.5 of that less
      const quoteBudget = jest.mocked(perpsQuoteOpenBudget).getMockImplementation()!;
      let movedCount = 2;
      jest.mocked(perpsQuoteOpenBudget).mockImplementation((request) => (request.amount === '18.5' && movedCount-- > 0
        ? Promise.resolve({ depositAmount, orderMargin: '12.8', minimumCredit: '10.527931' })
        : quoteBudget(request)));

      await expect(perpsPrepareOrder(account, order)).resolves.toMatchObject({
        route: { minimum: { depositAmount: '13.570511' } },
      });

      movedCount = 3;
      await expect(perpsPrepareOrder(account, order))
        .rejects.toMatchObject({ message: 'PerpsRouteUnavailable', symbol: 'DUST' });
    });

    test('a review takes the fixed cost of a deposit, which weighs more in the least one', async () => {
      // Of each deposit $5 go to its cost, as a gas spike makes it: 12.25 USDC of 23 GRAM and 11.5 of 22
      jest.mocked(futuresRouteOrderEstimate).mockResolvedValue({
        ...route, spendAmount: '23', spendMinAmount: '22', expiresAt: Date.now() + 120_000,
      });
      jest.mocked(perpsQuoteOpenBudget).mockImplementation(({ amount }) => {
        const credit = Big(amount).times(gram.priceUsd).minus(5).toFixed();
        return Promise.resolve({ depositAmount: credit, orderMargin: '10.7', minimumCredit: '10.527931' });
      });
      jest.mocked(perpsEstimatePosition).mockResolvedValue({
        size: '0.00021', orderValue: '21', marginRequired: '10.5', estimatedFees: fees,
      });

      await expect(perpsPrepareOrder(account, order)).resolves.toMatchObject({
        paymentAmount: '12.25', route: { minimum: { depositAmount: '11.5' } },
      });
      expect(perpsQuoteOpenBudget).toHaveBeenCalledTimes(2);
    });

    test('a large order gets no more room for the cost of its deposit than a fixed cost takes', async () => {
      // 18500 of the 19500 GRAM make 12950 of the 13650 USDC. A deposit that costs $975 of the coin's $14625 lets the
      // least one credit 65 USDC less, not 115
      jest.mocked(futuresRouteOrderEstimate).mockResolvedValue({
        ...route, spendAmount: '19500', spendMinAmount: '18500', expiresAt: Date.now() + 120_000,
      });
      let leastCredit = '12890';
      jest.mocked(perpsQuoteOpenBudget).mockImplementation(({ amount }) => Promise.resolve({
        depositAmount: amount === '19500' ? '13650' : leastCredit, orderMargin: '12500', minimumCredit: '10.527931',
      }));
      jest.mocked(perpsEstimatePosition).mockResolvedValue({
        size: '0.25', orderValue: '25000', marginRequired: '12500', estimatedFees: fees,
      });

      await expect(perpsPrepareOrder(account, order)).resolves.toMatchObject({
        route: { minimum: { depositAmount: '12890' } },
      });
      leastCredit = '12880';
      await expect(perpsPrepareOrder(account, order)).rejects.toThrow('PerpsRouteUnavailable');
    });

    test('the form asks for the least delivery again once the review refused it', async () => {
      await perpsPreviewOpen(account, order);
      const quoteBudget = jest.mocked(perpsQuoteOpenBudget).getMockImplementation()!;
      jest.mocked(perpsQuoteOpenBudget).mockImplementation((request) => (request.amount === '18.5'
        ? Promise.resolve({ depositAmount: '10', orderMargin: '9.4', minimumCredit: '10.527931' })
        : quoteBudget(request)));

      await expect(perpsPrepareOrder(account, order)).rejects.toThrow('PerpsAmountTooSmall');
      await expect(perpsPreviewOpen(account, order)).rejects.toThrow('PerpsAmountTooSmall');
    });

    // $1 buys 1.33 GRAM and no less than 1.200325, of which the swap keeps 0.5. A GRAM credits 0.7425 USDC, and each
    // deposit costs 0.05 USDC more.
    function mockIncrease() {
      const getCredit = (amount: string) => Big(amount).times('0.7425').minus('0.05').round(6, Big.roundDown);
      jest.mocked(futuresRouteOrderEstimate).mockImplementation((_, { fromAmount }) => {
        const dollars = Big(fromAmount).times('0.02');
        const [toAmount, toMinAmount] = ['1.33', '1.200325'].map((rate) => dollars.times(rate).round(9, Big.roundDown));
        return Promise.resolve({
          ...route, expiresAt: Date.now() + 120_000, fromAmount,
          toAmount: toAmount.toFixed(), toMinAmount: toMinAmount.toFixed(),
          spendAmount: toAmount.minus('0.5').toFixed(), spendMinAmount: toMinAmount.minus('0.5').toFixed(),
        });
      });
      jest.mocked(perpsEstimatePosition).mockImplementation(({ originAmount }) => {
        const credit = getCredit(originAmount!);
        const size = credit.times(10).div(100000).round(5, Big.roundDown);
        return Promise.resolve({
          size: size.toFixed(), orderValue: size.times(100000).toFixed(), marginRequired: size.times(10000).toFixed(),
          estimatedFees: fees,
          swapDeposit: {
            source: 'nearIntents', amountIn: originAmount!, amountOut: credit.plus('0.01').toFixed(),
            minAmountOut: credit.toFixed(), originAsset: 'nep141:ton', destinationAsset: 'usdc',
          },
        });
      });
    }

    test('the minimum the form shows for an increase is enough for the form and the review', async () => {
      mockIncrease();
      // The position has $8.50 of margin, and an increase has to bring it to $10. A credit of 1.5 USDC takes 2.0876
      // GRAM, and with the reserve they cost $2.16 at the least delivery.
      jest.mocked(perpsGetPositions).mockResolvedValue(
        state([{ ...position, marginUsed: '8.5', unrealizedPnl: '0' }]) as any,
      );
      const increase = { ...draft, editing: true, depositFrom: order.depositFrom };

      for (const amount of ['9.5', '10.5']) {
        const refusal = await perpsPreviewOrder(account, { ...increase, amount }).catch((err) => err);
        expect(refusal).toMatchObject({ message: 'PerpsAmountTooSmall' });
        const { minimumAmount } = refusal;
        expect(Number(minimumAmount)).toBeGreaterThanOrEqual(10.66);
        expect(Number(minimumAmount)).toBeLessThan(10.8);
        await expect(perpsPreviewOrder(account, { ...increase, amount: minimumAmount }))
          .resolves.toMatchObject({ kind: 'increase' });
        await expect(perpsPrepareOrder(account, { ...increase, amount: minimumAmount }))
          .resolves.toMatchObject({ kind: 'increase' });
      }
    });

    describe('whose least delivery has no quote', () => {
      const getQuotedAmounts = () => [
        ...jest.mocked(perpsQuoteOpenBudget).mock.calls.map(([{ amount }]) => amount),
        ...jest.mocked(perpsEstimatePosition).mock.calls.flatMap(([{ originAmount }]) => originAmount ?? []),
      ];
      const increase = { ...draft, editing: true, amount: '120', depositFrom: order.depositFrom };

      function mockLeast(answer: () => Promise<any>) {
        const quoteBudget = jest.mocked(perpsQuoteOpenBudget).getMockImplementation()!;
        jest.mocked(perpsQuoteOpenBudget).mockImplementation((request) => (
          request.amount === '18.5' ? answer() : quoteBudget(request)
        ));
      }

      function mockLeastIncrease(answer: () => Promise<any>) {
        jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
        jest.mocked(perpsEstimatePosition).mockImplementation(({ originAmount }) => (originAmount === '18.5'
          ? answer() : Promise.resolve({
            size: '0.00143', orderValue: '143', marginRequired: '14.3', estimatedFees: fees,
            swapDeposit: {
              source: 'nearIntents', amountIn: '19.5', amountOut: '14.6', minAmountOut: '14.3',
              originAsset: 'nep141:ton', destinationAsset: 'usdc',
            },
          })));
      }

      test.each([
        ['an open', mockLeast, () => perpsPreviewOpen(account, order), () => perpsPrepareOrder(account, order)],
        ['an increase', mockLeastIncrease, () => perpsPreviewOrder(account, increase),
          () => perpsPrepareOrder(account, increase)],
      ])('the form goes on with %s at the quoted one, asks no more and leaves the refusal to the review',
        async (_, mock, preview, review) => {
          mock(() => Promise.resolve({ error: 'PerpsRouteUnavailable' }));

          for (let i = 0; i < 3; i++) await expect(preview()).resolves.toMatchObject({ route: { amountIn: '1000' } });
          expect(getQuotedAmounts().filter((amount) => amount === '18.5')).toHaveLength(1);
          await expect(review()).rejects.toThrow('PerpsRouteUnavailable');
        });

      test('the form waits for a hung one once, for three seconds at most', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
        try {
          mockLeast(() => new Promise(() => {}));
          const first = perpsPreviewOpen(account, order);
          await jest.advanceTimersByTimeAsync(3_000);
          await expect(first).resolves.toMatchObject({ spendBudget: '20' });
          await expect(perpsPreviewOpen(account, { ...order, amount: '19' })).resolves.toMatchObject({
            spendBudget: '19',
          });
          expect(getQuotedAmounts()).toEqual(['18.5', '19.5', '19.5']);
        } finally {
          jest.useRealTimers();
        }
      });

      test('the form keeps the refusal of a slow one for the same and smaller amounts, for 30 seconds', async () => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
        try {
          mockLeast(() => new Promise((resolve) => {
            setTimeout(resolve, 4_000, { depositAmount: '10', orderMargin: '9.4', minimumCredit: '10.527931' });
          }));
          const preview = async (amount: string) => {
            const result = perpsPreviewOpen(account, { ...order, amount }).then(() => 'accepted', (err) => err.message);
            await jest.advanceTimersByTimeAsync(4_000);
            return [await result, getQuotedAmounts().filter((quoted) => quoted === '18.5').length];
          };

          await expect(preview('20')).resolves.toEqual(['accepted', 1]);
          await expect(preview('20')).resolves.toEqual(['PerpsAmountTooSmall', 1]);
          await expect(preview('19')).resolves.toEqual(['PerpsAmountTooSmall', 1]);
          await expect(preview('21')).resolves.toEqual(['accepted', 2]);
          await jest.advanceTimersByTimeAsync(26_000);
          await expect(preview('21')).resolves.toEqual(['accepted', 3]);
        } finally {
          jest.useRealTimers();
        }
      });

      test.each([
        ['account', () => perpsPreviewOpen('1-mainnet', order)],
        ['token', () => perpsPreviewOpen(account, {
          ...order, depositFrom: { ...order.depositFrom, tokenId: 'ton:EQOTHER' },
        })],
        ['leverage', () => {
          jest.mocked(perpsEstimatePosition)
            .mockResolvedValueOnce({ size: '0.00038', orderValue: '38', marginRequired: '12.67', estimatedFees: fees })
            .mockResolvedValueOnce({ size: '0.0004', orderValue: '40', marginRequired: '13.34', estimatedFees: fees });
          return perpsPreviewOpen(account, { ...order, leverage: 3 });
        }],
        ['start of the SDK', () => {
          destroyPerpsTrading();
          return perpsPreviewOpen(account, order);
        }],
      ])('the form asks for it again for another %s', async (_, preview) => {
        await perpsPreviewOpen(account, order);
        await preview();

        expect(getQuotedAmounts().filter((amount) => amount === '18.5')).toHaveLength(2);
      });

      test('the form asks for it again once the collateral of the position changes', async () => {
        mockLeastIncrease(() => Promise.resolve({ error: 'PerpsOrderTooSmall' }));
        await expect(perpsPreviewOrder(account, increase)).rejects.toThrow('PerpsOrderTooSmall');
        jest.mocked(perpsGetPositions).mockResolvedValue(
          state([{ ...position, marginUsed: '120' }]) as any,
        );
        await perpsGetSnapshot(account);
        await expect(perpsPreviewOrder(account, { ...increase, amount: '130' })).rejects.toThrow('PerpsOrderTooSmall');

        expect(getQuotedAmounts()).toEqual(['18.5', '18.5']);
      });
    });

    test.each([
      'PerpsOrderTooSmall', 'PerpsOrderSizeRounding', 'Too small amount',
    ])('the form refuses an increase whose least delivery is answered with "%s"', async (error) => {
      jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
      jest.mocked(perpsEstimatePosition).mockImplementation(({ originAmount }) => Promise.resolve(
        originAmount === '18.5' ? { error } : {
          size: '0.00012', orderValue: '12', marginRequired: '1.2', estimatedFees: fees,
          swapDeposit: {
            source: 'nearIntents', amountIn: '19.5', amountOut: '1.3', minAmountOut: '1.2',
            originAsset: 'nep141:ton', destinationAsset: 'usdc',
          },
        },
      ));

      await expect(perpsPreviewOrder(account, {
        ...draft, editing: true, amount: '120', depositFrom: order.depositFrom,
      })).rejects.toThrow(error);
    });

    test('previews in flight together check the least delivery once', async () => {
      await Promise.all(['20', '21', '22'].map((amount) => perpsPreviewOpen(account, { ...order, amount })));

      const amounts = jest.mocked(perpsQuoteOpenBudget).mock.calls.map(([{ amount }]) => amount);
      expect(amounts).toEqual(['18.5', '19.5', '19.5', '19.5']);
    });

    test('a preview that ends after the review refused its amount does not vouch for it', async () => {
      const quoteBudget = jest.mocked(perpsQuoteOpenBudget).getMockImplementation()!;
      const isAsked = new Deferred();
      const least = new Deferred<any>();
      jest.mocked(perpsQuoteOpenBudget).mockImplementationOnce(() => {
        isAsked.resolve();
        return least.promise;
      }).mockImplementation((request) => (request.amount === '18.5'
        ? Promise.resolve({ depositAmount: '10', orderMargin: '9.4', minimumCredit: '10.527931' })
        : quoteBudget(request)));

      const early = perpsPreviewOpen(account, order);
      await isAsked.promise;
      await expect(perpsPrepareOrder(account, order)).rejects.toThrow('PerpsAmountTooSmall');
      least.resolve({ depositAmount: '13.570511', orderMargin: '12.889999', minimumCredit: '10.527931' });
      await early;

      await expect(perpsPreviewOpen(account, order)).rejects.toThrow('PerpsAmountTooSmall');
    });

    test('an amount whose least delivery opens no order is refused before anything swaps', async () => {
      jest.mocked(perpsQuoteOpenBudget).mockImplementation(({ amount }) => Promise.resolve(amount === '19.5'
        ? { depositAmount: '14.304052', orderMargin: '13.586764', minimumCredit: '10.527931' }
        : { depositAmount: '13.570511', orderMargin: '9.9', minimumCredit: '14' }));

      const refusal = await perpsPrepareOrder(account, order).catch((err) => err);

      expect(refusal).toMatchObject({ message: 'PerpsAmountTooSmall' });
      // The budget that opens the order is more than the one refused
      expect(Number(refusal.minimumAmount)).toBeGreaterThan(20);
    });

    test('a swap that cannot be quoted, and one the gas reserve takes whole, are told apart', async () => {
      jest.mocked(futuresRouteOrderEstimate).mockResolvedValue({ error: 'Pair not found' });
      await expect(perpsPreviewOpen(account, order)).rejects.toMatchObject({
        message: 'PerpsRouteUnavailable', symbol: 'DUST', network: 'TON',
      });

      jest.mocked(futuresRouteOrderEstimate).mockResolvedValue({ error: 'Too small amount' });
      await expect(perpsPreviewOpen(account, order)).rejects.toThrow('PerpsAmountTooSmall');
      expect(perpsQuoteOpenBudget).not.toHaveBeenCalled();
    });

    test('a coin whose deposit no provider quotes names the token the user pays with', async () => {
      jest.mocked(perpsQuoteOpenBudget).mockResolvedValue({ error: 'PerpsRouteUnavailable' });

      await expect(perpsPreviewOpen(account, order)).rejects.toMatchObject({
        message: 'PerpsRouteUnavailable', symbol: 'DUST', network: 'TON',
      });
    });

    describe('whose own deposit is refused while the list still has it', () => {
      const { tokenId, decimals } = TON_USDT_MAINNET;
      const usdt = { tokenId, symbol: 'USDT', blockchain: 'ton', decimals, priceUsd: 1 };
      const open = { ...order, depositFrom: usdt };
      const refusal = { message: 'PerpsRouteUnavailable', symbol: 'USD₮', network: 'TON' };

      beforeEach(() => {
        jest.mocked(isPerpsRouteDeposit).mockResolvedValue(false);
        jest.mocked(hasPerpsDepositMovedToRoute).mockResolvedValue(true);
        jest.mocked(resolvePerpsSwapSource).mockResolvedValue('nearIntents');
        jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({
          'ton:native': 1_000000000n, [tokenId]: 50_000000n,
        });
        const quoteCoin = jest.mocked(perpsQuoteOpenBudget).getMockImplementation()!;
        jest.mocked(perpsQuoteOpenBudget).mockImplementation((request) => (
          request.from === tokenId ? Promise.resolve({ error: 'PerpsRouteUnavailable' }) : quoteCoin(request)
        ));
      });

      test.each([
        ['the opening form', () => perpsPreviewOpen(account, open)],
        ['an order preview', () => perpsPreviewOrder(account, open)],
        ['the review', () => perpsPrepareOrder(account, open)],
      ])('%s quotes it through a route at once when the backend moved it there', async (_, ask) => {
        await expect(ask()).resolves.toMatchObject({ route: { tokenId, amountIn: '20' } });
        expect(hasPerpsDepositMovedToRoute).toHaveBeenCalledTimes(1);
      });

      test('an increase whose token came without a price takes it from the wallet', async () => {
        jest.mocked(getTokenById).mockReturnValue({ priceUsd: 0.5 } as any);
        jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
        jest.mocked(perpsEstimatePosition).mockImplementation(({ from, originAmount }) => Promise.resolve(
          from === tokenId ? { error: 'PerpsRouteUnavailable' } : {
            size: '0.00143', orderValue: '143', marginRequired: '14.3', estimatedFees: fees,
            swapDeposit: {
              source: 'nearIntents', amountIn: originAmount!, amountOut: '14.6', minAmountOut: '14.3',
              originAsset: 'nep141:ton', destinationAsset: 'usdc',
            },
          }));

        const increase = { ...draft, editing: true, amount: '120', depositFrom: { ...usdt, priceUsd: undefined } };
        await perpsGetLeverageEstimate(account, increase);
        // The form keeps its draft, while the SDK has the token as a route by now
        jest.mocked(isPerpsRouteDeposit).mockResolvedValue(true);
        await perpsGetLeverageEstimate(account, increase);

        expect(hasPerpsDepositMovedToRoute).toHaveBeenCalledTimes(1);
        expect(futuresRouteOrderEstimate).toHaveBeenCalledTimes(2);
        expect(futuresRouteOrderEstimate).toHaveBeenLastCalledWith(account, expect.objectContaining({
          from: tokenId, fromAmount: '40',
        }));
      });

      test('the refusal stays when the token has no route', async () => {
        jest.mocked(hasPerpsDepositMovedToRoute).mockResolvedValue(false);

        await expect(perpsPreviewOpen(account, open)).rejects.toMatchObject(refusal);
        expect(futuresRouteOrderEstimate).not.toHaveBeenCalled();
      });

      test('a route that is refused as well is not asked for again', async () => {
        jest.mocked(futuresRouteOrderEstimate).mockResolvedValue({ error: 'Pair not found' });

        await expect(perpsPreviewOpen(account, open)).rejects.toMatchObject(refusal);
        expect(hasPerpsDepositMovedToRoute).toHaveBeenCalledTimes(1);
        expect(futuresRouteOrderEstimate).toHaveBeenCalledTimes(1);
      });

      test('another error of the deposit does not read the list again', async () => {
        jest.mocked(perpsQuoteOpenBudget).mockResolvedValue({ error: 'PerpsOrderTooSmall' });

        await expect(perpsPreviewOpen(account, open)).rejects.toThrow('PerpsOrderTooSmall');
        expect(hasPerpsDepositMovedToRoute).not.toHaveBeenCalled();
      });
    });

    test('such a token pays for an open or an increase, and for no other change of a position', async () => {
      const edit = { ...draft, editing: true, depositFrom: order.depositFrom };
      for (const change of [{ close: true }, { leverageOnly: true }]) {
        await expect(perpsPreviewOrder(account, { ...edit, ...change })).rejects.toThrow('PerpsUnavailable');
      }
      expect(futuresRouteOrderEstimate).not.toHaveBeenCalled();
    });
  });

  test('a $15 SOL open keeps the exact GRAM budget across book updates until it expires', async () => {
    const transfer = jest.spyOn(await import('./transfer'), 'checkTransactionDraft')
      .mockResolvedValue({ explainedFee: { fullFee: { nativeSum: 160719256n } } } as any);
    const clock = jest.spyOn(Date, 'now');
    try {
      const sol = { ...asset, id: 'hyperliquid:hl:SOL', name: 'SOL', symbol: 'SOL', szDecimals: 2,
        context: { ...asset.context, markPx: '57.202' } };
      jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([sol]) as any);
      jest.mocked(readHyperliquidBookPrice).mockReturnValue('57.202');
      jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 20_000000000n });
      let reservation = 0;
      jest.mocked(perpsQuoteOpenBudget).mockImplementation(({ reserveSwapQuote }) => Promise.resolve({
        depositAmount: '14.304052', orderMargin: '13.586764', minimumCredit: '10.527931',
        ...(reserveSwapQuote && { swapQuoteId: `live-${++reservation}` }),
      }));
      const order = { ...draft, assetId: sol.id, amount: '15', leverage: 2, slippage: 0.02, amountIncludesFees: true,
        depositFrom: { tokenId: 'ton:native', symbol: 'GRAM', blockchain: 'ton', decimals: 9, priceUsd: 0.75 } };
      const estimate = { size: '0.47', orderValue: '26.88494', marginRequired: '13.44247', estimatedFees: fees };
      jest.mocked(perpsEstimatePosition).mockResolvedValue(estimate);
      await perpsPreviewOrder(account, order);
      expect(jest.mocked(perpsQuoteOpenBudget).mock.calls[0][0].reserveSwapQuote).toBeUndefined();
      jest.mocked(perpsQuoteOpenBudget).mockClear();

      const quote = await perpsPrepareOrder(account, order);
      expect(perpsQuoteOpenBudget).toHaveBeenCalledTimes(1);
      expect(perpsQuoteOpenBudget).toHaveBeenCalledWith(expect.objectContaining({
        amount: '19.837673551', reserveSwapQuote: true,
      }));
      expect(perpsEstimatePosition).toHaveBeenCalledWith(expect.objectContaining({
        fundingSource: 'balance', depositAmount: '14.304052', orderMargin: '13.586764',
      }));
      expect(quote).toMatchObject({ swapDeposit: { amountIn: '19.837673551', amountOut: '14.304052' },
        originNetworkFee: { amount: '0.160719256' }, networkFeeLimit: { amount: '162326449', isUsdc: false },
        openFromSwap: { originAmount: '19.837673551', depositAmount: '14.304052', orderMargin: '13.586764' } });

      clock.mockReturnValue(quote.createdAt + 10_000);
      jest.mocked(readHyperliquidBookPrice).mockReturnValue('58.5');
      jest.mocked(perpsEstimatePosition).mockResolvedValue({
        size: '0.46', orderValue: '26.91', marginRequired: '13.455', estimatedFees: fees,
      });
      const refreshed = await perpsPrepareOrder(account, order, quote.id);
      expect(perpsQuoteOpenBudget).toHaveBeenCalledTimes(1);
      expect(refreshed).toMatchObject({
        referencePrice: '58.5', orderSize: '0.46', swapDeposit: quote.swapDeposit, expiresAt: quote.expiresAt,
        openFromSwap: { swapQuoteId: 'live-1' },
      });

      clock.mockReturnValue(quote.expiresAt);
      const renewed = await perpsPrepareOrder(account, order, refreshed.id);
      expect(perpsQuoteOpenBudget).toHaveBeenCalledTimes(2);

      transfer.mockResolvedValue({ explainedFee: { fullFee: { nativeSum: 200000000n } } } as any);
      const changed = await perpsPrepareOrder(account, order, renewed.id);
      expect(perpsQuoteOpenBudget).toHaveBeenLastCalledWith(expect.objectContaining({ amount: '19.798' }));

      watchHyperliquidAccount(WALLET);
      const socket: MockSocket = jest.requireMock('../../util/reconnectingWebsocket').default.instances.at(-1);
      socket.connect();
      const summary = { accountValue: '0', totalMarginUsed: '0', totalNtlPos: '0', totalRawUsd: '0' };
      const book = { marginSummary: summary, crossMarginSummary: summary, withdrawable: '0',
        crossMaintenanceMarginUsed: '0', time: Date.now(), assetPositions: [] };
      let currentBook: unknown = book;
      socket.send.mockImplementation(({ id, method, request }) => {
        if (method !== 'post') return;
        const { type } = request.payload;
        const data = type === 'clearinghouseState' ? currentBook : type === 'spotClearinghouseState' ? { balances: [] }
          : [{ universe: [{ name: 'SOL' }] }, [{ markPx: '58.5' }]];
        socket.receive({ channel: 'post', data: { id, response: { type: 'info', payload: { type, data } } } });
      });
      socket.receive({
        channel: 'allDexsClearinghouseState', data: { user: WALLET, clearinghouseStates: [['', book]] },
      });
      socket.receive({ channel: 'spotState', data: { user: WALLET, spotState: { balances: [] } } });
      jest.mocked(postHyperliquidInfo).mockImplementation(({ type }) =>
        Promise.resolve(type === 'userAbstraction' ? 'unifiedAccount' : 88));
      jest.mocked(perpsGetPositions).mockImplementation(jest.requireActual('./perps').readPerpsPositions);
      const latest = await perpsPrepareOrder(account, order, changed.id);
      const readingPrice = new Deferred();
      const price = new Deferred<string>();
      jest.mocked(waitForHyperliquidBookPrice).mockImplementationOnce(() => {
        readingPrice.resolve();
        return price.promise.then((value) => ({ price: value }));
      });
      const pending = perpsPrepareOrder(account, order, latest.id);
      await readingPrice.promise;
      jest.mocked(executePerpsOpenFromSwap).mockRejectedValueOnce(new Error('Build failed'));
      await expect(perpsExecuteReviewedOrder(account, 'token', latest.id, `near-${++serial}`))
        .resolves.toMatchObject({ state: 'failed', error: 'Build failed' });
      price.resolve('58.5');
      await expect(pending).rejects.toThrow('PerpsQuoteExpired');

      const retry = await perpsPrepareOrder(account, order, changed.id);
      expect(retry.openFromSwap?.swapQuoteId).toBe('live-4');

      const opened = { ...position, coin: 'SOL', returnOnEquity: '0' };
      // A fill while approval is in flight has not reached the account stream yet
      const approval = new Deferred<number>();
      jest.mocked(postHyperliquidInfo).mockReturnValueOnce(approval.promise);
      const execution = perpsExecuteReviewedOrder(account, 'token', retry.id, `near-${++serial}`);
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
      currentBook = { ...book, assetPositions: [{ position: opened }] };
      approval.resolve(88);
      await expect(execution).resolves.toMatchObject({ state: 'failed', error: 'PerpsQuoteExpired' });
      expect(executePerpsOpenFromSwap).toHaveBeenCalledTimes(1);
    } finally {
      watchHyperliquidAccount();
      clock.mockRestore();
      transfer.mockRestore();
    }
  });
});

test('a Near Intents open discloses the switch allowed by the account snapshot', async () => {
  const stock = {
    ...asset, id: 'hyperliquid:xyz:TSLA', name: 'xyz:TSLA', symbol: 'TSLA', dex: 'xyz', wireAssetIndex: 159,
  };
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([stock]) as any);
  jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 10_000_000_000n });
  jest.mocked(perpsEstimatePosition).mockResolvedValueOnce({
    size: '0.0004', orderValue: '40', marginRequired: '20',
    swapDeposit: {
      source: 'nearIntents', amountIn: '5', amountOut: '20', originAsset: 'nep141:ton', destinationAsset: 'usdc',
    },
  });

  jest.mocked(perpsGetPositions).mockResolvedValue({
    positionsByChain: { hyperliquid: { ...state().positionsByChain.hyperliquid, canSwitchToUnified: true } },
  } as any);

  const quote = await perpsPrepareOrder(account, {
    ...draft,
    assetId: stock.id,
    amount: '20',
    leverage: 2,
    depositFrom: { tokenId: 'ton:native', symbol: 'TON', decimals: 9, blockchain: 'ton' },
  });

  expect(quote.switchesToUnified).toBe(true);
  expect(quote.funding).toBe('nearIntents');
});

describe('the origin amount of a Near Intents order', () => {
  const tonDraft = {
    ...draft,
    amount: '20',
    leverage: 2,
    depositFrom: { tokenId: 'ton:native', symbol: 'TON', decimals: 9, blockchain: 'ton' },
  };

  function quoteOrigin(amountIn: string) {
    jest.mocked(perpsEstimatePosition).mockResolvedValueOnce({
      size: '0.0004', orderValue: '40', marginRequired: '20',
      swapDeposit: {
        source: 'nearIntents', amountIn, amountOut: '20', originAsset: 'nep141:ton', destinationAsset: 'usdc',
      },
    });
  }

  function mockTransferFee(fee: bigint) {
    jest.mocked(chains.ton.checkTransactionDraft).mockClear().mockResolvedValue({
      explainedFee: explainApiTransferFee({ tokenId: 'ton:native', fee }),
    });
  }

  test('the order keeps to the picked slippage', async () => {
    jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 10_000_000_000n });
    quoteOrigin('5');
    expect(await perpsPrepareOrder(account, { ...tonDraft, slippage: 0.01 }))
      .toMatchObject({ slippage: 0.01, worstPrice: '101000' });
  });

  test('the payment token is repriced even while the market fill price stays the same', async () => {
    jest.useFakeTimers();
    try {
      jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 10_000_000_000n });
      quoteOrigin('5');
      quoteOrigin('6');
      expect((await perpsPreviewOrder(account, tonDraft)).swapDeposit?.amountIn).toBe('5.1');
      await jest.advanceTimersByTimeAsync(9_000);
      expect((await perpsPreviewOrder(account, tonDraft)).swapDeposit?.amountIn).toBe('5.1');
      await jest.advanceTimersByTimeAsync(1_000);
      expect((await perpsPreviewOrder(account, tonDraft)).swapDeposit?.amountIn).toBe('6.12');
    } finally {
      jest.useRealTimers();
    }
  });

  test('an increase previews only USDC and reviews the reserved payment without adding a tolerance', async () => {
    const increase = { ...draft, editing: true, amount: '120',
      depositFrom: { ...tonDraft.depositFrom, deferQuoteUntilReview: true } };
    jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
    jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 5_020_200_000n });
    mockTransferFee(20_000_000n);
    const estimate = { size: '0.002', orderValue: '200', marginRequired: '20' };
    jest.mocked(perpsEstimatePosition).mockResolvedValueOnce(estimate);
    const preview = await perpsPreviewOrder(account, increase);
    expect(preview.paymentAmount).toBe('20');
    // The token is quoted only on Review, so the preview names no transfer and no order to build
    expect(preview.swapDeposit).toBeUndefined();
    expect(preview.increaseFromSwap).toBeUndefined();
    expect(chains.ton.checkTransactionDraft).not.toHaveBeenCalled();
    expect(perpsEstimatePosition).toHaveBeenCalledWith(expect.objectContaining({
      fundingSource: 'balance', depositAmount: '20',
    }));

    jest.mocked(perpsEstimatePosition).mockResolvedValueOnce({
      ...estimate, swapDeposit: {
        source: 'nearIntents', swapQuoteId: 'live-2', amountIn: '5', amountOut: '20', originAsset: 'nep141:ton',
        destinationAsset: 'usdc',
      },
    });
    const quote = await perpsPrepareOrder(account, increase);
    expect(perpsEstimatePosition).toHaveBeenLastCalledWith(expect.objectContaining({
      fundingSource: 'nearIntents', reserveSwapQuote: true, depositAmount: '20',
    }));
    expect(quote).toMatchObject({
      swapDeposit: { amountIn: '5', amountOut: '20' }, increaseFromSwap: { swapQuoteId: 'live-2' },
      originNetworkFee: { amount: '0.02', symbol: 'GRAM' }, networkFeeLimit: { amount: '20200000', isUsdc: false },
    });
    expect(chains.ton.checkTransactionDraft).toHaveBeenCalledWith(expect.objectContaining({
      amount: 5_000_000_000n, isAmountExact: true,
    }));
  });

  test.each([
    ['a unit short of the fee reserve', 5_120_199_999n, 20_000_000n, 20_000_000n, '5.1202'],
    ['with no room for the 2FA refill in the fee', 5_150_000_000n, undefined, 100_000_000n, '5.201'],
    ['whose fee cannot be priced above the balance', 4_000_000_000n, undefined, undefined, '5.1'],
  ])('an increase tells what it needs in a wallet %s', async (_, balance, fee, leastUnitFee, requiredBalance) => {
    jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
    jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': balance });
    jest.mocked(chains.ton.checkTransactionDraft).mockImplementation(({ amount }) => {
      const nativeFee = amount === 1n ? leastUnitFee : fee;
      return Promise.resolve(nativeFee === undefined ? { error: ApiTransactionError.InsufficientBalance }
        : { explainedFee: explainApiTransferFee({ tokenId: 'ton:native', fee: nativeFee }) });
    });
    jest.mocked(perpsEstimatePosition).mockResolvedValueOnce({
      size: '0.002', orderValue: '200', marginRequired: '20',
      swapDeposit: {
        source: 'nearIntents', amountIn: '5', amountOut: '20', originAsset: 'nep141:ton', destinationAsset: 'usdc',
      },
    });

    await expect(perpsPrepareOrder(account, {
      ...draft, editing: true, amount: '120', depositFrom: tonDraft.depositFrom,
    })).rejects.toMatchObject({ message: 'PerpsInsufficientDeposit', requiredBalance, symbol: 'TON' });
  });

  test('an increase names the payment token no provider quotes', async () => {
    jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
    jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 5_000_000_000n });
    jest.mocked(perpsEstimatePosition).mockResolvedValueOnce({ error: 'PerpsRouteUnavailable' });

    await expect(perpsPrepareOrder(account, {
      ...draft, editing: true, amount: '120', depositFrom: tonDraft.depositFrom,
    }))
      .rejects.toMatchObject({ message: 'PerpsRouteUnavailable', symbol: 'GRAM', network: 'TON' });
  });

  test('the review names 2% above the quote, cut to the decimals of the token', async () => {
    jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 10_000_000_000n });
    quoteOrigin('5.000000001');

    const quote = await perpsPrepareOrder(account, tonDraft);

    expect(quote.swapDeposit).toMatchObject({ amountIn: '5.100000001', amountOut: '20' });
  });

  test('a wallet that holds the quote without the 2% above it cannot pay', async () => {
    jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 5_050_000_000n });
    quoteOrigin('5');

    await expect(perpsPrepareOrder(account, tonDraft)).rejects.toMatchObject({
      message: 'PerpsInsufficientDeposit', requiredBalance: '5.1', availableBalance: '5.05', symbol: 'TON',
    });
  });

  test('a wallet that holds exactly 2% above the quote can pay', async () => {
    jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 5_100_000_000n });
    quoteOrigin('5');

    await expect(perpsPrepareOrder(account, tonDraft)).resolves.toMatchObject({ funding: 'nearIntents' });
  });
});

test('withdrawing Futures after review prevents a new submission', async () => {
  const review = await perpsPrepareOrder(account, draft);
  setBackendConfigCache({ country: 'DE', isLimited: false, isUpdateRequired: false, now: 0 });
  await expect(perpsExecuteReviewedOrder(account, 'token', review.id, `disabled-${++serial}`))
    .rejects.toThrow('PerpsUnsupportedAccount');
  expect(executePerpsOpenPosition).not.toHaveBeenCalled();
});

test('a submitted reviewed order refreshes the account positions once it finishes', async () => {
  const rejected = await perpsPrepareOrder(account, draft);
  jest.mocked(executePerpsOpenPosition).mockResolvedValueOnce({ error: 'InsufficientBalance' } as any);
  await perpsExecuteReviewedOrder(account, 'token', rejected.id, `rejected-${++serial}`);
  expect(requestPerpsPositionsRefresh).not.toHaveBeenCalled();

  const quote = await perpsPrepareOrder(account, draft);
  jest.mocked(executePerpsOpenPosition).mockImplementationOnce((_a, _t, _r, hooks) => {
    hooks?.onSubmitting?.();
    return Promise.resolve({ address: WALLET, rawResponse: {}, depositTxHash: '0xdeposit', status: 'filled', oid: 7 });
  });
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `filled-${++serial}`))
    .toMatchObject({ state: 'completed' });
  expect(requestPerpsPositionsRefresh).toHaveBeenCalledTimes(1);
  expect(requestPerpsPositionsRefresh).toHaveBeenCalledWith(account);
});

test('reviewed execution publishes correlated submission before settlement and immutable final updates', async () => {
  const quote = await perpsPrepareOrder(account, draft);
  let finish!: (result: any) => void;
  let start!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  jest.mocked(executePerpsOpenPosition).mockImplementationOnce((_a, _t, _r, hooks) => {
    hooks?.onSubmitting?.();
    hooks?.onDeposit?.('0xdeposit');
    start();
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const id = `background-${++serial}`;
  let settled = false;
  const execution = perpsExecuteReviewedOrder(account, 'token', quote.id, id).then((result) => {
    settled = true;
    return result;
  });
  await started;
  expect(settled).toBe(false);
  expect(onUpdate.mock.calls.map(([update]) => update.operation)).toMatchObject([
    { id, accountId: account, assetId: asset.id, kind: 'open', state: 'running', stage: 'deposit' },
    { id, state: 'running', stage: 'trade', depositTxHash: '0xdeposit', canOpenOtherMarkets: true },
  ]);
  finish({ address: WALLET, rawResponse: {}, depositTxHash: '0xdeposit', status: 'filled', oid: 123 });
  const result = await execution;
  expect(onUpdate).toHaveBeenLastCalledWith({ type: 'perpsOperationUpdated', operation: result });
  expect(onUpdate.mock.calls[0][0].operation).toMatchObject({ state: 'running', stage: 'deposit' });
  expect(result).toMatchObject({ state: 'completed', stage: 'finished' });
});

test('pre-submission rejection publishes failure without a submission update', async () => {
  const quote = await perpsPrepareOrder(account, draft);
  jest.mocked(executePerpsOpenPosition).mockResolvedValueOnce({ error: ApiCommonError.InvalidPassword });
  const result = await perpsExecuteReviewedOrder(account, 'token', quote.id, `rejected-${++serial}`);
  expect(result.state).toBe('failed');
  expect(onUpdate).toHaveBeenCalledTimes(1);
  expect(onUpdate).toHaveBeenCalledWith({ type: 'perpsOperationUpdated', operation: result });
});

test.each([0n])('gasless deposits ignore low ETH but still require USDC: %s', async (eth) => {
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({
    [ARBITRUM_USDC_MAINNET.tokenId]: 200_000000n, [getChainConfig('arbitrum').nativeToken.tokenId]: eth,
  });
  await expect(perpsPrepareOrder(account, draft)).resolves.toMatchObject({ kind: 'open' });
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({});
  await expect(perpsPrepareOrder(account, draft)).rejects.toThrow('PerpsInsufficientUsdc');
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({
    [ARBITRUM_USDC_MAINNET.tokenId]: 200_000000n, [getChainConfig('arbitrum').nativeToken.tokenId]: eth,
  });
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({});
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  await expect(perpsPrepareOrder(account, { ...draft, editing: true, amount: '120' }))
    .rejects.toThrow('PerpsInsufficientUsdc');
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({
    [ARBITRUM_USDC_MAINNET.tokenId]: 200_000000n, [getChainConfig('arbitrum').nativeToken.tokenId]: eth,
  });
  await expect(perpsPrepareOrder(account, { ...draft, editing: true, amount: '75' }))
    .resolves.toMatchObject({ kind: 'reduce' });
  await expect(perpsPrepareOrder(account, { ...draft, editing: true, close: true }))
    .resolves.toMatchObject({ kind: 'close' });
  expect(executePerpsOpenPosition).not.toHaveBeenCalled();
});

describe('while the balances of the wallet cannot be read', () => {
  const editing = { ...draft, editing: true };

  beforeEach(() => {
    jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
    jest.mocked(chains.arbitrum.getWalletAssets).mockRejectedValue(new Error('Backend transport: connect timed out'));
  });

  test.each([
    ['close', { ...editing, amount: '0', close: true }],
    ['close', { kind: 'close' as const, assetId: asset.id }],
    ['reduce', { ...editing, amount: '75' }],
    ['reduce', { ...editing, fraction: -25 }],
    ['reduce', { kind: 'reduce' as const, assetId: asset.id, amount: '25' }],
  ])('a %s of the position is reviewed: %j', async (kind, request) => {
    await expect(perpsPrepareOrder(account, request)).resolves.toMatchObject({
      kind, fundingRequirements: { needsUsdc: false, needsEth: false },
    });
    expect(chains.arbitrum.getWalletAssets).not.toHaveBeenCalled();
  });

  test('a position whose loss is above its margin is closed', async () => {
    jest.mocked(perpsGetPositions).mockResolvedValue(state([{ ...position, unrealizedPnl: '150' }]) as any);
    await expect(perpsPrepareOrder(account, { ...editing, amount: '0', close: true }))
      .resolves.toMatchObject({ kind: 'close', previousCollateral: expect.stringMatching(/^-/) });
  });

  test('a reviewed close is executed', async () => {
    const quote = await perpsPrepareOrder(account, { ...editing, amount: '0', close: true });
    await expect(perpsExecuteReviewedOrder(account, 'token', quote.id, `close-offline-${++serial}`))
      .resolves.toMatchObject({ kind: 'close' });
    expect(executePerpsClosePosition).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['an increase', { ...editing, amount: '120' }],
    ['a change of leverage', { ...editing, leverage: 5, leverageOnly: true }],
  ])('%s still waits for them', async (_, request) => {
    await expect(perpsPrepareOrder(account, request)).rejects.toThrow('connect timed out');
  });
});

test('an opening budget includes the fees when the wallet buys the missing USDC', async () => {
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValueOnce({
    [ARBITRUM_USDC_MAINNET.tokenId]: 100_000000n,
  });
  const funding = await perpsGetFundingRequirements(account, { ...draft, amount: '333', amountIncludesFees: true });

  expect(funding.buyUsdc).toBe('233');
  expect(perpsEstimatePosition).not.toHaveBeenCalled();

  // Native drafts enter margin. The same wallet covers the margin plus bridge and paymaster fees.
  const preview = await perpsPreviewOrder(account, { ...draft, amount: '333' });
  expect(preview.fundingRequirements?.buyUsdc).toBe('233.224');
  expect(chains.arbitrum.getWalletAssets).toHaveBeenCalledTimes(1);
});

test('funding requirements are available before amount entry and refresh after acquiring funds', async () => {
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValueOnce({});
  expect(await perpsGetFundingRequirements(account, { ...draft, amount: '' })).toMatchObject({
    requiredUsdc: '10.2', requiredGasUsdc: '0.5', requiredEth: '0', needsUsdc: true, needsEth: false,
  });
  expect(estimatePerpsDepositFundingGasUsdc).not.toHaveBeenCalled();
  expect(await perpsGetFundingRequirements(account, { ...draft, amount: '' })).toMatchObject({
    needsUsdc: false, needsEth: false,
  });
  expect(chains.arbitrum.getWalletAssets).toHaveBeenCalledTimes(2);
  expect(perpsGetPositions).not.toHaveBeenCalled();
  expect(perpsEstimatePosition).not.toHaveBeenCalled();
  expect(executePerpsOpenPosition).not.toHaveBeenCalled();
});

test('read-only funding requirements use backend minimums and do not mistake a reduction for a deposit', async () => {
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset], {
    limitsByChain: { hyperliquid: {
      minOpenDepositUsdc: '20.2', minIncreaseDepositUsdc: '30.2', minPositionMarginUsdc: '10',
    } },
  }) as any);
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({ [ARBITRUM_USDC_MAINNET.tokenId]: 15_000000n });
  expect(await perpsGetFundingRequirements(account, { ...draft, amount: '' }))
    .toMatchObject({ requiredUsdc: '20.2', needsUsdc: true, needsEth: false });
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  expect(await perpsGetFundingRequirements(account, { ...draft, editing: true, amount: '110' }))
    .toMatchObject({ requiredUsdc: '30.2', needsUsdc: true });
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({});
  expect(await perpsGetFundingRequirements(account, { ...draft, editing: true, amount: '75' }))
    .toMatchObject({ requiredUsdc: '0', requiredEth: '0', needsUsdc: false, needsEth: false });
  await expect(perpsPrepareOrder(account, { ...draft, editing: true, amount: '75' }))
    .resolves.toMatchObject({ kind: 'reduce', fundingRequirements: { needsUsdc: false, needsEth: false } });
});

test('missing deposit funds leave account eligibility and reduction or close recovery available', async () => {
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({});
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const snapshot = await perpsGetSnapshot(account);
  expect(snapshot.tradingAvailability).toEqual({ isAvailable: true });
  expect(snapshot.assets[0].tradingAvailability).toEqual({ isAvailable: true });
  expect(await perpsGetFundingRequirements(account, { ...draft, editing: true, amount: '120' }))
    .toMatchObject({ needsUsdc: true, needsEth: false });
  for (const change of [{ amount: '75' }, { amount: '0', close: true }]) {
    const reducing = { ...draft, editing: true, ...change };
    expect(await perpsGetFundingRequirements(account, reducing))
      .toMatchObject({ requiredUsdc: '0', requiredEth: '0', needsUsdc: false, needsEth: false });
    await expect(perpsPrepareOrder(account, reducing))
      .resolves.toMatchObject({ kind: change.close ? 'close' : 'reduce' });
  }
});

test('deposit gas estimation failures preserve a specific actionable error', async () => {
  const quote = await perpsPrepareOrder(account, draft);
  jest.mocked(executePerpsOpenPosition).mockResolvedValueOnce({ error: ApiTransactionError.InsufficientBalance });
  await expect(perpsExecuteReviewedOrder(account, 'token', quote.id, `gas-${++serial}`))
    .resolves.toMatchObject({ state: 'failed', error: 'PerpsInsufficientUsdc', stage: 'preparing' });
});

test('a reviewed operation is submitted once and another account cannot reuse its ID', async () => {
  const quote = await perpsPrepareOrder(account, draft);
  jest.mocked(executePerpsOpenPosition).mockImplementation((_a, _t, _r, hooks) => {
    hooks?.onSubmitting?.();
    hooks?.onDeposit?.('0xdeposit');
    return Promise.resolve({
      address: WALLET,
      rawResponse: {},
      depositTxHash: '0xdeposit',
      status: 'filled',
      oid: 123,
      filledSize: '0.005',
      avgPrice: '100000',
    });
  });
  const result = await perpsExecuteReviewedOrder(account, 'token', quote.id, 'completed');
  expect(result).toMatchObject({ state: 'completed', depositTxHash: '0xdeposit', orderId: 123 });
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, 'completed')).toEqual(result);
  expect(executePerpsOpenPosition).toHaveBeenCalledTimes(1);
  const other = `${++serial}-mainnet`;
  await expect(perpsExecuteReviewedOrder(other, 'token', quote.id, 'completed')).rejects.toThrow(
    'PerpsInvalidOperation',
  );
});

test.each(['98000', '101000'])('ordinary market movement to %s keeps the reviewed deposit intent', async (markPx) => {
  const quote = await perpsPrepareOrder(account, { ...draft, slippage: 0.02 });
  expect(quote.slippage).toBe(0.02);
  jest.mocked(perpsGetAssets)
    .mockResolvedValue(assetsResult([{ ...asset, context: { ...asset.context, markPx } }]) as any);
  jest.mocked(executePerpsOpenPosition)
    .mockResolvedValue({ address: WALLET, rawResponse: {}, depositTxHash: '0xdeposit', status: 'filled' });
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `market-${++serial}`))
    .toMatchObject({ state: 'completed' });
  // The backend builds an open at the reviewed price, so its limit is the reviewed worst price
  expect(executePerpsOpenPosition).toHaveBeenCalledWith(account, 'token',
    expect.objectContaining({
      depositAmount: '50.2', leverage: 10, price: '100000', slippage: 0.02, needsBuilderApproval: false,
    }),
    expect.any(Object));
});

test.each([
  ['a buy', '102000', false],
  ['a buy', '103000', false],
  ['a sell', '98000', true],
  ['a sell', '97000', true],
])('%s with the market at %s, past the reviewed slippage, is refused before it is built', async (_, markPx, isSell) => {
  if (isSell) jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, editing: isSell, slippage: 0.02 });
  jest.mocked(perpsGetAssets)
    .mockResolvedValue(assetsResult([{ ...asset, context: { ...asset.context, markPx } }]) as any);
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `past-slippage-${++serial}`))
    .toMatchObject({ state: 'failed', error: 'PerpsReviewChanged', stage: 'preparing' });
  expect(executePerpsOpenPosition).not.toHaveBeenCalled();
  expect(executePerpsModifyPosition).not.toHaveBeenCalled();
});

test('a review with a wider slippage builds an open at the reviewed price and slippage', async () => {
  const quote = await perpsPrepareOrder(account, { ...draft, slippage: 0.05 });
  expect(quote.slippage).toBe(0.05);
  jest.mocked(perpsGetAssets)
    .mockResolvedValue(assetsResult([{ ...asset, context: { ...asset.context, markPx: '103000' } }]) as any);
  jest.mocked(executePerpsOpenPosition)
    .mockResolvedValue({ address: WALLET, rawResponse: {}, depositTxHash: '0xdeposit', status: 'filled' });
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `wide-${++serial}`))
    .toMatchObject({ state: 'completed' });
  expect(executePerpsOpenPosition).toHaveBeenCalledWith(account, 'token',
    expect.objectContaining({ price: '100000', slippage: 0.05 }), expect.any(Object));
});

test('a draft without a slippage reviews at 5% and builds an open at the reviewed price', async () => {
  const quote = await perpsPrepareOrder(account, draft);
  expect(quote.slippage).toBe(0.05);
  jest.mocked(perpsGetAssets)
    .mockResolvedValue(assetsResult([{ ...asset, context: { ...asset.context, markPx: '101000' } }]) as any);
  jest.mocked(executePerpsOpenPosition)
    .mockResolvedValue({ address: WALLET, rawResponse: {}, depositTxHash: '0xdeposit', status: 'filled' });
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `default-${++serial}`))
    .toMatchObject({ state: 'completed' });
  expect(executePerpsOpenPosition).toHaveBeenCalledWith(account, 'token',
    expect.objectContaining({ price: '100000', slippage: 0.05 }), expect.any(Object));
});

test.each([
  ['a reduce', { amount: '75', close: false }, '99000', 0.00909091],
  ['a close', { amount: '0', close: true }, '100000', 0.02],
] as const)('%s at 99000 keeps the reviewed floor of 98000', async (_, change, price, slippage) => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, editing: true, slippage: 0.02, ...change });
  jest.mocked(perpsGetAssets)
    .mockResolvedValue(assetsResult([{ ...asset, context: { ...asset.context, markPx: '99000' } }]) as any);
  jest.mocked(executePerpsModifyPosition)
    .mockResolvedValue({ address: WALLET, rawResponse: {}, status: 'filled', filledSize: '0.0025' });
  jest.mocked(executePerpsClosePosition).mockResolvedValue(undefined);
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `sell-room-${++serial}`))
    .toMatchObject({ state: 'completed' });
  const executor = change.close ? executePerpsClosePosition : executePerpsModifyPosition;
  expect(jest.mocked(executor).mock.calls).toEqual([[account, 'token',
    expect.objectContaining({ price, slippage: expect.closeTo(slippage, 7) }), expect.any(Object),
    ...(change.close ? [] : [undefined])]]);
});

test.each([
  { markPx: '102000', limit: '98940', filledSize: '0.005', error: undefined },
  { markPx: '99000', limit: '98000', filledSize: '0.00495', error: 'PerpsPartialFill' },
])('a reduction keeps its size after repricing to $markPx, and a smaller fill is partial', async ({
  markPx, limit, filledSize, error,
}) => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, editing: true });
  expect(quote.orderSize).toBe('0.005');
  jest.mocked(perpsGetAssets)
    .mockResolvedValue(assetsResult([{ ...asset, context: { ...asset.context, markPx } }]) as any);
  jest.mocked(executePerpsModifyPosition).mockImplementationOnce((_a, _t, _r, hooks) => {
    hooks?.validateBuild?.({
      marketReferencePrice: markPx,
      action: { orders: [{ a: 0, b: false, r: true, s: '0.005', p: limit, t: { limit: { tif: 'Ioc' } } }] },
    });
    hooks?.onSubmitting?.();
    return Promise.resolve({ address: WALLET, rawResponse: {}, status: 'filled', filledSize, avgPrice: markPx });
  });
  const result = await perpsExecuteReviewedOrder(account, 'token', quote.id, `repriced-fill-${++serial}`);
  expect(result).toMatchObject({ state: 'completed', filledSize,
    positionSize: Big(position.szi).minus(filledSize).toFixed() });
  expect(result.error).toBe(error);
  expect(quote.orderSize).toBe('0.005');
  expect(quote.collateral).toBe('50');
});

test('a gateway timeout leaves the order unconfirmed without reading activity or locking the next one', async () => {
  const quote = await perpsPrepareOrder(account, draft);
  jest.mocked(executePerpsOpenPosition).mockImplementationOnce((_a, _t, _r, hooks) => {
    hooks?.onSubmitting?.();
    hooks?.onDeposit?.('0xdeposit');
    return Promise.reject(new ApiServerError('HTTP Error 504', 504));
  });
  const failed = await perpsExecuteReviewedOrder(account, 'token', quote.id, `proxied-${++serial}`);
  expect(failed).toMatchObject({
    state: 'unknown', stage: 'trade', error: 'HTTP Error 504', depositTxHash: '0xdeposit',
  });
  expect(perpsGetActivities).not.toHaveBeenCalled();
  expect(executePerpsOpenPosition).toHaveBeenCalledTimes(1);
  const next = await perpsPrepareOrder(account, draft);
  jest.mocked(executePerpsOpenPosition).mockResolvedValueOnce({
    address: WALLET, rawResponse: {}, status: 'filled', depositTxHash: '0xnext',
  });
  expect(await perpsExecuteReviewedOrder(account, 'token', next.id, `retry-${++serial}`))
    .toMatchObject({ state: 'completed' });
});

test.each([
  ['reduce', undefined], ['close', undefined], ['close', false],
] as const)('a rejected %s permits a fresh review (withdrawToWallet %s)', async (kind, withdrawToWallet) => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, {
    ...draft, editing: true, close: kind === 'close', withdrawToWallet,
  });
  const status = 'error: Order must have minimum value of $10. asset=0';
  const reject = (_a: unknown, _t: unknown, _r: unknown, hooks: any) => {
    hooks.onSubmitting();
    hooks.onTrade({ status });
    return Promise.resolve({ error: status });
  };
  if (kind === 'reduce') jest.mocked(executePerpsModifyPosition).mockImplementationOnce(reject);
  else jest.mocked(executePerpsClosePosition).mockImplementationOnce(reject);
  const result = await perpsExecuteReviewedOrder(account, 'token', quote.id, `rejected-${++serial}`);
  expect(result).toMatchObject({
    state: 'failed', stage: 'finished', orderStatus: status, error: 'PerpsOrderTooSmall',
  });
  const next = await perpsPrepareOrder(account, { ...draft, editing: true, close: kind === 'close' });
  if (kind === 'reduce') {
    jest.mocked(executePerpsModifyPosition).mockResolvedValueOnce({
      address: WALLET, rawResponse: {}, status: 'filled',
    });
  } else {
    jest.mocked(executePerpsClosePosition).mockResolvedValueOnce(undefined);
  }
  expect(await perpsExecuteReviewedOrder(account, 'token', next.id, `fresh-${++serial}`))
    .toMatchObject({ state: 'completed' });
});

test.each(['reduce', 'close'] as const)('a definite %s signature rejection finishes as failed', async (kind) => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, editing: true, close: kind === 'close' });
  if (kind === 'reduce') {
    jest.mocked(executePerpsModifyPosition).mockImplementationOnce((_a, _t, _r, hooks) => {
      hooks?.onSubmitting?.();
      return Promise.reject(new Error(signatureRejection));
    });
  } else {
    jest.mocked(executePerpsClosePosition).mockImplementationOnce((_a, _t, _r, hooks) => {
      hooks?.onSubmitting?.();
      return Promise.reject(new Error(signatureRejection));
    });
  }
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `signature-rejected-${++serial}`))
    .toMatchObject({ state: 'failed', stage: 'finished', error: `PerpsOrderRejected: ${signatureRejection}` });
});

test.each([
  ['close', 'HTTP Error 403', 403], ['close', 'PerpsReviewChanged', 400], ['reduce', 'PerpsReviewChanged', 400],
] as const)('a %s refused with %s stays unconfirmed', async (kind, message, status) => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, editing: true, close: kind === 'close' });
  const refuse = (_a: unknown, _t: unknown, _r: unknown, hooks: any) => {
    hooks.onSubmitting();
    return Promise.reject(new ApiServerError(message, status));
  };
  if (kind === 'reduce') jest.mocked(executePerpsModifyPosition).mockImplementationOnce(refuse);
  else jest.mocked(executePerpsClosePosition).mockImplementationOnce(refuse);
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `unconfirmed-${++serial}`))
    .toMatchObject({ state: 'unknown', stage: 'trade', error: message });
});

test.each(['open', 'leverage'] as const)(
  '%s rejected after a deposit keeps recovery available for the funds',
  async (kind) => {
    let execute: typeof executePerpsOpenPosition | typeof executePerpsModifyPosition = executePerpsOpenPosition;
    let quote = await perpsPrepareOrder(account, draft);
    if (kind === 'leverage') {
      jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
      jest.mocked(perpsEstimateModifyPosition).mockResolvedValue({ depositAmount: '50.2' });
      quote = await perpsPrepareOrder(account, { ...draft, amount: '100', leverage: 5, editing: true });
      execute = executePerpsModifyPosition;
    }
    expect(quote.kind).toBe(kind);
    expect(Number(quote.paymentAmount)).toBeGreaterThan(0);
    jest.mocked(execute).mockImplementationOnce((_a, _t, _r, hooks) => {
      hooks?.onSubmitting?.();
      hooks?.onDeposit?.('0xdeposit');
      return Promise.resolve({ address: WALLET, depositTxHash: '0xdeposit', rawResponse: {},
        status: 'error: Insufficient margin to place order. asset=0' });
    });
    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `deposit-rejected-${++serial}`))
      .toMatchObject({ state: 'failed', error: 'PerpsInsufficientMargin', depositTxHash: '0xdeposit' });
  },
);

test.each(['reduce', 'close', 'open'] as const)(
  'reconciliation keeps a restored %s unconfirmed without reading activity or sending another order',
  async (kind) => {
    const saved = { ...savedOperation('unknown'), kind, orderId: 587150124719, stage: 'trade' as const };
    expect(await perpsReconcileOperation(account, saved)).toMatchObject({
      id: saved.id, state: 'unknown', stage: 'trade', orderId: saved.orderId,
    });
    expect(perpsGetActivities).not.toHaveBeenCalled();
    expect(executePerpsOpenPosition).not.toHaveBeenCalled();
    expect(executePerpsModifyPosition).not.toHaveBeenCalled();
    expect(executePerpsClosePosition).not.toHaveBeenCalled();
  },
);

test('a filled close whose withdrawal was refused waits for authorization without locking the next order', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, amount: '0', editing: true, close: true });
  const id = `close-${++serial}`;
  let inFlight: ApiPerpsOperation | undefined;
  jest.mocked(executePerpsClosePosition).mockImplementation(async (_a, _t, _r, hooks) => {
    hooks?.onSubmitting?.();
    hooks?.onTrade?.({ address: WALLET, rawResponse: {}, status: 'filled', oid: 77 });
    hooks?.onWithdrawal?.('99.97');
    inFlight = await perpsReconcileOperation(account, savedOperation('completed', id));
    hooks?.onWithdrawalResult?.({ isSubmitted: true, isRejected: true, error: 'error: rejected' });
    return Promise.resolve(undefined);
  });
  const closed = await perpsExecuteReviewedOrder(account, 'token', quote.id, id);
  expect(inFlight).toMatchObject({ state: 'completed', stage: 'withdrawal', orderId: 77 });
  expect(closed).toMatchObject({ state: 'partial', stage: 'withdrawal', orderId: 77 });
  expect(closed.error).toBeUndefined();
  expect(onUpdate.mock.calls.map(([update]) => update.operation).filter(Boolean)).toEqual(
    expect.arrayContaining([expect.objectContaining({ state: 'completed', orderId: 77 })]),
  );
  expect(onUpdate.mock.calls.map(([update]) => update.operation?.state)).not.toContain('unknown');
  expect(await perpsReconcileOperation(account, closed)).toMatchObject({ state: 'partial', orderId: 77 });
  await perpsPrepareWithdrawal(account, closed.id);
  jest.mocked(perpsWithdrawReleasedMargin).mockResolvedValueOnce({
    phase: 'completed', withdrawResult: { status: 'ok' },
  } as any);
  const completed = await perpsRetryWithdrawal(account, 'token', closed.id);
  expect(completed.state).toBe('completed');
  expect((await perpsReconcileOperation(account, closed)).state).toBe('completed');
  jest.mocked(perpsGetPositions).mockResolvedValue(state() as any);
  await expect(perpsPrepareOrder(account, draft)).resolves.toBeDefined();
});

test.each([undefined, false])('a filled close with no withdrawal completes (withdrawToWallet=%s)', async (choice) => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, {
    ...draft, amount: '0', editing: true, close: true, withdrawToWallet: choice,
  });
  expect(quote.bridgeFee).toBe(choice === false ? '0' : '0.2');
  expect(perpsEstimatePosition).toHaveBeenCalledWith(expect.objectContaining({
    close: true, withdrawToWallet: choice, firstTransferFeeUsdc: choice === false ? undefined : '0',
  }));
  jest.mocked(executePerpsClosePosition).mockImplementation((_a, _t, _r, hooks) => {
    hooks?.onSubmitting?.();
    hooks?.onTrade?.({ address: WALLET, rawResponse: {}, status: 'filled', oid: 77 });
    return Promise.resolve(undefined);
  });
  const closed = await perpsExecuteReviewedOrder(account, 'token', quote.id, `close-${++serial}`);
  expect(closed).toMatchObject({ state: 'completed', stage: 'finished', orderId: 77 });
  expect(executePerpsClosePosition).toHaveBeenCalledWith(
    account, 'token', expect.objectContaining({ withdrawToWallet: choice }), expect.any(Object),
  );
  expect(closed.withdrawalAmount).toBeUndefined();
  await expect(perpsPrepareWithdrawal(account, closed.id)).rejects.toThrow('PerpsInvalidOperation');
  expect(perpsBuildWithdrawal).not.toHaveBeenCalled();
  jest.mocked(perpsGetPositions).mockResolvedValue(state() as any);
  const next = await perpsPrepareOrder(account, draft);
  jest.mocked(executePerpsOpenPosition).mockResolvedValueOnce({
    address: WALLET, rawResponse: {}, status: 'filled', depositTxHash: '0xdeposit',
  });
  expect(await perpsExecuteReviewedOrder(account, 'token', next.id, `after-close-${++serial}`))
    .toMatchObject({ state: 'completed' });
});

test('a partial fill without book depth keeps the reviewed close limit and never publishes a full close', async () => {
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([{ ...asset, context: { markPx: '' } }]) as any);
  jest.mocked(postHyperliquidInfo).mockResolvedValueOnce([{ universe: [{ name: 'BTC' }] }, [{ markPx: '100000' }]]);
  jest.mocked(readHyperliquidBookPrice).mockReturnValue(undefined);
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, editing: true, close: true, withdrawToWallet: false });
  expect(quote).toMatchObject({ referencePrice: '100000', worstPrice: '95000' });
  jest.mocked(executePerpsClosePosition).mockImplementationOnce((_account, _token, _request, hooks) => {
    hooks.validateBuild?.({
      marketReferencePrice: asset.context.markPx,
      action: { orders: [
        { a: 0, b: false, r: true, s: position.szi, p: quote.worstPrice, t: { limit: { tif: 'Ioc' } } },
      ] },
    });
    hooks.onSubmitting?.();
    hooks.onTrade?.({ address: WALLET, rawResponse: {}, status: 'filled', filledSize: '0.005' });
    return Promise.resolve(undefined);
  });
  const result = await perpsExecuteReviewedOrder(account, 'token', quote.id, `partial-close-${++serial}`);
  expect(result).toMatchObject({ state: 'completed', error: 'PerpsPartialFill' });
  const completed = onUpdate.mock.calls.map(([update]) => update.operation).filter((op) => op?.state === 'completed');
  expect(completed).toEqual([result]);
  destroyPerpsTrading();
});

test('a close kept on Futures preserves an unconfirmed submission across reconciliation', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, editing: true, close: true, withdrawToWallet: false });
  jest.mocked(executePerpsClosePosition).mockImplementationOnce((_account, _token, _request, hooks) => {
    hooks.onSubmitting?.();
    return Promise.reject(new Error('Connection lost'));
  });

  const id = `uncertain-close-${++serial}`;
  const result = await perpsExecuteReviewedOrder(account, 'token', quote.id, id);
  expect(result).toMatchObject({ state: 'unknown', stage: 'trade' });
  const restored = await perpsReconcileOperation(account, {
    ...result, id: `interrupted-close-${++serial}`, state: 'running', error: undefined,
  });
  expect(restored).toMatchObject({ state: 'unknown', stage: 'trade' });
  expect(await perpsReconcileOperation(account, restored)).toEqual(restored);
  await expect(perpsPrepareWithdrawal(account, restored.id)).rejects.toThrow('PerpsInvalidOperation');
  expect(perpsBuildWithdrawal).not.toHaveBeenCalled();
  expect(executePerpsClosePosition).toHaveBeenCalledTimes(1);
});

test('a filled reduction that withdraws nothing is complete and locks nothing', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { kind: 'reduce', assetId: asset.id, amount: '20' });
  jest.mocked(executePerpsModifyPosition).mockImplementation((_a, _t, _r, hooks) => {
    hooks?.onSubmitting?.();
    return Promise.resolve({ address: WALLET, rawResponse: {}, status: 'filled', oid: 78 });
  });
  const completed = await perpsExecuteReviewedOrder(account, 'token', quote.id, `reduce-${++serial}`);
  expect(completed).toMatchObject({ state: 'completed', stage: 'finished', orderId: 78 });
  const increase = await perpsPrepareOrder(account, { kind: 'increase', assetId: asset.id, amount: '20.2' });
  await expect(perpsExecuteReviewedOrder(account, 'token', increase.id, `increase-${++serial}`))
    .resolves.toMatchObject({ state: 'completed' });
});

test('a saved partial reduction withdraws what is free, up to its released margin', async () => {
  const partial = await perpsReconcileOperation(account, {
    ...savedOperation('partial'), kind: 'reduce', withdrawalRequestedAmount: '20',
  });
  jest.mocked(perpsBuildWithdrawal)
    .mockResolvedValueOnce({ address: WALLET, withdraw: perpsWithdrawalFixture(WALLET, '12.5') });
  expect(await perpsPrepareWithdrawal(account, partial.id)).toBe('12.5');
  expect(perpsBuildWithdrawal).toHaveBeenCalledWith(expect.objectContaining({ amountUsdc: '20' }));
});

test('a saved partial reduction with nothing to withdraw completes instead of staying locked', async () => {
  const partial = await perpsReconcileOperation(account, {
    ...savedOperation('partial'), kind: 'reduce', withdrawalRequestedAmount: '20',
  });
  jest.mocked(perpsBuildWithdrawal).mockResolvedValueOnce({ address: WALLET });
  await expect(perpsPrepareWithdrawal(account, partial.id)).rejects.toThrow('PerpsWithdrawalPending');
  expect((await perpsReconcileOperation(account, partial)).state).toBe('completed');
});

test('close recovery never sweeps more than the withdrawal the close prepared', async () => {
  const prepared = await perpsReconcileOperation(account, { ...savedOperation('partial'), withdrawalAmount: '42.5' });
  jest.mocked(perpsBuildWithdrawal)
    .mockResolvedValue({ address: WALLET, withdraw: perpsWithdrawalFixture(WALLET, '42.5') });
  expect(await perpsPrepareWithdrawal(account, prepared.id)).toBe('42.5');
  expect(perpsBuildWithdrawal).toHaveBeenLastCalledWith({
    chain: 'hyperliquid', address: WALLET, asset: asset.id, amountUsdc: '42.5',
  });
  jest.mocked(perpsBuildWithdrawal).mockResolvedValue({ address: WALLET, withdraw: perpsWithdrawalFixture(WALLET) });
  await expect(perpsPrepareWithdrawal(account, prepared.id)).rejects.toThrow('PerpsReviewChanged');

  const unprepared = await perpsReconcileOperation(account, savedOperation('partial'));
  expect(await perpsPrepareWithdrawal(account, unprepared.id)).toBe('99.97');
  expect(perpsBuildWithdrawal).toHaveBeenLastCalledWith({
    chain: 'hyperliquid', address: WALLET, asset: asset.id, amountUsdc: undefined,
  });
  jest.mocked(perpsWithdrawReleasedMargin).mockRejectedValueOnce(new Error(ApiCommonError.InvalidPassword));
  expect(await perpsRetryWithdrawal(account, 'expired-token', unprepared.id))
    .toMatchObject({ state: 'partial', withdrawalAmount: '99.97' });
  await perpsPrepareWithdrawal(account, unprepared.id);
  expect(perpsBuildWithdrawal).toHaveBeenLastCalledWith(expect.objectContaining({ amountUsdc: '99.97' }));
});

test('one aggregate positions call includes every book without duplicate account reads', async () => {
  const custom = { ...asset, id: 'hyperliquid:xyz:BTC', name: 'xyz:BTC', dex: 'xyz' };
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset, custom]) as any);
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position, { ...position, coin: 'xyz:BTC' }]) as any);
  const snapshot = await perpsGetSnapshot(account);
  expect(snapshot).toMatchObject({ totalEquity: '220', totalPnl: '20', unavailableDexs: [] });
  expect(snapshot.positions).toHaveLength(2);
  expect(perpsGetPositions).toHaveBeenCalledTimes(1);
  expect(perpsGetPositions).toHaveBeenCalledWith(
    { addressByChain: { hyperliquid: WALLET } }, { caller: 'perpsGetSnapshot' },
  );
});

test('a failed aggregate positions request cannot produce an empty portfolio', async () => {
  jest.mocked(perpsGetPositions).mockRejectedValueOnce(new Error('offline'));
  await expect(perpsGetSnapshot(account)).rejects.toThrow('offline');
});

test('charts share a public candle read and preserve the book prefix and intraday closes', async () => {
  const market = { ...asset, id: 'hyperliquid:xyz:INTC', name: 'xyz:INTC', symbol: 'INTC', dex: 'xyz' };
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([market]) as any);
  jest.mocked(postHyperliquidInfo).mockResolvedValueOnce([
    { t: 1700000300000, c: '105.75' }, { t: 1700000000000, c: '100' }, { t: 1700000600000, c: '0' },
  ]);
  const [first, second] = await Promise.all([perpsGetCandles(market.id, '1D'), perpsGetCandles(market.id, '1D')]);
  expect(first).toEqual([[1700000000, 100], [1700000300, 105.75]]);
  expect(second).toEqual(first);
  expect(postHyperliquidInfo).toHaveBeenCalledTimes(1);
  expect(postHyperliquidInfo).toHaveBeenCalledWith({
    type: 'candleSnapshot', req: expect.objectContaining({ coin: 'xyz:INTC', interval: '5m' }),
  }, { source: 'public', caller: 'readCandles', isStreamFallback: true });
  expect(fetchStoredChainAccount).not.toHaveBeenCalled();
});

test('a leverage change quotes the modify estimate deposit', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  jest.mocked(perpsEstimateModifyPosition).mockResolvedValueOnce({ depositAmount: '50.2' });
  const decrease = await perpsPrepareOrder(account, { ...draft, amount: '100', leverage: 5, editing: true });
  expect(decrease).toMatchObject({
    kind: 'leverage', paymentAmount: '55.2', modify: { leverage: 5, depositAmount: '55.2' },
  });
  expect(perpsEstimateModifyPosition).toHaveBeenCalledWith({
    chain: 'hyperliquid', address: WALLET, asset: asset.id, leverage: 5,
    buildState: { abstractionMode: 'unifiedAccount', position: buildPosition },
  });

  jest.mocked(perpsEstimateModifyPosition).mockResolvedValueOnce({ depositAmount: '0' });
  const increase = await perpsPrepareOrder(account, { ...draft, amount: '100', leverage: 20, editing: true });
  expect(increase.paymentAmount).toBe('0');
  expect(increase.modify?.depositAmount).toBe('0');

  jest.mocked(perpsEstimateModifyPosition).mockResolvedValueOnce({ error: 'No open position for asset' });
  await expect(perpsPrepareOrder(account, { ...draft, amount: '100', leverage: 4, editing: true }))
    .rejects.toThrow('No open position for asset');
});

test('loads grouped trades through backend activities for the selected wallet', async () => {
  jest.mocked(perpsGetActivities).mockResolvedValueOnce({ activitiesByChain: { hyperliquid: {
    address: WALLET.toUpperCase(), activities: [{ id: 'BTC/42/open', orderId: 42, fillIds: [1], assetId: asset.id,
      coin: asset.name, dex: '', kind: 'open', side: 'long',
      timestamp: 1000, size: '2', entryPrice: '100', notional: '200',
      fees: { trading: '0.3', builder: '0.2' }, positionOpenedAt: 1000 }],
  } } });
  expect(await perpsGetActivityHistory(account)).toMatchObject({ hasActivity: true, fills: [{
    activityId: 'BTC/42/open', coin: asset.name, eventKind: 'opened', positionSide: 'long', oid: 42, notional: '200',
    fee: '0.3', positionOpenedAt: 1000,
  }] });
  expect(perpsGetActivities).toHaveBeenCalledTimes(1);
  expect(perpsGetActivities).toHaveBeenCalledWith({
    addressByChain: { hyperliquid: WALLET },
  }, undefined);
  expect(perpsGetAssets).not.toHaveBeenCalled();
});

test('asks the backend for an asset detail in the given language and from the given page', async () => {
  const detail = { asset, address: WALLET, activities: [] };
  jest.mocked(perpsGetAsset).mockImplementation(jest.requireActual('./perps').perpsGetAsset);
  const post = jest.spyOn(backend, 'callBackendPost').mockResolvedValue(detail);
  mockGetPerpsAsset.mockResolvedValue(detail);
  try {
    await perpsGetAssetDetail(account, asset.id, { cursor: 'next' }, 'ru');
    expect(post).toHaveBeenCalledWith('/perps/asset', {
      chain: 'hyperliquid', address: WALLET, asset: asset.id, cursor: 'next', langCode: 'ru', includePosition: false,
    });

    setIsBackendTransportEnabled(true);
    await perpsGetAssetDetail(account, asset.id);
    expect(mockGetPerpsAsset).toHaveBeenCalledWith({
      accountId: account, asset: asset.id, page: {}, includePosition: false,
    });
  } finally {
    setIsBackendTransportEnabled(false);
    post.mockRestore();
  }
});

test('gives a translated description with its English original on Air, or alone when the original fails', async () => {
  const readDetail = (langCode: 'ru' | 'en') => perpsGetAssetDetail(account, asset.id, undefined, langCode);
  const makeDetail = (description: string) => ({ asset: { ...asset, description }, address: WALLET, activities: [] });
  let english: () => Promise<unknown> = () => Promise.reject(new Error('Unavailable'));
  jest.mocked(perpsGetAsset).mockImplementation((({ langCode }: { langCode?: string }) => (
    langCode ? Promise.resolve(makeDetail('Translation')) : english()
  )) as never);

  await readDetail('ru');
  expect(perpsGetAsset).toHaveBeenCalledTimes(1);

  const airApp = jest.replaceProperty(jest.requireMock('../../config'), 'IS_AIR_APP', true);
  const failed = await readDetail('ru');
  expect(failed.asset.description).toBe('Translation');
  expect(failed.asset.originalDescription).toBeUndefined();

  english = () => Promise.resolve(makeDetail('Original'));
  expect((await readDetail('ru')).asset).toMatchObject({
    description: 'Translation', originalDescription: 'Original',
  });
  expect((await readDetail('en')).asset.originalDescription).toBeUndefined();
  airApp.restore();
});

test('a journal-only page counts as history and never creates a fill or leaks into another market', async () => {
  const topUp = {
    kind: 'marginTopUp', activityId: 'margin-1', positionId: 'position-1', assetId: asset.id,
    marginAmount: '0.000001', leverage: 3, side: 'short', timestamp: 1000, status: 'completed',
  } as const;
  const removal = { ...topUp, kind: 'marginRemoval', activityId: 'margin-2' } as const;
  const snapshot = { address: WALLET, activities: [], marginTopUps: [removal, topUp] };
  jest.mocked(perpsGetActivities).mockResolvedValueOnce({ activitiesByChain: { hyperliquid: snapshot } });
  expect(await perpsGetActivityHistory(account, { marginTopUpLimit: 20 })).toMatchObject({
    fills: [], hasActivity: true, marginTopUps: [removal, topUp],
  });
  jest.mocked(perpsGetAsset).mockResolvedValueOnce({
    ...snapshot, asset, marginTopUps: [{ ...topUp, assetId: 'another-market' }],
  } as any);
  await expect(perpsGetAssetDetail(account, asset.id, { marginTopUpLimit: 20 })).rejects.toThrow('PerpsIncompleteData');
});

test('distinguishes an empty history from a missing, wrong-wallet or failed backend response', async () => {
  jest.mocked(perpsGetActivities).mockResolvedValueOnce({ activitiesByChain: { hyperliquid: {
    address: WALLET, activities: [],
  } } });
  expect(await perpsGetActivityHistory(account)).toMatchObject({ fills: [], hasActivity: false });
  jest.mocked(perpsGetActivities).mockResolvedValueOnce({ activitiesByChain: {} });
  await expect(perpsGetActivityHistory(account)).rejects.toThrow('PerpsIncompleteData');
  jest.mocked(perpsGetActivities).mockResolvedValueOnce({ activitiesByChain: { hyperliquid: {
    address: 'another-wallet', activities: [],
  } } });
  await expect(perpsGetActivityHistory(account)).rejects.toThrow('PerpsIncompleteData');
  jest.mocked(perpsGetActivities).mockRejectedValueOnce(new Error('Backend unavailable'));
  await expect(perpsGetActivityHistory(account)).rejects.toThrow('Backend unavailable');
});

test('HIP-3 reviews require the canonical index and validate builds against it', async () => {
  const custom = { ...asset, id: 'hyperliquid:xyz:BTC', name: 'xyz:BTC', dex: 'xyz', wireAssetIndex: undefined };
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([custom]) as any);
  await expect(perpsPrepareOrder(account, { ...draft, assetId: custom.id })).rejects.toThrow('PerpsTradingUnavailable');
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([{ ...custom, wireAssetIndex: 110005 }]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, assetId: custom.id });
  expect(quote).toMatchObject({ kind: 'open', assetId: custom.id, wireAssetIndex: 110005 });
  jest.mocked(executePerpsOpenPosition).mockImplementationOnce((_a, _t, request, hooks) => {
    expect(request.asset).toBe(custom.id);
    hooks?.validateBuild?.({
      marketReferencePrice: '100010',
      action: { orders: [{ a: 110005, b: true, r: false, s: '0.005', p: '102000',
        t: { limit: { tif: 'Ioc' } } }] },
      updateLeverage: { action: { asset: 110005, leverage: 10, isCross: false }, hash: '0xbuild', nonce: 1,
        typedData: { domain: {}, types: {}, primaryType: 'Agent', message: {} } },
      deposit: { ...depositFixture, requiresPermitSignature: true as const },
    });
    hooks?.onSubmitting?.();
    return Promise.resolve({ address: WALLET, rawResponse: {}, status: 'filled',
      depositTxHash: '0xdeposit', filledSize: '0.005', avgPrice: '100010' });
  });
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `hip3-${++serial}`))
    .toMatchObject({ state: 'completed', assetId: custom.id, filledSize: '0.005' });
});

test('a catalogue book change requires a new review', async () => {
  const quote = await perpsPrepareOrder(account, draft);
  jest.mocked(perpsGetAssets).mockResolvedValue(
    assetsResult([{ ...asset, dex: 'xyz', wireAssetIndex: 110000 }]) as any,
  );
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, 'changed-book'))
    .toMatchObject({ state: 'failed', error: 'PerpsReviewChanged' });
  expect(executePerpsOpenPosition).not.toHaveBeenCalled();
});

test('execution rejects a canonical index changed since review before asking for a build', async () => {
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([{ ...asset, wireAssetIndex: 7 }]) as any);
  const quote = await perpsPrepareOrder(account, draft);
  expect(quote.wireAssetIndex).toBe(7);
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([{ ...asset, wireAssetIndex: 8 }]) as any);
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `changed-index-${++serial}`))
    .toMatchObject({ state: 'failed', error: 'PerpsReviewChanged', stage: 'preparing' });
  expect(executePerpsOpenPosition).not.toHaveBeenCalled();
});

test('a delisted market cannot execute an earlier review', async () => {
  const quote = await perpsPrepareOrder(account, draft);
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([{ ...asset, isDelisted: true }]) as any);
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `delisted-${++serial}`))
    .toMatchObject({ state: 'failed', error: 'PerpsTradingUnavailable', stage: 'preparing' });
  expect(executePerpsOpenPosition).not.toHaveBeenCalled();
  expect(executePerpsModifyPosition).not.toHaveBeenCalled();
  expect(executePerpsClosePosition).not.toHaveBeenCalled();
});

test.each([{ wireAssetIndex: -1 }, { isDelisted: true }])('unavailable market %j cannot preview', async (fields) => {
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([{ ...asset, ...fields }]) as any);
  await expect(perpsGetLeverageEstimate(account, draft)).rejects.toThrow('PerpsTradingUnavailable');
  await expect(perpsGetFundingRequirements(account, draft)).rejects.toThrow('PerpsTradingUnavailable');
  await expect(perpsPreviewOrder(account, draft)).rejects.toThrow('PerpsTradingUnavailable');
  await expect(perpsPrepareOrder(account, draft)).rejects.toThrow('PerpsTradingUnavailable');
  expect(perpsEstimatePosition).not.toHaveBeenCalled();
});

afterEach(() => {
  for (const [url, init] of jest.mocked(fetchWithTimeout).mock.calls) {
    expect(url).toBe(`${BRILLIANT_API_BASE_URL}/perps/operations/report`);
    expect(init?.method).toBe('POST');
  }
});

test.each<{ intent: ApiPerpsTradeIntent; target: Partial<ApiPerpsDraftRequest> }>([
  { intent: { kind: 'open', assetId: asset.id, side: 'long', depositAmount: '50.2', leverage: 10 }, target: {} },
  { intent: { kind: 'increase', assetId: asset.id, amount: '20.2' }, target: { editing: true, amount: '120' } },
  { intent: { kind: 'reduce', assetId: asset.id, amount: '20' }, target: { editing: true, amount: '80' } },
  { intent: { kind: 'leverage', assetId: asset.id, leverage: 20 },
    target: { editing: true, amount: '100', leverage: 20, leverageOnly: true } },
  { intent: { kind: 'close', assetId: asset.id }, target: { editing: true, close: true } },
])('deposit/release and target-collateral inputs share the same $intent.kind review', async ({ intent, target }) => {
  if (intent.kind !== 'open') jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  jest.mocked(perpsEstimateModifyPosition).mockResolvedValue({ depositAmount: '0' });
  const quote = await perpsPrepareOrder(account, intent);
  expect(perpsGetPositions).toHaveBeenCalledTimes(1);
  expect(perpsEstimatePosition).toHaveBeenCalledTimes(1);
  const targetQuote = await perpsPrepareOrder(account, { ...draft, ...target });
  expect(quote).toEqual({ ...targetQuote, id: quote.id, createdAt: quote.createdAt, expiresAt: quote.expiresAt });
  expect(executePerpsOpenPosition).not.toHaveBeenCalled();
  expect(executePerpsModifyPosition).not.toHaveBeenCalled();
  expect(executePerpsClosePosition).not.toHaveBeenCalled();
});

test('a reduction of a profitable position keeps its explicit intent and never turns into a close', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([{ ...position,
    marginUsed: '150', unrealizedPnl: '50', szi: '0.015',
  }]) as any);
  const quote = await perpsPrepareOrder(account, { kind: 'reduce', assetId: asset.id, amount: '50' });
  const expected = { size: '0.0075', depositAmount: '75', reduceOnly: true };
  expect(quote).toMatchObject({ kind: 'reduce', size: '0.0075', modify: expected });
  expect(quote.close).toBeUndefined();
  expect(perpsEstimatePosition).toHaveBeenCalledWith(expect.objectContaining(expected));
  for (const amount of ['100', '105']) {
    await expect(perpsPrepareOrder(account, { kind: 'reduce', assetId: asset.id, amount }))
      .rejects.toThrow('PerpsAmountTooSmall');
  }
});

describe('a reduction of a Short that doubled its margin', () => {
  const market = { ...asset, context: { ...asset.context, markPx: '60000' } };
  const short = {
    ...position, leverage: { type: 'isolated', value: 2 }, szi: '-0.002', entryPx: '100000', positionValue: '120',
    marginUsed: '180', unrealizedPnl: '80', liquidationPx: '145000',
  };
  const target = { ...draft, side: 'short' as const, leverage: 2, editing: true, amount: '75' };
  const buildOf = (s: string) => ({
    marketReferencePrice: '60000',
    action: { orders: [{ a: 0, b: true, r: true, s, p: '62700', t: { limit: { tif: 'Ioc' as const } } }] },
  });

  beforeEach(() => {
    jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([market]) as any);
    jest.mocked(perpsGetPositions).mockResolvedValue(state([short]) as any);
    jest.mocked(readHyperliquidBookPrice).mockReturnValue('60000');
    jest.mocked(perpsEstimatePosition).mockImplementation((request) => Promise.resolve({
      size: request.size!, orderValue: '30', marginRequired: '0', liquidationPrice: '145000',
      estimatedFees: { trading: '0.03', bridge: '0.2', total: '0.23' },
    }));
  });

  test('reviews, sends and withdraws the same quarter, also after an interrupted withdrawal', async () => {
    const quote = await perpsPrepareOrder(account, target);
    // A quarter of the $180 of margin is $45
    expect(quote).toMatchObject({
      orderSize: '0.0005', size: '0.0015', previousCollateral: '100', estimatedCollateral: '75', notional: '90',
      estimatedReceiveAmount: '44.77',
    });
    expect(perpsEstimatePosition).toHaveBeenCalledWith(expect.objectContaining({
      size: '0.0005', depositAmount: '45', reduceOnly: true,
    }));

    jest.mocked(executePerpsModifyPosition).mockImplementationOnce((_a, _t, _r, hooks) => {
      hooks.validateBuild?.(buildOf('0.0005'));
      hooks.onSubmitting?.();
      hooks.onTrade?.({ address: WALLET, rawResponse: {}, status: 'filled', oid: 77, filledSize: '0.0005' });
      hooks.onWithdrawalResult?.({ isSubmitted: false, isRejected: false, error: 'interrupted' });
      return Promise.resolve({ address: WALLET, rawResponse: {}, status: 'filled', oid: 77, filledSize: '0.0005' });
    });
    const id = `quarter-${++serial}`;
    const reduced = await perpsExecuteReviewedOrder(account, 'token', quote.id, id);
    expect(executePerpsModifyPosition).toHaveBeenCalledWith(account, 'token', expect.objectContaining({
      size: '0.0005', depositAmount: '45', reduceOnly: true, price: '60000',
      buildState: { abstractionMode: 'unifiedAccount', position: {
        coin: 'BTC', szi: '-0.002', leverage: { type: 'isolated', value: 2 }, marginUsed: '180', positionValue: '120',
        entryPx: '100000', unrealizedPnl: '80',
      } },
    }), expect.any(Object), undefined);
    // The backend refuses a size sent with a leverage
    expect(jest.mocked(executePerpsModifyPosition).mock.calls[0][2]).not.toHaveProperty('leverage');
    expect(reduced).toMatchObject({ state: 'partial', positionSize: '0.0015', withdrawalRequestedAmount: '45' });
    expect(stored.operations?.[id]).toMatchObject({
      order: { amount: '44.77', withdrawalRequestedAmount: '45', reducedCollateral: '25', submittedSize: '0.0005' },
    });

    jest.mocked(perpsBuildWithdrawal).mockResolvedValue({
      address: WALLET, withdraw: perpsWithdrawalFixture(WALLET, '44.97'),
    });
    expect(await perpsPrepareWithdrawal(account, id)).toBe('44.97');
    expect(perpsBuildWithdrawal).toHaveBeenCalledWith(expect.objectContaining({ amountUsdc: '45' }));
  });

  test.each([true, false])('an order that sold less withdraws what it freed, with a record: %s', async (hasRecord) => {
    const quote = await perpsPrepareOrder(account, target);
    jest.mocked(executePerpsModifyPosition).mockImplementationOnce((_a, _t, _r, hooks) => {
      const result = { address: WALLET, rawResponse: {}, status: 'filled', oid: 77, filledSize: '0.0003' };
      hooks.validateBuild?.(buildOf('0.0005'));
      hooks.onSubmitting?.();
      hooks.onTrade?.(result);
      hooks.onWithdrawalResult?.({ isSubmitted: false, isRejected: false, error: 'interrupted' });
      return Promise.resolve(result);
    });
    const id = `sold-less-${++serial}`;
    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, id)).toMatchObject({ state: 'partial' });
    if (!hasRecord) stored.operations = {};
    // Futures holds more than the order freed
    jest.mocked(perpsBuildWithdrawal).mockImplementation(({ amountUsdc }) => Promise.resolve({
      address: WALLET, withdraw: perpsWithdrawalFixture(WALLET, String(amountUsdc)),
    }));
    // 0.0003 of the 0.0005 frees 27 of the 45 USDC
    expect(await perpsPrepareWithdrawal(account, id)).toBe('27');
  });

  test.each([
    ['20 USDC of added margin stops the order', { marginUsed: '200' }, false],
    ['5 USDC of removed margin stops the order', { marginUsed: '175' }, false],
    ['3 USDC of paid funding lets the order go', { marginUsed: '177', cumFunding: { sinceOpen: '3' } }, true],
    ['a move of the price lets the order go', { marginUsed: '176', unrealizedPnl: '76' }, true],
  ])('after Review, %s', async (_, change, isSent) => {
    jest.mocked(perpsGetPositions).mockResolvedValue(state([{ ...short, cumFunding: { sinceOpen: '0' } }]) as any);
    const quote = await perpsPrepareOrder(account, target);
    jest.mocked(perpsGetPositions).mockResolvedValue(
      state([{ ...short, cumFunding: { sinceOpen: '0' }, ...change }]) as any,
    );
    jest.mocked(executePerpsModifyPosition).mockResolvedValueOnce({
      address: WALLET, rawResponse: {}, status: 'filled', oid: 77, filledSize: '0.0005',
    });
    const result = await perpsExecuteReviewedOrder(account, 'token', quote.id, `moved-${++serial}`);
    expect(executePerpsModifyPosition).toHaveBeenCalledTimes(isSent ? 1 : 0);
    if (!isSent) expect(result).toMatchObject({ state: 'failed', error: 'PerpsQuoteExpired' });
  });

  // An older backend drops the size and sizes $45 at 2x and $60,000
  test.each(['0.0015', '0.00049', '0.00051'])('sends nothing when the build sells %s', async (size) => {
    const quote = await perpsPrepareOrder(account, target);
    const onSigned = jest.fn();
    jest.mocked(executePerpsModifyPosition).mockImplementationOnce((_a, _t, _r, hooks) => {
      hooks.validateBuild?.(buildOf(size));
      onSigned();
      return Promise.resolve({ address: WALLET, rawResponse: {}, status: 'filled' });
    });
    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `resized-${++serial}`))
      .toMatchObject({ state: 'failed', error: 'PerpsReviewChanged' });
    expect(onSigned).not.toHaveBeenCalled();
  });

  test('an estimate of another size is refused', async () => {
    jest.mocked(perpsEstimatePosition).mockResolvedValue({ size: '0.0015', orderValue: '90', marginRequired: '0' });
    await expect(perpsPrepareOrder(account, target)).rejects.toThrow('PerpsReviewChanged');
  });
});

test('a reduction still rejects insufficient remaining margin using the backend balance', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([{ ...position,
    marginUsed: '80', unrealizedPnl: '-20',
  }]) as any);
  // 12% of the $80 left is $9.60
  await expect(perpsPrepareOrder(account, { kind: 'reduce', assetId: asset.id, amount: '88' }))
    .rejects.toThrow('PerpsAmountTooSmall');
  expect(perpsEstimatePosition).not.toHaveBeenCalled();
});

test('the form names the limits of a reduction in the invested amount before Review', async () => {
  // $100 invested is down to $12 of margin
  jest.mocked(perpsGetPositions).mockResolvedValue(state([{ ...position,
    marginUsed: '12', unrealizedPnl: '-88',
  }]) as any);
  await expect(perpsPreviewOrder(account, { ...draft, editing: true, amount: '50' }))
    .rejects.toMatchObject({ message: 'PerpsAmountTooSmall', minimumAmount: '83.4' });
  await expect(perpsPreviewOrder(account, { ...draft, editing: true, amount: '99' }))
    .rejects.toMatchObject({ message: 'PerpsAmountTooSmall', minimumReduction: '1.6' });
  expect(perpsEstimatePosition).not.toHaveBeenCalled();
});

test.each(['100', '120'])('leverage changes with %s USDC profit cannot become a close', async (unrealizedPnl) => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([{ ...position, marginUsed: '100', unrealizedPnl }]) as any);
  jest.mocked(perpsEstimateModifyPosition).mockResolvedValue({ depositAmount: '0' });
  const quote = await perpsPrepareOrder(account, { kind: 'leverage', assetId: asset.id, leverage: 20 });
  expect(quote).toMatchObject({ kind: 'leverage', modify: { leverage: 20 }, size: position.szi });
  expect(quote.close).toBeUndefined();
  const unchanged = await perpsPrepareOrder(account, { kind: 'leverage', assetId: asset.id, leverage: 10 });
  expect(unchanged.kind).toBe('unchanged');
});

test.each(['reduce', 'close'] as const)('%s can exit after the catalogue lowers maximum leverage', async (kind) => {
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([{ ...asset, maxLeverage: 5 }]) as any);
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, kind === 'reduce'
    ? { kind, assetId: asset.id, amount: '20' } : { kind, assetId: asset.id });
  expect(quote).toMatchObject({ kind, leverage: 10 });
});

test('review preparation keeps one estimate when the next market tick changes the rounded size', async () => {
  jest.mocked(perpsEstimatePosition)
    .mockResolvedValueOnce({ size: '0.005', orderValue: '500', marginRequired: '50', liquidationPrice: '90501' })
    .mockResolvedValueOnce({
      size: '0.00499', orderValue: '499.5', marginRequired: '49.95', liquidationPrice: '90502',
    });
  const quote = await perpsPrepareOrder(account, draft);
  expect(quote).toMatchObject({ orderSize: '0.005', estimatedLiquidationPrice: '90501' });
  expect(perpsEstimatePosition).toHaveBeenCalledTimes(1);
});

test('an open shows the margin the order posts and the deposit left free on Hyperliquid', async () => {
  const largeLot = {
    ...asset, id: 'hyperliquid:hl:ZEC', name: 'ZEC', symbol: 'ZEC', wireAssetIndex: 7, szDecimals: 2,
    maxLeverage: 10, context: { ...asset.context, markPx: '1241' },
  };
  jest.mocked(readHyperliquidBookPrice).mockReturnValue('1241');
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([largeLot]) as any);
  jest.mocked(perpsEstimatePosition).mockResolvedValue({
    size: '0.01', orderValue: '12.41', marginRequired: '6.21', liquidationPrice: '700',
    estimatedFees: { exchange: '0.005585', service: '0.010921', trading: '0.016506', bridge: '0.2', total: '0.216506' },
  });
  const quote = await perpsPrepareOrder(account, { ...draft, assetId: largeLot.id, amount: '10', leverage: 2 });
  expect(quote).toMatchObject({
    collateral: '10', paymentAmount: '10.2', notional: '12.41',
    estimatedCollateral: '6.21', estimatedRemainingCollateral: '3.773494',
  });
});

test.each([
  ['fees exceed the unallocated credit', { trading: '0.66', bridge: '0.2', total: '0.86' }],
  ['fees are unknown', undefined],
])('the remainder stays unset when %s', async (_, estimatedFees) => {
  jest.mocked(perpsEstimatePosition).mockResolvedValue({
    size: '0.00499', orderValue: '499', marginRequired: '49.9', liquidationPrice: '90501', estimatedFees,
  });
  const quote = await perpsPrepareOrder(account, draft);
  expect(quote.estimatedCollateral).toBe('49.9');
  expect(quote.estimatedRemainingCollateral).toBeUndefined();
});

test('an increase prices the resulting position at the estimate and adds its margin to the current one', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  jest.mocked(perpsEstimatePosition).mockResolvedValue({
    size: '0.001', orderValue: '100.5', marginRequired: '10.05', liquidationPrice: '90000',
  });
  expect(await perpsPrepareOrder(account, { kind: 'increase', assetId: asset.id, amount: '10.2' })).toMatchObject({
    kind: 'increase', size: '0.011', notional: '1105.5', previousCollateral: '100', estimatedCollateral: '110.05',
  });
});

test('a reduce prices the remaining position at the estimate and carries its withdrawal bridge fee', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const estimatedFees = { exchange: '0.09', service: '0.18', trading: '0.27', bridge: '0.2', total: '0.47' };
  jest.mocked(perpsEstimatePosition).mockResolvedValue({
    size: '0.002', orderValue: '201', marginRequired: '0', liquidationPrice: '89000', estimatedFees,
  });
  const intent = { kind: 'reduce' as const, assetId: asset.id, amount: '20' };
  const expected = { kind: 'reduce', size: '0.008', notional: '804', bridgeFee: '0.2', estimatedFees };
  expect(await perpsPreviewOrder(account, intent)).toMatchObject(expected);
  const quote = await perpsPrepareOrder(account, intent);
  expect(waitForHyperliquidBookPrice).toHaveBeenCalledWith('BTC', {
    isBuying: false, size: '0.002',
  }, 1_500);
  expect(perpsEstimatePosition).toHaveBeenLastCalledWith(expect.objectContaining({
    price: '100000', firstTransferFeeUsdc: '0', reduceOnly: true,
    position: { coin: 'BTC', szi: '0.01', leverage: position.leverage, marginUsed: '110', positionValue: '1000' },
  }));
  expect(quote).toMatchObject({ ...expected, estimatedCollateral: '80' });
  expect(quote.estimatedRemainingCollateral).toBeUndefined();
});

test('a short reduction prices both whole lots when its share just crosses the first', async () => {
  const market = { ...asset, szDecimals: 0, context: { ...asset.context, markPx: '101' } };
  const short = { ...position, szi: '-6', marginUsed: '100', positionValue: '600', unrealizedPnl: '0' };
  jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([market]) as any);
  jest.mocked(perpsGetPositions).mockResolvedValue(state([short]) as any);
  // Bids start at 99. Asks offer one lot at 100 and the second at 101.
  jest.mocked(readHyperliquidBookPrice).mockImplementation((_coin, order) => {
    if (!order) return '99.5';
    return order.isBuying && 'size' in order && order.size === '2' ? '100.5' : undefined;
  });
  jest.mocked(perpsEstimatePosition).mockResolvedValue({ size: '2', orderValue: '201', marginRequired: '0' });

  const quote = await perpsPrepareOrder(account, { kind: 'reduce', assetId: market.id, amount: '20' });
  expect(perpsEstimatePosition).toHaveBeenCalledWith(expect.objectContaining({
    size: '2', price: '100.5', depositAmount: '33.333333', reduceOnly: true,
  }));
  expect(quote).toMatchObject({
    orderSize: '2', size: '4', referencePrice: '100.5',
    modify: { depositAmount: '33.333333', size: '2', reduceOnly: true },
  });
  jest.mocked(executePerpsModifyPosition).mockResolvedValueOnce({ address: WALLET, rawResponse: {}, status: 'filled' });
  await perpsExecuteReviewedOrder(account, 'token', quote.id, `two-lots-${++serial}`);
  expect(executePerpsModifyPosition).toHaveBeenCalledWith(account, 'token',
    expect.objectContaining({ price: '99.5', reduceOnly: true }), expect.any(Object), undefined);
  expect(readPerpsLiveMid).not.toHaveBeenCalled();
});

test('deposit-funded quotes carry the deposit network fee in ETH when the wallet covers it', async () => {
  expect(await perpsPrepareOrder(account, draft)).toMatchObject({
    estimatedNetworkFeeEth: '0.000012', estimatedNetworkFeeUsd: '0.024',
    fundingRequirements: { requiredEth: '0.000012', requiredEthUsd: '0.024', requiredGasUsdc: '0', needsEth: false },
  });
  expect(chains.arbitrum.estimatePerpsDepositNetworkFee).toHaveBeenCalledWith('mainnet', WALLET);
  expect(estimatePerpsDepositFundingGasUsdc).not.toHaveBeenCalled();
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  await perpsGetSnapshot(account);
  expect(await perpsPreviewOrder(account, { kind: 'increase', assetId: asset.id, amount: '10.2' }))
    .toMatchObject({ kind: 'increase', estimatedNetworkFeeEth: '0.000012', estimatedNetworkFeeUsd: '0.024' });
  jest.mocked(perpsEstimateModifyPosition).mockResolvedValue({ depositAmount: '50.2' });
  expect(await perpsPreviewOrder(account, { kind: 'leverage', assetId: asset.id, leverage: 5 }))
    .toMatchObject({ kind: 'leverage', paymentAmount: '55.2', bridgeFee: '0.2', estimatedNetworkFeeEth: '0.000012' });
});

test('a deposit without enough ETH pays its gas in USDC', async () => {
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({
    [ARBITRUM_USDC_MAINNET.tokenId]: 200_000000n, [getChainConfig('arbitrum').nativeToken.tokenId]: 1n,
  });
  const quote = await perpsPrepareOrder(account, draft);
  expect(quote).toMatchObject({
    estimatedNetworkFeeUsdc: '0.024',
    fundingRequirements: { requiredGasUsdc: '0.024', requiredEth: '0', needsEth: false, needsUsdc: false },
  });
  expect(quote.estimatedNetworkFeeEth).toBeUndefined();
  expect(estimatePerpsDepositFundingGasUsdc).toHaveBeenCalledWith(account, WALLET, '50.2');
});

test('a gasless 100% wallet fraction leaves the paymaster cost so preparation succeeds', async () => {
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({
    [ARBITRUM_USDC_MAINNET.tokenId]: 27_870000n, [getChainConfig('arbitrum').nativeToken.tokenId]: 0n,
  });
  jest.mocked(estimatePerpsDepositFundingGasUsdc).mockResolvedValue('0.0264');
  jest.mocked(readHyperliquidBookPrice).mockReturnValue('101000');
  const quote = await perpsPrepareOrder(account, { ...draft, amount: '0', fraction: 100 });
  expect(quote).toMatchObject({
    referencePrice: '101000',
    worstPrice: '106050',
    paymentAmount: '27.8436',
    inputAmount: '27.6436',
    estimatedNetworkFeeUsdc: '0.0264',
    fundingRequirements: {
      requiredUsdc: '27.8436',
      requiredGasUsdc: '0.0264',
      availableCollateral: '27.6436',
      needsUsdc: false,
      needsEth: false,
    },
  });
  expect(estimatePerpsDepositFundingGasUsdc).toHaveBeenCalledWith(account, WALLET, '27.87');
});

test.each([
  ['reduce', { kind: 'reduce', amount: '20' }, '0.2'],
  ['close', { kind: 'close' }, '0.2'],
  ['leverage change without a deposit', { kind: 'leverage', leverage: 20 }, '0'],
] as const)('a %s quote has no network fee', async (_, intent, bridgeFee) => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  jest.mocked(perpsEstimateModifyPosition).mockResolvedValue({ depositAmount: '0' });
  const quote = await perpsPrepareOrder(account, { ...intent, assetId: asset.id });
  expect(quote).toMatchObject({ bridgeFee, fundingRequirements: { requiredEth: '0', requiredEthUsd: '0' } });
  expect(quote.estimatedNetworkFeeEth).toBeUndefined();
  expect(quote.estimatedNetworkFeeUsdc).toBeUndefined();
  expect(chains.arbitrum.estimatePerpsDepositNetworkFee).not.toHaveBeenCalled();
  expect(estimatePerpsDepositFundingGasUsdc).not.toHaveBeenCalled();
});

test('an open reads its network fee alongside the backend estimate', async () => {
  const estimate = jest.mocked(perpsEstimatePosition).getMockImplementation()!;
  let feeReadStarted = false;
  jest.mocked(perpsEstimatePosition).mockImplementationOnce((request) => {
    feeReadStarted = jest.mocked(chains.arbitrum.estimatePerpsDepositNetworkFee).mock.calls.length === 1;
    return estimate(request);
  });
  await perpsPrepareOrder(account, draft);
  expect(feeReadStarted).toBe(true);
  expect(estimatePerpsDepositFundingGasUsdc).not.toHaveBeenCalled();
});

test('a gasless quote is requested only after the native fee shows ETH does not cover it', async () => {
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({
    [ARBITRUM_USDC_MAINNET.tokenId]: 200_000000n, [getChainConfig('arbitrum').nativeToken.tokenId]: 0n,
  });
  const estimate = jest.mocked(perpsEstimatePosition).getMockImplementation()!;
  let gaslessDuringEstimate = false;
  jest.mocked(perpsEstimatePosition).mockImplementationOnce((request) => {
    gaslessDuringEstimate = jest.mocked(estimatePerpsDepositFundingGasUsdc).mock.calls.length > 0;
    return estimate(request);
  });
  await perpsPrepareOrder(account, draft);
  expect(gaslessDuringEstimate).toBe(false);
  expect(estimatePerpsDepositFundingGasUsdc).toHaveBeenCalledWith(account, WALLET, '50.2');
});

test('when the paymaster quote is unavailable a gasless deposit still reserves USDC', async () => {
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({
    [ARBITRUM_USDC_MAINNET.tokenId]: 200_000000n, [getChainConfig('arbitrum').nativeToken.tokenId]: 0n,
  });
  jest.mocked(estimatePerpsDepositFundingGasUsdc).mockResolvedValueOnce('0.5');
  const quote = await perpsPrepareOrder(account, draft);
  expect(quote.fundingRequirements).toMatchObject({ requiredGasUsdc: '0.5', requiredEth: '0', needsEth: false });
  expect(quote.estimatedNetworkFeeUsdc).toBe('0.5');

  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({ [ARBITRUM_USDC_MAINNET.tokenId]: 200_000000n });
  await expect(perpsPrepareOrder(account, draft)).resolves.toMatchObject({ kind: 'open' });

  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({});
  await expect(perpsPrepareOrder(account, draft)).rejects.toThrow('PerpsInsufficientUsdc');
});

test('a deposit records the most ETH its userOp can cost on the operation', async () => {
  const quote = await perpsPrepareOrder(account, draft);
  jest.mocked(executePerpsOpenPosition).mockImplementationOnce((_a, _t, _r, hooks) => {
    hooks?.onSubmitting?.();
    hooks?.onDeposit?.('0xdeposit');
    return Promise.resolve({ address: WALLET, rawResponse: {}, status: 'filled', depositTxHash: '0xdeposit' });
  });
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `fee-${++serial}`)).toMatchObject({
    state: 'completed', depositTxHash: '0xdeposit',
  });
});

test('quotes use backend liquidation estimates without inventing net collateral or fees', async () => {
  const quote = await perpsPrepareOrder(account, draft);
  expect(quote.estimatedCollateral).toBeUndefined();
  expect(quote.estimatedLiquidationPrice).toBe('90501');
  expect(quote.estimatedFees).toBeUndefined();
  expect(await perpsGetLeverageEstimate(account, draft)).toEqual({ leverage: 10, liquidationPrice: '90501' });
});

describe('a first order that switches the account to Unified', () => {
  const eth = { ...asset, id: 'hyperliquid:hl:ETH', index: 1, name: 'ETH', symbol: 'ETH', wireAssetIndex: 1 };
  const build = {
    marketReferencePrice: '100000',
    updateLeverage: { action: { asset: 0, leverage: 10, isCross: false } } as any,
    action: { orders: [{ a: 0, b: true, r: false, s: '0.005', p: '100500', t: { limit: { tif: 'Ioc' } } }] },
    deposit: { ...depositFixture, requiresPermitSignature: true as const },
    setAbstraction: { action: { type: 'userSetAbstraction', abstraction: 'unifiedAccount' } } as any,
  };

  function readAccount(abstractionMode: string, positions: unknown[] = []) {
    jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset, eth]) as any);
    jest.mocked(perpsGetPositions).mockResolvedValue({
      positionsByChain: { hyperliquid: { ...state(positions).positionsByChain.hyperliquid, abstractionMode,
        spendableUsdcByDex: { '': '0' },
        canSwitchToUnified: abstractionMode === 'default' && !positions.length } },
    } as any);
  }

  function execute(quoteId: string) {
    jest.mocked(executePerpsOpenPosition).mockImplementationOnce((_a, _t, _r, hooks) => {
      hooks.validateBuild?.(build);
      return Promise.resolve({ address: WALLET, rawResponse: {}, status: 'filled', depositTxHash: '0xhash' });
    });
    return perpsExecuteReviewedOrder(account, 'token', quoteId, `switch-${++serial}`);
  }

  test('a build the review did not disclose is refused before anything is signed', async () => {
    readAccount('disabled');
    const quote = await perpsPrepareOrder(account, draft);
    expect(quote.switchesToUnified).toBeUndefined();
    expect(await execute(quote.id)).toMatchObject({ state: 'failed', error: 'PerpsReviewChanged' });
  });

  test('a missing builder approval stops an unapproved order before funding', async () => {
    readAccount('default');
    const quote = await perpsPrepareOrder(account, draft);
    jest.mocked(postHyperliquidInfo).mockResolvedValueOnce(87);
    expect(await execute(quote.id)).toMatchObject({ state: 'failed', error: 'PerpsReviewChanged' });
    expect(postHyperliquidInfo).toHaveBeenCalledWith({
      type: 'maxBuilderFee', user: WALLET, builder: '0x09e8ed1a77387a6e4be4f0ee7ad2f6e1917a768b',
    }, { source: 'public', caller: 'needsPerpsBuilderApproval' });
    expect(executePerpsOpenPosition).toHaveBeenCalledWith(account, 'token',
      expect.objectContaining({ needsBuilderApproval: true }), expect.any(Object));
  });

  test('the quote discloses the account switch, and a matching build goes through', async () => {
    readAccount('default');
    const quote = await perpsPrepareOrder(account, draft);
    expect(quote.switchesToUnified).toBe(true);
    expect(await execute(quote.id)).toMatchObject({ state: 'completed' });
  });

  test.each([true, false])('the build request sends canSwitchToUnified=%s', async (canSwitchToUnified) => {
    readAccount('default', canSwitchToUnified ? [] : [{ ...position, coin: 'ETH' }]);
    const quote = await perpsPrepareOrder(account, draft);
    const perps = jest.requireActual<typeof import('./perps')>('./perps');
    jest.mocked(executePerpsOpenPosition).mockImplementationOnce(perps.executePerpsOpenPosition);
    const post = jest.spyOn(backend, 'callBackendPost').mockRejectedValue(new Error('Offline'));
    try {
      await perpsExecuteReviewedOrder(account, 'token', quote.id, `switch-${++serial}`);
      expect(post).toHaveBeenCalledWith('/perps/position/build',
        expect.objectContaining({ buildState: { abstractionMode: 'default', canSwitchToUnified } }),
        expect.any(Object));
    } finally {
      post.mockRestore();
    }
  });

  test('a book missing from the public snapshot stops a reviewed switch before funding', async () => {
    readAccount('default');
    const quote = await perpsPrepareOrder(account, draft);
    const stock = { ...asset, id: 'hyperliquid:xyz:TSLA', name: 'xyz:TSLA', dex: 'xyz' };
    jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset, stock]) as any);
    expect(await execute(quote.id)).toMatchObject({ state: 'failed', error: 'PerpsIncompleteData' });
  });

  test.each([
    ['already chose a mode', 'unifiedAccount', []],
    ['holds a position in another market', 'default', [{ ...position, coin: 'ETH' }]],
    ['holds a position in a book the catalogue omits', 'default', [{ ...position, coin: 'new:ANY' }]],
  ])('a fresh read of an account that %s refuses the switch', async (_, mode, positions) => {
    readAccount('default');
    const quote = await perpsPrepareOrder(account, draft);
    readAccount(mode, positions);
    expect(await execute(quote.id)).toMatchObject({ state: 'failed', error: 'PerpsReviewChanged' });
  });
});

test('a position hidden by the wallet backend blocks signing an open order', async () => {
  jest.mocked(perpsGetPositions).mockImplementation((_request, { source }) => Promise.resolve(
    state(source === 'public' ? [position] : []) as any,
  ));
  await expect(perpsPrepareOrder(account, draft)).rejects.toThrow('PerpsPositionExists');
  expect(executePerpsOpenPosition).not.toHaveBeenCalled();
});

test('estimate lot mismatches fail before a review can be executed', async () => {
  jest.mocked(perpsEstimatePosition)
    .mockResolvedValueOnce({ size: '1', orderValue: '100000', marginRequired: '10000' });
  await expect(perpsPrepareOrder(account, draft)).rejects.toThrow('PerpsReviewChanged');
  expect(executePerpsOpenPosition).not.toHaveBeenCalled();
});

test('backend estimate validation errors reach review and leverage previews without signing', async () => {
  jest.mocked(perpsEstimatePosition).mockResolvedValue({ error: 'PerpsOrderTooSmall' });
  await expect(perpsPrepareOrder(account, draft)).rejects.toThrow('PerpsOrderTooSmall');
  await expect(perpsGetLeverageEstimate(account, draft)).rejects.toThrow('PerpsOrderTooSmall');
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  await perpsGetSnapshot(account);
  await expect(perpsGetLeverageEstimate(account, { ...draft, editing: true, amount: '120' }))
    .rejects.toThrow('PerpsOrderTooSmall');
  expect(executePerpsOpenPosition).not.toHaveBeenCalled();
  expect(executePerpsModifyPosition).not.toHaveBeenCalled();
});

test('USDC leverage previews send the book fill without requesting positions or balances', async () => {
  jest.mocked(readPerpsLiveMid).mockResolvedValueOnce('101000');
  expect(await perpsGetLeverageEstimate(account, { ...draft, leverage: 2 }))
    .toEqual({ leverage: 2, liquidationPrice: '90501' });
  expect(perpsEstimatePosition).toHaveBeenCalledWith({
    chain: 'hyperliquid', address: WALLET, asset: asset.id, side: 'long',
    depositAmount: '50.2', leverage: 2, price: '100000',
  });
  expect(perpsGetAssets).toHaveBeenCalledWith();
  expect(perpsGetPositions).not.toHaveBeenCalled();
  expect(chains.arbitrum.getWalletAssets).not.toHaveBeenCalled();
});

test('a leverage preview uses the fill price even when the catalogue mid differs', async () => {
  jest.mocked(readPerpsLiveMid).mockResolvedValueOnce(undefined);
  jest.mocked(getPerpsAssetsFetchedAt).mockReturnValueOnce(Date.now());
  jest.mocked(perpsGetAssets).mockResolvedValueOnce(
    assetsResult([{ ...asset, context: { ...asset.context, midPx: '102000' } }]) as any,
  );

  await perpsGetLeverageEstimate(account, draft);
  expect(perpsEstimatePosition).toHaveBeenCalledWith(expect.objectContaining({ price: '100000' }));
  expect(perpsGetAssets).toHaveBeenCalledTimes(1);
});

test('a leverage preview without an amount prices nothing', async () => {
  expect(await perpsGetLeverageEstimate(account, { ...draft, amount: '' })).toEqual({ leverage: 10 });
  expect(perpsEstimatePosition).not.toHaveBeenCalled();
});

test('a leverage preview below the opening minimum is not an executable review', async () => {
  expect(await perpsGetLeverageEstimate(account, { ...draft, amount: '1' }))
    .toEqual({ leverage: 10, liquidationPrice: '90501' });
  await expect(perpsPrepareOrder(account, { ...draft, amount: '1' })).rejects.toThrow('PerpsAmountTooSmall');
  expect(executePerpsOpenPosition).not.toHaveBeenCalled();
});

test.each(['0', '-1', undefined])('a nonpositive or unavailable liquidation price stays absent: %s', async (price) => {
  jest.mocked(perpsEstimatePosition).mockResolvedValueOnce({
    size: '0.0001', orderValue: '10', marginRequired: '5', liquidationPrice: price,
  });
  expect(await perpsGetLeverageEstimate(account, draft))
    .toEqual({ leverage: 10, liquidationPrice: undefined });
});

test('unchanged leverage keeps the current liquidation price without requesting a resize estimate', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  expect(await perpsGetLeverageEstimate(account, { ...draft, editing: true, reset: true }))
    .toEqual({ leverage: 10, liquidationPrice: '90500' });
  expect(perpsEstimatePosition).not.toHaveBeenCalled();
});

test('history cursor and limit reach the backend without changing the selected wallet', async () => {
  jest.mocked(perpsGetActivities).mockResolvedValueOnce({ activitiesByChain: { hyperliquid: {
    address: WALLET, activities: [], nextCursor: 'next',
  } } });
  expect(await perpsGetActivityHistory(account, { cursor: 'previous', limit: 20 }))
    .toMatchObject({ nextCursor: 'next' });
  expect(perpsGetActivities).toHaveBeenCalledWith({
    addressByChain: { hyperliquid: WALLET }, cursor: 'previous', limit: 20,
  }, undefined);
});

test('history asked from the public API reads it there', async () => {
  jest.mocked(perpsGetActivities).mockResolvedValueOnce({ activitiesByChain: { hyperliquid: {
    address: WALLET, activities: [],
  } } });
  await perpsGetActivityHistory(account, {}, 'public');
  expect(perpsGetActivities).toHaveBeenCalledWith({ addressByChain: { hyperliquid: WALLET } }, 'public');
});

test('withdrawal recovery preserves the original reduction amount and signs the backend route', async () => {
  const partial = await perpsReconcileOperation(account, {
    ...savedOperation('partial'), kind: 'reduce', withdrawalRequestedAmount: '5.123456',
  });
  const withdraw = perpsWithdrawalFixture(WALLET, '5.123456');
  jest.mocked(perpsBuildWithdrawal).mockResolvedValue({ address: WALLET, withdraw });
  expect(await perpsPrepareWithdrawal(account, partial.id)).toBe('5.123456');
  expect(perpsBuildWithdrawal).toHaveBeenCalledWith({
    chain: 'hyperliquid', address: WALLET, asset: asset.id, amountUsdc: '5.123456',
  });
  jest.mocked(perpsWithdrawReleasedMargin).mockResolvedValueOnce({
    phase: 'completed', withdrawResult: { status: 'ok' },
  } as any);
  await perpsRetryWithdrawal(account, 'token', partial.id);
  expect(perpsWithdrawReleasedMargin).toHaveBeenCalledWith(account, 'token', withdraw, expect.any(Function));
  expect(executePerpsModifyPosition).not.toHaveBeenCalled();
  expect(executePerpsClosePosition).not.toHaveBeenCalled();
});

test('a reduction without its recorded release amount never sweeps free collateral', async () => {
  const partial = await perpsReconcileOperation(account, { ...savedOperation('partial'), kind: 'reduce' });
  await expect(perpsPrepareWithdrawal(account, partial.id)).rejects.toThrow('PerpsWithdrawalPending');
  expect(perpsBuildWithdrawal).not.toHaveBeenCalled();
  expect(perpsWithdrawReleasedMargin).not.toHaveBeenCalled();
  expect((await perpsReconcileOperation(account, partial)).state).toBe('completed');
});

test.each(['amount', 'wireAmount', 'recipient', 'source'] as const)(
  'withdrawal review rejects a mismatched backend %s', async (field) => {
    const partial = await perpsReconcileOperation(account, {
      ...savedOperation('partial'), kind: 'reduce', withdrawalRequestedAmount: '5',
    });
    const withdraw = perpsWithdrawalFixture(
      WALLET, field === 'amount' ? '6' : '5', field === 'source' ? 'xyz' : 'spot',
    );
    if (field === 'wireAmount') withdraw.amountUsdc = '6';
    if (field === 'recipient') withdraw.destination = '0x2222222222222222222222222222222222222222';
    jest.mocked(perpsBuildWithdrawal).mockResolvedValueOnce({ address: WALLET, withdraw });
    await expect(perpsPrepareWithdrawal(account, partial.id)).rejects.toThrow();
    expect(perpsWithdrawReleasedMargin).not.toHaveBeenCalled();
  },
);

test('an unfinished withdrawal does not block the next close of the same market', async () => {
  await perpsReconcileOperation(account, { ...savedOperation('partial'), orderStatus: 'filled', orderId: 2 });
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, editing: true, close: true, amount: '0' });
  jest.mocked(executePerpsClosePosition).mockResolvedValueOnce(undefined);
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `after-partial-${++serial}`))
    .toMatchObject({ state: 'completed' });
});

test.each(['close', 'reduce'] as const)('a filled pending withdrawal allows %s on another position', async (kind) => {
  await perpsReconcileOperation(account, { ...savedOperation('partial'),
    assetId: 'hyperliquid:hl:ETH', orderStatus: 'filled', orderId: 2 });
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, editing: true,
    close: kind === 'close', amount: kind === 'close' ? '0' : '80' });
  jest.mocked(executePerpsClosePosition).mockResolvedValueOnce(undefined);
  jest.mocked(executePerpsModifyPosition).mockResolvedValueOnce({ status: 'filled' } as any);
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `safe-${++serial}`))
    .toMatchObject({ state: 'completed' });
});

test('a restored unknown close does not block a close of another market', async () => {
  await perpsReconcileOperation(account, {
    ...savedOperation('unknown'), assetId: 'hyperliquid:hl:ETH', orderStatus: 'filled', orderId: 2,
  });
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, editing: true, close: true, amount: '0' });
  jest.mocked(executePerpsClosePosition).mockResolvedValueOnce(undefined);
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `after-unknown-${++serial}`))
    .toMatchObject({ state: 'completed' });
});

test.each(['larger', 'smaller', 'source', 'fee'] as const)(
  'withdrawal recovery requires a new review when the refreshed permit is %s', async (change) => {
    const partial = await perpsReconcileOperation(account, savedOperation('partial'));
    await perpsPrepareWithdrawal(account, partial.id);
    const fresh = perpsWithdrawalFixture(WALLET,
      change === 'larger' ? '100.97' : change === 'smaller' ? '98.97' : '99.97', change === 'source' ? '' : 'spot');
    if (change === 'fee') fresh.forwardFeeUsdc = '0.3';
    jest.mocked(perpsBuildWithdrawal).mockResolvedValueOnce({ address: WALLET, withdraw: fresh });
    expect(await perpsRetryWithdrawal(account, 'token', partial.id))
      .toMatchObject({ state: 'partial', error: 'PerpsReviewChanged' });
    expect(perpsWithdrawReleasedMargin).not.toHaveBeenCalled();
  },
);

test('withdrawal retry waits while an admitted reduction on another asset is executing', async () => {
  const partial = await perpsReconcileOperation(account, { ...savedOperation('partial'),
    assetId: 'hyperliquid:hl:ETH', orderStatus: 'filled', orderId: 2 });
  await perpsPrepareWithdrawal(account, partial.id);
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, editing: true, close: true, amount: '0' });
  let finish: (() => void) | undefined;
  jest.mocked(executePerpsClosePosition).mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve(undefined);
  }));
  const execution = perpsExecuteReviewedOrder(account, 'token', quote.id, `active-close-${++serial}`);
  while (!finish) await Promise.resolve();
  await expect(perpsRetryWithdrawal(account, 'token', partial.id)).rejects.toThrow('PerpsOperationPending');
  expect(perpsWithdrawReleasedMargin).not.toHaveBeenCalled();
  finish();
  await execution;
});

test('display previews reuse known funding without reloading balances or creating executable reviews', async () => {
  await perpsGetFundingRequirements(account, draft);
  jest.clearAllMocks();
  jest.mocked(chains.arbitrum.getWalletAssets).mockRejectedValue(new Error('balance endpoint offline'));
  const quote = await perpsPreviewOrder(account, draft);
  expect(quote).toMatchObject({ id: '', kind: 'open', orderSize: '0.005' });
  expect(quote.fundingRequirements).toMatchObject({ usdcBalance: '200', needsUsdc: false, needsEth: false });
  expect(chains.arbitrum.getWalletAssets).not.toHaveBeenCalled();
  expect(perpsGetPositions).not.toHaveBeenCalled();
  expect(perpsGetAssets).toHaveBeenCalledWith();
  expect(perpsEstimatePosition).toHaveBeenCalledWith({
    chain: 'hyperliquid', address: WALLET, asset: asset.id, side: 'long',
    depositAmount: '50.2', leverage: 10, price: '100000',
  });
  await expect(perpsExecuteReviewedOrder(account, 'token', quote.id, `preview-${++serial}`))
    .rejects.toThrow('PerpsQuoteExpired');
});

test('small backend-sized edits use the same amount-only estimate and build intent as the lab', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  await perpsGetFundingRequirements(account, { ...draft, editing: true });
  jest.clearAllMocks();
  const quote = await perpsPreviewOrder(account, { ...draft, editing: true, amount: '101' });
  expect(quote).toMatchObject({ kind: 'increase', paymentAmount: '1.2', orderSize: '0.0001', size: '0.0101' });
  expect(quote.modify).not.toHaveProperty('size');
  expect(quote.modify).not.toHaveProperty('price');
  expect(perpsEstimatePosition).toHaveBeenCalledWith(expect.objectContaining({
    depositAmount: '1.2', reduceOnly: false,
  }));
  expect(chains.arbitrum.getWalletAssets).not.toHaveBeenCalled();
  expect(perpsGetPositions).not.toHaveBeenCalled();
});

test.each([[-25, 'reduce'], [-5, 'reduce'], [5, 'increase'], [25, 'increase']] as const)(
  'a preview of a %i%% wallet-funded edit sizes it from the position', async (fraction, kind) => {
    jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
    await expect(perpsPreviewOrder(account, { ...draft, editing: true, fraction })).resolves.toMatchObject({ kind });
  },
);

test('a reduce and a close quote what should reach the wallet once the fees are known', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const estimatedFees = { trading: '0.3', bridge: '0.2', total: '0.5' };
  jest.mocked(perpsEstimatePosition).mockImplementation((request) => Promise.resolve({
    orderValue: '500', marginRequired: '0', size: request.close ? '0.01' : '0.005', estimatedFees,
  }));
  // The position's value is 110. A close delivers all of it, and half the size delivers half, less the fees.
  await expect(perpsPreviewOrder(account, { ...draft, editing: true, close: true }))
    .resolves.toMatchObject({ kind: 'close', estimatedReceiveAmount: '109.5' });
  await expect(perpsPreviewOrder(account, { ...draft, editing: true, amount: '50' }))
    .resolves.toMatchObject({ kind: 'reduce', estimatedReceiveAmount: '54.5' });
});

test('typing an oversized increase recalculates funding hints using the known wallet balance', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  await perpsGetFundingRequirements(account, { ...draft, editing: true });
  jest.clearAllMocks();
  const quote = await perpsPreviewOrder(account, { ...draft, editing: true, amount: '10000' });
  expect(quote.fundingRequirements).toMatchObject({
    requiredUsdc: '9900.2', usdcBalance: '200', needsUsdc: true, buyUsdc: '9700.2', needsEth: false,
  });
  expect(quote.id).toBe('');
  expect(chains.arbitrum.getWalletAssets).not.toHaveBeenCalled();
});

test('funding previews refresh expired balances and Review always reads funds again', async () => {
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
  try {
    await perpsGetFundingRequirements(account, draft);
    jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({});
    clock.mockReturnValue(now + 30_001);
    expect((await perpsPreviewOrder(account, draft)).fundingRequirements)
      .toMatchObject({ needsUsdc: true, needsEth: false });
    expect(chains.arbitrum.getWalletAssets).toHaveBeenCalledTimes(2);
    await expect(perpsPrepareOrder(account, draft)).rejects.toThrow('PerpsInsufficientUsdc');
    expect(chains.arbitrum.getWalletAssets).toHaveBeenCalledTimes(3);
  } finally {
    clock.mockRestore();
  }
});

test.each(['account', 'address'] as const)('funding preview cache is isolated by %s', async (identity) => {
  await perpsGetFundingRequirements(account, draft);
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({});
  let targetAccount = account;
  if (identity === 'account') {
    targetAccount = `${++serial}-mainnet`;
  } else {
    jest.mocked(fetchStoredChainAccount).mockResolvedValue({
      type: 'mnemonic', byChain: { arbitrum: { address: '0x2222222222222222222222222222222222222222' } },
    } as any);
  }
  expect((await perpsPreviewOrder(targetAccount, draft)).fundingRequirements)
    .toMatchObject({ usdcBalance: '0', needsUsdc: true, needsEth: false });
  expect(chains.arbitrum.getWalletAssets).toHaveBeenCalledTimes(2);
});

test('concurrent funding previews share the same balance read', async () => {
  const previews = await Promise.all([
    perpsGetFundingRequirements(account, draft), perpsPreviewOrder(account, draft), perpsPreviewOrder(account, draft),
  ]);
  expect(previews).toHaveLength(3);
  expect(chains.arbitrum.getWalletAssets).toHaveBeenCalledTimes(1);
});

test('modify previews reuse the account snapshot until Review replaces it', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  jest.mocked(perpsEstimateModifyPosition).mockResolvedValue({ depositAmount: '0' });
  const previews = await Promise.all([
    perpsPreviewOrder(account, { kind: 'increase', assetId: asset.id, amount: '20' }),
    perpsPreviewOrder(account, { kind: 'reduce', assetId: asset.id, amount: '20' }),
    perpsPreviewOrder(account, { kind: 'leverage', assetId: asset.id, leverage: 20 }),
  ]);
  expect(previews.map(({ kind }) => kind)).toEqual(['increase', 'reduce', 'leverage']);
  expect(perpsGetPositions).toHaveBeenCalledTimes(1);
  expect(perpsEstimatePosition).toHaveBeenCalledTimes(3);
  expect(perpsEstimateModifyPosition).toHaveBeenCalledTimes(1);

  jest.mocked(perpsGetPositions).mockResolvedValue(state([{ ...position, szi: '0.02' }]) as any);
  const intent = { kind: 'increase', assetId: asset.id, amount: '20' } as const;
  expect(await perpsPreviewOrder(account, intent)).toMatchObject({ previousSize: position.szi });
  expect(perpsGetPositions).toHaveBeenCalledTimes(1);
  expect(await perpsPrepareOrder(account, intent)).toMatchObject({ previousSize: '0.02' });
  expect(await perpsPreviewOrder(account, intent)).toMatchObject({ previousSize: '0.02' });
  expect(perpsGetPositions).toHaveBeenCalledTimes(2);
});

test('preview sends the latest changed estimate once per second and Review bypasses the wait', async () => {
  jest.useFakeTimers();
  jest.mocked(pause).mockImplementation(jest.requireActual('../../util/schedulers').pause);
  try {
    const prices: string[] = [];
    let fillPrice = '100000';
    jest.mocked(waitForHyperliquidBookPrice).mockImplementation((_coin, order) =>
      Promise.resolve(order ? { price: fillPrice } : { error: 'PerpsBookUnavailable' as const }));
    const send = jest.mocked(perpsEstimatePosition);
    const estimate = send.getMockImplementation()!;
    send.mockImplementation((request) => {
      prices.push(request.price);
      return estimate(request);
    });

    await perpsPreviewOrder(account, draft);
    await perpsPreviewOrder(account, draft);
    expect(prices).toEqual(['100000']);

    fillPrice = '100001';
    const superseded = expect(perpsPreviewOrder(account, draft)).rejects.toThrow('PerpsReviewChanged');
    await jest.advanceTimersByTimeAsync(200);
    const delayedPrice = new Deferred<string>();
    const readingPrice = new Deferred();
    jest.mocked(waitForHyperliquidBookPrice).mockImplementationOnce(() => {
      readingPrice.resolve();
      return delayedPrice.promise.then((price) => ({ price }));
    });
    const delayed = expect(perpsPreviewOrder(account, draft)).rejects.toThrow('PerpsReviewChanged');
    await readingPrice.promise;
    fillPrice = '100002';
    const latest = perpsPreviewOrder(account, { ...draft, amount: '60' });
    await jest.advanceTimersByTimeAsync(799);
    delayedPrice.resolve('100003');
    await delayed;
    expect(prices).toEqual(['100000']);
    await jest.advanceTimersByTimeAsync(1);
    await superseded;
    await latest;
    expect(prices).toEqual(['100000', '100002']);

    await perpsPrepareOrder(account, { ...draft, amount: '60' });
    expect(prices).toEqual(['100000', '100002', '100002']);
  } finally {
    jest.useRealTimers();
  }
});

test('concurrent previews for different wallet addresses read separate positions', async () => {
  const otherAddress = '0x2222222222222222222222222222222222222222';
  jest.mocked(fetchStoredChainAccount).mockImplementation((accountId) => Promise.resolve({
    type: 'mnemonic', byChain: { arbitrum: { address: accountId === account ? WALLET : otherAddress } },
  } as any));
  jest.mocked(perpsGetPositions).mockImplementation(({ addressByChain }) =>
    Promise.resolve(state([{ ...position, szi: addressByChain.hyperliquid === WALLET ? '0.01' : '0.02' }]) as any),
  );
  const intent = { kind: 'increase', assetId: asset.id, amount: '20' } as const;
  const previews = await Promise.all([
    perpsPreviewOrder(account, intent), perpsPreviewOrder(`${++serial}-mainnet`, intent),
  ]);
  expect(previews.map(({ previousSize }) => previousSize)).toEqual(['0.01', '0.02']);
  expect(perpsGetPositions).toHaveBeenCalledTimes(2);
});

test('a failed shared position read does not prevent subsequent previews from retrying', async () => {
  jest.mocked(perpsGetPositions).mockRejectedValueOnce(new Error('offline'));
  const intent = { kind: 'increase', assetId: asset.id, amount: '20' } as const;
  const results = await Promise.allSettled([
    perpsPreviewOrder(account, intent), perpsPreviewOrder(account, intent),
  ]);
  expect(results.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
  expect(perpsGetPositions).toHaveBeenCalledTimes(1);

  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  await expect(perpsPreviewOrder(account, intent)).resolves.toMatchObject({ kind: 'increase' });
  expect(perpsGetPositions).toHaveBeenCalledTimes(2);
});

test.each(['review', 'submission'] as const)('%s refreshes positions during an in-flight preview', async (stage) => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const intent = { kind: 'increase', assetId: asset.id, amount: '20' } as const;
  const quote = await perpsPrepareOrder(account, intent);
  jest.requireActual<typeof import('./perpsPositions')>('./perpsPositions').requestPerpsPositionsRefresh(account);
  const pending = new Deferred<Awaited<ReturnType<typeof perpsGetPositions>>>();
  const started = new Deferred();
  jest.mocked(perpsGetPositions).mockImplementationOnce(() => {
    started.resolve();
    return pending.promise;
  });
  const preview = perpsPreviewOrder(account, intent);
  await started.promise;
  jest.mocked(perpsGetPositions).mockResolvedValue(state([{ ...position, szi: '0.02' }]) as any);
  try {
    if (stage === 'review') {
      expect(await perpsPrepareOrder(account, intent)).toMatchObject({ previousSize: '0.02' });
    } else {
      const operation = await perpsExecuteReviewedOrder(account, 'token', quote.id, `fresh-positions-${++serial}`);
      expect(operation).toMatchObject({ state: 'failed', error: 'PerpsQuoteExpired' });
      expect(executePerpsModifyPosition).not.toHaveBeenCalled();
    }
    expect(perpsGetPositions).toHaveBeenCalledTimes(3);
  } finally {
    pending.resolve(state([position]) as any);
    await preview;
  }
});

test.each([false, true])('risk-reducing previews need no wallet balance read (close=%s)', async (close) => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  jest.mocked(chains.arbitrum.getWalletAssets).mockRejectedValue(new Error('balance endpoint offline'));
  const quote = await perpsPreviewOrder(account, { ...draft, editing: true, close, amount: '80' });
  expect(quote.fundingRequirements).toMatchObject({ needsUsdc: false, needsEth: false });
  expect(chains.arbitrum.getWalletAssets).not.toHaveBeenCalled();
});

test('gasless deposits ignore a low ETH balance during preparation', async () => {
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({
    [ARBITRUM_USDC_MAINNET.tokenId]: 200_000000n, [getChainConfig('arbitrum').nativeToken.tokenId]: 1n,
  });
  const quote = await perpsPrepareOrder(account, draft);
  expect(quote.fundingRequirements).toMatchObject({
    requiredGasUsdc: '0.024', requiredEth: '0', needsEth: false, needsUsdc: false,
  });
  expect(quote.estimatedNetworkFeeUsdc).toBe('0.024');
  expect(quote.estimatedNetworkFeeEth).toBeUndefined();
});

test('an unavailable native fee quote pays the deposit gas in USDC', async () => {
  jest.mocked(chains.arbitrum.estimatePerpsDepositNetworkFee).mockRejectedValue(new Error('rpc down'));
  const quote = await perpsPrepareOrder(account, draft);
  expect(quote.estimatedNetworkFeeEth).toBeUndefined();
  expect(quote.estimatedNetworkFeeUsdc).toBe('0.024');
  expect(quote.fundingRequirements).toMatchObject({ requiredGasUsdc: '0.024', requiredEth: '0', needsEth: false });
});

test('a covered native fee without an ETH price stays in ETH and uses the display reserve', async () => {
  jest.mocked(getTokenById).mockReturnValue(undefined);
  const quote = await perpsPrepareOrder(account, draft);
  expect(quote.estimatedNetworkFeeEth).toBe('0.000012');
  expect(quote.estimatedNetworkFeeUsd).toBeUndefined();
  expect(quote.estimatedNetworkFeeUsdc).toBeUndefined();
  expect(quote.fundingRequirements).toMatchObject({
    requiredEth: '0.0001', requiredEthUsd: '0.25', requiredGasUsdc: '0', needsEth: false,
  });
  expect(estimatePerpsDepositFundingGasUsdc).not.toHaveBeenCalled();
});

test('leverage funding hints and preparation use the backend deposit requirement', async () => {
  const initial = state([position]);
  initial.positionsByChain.hyperliquid.abstractionMode = 'default';
  const updated = { ...buildPosition, marginUsed: '111', positionValue: '1001', unrealizedPnl: '11' };
  jest.mocked(perpsGetPositions).mockResolvedValueOnce(initial as any)
    .mockResolvedValue(state([{ ...position, ...updated }]) as any);
  jest.mocked(perpsEstimateModifyPosition).mockResolvedValue({ depositAmount: '50.2' });
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({});
  const leverageDraft = { ...draft, editing: true, leverageOnly: true, amount: '200', leverage: 5 };
  const expected = { abstractionMode: 'default', position: buildPosition };
  expect(await perpsGetFundingRequirements(account, leverageDraft))
    .toMatchObject({ requiredUsdc: '50.2', needsUsdc: true, needsEth: false });
  expect(await perpsPreviewOrder(account, leverageDraft))
    .toMatchObject({ kind: 'leverage', previousLeverage: 10, paymentAmount: '55.2', size: '0.01' });
  await expect(perpsPrepareOrder(account, leverageDraft)).rejects.toThrow('PerpsInsufficientUsdc');
  expect(jest.mocked(perpsEstimateModifyPosition).mock.calls.map(([request]) => request.buildState)).toEqual([
    expected, expected, { abstractionMode: 'unifiedAccount', position: updated },
  ]);
});

test.each([
  ['covers the need but not all the headroom', 52_000000n, '52', false],
  ['covers the headroom', 60_000000n, '55.2', false],
  ['does not cover the need', 40_000000n, '55.2', true],
])('a leverage preview for a wallet that %s reports only a real shortfall', async (_, balance, payment, needsUsdc) => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  jest.mocked(perpsEstimateModifyPosition).mockResolvedValue({ depositAmount: '50.2' });
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue({ [ARBITRUM_USDC_MAINNET.tokenId]: balance });
  const leverageDraft = { ...draft, editing: true, leverageOnly: true, amount: '200', leverage: 5 };
  expect(await perpsPreviewOrder(account, leverageDraft)).toMatchObject({
    paymentAmount: payment, fundingRequirements: { requiredUsdc: '50.2', needsUsdc },
  });
});

test.each([
  { szi: '0.011' }, { szi: '-0.01' }, { leverage: { type: 'isolated', value: 5 } },
])('a changed live position cannot redefine reviewed edit intent: %j', async (change) => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const quote = await perpsPrepareOrder(account, { ...draft, editing: true, amount: '120' });
  jest.mocked(perpsGetPositions).mockResolvedValue(state([{ ...position, ...change }]) as any);
  expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `changed-${++serial}`))
    .toMatchObject({ state: 'failed', error: 'PerpsQuoteExpired' });
  expect(executePerpsModifyPosition).not.toHaveBeenCalled();
});

test('account snapshots preserve backend abstraction mode and spendable balances', async () => {
  const response = state([position]);
  jest.mocked(perpsGetPositions).mockResolvedValue({ positionsByChain: { hyperliquid: {
    ...response.positionsByChain.hyperliquid, abstractionMode: 'unifiedAccount',
    spotUsdcTotal: '120', spotUsdcAvailable: '20', spendableUsdcByDex: { '': '20', xyz: '20' },
  } } } as any);
  expect(await perpsGetSnapshot(account)).toMatchObject({ abstractionMode: 'unifiedAccount',
    spendableUsdcByDex: { '': '20', xyz: '20' } });
});

const estimatedFees = { exchange: '0.009', service: '0.0176', trading: '0.0266', bridge: '0.2', total: '0.2266' };

test.each(['open', 'increase', 'reduce', 'close'] as const)('%s uses complete backend fee estimates', async (kind) => {
  if (kind !== 'open') jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const estimate = jest.mocked(perpsEstimatePosition).getMockImplementation()!;
  jest.mocked(perpsEstimatePosition).mockImplementation(async (...args) => ({
    ...await estimate(...args), estimatedFees,
  }));
  const quote = await perpsPrepareOrder(account, {
    ...draft, editing: kind !== 'open', close: kind === 'close', amount: kind === 'increase' ? '110' : '50',
  });
  expect(quote.estimatedFees).toEqual(estimatedFees);
  if (kind === 'close') {
    expect(perpsEstimatePosition).toHaveBeenCalledWith({
      chain: 'hyperliquid', address: WALLET, asset: asset.id, close: true, price: '100000',
      firstTransferFeeUsdc: '0', position: {
        coin: 'BTC', leverage: { type: 'isolated', value: 10 }, marginUsed: '110', positionValue: '1000', szi: '0.01',
      },
    });
  }
});

test('leverage funding fees come from modify estimate and are not overwritten by the zero-order ticket', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  const fees = { exchange: '0', service: '0', trading: '0', bridge: '0.2', total: '0.2' };
  jest.mocked(perpsEstimateModifyPosition).mockResolvedValue({ depositAmount: '100.2', estimatedFees: fees });
  const quote = await perpsPrepareOrder(account, { ...draft, editing: true, leverageOnly: true, leverage: 5 });
  expect(quote.estimatedFees).toEqual(fees);
});

test('a close-estimate error cannot block an exit or fabricate fee totals', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  jest.mocked(perpsEstimatePosition).mockResolvedValue({ error: 'No open position for asset' });
  const quote = await perpsPrepareOrder(account, { ...draft, editing: true, close: true });
  expect(quote.kind).toBe('close');
  expect(quote.estimatedFees).toBeUndefined();
});

test('missing fee data remains unknown instead of displaying only the bridge fee as total', async () => {
  expect((await perpsPrepareOrder(account, draft)).estimatedFees).toBeUndefined();
});

test('a close fee lookup transport failure cannot block exiting', async () => {
  jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
  jest.mocked(perpsEstimatePosition).mockRejectedValue(new Error('Network unavailable'));
  const quote = await perpsPrepareOrder(account, { ...draft, editing: true, close: true });
  expect(quote.kind).toBe('close');
  expect(quote.estimatedFees).toBeUndefined();
});

test('balance withdrawal and open use the wallet and block reviewed trading', async () => {
  const sent = new Deferred<{ address: string; status: string; rawResponse: Record<string, unknown> }>();
  const started = new Deferred();
  jest.mocked(executePerpsWithdrawMargin).mockImplementationOnce(() => {
    started.resolve();
    return sent.promise;
  });
  const first = perpsWithdrawMargin(account, 'token', '10.2');
  await started.promise;
  await expect(perpsWithdrawMargin(account, 'token', '10.2')).rejects.toThrow('PerpsOperationPending');
  await expect(perpsOpenFromBalance(account, 'token', {
    assetId: asset.id, side: 'long', amount: '50', leverage: 10, isCross: false,
  })).rejects.toThrow('PerpsOperationPending');
  const quote = await perpsPrepareOrder(account, draft);
  await expect(perpsExecuteReviewedOrder(account, 'token', quote.id, `during-withdrawal-${serial}`))
    .rejects.toThrow('PerpsOperationPending');
  expect(executePerpsOpenPosition).not.toHaveBeenCalled();
  expect(executePerpsOpenFromBalance).not.toHaveBeenCalled();
  sent.resolve({ address: WALLET, status: 'ok', rawResponse: {} });
  expect(await first).toMatchObject({ status: 'ok' });
  expect(executePerpsWithdrawMargin).toHaveBeenCalledWith(account, 'token', {
    chain: 'hyperliquid', address: WALLET, amount: '10.2', buildState: withdrawalState,
  });

  jest.mocked(executePerpsWithdrawMargin).mockResolvedValueOnce({
    address: WALLET, status: 'ok', rawResponse: {},
  });
  expect(await perpsWithdrawMargin(account, 'token', '4')).toMatchObject({ status: 'ok' });
  expect(executePerpsWithdrawMargin).toHaveBeenCalledWith(account, 'token', {
    chain: 'hyperliquid', address: WALLET, amount: '4', buildState: withdrawalState,
  });
  jest.mocked(executePerpsOpenFromBalance).mockResolvedValueOnce({
    address: WALLET, status: 'filled', rawResponse: {},
  });
  expect(await perpsOpenFromBalance(account, 'token', {
    assetId: asset.id, side: 'short', amount: '25', leverage: 3, isCross: true,
  })).toMatchObject({ status: 'filled' });
  expect(executePerpsOpenFromBalance).toHaveBeenCalledWith(account, 'token', {
    chain: 'hyperliquid', address: WALLET, asset: asset.id, side: 'short', amount: '25',
    leverage: 3, isCross: true,
  });
});

test('view accounts cannot deposit, withdraw, or open from the perps balance', async () => {
  jest.mocked(fetchStoredChainAccount).mockResolvedValue({
    type: 'view', byChain: { arbitrum: { address: WALLET } },
  } as any);
  await expect(perpsWithdrawMargin(account, 'token', '10.2')).rejects.toThrow('PerpsUnsupportedAccount');
  await expect(perpsOpenFromBalance(account, 'token', {
    assetId: asset.id, side: 'long', amount: '50', leverage: 10, isCross: false,
  })).rejects.toThrow('PerpsUnsupportedAccount');
  expect(submitPerpsUnifiedBalanceDeposit).not.toHaveBeenCalled();
  expect(executePerpsWithdrawMargin).not.toHaveBeenCalled();
  expect(executePerpsOpenFromBalance).not.toHaveBeenCalled();
});

describe('balance funding', () => {
  const balanceDraft = { ...draft, funding: 'balance' as const, slippage: 0.02 };
  const nativeFees = { exchange: '0.225', service: '0.44', trading: '0.665', bridge: '0', total: '0.665' };

  function balanceState(positions: unknown[] = [], spendableUsdcByDex: Record<string, string> = { '': '100' }) {
    const { hyperliquid } = state(positions).positionsByChain;
    return { positionsByChain: { hyperliquid: { ...hyperliquid, spendableUsdcByDex } } };
  }

  beforeEach(() => {
    jest.mocked(perpsGetPositions).mockResolvedValue(balanceState() as any);
  });

  test('a wallet-funded Review retries transient registration failures without blocking the order', async () => {
    const headers = jest.spyOn(backend, 'getBackendHeaders').mockReturnValue({});
    jest.useFakeTimers();
    jest.mocked(fetchWithRetry).mockImplementation(jest.requireActual('../../util/fetch').fetchWithRetry);
    const originalFetch = globalThis.fetch;
    const response = (status: number) => ({
      status, ok: status === 200,
      headers: { get: () => undefined },
      json: () => Promise.resolve({ ok: status === 200 }),
    });
    const post = jest.fn().mockResolvedValueOnce(response(403))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(response(503)).mockResolvedValue(response(200));
    globalThis.fetch = post;
    try {
      await perpsPrepareOrder(account, draft);
      setBackendConfigCache({
        country: 'DE', isLimited: false, isUpdateRequired: false, now: 0,
        enabledFeatures: ['futures', 'perpsWalletRegistration'],
      });
      await perpsPreviewOrder(account, draft);
      await perpsPrepareOrder(account, balanceDraft);
      await jest.advanceTimersByTimeAsync(0);
      expect(post).not.toHaveBeenCalled();

      await perpsPrepareOrder(account, draft);
      await jest.advanceTimersByTimeAsync(2_000);
      expect(post).toHaveBeenCalledTimes(1);
      expect(String(post.mock.calls[0][0])).toMatch(/\/perps\/registerWallet$/);
      expect(post.mock.calls[0][1]).toMatchObject({ method: 'POST', body: JSON.stringify({ address: WALLET }) });

      await perpsPrepareOrder(account, draft);
      await jest.advanceTimersByTimeAsync(4_000);
      expect(post).toHaveBeenCalledTimes(4);
      await perpsPrepareOrder(account, draft);
      await jest.advanceTimersByTimeAsync(0);
      expect(post).toHaveBeenCalledTimes(4);
    } finally {
      globalThis.fetch = originalFetch;
      jest.useRealTimers();
      headers.mockRestore();
      destroyPerpsTrading();
    }
  });

  test('a late registration failure leaves the next SDK session registered', async () => {
    const headers = jest.spyOn(backend, 'getBackendHeaders').mockReturnValue({});
    setBackendConfigCache({
      country: 'DE', isLimited: false, isUpdateRequired: false, now: 0,
      enabledFeatures: ['futures', 'perpsWalletRegistration'],
    });
    const pending = new Deferred<Response>();
    const post = jest.mocked(fetchWithRetry).mockReturnValueOnce(pending.promise)
      .mockResolvedValue({ json: () => Promise.resolve({ ok: true }) } as Response);
    try {
      await perpsPrepareOrder(account, draft);
      await perpsPrepareOrder(account, draft);
      expect(post).toHaveBeenCalledTimes(1);

      destroyPerpsTrading();
      expect(post.mock.calls[0][1]?.signal?.aborted).toBe(true);
      initPerpsTrading(onUpdate);
      await perpsPrepareOrder(account, draft);
      pending.reject(new Error('Offline'));
      await pending.promise.catch(() => undefined);
      await perpsPrepareOrder(account, draft);
      expect(post).toHaveBeenCalledTimes(2);
    } finally {
      headers.mockRestore();
      destroyPerpsTrading();
    }
  });

  test('an open posts the whole amount from the balance without bridge, network fee or wallet read', async () => {
    jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset], {
      limitsByChain: { hyperliquid: { ...hyperliquidLimits, minOpenDepositUsdc: '60.2' } },
    }) as any);
    const expected = {
      kind: 'open', funding: 'balance', paymentAmount: '50', bridgeFee: '0', collateral: '50', orderSize: '0.005',
      openFromBalance: { chain: 'hyperliquid', address: WALLET, asset: asset.id, side: 'long', amount: '50',
        leverage: 10, isCross: false, slippage: 0.045 },
      fundingRequirements: { requiredUsdc: '0', requiredEth: '0', requiredEthUsd: '0', usdcBalance: '100',
        availableCollateral: '98.619329', ethBalance: '0', needsUsdc: false, needsEth: false },
    };
    expect(await perpsPreviewOrder(account, balanceDraft)).toMatchObject(expected);
    const quote = await perpsPrepareOrder(account, balanceDraft);
    expect(quote).toMatchObject(expected);
    expect(quote.open).toBeUndefined();
    expect(quote.estimatedNetworkFeeEth).toBeUndefined();
    expect(perpsEstimatePosition).toHaveBeenLastCalledWith({
      chain: 'hyperliquid', address: WALLET, asset: asset.id, side: 'long', depositAmount: '50', leverage: 10,
      fundingSource: 'balance', price: '100000',
    });
    expect(chains.arbitrum.getWalletAssets).not.toHaveBeenCalled();
    expect(chains.arbitrum.estimatePerpsDepositNetworkFee).not.toHaveBeenCalled();
    await expect(perpsPrepareOrder(account, draft)).rejects.toThrow('PerpsAmountTooSmall');
  });

  test('a balance quote shows the margin its order posts but no deposit left free', async () => {
    jest.mocked(perpsEstimatePosition).mockResolvedValue({
      size: '0.0049', orderValue: '490', marginRequired: '49', liquidationPrice: '90501', estimatedFees: nativeFees,
    });
    const quote = await perpsPrepareOrder(account, balanceDraft);
    expect(quote).toMatchObject({ estimatedCollateral: '49', estimatedFees: nativeFees });
    expect(quote.estimatedRemainingCollateral).toBeUndefined();
  });

  test('a balance quote charges the balance its margin and estimated trading fee', async () => {
    jest.mocked(perpsEstimatePosition).mockResolvedValue({
      size: '0.0049', orderValue: '490', marginRequired: '49', liquidationPrice: '90501', estimatedFees: nativeFees,
    });
    const quote = await perpsPrepareOrder(account, balanceDraft);
    expect(quote).toMatchObject({ paymentAmount: '50', estimatedBalanceCharge: '50.665' });
  });

  test('funding requirements and leverage previews of a balance draft read no wallet balance', async () => {
    expect(await perpsGetFundingRequirements(account, { ...balanceDraft, amount: '' })).toMatchObject({
      usdcBalance: '100', availableCollateral: '98.619329', needsUsdc: false, needsEth: false,
    });
    expect(await perpsGetLeverageEstimate(account, balanceDraft))
      .toEqual({ leverage: 10, liquidationPrice: '90501' });
    expect(perpsEstimatePosition).toHaveBeenCalledWith(expect.objectContaining({
      depositAmount: '50', fundingSource: 'balance',
    }));
    expect(chains.arbitrum.getWalletAssets).not.toHaveBeenCalled();
    expect(chains.arbitrum.estimatePerpsDepositNetworkFee).not.toHaveBeenCalled();
  });

  test('wallet funding keeps its bridge deposit and sends no funding source', async () => {
    const quote = await perpsPrepareOrder(account, draft);
    expect(quote).toMatchObject({ paymentAmount: '50.2', bridgeFee: '0.2', open: { depositAmount: '50.2' } });
    expect(quote.funding).toBeUndefined();
    expect(quote.openFromBalance).toBeUndefined();
    expect(quote.estimatedBalanceCharge).toBeUndefined();
    expect(perpsEstimatePosition)
      .toHaveBeenCalledWith(expect.not.objectContaining({ fundingSource: expect.anything() }));
    expect(chains.arbitrum.getWalletAssets).toHaveBeenCalledTimes(1);
  });

  test('100% fills the most the balance funds after trading fees and passes review', async () => {
    const quote = await perpsPrepareOrder(account, { ...balanceDraft, fraction: 100 });
    expect(quote).toMatchObject({ inputAmount: '98.619329', paymentAmount: '98.619329' });
    const estimate = jest.mocked(perpsEstimatePosition).getMockImplementation()!;
    jest.mocked(perpsEstimatePosition).mockImplementation(async (request) => ({
      ...await estimate(request), estimatedFees: { trading: '1.3116', total: '1.3116' },
    }));
    await expect(perpsPrepareOrder(account, { ...balanceDraft, fraction: 100 })).resolves.toMatchObject({
      paymentAmount: '98.619329',
    });
  });

  test.each([
    ['the estimated trading fee', nativeFees, '50.664999', '50.665'],
    ['the fee headroom without a fee estimate', undefined, '50.699999', '50.7'],
  ])('review refuses a margin the balance cannot cover with %s', async (_, estimatedFees, short, enough) => {
    const estimate = jest.mocked(perpsEstimatePosition).getMockImplementation()!;
    jest.mocked(perpsEstimatePosition).mockImplementation(async (request) => ({
      ...await estimate(request), estimatedFees,
    }));
    jest.mocked(perpsGetPositions).mockResolvedValue(balanceState([], { '': short }) as any);
    await expect(perpsPreviewOrder(account, balanceDraft)).rejects.toThrow('PerpsInsufficientBalance');
    await expect(perpsPrepareOrder(account, balanceDraft)).rejects.toThrow('PerpsInsufficientBalance');
    jest.mocked(perpsGetPositions).mockResolvedValue(balanceState([], { '': enough }) as any);
    await expect(perpsPrepareOrder(account, balanceDraft)).resolves.toMatchObject({ funding: 'balance' });
  });

  test('a book without a spendable figure funds nothing', async () => {
    jest.mocked(perpsGetPositions).mockResolvedValue(state() as any);
    await expect(perpsPrepareOrder(account, balanceDraft)).rejects.toThrow('PerpsInsufficientBalance');
    expect(await perpsGetFundingRequirements(account, balanceDraft))
      .toMatchObject({ usdcBalance: '0', availableCollateral: '0', needsUsdc: false });
  });

  test('an increase takes its margin from the balance below the bridge deposit minimum', async () => {
    jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset], {
      limitsByChain: { hyperliquid: { ...hyperliquidLimits, minIncreaseDepositUsdc: '30.2' } },
    }) as any);
    jest.mocked(perpsGetPositions).mockResolvedValue(balanceState([position]) as any);
    const quote = await perpsPrepareOrder(account, { ...balanceDraft, editing: true, amount: '120' });
    expect(quote).toMatchObject({
      kind: 'increase', funding: 'balance', paymentAmount: '20', bridgeFee: '0', orderSize: '0.002',
      modify: { depositAmount: '20', reduceOnly: false, fundingSource: 'balance' },
    });
    expect(quote.estimatedNetworkFeeEth).toBeUndefined();
    expect(perpsEstimatePosition).toHaveBeenLastCalledWith(expect.objectContaining({
      depositAmount: '20', reduceOnly: false, fundingSource: 'balance',
    }));
  });

  test('a leverage change pays the estimated margin from the balance', async () => {
    jest.mocked(perpsGetPositions).mockResolvedValue(balanceState([position]) as any);
    const fees = { exchange: '0', service: '0', trading: '0', bridge: '0', total: '0' };
    jest.mocked(perpsEstimateModifyPosition)
      .mockResolvedValue({ depositAmount: '0', marginAmount: '100', estimatedFees: fees });
    const leverageDraft = { ...balanceDraft, editing: true, leverageOnly: true, amount: '100', leverage: 5 };
    const quote = await perpsPrepareOrder(account, leverageDraft);
    expect(quote).toMatchObject({
      kind: 'leverage', funding: 'balance', paymentAmount: '100', bridgeFee: '0', collateral: '200',
      estimatedFees: fees, modify: { leverage: 5, fundingSource: 'balance' },
    });
    expect(quote.modify?.depositAmount).toBeUndefined();
    expect(quote.estimatedNetworkFeeEth).toBeUndefined();
    expect(perpsEstimateModifyPosition).toHaveBeenCalledWith({
      chain: 'hyperliquid', address: WALLET, asset: asset.id, leverage: 5, fundingSource: 'balance',
      buildState: { abstractionMode: 'unifiedAccount', position: buildPosition },
    });
    expect(perpsEstimatePosition).toHaveBeenLastCalledWith(expect.objectContaining({
      fundingSource: 'balance', leverage: 5, marginAmount: quote.paymentAmount,
    }));
    expect(perpsEstimatePosition).toHaveBeenLastCalledWith(expect.not.objectContaining({
      depositAmount: expect.anything(),
    }));
    jest.mocked(perpsGetPositions).mockResolvedValue(balanceState([position], { '': '99.999999' }) as any);
    await expect(perpsPrepareOrder(account, leverageDraft)).rejects.toThrow('PerpsInsufficientBalance');
  });

  test.each([{ amount: '75' }, { amount: '0', close: true }])(
    'a reduction ignores balance funding: %j', async (change) => {
      jest.mocked(perpsGetPositions).mockResolvedValue(balanceState([position]) as any);
      const quote = await perpsPrepareOrder(account, { ...balanceDraft, editing: true, ...change });
      expect(quote).toMatchObject({ kind: change.close ? 'close' : 'reduce', bridgeFee: '0.2', paymentAmount: '0' });
      expect(quote.funding).toBeUndefined();
      expect(quote.modify?.fundingSource).toBeUndefined();
      expect(perpsEstimatePosition)
        .toHaveBeenCalledWith(expect.not.objectContaining({ fundingSource: expect.anything() }));
    },
  );

  test('an open executes from the balance without a deposit stage', async () => {
    const quote = await perpsPrepareOrder(account, balanceDraft);
    jest.mocked(executePerpsOpenPositionFromBalance).mockImplementationOnce((_a, _t, _r, hooks) => {
      hooks.validateBuild?.({
        marketReferencePrice: '100000', updateLeverage: { action: { asset: 0, leverage: 10, isCross: false } } as any,
        action: { orders: [{ a: 0, b: true, r: false, s: '0.005', p: '102000', t: { limit: { tif: 'Ioc' } } }] },
      });
      hooks.onSubmitting?.();
      return Promise.resolve({ address: WALLET, rawResponse: {}, status: 'filled', oid: 9, filledSize: '0.005' });
    });
    const id = `balance-open-${++serial}`;
    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, id))
      .toMatchObject({ state: 'completed', stage: 'finished', orderId: 9 });
    expect(executePerpsOpenPositionFromBalance).toHaveBeenCalledWith(account, 'token', {
      chain: 'hyperliquid', address: WALLET, asset: asset.id, side: 'long', amount: '50', leverage: 10,
      isCross: false, price: '100000', slippage: 0.02, needsBuilderApproval: false,
      buildState: { intentId: id, abstractionMode: 'unifiedAccount', spendableUsdc: '100' },
    }, expect.any(Object));
    expect(executePerpsOpenPosition).not.toHaveBeenCalled();
    expect(onUpdate.mock.calls[0][0].operation).toMatchObject({ id, state: 'running', stage: 'trade' });
    expect(onUpdate.mock.calls.map(([update]) => update.operation.stage)).not.toContain('deposit');
  });

  test('a build carrying a deposit is refused before a balance open is signed', async () => {
    const quote = await perpsPrepareOrder(account, balanceDraft);
    jest.mocked(executePerpsOpenPositionFromBalance).mockImplementationOnce((_a, _t, _r, hooks) => {
      hooks.validateBuild?.({
        marketReferencePrice: '100000', updateLeverage: { action: { asset: 0, leverage: 10, isCross: false } } as any,
        action: { orders: [{ a: 0, b: true, r: false, s: '0.005', p: '102000', t: { limit: { tif: 'Ioc' } } }] },
        deposit: { ...depositFixture, requiresPermitSignature: true as const },
      });
      return Promise.resolve({ address: WALLET, rawResponse: {}, status: 'filled' });
    });
    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `balance-deposit-${++serial}`))
      .toMatchObject({ state: 'failed', error: 'PerpsReviewChanged' });
  });

  test.each(['increase', 'leverage'] as const)('a balance %s executes its reviewed modify request', async (kind) => {
    jest.mocked(perpsGetPositions).mockResolvedValue(balanceState([position]) as any);
    jest.mocked(perpsEstimateModifyPosition).mockResolvedValue({ depositAmount: '0', marginAmount: '100' });
    const quote = await perpsPrepareOrder(account, kind === 'increase'
      ? { ...balanceDraft, editing: true, amount: '120' }
      : { ...balanceDraft, editing: true, leverageOnly: true, amount: '100', leverage: 5 });
    jest.mocked(executePerpsModifyPosition).mockImplementationOnce((_a, _t, _r, hooks) => {
      hooks.onSubmitting?.();
      return Promise.resolve({ address: WALLET, rawResponse: {}, status: kind === 'increase' ? 'filled' : 'ok' });
    });
    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `balance-${kind}-${++serial}`))
      .toMatchObject({ state: 'completed', stage: 'finished' });
    expect(executePerpsModifyPosition).toHaveBeenCalledWith(account, 'token', quote.modify, expect.any(Object),
      kind === 'leverage' ? '100' : undefined);
    expect(quote.modify).toMatchObject({ fundingSource: 'balance' });
  });

  test.each(['increase', 'leverage'] as const)('a balance %s refused as outdated fails', async (kind) => {
    jest.mocked(perpsGetPositions).mockResolvedValue(balanceState([position]) as any);
    jest.mocked(perpsEstimateModifyPosition).mockResolvedValue({ depositAmount: '0', marginAmount: '100' });
    const quote = await perpsPrepareOrder(account, kind === 'increase'
      ? { ...balanceDraft, editing: true, amount: '120' }
      : { ...balanceDraft, editing: true, leverageOnly: true, amount: '100', leverage: 5 });
    jest.mocked(executePerpsModifyPosition).mockImplementationOnce((_a, _t, _r, hooks) => {
      hooks.onSubmitting?.();
      return Promise.reject(new ApiServerError('PerpsReviewChanged', 400));
    });
    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `balance-outdated-${++serial}`))
      .toMatchObject({ kind, state: 'failed', stage: 'finished', error: 'PerpsReviewChanged' });
  });

  describe('an order the backend has not answered for', () => {
    const ACTIVITY_ID = 'balance-1';
    const filled = { activityStatus: 'completed', status: 'filled', oid: 88, filledSize: '0.005' } as const;
    let checks: Deferred<void>[];

    beforeEach(() => {
      checks = [];
      jest.mocked(fetchMaybeStoredAccount).mockResolvedValue({
        type: 'mnemonic', byChain: { arbitrum: { address: WALLET } },
      } as any);
      jest.mocked(focusAwareDelay).mockImplementation(() => {
        const check = new Deferred<void>();
        checks.push(check);
        return check.promise;
      });
      jest.mocked(perpsCheckActivityStatus).mockResolvedValue({ activityStatus: 'pending' });
    });

    afterEach(() => {
      jest.restoreAllMocks();
      destroyPerpsTrading();
      initPerpsTrading(onUpdate);
      jest.mocked(focusAwareDelay).mockImplementation(() => Promise.resolve());
    });

    // Runs the next status check of the followed order
    async function runNextCheck() {
      checks.shift()!.resolve();
      await new Promise(process.nextTick);
      await new Promise(process.nextTick);
    }

    async function sendOrder(error: Error) {
      const quote = await perpsPrepareOrder(account, balanceDraft);
      jest.mocked(executePerpsOpenPositionFromBalance).mockImplementationOnce((_a, _t, _r, hooks) => {
        hooks.validateBuild?.({
          activityId: ACTIVITY_ID,
          marketReferencePrice: '100000', updateLeverage: { action: { asset: 0, leverage: 10, isCross: false } } as any,
          action: { orders: [{ a: 0, b: true, r: false, s: '0.005', p: '102000', t: { limit: { tif: 'Ioc' } } }] },
        });
        hooks.onSubmitting?.();
        return Promise.reject(error);
      });
      return perpsExecuteReviewedOrder(account, 'token', quote.id, `balance-lost-${++serial}`);
    }

    async function sendAnotherOrder() {
      const quote = await perpsPrepareOrder(account, balanceDraft);
      jest.mocked(executePerpsOpenPositionFromBalance).mockResolvedValueOnce({
        address: WALLET, rawResponse: {}, status: 'filled',
      });
      return perpsExecuteReviewedOrder(account, 'token', quote.id, `balance-next-${++serial}`);
    }

    test.each([
      ['a lost connection', new Error('Connection lost')],
      ['a server error', new ApiServerError('Internal error', 500)],
      ['a gateway timeout', new ApiServerError('Gateway timeout', 504)],
      ['a rate limit', new ApiServerError('Too many requests', 429)],
    ])('holds the next order after %s until the first one is known to fill', async (_name, error) => {
      const sent = await sendOrder(error);
      expect(sent).toMatchObject({ state: 'running', stage: 'trade', canOpenOtherMarkets: true });
      expect(sent.error).toBeUndefined();

      await runNextCheck();
      await expect(sendAnotherOrder()).rejects.toThrow('PerpsOperationPending');

      jest.mocked(perpsCheckActivityStatus).mockResolvedValue(filled);
      await runNextCheck();
      expect(perpsCheckActivityStatus).toHaveBeenLastCalledWith(WALLET, ACTIVITY_ID);
      expect(onUpdate).toHaveBeenLastCalledWith({
        type: 'perpsOperationUpdated',
        operation: expect.objectContaining({ id: sent.id, state: 'completed', orderId: 88, filledSize: '0.005' }),
      });
      expect(executePerpsOpenPositionFromBalance).toHaveBeenCalledTimes(1);
      expect(await sendAnotherOrder()).toMatchObject({ state: 'completed' });
    });

    test('fails with the reason the backend reports later', async () => {
      const sent = await sendOrder(new Error('Connection lost'));
      jest.mocked(perpsCheckActivityStatus).mockResolvedValue({
        activityStatus: 'failed', status: 'error: Insufficient margin to place order. asset=0',
      });
      await runNextCheck();
      expect(onUpdate).toHaveBeenLastCalledWith({
        type: 'perpsOperationUpdated',
        operation: expect.objectContaining({ id: sent.id, state: 'failed', error: 'PerpsInsufficientMargin' }),
      });
    });

    test.each([
      ['PerpsRegionCloseOnly', 403], ['PerpsRegionRestricted', 403], ['PerpsReviewChanged', 400],
    ])(
      'an order refused with %s fails and leaves the whole balance to the next one', async (code, status) => {
        expect(await sendOrder(new ApiServerError(code, status)))
          .toMatchObject({ state: 'failed', stage: 'finished', error: code, reservedBalance: undefined });
        expect(checks).toHaveLength(0);
        expect(await sendAnotherOrder()).toMatchObject({ state: 'completed' });
        expect(executePerpsOpenPositionFromBalance).toHaveBeenLastCalledWith(
          account, 'token',
          expect.objectContaining({ buildState: expect.objectContaining({ spendableUsdc: '100' }) }),
          expect.anything(),
        );
      },
    );

    test.each([
      ['Bad request', 400], ['Access denied', 403],
    ])('a request refused with %s leaves the next order free, also when checked again', async (message, status) => {
      const refused = await sendOrder(new ApiServerError(message, status));
      expect(refused).toMatchObject({ state: 'unknown' });
      expect(await perpsReconcileOperation(account, refused)).toMatchObject({ state: 'unknown' });
      // As the next session reads it, whose memory has no such order
      expect(await perpsReconcileOperation(account, { ...refused, id: `${refused.id}-restored` }))
        .toMatchObject({ state: 'unknown' });
      expect(checks).toHaveLength(0);
      expect(await sendAnotherOrder()).toMatchObject({ state: 'completed' });
    });

    test('leaves unknown an order that ended without a fill or a reason', async () => {
      const sent = await sendOrder(new Error('Connection lost'));
      jest.mocked(perpsCheckActivityStatus).mockResolvedValue({ activityStatus: 'failed' });
      await runNextCheck();
      expect(onUpdate).toHaveBeenLastCalledWith({
        type: 'perpsOperationUpdated', operation: expect.objectContaining({ id: sent.id, state: 'unknown' }),
      });
    });

    test('restores a pending order saved as unknown without an error, even the next day', async () => {
      const restored = await perpsReconcileOperation(account, {
        ...savedOperation('unknown'), kind: 'open', stage: 'trade', activityId: ACTIVITY_ID,
        createdAt: Date.now() - 86_400_000, reservedBalance: '60',
      });
      expect(restored).toMatchObject({ state: 'running', reservedBalance: '60' });
      await expect(sendAnotherOrder()).rejects.toThrow('PerpsOperationPending');
      jest.mocked(perpsCheckActivityStatus).mockResolvedValue(filled);
      await runNextCheck();
      expect(await sendAnotherOrder()).toMatchObject({ state: 'completed' });
    });

    test('keeps the fill when a slower check of the same order fails', async () => {
      const saved: ApiPerpsOperation = {
        ...savedOperation('unknown'), kind: 'open', stage: 'trade', activityId: ACTIVITY_ID,
        createdAt: Date.now() - 86_400_000, error: 'PerpsReviewChanged',
      };
      await perpsReconcileOperation(account, saved);
      const slow = new Deferred<never>();
      jest.mocked(perpsCheckActivityStatus).mockReturnValueOnce(slow.promise).mockResolvedValueOnce(filled);
      const slowCheck = perpsReconcileOperation(account, saved);
      expect(await perpsReconcileOperation(account, saved)).toMatchObject({ state: 'completed' });
      slow.reject(new Error('Connection lost'));
      expect(await slowCheck).toMatchObject({ state: 'completed', orderId: 88 });
    });

    test.each([
      ['still placing', () => Promise.resolve({ activityStatus: 'pending' } as const)],
      ['unable to answer', () => Promise.reject(new Error('Connection lost'))],
    ])('holds funds past five minutes while the server is %s', async (_name, readStatus) => {
      jest.mocked(perpsCheckActivityStatus).mockImplementation(readStatus);
      const sent = await sendOrder(new Error('Connection lost'));
      jest.spyOn(Date, 'now').mockReturnValue(sent.createdAt + 5 * 60_000);
      await runNextCheck();
      await expect(sendAnotherOrder()).rejects.toThrow('PerpsOperationPending');
      jest.mocked(perpsCheckActivityStatus).mockResolvedValue(filled);
      await runNextCheck();
      expect(await sendAnotherOrder()).toMatchObject({ state: 'completed' });
    });

    test('releases an expired build the server never started', async () => {
      const sent = await sendOrder(new Error('Connection lost'));
      jest.mocked(perpsCheckActivityStatus).mockResolvedValue({ activityStatus: 'inited' });
      jest.spyOn(Date, 'now').mockReturnValue(sent.createdAt + 5 * 60_000);
      await runNextCheck();
      expect(await sendAnotherOrder()).toMatchObject({ state: 'completed' });
    });

    test.each(['ok', 'accepted'])('holds the same market after %s without a fill', async (status) => {
      const quote = await perpsPrepareOrder(account, balanceDraft);
      jest.mocked(executePerpsOpenPositionFromBalance).mockImplementationOnce((_a, _t, _r, hooks) => {
        hooks.validateBuild?.({
          activityId: ACTIVITY_ID,
          marketReferencePrice: '100000', updateLeverage: { action: { asset: 0, leverage: 10, isCross: false } } as any,
          action: { orders: [{ a: 0, b: true, r: false, s: '0.005', p: '102000', t: { limit: { tif: 'Ioc' } } }] },
        });
        hooks.onSubmitting?.();
        return Promise.resolve({ address: WALLET, rawResponse: {}, status });
      });
      expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `balance-lost-${++serial}`))
        .toMatchObject({ state: 'running' });
      await expect(sendAnotherOrder()).rejects.toThrow('PerpsOperationPending');
    });

    test('goes on following the order while the client is closed', async () => {
      const sent = await sendOrder(new Error('Connection lost'));
      destroyPerpsTrading();
      await runNextCheck();
      initPerpsTrading(onUpdate);
      expect(await perpsReconcileOperation(account, sent)).toMatchObject({ state: 'running' });
      expect(checks).toHaveLength(1);

      jest.mocked(perpsCheckActivityStatus).mockResolvedValue(filled);
      await runNextCheck();
      expect(onUpdate).toHaveBeenLastCalledWith({
        type: 'perpsOperationUpdated', operation: expect.objectContaining({ id: sent.id, state: 'completed' }),
      });
      expect(await sendAnotherOrder()).toMatchObject({ state: 'completed' });
    });

    test.each([
      ['close', false, 'hyperliquid:hl:ETH', true],
      ['close', true, 'hyperliquid:hl:ETH', false],
      ['reduce', undefined, 'hyperliquid:hl:ETH', false],
      ['increase', undefined, 'hyperliquid:hl:ETH', false],
      ['close', false, asset.id, false],
    ] as const)('a %s (to the wallet: %s) while an order on %s is held passes: %s', async (
      kind, withdrawToWallet, heldAssetId, isAllowed,
    ) => {
      const held = await perpsReconcileOperation(account, {
        ...savedOperation('running'), assetId: heldAssetId, kind: 'open', stage: 'trade', activityId: ACTIVITY_ID,
        createdAt: Date.now(),
      });
      expect(held).toMatchObject({ state: 'running', canCloseOtherMarkets: true });

      jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
      const quote = await perpsPrepareOrder(account, {
        ...draft, editing: true, close: kind === 'close', withdrawToWallet,
        ...(kind === 'increase' && { amount: '120' }),
      });
      expect(quote.kind).toBe(kind);

      jest.mocked(executePerpsClosePosition).mockResolvedValue(undefined);
      jest.mocked(executePerpsModifyPosition).mockResolvedValue({ address: WALLET, rawResponse: {}, status: 'filled' });
      const executed = perpsExecuteReviewedOrder(account, 'token', quote.id, `other-${++serial}`);
      await (isAllowed
        ? expect(executed).resolves.toMatchObject({ state: 'completed' })
        : expect(executed).rejects.toThrow('PerpsOperationPending'));
    });

    test.each([
      ['40', 'completed'], ['60', 'failed'],
    ])('reserves %s USDC on ETH before spending 50 of 100 on BTC', async (reservedBalance, expected) => {
      const quote = await perpsPrepareOrder(account, balanceDraft);
      const held = await perpsReconcileOperation(account, {
        ...savedOperation('running'), assetId: 'hyperliquid:hl:ETH', kind: 'open', stage: 'trade',
        activityId: ACTIVITY_ID, createdAt: Date.now(), reservedBalance,
      });
      expect(held.canOpenOtherMarkets).toBe(true);
      const available = reservedBalance === '40' ? '60' : '40';
      expect((await perpsGetSnapshot(account)).spendableUsdcByDex).toEqual({ '': available });
      if (expected === 'failed') {
        jest.mocked(perpsQuoteOpenBudget).mockResolvedValueOnce({
          depositAmount: '50', orderMargin: '47.846', minimumCredit: '10.5',
        });
        await expect(perpsPreviewOpen(account, { ...balanceDraft, amountIncludesFees: true }))
          .rejects.toThrow('PerpsInsufficientBalance');
      }
      jest.mocked(executePerpsOpenPositionFromBalance).mockResolvedValueOnce({
        address: WALLET, rawResponse: {}, status: 'filled',
      });
      const result = await perpsExecuteReviewedOrder(account, 'token', quote.id, `reserved-${++serial}`);
      expect(result.state).toBe(expected);
      if (expected === 'failed') {
        expect(result.error).toBe('PerpsInsufficientBalance');
        await expect(perpsPrepareOrder(account, balanceDraft)).rejects.toThrow('PerpsInsufficientBalance');
        expect(executePerpsOpenPositionFromBalance).not.toHaveBeenCalled();
      }
    });

    test('an increase uses the unreserved balance on another market', async () => {
      await perpsReconcileOperation(account, {
        ...savedOperation('running'), assetId: 'hyperliquid:hl:ETH', kind: 'open', stage: 'trade',
        activityId: ACTIVITY_ID, createdAt: Date.now(), reservedBalance: '40',
      });
      jest.mocked(perpsGetPositions).mockResolvedValue(balanceState([position]) as any);
      const quote = await perpsPrepareOrder(account, { ...balanceDraft, editing: true, amount: '120' });
      expect(quote.kind).toBe('increase');
      jest.mocked(executePerpsModifyPosition).mockResolvedValue({ address: WALLET, rawResponse: {}, status: 'filled' });
      await expect(perpsExecuteReviewedOrder(account, 'token', quote.id, `increase-${++serial}`))
        .resolves.toMatchObject({ state: 'completed' });
    });

    test('a close on another market waits while the reply to an order is still awaited', async () => {
      const eth = { ...asset, id: 'hyperliquid:hl:ETH', index: 1, name: 'ETH', symbol: 'ETH', wireAssetIndex: 1 };
      jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset, eth]) as any);
      jest.mocked(perpsGetPositions).mockResolvedValue(balanceState([position]) as any);
      const closing = await perpsPrepareOrder(account, {
        ...draft, editing: true, close: true, withdrawToWallet: false,
      });
      const opening = await perpsPrepareOrder(account, { ...balanceDraft, assetId: eth.id });
      const reply = new Deferred<any>();
      jest.mocked(executePerpsOpenPositionFromBalance).mockReturnValueOnce(reply.promise);
      const opened = perpsExecuteReviewedOrder(account, 'token', opening.id, `sending-${++serial}`);

      await expect(perpsExecuteReviewedOrder(account, 'token', closing.id, `other-${++serial}`))
        .rejects.toThrow('PerpsOperationPending');

      reply.resolve({ address: WALLET, rawResponse: {}, status: 'filled' });
      expect(await opened).toMatchObject({ state: 'completed' });
    });

    test.each(['removed', 'replaced'])('stops following once the wallet is %s', async (change) => {
      await sendOrder(new Error('Connection lost'));
      jest.mocked(onUpdate).mockClear();
      jest.mocked(fetchMaybeStoredAccount).mockRejectedValueOnce(new Error('Storage unavailable'));
      await runNextCheck();
      expect(checks).toHaveLength(1);
      jest.mocked(fetchMaybeStoredAccount).mockResolvedValue(change === 'removed' ? undefined : {
        type: 'mnemonic', byChain: { arbitrum: { address: '0x00000000000000000000000000000000000000b2' } },
      } as any);
      await runNextCheck();
      expect(perpsCheckActivityStatus).not.toHaveBeenCalled();
      expect(onUpdate).not.toHaveBeenCalled();
      expect(checks).toHaveLength(0);
    });

    test.each([
      ['open', 'running'], ['increase', 'running'], ['leverage', 'running'], ['open', 'unknown'],
    ] as const)('holds the next order after a restart with an %s saved as %s, and is followed once', async (
      kind, state,
    ) => {
      const interrupted: ApiPerpsOperation = {
        ...savedOperation(state), kind, stage: 'trade', activityId: ACTIVITY_ID, createdAt: Date.now(),
        error: state === 'unknown' ? 'PerpsExecutionUnknown' : undefined,
      };
      const restored = await Promise.all([
        perpsReconcileOperation(account, interrupted), perpsReconcileOperation(account, interrupted),
      ]);
      expect(restored.map(({ state }) => state)).toEqual(['running', 'running']);
      expect(restored[0].error).toBeUndefined();
      expect(checks).toHaveLength(1);
      await expect(sendAnotherOrder()).rejects.toThrow('PerpsOperationPending');

      jest.mocked(perpsCheckActivityStatus).mockResolvedValue(filled);
      await runNextCheck();
      expect(onUpdate).toHaveBeenLastCalledWith({
        type: 'perpsOperationUpdated',
        operation: expect.objectContaining({ id: interrupted.id, state: 'completed', orderId: 88 }),
      });
      expect(await sendAnotherOrder()).toMatchObject({ state: 'completed' });
    });
  });

  test('a rejected balance order moved no funds and fails without recovery', async () => {
    const quote = await perpsPrepareOrder(account, balanceDraft);
    jest.mocked(executePerpsOpenPositionFromBalance).mockImplementationOnce((_a, _t, _r, hooks) => {
      hooks.onSubmitting?.();
      return Promise.resolve({ address: WALLET, rawResponse: {},
        status: 'error: Insufficient margin to place order. asset=0' });
    });
    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `balance-rejected-${++serial}`))
      .toMatchObject({ state: 'failed', stage: 'finished', error: 'PerpsInsufficientMargin' });

    const next = await perpsPrepareOrder(account, balanceDraft);
    jest.mocked(executePerpsOpenPositionFromBalance).mockResolvedValueOnce({ error: 'InsufficientBalance' });
    expect(await perpsExecuteReviewedOrder(account, 'token', next.id, `balance-error-${++serial}`))
      .toMatchObject({ state: 'failed', error: 'InsufficientBalance' });
  });

  test('execution refuses a review the balance no longer covers', async () => {
    const quote = await perpsPrepareOrder(account, balanceDraft);
    jest.mocked(perpsGetPositions).mockResolvedValue(balanceState([], { '': '40' }) as any);
    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `balance-spent-${++serial}`))
      .toMatchObject({ state: 'failed', stage: 'preparing', error: 'PerpsInsufficientBalance' });
    expect(executePerpsOpenPositionFromBalance).not.toHaveBeenCalled();
  });

  test('a running balance order holds the balance lock against other balance actions', async () => {
    const quote = await perpsPrepareOrder(account, balanceDraft);
    const settled = new Deferred<void>();
    const submitted = new Deferred();
    jest.mocked(executePerpsOpenPositionFromBalance).mockImplementationOnce(async (_a, _t, _r, hooks) => {
      hooks.onSubmitting?.();
      submitted.resolve();
      await settled.promise;
      return { address: WALLET, rawResponse: {}, status: 'filled' };
    });
    const execution = perpsExecuteReviewedOrder(account, 'token', quote.id, `balance-lock-${++serial}`);
    await submitted.promise;
    await expect(perpsWithdrawMargin(account, 'token', '10.2')).rejects.toThrow('PerpsOperationPending');
    await expect(perpsOpenFromBalance(account, 'token', {
      assetId: asset.id, side: 'long', amount: '50', leverage: 10, isCross: false,
    })).rejects.toThrow('PerpsOperationPending');
    const another = await perpsPrepareOrder(account, balanceDraft);
    await expect(perpsExecuteReviewedOrder(account, 'token', another.id, `balance-second-${++serial}`))
      .rejects.toThrow('PerpsOperationPending');
    settled.resolve();
    expect(await execution).toMatchObject({ state: 'completed' });
    expect(executePerpsWithdrawMargin).not.toHaveBeenCalled();
    expect(submitPerpsUnifiedBalanceDeposit).not.toHaveBeenCalled();
    expect(executePerpsOpenFromBalance).not.toHaveBeenCalled();
    expect(executePerpsOpenPositionFromBalance).toHaveBeenCalledTimes(1);
  });

  test('a balance order waits while a balance action holds the lock', async () => {
    const quote = await perpsPrepareOrder(account, balanceDraft);
    const withdrawn = new Deferred<any>();
    jest.mocked(executePerpsWithdrawMargin).mockImplementationOnce(() => withdrawn.promise);
    const withdrawal = perpsWithdrawMargin(account, 'token', '10.2');
    while (!jest.mocked(executePerpsWithdrawMargin).mock.calls.length) await Promise.resolve();
    await expect(perpsExecuteReviewedOrder(account, 'token', quote.id, `during-withdrawal-${++serial}`))
      .rejects.toThrow('PerpsOperationPending');
    withdrawn.resolve({ address: WALLET, status: 'ok', rawResponse: {} });
    await withdrawal;
    expect(executePerpsOpenPositionFromBalance).not.toHaveBeenCalled();
  });
});

describe('balance withdrawal', () => {
  const success = { address: WALLET, status: 'success', rawResponse: {} };

  test('withdrawing Futures after review prevents a balance withdrawal', async () => {
    const review = await perpsPrepareBalanceWithdrawal(account);
    setBackendConfigCache({ country: 'DE', isLimited: false, isUpdateRequired: false, now: 0 });
    await expect(perpsExecuteBalanceWithdrawal(account, 'token', review.id, `disabled-${++serial}`))
      .rejects.toThrow('PerpsUnsupportedAccount');
    expect(executePerpsWithdrawMargin).not.toHaveBeenCalled();
  });

  function withdrawBuild(destination = WALLET, sourceDex = ''): ApiPerpsBuildBalanceWithdrawResult {
    const { action, nonce, permitData } = perpsWithdrawalFixture(destination, '99.97', sourceDex);
    return {
      address: WALLET,
      hash: '0xwithdraw',
      action,
      nonce,
      typedData: {
        domain: permitData.domain,
        types: permitData.types as ApiPerpsExchangeTypedData['types'],
        message: permitData.values,
        primaryType: 'HyperliquidTransaction:SendToEvmWithData',
      },
    };
  }

  /** Submits after the build the SDK requires, then answers with `outcome`. */
  function submitWith(
    outcome: () => Promise<{ address: string; status: string; rawResponse: Record<string, unknown> }>,
  ) {
    jest.mocked(executePerpsWithdrawMargin).mockImplementation((_a, _t, _r, hooks) => {
      hooks?.validateBuild?.(withdrawBuild());
      hooks?.onSubmitting?.();
      return outcome();
    });
  }

  function publishedStages() {
    return onUpdate.mock.calls.map(([update]) => update)
      .filter((update) => update.type === 'perpsOperationUpdated')
      .map(({ operation }) => [operation.state, operation.stage]);
  }

  beforeEach(() => {
    onUpdate.mockClear();
  });

  test('a review takes the larger source less the reserve, for the account wallet', async () => {
    jest.mocked(fetchHyperliquidWithdrawalState).mockResolvedValue({ ...withdrawalState, spotUsdcAvailable: '40' });
    const quote = await perpsPrepareBalanceWithdrawal(account);
    expect(quote).toEqual({
      id: expect.any(String),
      accountId: account,
      destination: WALLET,
      expiresAt: expect.any(Number),
      balance: '100',
      amount: '99.97',
      bridgeFee: '0.2',
      receiveAmount: '99.77',
    });
    expect(executePerpsWithdrawMargin).not.toHaveBeenCalled();
  });

  test('nothing is reviewed at or below the minimum balance', async () => {
    jest.mocked(fetchHyperliquidWithdrawalState).mockResolvedValue({
      withdrawable: '0.25', spotUsdcAvailable: '0.1', firstTransferFeeUsdc: '0',
    });
    await expect(perpsPrepareBalanceWithdrawal(account)).rejects.toThrow('PerpsNothingToWithdraw');
  });

  test('a build that sends the USDC elsewhere cannot be signed', async () => {
    const quote = await perpsPrepareBalanceWithdrawal(account);
    jest.mocked(executePerpsWithdrawMargin).mockImplementationOnce((_a, _t, _r, hooks) => {
      hooks?.validateBuild?.(withdrawBuild('0x2222222222222222222222222222222222222222'));
      return Promise.resolve(success);
    });
    expect(await perpsExecuteBalanceWithdrawal(account, 'token', quote.id, `recipient-${++serial}`))
      .toMatchObject({ state: 'failed', error: 'Withdraw destinationRecipient must match the wallet address' });
  });

  test('a view-only account cannot review a withdrawal', async () => {
    jest.mocked(fetchStoredChainAccount).mockResolvedValue({
      type: 'view', byChain: { arbitrum: { address: WALLET } },
    } as any);
    await expect(perpsPrepareBalanceWithdrawal(account)).rejects.toThrow('PerpsUnsupportedAccount');
    expect(fetchHyperliquidWithdrawalState).not.toHaveBeenCalled();
  });

  test('a confirmed withdrawal is tracked, sent once and refreshes the account', async () => {
    const quote = await perpsPrepareBalanceWithdrawal(account);
    const id = `withdraw-${++serial}`;
    submitWith(() => Promise.resolve(success));
    const refreshBalance = jest.fn();
    const removeRefresh = balanceRefreshRequests.addCallback(refreshBalance);
    expect(await perpsExecuteBalanceWithdrawal(account, 'token', quote.id, id)).toEqual({
      id,
      accountId: account,
      assetId: 'USDC',
      kind: 'withdraw',
      state: 'completed',
      stage: 'finished',
      createdAt: expect.any(Number),
      orderStatus: 'success',
      withdrawalAmount: '99.97',
      balanceWithdrawal: quote,
    });
    removeRefresh();
    expect(publishedStages()).toEqual([['running', 'withdrawal'], ['completed', 'finished']]);
    expect(executePerpsWithdrawMargin).toHaveBeenCalledWith(
      account, 'token',
      { chain: 'hyperliquid', address: WALLET, amount: '99.97', buildState: withdrawalState }, expect.anything(),
    );
    expect(requestPerpsPositionsRefresh).toHaveBeenCalledWith(account);
    expect(refreshBalance).toHaveBeenCalledWith(account, 'arbitrum');

    expect(await perpsExecuteBalanceWithdrawal(account, 'token', quote.id, id)).toMatchObject({ state: 'completed' });
    await expect(perpsExecuteBalanceWithdrawal(account, 'token', quote.id, `again-${++serial}`))
      .rejects.toThrow('PerpsQuoteExpired');
    await expect(perpsExecuteBalanceWithdrawal(`${++serial}-mainnet`, 'token', quote.id, id))
      .rejects.toThrow('PerpsInvalidOperation');
    expect(executePerpsWithdrawMargin).toHaveBeenCalledTimes(1);
    await expect(perpsPrepareBalanceWithdrawal(account)).resolves.toMatchObject({ amount: '99.97' });
  });

  test('a withdrawal the backend journals keeps its activity, whose bridge status is read', async () => {
    const quote = await perpsPrepareBalanceWithdrawal(account);
    submitWith(() => Promise.resolve({ ...success, activityId: 'activity-1' }));
    expect(await perpsExecuteBalanceWithdrawal(account, 'token', quote.id, `journaled-${++serial}`))
      .toMatchObject({ state: 'completed', bridgeActivityId: 'activity-1' });

    jest.mocked(perpsCheckActivityStatus)
      .mockResolvedValueOnce({ withdrawStatus: 'pending' } as any).mockResolvedValueOnce({} as any);
    await expect(perpsCheckBalanceWithdrawalBridge(account, 'activity-1')).resolves.toBe('pending');
    await expect(perpsCheckBalanceWithdrawalBridge(account, 'activity-1')).resolves.toBeUndefined();
    expect(perpsCheckActivityStatus).toHaveBeenCalledWith(WALLET, 'activity-1');
  });

  test('requires another review when the balance increases after the first review', async () => {
    const quote = await perpsPrepareBalanceWithdrawal(account);
    jest.mocked(fetchHyperliquidWithdrawalState).mockResolvedValue({ ...withdrawalState, withdrawable: '101' });
    submitWith(() => Promise.resolve(success));

    await expect(perpsExecuteBalanceWithdrawal(account, 'token', quote.id, `withdraw-${++serial}`))
      .resolves.toMatchObject({ state: 'failed', error: 'PerpsReviewChanged' });
    expect(executePerpsWithdrawMargin).not.toHaveBeenCalled();
  });

  test('an expired, replaced or foreign quote is not executed', async () => {
    const first = await perpsPrepareBalanceWithdrawal(account);
    const second = await perpsPrepareBalanceWithdrawal(account);
    await expect(perpsExecuteBalanceWithdrawal(account, 'token', first.id, `replaced-${++serial}`))
      .rejects.toThrow('PerpsQuoteExpired');
    await expect(perpsExecuteBalanceWithdrawal(`${++serial}-mainnet`, 'token', second.id, `foreign-${++serial}`))
      .rejects.toThrow('PerpsQuoteExpired');
    const clock = jest.spyOn(Date, 'now').mockReturnValue(second.expiresAt + 1);
    await expect(perpsExecuteBalanceWithdrawal(account, 'token', second.id, `expired-${++serial}`))
      .rejects.toThrow('PerpsQuoteExpired');
    clock.mockRestore();
    expect(executePerpsWithdrawMargin).not.toHaveBeenCalled();
  });

  test('the native balance cannot replace spot when it falls short of the first transfer fee', async () => {
    jest.mocked(fetchHyperliquidWithdrawalState).mockResolvedValue({
      withdrawable: '100', spotUsdcAvailable: '101', firstTransferFeeUsdc: '1',
    });
    const quote = await perpsPrepareBalanceWithdrawal(account);
    expect(quote.amount).toBe('99.97');
    jest.mocked(executePerpsWithdrawMargin).mockImplementation((_a, _t, _r, hooks) => {
      hooks?.validateBuild?.(withdrawBuild());
      hooks?.onSubmitting?.();
      return Promise.resolve(success);
    });
    expect(await perpsExecuteBalanceWithdrawal(account, 'token', quote.id, `source-${++serial}`))
      .toMatchObject({ state: 'failed', stage: 'preparing', error: 'PerpsReviewChanged' });
    expect(requestPerpsPositionsRefresh).not.toHaveBeenCalled();
    expect(publishedStages()).toEqual([['failed', 'preparing']]);
  });

  test.each([
    ['the build refuses the amount', new ApiServerError('amount exceeds the balance', 400), 'PerpsReviewChanged'],
    ['the build is unavailable', new ApiServerError('HTTP Error 502', 502), 'HTTP Error 502'],
    ['the backend cannot be reached', new Error('Failed to fetch'), 'Failed to fetch'],
  ])('nothing moves when %s before submission', async (_title, error, expected) => {
    const quote = await perpsPrepareBalanceWithdrawal(account);
    jest.mocked(executePerpsWithdrawMargin).mockRejectedValueOnce(error);
    expect(await perpsExecuteBalanceWithdrawal(account, 'token', quote.id, `build-${++serial}`))
      .toMatchObject({ state: 'failed', stage: 'preparing', error: expected });
    await expect(perpsPrepareBalanceWithdrawal(account)).resolves.toMatchObject({ amount: '99.97' });
  });

  test('a balance withdrawal refused before submission reports the refusal and leaves no record', async () => {
    const quote = await perpsPrepareBalanceWithdrawal(account);
    const id = `password-${++serial}`;
    jest.mocked(executePerpsWithdrawMargin).mockResolvedValueOnce({ error: ApiCommonError.InvalidPassword });
    expect(await perpsExecuteBalanceWithdrawal(account, 'token', quote.id, id))
      .toMatchObject({ state: 'failed', error: ApiCommonError.InvalidPassword });
    expect(requestPerpsPositionsRefresh).not.toHaveBeenCalled();
    expect(await operationsGetAll(account)).toEqual([]);
    expect(readUsageReports()).toMatchObject([
      { operationId: id, kind: 'withdraw', state: 'running', step: 'withdrawal' },
      {
        operationId: id, kind: 'withdraw', state: 'failed', step: 'withdrawal', steps: 'withdrawal:failed',
        errorCode: 'not_sent',
      },
    ]);
  });

  test.each([
    ['[HL_EXCHANGE_ERROR] Insufficient balance', () => Promise.reject(
      new ApiServerError('[HL_EXCHANGE_ERROR] Insufficient balance', 500),
    )],
    ['error: Insufficient balance', () => Promise.resolve({ ...success, status: 'error: Insufficient balance' })],
  ])('a venue rejection fails and releases the account: %s', async (message, outcome) => {
    const quote = await perpsPrepareBalanceWithdrawal(account);
    submitWith(outcome);
    expect(await perpsExecuteBalanceWithdrawal(account, 'token', quote.id, `rejected-${++serial}`))
      .toMatchObject({ state: 'failed', stage: 'finished', error: `PerpsWithdrawalRejected: ${message}` });
    expect(requestPerpsPositionsRefresh).toHaveBeenCalledWith(account);
    await expect(perpsPrepareBalanceWithdrawal(account)).resolves.toMatchObject({ amount: '99.97' });
  });

  test.each([
    ['a timeout', () => Promise.reject(new Error('Request timed out'))],
    ['a gateway error', () => Promise.reject(new ApiServerError('HTTP Error 502', 502))],
    ['a backend failure', () => Promise.reject(new ApiServerError('Exchange request timed out', 500))],
    ['an unrecognized status', () => Promise.resolve({ ...success, status: 'unknown' })],
  ])('%s after submission remains unknown without locking the account or retrying', async (_title, outcome) => {
    const quote = await perpsPrepareBalanceWithdrawal(account);
    submitWith(outcome);
    const failed = await perpsExecuteBalanceWithdrawal(account, 'token', quote.id, `failed-${++serial}`);
    expect(failed).toMatchObject({ state: 'unknown', kind: 'withdraw' });
    expect(readUsageReports()).toMatchObject([
      { state: 'running' },
      { state: 'needsAttention', errorCode: 'withdrawal_uncertain' },
    ]);
    await expect(perpsPrepareBalanceWithdrawal(account)).resolves.toMatchObject({ amount: '99.97' });
    expect(executePerpsWithdrawMargin).toHaveBeenCalledTimes(1);
    expect(executePerpsOpenPosition).not.toHaveBeenCalled();
  });

  test('a running withdrawal holds the account lock until it settles', async () => {
    const quote = await perpsPrepareBalanceWithdrawal(account);
    const order = await perpsPrepareOrder(account, draft);
    const sent = new Deferred<typeof success>();
    const submitted = new Deferred();
    jest.mocked(executePerpsWithdrawMargin).mockImplementation((_a, _t, _r, hooks) => {
      hooks?.onSubmitting?.();
      submitted.resolve();
      return sent.promise;
    });
    const execution = perpsExecuteBalanceWithdrawal(account, 'token', quote.id, `held-${++serial}`);
    await submitted.promise;

    await expect(perpsPrepareBalanceWithdrawal(account)).rejects.toThrow('PerpsOperationPending');
    await expect(perpsWithdrawMargin(account, 'token', '10.2')).rejects.toThrow('PerpsOperationPending');
    await expect(perpsExecuteReviewedOrder(account, 'token', order.id, `blocked-${++serial}`))
      .rejects.toThrow('PerpsOperationPending');
    expect(submitPerpsUnifiedBalanceDeposit).not.toHaveBeenCalled();
    expect(executePerpsOpenPosition).not.toHaveBeenCalled();
    expect(executePerpsWithdrawMargin).toHaveBeenCalledTimes(1);

    sent.resolve(success);
    await expect(execution).resolves.toMatchObject({ state: 'completed' });
    await expect(perpsPrepareBalanceWithdrawal(account)).resolves.toMatchObject({ amount: '99.97' });
  });

  test('a restored uncertain operation does not refuse a balance withdrawal', async () => {
    const quote = await perpsPrepareBalanceWithdrawal(account);
    await perpsReconcileOperation(account, savedOperation('unknown'));
    submitWith(() => Promise.resolve(success));
    await expect(perpsExecuteBalanceWithdrawal(account, 'token', quote.id, `after-${++serial}`))
      .resolves.toMatchObject({ state: 'completed' });
  });

  test('an interrupted withdrawal restores as unknown and has no withdrawal retry', async () => {
    const saved = { ...savedOperation('running'), assetId: 'USDC', kind: 'withdraw' as const };
    expect(await perpsReconcileOperation(account, saved)).toMatchObject({ state: 'unknown', kind: 'withdraw' });
    await expect(perpsPrepareBalanceWithdrawal(account)).resolves.toMatchObject({ amount: '99.97' });
    await expect(perpsPrepareWithdrawal(account, saved.id)).rejects.toThrow('PerpsInvalidOperation');
    expect(perpsBuildWithdrawal).not.toHaveBeenCalled();
  });
});

function readUsageReports() {
  return jest.mocked(fetchWithTimeout).mock.calls.map(([, init]) => JSON.parse(init!.body as string));
}

describe('long operations', () => {
  const updates: ApiUpdate[] = [];
  const swapDeposit = { tokenId: 'ton:native', symbol: 'TON', decimals: 9, blockchain: 'ton' };
  const nearOpenBuild = {
    marketReferencePrice: '100000',
    swapDeposit: { source: 'nearIntents', correlationId: 'correlation-1', depositAddress: 'deposit-address' },
    updateLeverage: { action: { asset: 0, leverage: 2, isCross: false } },
    action: { orders: [{ a: 0, b: true, r: false, s: '0.0004', p: '102000', t: { limit: { tif: 'Ioc' } } }] },
  };

  beforeEach(() => {
    updates.length = 0;
    setOperationsUpdater((update) => updates.push(update));
  });

  afterEach(destroyOperations);

  function reported(id: string) {
    return updates.flatMap((update) => (update.type === 'updateOperations' ? update.operations : []))
      .filter((operation) => operation.id === id) as ApiPerpsOrderOperation[];
  }

  /** The record as the last update reported it, once it leaves the states of `ongoing` */
  async function settle(id: string, ongoing: ApiPerpsOrderOperation['state'][] = ['running']) {
    for (let i = 0; i < 5000; i++) {
      const latest = reported(id).at(-1);
      if (latest && !ongoing.includes(latest.state)) return latest;
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    }
    throw new Error('The operation did not settle.');
  }

  function storeRecord(record: Pick<ApiPerpsOrderOperation, 'id' | 'state' | 'steps' | 'order' | 'error'>) {
    stored.operations = {
      ...stored.operations,
      [record.id]: { kind: 'perpsOrder', accountId: account, createdAt: Date.now(), updatedAt: Date.now(), ...record },
    };
  }

  function prepareNearOpen() {
    jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 10_000_000_000n });
    jest.mocked(perpsEstimatePosition).mockResolvedValueOnce({
      size: '0.0004', orderValue: '40', marginRequired: '20',
      swapDeposit: {
        source: 'nearIntents', amountIn: '5', amountOut: '20', originAsset: 'nep141:ton', destinationAsset: 'usdc',
      },
    });
    return perpsPrepareOrder(account, { ...draft, amount: '20', leverage: 2, depositFrom: swapDeposit });
  }

  test('a Near Intents open is recorded before it signs and follows its deposit to the fill', async () => {
    const quote = await prepareNearOpen();
    const id = `near-${++serial}`;
    let recordedBeforeSigning: ApiPerpsOrderOperation | undefined;
    jest.mocked(executePerpsOpenFromSwap).mockImplementationOnce((_a, _t, _r, _o, hooks) => {
      recordedBeforeSigning = reported(id).at(-1);
      hooks.validateBuild?.({
        marketReferencePrice: '100000',
        swapDeposit: {
          source: 'nearIntents', correlationId: 'correlation-1', depositAddress: 'deposit-address', amountIn: '5.02',
        },
        updateLeverage: { action: { asset: 0, leverage: 2, isCross: false } },
        action: { orders: [{ a: 0, b: true, r: false, s: '0.0004', p: '102000', t: { limit: { tif: 'Ioc' } } }] },
      } as any);
      hooks.onSubmitting?.();
      hooks.onDeposit?.('0xdeposit');
      return Promise.resolve({
        address: WALLET, rawResponse: {}, status: 'filled', oid: 7, filledSize: '0.0004', avgPrice: '100000',
      });
    });

    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, id)).toMatchObject({ state: 'completed' });

    // The live quote is held to the reviewed amount, which is 2% above the dry quote of 5
    expect(executePerpsOpenFromSwap).toHaveBeenCalledWith(
      account, 'token', expect.anything(), expect.objectContaining({ reviewedAmountIn: '5.1' }), expect.anything(),
    );
    expect(recordedBeforeSigning).toMatchObject({
      kind: 'perpsOrder',
      state: 'running',
      steps: [{ id: 'deposit', state: 'running' }, { id: 'trade', state: 'pending' }],
      order: {
        kind: 'open', assetId: asset.id, side: 'long', address: WALLET, amount: '20',
        deposit: { fundingSource: 'nearIntents', tokenId: 'ton:native', symbol: 'TON', amount: '5.1' },
      },
    });
    // The record names what the wallet sent by the live quote, not the most the review allowed
    expect(reported(id)).toContainEqual(expect.objectContaining({
      state: 'running',
      steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'running' }],
      order: expect.objectContaining({ deposit: expect.objectContaining({ amount: '5.02', txHash: '0xdeposit' }) }),
    }));
    expect(await settle(id)).toMatchObject({
      state: 'completed',
      steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'done' }],
      order: { result: { orderId: 7, filledSize: '0.0004', averagePrice: '100000' } },
    });
  });

  test('the order of a Futures route claims it with its build, keeps the route in its record and hands over once '
    + 'the backend accepted it', async () => {
    const quote = await prepareNearOpen();
    const id = `route-order-${++serial}`;
    const route = {
      operationId: 'route-1', from: { tokenId: 'ton:dust', symbol: 'DUST' },
      to: { tokenId: 'ton:native', symbol: 'TON' }, fromAmount: '1000', toAmount: '5.2', toMinAmount: '5.1',
      receivedAmount: '5.15', price: '100000', createdAt: 1,
    };
    const claim = { id: 'route-1', step: 'open' as const, attemptId: id };
    const events: string[] = [];
    jest.mocked(executePerpsOpenFromSwap).mockImplementationOnce(async (_a, _t, request, _o, hooks) => {
      events.push(`build ${JSON.stringify(request.operation)}`);
      hooks.validateBuild?.(nearOpenBuild as any);
      await hooks.beforeSigning?.();
      events.push(`sign ${JSON.stringify(reported(id).at(-1)?.order.route?.operationId)}`);
      hooks.onSubmitting?.();
      hooks.onDeposit?.('0xdeposit');
      return {
        address: WALLET, rawResponse: {}, status: 'filled', oid: 7, filledSize: '0.0004', avgPrice: '100000',
      };
    });

    const operation = await executePerpsRouteOrder(account, 'token', quote.id, id, {
      route,
      claim,
      beforeSigning: () => {
        events.push('beforeSigning');
        return Promise.resolve();
      },
      worstPrice: '105000',
      onAccepted: () => events.push('accepted'),
      onFailed: () => events.push('failed'),
    });

    expect(operation).toMatchObject({ state: 'completed', routeOperationId: 'route-1' });
    // The record, with the route, is stored before anything is signed
    expect(events).toEqual([`build ${JSON.stringify(claim)}`, 'beforeSigning', 'sign "route-1"', 'accepted']);
    expect(await settle(id)).toMatchObject({
      state: 'completed', steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'done' }], order: { route },
    });
    // The account's operations name the route order, told by the order's record
    expect((await operationsGetAll(account)).find((item) => item.id === 'route-1')).toMatchObject({
      kind: 'futuresRouteOrder', state: 'completed', orderId: id,
      steps: [{ id: 'swap', state: 'done' }, { id: 'deposit', state: 'done' }, { id: 'trade', state: 'done' }],
    });
  });

  test('the increase of a Futures route claims it with a build of the exact amount, and its record is of an increase',
    async () => {
      jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
      jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 10_000_000_000n });
      jest.mocked(perpsEstimatePosition).mockResolvedValueOnce({
        size: '0.002', orderValue: '200', marginRequired: '20',
        swapDeposit: {
          source: 'nearIntents', amountIn: '5', amountOut: '20.4', minAmountOut: '20', originAsset: 'nep141:ton',
          destinationAsset: 'usdc',
        },
      });
      jest.mocked(chains.ton.checkTransactionDraft).mockResolvedValue({
        explainedFee: explainApiTransferFee({ tokenId: 'ton:native', fee: 20_000_000n }),
      });
      // The step prepares the increase for exactly the 5 TON the swap left, which credit no less than 20 USDC
      const quote = await perpsPrepareOrder(account, {
        ...draft, editing: true, amount: '10', depositFrom: { ...swapDeposit, exactAmount: '5' },
      });
      const id = `route-increase-${++serial}`;
      const claim = { id: 'route-3', step: 'open' as const, attemptId: id };
      const built: unknown[] = [];
      jest.mocked(executePerpsIncreaseFromSwap).mockImplementationOnce(async (_a, _t, request, _o, hooks) => {
        built.push({ ...request });
        expect(hooks.networkFeeLimit).toBeUndefined();
        await hooks.beforeSigning?.();
        hooks.onSubmitting?.();
        hooks.onDeposit?.('0xdeposit');
        return { address: WALLET, rawResponse: {}, status: 'filled', oid: 7, filledSize: '0.002', avgPrice: '100000' };
      });

      const operation = await executePerpsRouteOrder(account, 'token', quote.id, id, {
        route: {
          operationId: 'route-3', from: { tokenId: 'ton:dust', symbol: 'DUST' },
          to: { tokenId: 'ton:native', symbol: 'TON' }, fromAmount: '1000', toAmount: '5.2', toMinAmount: '5.1',
          price: '100000', createdAt: 1,
        },
        claim,
        worstPrice: '101000',
        beforeSigning: () => Promise.resolve(),
        onAccepted: () => {},
        onFailed: () => {},
      });

      expect(built).toEqual([expect.objectContaining({ originAmount: '5', depositAmount: '20', operation: claim,
        // The 1% left before the worst price, not the 5% of the quote
        slippage: 0.01, price: '100000' })]);
      expect(operation).toMatchObject({ kind: 'increase', state: 'completed', routeOperationId: 'route-3' });
      expect(await settle(id)).toMatchObject({
        state: 'completed', order: { kind: 'increase', amount: '20', deposit: { amount: '5' } },
      });
      expect((await operationsGetAll(account)).find((item) => item.id === 'route-3')).toMatchObject({
        kind: 'futuresRouteOrder', state: 'completed', order: { kind: 'increase', fromAmount: '5', amount: '20' },
      });
    });

  test('the order of a Futures route that may not sign sends nothing and leaves no record', async () => {
    const quote = await prepareNearOpen();
    const id = `route-order-${++serial}`;
    const onAccepted = jest.fn();
    const onFailed = jest.fn();
    jest.mocked(executePerpsOpenFromSwap).mockImplementationOnce(async (_a, _t, _r, _o, hooks) => {
      hooks.validateBuild?.(nearOpenBuild as any);
      await hooks.beforeSigning?.();
      hooks.onSubmitting?.();
      return { address: WALLET, rawResponse: {}, status: 'filled' };
    });

    const operation = await executePerpsRouteOrder(account, 'token', quote.id, id, {
      route: {
        operationId: 'route-2', from: { tokenId: 'ton:dust', symbol: 'DUST' },
        to: { tokenId: 'ton:native', symbol: 'TON' }, fromAmount: '1000', toAmount: '5.2', toMinAmount: '5.1',
        price: '100000', createdAt: 1,
      },
      claim: { id: 'route-2', step: 'open', attemptId: id },
      worstPrice: '105000',
      beforeSigning: () => Promise.reject(new Error('The attempt was given up.')),
      onAccepted,
      onFailed,
    });

    expect(operation).toMatchObject({ state: 'failed', error: 'The attempt was given up.' });
    expect(onAccepted).not.toHaveBeenCalled();
    // The step is told the error itself, of which the operation keeps only the message
    expect(onFailed).toHaveBeenCalledWith(new Error('The attempt was given up.'));
    expect(await operationsGetAll(account)).toEqual([]);
  });

  test('the order of a Futures route is not signed at a price past the one the user confirmed', async () => {
    const quote = await prepareNearOpen();
    const id = `route-order-${++serial}`;
    const beforeSigning = jest.fn();
    jest.mocked(executePerpsOpenFromSwap).mockImplementationOnce(async (_a, _t, _r, _o, hooks) => {
      // The build limits the order to 102000
      hooks.validateBuild?.(nearOpenBuild as any);
      await hooks.beforeSigning?.();
      return { address: WALLET, rawResponse: {}, status: 'filled' };
    });

    const operation = await executePerpsRouteOrder(account, 'token', quote.id, id, {
      route: {
        operationId: 'route-4', from: { tokenId: 'ton:dust', symbol: 'DUST' },
        to: { tokenId: 'ton:native', symbol: 'TON' }, fromAmount: '1000', toAmount: '5.2', toMinAmount: '5.1',
        price: '100000', createdAt: 1,
      },
      claim: { id: 'route-4', step: 'open', attemptId: id },
      worstPrice: '101000',
      beforeSigning,
      onAccepted: () => {},
      onFailed: () => {},
    });

    expect(operation).toMatchObject({ state: 'failed', error: 'PerpsReviewChanged' });
    expect(beforeSigning).not.toHaveBeenCalled();
  });

  describe('while the swap of a Futures route order runs', () => {
    const routeOrder = {
      assetId: asset.id, side: 'long' as const, leverage: 2, price: '100000', minAmount: '20', orderSize: '0.0004',
    };

    function storeRouteOrder(assetId: string, record?: AnyLiteral) {
      registerOperationKind(futuresRouteOrderKind);
      const token = { tokenId: 'ton:native', symbol: 'TON' };
      stored.longOperations = {
        'route-5': {
          id: 'route-5', kind: 'futuresRouteOrder', accountId: account, secret: '00', createdAt: 1, updatedAt: 1,
          local: { route: { from: token, to: token }, hops: [], order: { ...routeOrder, kind: 'open', assetId } },
          ...record,
        },
      };
    }

    afterEach(() => {
      delete stored.longOperations;
    });

    test.each([
      ['refuses another open of its market', asset.id, true],
      ['lets an open of another market through', 'hyperliquid:hl:ETH', false],
    ])('%s', async (_, assetId, isRefused) => {
      const quote = await prepareNearOpen();
      storeRouteOrder(assetId);
      jest.mocked(executePerpsOpenFromSwap).mockResolvedValueOnce({
        address: WALLET, rawResponse: {}, status: 'filled', oid: 7, filledSize: '0.0004', avgPrice: '100000',
      });

      const execution = perpsExecuteReviewedOrder(account, 'token', quote.id, `beside-route-${++serial}`);

      if (isRefused) {
        await expect(execution).rejects.toThrow('PerpsOperationPending');
        expect(executePerpsOpenFromSwap).not.toHaveBeenCalled();
        await expect(reservePerpsRouteOrder(account, routeOrder)).rejects.toThrow('PerpsOperationPending');
      } else {
        await expect(execution).resolves.toMatchObject({ kind: 'open' });
      }
    });

    test.each([
      ['with a warning', true, {}, true],
      ['with a warning, put away', true, { isHidden: true }, false],
    ])('meets one %s', async (_, isWarned, record, isRefused) => {
      const quote = await prepareNearOpen();
      const steps = [
        { id: 'swap', actor: 'backend', state: 'submitted' },
        { id: 'deposit', actor: 'client', state: 'pending' },
        { id: 'trade', actor: 'client', state: 'pending' },
      ];
      storeRouteOrder(asset.id, {
        updatedAt: Date.now(),
        view: { state: 'running', steps, ...(isWarned && { warning: { code: 'swap_unknown', message: 'Late' } }) },
        ...record,
      });
      jest.mocked(executePerpsOpenFromSwap).mockResolvedValueOnce({
        address: WALLET, rawResponse: {}, status: 'filled', oid: 7, filledSize: '0.0004', avgPrice: '100000',
      });

      const execution = perpsExecuteReviewedOrder(account, 'token', quote.id, `beside-warned-${++serial}`);

      if (isRefused) await expect(execution).rejects.toThrow('PerpsOperationPending');
      else await expect(execution).resolves.toMatchObject({ kind: 'open' });
    });

    test('lets the user close the position', async () => {
      jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
      const quote = await perpsPrepareOrder(account, { ...draft, editing: true, close: true });
      storeRouteOrder(asset.id);

      await expect(perpsExecuteReviewedOrder(account, 'token', quote.id, `close-${++serial}`))
        .resolves.toMatchObject({ kind: 'close' });
    });
  });

  test.each([
    ['an open with no position', 'open', undefined, true],
    ['an open over a position', 'open', {}, false],
    ['an increase of the confirmed position', 'increase', {}, true],
    ['an increase of a closed position', 'increase', undefined, false],
    ['an increase of a turned position', 'increase', { szi: '-0.01' }, false],
    ['an increase at another leverage', 'increase', { leverage: { type: 'isolated', value: 5 } }, false],
    ['an increase of a cross position', 'increase', { leverage: { type: 'cross', value: 10 } }, false],
  ] as const)('a Futures route order reads the position before its swap: %s', async (_, kind, change, isStarted) => {
    jest.mocked(perpsGetPositions).mockResolvedValue(state(change ? [{ ...position, ...change }] : []) as any);

    const check = reservePerpsRouteOrder(account, {
      kind, assetId: asset.id, side: 'long', leverage: 10, price: '100000', minAmount: '20', orderSize: '0.0004',
    });

    if (isStarted) (await check).release();
    else await expect(check).rejects.toThrow('PerpsPositionChanged');
  });

  test('a market taken by the start of a Futures route order takes no other order until the start ends', async () => {
    const quote = await prepareNearOpen();
    const routeOrder = {
      assetId: asset.id, side: 'long' as const, leverage: 2, price: '100000', minAmount: '20', orderSize: '0.0004',
    };
    const { price, release } = await reservePerpsRouteOrder(account, routeOrder);
    expect(price).toBe('100000');

    await expect(reservePerpsRouteOrder(account, routeOrder)).rejects.toThrow('PerpsOperationPending');
    await expect(perpsExecuteReviewedOrder(account, 'token', quote.id, `taken-${++serial}`))
      .rejects.toThrow('PerpsOperationPending');

    release();
    const reply = new Deferred<any>();
    const sent = new Deferred();
    jest.mocked(executePerpsOpenFromSwap).mockImplementationOnce(() => {
      sent.resolve();
      return reply.promise;
    });
    const execution = perpsExecuteReviewedOrder(account, 'token', quote.id, `taken-${++serial}`);
    await sent.promise;
    // The order that got the market first keeps a route order out in turn
    await expect(reservePerpsRouteOrder(account, routeOrder)).rejects.toThrow('PerpsOperationPending');
    reply.resolve({
      address: WALLET, rawResponse: {}, status: 'filled', oid: 7, filledSize: '0.0004', avgPrice: '100000',
    });
    await expect(execution).resolves.toMatchObject({ kind: 'open' });
  });

  test.each([
    ['running', 'running', true],
    ['waiting for its trade', 'waiting', true],
    ['waiting only for its withdrawal', 'waiting', false],
  ] as const)('a Futures route order finds an order of another app instance %s', async (_, orderState, isBusy) => {
    storeRecord({
      id: 'elsewhere', state: orderState, steps: [{ id: 'trade', state: isBusy ? 'running' : 'done' }],
      order: { kind: 'open', assetId: asset.id, side: 'long', leverage: 2, address: WALLET, amount: '20' },
    });

    const reservation = reservePerpsRouteOrder(account, {
      assetId: asset.id, side: 'long', leverage: 2, price: '100000', minAmount: '20', orderSize: '0.0004',
    });

    if (isBusy) await expect(reservation).rejects.toThrow('PerpsOperationPending');
    else (await reservation).release();
    delete stored.operations;
  });

  test.each([
    ['an increase waits for a sent deposit', 'increase', 'open', 'running', 'done', true],
    ['an open goes beside a sent deposit', 'open', 'open', 'running', 'done', false],
    ['an open goes beside a sent deposit that waits', 'open', 'increase', 'waiting', 'done', false],
    ['an open waits until the deposit is sent', 'open', 'open', 'running', 'running', true],
    ['an open waits for a margin top-up', 'open', 'marginTopUp', 'running', 'done', true],
  ] as const)('another app instance sent an order of another market: %s', async (
    _, kind, otherKind, orderState, deposit, isRefused,
  ) => {
    storeRecord({
      id: 'elsewhere', state: orderState, steps: [{ id: 'deposit', state: deposit }, { id: 'trade', state: 'running' }],
      order: {
        kind: otherKind, assetId: 'hyperliquid:hl:ETH', side: 'long', leverage: 2, address: WALLET, amount: '20',
        deposit: { tokenId: 'ton:native', amount: '5', ...(deposit === 'done' && { txHash: 'hash' }) },
      },
    } as Parameters<typeof storeRecord>[0]);
    if (kind === 'increase') jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);

    const reservation = reservePerpsRouteOrder(account, {
      kind, assetId: asset.id, side: 'long', leverage: 10, price: '100000', orderSize: '0.0004',
    });

    if (isRefused) await expect(reservation).rejects.toThrow('PerpsOperationPending');
    else (await reservation).release();
    delete stored.operations;
  });

  test('a Futures route order is held to what the book asks for its size, and to a position read anew', async () => {
    const order = {
      assetId: asset.id, side: 'long' as const, leverage: 2, price: '100000', minAmount: '20', orderSize: '0.0004',
    };
    const readBook = jest.mocked(waitForHyperliquidBookPrice).mockResolvedValue({ price: '100600' });

    const { price, release } = await reservePerpsRouteOrder(account, order);
    release();

    expect(price).toBe('100600');
    expect(readBook).toHaveBeenLastCalledWith('BTC', { isBuying: true, size: '0.0004' }, 1_500);
    expect(jest.mocked(perpsGetPositions).mock.lastCall?.[1]).toMatchObject({ submitDex: '' });

    readBook.mockResolvedValue({ error: 'Insufficient liquidity' });
    await expect(reservePerpsRouteOrder(account, order)).rejects.toThrow('Insufficient liquidity');
  });

  test.each([
    ['lost margin', { previousCollateral: '100.01' }, true],
    ['lost less than a cent', { previousCollateral: '100.009' }, false],
    ['gained margin', { previousCollateral: '90' }, false],
    ['got smaller', { previousSize: '0.011' }, true],
    ['kept its size', { previousSize: '0.010' }, false],
    ['grew', { previousSize: '0.009' }, false],
  ])('an increase by a Futures route finds a position that %s since', async (_, reviewed, isRefused) => {
    jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
    const reservation = reservePerpsRouteOrder(account, {
      kind: 'increase', assetId: asset.id, side: 'long', leverage: 10, price: '100000',
      minAmount: '20', orderSize: '0.0004', ...reviewed,
    });

    if (isRefused) await expect(reservation).rejects.toThrow('PerpsPositionChanged');
    else (await reservation).release();
  });

  test('a partially filled order keeps the partial fill in its record', async () => {
    const quote = await prepareNearOpen();
    const id = `near-partial-${++serial}`;
    jest.mocked(executePerpsOpenFromSwap).mockImplementationOnce((_a, _t, _r, _o, hooks) => {
      hooks.validateBuild?.(nearOpenBuild as any);
      hooks.onSubmitting?.();
      hooks.onDeposit?.('0xdeposit');
      return Promise.resolve({
        address: WALLET, rawResponse: {}, status: 'filled', oid: 7, filledSize: '0.0002', avgPrice: '100000',
      });
    });

    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, id))
      .toMatchObject({ state: 'completed', error: 'PerpsPartialFill' });
    expect(await settle(id)).toMatchObject({
      state: 'completed', order: { result: { orderId: 7, filledSize: '0.0002', isPartialFill: true } },
    });
  });

  test('a confirmed fill with an unreadable size completes without a position size', async () => {
    const quote = await perpsPrepareOrder(account, draft);
    const id = `filled-${++serial}`;
    jest.mocked(executePerpsOpenPosition).mockImplementationOnce((_account, _token, _request, hooks) => {
      hooks.onSubmitting?.();
      hooks.onDeposit?.('0xdeposit');
      return Promise.resolve({
        address: WALLET, rawResponse: {}, status: 'filled', oid: 7, filledSize: 'N/A', depositTxHash: '0xdeposit',
      });
    });

    const result = await perpsExecuteReviewedOrder(account, 'token', quote.id, id);
    expect(result).toMatchObject({ state: 'completed', orderId: 7 });
    expect(result.filledSize).toBeUndefined();
    expect(result.positionSize).toBeUndefined();
    expect((await settle(id)).order.result).toEqual({ orderId: 7 });
  });

  test('a partial close is recorded before its withdrawal finishes', async () => {
    jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
    const quote = await perpsPrepareOrder(account, { ...draft, editing: true, close: true });
    const id = `partial-close-${++serial}`;
    jest.mocked(executePerpsClosePosition).mockImplementationOnce((_account, _token, _request, hooks) => {
      hooks.validateBuild?.({
        marketReferencePrice: asset.context.markPx,
        action: { orders: [
          { a: 0, b: false, r: true, s: position.szi, p: quote.worstPrice, t: { limit: { tif: 'Ioc' } } },
        ] },
      });
      hooks.onSubmitting?.();
      hooks.onTrade?.({ address: WALLET, rawResponse: {}, status: 'filled', oid: 7, filledSize: '0.005' });
      hooks.onWithdrawal?.('49.97');
      return Promise.resolve(undefined);
    });

    await perpsExecuteReviewedOrder(account, 'token', quote.id, id);
    const withdrawing = reported(id).find(({ order }) => order.withdrawalAmount && order.result);
    expect(withdrawing).toMatchObject({
      steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'running' }],
      order: { result: { orderId: 7, filledSize: '0.005', isPartialFill: true } },
    });
    const firstCompleted = onUpdate.mock.calls.map(([update]) => update.operation)
      .find((operation) => operation?.state === 'completed');
    expect(firstCompleted).toMatchObject({ id, error: 'PerpsPartialFill' });
  });

  test('while a deposit is on its way, a Futures route may open another market but not add to it', async () => {
    const gram = { ...asset, id: 'hyperliquid:hl:GRAM', name: 'GRAM', symbol: 'GRAM', index: 1, wireAssetIndex: 1 };
    jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset, gram]) as any);
    const first = await prepareNearOpen();
    const isDepositSent = new Deferred<void>();
    const fill = new Deferred<void>();
    jest.mocked(executePerpsOpenFromSwap).mockImplementationOnce(async (_a, _t, _r, _o, hooks) => {
      hooks.onSubmitting?.();
      hooks.onDeposit?.('0xdeposit');
      isDepositSent.resolve();
      await fill.promise;
      return { address: WALLET, rawResponse: {}, status: 'filled', oid: 7, filledSize: '0.0004' };
    });
    const pending = perpsExecuteReviewedOrder(account, 'token', first.id, `near-${++serial}`);
    await isDepositSent.promise;
    const routeOrder = { assetId: gram.id, side: 'long' as const, leverage: 10, price: '100000', orderSize: '0.0004' };
    try {
      (await reservePerpsRouteOrder(account, { ...routeOrder, kind: 'open' })).release();

      jest.mocked(perpsGetPositions).mockResolvedValue(state([{ ...position, coin: 'GRAM' }]) as any);
      await expect(reservePerpsRouteOrder(account, { ...routeOrder, kind: 'increase' }))
        .rejects.toThrow('PerpsOperationPending');
    } finally {
      fill.resolve();
    }
    await pending;
  });

  test('another market can fill while a Near Intents open waits for its deposit', async () => {
    const gram = { ...asset, id: 'hyperliquid:hl:GRAM', name: 'GRAM', symbol: 'GRAM', index: 1, wireAssetIndex: 1 };
    jest.mocked(perpsGetAssets).mockResolvedValue(assetsResult([asset, gram]) as any);
    const first = await prepareNearOpen();
    const firstId = `near-${++serial}`;
    const submitting = new Deferred<() => void>();
    const fill = new Deferred<void>();
    jest.mocked(executePerpsOpenFromSwap).mockImplementationOnce(async (_a, _t, _r, _o, hooks) => {
      hooks.onSubmitting?.();
      submitting.resolve(() => hooks.onDeposit?.('0xdeposit'));
      await fill.promise;
      return { address: WALLET, rawResponse: {}, status: 'filled', oid: 7, filledSize: '0.0004' };
    });
    const pending = perpsExecuteReviewedOrder(account, 'token', first.id, firstId);
    const sendDeposit = await submitting.promise;
    try {
      const second = await perpsPrepareOrder(account, { ...draft, assetId: gram.id });
      const secondId = `gram-${++serial}`;
      await expect(perpsExecuteReviewedOrder(account, 'token', second.id, secondId))
        .rejects.toThrow('PerpsOperationPending');
      sendDeposit();
      const same = await perpsPrepareOrder(account, draft);
      await expect(perpsExecuteReviewedOrder(account, 'token', same.id, `same-${++serial}`))
        .rejects.toThrow('PerpsOperationPending');
      jest.mocked(executePerpsOpenPosition).mockImplementationOnce((_a, _t, _r, hooks) => {
        hooks?.onSubmitting?.();
        hooks?.onDeposit?.('0xsecond');
        return Promise.resolve({
          address: WALLET, rawResponse: {}, status: 'filled', oid: 8, depositTxHash: '0xsecond',
        });
      });
      expect(await perpsExecuteReviewedOrder(account, 'token', second.id, secondId))
        .toMatchObject({ id: secondId, state: 'completed', assetId: gram.id, orderId: 8 });
      expect(reported(secondId).at(-1)).toMatchObject({ state: 'completed', order: { assetId: gram.id } });
    } finally {
      fill.resolve();
    }
    expect(await pending).toMatchObject({ id: firstId, state: 'completed', assetId: asset.id, orderId: 7 });
    expect(reported(firstId).at(-1)).toMatchObject({ state: 'completed', order: { assetId: asset.id } });
  });

  test('a CCTP burn without a receipt keeps following its activity after a failed poll', async () => {
    const quote = await perpsPrepareOrder(account, draft);
    const id = `lost-burn-${++serial}`;
    jest.mocked(executePerpsOpenPosition).mockImplementationOnce((_account, _token, _request, hooks) => {
      hooks.validateBuild?.({
        activityId: 'burn-1', marketReferencePrice: '100000',
        action: { orders: [{ a: 0, b: true, r: false, s: '0.005', p: '100500', t: { limit: { tif: 'Ioc' } } }] },
        updateLeverage: { action: { asset: 0, leverage: 10, isCross: false }, hash: '0xbuild', nonce: 1,
          typedData: { domain: {}, types: {}, primaryType: 'Agent', message: {} } },
        deposit: { ...depositFixture, requiresPermitSignature: true },
      });
      hooks.onSubmitting?.();
      hooks.onDepositPending?.();
      return Promise.reject(new Error('PerpsUnavailable'));
    });
    jest.mocked(perpsCheckActivityStatus).mockResolvedValueOnce({
      activityStatus: 'completed', status: 'filled', oid: 19, filledSize: '0.005', avgPrice: '100000',
    });
    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, id)).toMatchObject({ state: 'running' });
    expect(await settle(id, ['running', 'waiting'])).toMatchObject({
      state: 'completed', order: { activityId: 'burn-1', result: { orderId: 19 } },
    });
  });

  test.each([false, true])('a refunded payment never reports funds in Futures (resume %s)', async (resume) => {
    const quote = await prepareNearOpen();
    const id = `refund-${++serial}`;
    const outcome = { status: 'error: Near Intents deposit refunded', depositStatus: 'refunded' as const };
    jest.mocked(executePerpsOpenFromSwap).mockImplementationOnce((_a, _t, _r, _o, hooks) => {
      hooks.validateBuild?.({ ...nearOpenBuild, activityId: 'refund-1' } as any);
      hooks.onSubmitting?.();
      hooks.onDeposit?.('0xdeposit');
      if (resume) return Promise.reject(new Error('PerpsUnavailable'));
      return Promise.resolve({ address: WALLET, rawResponse: {}, ...outcome });
    });
    if (resume) jest.mocked(perpsCheckActivityStatus).mockResolvedValueOnce({ activityStatus: 'failed', ...outcome });
    await perpsExecuteReviewedOrder(account, 'token', quote.id, id);
    expect(await settle(id, ['running', 'waiting'])).toMatchObject({
      state: 'needsAttention', order: { deposit: { txHash: '0xdeposit' } },
      steps: [{ id: 'deposit', state: 'failed' }, { id: 'trade', state: 'pending' }],
      error: { code: 'deposit_uncertain' },
    });
  });

  test('an order the venue rejects after the deposit stops with the deposit in the Futures balance', async () => {
    const quote = await prepareNearOpen();
    const id = `rejected-${++serial}`;
    jest.mocked(executePerpsOpenFromSwap).mockImplementationOnce((_a, _t, _r, _o, hooks) => {
      hooks.validateBuild?.(nearOpenBuild as any);
      hooks.onSubmitting?.();
      hooks.onDeposit?.('0xdeposit');
      return Promise.resolve({
        address: WALLET, rawResponse: {}, status: 'error: Order must have minimum value of $10.', filledSize: '0.0002',
      });
    });

    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, id)).toMatchObject({ state: 'failed' });
    const operation = await settle(id);
    expect(operation.order.result?.isPartialFill).toBeUndefined();
    expect(operation).toMatchObject({
      state: 'needsAttention',
      steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'failed' }],
      error: { code: 'order_failed' },
    });
    expect(readUsageReports().at(-1)).toMatchObject({
      operationId: id, state: 'needsAttention', errorCode: 'order_failed',
    });
  });

  test.each(['reduce', 'close'] as const)('a %s refused by region is recorded as failed', async (kind) => {
    const code = 'PerpsRegionRestricted';
    jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
    const quote = await perpsPrepareOrder(account, { ...draft, editing: true, close: kind === 'close' });
    const refuse = (_a: unknown, _t: unknown, _r: unknown, hooks: any) => {
      hooks.onSubmitting();
      return Promise.reject(new ApiServerError(code, 403));
    };
    if (kind === 'reduce') jest.mocked(executePerpsModifyPosition).mockImplementationOnce(refuse);
    else jest.mocked(executePerpsClosePosition).mockImplementationOnce(refuse);
    const id = `region-${++serial}`;
    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, id))
      .toMatchObject({ state: 'failed', stage: 'finished', error: code });
    expect(await settle(id)).toMatchObject({
      state: 'failed', error: { code: 'order_failed', message: code },
      steps: [{ id: 'trade', state: 'failed' }, { id: 'withdrawal', state: 'pending' }],
    });
  });

  test('an order whose deposit left is not failed by an outdated review', async () => {
    const quote = await prepareNearOpen();
    const id = `deposit-outdated-${++serial}`;
    jest.mocked(executePerpsOpenFromSwap).mockImplementationOnce((_a, _t, _r, _o, hooks) => {
      hooks.validateBuild?.({ ...nearOpenBuild, activityId: 'activity-4' } as any);
      hooks.onSubmitting?.();
      hooks.onDeposit?.('0xdeposit');
      return Promise.reject(new ApiServerError('PerpsReviewChanged', 400));
    });
    jest.mocked(perpsCheckActivityStatus).mockResolvedValueOnce({
      activityStatus: 'completed', status: 'filled', oid: 12, filledSize: '0.0004', avgPrice: '100000',
    });
    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, id)).toMatchObject({ state: 'running' });
    expect(await settle(id, ['running', 'waiting'])).toMatchObject({ state: 'completed' });
  });

  test('an order whose deposit left keeps following its activity when the wait for the fill fails', async () => {
    const quote = await prepareNearOpen();
    const id = `slow-${++serial}`;
    jest.mocked(executePerpsOpenFromSwap).mockImplementationOnce((_a, _t, _r, _o, hooks) => {
      hooks.validateBuild?.({ ...nearOpenBuild, activityId: 'activity-3' } as any);
      hooks.onSubmitting?.();
      hooks.onDeposit?.('0xdeposit');
      return Promise.reject(new Error('PerpsUnavailable'));
    });
    jest.mocked(perpsCheckActivityStatus).mockResolvedValueOnce({
      activityStatus: 'completed', status: 'filled', oid: 11, filledSize: '0.0004', avgPrice: '100000',
    });

    onUpdate.mockClear();

    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, id)).toMatchObject({ state: 'running' });
    expect(await settle(id, ['running', 'waiting'])).toMatchObject({
      state: 'completed', order: { activityId: 'activity-3', result: { orderId: 11 } },
    });
    expect(perpsCheckActivityStatus).toHaveBeenCalledWith(WALLET, 'activity-3');
    expect(onUpdate).toHaveBeenLastCalledWith({
      type: 'perpsOperationUpdated', operation: expect.objectContaining({ id, state: 'completed', orderId: 11 }),
    });
    // The wait that failed is not the order's outcome, so no client ever hears of a failure
    expect(onUpdate.mock.calls.map(([update]) => update.operation.state)).not.toContain('failed');
  });

  test('an order rejected after its deposit, while the SDK follows it, fails with the reason the clients know',
    async () => {
      const quote = await prepareNearOpen();
      const id = `slow-rejected-${++serial}`;
      jest.mocked(executePerpsOpenFromSwap).mockImplementationOnce((_a, _t, _r, _o, hooks) => {
        hooks.validateBuild?.({ ...nearOpenBuild, activityId: 'activity-6' } as any);
        hooks.onSubmitting?.();
        hooks.onDeposit?.('0xdeposit');
        return Promise.reject(new Error('PerpsUnavailable'));
      });
      jest.mocked(perpsCheckActivityStatus).mockResolvedValueOnce({
        activityStatus: 'failed', depositStatus: 'credited',
        status: 'error: Insufficient margin to place order. asset=0',
      });

      expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, id)).toMatchObject({ state: 'running' });
      expect(await settle(id, ['running', 'waiting'])).toMatchObject({
        state: 'needsAttention', steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'failed' }],
        error: { code: 'order_failed', message: 'PerpsInsufficientMargin' },
      });
      expect(onUpdate).toHaveBeenLastCalledWith({
        type: 'perpsOperationUpdated',
        operation: expect.objectContaining({ id, state: 'failed', error: 'PerpsInsufficientMargin' }),
      });
    });

  test('a fill read from the activity after a lost response is checked against the size sent', async () => {
    const quote = await prepareNearOpen();
    const id = `slow-partial-${++serial}`;
    jest.mocked(executePerpsOpenFromSwap).mockImplementationOnce((_a, _t, _r, _o, hooks) => {
      hooks.validateBuild?.({ ...nearOpenBuild, activityId: 'activity-4' } as any);
      hooks.onSubmitting?.();
      hooks.onDeposit?.('0xdeposit');
      return Promise.reject(new Error('PerpsUnavailable'));
    });
    jest.mocked(perpsCheckActivityStatus).mockResolvedValueOnce({
      activityStatus: 'completed', status: 'filled', oid: 12, filledSize: '0.0002', avgPrice: '100000',
    });

    onUpdate.mockClear();

    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, id)).toMatchObject({ state: 'running' });
    expect(await settle(id, ['running', 'waiting'])).toMatchObject({
      state: 'completed',
      order: { submittedSize: '0.0004', result: { orderId: 12, filledSize: '0.0002', isPartialFill: true } },
    });
    expect(onUpdate).toHaveBeenLastCalledWith({
      type: 'perpsOperationUpdated',
      operation: expect.objectContaining({ id, state: 'completed', error: 'PerpsPartialFill' }),
    });
  });

  test.each([
    ['PerpsNetworkFeeChanged', 'PerpsNetworkFeeChanged'],
    [EvmSmartAccountError.GaslessFeeAboveLimit, EvmSmartAccountError.GaslessFeeAboveLimit],
    ['unexpected provider response', ''],
  ])('reports a refusal before sending without leaving a record (%s)', async (error, message) => {
    const quote = await prepareNearOpen();
    const id = `refused-${++serial}`;
    jest.mocked(executePerpsOpenFromSwap).mockResolvedValueOnce({ error });

    expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, id)).toMatchObject({ state: 'failed', error });
    expect(await operationsGetAll(account)).toEqual([]);
    expect(readUsageReports()).toMatchObject([
      { operationId: id, kind: 'open', state: 'running', step: 'deposit' },
      {
        operationId: id, kind: 'open', state: 'failed', step: 'deposit', steps: 'deposit:failed,trade:pending',
        errorCode: 'not_sent', message,
      },
    ]);
  });

  describe('isolated margin changes', () => {
    const topUp = { ...draft, amount: '50.000001', funding: 'balance' as const, marginTopUp: true };
    const balance = {
      ...state([position]).positionsByChain.hyperliquid,
      spendableUsdcByDex: { '': '50.000001', xyz: '900' },
    };
    const estimate = {
      marginAmount: '50.000001', maxMarginAmount: '50.000001',
      collateralBefore: '110', collateralAfter: '160.000001',
      liquidationPriceBefore: '90500', liquidationPrice: '85000',
    };
    const action = { type: 'updateIsolatedMargin', asset: 0, isBuy: true, ntli: 50_000_001 };
    const build = {
      address: WALLET, positionId: 'position-1', activityId: 'margin-1',
      updateIsolatedMargin: { action, nonce: 12, hash: '0x1', typedData: {} },
    };

    beforeEach(() => {
      jest.mocked(perpsGetPositions).mockResolvedValue({ positionsByChain: { hyperliquid: balance } } as any);
      jest.spyOn(backend, 'callBackendPost').mockImplementation((path) => Promise.resolve(
        path === '/perps/position/margin/estimate' ? estimate
          : path === '/perps/position/margin/build' ? build
            : { address: WALLET, activityId: 'margin-1', status: 'accepted' },
      ));
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    test('previews from cache, builds from a fresh snapshot and follows acceptance without an order', async () => {
      const signature = { r: '0x1', s: '0x2', v: 27 };
      const signed = { action, nonce: 12, signature };
      const sign = jest.spyOn(perpsSigner, 'signHyperliquidExchangePayload').mockResolvedValue(signed);
      jest.mocked(chains.arbitrum.fetchPrivateKeyString).mockResolvedValue('test');
      jest.mocked(perpsCheckActivityStatus).mockResolvedValue({ activityStatus: 'completed', status: 'ok' });

      await perpsGetSnapshot(account);
      expect(postHyperliquidInfo).toHaveBeenCalledWith(
        { type: 'metaAndAssetCtxs' }, { caller: 'loadDexContexts', isStreamFallback: true },
      );
      jest.mocked(postHyperliquidInfo).mockClear();
      jest.mocked(perpsGetPositions).mockClear();
      expect(await perpsPreviewOrder(account, topUp)).toMatchObject({
        kind: 'marginTopUp', previousCollateral: '100', collateral: '150.000001', estimatedLiquidationPrice: '85000',
      });
      expect(perpsGetPositions).not.toHaveBeenCalled();
      expect(backend.callBackendPost).toHaveBeenCalledWith('/perps/position/margin/estimate', {
        address: WALLET, asset: asset.id, chain: 'hyperliquid', marginAmount: '50.000001',
        buildState: { abstractionMode: 'unifiedAccount', spendableUsdc: '50.000001', position },
      }, expect.anything());

      const quote = await perpsPrepareOrder(account, topUp);
      const refreshed = { ...position, maxLeverage: 40, positionValue: '1001', unrealizedPnl: '11', marginUsed: '111' };
      jest.mocked(backend.callBackendPost).mockResolvedValueOnce({
        ...estimate, collateralBefore: '111', collateralAfter: '161.000001',
      });
      jest.mocked(perpsGetPositions).mockResolvedValue({ positionsByChain: {
        hyperliquid: { ...balance, assetPositions: [{ position: refreshed }] },
      } } as any);
      const id = `margin-${++serial}`;
      expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, id))
        .toMatchObject({ state: 'running', activityId: 'margin-1' });
      expect(await settle(id, ['running', 'waiting'])).toMatchObject({
        state: 'completed', order: { kind: 'marginTopUp', activityId: 'margin-1', amount: '50.000001' },
      });
      expect(perpsCheckActivityStatus).toHaveBeenCalledWith(WALLET, 'margin-1');
      expect(backend.callBackendPost).toHaveBeenCalledWith('/perps/position/margin/build', {
        address: WALLET, asset: asset.id, chain: 'hyperliquid', marginAmount: '50.000001',
        buildState: { abstractionMode: 'unifiedAccount', spendableUsdc: '50.000001', position: refreshed },
      }, expect.anything());
      expect(backend.callBackendPost).toHaveBeenLastCalledWith('/perps/position/execute', {
        address: WALLET, positionId: 'position-1', activityId: 'margin-1', chain: 'hyperliquid',
        fundingSource: 'balance', updateIsolatedMargin: signed,
      }, expect.anything());
      expect(sign).toHaveBeenCalledTimes(1);
      expect(postHyperliquidInfo).not.toHaveBeenCalled();
    });

    test('a change refused by region fails without following its activity', async () => {
      jest.spyOn(perpsSigner, 'signHyperliquidExchangePayload')
        .mockResolvedValue({ action, nonce: 12, signature: { r: '0x1', s: '0x2', v: 27 } });
      jest.mocked(chains.arbitrum.fetchPrivateKeyString).mockResolvedValue('test');
      jest.mocked(backend.callBackendPost).mockImplementation((path) => (
        path === '/perps/position/execute' ? Promise.reject(new ApiServerError('PerpsRegionCloseOnly', 403))
          : Promise.resolve(path === '/perps/position/margin/estimate' ? estimate : build)
      ));
      const quote = await perpsPrepareOrder(account, topUp);
      const id = `margin-region-${++serial}`;
      expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, id))
        .toMatchObject({ state: 'failed', stage: 'finished', error: 'PerpsRegionCloseOnly' });
      expect(await settle(id)).toMatchObject({
        state: 'failed', error: { code: 'order_failed', message: 'PerpsRegionCloseOnly' },
      });
      expect(perpsCheckActivityStatus).not.toHaveBeenCalled();
    });

    test('a change whose data does not match its hash is not signed and lets the next one through', async () => {
      const typedData = {
        primaryType: 'Agent',
        domain: { chainId: 1337, name: 'Exchange', version: '1', verifyingContract: `0x${'0'.repeat(40)}` },
        types: { Agent: [{ name: 'source', type: 'string' }, { name: 'connectionId', type: 'bytes32' }] },
        message: { source: 'a', connectionId: `0x${'1'.repeat(64)}` },
      };
      jest.mocked(chains.arbitrum.fetchPrivateKeyString).mockResolvedValue(`0x${'1'.repeat(64)}`);
      const post = jest.mocked(backend.callBackendPost);
      const refused = await perpsPrepareOrder(account, topUp);
      post.mockResolvedValueOnce(estimate).mockResolvedValueOnce({
        ...build, updateIsolatedMargin: { ...build.updateIsolatedMargin, typedData },
      });
      expect(await perpsExecuteReviewedOrder(account, 'token', refused.id, `margin-${++serial}`)).toMatchObject({
        state: 'failed', stage: 'preparing', error: expect.stringMatching(/^PerpsOrderNotSigned: .*does not match/),
      });

      const next = await perpsPrepareOrder(account, topUp);
      post.mockResolvedValueOnce(estimate).mockRejectedValueOnce(new ApiServerError('HTTP Error 503', 503));
      expect(await perpsExecuteReviewedOrder(account, 'token', next.id, `margin-${++serial}`))
        .toMatchObject({ state: 'failed', stage: 'preparing', error: 'HTTP Error 503' });
      expect(post).not.toHaveBeenCalledWith('/perps/position/execute', expect.anything(), expect.anything());
    });

    test('a wallet funds only additions and cannot silently fall back to the balance', async () => {
      const target = { ...topUp, amount: '150.000001', marginTarget: true, funding: 'bridge' as const };
      jest.mocked(perpsGetPositions).mockResolvedValue({ positionsByChain: {
        hyperliquid: { ...balance, spendableUsdcByDex: { '': '0' } },
      } } as any);
      const post = jest.mocked(backend.callBackendPost);
      const withoutBalance = { ...estimate, maxMarginAmount: '0' };
      post.mockResolvedValueOnce(withoutBalance);
      const quote = await perpsPrepareOrder(account, target);
      expect(quote).toMatchObject({
        kind: 'marginTopUp', marginTopUp: { amount: '50.000001' }, paymentAmount: '50.200001',
        bridgeFee: '0.2', collateral: '150.000001', fundingRequirements: { requiredUsdc: '50.200001' },
        networkFeeLimit: { amount: '12120000000000', isUsdc: false },
      });
      post.mockResolvedValueOnce(withoutBalance);
      // An older server that returns only a balance-funded payload must never get a signature.
      expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `margin-${++serial}`))
        .toMatchObject({ state: 'failed', error: 'PerpsReviewChanged' });
      expect(post).toHaveBeenCalledWith('/perps/position/margin/build', expect.objectContaining({
        marginAmount: '50.000001', fundingSource: 'bridge',
      }), expect.anything());
      expect(chains.arbitrum.fetchPrivateKeyString).not.toHaveBeenCalled();
      await expect(perpsPrepareOrder(account, { ...target, amount: '90' })).rejects.toThrow('PerpsPositionChanged');
    });

    test('margin review reserves the exact wallet token payment', async () => {
      const target = {
        ...draft, amount: '150.000001', marginTopUp: true, marginTarget: true, depositFrom: swapDeposit,
      };
      jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 10_000_000_000n });
      await perpsGetSnapshot(account);
      jest.spyOn(await import('./transfer'), 'checkTransactionDraft')
        .mockResolvedValueOnce({ explainedFee: { fullFee: { nativeSum: 20_000_000n } } } as any);
      const swap = { source: 'nearIntents', amountIn: '5', amountOut: '50.000001' };
      const post = jest.mocked(backend.callBackendPost);
      post.mockResolvedValueOnce({ error: 'Near Intents is not quoting this pair right now' });
      await expect(perpsPreviewOrder(account, target)).rejects.toMatchObject({
        message: 'PerpsRouteUnavailable', symbol: 'GRAM', network: 'TON',
      });
      post.mockResolvedValueOnce({ ...estimate, swapDeposit: swap })
        .mockResolvedValueOnce({ ...estimate, swapDeposit: { ...swap, swapQuoteId: 'live-margin' } });
      expect(await perpsPreviewOrder(account, target)).toMatchObject({ swapDeposit: { amountIn: '5.1' } });
      const quote = await perpsPrepareOrder(account, target);
      expect(quote).toMatchObject({
        funding: 'nearIntents', collateral: '150.000001', paymentAmount: '50.000001',
        originNetworkFee: { amount: '0.02' }, networkFeeLimit: { amount: '20200000', isUsdc: false },
        swapDeposit: { amountIn: '5', tokenId: 'ton:native' }, increaseFromSwap: { swapQuoteId: 'live-margin' },
      });
      expect(post).toHaveBeenLastCalledWith('/perps/position/margin/estimate', expect.objectContaining({
        reserveSwapQuote: true, from: 'ton:native', marginAmount: '50.000001',
      }), expect.anything());
    });

    describe('the decimals of the token that pays', () => {
      const eth = { tokenId: 'arbitrum:native', symbol: 'ETH', blockchain: 'arbitrum' };
      const usdt = { tokenId: TON_USDT_MAINNET.tokenId, symbol: 'USDT', blockchain: 'ton' };
      const unknownContract = 'EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c';
      const unknown = { tokenId: buildTokenId('ton', unknownContract), symbol: 'NEW', blockchain: 'ton' };
      const orders = {
        open: { ...draft, amount: '20', leverage: 2 },
        increase: { ...draft, editing: true, amount: '120' },
        'margin top-up': { ...draft, amount: '150.000001', marginTopUp: true, marginTarget: true },
      };
      const kinds = Object.keys(orders) as (keyof typeof orders)[];

      async function mockQuotes(kind: keyof typeof orders, { tokenId, blockchain }: typeof eth) {
        const swap = { source: 'nearIntents' as const, swapQuoteId: 'live', amountIn: '5' };
        const amountOut = kind === 'margin top-up' ? '50.000001' : '20';
        if (kind === 'open') jest.mocked(perpsGetPositions).mockResolvedValue(state() as any);
        const balances = { [tokenId]: 10n ** 24n, [`${blockchain}:native`]: 10n ** 24n };
        jest.mocked(chains.ton.getWalletAssets).mockResolvedValue(balances);
        jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValue(balances);
        jest.mocked(chains.ton.fetchTokenDecimals).mockResolvedValue(6);
        jest.spyOn(await import('./transfer'), 'checkTransactionDraft')
          .mockResolvedValue({ explainedFee: { fullFee: { nativeSum: 20_000_000n } } } as any);
        jest.mocked(perpsEstimatePosition).mockResolvedValue({
          size: kind === 'open' ? '0.0004' : '0.002', orderValue: kind === 'open' ? '40' : '200', marginRequired: '20',
          swapDeposit: { ...swap, amountOut, originAsset: 'origin', destinationAsset: 'usdc' },
        });
        jest.mocked(backend.callBackendPost).mockResolvedValue({ ...estimate, swapDeposit: { ...swap, amountOut } });
        await perpsGetSnapshot(account);
      }

      test.each(kinds.flatMap((kind) => [
        [kind, 'ETH', eth, 19],
        [kind, 'USDT', usdt, 9],
        [kind, 'a token only the chain knows', unknown, 9],
      ] as const))('are refused at the review when they are not its own: %s paid in %s', async (
        kind, _name, token, decimals,
      ) => {
        await mockQuotes(kind, token);

        await expect(perpsPrepareOrder(account, { ...orders[kind], depositFrom: { ...token, decimals } }))
          .rejects.toThrow('PerpsReviewChanged');
      });

      test.each(kinds.flatMap((kind) => [
        [kind, 'ETH', eth, 18],
        [kind, 'USDT', usdt, 6],
        [kind, 'a token only the chain knows', unknown, 6],
      ] as const))('are kept by the review when they are its own: %s paid in %s', async (
        kind, _name, token, decimals,
      ) => {
        await mockQuotes(kind, token);
        const order = { ...orders[kind], depositFrom: { ...token, decimals } };

        await expect(perpsPreviewOrder(account, order)).resolves.toMatchObject({ id: '' });
        expect(chains.ton.fetchTokenDecimals).not.toHaveBeenCalled();
        await expect(perpsPrepareOrder(account, order))
          .resolves.toMatchObject({ swapDeposit: { tokenId: token.tokenId, decimals } });
        expect(chains.ton.fetchTokenDecimals).toHaveBeenCalledTimes(token === unknown ? 1 : 0);
      });
    });

    test('targets invested collateral, releases only the excess and needs no spendable USDC', async () => {
      // $110 equity includes $10 unrealized profit. At 10x the $1,000 position must keep $100 equity.
      const target = { ...topUp, amount: '90', marginTarget: true };
      const removal = {
        ...estimate, marginAmount: '-10', maxMarginAmount: '0', maxRemovableMargin: '10',
        collateralAfter: '100', liquidationPrice: '91500',
      };
      jest.mocked(perpsGetPositions).mockResolvedValue({ positionsByChain: {
        hyperliquid: { ...balance, spendableUsdcByDex: { '': '0' } },
      } } as any);
      await perpsGetSnapshot(account);
      const above = { ...target, amount: '89.999999' };
      const invalid = {
        ...removal, marginAmount: '-10.000001', collateralAfter: '99.999999', liquidationPrice: undefined,
      };
      const post = jest.mocked(backend.callBackendPost);
      post.mockResolvedValueOnce(invalid).mockResolvedValueOnce(invalid);
      expect(await perpsPreviewOrder(account, above)).toMatchObject({
        id: '', marginTopUp: { minimumCollateral: '90', maxRemovableMargin: '10', error: 'PerpsInsufficientMargin' },
      });
      await expect(perpsPrepareOrder(account, above)).rejects.toThrow('PerpsInsufficientMargin');
      await expect(perpsPrepareOrder(account, { ...target, amount: '100' })).rejects.toThrow('PerpsUnchanged');
      await expect(perpsPrepareOrder(account, { ...target, amount: '0' })).rejects.toThrow('PerpsInvalidAmount');

      const update = { ...action, ntli: -10_000_000 };
      const typedData = {
        primaryType: 'Agent',
        domain: { chainId: 1337, name: 'Exchange', version: '1', verifyingContract: `0x${'0'.repeat(40)}` },
        types: { Agent: [{ name: 'source', type: 'string' }, { name: 'connectionId', type: 'bytes32' }] },
        // Hyperliquid's hash of `update` with nonce 12
        message: {
          source: 'a', connectionId: '0xd102fd69479379e3310a4c9179dc0be8a7c2806652627c5bb00a1cb0311789e1',
        },
      };
      const payload = { ...build.updateIsolatedMargin, action: update, typedData };
      const privateKey = `0x${'1'.repeat(64)}`;
      const signer = { network: 'mainnet' as const, address: WALLET, privateKey };
      await expect(perpsSigner.signHyperliquidExchangePayload(signer, payload)).rejects.toThrow('ntli');
      await expect(perpsSigner.signHyperliquidExchangePayload(signer, payload, {
        expectedIsolatedMarginNtli: -9_999_999,
      })).rejects.toThrow('ntli');
      jest.mocked(chains.arbitrum.fetchPrivateKeyString).mockResolvedValue(privateKey);
      post.mockResolvedValueOnce(removal).mockResolvedValueOnce(removal)
        .mockResolvedValueOnce({ ...build, updateIsolatedMargin: payload })
        .mockResolvedValueOnce({ address: WALLET, activityId: 'margin-1', status: 'ok' });
      const quote = await perpsPrepareOrder(account, target);
      expect(quote).toMatchObject({
        kind: 'marginRemoval', inputAmount: '90', paymentAmount: '10', collateral: '90', previousCollateral: '100',
        leverage: 10, previousLeverage: 10, size: '0.01', previousSize: '0.01', estimatedLiquidationPrice: '91500',
      });
      expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `margin-${++serial}`))
        .toMatchObject({ state: 'completed', kind: 'marginRemoval' });
      expect(post).toHaveBeenCalledWith('/perps/position/margin/build', {
        address: WALLET, asset: asset.id, chain: 'hyperliquid', marginAmount: '-10',
        buildState: { abstractionMode: 'unifiedAccount', spendableUsdc: '0', position },
      }, expect.anything());
      expect(post).toHaveBeenLastCalledWith('/perps/position/execute', {
        address: WALLET, chain: 'hyperliquid', positionId: 'position-1', activityId: 'margin-1',
        fundingSource: 'balance', updateIsolatedMargin: { action: update, nonce: 12, signature: expect.any(Object) },
      }, expect.anything());
    });

    test('refuses a restricted removal and a build that reverses the reviewed transfer', async () => {
      const target = { ...topUp, amount: '99', marginTarget: true };
      const removal = { ...estimate, marginAmount: '-1', maxRemovableMargin: '10', collateralAfter: '109' };
      jest.mocked(backend.callBackendPost)
        .mockResolvedValueOnce({ ...removal, maxRemovableMargin: '0', removalRestricted: true })
        .mockResolvedValueOnce(removal).mockResolvedValueOnce(removal)
        .mockResolvedValueOnce({
          ...build, updateIsolatedMargin: { ...build.updateIsolatedMargin, action: { ...action, ntli: 1_000_000 } },
        });
      await expect(perpsPrepareOrder(account, target)).rejects.toThrow('PerpsMarketUnavailable');
      const quote = await perpsPrepareOrder(account, target);
      expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `margin-${++serial}`))
        .toMatchObject({ state: 'failed', error: 'PerpsReviewChanged' });
      expect(chains.arbitrum.fetchPrivateKeyString).not.toHaveBeenCalled();
    });

    test('a short can add one micro-USDC without an estimated liquidation price', async () => {
      const short = { ...position, szi: '-0.01' };
      jest.mocked(perpsGetPositions).mockResolvedValue({ positionsByChain: {
        hyperliquid: { ...balance, assetPositions: [{ position: short }] },
      } } as any);
      const update = { ...action, ntli: 1 };
      jest.spyOn(perpsSigner, 'signHyperliquidExchangePayload').mockResolvedValue({
        action: update, nonce: 12, signature: { r: '0x1', s: '0x2', v: 27 },
      });
      jest.mocked(chains.arbitrum.fetchPrivateKeyString).mockResolvedValue('test');
      const price = {
        ...estimate, marginAmount: '0.000001', collateralAfter: '110.000001', liquidationPrice: undefined,
      };
      jest.mocked(backend.callBackendPost).mockResolvedValueOnce(price).mockResolvedValueOnce(price)
        .mockResolvedValueOnce({ ...build, updateIsolatedMargin: { ...build.updateIsolatedMargin, action: update } })
        .mockResolvedValueOnce({ address: WALLET, activityId: 'margin-1', status: 'ok' });
      const quote = await perpsPrepareOrder(account, { ...topUp, side: 'short', amount: '0.000001' });
      expect(quote.estimatedLiquidationPrice).toBeUndefined();
      expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `margin-${++serial}`))
        .toMatchObject({ state: 'completed', kind: 'marginTopUp' });
    });

    test('rejects invalid amounts, insufficient balance and missing book data before estimating', async () => {
      await expect(perpsPreviewOrder(account, topUp)).rejects.toThrow('PerpsIncompleteData');
      expect(perpsGetPositions).not.toHaveBeenCalled();
      await expect(perpsPrepareOrder(account, { ...topUp, amount: '0.0000001' })).rejects.toThrow('PerpsInvalidAmount');
      await expect(perpsPrepareOrder(account, { ...topUp, amount: '51' })).rejects.toThrow('PerpsInsufficientBalance');
      jest.mocked(perpsGetPositions).mockResolvedValue(state([position]) as any);
      await expect(perpsPrepareOrder(account, topUp)).rejects.toThrow('PerpsIncompleteData');
      expect(backend.callBackendPost).not.toHaveBeenCalled();
    });

    test('a pending top-up resumes by activity ID without another signature or execute request', async () => {
      const id = `pending-margin-${++serial}`;
      storeRecord({
        id, state: 'waiting', steps: [{ id: 'trade', state: 'running' }],
        order: { kind: 'marginTopUp', assetId: asset.id, amount: '50.000001', address: WALLET, activityId: 'margin-1' },
      });
      jest.mocked(perpsCheckActivityStatus).mockResolvedValue({ activityStatus: 'failed', status: 'error: rejected' });
      initOperations((update) => updates.push(update));
      expect(await settle(id, ['running', 'waiting'])).toMatchObject({
        state: 'failed', error: { code: 'order_failed', message: 'PerpsOrderNotPlaced' },
      });
      expect(perpsCheckActivityStatus).toHaveBeenCalledWith(WALLET, 'margin-1');
      expect(backend.callBackendPost).not.toHaveBeenCalled();
    });

    test.each([
      { updateLeverage: { action: { type: 'updateLeverage' } } },
      { updateIsolatedMargin: { ...build.updateIsolatedMargin, action: { ...action, asset: 1 } } },
      { updateIsolatedMargin: { ...build.updateIsolatedMargin, action: { ...action, isBuy: false } } },
    ])('rejects a different build before unlocking the wallet (%#)', async (change) => {
      const quote = await perpsPrepareOrder(account, topUp);
      jest.mocked(backend.callBackendPost).mockResolvedValueOnce(estimate)
        .mockResolvedValueOnce({ ...build, ...change });
      expect(await perpsExecuteReviewedOrder(account, 'token', quote.id, `margin-${++serial}`))
        .toMatchObject({ state: 'failed', error: 'PerpsReviewChanged' });
      expect(chains.arbitrum.fetchPrivateKeyString).not.toHaveBeenCalled();
    });

    test('a changed estimate stops before build and a changed signed amount stops before unlock', async () => {
      const review = await perpsPrepareOrder(account, { ...topUp, amount: '150.000001', marginTarget: true });
      expect(review).toMatchObject({ kind: 'marginTopUp', paymentAmount: '50.000001', collateral: '150.000001' });
      jest.mocked(backend.callBackendPost).mockResolvedValueOnce({ ...estimate, liquidationPrice: '86000' });
      expect(await perpsExecuteReviewedOrder(account, 'token', review.id, `margin-${++serial}`))
        .toMatchObject({ state: 'failed', error: 'PerpsReviewChanged' });
      expect(backend.callBackendPost).toHaveBeenCalledTimes(2);
      const next = await perpsPrepareOrder(account, topUp);
      jest.mocked(backend.callBackendPost).mockResolvedValueOnce(estimate).mockResolvedValueOnce({
        ...build, updateIsolatedMargin: { ...build.updateIsolatedMargin, action: { ...action, ntli: 50_000_000 } },
      });
      expect(await perpsExecuteReviewedOrder(account, 'token', next.id, `margin-${++serial}`))
        .toMatchObject({ state: 'failed', error: 'PerpsReviewChanged' });
      expect(chains.arbitrum.fetchPrivateKeyString).not.toHaveBeenCalled();
    });
  });

  test('after a restart, a sent deposit follows the backend activity to the fill', async () => {
    const id = `restored-deposit-${++serial}`;
    storeRecord({
      id,
      state: 'running',
      steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'running' }],
      order: {
        kind: 'open', assetId: asset.id, side: 'long', address: WALLET, activityId: 'activity-1', amount: '20',
        deposit: { tokenId: 'ton:native', symbol: 'TON', amount: '5', txHash: '0xdeposit' },
      },
    });
    jest.mocked(perpsCheckActivityStatus)
      .mockResolvedValueOnce({ activityStatus: 'pending' })
      .mockResolvedValueOnce({
        activityStatus: 'completed', status: 'filled', oid: 7, filledSize: '0.0004', avgPrice: '100000',
      });

    await operationsResume(id);

    expect(await settle(id)).toMatchObject({
      state: 'completed', order: { result: { orderId: 7, filledSize: '0.0004', averagePrice: '100000' } },
    });
    expect(perpsCheckActivityStatus).toHaveBeenCalledTimes(2);
    expect(perpsCheckActivityStatus).toHaveBeenNthCalledWith(1, WALLET, 'activity-1');
    expect(perpsCheckActivityStatus).toHaveBeenNthCalledWith(2, WALLET, 'activity-1');
    expect(onUpdate).toHaveBeenLastCalledWith({
      type: 'perpsOperationUpdated', operation: expect.objectContaining({ id, state: 'completed', orderId: 7 }),
    });
  });

  test.each([
    { submittedSize: '0.0004', filledSize: 'N/A', result: { orderId: 7 } },
    { submittedSize: 'N/A', filledSize: '0.0002', result: { orderId: 7, filledSize: '0.0002' } },
  ])('a filled activity stays completed with sizes $filledSize of $submittedSize', async ({
    submittedSize, filledSize, result,
  }) => {
    const id = `restored-deposit-${++serial}`;
    storeRecord({
      id,
      state: 'running',
      steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'running' }],
      order: {
        kind: 'open', assetId: asset.id, side: 'long', address: WALLET, activityId: 'activity-1', amount: '20',
        deposit: { tokenId: 'ton:native', symbol: 'TON', amount: '5', txHash: '0xdeposit' }, submittedSize,
      },
    });
    jest.mocked(perpsCheckActivityStatus).mockResolvedValueOnce({
      activityStatus: 'completed', status: 'filled', oid: 7, filledSize,
    });

    await operationsResume(id);

    const settled = await settle(id);
    expect(settled.state).toBe('completed');
    expect(settled.order.result).toEqual(result);
  });

  test('after a restart, unwithdrawn proceeds wait for an authorization, which withdraws them', async () => {
    const id = `restored-close-${++serial}`;
    storeRecord({
      id,
      state: 'needsAuthorization',
      steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'pending' }],
      order: {
        kind: 'close', assetId: asset.id, side: 'long', address: WALLET, amount: '99.77', withdrawalAmount: '99.97',
        result: { orderId: 7, filledSize: '0.005', isPartialFill: true },
      },
    });

    expect(await perpsReconcileOperation(account, savedOperation('completed', id))).toMatchObject({
      state: 'partial', stage: 'withdrawal', orderId: 7, error: 'PerpsPartialFill',
    });
    await operationsResume(id);
    expect(await settle(id)).toMatchObject({ state: 'needsAuthorization' });
    expect(perpsWithdrawReleasedMargin).not.toHaveBeenCalled();

    jest.mocked(perpsWithdrawReleasedMargin).mockResolvedValueOnce({
      phase: 'completed', withdrawResult: { status: 'ok' },
    } as any);
    updates.length = 0;
    await operationsResume(id, 'token');

    expect(await settle(id)).toMatchObject({
      state: 'completed', steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'done' }],
      order: { result: { orderId: 7, isPartialFill: true } },
    });
    expect(onUpdate).toHaveBeenLastCalledWith({
      type: 'perpsOperationUpdated',
      operation: expect.objectContaining({ id, state: 'completed', error: 'PerpsPartialFill' }),
    });
    expect(perpsBuildWithdrawal).toHaveBeenCalledWith({
      chain: 'hyperliquid', address: WALLET, asset: asset.id, amountUsdc: '99.97',
    });
    expect(perpsWithdrawReleasedMargin).toHaveBeenCalledWith(
      account, 'token', expect.objectContaining({ amountUsdc: '99.97' }), expect.any(Function),
    );
  });

  test('finishing a withdrawal waits while another order of the account is under way', async () => {
    const quote = await perpsPrepareOrder(account, draft);
    const sending = new Deferred<Awaited<ReturnType<typeof executePerpsOpenPosition>>>();
    jest.mocked(executePerpsOpenPosition).mockImplementationOnce((_a, _t, _r, hooks) => {
      hooks?.onSubmitting?.();
      return sending.promise;
    });
    const order = perpsExecuteReviewedOrder(account, 'token', quote.id, `busy-${++serial}`);
    const id = `waiting-close-${++serial}`;
    storeRecord({
      id,
      state: 'needsAuthorization',
      steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'pending' }],
      order: {
        kind: 'close', assetId: asset.id, side: 'long', address: WALLET, amount: '99.77', withdrawalAmount: '99.97',
      },
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    await operationsResume(id, 'token');

    expect(await settle(id)).toMatchObject({ state: 'needsAuthorization' });
    expect(perpsBuildWithdrawal).not.toHaveBeenCalled();
    sending.resolve({ address: WALLET, rawResponse: {}, status: 'filled', depositTxHash: '0xnext' });
    await order;
  });

  test.each([
    { kind: 'reduce' as const, requested: '5', expected: { amountUsdc: '5' } },
    { kind: 'close' as const, requested: undefined, expected: {} },
  ])('after a restart, a $kind withdraws at most what it asked for before the venue named the amount', async ({
    kind, requested, expected,
  }) => {
    const id = `restored-${kind}-${++serial}`;
    storeRecord({
      id,
      state: 'needsAuthorization',
      steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'pending' }],
      order: {
        kind, assetId: asset.id, side: 'long', address: WALLET, amount: '99.77', withdrawalRequestedAmount: requested,
      },
    });
    jest.mocked(perpsWithdrawReleasedMargin).mockResolvedValueOnce({
      phase: 'completed', withdrawResult: { status: 'ok' },
    } as any);

    await operationsResume(id, 'token');
    await settle(id);

    expect(perpsBuildWithdrawal).toHaveBeenCalledWith({
      chain: 'hyperliquid', address: WALLET, asset: asset.id, ...expected,
    });
  });

  test('after a restart, a reduce that sold less withdraws what it freed', async () => {
    const id = `restored-sold-less-${++serial}`;
    storeRecord({
      id,
      state: 'needsAuthorization',
      steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'pending' }],
      order: {
        kind: 'reduce', assetId: asset.id, side: 'short', address: WALLET, amount: '44.77',
        withdrawalRequestedAmount: '45', submittedSize: '0.0005', result: { orderId: 7, filledSize: '0.0003' },
      },
    });

    await operationsResume(id, 'token');
    await settle(id);

    expect(perpsBuildWithdrawal).toHaveBeenCalledWith(expect.objectContaining({ amountUsdc: '27' }));
  });

  test('Classic recovers the reduction limit and partial fill from the journal after a restart', async () => {
    const id = `restored-reduce-${++serial}`;
    storeRecord({
      id,
      state: 'needsAuthorization',
      steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'pending' }],
      order: {
        kind: 'reduce', assetId: asset.id, side: 'long', address: WALLET, amount: '4.8', withdrawalRequestedAmount: '5',
        result: { orderId: 7, isPartialFill: true },
      },
    });
    await perpsReconcileOperation(account, { ...savedOperation('completed', id), kind: 'reduce' });
    jest.mocked(perpsBuildWithdrawal).mockResolvedValue({
      address: WALLET, withdraw: perpsWithdrawalFixture(WALLET, '5'),
    });

    await expect(perpsPrepareWithdrawal(account, id)).resolves.toBe('5');
    expect(perpsBuildWithdrawal).toHaveBeenCalledWith(expect.objectContaining({ amountUsdc: '5' }));
    jest.mocked(perpsWithdrawReleasedMargin).mockRejectedValueOnce(new Error(ApiCommonError.InvalidPassword));
    expect((await perpsRetryWithdrawal(account, 'expired', id)).state).toBe('partial');
    await perpsPrepareWithdrawal(account, id);
    jest.mocked(perpsWithdrawReleasedMargin).mockResolvedValueOnce({
      phase: 'completed', withdrawResult: { status: 'ok' },
    } as any);
    expect(await perpsRetryWithdrawal(account, 'token', id)).toMatchObject({
      state: 'completed', error: 'PerpsPartialFill',
    });
  });

  test('a withdrawal reviewed with a journal cannot fall back to a legacy retry if the record disappears', async () => {
    const id = `missing-withdrawal-${++serial}`;
    storeRecord({
      id,
      state: 'needsAuthorization',
      steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'pending' }],
      order: { kind: 'close', assetId: asset.id, side: 'long', address: WALLET, amount: '99.77' },
    });
    await perpsReconcileOperation(account, savedOperation('completed', id));
    await perpsPrepareWithdrawal(account, id);
    stored.operations = {};
    expect(await perpsRetryWithdrawal(account, 'token', id)).toMatchObject({
      state: 'unknown', stage: 'withdrawal',
    });
    expect(perpsWithdrawReleasedMargin).not.toHaveBeenCalled();
    await expect(perpsPrepareWithdrawal(account, id)).rejects.toThrow('PerpsInvalidOperation');
  });

  test('a restored close cannot withdraw from another wallet under the same account ID', async () => {
    const id = `other-wallet-${++serial}`;
    storeRecord({
      id,
      state: 'needsAuthorization',
      steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'pending' }],
      order: { kind: 'close', assetId: asset.id, side: 'long', address: '0xother', amount: '99.77' },
    });
    await perpsReconcileOperation(account, savedOperation('completed', id));
    await expect(perpsPrepareWithdrawal(account, id)).rejects.toThrow('PerpsInvalidOperation');
    expect(perpsBuildWithdrawal).not.toHaveBeenCalled();
  });

  test('after a restart, a withdrawal the app stopped while sending is never sent again', async () => {
    const id = `restored-sending-${++serial}`;
    storeRecord({
      id,
      state: 'running',
      steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'running' }],
      order: {
        kind: 'close', assetId: asset.id, side: 'long', address: WALLET, amount: '99.77', withdrawalAmount: '99.97',
      },
    });

    await operationsResume(id, 'token');

    expect(await settle(id)).toMatchObject({ state: 'needsAttention', error: { code: 'withdrawal_uncertain' } });
    expect(await perpsReconcileOperation(account, savedOperation('partial', id))).toMatchObject({
      state: 'unknown', stage: 'withdrawal',
    });
    await expect(perpsPrepareWithdrawal(account, id)).rejects.toThrow('PerpsInvalidOperation');
    expect(perpsBuildWithdrawal).not.toHaveBeenCalled();
    expect(perpsWithdrawReleasedMargin).not.toHaveBeenCalled();
  });

  test('reconciling an order recorded as running keeps it running and follows it to its end', async () => {
    const id = `reconciled-${++serial}`;
    storeRecord({
      id,
      state: 'running',
      steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'running' }],
      order: {
        kind: 'open', assetId: asset.id, side: 'long', address: WALLET, activityId: 'activity-2', amount: '20',
        deposit: { tokenId: ARBITRUM_USDC_MAINNET.tokenId, symbol: 'USDC', amount: '20.2', txHash: '0xdeposit' },
      },
    });
    jest.mocked(perpsCheckActivityStatus).mockResolvedValueOnce({
      activityStatus: 'completed', status: 'filled', oid: 9,
    });
    const saved = { ...savedOperation('unknown', id), kind: 'open' as const, stage: 'trade' as const };

    expect(await perpsReconcileOperation(account, saved))
      .toMatchObject({ state: 'running', canOpenOtherMarkets: true });
    expect(await settle(id)).toMatchObject({ state: 'completed' });
    expect(await perpsReconcileOperation(account, saved)).toMatchObject({ state: 'completed', orderId: 9 });
  });

  test('dismissing an order that waits on the backend lets the next balance action through', async () => {
    const id = `dismissed-${++serial}`;
    storeRecord({
      id,
      state: 'running',
      steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'running' }],
      order: {
        kind: 'open', assetId: asset.id, side: 'long', address: WALLET, activityId: 'activity-4', amount: '20',
        deposit: { tokenId: ARBITRUM_USDC_MAINNET.tokenId, symbol: 'USDC', amount: '20.2', txHash: '0xdeposit' },
      },
    });
    const start = Date.now();
    const clock = jest.spyOn(Date, 'now');
    // The backend has not placed the order by the time the app stops following it
    jest.mocked(perpsCheckActivityStatus).mockImplementationOnce(() => {
      clock.mockReturnValue(start + 2 * PERPS_SWAP_DEPOSIT_EXECUTE_TIMEOUT_MS);
      return Promise.resolve({ activityStatus: 'pending' });
    });
    await perpsReconcileOperation(account, { ...savedOperation('unknown', id), kind: 'open', stage: 'trade' });
    try {
      expect(await settle(id)).toMatchObject({ state: 'waiting' });
    } finally {
      clock.mockRestore();
    }
    jest.mocked(executePerpsWithdrawMargin).mockResolvedValue({ address: WALLET, status: 'ok', rawResponse: {} });
    await expect(perpsWithdrawMargin(account, 'token', '10.2')).rejects.toThrow('PerpsOperationPending');

    await operationsDismiss(id);

    expect(await perpsWithdrawMargin(account, 'token', '10.2')).toMatchObject({ status: 'ok' });
  });

  test('a margin change with an uncertain deposit stops blocking trading once the backend gave up on it', async () => {
    const id = `abandoned-margin-${++serial}`;
    storeRecord({
      id,
      state: 'needsAttention',
      steps: [{ id: 'deposit', state: 'failed' }, { id: 'trade', state: 'pending' }],
      order: {
        kind: 'marginTopUp', assetId: asset.id, side: 'long', address: WALLET, activityId: 'margin-3', amount: '20',
        deposit: { tokenId: ARBITRUM_USDC_MAINNET.tokenId, symbol: 'USDC', amount: '20.2' },
      },
      error: { code: 'deposit_uncertain', message: 'PerpsOrderNotPlaced' },
    });
    const saved = { ...savedOperation('unknown', id), kind: 'marginTopUp' as const, stage: 'deposit' as const };
    expect(await perpsReconcileOperation(account, saved)).toMatchObject({ state: 'unknown', stage: 'deposit' });

    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 3 * PERPS_SWAP_DEPOSIT_EXECUTE_TIMEOUT_MS);
    try {
      expect(await perpsReconcileOperation(account, saved)).toMatchObject({ state: 'unknown', stage: 'finished' });
    } finally {
      clock.mockRestore();
    }
  });

  test.each(['deposit_uncertain', 'order_uncertain'] as const)(
    'dismissing a margin change that stopped as %s stops it from blocking trading',
    async (code) => {
      const id = `dismissed-margin-${++serial}`;
      storeRecord({
        id,
        state: 'needsAttention',
        steps: [{ id: 'deposit', state: 'failed' }, { id: 'trade', state: 'pending' }],
        order: {
          kind: 'marginTopUp', assetId: asset.id, side: 'long', address: WALLET, activityId: 'margin-2', amount: '20',
          deposit: { tokenId: ARBITRUM_USDC_MAINNET.tokenId, symbol: 'USDC', amount: '20.2' },
        },
        error: { code, message: 'PerpsOrderNotPlaced' },
      });
      const saved = {
        ...savedOperation('unknown', id), kind: 'marginTopUp' as const, stage: 'deposit' as const,
      };
      expect((await perpsReconcileOperation(account, saved)).stage).not.toBe('finished');

      await operationsDismiss(id);

      expect(onUpdate).toHaveBeenLastCalledWith({
        type: 'perpsOperationUpdated', operation: expect.objectContaining({ id, state: 'unknown', stage: 'finished' }),
      });
      expect(await perpsReconcileOperation(account, saved)).toMatchObject({ state: 'unknown', stage: 'finished' });
      expect(stored.operations[id]).toMatchObject({ state: 'cancelled', error: { code } });
    },
  );

  test.each([
    ['that waits', 'waiting'],
    ['an earlier session left running', 'running'],
  ] as const)('the SDK follows an order %s with no client asking', async (_, state) => {
    const id = `unattended-${++serial}`;
    storeRecord({
      id,
      state,
      steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'running' }],
      order: {
        kind: 'open', assetId: asset.id, side: 'long', address: WALLET, activityId: 'activity-5', amount: '20',
        deposit: { tokenId: 'ton:native', symbol: 'TON', amount: '5', txHash: '0xdeposit' },
      },
    });
    jest.mocked(perpsCheckActivityStatus).mockResolvedValueOnce({
      activityStatus: 'failed', status: 'error: timed_out',
    });

    initOperations((update) => updates.push(update));

    expect(await settle(id, ['running', 'waiting'])).toMatchObject({
      state: 'needsAttention', error: { code: 'order_failed', message: 'PerpsOrderNotPlaced' },
    });
    expect(perpsCheckActivityStatus).toHaveBeenCalledWith(WALLET, 'activity-5');
  });

  const followedOrder: ApiPerpsOrderOperation['order'] = {
    kind: 'open', assetId: asset.id, side: 'long', address: WALLET, activityId: 'activity-7', amount: '20',
    deposit: { tokenId: 'ton:native', symbol: 'TON', amount: '5', txHash: '0xdeposit' },
  };

  test.each([
    ['open', 'error: Order must have minimum value of $10. asset=0', 'credited', 'failed', 'PerpsOrderTooSmall'],
    ['leverage', 'error: Insufficient margin to place order. asset=0', 'credited', 'failed', 'PerpsInsufficientMargin'],
    ['open', 'error: Price too far from oracle', 'credited', 'failed', 'PerpsOrderNotPlaced'],
    ['open', undefined, 'credited', 'failed', 'PerpsOrderNotPlaced'],
    ['open', 'error: Near Intents deposit refunded', 'refunded', 'unknown', 'PerpsOrderNotPlaced'],
  ] as const)('a followed %s that ends with "%s" and its deposit %s reads as %s with %s', async (
    kind, status, depositStatus, state, error,
  ) => {
    const id = `followed-${++serial}`;
    storeRecord({
      id, state: 'waiting', steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'running' }],
      order: { ...followedOrder, kind },
    });
    jest.mocked(perpsCheckActivityStatus).mockResolvedValueOnce({ activityStatus: 'failed', depositStatus, status });

    initOperations((update) => updates.push(update));

    expect((await settle(id, ['running', 'waiting'])).error).toMatchObject({ message: error });
    expect(onUpdate).toHaveBeenLastCalledWith({
      type: 'perpsOperationUpdated', operation: expect.objectContaining({ id, state, error }),
    });
  });

  test('an order the backend never took up reads as not placed', async () => {
    const id = `abandoned-${++serial}`;
    storeRecord({
      id, state: 'waiting', steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'running' }],
      order: followedOrder,
    });
    const start = Date.now();
    const clock = jest.spyOn(Date, 'now');
    jest.mocked(perpsCheckActivityStatus).mockImplementationOnce(() => {
      clock.mockReturnValue(start + 4 * PERPS_SWAP_DEPOSIT_EXECUTE_TIMEOUT_MS);
      return Promise.resolve({ activityStatus: 'inited' });
    });
    try {
      initOperations((update) => updates.push(update));
      expect(await settle(id, ['running', 'waiting'])).toMatchObject({
        state: 'needsAttention', error: { code: 'order_failed', message: 'PerpsOrderNotPlaced' },
      });
    } finally {
      clock.mockRestore();
    }
  });

  test.each([
    ['error: Insufficient margin to place order. asset=0', 'PerpsInsufficientMargin'],
    ['PerpsInsufficientMargin', 'PerpsInsufficientMargin'],
    ['The order did not go through.', 'PerpsOrderNotPlaced'],
    ['The backend did not take up the order.', 'PerpsOrderNotPlaced'],
  ])('a stored record of a failed order with "%s" reads as %s', async (message, error) => {
    const id = `stopped-${++serial}`;
    storeRecord({
      id, state: 'needsAttention', steps: [{ id: 'deposit', state: 'done' }, { id: 'trade', state: 'failed' }],
      order: followedOrder, error: { code: 'order_failed', message },
    });

    expect(await perpsReconcileOperation(account, { ...savedOperation('unknown', id), kind: 'open' }))
      .toMatchObject({ id, state: 'failed', error });
  });
});

test('a balance deposit requires a known quote, reviewed wallet and live unified mode before signing', async () => {
  const usdc = { tokenId: ARBITRUM_USDC_MAINNET.tokenId, chain: 'arbitrum' as const, decimals: 6, symbol: 'USDC' };
  // The user asks for 50 USDC on the Futures Balance, and the wallet burns 50.2 with the 0.2 bridge fee
  const prepare = () => perpsPrepareBalanceDeposit(account, '50', usdc, false);
  let quoteId = 'missing';
  const submit = () => perpsSubmitBalanceDeposit(account, 'token', quoteId);
  await expect(submit()).rejects.toThrow('PerpsQuoteExpired');
  expect(submitPerpsUnifiedBalanceDeposit).not.toHaveBeenCalled();

  setBackendConfigCache({
    country: 'DE', isLimited: false, isUpdateRequired: false, now: 0, enabledFeatures: ['futures'],
  });
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValueOnce({
    [ARBITRUM_USDC_MAINNET.tokenId]: 51_200000n,
  });
  expect(await prepare()).toMatchObject({
    address: WALLET, receiveAmount: '50', bridgeFee: '0.2',
    source: { tokenId: ARBITRUM_USDC_MAINNET.tokenId, chain: 'arbitrum', amount: depositFixture.amountUsdc },
    networkFee: { amount: '1', symbol: 'USDC', isMaximum: true },
  });
  const nativeToken = getChainConfig('arbitrum').nativeToken;
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValueOnce({
    [nativeToken.tokenId]: 24_000_000_000_000n, [ARBITRUM_USDC_MAINNET.tokenId]: 51_200000n,
  });
  expect((await prepare()).networkFee?.symbol).toBe('USDC');
  jest.mocked(chains.arbitrum.getWalletAssets).mockResolvedValueOnce({
    [ARBITRUM_USDC_MAINNET.tokenId]: 51_199999n,
  });
  await expect(prepare()).rejects.toThrow('PerpsInsufficientUsdc');
  await expect(submit()).rejects.toThrow('PerpsQuoteExpired');
  const quote = await prepare();
  quoteId = quote.id!;
  const clock = jest.spyOn(Date, 'now').mockReturnValue(quote.expiresAt! + 1);
  await expect(submit()).rejects.toThrow('PerpsQuoteExpired');
  clock.mockRestore();
  quoteId = (await prepare()).id!;
  jest.mocked(fetchStoredChainAccount).mockResolvedValueOnce({
    type: 'mnemonic', byChain: { arbitrum: { address: '0x2222222222222222222222222222222222222222' } },
  } as any);
  await expect(submit()).rejects.toThrow('PerpsReviewChanged');
  quoteId = (await prepare()).id!;
  jest.mocked(postHyperliquidInfo).mockResolvedValueOnce('portfolioMargin').mockResolvedValue('unifiedAccount');
  await expect(submit()).rejects.toThrow('PerpsDepositRequiresUnified');
  expect(submitPerpsUnifiedBalanceDeposit).not.toHaveBeenCalled();

  const pending = new Deferred<{ isPending: true }>();
  const started = new Deferred<void>();
  jest.mocked(submitPerpsUnifiedBalanceDeposit).mockImplementation(() => {
    started.resolve();
    return pending.promise;
  });
  quoteId = (await prepare()).id!;
  const first = submit();
  await started.promise;
  await expect(submit()).rejects.toThrow('PerpsOperationPending');
  pending.resolve({ isPending: true });
  await expect(first).resolves.toEqual({ isPending: true });
  expect(submitPerpsUnifiedBalanceDeposit).toHaveBeenCalledWith(
    account, 'token', {
      chain: 'hyperliquid', address: WALLET, amount: depositFixture.amountUsdc,
      buildState: { abstractionMode: 'unifiedAccount' },
    },
    expect.objectContaining({ networkFee: { amount: '0.000048', symbol: 'ETH' } }),
  );
  await expect(submit()).rejects.toThrow('PerpsQuoteExpired');
});

test('one authorization pays the firm origin quote into unified Futures without an order', async () => {
  const config = {
    country: 'DE' as const, isLimited: false, isUpdateRequired: false, now: 0, enabledFeatures: ['futures'],
    perpsRegionAccess: 'available' as const,
  };
  setBackendConfigCache(config);
  const from = 'ton:native';
  const fromAddress = await fetchStoredAddress(account, 'ton');
  const asset = { tokenId: from, chain: 'ton' as const, decimals: 9, symbol: 'GRAM' };
  jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ [from]: 10_000_000_000n });
  const prepare = (firm: boolean) => perpsPrepareBalanceDeposit(account, '5', asset, firm);
  jest.mocked(perpsQuoteBalanceDeposit).mockImplementation(({ dry }) => Promise.resolve({
    source: 'nearIntents', amountIn: dry ? '2' : '2.1', amountOut: '5', correlationId: 'funding-id',
    destinationAsset: '1cs_v1:hypercore:hip1:0x6d1e7cde53ba9467b783cb7c530ce054',
    depositAddress: dry ? undefined : 'funding-address', depositMemo: dry ? undefined : 'funding-memo',
  }));
  const mfaRefill = { toAddress: 'extension-address', amount: 3_000_002n };
  const draft = jest.mocked(chains.ton.checkTransactionDraft).mockResolvedValue({
    mfaRefill,
    explainedFee: { fullFee: { nativeSum: 10_000_000n }, realFee: { nativeSum: 10_000_000n } },
  } as any);
  const submit = jest.mocked(chains.ton.submitGasfullTransfer).mockResolvedValue({
    txId: 'origin-transfer', mfaRequestHash: 'telegram-request',
  });
  const getConfig = jest.spyOn(backend, 'callBackendGet').mockResolvedValue(config);
  try {
    for (const changed of [{ chain: 'solana' as const }, { decimals: 6 }]) {
      await expect(perpsPrepareBalanceDeposit(account, '5', { ...asset, ...changed }, true))
        .rejects.toThrow('PerpsReviewChanged');
    }
    const unknownContract = 'EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c';
    jest.mocked(chains.ton.fetchTokenDecimals).mockResolvedValue(6);
    const unknown = { ...asset, tokenId: buildTokenId('ton', unknownContract), tokenAddress: unknownContract };
    await expect(perpsPrepareBalanceDeposit(account, '5', unknown, true)).rejects.toThrow('PerpsReviewChanged');
    expect(chains.ton.fetchTokenDecimals).toHaveBeenCalledWith('mainnet', unknownContract);
    expect(perpsQuoteBalanceDeposit).not.toHaveBeenCalled();
    jest.mocked(postHyperliquidInfo).mockResolvedValueOnce('default').mockResolvedValue('unifiedAccount');
    await expect(prepare(false)).rejects.toThrow('PerpsDepositRequiresUnified');
    expect(perpsQuoteBalanceDeposit).not.toHaveBeenCalled();
    const preview = await prepare(false);
    expect(preview.id).toBeUndefined();
    expect(preview.source.amount).toBe('2');
    jest.mocked(perpsQuoteBalanceDeposit).mockResolvedValueOnce({ error: 'PerpsRouteUnavailable' });
    await expect(prepare(false)).rejects.toMatchObject({
      message: 'PerpsRouteUnavailable', symbol: 'GRAM', network: 'TON',
    });
    expect(draft).not.toHaveBeenCalled();
    const firm = await perpsPrepareBalanceDeposit(account, '5', preview.source, true);
    expect(perpsQuoteBalanceDeposit).toHaveBeenLastCalledWith({
      amount: '5', address: WALLET, from, fromAddress, dry: false, buildState: { abstractionMode: 'unifiedAccount' },
    });
    expect(assertNearIntentsDepositIntegrity).toHaveBeenLastCalledWith(
      { depositAddress: 'funding-address', depositMemo: 'funding-memo' },
      {
        recipient: WALLET, minCredit: '5',
        origin: { chain: 'ton', contract: undefined, refundTo: fromAddress, amountIn: 2_100_000_000n },
      },
    );
    jest.mocked(assertNearIntentsDepositIntegrity).mockRejectedValueOnce(new Error('PerpsReviewChanged'));
    await expect(prepare(true)).rejects.toThrow('PerpsReviewChanged');
    expect(firm).toMatchObject({
      source: { ...asset, amount: '2.1' }, receiveAmount: '5',
      depositAddress: 'funding-address', depositMemo: 'funding-memo',
      networkFee: { amount: '0.01', symbol: getChainConfig('ton').nativeToken.symbol },
    });
    jest.mocked(postHyperliquidInfo).mockResolvedValueOnce('default').mockResolvedValue('unifiedAccount');
    await expect(perpsSubmitBalanceDeposit(account, 'token', firm.id!))
      .rejects.toThrow('PerpsDepositRequiresUnified');
    const disabled = await prepare(true);
    getConfig.mockResolvedValueOnce({ ...config, perpsRegionAccess: 'close_only' });
    await expect(perpsSubmitBalanceDeposit(account, 'token', disabled.id!)).rejects.toThrow('PerpsUnavailable');
    expect(submit).not.toHaveBeenCalled();
    // The address was paid or retired while the review stayed open
    const stale = await prepare(true);
    const { assertNearIntentsDepositIntegrity: realCheck } = jest.requireActual<
      typeof import('../common/nearIntentsDeposit')
    >('../common/nearIntentsDeposit');
    jest.mocked(assertNearIntentsDepositIntegrity).mockImplementationOnce(realCheck);
    const deadline = new Date(Date.now() + 60_000).toISOString();
    const paidStatus = {
      status: 'SUCCESS',
      quoteResponse: {
        quoteRequest: {
          dry: false, originAsset: 'nep141:ton.omft.near', depositType: 'ORIGIN_CHAIN', deadline,
          destinationAsset: '1cs_v1:hypercore:hip1:0x6d1e7cde53ba9467b783cb7c530ce054',
          recipient: WALLET, recipientType: 'DESTINATION_CHAIN', refundTo: fromAddress, refundType: 'ORIGIN_CHAIN',
        },
        quote: {
          depositAddress: 'funding-address', depositMemo: 'funding-memo', amountIn: '2100000000',
          minAmountOut: '500000000', deadline,
        },
      },
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn((url: Parameters<typeof fetch>[0]) => Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(new URL(url instanceof URL ? url.href : url as string).pathname === '/v0/status'
        ? paidStatus
        : [{ assetId: 'nep141:ton.omft.near', blockchain: 'ton' }]),
    } as Response));
    try {
      await expect(perpsSubmitBalanceDeposit(account, 'token', stale.id!)).rejects.toThrow('PerpsReviewChanged');
      // The same answer, still unpaid, is what lets a payment through
      paidStatus.status = 'PENDING_DEPOSIT';
      await expect(realCheck(
        { depositAddress: 'funding-address', depositMemo: 'funding-memo' },
        {
          recipient: WALLET, minCredit: '5',
          origin: { chain: 'ton', refundTo: fromAddress, amountIn: 2_100_000_000n },
        },
      )).resolves.toBe(Date.parse(deadline));
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(submit).not.toHaveBeenCalled();
    const ready = await prepare(true);
    const checksBeforeSubmit = jest.mocked(assertNearIntentsDepositIntegrity).mock.calls.length;
    await expect(perpsSubmitBalanceDeposit(account, 'token', ready.id!))
      .resolves.toEqual({ mfaRequestHash: 'telegram-request' });
    expect(assertNearIntentsDepositIntegrity).toHaveBeenCalledTimes(checksBeforeSubmit + 1);
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      accountId: account, enclaveToken: 'token', amount: 2_100_000_000n, isAmountExact: true, fee: 10_000_000n,
      providerPayment: expect.objectContaining({ address: WALLET, mfaRefill }),
      toAddress: 'funding-address', payload: { type: 'comment', text: 'funding-memo' }, activityType: 'perps_deposit',
      activityExtra: { perpsDeposit: {
        swapId: 'funding-id', depositAddress: 'funding-address', depositMemo: 'funding-memo', source: 'nearIntents',
        status: 'pending',
      } },
    }));
    await expect(perpsSubmitBalanceDeposit(account, 'token', ready.id!)).rejects.toThrow('PerpsQuoteExpired');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(executePerpsOpenFromSwap).not.toHaveBeenCalled();
  } finally {
    draft.mockReset();
    getConfig.mockRestore();
  }
});

test('a Relay quote of a balance deposit is reviewed only when it credits Relay\'s HyperCore USDC', async () => {
  const config = {
    country: 'DE' as const, isLimited: false, isUpdateRequired: false, now: 0, enabledFeatures: ['futures'],
    perpsRegionAccess: 'available' as const,
  };
  setBackendConfigCache(config);
  const asset = { tokenId: 'ton:native', chain: 'ton' as const, decimals: 9, symbol: 'GRAM' };
  jest.mocked(chains.ton.getWalletAssets).mockResolvedValue({ 'ton:native': 10_000_000_000n });
  jest.mocked(postHyperliquidInfo).mockResolvedValue('unifiedAccount');
  const quoteTo = (destinationAsset: string) => jest.mocked(perpsQuoteBalanceDeposit).mockResolvedValue({
    source: 'relay', amountIn: '2', amountOut: '5', correlationId: 'relay-request', destinationAsset,
  });
  const getConfig = jest.spyOn(backend, 'callBackendGet').mockResolvedValue(config);
  try {
    quoteTo('1337:0x00000000000000000000000000000000');
    await expect(perpsPrepareBalanceDeposit(account, '5', asset, false))
      .resolves.toMatchObject({ receiveAmount: '5', source: { ...asset, amount: '2' } });

    quoteTo('1cs_v1:hypercore:hip1:0x6d1e7cde53ba9467b783cb7c530ce054');
    await expect(perpsPrepareBalanceDeposit(account, '5', asset, false)).rejects.toThrow('PerpsReviewChanged');
  } finally {
    getConfig.mockRestore();
  }
});
