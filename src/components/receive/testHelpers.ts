import { setGlobal } from '../../global';

import type { ApiChain } from '../../api/types';
import type { AccountType } from '../../global/types';

import { ANIMATION_LEVEL_MAX, ANIMATION_LEVEL_MIN } from '../../config';
import { INITIAL_STATE } from '../../global/initialState';
import { QR_STAGE_SELECTOR } from '../../util/fund/chainPager';

const TAB_WIDTH = 75;

export const FUND_ACCOUNT_ID = '0-mainnet';
export const FUND_CONTENT_PROPS = { isOpen: true, title: 'Fund', onAccountSwitcherClick: jest.fn() };

export function setFundGlobal({
  chains = ['ton'],
  chain,
  accountIds = [FUND_ACCOUNT_ID],
  type = 'mnemonic',
  fundChainOrder,
  isAnimated,
  isAppLockActive,
  isReceiveModalOpen,
}: {
  chains?: ApiChain[];
  chain?: ApiChain;
  accountIds?: string[];
  type?: AccountType;
  fundChainOrder?: ApiChain[];
  isAnimated?: boolean;
  isAppLockActive?: boolean;
  isReceiveModalOpen?: boolean;
} = {}) {
  const byChain = Object.fromEntries(chains.map((item) => [item, { address: `${item}-address` }]));

  setGlobal({
    ...INITIAL_STATE,
    settings: {
      ...INITIAL_STATE.settings,
      animationLevel: isAnimated ? ANIMATION_LEVEL_MAX : ANIMATION_LEVEL_MIN,
      fundChainOrder,
    },
    isAppLockActive,
    isReceiveModalOpen,
    currentAccountId: accountIds[0],
    accounts: {
      byId: Object.fromEntries(accountIds.map((id) => [id, { type, title: 'Wallet', byChain }])),
    },
    ...(chain && { byAccountId: { [accountIds[0]]: { receiveModalChain: chain } } }),
  });
}

export function mockPageWidth(width: number) {
  return jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
}

export function getShownPage(root: HTMLElement) {
  const pager = root.querySelector(QR_STAGE_SELECTOR)!.closest('.custom-scroll')!.parentElement!;

  return pager.children[Math.round(pager.scrollLeft / pager.clientWidth)] as HTMLElement;
}

export function getShownChain(root: HTMLElement) {
  return getPageChain(getShownPage(root));
}

export function getSelectedTab(root: HTMLElement) {
  return root.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
}

export function getTabTitles(root: HTMLElement) {
  return Array.from(root.querySelectorAll('[role="tab"]'), (tab) => tab.textContent);
}

export function getPageChain(page: HTMLElement) {
  const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const chain = node.textContent?.match(/^(\w+)-address$/)?.[1];
    if (chain) return chain;
  }

  return undefined;
}

export function getQrData(page: Element) {
  return page.querySelector<HTMLElement>('[data-qr-data]')?.dataset.qrData;
}

export async function liftFirstTab(root: HTMLElement) {
  const bar = root.querySelector<HTMLElement>('[role="tablist"]')!;
  const tabs = bar.querySelectorAll<HTMLElement>('[role="tab"]');
  bar.setPointerCapture = jest.fn();
  tabs.forEach((tab, index) => Object.defineProperties(tab, {
    offsetLeft: { value: index * TAB_WIDTH },
    offsetWidth: { value: TAB_WIDTH },
  }));

  async function dispatchPointer(type: string, clientX: number) {
    const target = type === 'pointerdown' ? tabs[0] : bar;
    const event = new MouseEvent(type, { clientX, bubbles: true, button: 0, buttons: type === 'pointerup' ? 0 : 1 });
    target.dispatchEvent(Object.assign(event, { pointerId: 1 }));
    await jest.advanceTimersByTimeAsync(type === 'pointerdown' ? 500 : 100);
  }

  await dispatchPointer('pointerdown', 30);

  return { bar, dispatchPointer };
}
