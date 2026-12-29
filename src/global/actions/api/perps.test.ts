import './perps';
import './perpsTrade';
import '../apiUpdates/perps';
import '../ui/perps';

import type {
  ApiOperation,
  ApiPerpsAccountPosition,
  ApiPerpsFill,
  ApiPerpsFundingRequirements,
  ApiPerpsMarketAsset,
  ApiPerpsMarketSection,
  ApiPerpsOperation,
  ApiPerpsQuote,
} from '../../../api/types';
import type { Account, GlobalState, PerpsTradeState } from '../../types';

import { FUTURES_TERMS_VERSION } from '../../../config';
import Deferred from '../../../util/Deferred';
import { buildPerpsMarketFixture } from '../../../../tests/helpers/perpsMarket';
import { callApi, callApiWithThrow, onApiReady } from '../../../api';
import { PERPS_BALANCE_ASSET_ID } from '../../../api/common/perps';
import { followPerpsWithdrawalStop } from '../../helpers/perpsFeedback';
import { persistPerpsSubmission } from '../../helpers/perpsSubmission';
import { addActionHandler, getGlobal, getPromiseActions, setGlobal } from '../../index';
import { INITIAL_STATE } from '../../initialState';
import {
  addPerpsReceipt, updateAccountPerps, updatePerpsMarket, updatePerpsSnapshot,
} from '../../reducers/perps';
import { selectOperationBannerKeys } from '../../selectors/operations';
import { selectPerpsAssetDescription, selectPerpsToastFeedback } from '../../selectors/perps';
import { switchAccount } from './auth';

jest.mock('./auth', () => ({ switchAccount: jest.fn() }));

jest.mock('../../index', () => ({
  addActionHandler: jest.fn(),
  getGlobal: jest.fn(),
  getPromiseActions: jest.fn(),
  setGlobal: jest.fn(),
}));

jest.mock('../../../api', () => ({
  callApi: jest.fn(),
  callApiWithThrow: jest.fn(),
  onApiReady: jest.fn(),
}));

jest.mock('../../cache', () => ({ persistCache: jest.fn() }));

jest.mock('../../helpers/perpsSubmission', () => ({
  ...jest.requireActual('../../helpers/perpsSubmission'),
  persistPerpsSubmission: jest.fn(),
}));

jest.mock('../../helpers/enclave', () => ({
  withEnclaveSessionRelease: (handler: AnyFunction) => handler,
  holdEnclaveSession: jest.fn(),
  // No other flow reads with the token, so a flow that lets go of it is the last one
  dropEnclaveSessionHold: jest.fn(() => true),
}));

type Handler = (global: GlobalState, actions: AnyLiteral, payload?: AnyLiteral) => unknown;

const ACCOUNT_ID = '0-mainnet';
const BTC_ASSET_ID = 'hyperliquid:hl:BTC';
const ETH_ASSET_ID = 'hyperliquid:hl:ETH';

const readyHandlers = (onApiReady as jest.Mock).mock.calls.map(([handler]) => handler as NoneToVoidFunction);
const updateHandlers = (addActionHandler as jest.Mock).mock.calls
  .filter(([name]) => name === 'apiUpdate').map(([, handler]) => handler as Handler);

// The handlers register on import, before `clearAllMocks` empties the calls
const handlers = new Map<string, Handler>(
  (addActionHandler as jest.Mock).mock.calls.map(([name, handler]) => [name as string, handler as Handler]),
);

let currentGlobal: GlobalState;

function getHandler(name: string): Handler {
  return handlers.get(name)!;
}

function buildActions() {
  return {
    apiUpdate: jest.fn(),
    preparePerpsTrade: jest.fn(),
    preparePerpsWithdrawal: jest.fn(),
    loadPerpsSnapshot: jest.fn(),
    loadPerpsHistory: jest.fn(),
    loadPerpsMarket: jest.fn(),
    loadPerpsMarketDetail: jest.fn(),
    loadPerpsFundingRequirements: jest.fn(),
    loadPerpsDepositAssets: jest.fn(),
    openPerpsOperation: jest.fn(),
    openFuturesPosition: jest.fn(),
    showError: jest.fn(),
    showDialog: jest.fn(),
    showToast: jest.fn(),
  };
}

function reportSubmission(actions: AnyLiteral, stage: ApiPerpsOperation['stage'] = 'trade') {
  const { calls } = (persistPerpsSubmission as jest.Mock).mock;
  const operation: ApiPerpsOperation = calls[calls.length - 1][0];
  getHandler('apiUpdate')(currentGlobal, actions, {
    type: 'perpsOperationUpdated', operation: { ...operation, stage },
  });

  return operation.id;
}

function buildOperation(operation: Partial<ApiPerpsOperation>) {
  return {
    id: 'op-1',
    accountId: ACCOUNT_ID,
    assetId: 'hyperliquid:hl:BTC',
    kind: 'open',
    state: 'running',
    stage: 'preparing',
    createdAt: 1,
    ...operation,
  } as ApiPerpsOperation;
}

function setOperations(accountId: string, operations: ApiPerpsOperation[]) {
  currentGlobal = {
    ...currentGlobal,
    currentAccountId: accountId,
    byAccountId: {
      ...currentGlobal.byAccountId,
      [accountId]: {
        ...currentGlobal.byAccountId[accountId],
        perpsOperations: Object.fromEntries(operations.map((operation) => [operation.id, operation])),
      },
    },
  };
}

function setPositionAssets(assetIds: string[]) {
  const { snapshot } = currentGlobal.byAccountId[ACCOUNT_ID].perps!;
  currentGlobal = updateAccountPerps(currentGlobal, ACCOUNT_ID, {
    snapshot: { ...snapshot!, positions: assetIds.map((assetId) => ({ assetId } as ApiPerpsAccountPosition)) },
  });
}

function setTrade(trade: Partial<PerpsTradeState>, snapshotTime = 1) {
  const global = updatePerpsSnapshot(updatePerpsMarket({
    ...INITIAL_STATE,
    isFuturesEnabled: true,
    currentAccountId: ACCOUNT_ID,
    accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { arbitrum: { address: '0x1' } } } } },
  }, buildPerpsMarketFixture([
    { id: 'hyperliquid:hl:BTC', maxLeverage: 20, tradingAvailability: { isAvailable: true } } as ApiPerpsMarketAsset,
  ])), ACCOUNT_ID, {
    ...buildPerpsMarketFixture(),
    positions: [],
    totalEquity: '0',
    totalPnl: '0',
    timestamp: snapshotTime,
    unavailableDexs: [],
    tradingAvailability: { isAvailable: true },
  });

  currentGlobal = {
    ...global,
    perps: {
      ...global.perps,
      trade: {
        id: 'trade-1',
        accountId: ACCOUNT_ID,
        step: 'password',
        kind: 'open',
        assetId: 'hyperliquid:hl:BTC',
        side: 'long',
        amount: '100',
        leverage: 2,
        ...trade,
      },
    },
  };
}

// An open position whose new amount is below its collateral, with a Near Intents token kept from an increase
function setNearReduce() {
  setTrade({
    step: 'form',
    kind: 'edit',
    amount: '50',
    currentAmount: '100',
    currentCollateral: '100',
    depositTokenId: 'ton-usdt',
  });
  currentGlobal = {
    ...currentGlobal,
    perps: {
      ...currentGlobal.perps,
      depositAssets: [{
        tokenId: 'ton-usdt', symbol: 'USDT', decimals: 6, blockchain: 'ton',
      } as NonNullable<GlobalState['perps']['depositAssets']>[number]],
    },
  };
}

function buildQuote(quote: Partial<ApiPerpsQuote> = {}) {
  return {
    id: 'quote-1',
    accountId: ACCOUNT_ID,
    assetId: 'hyperliquid:hl:BTC',
    kind: 'open', paymentAmount: '50',
    expiresAt: Date.now() + 60_000,
    ...quote,
  } as ApiPerpsQuote;
}

function setRiskDisclosureAccepted() {
  currentGlobal = {
    ...currentGlobal,
    settings: { ...currentGlobal.settings, acceptedTermsVersions: { futures: FUTURES_TERMS_VERSION } },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  (getGlobal as jest.Mock).mockImplementation(() => currentGlobal);
  (setGlobal as jest.Mock).mockImplementation((global: GlobalState) => {
    currentGlobal = global;
  });
});

