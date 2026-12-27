import './perpsBalanceDeposit';
import '../ui/perps';

import type { ApiPerpsBalanceDepositQuote, ApiPerpsDepositPaymentAsset } from '../../../api/types';
import type { GlobalState, PerpsTradeState } from '../../types';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import Deferred from '../../../util/Deferred';
import { callApi, callApiWithThrow } from '../../../api';
import { toPerpsDepositPaymentAsset } from '../../../api/common/perps';
import { addActionHandler, getGlobal, getPromiseActions, setGlobal } from '../../index';
import { INITIAL_STATE } from '../../initialState';

jest.mock('../../../api', () => ({
  callApi: jest.fn(),
  callApiWithThrow: jest.fn(),
}));

jest.mock('../../cache', () => ({ persistCache: jest.fn() }));

jest.mock('../../../util/langProvider', () => ({
  ...jest.requireActual('../../../util/langProvider'),
  getTranslation: (key: string) => key,
}));

const ACCOUNT_ID = '0-mainnet';
const USDC_ASSET = toPerpsDepositPaymentAsset(ARBITRUM_USDC_MAINNET);
const TON_ASSET: ApiPerpsDepositPaymentAsset = { tokenId: 'toncoin', chain: 'ton', decimals: 9, symbol: 'TON' };
const DRY_QUOTE: ApiPerpsBalanceDepositQuote = {
  address: '0xhl', receiveAmount: '10', source: { ...TON_ASSET, amount: '3.5' },
};
const FIRM_QUOTE: ApiPerpsBalanceDepositQuote = {
  ...DRY_QUOTE, id: 'quote-1', expiresAt: Date.now() + 60_000,
  depositAddress: 'UQdeposit', networkFee: { amount: '0.01', symbol: 'TON' },
};

const actions = getPromiseActions();
const loadPerpsDepositAssets = jest.fn();
const loadPerpsSnapshot = jest.fn();
const showToast = jest.fn();
const releaseEnclaveSession = jest.fn();

addActionHandler('loadPerpsDepositAssets', loadPerpsDepositAssets);
addActionHandler('loadPerpsSnapshot', loadPerpsSnapshot);
addActionHandler('showToast', showToast);
addActionHandler('releaseEnclaveSession', releaseEnclaveSession);

function setTrade(trade?: Partial<PerpsTradeState>) {
  setGlobal({
    ...INITIAL_STATE,
    currentAccountId: ACCOUNT_ID,
    accounts: {
      byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { arbitrum: { address: DRY_QUOTE.address } } } },
    } as GlobalState['accounts'],
    perps: {
      ...INITIAL_STATE.perps,
      trade: trade && {
        id: 'trade-1',
        accountId: ACCOUNT_ID,
        step: 'balanceDeposit',
        assetId: 'USDC',
        side: 'long',
        amount: '10',
        leverage: 1,
        balanceDeposit: { asset: TON_ASSET },
        ...trade,
      },
    },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(callApi).mockReset();
  jest.mocked(callApiWithThrow).mockReset();
});

test('starts with Arbitrum USDC and loads the payment assets', async () => {
  setTrade();

  await actions.startPerpsBalanceDeposit();

  expect(getGlobal().perps.trade).toMatchObject({
    step: 'balanceDeposit',
    amount: '',
    balanceDeposit: { asset: { tokenId: ARBITRUM_USDC_MAINNET.tokenId, chain: 'arbitrum' } },
  });
  expect(loadPerpsDepositAssets).toHaveBeenCalled();
});

test('drops an estimate requested for an amount the user has changed since', async () => {
  setTrade({ balanceDeposit: { asset: USDC_ASSET } });
  const reply = new Deferred<ApiPerpsBalanceDepositQuote>();
  jest.mocked(callApiWithThrow).mockReturnValue(reply.promise as never);

  const loading = actions.loadPerpsBalanceDepositQuote();
  await actions.setPerpsBalanceDeposit({ amount: '20' });
  reply.resolve(DRY_QUOTE);
  await loading;

  expect(callApiWithThrow).toHaveBeenCalledWith('perpsPrepareBalanceDeposit', ACCOUNT_ID, '10', USDC_ASSET, false);
  expect(getGlobal().perps.trade).toMatchObject({ amount: '20', balanceDeposit: { asset: USDC_ASSET } });
  expect(getGlobal().perps.trade!.balanceDeposit!.quote).toBeUndefined();
});

