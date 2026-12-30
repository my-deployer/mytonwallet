import '../../../tests/initFakeTimers';
import '../../global/actions/api/dapps';
import '../../global/actions/api/yearRecap';
import '../../global/actions/ui/dapps';
import '../../global/actions/ui/misc';

import type { ElementRef } from '../../lib/teact/teact';
import React, { useEffect as mockUseEffect } from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { getGlobal, setGlobal } from '../../global';

import type { ApiSite, ApiYearRecap } from '../../api/types';

import { INITIAL_STATE } from '../../global/initialState';
import { pause } from '../../util/schedulers';
import { callApi } from '../../api';

import Explore from './Explore';

jest.mock('../../config', () => ({ ...jest.requireActual('../../config'), APP_COMMIT_HASH: 'running' }));
jest.mock('../../api', () => ({
  callApi: jest.fn(),
}));
jest.mock('./Explore.module.scss', () => ({ featuredItem: 'featuredItem', loadingDots: 'loadingDots' }));

const mockPause = pause;
let mockLoadTime = 0;
let mockCloseStories: NoneToVoidFunction | undefined;
let mockSource: HTMLElement | undefined;
jest.mock('../yearRecap/YearRecapStories', () => ({
  __esModule: true,
  default: ({
    isOpen, sourceRef, onShow, onClose,
  }: {
    isOpen: boolean;
    sourceRef: ElementRef<HTMLElement>;
    onShow: NoneToVoidFunction;
    onClose: NoneToVoidFunction;
  }) => {
    mockCloseStories = onClose;
    mockSource = sourceRef.current;
    mockUseEffect(() => onShow(), [isOpen, onShow]);

    return isOpen ? 'the stories' : 'the stories close';
  },
}));
jest.mock('../yearRecap/helpers/fonts', () => ({
  loadRecapFonts: () => mockPause(mockLoadTime).then(() => ({})),
}));

const ACCOUNT_ID = '0-mainnet';
const TITLE = 'Your 2026 in Review';
const SITE_1 = buildSite('First');
const SITE_2 = buildSite('Second');
const COMMON_SITE: ApiSite = { ...buildSite('Common'), isFeatured: false };

