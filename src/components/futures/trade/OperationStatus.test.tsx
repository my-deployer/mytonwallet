import '../../../global/actions/api/perps';
import '../../../global/actions/api/perpsTrade';
import '../../../global/actions/ui/perps';

import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { getActions, setGlobal } from '../../../global';

import type { ApiPerpsMarketAsset, ApiPerpsOperation, ApiPerpsOrderOperation } from '../../../api/types';
import type { AccountState, PerpsTradeState } from '../../../global/types';

import { INITIAL_STATE } from '../../../global/initialState';

import OperationStatus from './OperationStatus';

jest.mock('../../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn(), onApiReady: jest.fn() }));

const ACCOUNT_ID = '0-mainnet';
const ASSET = { id: 'hyperliquid:hl:BTC', name: 'BTC', symbol: 'BTC' } as ApiPerpsMarketAsset;
const TRADE = { operationId: 'order-1' } as PerpsTradeState;

const STOP_REASON = 'The withdrawal was not sent.';
// A close that traded and whose withdrawal of 9.5 USDC to the wallet then stopped. Only its long operation tells the
// amount.
const CLOSE = {
  id: 'order-1',
  accountId: ACCOUNT_ID,
  assetId: ASSET.id,
  kind: 'close',
  state: 'completed',
  stage: 'finished',
  createdAt: 1,
  error: STOP_REASON,
} as ApiPerpsOperation;

describe('Futures operation status', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
  });

  it('shows a trade whose proceeds did not reach the wallet as a failed withdrawal of them', () => {
    setOperation('withdrawal_failed');
    TeactDOM.render(<OperationStatus trade={TRADE} asset={ASSET} />, root);

    expect(root.textContent).toContain('Futures Withdrawal');
    expect(root.textContent).toContain('Failed');
    expect(root.textContent).toContain('Couldn\'t Withdraw 9.5 USDC');
    expect(root.textContent).toContain('Funds are in your Futures balance');
    expect(root.textContent).not.toContain('Completed');
  });

  it.each([
    ['withdrawal_failed', 1],
    ['withdrawal_uncertain', 0],
  ] as const)('sends the stopped proceeds again from the balance only once their withdrawal failed (%s)', (
    code, retryCount,
  ) => {
    const startPerpsBalanceWithdrawal = jest.spyOn(getActions(), 'startPerpsBalanceWithdrawal')
      .mockImplementation(() => undefined);
    setOperation(code);
    TeactDOM.render(<OperationStatus trade={TRADE} asset={ASSET} />, root);

    Array.from(root.querySelectorAll('button')).find((button) => button.textContent === 'Retry')?.click();

    expect(startPerpsBalanceWithdrawal).toHaveBeenCalledTimes(retryCount);
    startPerpsBalanceWithdrawal.mockRestore();
  });

  it('keeps the banner of a failed withdrawal once its status closes, as on iOS and Android', () => {
    const actions = getActions();
    const cancelPerpsTrade = jest.spyOn(actions, 'cancelPerpsTrade').mockImplementation(() => undefined);
    const hidePerpsOperationBanner = jest.spyOn(actions, 'hidePerpsOperationBanner')
      .mockImplementation(() => undefined);
    setOperation('withdrawal_failed');
    TeactDOM.render(<OperationStatus trade={TRADE} asset={ASSET} />, root);

    root.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();

    expect(cancelPerpsTrade).toHaveBeenCalledTimes(1);
    expect(hidePerpsOperationBanner).not.toHaveBeenCalled();
    cancelPerpsTrade.mockRestore();
    hidePerpsOperationBanner.mockRestore();
  });

  it('names no amount for a failed withdrawal that never learned it, not the order\'s own estimate', () => {
    setOperation('withdrawal_failed', { operation: { ...CLOSE, withdrawalAmount: '10' }, isAmountUnknown: true });
    TeactDOM.render(<OperationStatus trade={TRADE} asset={ASSET} />, root);

    expect(root.textContent).toContain('Withdrawal Failed');
    expect(root.textContent).not.toContain('10 USDC');
  });

  it('reads a close filled in part as the reduce it made, not as failed, and keeps its warning', () => {
    setOperation(undefined, { operation: { ...CLOSE, error: 'PerpsPartialFill' } });
    TeactDOM.render(<OperationStatus trade={TRADE} asset={ASSET} />, root);

    expect(root.textContent).toContain('The order was partially filled');
    expect(root.textContent).not.toContain('Failed');
  });

  it('marks a close filled in part as failed when its withdrawal of the proceeds then failed', () => {
    setOperation('withdrawal_failed', { operation: { ...CLOSE, error: 'PerpsPartialFill' } });
    TeactDOM.render(<OperationStatus trade={TRADE} asset={ASSET} />, root);

    expect(root.textContent).toContain('Futures Withdrawal');
    expect(root.textContent).toContain('Failed');
  });

  it('tells where to look, not that the withdrawal failed, when it may have been sent', () => {
    setOperation('withdrawal_uncertain');
    TeactDOM.render(<OperationStatus trade={TRADE} asset={ASSET} />, root);

    expect(root.textContent).not.toContain('Couldn\'t Withdraw');
    expect(root.textContent).not.toContain('Failed');
  });
});

function setOperation(
  code: 'withdrawal_failed' | 'withdrawal_uncertain' | undefined,
  { operation = CLOSE, isAmountUnknown }: { operation?: ApiPerpsOperation; isAmountUnknown?: true } = {},
) {
  const record = {
    id: CLOSE.id,
    kind: 'perpsOrder',
    state: 'needsAttention',
    steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'failed' }],
    error: { code, message: STOP_REASON },
    order: {
      kind: 'close',
      assetId: ASSET.id,
      address: '0x1',
      amount: '10',
      withdrawalAmount: isAmountUnknown ? undefined : '9.5',
    },
  } as unknown as ApiPerpsOrderOperation;

  setGlobal({
    ...INITIAL_STATE,
    currentAccountId: ACCOUNT_ID,
    byAccountId: {
      [ACCOUNT_ID]: {
        perpsOperations: { [CLOSE.id]: operation },
        operations: code ? [record] : [],
      } as unknown as AccountState,
    },
  });
}