test('shows the firm payment for review before authorization and preserves the input on back', async () => {
  setTrade({});
  jest.mocked(callApiWithThrow).mockResolvedValue(FIRM_QUOTE as never);

  await actions.loadPerpsBalanceDepositQuote();
  await actions.confirmPerpsBalanceDeposit();

  expect(callApiWithThrow).toHaveBeenCalledTimes(1);

  expect(callApiWithThrow).toHaveBeenCalledWith(
    'perpsPrepareBalanceDeposit', ACCOUNT_ID, '10', TON_ASSET, true,
  );
  expect(getGlobal().perps.trade).toMatchObject({
    step: 'balanceDepositReview', balanceDeposit: { quote: FIRM_QUOTE },
  });
  expect(getGlobal().perps.trade!.isPreparing).toBeUndefined();

  await actions.confirmPerpsBalanceDeposit();
  expect(getGlobal().perps.trade?.step).toBe('balanceDepositPassword');
  for (const step of ['balanceDepositReview', 'balanceDeposit'] as const) {
    await actions.setPerpsTradeStep({ step });
    expect(getGlobal().perps.trade).toMatchObject({ step, amount: '10', balanceDeposit: { asset: TON_ASSET } });
  }
});

test('keeps the modal while the deposit is sent and returns to the form with the error', async () => {
  setTrade({ step: 'balanceDepositPassword', balanceDeposit: { asset: TON_ASSET, quote: FIRM_QUOTE } });
  const reply = new Deferred<{ error: string }>();
  jest.mocked(callApiWithThrow).mockReturnValue(reply.promise as never);

  const submitting = actions.submitPerpsBalanceDeposit({ enclaveToken: 'token', quoteId: 'quote-1' });

  await actions.cancelPerpsTrade();
  await actions.setPerpsTradeStep({ step: 'balanceDeposit' });
  expect(getGlobal().perps.trade).toMatchObject({ step: 'balanceDepositPassword', isPreparing: true });

  reply.resolve({ error: 'PerpsReviewChanged' });
  await submitting;

  expect(callApiWithThrow).toHaveBeenCalledWith('perpsSubmitBalanceDeposit', ACCOUNT_ID, 'token', 'quote-1');
  expect(getGlobal().perps.trade).toMatchObject({
    step: 'balanceDeposit', amount: '10', error: 'PerpsReviewChanged', balanceDeposit: { asset: TON_ASSET },
  });
  expect(getGlobal().perps.trade!.balanceDeposit!.quote).toBeUndefined();
});

test('waits for the second factor and ends the deposit once it is confirmed', async () => {
  setTrade({ step: 'balanceDepositPassword', balanceDeposit: { asset: TON_ASSET, quote: FIRM_QUOTE } });
  jest.mocked(callApiWithThrow).mockResolvedValue({ mfaRequestHash: 'mfa-1' } as never);

  await actions.submitPerpsBalanceDeposit({ enclaveToken: 'token', quoteId: 'quote-1' });

  expect(getGlobal().perps.trade).toMatchObject({
    step: 'balanceDepositMfa', balanceDeposit: { mfaRequestHash: 'mfa-1' },
  });

  jest.mocked(callApi).mockResolvedValue({ isConfirmed: true, txHash: 'tx-1' } as never);
  await actions.updatePerpsBalanceDepositMfaStatus();

  expect(callApi).toHaveBeenCalledWith('fetchMfaRequest', 'mfa-1');
  expect(getGlobal().perps.trade).toBeUndefined();
  expect(showToast).toHaveBeenCalledWith(expect.anything(), actions, { message: 'PerpsAddingToBalance' });
  expect(loadPerpsSnapshot).toHaveBeenCalled();
});

test('drops a second estimate that arrives once the password screen is open', async () => {
  setTrade({ balanceDeposit: { asset: USDC_ASSET } });
  const reply = new Deferred<ApiPerpsBalanceDepositQuote>();
  jest.mocked(callApiWithThrow)
    .mockReturnValueOnce(reply.promise as never)
    .mockResolvedValueOnce({ ...FIRM_QUOTE, source: { ...USDC_ASSET, amount: '10.2' } } as never);

  const loading = actions.loadPerpsBalanceDepositQuote();
  await actions.loadPerpsBalanceDepositQuote();
  await actions.confirmPerpsBalanceDeposit();
  await actions.confirmPerpsBalanceDeposit();
  reply.resolve(DRY_QUOTE);
  await loading;

  expect(getGlobal().perps.trade).toMatchObject({
    step: 'balanceDepositPassword', balanceDeposit: { quote: { id: FIRM_QUOTE.id, source: { amount: '10.2' } } },
  });
});