describe('submitPerpsTrade', () => {
  it('reconciles an interrupted top-up after the SDK reconnects without submitting it again', async () => {
    const quote = buildQuote({
      kind: 'marginTopUp', funding: 'balance', paymentAmount: '1', side: 'long', leverage: 2,
      previousCollateral: '10', inputAmount: '11',
      marginTopUp: { address: '0x1', maxMarginAmount: '5', abstractionMode: 'unifiedAccount' },
    });
    setTrade({ kind: 'margin', amount: '11', currentCollateral: '10', quote });
    setRiskDisclosureAccepted();
    const actions = buildActions();
    actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));
    (persistPerpsSubmission as jest.Mock).mockImplementation((operation) => setOperations(ACCOUNT_ID, [operation]));
    (callApiWithThrow as jest.Mock).mockRejectedValueOnce(new Error('Worker stopped'));
    await getHandler('submitPerpsTrade')(currentGlobal, actions, { enclaveToken: 'token', quoteId: quote.id });
    const id = currentGlobal.perps.trade!.operationId!;
    const operation = currentGlobal.byAccountId[ACCOUNT_ID].perpsOperations![id];
    expect(operation.state).toBe('running');
    (callApi as jest.Mock).mockResolvedValueOnce({ ...operation, state: 'failed', stage: 'finished' });
    await getHandler('reconcilePerpsOperations')(currentGlobal, actions);
    expect(callApi).toHaveBeenCalledWith('perpsReconcileOperation', ACCOUNT_ID, operation);
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perpsOperations![id].state).toBe('failed');
    expect(callApiWithThrow).toHaveBeenCalledTimes(1);
  });

  it('requires a new margin review if the position changed at execute', async () => {
    const quote = buildQuote({
      kind: 'marginRemoval', funding: 'balance', paymentAmount: '0.000001', side: 'long', leverage: 2,
      previousCollateral: '10', inputAmount: '9.999999',
      marginTopUp: { address: '0x1', maxMarginAmount: '5', abstractionMode: 'unifiedAccount' },
    });
    setTrade({ kind: 'margin', amount: '9.999999', currentCollateral: '10', quote });
    setRiskDisclosureAccepted();
    const actions = buildActions();
    actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));
    (persistPerpsSubmission as jest.Mock).mockImplementation((operation) => setOperations(ACCOUNT_ID, [operation]));
    const result = new Deferred<ApiPerpsOperation>();
    (callApiWithThrow as jest.Mock).mockReturnValue(result.promise);
    const submission = getHandler('submitPerpsTrade')(currentGlobal, actions, {
      enclaveToken: 'token', quoteId: quote.id,
    });
    const id = reportSubmission(actions);
    expect(currentGlobal.perps.trade?.step).toBe('receipt');
    result.resolve(buildOperation({
      id, kind: 'marginRemoval', state: 'failed', stage: 'finished', error: 'PerpsReviewChanged',
    }));
    await submission;
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'review', operationId: undefined });
    expect(actions.preparePerpsTrade).toHaveBeenCalledWith({ isConfirming: true });
    expect(callApiWithThrow).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['PerpsNetworkFeeChanged', true, '100.5'], ['PerpsNetworkFeeChanged', false, '100.5'],
    ['PerpsQuoteExpired', true, '100.5'], ['PerpsQuoteExpired', false, '100.5'], ['PerpsQuoteExpired', true, '102'],
  ] as const)('requotes %s before sending (same lots: %s, price: %s)', async (error, sameSize, referencePrice) => {
    const isSwap = error === 'PerpsQuoteExpired';
    const previous = buildQuote({
      spendBudget: '100', side: 'long', leverage: 2, worstPrice: '101', orderSize: '1.98',
      funding: isSwap ? 'nearIntents' : undefined,
      estimatedCollateral: '99', networkFeeLimit: { isUsdc: !isSwap, amount: '202000' },
    });
    setTrade({ quote: previous });
    setRiskDisclosureAccepted();
    const canSubmit = isSwap && sameSize && referencePrice === '100.5';
    const refreshed = { ...previous, id: 'quote-2', referencePrice,
      worstPrice: referencePrice === '100.5' ? '101.505' : '103.02',
      orderSize: sameSize ? '1.980' : '1.97',
      estimatedCollateral: '98.8',
      networkFeeLimit: isSwap || sameSize ? previous.networkFeeLimit : { isUsdc: true, amount: '225000' } };
    (callApiWithThrow as jest.Mock).mockImplementation((method, accountId, _token, id, operationId) => {
      if (method === 'perpsPrepareOrder') return Promise.resolve(refreshed);
      return Promise.resolve(buildOperation({ id: operationId, accountId,
        ...(id === previous.id ? { state: 'failed', error } : { state: 'completed' }) }));
    });
    const actions = buildActions();
    actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));
    await getHandler('submitPerpsTrade')(currentGlobal, actions, { enclaveToken: 'token', quoteId: previous.id });
    expect(persistPerpsSubmission).toHaveBeenCalledTimes(canSubmit ? 2 : 1);
    expect(actions.showDialog).not.toHaveBeenCalled();
    if (canSubmit) {
      expect(callApiWithThrow).toHaveBeenCalledWith(
        'perpsExecuteReviewedOrder', ACCOUNT_ID, 'token', refreshed.id, expect.any(String), previous.worstPrice,
      );
    }
    expect(currentGlobal.perps.trade).toMatchObject(canSubmit ? {
      step: 'receipt', quote: { ...refreshed, worstPrice: previous.worstPrice },
    } : {
      step: 'review', quote: refreshed, reviewNotice: isSwap ? 'PerpsReviewUpdated' : 'PerpsNetworkFeeChanged',
      previousReviewSize: sameSize ? undefined : '1.98',
    });
  });

  it('keeps an order in its modal until the SDK submits it, then leaves it to its banner and toast', async () => {
    jest.useFakeTimers();
    try {
      setTrade({ quote: buildQuote({ funding: 'balance' }) });
      (persistPerpsSubmission as jest.Mock).mockImplementation((operation) => {
        setOperations(ACCOUNT_ID, [operation]);
      });
      const result = new Deferred<ApiPerpsOperation>();
      (callApiWithThrow as jest.Mock).mockReturnValue(result.promise);
      const actions = buildActions();
      actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));
      const submission = getHandler('submitPerpsTrade')(
        currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' },
      );
      const operation: ApiPerpsOperation = (persistPerpsSubmission as jest.Mock).mock.calls[0][0];

      expect(currentGlobal.perps.trade?.step).toBe('progress');
      expect(currentGlobal.perps.feedback).toBeUndefined();

      actions.apiUpdate({ type: 'perpsOperationUpdated', operation: { ...operation, stage: 'trade' } });
      expect(currentGlobal.perps.trade).toBeUndefined();
      expect(currentGlobal.perps.feedback).toBeUndefined();
      expect(selectOperationBannerKeys(currentGlobal, {}).inProgress).toBe(`perps:${operation.id}`);

      result.resolve({ ...operation, state: 'completed', stage: 'finished' });
      await submission;
      expect(currentGlobal.perps.feedback).toMatchObject({ operationId: operation.id, phase: 'done' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('reads the positions and the trade of an order that fills during its submission once', async () => {
    jest.useFakeTimers();
    try {
      setTrade({ quote: buildQuote({ funding: 'balance' }) });
      (persistPerpsSubmission as jest.Mock).mockImplementation((operation) => {
        setOperations(ACCOUNT_ID, [operation]);
      });
      const result = new Deferred<ApiPerpsOperation>();
      (callApiWithThrow as jest.Mock).mockReturnValue(result.promise);
      const actions = buildActions();
      actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));
      const submission = getHandler('submitPerpsTrade')(
        currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' },
      );
      const operation = (persistPerpsSubmission as jest.Mock).mock.calls[0][0] as ApiPerpsOperation;

      actions.apiUpdate({ type: 'perpsOperationUpdated', operation: { ...operation, stage: 'trade' } });
      result.resolve({ ...operation, state: 'completed', stage: 'finished', orderId: 1 });
      await submission;

      expect(actions.loadPerpsSnapshot).toHaveBeenCalledTimes(1);
      expect(actions.loadPerpsHistory).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ['a close', { kind: 'close', estimatedReceiveAmount: '10' }],
    ['an open paid from the wallet', { paymentAmount: '10' }],
  ] as const)('keeps %s in its modal while the SDK records it before signing', async (_, quote) => {
    setTrade({ quote: buildQuote(quote as Partial<ApiPerpsQuote>) });
    (persistPerpsSubmission as jest.Mock).mockImplementation((operation) => {
      setOperations(ACCOUNT_ID, [operation]);
    });
    const result = new Deferred<ApiPerpsOperation>();
    (callApiWithThrow as jest.Mock).mockReturnValue(result.promise);
    const actions = buildActions();
    const submission = getHandler('submitPerpsTrade')(
      currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' },
    );
    const operation: ApiPerpsOperation = (persistPerpsSubmission as jest.Mock).mock.calls[0][0];

    // The record comes before the order signs, while the order stays in its modal until the SDK submits it
    getHandler('apiUpdate')(currentGlobal, actions, {
      type: 'updateOperations', accountId: ACCOUNT_ID, operations: [{ id: operation.id, kind: 'perpsOrder' }],
    });

    expect(currentGlobal.perps.trade?.step).toBe('progress');

    result.resolve({ ...operation, state: 'completed', stage: 'finished' });
    await submission;
  });

  it('reviews an order again without closing its modal when the SDK refuses it before submitting', async () => {
    setTrade({ quote: buildQuote() });
    let hasClosed = false;
    (setGlobal as jest.Mock).mockImplementation((global: GlobalState) => {
      currentGlobal = global;
      if (!global.perps.trade) hasClosed = true;
    });
    (persistPerpsSubmission as jest.Mock).mockImplementation((operation) => {
      setOperations(ACCOUNT_ID, [operation]);
    });
    const result = new Deferred<ApiPerpsOperation>();
    (callApiWithThrow as jest.Mock).mockReturnValue(result.promise);
    const actions = buildActions();
    actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));
    const submission = getHandler('submitPerpsTrade')(
      currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' },
    );
    const operation: ApiPerpsOperation = (persistPerpsSubmission as jest.Mock).mock.calls[0][0];

    expect(currentGlobal.perps.trade?.step).toBe('progress');

    result.resolve({ ...operation, state: 'failed', error: 'PerpsReviewChanged' });
    await submission;
    expect(hasClosed).toBe(false);
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'review', operationId: undefined });
    expect(actions.preparePerpsTrade).toHaveBeenCalled();
    expect(selectOperationBannerKeys(currentGlobal, {})).toEqual({});
  });

  it('follows an order rejected after its submission in a toast without the submission update', async () => {
    jest.useFakeTimers();
    try {
      setTrade({ quote: buildQuote({ funding: 'balance' }) });
      (persistPerpsSubmission as jest.Mock).mockImplementation((operation) => {
        setOperations(ACCOUNT_ID, [operation]);
      });
      const actions = buildActions();
      actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));
      (callApiWithThrow as jest.Mock).mockImplementation((_, __, ___, ____, id: string) => Promise.resolve(
        buildOperation({ id, state: 'failed', stage: 'finished', createdAt: Date.now(), error: 'PerpsOrderRejected' }),
      ));

      await getHandler('submitPerpsTrade')(currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' });

      expect(currentGlobal.perps.trade).toBeUndefined();
      expect(currentGlobal.perps.feedback?.phase).toBe('failed');
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows a running order on its market\'s banner without moving the user, then its end in the toast', async () => {
    jest.useFakeTimers();
    try {
      setTrade({ quote: buildQuote({ funding: 'balance' }) });
      currentGlobal = {
        ...currentGlobal,
        isFuturesOpen: true,
        perps: { ...currentGlobal.perps, navigation: { screen: 'market', assetId: 'hyperliquid:hl:BTC' } },
      };
      (persistPerpsSubmission as jest.Mock).mockImplementation((operation) => {
        setOperations(ACCOUNT_ID, [operation]);
      });
      const result = new Deferred<ApiPerpsOperation>();
      (callApiWithThrow as jest.Mock).mockReturnValue(result.promise);
      const actions = buildActions();
      actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));
      const submission = getHandler('submitPerpsTrade')(
        currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' },
      );
      const id = reportSubmission(actions);
      const navigation = currentGlobal.perps.navigation;

      expect(currentGlobal.perps.feedback).toBeUndefined();
      expect(selectOperationBannerKeys(currentGlobal, { assetId: 'hyperliquid:hl:BTC' })?.inProgress)
        .toBe(`perps:${id}`);
      jest.advanceTimersByTime(10_000);
      expect(currentGlobal.perps.navigation).toBe(navigation);

      // A filled order leaves no banner saying that it is still opening, and the toast tells that it opened
      result.resolve(buildOperation({ id, state: 'completed' }));
      await submission;
      expect(selectOperationBannerKeys(currentGlobal, {})).toEqual({});
      expect(currentGlobal.perps.feedback).toMatchObject({ operationId: id, phase: 'done' });
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(['PerpsOrderRejected', 'PerpsQuoteExpired'])(
    'keeps a newer toast after an earlier %s and timer', async (error) => {
      jest.useFakeTimers();
      try {
        setTrade({ quote: buildQuote({ funding: 'balance' }) });
        const earlier = new Deferred<ApiPerpsOperation>();
        const newer = new Deferred<ApiPerpsOperation>();
        (callApiWithThrow as jest.Mock).mockReturnValueOnce(earlier.promise).mockReturnValueOnce(newer.promise);
        const actions = buildActions();
        const first = getHandler('submitPerpsTrade')(
          currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' },
        );
        const firstId = reportSubmission(actions);
        jest.advanceTimersByTime(1_000);
        setTrade({ id: 'new-trade', quote: buildQuote({ id: 'new-quote', funding: 'balance' }) });
        const second = getHandler('submitPerpsTrade')(
          currentGlobal, actions, { enclaveToken: 'token', quoteId: 'new-quote' },
        );
        const secondId = reportSubmission(actions);

        earlier.resolve(buildOperation({ id: firstId, state: 'failed', error }));
        await first;
        jest.advanceTimersByTime(9_000);
        expect(currentGlobal.perps.feedback).toBeUndefined();
        expect(currentGlobal.perps.trade).toBeUndefined();

        newer.resolve(buildOperation({ id: secondId, state: 'completed' }));
        await second;
        expect(currentGlobal.perps.feedback).toMatchObject({ operationId: secondId, phase: 'done' });
      } finally {
        jest.useRealTimers();
      }
    },
  );

  describe('an order refused as outdated after it was sent', () => {
    const OTHER_ACCOUNT_ID = '1-mainnet';

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    function sendOrder(quote: ApiPerpsQuote, trade?: Partial<PerpsTradeState>) {
      setTrade({ ...trade, quote });
      setRiskDisclosureAccepted();
      const result = new Deferred<ApiPerpsOperation>();
      (callApiWithThrow as jest.Mock).mockReturnValueOnce(result.promise);
      const actions = buildActions();
      // The app runs a dispatched action once the code that dispatched it ends
      actions.apiUpdate.mockImplementation((update) => {
        queueMicrotask(() => getHandler('apiUpdate')(currentGlobal, actions, update));
      });
      const submission = getHandler('submitPerpsTrade')(
        currentGlobal, actions, { enclaveToken: 'token', quoteId: quote.id },
      );
      const id = reportSubmission(actions);
      const buildRefusal = (error: string) => buildOperation({
        id, kind: quote.kind as ApiPerpsOperation['kind'], state: 'failed', stage: 'finished', error,
      });

      return {
        id,
        actions,
        // The SDK pushes the refusal before the call returns it
        pushRefusal: (error: string) => {
          actions.apiUpdate({ type: 'perpsOperationUpdated', operation: buildRefusal(error) });
          return Promise.resolve();
        },
        refuse: (error: string) => {
          result.resolve(buildRefusal(error));
          return submission;
        },
      };
    }

    it.each(['PerpsReviewChanged', 'PerpsPositionChanged'])(
      'returns to the review after %s, which alone tells of it', async (error) => {
        const { id, pushRefusal, refuse } = sendOrder(buildQuote({ funding: 'balance' }));
        await pushRefusal(error);
        expect(currentGlobal.perps.feedback).toBeUndefined();
        expect(selectOperationBannerKeys(currentGlobal, {})).toEqual({ inProgress: `perps:${id}` });

        await refuse(error);
        expect(currentGlobal.perps.trade).toMatchObject({ id: 'trade-1', step: 'review' });
        expect(currentGlobal.perps.feedback).toBeUndefined();
        expect(selectOperationBannerKeys(currentGlobal, {})).toEqual({});
      },
    );

    it.each(['PerpsReviewChanged', 'PerpsPositionChanged'])(
      'tells of %s in the banner of its wallet when the user has switched to another', async (error) => {
        const { id, refuse } = sendOrder(buildQuote({ funding: 'balance' }));
        currentGlobal = { ...currentGlobal, currentAccountId: OTHER_ACCOUNT_ID };
        await refuse(error);

        expect(currentGlobal.perps.trade).toBeUndefined();
        expect(selectOperationBannerKeys(currentGlobal, {})).toEqual({});

        currentGlobal = { ...currentGlobal, currentAccountId: ACCOUNT_ID };
        expect(selectOperationBannerKeys(currentGlobal, {})).toEqual({ stopped: `perps:${id}` });
      },
    );

    it.each(['PerpsReviewChanged', 'PerpsPositionChanged'])(
      'tells of %s in the toast and the banner when another form is open', async (error) => {
        const { id, refuse } = sendOrder(buildQuote({ funding: 'balance' }));
        const form = { id: 'new-trade', accountId: ACCOUNT_ID, step: 'form' } as PerpsTradeState;
        currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: form } };
        await refuse(error);

        expect(currentGlobal.perps.trade).toBe(form);
        expect(currentGlobal.perps.feedback).toMatchObject({ operationId: id, phase: 'failed' });
        expect(selectOperationBannerKeys(currentGlobal, {})).toEqual({ stopped: `perps:${id}` });
      },
    );

    it('tells in the toast of an order refused after a newer one was sent', async () => {
      const { id, refuse } = sendOrder(buildQuote({ funding: 'balance' }));
      const operations = Object.values(currentGlobal.byAccountId[ACCOUNT_ID].perpsOperations!);
      sendOrder(buildQuote({ id: 'quote-2', funding: 'balance' }), { id: 'trade-2' });
      const newer = Object.values(currentGlobal.byAccountId[ACCOUNT_ID].perpsOperations!);
      setOperations(ACCOUNT_ID, [...operations, ...newer]);
      await refuse('PerpsReviewChanged');

      expect(currentGlobal.perps.trade).toBeUndefined();
      expect(currentGlobal.perps.feedback).toMatchObject({ operationId: id, phase: 'failed' });
    });

    const sendMarginRemoval = () => sendOrder(buildQuote({
      kind: 'marginRemoval', funding: 'balance', paymentAmount: '1', side: 'long', leverage: 2,
      previousCollateral: '10', inputAmount: '9',
      marginTopUp: { address: '0x1', maxMarginAmount: '5', abstractionMode: 'unifiedAccount' },
    }), { kind: 'margin', amount: '9', currentCollateral: '10' });

    it('tells of a margin change only in the banner of its wallet when the user has switched to another', async () => {
      const { id, actions, refuse } = sendMarginRemoval();
      currentGlobal = {
        ...currentGlobal, currentAccountId: OTHER_ACCOUNT_ID, perps: { ...currentGlobal.perps, trade: undefined },
      };
      await refuse('PerpsReviewChanged');

      expect(actions.showDialog).not.toHaveBeenCalled();
      currentGlobal = { ...currentGlobal, currentAccountId: ACCOUNT_ID };
      expect(selectOperationBannerKeys(currentGlobal, {})).toEqual({ stopped: `perps:${id}` });
    });

    it.each([
      ['PerpsReviewChanged', 'PerpsReviewChanged'], ['PerpsPositionExists', 'PerpsPositionChanged'],
    ])('tells of %s of a margin change in a dialog and the banner once its receipt closed', async (error, message) => {
      const { id, actions, refuse } = sendMarginRemoval();
      currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } };
      await refuse(error);

      expect(actions.showDialog).toHaveBeenCalledWith({ message });
      expect(selectOperationBannerKeys(currentGlobal, {})).toEqual({ stopped: `perps:${id}` });
    });
  });

  it('starts a wallet-funded deposit with a card while an earlier toast is visible', async () => {
    jest.useFakeTimers();
    try {
      setTrade({ quote: buildQuote() });
      currentGlobal.perps.feedback = { accountId: ACCOUNT_ID, operationId: 'previous', phase: 'done' };
      const result = new Deferred<ApiPerpsOperation>();
      (callApiWithThrow as jest.Mock).mockReturnValue(result.promise);
      const actions = buildActions();
      const submission = getHandler('submitPerpsTrade')(
        currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' },
      );
      reportSubmission(actions);

      expect(currentGlobal.perps.feedback).toBeUndefined();
      const operation = (persistPerpsSubmission as jest.Mock).mock.calls[0][0];
      result.resolve({ ...operation, state: 'unknown' });
      await submission;
      expect(currentGlobal.perps.feedback).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('tells a partially filled close as done, read as a reduce, and then offers its banner', async () => {
    jest.useFakeTimers();
    try {
      setTrade({ kind: 'close', quote: buildQuote({ kind: 'close', funding: 'balance' }) });
      setPositionAssets([BTC_ASSET_ID]);
      const result = new Deferred<ApiPerpsOperation>();
      (callApiWithThrow as jest.Mock).mockReturnValue(result.promise);
      const actions = buildActions();
      actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));
      const submission = getHandler('submitPerpsTrade')(
        currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' },
      );
      const { id } = (persistPerpsSubmission as jest.Mock).mock.calls[0][0];
      const partial = buildOperation({
        id, kind: 'close', stage: 'trade', orderStatus: 'filled', orderId: 42, createdAt: Date.now(),
        submittedOrderSize: '1', filledSize: '0.4',
      });

      actions.apiUpdate({ type: 'perpsOperationUpdated', operation: partial });
      expect(currentGlobal.perps.feedback).toBeUndefined();
      result.resolve({ ...partial, state: 'completed', error: 'PerpsPartialFill' });
      await submission;
      // The toast reads it as a reduce, and its banner offers to close the rest once the toast has gone
      expect(currentGlobal.perps.feedback).toMatchObject({ operationId: id, phase: 'done' });
      jest.advanceTimersByTime(3_000);
      expect(currentGlobal.perps.feedback).toBeUndefined();
      expect(selectOperationBannerKeys(currentGlobal, {}).stopped).toBe(`perps:${id}`);
    } finally {
      jest.useRealTimers();
    }
  });

  it('confirms a filled close while its payout is still pending', async () => {
    jest.useFakeTimers();
    try {
      setTrade({ kind: 'close', quote: buildQuote({ kind: 'close', funding: 'balance' }) });
      const result = new Deferred<ApiPerpsOperation>();
      (callApiWithThrow as jest.Mock).mockReturnValue(result.promise);
      const actions = buildActions();
      actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));
      const submission = getHandler('submitPerpsTrade')(
        currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' },
      );
      const { id } = (persistPerpsSubmission as jest.Mock).mock.calls[0][0];
      const filled = buildOperation({
        id, kind: 'close', state: 'running', stage: 'withdrawal', orderStatus: 'filled', orderId: 42,
        submittedOrderSize: '1', filledSize: '1', createdAt: Date.now(),
      });

      actions.apiUpdate({ type: 'perpsOperationUpdated', operation: filled });
      expect(currentGlobal.perps.feedback?.phase).toBe('done');
      result.resolve({ ...filled, state: 'failed', error: 'PerpsExecutionUnknown' });
      await submission;
      expect(currentGlobal.perps.feedback?.phase).toBe('done');
      jest.advanceTimersByTime(3_000);
      expect(selectOperationBannerKeys(currentGlobal, {}).stopped).toBe(`perps:${id}`);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the banner of an outside failure beside its toast, and when the user returns to Futures', async () => {
    jest.useFakeTimers();
    try {
      setTrade({ quote: buildQuote({ funding: 'balance' }) });
      const actions = buildActions();
      actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));
      (callApiWithThrow as jest.Mock).mockImplementation(() => {
        const id = reportSubmission(actions);
        return Promise.resolve(
          buildOperation({
            id, state: 'failed', stage: 'finished', createdAt: Date.now(), error: 'PerpsOrderRejected',
          }),
        );
      });

      await getHandler('submitPerpsTrade')(currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' });

      expect(currentGlobal.perps.feedback?.phase).toBe('failed');
      const key = selectOperationBannerKeys(currentGlobal, {}).stopped;
      expect(key).toBeDefined();
      currentGlobal = { ...currentGlobal, isFuturesOpen: true };
      expect(selectOperationBannerKeys(currentGlobal, {}).stopped).toBe(key);
      // The toast tells the failure on Futures as well
      expect(selectPerpsToastFeedback(currentGlobal)?.phase).toBe('failed');
      jest.advanceTimersByTime(4_000);
      expect(selectOperationBannerKeys(currentGlobal, {}).stopped).toBe(key);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(['hidePerpsOperationBanner', 'openPerpsOperation'])(
    'puts the toast of a failure away once its banner is acted on (%s)',
    async (handlerName) => {
      setTrade({ quote: buildQuote({ funding: 'balance' }) });
      const actions = buildActions();
      actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));
      let operationId = '';
      (callApiWithThrow as jest.Mock).mockImplementation(() => {
        operationId = reportSubmission(actions);
        return Promise.resolve(
          buildOperation({
            id: operationId, state: 'failed', stage: 'finished', createdAt: Date.now(), error: 'PerpsOrderRejected',
          }),
        );
      });

      await getHandler('submitPerpsTrade')(currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' });
      expect(currentGlobal.perps.feedback?.operationId).toBe(operationId);

      const result = getHandler(handlerName)(currentGlobal, actions, { operationId }) as GlobalState | undefined;
      if (result) currentGlobal = result;

      expect(currentGlobal.perps.feedback).toBeUndefined();
    },
  );

  it.each(['withdrawal_failed', 'withdrawal_uncertain'])(
    'tells once in the toast that the withdrawal of a close stopped (%s)',
    (code) => {
      setTrade({});
      setOperations(ACCOUNT_ID, [buildOperation({
        id: 'close-1',
        kind: 'close',
        state: 'completed',
        stage: 'finished',
        error: 'PerpsWithdrawalFailed',
        filledSize: '0.002',
        orderId: 1,
        orderStatus: 'filled',
        withdrawalAmount: '20',
      })]);
      const running = { id: 'close-1', kind: 'perpsOrder', state: 'running' } as ApiOperation;
      const stopped = { ...running, state: 'needsAttention', error: { code, message: '' } } as ApiOperation;

      followPerpsWithdrawalStop(ACCOUNT_ID, [running], [stopped]);
      expect(currentGlobal.perps.feedback).toMatchObject({ operationId: 'close-1', phase: 'failed' });

      currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, feedback: undefined } };
      followPerpsWithdrawalStop(ACCOUNT_ID, [stopped], [stopped]);
      expect(currentGlobal.perps.feedback).toBeUndefined();
    },
  );

  it('tells a stop whose record comes only once stopped for an order followed under way, and no other', () => {
    setTrade({});
    currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } };
    const actions = buildActions();
    const running = buildOperation({ id: 'close-2', kind: 'close', stage: 'withdrawal', withdrawalAmount: '20' });
    const stopped = {
      id: 'close-2', kind: 'perpsOrder', state: 'needsAttention', error: { code: 'withdrawal_uncertain', message: '' },
    } as ApiOperation;

    // An order that ended before this session, whose record the app reads only now, tells nothing
    setOperations(ACCOUNT_ID, [running]);
    followPerpsWithdrawalStop(ACCOUNT_ID, [], [stopped]);
    expect(currentGlobal.perps.feedback).toBeUndefined();

    getHandler('apiUpdate')(currentGlobal, actions, { type: 'perpsOperationUpdated', operation: running });
    followPerpsWithdrawalStop(ACCOUNT_ID, [], [stopped]);
    expect(currentGlobal.perps.feedback).toMatchObject({ operationId: 'close-2', phase: 'failed' });
  });

  it('tells the stop of a withdrawal whose record comes only after the trade ended the close', () => {
    setTrade({});
    currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } };
    const actions = buildActions();
    const running = buildOperation({ id: 'close-3', kind: 'close', stage: 'trade' });
    const traded = { ...running, state: 'completed', stage: 'withdrawal', withdrawalAmount: '20' } as ApiPerpsOperation;
    const stopped = {
      id: 'close-3', kind: 'perpsOrder', state: 'needsAttention', error: { code: 'withdrawal_failed', message: '' },
    } as ApiOperation;

    setOperations(ACCOUNT_ID, [running]);
    getHandler('apiUpdate')(currentGlobal, actions, { type: 'perpsOperationUpdated', operation: running });
    getHandler('apiUpdate')(currentGlobal, actions, { type: 'perpsOperationUpdated', operation: traded });
    currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, feedback: undefined } };

    followPerpsWithdrawalStop(ACCOUNT_ID, [], [stopped]);
    expect(currentGlobal.perps.feedback).toMatchObject({ operationId: 'close-3', phase: 'failed' });
  });

  it('sends nothing when the operation could not be saved', async () => {
    setTrade({ quote: buildQuote() });
    (persistPerpsSubmission as jest.Mock).mockImplementation(() => {
      throw new Error('Could not save the operation');
    });

    await getHandler('submitPerpsTrade')(currentGlobal, buildActions(), { enclaveToken: 'token', quoteId: 'quote-1' });

    expect(callApiWithThrow).not.toHaveBeenCalled();
    expect(currentGlobal.perps.trade?.step).toBe('review');
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perpsReceipts).toEqual({});
  });

  it('saves the reviewed quote without liquidation prices in the receipt', async () => {
    setTrade({ quote: buildQuote({ liquidationPrice: '48000', estimatedLiquidationPrice: '45000' }) });
    let savedQuote: ApiPerpsQuote | undefined;
    (persistPerpsSubmission as jest.Mock).mockImplementation((operation: ApiPerpsOperation) => {
      savedQuote = getGlobal().byAccountId[ACCOUNT_ID].perpsReceipts?.[operation.id]?.quote;
    });
    (callApiWithThrow as jest.Mock).mockResolvedValue(undefined);

    await getHandler('submitPerpsTrade')(currentGlobal, buildActions(), { enclaveToken: 'token', quoteId: 'quote-1' });

    expect(savedQuote).toMatchObject({ id: 'quote-1' });
    expect(savedQuote).not.toHaveProperty('liquidationPrice');
    expect(savedQuote).not.toHaveProperty('estimatedLiquidationPrice');
  });

  it('keeps the result unknown when the worker does not answer', async () => {
    setTrade({ quote: buildQuote() });
    (persistPerpsSubmission as jest.Mock).mockImplementation(() => undefined);
    (callApiWithThrow as jest.Mock).mockResolvedValue(undefined);
    const actions = buildActions();

    await getHandler('submitPerpsTrade')(currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' });

    expect(actions.apiUpdate).toHaveBeenCalledWith({
      type: 'perpsOperationUpdated',
      operation: expect.objectContaining({ state: 'unknown', error: 'PerpsExecutionUnknown' }),
    });
    expect(currentGlobal.perps.trade?.step).toBe('receipt');
  });

  it('shows a completed toast for three seconds after a balance-funded order', async () => {
    jest.useFakeTimers();
    try {
      setTrade({ quote: buildQuote({ funding: 'balance' }) });
      const result = new Deferred<ApiPerpsOperation>();
      (callApiWithThrow as jest.Mock).mockReturnValue(result.promise);
      const actions = buildActions();
      const submission = getHandler('submitPerpsTrade')(
        currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' },
      );
      const id = reportSubmission(actions);

      expect(currentGlobal.perps.feedback).toBeUndefined();

      result.resolve(buildOperation({ id, state: 'completed' }));
      await submission;
      expect(currentGlobal.perps.feedback?.phase).toBe('done');

      jest.advanceTimersByTime(2_999);
      expect(currentGlobal.perps.feedback?.phase).toBe('done');
      jest.advanceTimersByTime(1);
      expect(currentGlobal.perps.feedback).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('reviews again after the SDK rejects an expired quote', async () => {
    setTrade({ quote: buildQuote() });
    (persistPerpsSubmission as jest.Mock).mockImplementation(() => undefined);
    (callApiWithThrow as jest.Mock).mockRejectedValue(new Error('PerpsQuoteExpired'));
    const actions = buildActions();

    await getHandler('submitPerpsTrade')(currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' });

    expect(actions.apiUpdate).toHaveBeenCalledWith({
      type: 'perpsOperationUpdated',
      operation: expect.objectContaining({ state: 'failed' }),
    });
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'review', operationId: undefined });
    expect(actions.preparePerpsTrade).toHaveBeenCalled();
  });

  it('reviews again when the SDK reports that the order changed', async () => {
    setTrade({ quote: buildQuote() });
    (persistPerpsSubmission as jest.Mock).mockImplementation(() => undefined);
    (callApiWithThrow as jest.Mock).mockImplementation((_, __, ___, ____, operationId: string) => Promise.resolve(
      buildOperation({ id: operationId, state: 'failed', error: 'PerpsReviewChanged' }),
    ));
    const actions = buildActions();

    await getHandler('submitPerpsTrade')(currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' });

    expect(currentGlobal.perps.trade).toMatchObject({ step: 'review', operationId: undefined });
    expect(actions.preparePerpsTrade).toHaveBeenCalled();
  });

  it.each(['PerpsPositionChanged', 'PerpsPositionExists'])(
    'returns to the blocked review when execution reports %s', async (error) => {
      setTrade({ quote: buildQuote(), reviewNotice: 'PerpsReviewUpdated' });
      (persistPerpsSubmission as jest.Mock).mockImplementation(() => undefined);
      (callApiWithThrow as jest.Mock).mockImplementation((_, __, ___, ____, operationId: string) => Promise.resolve(
        buildOperation({ id: operationId, state: 'failed', error }),
      ));
      const actions = buildActions();

      await getHandler('submitPerpsTrade')(currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' });

      expect(currentGlobal.perps.trade).toMatchObject({
        step: 'review', error: 'PerpsPositionChanged', quote: { id: 'quote-1' },
      });
      expect(currentGlobal.perps.trade?.reviewNotice).toBeUndefined();
      expect(actions.preparePerpsTrade).not.toHaveBeenCalled();
    },
  );

  it('opens the status when the exchange rejects the order after the receipt replaced the progress', async () => {
    setTrade({ quote: buildQuote({ kind: 'leverage' }) });
    (persistPerpsSubmission as jest.Mock).mockImplementation(() => undefined);
    const reason = '[HL_EXCHANGE_ERROR] Invalid nonce: duplicate nonce 1795355339367';
    (callApiWithThrow as jest.Mock).mockImplementation((...args: unknown[]) => {
      currentGlobal = {
        ...currentGlobal,
        perps: {
          ...currentGlobal.perps,
          trade: { ...currentGlobal.perps.trade!, step: 'receipt' },
        },
      };
      return Promise.resolve(buildOperation({
        id: args[4] as string, kind: 'leverage', state: 'failed', stage: 'finished', error: reason,
      }));
    });
    const actions = { ...buildActions(), showDialog: jest.fn() };

    await getHandler('submitPerpsTrade')(currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' });

    expect(currentGlobal.perps.trade).toMatchObject({ step: 'status' });
    expect(actions.showDialog).not.toHaveBeenCalled();
  });

  it('tells about a rejected order when the trade is already closed', async () => {
    setTrade({ quote: buildQuote({ kind: 'leverage' }) });
    (persistPerpsSubmission as jest.Mock).mockImplementation(() => undefined);
    (callApiWithThrow as jest.Mock).mockImplementation((...args: unknown[]) => {
      currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } };
      return Promise.resolve(buildOperation({
        id: args[4] as string,
        kind: 'leverage',
        state: 'failed',
        error: '[HL_EXCHANGE_ERROR] Invalid nonce: duplicate nonce 1795355339367',
      }));
    });
    const actions = { ...buildActions(), showDialog: jest.fn() };

    await getHandler('submitPerpsTrade')(currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' });

    expect(actions.showDialog).toHaveBeenCalledWith({ message: 'PerpsOrderRejected' });
  });

  it('never submits a quote that expired while the password was typed', async () => {
    setTrade({ quote: buildQuote({ expiresAt: Date.now() - 1 }) });
    const actions = buildActions();

    await getHandler('submitPerpsTrade')(currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' });

    expect(persistPerpsSubmission).not.toHaveBeenCalled();
    expect(callApiWithThrow).not.toHaveBeenCalled();
    expect(actions.preparePerpsTrade).toHaveBeenCalledWith({ isConfirming: true });
  });

  it('never submits a new quote with the authorization of an earlier review', async () => {
    setTrade({ quote: buildQuote({ id: 'quote-2' }) });
    (callApiWithThrow as jest.Mock).mockResolvedValue(buildOperation({}));

    await getHandler('submitPerpsTrade')(currentGlobal, buildActions(), { enclaveToken: 'token', quoteId: 'quote-1' });

    expect(persistPerpsSubmission).not.toHaveBeenCalled();
    expect(callApiWithThrow).not.toHaveBeenCalled();
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'password', quote: { id: 'quote-2' } });
  });

  it('never submits a close to the wallet beside an order of unknown outcome elsewhere', async () => {
    setTrade({ kind: 'close', withdrawToWallet: true, quote: buildQuote({ kind: 'close', withdrawToWallet: true }) });
    setOperations(ACCOUNT_ID, [
      buildOperation({ assetId: 'hyperliquid:hl:ETH', stage: 'trade', canCloseOtherMarkets: true }),
    ]);

    await getHandler('submitPerpsTrade')(currentGlobal, buildActions(), { enclaveToken: 'token', quoteId: 'quote-1' });

    expect(callApiWithThrow).not.toHaveBeenCalled();
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'review', error: 'PerpsOperationPending' });
  });
});

