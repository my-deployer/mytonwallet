import type { ApiPerpsBuildPositionRequest, ApiPerpsExecutePositionResult, OnApiUpdate } from '../types';
import { ApiTransactionError, EvmSmartAccountError } from '../types';

import { MINUTE } from '../../util/dateFormat';
import executeRequestsFixture from '../../../tests/fixtures/perpsExecuteRequests.json';
import { perpsWithdrawalFixture } from '../../../tests/helpers/perpsWithdrawal';
import { mockWebLocks } from '../../../tests/helpers/webLocks';
import { chains } from '../chains';
import {
  buildPerpsCctpDepositTransfer,
  buildSignedPerpsCctpBatchCalls,
  estimatePerpsCctpDepositGasUsdc,
  signHyperliquidExchangeBuild,
  signHyperliquidExchangePayload,
  signHyperliquidWithdrawPermit,
  signPerpsDepositCancel,
  submitPerpsCctpDepositTransfer,
} from '../chains/evm/perps';
import {
  fetchMaybeStoredAccount, fetchStoredAccount, fetchStoredAddress, fetchStoredChainAccount,
} from '../common/accounts';
import { callBackendGet, callBackendPost } from '../common/backend';
import { fetchHyperliquidActivities } from '../common/hyperliquidActivities';
import { postHyperliquidInfo, readPerpsLiveMid } from '../common/hyperliquidInfo';
import {
  fetchHyperliquidPositions, fetchHyperliquidWithdrawalState, invalidateFirstTransferFee, loadHyperliquidDexBooks,
} from '../common/hyperliquidPositions';
import { assertNearIntentsDepositIntegrity } from '../common/nearIntentsDeposit';
import { HYPERLIQUID_BUILDER_ADDRESS, PERPS_ACTIVITY_STATUS_POLL_INTERVAL_MS } from '../common/perps';
import { swapGetHistoryItem } from '../common/swap';
import { ApiServerError } from '../errors';
import { setIsBackendTransportEnabled } from '../transport/config';
import { getBackendAuthToken } from './other';
import {
  estimatePerpsDepositFundingGasUsdc,
  executePerpsClosePosition,
  executePerpsIncreaseFromSwap,
  executePerpsMarginTopUp,
  executePerpsModifyPosition,
  executePerpsOpenFromBalance,
  executePerpsOpenFromSwap,
  executePerpsOpenPosition,
  executePerpsOpenPositionFromBalance,
  executePerpsWithdrawMargin,
  hasPerpsDepositMovedToRoute,
  initPerps,
  isPerpsRouteDeposit,
  perpsBuildWithdrawal,
  perpsEstimatePosition,
  perpsGetActivities,
  perpsGetAsset,
  perpsGetAssetChart,
  perpsGetDepositAssets,
  perpsGetOpenOrders,
  perpsGetPositions,
  perpsQuoteBalanceDeposit,
  perpsWithdrawReleasedMargin,
  resolvePerpsSwapSource,
  submitPerpsUnifiedBalanceDeposit,
} from './perps';
import { initTransfer } from './transfer';

// Past the ten minutes the SDK trusts a deposit asset list for
const DEPOSIT_ASSETS_AGED_MS = 11 * MINUTE;

jest.mock('../chains', () => {
  const arbitrum = {
    fetchPrivateKeyString: jest.fn(),
    normalizeAddress: (address: string) => address.toLowerCase(),
  };
  const ethereum = {
    checkTransactionDraft: jest.fn(),
    isProviderPaymentPending: jest.fn(),
    normalizeAddress: (address: string) => address.toLowerCase(),
    submitGasfullTransfer: jest.fn(),
  };
  const ton = {
    checkTransactionDraft: jest.fn(),
    normalizeAddress: (address: string) => address,
    submitGasfullTransfer: jest.fn(),
  };
  const chains = { arbitrum, ethereum, ton };
  return { __esModule: true, chains, default: chains };
});
jest.mock('../common/accounts', () => ({
  fetchMaybeStoredAccount: jest.fn(),
  fetchStoredAccount: jest.fn(),
  fetchStoredAddress: jest.fn(),
  fetchStoredChainAccount: jest.fn(),
}));
jest.mock('../common/nearIntentsDeposit', () => ({
  assertNearIntentsDepositIntegrity: jest.fn(() => Promise.resolve(Infinity)),
}));
const mockStored = new Map<string, unknown>();
let mockIsNearIntentsDepositSupported = true;
jest.mock('../../config', () => ({
  ...jest.requireActual('../../config'),
  get IS_NEAR_INTENTS_DEPOSIT_SUPPORTED() { return mockIsNearIntentsDepositSupported; },
}));
jest.mock('../storages', () => ({
  ...jest.requireActual('../storages'),
  storage: {
    getItem: (key: string) => Promise.resolve(mockStored.get(key)),
    setItem: (key: string, value: unknown) => {
      mockStored.set(key, value);
      return Promise.resolve();
    },
    removeItem: (key: string) => {
      mockStored.delete(key);
      return Promise.resolve();
    },
  },
}));
jest.mock('../common/swap', () => ({
  convertSwapItemToTrusted: (swap: { status: string }) => ({
    ...swap, status: swap.status === 'pending' ? 'pendingTrusted' : swap.status,
  }),
  swapGetHistoryItem: jest.fn(),
  swapItemToActivity: (swap: { id: string }) => ({ ...swap, id: `${swap.id}::backend-swap`, kind: 'swap' }),
}));
jest.mock('./other', () => ({ getBackendAuthToken: jest.fn() }));
jest.mock('../common/backend', () => ({ callBackendGet: jest.fn(), callBackendPost: jest.fn() }));
jest.mock('../common/perpsAssets', () => ({
  ...jest.requireActual('../common/perpsAssets'),
  getPerpsTradingAssets: jest.fn(() => Promise.resolve({
    assetsByChain: {
      hyperliquid: [{ id: 'hyperliquid:hl:BTC', name: 'BTC', szDecimals: 5, index: 0, wireAssetIndex: 0 }],
    },
  })),
}));
jest.mock('../common/hyperliquidActivities', () => ({ fetchHyperliquidActivities: jest.fn() }));
jest.mock('../common/hyperliquidInfo', () => ({
  ...jest.requireActual('../common/hyperliquidInfo'),
  postHyperliquidInfo: jest.fn(),
  readPerpsLiveMid: jest.fn(() => Promise.resolve('100000')),
}));
jest.mock('../common/hyperliquidPositions', () => ({
  invalidateFirstTransferFee: jest.fn(),
  fetchHyperliquidPositions: jest.fn(),
  fetchHyperliquidWithdrawalState: jest.fn(),
  loadHyperliquidDexBooks: jest.fn(),
}));
jest.mock('../chains/evm/perps', () => ({
  buildPerpsCctpDepositTransfer: jest.fn(),
  buildSignedPerpsCctpBatchCalls: jest.fn(),
  estimatePerpsCctpDepositGasUsdc: jest.fn(),
  signHyperliquidExchangeBuild: jest.fn().mockResolvedValue({ r: '0x1', s: '0x2', v: 27 }),
  signHyperliquidExchangePayload: jest.fn().mockResolvedValue({}),
  signHyperliquidWithdrawPermit: jest.fn().mockResolvedValue({ r: '0x1', s: '0x2', v: 27 }),
  signPerpsDepositCancel: jest.fn().mockResolvedValue('0xcancel'),
  submitPerpsCctpDepositTransfer: jest.fn(),
}));

const depositState = { abstractionMode: 'unifiedAccount' } as const;
const withdrawalState = { withdrawable: '15', spotUsdcAvailable: '0', firstTransferFeeUsdc: '0' };
const fetchPrivateKeyString = jest.mocked(chains.arbitrum.fetchPrivateKeyString);
const request: ApiPerpsBuildPositionRequest = {
  chain: 'hyperliquid', address: '0x123', asset: 'hyperliquid:hl:BTC',
  side: 'long', depositAmount: '50.2', leverage: 10, isCross: false,
};
const resize = { chain: request.chain, address: request.address, asset: request.asset, depositAmount: '50.2' };
const signer = { network: 'mainnet', address: request.address, privateKey: 'private-key' };

test.each([undefined, '', 'xyz'])('reads only perpetual orders with exact IDs for DEX %s', async (dex) => {
  const order = {
    oid: '9007199254740993', coin: dex ? 'xyz:GRAM' : 'BTC', side: 'A', limitPx: '5.10', sz: '4',
    orderType: 'Stop Market', isTrigger: true, triggerPx: '5.25', reduceOnly: true,
  };
  const row = { ...order, oid: BigInt(order.oid) };
  const spotOrders = dex ? [] : [{ ...row, coin: '@107' }, { ...row, coin: 'PURR/USDC' }];
  jest.mocked(postHyperliquidInfo).mockResolvedValueOnce([...spotOrders, row]);

  await expect(perpsGetOpenOrders('1-mainnet', dex)).resolves.toEqual([order]);
  expect(postHyperliquidInfo).toHaveBeenCalledWith(
    { type: 'frontendOpenOrders', user: request.address, dex }, { caller: 'perpsGetOpenOrders' },
  );
});

test('deposit gas is quoted without a backend build and falls back only on errors that allow signing', async () => {
  const estimateGas = () => estimatePerpsDepositFundingGasUsdc('1-mainnet', request.address, '50.2');

  for (const error of [EvmSmartAccountError.UserOperationMismatch, EvmSmartAccountError.GaslessFeeAboveLimit]) {
    jest.mocked(estimatePerpsCctpDepositGasUsdc).mockResolvedValueOnce({ error });
    await expect(estimateGas()).rejects.toThrow(error);
  }

  const otherError = EvmSmartAccountError.UserOperationFailed;
  jest.mocked(estimatePerpsCctpDepositGasUsdc).mockResolvedValueOnce({ error: otherError });
  await expect(estimateGas()).resolves.toBe('0.5');

  jest.mocked(estimatePerpsCctpDepositGasUsdc).mockResolvedValueOnce({ gasUsdc: '0.024' });
  await expect(estimateGas()).resolves.toBe('0.024');
  expect(callBackendPost).not.toHaveBeenCalled();
});

test('activity and position reads come from Hyperliquid and keep the request time bounds', async () => {
  const page = { startTime: 1000, endTime: 2000 };
  const request = { addressByChain: { hyperliquid: '0x123' }, ...page };
  const activities = { address: '0x123', activities: [] };
  const positions = { address: '0x123', withdrawable: '0', assetPositions: [] };
  const dexBooks = { dexes: [''], states: [], usdcBooks: new Set<string>() };
  jest.mocked(fetchHyperliquidActivities).mockResolvedValueOnce(activities);
  jest.mocked(loadHyperliquidDexBooks).mockResolvedValueOnce(dexBooks);
  jest.mocked(fetchHyperliquidPositions).mockResolvedValueOnce(positions as any);
  expect(await perpsGetActivities(request)).toEqual({ activitiesByChain: { hyperliquid: activities } });
  expect(fetchHyperliquidActivities).toHaveBeenCalledWith('0x123', page, undefined);
  expect(await perpsGetPositions({ addressByChain: { hyperliquid: '0x123' } })).toEqual({
    positionsByChain: { hyperliquid: positions },
  });
  expect(fetchHyperliquidPositions).toHaveBeenCalledWith('0x123', dexBooks, { caller: 'perpsGetPositions' });
  expect(callBackendPost).not.toHaveBeenCalled();
});

test('reads margin additions without orders and continues the journal without another exchange read', async () => {
  const request = { addressByChain: { hyperliquid: '0x123' }, marginTopUpLimit: 20 };
  const topUp = {
    kind: 'marginTopUp', activityId: 'a', positionId: 'p', assetId: 'hyperliquid:hl:BTC', side: 'short',
    marginAmount: '0.000001', leverage: 5, status: 'completed', timestamp: 8000,
  };
  jest.mocked(fetchHyperliquidActivities).mockResolvedValueOnce({ address: '0x123', activities: [] });
  jest.mocked(callBackendPost)
    .mockResolvedValueOnce({ contexts: [], marginTopUps: [topUp], nextMarginTopUpCursor: 'older' })
    .mockResolvedValueOnce({ contexts: [], marginTopUps: [] });

  const result = await perpsGetActivities(request);
  expect(result.activitiesByChain.hyperliquid).toMatchObject({
    activities: [], marginTopUps: [topUp], nextMarginTopUpCursor: 'older',
  });
  expect(callBackendPost).toHaveBeenCalledWith('/perps/enrichActivities', {
    chain: 'hyperliquid', address: '0x123', includeMarginRemovals: true, marginTopUpLimit: 20,
  });
  await perpsGetActivities({ ...request, marginTopUpCursor: 'older' });
  expect(callBackendPost).toHaveBeenLastCalledWith('/perps/enrichActivities', {
    chain: 'hyperliquid', address: '0x123', includeMarginRemovals: true,
    marginTopUpLimit: 20, marginTopUpCursor: 'older',
  });
  expect(fetchHyperliquidActivities).toHaveBeenCalledTimes(1);

  jest.mocked(fetchHyperliquidActivities).mockResolvedValueOnce({ address: '0x123', activities: [] });
  jest.mocked(callBackendPost).mockRejectedValueOnce(new Error('Journal unavailable'));
  await expect(perpsGetActivities(request)).rejects.toThrow('Journal unavailable');
});

test('activities are merged with the journal rows of their orders in the time window of the page', async () => {
  const open = {
    id: 'oid:42', orderId: 42, dex: '', kind: 'open' as const, side: 'long' as const, timestamp: 1_000_000_000,
  };
  const close = {
    id: 'oid:43', orderId: 43, dex: '', kind: 'close' as const, side: 'long' as const, timestamp: 1_000_500_000,
  };
  const twap = {
    id: 'tid:9', dex: '', kind: 'reduce' as const, side: 'long' as const, timestamp: 2_000_000_000,
  };
  jest.mocked(fetchHyperliquidActivities).mockResolvedValueOnce({
    address: '0x123', activities: [twap, close, open],
  });
  jest.mocked(callBackendPost).mockResolvedValueOnce({
    contexts: [{
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      journalActivityId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      orderId: 42,
      positionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      context: {
        leverage: 5,
        fundingSource: 'bridge',
        depositAmount: '10.2',
        creditedAmount: '10',
        depositTxHash: '0xabc',
      },
    }],
  });

  const result = await perpsGetActivities({ addressByChain: { hyperliquid: '0x123' } });

  expect(callBackendPost).toHaveBeenCalledWith('/perps/enrichActivities', {
    chain: 'hyperliquid',
    address: '0x123',
    startTime: 1_000_000_000 - 86_400_000,
    endTime: 1_000_500_000 + 600_000,
  });
  expect(result.activitiesByChain.hyperliquid?.activities[2]).toMatchObject({
    id: 'oid:42',
    leverage: 5,
    transferredAmount: '10',
    deposit: { grossAmount: '10.2', creditedAmount: '10', bridgeFee: '0.2', chain: 'arbitrum', txHash: '0xabc' },
  });
  expect(result.activitiesByChain.hyperliquid?.activities[2]?.context).toBeUndefined();
  expect(result.activitiesByChain.hyperliquid?.activities.slice(0, 2)).toEqual([twap, close]);
});

test('activities stay as Hyperliquid built them when the journal fails', async () => {
  const open = {
    id: 'oid:42', orderId: 42, dex: '', kind: 'open' as const, side: 'long' as const, timestamp: 1_000,
  };
  jest.mocked(fetchHyperliquidActivities).mockResolvedValueOnce({ address: '0x123', activities: [open] });
  jest.mocked(callBackendPost).mockRejectedValueOnce(new Error('A time window is required'));

  expect(await perpsGetActivities({ addressByChain: { hyperliquid: '0x123' } })).toEqual({
    activitiesByChain: { hyperliquid: { address: '0x123', activities: [open] } },
  });
});

const JOURNAL = {
  positionId: '11111111-1111-4111-8111-111111111111',
  activityId: '22222222-2222-4222-8222-222222222222',
};
const build = {
  address: request.address,
  ...JOURNAL,
  action: { type: 'order', orders: [], grouping: 'na' },
  hash: '0xbuild', nonce: 1, typedData: {},
  deposit: { amountUsdc: '50.2', creditedAmountUsdc: '50' },
  updateLeverage: { action: { type: 'updateLeverage' } },
};
const accepted = { address: request.address, activityId: JOURNAL.activityId, status: 'accepted', rawResponse: {} };
const trade: ApiPerpsExecutePositionResult = {
  address: request.address,
  activityId: JOURNAL.activityId,
  status: 'filled',
  oid: 7,
  filledSize: '0.005',
  avgPrice: '100000',
  rawResponse: {},
};
const completed = { ...trade, activityStatus: 'completed' };

