import '../../../tests/initFakeTimers';
import '../../global/actions/ui/misc';
import './testQrCodeMock';

import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import type { ApiChain } from '../../api/types';

import { mockEnvironment, mockLang } from './testEnvironmentMock';
import {
  FUND_CONTENT_PROPS, getShownChain, mockPageWidth, setFundGlobal,
} from './testHelpers';

import Content from './Content';

const CHAINS: ApiChain[] = ['bitcoin', 'ton', 'tron'];

describe('Fund arrows beside the QR code', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    mockLang.isRtl = false;
    mockEnvironment.isTouch = false;
    mockPageWidth(300);
    root = document.createElement('div');
    document.body.append(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
    jest.restoreAllMocks();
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

  function getActivePage() {
    return Array.from(root.querySelectorAll<HTMLElement>('.custom-scroll')).find((item) => !item.inert)!;
  }

  function getArrow(side: 'Left' | 'Right') {
    return root.querySelector<HTMLButtonElement>(`button[aria-label="Scroll ${side}"]`) ?? undefined;
  }

  function getIsOffered(side: 'Left' | 'Right') {
    const arrow = getArrow(side);
    if (!arrow) return false;

    for (let element: HTMLElement | null = arrow; element; element = element.parentElement) {
      if (element.inert) return false;
    }

    return true;
  }

  async function pointAt(element: Element) {
    element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await jest.advanceTimersByTimeAsync(100);
  }

  async function pointBeside(side: 'Left' | 'Right') {
    await pointAt(getActivePage().querySelector(`[data-qr-side="${side.toLowerCase()}"]`)!);
  }

  async function pointAway() {
    getActivePage().parentElement!.parentElement!.dispatchEvent(new MouseEvent('mouseleave'));
    await jest.advanceTimersByTimeAsync(100);
  }

  async function click(side: 'Left' | 'Right') {
    await pointBeside(side);
    getArrow(side)!.click();
    await jest.advanceTimersByTimeAsync(100);
  }

  it('shows the next chain with the right arrow and the previous one with the left arrow', async () => {
    await renderFund({ chain: 'ton' });

    await click('Right');
    expect(getShownChain(root)).toBe('tron');

    await click('Left');
    await click('Left');
    expect(getShownChain(root)).toBe('bitcoin');
  });

  // The pages move to a chain at a time, so the chain on screen lags behind the clicks
  it('moves a chain for each click while the pages move', async () => {
    await renderFund({ chains: ['bitcoin', 'ton', 'tron', 'bnb'], chain: 'bitcoin', isAnimated: true });
    await pointBeside('Right');

    // The pages take longer than 50 ms to move a chain
    for (let i = 0; i < 3; i++) {
      getArrow('Right')!.click();
      await jest.advanceTimersByTimeAsync(50);
    }
    await jest.advanceTimersByTimeAsync(2000);

    expect(getShownChain(root)).toBe('bnb');
  });

  // The tabs run from the right there, so the chain after the shown one is on the left
  it('goes forward with the left arrow in a right-to-left language', async () => {
    mockLang.isRtl = true;
    await renderFund({ chain: 'ton' });

    await click('Left');

    expect(getShownChain(root)).toBe('tron');
  });

  it('shows an arrow only while the pointer is beside the QR code on its side', async () => {
    await renderFund({ chain: 'ton' });
    expect(getIsOffered('Left')).toBe(false);
    expect(getIsOffered('Right')).toBe(false);

    await pointBeside('Right');
    expect(getIsOffered('Left')).toBe(false);
    expect(getIsOffered('Right')).toBe(true);

    await pointAt(getActivePage().querySelector('[title="Copy"]')!);
    expect(getIsOffered('Right')).toBe(false);
  });

  it('hides the arrow once the pointer leaves the QR code for the tabs', async () => {
    await renderFund({ chain: 'ton' });
    await pointBeside('Right');

    await pointAway();
    expect(getIsOffered('Right')).toBe(false);
  });

  // The next chain's page comes in under a pointer that stays still, so a second click lands on an arrow too
  it('keeps the arrow beside the next chain under a still pointer', async () => {
    await renderFund({ chains: ['bitcoin', 'ton', 'tron', 'bnb'], chain: 'bitcoin' });

    await click('Right');
    expect(getShownChain(root)).toBe('ton');
    expect(getIsOffered('Right')).toBe(true);
  });

  // The pages move under the arrows, which would otherwise fly off with the page they left
  it('keeps the arrow that was clicked in place as the pages move', async () => {
    await renderFund({ chains: ['bitcoin', 'ton', 'tron', 'bnb'], chain: 'bitcoin', isAnimated: true });
    await pointBeside('Right');
    const arrow = getArrow('Right')!;

    arrow.click();
    await jest.advanceTimersByTimeAsync(1000);

    expect(getShownChain(root)).toBe('ton');
    expect(getArrow('Right')).toBe(arrow);
    expect(getActivePage().parentElement!.contains(arrow)).toBe(false);
  });

  // The arrows stand over the pages, so they move up with the QR code when a short window scrolls the page
  it('keeps the arrows beside the QR code as the page scrolls', async () => {
    await renderFund({ chain: 'ton' });
    const page = getActivePage();

    page.scrollTop = 48;
    page.dispatchEvent(new Event('scroll'));
    await jest.advanceTimersByTimeAsync(100);

    expect(getArrow('Right')!.closest<HTMLElement>('[style*="transform"]')?.style.transform).toBe('translateY(-48px)');
  });

  // Each page scrolls on its own, so the next chain's page starts at its top
  it('takes the arrows back up to the QR code of the next chain\'s page', async () => {
    await renderFund({ chain: 'ton' });
    const page = getActivePage();
    page.scrollTop = 48;
    page.dispatchEvent(new Event('scroll'));
    await jest.advanceTimersByTimeAsync(100);

    await click('Right');

    expect(getShownChain(root)).toBe('tron');
    expect(getArrow('Right')!.closest<HTMLElement>('[style*="transform"]')).toBeNull();
  });

  // The browser scrolls the page ahead of the arrows, which would trail behind its QR code
  it('hides the arrows while the page scrolls and shows them again once it stops', async () => {
    await renderFund({ chain: 'ton' });
    await pointBeside('Right');
    const page = getActivePage();

    page.scrollTop = 30;
    page.dispatchEvent(new Event('scroll'));
    await jest.advanceTimersByTimeAsync(50);

    expect(getIsOffered('Right')).toBe(false);

    await jest.advanceTimersByTimeAsync(300);

    expect(getIsOffered('Right')).toBe(true);
  });

  // The arrows stand outside the pages, so the wheel over one reaches neither by itself
  it('scrolls the page with the wheel over an arrow', async () => {
    await renderFund({ chain: 'ton' });
    await pointBeside('Right');
    // jsdom scrolls nothing. Like a browser, this takes a scroll at once only when asked to, as the pages scroll smoothly.
    const page = getActivePage();
    page.scrollTo = ((options: ScrollToOptions) => {
      if (options.behavior === 'instant') page.scrollTop = options.top!;
    }) as typeof page.scrollTo;

    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 });
    getArrow('Right')!.dispatchEvent(event);
    await jest.advanceTimersByTimeAsync(100);

    expect(event.defaultPrevented).toBe(true);
    expect(page.scrollTop).toBe(40);
  });

  it('moves the pages with a sideways wheel over an arrow', async () => {
    await renderFund({ chain: 'ton' });
    await pointBeside('Right');

    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 300 });
    getArrow('Right')!.dispatchEvent(event);
    await jest.advanceTimersByTimeAsync(1000);

    expect(event.defaultPrevented).toBe(true);
    expect(getShownChain(root)).toBe('tron');
  });

  it('shows no arrow past the first or last chain', async () => {
    await renderFund({ chain: 'bitcoin' });
    await pointBeside('Left');
    expect(getIsOffered('Left')).toBe(false);

    await click('Right');
    await click('Right');
    await pointBeside('Right');
    expect(getShownChain(root)).toBe('tron');
    expect(getIsOffered('Right')).toBe(false);
  });

  it('shows no arrow past the first chain on the right in a right-to-left language', async () => {
    mockLang.isRtl = true;
    await renderFund({ chain: 'bitcoin' });

    await pointBeside('Right');
    expect(getIsOffered('Right')).toBe(false);

    await pointBeside('Left');
    expect(getIsOffered('Left')).toBe(true);
  });

  // A touch screen has no pointer to show them with, and its tabs switch the chains
  it('offers no arrows on a touch screen', async () => {
    mockEnvironment.isTouch = true;
    await renderFund();

    expect(getArrow('Left')).toBeUndefined();
    expect(getArrow('Right')).toBeUndefined();
  });

  it('offers no arrows for an account with one chain', async () => {
    await renderFund({ chains: ['ton'] });

    expect(getArrow('Left')).toBeUndefined();
    expect(getArrow('Right')).toBeUndefined();
  });
});