describe('submitFuturesRouteOrder', () => {
  const routeQuote = { routeId: 'route-1', expiresAt: Date.now() + 120_000, spendAmount: '19.5' };

  function setRouteReview(quote: Partial<ApiPerpsQuote> = {}) {
    const reviewed = buildQuote({
      side: 'long', leverage: 2, markPrice: '100000', referencePrice: '100500', slippage: 0.02,
      route: { tokenId: 'ton:EQDUST', symbol: 'DUST', decimals: 9, amountIn: '1000', quote: routeQuote },
      ...quote,
    } as Partial<ApiPerpsQuote>);
    setTrade({ quote: reviewed, depositTokenId: 'ton:EQDUST' });
    setRiskDisclosureAccepted();
    return reviewed;
  }

  function buildRouteActions() {
    return { ...buildActions(), releaseEnclaveSession: jest.fn() };
  }

  it('starts the reviewed swap with its order, keeps the authorization and closes the trade', async () => {
    const quote = setRouteReview();
    const actions = buildRouteActions();
    (callApiWithThrow as jest.Mock).mockResolvedValue({ id: 'operation-1' });

    await getHandler('submitFuturesRouteOrder')(currentGlobal, actions, { enclaveToken: 'token', quoteId: quote.id });

    expect(callApiWithThrow).toHaveBeenCalledTimes(1);
    expect(callApiWithThrow).toHaveBeenCalledWith('futuresRouteOrderStart', ACCOUNT_ID, 'token', routeQuote, {
      kind: 'open', assetId: BTC_ASSET_ID, side: 'long', leverage: 2, price: '100500', slippage: 0.02,
    });
    expect(currentGlobal.perps.trade).toBeUndefined();
    // The order is signed once the swap delivered, with the authorization the SDK kept
    expect(actions.releaseEnclaveSession).not.toHaveBeenCalled();
  });

  it('holds the order to the least its deposit credits, as the review showed it', async () => {
    // At the least delivery of the swap the deposit credits 13.57 USDC
    const minimum = {
      amountIn: '18.5', depositAmount: '13.57', orderSize: '0.00025', notional: '25', collateral: '12.5',
    };
    const quote = setRouteReview({
      route: { tokenId: 'ton:EQDUST', symbol: 'DUST', decimals: 9, amountIn: '1000', quote: routeQuote, minimum },
    } as Partial<ApiPerpsQuote>);
    (callApiWithThrow as jest.Mock).mockResolvedValue({ id: 'operation-1' });

    await getHandler('submitFuturesRouteOrder')(
      currentGlobal, buildRouteActions(), { enclaveToken: 'token', quoteId: quote.id },
    );

    expect(callApiWithThrow).toHaveBeenCalledWith('futuresRouteOrderStart', ACCOUNT_ID, 'token', routeQuote,
      expect.objectContaining({ kind: 'open', minAmount: '13.57', orderSize: '0.00025' }));
  });

  it('starts an increase of the open position as one, with the side and the leverage of the position', async () => {
    const minimum = { amountIn: '18.5', depositAmount: '13.5', notional: '1135', collateral: '113.5' };
    const quote = setRouteReview({
      kind: 'increase', side: 'short', leverage: 10, previousCollateral: '100', previousSize: '0.01',
      route: { tokenId: 'ton:EQDUST', symbol: 'DUST', decimals: 9, amountIn: '1000', quote: routeQuote, minimum },
    } as Partial<ApiPerpsQuote>);
    setTrade({ kind: 'edit', quote, depositTokenId: 'ton:EQDUST' });
    (callApiWithThrow as jest.Mock).mockResolvedValue({ id: 'operation-1' });

    await getHandler('submitFuturesRouteOrder')(
      currentGlobal, buildRouteActions(), { enclaveToken: 'token', quoteId: quote.id },
    );

    expect(callApiWithThrow).toHaveBeenCalledWith('futuresRouteOrderStart', ACCOUNT_ID, 'token', routeQuote, {
      kind: 'increase', assetId: BTC_ASSET_ID, side: 'short', leverage: 10, price: '100500', minAmount: '13.5',
      previousCollateral: '100', previousSize: '0.01', slippage: 0.02,
    });
    expect(currentGlobal.perps.trade).toBeUndefined();
  });

  it('starts nothing for a change of a position that no route pays for', async () => {
    const quote = setRouteReview({ kind: 'reduce' });
    setTrade({ kind: 'edit', quote, depositTokenId: 'ton:EQDUST' });
    const actions = buildRouteActions();

    await getHandler('submitFuturesRouteOrder')(currentGlobal, actions, { enclaveToken: 'token', quoteId: quote.id });

    expect(callApiWithThrow).not.toHaveBeenCalled();
    expect(actions.releaseEnclaveSession).toHaveBeenCalledWith({ enclaveToken: 'token' });
  });

  it('goes back to the review with the reason, and gives the authorization back, when the start fails', async () => {
    const quote = setRouteReview();
    const actions = buildRouteActions();
    (callApiWithThrow as jest.Mock).mockRejectedValue(new Error('PerpsReviewChanged'));

    await getHandler('submitFuturesRouteOrder')(currentGlobal, actions, { enclaveToken: 'token', quoteId: quote.id });

    expect(currentGlobal.perps.trade).toMatchObject({ step: 'review', error: 'PerpsReviewChanged' });
    expect(currentGlobal.perps.trade!.isPreparing).toBeUndefined();
    expect(actions.releaseEnclaveSession).toHaveBeenCalledWith({ enclaveToken: 'token' });
  });

  it('starts nothing for another quote than the one on screen, and for a quote of no route', async () => {
    const quote = setRouteReview();
    const actions = buildRouteActions();

    await getHandler('submitFuturesRouteOrder')(currentGlobal, actions, { enclaveToken: 'token', quoteId: 'other' });
    setRouteReview({ route: undefined });
    await getHandler('submitFuturesRouteOrder')(currentGlobal, actions, { enclaveToken: 'token', quoteId: quote.id });

    expect(callApiWithThrow).not.toHaveBeenCalled();
    expect(actions.releaseEnclaveSession).toHaveBeenCalledTimes(2);
    expect(currentGlobal.perps.trade!.step).toBe('password');
  });

  it('reviews an expired quote again instead of starting it', async () => {
    const quote = setRouteReview({ expiresAt: Date.now() - 1 });
    const actions = buildRouteActions();

    await getHandler('submitFuturesRouteOrder')(currentGlobal, actions, { enclaveToken: 'token', quoteId: quote.id });

    expect(callApiWithThrow).not.toHaveBeenCalled();
    expect(currentGlobal.perps.trade!.step).toBe('review');
    expect(actions.preparePerpsTrade).toHaveBeenCalledWith({ isConfirming: true });
    expect(actions.releaseEnclaveSession).toHaveBeenCalledWith({ enclaveToken: 'token' });
  });
});

describe('loadPerpsDepositAssets', () => {
  it('asks for the tokens that pay for an order of the account that trades', async () => {
    setTrade({ step: 'form' });
    (callApi as jest.Mock).mockResolvedValue([]);

    await getHandler('loadPerpsDepositAssets')(currentGlobal, buildActions());

    expect(callApi).toHaveBeenCalledWith('perpsGetDepositAssets', ACCOUNT_ID);
  });
});

describe('preparePerpsTrade', () => {
  it('validates the budget while typing and keeps a later minimum refusal on the form', async () => {
    setTrade({ step: 'form' });
    const reply = new Deferred<ApiPerpsQuote>();
    (callApiWithThrow as jest.Mock).mockResolvedValueOnce(buildQuote({ id: '' })).mockReturnValueOnce(reply.promise);

    const actions = buildActions();
    await getHandler('loadPerpsTradePreview')(currentGlobal, actions);
    expect(callApiWithThrow).toHaveBeenCalledWith(
      'perpsPreviewOpen', ACCOUNT_ID, expect.objectContaining({ amountIncludesFees: true }),
    );

    const preparing = getHandler('preparePerpsTrade')(currentGlobal, actions);
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'form', isPreparing: true });
    expect(currentGlobal.perps.trade?.quote).toBeUndefined();
    reply.reject(Object.assign(new Error('PerpsAmountTooSmall'), { minimumAmount: '11.19' }));
    await preparing;
    expect(currentGlobal.perps.trade).toMatchObject({
      step: 'form', error: 'PerpsAmountTooSmall', errorDetails: { minimumAmount: '11.19' },
    });
    expect(currentGlobal.perps.trade?.isPreparing).toBeUndefined();
  });

  it('keeps the Review error when an earlier display quote arrives', async () => {
    setTrade({ step: 'form', kind: 'edit', currentAmount: '40', currentCollateral: '40' });
    const reply = new Deferred<ApiPerpsQuote>();
    (callApiWithThrow as jest.Mock).mockReturnValueOnce(reply.promise)
      .mockRejectedValueOnce(new Error('PerpsPositionExists'));

    const actions = buildActions();
    const loading = getHandler('loadPerpsTradePreview')(currentGlobal, actions);
    await getHandler('preparePerpsTrade')(currentGlobal, actions);
    reply.resolve(buildQuote());
    await loading;

    expect(currentGlobal.perps.trade).toMatchObject({ step: 'form', error: 'PerpsPositionExists' });
    expect(currentGlobal.perps.trade?.isPreviewLoading).toBeUndefined();
  });

  it.each(['quote', 'trade', 'screen', 'wallet', 'position error', 'fresh quote'])(
    'ignores an expiry callback after the %s changed', async (change) => {
      setTrade({
        step: change === 'screen' ? 'password' : 'review',
        error: change === 'position error' ? 'PerpsPositionChanged' : undefined,
        quote: buildQuote({ expiresAt: change === 'fresh quote' ? Date.now() + 60_000 : Date.now() - 1 }),
      });
      if (change === 'wallet') currentGlobal = { ...currentGlobal, currentAccountId: '1-mainnet' };
      (callApiWithThrow as jest.Mock).mockResolvedValue(buildQuote({ id: 'quote-2' }));

      await getHandler('preparePerpsTrade')(currentGlobal, buildActions(), {
        tradeId: change === 'trade' ? 'old-trade' : 'trade-1',
        quoteId: change === 'quote' ? 'old-quote' : 'quote-1',
      });

      expect(currentGlobal.perps.trade?.quote?.id).toBe('quote-1');
      expect(callApiWithThrow).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['wallet', { accountId: '1-mainnet' }],
    ['asset', { assetId: 'hyperliquid:hl:ETH' }],
    ['kind', { kind: 'reduce' }],
    ['existence', { previousSize: undefined }],
    ['size', { previousSize: '2' }],
    ['side', { side: 'short' }],
    ['leverage', { previousLeverage: 3 }],
    ['margin mode', { isCross: true }],
    ['unchanged result', { kind: 'unchanged' }],
  ] as const)('blocks a reviewed position whose %s changed without replacing its values', async (_, change) => {
    setTrade({
      step: 'review',
      kind: 'edit',
      quote: buildQuote({ kind: 'increase', side: 'long', previousSize: '1', previousLeverage: 2, isCross: false }),
    });
    (callApiWithThrow as jest.Mock).mockResolvedValue(buildQuote({
      id: 'quote-2', kind: 'increase', side: 'long', previousSize: '1', previousLeverage: 2, isCross: false, ...change,
    }));

    await getHandler('preparePerpsTrade')(currentGlobal, buildActions());

    expect(currentGlobal.perps.trade).toMatchObject({
      step: 'review', error: 'PerpsPositionChanged', quote: { id: 'quote-1' },
    });
    expect(currentGlobal.perps.trade?.reviewNotice).toBeUndefined();
  });

  it('keeps only the new quote when the payment token price changes while opening Review', async () => {
    const asset = {
      tokenId: 'ton:native', symbol: 'GRAM', name: 'Gram', decimals: 9, blockchain: 'ton', image: '', priceUsd: 0.75,
      sources: ['relay' as const, 'nearIntents' as const],
    };
    setTrade({ step: 'form', depositTokenId: asset.tokenId });
    currentGlobal = {
      ...currentGlobal,
      perps: { ...currentGlobal.perps, depositAssets: [asset] },
    };
    const actions = buildActions();
    actions.preparePerpsTrade.mockImplementation(() => getHandler('preparePerpsTrade')(currentGlobal, actions));
    const reply = new Deferred<ApiPerpsQuote>();
    (callApiWithThrow as jest.Mock)
      .mockReturnValueOnce(reply.promise)
      .mockResolvedValue(buildQuote({ id: 'quote-2' }));
    (callApi as jest.Mock).mockResolvedValueOnce([{ ...asset, priceUsd: 0.76 }]);

    const first = getHandler('preparePerpsTrade')(currentGlobal, actions);
    await getHandler('loadPerpsDepositAssets')(currentGlobal, actions);
    reply.resolve(buildQuote());
    await first;

    expect(callApiWithThrow).toHaveBeenLastCalledWith(
      'perpsPrepareOrder', ACCOUNT_ID,
      expect.objectContaining({ depositFrom: expect.objectContaining({ symbol: 'GRAM', priceUsd: 0.76 }) }),
    );
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'review', quote: { id: 'quote-2' } });

    // Removing the token must not let a refresh switch the reviewed payment to USDC
    (callApi as jest.Mock).mockResolvedValueOnce([]);
    await getHandler('loadPerpsDepositAssets')(currentGlobal, {
      ...actions,
      setPerpsTradeStep(payload: AnyLiteral) {
        currentGlobal = getHandler('setPerpsTradeStep')(currentGlobal, actions, payload) as GlobalState;
      },
    });
    expect(currentGlobal.perps.trade?.step).toBe('form');
    expect(currentGlobal.perps.trade?.quote).toBeUndefined();
  });

  it('opens the review of a reduce after a Near Intents token was picked for an increase', async () => {
    setNearReduce();
    (callApiWithThrow as jest.Mock).mockResolvedValue(buildQuote({ id: 'quote-2', kind: 'reduce' }));

    await getHandler('preparePerpsTrade')(currentGlobal, buildActions());

    expect(callApiWithThrow).toHaveBeenCalledWith(
      'perpsPrepareOrder', ACCOUNT_ID, expect.not.objectContaining({ depositFrom: expect.anything() }),
    );
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'review', quote: { id: 'quote-2' } });
  });

  it('does not replace the reviewed change with a change of another kind', async () => {
    setTrade({ step: 'review', kind: 'edit', quote: buildQuote({ kind: 'increase' }) });
    (callApiWithThrow as jest.Mock).mockResolvedValue(buildQuote({ id: 'quote-2', kind: 'reduce' }));

    await getHandler('preparePerpsTrade')(currentGlobal, buildActions());

    expect(currentGlobal.perps.trade).toMatchObject({ error: 'PerpsPositionChanged', quote: { id: 'quote-1' } });
  });

  it.each(['confirm', 'read risks'])('discards a late background quote once the user chooses to %s', async (action) => {
    const quote = buildQuote({ spendBudget: '50', orderSize: '1', networkFeeLimit: { isUsdc: true, amount: '101' } });
    setTrade({ step: 'review', quote });
    setRiskDisclosureAccepted();
    const reply = new Deferred<ApiPerpsQuote>();
    (callApiWithThrow as jest.Mock).mockReturnValue(reply.promise);
    const actions = buildActions();
    const trigger = { tradeId: currentGlobal.perps.trade!.id, quoteId: quote.id };
    const refresh = getHandler('preparePerpsTrade')(currentGlobal, actions, trigger);
    await getHandler('preparePerpsTrade')(currentGlobal, actions, trigger);
    expect(callApiWithThrow).toHaveBeenCalledTimes(1);
    expect(currentGlobal.perps.trade?.isPreparing).toBeUndefined();
    getHandler(action === 'confirm' ? 'confirmPerpsTrade' : 'pausePerpsReviewRefresh')(
      currentGlobal, actions, { quoteId: quote.id },
    );
    reply.resolve({ ...quote, id: 'quote-2' });
    await refresh;
    expect(currentGlobal.perps.trade).toMatchObject({
      step: action === 'confirm' ? 'password' : 'review', quote: { id: quote.id },
    });
    expect(actions.showDialog).not.toHaveBeenCalled();
  });

  it('confirms an expired quote after risk disclosure while the discarded refresh is still pending', async () => {
    const quote = buildQuote({ spendBudget: '50', orderSize: '1', worstPrice: '101', expiresAt: Date.now() - 1 });
    setTrade({ step: 'review', quote });
    const late = new Deferred<ApiPerpsQuote>();
    (callApiWithThrow as jest.Mock).mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({ ...quote, id: 'confirmed', expiresAt: Date.now() + 60_000 });
    const actions = buildActions();
    const trigger = { tradeId: currentGlobal.perps.trade!.id, quoteId: quote.id };
    const refresh = getHandler('preparePerpsTrade')(currentGlobal, actions, trigger);
    getHandler('pausePerpsReviewRefresh')(currentGlobal, actions, { quoteId: quote.id });
    setRiskDisclosureAccepted();
    getHandler('confirmPerpsTrade')(currentGlobal, actions, { quoteId: quote.id });

    late.resolve({ ...quote, id: 'discarded', expiresAt: Date.now() + 60_000 });
    await refresh;
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'password', quote: { id: 'confirmed' } });
  });

  it('keeps the higher fee visible when a refreshed price restores the original lot size', async () => {
    const quote = buildQuote({ spendBudget: '50', orderSize: '1', networkFeeLimit: { isUsdc: true, amount: '101' } });
    setTrade({ step: 'review', quote });
    const actions = buildActions();
    for (const [orderSize, fee, notice] of [
      ['0.99', '0.00012', 'PerpsNetworkFeeChanged'],
      ['0.99', '0.000101', 'PerpsReviewUpdated'],
      ['1.00', '0.000115', 'PerpsNetworkFeeChanged'],
      ['1', '0.0001', undefined],
      ['1', '0.00011', 'PerpsNetworkFeeChanged'],
    ] as const) {
      const previous = currentGlobal.perps.trade!;
      (callApiWithThrow as jest.Mock).mockResolvedValueOnce({
        ...quote, id: `quote-${fee}`, orderSize, estimatedNetworkFeeUsdc: fee,
        networkFeeLimit: { isUsdc: true, amount: '122' },
      });
      const trigger = { tradeId: previous.id, quoteId: previous.quote!.id };
      await getHandler('preparePerpsTrade')(currentGlobal, actions, trigger);
      expect(currentGlobal.perps.trade?.reviewNotice).toBe(notice);
      expect(currentGlobal.perps.trade?.previousReviewSize).toBe(orderSize === '0.99' ? '1' : undefined);
    }
  });

  it('asks to review an updated swap only when its lot size changes', async () => {
    const quote = buildQuote({ spendBudget: '15', funding: 'nearIntents', inputAmount: '13.58', orderSize: '0.47' });
    setTrade({ step: 'review', quote });
    const actions = buildActions();
    for (const [size, margin, notice] of [
      ['0.48', '13.58', undefined], ['0.480', '13.57', undefined],
      ['0.46', '13.2', 'PerpsReviewUpdated'], ['0.48', '13.58', undefined],
    ]) {
      const previous = currentGlobal.perps.trade!;
      const refreshed = { ...quote, id: `refreshed-${margin}-${size}`, orderSize: size, inputAmount: margin };
      (callApiWithThrow as jest.Mock).mockResolvedValueOnce(refreshed);
      const trigger = { tradeId: previous.id, quoteId: previous.quote!.id };
      await getHandler('preparePerpsTrade')(currentGlobal, actions, trigger);
      expect(currentGlobal.perps.trade?.quote?.id).toBe(refreshed.id);
      expect(currentGlobal.perps.trade?.reviewNotice).toBe(notice);
      expect(currentGlobal.perps.trade?.previousReviewSize).toBe(notice ? '0.480' : undefined);
    }
  });

  it.each([
    ['1', { step: 'password', quote: { id: 'quote-2' } }],
    ['0.9', { step: 'review', quote: { id: 'quote-2' }, reviewNotice: 'PerpsReviewUpdated' }],
    [undefined, { step: 'review', quote: { id: 'quote-1' }, error: 'PerpsUnavailable' }],
  ] as const)(
    'uses the pending refresh for Confirm after quote expiry (new size: %s)', async (orderSize, expected) => {
      const quote = buildQuote({ spendBudget: '50', side: 'long', orderSize: '1', worstPrice: '101' });
      setTrade({ step: 'review', quote });
      setRiskDisclosureAccepted();
      const reply = new Deferred<ApiPerpsQuote>();
      (callApiWithThrow as jest.Mock).mockReturnValue(reply.promise);
      const actions = buildActions();
      const trigger = { tradeId: currentGlobal.perps.trade!.id, quoteId: quote.id };
      const refresh = getHandler('preparePerpsTrade')(currentGlobal, actions, trigger);
      const clock = jest.spyOn(Date, 'now').mockReturnValue(quote.expiresAt);
      try {
        getHandler('preparePerpsTrade')(currentGlobal, actions, trigger);
        expect(currentGlobal.perps.trade?.isPreparing).toBeUndefined();
        getHandler('confirmPerpsTrade')(currentGlobal, actions, { quoteId: quote.id });
        getHandler('confirmPerpsTrade')(currentGlobal, actions, { quoteId: quote.id });
        expect(currentGlobal.perps.trade).toMatchObject({ step: 'review', isPreparing: true });
        if (orderSize) reply.resolve({ ...quote, id: 'quote-2', orderSize, expiresAt: Date.now() + 60_000 });
        else reply.reject(new Error('PerpsUnavailable'));
        await refresh;
        expect(callApiWithThrow).toHaveBeenCalledTimes(1);
        expect(currentGlobal.perps.trade?.isPreparing).toBeUndefined();
        expect(currentGlobal.perps.trade).toMatchObject(expected);
      } finally {
        clock.mockRestore();
      }
    },
  );

  it('tells that the review changed once the new quote arrives', async () => {
    setTrade({ step: 'review', kind: 'edit', quote: buildQuote({ kind: 'increase', previousSize: '1' }) });
    (callApiWithThrow as jest.Mock).mockResolvedValue(buildQuote({
      id: 'quote-2', kind: 'increase', previousSize: '1.0', markPrice: '101', notional: '202',
    }));

    const actions = buildActions();

    await getHandler('preparePerpsTrade')(currentGlobal, actions);

    expect(currentGlobal.perps.trade).toMatchObject({
      step: 'review', reviewNotice: 'PerpsReviewUpdated', quote: { id: 'quote-2', markPrice: '101', notional: '202' },
    });
    expect(currentGlobal.perps.trade?.error).toBeUndefined();
    expect(actions.showDialog).not.toHaveBeenCalled();
  });

  it('says in a dialog why a confirmation brought the Review screen back with new prices', async () => {
    setTrade({ step: 'review', quote: buildQuote() });
    (callApiWithThrow as jest.Mock).mockResolvedValue(buildQuote({ id: 'quote-2', markPrice: '101' }));
    const actions = buildActions();

    await getHandler('preparePerpsTrade')(currentGlobal, actions, { isConfirming: true });

    expect(currentGlobal.perps.trade).toMatchObject({ step: 'review', reviewNotice: 'PerpsReviewUpdated' });
    expect(actions.showDialog).toHaveBeenCalledWith({
      title: '$perps_review_updated_title', message: '$perps_review_updated_message',
    });
  });

  it.each(['PerpsPositionChanged', 'PerpsPositionExists'])(
    'shows a position notice after %s instead of claiming that prices updated', async (error) => {
      setTrade({ step: 'review', quote: buildQuote(), reviewNotice: 'PerpsReviewUpdated' });
      (callApiWithThrow as jest.Mock).mockRejectedValue(new Error(error));

      await getHandler('preparePerpsTrade')(currentGlobal, buildActions());

      expect(currentGlobal.perps.trade).toMatchObject({ error: 'PerpsPositionChanged', quote: { id: 'quote-1' } });
      expect(currentGlobal.perps.trade?.reviewNotice).toBeUndefined();
    },
  );

  it('drops the quote of the previous amount and lets the user review again', async () => {
    setTrade({ step: 'form' });
    const reply = new Deferred<ApiPerpsQuote>();
    (callApiWithThrow as jest.Mock).mockReturnValue(reply.promise);

    const preparing = getHandler('preparePerpsTrade')(currentGlobal, buildActions());
    currentGlobal = getHandler('setPerpsTradeStep')(currentGlobal, buildActions(), { step: 'form' }) as GlobalState;
    expect(currentGlobal.perps.trade?.isPreparing).toBeUndefined();
    currentGlobal = getHandler('setPerpsTradeAmount')(currentGlobal, buildActions(), { amount: '1000' }) as GlobalState;
    reply.resolve(buildQuote());
    await preparing;

    expect(currentGlobal.perps.trade).toMatchObject({ step: 'form', amount: '1000' });
    expect(currentGlobal.perps.trade?.quote).toBeUndefined();
    expect(currentGlobal.perps.trade?.isPreparing).toBeUndefined();
  });

  it.each([
    ['the form, after a refresh of the Review screen', 'review', 'form'],
    ['the wallet list', 'form', 'selectAccount'],
  ] as const)('leaves the user on %s when the quote arrives', async (_, step, nextStep) => {
    setTrade({ step, quote: buildQuote() });
    const reply = new Deferred<ApiPerpsQuote>();
    (callApiWithThrow as jest.Mock).mockReturnValue(reply.promise);

    const preparing = getHandler('preparePerpsTrade')(currentGlobal, buildActions());
    currentGlobal = getHandler('setPerpsTradeStep')(currentGlobal, buildActions(), { step: nextStep }) as GlobalState;
    reply.resolve(buildQuote({ id: 'quote-2' }));
    await preparing;

    expect(currentGlobal.perps.trade?.step).toBe(nextStep);
    expect(currentGlobal.perps.trade?.quote).toBeUndefined();
    expect(currentGlobal.perps.trade?.isPreparing).toBeUndefined();
  });

  it.each([
    ['form', false], ['form', true], ['wallet', false], ['wallet', true],
  ] as const)('drops a late refresh on another %s, including failure %s', async (destination, hasFailed) => {
    setTrade({ step: 'review', quote: buildQuote() });
    const reply = new Deferred<ApiPerpsQuote>();
    (callApiWithThrow as jest.Mock).mockReturnValue(reply.promise);

    const preparing = getHandler('preparePerpsTrade')(currentGlobal, buildActions());
    currentGlobal = destination === 'wallet'
      ? { ...currentGlobal, currentAccountId: '1-mainnet' }
      : { ...currentGlobal, perps: { ...currentGlobal.perps, trade: { ...currentGlobal.perps.trade!, step: 'form' } } };
    if (hasFailed) {
      reply.reject(new Error('PerpsPositionChanged'));
    } else {
      reply.resolve(buildQuote({ id: 'quote-2', side: 'short' }));
    }
    await preparing;

    expect(currentGlobal.perps.trade?.quote?.id).toBe('quote-1');
    expect(currentGlobal.perps.trade?.error).toBeUndefined();
    expect(currentGlobal.perps.trade?.isPreparing).toBeUndefined();
  });

  it('shows a toast and opens no review when a close cannot be prepared, as on iOS', async () => {
    setTrade({ step: 'review', kind: 'close' });
    (callApiWithThrow as jest.Mock).mockRejectedValue(new Error('PerpsTradingUnavailable'));
    const actions = buildActions();

    await getHandler('preparePerpsTrade')(currentGlobal, actions);

    expect(currentGlobal.perps.trade).toBeUndefined();
    expect(actions.showError).toHaveBeenCalled();
  });

  it('tells the balance a refreshed quote needs', async () => {
    setTrade({ step: 'review', fundingSource: 'balance', quote: buildQuote() });
    (callApiWithThrow as jest.Mock).mockRejectedValue(
      Object.assign(new Error('PerpsInsufficientBalance'), { requiredBalance: '3.01', availableBalance: '0.5' }),
    );

    await getHandler('preparePerpsTrade')(currentGlobal, buildActions());

    expect(currentGlobal.perps.trade).toMatchObject({
      step: 'review',
      error: 'PerpsInsufficientBalance',
      errorDetails: { requiredBalance: '3.01', availableBalance: '0.5' },
    });
  });
});