let onUpdate: jest.MockedFunction<OnApiUpdate>;

function getDepositResponse(url: string) {
  if (url.endsWith('/execute')) return accepted;
  if (url.endsWith('/checkActivityStatus')) return completed;
  return {};
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let restoreLocks: NoneToVoidFunction;
beforeAll(() => {
  restoreLocks = mockWebLocks();
});

afterAll(() => {
  restoreLocks();
});

beforeEach(() => {
  jest.clearAllMocks();
  mockStored.clear();
  onUpdate = jest.fn();
  initPerps(onUpdate);
  jest.mocked(fetchStoredChainAccount).mockResolvedValue({
    type: 'mnemonic', byChain: { arbitrum: { address: request.address } },
  } as any);
  fetchPrivateKeyString.mockResolvedValue('private-key');
  jest.mocked(buildPerpsCctpDepositTransfer).mockResolvedValue({ calls: [] });
  jest.mocked(submitPerpsCctpDepositTransfer).mockResolvedValue({ txHash: '0xdeposit' });
});

test.each([
  ['open', () => executePerpsOpenPosition('1-mainnet', 'token', request, {})],
  ['modify', () => executePerpsModifyPosition('1-mainnet', 'token', resize, {})],
  ['close', () => executePerpsClosePosition('1-mainnet', 'token', request, {})],
] as const)('%s rejects a backend build for another wallet before signing or submitting', async (_, execute) => {
  jest.mocked(callBackendPost).mockResolvedValue({ ...build, address: '0x456' });
  await expect(execute()).rejects.toThrow('PerpsReviewChanged');
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
  expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
  expect(callBackendPost).toHaveBeenCalledTimes(1);
});

test('a reduce sends the size it sells with the reviewed position and withdraws what the order frees', async () => {
  const reduce = {
    chain: 'hyperliquid' as const, address: request.address, asset: request.asset,
    depositAmount: '5', size: '0.0005', reduceOnly: true,
    buildState: { abstractionMode: 'unifiedAccount', position: {
      coin: 'BTC', szi: '0.002', leverage: { type: 'isolated' as const, value: 10 }, marginUsed: '20',
      positionValue: '200', entryPx: '100000', unrealizedPnl: '0',
    } },
  };
  const reduceBuild = { ...build, deposit: undefined, updateLeverage: undefined };
  jest.mocked(callBackendPost).mockImplementation((url) => url.endsWith('/build')
    ? Promise.resolve(reduceBuild) : Promise.resolve({ phase: 'withdraw_unavailable', close: trade }));
  await executePerpsModifyPosition('1-mainnet', 'token', reduce, {});
  const { depositAmount, ...built } = reduce;
  expect(callBackendPost).toHaveBeenNthCalledWith(
    1, '/perps/position/modify/build', expect.objectContaining(built), expect.anything(),
  );
  const body = jest.mocked(callBackendPost).mock.calls[0][1];
  for (const field of ['leverage', 'depositAmount']) expect(body).not.toHaveProperty(field);
  expect(callBackendPost).toHaveBeenNthCalledWith(2, '/perps/position/close/execute', expect.objectContaining({
    ...JOURNAL, skipPositionFlatWait: true, destination: request.address,
  }), expect.anything());
  expect(jest.mocked(callBackendPost).mock.calls[1][1]).not.toHaveProperty('depositAmount');
});

test('a reduce that a backend without its size refuses signs and sends nothing', async () => {
  jest.mocked(callBackendPost).mockRejectedValue(new ApiServerError('depositAmount or leverage is required', 400));
  await expect(executePerpsModifyPosition('1-mainnet', 'token', {
    ...request, depositAmount: '5', size: '0.0005', reduceOnly: true,
  }, {})).rejects.toThrow('depositAmount or leverage is required');
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
  expect(callBackendPost).toHaveBeenCalledTimes(1);
});

test('a reduce whose build is refused signs and sends nothing', async () => {
  jest.mocked(callBackendPost).mockResolvedValue({ ...build, deposit: undefined, updateLeverage: undefined });
  await expect(executePerpsModifyPosition('1-mainnet', 'token', {
    ...request, depositAmount: '5', size: '0.0005', reduceOnly: true,
  }, { validateBuild: () => { throw new Error('PerpsReviewChanged'); } })).rejects.toThrow('PerpsReviewChanged');
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
  expect(callBackendPost).toHaveBeenCalledTimes(1);
});

test('reviewed full close uses close/build and still waits for a flat position', async () => {
  const closeBuild = { ...build, deposit: undefined, updateLeverage: undefined,
    action: { type: 'order', grouping: 'na',
      orders: [{ a: 0, b: false, p: '99500', s: '0.005', r: true, t: { limit: { tif: 'Ioc' } } }],
    } };
  jest.mocked(callBackendPost).mockImplementation((url) => url.endsWith('/build')
    ? Promise.resolve(closeBuild) : Promise.resolve({ phase: 'withdraw_unavailable', close: trade }));
  const validateBuild = jest.fn();
  const result = await executePerpsClosePosition('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, asset: request.asset, slippage: 0.002,
  }, { validateBuild });
  expect(result).toBeUndefined();
  expect(validateBuild).toHaveBeenCalledWith(closeBuild);
  expect(callBackendPost).toHaveBeenNthCalledWith(1, '/perps/position/close/build', {
    chain: 'hyperliquid', address: request.address, asset: request.asset,
    slippage: 0.002,
  }, expect.anything());
  const execution = jest.mocked(callBackendPost).mock.calls[1];
  expect(execution[0]).toBe('/perps/position/close/execute');
  expect(execution[1]).not.toHaveProperty('skipPositionFlatWait');
  expect(execution[1]).toMatchObject({ action: closeBuild.action, ...JOURNAL });
});

describe('an order build under an account with a TON wallet', () => {
  const TON_ADDRESS = 'UQBfeeDiscountOwner';
  const builds = [
    ['/perps/position/build', () => executePerpsOpenPosition('1-mainnet', 'token', request, {})],
    ['/perps/position/modify/build', () => executePerpsModifyPosition('1-mainnet', 'token', resize, {})],
    ['/perps/position/close/build', () => executePerpsClosePosition('1-mainnet', 'token', request, {})],
    ['/perps/position/open', () => executePerpsOpenFromBalance('1-mainnet', 'token', {
      chain: 'hyperliquid', address: request.address, asset: request.asset,
      side: 'long', amount: '50', leverage: 10, isCross: false,
    })],
  ] as const;

  async function buildRequestOf(url: string, execute: () => Promise<unknown>) {
    jest.mocked(callBackendPost).mockResolvedValue({ ...build, address: '0x456' });
    await expect(execute()).rejects.toThrow('PerpsReviewChanged');
    const [, body, options] = jest.mocked(callBackendPost).mock.calls.find(([called]) => called === url)!;
    return { body, options };
  }

  function storeTonWallet(tonWallet: { address: string; authToken?: string; publicKey?: string }) {
    const account = { byChain: { ton: tonWallet } } as any;
    jest.mocked(fetchMaybeStoredAccount).mockResolvedValue(account);
    jest.mocked(fetchStoredAccount).mockResolvedValue(account);
  }

  afterEach(() => {
    jest.mocked(fetchMaybeStoredAccount).mockReset();
    jest.mocked(fetchStoredAccount).mockReset();
  });

  test.each(builds)('%s names the wallet for its fee discount with its stored proof', async (url, execute) => {
    storeTonWallet({ address: TON_ADDRESS, authToken: 'stored-token', publicKey: 'ab12' });

    const { body, options } = await buildRequestOf(url, execute);

    expect(fetchMaybeStoredAccount).toHaveBeenCalledWith('1-mainnet');
    expect(body).toMatchObject({ feeDiscountAddress: TON_ADDRESS });
    expect(body).not.toHaveProperty('historyAddress');
    expect(options).toMatchObject({ authToken: 'stored-token:ab12' });
  });

  // The password of an order grants the one secret read its signer takes, so a token signed here would spend it
  test.each(builds)('%s without a stored proof builds at the full fee and signs none', async (url, execute) => {
    storeTonWallet({ address: TON_ADDRESS });

    const { body, options } = await buildRequestOf(url, execute);

    expect(getBackendAuthToken).not.toHaveBeenCalled();
    expect(body).not.toHaveProperty('feeDiscountAddress');
    expect(options).not.toHaveProperty('authToken');
  });
});

test('a leverage decrease waits for acceptance before sending its deposit', async () => {
  const execution = deferred<ApiPerpsExecutePositionResult>();
  const requested = deferred<void>();
  const order: string[] = [];
  const leverageBuild = {
    address: request.address,
    ...JOURNAL,
    deposit: { amountUsdc: '20.2', creditedAmountUsdc: '20' },
    updateLeverage: { action: { type: 'updateLeverage' }, nonce: 2, hash: '0xlev', typedData: {} },
    updateIsolatedMargin: { action: { type: 'updateIsolatedMargin' }, nonce: 3, hash: '0xmargin', typedData: {} },
  };
  jest.mocked(callBackendPost).mockImplementation((url) => {
    order.push(url);
    if (url.endsWith('/modify/estimate')) return Promise.resolve({ depositAmount: '20.2' });
    if (url.endsWith('/build')) return Promise.resolve(leverageBuild);
    if (url.endsWith('/execute')) {
      requested.resolve();
      return execution.promise;
    }
    return Promise.resolve(url.endsWith('/checkActivityStatus') ? { activityStatus: 'completed', status: 'ok' } : {});
  });
  jest.mocked(submitPerpsCctpDepositTransfer).mockImplementation(() => {
    order.push('deposit');
    return Promise.resolve({ txHash: '0xdeposit' });
  });

  const deposited = deferred<string>();
  const pending = executePerpsModifyPosition('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, asset: request.asset, leverage: 5, depositAmount: '20.2',
  }, { onDeposit: deposited.resolve });

  await requested.promise;
  expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
  execution.resolve(accepted);
  expect(await deposited.promise).toBe('0xdeposit');
  expect(order).toEqual([
    '/perps/position/modify/estimate',
    '/perps/position/modify/build',
    '/perps/position/execute',
    'deposit',
    '/perps/position/attachTx',
    '/perps/checkActivityStatus',
  ]);
  expect(callBackendPost).toHaveBeenCalledWith(
    '/perps/position/modify/build',
    expect.objectContaining({ leverage: 5, depositAmount: '20.2' }),
    expect.anything(),
  );
  expect(callBackendPost).toHaveBeenCalledWith(
    '/perps/position/execute',
    expect.objectContaining({
      ...JOURNAL, depositAmount: '20.2', updateLeverage: {}, updateIsolatedMargin: {},
    }),
    expect.anything(),
  );
  expect(callBackendPost).toHaveBeenCalledWith('/perps/position/attachTx', {
    chain: 'hyperliquid', address: request.address, ...JOURNAL, depositTxHash: '0xdeposit',
  });
  expect(await pending).toEqual({ ...accepted, status: 'ok', depositTxHash: '0xdeposit' });
});

test.each(['view', 'ledger'])('a %s account is refused before any build request or key read', async (type) => {
  jest.mocked(fetchStoredChainAccount).mockResolvedValue({
    type, byChain: { arbitrum: { address: request.address } },
  } as any);
  const balanceRequest = { chain: request.chain, address: request.address, amount: '10.2' };
  const review = { networkFee: { amount: '0.1', symbol: 'USDC' }, expiresAt: Date.now() + 60_000 };
  for (const execute of [
    () => executePerpsOpenPosition('1-mainnet', 'token', request, {}),
    () => executePerpsModifyPosition('1-mainnet', 'token', resize, {}),
    () => executePerpsClosePosition('1-mainnet', 'token', request, {}),
    () => submitPerpsUnifiedBalanceDeposit('1-mainnet', 'token', {
      ...balanceRequest, buildState: depositState,
    }, review),
    () => executePerpsWithdrawMargin('1-mainnet', 'token', { ...balanceRequest, buildState: withdrawalState }),
    () => executePerpsOpenFromBalance('1-mainnet', 'token', { ...balanceRequest, asset: request.asset,
      side: 'long', amount: '50', leverage: 10, isCross: false }),
  ]) {
    expect(await execute()).toEqual({ error: 'UnsuccesfulTransfer' });
  }
  await expect(perpsWithdrawReleasedMargin('1-mainnet', 'token', perpsWithdrawalFixture(request.address)))
    .rejects.toThrow('PerpsUnsupportedAccount');
  expect(callBackendPost).not.toHaveBeenCalled();
  expect(fetchPrivateKeyString).not.toHaveBeenCalled();
});

test('open validates and signs the build before starting execution, then deposits and reports the trade', async () => {
  const events: string[] = [];
  jest.mocked(callBackendPost).mockImplementation((url) => {
    events.push(url);
    return Promise.resolve(url.endsWith('/build') ? build : getDepositResponse(url));
  });
  jest.mocked(signHyperliquidExchangeBuild).mockImplementationOnce(() => {
    events.push('sign');
    return Promise.resolve({ r: '0x1', s: '0x2', v: 27 });
  });
  jest.mocked(submitPerpsCctpDepositTransfer).mockImplementationOnce(() => {
    events.push('deposit');
    return Promise.resolve({ txHash: '0xdeposit' });
  });
  expect(await executePerpsOpenPosition('1-mainnet', 'token', request, {
    validateBuild: () => events.push('validateBuild'),
    onSubmitting: () => events.push('onSubmitting'),
    onDeposit: () => events.push('onDeposit'),
    onTrade: () => events.push('onTrade'),
  })).toEqual({ ...trade, depositTxHash: '0xdeposit' });
  expect(events).toEqual([
    '/perps/position/build', 'validateBuild', 'sign', '/perps/position/execute', 'onSubmitting', 'deposit',
    'onDeposit', '/perps/position/attachTx', '/perps/checkActivityStatus', 'onTrade',
  ]);
  expect(callBackendPost).toHaveBeenCalledWith('/perps/position/attachTx', {
    chain: 'hyperliquid', address: request.address, ...JOURNAL, depositTxHash: '0xdeposit',
  });
  expect(callBackendPost).toHaveBeenCalledWith(
    '/perps/position/execute',
    expect.objectContaining(JOURNAL),
    expect.anything(),
  );
});

describe('the report of a deposit transfer', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function mockAttachTxAnswers(...answers: (Error | undefined)[]) {
    let attempts = 0;
    jest.mocked(callBackendPost).mockImplementation((url) => {
      if (url !== '/perps/position/attachTx') {
        return Promise.resolve(url.endsWith('/build') ? build : getDepositResponse(url));
      }

      const error = answers[attempts++];
      return error ? Promise.reject(error) : Promise.resolve({ ...JOURNAL, address: request.address, context: {} });
    });

    return () => attempts;
  }

  test('is sent again until the backend records it', async () => {
    const getAttempts = mockAttachTxAnswers(new Error('Failed to fetch'), new ApiServerError('HTTP Error 502', 502));

    await executePerpsOpenPosition('1-mainnet', 'token', request, {});
    await jest.advanceTimersByTimeAsync(60_000);

    expect(getAttempts()).toBe(3);
    expect(callBackendPost).toHaveBeenLastCalledWith('/perps/position/attachTx', {
      chain: 'hyperliquid', address: request.address, ...JOURNAL, depositTxHash: '0xdeposit',
    });
  });

  test('is not sent again once the backend refuses the request', async () => {
    const getAttempts = mockAttachTxAnswers(new ApiServerError('Unknown perps positionId for address', 400));

    await executePerpsOpenPosition('1-mainnet', 'token', request, {});
    await jest.advanceTimersByTimeAsync(60_000);

    expect(getAttempts()).toBe(1);
  });
});

