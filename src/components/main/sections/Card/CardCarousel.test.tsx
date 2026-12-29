import type { TeactNode } from '../../../../lib/teact/teact';
import React, { useLayoutEffect, useRef } from '../../../../lib/teact/teact';
import TeactDOM from '../../../../lib/teact/teact-dom';

import type { Account } from '../../../../global/types';
import type { Signal } from '../../../../util/signals';
import { ContentTab } from '../../../../global/types';

import {
  dispatchMouse, dispatchTouch, scrollViewport, swipeViewport,
} from '../../../../../tests/helpers/snapCarouselGestures';

import { preloadCardArtworks } from '../../../../hooks/useCardArtwork';

import CardCarousel from './CardCarousel';

const CARD_STEP_PX = 308;
const ACCOUNT_IDS = ['first', 'second', 'third', 'fourth', 'fifth'];

let mockAccountIds = ACCOUNT_IDS;
let mockAccountId = 'first';
let mockShownAccountId: string | undefined;
let isMotionDisabled = false;
let isPortraitHomeShown = true;
let hasRisingPromoMascot = false;
// When a case sets it, the carousel's `withGlobal` maps the screen and the promotion from it in place of the two above
let mockGlobalState: AnyLiteral | undefined;
// Most cases check the carousel of full-width cards, which landscape keeps for a single card
let mockIsPortrait = true;
const mockSettingsByAccountId = Object.fromEntries(
  ACCOUNT_IDS.map((id) => [id, { cardBackgroundNft: { address: id } }]),
);
const mockShowCardAccount = jest.fn();
const mockSwitchToCardAccount = jest.fn();
const mockRenderCard = jest.fn();
const mockFitCardBalance = jest.fn();
const mockHandleYieldClick = jest.fn();

type MapStateToProps = (global: AnyLiteral) => AnyLiteral;

