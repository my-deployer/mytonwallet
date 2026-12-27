import '../../../tests/initFakeTimers';
import '../../global/actions/ui/misc';
import './testQrCodeMock';

import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import type { ApiChain } from '../../api/types';

import { mockEnvironment, mockLang } from './testEnvironmentMock';
import {
  FUND_CONTENT_PROPS, getSelectedTab, getShownChain, getShownPage, getTabTitles, liftFirstTab, mockPageWidth,
  setFundGlobal,
} from './testHelpers';

import Modal from '../ui/Modal';
import Content from './Content';

jest.mock('../ui/TabList.module.scss', () => ({ reorderableTab: 'move-tab' }));

const CHAINS: ApiChain[] = ['bitcoin', 'ton', 'tron'];
const PAGE_WIDTH = 300;

describe('Fund arrow keys', () => {
  let portals: HTMLDivElement;
  let root: HTMLDivElement;

  beforeEach(() => {
    mockLang.isRtl = false;
    mockEnvironment.isTouch = false;
    mockPageWidth(PAGE_WIDTH);
    portals = document.createElement('div');
    portals.id = 'portals';
    root = document.createElement('div');
    document.body.append(portals, root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    portals.remove();
    root.remove();
    jest.restoreAllMocks();
  });

  async function renderFund({
    chains = CHAINS, chain, isAnimated, isAppLockActive, isModalOnTop,
  }: {
    chains?: ApiChain[];
    chain?: ApiChain;
    isAnimated?: boolean;
    isAppLockActive?: boolean;
    isModalOnTop?: boolean;
  } = {}) {
    setFundGlobal({
      chains, chain, isAnimated, isAppLockActive,
    });
    renderModals(false);
    // The app holds back renders while a modal opens
    await jest.advanceTimersByTimeAsync(1000);

    // Another modal opens after Fund, as it does in the app
    if (isModalOnTop) {
      renderModals(true);
      await jest.advanceTimersByTimeAsync(1000);
    }
  }

  function renderModals(isModalOnTop: boolean) {
    TeactDOM.render(
      <div>
        <Modal isOpen onClose={jest.fn()}>
          <Content {...FUND_CONTENT_PROPS} />
        </Modal>
        <Modal isOpen={isModalOnTop} onClose={jest.fn()}>
          <input />
        </Modal>
      </div>,
      root,
    );
  }

  async function press(key: string, target: EventTarget = document.body) {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    await jest.advanceTimersByTimeAsync(100);
  }

  it('shows the next chain on Right and the previous one on Left', async () => {
    await renderFund();

    await press('ArrowRight');
    expect(getShownChain(portals)).toBe('tron');

    await press('ArrowLeft');
    await press('ArrowLeft');
    expect(getShownChain(portals)).toBe('bitcoin');
  });

  // The pages move to a chain at a time, so the chain on screen lags behind the presses
  it('moves a chain for each press while the pages move', async () => {
    await renderFund({ chains: ['bitcoin', 'ton', 'tron', 'bnb'], chain: 'bitcoin', isAnimated: true });

    await press('ArrowRight');
    await press('ArrowRight');
    await press('ArrowRight');
    await jest.advanceTimersByTimeAsync(2000);
    expect(getShownChain(portals)).toBe('bnb');
  });

  // The browser would also scroll the pages a few pixels toward the chain
  it('keeps the browser from scrolling the pages with the key that moves them', async () => {
    await renderFund();
    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });

    document.body.dispatchEvent(event);
    await jest.advanceTimersByTimeAsync(100);

    expect(getShownChain(portals)).toBe('tron');
    expect(event.defaultPrevented).toBe(true);
  });

  it('stays on the last chain on Right', async () => {
    await renderFund({ chain: 'tron' });

    await press('ArrowRight');
    expect(getShownChain(portals)).toBe('tron');
  });

  it('stays on the first chain on Left', async () => {
    await renderFund({ chain: 'bitcoin' });

    await press('ArrowLeft');
    expect(getShownChain(portals)).toBe('bitcoin');
  });

  it('goes forward on Left in a right-to-left language', async () => {
    mockLang.isRtl = true;
    await renderFund();

    await press('ArrowLeft');
    expect(getShownChain(portals)).toBe('tron');

    await press('ArrowRight');
    await press('ArrowRight');
    expect(getShownChain(portals)).toBe('bitcoin');
  });

  it('keeps the focus on the same element of the next chain', async () => {
    jest.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    await renderFund();
    const address = getShownPage(portals).querySelector<HTMLElement>('[role="button"]')!;
    address.focus();

    await press('ArrowRight', address);

    expect(getShownChain(portals)).toBe('tron');
    expect(document.activeElement).toBe(getShownPage(portals).querySelector('[role="button"]'));
  });

  it('leaves the keys to a text field that has the focus', async () => {
    await renderFund({ isModalOnTop: false });
    const input = document.createElement('input');
    getShownPage(portals).appendChild(input);

    await press('ArrowRight', input);
    expect(getShownChain(portals)).toBe('ton');
  });

  it('leaves the keys to the menu of the address while it is open', async () => {
    mockEnvironment.isTouch = true;
    await renderFund();
    getShownPage(portals).querySelector<HTMLElement>('[role="button"]')!.click();
    await jest.advanceTimersByTimeAsync(1000);

    await press('ArrowRight');
    expect(document.querySelector('.menu-bubble.open')).not.toBeNull();
    expect(getShownChain(portals)).toBe('ton');
  });

  it('leaves the keys to a modal opened over Fund', async () => {
    await renderFund({ isModalOnTop: true });

    await press('ArrowRight');
    expect(getShownChain(portals)).toBe('ton');
  });

  it('takes no keys while the app lock covers Fund', async () => {
    await renderFund({ isAppLockActive: true });

    await press('ArrowRight');
    expect(getShownChain(portals)).toBe('ton');
  });

  it.each(['altKey', 'ctrlKey', 'metaKey', 'shiftKey'])('preserves %s + Right on the address', async (key) => {
    await renderFund();

    const address = getShownPage(portals).querySelector<HTMLElement>('[role="button"]')!;
    address.focus();
    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', [key]: true, bubbles: true, cancelable: true });
    address.dispatchEvent(event);
    await jest.advanceTimersByTimeAsync(100);

    expect(event.defaultPrevented).toBe(false);
    expect(getShownChain(portals)).toBe('ton');
  });

  it('ignores arrow keys on the focused tab while the user drags a tab', async () => {
    await renderFund();
    const tab = getSelectedTab(portals);
    tab.focus();
    const { dispatchPointer } = await liftFirstTab(portals);

    await press('ArrowRight', tab);
    expect(getShownChain(portals)).toBe('ton');

    await dispatchPointer('pointerup', 30);
  });

  it.each([{ isAppLockActive: true }, { isModalOnTop: true }])(
    'leaves the focused tab alone while Fund is covered by %o', async (options) => {
      await renderFund(options);
      const tab = getSelectedTab(portals);
      tab.focus();

      await press('ArrowRight', tab);
      expect(getShownChain(portals)).toBe('ton');
    },
  );

  it('leaves modified arrows to the browser on a focused tab', async () => {
    await renderFund();
    const tab = getSelectedTab(portals);
    tab.focus();
    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true, bubbles: true, cancelable: true });
    tab.dispatchEvent(event);
    await jest.advanceTimersByTimeAsync(100);

    expect(event.defaultPrevented).toBe(false);
    expect(getShownChain(portals)).toBe('ton');
  });

  it.each([false, true])('moves the focused tab with Shift and selects with plain arrows (RTL %s)', async (isRtl) => {
    mockLang.isRtl = isRtl;
    await renderFund();

    const tabs = portals.querySelector<HTMLElement>('[role="tablist"]')!;
    const initialTab = getSelectedTab(tabs);
    expect(initialTab.textContent).toBe('TON');
    expect(initialTab.tabIndex).toBe(0);
    initialTab.focus();

    const key = isRtl ? 'ArrowLeft' : 'ArrowRight';
    initialTab.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey: true, bubbles: true }));
    await jest.advanceTimersByTimeAsync(100);

    const movedTab = getSelectedTab(tabs);
    expect(getTabTitles(tabs)).toEqual(['Bitcoin', 'TRON', 'TON']);
    expect(document.activeElement).toBe(movedTab);
    expect(getShownChain(portals)).toBe('ton');

    await press(key, movedTab);
    expect(document.activeElement).toBe(movedTab);
    expect(getShownChain(portals)).toBe('ton');

    await press(isRtl ? 'ArrowRight' : 'ArrowLeft', movedTab);

    const selectedTab = getSelectedTab(tabs);
    expect(selectedTab.textContent).toBe('TRON');
    expect(document.activeElement).toBe(selectedTab);
    expect(getShownChain(portals)).toBe('tron');
  });
});
