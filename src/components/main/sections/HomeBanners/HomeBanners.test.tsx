import '../../../../../tests/initFakeTimers';
import '../../../../global/actions/api/staking';
import '../../../../global/actions/api/yearRecap';
import '../../../../global/actions/ui/cards';
import '../../../../global/actions/ui/dapps';
import '../../../../global/actions/ui/misc';

import type { ElementRef } from '../../../../lib/teact/teact';
import React from '../../../../lib/teact/teact';
import TeactDOM from '../../../../lib/teact/teact-dom';
import { getActions, getGlobal, setGlobal } from '../../../../global';

import type { ApiCardsInfo, ApiInfoBannerPromotion, ApiYearRecap } from '../../../../api/types';
import type { GlobalState } from '../../../../global/types';
import { MintCardState, StakingState } from '../../../../global/types';

import { INITIAL_STATE } from '../../../../global/initialState';

import HomeBanners from './HomeBanners';

// jsdom has no focus, so the app would always be away from the screen
let mockIsInBackground = true;
jest.mock('../../../../hooks/useBackgroundMode', () => ({
  __esModule: true,
  default: jest.fn(),
  isBackgroundModeActive: () => mockIsInBackground,
}));
let mockIsModalOpen = false;
jest.mock('../../../ui/Modal', () => ({
  ...jest.requireActual('../../../ui/Modal'),
  getIsAnyModalOpen: () => mockIsModalOpen,
}));
let mockIsMenuOpen = false;
jest.mock('../../../ui/Menu', () => ({
  ...jest.requireActual('../../../ui/Menu'),
  getIsAnyMenuOpen: () => mockIsMenuOpen,
}));

const ACCOUNT_ID = '0-mainnet';
const URL = 'https://news.mywallet.io/posts?a=2#original';
const MINT = buildBanner('office-mint', { title: 'See cards', onClickAction: 'openMintCardModal' });
const NEWS = buildBanner('office-news', { title: 'Read', onClickAction: 'openInAppBrowser', url: URL });
const YEAR_RECAP: ApiYearRecap = {
  year: 2026,
  swapCount: 1,
  topSwapTokenIds: [],
  sentCount: 0,
  receivedCount: 0,
  boughtStarCount: 0,
  giftCount: 0,
  balanceHistory: [],
};
const EARN = buildBanner('restake', { title: 'Earn', onClickAction: 'openEarn' });

