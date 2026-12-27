// Imports schedule layout work, so they must share the test clock
import '../../../tests/initFakeTimers';

import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import type { ApiLiquidStakingState } from '../../api/types';
import type { AmountInputStateOutput } from '../ui/hooks/useAmountInputState';
import { StakingState } from '../../global/types';

import { TONCOIN } from '../../config';
import { fromDecimal } from '../../util/decimals';

import AmountInput from '../ui/AmountInput';
import UnstakeModal from './UnstakeModal';

const mockActions: Record<string, jest.Mock> = {};

jest.mock('../../global', () => {
  const getActions = () => new Proxy(mockActions, {
    get: (actions, name: string) => (actions[name] ??= jest.fn()),
  });

  return {
    ...jest.requireActual('../../global'),
    getActions,
    getPromiseActions: getActions,
    withGlobal: () => (Component: unknown) => Component,
  };
});
jest.mock('../../hooks/useLang', () => ({
  __esModule: true,
  default: () => Object.assign((key: string) => key, { code: 'en', isRtl: false }),
}));
jest.mock('../ui/AmountInput', () => {
  const { default: Teact } = jest.requireActual('../../lib/teact/teact');

  return {
    __esModule: true,
    default: jest.fn(({ inputValue }: AmountInputStateOutput) => (
      Teact.createElement('input', { value: inputValue ?? '' })
    )),
  };
});
jest.mock('../ui/Modal', () => {
  const { default: Teact } = jest.requireActual('../../lib/teact/teact');

  return {
    __esModule: true,
    default: ({ children }: { children: unknown }) => Teact.createElement('div', undefined, children),
  };
});
jest.mock('../ui/Transition', () => ({
  __esModule: true,
  default: ({ children, activeKey }: { children?: unknown; activeKey: number }) => (
    typeof children === 'function' ? children(true, false, activeKey) : children
  ),
}));
jest.mock('../ui/AnimatedIconWithPreview', () => ({ __esModule: true, default: () => undefined }));
jest.mock('../ui/Button', () => ({ __esModule: true, default: () => undefined }));
jest.mock('../ui/Fee', () => ({ __esModule: true, default: () => undefined }));
jest.mock('../ui/ModalHeader', () => ({ __esModule: true, default: () => undefined }));
jest.mock('../common/AccountSwitcherPill', () => ({ __esModule: true, default: () => undefined }));

const STAKED_BALANCE = fromDecimal('1.099774126', TONCOIN.decimals);
const GROWN_BALANCE = fromDecimal('1.099804174', TONCOIN.decimals);
const STAKING_STATE: ApiLiquidStakingState = {
  id: 'liquid',
  type: 'liquid',
  tokenId: TONCOIN.tokenId,
  annualYield: 4,
  yieldType: 'APY',
  balance: STAKED_BALANCE,
  tokenBalance: STAKED_BALANCE,
  pool: 'pool',
  instantAvailable: 0n,
  start: 0,
  end: 0,
  tvl: 0n,
  totalStakers: 0,
};

describe('UnstakeModal amount', () => {
  let root: HTMLDivElement;

  beforeAll(async () => {
    await import('../../../tests/initGlobal');
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.runAllTimersAsync();
    root.remove();
  });

  it('follows the staked balance with the amount filled by All', async () => {
    await renderModal(STAKED_BALANCE);
    await clickAll();
    expect(getInput().value).toBe('1.099774126');

    await renderModal(GROWN_BALANCE);
    expect(getInput().value).toBe('1.099804174');
  });

  it('stops following the staked balance once the user edits the All amount', async () => {
    await renderModal(STAKED_BALANCE);
    await clickAll();
    await changeAmount('1.09');

    await renderModal(GROWN_BALANCE);
    expect(getInput().value).toBe('1.09');
  });

  it('keeps a typed amount when the staked balance grows', async () => {
    await renderModal(STAKED_BALANCE);
    await changeAmount('0.5');

    await renderModal(GROWN_BALANCE);
    expect(getInput().value).toBe('0.5');
  });

  it('clears the amount when another account is selected', async () => {
    await renderModal(STAKED_BALANCE);
    await changeAmount('0.5');

    await renderModal(STAKED_BALANCE, 'account-2');
    expect(getInput().value).toBe('');
  });

  it('clears the amount when another staking position is selected', async () => {
    await renderModal(STAKED_BALANCE);
    await changeAmount('0.5');

    await renderModal(STAKED_BALANCE, 'account-1', 'liquid-2');
    expect(getInput().value).toBe('');
  });

  async function renderModal(balance: bigint, accountId = 'account-1', stakingId = STAKING_STATE.id) {
    const stakingState = { ...STAKING_STATE, id: stakingId, balance, tokenBalance: balance };
    const props = {
      state: StakingState.UnstakeInitial,
      isViewMode: false,
      isLoading: false,
      baseCurrency: 'USD' as const,
      theme: 'light' as const,
      stakingState,
      accountId,
      tokens: [{
        ...TONCOIN,
        amount: fromDecimal('10', TONCOIN.decimals),
        price: TONCOIN.priceUsd,
        change24h: 0,
        percentChange24h: 0,
        totalValue: '0',
      }],
    };

    TeactDOM.render(<UnstakeModal {...props} />, root);
    await jest.advanceTimersByTimeAsync(100);
  }

  async function clickAll() {
    const { onMaxAmountClick, maxAmount } = jest.mocked(AmountInput).mock.calls.at(-1)![0];
    onMaxAmountClick(maxAmount);
    await jest.advanceTimersByTimeAsync(100);
  }

  async function changeAmount(value: string) {
    jest.mocked(AmountInput).mock.calls.at(-1)![0].onInputChange(value);
    await jest.advanceTimersByTimeAsync(100);
  }

  function getInput() {
    return root.querySelector('input')!;
  }
});