it('refreshes a close with its withdrawal choice and cannot confirm the previous destination', async () => {
  const previous = buildQuote({ kind: 'close' });
  setTrade({ kind: 'close', step: 'review', quote: previous });
  const actions = buildActions();

  getHandler('setPerpsWithdrawalChoice')(currentGlobal, actions, { withdrawToWallet: false });
  getHandler('confirmPerpsTrade')(currentGlobal, actions, { quoteId: previous.id });
  expect(currentGlobal.perps.trade?.step).toBe('review');

  const updated = { ...previous, id: 'close-on-exchange', withdrawToWallet: false };
  (callApiWithThrow as jest.Mock).mockResolvedValue(updated);
  await getHandler('preparePerpsTrade')(currentGlobal, actions, { isReviewChange: true });
  expect(callApiWithThrow).toHaveBeenCalledWith(
    'perpsPrepareOrder', ACCOUNT_ID, expect.objectContaining({ close: true, withdrawToWallet: false }),
  );
  getHandler('confirmPerpsTrade')(currentGlobal, actions, { quoteId: updated.id });
  expect(currentGlobal.perps.trade?.step).toBe('password');
});

describe('setPerpsSlippage', () => {
  it.each([
    { quote: buildQuote({ slippage: 0.05 }), reviewNotice: 'PerpsReviewUpdated' },
    { error: 'PerpsAmountTooSmall' },
    { error: 'PerpsAmountTooSmall', quote: buildQuote({ slippage: 0.005 }) },
  ] as const)('reviews the order again after a quote or minimum error with new slippage (%#)', async (previous) => {
    setTrade({ step: 'review', amount: '10.2', ...previous });
    currentGlobal.perps.slippage = 0.05;
    const actions = buildActions();
    actions.preparePerpsTrade.mockImplementation((payload) => getHandler('preparePerpsTrade')(
      currentGlobal, actions, payload,
    ));
    (callApiWithThrow as jest.Mock).mockResolvedValue(buildQuote({ id: 'quote-2', slippage: 0.005, markPrice: '101' }));

    getHandler('setPerpsSlippage')(currentGlobal, actions, { slippage: 0.005 });
    await actions.preparePerpsTrade.mock.results[0]?.value;

    expect(callApiWithThrow).toHaveBeenCalledWith(
      'perpsPrepareOrder', ACCOUNT_ID, expect.objectContaining({ slippage: 0.005 }),
    );
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'review', quote: { id: 'quote-2', slippage: 0.005 } });
    expect(currentGlobal.perps.trade?.error).toBeUndefined();
    expect(currentGlobal.perps.trade?.reviewNotice).toBeUndefined();
    expect(actions.showDialog).not.toHaveBeenCalled();

    const form = getHandler('setPerpsTradeStep')(currentGlobal, actions, { step: 'form' }) as GlobalState;
    expect(form.perps.slippage).toBe(0.005);
    expect(form.perps.trade?.quote).toBeUndefined();
    expect(form.perps.trade?.preview).toBeUndefined();
  });

  it('keeps a slippage for the next review without asking for a quote', () => {
    const trades = [{ step: 'form' as const }, { step: 'review' as const, quote: buildQuote({ slippage: 0.01 }) }];
    for (const trade of trades) {
      setTrade(trade);
      const actions = buildActions();

      getHandler('setPerpsSlippage')(currentGlobal, actions, { slippage: 0.01 });

      expect(currentGlobal.perps.slippage).toBe(0.01);
      expect(actions.preparePerpsTrade).not.toHaveBeenCalled();
    }
  });

  it('asks for quotes without a slippage until the user picks one', async () => {
    setTrade({ step: 'review', quote: buildQuote({ slippage: 0.02 }) });
    (callApiWithThrow as jest.Mock).mockResolvedValue(buildQuote({ id: 'quote-2', slippage: 0.02 }));

    await getHandler('preparePerpsTrade')(currentGlobal, buildActions());

    expect((callApiWithThrow as jest.Mock).mock.calls[0][2]).not.toHaveProperty('slippage');
  });
});

describe('a withdrawal after a close', () => {
  it('shows that the funds stayed on the perps balance and stores no operation', () => {
    setTrade({});
    const actions = { ...buildActions(), showDialog: jest.fn() };

    getHandler('apiUpdate')(currentGlobal, actions, {
      type: 'walletWithdraw', accountId: ACCOUNT_ID, error: 'error: rejected',
    });

    expect(actions.showDialog).toHaveBeenCalledWith({ message: 'PerpsWithdrawalLeftOnBalance' });
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perpsOperations).toBeUndefined();
  });

  it('ignores a refused withdrawal of another wallet', () => {
    setTrade({});
    const actions = buildActions();
    getHandler('apiUpdate')(currentGlobal, actions, {
      type: 'walletWithdraw', accountId: '1-mainnet', error: 'error: rejected',
    });
    expect(actions.showDialog).not.toHaveBeenCalled();
  });

  it('stays quiet when the withdrawal succeeds', () => {
    setTrade({});
    const actions = { ...buildActions(), showDialog: jest.fn() };

    getHandler('apiUpdate')(currentGlobal, actions, {
      type: 'walletWithdraw', accountId: ACCOUNT_ID, amount: '10',
    });

    expect(actions.showDialog).not.toHaveBeenCalled();
  });
});

describe('the receipt of a submitted trade', () => {
  it('replaces the progress of a leverage change once the operation goes out, as on iOS', () => {
    setTrade({ step: 'progress', kind: 'edit', operationId: 'op-1', quote: buildQuote({ kind: 'leverage' }) });

    getHandler('apiUpdate')(currentGlobal, buildActions(), {
      type: 'perpsOperationUpdated', operation: buildOperation({ stage: 'deposit' }),
    });

    expect(currentGlobal.perps.trade?.step).toBe('receipt');
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perpsOperations?.['op-1']).toBeDefined();
    // A dev build rejects a second `setGlobal` of a global derived before the first one
    expect(setGlobal).toHaveBeenCalledTimes(1);
  });

  it('keeps the progress for an operation that failed before the submission', () => {
    setTrade({ step: 'progress', operationId: 'op-1' });

    getHandler('apiUpdate')(currentGlobal, buildActions(), {
      type: 'perpsOperationUpdated', operation: buildOperation({ state: 'failed', error: 'PerpsQuoteExpired' }),
    });

    expect(currentGlobal.perps.trade?.step).toBe('progress');
  });

  it('forgets the receipts of operations the journal dropped', () => {
    setTrade({ step: 'receipt', operationId: 'op-2' });
    const kept = buildOperation({ id: 'op-2', state: 'completed' });
    setOperations(ACCOUNT_ID, [kept]);
    currentGlobal = addPerpsReceipt(currentGlobal, ACCOUNT_ID, 'op-1', buildQuote());
    currentGlobal = addPerpsReceipt(currentGlobal, ACCOUNT_ID, 'op-2', buildQuote());

    getHandler('apiUpdate')(currentGlobal, buildActions(), { type: 'perpsOperationUpdated', operation: kept });

    expect(Object.keys(currentGlobal.byAccountId[ACCOUNT_ID].perpsReceipts!)).toEqual(['op-2']);
  });
});

describe('loadPerpsTradePreview', () => {
  it('loads the funding requirements when the account lacks funds', async () => {
    setTrade({ step: 'form', kind: 'edit', currentAmount: '40', currentCollateral: '40' });
    (callApiWithThrow as jest.Mock).mockRejectedValue(new Error('PerpsInsufficientUsdc'));
    const actions = buildActions();

    await getHandler('loadPerpsTradePreview')(currentGlobal, actions);

    expect(currentGlobal.perps.trade?.error).toBe('PerpsInsufficientUsdc');
    expect(actions.loadPerpsFundingRequirements).toHaveBeenCalled();
  });

  it('estimates a reduce after a Near Intents token was picked for an increase', async () => {
    setNearReduce();
    (callApiWithThrow as jest.Mock).mockResolvedValue(buildQuote({ kind: 'reduce' }));

    await getHandler('loadPerpsTradePreview')(currentGlobal, buildActions());

    expect(callApiWithThrow).toHaveBeenCalledWith(
      'perpsPreviewOrder', ACCOUNT_ID, expect.not.objectContaining({ depositFrom: expect.anything() }),
    );
    expect(currentGlobal.perps.trade?.preview).toMatchObject({ kind: 'reduce' });
  });

  it('tells at once that a pending operation blocks the change the quote turned out to be', async () => {
    setTrade({ step: 'form', kind: 'edit', currentAmount: '40', currentCollateral: '40' });
    setOperations(ACCOUNT_ID, [buildOperation({ id: 'op-2', state: 'running', stage: 'trade' })]);
    (callApiWithThrow as jest.Mock).mockResolvedValue(buildQuote({ kind: 'increase' }));

    await getHandler('loadPerpsTradePreview')(currentGlobal, buildActions());

    expect(currentGlobal.perps.trade).toMatchObject({ error: 'PerpsOperationPending', preview: { id: 'quote-1' } });
  });

  it('drops an estimate of the previous amount and waits for the estimate of the new one', async () => {
    setTrade({ step: 'form', kind: 'edit', currentAmount: '40', currentCollateral: '40' });
    const reply = new Deferred<ApiPerpsQuote>();
    (callApiWithThrow as jest.Mock).mockReturnValue(reply.promise);

    const loading = getHandler('loadPerpsTradePreview')(currentGlobal, buildActions());
    currentGlobal = getHandler('setPerpsTradeAmount')(currentGlobal, buildActions(), { amount: '1000' }) as GlobalState;
    reply.resolve(buildQuote());
    await loading;

    expect(currentGlobal.perps.trade).toMatchObject({ amount: '1000', isPreviewLoading: true });
    expect(currentGlobal.perps.trade?.preview).toBeUndefined();
  });

  it('keeps the amount between the tabs of an edit and discards a late estimate after switching back', async () => {
    setTrade({
      step: 'form', kind: 'edit', currentAmount: '40', currentCollateral: '40.001', amount: '52',
      depositTokenId: 'ton-usdt',
    }, Date.now());
    currentGlobal.byAccountId[ACCOUNT_ID].perps!.snapshot!.positions = [{
      assetId: BTC_ASSET_ID, side: 'long', collateral: '40.001', raw: { leverage: { type: 'isolated', value: 2 } },
    } as ApiPerpsAccountPosition];
    const actions = { ...buildActions(), loadPerpsDepositAssets: jest.fn() };
    const switchTab = getHandler('switchPerpsEditTab');
    switchTab(currentGlobal, actions, { kind: 'margin' });
    // The amount and the source of one tab stay on the other
    expect(currentGlobal.perps.trade).toMatchObject({ amount: '52', depositTokenId: 'ton-usdt' });

    getHandler('setPerpsTradeFundingSource')(currentGlobal, actions, { fundingSource: 'bridge' });
    currentGlobal = getHandler('setPerpsTradeAmount')(currentGlobal, actions, { amount: '45' }) as GlobalState;
    (callApiWithThrow as jest.Mock).mockResolvedValueOnce(buildQuote({
      id: '', kind: 'marginTopUp', side: 'long', leverage: 2, previousCollateral: '40.001',
      inputAmount: '45', paymentAmount: '5.199', bridgeFee: '0.2', funding: undefined,
      marginTopUp: { amount: '4.999', address: '0x1', maxMarginAmount: '0', abstractionMode: 'unifiedAccount' },
    }));
    await getHandler('loadPerpsTradePreview')(currentGlobal, actions);
    expect(callApiWithThrow).toHaveBeenCalledWith('perpsPreviewOrder', ACCOUNT_ID, expect.objectContaining({
      amount: '45', marginTarget: true, funding: 'bridge',
    }));
    expect(currentGlobal.perps.trade?.preview?.paymentAmount).toBe('5.199');

    const typedAmount = { text: '27.00', unit: 'EUR' };
    currentGlobal = getHandler('setPerpsTradeAmount')(currentGlobal, actions, {
      amount: '30', typedAmount,
    }) as GlobalState;
    const reply = new Deferred<ApiPerpsQuote>();
    (callApiWithThrow as jest.Mock).mockReturnValueOnce(reply.promise);
    const loading = getHandler('loadPerpsTradePreview')(currentGlobal, actions);
    expect(callApiWithThrow).toHaveBeenCalledWith('perpsPreviewOrder', ACCOUNT_ID, {
      assetId: BTC_ASSET_ID, side: 'long', leverage: 2, amount: '30', marginTopUp: true,
      marginTarget: true, funding: 'balance',
    });

    switchTab(currentGlobal, actions, { kind: 'edit' });
    expect(currentGlobal.perps.trade).toMatchObject({ amount: '30', typedAmount, fundingSource: 'bridge' });
    expect(currentGlobal.perps.trade?.depositTokenId).toBeUndefined();
    switchTab(currentGlobal, actions, { kind: 'margin' });
    const preview = buildQuote({
      id: '', kind: 'marginRemoval', side: 'long', leverage: 2, funding: 'balance', previousCollateral: '40.001',
      inputAmount: '30', paymentAmount: '10.001', entryPrice: '65000',
      marginTopUp: { address: '0x1', maxMarginAmount: '0', abstractionMode: 'unifiedAccount' },
    });
    reply.resolve(preview);
    await loading;
    expect(currentGlobal.perps.trade).toMatchObject({ amount: '30', kind: 'margin', typedAmount });
    expect(currentGlobal.perps.trade?.preview).toBeUndefined();
    (callApiWithThrow as jest.Mock).mockResolvedValueOnce(preview);
    await getHandler('loadPerpsTradePreview')(currentGlobal, actions);
    expect(currentGlobal.perps.trade?.preview).toEqual(preview);

    // A replacement position can have the same size and collateral but a different entry.
    (callApiWithThrow as jest.Mock).mockResolvedValueOnce({ ...preview, id: 'reopened', entryPrice: '66000' });
    await getHandler('preparePerpsTrade')(currentGlobal, actions);
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'form', error: 'PerpsPositionChanged' });

    // Meanwhile another device removed collateral. The same target would now add it.
    (callApiWithThrow as jest.Mock).mockResolvedValueOnce({
      ...preview, id: 'later', kind: 'marginTopUp', previousCollateral: '29', paymentAmount: '1',
    });
    await getHandler('preparePerpsTrade')(currentGlobal, actions);
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'form', error: 'PerpsPositionChanged' });
  });

  it('leaves an untouched edit unchanged on both tabs, in whole cents for the size and exact for the margin', () => {
    setTrade({ step: 'form', kind: 'edit', currentAmount: '40', currentCollateral: '40.001', amount: '40' });
    currentGlobal.byAccountId[ACCOUNT_ID].perps!.snapshot!.positions = [{
      assetId: BTC_ASSET_ID, side: 'long', collateral: '40.001', raw: { leverage: { type: 'isolated', value: 2 } },
    } as ApiPerpsAccountPosition];
    const actions = { ...buildActions(), loadPerpsDepositAssets: jest.fn() };
    const switchTab = getHandler('switchPerpsEditTab');

    switchTab(currentGlobal, actions, { kind: 'margin' });
    expect(currentGlobal.perps.trade).toMatchObject({ amount: '40.001', currentAmount: '40.001' });
    switchTab(currentGlobal, actions, { kind: 'edit' });
    expect(currentGlobal.perps.trade).toMatchObject({ amount: '40', currentAmount: '40' });

    // A margin with a fraction of a cent becomes an amount the size can take
    switchTab(currentGlobal, actions, { kind: 'margin' });
    currentGlobal = getHandler('setPerpsTradeAmount')(currentGlobal, actions, { amount: '45.129' }) as GlobalState;
    switchTab(currentGlobal, actions, { kind: 'edit' });
    expect(currentGlobal.perps.trade).toMatchObject({ amount: '45.12', currentAmount: '40' });
  });

  it('drops the funding requirements of an earlier amount once an edit needs no deposit', async () => {
    setTrade({
      step: 'form', kind: 'edit', currentAmount: '40', currentCollateral: '40', amount: '30',
      funding: { needsUsdc: true, buyUsdc: '900' } as ApiPerpsFundingRequirements,
    });
    (callApiWithThrow as jest.Mock).mockResolvedValue(buildQuote({ kind: 'reduce' }));

    await getHandler('loadPerpsTradePreview')(currentGlobal, buildActions());

    expect(currentGlobal.perps.trade?.preview).toMatchObject({ kind: 'reduce' });
    expect(currentGlobal.perps.trade?.funding).toBeUndefined();
  });

  it('keeps the minimum the SDK named until the amount changes', async () => {
    setTrade({ step: 'form', kind: 'edit', currentAmount: '40', currentCollateral: '40', amount: '5' });
    (callApiWithThrow as jest.Mock).mockRejectedValue(
      Object.assign(new Error('PerpsAmountTooSmall'), { minimumAmount: '10.004', isMinimumExclusive: false }),
    );

    await getHandler('loadPerpsTradePreview')(currentGlobal, buildActions());
    expect(currentGlobal.perps.trade).toMatchObject({
      error: 'PerpsAmountTooSmall', errorDetails: { minimumAmount: '10.004', isMinimumExclusive: false },
    });

    currentGlobal = getHandler('setPerpsTradeAmount')(currentGlobal, buildActions(), { amount: '20' }) as GlobalState;
    expect(currentGlobal.perps.trade?.errorDetails).toBeUndefined();
  });
});

