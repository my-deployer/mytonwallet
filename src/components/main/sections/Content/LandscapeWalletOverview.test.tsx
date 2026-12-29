import '../../../../../tests/initFakeTimers';
import '../../../../global/actions/api/perps';
import '../../../../global/actions/ui/misc';

import React from '../../../../lib/teact/teact';
import TeactDOM from '../../../../lib/teact/teact-dom';
import { getGlobal, setGlobal } from '../../../../global';

import type { ApiPerpsAccountPosition } from '../../../../api/types';

import { INITIAL_STATE } from '../../../../global/initialState';
import { updateAccountPerps, updatePerpsLiveContexts } from '../../../../global/reducers/perps';

import LandscapeWalletOverview from './LandscapeWalletOverview';

jest.mock('../../../../api', () => ({ callApi: jest.fn(), onApiReady: jest.fn() }));

const ACCOUNT_ID = '0-mainnet';

it('hides Show All Positions in landscape while a warning reveals the last position', async () => {
  const root = document.createElement('div');
  document.body.append(root);

  const positions = ['BTC', 'ETH', 'SOL', 'DOGE', 'LINK', 'AVAX'].map((coin) => ({
    id: coin,
    assetId: coin,
    side: 'long',
    raw: { coin, leverage: { value: 2 } },
    equity: '100',
    collateral: '100',
    returnOnEquity: '0',
    liquidationWarningPrice: '10',
  } as ApiPerpsAccountPosition));

  setGlobal(updateAccountPerps({
    ...INITIAL_STATE,
    currentAccountId: ACCOUNT_ID,
    isFuturesEnabled: true,
    byAccountId: { [ACCOUNT_ID]: { activities: { byId: {}, idsMain: [], isMainHistoryEndReached: true } } },
    accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { arbitrum: { address: '0x1' } } } } },
    settings: {
      ...INITIAL_STATE.settings,
      animationLevel: 0,
      byAccountId: { [ACCOUNT_ID]: { areAssetsHidden: true, areCollectiblesHidden: true } },
    },
  }, ACCOUNT_ID, {
    snapshot: { positions, totalEquity: '600', totalPnl: '0', unavailableDexs: [], timestamp: Date.now() },
  }));

  try {
    TeactDOM.render(
      <LandscapeWalletOverview
        isActive
        isNftsDataReady
        totalTokensAmount={0}
        collections={{
          items: [], byKey: new Map(), nameByKey: new Map(), totalVisibleCount: 0, shouldRenderHiddenNftsSection: false,
        }}
        visibleCollectionTabs={[]}
        onStakedTokenClick={jest.fn()}
      />,
      root,
    );
    await jest.advanceTimersByTimeAsync(100);
    expect(root.textContent).toContain('Show All Positions');
    expect(root.textContent).not.toContain('AVAX');

    setGlobal(updatePerpsLiveContexts(getGlobal(), { AVAX: { markPx: '9' } }));
    await jest.advanceTimersByTimeAsync(100);
    expect(root.textContent).toContain('AVAX');
    expect(root.textContent).not.toContain('Show All Positions');

    setGlobal(updatePerpsLiveContexts(getGlobal(), { AVAX: { markPx: '11' } }));
    await jest.advanceTimersByTimeAsync(100);
    expect(root.textContent).not.toContain('AVAX');
    expect(root.textContent).toContain('Show All Positions');
  } finally {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
  }
});
