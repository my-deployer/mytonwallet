import '../../../tests/initFakeTimers';
import '../../global/actions/ui/misc';
import './testQrCodeMock';

import React, { beginHeavyAnimation } from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { getActions, getGlobal, setGlobal } from '../../global';

import type { ApiChain } from '../../api/types';

import { selectCurrentAccountState } from '../../global/selectors';
import { QR_STAGE_SELECTOR } from '../../util/fund/chainPager';
import {
  dispatchMouse, dispatchTouch, scrollViewport, swipeViewport,
} from '../../../tests/helpers/snapCarouselGestures';
import { mockLang } from './testEnvironmentMock';
import {
  FUND_ACCOUNT_ID,
  FUND_CONTENT_PROPS,
  getPageChain,
  getQrData,
  getShownChain,
  getShownPage,
  mockPageWidth,
  setFundGlobal,
} from './testHelpers';

import Content from './Content';

const mockResizeCallbacks: NoneToVoidFunction[] = [];

const CHAINS: ApiChain[] = ['bitcoin', 'ton', 'tron'];
const PAGE_WIDTH = 300;
const FRAME_MS = 16;

describe('Fund pages of the chains', () => {
  let root: HTMLDivElement;
  let widthSpy: jest.SpyInstance<number>;
  const { ResizeObserver } = window;

  beforeEach(() => {
    mockLang.isRtl = false;
    mockResizeCallbacks.length = 0;
    widthSpy = mockPageWidth(PAGE_WIDTH);
    // jsdom lays nothing out, so the test resizes the pages itself
    window.ResizeObserver = class {
      constructor(callback: NoneToVoidFunction) {
        mockResizeCallbacks.push(callback);
      }

      observe() {}

      unobserve() {}

      disconnect() {}
    } as unknown as typeof ResizeObserver;
    root = document.createElement('div');
    document.body.append(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
    jest.restoreAllMocks();
    window.ResizeObserver = ResizeObserver;
    // jsdom has no Web Animations
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  });

  async function renderFund({ chains = CHAINS, chain, isAnimated }: {
    chains?: ApiChain[];
    chain?: ApiChain;
    isAnimated?: boolean;
  } = {}) {
    setFundGlobal({ chains, chain, isAnimated });
    TeactDOM.render(<Content {...FUND_CONTENT_PROPS} />, root);
    await jest.advanceTimersByTimeAsync(1000);
  }

  function getPages() {
    return Array.from(root.querySelectorAll<HTMLElement>('.custom-scroll'));
  }

  function getPager() {
    return getPages()[0].parentElement!;
  }

  // The QR code with its icons, which leaves and comes in with its page
  function getQrItem(page: HTMLElement) {
    return page.querySelector<HTMLElement>('[data-qr-item]')!;
  }

  function getChosenChain() {
    return selectCurrentAccountState(getGlobal())?.receiveModalChain;
  }

  function getCurrentTab() {
    return root.querySelector('.current-tab')?.textContent;
  }

  function mockAnimation() {
    const animate = jest.fn().mockImplementation(() => ({ cancel: jest.fn() }));
    HTMLElement.prototype.animate = animate;

    return animate;
  }

  function scrollPager(left: number) {
    scrollViewport(getPager(), left);
  }

  // The browser moves each position by a part of a pixel and reports it with a scroll event in the next frame
  function snapToFractionalPixels(pager: HTMLElement, offset = -0.4) {
    let scrollLeft = pager.scrollLeft;

    Object.defineProperty(pager, 'scrollLeft', {
      configurable: true,
      get: () => scrollLeft,
      set: (left: number) => {
        scrollLeft = left + offset;
        requestAnimationFrame(() => pager.dispatchEvent(new Event('scroll')));
      },
    });
  }

  async function swipeTo(left: number) {
    await swipeViewport(getPager(), left, 100);
  }

  // A far chain's page is drawn first, and the pages jump to it in a later frame
  async function waitForPager(left: number) {
    for (let frame = 0; frame < 30 && getPager().scrollLeft !== left; frame++) {
      await jest.advanceTimersByTimeAsync(16);
    }
  }

  function resizePages(width: number) {
    widthSpy.mockReturnValue(width);
    mockResizeCallbacks.forEach((callback) => callback());
  }

  function dispatchWheel(deltaX: number, deltaY = 0) {
    const event = new WheelEvent('wheel', {
      bubbles: true, cancelable: true, deltaX, deltaY,
    });

    getShownPage(root).querySelector(QR_STAGE_SELECTOR)!.dispatchEvent(event);

    return event;
  }

  it('shows the next chain once a swipe brings its page in', async () => {
    await renderFund({ chain: 'bitcoin' });

    await swipeTo(PAGE_WIDTH);

    expect(getShownChain(root)).toBe('ton');
    expect(getChosenChain()).toBe('ton');
    expect(getCurrentTab()).toBe('TON');
  });

  // As on Home, the tabs follow the swipe before the finger lifts
  it('chooses the chain a swipe passes halfway while the finger is still down', async () => {
    await renderFund({ chain: 'bitcoin' });

    dispatchTouch('touchstart', [{}], getPager());
    scrollPager(PAGE_WIDTH * 0.6);
    await jest.advanceTimersByTimeAsync(100);

    expect(getCurrentTab()).toBe('TON');

    scrollPager(PAGE_WIDTH * 0.4);
    await jest.advanceTimersByTimeAsync(100);

    expect(getCurrentTab()).toBe('Bitcoin');
  });

  // Fund is drawn again a frame after the scroll that chose the next chain, so the next scroll may come first
  it('chooses the chain the finger comes back to before Fund is drawn again', async () => {
    await renderFund({ chain: 'bitcoin' });

    dispatchTouch('touchstart', [{}], getPager());
    scrollPager(PAGE_WIDTH * 0.6);
    // The chosen chain is stored, as between two scroll events in the browser
    await Promise.resolve();
    scrollPager(PAGE_WIDTH * 0.4);
    await jest.advanceTimersByTimeAsync(100);

    expect(getChosenChain()).toBe('bitcoin');
    expect(getCurrentTab()).toBe('Bitcoin');
  });

  // The window's opening animation holds back the drawing of what changes elsewhere
  it('keeps a swiped page in place and the tabs with it while the window opens', async () => {
    await renderFund({ chain: 'bitcoin', isAnimated: true });
    beginHeavyAnimation(550);

    await swipeTo(PAGE_WIDTH);

    expect(getCurrentTab()).toBe('TON');

    const positions: number[] = [];
    for (let frame = 0; frame < 60; frame++) {
      await jest.advanceTimersByTimeAsync(16);
      positions.push(getPager().scrollLeft);
    }

    expect(Math.min(...positions)).toBe(PAGE_WIDTH);
    expect(getShownChain(root)).toBe('ton');
  });

  // The pages beside it are out of view, so Tab and screen readers skip them
  it('leaves only the page in view to the keyboard and screen readers', async () => {
    await renderFund({ chain: 'bitcoin' });

    await swipeTo(PAGE_WIDTH);

    expect(getPages().map((page) => page.inert)).toEqual([true, false, true]);
  });

  // Worked example of iOS's Fund: halfway, the next chain's code is halfway from 0.25 to 1 opacity, and the two
  // artworks are mixed half and half, the next one over the whole of the shown one, so nothing shows through
  it('fades the next chain in by how far its page has come', async () => {
    await renderFund({ chain: 'bitcoin', isAnimated: true });
    const nextPage = getPages()[1];
    const [shownArtwork, nextArtwork] = Array.from(getPager().previousElementSibling!.children) as HTMLElement[];

    dispatchTouch('touchstart', [{}], getPager());
    scrollPager(PAGE_WIDTH / 2);

    expect(getQrItem(nextPage).style.opacity).toBe('0.625');
    expect(shownArtwork.style.opacity).toBe('1');
    expect(nextArtwork.style.opacity).toBe('0.5');
  });

  it('keeps the QR codes still on their pages with animations off', async () => {
    await renderFund({ chain: 'bitcoin' });

    dispatchTouch('touchstart', [{}], getPager());
    scrollPager(PAGE_WIDTH / 2);

    expect(getQrItem(getPages()[1]).style.transform).toBe('');
    expect(getQrItem(getPages()[1]).style.opacity).toBe('');
  });

  it('moves one chain for a trackpad swipe however long', async () => {
    await renderFund({ chains: ['bitcoin', 'ton', 'tron', 'bnb'], chain: 'bitcoin' });

    const event = dispatchWheel(PAGE_WIDTH * 3);
    dispatchWheel(PAGE_WIDTH * 3);
    await jest.advanceTimersByTimeAsync(1000);

    expect(event.defaultPrevented).toBe(true);
    expect(getShownChain(root)).toBe('ton');
  });

  it('leaves an upward wheel to the page', async () => {
    await renderFund({ chain: 'bitcoin' });

    const event = dispatchWheel(10, 100);
    await jest.advanceTimersByTimeAsync(1000);

    expect(event.defaultPrevented).toBe(false);
    expect(getShownChain(root)).toBe('bitcoin');
  });

  it('stays on the first chain when swiped back from it', async () => {
    await renderFund({ chain: 'bitcoin' });

    dispatchWheel(-PAGE_WIDTH);
    await jest.advanceTimersByTimeAsync(1000);

    expect(getShownChain(root)).toBe('bitcoin');
    expect(getPager().scrollLeft).toBe(0);
  });

  it('drags the QR code with the mouse to the next chain', async () => {
    await renderFund({ chain: 'bitcoin' });

    dispatchMouse('mousedown', getShownPage(root).querySelector(QR_STAGE_SELECTOR)!, 250);
    dispatchMouse('mousemove', window, 150);
    dispatchMouse('mousemove', window, 50);
    dispatchMouse('mouseup', window, 50);
    await jest.advanceTimersByTimeAsync(1000);

    expect(getShownChain(root)).toBe('ton');
  });

  it('leaves the chain when the mouse drags across the address', async () => {
    await renderFund({ chain: 'bitcoin' });

    dispatchMouse('mousedown', getShownPage(root).querySelector('[title="Copy"]')!, 250);
    dispatchMouse('mousemove', window, 150);
    dispatchMouse('mousemove', window, 50);
    dispatchMouse('mouseup', window, 50);
    await jest.advanceTimersByTimeAsync(1000);

    expect(getShownChain(root)).toBe('bitcoin');
    expect(getPager().scrollLeft).toBe(0);
  });

  // Safari scrolls the pages after a pressed mouse that leaves them unless the press is cancelled, and jsdom does not
  it('keeps the browser from scrolling the pages after a mouse pressed on them', async () => {
    await renderFund({ chain: 'bitcoin' });

    const page = getShownPage(root);

    [page, page.querySelector(QR_STAGE_SELECTOR)!, page.querySelector('[title="Copy"]')!].forEach((target) => {
      expect(dispatchMouse('mousedown', target, 250).defaultPrevented).toBe(true);
      dispatchMouse('mouseup', window, 250);
    });
  });

  it('moves the pages to a chain chosen elsewhere, such as with a tab', async () => {
    const animate = mockAnimation();
    await renderFund({ chain: 'bitcoin', isAnimated: true });

    getActions().setReceiveActiveTab({ chain: 'ton' });
    await jest.advanceTimersByTimeAsync(1000);

    expect(getShownChain(root)).toBe('ton');
    expect(getPager().scrollLeft).toBe(PAGE_WIDTH);
    expect(animate).not.toHaveBeenCalled();
  });

  // A settled page snaps to the nearest whole pixel of the screen, which may lie between two CSS pixels. Taken for a new
  // movement, that would never end, and the address of the old chain would stay under the tab of the new one.
  it('shows the chain of the chosen tab on a screen with a fractional pixel ratio', async () => {
    await renderFund({ chain: 'ton', isAnimated: true });
    snapToFractionalPixels(getPager());
    scrollPager(PAGE_WIDTH);
    await jest.advanceTimersByTimeAsync(1000);

    getActions().setReceiveActiveTab({ chain: 'tron' });
    await jest.advanceTimersByTimeAsync(1000);

    expect(getCurrentTab()).toBe('TRON');
    expect(getShownChain(root)).toBe('tron');
  });

  it('leaves the QR codes and the artworks as they are once the pages stop', async () => {
    await renderFund({ chain: 'bitcoin', isAnimated: true });

    dispatchTouch('touchstart', [{}], getPager());
    scrollPager(PAGE_WIDTH / 2);
    await swipeTo(PAGE_WIDTH);

    const artworks = Array.from(getPager().previousElementSibling!.children) as HTMLElement[];
    const qrItems = Array.from(root.querySelectorAll<HTMLElement>('[data-qr-item]'));

    expect(artworks.map((artwork) => artwork.style.opacity)).toEqual(['', '1', '']);
    expect(qrItems.map((qrItem) => qrItem.style.transform + qrItem.style.opacity).filter(Boolean)).toEqual([]);
  });

  // The pages between are not drawn, so the far chain's page comes at once, and its QR code moves in from its side
  it('brings in a far QR code from the right relative to the chain reached by a swipe', async () => {
    const animate = mockAnimation();
    await renderFund({ chain: 'ton', isAnimated: true });
    await swipeTo(0);

    getActions().setReceiveActiveTab({ chain: 'tron' });
    await waitForPager(PAGE_WIDTH * 2);
    await jest.advanceTimersByTimeAsync(100);

    const qrItem = getQrItem(getShownPage(root));
    const qrAnimation = animate.mock.contexts.indexOf(qrItem);

    expect(getPager().scrollLeft).toBe(PAGE_WIDTH * 2);
    expect(animate.mock.contexts).toContain(qrItem);
    expect(animate.mock.calls[qrAnimation][0][0].transform).toContain('translateX(16rem)');
  });

  it('brings in a far chain\'s QR code from the left when the chain lies that way', async () => {
    const animate = mockAnimation();
    await renderFund({ chain: 'tron', isAnimated: true });
    const [leftArtwork, , rightArtwork] = Array.from(getPager().previousElementSibling!.children);

    getActions().setReceiveActiveTab({ chain: 'bitcoin' });
    await waitForPager(0);
    await jest.advanceTimersByTimeAsync(100);

    const qrAnimation = animate.mock.contexts.indexOf(getQrItem(getShownPage(root)));
    const leftBehindAnimation = animate.mock.contexts.indexOf(rightArtwork);

    expect(getPager().scrollLeft).toBe(0);
    expect(animate.mock.calls[qrAnimation][0][0].transform).toContain('translateX(-16rem)');
    // The artwork left behind lies over the new one, so it is the one that fades
    expect(animate.mock.calls[leftBehindAnimation][0]).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    expect(animate.mock.contexts).not.toContain(leftArtwork);
  });

  it('shows a far chain at once with animations off', async () => {
    const animate = mockAnimation();
    await renderFund({ chain: 'bitcoin' });

    getActions().setReceiveActiveTab({ chain: 'tron' });
    await waitForPager(PAGE_WIDTH * 2);
    await jest.advanceTimersByTimeAsync(100);

    expect(getShownChain(root)).toBe('tron');
    expect(animate).not.toHaveBeenCalled();
  });

  it('keeps the artwork of the chain left behind until the far chain\'s artwork covers it', async () => {
    mockAnimation();
    await renderFund({ chain: 'bitcoin', isAnimated: true });
    const [leftArtwork] = Array.from(getPager().previousElementSibling!.children);

    getActions().setReceiveActiveTab({ chain: 'tron' });
    await waitForPager(PAGE_WIDTH * 2);
    await jest.advanceTimersByTimeAsync(100);

    expect(leftArtwork.childElementCount).toBe(1);

    await jest.advanceTimersByTimeAsync(400);

    expect(leftArtwork.childElementCount).toBe(0);
  });

  // The pages restart for another set of chains, such as one the account gains, and their poses outlive the old ones
  it('clears the poses of a swipe that a change of the chains cuts short', async () => {
    await renderFund({ chain: 'ton', isAnimated: true });
    dispatchTouch('touchstart', [{}], getPager());
    scrollPager(PAGE_WIDTH * 1.3);

    const global = getGlobal();
    const account = global.accounts!.byId[FUND_ACCOUNT_ID];
    setGlobal({
      ...global,
      accounts: {
        ...global.accounts!,
        byId: { [FUND_ACCOUNT_ID]: { ...account, byChain: { ...account.byChain, bnb: { address: 'bnb-address' } } } },
      },
    });
    await jest.advanceTimersByTimeAsync(1000);

    const artworks = Array.from(getPager().previousElementSibling!.children) as HTMLElement[];

    expect(artworks.map((artwork) => artwork.style.opacity).filter(Boolean)).toEqual(['1']);
    const qrItems = Array.from(root.querySelectorAll<HTMLElement>('[data-qr-item]'));

    expect(qrItems.map((qrItem) => qrItem.style.opacity).filter(Boolean)).toEqual([]);
  });

  // As behind the account list, which the window shows in place of Fund
  it('shows the chain chosen while the pages were hidden once they show again', async () => {
    await renderFund({ chain: 'bitcoin' });

    resizePages(0);
    getActions().setReceiveActiveTab({ chain: 'tron' });
    await jest.advanceTimersByTimeAsync(500);
    resizePages(PAGE_WIDTH);
    await jest.advanceTimersByTimeAsync(100);

    expect(getPager().scrollLeft).toBe(PAGE_WIDTH * 2);
    expect(getShownChain(root)).toBe('tron');
  });

  // The pages run as the tabs do, from the right
  it('puts the first chain on the right in a right-to-left language', async () => {
    mockLang.isRtl = true;
    await renderFund({ chain: 'bitcoin' });

    expect(getPager().scrollLeft).toBe(PAGE_WIDTH * 2);

    await swipeTo(PAGE_WIDTH);

    expect(getShownChain(root)).toBe('ton');
  });

  // A swipe shows the next page's QR code as it comes in
  it('draws the QR codes of the chains on either side', async () => {
    await renderFund({ chain: 'ton' });

    expect(getPages().map(getQrData)).toEqual([
      expect.stringContaining('bitcoin-address'),
      expect.stringContaining('ton-address'),
      expect.stringContaining('tron-address'),
    ]);

    await swipeTo(PAGE_WIDTH * 2);

    const shownPage = getShownPage(root);
    expect(getCurrentTab()).toBe('TRON');
    expect(getPageChain(shownPage)).toBe('tron');
    expect(getQrData(shownPage)).toContain('tron-address');
  });

  // The window's opening animation runs first
  it('draws the QR codes beside the shown one only once Fund has opened', async () => {
    beginHeavyAnimation(1500);
    await renderFund({ chain: 'ton' });

    const initialPages = getPages();
    expect(getQrData(initialPages[0])).toBeUndefined();
    expect(getQrData(initialPages[2])).toBeUndefined();

    await jest.advanceTimersByTimeAsync(1000);

    const openedPages = getPages();
    expect(getQrData(openedPages[0])).toContain('bitcoin-address');
    expect(getQrData(openedPages[2])).toContain('tron-address');
  });

  // The keys would scroll the pages by a few pixels, short of the next chain
  it('keeps the arrow keys from nudging the pages', async () => {
    await renderFund({ chain: 'ton' });

    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    getShownPage(root).querySelector('[title="Copy"]')!.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves the arrow keys to a text field for its caret', async () => {
    await renderFund({ chain: 'ton' });
    const input = document.createElement('input');
    getShownPage(root).appendChild(input);

    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    input.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
  });

  it('stops at the previous chain when the browser rounds the flick below its boundary', async () => {
    await renderFund({ chain: 'tron' });
    snapToFractionalPixels(getPager());

    dispatchMouse('mousedown', getShownPage(root).querySelector(QR_STAGE_SELECTOR)!, 5);
    await jest.advanceTimersByTimeAsync(FRAME_MS);
    dispatchMouse('mousemove', window, 165);
    await jest.advanceTimersByTimeAsync(FRAME_MS);
    dispatchMouse('mousemove', window, 318);
    dispatchMouse('mouseup', window, 318);
    await jest.advanceTimersByTimeAsync(1200);

    expect(getShownChain(root)).toBe('ton');
    expect(getCurrentTab()).toBe('TON');
  });

  it('still follows tab clicks after a flick rounds beyond the last chain', async () => {
    await renderFund({ chains: ['bitcoin', 'ton'], chain: 'bitcoin', isAnimated: true });
    snapToFractionalPixels(getPager(), 0.4);

    dispatchMouse('mousedown', getShownPage(root).querySelector(QR_STAGE_SELECTOR)!, 330);
    await jest.advanceTimersByTimeAsync(FRAME_MS);
    dispatchMouse('mousemove', window, 170);
    await jest.advanceTimersByTimeAsync(FRAME_MS);
    dispatchMouse('mousemove', window, 5);
    await jest.advanceTimersByTimeAsync(FRAME_MS);
    dispatchMouse('mouseup', window, 5);
    await jest.advanceTimersByTimeAsync(1000);
    expect(getShownChain(root)).toBe('ton');

    root.querySelector<HTMLElement>('[role="tab"]')!.click();
    await jest.advanceTimersByTimeAsync(1000);

    const shownPage = getShownPage(root);
    expect(getCurrentTab()).toBe('Bitcoin');
    expect(getPageChain(shownPage)).toBe('bitcoin');
    expect(getQrData(shownPage)).toContain('bitcoin-address');
  });

  it('cancels the arriving QR animation when the pager unmounts', async () => {
    const animate = mockAnimation();
    await renderFund({ chain: 'bitcoin', isAnimated: true });
    getActions().setReceiveActiveTab({ chain: 'tron' });
    await waitForPager(PAGE_WIDTH * 2);
    await jest.advanceTimersByTimeAsync(60);

    const qrItem = getQrItem(getShownPage(root));
    const animation = animate.mock.results[animate.mock.contexts.indexOf(qrItem)].value;
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(48);

    expect(animation.cancel).toHaveBeenCalled();
  });

  it('stops the arriving QR animation as soon as the next swipe moves the page', async () => {
    const animate = mockAnimation();
    await renderFund({ chain: 'bitcoin', isAnimated: true });
    getActions().setReceiveActiveTab({ chain: 'tron' });
    await waitForPager(PAGE_WIDTH * 2);
    await jest.advanceTimersByTimeAsync(60);

    const qrItem = getQrItem(getShownPage(root));
    const animation = animate.mock.results[animate.mock.contexts.indexOf(qrItem)].value;
    expect(animation.cancel).not.toHaveBeenCalled();

    dispatchTouch('touchstart', [{}], getPager());
    scrollPager(PAGE_WIDTH * 1.6);
    await jest.advanceTimersByTimeAsync(48);

    expect(qrItem.style.transform).toContain('rotateY');
    expect(animation.cancel).toHaveBeenCalled();
  });
});