describe('loadPerpsFundingRequirements', () => {
  it('keeps wallet requirements independent of the opening amount', async () => {
    setTrade({ step: 'form', amount: '1000' });
    const reply = new Deferred<ApiPerpsFundingRequirements>();
    (callApiWithThrow as jest.Mock).mockReturnValue(reply.promise);

    const loading = getHandler('loadPerpsFundingRequirements')(currentGlobal, buildActions());
    currentGlobal = getHandler('setPerpsTradeAmount')(currentGlobal, buildActions(), { amount: '10' }) as GlobalState;
    reply.resolve({ needsUsdc: true } as ApiPerpsFundingRequirements);
    await loading;

    expect(callApiWithThrow).toHaveBeenCalledWith(
      'perpsGetFundingRequirements', ACCOUNT_ID, expect.objectContaining({ amount: '0', amountIncludesFees: true }),
    );
    expect(currentGlobal.perps.trade?.amount).toBe('10');
    expect(currentGlobal.perps.trade?.funding?.needsUsdc).toBe(true);
  });
});

describe('confirmPerpsTrade', () => {
  it.each(['open', 'increase', 'leverage'] as const)(
    'keeps an unaccepted %s trade on review', (kind) => {
      setTrade({ step: 'review', quote: buildQuote({ kind }) });

      getHandler('confirmPerpsTrade')(currentGlobal, buildActions(), { quoteId: 'quote-1' });

      expect(currentGlobal.perps.trade?.step).toBe('review');
    },
  );

  it.each(['open', 'increase', 'leverage'] as const)('authorizes an accepted %s trade', (kind) => {
    setTrade({ step: 'review', quote: buildQuote({ kind }) });
    setRiskDisclosureAccepted();

    getHandler('confirmPerpsTrade')(currentGlobal, buildActions(), { quoteId: 'quote-1' });

    expect(currentGlobal.perps.trade?.step).toBe('password');
  });

  it.each([
    ['too little of the token', { 'ton:EQDUST': 19_000000000n, 'ton:native': 1_000000000n },
      { step: 'review', error: 'PerpsInsufficientDeposit', errorDetails: { symbol: 'DUST', availableBalance: '19' } }],
    ['none of the token', { 'ton:native': 1_000000000n },
      { step: 'review', error: 'PerpsInsufficientDeposit', errorDetails: { symbol: 'DUST', availableBalance: '0' } }],
    ['too little for the fee of the swap', { 'ton:EQDUST': 20_000000000n, 'ton:native': 49_000000n },
      { step: 'review', error: 'PerpsInsufficientDeposit', errorDetails: { feeTokenId: 'ton:native' } }],
    ['enough of both', { 'ton:EQDUST': 20_000000000n, 'ton:native': 50_000000n }, { step: 'password' }],
  ])('asks for a password of an order through a route by what the wallet holds: %s', (_, byTokenId, trade) => {
    const quote = buildQuote({
      funding: 'nearIntents',
      swapDeposit: {
        tokenId: 'ton:native', symbol: 'GRAM', decimals: 9, blockchain: 'ton', amountIn: '9', amountOut: '18',
      },
      route: {
        tokenId: 'ton:EQDUST', symbol: 'DUST', decimals: 9, amountIn: '20',
        quote: { networkFeeByChain: { ton: '0.05' } },
      },
    } as Partial<ApiPerpsQuote>);
    setTrade({ step: 'review', quote, depositTokenId: 'ton:EQDUST' });
    setRiskDisclosureAccepted();
    currentGlobal = {
      ...currentGlobal,
      byAccountId: {
        ...currentGlobal.byAccountId,
        [ACCOUNT_ID]: { ...currentGlobal.byAccountId[ACCOUNT_ID], balances: { byTokenId } },
      },
    } as GlobalState;

    getHandler('confirmPerpsTrade')(currentGlobal, buildActions(), { quoteId: 'quote-1' });

    expect(currentGlobal.perps.trade).toMatchObject(trade);
  });

  it('asks for a new quote instead of a password while the balances behind a route are loading', () => {
    const quote = buildQuote({ route: { tokenId: 'ton:EQDUST', symbol: 'DUST', decimals: 9, amountIn: '20' } } as
      Partial<ApiPerpsQuote>);
    setTrade({ step: 'review', quote, depositTokenId: 'ton:EQDUST' });
    setRiskDisclosureAccepted();
    const { balances, ...accountState } = currentGlobal.byAccountId[ACCOUNT_ID];
    currentGlobal = { ...currentGlobal, byAccountId: { ...currentGlobal.byAccountId, [ACCOUNT_ID]: accountState } };
    const actions = buildActions();

    getHandler('confirmPerpsTrade')(currentGlobal, actions, { quoteId: 'quote-1' });

    expect(currentGlobal.perps.trade?.step).toBe('review');
    expect(actions.preparePerpsTrade).toHaveBeenCalledWith({ isReviewChange: true });
  });

  it('takes a new quote instead of authorizing one with another slippage than the review shows', () => {
    setTrade({ step: 'review', quote: buildQuote({ kind: 'close', slippage: 0.05 }) });
    currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, slippage: 0.01 } };
    const actions = buildActions();

    getHandler('confirmPerpsTrade')(currentGlobal, actions, { quoteId: 'quote-1' });

    expect(currentGlobal.perps.trade?.step).toBe('review');
    expect(actions.preparePerpsTrade).toHaveBeenCalledWith({ isReviewChange: true });
  });

  it.each(['close', 'reduce'] as const)('authorizes %s without risk consent', (kind) => {
    setTrade({ step: 'review', quote: buildQuote({ kind }) });

    getHandler('confirmPerpsTrade')(currentGlobal, buildActions(), { quoteId: 'quote-1' });

    expect(currentGlobal.perps.trade?.step).toBe('password');
  });

  it.each([
    ['keeps the proceeds', false, { step: 'password' }],
    ['withdraws to the wallet', true, { step: 'review', error: 'PerpsOperationPending' }],
  ])('beside an order of unknown outcome elsewhere, answers a close that %s', (_name, withdrawToWallet, trade) => {
    const quote = buildQuote({ kind: 'close', withdrawToWallet });
    setTrade({ step: 'review', kind: 'close', withdrawToWallet, quote });
    setOperations(ACCOUNT_ID, [
      buildOperation({ assetId: 'hyperliquid:hl:ETH', stage: 'trade', canCloseOtherMarkets: true }),
    ]);

    getHandler('confirmPerpsTrade')(currentGlobal, buildActions(), { quoteId: 'quote-1' });

    expect(currentGlobal.perps.trade).toMatchObject(trade);
  });

  it.each(['position change', 'wallet switch', 'unchanged quote'])(
    'opens no authorization after a %s', (reason) => {
      setTrade({
        step: 'review',
        quote: buildQuote(reason === 'unchanged quote' ? { kind: 'unchanged' } : {}),
        error: reason === 'position change' ? 'PerpsPositionChanged' : undefined,
      });
      setRiskDisclosureAccepted();
      if (reason === 'wallet switch') currentGlobal = { ...currentGlobal, currentAccountId: '1-mainnet' };

      getHandler('confirmPerpsTrade')(currentGlobal, buildActions(), { quoteId: 'quote-1' });

      expect(currentGlobal.perps.trade?.step).toBe('review');
    },
  );

  it('requires another confirmation of the refreshed values after waiting for an expired quote', async () => {
    setTrade({ step: 'review', quote: buildQuote({ expiresAt: Date.now() - 1 }) });
    setRiskDisclosureAccepted();
    const reply = new Deferred<ApiPerpsQuote>();
    (callApiWithThrow as jest.Mock).mockReturnValue(reply.promise);
    const actions = buildActions();
    actions.preparePerpsTrade.mockImplementation((payload) => getHandler('preparePerpsTrade')(
      currentGlobal, actions, payload,
    ));

    getHandler('confirmPerpsTrade')(currentGlobal, actions, { quoteId: 'quote-1' });
    getHandler('confirmPerpsTrade')(currentGlobal, actions, { quoteId: 'quote-1' });
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'review', isPreparing: true });

    reply.resolve(buildQuote({ id: 'quote-2', markPrice: '101' }));
    await actions.preparePerpsTrade.mock.results[0].value;
    expect(actions.showDialog).toHaveBeenCalledTimes(1);
    getHandler('confirmPerpsTrade')(currentGlobal, actions, { quoteId: 'quote-1' });
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'review', quote: { id: 'quote-2', markPrice: '101' } });

    getHandler('confirmPerpsTrade')(currentGlobal, actions, { quoteId: 'quote-2' });
    getHandler('confirmPerpsTrade')(currentGlobal, actions, { quoteId: 'quote-2' });
    expect(currentGlobal.perps.trade?.step).toBe('password');
    expect(callApiWithThrow).toHaveBeenCalledTimes(1);
  });

  it('prepares the order again instead of asking for the password with an expired quote', () => {
    setTrade({ step: 'review', quote: buildQuote({ expiresAt: Date.now() - 1 }) });
    setRiskDisclosureAccepted();
    const actions = buildActions();

    getHandler('confirmPerpsTrade')(currentGlobal, actions, { quoteId: 'quote-1' });

    expect(actions.preparePerpsTrade).toHaveBeenCalledWith({ isConfirming: true });
    expect(currentGlobal.perps.trade?.step).toBe('review');
  });
});

describe('reconcilePerpsOperations', () => {
  const running = {
    id: 'op-1', accountId: ACCOUNT_ID, assetId: 'hyperliquid:hl:BTC', kind: 'open', state: 'running',
    stage: 'trade', createdAt: 1,
  } as const;

  function setRunningOperation() {
    setTrade({});
    currentGlobal = {
      ...currentGlobal,
      byAccountId: { [ACCOUNT_ID]: { perpsOperations: { [running.id]: running } } },
    };
  }

  it('keeps an interrupted order running until the SDK answers', async () => {
    setRunningOperation();
    (callApi as jest.Mock).mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ ...running, state: 'failed', stage: 'finished' });
    const actions = buildActions();

    await getHandler('reconcilePerpsOperations')(currentGlobal, actions);

    expect(actions.apiUpdate).not.toHaveBeenCalled();
    await getHandler('reconcilePerpsOperations')(currentGlobal, actions);
    expect(callApi).toHaveBeenCalledWith('perpsReconcileOperation', ACCOUNT_ID, running);
    expect(actions.apiUpdate).toHaveBeenCalledWith({
      type: 'perpsOperationUpdated',
      operation: { ...running, state: 'failed', stage: 'finished' },
    });
  });

  it('checks a filled close interrupted while sending its withdrawal', async () => {
    setTrade({});
    const saved = buildOperation({ state: 'completed', kind: 'close', stage: 'withdrawal', orderId: 77 });
    setOperations(ACCOUNT_ID, [saved]);
    (callApi as jest.Mock).mockResolvedValueOnce({ ...saved, state: 'unknown' });
    const actions = buildActions();
    await getHandler('reconcilePerpsOperations')(currentGlobal, actions);
    expect(actions.apiUpdate).toHaveBeenCalledWith({
      type: 'perpsOperationUpdated', operation: { ...saved, state: 'unknown' },
    });
  });

  it('reloads positions and history when a previously unknown balance order fills', () => {
    setTrade({});
    const saved = buildOperation({ kind: 'open', state: 'unknown', stage: 'trade' });
    setOperations(ACCOUNT_ID, [saved]);
    const actions = buildActions();
    getHandler('apiUpdate')(currentGlobal, actions, {
      type: 'perpsOperationUpdated', operation: { ...saved, state: 'completed', stage: 'finished', orderId: 77 },
    });
    expect(actions.loadPerpsSnapshot).toHaveBeenCalled();
    expect(actions.loadPerpsHistory).toHaveBeenCalled();
  });

  it('retries a submitted top-up after a missing response on startup', async () => {
    setTrade({});
    const operation = buildOperation({ kind: 'marginTopUp', activityId: 'margin-1', stage: 'trade' });
    setOperations(ACCOUNT_ID, [operation]);
    const actions = buildActions();
    actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));
    (callApi as jest.Mock).mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ ...operation, state: 'completed', stage: 'finished' });
    await getHandler('reconcilePerpsOperations')(currentGlobal, actions);
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perpsOperations![operation.id].state).toBe('running');
    await getHandler('reconcilePerpsOperations')(currentGlobal, actions);
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perpsOperations![operation.id].state).toBe('completed');
  });

  it('asks again for a sent order whose worker was replaced in this session', async () => {
    setTrade({});
    const sent = buildOperation({ kind: 'open', activityId: 'activity-1', stage: 'trade', createdAt: Date.now() });
    setOperations(ACCOUNT_ID, [sent]);
    const actions = buildActions();
    (callApi as jest.Mock).mockResolvedValueOnce({ ...sent, state: 'completed', stage: 'finished' });
    await getHandler('reconcilePerpsOperations')(currentGlobal, actions);
    expect(actions.apiUpdate).toHaveBeenCalledWith({
      type: 'perpsOperationUpdated', operation: { ...sent, state: 'completed', stage: 'finished' },
    });
  });

  it('keeps an operation of an earlier popup running while the SDK still executes it', async () => {
    setRunningOperation();
    (callApi as jest.Mock).mockResolvedValue({ ...running });
    const actions = buildActions();

    await getHandler('reconcilePerpsOperations')(currentGlobal, actions);

    expect(actions.apiUpdate).not.toHaveBeenCalled();
  });

  it('tells in the banner of a refusal that came while the extension popup was closed', async () => {
    setOperations(ACCOUNT_ID, [buildOperation({ stage: 'trade' })]);
    (callApi as jest.Mock).mockImplementation((_, __, operation: ApiPerpsOperation) => Promise.resolve({
      ...operation, state: 'failed', stage: 'finished', error: 'PerpsReviewChanged',
    }));
    const actions = buildActions();
    actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));

    await getHandler('reconcilePerpsOperations')(currentGlobal, actions);

    expect(selectOperationBannerKeys(currentGlobal, {})).toEqual({ stopped: 'perps:op-1' });
  });

  it('ignores a restored record of another operation', async () => {
    setTrade({});
    const saved = {
      id: 'op-1', accountId: ACCOUNT_ID, assetId: 'hyperliquid:hl:BTC', kind: 'open', state: 'unknown',
      stage: 'trade', createdAt: 1,
    } as const;
    currentGlobal = {
      ...currentGlobal,
      byAccountId: { [ACCOUNT_ID]: { perpsOperations: { [saved.id]: saved } } },
    };
    (callApi as jest.Mock).mockResolvedValue({ ...saved, assetId: 'hyperliquid:hl:ETH', state: 'completed' });
    const actions = buildActions();

    await getHandler('reconcilePerpsOperations')(currentGlobal, actions);

    expect(actions.apiUpdate).not.toHaveBeenCalled();
  });
});

describe('the withdrawal of released funds', () => {
  const partial = {
    id: 'op-1', accountId: ACCOUNT_ID, assetId: 'hyperliquid:hl:BTC', kind: 'reduce', state: 'partial',
    stage: 'withdrawal', createdAt: 1,
  } as const;

  function setPartialOperation(step: PerpsTradeState['step']) {
    setTrade({ step, operationId: partial.id });
    currentGlobal = {
      ...currentGlobal,
      byAccountId: {
        [ACCOUNT_ID]: { ...currentGlobal.byAccountId[ACCOUNT_ID], perpsOperations: { [partial.id]: partial } },
      },
    };
  }

  it('keeps the withdrawal action visible even if an earlier app hid the partial operation', () => {
    setPartialOperation('status');
    currentGlobal.perps.hiddenOperationStates = { [partial.id]: 'partial' };
    expect(selectOperationBannerKeys(currentGlobal, {}).inProgress).toBe('perps:op-1');
  });

  it('asks to confirm the amount the SDK prepared', async () => {
    setPartialOperation('status');
    (callApiWithThrow as jest.Mock).mockResolvedValue('12.5');

    await getHandler('preparePerpsWithdrawal')(currentGlobal, buildActions(), { operationId: partial.id });

    expect(currentGlobal.perps.trade).toMatchObject({ step: 'withdrawal', withdrawalAmount: '12.5' });
  });

  it('prepares nothing while trading is unavailable', async () => {
    setPartialOperation('status');
    currentGlobal = updatePerpsSnapshot(currentGlobal, ACCOUNT_ID, {
      ...buildPerpsMarketFixture(),
      positions: [],
      totalEquity: '0',
      totalPnl: '0',
      timestamp: 2,
      unavailableDexs: [],
      tradingAvailability: { isAvailable: false, reason: 'PerpsTradingUnavailable' },
    });

    await getHandler('preparePerpsWithdrawal')(currentGlobal, buildActions(), { operationId: partial.id });

    expect(callApiWithThrow).not.toHaveBeenCalled();
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'status', error: 'PerpsTradingUnavailable' });
  });

  it('returns to review when the withdrawal amount changes before signing', async () => {
    setPartialOperation('withdrawalPassword');
    currentGlobal.perps.trade!.withdrawalAmount = '5';
    const actions = buildActions();
    actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));
    const changed = { ...partial, error: 'PerpsReviewChanged' };
    (callApiWithThrow as jest.Mock).mockImplementationOnce(() => {
      actions.apiUpdate({ type: 'perpsOperationUpdated', operation: changed });
      return Promise.resolve(changed);
    });
    await getHandler('submitPerpsWithdrawal')(currentGlobal, actions, {
      operationId: partial.id, enclaveToken: 'token',
    });
    expect(currentGlobal.perps.trade?.step).toBe('status');
    expect(actions.preparePerpsWithdrawal).toHaveBeenCalledWith({ operationId: partial.id });
  });

  it('refreshes an expired withdrawal review after the user enters the password', async () => {
    setPartialOperation('withdrawalPassword');
    (persistPerpsSubmission as jest.Mock).mockImplementation((operation) => setOperations(ACCOUNT_ID, [operation]));
    (callApiWithThrow as jest.Mock).mockRejectedValue(new Error('PerpsQuoteExpired'));
    const actions = buildActions();

    await getHandler('submitPerpsWithdrawal')(currentGlobal, actions, {
      operationId: partial.id,
      enclaveToken: 'token',
    });

    expect(currentGlobal.perps.trade?.step).toBe('status');
    expect(actions.preparePerpsWithdrawal).toHaveBeenCalledWith({ operationId: partial.id });
    expect(persistPerpsSubmission).toHaveBeenCalledWith(expect.objectContaining({ state: 'running' }));
    expect(actions.apiUpdate).toHaveBeenCalledWith({
      type: 'perpsOperationUpdated',
      operation: expect.objectContaining({ state: 'partial' }),
    });
  });
});

