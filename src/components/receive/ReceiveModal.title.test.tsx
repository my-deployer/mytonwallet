import '../../../tests/initFakeTimers';
import './testQrCodeMock';

import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import type { ApiChain } from '../../api/types';

import { setFundGlobal } from './testHelpers';

import ReceiveModal from './ReceiveModal';

const MULTICHAIN: ApiChain[] = ['ton', 'tron'];

describe('Fund title', () => {
  let portals: HTMLDivElement;
  let root: HTMLDivElement;

  beforeEach(() => {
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
  });

  async function renderFund(accountIds: string[], chains?: ApiChain[]) {
    setFundGlobal({ accountIds, chains, isReceiveModalOpen: true });
    TeactDOM.render(<ReceiveModal />, root);
    await jest.advanceTimersByTimeAsync(500);

    return portals.querySelector<HTMLElement>('[role="dialog"]')!;
  }

  function getVisibleText(element: Element) {
    const copy = element.cloneNode(true) as Element;
    copy.querySelectorAll('.visually-hidden').forEach((hidden) => hidden.remove());

    return copy.textContent;
  }

  function getSwitcher(dialog: HTMLElement) {
    return dialog.querySelector('button[aria-label="Selected Wallet"]');
  }

  function findByText(dialog: HTMLElement, text: string) {
    return Array.from(dialog.querySelectorAll('*')).find((element) => (
      Array.from(element.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.textContent === text)
    ));
  }

  function getIsBefore(first: Node, second: Node) {
    return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
  }

  it('is "Fund" for a person with one wallet', async () => {
    const dialog = await renderFund(['0-mainnet']);

    expect(getVisibleText(dialog)).toMatch(/^Fund/);
    expect(getSwitcher(dialog)).toBeNull();
  });

  it('stays "Fund" after the wallet switcher for a person with several wallets', async () => {
    const dialog = await renderFund(['0-mainnet', '1-mainnet']);
    const switcher = getSwitcher(dialog)!;

    expect(switcher).not.toBeNull();
    expect(getVisibleText(dialog)).toContain('Fund');
    expect(getIsBefore(switcher, findByText(dialog, 'Fund')!)).toBe(true);
  });

  it('gives its place to the chain tabs for a wallet with several chains', async () => {
    const dialog = await renderFund(['0-mainnet'], MULTICHAIN);

    expect(findByText(dialog, 'TRON')).toBeDefined();
    expect(getVisibleText(dialog)).not.toContain('Fund');
    expect(dialog.getAttribute('aria-label')).toBe('Fund');
  });

  it('shows the chain tabs after the wallet switcher', async () => {
    const dialog = await renderFund(['0-mainnet', '1-mainnet'], MULTICHAIN);

    expect(getIsBefore(getSwitcher(dialog)!, findByText(dialog, 'TRON')!)).toBe(true);
    expect(getVisibleText(dialog)).not.toContain('Fund');
  });
});