describe('a deposit the wallet could not send', () => {
  const CANCEL = { chain: 'hyperliquid', address: request.address, ...JOURNAL };

  function mockCancelAnswer(answer: Promise<unknown>) {
    jest.mocked(callBackendPost).mockImplementation((url) => (url === '/perps/position/cancel'
      ? answer
      : Promise.resolve(url.endsWith('/build') ? build : getDepositResponse(url))));
  }

  async function isSettled(promise: Promise<unknown>) {
    let settled = false;
    void promise.then(() => {
      settled = true;
    });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    return settled;
  }

  afterEach(() => {
    jest.useRealTimers();
  });

  test('a fee refused before broadcast leaves no execution waiting on the backend', async () => {
    mockCancelAnswer(Promise.resolve({}));
    jest.mocked(submitPerpsCctpDepositTransfer).mockResolvedValueOnce({ error: 'PerpsNetworkFeeChanged' });
    const onSubmitting = jest.fn();

    await expect(executePerpsOpenPosition('1-mainnet', 'token', request, {
      networkFeeLimit: { isUsdc: true, amount: '101' }, onSubmitting,
    })).resolves.toEqual({ error: 'PerpsNetworkFeeChanged' });

    expect(onSubmitting).not.toHaveBeenCalled();
    expect(callBackendPost).not.toHaveBeenCalledWith('/perps/position/execute', expect.anything(), expect.anything());
    expect(signPerpsDepositCancel).not.toHaveBeenCalled();
  });

  test('stops the attempt that execute queued before the error reaches the user', async () => {
    const error = EvmSmartAccountError.UserOperationMismatch;
    const cancel = deferred<unknown>();
    const sent = deferred<void>();
    jest.mocked(callBackendPost).mockImplementation((url) => {
      if (url.endsWith('/cancel')) {
        sent.resolve();
        return cancel.promise;
      }
      return Promise.resolve(url.endsWith('/build') ? build : getDepositResponse(url));
    });
    jest.mocked(submitPerpsCctpDepositTransfer).mockResolvedValueOnce({ error });

    const result = executePerpsOpenPosition('1-mainnet', 'token', request, {});

    await sent.promise;
    expect(await isSettled(result)).toBe(false);
    expect(signPerpsDepositCancel).toHaveBeenCalledWith(signer, JOURNAL.activityId);
    expect(callBackendPost).toHaveBeenCalledWith('/perps/position/cancel', { ...CANCEL, error, signature: '0xcancel' });
    expect(callBackendPost).not.toHaveBeenCalledWith('/perps/position/attachTx', expect.anything());

    cancel.resolve({ activityStatus: 'failed' });
    expect(await result).toEqual({ error });
  });

  test('returns the error after 10 seconds when the backend does not take the report', async () => {
    jest.useFakeTimers();
    const error = EvmSmartAccountError.UserOperationMismatch;
    mockCancelAnswer(new Promise(() => undefined));
    jest.mocked(submitPerpsCctpDepositTransfer).mockResolvedValueOnce({ error });

    const result = executePerpsOpenPosition('1-mainnet', 'token', request, {});
    await jest.advanceTimersByTimeAsync(9_999);
    expect(await isSettled(result)).toBe(false);

    await jest.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ error });
  });

  test('a lost confirmation follows the accepted order and retains the CCTP permit', async () => {
    const deposit = { ...build.deposit, permitData: { values: { nonce: '0xpermit', validBefore: '12345' } } };
    jest.mocked(callBackendPost).mockImplementation((url) => {
      if (url.endsWith('/checkActivityStatus')) return Promise.resolve({ ...completed, depositStatus: 'credited' });
      return Promise.resolve(url.endsWith('/build') ? { ...build, deposit } : getDepositResponse(url));
    });
    jest.mocked(submitPerpsCctpDepositTransfer).mockImplementationOnce(async (_, __, ___, onSigned) => {
      await onSigned!();
      return { error: ApiTransactionError.UnsuccesfulTransfer };
    });

    const onDepositPending = jest.fn();
    const result = await executePerpsOpenPosition('1-mainnet', 'token', request, {
      networkFeeLimit: { amount: '101', isUsdc: true }, onDepositPending,
    });

    expect(onDepositPending).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ...trade, depositStatus: 'credited' });
    expect(signPerpsDepositCancel).not.toHaveBeenCalled();
    expect(callBackendPost).not.toHaveBeenCalledWith('/perps/position/attachTx', expect.anything());
    expect(mockStored.get('providerPayment:mainnet:' + request.address.toLowerCase())).toMatchObject({
      origin: 'arbitrum', proof: { txId: '0xpermit', validBefore: '12345' },
    });
  });

  test('leaves an operation the bundler still holds to wait for its credit', async () => {
    mockCancelAnswer(Promise.resolve({ activityStatus: 'failed' }));
    const error = EvmSmartAccountError.UserOperationPending;
    jest.mocked(submitPerpsCctpDepositTransfer).mockResolvedValueOnce({ error });

    await executePerpsOpenPosition('1-mainnet', 'token', request, {});

    expect(callBackendPost).not.toHaveBeenCalledWith('/perps/position/cancel', expect.anything());
  });
});

test.each([
  ['a higher estimate', '30'],
  ['an estimate that no longer needs a deposit', '0'],
])('a reviewed leverage deposit is not built on %s', async (_, depositAmount) => {
  jest.mocked(callBackendPost).mockResolvedValue({ depositAmount });
  const result = await executePerpsModifyPosition('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, asset: request.asset, leverage: 5, depositAmount: '20.2',
  }, {});
  expect(result).toEqual({ error: 'PerpsQuoteExpired' });
  expect(callBackendPost).toHaveBeenCalledTimes(1);
  expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
});

test('a reviewed leverage deposit above a lower estimate builds with the reviewed amount', async () => {
  jest.mocked(callBackendPost).mockImplementation((url) => (url === '/perps/position/modify/estimate'
    ? Promise.resolve({ depositAmount: '19.837411' })
    : Promise.reject(new Error('stop after the build'))));
  await expect(executePerpsModifyPosition('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, asset: request.asset, leverage: 5, depositAmount: '20.2',
  }, {})).rejects.toThrow('stop after the build');
  expect(callBackendPost).toHaveBeenLastCalledWith('/perps/position/modify/build',
    expect.objectContaining({ leverage: 5, depositAmount: '20.2' }), expect.anything());
});

test('a fee-capped deposit requires acceptance of the same activity before broadcast', async () => {
  jest.mocked(callBackendPost).mockImplementation((url) => {
    if (url.endsWith('/execute')) return Promise.resolve({ ...accepted, activityId: 'other' });
    return Promise.resolve(url.endsWith('/build') ? build : {});
  });
  const broadcast = jest.fn();
  jest.mocked(submitPerpsCctpDepositTransfer).mockImplementationOnce(async (_, __, ___, onSigned) => {
    try {
      await onSigned!();
    } catch {
      return { error: EvmSmartAccountError.UserOperationFailed };
    }
    broadcast();
    return { txHash: '0xdeposit' };
  });
  await expect(executePerpsOpenPosition('1-mainnet', 'token', request, {
    networkFeeLimit: { isUsdc: true, amount: '101' },
  })).rejects.toThrow('PerpsReviewChanged');
  expect(broadcast).not.toHaveBeenCalled();
});

test.each(['open', 'modify'] as const)('reviewed %s waits for execution', async (flow) => {
  const execution = deferred<ApiPerpsExecutePositionResult>();
  const deposited = deferred<string>();
  const onTrade = jest.fn();
  jest.mocked(callBackendPost).mockImplementation((url) =>
    url.endsWith('/checkActivityStatus') ? execution.promise
      : Promise.resolve(url.endsWith('/build') ? build : getDepositResponse(url)));
  const onDeposit = jest.fn(deposited.resolve);
  const hooks = { onDeposit, onTrade };
  let finished = false;
  const pending = (flow === 'open'
    ? executePerpsOpenPosition('1-mainnet', 'token', request, hooks)
    : executePerpsModifyPosition('1-mainnet', 'token', resize, hooks))
    .then((result) => {
      finished = true;
      return result;
    });
  await deposited.promise;
  expect(finished).toBe(false);
  execution.resolve(completed);
  expect(await pending).toEqual({ ...trade, depositTxHash: '0xdeposit' });
  expect(onDeposit).toHaveBeenCalledWith('0xdeposit');
  expect(onTrade).toHaveBeenCalledWith(trade);
  expect(onUpdate).not.toHaveBeenCalled();
});

test.each(['open', 'increase'] as const)(
  'an accepted %s deposit polls until the activity completes, then reports that fill',
  async (flow) => {
    const checks: number[] = [];
    jest.mocked(callBackendPost).mockImplementation((url) => {
      if (url.endsWith('/build')) return Promise.resolve(build);
      if (url === '/perps/position/execute') return Promise.resolve(accepted);
      if (url === '/perps/checkActivityStatus') {
        checks.push(Date.now());
        return Promise.resolve(checks.length === 1
          ? { activityStatus: 'pending' }
          : { activityStatus: 'completed', oid: 7, status: 'filled', filledSize: '0.005', avgPrice: '100000' });
      }
      return Promise.resolve({});
    });
    const onTrade = jest.fn();
    const result = flow === 'open'
      ? await executePerpsOpenPosition('1-mainnet', 'token', request, { onTrade })
      : await executePerpsModifyPosition('1-mainnet', 'token', resize, { onTrade });
    expect(result).toEqual({ ...trade, activityId: JOURNAL.activityId, depositTxHash: '0xdeposit' });
    expect(checks[1] - checks[0]).toBeGreaterThanOrEqual(PERPS_ACTIVITY_STATUS_POLL_INTERVAL_MS - 50);
    expect(callBackendPost).toHaveBeenCalledWith('/perps/checkActivityStatus', {
      address: request.address, activityId: JOURNAL.activityId,
    });
    expect(onTrade).toHaveBeenCalledWith({ ...trade, activityId: JOURNAL.activityId });
  },
  10_000,
);

test('an accepted deposit execute reports a failed activity as the trade result', async () => {
  const failed = { ...trade, activityId: JOURNAL.activityId, oid: undefined, filledSize: undefined, avgPrice: undefined,
    status: 'error: Order must have minimum value of $10. asset=0' };
  jest.mocked(callBackendPost).mockImplementation((url) => {
    if (url.endsWith('/build')) return Promise.resolve(build);
    if (url === '/perps/position/execute') return Promise.resolve(accepted);
    if (url === '/perps/checkActivityStatus') {
      return Promise.resolve({ activityStatus: 'failed', status: failed.status });
    }
    return Promise.resolve({});
  });
  const onTrade = jest.fn();
  expect(await executePerpsOpenPosition('1-mainnet', 'token', request, { onTrade })).toEqual({
    address: request.address,
    activityId: JOURNAL.activityId,
    status: failed.status,
    rawResponse: {},
    depositTxHash: '0xdeposit',
  });
  expect(onTrade).toHaveBeenCalledWith({
    address: request.address, activityId: JOURNAL.activityId, status: failed.status, rawResponse: {},
  });
});

test('a refused execute never broadcasts the CCTP deposit', async () => {
  jest.mocked(callBackendPost).mockImplementation((url) => {
    if (url.endsWith('/build')) return Promise.resolve(build);
    if (url.endsWith('/execute')) return Promise.reject(new ApiServerError('PerpsReviewChanged', 400));
    return Promise.resolve({});
  });
  await expect(executePerpsOpenPosition('1-mainnet', 'token', request, {})).rejects.toThrow('PerpsReviewChanged');
  expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
});

test('execution failure after a deposit reaches the reviewed caller', async () => {
  const execution = deferred<ApiPerpsExecutePositionResult>();
  const deposited = deferred<string>();
  jest.mocked(callBackendPost).mockImplementation((url) =>
    url.endsWith('/checkActivityStatus') ? execution.promise
      : Promise.resolve(url.endsWith('/build') ? build : getDepositResponse(url)));
  const pending = executePerpsOpenPosition('1-mainnet', 'token', request, { onDeposit: deposited.resolve });
  await deposited.promise;
  execution.reject(new Error('timeout'));
  await expect(pending).rejects.toThrow('timeout');
  expect(onUpdate).not.toHaveBeenCalled();
});

test('a changed backend build is rejected before signing or submitting funds', async () => {
  jest.mocked(callBackendPost).mockResolvedValue(build);
  await expect(executePerpsOpenPosition('1-mainnet', 'token', request, {
    validateBuild: () => { throw new Error('PerpsReviewChanged'); },
  })).rejects.toThrow('PerpsReviewChanged');
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
  expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
});

test('a reduce the backend prepares no withdrawal for reports its fill', async () => {
  jest.mocked(callBackendPost).mockImplementation((url) => url.endsWith('/build')
    ? Promise.resolve(build) : Promise.resolve({ phase: 'withdraw_unavailable', close: trade }));
  const result = await executePerpsModifyPosition('1-mainnet', 'token', { ...request, reduceOnly: true }, {});
  expect(result).toEqual(trade);
  expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
  expect(signHyperliquidWithdrawPermit).not.toHaveBeenCalled();
});

test.each(['reduce', 'close'] as const)('%s preserves the rejection without starting withdrawal', async (kind) => {
  const rejected = { ...trade, oid: undefined, filledSize: undefined, avgPrice: undefined,
    status: 'error: Order must have minimum value of $10. asset=0' };
  jest.mocked(callBackendPost).mockImplementation((url) => url.endsWith('/build')
    ? Promise.resolve(build) : Promise.resolve({ phase: 'withdraw_unavailable', close: rejected }));
  const onTrade = jest.fn();
  const result = kind === 'reduce'
    ? await executePerpsModifyPosition('1-mainnet', 'token', { ...request, reduceOnly: true }, { onTrade })
    : await executePerpsClosePosition('1-mainnet', 'token', {
      chain: request.chain, address: request.address, asset: request.asset,
    }, { onTrade });
  expect(result).toEqual({ error: rejected.status });
  expect(onTrade).toHaveBeenCalledWith(rejected);
  expect(signHyperliquidWithdrawPermit).not.toHaveBeenCalled();
  expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
});

test('a first order signs the switch to Unified for its own account and sends it to execute', async () => {
  const setAbstraction = { action: { type: 'userSetAbstraction' }, nonce: 5, hash: '0x5', typedData: {} };
  const signedSwitch = { action: setAbstraction.action, nonce: 5, signature: { r: '0x1', s: '0x2', v: 27 } };
  jest.mocked(signHyperliquidExchangePayload).mockImplementation((_, payload) => Promise.resolve(
    ((payload as unknown) === setAbstraction ? signedSwitch : {}) as any,
  ));
  jest.mocked(callBackendPost).mockImplementation((url) => url.endsWith('/build')
    ? Promise.resolve({ ...build, setAbstraction }) : Promise.resolve(getDepositResponse(url)));

  await executePerpsOpenPosition('1-mainnet', 'token', request, {});

  expect(signHyperliquidExchangePayload).toHaveBeenCalledWith(signer, setAbstraction, {
    expectedSpotToPerpAmountUsdc: '50', expectedAccount: signer.address,
  });
  const executeCall = jest.mocked(callBackendPost).mock.calls.find((call) => call[0] === '/perps/position/execute');
  expect(executeCall?.[1]).toMatchObject({ setAbstraction: signedSwitch });
});

test.each([
  'approveBuilderFee', 'spotToPerp', 'updateLeverage',
])('a switch carried as %s is not signed', async (slot) => {
  const setAbstraction = { action: { type: 'userSetAbstraction' }, nonce: 5, hash: '0x5', typedData: {} };
  jest.mocked(callBackendPost).mockImplementation((url) => url.endsWith('/build')
    ? Promise.resolve({ ...build, [slot]: setAbstraction }) : Promise.resolve(trade));

  await expect(executePerpsOpenPosition('1-mainnet', 'token', request, {})).rejects.toThrow('Invalid build');

  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
  expect(signHyperliquidExchangePayload).not.toHaveBeenCalled();
  expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
});

test('a build whose own action is the switch is not signed', async () => {
  jest.mocked(callBackendPost).mockImplementation((url) => url.endsWith('/build')
    ? Promise.resolve({ ...build, action: { type: 'userSetAbstraction' } }) : Promise.resolve(trade));

  await expect(executePerpsOpenPosition('1-mainnet', 'token', request, {})).rejects.toThrow('Invalid build');

  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
  expect(signHyperliquidExchangePayload).not.toHaveBeenCalled();
});