describe('HomeBanners', () => {
  const onYearRecapOpen = jest.fn();
  let root: HTMLDivElement;

  beforeEach(() => {
    onYearRecapOpen.mockReset();
    mockIsInBackground = true;
    mockIsModalOpen = false;
    mockIsMenuOpen = false;
    // Out of the season of the year recap
    jest.setSystemTime(new Date(2026, 5, 1));
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
  });

  it('opens the in-app browser with the original fragment and no wallet context', async () => {
    await renderBanners([NEWS]);
    expect(root.textContent).toContain('$mint_card_result');
    await clickBanner();
    expect(getGlobal().currentBrowserOptions?.url).toBe(URL);
    expect(getGlobal().currentStaking.state).toBe(StakingState.None);
  });

  it('opens the initial mint screen only', async () => {
    await renderBanners([MINT]);
    await clickBanner();
    expect(getGlobal().currentMintCard).toEqual({ state: MintCardState.Initial });
  });

  it('ignores a tap after an account change before re-render', async () => {
    await renderBanners([MINT]);
    setGlobal({ ...getGlobal(), currentAccountId: '1-mainnet' });
    await clickBanner();
    expect(getGlobal().currentMintCard).toBeUndefined();
    expect(getGlobal().currentStaking.state).toBe(StakingState.None);
  });

  it('hides restricted mint and store, keeps Earn and dismisses only the tapped banner', async () => {
    const store = buildBanner('office-update', { title: 'Update', onClickAction: 'openAppStore' });
    await renderBanners([MINT, store, NEWS, EARN], { isNftBuyingDisabled: true });
    expect(root.textContent).toContain('Read');
    root.querySelector<HTMLElement>('[aria-label="Close"]')!.click();
    await jest.advanceTimersByTimeAsync(500);
    expect(getGlobal().currentBrowserOptions).toBeUndefined();
    expect(root.textContent).toContain('Earn');
    await clickBanner();
    expect(getGlobal().currentStaking.state).toBe(StakingState.StakeInitial);
  });

  describe('year recap', () => {
    beforeEach(() => {
      jest.setSystemTime(new Date(2026, 11, 25, 12));
    });

    it('stands before the banners of the server and opens the stories', async () => {
      await renderBanners([NEWS], { yearRecap: YEAR_RECAP });
      expect(root.textContent).toContain('Your 2026 in Review');
      expect(root.textContent).not.toContain('Read');

      await clickBanner();

      expect(onYearRecapOpen).toHaveBeenCalledTimes(1);
      expect(onYearRecapOpen).toHaveBeenCalledWith(false);
      expect(getGlobal().currentBrowserOptions).toBeUndefined();
    });

    it('gives its place to the next banner once closed', async () => {
      await renderBanners([NEWS], { yearRecap: YEAR_RECAP });

      root.querySelector<HTMLElement>('[aria-label="Close"]')!.click();
      await jest.advanceTimersByTimeAsync(500);

      expect(root.textContent).not.toContain('Your 2026 in Review');
      expect(root.textContent).toContain('Read');
      expect(getGlobal().settings.byAccountId[ACCOUNT_ID].dismissedHomeBannerIds).toEqual(['year-recap-2026']);
      expect(onYearRecapOpen).not.toHaveBeenCalled();
    });

    it('takes no tap while its stories load', async () => {
      await renderBanners([], { yearRecap: YEAR_RECAP, isYearRecapOpening: true });

      await clickBanner();

      expect(root.textContent).toContain('Your 2026 in Review');
      expect(onYearRecapOpen).not.toHaveBeenCalled();
    });

    it('ignores a tap after an account change before re-render', async () => {
      await renderBanners([], { yearRecap: YEAR_RECAP });
      setGlobal({ ...getGlobal(), currentAccountId: '1-mainnet' });

      await clickBanner();

      expect(onYearRecapOpen).not.toHaveBeenCalled();
    });

    it('opens its stories by itself once the year is counted, and once only', async () => {
      mockIsInBackground = false;
      noteShownOnOpen();

      await renderBanners([], { yearRecap: YEAR_RECAP });
      expect(onYearRecapOpen).toHaveBeenCalledTimes(1);
      expect(onYearRecapOpen).toHaveBeenCalledWith(true);

      await lockAndUnlock();
      await jest.advanceTimersByTimeAsync(2000);

      expect(onYearRecapOpen).toHaveBeenCalledTimes(1);
    });

    it('tries to open its stories again when they did not open', async () => {
      mockIsInBackground = false;

      await renderBanners([], { yearRecap: YEAR_RECAP });
      expect(onYearRecapOpen).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(500);

      expect(onYearRecapOpen).toHaveBeenCalledTimes(2);
    });

    it('waits with its stories while another screen is in front of Home', async () => {
      mockIsInBackground = false;
      noteShownOnOpen();

      await renderBanners([], { yearRecap: YEAR_RECAP, isUnderAnotherScreen: true });
      await jest.advanceTimersByTimeAsync(1000);
      expect(root.textContent).toContain('Your 2026 in Review');
      expect(onYearRecapOpen).not.toHaveBeenCalled();

      await renderBanners([], { yearRecap: YEAR_RECAP });

      expect(onYearRecapOpen).toHaveBeenCalledTimes(1);
    });

    it('does not open its stories by itself while they load', async () => {
      mockIsInBackground = false;

      await renderBanners([], { yearRecap: YEAR_RECAP, isYearRecapOpening: true });
      await jest.advanceTimersByTimeAsync(1000);

      expect(onYearRecapOpen).not.toHaveBeenCalled();
    });

    it('waits with its stories until the app is unlocked', async () => {
      mockIsInBackground = false;
      noteShownOnOpen();

      await renderBanners([], { yearRecap: YEAR_RECAP, isAppLockActive: true });
      await jest.advanceTimersByTimeAsync(1000);
      expect(root.textContent).toContain('Your 2026 in Review');
      expect(onYearRecapOpen).not.toHaveBeenCalled();

      setGlobal({ ...getGlobal(), isAppLockActive: false });
      await jest.advanceTimersByTimeAsync(500);

      expect(onYearRecapOpen).toHaveBeenCalledTimes(1);
    });

    it('opens its stories when the app comes back to the screen', async () => {
      noteShownOnOpen();

      await renderBanners([], { yearRecap: YEAR_RECAP });
      await jest.advanceTimersByTimeAsync(1000);
      expect(onYearRecapOpen).not.toHaveBeenCalled();

      mockIsInBackground = false;
      await jest.advanceTimersByTimeAsync(500);

      expect(onYearRecapOpen).toHaveBeenCalledTimes(1);
    });

    it('opens its stories once the window over Home is closed', async () => {
      mockIsInBackground = false;
      mockIsModalOpen = true;
      noteShownOnOpen();

      await renderBanners([], { yearRecap: YEAR_RECAP });
      await jest.advanceTimersByTimeAsync(1000);
      expect(onYearRecapOpen).not.toHaveBeenCalled();

      mockIsModalOpen = false;
      await jest.advanceTimersByTimeAsync(500);

      expect(onYearRecapOpen).toHaveBeenCalledTimes(1);
    });

    it('opens its stories once the menu over Home is closed', async () => {
      mockIsInBackground = false;
      mockIsMenuOpen = true;
      noteShownOnOpen();

      await renderBanners([], { yearRecap: YEAR_RECAP });
      await jest.advanceTimersByTimeAsync(1000);
      expect(onYearRecapOpen).not.toHaveBeenCalled();

      mockIsMenuOpen = false;
      await jest.advanceTimersByTimeAsync(500);

      expect(onYearRecapOpen).toHaveBeenCalledTimes(1);
    });

    it('opens its stories once the search over Home is closed', async () => {
      mockIsInBackground = false;
      noteShownOnOpen();

      await renderBanners([], { yearRecap: YEAR_RECAP, isSearchOpen: true });
      await jest.advanceTimersByTimeAsync(1000);
      expect(onYearRecapOpen).not.toHaveBeenCalled();

      setGlobal({ ...getGlobal(), search: undefined });
      await jest.advanceTimersByTimeAsync(500);

      expect(onYearRecapOpen).toHaveBeenCalledTimes(1);
    });

    it('stays under its open stories though the wallet is noted as shown, and goes with them', async () => {
      const settings = { dismissedHomeBannerIds: ['year-recap-2026'] };

      await renderBanners([NEWS], { yearRecap: YEAR_RECAP, settings, shownYearRecapYear: 2026 });
      expect(root.textContent).toContain('Your 2026 in Review');
      expect(onYearRecapOpen).not.toHaveBeenCalled();

      await renderBanners([NEWS], { yearRecap: YEAR_RECAP, settings });
      expect(root.textContent).not.toContain('Your 2026 in Review');
      expect(root.textContent).toContain('Read');
    });
  });

  async function renderBanners(home: ApiInfoBannerPromotion[], {
    isNftBuyingDisabled = false, yearRecap, isYearRecapOpening = false, isAppLockActive, settings, shownYearRecapYear,
    isUnderAnotherScreen = false, isSearchOpen = false,
  }: {
    isNftBuyingDisabled?: boolean;
    yearRecap?: ApiYearRecap;
    isUnderAnotherScreen?: boolean;
    isSearchOpen?: boolean;
    isYearRecapOpening?: boolean;
    isAppLockActive?: boolean;
    settings?: { dismissedHomeBannerIds: string[] };
    shownYearRecapYear?: number;
  } = {}) {
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      isAppLockActive,
      search: isSearchOpen ? { isOpen: true } as GlobalState['search'] : undefined,
      settings: { ...INITIAL_STATE.settings, byAccountId: settings ? { [ACCOUNT_ID]: settings } : {} },
      restrictions: { ...INITIAL_STATE.restrictions, isNftBuyingDisabled },
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address: 'EQ-account' } } } } },
      byAccountId: { [ACCOUNT_ID]: {
        config: { cardsInfo: { gold: { all: 20, notMinted: 4, price: 1 } } as ApiCardsInfo },
        banners: { home, staking: [] },
        yearRecap: yearRecap && {
          recap: yearRecap, baseCurrency: 'USD', addressByChain: { ton: 'EQ-account' },
        },
      } },
    });
    TeactDOM.render(
      <HomeBanners
        isActive={!isUnderAnotherScreen}
        yearRecapBannerRef={{ current: undefined } as ElementRef<HTMLDivElement>}
        isYearRecapOpening={isYearRecapOpening}
        shownYearRecapYear={shownYearRecapYear}
        onYearRecapOpen={onYearRecapOpen}
        onHeightChange={jest.fn()}
      />,
      root,
    );
    await jest.advanceTimersByTimeAsync(100);
  }

  async function clickBanner() {
    root.querySelector('button')!.click();
    await jest.advanceTimersByTimeAsync(100);
  }

  /** The stories note the wallet as shown as they open */
  function noteShownOnOpen() {
    onYearRecapOpen.mockImplementation(() => {
      getActions().dismissHomeBanner({ accountId: ACCOUNT_ID, id: 'year-recap-2026' });
    });
  }

  async function lockAndUnlock() {
    setGlobal({ ...getGlobal(), isAppLockActive: true });
    await jest.advanceTimersByTimeAsync(100);
    setGlobal({ ...getGlobal(), isAppLockActive: false });
    await jest.advanceTimersByTimeAsync(100);
  }
});

function buildBanner(id: string, actionButton: ApiInfoBannerPromotion['infoBanner']['actionButton']) {
  return {
    id, kind: 'infoBanner', infoBanner: { title: '$mint_card_result', description: 'Details', actionButton },
  } satisfies ApiInfoBannerPromotion;
}
