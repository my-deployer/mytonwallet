import '../../../util/bigintPatch';

import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { setGlobal } from '../../../global';

import type { UserToken } from '../../../global/types';
import type { TokenBalanceChange } from '../helpers/resolveBalanceChange';

import { TONCOIN } from '../../../config';
import { INITIAL_STATE } from '../../../global/initialState';

import Balance from './Balance';

const ACCOUNT_ID = '0-mainnet';
// 1.19786 of a token with 9 decimals
const AMOUNT = 1_197_860_000n;
const PRICE = 4000;
const DIRECTION_ARROWS = /[↑↓]/;
const NO_DAY_CHANGE = { change24h: 0, percentChange24h: 0 };

describe('Balance', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    setGlobal({
      ...INITIAL_STATE,
      settings: { ...INITIAL_STATE.settings, langCode: 'en', baseCurrency: 'USD' },
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: {} } } },
    });
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
  });

  it('shows no rise or drop for a change of the chart under 0.1%', () => {
    renderBalance({ type: 'chart', price: 3999.92, initialPrice: PRICE });

    expect(root.textContent).not.toMatch(DIRECTION_ARROWS);
  });

  it('shows the rise of a chart change of 0.1%', () => {
    renderBalance({ type: 'chart', price: 4004, initialPrice: PRICE });

    expect(root.textContent).toMatch(/↑.*0\.1%/);
  });

  it('shows no rise or drop for a 24h change under 0.1%, though its rounded ratio reaches 0.1%', () => {
    renderBalance({ type: 'change24h' }, { change24h: 0.001, percentChange24h: 0.097 });

    expect(root.textContent).not.toMatch(DIRECTION_ARROWS);
  });

  it('shows the drop of a 24h change of 0.1%', () => {
    renderBalance({ type: 'change24h' }, { change24h: -0.001, percentChange24h: -0.1 });

    expect(root.textContent).toMatch(/↓.*0\.1%/);
  });

  function renderBalance(change: TokenBalanceChange, dayChange = NO_DAY_CHANGE) {
    const token = { ...TONCOIN, amount: AMOUNT, price: PRICE, ...dayChange } as UserToken;
    TeactDOM.render(<Balance token={token} change={change} />, root);
  }
});
