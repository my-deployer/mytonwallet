import '../../../../../tests/initFakeTimers';
import '../../../../global/actions/ui/settings';

import React from '../../../../lib/teact/teact';
import TeactDOM from '../../../../lib/teact/teact-dom';
import { getGlobal, setGlobal } from '../../../../global';

import { INITIAL_STATE } from '../../../../global/initialState';

import PortraitWalletOverview from './PortraitWalletOverview';

jest.mock('../../../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn() }));
jest.mock('./hooks/useWalletOverview', () => () => ({}));
jest.mock('../../../common/OperationBanners', () => () => undefined);
jest.mock('../../../futures/positions/WalletPositions', () => () => undefined);
jest.mock('./Assets', () => () => undefined);
jest.mock('./Nfts', () => () => undefined);
jest.mock('./HomeExploreSection', () => () => undefined);
// The list needs the whole state of a wallet to draw its rows, so a row stands for each activity it is asked for
jest.mock('./Activities', () => {
  const { default: TeactMock } = jest.requireActual('../../../../lib/teact/teact');

  return ({ limit }: { limit?: number }) => TeactMock.createElement(
    'ul',
    { 'data-testid': 'activities' },
    ...Array.from({ length: limit ?? 0 }, (_, index) => TeactMock.createElement('li', { key: index })),
  );
});

const ACCOUNT_ID = '0-mainnet';

describe('Activity on the portrait Home', () => {
  let root: HTMLDivElement;
  let portals: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement('div');
    portals = document.createElement('div');
    // The menu opens in the portal of the app
    portals.id = 'portals';
    document.body.append(root, portals);
    setGlobal({
      ...INITIAL_STATE,
      settings: { ...INITIAL_STATE.settings, animationLevel: 0 },
      currentAccountId: ACCOUNT_ID,
      byAccountId: { [ACCOUNT_ID]: { activities: { byId: {}, idsMain: ['tx-1', 'tx-2'] } } },
    } as typeof INITIAL_STATE);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
    portals.remove();
  });

  it('shows five activities until the menu of Show All Actions picks another number, and keeps it', async () => {
    TeactDOM.render(renderOverview(), root);
    await jest.advanceTimersByTimeAsync(100);
    expect(countActivities()).toBe(5);

    root.querySelector<HTMLButtonElement>('button[aria-label="More"]')!.click();
    await jest.advanceTimersByTimeAsync(100);
    Array.from(document.body.querySelectorAll('button'))
      .find((button) => button.textContent === 'Top 3')!
      .click();
    // The list updates once the menu has finished closing
    await jest.advanceTimersByTimeAsync(1000);

    expect(countActivities()).toBe(3);
    expect(getGlobal().settings.homeActivityPreviewLimit).toBe(3);
  });

  function countActivities() {
    return root.querySelectorAll('[data-testid="activities"] li').length;
  }
});

function renderOverview() {
  return (
    <PortraitWalletOverview
      totalTokensAmount={0}
      collections={{ byKey: new Map(), nameByKey: new Map(), totalVisibleCount: 0 } as any}
      visibleCollectionTabs={[]}
      onStakedTokenClick={jest.fn()}
    />
  );
}
