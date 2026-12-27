import '../../../tests/initFakeTimers';
import '../../global/actions/ui/dapps';
import '../../global/actions/ui/misc';
import './testQrCodeMock';

import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { getActions, getGlobal, setGlobal } from '../../global';

import type { ApiChain } from '../../api/types';

import {
  FUND_CONTENT_PROPS, getQrData, getSelectedTab, getShownPage, getTabTitles, liftFirstTab, mockPageWidth,
  setFundGlobal,
} from './testHelpers';

import Content from './Content';

jest.mock('../ui/TabList.module.scss', () => ({ reorderableTab: 'move-tab' }));

const PAGE_WIDTH = 300;

describe('Fund chains', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    mockPageWidth(PAGE_WIDTH);
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
    jest.restoreAllMocks();
  });

  async function renderFund(chains: ApiChain[], fundChainOrder?: ApiChain[]) {
    setFundGlobal({ chains, fundChainOrder });
    TeactDOM.render(<Content {...FUND_CONTENT_PROPS} />, root);
    await jest.advanceTimersByTimeAsync(100);
  }

  function getShownAddress(page = getShownPage(root)) {
    return page.querySelector('[title="Copy"]')?.textContent;
  }

  it('opens on TON while the tabs keep the app order', async () => {
    await renderFund(['bitcoin', 'ton', 'tron']);

    expect(getTabTitles(root)).toEqual(['Bitcoin', 'TON', 'TRON']);
    expect(getShownAddress()).toBe('ton-address');
  });

  it('shows the tabs in the order the user gave them and opens on the first', async () => {
    await renderFund(['bitcoin', 'ton', 'tron'], ['ethereum', 'tron', 'bitcoin', 'ton']);

    expect(getTabTitles(root)).toEqual(['TRON', 'Bitcoin', 'TON']);
    expect(getShownAddress()).toBe('tron-address');
  });

  it('falls back to the first available chain when the requested chain is absent', async () => {
    setFundGlobal({ chains: ['bitcoin', 'tron'], chain: 'ton' });
    TeactDOM.render(<Content {...FUND_CONTENT_PROPS} />, root);
    await jest.advanceTimersByTimeAsync(100);

    expect(getSelectedTab(root).textContent).toBe('Bitcoin');
    expect(getShownAddress()).toBe('bitcoin-address');
  });

  it('updates card purchases on each page when the country or currencies change', async () => {
    await renderFund(['ton', 'tron']);
    const [ton, tron] = root.querySelectorAll('.custom-scroll');
    expect(tron.textContent).toContain('Buy with Card');

    const global = getGlobal();
    setGlobal({ ...global, restrictions: { ...global.restrictions, countryCode: 'RU' } });
    await jest.advanceTimersByTimeAsync(100);

    expect(ton.textContent).toContain('Buy with Card');
    expect(tron.textContent).not.toContain('Buy with Card');

    setGlobal({ ...global, restrictions: { ...global.restrictions, allowedOnOffRampCurrencies: [] } });
    await jest.advanceTimersByTimeAsync(100);

    expect(ton.textContent).not.toContain('Buy with Card');
    expect(tron.textContent).not.toContain('Buy with Card');
  });

  it('opens the explorer selected for the displayed chain', async () => {
    await renderFund(['ton', 'tron']);
    const global = getGlobal();
    setGlobal({ ...global, settings: { ...global.settings, selectedExplorerIds: { ton: 'tonviewer' } } });
    await jest.advanceTimersByTimeAsync(100);

    getShownPage(root).querySelector<HTMLElement>('[title="View on Explorer"]')!.click();
    await jest.advanceTimersByTimeAsync(100);

    expect(getGlobal().currentBrowserOptions).toMatchObject({
      url: 'https://tonviewer.com/ton-address?address',
      title: 'Tonviewer',
    });
  });

  it('puts the lifted chain back when a new tab appears before it during the drag', async () => {
    await renderFund(['ton', 'tron']);
    const { bar, dispatchPointer } = await liftFirstTab(root);
    await dispatchPointer('pointermove', 105);

    setFundGlobal({ chains: ['bitcoin', 'ton', 'tron'] });
    await jest.advanceTimersByTimeAsync(100);
    expect(bar.style.getPropertyValue('--tab-drag-offset')).toBe('');

    await dispatchPointer('pointerup', 105);
    expect(getTabTitles(root)).toEqual(['Bitcoin', 'TON', 'TRON']);
    expect(getShownAddress()).toBe('ton-address');
  });

  it('keeps the default chain during a drag and opens on the new first chain next time', async () => {
    await renderFund(['bitcoin', 'ton', 'tron'], ['bitcoin', 'ton', 'tron']);
    const { bar, dispatchPointer } = await liftFirstTab(root);
    const highlight = bar.querySelector<HTMLElement>('.clip-path-container')!;
    await dispatchPointer('pointermove', 180);

    expect(bar.style.getPropertyValue('--tab-drag-offset')).toBe('150px');
    expect(highlight.style.clipPath).toContain('var(--tab-drag-offset');

    await dispatchPointer('pointerup', 180);
    expect(highlight.style.clipPath).not.toContain('var(--tab-drag-offset');

    const movedPage = getShownPage(root);
    expect(getTabTitles(root)).toEqual(['TON', 'TRON', 'Bitcoin']);
    expect(getSelectedTab(bar).textContent).toBe('Bitcoin');
    expect(getShownAddress(movedPage)).toBe('bitcoin-address');
    expect(getQrData(movedPage)).toContain('bitcoin-address');

    getActions().closeReceiveModal();
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(100);
    getActions().openReceiveModal();
    TeactDOM.render(<Content {...FUND_CONTENT_PROPS} />, root);
    await jest.advanceTimersByTimeAsync(100);

    const reopenedPage = getShownPage(root);
    expect(getSelectedTab(root).textContent).toBe('TON');
    expect(getShownAddress(reopenedPage)).toBe('ton-address');
    expect(getQrData(reopenedPage)).toContain('ton-address');
  });
});