describe('a build whose data does not match its hash', () => {
  const typedData = {
    primaryType: 'Agent',
    domain: { chainId: 1337, name: 'Exchange', version: '1', verifyingContract: `0x${'0'.repeat(40)}` },
    types: { Agent: [{ name: 'source', type: 'string' }, { name: 'connectionId', type: 'bytes32' }] },
    message: { source: 'a', connectionId: `0x${'1'.repeat(64)}` },
  };
  const orderBuild = {
    ...build,
    action: {
      type: 'order',
      orders: [{ a: 0, b: true, p: '95000', s: '0.1', r: false, t: { limit: { tif: 'Ioc' } } }],
      grouping: 'na',
      builder: { b: HYPERLIQUID_BUILDER_ADDRESS, f: 0 },
    },
    typedData,
  };
  const marginBuild = {
    address: request.address,
    ...JOURNAL,
    updateIsolatedMargin: {
      action: { type: 'updateIsolatedMargin', asset: 0, isBuy: true, ntli: 20_000_000 }, nonce: 3, typedData,
    },
  };
  const onSubmitting = jest.fn();
  const hooks = { onSubmitting };
  const orders = [
    ['open', orderBuild, () => executePerpsOpenPosition('1-mainnet', 'token', request, hooks)],
    ['increase', orderBuild, () => executePerpsModifyPosition('1-mainnet', 'token', resize, hooks)],
    ['reduce', orderBuild, () => executePerpsModifyPosition(
      '1-mainnet', 'token', { ...resize, reduceOnly: true }, hooks,
    )],
    ['close', orderBuild, () => executePerpsClosePosition('1-mainnet', 'token', request, hooks)],
    ['margin change', marginBuild, () => executePerpsMarginTopUp('1-mainnet', 'token', {
      chain: request.chain, address: request.address, asset: request.asset, marginAmount: '20',
      buildState: { abstractionMode: 'unifiedAccount' },
    } as any, undefined, { ...hooks, validateBuild: () => Promise.resolve() })],
  ] as const;

  beforeEach(() => {
    const actual = jest.requireActual('../chains/evm/perps');
    jest.mocked(signHyperliquidExchangeBuild).mockImplementationOnce(actual.signHyperliquidExchangeBuild);
    jest.mocked(signHyperliquidExchangePayload).mockImplementation(actual.signHyperliquidExchangePayload);
  });

  afterEach(() => {
    jest.mocked(signHyperliquidExchangeBuild).mockReset().mockResolvedValue({ r: '0x1', s: '0x2', v: 27 });
    jest.mocked(signHyperliquidExchangePayload).mockReset().mockResolvedValue({} as any);
  });

  test.each(orders)('leaves the %s unsigned and unsent, and says so', async (_, refusedBuild, execute) => {
    jest.mocked(callBackendPost).mockResolvedValue(refusedBuild);

    await expect(execute()).rejects.toThrow(/^PerpsOrderNotSigned: .*does not match/);

    expect(onSubmitting).not.toHaveBeenCalled();
    expect(callBackendPost).toHaveBeenCalledTimes(1);
    expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
  });

  test.each(orders)('is told apart from a server that did not build the %s', async (_, __, execute) => {
    jest.mocked(callBackendPost).mockRejectedValue(new ApiServerError('HTTP Error 503', 503));

    await expect(execute()).rejects.toThrow(/^HTTP Error 503$/);
  });
});

test.each(['reduce', 'close'] as const)('a %s keeps its filled order when the venue rejects its withdrawal', async (
  kind,
) => {
  const reason = '[HL_EXCHANGE_ERROR] Insufficient USDC or HYPE balance for token transfer gas.';
  const withdraw = perpsWithdrawalFixture(request.address, '50');
  jest.mocked(callBackendPost).mockImplementation((url, body) => {
    if (url.endsWith('/build')) return Promise.resolve(build);
    return (body as { action?: { type?: string } }).action?.type === 'sendToEvmWithData'
      ? Promise.reject(new ApiServerError(reason, 500))
      : Promise.resolve({ phase: 'awaiting_withdraw_signature', close: trade, withdraw });
  });
  const result = kind === 'reduce'
    ? await executePerpsModifyPosition('1-mainnet', 'token', { ...request, reduceOnly: true }, {})
    : await executePerpsClosePosition('1-mainnet', 'token', {
      chain: request.chain, address: request.address, asset: request.asset,
    }, {});
  expect(result).toEqual(kind === 'reduce' ? trade : undefined);
  expect(onUpdate).toHaveBeenCalledWith({
    type: 'walletWithdraw', accountId: '1-mainnet', error: reason,
  });
  if (kind === 'close') {
    expect(onUpdate).toHaveBeenCalledWith({
      type: 'positionClosed', accountId: '1-mainnet', assetId: request.asset,
    });
  } else {
    expect(onUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'positionClosed' }));
  }
});

test.each([undefined, false])('a filled close honors withdrawToWallet=%s', async (withdrawToWallet) => {
  const withdraw = perpsWithdrawalFixture(request.address, '50');
  const completed = { address: request.address, phase: 'completed', withdrawResult: { ...trade, status: 'ok' } };
  jest.mocked(callBackendPost).mockImplementation((url, body) => {
    if (url.endsWith('/build')) return Promise.resolve(build);
    return (body as { action?: { type?: string } }).action?.type === 'sendToEvmWithData'
      ? Promise.resolve(completed)
      : Promise.resolve({ phase: 'awaiting_withdraw_signature', close: trade, withdraw });
  });

  await expect(executePerpsClosePosition('1-mainnet', 'token', {
    chain: request.chain, address: request.address, asset: request.asset, withdrawToWallet,
  }, {})).resolves.toBeUndefined();

  expect(onUpdate.mock.calls.map(([update]) => update)).toEqual([
    { type: 'positionClosed', accountId: '1-mainnet', assetId: request.asset },
    ...(withdrawToWallet === false ? [] : [{ type: 'walletWithdraw', accountId: '1-mainnet', amount: '50' }]),
  ]);
  if (withdrawToWallet === false) {
    expect(callBackendPost).toHaveBeenCalledTimes(2);
    expect(signHyperliquidWithdrawPermit).not.toHaveBeenCalled();
    expect(invalidateFirstTransferFee).not.toHaveBeenCalled();
  } else {
    expect(invalidateFirstTransferFee).toHaveBeenCalledWith(request.address);
  }
});

test.each(['timeout', 'unknown'])('a withdrawal with %s has no definitive wallet outcome', async (outcome) => {
  const withdraw = perpsWithdrawalFixture(request.address, '50');
  jest.mocked(callBackendPost).mockImplementation((url, body) => {
    if (url.endsWith('/build')) return Promise.resolve(build);
    return (body as { action?: { type?: string } }).action?.type === 'sendToEvmWithData'
      ? outcome === 'timeout' ? Promise.reject(new ApiServerError('Exchange request timed out', 500))
        : Promise.resolve({ phase: 'completed', withdrawResult: { ...trade, status: 'unknown' } })
      : Promise.resolve({ phase: 'awaiting_withdraw_signature', close: trade, withdraw });
  });
  await expect(executePerpsClosePosition('1-mainnet', 'token', {
    chain: request.chain, address: request.address, asset: request.asset,
  }, {})).resolves.toBeUndefined();
  expect(onUpdate).toHaveBeenCalledWith({
    type: 'positionClosed', accountId: '1-mainnet', assetId: request.asset,
  });
  expect(onUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'walletWithdraw' }));
});

test.each(['close', 'reduce'])('a %s without the builder fee approval signs and sends it', async (kind) => {
  const approveBuilderFee = { hash: '0xa', nonce: 9, action: { type: 'approveBuilderFee' }, typedData: {} };
  const signedApproval = { action: approveBuilderFee.action, nonce: 9, signature: { r: '0x1', s: '0x2', v: 27 } };
  const exitBuild = { ...build, deposit: undefined, updateLeverage: undefined, approveBuilderFee,
    action: { type: 'order', grouping: 'na',
      orders: [{ a: 0, b: false, p: '99500', s: '0.005', r: true, t: { limit: { tif: 'Ioc' } } }],
    } };
  jest.mocked(signHyperliquidExchangePayload).mockResolvedValueOnce(signedApproval as any);
  jest.mocked(callBackendPost).mockImplementation((url) => url.endsWith('/build')
    ? Promise.resolve(exitBuild) : Promise.resolve({ phase: 'withdraw_unavailable', close: trade }));

  await (kind === 'close'
    ? executePerpsClosePosition('1-mainnet', 'token', {
      chain: 'hyperliquid', address: request.address, asset: request.asset, slippage: 0.002,
    }, {})
    : executePerpsModifyPosition('1-mainnet', 'token', { ...request, reduceOnly: true }, {}));

  expect(callBackendPost).toHaveBeenLastCalledWith(
    '/perps/position/close/execute', expect.objectContaining({ approveBuilderFee: signedApproval }), expect.anything(),
  );
});

test('a resting close order cannot be treated as a completed trade or trigger withdrawal', async () => {
  jest.mocked(callBackendPost).mockImplementation((url) => url.endsWith('/build')
    ? Promise.resolve(build) : Promise.resolve({
      phase: 'awaiting_withdraw_signature', close: { ...trade, status: 'resting' },
      withdraw: perpsWithdrawalFixture(request.address, '50'),
    }));
  expect(await executePerpsClosePosition('1-mainnet', 'token', {
    chain: request.chain, address: request.address, asset: request.asset,
  }, {})).toHaveProperty('error');
  expect(signHyperliquidWithdrawPermit).not.toHaveBeenCalled();
  expect(onUpdate).toHaveBeenCalledWith({
    type: 'positionClosed',
    accountId: '1-mainnet',
    assetId: request.asset,
    error: 'UnsuccesfulTransfer',
  });
  expect(onUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'walletWithdraw' }));
});

test('recovery signs only a withdrawal to the wallet and never places another order', async () => {
  const completed = { address: request.address, phase: 'completed', withdrawResult: { ...trade, status: 'ok' } };
  jest.mocked(callBackendPost).mockResolvedValue(completed);
  const withdraw = perpsWithdrawalFixture(request.address, '50');
  expect(await perpsWithdrawReleasedMargin('1-mainnet', 'token', withdraw)).toEqual(completed);
  expect(signHyperliquidWithdrawPermit).toHaveBeenCalledWith(signer,
    expect.objectContaining({ amountUsdc: '50', destination: request.address }));
  expect(callBackendPost).toHaveBeenCalledTimes(1);
  expect(callBackendPost).toHaveBeenCalledWith('/perps/position/close/execute', expect.objectContaining({
    action: expect.objectContaining({
      type: 'sendToEvmWithData', amount: '50', sourceDex: 'spot', destinationRecipient: request.address,
    }),
  }), { timeout: 200_000 });
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
  expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
});

test('withdrawal submission starts only after authentication and signing succeed', async () => {
  const onSubmitting = jest.fn();
  const withdraw = perpsWithdrawalFixture(request.address, '50');
  fetchPrivateKeyString.mockResolvedValueOnce(undefined);
  await expect(perpsWithdrawReleasedMargin('1-mainnet', 'invalid', withdraw, onSubmitting))
    .rejects.toThrow('InvalidPassword');
  expect(onSubmitting).not.toHaveBeenCalled();
  expect(callBackendPost).not.toHaveBeenCalled();

  jest.mocked(signHyperliquidWithdrawPermit).mockRejectedValueOnce(new Error('invalid permit'));
  await expect(perpsWithdrawReleasedMargin('1-mainnet', 'token', withdraw, onSubmitting))
    .rejects.toThrow('invalid permit');
  expect(onSubmitting).not.toHaveBeenCalled();
  expect(callBackendPost).not.toHaveBeenCalled();

  jest.mocked(callBackendPost).mockImplementationOnce(() => {
    expect(onSubmitting).toHaveBeenCalledTimes(1);
    return Promise.reject(new Error('network timeout'));
  });
  await expect(perpsWithdrawReleasedMargin('1-mainnet', 'token', withdraw, onSubmitting))
    .rejects.toThrow('network timeout');
  expect(onSubmitting).toHaveBeenCalledTimes(1);
});

test('perps asset page reads only the detail from the backend', async () => {
  jest.mocked(callBackendPost).mockClear();
  jest.mocked(callBackendPost)
    .mockResolvedValueOnce({ address: '0x123', asset: { id: 'hyperliquid:hl:BTC' }, activities: [] });
  jest.mocked(postHyperliquidInfo).mockResolvedValueOnce([{ t: 1700000000000, c: '100' }]);

  await perpsGetAsset({
    address: '0x123',
    asset: 'hyperliquid:hl:BTC',
    chain: 'hyperliquid',
  });
  const chart = await perpsGetAssetChart({ asset: 'hyperliquid:hl:BTC', period: '1D', chain: 'hyperliquid' });
  expect(chart).toEqual([[1700000000, 100]]);

  expect(callBackendPost).toHaveBeenNthCalledWith(
    1,
    '/perps/asset',
    { address: '0x123', asset: 'hyperliquid:hl:BTC', chain: 'hyperliquid' },
  );
  expect(callBackendPost).toHaveBeenCalledTimes(1);
});

test('position estimates share the wallet fee read and send only the two rate fields', async () => {
  const estimate = { orderValue: '19.8', marginRequired: '9.9', size: '0.0002', liquidationPrice: '50250' };
  const estimateRequest = {
    chain: 'hyperliquid' as const, address: request.address, asset: request.asset,
    depositAmount: '10.2', side: 'long' as const, leverage: 2, price: '50000',
  };
  const userFees = { userCrossRate: '0.0004', activeReferralDiscount: '0.04' };
  jest.mocked(postHyperliquidInfo).mockResolvedValueOnce({ ...userFees, dailyUserVlm: [] });
  jest.mocked(callBackendPost).mockResolvedValueOnce(estimate).mockResolvedValueOnce(estimate);

  expect(await perpsEstimatePosition(estimateRequest)).toBe(estimate);
  await perpsEstimatePosition({ ...estimateRequest, price: '50001' });
  expect(postHyperliquidInfo).toHaveBeenCalledTimes(1);
  expect(postHyperliquidInfo).toHaveBeenCalledWith(
    { type: 'userFees', user: estimateRequest.address }, { source: 'public', caller: 'readPerpsUserFees' },
  );
  expect(callBackendPost).toHaveBeenCalledWith('/v2/perps/position/estimate',
    { ...estimateRequest, userFees }, { isAllowBadRequest: true });
});

test('a position estimate proves its fee discount wallet in a header, never in the body', async () => {
  const estimateRequest = {
    chain: 'hyperliquid' as const, address: request.address, asset: request.asset,
    side: 'long' as const, leverage: 2, price: '50000', feeDiscountAddress: 'UQBfeeDiscountOwner',
  };
  jest.mocked(callBackendPost).mockResolvedValueOnce({ orderValue: '0', marginRequired: '0', size: '0.0002' });

  await perpsEstimatePosition({ ...estimateRequest, feeDiscountAuthToken: 'stored-token' });

  const [path, body, options] = jest.mocked(callBackendPost).mock.calls[0];
  expect(path).toBe('/v2/perps/position/estimate');
  expect(body).toMatchObject(estimateRequest);
  expect(body).not.toHaveProperty('feeDiscountAuthToken');
  expect(options).toEqual({ isAllowBadRequest: true, authToken: 'stored-token' });
});

test.each([
  [{ errors: [{ msg: 'Deposit is below the minimum' }, { msg: 'Invalid size' }] },
    'Deposit is below the minimum, Invalid size'],
  [{ error: 'Order value too small for BTC' }, 'PerpsOrderTooSmall'],
  [{ errors: [{ msg: 'Order value too small for ETH' }] }, 'PerpsOrderTooSmall'],
  [{ error: 'Order value must be at least 10 USDC after lot rounding' }, 'PerpsOrderTooSmall'],
  [{ error: 'PerpsOrderTooSmall' }, 'PerpsOrderTooSmall'],
  [{ error: 'Order size rounds to zero at the current price' }, 'PerpsOrderSizeRounding'],
  [{ error: 'Near Intents is not quoting this pair right now' }, 'PerpsRouteUnavailable'],
  [{ error: 'Relay is not quoting this pair right now' }, 'PerpsRouteUnavailable'],
  [{ errors: [{ msg: 'Origin asset is not available through Relay' }] }, 'PerpsRouteUnavailable'],
  [{ error: 'Near Intents quote failed: rate budget spent' }, 'PerpsRouteUnavailable'],
  [{ error: 'Near Intents quote failed: unrecognized refusal' }, 'PerpsRouteUnavailable'],
  [{ error: 'Relay quote failed: HTTP 502' }, 'PerpsRouteUnavailable'],
  [{ error: 'Position is no longer open' }, 'Position is no longer open'],
  [{ errors: [] }, 'Estimate failed.'],
  [{ error: '' }, 'Estimate failed.'],
])('position estimates return backend validation errors: %j', async (response, error) => {
  jest.mocked(callBackendPost).mockResolvedValueOnce(response);
  expect(await perpsEstimatePosition({
    chain: request.chain, address: request.address, asset: request.asset, price: '50000',
  })).toEqual({ error });
});

test('a balance deposit no provider quotes fails with the code of its payment token', async () => {
  jest.mocked(callBackendGet).mockResolvedValue({ assets: [] });
  jest.mocked(callBackendPost).mockResolvedValueOnce({ error: 'Near Intents is not quoting this pair right now' });

  await expect(perpsQuoteBalanceDeposit({
    buildState: { abstractionMode: 'unifiedAccount' }, address: request.address,
    from: 'ton-usdt', fromAddress: 'UQSource', amount: '15', dry: true,
  })).resolves.toEqual({ error: 'PerpsRouteUnavailable' });
});

test('withdrawal review asks the backend for the exact reduction and never starts execution', async () => {
  const withdraw = perpsWithdrawalFixture(request.address, '5');
  const recovery = { chain: 'hyperliquid' as const, address: request.address, asset: request.asset, amountUsdc: '5' };
  jest.mocked(fetchHyperliquidWithdrawalState).mockResolvedValueOnce(withdrawalState);
  jest.mocked(callBackendPost).mockResolvedValueOnce({ address: request.address, withdraw });
  expect(await perpsBuildWithdrawal(recovery)).toEqual({ address: request.address, withdraw });
  expect(callBackendPost).toHaveBeenCalledWith('/perps/position/withdraw/build', {
    ...recovery, buildState: withdrawalState,
  });
  expect(signHyperliquidWithdrawPermit).not.toHaveBeenCalled();
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
});