describe('the withdrawal from the Hyperliquid balance', () => {
  const quote = {
    id: 'withdrawal-1',
    accountId: ACCOUNT_ID,
    balance: '1.5',
    amount: '1.47',
    bridgeFee: '0.2',
    receiveAmount: '1.27',
    destination: '0x1',
    expiresAt: Date.now() + 60_000,
  };

  it('opens the status of an unconfirmed withdrawal', () => {
    const operation = buildOperation({ kind: 'withdraw', state: 'unknown', balanceWithdrawal: quote });
    setOperations(ACCOUNT_ID, [operation]);

    getHandler('openPerpsOperation')(currentGlobal, buildActions(), { operationId: operation.id });

    expect(currentGlobal.perps.trade?.step).toBe('status');
  });

  function buildWithdrawalActions() {
    return {
      ...buildActions(),
      hidePerpsOperationBanner(payload: { operationId: string }) {
        currentGlobal = getHandler('hidePerpsOperationBanner')(currentGlobal, this, payload) as GlobalState;
      },
      preparePerpsBalanceWithdrawal: jest.fn(),
      confirmPerpsBalanceWithdrawal: jest.fn(),
      showError: jest.fn(),
    };
  }

  function buildConfirmingWithdrawalActions() {
    const actions = buildWithdrawalActions();
    actions.preparePerpsBalanceWithdrawal.mockImplementation((payload) => (
      getHandler('preparePerpsBalanceWithdrawal')(currentGlobal, actions, payload)
    ));
    actions.confirmPerpsBalanceWithdrawal.mockImplementation((payload) => (
      getHandler('confirmPerpsBalanceWithdrawal')(currentGlobal, actions, payload)
    ));
    return actions;
  }

  it('dismisses the withdrawal banner only once a retry has a quote to review', async () => {
    setTrade({}, Date.now());
    const operation = buildOperation({
      kind: 'withdraw', state: 'failed', stage: 'finished', error: 'PerpsWithdrawalRejected',
    });
    setOperations(ACCOUNT_ID, [operation]);
    const actions = buildConfirmingWithdrawalActions();
    (callApiWithThrow as jest.Mock).mockRejectedValueOnce(new Error('PerpsUnavailable')).mockResolvedValueOnce(quote);
    const payload = { retryOperationId: operation.id };
    currentGlobal.perps.feedback = { accountId: ACCOUNT_ID, operationId: operation.id, phase: 'failed' };

    getHandler('startPerpsBalanceWithdrawal')(currentGlobal, actions, payload);
    await actions.preparePerpsBalanceWithdrawal.mock.results[0].value;
    expect(currentGlobal.perps.feedback).toBeUndefined();
    expect(currentGlobal.perps.hiddenOperationStates?.[operation.id]).toBeUndefined();

    getHandler('startPerpsBalanceWithdrawal')(currentGlobal, actions, payload);
    await actions.preparePerpsBalanceWithdrawal.mock.results[1].value;
    expect(currentGlobal.perps.trade?.balanceWithdrawal).toEqual(quote);
    expect(currentGlobal.perps.hiddenOperationStates?.[operation.id]).toBe('failed');
  });

  it('shows a toast instead of the review when there is nothing to withdraw', async () => {
    setTrade({ step: 'balanceWithdrawal', kind: undefined });
    (callApiWithThrow as jest.Mock).mockRejectedValue(new Error('PerpsNothingToWithdraw'));
    const actions = buildWithdrawalActions();

    await getHandler('preparePerpsBalanceWithdrawal')(currentGlobal, actions);

    expect(currentGlobal.perps.trade).toBeUndefined();
    expect(actions.showError).toHaveBeenCalled();
  });

  it('requires a new confirmation after retrying a failed withdrawal refresh', async () => {
    setTrade({ step: 'balanceWithdrawal', kind: undefined, balanceWithdrawal: { ...quote, expiresAt: 0 } });
    (callApiWithThrow as jest.Mock).mockRejectedValueOnce(new Error('PerpsUnavailable')).mockResolvedValueOnce(quote);
    const actions = buildConfirmingWithdrawalActions();

    getHandler('confirmPerpsBalanceWithdrawal')(currentGlobal, actions);
    await actions.preparePerpsBalanceWithdrawal.mock.results[0].value;
    expect(currentGlobal.perps.trade?.error).toBe('PerpsUnavailable');

    await getHandler('preparePerpsBalanceWithdrawal')(currentGlobal, actions);
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'balanceWithdrawal', balanceWithdrawal: quote });
    expect(currentGlobal.perps.trade?.error).toBeUndefined();
  });

  it('warns and asks to confirm again when Confirm finds the amounts of an expired quote changed', async () => {
    setTrade({ step: 'balanceWithdrawal', kind: undefined, balanceWithdrawal: { ...quote, expiresAt: 0 } });
    (callApiWithThrow as jest.Mock).mockResolvedValue({
      ...quote, id: 'withdrawal-2', balance: '1.2', amount: '1.17', receiveAmount: '0.97',
    });
    const actions = buildConfirmingWithdrawalActions();

    getHandler('confirmPerpsBalanceWithdrawal')(currentGlobal, actions);
    await actions.preparePerpsBalanceWithdrawal.mock.results[0].value;

    expect(currentGlobal.perps.trade).toMatchObject({
      step: 'balanceWithdrawal',
      reviewNotice: 'PerpsBalanceWithdrawalUpdated',
      balanceWithdrawal: { id: 'withdrawal-2', receiveAmount: '0.97' },
    });
  });

  it('asks for the password at once when Confirm finds the amounts of an expired quote unchanged', async () => {
    setTrade({ step: 'balanceWithdrawal', kind: undefined, balanceWithdrawal: { ...quote, expiresAt: 0 } });
    (callApiWithThrow as jest.Mock).mockResolvedValue({ ...quote, id: 'withdrawal-2' });
    const actions = buildConfirmingWithdrawalActions();

    getHandler('confirmPerpsBalanceWithdrawal')(currentGlobal, actions);
    await actions.preparePerpsBalanceWithdrawal.mock.results[0].value;

    expect(currentGlobal.perps.trade).toMatchObject({
      step: 'balanceWithdrawalPassword',
      balanceWithdrawal: { id: 'withdrawal-2' },
    });
    expect(currentGlobal.perps.trade?.reviewNotice).toBeUndefined();
  });

  it('replaces the quote on the review without a warning when the amounts stay the same', async () => {
    setTrade({ step: 'balanceWithdrawal', kind: undefined, balanceWithdrawal: { ...quote, expiresAt: 0 } });
    (callApiWithThrow as jest.Mock).mockResolvedValue({ ...quote, id: 'withdrawal-2' });

    await getHandler('preparePerpsBalanceWithdrawal')(currentGlobal, buildWithdrawalActions());

    expect(currentGlobal.perps.trade).toMatchObject({
      step: 'balanceWithdrawal',
      balanceWithdrawal: { id: 'withdrawal-2' },
    });
    expect(currentGlobal.perps.trade?.reviewNotice).toBeUndefined();
  });

  it('keeps the withdrawal in its modal until the SDK submits it, then returns to the Futures home', async () => {
    setTrade({ step: 'balanceWithdrawalPassword', kind: undefined, balanceWithdrawal: quote });
    currentGlobal = {
      ...currentGlobal,
      isFuturesOpen: true,
      perps: {
        ...currentGlobal.perps,
        navigation: { screen: 'market', assetId: 'hyperliquid:hl:BTC' },
        feedback: { accountId: ACCOUNT_ID, operationId: 'previous', phase: 'done' },
      },
    };
    (persistPerpsSubmission as jest.Mock).mockImplementation((operation) => {
      setOperations(ACCOUNT_ID, [operation]);
    });
    const result = new Deferred<ApiPerpsOperation>();
    (callApiWithThrow as jest.Mock).mockReturnValue(result.promise);
    const actions = buildWithdrawalActions();
    actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));

    const submission = getHandler('submitPerpsBalanceWithdrawal')(currentGlobal, actions, { enclaveToken: 'token' });

    expect(callApiWithThrow).toHaveBeenCalledWith(
      'perpsExecuteBalanceWithdrawal', ACCOUNT_ID, 'token', quote.id, expect.any(String),
    );
    expect(currentGlobal.perps.trade?.step).toBe('progress');

    const id = reportSubmission(actions, 'withdrawal');
    expect(currentGlobal.perps.trade).toBeUndefined();
    expect(currentGlobal.perps.navigation.screen).toBe('home');
    expect(currentGlobal.perps.feedback).toBeUndefined();

    result.resolve(buildOperation({ id, assetId: 'USDC', kind: 'withdraw', state: 'completed', stage: 'finished' }));
    await submission;
    expect(currentGlobal.perps.trade).toBeUndefined();
  });

  it('reviews a new quote without closing the modal when the balance changed before signing', async () => {
    setTrade({ step: 'balanceWithdrawalPassword', kind: undefined, balanceWithdrawal: quote });
    (persistPerpsSubmission as jest.Mock).mockImplementation((operation) => {
      setOperations(ACCOUNT_ID, [operation]);
    });
    const result = new Deferred<ApiPerpsOperation>();
    (callApiWithThrow as jest.Mock).mockReturnValue(result.promise);
    const actions = buildWithdrawalActions();
    actions.apiUpdate.mockImplementation((update) => getHandler('apiUpdate')(currentGlobal, actions, update));

    const submission = getHandler('submitPerpsBalanceWithdrawal')(currentGlobal, actions, { enclaveToken: 'token' });
    const operation: ApiPerpsOperation = (persistPerpsSubmission as jest.Mock).mock.calls[0][0];

    expect(currentGlobal.perps.trade?.step).toBe('progress');

    result.resolve({ ...operation, state: 'failed', error: 'PerpsReviewChanged' });
    await submission;
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'balanceWithdrawal', operationId: undefined });
    expect(actions.preparePerpsBalanceWithdrawal).toHaveBeenCalled();
    expect(selectOperationBannerKeys(currentGlobal, {})).toEqual({});
  });

  it('shows why a withdrawal failed before its submission in the same modal', async () => {
    setTrade({ step: 'balanceWithdrawalPassword', kind: undefined, balanceWithdrawal: quote });
    (persistPerpsSubmission as jest.Mock).mockImplementation(() => undefined);
    (callApiWithThrow as jest.Mock).mockImplementation((_, ...args: string[]) => Promise.resolve(buildOperation({
      id: args[3], assetId: 'USDC', kind: 'withdraw', state: 'failed', error: 'PerpsWithdrawalPending',
    })));
    const actions = buildWithdrawalActions();

    await getHandler('submitPerpsBalanceWithdrawal')(currentGlobal, actions, { enclaveToken: 'token' });

    expect(currentGlobal.perps.trade).toMatchObject({ step: 'balanceWithdrawal', error: 'PerpsWithdrawalPending' });
  });
});

describe('late SDK replies', () => {
  it('do not reach a trade started after the request', async () => {
    setTrade({ step: 'review', kind: 'close' });
    let resolveQuote: (quote: ApiPerpsQuote) => void = () => undefined;
    (callApiWithThrow as jest.Mock).mockReturnValue(new Promise((resolve) => {
      resolveQuote = resolve;
    }));

    const preparing = getHandler('preparePerpsTrade')(currentGlobal, buildActions());
    currentGlobal = {
      ...currentGlobal,
      perps: {
        ...currentGlobal.perps,
        trade: { ...currentGlobal.perps.trade!, id: 'trade-2', assetId: 'hyperliquid:hl:ETH', step: 'form' },
      },
    };
    resolveQuote(buildQuote({ kind: 'close' }));
    await preparing;

    expect(currentGlobal.perps.trade).toMatchObject({ id: 'trade-2', step: 'form' });
    expect(currentGlobal.perps.trade?.quote).toBeUndefined();
  });

  it('do not change the trade of another account after the switch', async () => {
    setTrade({ quote: buildQuote() });
    (persistPerpsSubmission as jest.Mock).mockImplementation(() => undefined);
    let resolveOperation: (value: unknown) => void = () => undefined;
    (callApiWithThrow as jest.Mock).mockReturnValue(new Promise((resolve) => {
      resolveOperation = resolve;
    }));
    const actions = buildActions();

    const submitting = getHandler('submitPerpsTrade')(
      currentGlobal, actions, { enclaveToken: 'token', quoteId: 'quote-1' },
    );
    currentGlobal = {
      ...currentGlobal,
      currentAccountId: '1-mainnet',
      perps: { ...currentGlobal.perps, trade: { ...currentGlobal.perps.trade!, id: 'trade-2', step: 'form' } },
    };
    resolveOperation({ id: 'op', accountId: ACCOUNT_ID, state: 'completed' });
    await submitting;

    expect(currentGlobal.perps.trade).toMatchObject({ id: 'trade-2', step: 'form' });
    expect(actions.loadPerpsSnapshot).not.toHaveBeenCalled();
  });
});

describe('reconcilePerpsOperations', () => {
  it('reads back every unfinished operation except those running in this session', async () => {
    setTrade({});
    const earlier = buildOperation({ id: 'earlier', createdAt: 1 });
    const unknown = buildOperation({ id: 'unknown', state: 'unknown', createdAt: Date.now() + 60_000 });
    const running = buildOperation({ id: 'running', createdAt: Date.now() + 60_000 });
    const completed = buildOperation({ id: 'completed', state: 'completed' });
    setOperations('1-mainnet', [earlier, unknown, running, completed]);
    (callApi as jest.Mock).mockImplementation((_, __, operation: ApiPerpsOperation) => Promise.resolve(operation));

    await getHandler('reconcilePerpsOperations')(currentGlobal, buildActions());
    await getHandler('reconcilePerpsOperations')(currentGlobal, buildActions());

    expect(callApi).toHaveBeenCalledTimes(4);
    expect((callApi as jest.Mock).mock.calls.map(([, , operation]) => operation.id))
      .toEqual(['earlier', 'unknown', 'earlier', 'unknown']);
  });

  it('runs once while the previous run is in progress', async () => {
    setTrade({});
    setOperations('2-mainnet', [buildOperation({ id: 'earlier', state: 'unknown', createdAt: 1 })]);
    let resolve: (value?: unknown) => void = () => undefined;
    (callApi as jest.Mock).mockReturnValue(new Promise((done) => {
      resolve = done;
    }));

    const first = getHandler('reconcilePerpsOperations')(currentGlobal, buildActions());
    const second = getHandler('reconcilePerpsOperations')(currentGlobal, buildActions());
    resolve();
    await Promise.all([first, second]);

    expect(callApi).toHaveBeenCalledTimes(1);
  });
});

describe('switchPerpsTradeAccount', () => {
  const OTHER_ACCOUNT_ID = '1-mainnet';
  const PERPS_ACCOUNT = { type: 'mnemonic', byChain: { arbitrum: { address: '0x2' } } } as Account;

  function setSwitchTrade(trade: Partial<PerpsTradeState> = {}, otherAccount = PERPS_ACCOUNT) {
    setTrade({ step: 'selectAccount', ...trade });
    const accounts = currentGlobal.accounts!;
    currentGlobal = {
      ...currentGlobal,
      accounts: { ...accounts, byId: { ...accounts.byId, [OTHER_ACCOUNT_ID]: otherAccount } },
    };
  }

  // The chosen wallet becomes current, and its snapshot has not loaded yet
  function mockSwitch(cb?: NoneToVoidFunction) {
    (switchAccount as jest.Mock).mockImplementation((_, accountId: string) => {
      cb?.();
      currentGlobal = { ...currentGlobal, currentAccountId: accountId };
    });
  }

  function buildSnapshot(balance: string) {
    return {
      ...buildPerpsMarketFixture(),
      positions: [],
      spendableUsdcByDex: { '': balance },
      totalEquity: '0',
      totalPnl: '0',
      timestamp: Date.now(),
      unavailableDexs: [],
      tradingAvailability: { isAvailable: true },
    };
  }

  it('restores the original form when the selected wallet fails to activate', async () => {
    setSwitchTrade({ amount: '50', leverage: 5 });
    (switchAccount as jest.Mock).mockResolvedValueOnce(undefined);

    await getHandler('switchPerpsTradeAccount')(currentGlobal, buildActions(), { accountId: OTHER_ACCOUNT_ID });

    expect(currentGlobal.perps.trade).toMatchObject({
      id: 'trade-1', accountId: ACCOUNT_ID, step: 'form', amount: '50', leverage: 5,
    });
  });

  function setSwitchTradeWithBalance() {
    setSwitchTrade();
    currentGlobal = updatePerpsMarket(currentGlobal, {
      ...buildPerpsMarketFixture([
        {
          id: 'hyperliquid:hl:BTC', dex: '', maxLeverage: 5, tradingAvailability: { isAvailable: true },
        } as ApiPerpsMarketAsset,
      ]),
      limits: { minPositionMarginUsdc: '5', minOpenDepositUsdc: '10.2', minIncreaseDepositUsdc: '10.2' },
    });
    currentGlobal = updatePerpsSnapshot(currentGlobal, ACCOUNT_ID, buildSnapshot('0'));
    mockSwitch();
  }

  it('moves the open form to the chosen wallet before the switch and starts it over', async () => {
    setSwitchTrade({ amount: '50' });
    let accountIdDuringSwitch: string | undefined;
    mockSwitch(() => {
      accountIdDuringSwitch = currentGlobal.perps.trade?.accountId;
    });
    const actions = buildActions();

    await getHandler('switchPerpsTradeAccount')(currentGlobal, actions, { accountId: OTHER_ACCOUNT_ID });

    expect(accountIdDuringSwitch).toBe(OTHER_ACCOUNT_ID);
    expect(currentGlobal.perps.trade).toMatchObject({
      accountId: OTHER_ACCOUNT_ID, kind: 'open', step: 'form', amount: '', assetId: 'hyperliquid:hl:BTC', side: 'long',
    });
    expect(currentGlobal.perps.trade?.id).not.toBe('trade-1');
    expect(actions.loadPerpsFundingRequirements).toHaveBeenCalledTimes(1);
    // The tokens that pay through a route are those of the wallet that trades now
    expect(actions.loadPerpsDepositAssets).toHaveBeenCalledTimes(1);
  });

  it('defaults to Futures Balance when the new wallet already has enough USDC loaded', async () => {
    setSwitchTradeWithBalance();
    currentGlobal = updatePerpsSnapshot(currentGlobal, OTHER_ACCOUNT_ID, buildSnapshot('20'));
    const actions = buildActions();

    await getHandler('switchPerpsTradeAccount')(currentGlobal, actions, { accountId: OTHER_ACCOUNT_ID });

    expect(currentGlobal.perps.trade).toMatchObject({ step: 'form', fundingSource: 'balance' });
    expect(actions.loadPerpsFundingRequirements).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['20', false, 'balance'],
    ['2', false, 'bridge'],
    ['20', true, 'bridge'],
  ])('uses the first balance of %s USDC with manual selection %s', async (balance, isManual, expected) => {
    setSwitchTradeWithBalance();
    const actions = buildActions();

    await getHandler('switchPerpsTradeAccount')(currentGlobal, actions, { accountId: OTHER_ACCOUNT_ID });

    if (isManual) {
      getHandler('setPerpsTradeFundingSource')(currentGlobal, actions, { fundingSource: 'bridge' });
    }
    (callApi as jest.Mock).mockResolvedValueOnce(buildSnapshot(balance));
    await getHandler('loadPerpsSnapshot')(currentGlobal, actions);

    expect(currentGlobal.perps.trade?.fundingSource ?? 'bridge').toBe(expected);
    expect(actions.loadPerpsSnapshot).toHaveBeenCalledTimes(1);
    expect(actions.loadPerpsFundingRequirements).toHaveBeenCalledTimes(expected === 'balance' ? 2 : 1);
  });

  it('shares a slow snapshot across polls and reads again after it settles', async () => {
    setSwitchTradeWithBalance();
    const actions = buildActions();
    const load = () => getHandler('loadPerpsSnapshot')(currentGlobal, actions, { isFallback: true });
    const slow = new Deferred<unknown>();
    (callApi as jest.Mock).mockReturnValue(slow.promise);
    const first = load();
    const next = load();
    slow.resolve(buildSnapshot('30'));
    await Promise.all([first, next]);
    expect(callApi).toHaveBeenCalledTimes(1);
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perps?.snapshot?.spendableUsdcByDex?.['']).toBe('30');

    (callApi as jest.Mock).mockResolvedValueOnce(buildSnapshot('40'));
    await load();
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perps?.snapshot?.spendableUsdcByDex?.['']).toBe('40');
  });

  it('polls the replacement worker even while the old snapshot request is pending', async () => {
    setSwitchTradeWithBalance();
    const actions = buildActions();
    const load = () => getHandler('loadPerpsSnapshot')(currentGlobal, actions, { isFallback: true });
    const pending = new Deferred<unknown>();
    (callApi as jest.Mock).mockReturnValueOnce(pending.promise).mockResolvedValue(buildSnapshot('40'));

    const first = load();
    readyHandlers.forEach((handler) => handler());
    const next = load();
    pending.resolve(buildSnapshot('10'));
    await Promise.all([first, next]);

    expect(currentGlobal.byAccountId[ACCOUNT_ID].perps?.snapshot?.spendableUsdcByDex?.['']).toBe('40');
  });

  it('applies streamed balances over a pending read and resumes polling when the stream goes quiet', async () => {
    setSwitchTradeWithBalance();
    const actions = buildActions();
    const pending = new Deferred<unknown>();
    (callApi as jest.Mock).mockReturnValueOnce(pending.promise);
    const load = getHandler('loadPerpsSnapshot');
    const reading = load(currentGlobal, actions);
    const push = (accountId: string, balance: string, streamExpiresAt: number) => {
      const update = {
        type: 'updatePerpsPositions', accountId, streamExpiresAt, timestamp: Date.now(), positions: [],
        totalPnl: '0', totalEquity: '0',
        spendableUsdcByDex: { '': balance }, unavailableDexs: [],
      };
      updateHandlers.forEach((handler) => handler(currentGlobal, actions, update));
    };

    push(ACCOUNT_ID, '30', Date.now() + 20_000);
    push(OTHER_ACCOUNT_ID, '90', Date.now() + 20_000);
    const balance = () => currentGlobal.byAccountId[ACCOUNT_ID].perps?.snapshot?.spendableUsdcByDex?.[''];
    expect(balance()).toBe('30');
    pending.resolve(buildSnapshot('10'));
    await reading;
    expect(balance()).toBe('30');

    await load(currentGlobal, actions, { isFallback: true });
    expect(callApi).toHaveBeenCalledTimes(1);
    expect(actions.loadPerpsMarket).toHaveBeenCalledWith({ force: true });
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 20_000);
    try {
      push(ACCOUNT_ID, '10', Date.now() - 1);
      expect(balance()).toBe('30');
      (callApi as jest.Mock).mockResolvedValueOnce(buildSnapshot('40'));
      await load(currentGlobal, actions, { isFallback: true });
      expect(balance()).toBe('40');
    } finally {
      clock.mockRestore();
    }
  });

  it('moves an automatic source back to the wallet once the Futures Balance no longer covers the order', async () => {
    setSwitchTradeWithBalance();
    const actions = buildActions();
    await getHandler('switchPerpsTradeAccount')(currentGlobal, actions, { accountId: OTHER_ACCOUNT_ID });
    (callApi as jest.Mock).mockResolvedValueOnce(buildSnapshot('20'));
    await getHandler('loadPerpsSnapshot')(currentGlobal, actions);
    expect(currentGlobal.perps.trade?.fundingSource).toBe('balance');

    (callApi as jest.Mock).mockResolvedValueOnce(buildSnapshot('2'));
    await getHandler('loadPerpsSnapshot')(currentGlobal, actions);

    expect(currentGlobal.perps.trade?.fundingSource).toBe('bridge');
    expect(actions.loadPerpsFundingRequirements).toHaveBeenCalledTimes(3);
  });

  it.each([
    [true, { fundingSource: 'balance', depositTokenId: undefined }],
    [false, { fundingSource: undefined, depositTokenId: 'toncoin' }],
  ])('pays from the Futures Balance once it covers the order, unless the user picked the token (form picked: %s)',
    async (isAutomatic, expected) => {
      setSwitchTradeWithBalance();
      const actions = buildActions();
      await getHandler('switchPerpsTradeAccount')(currentGlobal, actions, { accountId: OTHER_ACCOUNT_ID });
      getHandler('setPerpsTradeFundingSource')(currentGlobal, actions, {
        depositTokenId: 'toncoin', ...(isAutomatic && { isAutomatic }),
      });

      (callApi as jest.Mock).mockResolvedValueOnce(buildSnapshot('20'));
      await getHandler('loadPerpsSnapshot')(currentGlobal, actions);

      expect(currentGlobal.perps.trade).toMatchObject(expected);
    });

  it('uses the live Futures Balance without requesting new wallet requirements', async () => {
    setSwitchTradeWithBalance();
    const actions = buildActions();
    await getHandler('switchPerpsTradeAccount')(currentGlobal, actions, { accountId: OTHER_ACCOUNT_ID });
    (callApi as jest.Mock).mockResolvedValueOnce(buildSnapshot('20'));
    await getHandler('loadPerpsSnapshot')(currentGlobal, actions);
    const trade = currentGlobal.perps.trade!;
    const funding = { usdcBalance: '20' } as PerpsTradeState['funding'];
    currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: { ...trade, funding } } };
    actions.loadPerpsFundingRequirements.mockClear();

    (callApi as jest.Mock).mockResolvedValueOnce(buildSnapshot('20'));
    await getHandler('loadPerpsSnapshot')(currentGlobal, actions);
    expect(actions.loadPerpsFundingRequirements).not.toHaveBeenCalled();

    (callApi as jest.Mock).mockResolvedValueOnce(buildSnapshot('30'));
    await getHandler('loadPerpsSnapshot')(currentGlobal, actions);
    expect(actions.loadPerpsFundingRequirements).not.toHaveBeenCalled();
  });

  it('leaves alone a form the user closed during the switch', async () => {
    setSwitchTrade();
    mockSwitch(() => {
      currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } };
    });
    const actions = buildActions();

    await getHandler('switchPerpsTradeAccount')(currentGlobal, actions, { accountId: OTHER_ACCOUNT_ID });

    expect(currentGlobal.perps.trade).toBeUndefined();
    expect(actions.loadPerpsFundingRequirements).not.toHaveBeenCalled();
  });

  it('ignores another wallet while a switch is in progress', async () => {
    setSwitchTrade({ accountId: OTHER_ACCOUNT_ID });

    await getHandler('switchPerpsTradeAccount')(currentGlobal, buildActions(), { accountId: '2-mainnet' });

    expect(switchAccount).not.toHaveBeenCalled();
    expect(currentGlobal.perps.trade?.accountId).toBe(OTHER_ACCOUNT_ID);
  });

  it('ignores a trade other than a new position', async () => {
    setSwitchTrade({ kind: 'edit' });
    const trade = currentGlobal.perps.trade;

    await getHandler('switchPerpsTradeAccount')(currentGlobal, buildActions(), { accountId: OTHER_ACCOUNT_ID });

    expect(switchAccount).not.toHaveBeenCalled();
    expect(currentGlobal.perps.trade).toBe(trade);
  });

  it.each([
    ['a view-only wallet', OTHER_ACCOUNT_ID, { ...PERPS_ACCOUNT, type: 'view' }],
    ['a wallet without an Arbitrum address', OTHER_ACCOUNT_ID, { ...PERPS_ACCOUNT, byChain: {} }],
    ['a wallet that does not exist', '2-mainnet', PERPS_ACCOUNT],
  ] as const)('refuses %s', async (_, accountId, otherAccount) => {
    setSwitchTrade({}, otherAccount as Account);
    const trade = currentGlobal.perps.trade;

    await getHandler('switchPerpsTradeAccount')(currentGlobal, buildActions(), { accountId });

    expect(switchAccount).not.toHaveBeenCalled();
    expect(currentGlobal.perps.trade).toBe(trade);
  });

  it('goes back to the form with its values when the user picks the current wallet', async () => {
    setSwitchTrade({ amount: '50', leverage: 5 });

    await getHandler('switchPerpsTradeAccount')(currentGlobal, buildActions(), { accountId: ACCOUNT_ID });

    expect(switchAccount).not.toHaveBeenCalled();
    expect(currentGlobal.perps.trade).toMatchObject({ id: 'trade-1', step: 'form', amount: '50', leverage: 5 });
  });

  it.each([
    ['opens the status when an order of the same market', { assetId: BTC_ASSET_ID }, true],
    ['closes the form when an order of another market', { assetId: ETH_ASSET_ID }, false],
    ['closes the form when a withdrawal', { kind: 'withdraw', assetId: PERPS_BALANCE_ASSET_ID }, false],
  ] as const)('%s blocks the new wallet', async (_, operation, isStatusOpened) => {
    setSwitchTrade();
    currentGlobal = {
      ...currentGlobal,
      byAccountId: {
        ...currentGlobal.byAccountId,
        [OTHER_ACCOUNT_ID]: {
          perpsOperations: { 'op-1': buildOperation({ accountId: OTHER_ACCOUNT_ID, ...operation }) },
        },
      },
    };
    mockSwitch();
    const actions = buildActions();

    await getHandler('switchPerpsTradeAccount')(currentGlobal, actions, { accountId: OTHER_ACCOUNT_ID });

    expect(actions.loadPerpsFundingRequirements).not.toHaveBeenCalled();
    if (isStatusOpened) {
      expect(actions.openPerpsOperation).toHaveBeenCalledWith({ operationId: 'op-1' });
      expect(actions.showToast).not.toHaveBeenCalled();
    } else {
      expect(actions.openPerpsOperation).not.toHaveBeenCalled();
      expect(currentGlobal.perps.trade).toBeUndefined();
      expect(actions.showToast).toHaveBeenCalledWith({
        message: 'An operation is still pending. Check its status before trading again.',
      });
    }
  });

  it('keeps the Back button of the wallet list away from the form that moved to another wallet', () => {
    setSwitchTrade({ accountId: OTHER_ACCOUNT_ID });

    expect(getHandler('setPerpsTradeStep')(currentGlobal, buildActions(), { step: 'form' })).toBeUndefined();
  });
});

