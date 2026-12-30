import '../../../../../tests/initFakeTimers';
import '../../../../global/actions/api/staking';
import '../../../../global/actions/api/yearRecap';
import '../../../../global/actions/ui/cards';
import '../../../../global/actions/ui/dapps';
import '../../../../global/actions/ui/misc';

import type { ElementRef } from '../../../../lib/teact/teact';
import React from '../../../../lib/teact/teact';
import TeactDOM from '../../../../lib/teact/teact-dom';
import { getGlobal, setGlobal } from '../../../../global';

import type { ApiCardsInfo, ApiInfoBannerPromotion, ApiYearRecap } from '../../../../api/types';
import { MintCardState, StakingState } from '../../../../global/types';

import { INITIAL_STATE } from '../../../../global/initialState';

import HomeBanners from './HomeBanners';

const ACCOUNT_ID = '0-mainnet';
const OTHER_ACCOUNT_ID = '1-mainnet';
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
const CAPSULE_FEATURES = ['yearRecapCapsule'];
const EARN = buildBanner('restake', { title: 'Earn', onClickAction: 'openEarn' });

describe('HomeBanners', () => {
  const onYearRecapOpen = jest.fn();
  const onYearRecapHide = jest.fn();
  const onYearRecapShow = jest.fn(() => onYearRecapHide);
  let root: HTMLDivElement;

  beforeEach(() => {
    onYearRecapOpen.mockReset();
    onYearRecapShow.mockClear();
    onYearRecapHide.mockClear();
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
    setGlobal({ ...getGlobal(), currentAccountId: OTHER_ACCOUNT_ID });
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
      expect(getGlobal().currentBrowserOptions).toBeUndefined();
    });

    it('tells when the stories can be opened, by the banner or by the capsule in its place', async () => {
      await renderBanners([NEWS]);
      expect(onYearRecapShow).not.toHaveBeenCalled();

      await renderBanners([NEWS], { yearRecap: YEAR_RECAP, enabledFeatures: CAPSULE_FEATURES });
      expect(onYearRecapShow).toHaveBeenCalledTimes(1);
      root.querySelector<HTMLElement>('[aria-label="Close"]')!.click();
      await jest.advanceTimersByTimeAsync(1000);
      expect(onYearRecapHide).not.toHaveBeenCalled();

      TeactDOM.render(undefined, root);
      expect(onYearRecapHide).toHaveBeenCalledTimes(1);
    });

    it('tells that the stories cannot be opened any more once the banner is closed for good', async () => {
      await renderBanners([NEWS], { yearRecap: YEAR_RECAP });
      root.querySelector<HTMLElement>('[aria-label="Close"]')!.click();
      await jest.advanceTimersByTimeAsync(1000);

      expect(onYearRecapHide).toHaveBeenCalledTimes(1);
    });

    it('gives its place to the next banner once closed, with no capsule unless the backend turns it on', async () => {
      await renderBanners([NEWS], { yearRecap: YEAR_RECAP });

      root.querySelector<HTMLElement>('[aria-label="Close"]')!.click();
      await jest.advanceTimersByTimeAsync(100);
      expect(root.textContent).toContain('Swaps, transfers, staking and more.');
      expect(root.textContent).not.toContain('Read');

      await jest.advanceTimersByTimeAsync(400);
      expect(root.textContent).not.toContain('Your 2026 in Review');
      expect(root.textContent).toContain('Read');
      expect(getGlobal().settings.byAccountId[ACCOUNT_ID].dismissedHomeBannerIds).toEqual(['year-recap-banner-2026']);
    });

    it('starts with no capsule on a wallet whose banner was closed before unless the backend turns it on', async () => {
      await renderBanners([], { yearRecap: YEAR_RECAP, dismissedHomeBannerIds: ['year-recap-banner-2026'] });

      expect(root.textContent).toBe('');
    });

    it('leaves a capsule over the next banner once closed, and the capsule opens the stories', async () => {
      await renderBanners([NEWS], { yearRecap: YEAR_RECAP, enabledFeatures: CAPSULE_FEATURES });

      root.querySelector<HTMLElement>('[aria-label="Close"]')!.click();
      await jest.advanceTimersByTimeAsync(500);

      expect(root.textContent).not.toContain('Swaps, transfers, staking and more.');
      expect(root.textContent).toContain('Your 2026 in Review');
      expect(root.textContent).toContain('Read');
      expect(getGlobal().settings.byAccountId[ACCOUNT_ID].dismissedHomeBannerIds).toEqual(['year-recap-banner-2026']);
      expect(onYearRecapOpen).not.toHaveBeenCalled();

      await clickBanner();

      expect(onYearRecapOpen).toHaveBeenCalledTimes(1);
      expect(getGlobal().currentBrowserOptions).toBeUndefined();
    });

    it('hands the stories over from the card to the capsule as the card closes', async () => {
      const bannerRef = { current: undefined } as ElementRef<HTMLDivElement>;
      const capsuleRef = { current: undefined } as ElementRef<HTMLDivElement>;
      await renderBanners([], {
        yearRecap: YEAR_RECAP, enabledFeatures: CAPSULE_FEATURES, bannerRef, capsuleRef,
      });
      expect(bannerRef.current!.textContent).toContain('Swaps, transfers, staking and more.');
      expect(capsuleRef.current).toBeUndefined();

      root.querySelector<HTMLElement>('[aria-label="Close"]')!.click();
      await jest.advanceTimersByTimeAsync(50);
      const capsule = capsuleRef.current!;
      expect(capsule.textContent).toBe('Your 2026 in Review');

      await jest.advanceTimersByTimeAsync(500);
      expect(capsuleRef.current).toBe(capsule);
      expect(bannerRef.current).toBeUndefined();
    });

    it.each([
      { from: 'capsule', to: 'card', first: ['year-recap-banner-2026'], second: undefined },
      { from: 'card', to: 'capsule', first: undefined, second: ['year-recap-banner-2026'] },
    ])('lets go of the $from of a wallet for the $to of the next one', async ({ to, first, second }) => {
      const bannerRef = { current: undefined } as ElementRef<HTMLDivElement>;
      const capsuleRef = { current: undefined } as ElementRef<HTMLDivElement>;
      await renderBanners([], {
        yearRecap: YEAR_RECAP, enabledFeatures: CAPSULE_FEATURES, dismissedHomeBannerIds: first, bannerRef, capsuleRef,
      });

      const global = getGlobal();
      setGlobal({
        ...global,
        currentAccountId: OTHER_ACCOUNT_ID,
        settings: { ...global.settings, byAccountId: { [OTHER_ACCOUNT_ID]: { dismissedHomeBannerIds: second } } },
        accounts: { byId: { [OTHER_ACCOUNT_ID]: global.accounts!.byId[ACCOUNT_ID] } },
        byAccountId: { [OTHER_ACCOUNT_ID]: global.byAccountId[ACCOUNT_ID] },
      });
      await jest.advanceTimersByTimeAsync(100);

      const [taken, left] = to === 'card' ? [bannerRef, capsuleRef] : [capsuleRef, bannerRef];
      expect(taken.current?.isConnected).toBe(true);
      expect(left.current).toBeUndefined();
    });

    it('starts with the capsule on a wallet whose banner was closed before', async () => {
      await renderBanners([], {
        yearRecap: YEAR_RECAP,
        enabledFeatures: CAPSULE_FEATURES,
        dismissedHomeBannerIds: ['year-recap-banner-2026'],
      });

      expect(root.textContent).toBe('Your 2026 in Review');
      expect(root.querySelector('[aria-label="Close"]')).toBeNull();
    });

    it('shows no capsule on a wallet without its year', async () => {
      await renderBanners([], {
        enabledFeatures: CAPSULE_FEATURES, dismissedHomeBannerIds: ['year-recap-banner-2026'],
      });

      expect(root.textContent).toBe('');
    });

    it('takes no tap on the capsule while its stories load', async () => {
      await renderBanners([], {
        yearRecap: YEAR_RECAP,
        enabledFeatures: CAPSULE_FEATURES,
        isYearRecapOpening: true,
        dismissedHomeBannerIds: ['year-recap-banner-2026'],
      });

      await clickBanner();

      expect(onYearRecapOpen).not.toHaveBeenCalled();
    });

    it('takes no tap while its stories open, on the button or on the cross', async () => {
      await renderBanners([], { yearRecap: YEAR_RECAP, isYearRecapOpening: true });

      await clickBanner();
      root.querySelector<HTMLElement>('[aria-label="Close"]')!.click();
      await jest.advanceTimersByTimeAsync(1000);

      expect(root.textContent).toContain('Your 2026 in Review');
      expect(onYearRecapOpen).not.toHaveBeenCalled();
    });

    it.each([
      ['banner', []],
      ['capsule', ['year-recap-banner-2026']],
    ])('tells at once that the stories of the %s are opening, and shows it once that takes long', async (
      _, dismissedHomeBannerIds,
    ) => {
      const options = { yearRecap: YEAR_RECAP, enabledFeatures: CAPSULE_FEATURES, dismissedHomeBannerIds };
      await renderBanners([], options);
      expect(root.querySelector('[aria-busy]')).toBeNull();

      await renderBanners([], { ...options, isYearRecapOpening: true });
      expect(root.querySelector('[aria-busy]')).not.toBeNull();
      expect(root.querySelector('button')!.disabled).toBe(false);

      await renderBanners([], { ...options, isYearRecapOpening: true, isYearRecapLongOpening: true });
      expect(root.querySelector('[aria-busy]')).not.toBeNull();
      expect(root.querySelector('button')!.disabled).toBe(true);
    });

    it('ignores a tap after an account change before re-render', async () => {
      await renderBanners([], { yearRecap: YEAR_RECAP });
      setGlobal({ ...getGlobal(), currentAccountId: OTHER_ACCOUNT_ID });

      await clickBanner();

      expect(onYearRecapOpen).not.toHaveBeenCalled();
    });

    it('opens its stories by a tap alone, with the app unlocked and in front and nothing over Home', async () => {
      window.dispatchEvent(new Event('focus'));

      await renderBanners([], { yearRecap: YEAR_RECAP });
      await jest.advanceTimersByTimeAsync(60_000);
      expect(root.textContent).toContain('Your 2026 in Review');
      expect(onYearRecapOpen).not.toHaveBeenCalled();

      await clickBanner();

      expect(onYearRecapOpen).toHaveBeenCalledTimes(1);
    });
  });

  async function renderBanners(home: ApiInfoBannerPromotion[], {
    isNftBuyingDisabled = false, enabledFeatures, yearRecap, isYearRecapOpening = false, isYearRecapLongOpening = false,
    dismissedHomeBannerIds, bannerRef = { current: undefined }, capsuleRef = { current: undefined },
  }: {
    isNftBuyingDisabled?: boolean;
    enabledFeatures?: string[];
    yearRecap?: ApiYearRecap;
    isYearRecapOpening?: boolean;
    isYearRecapLongOpening?: boolean;
    dismissedHomeBannerIds?: string[];
    bannerRef?: ElementRef<HTMLDivElement>;
    capsuleRef?: ElementRef<HTMLDivElement>;
  } = {}) {
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      settings: { ...INITIAL_STATE.settings, byAccountId: { [ACCOUNT_ID]: { dismissedHomeBannerIds } } },
      restrictions: { ...INITIAL_STATE.restrictions, isNftBuyingDisabled, enabledFeatures },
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
        yearRecapBannerRef={bannerRef}
        yearRecapCapsuleRef={capsuleRef}
        isYearRecapOpening={isYearRecapOpening}
        isYearRecapLongOpening={isYearRecapLongOpening}
        onYearRecapShow={onYearRecapShow}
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
});

function buildBanner(id: string, actionButton: ApiInfoBannerPromotion['infoBanner']['actionButton']) {
  return {
    id, kind: 'infoBanner', infoBanner: { title: '$mint_card_result', description: 'Details', actionButton },
  } satisfies ApiInfoBannerPromotion;
}