jest.mock('../../../../global', () => ({
  setGlobal: jest.fn(),
  getGlobal: () => ({
    currentAccountId: mockAccountId,
    shownCardAccountId: mockShownAccountId,
    settings: { byAccountId: mockSettingsByAccountId },
  }),
  getActions: () => ({ showCardAccount: mockShowCardAccount, switchToCardAccount: mockSwitchToCardAccount }),
  withGlobal: (mapStateToProps: MapStateToProps) => (Component: (props: AnyLiteral) => TeactNode) => {
    const { default: TeactReact } = jest.requireActual('../../../../lib/teact/teact');

    return (props: AnyLiteral) => TeactReact.createElement(Component, {
      ...props,
      ...mockMapScreenProps(mapStateToProps),
    });
  },
}));
jest.mock('../../../../global/selectors', () => ({
  ...jest.requireActual('../../../../global/selectors'),
  selectCurrentAccountId: (global: { currentAccountId: string }) => global.currentAccountId,
  selectShownCardAccountId: (global: { currentAccountId: string; shownCardAccountId?: string }) => (
    global.shownCardAccountId ?? global.currentAccountId
  ),
}));
jest.mock('../../../../util/windowEnvironment', () => ({
  ...jest.requireActual('../../../../util/windowEnvironment'),
  REM: 16,
}));
jest.mock('../../../../hooks/useCardArtwork', () => ({ preloadCardArtworks: jest.fn() }));
jest.mock('../../../../hooks/useDeviceScreen', () => ({ useDeviceScreen: () => ({ isPortrait: mockIsPortrait }) }));
jest.mock('../../../../hooks/useLang', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('./Card', () => {
  const { useLayoutEffect } = jest.requireActual('../../../../lib/teact/teact');

  return {
    __esModule: true,
    // Draws its face and fits its balance as `Card` does, once the carousel reports the width of its cards
    default: (props: { getCarouselCardWidth: Signal<number | undefined> }) => {
      const content = mockRenderCard(props);
      const { getCarouselCardWidth } = props;

      useLayoutEffect(() => {
        function fitBalance() {
          if (getCarouselCardWidth() !== undefined) mockFitCardBalance(mockGetCarouselCardWidth());
        }

        fitBalance();
        return getCarouselCardWidth.subscribe(fitBalance);
      }, [getCarouselCardWidth]);

      return <div data-card-face>{content}</div>;
    },
  };
});

let root: HTMLDivElement;
let viewport: HTMLDivElement;

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
  mockAccountIds = ACCOUNT_IDS;
  mockAccountId = 'first';
  mockShownAccountId = undefined;
  isMotionDisabled = false;
  isPortraitHomeShown = true;
  hasRisingPromoMascot = false;
  mockGlobalState = undefined;
  mockIsPortrait = true;
  mockRenderCard.mockReset();
  mockFitCardBalance.mockReset();
  mockShowCardAccount.mockReset();
  mockShowCardAccount.mockImplementation(({ accountId }: { accountId: string }) => queueMicrotask(() => {
    if (mockShownAccountId === undefined && accountId === mockAccountId) return;

    mockShownAccountId = accountId;
    renderCarouselWithGlobal();
  }));
  mockSwitchToCardAccount.mockReset();
  mockSwitchToCardAccount.mockImplementation(({ accountId }: { accountId: string }) => queueMicrotask(() => {
    mockAccountId = accountId;
    mockShownAccountId = undefined;
    renderCarouselWithGlobal();
  }));
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(async () => {
  TeactDOM.render(undefined, root);
  await jest.advanceTimersByTimeAsync(50);
  root.remove();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function getCarouselProps() {
  return {
    accountId: mockAccountId,
    selectedId: mockShownAccountId ?? mockAccountId,
    accounts: mockAccountIds.map((id) => [id, { title: id }] as [string, Account]),
    isMotionDisabled,
    isPortraitHomeShown,
    hasRisingPromoMascot,
    onYieldClick: mockHandleYieldClick,
  };
}

function mockMapScreenProps(mapStateToProps: MapStateToProps) {
  if (!mockGlobalState) return {};

  const stateProps = mapStateToProps(mockGlobalState);

  return {
    isPortraitHomeShown: stateProps.isPortraitHomeShown,
    hasRisingPromoMascot: stateProps.hasRisingPromoMascot,
  };
}

// The first account's state in the global state, with the other accounts the carousel shows
function buildGlobalState(accountState: AnyLiteral) {
  return {
    currentAccountId: 'first',
    accounts: { byId: Object.fromEntries(ACCOUNT_IDS.map((id) => [id, { title: id, byChain: {} }])) },
    byAccountId: { first: accountState },
    settings: { byAccountId: mockSettingsByAccountId, orderedAccountIds: ACCOUNT_IDS },
  };
}

function renderCarouselWithGlobal() {
  TeactDOM.render(<CardCarousel {...getCarouselProps()} />, root);
}

async function renderCarousel() {
  renderCarouselWithGlobal();
  await jest.advanceTimersByTimeAsync(50);
  viewport = root.querySelector('[dir="ltr"]')!;
}

// The portrait wallet scrolls in the slide of the app, as `getScrollableContainer` finds it
function renderInWalletScroll() {
  root.classList.add('app-slide-content');
  return renderCarousel();
}

function getIsToolbarClear() {
  return document.documentElement.classList.contains('with-clear-home-toolbar');
}

function mockGetCarouselCardWidth() {
  return document.querySelector<HTMLElement>('[dir="ltr"]')!.style.getPropertyValue('--carousel-card-width');
}

async function swipeTo(left: number) {
  await swipeViewport(viewport, left, 50);
}

function getRenderedAccountIds() {
  const accountIds = mockRenderCard.mock.calls.map(([{ accountId }]: [{ accountId: string }]) => accountId);

  return Array.from(new Set(accountIds)).sort((first, second) => (
    ACCOUNT_IDS.indexOf(first) - ACCOUNT_IDS.indexOf(second)
  ));
}

function getStillAccountIds() {
  const lastPropsByAccountId = new Map(mockRenderCard.mock.calls.map(
    ([props]: [{ accountId: string; isStill: boolean }]) => [props.accountId, props],
  ));

  return Array.from(lastPropsByAccountId.values()).filter(({ isStill }) => isStill).map(({ accountId }) => accountId);
}

function declineSwitches() {
  mockSwitchToCardAccount.mockImplementation(() => {
    mockShownAccountId = undefined;
    renderCarouselWithGlobal();
  });
}

it('asks for the account of the card after the gesture settles', async () => {
  await renderCarousel();
  await swipeTo(CARD_STEP_PX);

  expect(mockSwitchToCardAccount).toHaveBeenCalledTimes(1);
  expect(mockSwitchToCardAccount).toHaveBeenCalledWith({ accountId: 'second' });
});

it('shows the nearest card without asking for its account while the finger is on the card', async () => {
  await renderCarousel();
  dispatchTouch('touchstart', [{}], viewport);
  scrollViewport(viewport, CARD_STEP_PX);
  await jest.advanceTimersByTimeAsync(300);

  expect(mockShowCardAccount).toHaveBeenLastCalledWith({ accountId: 'second' });
  expect(mockSwitchToCardAccount).not.toHaveBeenCalled();
});

it('mounts only the settled card and its neighbours', async () => {
  await renderCarousel();

  expect(getRenderedAccountIds()).toEqual(['first', 'second']);

  mockRenderCard.mockClear();
  await swipeTo(CARD_STEP_PX);

  expect(getRenderedAccountIds()).toEqual(['first', 'second', 'third']);
});

it('drags the card with the mouse and stops at the neighbouring account', async () => {
  isMotionDisabled = true;
  await renderCarousel();
  dispatchMouse('mousedown', viewport, 1000);
  dispatchMouse('mousemove', window, 0);
  await jest.advanceTimersByTimeAsync(50);

  expect(viewport.scrollLeft).toBe(CARD_STEP_PX);

  viewport.dispatchEvent(new Event('scroll'));
  dispatchMouse('mouseup', window, 0);
  await jest.advanceTimersByTimeAsync(50);
  window.dispatchEvent(new Event('click'));

  expect(mockSwitchToCardAccount).toHaveBeenCalledWith({ accountId: 'second' });
});

it('gives the cards their width before they fit the balance font', async () => {
  mockFitCardBalance.mockClear();
  await renderCarousel();

  expect(mockFitCardBalance).toHaveBeenCalled();
  expect(mockFitCardBalance.mock.calls[0][0]).toBe('300px');
});

it('fits the cards to the width that an ancestor leaves the carousel in its own layout effect', async () => {
  const SCROLLBAR_WIDTH_PX = 6;
  jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function getClientWidth(
    this: HTMLElement,
  ) {
    return this.closest('.with-scrollbar') ? 300 - SCROLLBAR_WIDTH_PX : 300;
  });

  // Gives its content a scrollbar in its own layout effect, as `Transition` adds its slide classes
  function SlideWithScrollbar({ children }: { children: TeactNode }) {
    const slideRef = useRef<HTMLDivElement>();

    useLayoutEffect(() => {
      slideRef.current!.classList.add('with-scrollbar');
    }, []);

    return <div ref={slideRef}>{children}</div>;
  }

  TeactDOM.render(<SlideWithScrollbar><CardCarousel {...getCarouselProps()} /></SlideWithScrollbar>, root);
  await jest.advanceTimersByTimeAsync(50);

  expect(mockFitCardBalance).toHaveBeenCalledWith('294px');
  expect(mockFitCardBalance).not.toHaveBeenCalledWith('300px');
});

describe('when Home shows again', () => {
  let resizeCallbacks: NoneToVoidFunction[];
  let width: number;

  beforeEach(async () => {
    resizeCallbacks = [];
    width = 300;
    jest.spyOn(window, 'ResizeObserver').mockImplementation((callback) => {
      resizeCallbacks.push(callback as NoneToVoidFunction);

      return { observe: jest.fn(), unobserve: jest.fn(), disconnect: jest.fn() };
    });
    jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    mockAccountId = 'third';
    await renderCarousel();

    // jsdom lays nothing out, while a browser has nowhere to scroll without the width of the cards
    let scrollLeft = 2 * CARD_STEP_PX;
    Object.defineProperty(viewport, 'scrollLeft', {
      get: () => (width && mockGetCarouselCardWidth() !== '0px' ? scrollLeft : 0),
      set: (left: number) => {
        scrollLeft = width && mockGetCarouselCardWidth() !== '0px' ? left : 0;
      },
    });
    width = 0;
    await resize();
    width = 300;
  });

  async function resize() {
    resizeCallbacks.forEach((callback) => callback());
    await jest.advanceTimersByTimeAsync(1000);
  }

  it('keeps the account when the browser reports the scroll position before the resize', async () => {
    viewport.dispatchEvent(new Event('scroll'));
    await jest.advanceTimersByTimeAsync(50);
    await resize();

    expect(mockSwitchToCardAccount).not.toHaveBeenCalled();
    expect(viewport.scrollLeft).toBe(2 * CARD_STEP_PX);
  });

  it.each(['without', 'with'])('moves to an account chosen before the resize %s motion', async (motion) => {
    isMotionDisabled = motion === 'without';
    mockAccountId = 'fourth';
    renderCarouselWithGlobal();
    // The resize comes in the frame that starts the move
    await jest.advanceTimersByTimeAsync(20);
    await resize();

    expect(mockSwitchToCardAccount).not.toHaveBeenCalled();
    expect(viewport.scrollLeft).toBe(3 * CARD_STEP_PX);
  });
});

it('mounts a far account before moving there and keeps the shown card until then', async () => {
  isMotionDisabled = true;
  await renderCarousel();
  mockRenderCard.mockClear();
  mockAccountId = 'fifth';

  let scrollLeftOnMount: number | undefined;
  let isOldCardMountedWithNew = false;

  mockRenderCard.mockImplementation(({ accountId }: { accountId: string }) => {
    if (accountId !== 'fifth' || scrollLeftOnMount !== undefined) return;

    scrollLeftOnMount = viewport.scrollLeft;
    // Cards render in list order, so the card before `fourth` belongs to the same render as `fifth`
    isOldCardMountedWithNew = mockRenderCard.mock.calls.at(-3)?.[0].accountId === 'first';
  });

  await renderCarousel();
  await jest.advanceTimersByTimeAsync(100);
  mockRenderCard.mockReset();

  expect(scrollLeftOnMount).toBe(0);
  expect(isOldCardMountedWithNew).toBe(true);
  expect(viewport.scrollLeft).toBe(4 * CARD_STEP_PX);
});

it('pauses only the current card during a gesture', async () => {
  await renderCarousel();
  mockRenderCard.mockClear();
  dispatchTouch('touchstart', [{}], viewport);
  scrollViewport(viewport, 100);
  await jest.advanceTimersByTimeAsync(50);

  const pausedAccountIds = mockRenderCard.mock.calls
    .filter(([{ isPaused }]: [{ isPaused: boolean }]) => isPaused)
    .map(([{ accountId }]: [{ accountId: string }]) => accountId);

  expect(new Set(pausedAccountIds)).toEqual(new Set(['first']));
});

it('keeps the previous account card paused until the selected account activates', async () => {
  mockSwitchToCardAccount.mockReturnValue(new Promise(() => undefined));
  await renderCarousel();
  await swipeTo(CARD_STEP_PX);

  const previousCard = mockRenderCard.mock.calls
    .filter(([{ accountId }]: [{ accountId: string }]) => accountId === 'first').at(-1)![0];

  expect(mockAccountId).toBe('first');
  expect(previousCard).toMatchObject({ isActive: true, isPaused: true });

  mockAccountId = 'second';
  mockShownAccountId = undefined;
  await renderCarousel();

  const selectedCard = mockRenderCard.mock.calls
    .filter(([{ accountId }]: [{ accountId: string }]) => accountId === 'second').at(-1)![0];

  expect(selectedCard).toMatchObject({ isActive: true, isPaused: false });
});

it('keeps the settled card mounted while the destination artwork decodes', async () => {
  let finishDecoding!: NoneToVoidFunction;
  const decoding = new Promise<void>((resolve) => {
    finishDecoding = resolve;
  });

  mockRenderCard.mockImplementation(({ accountId }: { accountId: string }) => (
    <div data-rendered-account={accountId}>{accountId === 'fifth' && <img alt="" />}</div>
  ));
  mockFitCardBalance.mockImplementation(() => {
    const artwork = root.querySelector('img');
    if (artwork) artwork.decode = () => decoding;
  });
  await renderCarousel();
  mockAccountId = 'fifth';
  await renderCarousel();
  await jest.advanceTimersByTimeAsync(100);

  expect(viewport.scrollLeft).toBe(0);
  expect(root.querySelector('[data-rendered-account="first"]')).not.toBeNull();
  expect(root.querySelector('[data-rendered-account="fifth"]')).not.toBeNull();

  finishDecoding();
  await jest.advanceTimersByTimeAsync(50);

  expect(viewport.scrollLeft).toBe(4 * CARD_STEP_PX);
  expect(root.querySelector('[data-rendered-account="first"]')).toBeNull();
});

it('returns to the current account when the switch is declined', async () => {
  isMotionDisabled = true;
  declineSwitches();
  await renderCarousel();
  await swipeTo(CARD_STEP_PX);
  await jest.advanceTimersByTimeAsync(100);

  expect(mockAccountId).toBe('first');
  expect(viewport.scrollLeft).toBe(0);
});

it('follows an account that another flow has activated during a gesture', async () => {
  isMotionDisabled = true;
  declineSwitches();
  await renderCarousel();
  dispatchTouch('touchstart', [{}], viewport);
  scrollViewport(viewport, CARD_STEP_PX);
  mockAccountId = 'third';
  await renderCarousel();
  dispatchTouch('touchend', [], window);
  viewport.dispatchEvent(new Event('scrollend'));
  await jest.advanceTimersByTimeAsync(100);

  expect(mockAccountId).toBe('third');
  expect(viewport.scrollLeft).toBe(2 * CARD_STEP_PX);
});

it('keeps the account chosen outside the carousel while the card still slides to the previous one', async () => {
  await renderCarousel();
  mockShowCardAccount.mockClear();
  mockAccountId = 'second';
  renderCarouselWithGlobal();
  await jest.advanceTimersByTimeAsync(30);

  expect(viewport.scrollLeft).toBeGreaterThan(0);
  expect(viewport.scrollLeft).toBeLessThan(CARD_STEP_PX / 2);

  mockAccountId = 'third';
  renderCarouselWithGlobal();
  await jest.advanceTimersByTimeAsync(1000);

  expect(mockShowCardAccount).not.toHaveBeenCalled();
  expect(mockSwitchToCardAccount).not.toHaveBeenCalled();
  expect(viewport.scrollLeft).toBe(2 * CARD_STEP_PX);
});

it('settles a gesture that the previous carousel did not finish', async () => {
  isMotionDisabled = true;
  mockShownAccountId = 'second';
  await renderCarousel();

  expect(viewport.scrollLeft).toBe(CARD_STEP_PX);
  expect(mockSwitchToCardAccount).toHaveBeenCalledWith({ accountId: 'second' });
});

it('preloads the artwork of every wallet, nearest first', async () => {
  mockAccountId = 'third';
  await renderCarousel();

  expect(preloadCardArtworks).toHaveBeenLastCalledWith([
    { address: 'third' }, { address: 'second' }, { address: 'fourth' }, { address: 'first' }, { address: 'fifth' },
  ]);
});

it('moves the mounted window to an account changed outside the carousel under a resting finger', async () => {
  await renderCarousel();
  dispatchTouch('touchstart', [{}], viewport);
  mockRenderCard.mockClear();
  mockAccountId = 'fifth';
  await renderCarousel();

  expect(getRenderedAccountIds()).toEqual(expect.arrayContaining(['fourth', 'fifth']));
  expect(getRenderedAccountIds()).not.toContain('third');
});

it('drops a pending jump to a far account when the current account returns to the settled card', async () => {
  mockRenderCard.mockImplementation(({ accountId }: { accountId: string }) => (
    <div data-rendered-account={accountId}>{accountId === 'fifth' && <img alt="" />}</div>
  ));
  mockFitCardBalance.mockImplementation(() => {
    const artwork = root.querySelector('img');
    if (artwork) artwork.decode = () => new Promise(() => undefined);
  });
  await renderCarousel();
  mockAccountId = 'fifth';
  await renderCarousel();
  mockAccountId = 'first';
  await renderCarousel();
  dispatchTouch('touchstart', [{}], viewport);
  dispatchTouch('touchend', [], window);
  await jest.advanceTimersByTimeAsync(500);

  expect(viewport.scrollLeft).toBe(0);
  expect(mockSwitchToCardAccount).not.toHaveBeenCalled();
});

it('aligns back after an external account switch under a stationary finger settles', async () => {
  await renderCarousel();
  dispatchTouch('touchstart', [{}], viewport);
  mockAccountId = 'fifth';
  await renderCarousel();
  viewport.dispatchEvent(new Event('scroll'));
  dispatchTouch('touchend', [], window);
  await jest.advanceTimersByTimeAsync(100);
  mockAccountId = 'first';
  mockShownAccountId = undefined;
  await renderCarousel();
  await jest.advanceTimersByTimeAsync(100);

  expect(viewport.scrollLeft).toBe(0);
});

it('clears the toolbar over the top of the wallet, into which the promotion mascot rises', async () => {
  hasRisingPromoMascot = true;
  await renderInWalletScroll();

  expect(getIsToolbarClear()).toBe(true);
});

it('gives the toolbar its background back while the wallet scrolls under it, and clears it at the top', async () => {
  hasRisingPromoMascot = true;
  await renderInWalletScroll();

  root.scrollTop = 40;
  root.dispatchEvent(new Event('scroll'));
  await jest.advanceTimersByTimeAsync(50);

  expect(getIsToolbarClear()).toBe(false);

  root.scrollTop = 0;
  root.dispatchEvent(new Event('scroll'));
  await jest.advanceTimersByTimeAsync(50);

  expect(getIsToolbarClear()).toBe(true);
});

it('keeps the toolbar background without a promotion mascot that rises above the card', async () => {
  await renderInWalletScroll();

  expect(getIsToolbarClear()).toBe(false);
});

it('keeps the toolbar background over another screen, under which Home stays mounted', async () => {
  hasRisingPromoMascot = true;
  isPortraitHomeShown = false;
  await renderInWalletScroll();

  expect(getIsToolbarClear()).toBe(false);
});

const TOKEN_SCREEN_STATE = {
  activeContentTab: ContentTab.Activity,
  activityReturnContentTab: ContentTab.Overview,
  currentTokenId: 'ton:native',
};

it.each([
  ['a token', TOKEN_SCREEN_STATE],
  ['a full list', { activeContentTab: ContentTab.Assets }],
])('keeps the toolbar background on the return from %s to Home left scrolled, as the promotion came meanwhile', async (
  _, screenState,
) => {
  const config = { activePromotion: { cardOverlay: { mascotIcon: { top: 23 } } } };
  mockGlobalState = buildGlobalState({ activeContentTab: ContentTab.Overview });
  await renderInWalletScroll();
  root.scrollTop = 40;
  root.dispatchEvent(new Event('scroll'));

  // The screen shows instead of Home, which reads as scrolled to its top while hidden, and the promotion arrives
  root.scrollTop = 0;
  mockGlobalState = buildGlobalState({ ...screenState, config });
  renderCarouselWithGlobal();
  await jest.advanceTimersByTimeAsync(50);

  // The browser can restore the offset of the screen that shows again without a scroll event
  root.scrollTop = 40;
  mockGlobalState = buildGlobalState({ activeContentTab: ContentTab.Overview, config });
  renderCarouselWithGlobal();
  await jest.advanceTimersByTimeAsync(50);

  expect(getIsToolbarClear()).toBe(false);
});

it('keeps the toolbar background in landscape, which has no toolbar over the card', async () => {
  hasRisingPromoMascot = true;
  mockIsPortrait = false;
  await renderInWalletScroll();

  expect(getIsToolbarClear()).toBe(false);
});

describe('cover flow in landscape', () => {
  beforeEach(() => {
    mockIsPortrait = false;
  });

  it('mounts the neighbours of the settled card and the cards behind them', async () => {
    await renderCarousel();

    expect(getRenderedAccountIds()).toEqual(['first', 'second', 'third']);
  });

  it('keeps the cards behind the neighbours still', async () => {
    await renderCarousel();

    expect(getStillAccountIds()).toEqual(['third']);

    root.querySelectorAll('[data-card-face]')[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await jest.advanceTimersByTimeAsync(500);

    expect(getStillAccountIds()).toEqual(['fourth']);
  });

  it('keeps the cards as wide as a single card and scrolls them by the minimum step', async () => {
    await renderCarousel();

    expect(mockFitCardBalance).toHaveBeenLastCalledWith('300px');
    expect(viewport.style.getPropertyValue('--carousel-card-width')).toBe('300px');
    expect(viewport.style.getPropertyValue('--carousel-slot-width')).toBe('40px');
  });

  it('turns to the neighbouring card that peeks out from behind the shown one when it is clicked', async () => {
    await renderCarousel();

    const nextCard = root.querySelectorAll('[data-card-face]')[1];
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });

    nextCard.dispatchEvent(click);
    await jest.advanceTimersByTimeAsync(500);

    expect(click.defaultPrevented).toBe(true);
    expect(mockSwitchToCardAccount).toHaveBeenLastCalledWith({ accountId: 'second' });
  });

  it('makes the wallet of a neighbouring card current when it is clicked without motion', async () => {
    isMotionDisabled = true;
    await renderCarousel();

    root.querySelectorAll('[data-card-face]')[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await jest.advanceTimersByTimeAsync(500);

    expect(mockSwitchToCardAccount).toHaveBeenLastCalledWith({ accountId: 'second' });
    expect(mockAccountId).toBe('second');
  });

  it('leaves a click on the shown card to the card', async () => {
    await renderCarousel();
    mockShowCardAccount.mockClear();

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });

    root.querySelector('[data-card-face]')!.dispatchEvent(click);
    await jest.advanceTimersByTimeAsync(500);

    expect(click.defaultPrevented).toBe(false);
    expect(mockShowCardAccount).not.toHaveBeenCalled();
    expect(mockSwitchToCardAccount).not.toHaveBeenCalled();
  });

  it('keeps the full-width carousel for a single card', async () => {
    mockAccountIds = ['first'];
    await renderCarousel();

    expect(viewport.style.getPropertyValue('--carousel-slot-width')).toBe('');
  });

  it('keeps the neighbour of the shown card while the artwork of a far card decodes', async () => {
    mockRenderCard.mockImplementation(({ accountId }: { accountId: string }) => (
      <div data-rendered-account={accountId}>{accountId === 'fifth' && <img alt="" />}</div>
    ));
    mockFitCardBalance.mockImplementation(() => {
      const artwork = root.querySelector('img');
      if (artwork) artwork.decode = () => new Promise(() => undefined);
    });
    await renderCarousel();
    mockAccountId = 'fifth';
    await renderCarousel();
    await jest.advanceTimersByTimeAsync(100);

    expect(viewport.scrollLeft).toBe(0);
    expect(root.querySelector('[data-rendered-account="second"]')).not.toBeNull();
    expect(root.querySelector('[data-rendered-account="fifth"]')).not.toBeNull();
  });

  it('turns the neighbours flat once motion turns off', async () => {
    await renderCarousel();

    const nextCard = root.querySelectorAll<HTMLElement>('[data-card-carousel-pose]')[1];

    expect(nextCard.style.transform).toContain('matrix3d');

    isMotionDisabled = true;
    await renderCarousel();

    expect(nextCard.style.transform).not.toContain('matrix3d');
  });
});