describe('startPerpsTrade', () => {
  it('shows the pending order for the selected market while a newer deposit is being sent', async () => {
    setTrade({}, Date.now());
    currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } };
    const btc = buildOperation({ assetId: BTC_ASSET_ID, stage: 'trade', canOpenOtherMarkets: true });
    const gram = buildOperation({ id: 'op-2', assetId: 'hyperliquid:hl:GRAM', stage: 'deposit', createdAt: 2 });
    setOperations(ACCOUNT_ID, [btc, gram]);
    const actions = {
      ...buildActions(),
      openPerpsOperation(payload: { operationId: string }) {
        getHandler('openPerpsOperation')(currentGlobal, actions, payload);
      },
    };

    await getHandler('startPerpsTrade')(currentGlobal, actions, { kind: 'open', assetId: BTC_ASSET_ID, side: 'long' });
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'status', assetId: BTC_ASSET_ID, operationId: btc.id });
  });

  it('opens a new market without losing the order waiting for its deposit', async () => {
    setTrade({}, Date.now());
    currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } };
    const actions = { ...buildActions(), loadPerpsDepositAssets: jest.fn() };
    const sent = buildOperation({ assetId: 'hyperliquid:hl:ETH', stage: 'trade', canOpenOtherMarkets: true });
    setOperations(ACCOUNT_ID, [sent]);

    await getHandler('startPerpsTrade')(currentGlobal, actions, { kind: 'open', assetId: BTC_ASSET_ID, side: 'long' });
    expect(currentGlobal.perps.trade).toMatchObject({ assetId: BTC_ASSET_ID, step: 'form' });
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perpsOperations![sent.id]).toEqual(sent);
  });

  it('converts linked collateral to an editable budget only for the bound account', async () => {
    setTrade({}, Date.now());
    currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } };
    const actions = { ...buildActions(), switchToFutures: jest.fn(), loadPerpsDepositAssets: jest.fn() };
    const prefill = { accountId: ACCOUNT_ID, collateralUsdc: '42.75', leverage: 3 };
    const payload = { kind: 'open', assetId: 'hyperliquid:hl:BTC', side: 'short', prefill };
    const open = getHandler('startPerpsTrade');
    await open(currentGlobal, actions, { ...payload, prefill: { ...prefill, accountId: 'another-account' } });
    expect(currentGlobal.perps.trade).toBeUndefined();
    (callApiWithThrow as jest.Mock).mockResolvedValueOnce({ amount: '43.33', isFromBalance: true });
    await open(currentGlobal, actions, payload);
    expect(callApiWithThrow).toHaveBeenCalledWith('perpsGetOpenBudget', ACCOUNT_ID, expect.objectContaining({
      amount: '42.75', side: 'short', leverage: 3,
    }));
    expect(currentGlobal.perps.trade).toMatchObject({
      accountId: ACCOUNT_ID, assetId: payload.assetId, step: 'form', side: 'short', amount: '43.33', leverage: 3,
    });
    expect(actions.preparePerpsTrade).not.toHaveBeenCalled();

    // A cold chat can change wallets while the SDK is loading the original wallet's snapshot.
    const snapshot = currentGlobal.byAccountId[ACCOUNT_ID].perps!.snapshot!;
    const otherId = '1-mainnet';
    const accounts = currentGlobal.accounts!;
    currentGlobal = {
      ...currentGlobal,
      accounts: { ...accounts, byId: { ...accounts.byId, [otherId]: accounts.byId[ACCOUNT_ID] } },
      byAccountId: { [otherId]: currentGlobal.byAccountId[ACCOUNT_ID] },
      perps: { ...currentGlobal.perps, trade: undefined },
    };
    const loading = new Deferred<typeof snapshot>();
    (callApi as jest.Mock).mockReturnValueOnce(loading.promise);
    (getPromiseActions as jest.Mock).mockReturnValueOnce({
      loadPerpsSnapshot: () => getHandler('loadPerpsSnapshot')(currentGlobal, actions),
    });
    const pending = open(currentGlobal, actions, payload);
    currentGlobal = { ...currentGlobal, currentAccountId: otherId };
    loading.resolve(snapshot);
    await pending;
    expect(currentGlobal.perps.trade).toBeUndefined();
  });

  it('pays a retried open from the Futures balance its deposit reached, before the balance shows it', async () => {
    setTrade({});
    currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } };
    const actions = { ...buildActions(), loadPerpsDepositAssets: jest.fn() };

    await getHandler('startPerpsTrade')(currentGlobal, actions, {
      kind: 'open',
      assetId: 'hyperliquid:hl:BTC',
      side: 'long',
      form: { amount: '50', leverage: 2, isPaidFromBalance: true },
    });

    expect(currentGlobal.perps.trade).toMatchObject({
      kind: 'open', amount: '50', fundingSource: 'balance', hasSelectedFundingSource: true,
    });
  });

  it('declines a prepared ticket when refreshing stale positions finds the market already open', async () => {
    setTrade({});
    const assetId = 'hyperliquid:hl:BTC';
    const snapshot = currentGlobal.byAccountId[ACCOUNT_ID].perps!.snapshot!;
    currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } };
    const actions = { ...buildActions(), switchToFutures: jest.fn(), loadPerpsDepositAssets: jest.fn() };
    (callApi as jest.Mock).mockResolvedValueOnce({ ...snapshot, timestamp: Date.now(), positions: [{ assetId }] });
    (getPromiseActions as jest.Mock).mockReturnValueOnce({
      loadPerpsSnapshot: () => getHandler('loadPerpsSnapshot')(currentGlobal, actions),
    });
    await getHandler('startPerpsTrade')(currentGlobal, actions, {
      kind: 'open', side: 'short', assetId, prefill: { accountId: ACCOUNT_ID },
    });
    expect(currentGlobal.perps.trade).toBeUndefined();
    expect(actions.showError).toHaveBeenCalledWith({
      error: 'You already have a position in this market. Edit that position instead.',
    });
  });

  it('opens a cold ticket after a concurrent refresh publishes the newer snapshot', async () => {
    setTrade({}, Date.now());
    const snapshot = currentGlobal.byAccountId[ACCOUNT_ID].perps!.snapshot!;
    currentGlobal = { ...currentGlobal, byAccountId: {}, perps: { ...currentGlobal.perps, trade: undefined } };
    const actions = { ...buildActions(), switchToFutures: jest.fn(), loadPerpsDepositAssets: jest.fn() };
    const load = () => getHandler('loadPerpsSnapshot')(currentGlobal, actions);
    (getPromiseActions as jest.Mock).mockReturnValueOnce({ loadPerpsSnapshot: load });
    const first = new Deferred<typeof snapshot>();
    const second = new Deferred<typeof snapshot>();
    (callApi as jest.Mock).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const opening = getHandler('startPerpsTrade')(currentGlobal, actions, {
      kind: 'open', side: 'long', assetId: 'hyperliquid:hl:BTC', prefill: { accountId: ACCOUNT_ID },
    });
    const refresh = load();
    first.resolve(snapshot);
    await new Promise((resolve) => setTimeout(resolve, 0));
    second.resolve(snapshot);
    await Promise.all([opening, refresh]);
    expect(actions.showError).not.toHaveBeenCalled();
    expect(currentGlobal.perps.trade).toMatchObject({ step: 'form', side: 'long', accountId: ACCOUNT_ID });
  });

  it.each([
    ['close', 'isolated', 'review'], ['edit', 'isolated', 'form'],
    ['close', 'cross', 'review'], ['edit', 'cross', undefined],
  ] as const)(
    'checks the fresh position and margin mode for a %s link to a %s position',
    async (kind, type, step) => {
      setTrade({}, Date.now());
      const position: ApiPerpsAccountPosition = {
        id: `${ACCOUNT_ID}/${BTC_ASSET_ID}`,
        assetId: BTC_ASSET_ID,
        dex: '',
        side: 'short',
        size: '0.001',
        collateral: '10',
        equity: '10',
        raw: {
          coin: 'BTC',
          entryPx: '30000',
          leverage: { type, value: 3 },
          liquidationPx: '40000',
          marginUsed: '10',
          maxTradeSzs: ['1', '1'],
          positionValue: '30',
          returnOnEquity: '0',
          szi: '-0.001',
          unrealizedPnl: '0',
        },
      };
      const snapshot = {
        ...buildPerpsMarketFixture(), ...currentGlobal.byAccountId[ACCOUNT_ID].perps!.snapshot!,
      };
      currentGlobal = updatePerpsSnapshot(
        { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } },
        ACCOUNT_ID, { ...snapshot, positions: [position] },
      );

      const actions = { ...buildActions(), switchToFutures: jest.fn(), loadPerpsDepositAssets: jest.fn() };
      const reload = { loadPerpsSnapshot: () => getHandler('loadPerpsSnapshot')(currentGlobal, actions) };
      (getPromiseActions as jest.Mock).mockReturnValueOnce(reload).mockReturnValueOnce(reload);
      (callApi as jest.Mock)
        .mockResolvedValueOnce({ ...snapshot, positions: [] })
        .mockResolvedValueOnce({ ...snapshot, positions: [position] });
      const startTrade = getHandler('startPerpsTrade');
      const payload = { kind, assetId: BTC_ASSET_ID, positionLink: { accountId: ACCOUNT_ID, side: 'short' } };

      await startTrade(currentGlobal, actions, payload);
      expect(currentGlobal.perps.trade).toBeUndefined();
      expect(actions.showError).toHaveBeenCalledTimes(1);
      expect(actions.switchToFutures).not.toHaveBeenCalled();

      await startTrade(currentGlobal, actions, payload);
      if (!step) {
        expect(currentGlobal.perps.trade).toBeUndefined();
        expect(actions.showError).toHaveBeenCalledTimes(2);
        expect(actions.switchToFutures).not.toHaveBeenCalled();
        return;
      }
      expect(currentGlobal.perps.trade).toMatchObject({
        accountId: ACCOUNT_ID, kind, step, assetId: BTC_ASSET_ID, side: 'short',
      });
      expect(actions.switchToFutures).toHaveBeenCalledTimes(1);
      expect(actions.preparePerpsTrade).toHaveBeenCalledTimes(kind === 'close' ? 1 : 0);
    },
  );

  it('closes a position while a filled close of another market waits for its withdrawal', () => {
    setTrade({});
    const position = {
      id: `${ACCOUNT_ID}/hyperliquid:hl:BTC`,
      assetId: 'hyperliquid:hl:BTC',
      side: 'long',
      collateral: '10',
      raw: { leverage: { value: 3 } },
    } as unknown as ApiPerpsAccountPosition;
    const withoutTrade = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } };
    currentGlobal = updatePerpsSnapshot(withoutTrade, ACCOUNT_ID, {
      ...currentGlobal.byAccountId[ACCOUNT_ID].perps!.snapshot!,
      ...buildPerpsMarketFixture(),
      positions: [position],
    });
    setOperations(ACCOUNT_ID, [buildOperation({
      kind: 'close', assetId: 'hyperliquid:hl:ETH', state: 'partial', orderStatus: 'filled', orderId: 1,
    })]);
    const actions = buildActions();

    getHandler('startPerpsTrade')(currentGlobal, actions, { assetId: 'hyperliquid:hl:BTC', kind: 'close' });

    expect(actions.openPerpsOperation).not.toHaveBeenCalled();
    expect(currentGlobal.perps.trade).toMatchObject({ kind: 'close', step: 'review', withdrawToWallet: false });
    expect(actions.preparePerpsTrade).toHaveBeenCalled();
  });

  it.each([
    ['opens the status of an order of the same market', { kind: 'increase', assetId: BTC_ASSET_ID }, true],
    ['only tells that an order of another market is pending', { kind: 'increase', assetId: ETH_ASSET_ID }, false],
    ['only tells that a withdrawal is pending', { kind: 'withdraw', assetId: PERPS_BALANCE_ASSET_ID }, false],
  ] as const)('Close Position %s', (_, operation, isStatusOpened) => {
    setTrade({});
    const position = {
      id: `${ACCOUNT_ID}/${BTC_ASSET_ID}`,
      assetId: BTC_ASSET_ID,
      side: 'long',
      collateral: '10',
      raw: { leverage: { value: 3 } },
    } as unknown as ApiPerpsAccountPosition;
    const withoutTrade = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } };
    currentGlobal = updatePerpsSnapshot(withoutTrade, ACCOUNT_ID, {
      ...currentGlobal.byAccountId[ACCOUNT_ID].perps!.snapshot!,
      ...buildPerpsMarketFixture(),
      positions: [position],
    });
    setOperations(ACCOUNT_ID, [buildOperation(operation)]);
    const actions = buildActions();

    getHandler('startPerpsTrade')(currentGlobal, actions, { assetId: BTC_ASSET_ID, kind: 'close' });

    expect(currentGlobal.perps.trade).toBeUndefined();
    expect(actions.preparePerpsTrade).not.toHaveBeenCalled();
    if (isStatusOpened) {
      expect(actions.openPerpsOperation).toHaveBeenCalledWith({ operationId: 'op-1' });
      expect(actions.showToast).not.toHaveBeenCalled();
    } else {
      expect(actions.openPerpsOperation).not.toHaveBeenCalled();
      expect(actions.showToast).toHaveBeenCalledWith({
        message: 'An operation is still pending. Check its status before trading again.',
      });
    }
  });
});

describe('loadPerpsHistory', () => {
  function pushHistory(history: AnyLiteral, accountId = ACCOUNT_ID) {
    const actions = buildActions();
    updateHandlers.forEach((handler) => handler(currentGlobal, actions, {
      type: 'updatePerpsHistory', accountId, history,
    }));
  }

  it('keeps the venue fill and the pushed statuses and ignores foreign or disabled pushes', async () => {
    setTrade({});
    currentGlobal = { ...currentGlobal, isTransportEnabled: true };
    const actions = buildActions();
    const pending = new Deferred<unknown>();
    (callApi as jest.Mock).mockReturnValueOnce(pending.promise);
    const reading = getHandler('loadPerpsHistory')(currentGlobal, actions, { source: 'public' });
    const page = (status: string, leverageStatus = status) => ({
      fills: [], hasActivity: true, marginTopUps: [{ activityId: 'top-up', timestamp: 1, status }],
      leverageChanges: [{ activityId: 'leverage', timestamp: 2, status: leverageStatus }],
    });

    const pushed = { activityId: 'open', time: 2, coin: 'BTC', fee: '1' };
    pushHistory({ ...page('pending'), nextMarginTopUpCursor: 'journal' });
    pushHistory({
      ...page('completed', 'pending'), fills: [pushed], nextCursor: 'older', nextMarginTopUpCursor: 'journal',
    });
    const fill = { activityId: 'close', time: 3, coin: 'BTC', closedPnl: '5' };
    const reply = page('pending', 'completed');
    pending.resolve({
      ...reply,
      fills: [fill, { ...pushed, fee: '0' }],
      nextCursor: 'overlap',
      marginTopUps: [...reply.marginTopUps, { activityId: 'new', timestamp: 3, status: 'completed' }],
    });
    await reading;
    pushHistory(page('failed'), '1-mainnet');
    currentGlobal = { ...currentGlobal, isTransportEnabled: false };
    pushHistory(page('failed'));
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perps?.history).toMatchObject({
      fills: [fill, pushed], nextCursor: 'older', nextMarginTopUpCursor: 'journal',
      marginTopUps: [{ activityId: 'new', status: 'completed' }, { activityId: 'top-up', status: 'completed' }],
      leverageChanges: [{ activityId: 'leverage', status: 'completed' }],
    });
  });

  it('loads trades between a fresh reply and a stored snapshot pushed during the read', async () => {
    setTrade({});
    currentGlobal = { ...currentGlobal, isTransportEnabled: true };
    const stored = { fills: [{ activityId: 'old', time: 1 }], hasActivity: true };
    const latest = {
      fills: [{ activityId: 'new3', time: 4 }, { activityId: 'new2', time: 3 }], nextCursor: 'gap', hasActivity: true,
    };
    pushHistory(stored);
    const pending = new Deferred<unknown>();
    (callApi as jest.Mock).mockReturnValueOnce(pending.promise);
    const load = getHandler('loadPerpsHistory');
    const reading = load(currentGlobal, buildActions(), { source: 'public' });
    pushHistory(stored);
    pending.resolve(latest);
    await reading;
    pushHistory(latest);
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perps?.history?.nextCursor).toBe('gap');

    (callApi as jest.Mock).mockResolvedValueOnce({ fills: [{ activityId: 'new1', time: 2 }], hasActivity: true });
    await load(currentGlobal, buildActions(), { isNextPage: true });
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perps?.history?.fills.map((fill) => fill.activityId))
      .toEqual(['new3', 'new2', 'new1', 'old']);
  });

  it('keeps the gap opened by a push while the other cursor advances', async () => {
    setTrade({});
    currentGlobal = { ...currentGlobal, isTransportEnabled: true };
    const first = {
      fills: [{ activityId: 'trade', time: 3 }], nextCursor: 'trades',
      marginTopUps: [{ activityId: 'margin', timestamp: 3 }], nextMarginTopUpCursor: 'journal', hasActivity: true,
    };
    pushHistory(first);
    const pending = new Deferred<unknown>();
    (callApi as jest.Mock).mockReturnValueOnce(pending.promise);
    const reading = getHandler('loadPerpsHistory')(currentGlobal, buildActions(), { isNextPage: true });
    const latest = { ...first, fills: [{ activityId: 'new', time: 5 }], nextCursor: 'gap' };
    pushHistory(latest);
    pending.resolve({
      fills: [{ activityId: 'old', time: 1 }],
      marginTopUps: [{ activityId: 'older', timestamp: 1 }], nextMarginTopUpCursor: 'more', hasActivity: true,
    });
    await reading;
    pushHistory(latest);
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perps?.history).toMatchObject({
      fills: [{ activityId: 'new' }, { activityId: 'trade' }, { activityId: 'old' }],
      nextCursor: 'gap', nextMarginTopUpCursor: 'more',
    });
  });

  it.each([
    ['remembers that the account has never traded', undefined, false, false],
    ['remembers that the account has traded', undefined, true, true],
    ['keeps past trades after a page without them', true, false, true],
  ])('%s', async (_, hasActivityHistory, hasActivity, expected) => {
    setTrade({});
    currentGlobal = updateAccountPerps(currentGlobal, ACCOUNT_ID, { hasActivityHistory });
    (callApi as jest.Mock).mockResolvedValue({ fills: [], marginTopUps: [], hasActivity });

    await getHandler('loadPerpsHistory')(currentGlobal, buildActions());

    expect(currentGlobal.byAccountId[ACCOUNT_ID].perps?.hasActivityHistory).toBe(expected);
  });

  it('keeps the latest fill when a routine refresh overlaps a public history read', async () => {
    setTrade({});
    const fill = { activityId: 'latest', time: 1, coin: 'BTC', feeToken: 'USDC' } as ApiPerpsFill;
    const pending = new Deferred<unknown>();
    (callApi as jest.Mock).mockReturnValueOnce(pending.promise).mockResolvedValue({ fills: [fill] });

    const loadHistory = getHandler('loadPerpsHistory');
    const reading = loadHistory(currentGlobal, buildActions(), { source: 'public' });
    await loadHistory(currentGlobal, buildActions());
    const history = currentGlobal.byAccountId[ACCOUNT_ID].perps?.history;
    pending.resolve({ fills: [] });
    await reading;

    const page = { marginTopUpLimit: 20 };
    expect(callApi).toHaveBeenNthCalledWith(1, 'perpsGetActivityHistory', ACCOUNT_ID, page, 'public');
    expect(callApi).toHaveBeenNthCalledWith(2, 'perpsGetActivityHistory', ACCOUNT_ID, page, 'public');
    expect(history?.fills).toEqual([fill]);

    await loadHistory(currentGlobal, buildActions());
    expect(callApi).toHaveBeenLastCalledWith('perpsGetActivityHistory', ACCOUNT_ID, page, undefined);
  });

  it('keeps the next page that arrives during a refresh', async () => {
    setTrade({});
    const newer = { activityId: 'newer', time: 2, coin: 'BTC', feeToken: 'USDC' } as ApiPerpsFill;
    const older = { activityId: 'older', time: 1, coin: 'BTC', feeToken: 'USDC' } as ApiPerpsFill;
    currentGlobal = updateAccountPerps(currentGlobal, ACCOUNT_ID, {
      history: { fills: [newer], nextCursor: 'cursor-1', fetchedAt: 1 },
    });
    const nextPage = new Deferred<unknown>();
    const refresh = new Deferred<unknown>();
    (callApi as jest.Mock).mockImplementation((_, __, options?: { cursor: string }) => (
      options?.cursor ? nextPage.promise : refresh.promise
    ));

    const loadingNextPage = getHandler('loadPerpsHistory')(currentGlobal, buildActions(), { isNextPage: true });
    const refreshing = getHandler('loadPerpsHistory')(currentGlobal, buildActions());
    nextPage.resolve({ fills: [older], nextCursor: 'cursor-2' });
    refresh.resolve({ fills: [newer], nextCursor: 'cursor-1' });
    await Promise.all([loadingNextPage, refreshing]);

    expect(currentGlobal.byAccountId[ACCOUNT_ID].perps?.history).toMatchObject({
      fills: [newer, older], nextCursor: 'cursor-2',
    });
  });

  it('ends the loading of the previous account after a switch', async () => {
    setTrade({});
    const otherAccountId = '1-mainnet';
    currentGlobal = {
      ...updateAccountPerps(currentGlobal, ACCOUNT_ID, { history: { fills: [], fetchedAt: 1 } }),
      accounts: {
        ...currentGlobal.accounts!,
        byId: {
          ...currentGlobal.accounts!.byId,
          [otherAccountId]: { type: 'mnemonic', byChain: { arbitrum: { address: '0x2' } } },
        },
      },
    };
    const reply = new Deferred<unknown>();
    (callApi as jest.Mock).mockReturnValueOnce(reply.promise).mockResolvedValueOnce({ fills: [] });

    const loadingPrevious = getHandler('loadPerpsHistory')(currentGlobal, buildActions());
    currentGlobal = { ...currentGlobal, currentAccountId: otherAccountId };
    await getHandler('loadPerpsHistory')(currentGlobal, buildActions());
    reply.resolve({ fills: [] });
    await loadingPrevious;

    expect(currentGlobal.byAccountId[ACCOUNT_ID].perps?.history?.isLoading).toBeUndefined();
  });
});