const balanceOrder = {
  a: 0, b: true, p: '104500', s: '0.005', r: false, t: { limit: { tif: 'Ioc' } },
};

const balanceDepositReview = { networkFee: { amount: '0.1', symbol: 'USDC' }, expiresAt: Date.now() + 60_000 };

test('a balance deposit sends only the reviewed CCTP burn of a unified account', async () => {
  const deposit = { amountUsdc: '10.2', creditedAmountUsdc: '10' };
  const calls = [{ to: '0xburn', value: 0n, data: '0x' }];
  jest.mocked(callBackendPost).mockResolvedValue({ address: request.address, deposit });
  jest.mocked(buildSignedPerpsCctpBatchCalls).mockResolvedValue(calls);

  expect(await submitPerpsUnifiedBalanceDeposit('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, amount: '10.2', buildState: depositState,
  }, balanceDepositReview)).toEqual({ txHash: '0xdeposit' });

  expect(callBackendPost).toHaveBeenCalledTimes(1);
  expect(callBackendPost).toHaveBeenCalledWith('/perps/balance/deposit/build', {
    chain: 'hyperliquid', address: request.address, amount: '10.2', buildState: depositState,
  }, expect.anything());
  expect(buildSignedPerpsCctpBatchCalls).toHaveBeenCalledWith(signer, deposit);
  // The reviewed 0.1 USDC is the most the paymaster may take for the burn
  expect(submitPerpsCctpDepositTransfer).toHaveBeenCalledWith(signer, calls, expect.objectContaining({
    needsGasless: true, maxCostLimit: 100_000n,
  }));
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
  expect(signHyperliquidExchangePayload).not.toHaveBeenCalled();
});

test.each([
  ['a different amount', { deposit: { amountUsdc: '99', creditedAmountUsdc: '98.8' } }],
  ['a spot-to-perp action', {
    deposit: { amountUsdc: '10.2', creditedAmountUsdc: '10' },
    spotToPerp: { action: { type: 'usdClassTransfer', amount: '10' }, nonce: 4, hash: '0xspot', typedData: {} },
  }],
])('a balance deposit build with %s is refused before signing', async (_, changed) => {
  jest.mocked(callBackendPost).mockResolvedValue({ address: request.address, ...changed });
  await expect(submitPerpsUnifiedBalanceDeposit('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, amount: '10.2', buildState: depositState,
  }, balanceDepositReview)).rejects.toThrow('PerpsReviewChanged');
  expect(fetchPrivateKeyString).not.toHaveBeenCalled();
  expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
});

test('a balance withdrawal signs only sendToEvmWithData back to the wallet', async () => {
  const action = {
    type: 'sendToEvmWithData', amount: '10.2', destinationRecipient: request.address,
  };
  const withdrawBuild = { address: request.address, hash: '0xwd', nonce: 5, action, typedData: {} };
  jest.mocked(callBackendPost).mockImplementation((url) => url === '/perps/withdraw/build'
    ? Promise.resolve(withdrawBuild)
    : Promise.resolve({ ...trade, status: 'ok' }));
  expect(await executePerpsWithdrawMargin('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, amount: '10.2', buildState: withdrawalState,
  })).toMatchObject({ status: 'ok' });
  expect(invalidateFirstTransferFee).toHaveBeenCalledWith(request.address);
  expect(signHyperliquidExchangeBuild).toHaveBeenCalledWith(signer, withdrawBuild, {
    expectedWalletRecipient: request.address,
  });
  const executeCall = jest.mocked(callBackendPost).mock.calls.find((call) => call[0] === '/perps/position/execute');
  expect(executeCall?.[1]).toEqual({
    chain: 'hyperliquid',
    address: request.address,
    action,
    nonce: 5,
    signature: { r: '0x1', s: '0x2', v: 27 },
  });
  expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
  expect(signHyperliquidWithdrawPermit).not.toHaveBeenCalled();
});

test('a reviewed balance withdrawal validates its build before signing and reports submission after it', async () => {
  const events: string[] = [];
  const withdrawBuild = {
    address: request.address, hash: '0xwd', nonce: 5, typedData: {},
    action: { type: 'sendToEvmWithData', amount: '10.2', destinationRecipient: request.address, sourceDex: 'spot' },
  };
  jest.mocked(callBackendPost).mockImplementation((url) => {
    events.push(url);
    return Promise.resolve(url === '/perps/withdraw/build' ? withdrawBuild : { ...trade, status: 'success' });
  });
  jest.mocked(signHyperliquidExchangeBuild).mockImplementationOnce(() => {
    events.push('sign');
    return Promise.resolve({ r: '0x1', s: '0x2', v: 27 });
  });
  expect(await executePerpsWithdrawMargin('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, amount: '10.2', buildState: withdrawalState,
  }, {
    validateBuild: (build) => events.push(`validateBuild:${String(build.action?.sourceDex)}`),
    onSubmitting: () => events.push('onSubmitting'),
  })).toMatchObject({ status: 'success' });
  expect(events).toEqual([
    '/perps/withdraw/build', 'validateBuild:spot', 'sign', 'onSubmitting', '/perps/position/execute',
  ]);
});

test('a balance withdrawal its reviewer refuses is neither signed nor submitted', async () => {
  const onSubmitting = jest.fn();
  jest.mocked(callBackendPost).mockResolvedValue({
    address: request.address, hash: '0xwd', nonce: 5, typedData: {},
    action: { type: 'sendToEvmWithData', amount: '10.2', destinationRecipient: request.address, sourceDex: 'spot' },
  });
  await expect(executePerpsWithdrawMargin('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, amount: '10.2', buildState: withdrawalState,
  }, {
    validateBuild: () => {
      throw new Error('PerpsReviewChanged');
    },
    onSubmitting,
  })).rejects.toThrow('PerpsReviewChanged');
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
  expect(onSubmitting).not.toHaveBeenCalled();
  expect(callBackendPost).toHaveBeenCalledTimes(1);
});

test('a balance withdrawal build carrying another action is refused before signing', async () => {
  jest.mocked(callBackendPost).mockResolvedValue({
    address: request.address, hash: '0xwd', nonce: 5, typedData: {},
    action: { type: 'usdClassTransfer', amount: '10.2', destinationRecipient: request.address },
  });
  await expect(executePerpsWithdrawMargin('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, amount: '10.2', buildState: withdrawalState,
  })).rejects.toThrow('PerpsReviewChanged');
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
  expect(callBackendPost).toHaveBeenCalledTimes(1);
});

test('opening from the perps balance signs leverage and the order without a deposit', async () => {
  const openBuild = {
    address: request.address,
    ...JOURNAL,
    action: { type: 'order', orders: [balanceOrder], grouping: 'na' },
    hash: '0xbuild', nonce: 1, typedData: {},
    marketReferencePrice: '100000',
    updateLeverage: {
      action: { type: 'updateLeverage', asset: 0, leverage: 10, isCross: false },
      nonce: 2, hash: '0xlev', typedData: {},
    },
  };
  jest.mocked(callBackendPost).mockImplementation((url) => url === '/perps/position/open'
    ? Promise.resolve(openBuild)
    : Promise.resolve(trade));
  expect(await executePerpsOpenFromBalance('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, asset: request.asset,
    side: 'long', amount: '50', leverage: 10, isCross: false,
  })).toEqual(trade);
  expect(callBackendPost).toHaveBeenNthCalledWith(1, '/perps/position/open', expect.objectContaining({
    asset: request.asset, side: 'long', amount: '50', leverage: 10, isCross: false, slippage: 0.045,
  }), expect.anything());
  const executeCall = jest.mocked(callBackendPost).mock.calls.find((call) => call[0] === '/perps/position/execute');
  expect(executeCall?.[1]).toEqual(expect.objectContaining({
    ...JOURNAL,
    action: openBuild.action,
    nonce: 1,
    updateLeverage: {},
    signature: { r: '0x1', s: '0x2', v: 27 },
  }));
  expect(executeCall?.[1]).not.toHaveProperty('depositAmount');
  expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
});

test('an open from balance whose limit is past its slippage from the captured mid is not signed', async () => {
  jest.mocked(callBackendPost).mockResolvedValue({
    address: request.address,
    action: { type: 'order', orders: [{ ...balanceOrder, p: '104501' }], grouping: 'na' },
    hash: '0xbuild', nonce: 1, typedData: {}, marketReferencePrice: '100000',
    updateLeverage: { action: { type: 'updateLeverage', asset: 0, leverage: 10, isCross: false } },
  });
  await expect(executePerpsOpenFromBalance('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, asset: request.asset,
    side: 'long', amount: '50', leverage: 10, isCross: false,
  })).rejects.toThrow('PerpsReviewChanged');
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
});

test('an open from balance whose size does not match the margin is not signed', async () => {
  jest.mocked(callBackendPost).mockResolvedValue({
    address: request.address,
    action: { type: 'order', orders: [{ ...balanceOrder, s: '1' }], grouping: 'na' },
    hash: '0xbuild', nonce: 1, typedData: {}, marketReferencePrice: '100000',
    updateLeverage: {
      action: { type: 'updateLeverage', asset: 0, leverage: 10, isCross: false },
      nonce: 2, hash: '0xlev', typedData: {},
    },
  });
  await expect(executePerpsOpenFromBalance('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, asset: request.asset,
    side: 'long', amount: '50', leverage: 10, isCross: false,
  })).rejects.toThrow('PerpsReviewChanged');
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
  expect(callBackendPost).toHaveBeenCalledTimes(1);
});

test('an open from balance without the captured mid is not signed', async () => {
  jest.mocked(callBackendPost).mockResolvedValue({
    address: request.address,
    action: { type: 'order', orders: [balanceOrder], grouping: 'na' },
    hash: '0xbuild', nonce: 1, typedData: {},
    updateLeverage: { action: { type: 'updateLeverage', asset: 0, leverage: 10, isCross: false } },
  });
  await expect(executePerpsOpenFromBalance('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, asset: request.asset,
    side: 'long', amount: '50', leverage: 10, isCross: false,
  })).rejects.toThrow('PerpsReviewChanged');
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
});

test('an open from balance whose captured mid is far from the live mid is not signed', async () => {
  jest.mocked(readPerpsLiveMid).mockResolvedValueOnce('94000');
  jest.mocked(callBackendPost).mockResolvedValue({
    address: request.address,
    action: { type: 'order', orders: [balanceOrder], grouping: 'na' },
    hash: '0xbuild', nonce: 1, typedData: {}, marketReferencePrice: '100000',
    updateLeverage: { action: { type: 'updateLeverage', asset: 0, leverage: 10, isCross: false } },
  });
  await expect(executePerpsOpenFromBalance('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, asset: request.asset,
    side: 'long', amount: '50', leverage: 10, isCross: false,
  })).rejects.toThrow('PerpsReviewChanged');
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
});

test('an open from balance without a live mid is not signed', async () => {
  jest.mocked(readPerpsLiveMid).mockResolvedValueOnce(undefined);
  jest.mocked(callBackendPost).mockResolvedValue({
    address: request.address,
    action: { type: 'order', orders: [balanceOrder], grouping: 'na' },
    hash: '0xbuild', nonce: 1, typedData: {}, marketReferencePrice: '100000',
    updateLeverage: { action: { type: 'updateLeverage', asset: 0, leverage: 10, isCross: false } },
  });
  expect(await executePerpsOpenFromBalance('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, asset: request.asset,
    side: 'long', amount: '50', leverage: 10, isCross: false,
  })).toEqual({ error: 'PerpsMarketUnavailable' });
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
});

test('an open from balance whose order is for another market is not signed', async () => {
  jest.mocked(callBackendPost).mockResolvedValue({
    address: request.address,
    action: { type: 'order', orders: [{ ...balanceOrder, a: 1 }], grouping: 'na' },
    hash: '0xbuild', nonce: 1, typedData: {}, marketReferencePrice: '100000',
    updateLeverage: { action: { type: 'updateLeverage', asset: 1, leverage: 10, isCross: false } },
  });
  await expect(executePerpsOpenFromBalance('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, asset: request.asset,
    side: 'long', amount: '50', leverage: 10, isCross: false,
  })).rejects.toThrow('PerpsReviewChanged');
  expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
});

test('an open from balance whose size the backend rounded down to the lot is signed', async () => {
  jest.mocked(callBackendPost).mockResolvedValueOnce({
    address: request.address,
    action: { type: 'order', orders: [{ ...balanceOrder, s: '0.0001' }], grouping: 'na' },
    hash: '0xbuild', nonce: 1, typedData: {}, marketReferencePrice: '100000',
    updateLeverage: {
      action: { type: 'updateLeverage', asset: 0, leverage: 1, isCross: false },
      nonce: 2, hash: '0xlev', typedData: {},
    },
  });
  jest.mocked(callBackendPost).mockResolvedValueOnce({ status: 'ok' });
  await executePerpsOpenFromBalance('1-mainnet', 'token', {
    chain: 'hyperliquid', address: request.address, asset: request.asset,
    side: 'long', amount: '10.6', leverage: 1, isCross: false,
  });
  expect(signHyperliquidExchangeBuild).toHaveBeenCalled();
});

const signedPayload = (type: string, nonce: number) => ({ action: { type }, nonce, hash: `0x${nonce}`, typedData: {} });
const marketOrder = {
  type: 'order', grouping: 'na',
  orders: [{ a: 0, b: true, p: '103000', s: '0.005', r: false, t: { limit: { tif: 'Ioc' } } }],
};

test('execute requests keep their wire shape', async () => {
  // Each signed side payload is recognizable in the request by its nonce.
  jest.mocked(signHyperliquidExchangePayload).mockImplementation((...args: unknown[]) => Promise.resolve({
    signed: (args.find((arg) => typeof arg === 'object' && Boolean(arg) && 'nonce' in arg) as { nonce: number }).nonce,
  } as any));
  const withdraw = {
    requiresPermitSignature: true as const, amountUsdc: '50', destination: request.address,
    action: { type: 'sendToEvmWithData', amount: '50', nonce: 9 }, nonce: 9,
    permitData: { domain: {}, types: {}, values: {} },
  };
  const sides = {
    approveBuilderFee: signedPayload('approveBuilderFee', 2), spotToPerp: signedPayload('usdClassTransfer', 3),
    updateLeverage: signedPayload('updateLeverage', 4), updateIsolatedMargin: signedPayload('updateIsolatedMargin', 5),
  };
  const deposit = { amountUsdc: '50.2', creditedAmountUsdc: '50' };
  const orderBuild = {
    address: request.address,
    ...JOURNAL,
    action: marketOrder,
    hash: '0x1',
    nonce: 1,
    typedData: {},
  };
  const bodies = async (responses: Record<string, unknown>, run: () => Promise<unknown>) => {
    jest.mocked(callBackendPost).mockReset();
    jest.mocked(callBackendPost).mockImplementation((url, body) => Promise.resolve(
      url === '/perps/position/close/execute'
        ? body.action.type === 'order'
          ? { phase: 'awaiting_withdraw_signature', close: trade, withdraw }
          : { phase: 'completed', withdrawResult: { ...trade, status: 'ok' } }
        : url === '/perps/position/attachTx'
          ? { ...JOURNAL, address: request.address, context: {} }
          : url === '/perps/checkActivityStatus' ? completed : responses[url] ?? trade,
    ));
    const result = await run();
    if (result && typeof result === 'object' && 'completion' in result) await result.completion;
    // Bridge-tx is fire-and-forget; wait a turn so its call is captured with the rest.
    await Promise.resolve();
    return jest.mocked(callBackendPost).mock.calls.map(([url, body]) => [url, JSON.parse(JSON.stringify(body))]);
  };
  const captured = {
    open: await bodies({
      '/perps/position/build': { ...orderBuild, deposit, ...sides },
      '/perps/position/execute': accepted,
    }, () => executePerpsOpenPosition('1-mainnet', 'token', request, {})),
    increase: await bodies({
      '/perps/position/modify/build': { ...orderBuild, deposit, ...sides },
      '/perps/position/execute': accepted,
    }, () => executePerpsModifyPosition('1-mainnet', 'token', resize, {})),
    leverageDeposit: await bodies({
      '/perps/position/execute': accepted,
      '/perps/position/modify/estimate': { depositAmount: '20.2' },
      '/perps/position/modify/build': { address: request.address, ...JOURNAL, deposit, ...sides },
    }, () => executePerpsModifyPosition('1-mainnet', 'token', { ...resize, depositAmount: '20.2', leverage: 5 }, {})),
    leverage: await bodies({
      '/perps/position/modify/estimate': { depositAmount: '0' },
      '/perps/position/modify/build': { address: request.address, ...JOURNAL, updateLeverage: sides.updateLeverage },
    }, () => executePerpsModifyPosition('1-mainnet', 'token', { ...resize, depositAmount: '0', leverage: 20 }, {})),
    reduce: await bodies({ '/perps/position/modify/build': { ...orderBuild, ...sides } },
      () => executePerpsModifyPosition('1-mainnet', 'token', {
        ...resize, depositAmount: '5', size: '0.0005', reduceOnly: true,
      }, {}),
    ),
    close: await bodies({ '/perps/position/close/build': orderBuild },
      () => executePerpsClosePosition('1-mainnet', 'token', { ...resize, slippage: 0.1 }, {})),
    deposit: await bodies({
      '/perps/balance/deposit/build': { address: request.address, deposit },
    }, () => submitPerpsUnifiedBalanceDeposit('1-mainnet', 'token', {
      chain: 'hyperliquid', address: request.address, amount: '50.2', buildState: depositState,
    }, balanceDepositReview)),
    withdraw: await bodies({ '/perps/withdraw/build': {
      ...orderBuild, action: { type: 'sendToEvmWithData', amount: '10.2', destinationRecipient: request.address },
    } }, () => executePerpsWithdrawMargin('1-mainnet', 'token', {
      chain: 'hyperliquid', address: request.address, amount: '10.2', buildState: withdrawalState,
    })),
    openFromBalance: await bodies({ '/perps/position/open': {
      ...orderBuild, marketReferencePrice: '100000', approveBuilderFee: sides.approveBuilderFee,
      updateLeverage: {
        ...sides.updateLeverage, action: { type: 'updateLeverage', asset: 0, leverage: 10, isCross: false },
      },
    } }, () => executePerpsOpenFromBalance('1-mainnet', 'token', {
      chain: 'hyperliquid', address: request.address, asset: request.asset,
      side: 'long', amount: '50', leverage: 10, isCross: false,
    })),
    releasedMargin: await bodies({}, () => perpsWithdrawReleasedMargin('1-mainnet', 'token', withdraw)),
  };
  jest.mocked(signHyperliquidExchangePayload).mockResolvedValue({} as any);
  expect(captured).toEqual(executeRequestsFixture);
});

