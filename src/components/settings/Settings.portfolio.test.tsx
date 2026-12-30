import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { setGlobal } from '../../global';

import type { ApiPerpsAccountSnapshot } from '../../api/types';
import type { GlobalState } from '../../global/types';
import { SettingsState } from '../../global/types';

import { TONCOIN } from '../../config';
import { INITIAL_STATE } from '../../global/initialState';
import { updatePerpsSnapshot } from '../../global/reducers/perps';
import { pause } from '../../util/schedulers';

import Settings from './Settings';

jest.mock('../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn(), onApiReady: jest.fn() }));
jest.mock('../../hooks/useLang', () => ({
  __esModule: true,
  default: () => Object.assign((key: string) => key, { code: 'en' }),
}));

const ACCOUNT_ID = '0-mainnet';
const ONE_TON = 1_000_000_000n;

let root: HTMLDivElement;

beforeEach(() => {
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(() => {
  TeactDOM.render(undefined, root);
  root.remove();
});

// $22 of TON, and open Futures positions whose equity is `totalEquity`
function buildGlobal(totalEquity: string) {
  const global = {
    ...INITIAL_STATE,
    settings: { ...INITIAL_STATE.settings, state: SettingsState.Initial },
    isFuturesEnabled: true,
    currentAccountId: ACCOUNT_ID,
    accounts: {
      byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address: 'ton' }, arbitrum: { address: '0x1' } } } },
    },
    byAccountId: { [ACCOUNT_ID]: { balances: { byTokenId: { [TONCOIN.tokenId]: 2n * ONE_TON } } } },
    tokenInfo: { byTokenId: { [TONCOIN.tokenId]: { ...TONCOIN, priceUsd: 11, percentChange24h: 0 } } },
  } as unknown as GlobalState;
  const snapshot: ApiPerpsAccountSnapshot = {
    positions: [], totalEquity, totalPnl: '0', timestamp: 1, unavailableDexs: [],
  };

  return updatePerpsSnapshot(global, ACCOUNT_ID, snapshot);
}

describe('the Portfolio item of Settings', () => {
  it.each([
    { totalEquity: '100', isShown: true },
    // $22 - $100 leaves the total at -$78
    { totalEquity: '-100', isShown: false },
  ])('shows only while the total balance is above zero, with positions of $totalEquity', async ({
    totalEquity, isShown,
  }) => {
    setGlobal(buildGlobal(totalEquity));
    TeactDOM.render(<Settings isActive />, root);
    await pause(50);

    expect(Boolean(root.querySelector('img[alt="Portfolio"]'))).toBe(isShown);
  });
});