describe('loadPerpsMarketDetail', () => {
  const BTC_ID = 'hyperliquid:hl:BTC';

  function buildDetail(markPx: string) {
    return { asset: { id: BTC_ID, context: { markPx } }, history: { fills: [] } };
  }

  it('continues a market journal without reloading an exhausted trade history', async () => {
    setTrade({});
    const detail = { ...buildDetail('101'), history: { fills: [], marginTopUps: [], nextMarginTopUpCursor: 'older' } };
    (callApi as jest.Mock).mockResolvedValueOnce(detail).mockResolvedValueOnce({ fills: [], marginTopUps: [] });
    const load = getHandler('loadPerpsMarketDetail');
    await load(currentGlobal, buildActions(), { assetId: BTC_ID });
    await load(currentGlobal, buildActions(), { assetId: BTC_ID, isNextPage: true });

    expect(callApi).toHaveBeenLastCalledWith('perpsGetActivityHistory', ACCOUNT_ID, {
      marginTopUpLimit: 20, marginTopUpCursor: 'older', marginTopUpAsset: BTC_ID,
    });
    const market = currentGlobal.byAccountId[ACCOUNT_ID].perps?.marketDetailById?.[BTC_ID];
    expect(market?.asset).toEqual(detail.asset);
    expect(market?.history?.nextMarginTopUpCursor).toBeUndefined();
  });

  it('updates the catalogue on the first detail and on delisting, but skips price-only refreshes', async () => {
    setTrade({});
    const history = { fills: [], nextCursor: 'older' };
    (callApi as jest.Mock)
      .mockResolvedValueOnce({ ...buildDetail('101'), history })
      .mockResolvedValueOnce({ ...buildDetail('102'), history });

    await getHandler('loadPerpsMarketDetail')(currentGlobal, buildActions(), { assetId: BTC_ID });
    const { market } = currentGlobal.perps;
    await getHandler('loadPerpsMarketDetail')(currentGlobal, buildActions(), { assetId: BTC_ID });

    expect(market?.assets[0]).toMatchObject({ context: { markPx: '101' } });
    expect(currentGlobal.perps.market).toBe(market);
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perps?.marketDetailById?.[BTC_ID]?.asset)
      .toMatchObject({ context: { markPx: '102' } });

    const detail = buildDetail('103');
    const delisted = { ...detail, asset: { ...detail.asset, isDelisted: true } };
    (callApi as jest.Mock).mockResolvedValueOnce(delisted);
    await getHandler('loadPerpsMarketDetail')(currentGlobal, buildActions(), { assetId: BTC_ID, isNextPage: true });
    expect(currentGlobal.perps.market?.assets[0].isDelisted).toBe(true);

    currentGlobal = updatePerpsMarket(currentGlobal, market!);
    (callApi as jest.Mock).mockResolvedValueOnce(delisted);
    await getHandler('loadPerpsMarketDetail')(currentGlobal, buildActions(), { assetId: BTC_ID });
    expect(currentGlobal.perps.market?.assets[0].isDelisted).toBe(true);
  });

  it('keeps a delisting from a refresh when an older page of trades arrives later', async () => {
    setTrade({});
    const older = new Deferred<unknown>();
    const detail = buildDetail('101');
    (callApi as jest.Mock)
      .mockResolvedValueOnce({ ...detail, history: { fills: [], nextCursor: 'older' } })
      .mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce({ ...detail, asset: { ...detail.asset, isDelisted: true } });
    const load = getHandler('loadPerpsMarketDetail');
    await load(currentGlobal, buildActions(), { assetId: BTC_ID });
    const loading = load(currentGlobal, buildActions(), { assetId: BTC_ID, isNextPage: true });
    await load(currentGlobal, buildActions(), { assetId: BTC_ID });
    older.resolve(detail);
    await loading;

    expect(currentGlobal.perps.market?.assets[0].isDelisted).toBe(true);
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perps?.marketDetailById?.[BTC_ID]?.asset?.isDelisted).toBe(true);
  });

  it('keeps history with the previous wallet without restoring a market delisted in the new wallet', async () => {
    setTrade({});
    const otherAccountId = '1-mainnet';
    const accounts = currentGlobal.accounts!;
    const otherAccount: Account = { type: 'mnemonic', byChain: { arbitrum: { address: '0x2' } } };
    currentGlobal = {
      ...currentGlobal,
      accounts: { ...accounts, byId: { ...accounts.byId, [otherAccountId]: otherAccount } },
    };
    const reply = new Deferred<unknown>();
    const detail = buildDetail('102');
    (callApi as jest.Mock).mockReturnValueOnce(reply.promise)
      .mockResolvedValueOnce({ ...detail, asset: { ...detail.asset, isDelisted: true } });
    const load = getHandler('loadPerpsMarketDetail');
    const previous = load(currentGlobal, buildActions(), { assetId: BTC_ID });
    currentGlobal = { ...currentGlobal, currentAccountId: otherAccountId };
    await load(currentGlobal, buildActions(), { assetId: BTC_ID });
    reply.resolve({ ...buildDetail('101'), history: { fills: [{ activityId: 'old', time: 1 }] } });
    await previous;

    expect(currentGlobal.perps.market?.assets[0].isDelisted).toBe(true);
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perps?.marketDetailById?.[BTC_ID]?.history?.fills)
      .toMatchObject([{ activityId: 'old' }]);
    expect(currentGlobal.byAccountId[otherAccountId].perps?.marketDetailById?.[BTC_ID]?.history?.fills).toEqual([]);
  });

  it('merges the older trades without undoing a delisting from a catalogue refresh', async () => {
    setTrade({});
    const reply = new Deferred<unknown>();
    const detail = buildDetail('101');
    const delisted = {
      ...currentGlobal.perps.market!.assets[0], isDelisted: true, tradingAvailability: { isAvailable: false },
    };
    (callApi as jest.Mock)
      .mockResolvedValueOnce({ ...detail, history: { fills: [], nextCursor: 'older' } })
      .mockReturnValueOnce(reply.promise)
      .mockResolvedValueOnce(buildPerpsMarketFixture([delisted]));
    const load = getHandler('loadPerpsMarketDetail');
    await load(currentGlobal, buildActions(), { assetId: BTC_ID });
    const loading = load(currentGlobal, buildActions(), { assetId: BTC_ID, isNextPage: true });
    await getHandler('loadPerpsMarket')(currentGlobal, buildActions());
    reply.resolve({ ...buildDetail('100'), history: { fills: [{ activityId: 'older', time: 1 }] } });
    await loading;

    expect(currentGlobal.perps.market?.assets[0]).toMatchObject({
      isDelisted: true, tradingAvailability: { isAvailable: false },
    });
    expect(currentGlobal.byAccountId[ACCOUNT_ID].perps?.marketDetailById?.[BTC_ID]).toMatchObject({
      asset: { context: { markPx: '101' } }, history: { fills: [{ activityId: 'older' }] },
    });
  });

  it('asks for the description in the interface language, and reads again once the language changed', async () => {
    setTrade({});
    currentGlobal = { ...currentGlobal, settings: { ...currentGlobal.settings, langCode: 'ru' } };
    const reply = new Deferred<unknown>();
    const german = buildDetail('102');
    (callApi as jest.Mock).mockReturnValueOnce(reply.promise)
      .mockResolvedValueOnce({ ...german, asset: { ...german.asset, description: 'Deutsch' } });
    const actions = buildActions();

    const loading = getHandler('loadPerpsMarketDetail')(currentGlobal, actions, { assetId: BTC_ID });
    currentGlobal = { ...currentGlobal, settings: { ...currentGlobal.settings, langCode: 'de' } };
    const russian = buildDetail('101');
    reply.resolve({ ...russian, asset: { ...russian.asset, description: 'RU' } });
    await loading;

    expect(callApi).toHaveBeenLastCalledWith('perpsGetAssetDetail', ACCOUNT_ID, BTC_ID, { marginTopUpLimit: 20 }, 'ru');
    expect(actions.loadPerpsMarketDetail).toHaveBeenCalledWith({ assetId: BTC_ID });

    await getHandler('loadPerpsMarketDetail')(currentGlobal, actions, { assetId: BTC_ID });

    expect(callApi).toHaveBeenLastCalledWith('perpsGetAssetDetail', ACCOUNT_ID, BTC_ID, { marginTopUpLimit: 20 }, 'de');
    expect(actions.loadPerpsMarketDetail).toHaveBeenCalledTimes(1);
    expect(selectPerpsAssetDescription(currentGlobal, BTC_ID)).toBe('Deutsch');
  });
});

describe('updatePerpsPrices', () => {
  it('keeps the streamed data apart from the market assets and their sections', () => {
    const btc = {
      id: BTC_ASSET_ID, name: 'BTC', sparkline: [1, 2],
      context: { markPx: '100', midPx: '100', prevDayPx: '100', percentChange24h: 0, funding: '0.0001' },
    } as unknown as ApiPerpsMarketAsset;
    const eth = { id: 'hyperliquid:hl:ETH', name: 'ETH', context: { markPx: '10' } } as unknown as ApiPerpsMarketAsset;
    const market = buildPerpsMarketFixture([btc, eth]);
    market.marketSections = [{ id: 'featured', assets: [btc] } as unknown as ApiPerpsMarketSection];
    currentGlobal = updatePerpsMarket(currentGlobal, market, 'en');
    const { market: shownMarket } = currentGlobal.perps;
    const prices = {
      [BTC_ASSET_ID]: { markPx: '110', midPx: '110.5', percentChange24h: 10 },
      'hyperliquid:hl:SOL': { markPx: '1', midPx: '1', percentChange24h: 0 },
    };

    getHandler('apiUpdate')(currentGlobal, buildActions(), { type: 'updatePerpsPrices', prices });

    const { perps } = jest.mocked(setGlobal).mock.calls[0][0];
    expect(perps.market).toBe(shownMarket);
    expect(perps.liveContextById).toEqual(prices);
  });

  it('keeps the accounts state', () => {
    setTrade({});
    currentGlobal = updatePerpsMarket(currentGlobal, buildPerpsMarketFixture(), 'en');
    currentGlobal = updateAccountPerps(currentGlobal, ACCOUNT_ID, { marketDetailById: { 'hl:other': {} } });
    const { byAccountId } = currentGlobal;

    getHandler('apiUpdate')(currentGlobal, buildActions(), {
      type: 'updatePerpsPrices',
      prices: { [BTC_ASSET_ID]: { markPx: '110', midPx: '110.5', percentChange24h: 10 } },
    });

    expect(jest.mocked(setGlobal).mock.calls[0][0].byAccountId).toBe(byAccountId);
  });
});

describe('updatePerpsAssets', () => {
  it.each([
    ['rebuilds the market from a newer catalogue', 'en', 2, true],
    ['skips the catalogue the market is built from', 'en', 1, false],
    ['skips a catalogue of another language', 'ru', 2, false],
  ])('%s', (_, langCode, fetchedAt, shouldLoad) => {
    setTrade({});
    currentGlobal = updatePerpsMarket(currentGlobal, buildPerpsMarketFixture(), 'en');
    const actions = buildActions();

    getHandler('apiUpdate')(currentGlobal, actions, {
      type: 'updatePerpsAssets', assets: { assetsByChain: {}, sections: [] }, langCode, fetchedAt,
    });

    expect(actions.loadPerpsMarket).toHaveBeenCalledTimes(shouldLoad ? 1 : 0);
  });
});

describe('retryPerpsOrder', () => {
  const ASSET_ID = 'hyperliquid:hl:BTC';
  const increase = buildOperation({ kind: 'increase', state: 'completed', stage: 'finished' });
  const quote = buildQuote({ kind: 'increase', side: 'long', inputAmount: '150', previousCollateral: '100' });

  function setPositionShown(side: 'long' | 'short', collateral: string, operation: ApiPerpsOperation) {
    setTrade({}, Date.now());
    const accountState = currentGlobal.byAccountId[ACCOUNT_ID];
    const snapshot = accountState.perps!.snapshot!;
    currentGlobal = {
      ...currentGlobal,
      isFuturesOpen: true,
      perps: { ...currentGlobal.perps, trade: undefined, navigation: { screen: 'position', assetId: ASSET_ID } },
      byAccountId: {
        [ACCOUNT_ID]: {
          ...accountState,
          perps: {
            ...accountState.perps,
            snapshot: {
              ...snapshot,
              positions: [{
                assetId: ASSET_ID, side, collateral, raw: { leverage: { type: 'isolated', value: 2 } },
              } as ApiPerpsAccountPosition],
            },
          },
          perpsOperations: { [operation.id]: operation },
          perpsReceipts: { [operation.id]: { quote } },
        },
      },
    };
  }

  async function retry() {
    const actions = { ...buildActions(), loadPerpsDepositAssets: jest.fn() };
    await getHandler('retryPerpsOrder')(currentGlobal, actions, { operationId: increase.id });

    return actions;
  }

  it.each([
    { state: 'unknown', stage: 'trade' },
    { state: 'failed', stage: 'finished', error: 'HTTP Error 504' },
    { state: 'failed', stage: 'finished' },
  ] as const)('never retries an unconfirmed order saved as $state with $error', async (outcome) => {
    setPositionShown('long', '110', { ...increase, ...outcome });
    await retry();
    expect(currentGlobal.perps.trade).toBeUndefined();
  });

  it('keeps the banner when a retried removal would exhaust the remaining collateral', async () => {
    const removal = { ...increase, kind: 'marginRemoval' as const, state: 'failed' as const };
    setPositionShown('long', '9', removal);
    setReceiptQuote(buildQuote({ kind: 'marginRemoval', leverage: 3, side: 'long', paymentAmount: '10' }));
    const snapshot = currentGlobal.byAccountId[ACCOUNT_ID].perps!.snapshot!;
    snapshot.timestamp = Date.now();
    snapshot.positions[0].raw = { leverage: { type: 'isolated', value: 3 } } as ApiPerpsAccountPosition['raw'];
    const actions = await retry();
    expect(actions.showError).toHaveBeenCalledTimes(1);
    expect(currentGlobal.perps.trade).toBeUndefined();
    expect(currentGlobal.perps.hiddenOperationStates?.[removal.id]).toBeUndefined();
  });

  it('only dismisses a failed top-up when the matching margin form opens with the original amount', async () => {
    const topUp = { ...increase, kind: 'marginTopUp' as const, state: 'failed' as const };
    setPositionShown('long', '110', topUp);
    setReceiptQuote(buildQuote({ kind: 'marginTopUp', leverage: 3, side: 'long', paymentAmount: '1.000001' }));
    const position = currentGlobal.byAccountId[ACCOUNT_ID].perps!.snapshot!.positions[0];
    await retry();
    expect(currentGlobal.perps.trade).toBeUndefined();
    expect(currentGlobal.perps.hiddenOperationStates?.[topUp.id]).toBeUndefined();

    position.raw.leverage.value = 3;
    await retry();
    expect(currentGlobal.perps.trade).toMatchObject({ kind: 'margin', amount: '111.000001' });
    expect(currentGlobal.perps.hiddenOperationStates?.[topUp.id]).toBe('failed');
  });

  it('fills the form with the reviewed collateral once part of the increase filled', async () => {
    setPositionShown('long', '120', { ...increase, error: 'PerpsPartialFill' });

    await retry();
    expect(currentGlobal.perps.trade).toMatchObject({ kind: 'edit', amount: '150' });
    expect(currentGlobal.perps.hiddenOperationStates?.[increase.id]).toBe('completed');
  });

  it('adds the rejected increase to the refreshed position when the catalogue has not loaded', async () => {
    setPositionShown('long', '110', { ...increase, error: 'PerpsOrderRejected' });
    const snapshot = currentGlobal.byAccountId[ACCOUNT_ID].perps!.snapshot!;
    (callApi as jest.Mock).mockResolvedValueOnce({
      ...currentGlobal.perps.market, ...snapshot, positions: [{ ...snapshot.positions[0], collateral: '120' }],
    });
    currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, market: undefined } };
    (getPromiseActions as jest.Mock).mockReturnValueOnce({
      loadPerpsSnapshot: (payload: { isFallback: true }) => getHandler('loadPerpsSnapshot')(
        currentGlobal, buildActions(), payload,
      ),
    });

    await retry();
    expect(currentGlobal.perps.trade).toMatchObject({ kind: 'edit', amount: '170' });
  });

  it('does not make the order again over a position of the other side', async () => {
    setPositionShown('short', '100', { ...increase, error: 'PerpsOrderRejected' });
    currentGlobal.perps.feedback = { accountId: ACCOUNT_ID, operationId: increase.id, phase: 'failed' };

    const actions = await retry();

    expect(actions.showError).toHaveBeenCalled();
    expect(currentGlobal.perps.feedback).toBeUndefined();
    expect(currentGlobal.perps.trade).toBeUndefined();
    expect(currentGlobal.perps.hiddenOperationStates?.[increase.id]).toBeUndefined();
  });

  it('pays an increase again with the token it paid with when its deposit never went out', async () => {
    setPositionShown('long', '110', { ...increase, error: 'PerpsOrderRejected' });
    setReceiptQuote({ ...quote, swapDeposit: { tokenId: 'toncoin' } } as ApiPerpsQuote);

    await retry();
    expect(currentGlobal.perps.trade).toMatchObject({ kind: 'edit', amount: '160', depositTokenId: 'toncoin' });
  });

  it('pays an increase again from the Futures balance, where its deposit went', async () => {
    setPositionShown('long', '110', { ...increase, error: 'PerpsOrderRejected', depositTxHash: '0xdeposit' });
    setReceiptQuote({ ...quote, swapDeposit: { tokenId: 'toncoin' } } as ApiPerpsQuote);

    await retry();
    expect(currentGlobal.perps.trade).toMatchObject({ kind: 'edit', amount: '160', fundingSource: 'balance' });
    expect(currentGlobal.perps.trade?.depositTokenId).toBeUndefined();
  });

  it('opens a position gone since from the Futures balance, where its deposit went', async () => {
    setPositionShown('long', '110', {
      ...increase, kind: 'open', error: 'PerpsOrderRejected', depositTxHash: '0xdeposit',
    });
    currentGlobal.byAccountId[ACCOUNT_ID].perps!.snapshot!.positions = [];
    setReceiptQuote(buildQuote({ side: 'long', inputAmount: '50', leverage: 2, swapDeposit: { tokenId: 'toncoin' } } as
      Partial<ApiPerpsQuote>));

    await retry();
    expect(currentGlobal.perps.trade).toMatchObject({
      kind: 'open', amount: '50', leverage: 2, fundingSource: 'balance',
    });
    expect(currentGlobal.perps.trade?.depositTokenId).toBeUndefined();
  });

  function setReceiptQuote(receiptQuote: ApiPerpsQuote) {
    currentGlobal = addPerpsReceipt(currentGlobal, ACCOUNT_ID, increase.id, receiptQuote);
  }
});

describe('the toast of an operation that ended', () => {
  it('tells a close filled in part as done, with its banner beside the toast', () => {
    jest.useFakeTimers();
    try {
      setTrade({});
      setPositionAssets([BTC_ASSET_ID]);
      currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } };
      const actions = buildActions();
      const running = buildOperation({ id: 'close-partial', kind: 'close', stage: 'trade', submittedOrderSize: '1' });
      // An order of this app has its review, which its toast reads
      currentGlobal = addPerpsReceipt(currentGlobal, ACCOUNT_ID, running.id, buildQuote({ kind: 'close' }));

      getHandler('apiUpdate')(currentGlobal, actions, { type: 'perpsOperationUpdated', operation: running });
      getHandler('apiUpdate')(currentGlobal, actions, {
        type: 'perpsOperationUpdated',
        operation: { ...running, state: 'completed', stage: 'finished', filledSize: '0.4', error: 'PerpsPartialFill' },
      });

      expect(currentGlobal.perps.feedback).toMatchObject({ operationId: 'close-partial', phase: 'done' });
      // Its banner, with Close the Rest, stays beside the toast, as on iOS and Android
      expect(selectOperationBannerKeys(currentGlobal, {}).stopped).toBe('perps:close-partial');
      jest.advanceTimersByTime(3_000);
      expect(selectOperationBannerKeys(currentGlobal, {}).stopped).toBe('perps:close-partial');

      // The rest closed elsewhere, so nothing is left to close
      setPositionAssets([]);
      expect(selectOperationBannerKeys(currentGlobal, {}).stopped).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('leaves a partly filled order to its stopped banner, with no toast calling it a success', () => {
    jest.useFakeTimers();
    try {
      setTrade({});
      currentGlobal = { ...currentGlobal, perps: { ...currentGlobal.perps, trade: undefined } };
      const actions = buildActions();
      const running = buildOperation({ id: 'op-partial', stage: 'trade', submittedOrderSize: '1' });

      getHandler('apiUpdate')(currentGlobal, actions, { type: 'perpsOperationUpdated', operation: running });
      getHandler('apiUpdate')(currentGlobal, actions, {
        type: 'perpsOperationUpdated',
        operation: { ...running, state: 'completed', stage: 'finished', filledSize: '0.4', error: 'PerpsPartialFill' },
      });

      expect(currentGlobal.perps.feedback).toBeUndefined();
      expect(selectOperationBannerKeys(currentGlobal, {}).stopped).toBe('perps:op-partial');
    } finally {
      jest.useRealTimers();
    }
  });
});