describe('balance funding', () => {
  const openRequest = {
    chain: 'hyperliquid' as const, address: request.address, asset: request.asset,
    side: 'long' as const, amount: '50', leverage: 10, isCross: false, slippage: 0.045,
  };
  const openBuild = {
    address: request.address,
    ...JOURNAL,
    action: { type: 'order', orders: [balanceOrder], grouping: 'na' },
    hash: '0xbuild', nonce: 1, typedData: {},
    marketReferencePrice: '100000',
    updateLeverage: {
      action: { type: 'updateLeverage', asset: 0, leverage: 10, isCross: false },
      nonce: 2, hash: '0xlev', typedData: {},
    },
  };
  const increase = { ...resize, depositAmount: '20', reduceOnly: false, fundingSource: 'balance' as const };
  const leverage = { ...resize, depositAmount: undefined, leverage: 5, fundingSource: 'balance' as const };

  function executeBody() {
    return jest.mocked(callBackendPost).mock.calls.find(([url]) => url === '/perps/position/execute')?.[1];
  }

  test('a reviewed open from the balance validates its build and executes with the balance as source', async () => {
    const events: string[] = [];
    jest.mocked(callBackendPost).mockImplementation((url) => {
      events.push(url);
      return Promise.resolve(url === '/perps/position/open' ? openBuild : trade);
    });
    const validateBuild = jest.fn(() => events.push('validateBuild'));
    expect(await executePerpsOpenPositionFromBalance('1-mainnet', 'token', openRequest, {
      validateBuild, onSubmitting: () => events.push('onSubmitting'),
    })).toEqual(trade);
    expect(validateBuild).toHaveBeenCalledWith(openBuild);
    expect(events).toEqual(['/perps/position/open', 'validateBuild', 'onSubmitting', '/perps/position/execute']);
    expect(callBackendPost).toHaveBeenNthCalledWith(1, '/perps/position/open', openRequest, expect.anything());
    expect(executeBody()).toEqual({
      chain: 'hyperliquid', address: request.address, ...JOURNAL, action: openBuild.action, nonce: 1,
      signature: { r: '0x1', s: '0x2', v: 27 }, updateLeverage: {}, fundingSource: 'balance',
    });
    expect(buildPerpsCctpDepositTransfer).not.toHaveBeenCalled();
    expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
  });

  test('a balance order returns its accepted activity without waiting for deposit polling', async () => {
    jest.mocked(callBackendPost).mockImplementation((url) => {
      if (url === '/perps/position/open') return Promise.resolve(openBuild);
      if (url === '/perps/position/execute') return Promise.resolve(accepted);
      return Promise.reject(new ApiServerError('Too many requests', 400));
    });
    const order = executePerpsOpenPositionFromBalance('1-mainnet', 'token', openRequest, { validateBuild: jest.fn() });
    await expect(order).resolves.toEqual(accepted);
  });

  test('a reviewed open checks its size against the review, so lot rounding of a small order passes', async () => {
    // 15.5 USDC at 1× is 0.000155 BTC; the backend rounds it down to the 0.00013 lot.
    const smallBuild = { ...openBuild,
      action: { ...openBuild.action, orders: [{ ...balanceOrder, s: '0.00013' }] },
      updateLeverage: { ...openBuild.updateLeverage, action: { ...openBuild.updateLeverage.action, leverage: 1 } } };
    const smallRequest = { ...openRequest, amount: '15.5', leverage: 1 };
    jest.mocked(callBackendPost).mockImplementation((url) =>
      Promise.resolve(url === '/perps/position/open' ? smallBuild : trade));
    await expect(executePerpsOpenFromBalance('1-mainnet', 'token', smallRequest)).rejects.toThrow('PerpsReviewChanged');
    expect(await executePerpsOpenPositionFromBalance('1-mainnet', 'token', smallRequest, { validateBuild: jest.fn() }))
      .toEqual(trade);
  });

  test.each([
    ['a deposit', { deposit: { amountUsdc: '50.2', creditedAmountUsdc: '50' } }],
    ['a mode switch', {
      setAbstraction: { action: { type: 'userSetAbstraction' }, nonce: 3, hash: '0x3', typedData: {} },
    }],
    ['a spot transfer', { spotToPerp: { action: { type: 'usdClassTransfer' }, nonce: 3, hash: '0x3', typedData: {} } }],
  ])('a reviewed open whose build carries %s is not signed', async (_, extra) => {
    jest.mocked(callBackendPost).mockResolvedValue({ ...openBuild, ...extra });
    const validateBuild = jest.fn();
    await expect(executePerpsOpenPositionFromBalance('1-mainnet', 'token', openRequest, { validateBuild }))
      .rejects.toThrow('PerpsReviewChanged');
    expect(validateBuild).not.toHaveBeenCalled();
    expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
    expect(callBackendPost).toHaveBeenCalledTimes(1);
  });

  test('an increase from the balance builds and executes its order without a deposit', async () => {
    const orderBuild = {
      address: request.address, ...JOURNAL, action: marketOrder, hash: '0x1', nonce: 1, typedData: {},
    };
    jest.mocked(callBackendPost).mockImplementation((url) =>
      Promise.resolve(url === '/perps/position/modify/build' ? orderBuild : trade));
    const onSubmitting = jest.fn();
    expect(await executePerpsModifyPosition('1-mainnet', 'token', increase, { onSubmitting })).toEqual(trade);
    expect(callBackendPost).toHaveBeenNthCalledWith(1, '/perps/position/modify/build', {
      ...increase, slippage: 0.045,
    }, expect.anything());
    expect(executeBody()).toEqual({
      chain: 'hyperliquid', address: request.address, ...JOURNAL, action: marketOrder, nonce: 1,
      signature: { r: '0x1', s: '0x2', v: 27 }, fundingSource: 'balance',
    });
    expect(onSubmitting).toHaveBeenCalledTimes(1);
    expect(buildPerpsCctpDepositTransfer).not.toHaveBeenCalled();
    expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
  });

  test.each([
    ['a deposit', { deposit: { amountUsdc: '20.2', creditedAmountUsdc: '20' } }],
    ['a spot transfer', { spotToPerp: { action: { type: 'usdClassTransfer' }, nonce: 3, hash: '0x3', typedData: {} } }],
  ])('an increase from the balance whose build carries %s bridges nothing', async (_, extra) => {
    jest.mocked(callBackendPost).mockResolvedValue({
      address: request.address, action: marketOrder, hash: '0x1', nonce: 1, typedData: {}, ...extra,
    });
    await expect(executePerpsModifyPosition('1-mainnet', 'token', increase, {})).rejects.toThrow('PerpsReviewChanged');
    expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
    expect(buildPerpsCctpDepositTransfer).not.toHaveBeenCalled();
    expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
    expect(callBackendPost).toHaveBeenCalledTimes(1);
  });

  test('a leverage decrease from the balance re-reads its margin and builds without a deposit', async () => {
    const leverageBuild = {
      address: request.address,
      ...JOURNAL,
      updateLeverage: signedPayload('updateLeverage', 2),
      updateIsolatedMargin: signedPayload('updateIsolatedMargin', 3),
    };
    jest.mocked(callBackendPost).mockImplementation((url) => Promise.resolve(
      url === '/perps/position/modify/estimate' ? { depositAmount: '0', marginAmount: '20' }
        : url === '/perps/position/modify/build' ? leverageBuild : { ...trade, status: 'ok' },
    ));
    expect(await executePerpsModifyPosition('1-mainnet', 'token', leverage, {}, '20'))
      .toEqual({ ...trade, status: 'ok' });
    const bodies = jest.mocked(callBackendPost).mock.calls
      .map(([url, body]) => [url, JSON.parse(JSON.stringify(body))]);
    expect(bodies).toEqual([
      ['/perps/position/modify/estimate', {
        chain: 'hyperliquid', address: request.address, asset: request.asset, leverage: 5, fundingSource: 'balance',
      }],
      ['/perps/position/modify/build', {
        chain: 'hyperliquid', address: request.address, asset: request.asset, leverage: 5,
        fundingSource: 'balance', marginAmount: '20', slippage: 0.045,
      }],
      ['/perps/position/execute', {
        chain: 'hyperliquid', address: request.address, ...JOURNAL, updateLeverage: {}, updateIsolatedMargin: {},
        fundingSource: 'balance',
      }],
    ]);
    expect(signHyperliquidExchangePayload).toHaveBeenCalledTimes(2);
    expect(submitPerpsCctpDepositTransfer).not.toHaveBeenCalled();
  });

  test.each([
    ['a smaller reviewed margin', '20', '15'],
    ['no reviewed margin', '20', undefined],
    ['a reviewed margin it no longer needs', '0', '25'],
  ])('a leverage change from the balance with %s is not built', async (_, marginAmount, reviewed) => {
    jest.mocked(callBackendPost).mockResolvedValue({ depositAmount: '0', marginAmount });
    expect(await executePerpsModifyPosition('1-mainnet', 'token', leverage, {}, reviewed))
      .toEqual({ error: 'PerpsQuoteExpired' });
    expect(callBackendPost).toHaveBeenCalledTimes(1);
    expect(fetchPrivateKeyString).not.toHaveBeenCalled();
  });

  test('a leverage change from the balance builds with the reviewed margin above a lower estimate', async () => {
    jest.mocked(callBackendPost).mockImplementation((url) => (url === '/perps/position/modify/estimate'
      ? Promise.resolve({ depositAmount: '0', marginAmount: '19.837411' })
      : Promise.reject(new Error('stop after the build'))));
    await expect(executePerpsModifyPosition('1-mainnet', 'token', leverage, {}, '25'))
      .rejects.toThrow('stop after the build');
    expect(callBackendPost).toHaveBeenLastCalledWith('/perps/position/modify/build',
      expect.objectContaining({ leverage: 5, fundingSource: 'balance', marginAmount: '25' }), expect.anything());
  });
});