describe('Explore with the year recap', () => {
  const scrollTo = jest.fn();
  let root: HTMLDivElement;

  beforeEach(() => {
    jest.setSystemTime(new Date(2026, 11, 25, 12));
    jest.mocked(callApi).mockReset();
    scrollTo.mockReset();
    mockSource = undefined;
    mockLoadTime = 0;
    Element.prototype.scrollTo = scrollTo;
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    setGlobal({ ...getGlobal(), currentAccountId: undefined });
    await jest.advanceTimersByTimeAsync(10_000);
    root.remove();
  });

  it('puts the card before the featured sites', async () => {
    await renderExplore([SITE_1, SITE_2]);

    const cards = getCards();
    expect(cards.map((card) => card.textContent)).toEqual([
      `${TITLE}Swaps, transfers, staking and more.`, 'FirstAbout First', 'SecondAbout Second',
    ]);
    expect(cards[0].querySelector('[aria-label="Close"]')).toBeNull();
  });

  it('keeps the card on a wallet whose banner on Home is closed', async () => {
    await renderExplore([SITE_1], { dismissedHomeBannerIds: ['year-recap-banner-2026'] });

    expect(getCards()[0].textContent).toContain(TITLE);
  });

  it.each([
    { name: 'no featured site', sites: [COMMON_SITE] },
    { name: 'no site at all', sites: [] },
  ])('shows the section with the card alone when the catalogue has $name', async ({ sites }) => {
    await renderExplore(sites);

    expect(root.textContent).toContain('Trending');
    expect(getCards()).toHaveLength(1);
    expect(getCards()[0].textContent).toContain(TITLE);
  });

  it('shows no card without a recap', async () => {
    await renderExplore([SITE_1], { yearRecap: undefined });

    expect(getCards().map((card) => card.textContent)).toEqual(['FirstAbout First']);
  });

  it('shows no card for a year without a picture', async () => {
    jest.setSystemTime(new Date(2027, 11, 25, 12));
    await renderExplore([SITE_1], { yearRecap: buildRecap(2027) });

    expect(getCards().map((card) => card.textContent)).toEqual(['FirstAbout First']);
  });

  it('gets the stories ready while the card is on the screen, before anyone opens them', async () => {
    // jsdom has neither, and loads no pictures
    Object.assign(document, { elementFromPoint: () => getCards()[0], getAnimations: () => [] });
    jest.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
    global.fetch = jest.fn(() => Promise.resolve({ text: () => Promise.resolve('commit=running\n') } as Response));
    await renderExplore([SITE_1]);
    expect(root.textContent).not.toContain('the stories');

    await jest.advanceTimersByTimeAsync(1000);
    expect(root.textContent).toContain('the stories close');

    TeactDOM.render(<Explore isActive={false} />, root);
    await jest.advanceTimersByTimeAsync(100);
    expect(root.textContent).not.toContain('the stories');
  });

  it('opens the stories out of the card by a click', async () => {
    await renderExplore([SITE_1], { dismissedHomeBannerIds: ['year-recap-banner-2026'] });
    expect(root.textContent).not.toContain('the stories');

    getCards()[0].click();
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toContain('the stories');
    expect(mockSource).toBe(getCards()[0]);
  });

  it('shows on the card that the stories take long to open, until they do', async () => {
    mockLoadTime = 600;
    await renderExplore([SITE_1]);
    getCards()[0].click();
    await jest.advanceTimersByTimeAsync(200);
    expect(getCards()[0].getAttribute('aria-busy')).toBe('true');
    expect(root.querySelector('.loadingDots')).toBeNull();

    await jest.advanceTimersByTimeAsync(200);
    // The icon under them has not loaded, as it never does here
    const icon = getCards()[0].querySelector('.loadingDots')!.parentElement!;
    expect(icon.closest('.opacity-transition:not(.open)')).toBeNull();

    await jest.advanceTimersByTimeAsync(1000);
    expect(root.textContent).toContain('the stories');
    expect(root.querySelector('.loadingDots')).toBeNull();
    expect(getCards()[0].getAttribute('aria-busy')).toBeNull();
  });

  it.each(['Enter', 'Space'])('opens the stories by %s', async (code) => {
    await renderExplore([SITE_1]);

    getCards()[0].dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toContain('the stories');
  });

  it('moves the row with one site by itself, and holds it still while the stories are open', async () => {
    await renderExplore([SITE_1]);
    await jest.advanceTimersByTimeAsync(4500);
    expect(scrollTo).toHaveBeenCalledTimes(1);

    getCards()[0].click();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(root.textContent).toContain('the stories');
    expect(scrollTo).toHaveBeenCalledTimes(1);

    mockCloseStories!();
    await jest.advanceTimersByTimeAsync(4500);
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  it('opens no stories by a drag of the row', async () => {
    await renderExplore([SITE_1]);
    const [card] = getCards();

    card.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, buttons: 1, clientX: 200 }));
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: 100 }));
    window.dispatchEvent(new MouseEvent('mouseup', { clientX: 100 }));
    card.click();
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).not.toContain('the stories');
  });

  it('asks for the recap once, with no need of Home', async () => {
    jest.mocked(callApi).mockImplementation(((method: string) => Promise.resolve(
      method === 'fetchYearRecap' ? { status: 'ready', recap: buildRecap(2026) } : undefined,
    )) as typeof callApi);
    await renderExplore([SITE_1], { yearRecap: undefined });
    await jest.advanceTimersByTimeAsync(20_000);

    expect(jest.mocked(callApi).mock.calls.filter(([method]) => method === 'fetchYearRecap')).toHaveLength(1);
    expect(getCards()[0].textContent).toContain(TITLE);
  });

  async function renderExplore(sites: ApiSite[], options: {
    yearRecap?: ApiYearRecap;
    dismissedHomeBannerIds?: string[];
  } = {}) {
    const { yearRecap, dismissedHomeBannerIds } = { yearRecap: buildRecap(2026), ...options };
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      settings: { ...INITIAL_STATE.settings, byAccountId: { [ACCOUNT_ID]: { dismissedHomeBannerIds } } },
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address: 'EQ-account' } } } } },
      byAccountId: { [ACCOUNT_ID]: {
        yearRecap: yearRecap && {
          recap: yearRecap, baseCurrency: 'USD', addressByChain: { ton: 'EQ-account' },
        },
      } },
      exploreData: { categories: [], sites },
    });
    TeactDOM.render(<Explore isActive />, root);
    await jest.advanceTimersByTimeAsync(100);
  }

  function getCards() {
    return Array.from(root.querySelectorAll<HTMLElement>('.featuredItem'));
  }
});

function buildSite(name: string): ApiSite {
  return {
    url: `https://${name.toLowerCase()}.example`,
    name,
    icon: 'icon.webp',
    extendedIcon: 'wide.webp',
    manifestUrl: '',
    description: `About ${name}`,
    canBeRestricted: false,
    isExternal: false,
    isFeatured: true,
    categoryId: 1,
  };
}

function buildRecap(year: number): ApiYearRecap {
  return {
    year,
    swapCount: 1,
    topSwapTokenIds: [],
    sentCount: 0,
    receivedCount: 0,
    boughtStarCount: 0,
    giftCount: 0,
  };
}