test('requests a new quote instead of the password once the shown one has expired', async () => {
  const expired = { ...FIRM_QUOTE, id: 'old-quote', expiresAt: Date.now() - 1 };
  setTrade({ step: 'balanceDepositReview', balanceDeposit: { asset: TON_ASSET, quote: expired } });
  jest.mocked(callApiWithThrow).mockResolvedValue(FIRM_QUOTE as never);

  await actions.confirmPerpsBalanceDeposit();

  expect(callApiWithThrow).toHaveBeenCalledWith('perpsPrepareBalanceDeposit', ACCOUNT_ID, '10', TON_ASSET, true);
  expect(getGlobal().perps.trade).toMatchObject({
    step: 'balanceDepositReview', reviewNotice: 'PerpsBalanceDepositRefreshed', balanceDeposit: { quote: FIRM_QUOTE },
  });

  jest.mocked(callApiWithThrow).mockClear();
  setTrade({ step: 'balanceDepositPassword', balanceDeposit: { asset: TON_ASSET, quote: expired } });
  await actions.submitPerpsBalanceDeposit({ enclaveToken: 'token', quoteId: 'old-quote' });

  expect(callApiWithThrow).toHaveBeenCalledTimes(1);
  expect(callApiWithThrow).toHaveBeenCalledWith('perpsPrepareBalanceDeposit', ACCOUNT_ID, '10', TON_ASSET, true);
  expect(getGlobal().perps.trade).toMatchObject({
    step: 'balanceDepositReview', reviewNotice: 'PerpsBalanceDepositRefreshed', balanceDeposit: { quote: FIRM_QUOTE },
  });

  await actions.confirmPerpsBalanceDeposit();
  expect(getGlobal().perps.trade?.step).toBe('balanceDepositPassword');
});

test('calls out a higher network fee when the refreshed payment amount stays the same', async () => {
  const expired = { ...FIRM_QUOTE, expiresAt: Date.now() - 1 };
  const fresh = { ...FIRM_QUOTE, id: 'quote-2', networkFee: { amount: '0.02', symbol: 'TON' } };
  setTrade({ step: 'balanceDepositReview', balanceDeposit: { asset: TON_ASSET, quote: expired } });
  jest.mocked(callApiWithThrow).mockResolvedValueOnce(fresh as never);

  await actions.confirmPerpsBalanceDeposit();

  expect(getGlobal().perps.trade).toMatchObject({
    step: 'balanceDepositReview', reviewNotice: 'PerpsNetworkFeeChanged', balanceDeposit: { quote: fresh },
  });
});

test('requires a new review when the SDK rejects a locally valid quote as expired', async () => {
  setTrade({ step: 'balanceDepositPassword', balanceDeposit: { asset: TON_ASSET, quote: FIRM_QUOTE } });
  const fresh = { ...FIRM_QUOTE, id: 'quote-2' };
  jest.mocked(callApiWithThrow)
    .mockRejectedValueOnce(new Error('PerpsQuoteExpired'))
    .mockResolvedValueOnce(fresh as never);

  await actions.submitPerpsBalanceDeposit({ enclaveToken: 'token', quoteId: 'quote-1' });

  expect(callApiWithThrow).toHaveBeenCalledTimes(2);
  expect(callApiWithThrow).toHaveBeenNthCalledWith(1, 'perpsSubmitBalanceDeposit', ACCOUNT_ID, 'token', 'quote-1');
  expect(callApiWithThrow).toHaveBeenNthCalledWith(2, 'perpsPrepareBalanceDeposit', ACCOUNT_ID, '10', TON_ASSET, true);
  expect(getGlobal().perps.trade).toMatchObject({
    step: 'balanceDepositReview', amount: '10', reviewNotice: 'PerpsBalanceDepositRefreshed',
    balanceDeposit: { asset: TON_ASSET, quote: fresh },
  });

  await actions.confirmPerpsBalanceDeposit();
  expect(getGlobal().perps.trade?.step).toBe('balanceDepositPassword');
  await actions.submitPerpsBalanceDeposit({ enclaveToken: 'late-token', quoteId: 'quote-1' });
  expect(callApiWithThrow).toHaveBeenCalledTimes(2);
  expect(releaseEnclaveSession).toHaveBeenCalledWith(expect.anything(), actions, { enclaveToken: 'late-token' });
});

test('returns to the form from the password screen of a quote that cannot be sent', async () => {
  setTrade({ step: 'balanceDepositPassword', balanceDeposit: { asset: TON_ASSET, quote: DRY_QUOTE } });

  await actions.submitPerpsBalanceDeposit({ enclaveToken: 'token', quoteId: 'quote-1' });

  expect(callApiWithThrow).not.toHaveBeenCalled();
  expect(getGlobal().perps.trade).toMatchObject({ step: 'balanceDeposit', balanceDeposit: { asset: TON_ASSET } });
});

test('shows a changed payment on the review before the password', async () => {
  setTrade({ balanceDeposit: { asset: TON_ASSET, quote: DRY_QUOTE } });
  const changed = { ...FIRM_QUOTE, source: { ...FIRM_QUOTE.source, amount: '3.6' } };
  jest.mocked(callApiWithThrow).mockResolvedValue(changed as never);

  await actions.confirmPerpsBalanceDeposit();

  expect(getGlobal().perps.trade).toMatchObject({
    step: 'balanceDepositReview', reviewNotice: 'PerpsBalanceDepositUpdated', balanceDeposit: { quote: changed },
  });

  await actions.confirmPerpsBalanceDeposit();

  expect(callApiWithThrow).toHaveBeenCalledTimes(1);
  expect(getGlobal().perps.trade).toMatchObject({
    step: 'balanceDepositPassword', balanceDeposit: { quote: changed },
  });
  expect(getGlobal().perps.trade!.reviewNotice).toBeUndefined();
});