describe('a Near Intents deposit', () => {
  const HISTORY_ADDRESS = 'UQBhistoryOwner';
  const nearRequest = {
    chain: 'hyperliquid' as const, address: request.address, asset: request.asset, side: 'long' as const,
    depositAmount: '20', leverage: 10, isCross: false, fundingSource: 'nearIntents' as const,
    from: 'ethereum:native', fromAddress: request.address,
  };
  const origin = { chain: 'ethereum' as const, decimals: 18, reviewedAmountIn: '0.014' };
  const nearBuild = {
    ...build,
    deposit: undefined,
    swapDeposit: {
      source: 'nearIntents' as const,
      amountIn: '0.0138', amountOut: '20', originAsset: 'nep141:eth.omft.near', destinationAsset: 'hip1',
      correlationId: 'a16d2003', depositAddress: '0xDepositAddress', swapId: '4242',
    },
  };
  const swapItem = {
    id: '4242', status: 'pending', from: 'ethereum:native', to: 'hypercore:0x6d1e7cde53ba9467b783cb7c530ce054',
    hashes: [], perpsDeposit: { activityId: JOURNAL.activityId },
  };

  function mockBackend(buildResponse: object = nearBuild) {
    jest.mocked(callBackendPost).mockImplementation((url) => (
      Promise.resolve(url.endsWith('/build') ? buildResponse : getDepositResponse(url))
    ));
  }

  /** The deposit report and the swap row that follows it are not awaited by the order */
  async function settleDepositReport() {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  }

  beforeEach(() => {
    jest.mocked(fetchStoredAccount).mockResolvedValue({ byChain: { ton: { address: HISTORY_ADDRESS } } } as any);
    jest.mocked(getBackendAuthToken).mockResolvedValue('auth-token');
    initTransfer(onUpdate);
    jest.mocked(fetchStoredAddress).mockResolvedValue(request.address);
    jest.mocked(chains.ethereum.checkTransactionDraft).mockResolvedValue({} as any);
    jest.mocked(chains.ethereum.submitGasfullTransfer).mockResolvedValue({ txId: '0xdeposit' });
    jest.mocked(swapGetHistoryItem).mockResolvedValue(swapItem as any);
    // The cases below are of a wallet without the backend transport, but the last one
    setIsBackendTransportEnabled(false);
  });

  afterEach(() => {
    setIsBackendTransportEnabled(true);
  });

  test('adding margin accepts one signed transfer before sending the reserved token amount', async () => {
    const swapDeposit = { ...nearBuild.swapDeposit, swapQuoteId: 'live-margin' };
    mockBackend({
      address: request.address, ...JOURNAL, swapDeposit,
      updateIsolatedMargin: {
        action: { type: 'updateIsolatedMargin', asset: 0, isBuy: true, ntli: 20_000_000 },
        nonce: 3, hash: '0xmargin', typedData: {},
      },
    });
    const result = await executePerpsMarginTopUp('1-mainnet', 'token', {
      ...nearRequest, marginAmount: '20', swapQuoteId: 'live-margin',
      buildState: {
        abstractionMode: 'unifiedAccount', spendableUsdc: '0',
        position: {
          coin: 'BTC', szi: '0.01', entryPx: '100000', liquidationPx: '90500',
          leverage: { type: 'isolated', value: 10 },
          marginUsed: '100', positionValue: '1000', unrealizedPnl: '0',
        },
      },
    }, {
      tokenId: nearRequest.from, symbol: 'ETH', decimals: 18, blockchain: 'ethereum',
      amountIn: '0.0138', amountOut: '20',
    }, { validateBuild: async () => {} });
    expect(result).toMatchObject({ depositTxHash: '0xdeposit' });
    expect(callBackendPost).toHaveBeenCalledWith('/perps/position/execute', {
      ...JOURNAL, chain: 'hyperliquid', address: request.address, fundingSource: 'nearIntents',
      depositAmount: '20', updateIsolatedMargin: {},
    }, expect.anything());
    expect(chains.ethereum.submitGasfullTransfer).toHaveBeenCalledTimes(1);
    expect(chains.ethereum.submitGasfullTransfer).toHaveBeenCalledWith(expect.objectContaining({
      amount: 13_800_000_000_000_000n,
    }));
  });

  test('a lost acceptance cancels the attempt before another deposit can fund it', async () => {
    jest.mocked(callBackendPost).mockImplementation((url) => {
      if (url.endsWith('/execute')) return Promise.reject(new Error('timeout'));
      return Promise.resolve(url.endsWith('/build') ? nearBuild : {});
    });
    await expect(executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, {}))
      .rejects.toThrow('timeout');
    expect(chains.ethereum.submitGasfullTransfer).not.toHaveBeenCalled();
    expect(callBackendPost).toHaveBeenCalledWith('/perps/position/cancel', expect.objectContaining(JOURNAL));
  });

  test('the order of a Futures route sends its claim with the build, and signs and sends nothing its step refuses',
    async () => {
      mockBackend();
      const operation = { id: 'route-1', step: 'open' as const, attemptId: 'attempt-1' };

      await expect(executePerpsOpenFromSwap('1-mainnet', 'token', { ...nearRequest, operation }, origin, {
        beforeSigning: () => Promise.reject(new Error('The attempt was given up.')),
      })).rejects.toThrow('The attempt was given up.');

      // The proof of the TON wallet that owns the route order goes with the claim
      expect(callBackendPost).toHaveBeenCalledWith('/perps/position/build',
        expect.objectContaining({ operation, historyAddress: HISTORY_ADDRESS }),
        expect.objectContaining({ authToken: 'auth-token' }));
      expect(callBackendPost).toHaveBeenCalledTimes(1);
      expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
      expect(chains.ethereum.submitGasfullTransfer).not.toHaveBeenCalled();
    });

  test('the order of a Futures route builds nothing when the TON wallet that owns it cannot be proven', async () => {
    mockBackend();
    jest.mocked(getBackendAuthToken).mockRejectedValue(new Error('Failed to export the private key'));
    const operation = { id: 'route-1', step: 'open' as const, attemptId: 'attempt-1' };

    await expect(executePerpsOpenFromSwap('1-mainnet', 'token', { ...nearRequest, operation }, origin, {}))
      .rejects.toThrow('PerpsRouteOwnerUnproven');

    expect(callBackendPost).not.toHaveBeenCalled();
  });

  test('a budgeted open requotes an over-budget build before submitting the order or the transfer', async () => {
    mockBackend({ ...nearBuild, swapDeposit: { ...nearBuild.swapDeposit, amountIn: '0.014001' } });
    const order = { ...nearRequest, orderMargin: '18' };
    await expect(executePerpsOpenFromSwap('1-mainnet', 'token', order, origin, {}))
      .rejects.toThrow('PerpsQuoteExpired');
    expect(callBackendPost).toHaveBeenCalledTimes(1);
    expect(chains.ethereum.submitGasfullTransfer).not.toHaveBeenCalled();
  });

  test.each([
    ['a different quote ID', { swapQuoteId: 'other' }],
    ['a lower payment', { amountIn: '0.0138' }],
    ['a different USDC credit', { amountOut: '19.99' }],
  ] as const)('an increase rejects %s before signing or sending the payment', async (_, change) => {
    const order = { ...nearRequest, swapQuoteId: 'live-2' };
    mockBackend({
      ...nearBuild,
      updateLeverage: undefined,
      swapDeposit: { ...nearBuild.swapDeposit, swapQuoteId: 'live-2', amountIn: origin.reviewedAmountIn, ...change },
    });
    await expect(executePerpsIncreaseFromSwap('1-mainnet', 'token', order, origin, {}))
      .rejects.toThrow('PerpsQuoteExpired');
    expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
    expect(chains.ethereum.submitGasfullTransfer).not.toHaveBeenCalled();
  });

  test('a fixed input must match Review and guarantee its credit before signing', async () => {
    const order = { ...nearRequest, orderMargin: '18', originAmount: origin.reviewedAmountIn, swapQuoteId: 'live-1' };
    const swapDeposit = {
      ...nearBuild.swapDeposit, amountIn: '0.014', amountOut: '20.5', minAmountOut: '20.1', swapQuoteId: 'live-1',
    };
    for (const change of [
      { minAmountOut: '19.99' }, { amountIn: '0.0139' }, { minAmountOut: undefined },
      { swapQuoteId: 'other' }, { swapQuoteId: undefined },
    ]) {
      mockBackend({ ...nearBuild, swapDeposit: { ...swapDeposit, ...change } });
      await expect(executePerpsOpenFromSwap('1-mainnet', 'token', order, origin, {}))
        .rejects.toThrow('PerpsQuoteExpired');
    }
    expect(chains.ethereum.submitGasfullTransfer).not.toHaveBeenCalled();
    mockBackend({ ...nearBuild, swapDeposit });
    await executePerpsOpenFromSwap('1-mainnet', 'token', order, origin, {});
    expect(callBackendPost).toHaveBeenCalledWith('/perps/position/build',
      expect.objectContaining({ swapQuoteId: 'live-1' }), expect.anything());
    expect(callBackendPost).toHaveBeenCalledWith('/perps/position/execute',
      expect.objectContaining({ depositAmount: '20.1' }), expect.anything());
    expect(chains.ethereum.submitGasfullTransfer).toHaveBeenCalledWith(expect.objectContaining({
      amount: 14_000_000_000_000_000n,
    }));

    mockBackend({ ...nearBuild, swapDeposit: { ...swapDeposit, swapQuoteId: undefined } });
    await executePerpsOpenFromSwap('1-mainnet', 'token', { ...order, swapQuoteId: undefined }, origin, {});
    expect(chains.ethereum.submitGasfullTransfer).toHaveBeenCalledTimes(2);
  });

  /** 1Click's `/status` answer for the build's deposit address, as the real check reads it */
  function mockOneClick(
    deadline: string, change?: (quoteRequest: Record<string, unknown>) => void, onStatusRead?: NoneToVoidFunction,
  ) {
    const { assertNearIntentsDepositIntegrity: realCheck } = jest.requireActual<
      typeof import('../common/nearIntentsDeposit')
    >('../common/nearIntentsDeposit');
    jest.mocked(assertNearIntentsDepositIntegrity).mockImplementationOnce(realCheck);
    const quoteRequest: Record<string, unknown> = {
      dry: false, originAsset: 'nep141:eth.omft.near', depositType: 'ORIGIN_CHAIN',
      destinationAsset: '1cs_v1:hypercore:hip1:0x6d1e7cde53ba9467b783cb7c530ce054',
      recipient: request.address, recipientType: 'DESTINATION_CHAIN',
      refundTo: request.address, refundType: 'ORIGIN_CHAIN', deadline,
    };
    change?.(quoteRequest);
    const status = {
      status: 'PENDING_DEPOSIT',
      quoteResponse: {
        quoteRequest,
        quote: {
          depositAddress: '0xDepositAddress', amountIn: '13800000000000000', minAmountOut: '2000000000', deadline,
        },
      },
    };
    const tokens = [{ assetId: 'nep141:eth.omft.near', blockchain: 'eth' }];
    global.fetch = jest.fn((url: Parameters<typeof fetch>[0]) => Promise.resolve({
      ok: true,
      status: 200,
      json: () => {
        if (new URL(url instanceof URL ? url.href : url as string).pathname !== '/v0/status') {
          return Promise.resolve(tokens);
        }
        onStatusRead?.();
        return Promise.resolve(status);
      },
    } as Response));
  }

  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  function wasExecuted() {
    return jest.mocked(callBackendPost).mock.calls.some(([url]) => url.endsWith('/execute'));
  }

  test('to an address 1Click ties to the wallet is paid no later than 1Click honours the address', async () => {
    mockBackend();
    const deadline = new Date(Date.now() + 5_000).toISOString();
    mockOneClick(deadline);

    await executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, {});

    expect(wasExecuted()).toBe(true);
    expect(chains.ethereum.submitGasfullTransfer).toHaveBeenCalledWith(expect.objectContaining({
      toAddress: '0xDepositAddress',
      amount: 13_800_000_000_000_000n,
      providerPayment: expect.objectContaining({ expiresAt: Date.parse(deadline) }),
    }));
  });

  test('signs nothing when the review expires while 1Click answers', async () => {
    mockBackend();
    const reviewExpiresAt = Date.now() + 1_000;
    const now = jest.spyOn(Date, 'now');
    mockOneClick(new Date(reviewExpiresAt + 60_000).toISOString(), undefined, () => {
      now.mockReturnValue(reviewExpiresAt + 4_000);
    });

    try {
      await expect(executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, { reviewExpiresAt }))
        .rejects.toThrow('PerpsQuoteExpired');
    } finally {
      now.mockRestore();
    }

    expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
    expect(wasExecuted()).toBe(false);
    expect(chains.ethereum.submitGasfullTransfer).not.toHaveBeenCalled();
  });

  test('to an address 1Click does not tie to the wallet reaches neither the exchange nor the chain', async () => {
    mockBackend();
    mockOneClick(new Date(Date.now() + 60_000).toISOString(), (quoteRequest) => {
      quoteRequest.recipient = '0x2222222222222222222222222222222222222222';
    });

    await expect(executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, {}))
      .rejects.toThrow('PerpsReviewChanged');

    expect(wasExecuted()).toBe(false);
    expect(chains.ethereum.checkTransactionDraft).not.toHaveBeenCalled();
    expect(chains.ethereum.submitGasfullTransfer).not.toHaveBeenCalled();
  });

  test.each([
    ['an open', executePerpsOpenFromSwap, nearBuild],
    ['an increase', executePerpsIncreaseFromSwap, { ...nearBuild, updateLeverage: undefined }],
  ] as const)('%s is refused when 1Click guarantees less than the reviewed credit', async (_, execute, build) => {
    mockBackend(build);
    mockOneClick(new Date(Date.now() + 60_000).toISOString());

    await expect(execute('1-mainnet', 'token', nearRequest, { ...origin, reviewedAmountOut: '20.5' }, {}))
      .rejects.toThrow('PerpsReviewChanged');

    expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
    expect(chains.ethereum.submitGasfullTransfer).not.toHaveBeenCalled();
  });

  test('an order is refused when 1Click guarantees less than the exchange waits for', async () => {
    mockBackend({ ...nearBuild, swapDeposit: { ...nearBuild.swapDeposit, amountOut: '20.1' } });
    mockOneClick(new Date(Date.now() + 60_000).toISOString());

    await expect(executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, {}))
      .rejects.toThrow('PerpsReviewChanged');

    expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
  });

  test('a failed request to 1Click signs nothing, so a route order may try again', async () => {
    mockBackend();
    jest.mocked(assertNearIntentsDepositIntegrity).mockRejectedValueOnce(new Error('offline'));
    const beforeSigning = jest.fn();

    await expect(executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, { beforeSigning }))
      .rejects.toThrow('offline');

    expect(beforeSigning).not.toHaveBeenCalled();
    expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
  });

  test('an address that expires before the order is sent reaches neither the exchange nor the chain', async () => {
    mockBackend();
    jest.mocked(assertNearIntentsDepositIntegrity).mockResolvedValueOnce(Date.now() - 1);

    await expect(executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, {}))
      .rejects.toThrow('PerpsQuoteExpired');

    expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
    expect(wasExecuted()).toBe(false);
    expect(chains.ethereum.submitGasfullTransfer).not.toHaveBeenCalled();
  });

  test('an increase of an exact amount must be built for it, with no less credit and no reserved quote', async () => {
    // The order was prepared for 0.014 ETH that credit no less than 20 USDC
    const order = { ...nearRequest, originAmount: origin.reviewedAmountIn };
    const swapDeposit = { ...nearBuild.swapDeposit, amountIn: '0.014', amountOut: '20.5', minAmountOut: '20.1' };
    for (const change of [
      { minAmountOut: '19.99' }, { amountIn: '0.0139' }, { minAmountOut: undefined }, { swapQuoteId: 'live-1' },
    ]) {
      mockBackend({ ...nearBuild, updateLeverage: undefined, swapDeposit: { ...swapDeposit, ...change } });
      await expect(executePerpsIncreaseFromSwap('1-mainnet', 'token', order, origin, {}))
        .rejects.toThrow('PerpsQuoteExpired');
    }
    expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
    expect(chains.ethereum.submitGasfullTransfer).not.toHaveBeenCalled();

    mockBackend({ ...nearBuild, updateLeverage: undefined, swapDeposit });
    await executePerpsIncreaseFromSwap('1-mainnet', 'token', order, origin, {});
    expect(callBackendPost).toHaveBeenCalledWith('/perps/position/modify/build',
      expect.objectContaining({ originAmount: '0.014', depositAmount: '20' }), expect.anything());
    // The order is accepted for the least the deposit credits, and exactly the amount goes
    expect(callBackendPost).toHaveBeenCalledWith('/perps/position/execute',
      expect.objectContaining({ depositAmount: '20.1' }), expect.anything());
    expect(chains.ethereum.submitGasfullTransfer).toHaveBeenCalledWith(expect.objectContaining({
      amount: 14_000_000_000_000_000n,
    }));
  });

  test('the increase of a Futures route sends its claim with the build, and builds nothing without the proof of the '
    + 'TON wallet that owns it', async () => {
    mockBackend();
    const operation = { id: 'route-1', step: 'open' as const, attemptId: 'attempt-1' };
    const order = { ...nearRequest, originAmount: origin.reviewedAmountIn, operation };

    await expect(executePerpsIncreaseFromSwap('1-mainnet', 'token', order, origin, {
      beforeSigning: () => Promise.reject(new Error('The attempt was given up.')),
    })).rejects.toThrow();
    expect(callBackendPost).toHaveBeenCalledWith('/perps/position/modify/build',
      expect.objectContaining({ operation, historyAddress: HISTORY_ADDRESS }),
      expect.objectContaining({ authToken: 'auth-token' }));

    jest.mocked(callBackendPost).mockClear();
    jest.mocked(getBackendAuthToken).mockRejectedValue(new Error('Failed to export the private key'));
    await expect(executePerpsIncreaseFromSwap('1-mainnet', 'token', order, origin, {}))
      .rejects.toThrow('PerpsRouteOwnerUnproven');
    expect(callBackendPost).not.toHaveBeenCalled();
  });

  test('a refused execute never broadcasts the Near Intents deposit', async () => {
    jest.mocked(callBackendPost).mockImplementation((url) => {
      if (url.endsWith('/build')) return Promise.resolve(nearBuild);
      if (url.endsWith('/execute')) return Promise.reject(new ApiServerError('PerpsReviewChanged', 400));
      return Promise.resolve({});
    });
    await expect(executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, {}))
      .rejects.toThrow('PerpsReviewChanged');
    expect(chains.ethereum.submitGasfullTransfer).not.toHaveBeenCalled();
  });

  test('that the wallet could not send stops the attempt that execute queued', async () => {
    mockBackend();
    jest.mocked(chains.ethereum.submitGasfullTransfer).mockResolvedValueOnce({ error: 'InsufficientBalance' });

    expect(await executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, {}))
      .toEqual({ error: 'InsufficientBalance' });
    await settleDepositReport();

    expect(callBackendPost).toHaveBeenCalledWith('/perps/position/cancel', {
      chain: 'hyperliquid', address: request.address, ...JOURNAL, error: 'InsufficientBalance', signature: '0xcancel',
    });
  });

  test('awaiting its second factor leaves the attempt to wait for the credit', async () => {
    mockBackend();
    jest.mocked(chains.ethereum.submitGasfullTransfer).mockResolvedValueOnce({ mfaRequestHash: 'mfa-request' });

    await executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, {});
    await settleDepositReport();

    expect(callBackendPost).not.toHaveBeenCalledWith('/perps/position/cancel', expect.anything());
  });

  test('is built under the TON wallet that owns the swap history, with its proof', async () => {
    mockBackend();

    await executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, {});

    expect(getBackendAuthToken).toHaveBeenCalledWith('1-mainnet', 'token');
    expect(callBackendPost).toHaveBeenCalledWith(
      '/perps/position/build',
      expect.objectContaining({ ...nearRequest, historyAddress: HISTORY_ADDRESS, feeDiscountAddress: HISTORY_ADDRESS }),
      expect.objectContaining({ authToken: 'auth-token' }),
    );
  });

  test('is sent as a transfer that awaits the exchange and names the swap kept for it from the start', async () => {
    mockBackend();

    await executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, {});

    expect(chains.ethereum.submitGasfullTransfer).toHaveBeenCalledWith(expect.objectContaining({
      activityType: 'perps_deposit',
      activityExtra: {
        perpsDeposit: {
          swapId: 'a16d2003', depositAddress: '0xDepositAddress', source: 'nearIntents', backendSwapId: '4242',
          status: 'pending',
        },
      },
    }));
  });

  test('hands the platform the swap the backend keeps for it once the transfer is reported', async () => {
    mockBackend();

    await executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, {});
    await settleDepositReport();

    expect(callBackendPost).toHaveBeenCalledWith('/perps/position/attachTx', expect.objectContaining({
      ...JOURNAL, depositTxHash: '0xdeposit',
    }));
    expect(swapGetHistoryItem).toHaveBeenCalledWith(HISTORY_ADDRESS, '4242');
    expect(onUpdate).toHaveBeenCalledWith({
      type: 'newActivities',
      accountId: '1-mainnet',
      activities: [{
        ...swapItem, id: '4242::backend-swap', kind: 'swap', status: 'pendingTrusted', hashes: ['0xdeposit'],
      }],
    });
  });

  test('is paid as a provider payment of the Futures account, at the exact quoted amount', async () => {
    mockBackend();
    // An earlier payment of the Futures account whose broadcast outcome is unknown
    mockStored.set(`providerPayment:mainnet:${request.address}`, {
      origin: 'ethereum', proof: { txId: '0xunresolved', from: request.address, nonce: 7 },
    });
    jest.mocked(chains.ethereum.isProviderPaymentPending).mockResolvedValue(true);

    await executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, {});

    expect(chains.ethereum.submitGasfullTransfer).toHaveBeenCalledWith(expect.objectContaining({
      toAddress: '0xDepositAddress', amount: 13_800_000_000_000_000n, isAmountExact: true, noFeeCheck: true,
      providerPayment: expect.objectContaining({ address: request.address, retryHash: '0xunresolved' }),
    }));
  });

  test('on the backend transport names the exchange alone and hands the platform no swap', async () => {
    setIsBackendTransportEnabled(true);
    mockBackend();

    await executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, {});
    await settleDepositReport();

    // The perps row of the deposit follows it there, and the transport never sends the swap a transfer would await
    expect(chains.ethereum.submitGasfullTransfer).toHaveBeenCalledWith(expect.objectContaining({
      activityType: 'perps_deposit',
      activityExtra: {
        perpsDeposit: { swapId: 'a16d2003', depositAddress: '0xDepositAddress', source: 'nearIntents' },
      },
    }));
    expect(callBackendPost).toHaveBeenCalledWith('/perps/position/attachTx', expect.objectContaining({
      ...JOURNAL, depositTxHash: '0xdeposit',
    }));
    expect(swapGetHistoryItem).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'newActivities' }));
  });

  test('of an account without a TON wallet is built without a history owner and shows no swap', async () => {
    jest.mocked(fetchStoredAccount).mockResolvedValue({ byChain: {} } as any);
    mockBackend({ ...nearBuild, swapDeposit: { ...nearBuild.swapDeposit, swapId: undefined } });

    await executePerpsOpenFromSwap('1-mainnet', 'token', nearRequest, origin, {});
    await settleDepositReport();

    const [, body, options] = jest.mocked(callBackendPost).mock.calls.find(([url]) => url.endsWith('/build'))!;
    expect(body).not.toHaveProperty('historyAddress');
    expect(body).not.toHaveProperty('feeDiscountAddress');
    expect(options).not.toHaveProperty('authToken');
    expect(getBackendAuthToken).not.toHaveBeenCalled();
    expect(chains.ethereum.submitGasfullTransfer).toHaveBeenCalledWith(expect.objectContaining({
      activityExtra: {
        perpsDeposit: { swapId: 'a16d2003', depositAddress: '0xDepositAddress', source: 'nearIntents' },
      },
    }));
    expect(swapGetHistoryItem).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'newActivities' }));
  });

  test.each([
    ['relay', true], ['relay', undefined], ['nearIntents', true], ['nearIntents', undefined],
  ] as const)('reports the TON hash only to 1Click after broadcast (%s, pending %s)', async (source, isPending) => {
    mockBackend({
      ...nearBuild,
      swapDeposit: {
        ...nearBuild.swapDeposit, source, originAsset: '224235520:TON', destinationAsset: '1337:0x00',
        correlationId: '0xrequest', depositMemo: '0xorder', depositAddress: 'UQdeposit',
      },
    });
    const originalHash = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
    jest.mocked(chains.ton.checkTransactionDraft).mockResolvedValue({});
    jest.mocked(chains.ton.submitGasfullTransfer).mockResolvedValue({
      txId: 'normalized', isPending, msgHashForCexSwap: isPending ? 'normalized' : originalHash,
    });
    await executePerpsOpenFromSwap('1-mainnet', 'token', {
      ...nearRequest, fundingSource: source, from: 'ton:native', fromAddress: HISTORY_ADDRESS,
    }, { chain: 'ton', decimals: 9, reviewedAmountIn: '0.014' }, {});
    await settleDepositReport();

    const report = jest.mocked(callBackendPost).mock.calls.find(([path]) => path === '/perps/position/attachTx')?.[1];
    expect(report).toMatchObject({ ...JOURNAL, depositTxHash: 'normalized' });
    expect(report).not.toHaveProperty('relayMessageHash');
    if (source === 'nearIntents' && !isPending) expect(report).toHaveProperty('nearIntentsTxHash', originalHash);
    else expect(report).not.toHaveProperty('nearIntentsTxHash');
  });

  test('through Relay is built, executed and paid with Relay as its source', async () => {
    mockBackend({
      ...nearBuild,
      swapDeposit: {
        ...nearBuild.swapDeposit, source: 'relay', originAsset: '1:0x00', destinationAsset: '1337:0x00',
        correlationId: '0xrequest',
      },
    });

    await executePerpsOpenFromSwap('1-mainnet', 'token', { ...nearRequest, fundingSource: 'relay' }, origin, {});

    expect(callBackendPost).toHaveBeenCalledWith(
      '/perps/position/build', expect.objectContaining({ fundingSource: 'relay', from: 'ethereum:native' }),
      expect.anything(),
    );
    expect(callBackendPost).toHaveBeenCalledWith(
      '/perps/position/execute', expect.objectContaining({ fundingSource: 'relay', depositAmount: '20' }),
      expect.anything(),
    );
    expect(chains.ethereum.submitGasfullTransfer).toHaveBeenCalledWith(expect.objectContaining({
      toAddress: '0xDepositAddress',
      activityExtra: {
        perpsDeposit: {
          swapId: '0xrequest', depositAddress: '0xDepositAddress', source: 'relay', backendSwapId: '4242',
          status: 'pending',
        },
      },
    }));
  });

  test('is refused before signing when the build quoted another source than the order names', async () => {
    mockBackend();

    await expect(executePerpsOpenFromSwap('1-mainnet', 'token', { ...nearRequest, fundingSource: 'relay' }, origin, {}))
      .rejects.toThrow('PerpsReviewChanged');
    expect(signHyperliquidExchangeBuild).not.toHaveBeenCalled();
    expect(chains.ethereum.submitGasfullTransfer).not.toHaveBeenCalled();
  });
});

