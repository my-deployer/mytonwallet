import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { setGlobal } from '../../global';

import type { ApiPerpsOperation, ApiPerpsOrderOperation, ApiPerpsQuote } from '../../api/types';

import { getPerpsStoppedProceedsWithdrawal, getPerpsUncertainStep } from '../../global/helpers/perps';
import { INITIAL_STATE } from '../../global/initialState';

import OperationBanner from './OperationBanner';

jest.mock('../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn() }));

const CURRENCY = { code: 'USD', rate: '1' } as const;
const STOP_REASON = 'The withdrawal was not sent.';
// A close that traded and whose withdrawal of 9.5 USDC to the wallet then stopped. Only its long operation tells the
// amount.
const CLOSE = {
  id: 'order-1',
  accountId: '0-mainnet',
  assetId: 'hyperliquid:hl:BTC',
  kind: 'close',
  state: 'completed',
  stage: 'finished',
  createdAt: 1,
  error: STOP_REASON,
} as ApiPerpsOperation;

describe('Futures operation banner', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    setGlobal(INITIAL_STATE);
    root = document.createElement('div');
    document.body.append(root);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
  });

  it('shows a trade whose proceeds did not reach the wallet as a failed withdrawal of them', () => {
    renderBanner(root, 'withdrawal_failed');

    expect(root.textContent).toContain('Couldn\'t Withdraw 9.5 USDC');
    expect(root.textContent).toContain('Retry');
    expect(root.textContent).not.toContain('Withdrawal Not Confirmed Yet');
  });

  it('shows the failed withdrawal even where the order itself reads as completed', () => {
    renderBanner(root, 'withdrawal_failed', { operation: { ...CLOSE, error: undefined } });

    expect(root.textContent).toContain('Couldn\'t Withdraw 9.5 USDC');
    expect(root.textContent).toContain('Retry');
  });

  it('keeps the amount of a failed withdrawal hidden while amounts are hidden', () => {
    renderBanner(root, 'withdrawal_failed', { isSensitiveDataHidden: true });

    expect(root.textContent).toContain('*** is back in your Futures Balance.');
    expect(root.textContent).not.toContain('9.5');
  });

  it('names no amount for a failed withdrawal that never learned it, not the order\'s own estimate', () => {
    renderBanner(root, 'withdrawal_failed', { operation: { ...CLOSE, withdrawalAmount: '10' }, isAmountUnknown: true });

    expect(root.textContent).toContain('Withdrawal Failed');
    expect(root.textContent).not.toContain('10 USDC');
  });

  it('names no amount when the failed withdrawal never learned it', () => {
    renderBanner(root, 'withdrawal_failed', { isAmountUnknown: true });

    expect(root.textContent).toContain('Funds are in your Futures balance');
    expect(root.textContent).not.toContain('—');
  });

  it('offers to close the rest of a position that a close filled only in part, not to retry it', () => {
    const operation = { ...CLOSE, error: 'PerpsPartialFill' } as ApiPerpsOperation;
    TeactDOM.render(
      <OperationBanner operation={operation} symbol="BTC" currency={CURRENCY} isMotionDisabled />,
      root,
    );

    expect(root.textContent).toContain('Position Partially Closed');
    expect(root.textContent).toContain('The rest of the position is still open');
    expect(root.textContent).toContain('Close the Rest');
    expect(root.textContent).not.toContain('Retry');
  });

  it('tells what an increase under way puts in, as Invested, not what it charges with its fee', () => {
    const operation = {
      ...CLOSE, kind: 'increase', state: 'running', stage: 'trade', error: undefined,
    } as ApiPerpsOperation;
    // The increase adds $6.90 of margin to the $100 of the position and charges $6.92 with its trading fee
    const quote = {
      kind: 'increase', side: 'long', leverage: 2, collateral: '106.9', estimatedCollateral: '106.9',
      previousCollateral: '100', paymentAmount: '6.92', funding: 'balance', spendBudget: '6.92',
    } as ApiPerpsQuote;
    TeactDOM.render(
      <OperationBanner operation={operation} quote={quote} symbol="BTC" currency={CURRENCY} isMotionDisabled />,
      root,
    );

    expect(root.textContent).toContain('$6.9 · In Progress');
    expect(root.textContent).not.toContain('6.92');
    expect(root.textContent).not.toContain('106.9');
  });

  it('tells where to look, not that the withdrawal failed, when it may have been sent', () => {
    renderBanner(root, 'withdrawal_uncertain');

    expect(root.textContent).not.toContain('Couldn\'t Withdraw');
    expect(root.textContent).not.toContain('Retry');
  });
});

function renderBanner(
  root: HTMLElement,
  code: 'withdrawal_failed' | 'withdrawal_uncertain',
  {
    operation = CLOSE,
    isSensitiveDataHidden,
    isAmountUnknown,
  }: { operation?: ApiPerpsOperation; isSensitiveDataHidden?: true; isAmountUnknown?: true } = {},
) {
  const record = {
    id: CLOSE.id,
    kind: 'perpsOrder',
    state: 'needsAttention',
    steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'failed' }],
    error: { code, message: STOP_REASON },
    order: {
      kind: 'close',
      assetId: CLOSE.assetId,
      address: '0x1',
      amount: '10',
      withdrawalAmount: isAmountUnknown ? undefined : '9.5',
    },
  } as unknown as ApiPerpsOrderOperation;

  TeactDOM.render(
    <OperationBanner
      operation={operation}
      symbol="BTC"
      uncertainStep={getPerpsUncertainStep(operation, [record])}
      stoppedWithdrawal={getPerpsStoppedProceedsWithdrawal(operation, [record])}
      currency={CURRENCY}
      isSensitiveDataHidden={isSensitiveDataHidden}
      isMotionDisabled
    />,
    root,
  );
}
