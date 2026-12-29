import '../../../../tests/initFakeTimers';
import '../../../global/actions/ui/misc';

import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { setGlobal } from '../../../global';

import type { ApiPerpsAccountPosition, ApiPerpsLiveContext } from '../../../api/types';

import { INITIAL_STATE } from '../../../global/initialState';
import { updateAccountPerps, updatePerpsLiveContexts } from '../../../global/reducers/perps';

import PositionList from './PositionList';

jest.mock('../../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn() }));

const ACCOUNT_ID = '0-mainnet';
const POSITIONS = [
  buildPosition('BTC', '400'),
  buildPosition('ETH', '300'),
  buildPosition('SOL', '200'),
  buildPosition('AVAX', '100'),
];

describe('Open positions', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
  });

  it('keeps the largest positions and shows a live liquidation warning beyond the preview limit', async () => {
    await renderPositions(2, { AVAX: { markPx: '9' } });

    const warnings = root.querySelectorAll('[aria-label="Liquidation Risk"]');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].closest('button')!.textContent).toContain('AVAX');
    expect(getSymbols()).toEqual(['BTC', 'ETH', 'AVAX']);
    expect(root.textContent).toContain('Show All Positions');
  });

  it('shows each position once in SDK order when warnings span the limit', async () => {
    await renderPositions(2, { ETH: { markPx: '9' }, SOL: { markPx: '8' }, AVAX: { markPx: '7' } });

    expect(getSymbols()).toEqual(['BTC', 'ETH', 'SOL', 'AVAX']);
    expect(root.querySelectorAll('[aria-label="Liquidation Risk"]')).toHaveLength(3);
  });

  it('hides Show All Positions when warnings reveal every position beyond the limit', async () => {
    await renderPositions(2, { SOL: { markPx: '8' }, AVAX: { markPx: '7' } });

    expect(getSymbols()).toEqual(['BTC', 'ETH', 'SOL', 'AVAX']);
    expect(root.textContent).not.toContain('Show All Positions');
  });

  it('limits the preview to the largest positions without warnings', async () => {
    await renderPositions(2);

    expect(getSymbols()).toEqual(['BTC', 'ETH']);
  });

  it('shows every position in SDK order without a limit', async () => {
    await renderPositions();

    expect(getSymbols()).toEqual(['BTC', 'ETH', 'SOL', 'AVAX']);
  });

  async function renderPositions(limit?: number, prices: Record<string, ApiPerpsLiveContext> = {}) {
    const global = updateAccountPerps({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: {} } } },
      settings: { ...INITIAL_STATE.settings, animationLevel: 0 },
    }, ACCOUNT_ID, {
      snapshot: {
        positions: POSITIONS,
        totalEquity: '1000',
        totalPnl: '0',
        unavailableDexs: [],
        timestamp: Date.now(),
      },
    });

    setGlobal(updatePerpsLiveContexts(global, prices));
    TeactDOM.render(<PositionList limit={limit} onShowAllClick={jest.fn()} />, root);
    await jest.advanceTimersByTimeAsync(100);
  }

  function getSymbols() {
    return Array.from(root.querySelectorAll('button'), (button) => button.textContent!.match(/BTC|ETH|SOL|AVAX/)?.[0])
      .filter(Boolean);
  }
});

function buildPosition(coin: string, equity: string) {
  return {
    id: coin,
    assetId: coin,
    side: 'long',
    raw: { coin, leverage: { value: 2 } },
    equity,
    collateral: equity,
    returnOnEquity: '0',
    liquidationWarningPrice: '10',
  } as ApiPerpsAccountPosition;
}