describe('the tokens that pay for an order', () => {
  const gram = {
    tokenId: 'ton:native', symbol: 'GRAM', name: 'Gram', decimals: 9, blockchain: 'ton', image: '', priceUsd: 0.75,
    sources: ['nearIntents'],
  };
  const usdt = {
    tokenId: 'ton:EQUSDT', symbol: 'USDT', name: 'Tether', decimals: 6, blockchain: 'ton', contract: 'EQUSDT',
    image: '', priceUsd: 1, sources: ['relay', 'nearIntents'],
  };
  const swapAsset = (chain: string, address: string | undefined, symbol: string, priceUsd: number) => ({
    tokenId: `${chain}:${address ?? 'native'}`, chain, tokenAddress: address, symbol, name: symbol, decimals: 9,
    priceUsd, isPopular: false,
  });
  const catalogue = Object.fromEntries([
    swapAsset('ton', undefined, 'GRAM', 0.75),
    swapAsset('ton', 'EQUSDT', 'USDT', 1),
    swapAsset('ton', 'EQDUST', 'DUST', 0.02),
    // No price converts a dollar budget into it
    swapAsset('ton', 'EQNOPRICE', 'NOPRICE', 0),
    // No route serves the chain
    swapAsset('solana', 'BONK', 'BONK', 0.00002),
  ].map((asset) => [asset.tokenId, asset]));
  const mnemonicAccount = { type: 'bip39', byChain: { ton: { address: 'UQ-owner' } } };
  let swapAssets: jest.SpyInstance;

  beforeEach(async () => {
    swapAssets = jest.spyOn(await import('../common/tokens'), 'getCatalogSwapAssets').mockReturnValue(catalogue);
    jest.mocked(callBackendGet).mockResolvedValue({ assets: [gram, usdt], routeChains: ['ton'] });
    jest.mocked(fetchMaybeStoredAccount).mockResolvedValue(mnemonicAccount as any);
    jest.mocked(fetchStoredAccount).mockResolvedValue(mnemonicAccount as any);
  });

  afterEach(async () => {
    swapAssets.mockRestore();
    // The list is kept for later deposits, so the other suites get one with no route
    jest.mocked(callBackendGet).mockResolvedValue({ assets: [] });
    await perpsGetDepositAssets();
  });

  test('are the tokens swap deposits take, then the other priced tokens of the chains a route serves', async () => {
    const assets = await perpsGetDepositAssets('1-mainnet');

    expect(assets.map(({ tokenId, sources }) => ({ tokenId, sources }))).toEqual([
      { tokenId: 'ton:native', sources: ['nearIntents'] },
      { tokenId: 'ton:EQUSDT', sources: ['relay', 'nearIntents'] },
      { tokenId: 'ton:EQDUST', sources: ['route'] },
    ]);
    expect(assets[2]).toMatchObject({
      symbol: 'DUST', decimals: 9, blockchain: 'ton', contract: 'EQDUST', priceUsd: 0.02, openPriceUsd: 0.02,
    });
  });

  test.each([
    ['a Ledger wallet', { type: 'ledger', byChain: { ton: { address: 'UQ-owner' } } }],
    ['a wallet with two-factor signing', { type: 'bip39', byChain: { ton: { address: 'UQ-owner', mfa: {} } } }],
  ])('leave out the tokens of a route for %s, which cannot sign the order once the swap delivered', async (
    _, account,
  ) => {
    jest.mocked(fetchMaybeStoredAccount).mockResolvedValue(account as any);
    jest.mocked(fetchStoredAccount).mockResolvedValue(account as any);

    const assets = await perpsGetDepositAssets('1-mainnet');

    expect(assets.map(({ tokenId }) => tokenId)).toEqual(['ton:native', 'ton:EQUSDT']);
    await expect(isPerpsRouteDeposit('1-mainnet', { tokenId: 'ton:EQDUST', blockchain: 'ton' })).resolves.toBe(false);
  });

  test('leave out Near Intents, and the routes that end in it, where the build cannot reach 1Click', async () => {
    mockIsNearIntentsDepositSupported = false;
    try {
      const assets = await perpsGetDepositAssets('1-mainnet');

      expect(assets.map(({ tokenId, sources }) => ({ tokenId, sources }))).toEqual([
        { tokenId: 'ton:EQUSDT', sources: ['relay'] },
      ]);
      await expect(isPerpsRouteDeposit('1-mainnet', { tokenId: 'ton:EQDUST', blockchain: 'ton' })).resolves.toBe(false);
      await expect(resolvePerpsSwapSource('ton:EQUSDT')).resolves.toBe('relay');
      await expect(resolvePerpsSwapSource('ton:native')).rejects.toThrow('PerpsUnavailable');
    } finally {
      mockIsNearIntentsDepositSupported = true;
    }
  });

  test('leave them out when no account is named and when the backend serves no route', async () => {
    await expect(perpsGetDepositAssets()).resolves.toHaveLength(2);

    jest.mocked(callBackendGet).mockResolvedValue({ assets: [gram, usdt] });
    await expect(perpsGetDepositAssets('1-mainnet')).resolves.toHaveLength(2);
    await expect(isPerpsRouteDeposit('1-mainnet', { tokenId: 'ton:EQDUST', blockchain: 'ton' })).resolves.toBe(false);
  });

  test('go through a route only when no swap deposit takes them', async () => {
    await perpsGetDepositAssets('1-mainnet');

    await expect(isPerpsRouteDeposit('1-mainnet', { tokenId: 'ton:EQDUST', blockchain: 'ton' })).resolves.toBe(true);
    await expect(isPerpsRouteDeposit('1-mainnet', { tokenId: 'ton:EQUSDT', blockchain: 'ton' })).resolves.toBe(false);
    await expect(isPerpsRouteDeposit('1-mainnet', { tokenId: 'ton:native', blockchain: 'ton' })).resolves.toBe(false);
    await expect(isPerpsRouteDeposit('1-mainnet', { tokenId: 'solana:BONK', blockchain: 'solana' }))
      .resolves.toBe(false);
  });
});

describe('a token whose swap deposit was refused', () => {
  const gram = {
    tokenId: 'ton:native', symbol: 'GRAM', name: 'Gram', decimals: 9, blockchain: 'ton', image: '',
    priceUsd: 2, sources: ['relay'],
  };
  const usdt = {
    tokenId: 'ton:EQUSDT', symbol: 'USDT', name: 'Tether USD', decimals: 6, blockchain: 'ton', image: '',
    priceUsd: 1, sources: ['nearIntents'],
  };
  const deposit = { tokenId: 'ton:EQUSDT', blockchain: 'ton' };

  beforeEach(async () => {
    jest.mocked(fetchStoredAccount).mockResolvedValue({
      type: 'bip39', byChain: { ton: { address: 'UQ-owner' } },
    } as any);
    jest.mocked(callBackendGet).mockResolvedValue({ assets: [gram, usdt], routeChains: ['ton'] });
    await perpsGetDepositAssets();
    jest.mocked(callBackendGet).mockClear();
  });

  afterAll(async () => {
    jest.mocked(callBackendGet).mockResolvedValue({ assets: [] });
    await perpsGetDepositAssets();
  });

  test('pays through a route once the backend took it off the list, however fresh the old list is', async () => {
    jest.mocked(callBackendGet).mockResolvedValue({ assets: [gram], routeChains: ['ton'] });
    await expect(isPerpsRouteDeposit('1-mainnet', deposit)).resolves.toBe(false);

    await expect(hasPerpsDepositMovedToRoute('1-mainnet', deposit)).resolves.toBe(true);
    await expect(isPerpsRouteDeposit('1-mainnet', deposit)).resolves.toBe(true);
    expect(callBackendGet).toHaveBeenCalledTimes(1);
  });

  test('does not while the list still has it or cannot be read', async () => {
    await expect(hasPerpsDepositMovedToRoute('1-mainnet', deposit)).resolves.toBe(false);

    jest.mocked(callBackendGet).mockRejectedValue(new Error('offline'));
    await expect(hasPerpsDepositMovedToRoute('1-mainnet', deposit)).resolves.toBe(false);

    // The next quote asks for the list again instead of trusting the one older than the refusal
    jest.mocked(callBackendGet).mockResolvedValue({ assets: [gram], routeChains: ['ton'] });
    await expect(isPerpsRouteDeposit('1-mainnet', deposit)).resolves.toBe(true);
  });

  test('stays on the route when a list asked for before the refusal comes after it', async () => {
    let answerOld!: (list: any) => void;
    jest.mocked(callBackendGet).mockReturnValueOnce(new Promise((resolve) => {
      answerOld = resolve;
    }));
    const old = perpsGetDepositAssets();
    jest.mocked(callBackendGet).mockResolvedValue({ assets: [gram], routeChains: ['ton'] });
    await expect(hasPerpsDepositMovedToRoute('1-mainnet', deposit)).resolves.toBe(true);

    answerOld({ assets: [gram, usdt], routeChains: ['ton'] });
    await old;
    await expect(isPerpsRouteDeposit('1-mainnet', deposit)).resolves.toBe(true);
  });
});

describe('resolvePerpsSwapSource', () => {
  const asset = {
    tokenId: 'ethereum:native', symbol: 'ETH', name: 'Ether', decimals: 18, blockchain: 'ethereum', image: '',
    priceUsd: 3000,
  };

  afterEach(async () => {
    // The list is kept for later deposits, so the other cases get one that names Near Intents alone
    jest.mocked(callBackendGet).mockResolvedValue({ assets: [{ ...asset, sources: ['nearIntents'] }] });
    await perpsGetDepositAssets();
  });

  test('takes the source the backend lists first for the token', async () => {
    jest.mocked(callBackendGet).mockResolvedValue({ assets: [{ ...asset, sources: ['relay', 'nearIntents'] }] });
    await perpsGetDepositAssets();

    await expect(resolvePerpsSwapSource('ethereum:native')).resolves.toBe('relay');
  });

  test('takes Near Intents when a Relay-first list has aged and cannot be read again', async () => {
    jest.mocked(callBackendGet).mockResolvedValue({ assets: [{ ...asset, sources: ['relay', 'nearIntents'] }] });
    await perpsGetDepositAssets();
    jest.mocked(callBackendGet).mockRejectedValue(new Error('offline'));
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + DEPOSIT_ASSETS_AGED_MS);

    try {
      await expect(resolvePerpsSwapSource('ethereum:native')).resolves.toBe('nearIntents');
    } finally {
      now.mockRestore();
    }
  });
});
