import React from '../../../../lib/teact/teact';
import TeactDOM from '../../../../lib/teact/teact-dom';
import { addActionHandler, setGlobal } from '../../../../global';

import { INITIAL_STATE } from '../../../../global/initialState';
import { cloneDeep } from '../../../../util/iteratees';
import { pause } from '../../../../util/schedulers';

import useHideBottomBar from '../../../../hooks/useHideBottomBar';
import { TAB_HOLD_DURATION_MS, TAB_RELEASE_GRACE_MS } from '../../../../hooks/useTabReorder';

import BottomBar from './BottomBar';

jest.mock('../../../ui/AnimatedIconWithPreview', () => ({ __esModule: true, default: () => undefined }));
// The bar finds its tabs by their class
jest.mock('./BottomBar.module.scss', () => ({ __esModule: true, default: { button: 'button' } }));

// Long enough for Teact to run the effects of a render and render the change they make
const RENDER_DELAY_MS = 100;

const openedActions: string[] = [];
addActionHandler('closeSearch', () => {
  openedActions.push('closeSearch');
});
addActionHandler('switchToWallet', () => {
  openedActions.push('switchToWallet');
});

function Harness({ isHidden }: { isHidden: boolean }) {
  useHideBottomBar(isHidden);

  return <BottomBar onTabReselect={jest.fn()} />;
}

describe('BottomBar', () => {
  let root: HTMLDivElement;

  async function render(isHidden: boolean) {
    TeactDOM.render(<Harness isHidden={isHidden} />, root);
    await pause(RENDER_DELAY_MS);
  }

  beforeEach(() => {
    setGlobal(cloneDeep(INITIAL_STATE));
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await pause(RENDER_DELAY_MS);
    root.remove();
  });

  it('keeps its tabs out of the focus order while a screen hides it', async () => {
    await render(true);
    const bar = root.firstElementChild as HTMLElement;
    expect(bar.inert).toBe(true);

    await render(false);
    expect(bar.inert).toBe(false);
  });

  // The tab closes the page of a search result, and the search left under it would take that for a return to it
  it('closes the search left under a result before a tab leads home', async () => {
    await render(false);
    [...root.querySelectorAll('button')].find(({ textContent }) => textContent === 'Wallet')!.click();
    await pause(RENDER_DELAY_MS);

    expect(openedActions).toEqual(['closeSearch', 'switchToWallet']);
  });

  it('never lifts a tab for a mouse that leaves the bar before the hold ends', async () => {
    const { setPointerCapture } = Element.prototype;
    Element.prototype.setPointerCapture = jest.fn();
    await render(false);
    const tab = [...root.querySelectorAll('button')].find(({ textContent }) => textContent === 'Wallet')!;
    // Tabs without a size, as jsdom lays them out, never lift
    const capsule = tab.parentElement!;
    [...capsule.children].forEach((element, index) => {
      Object.defineProperties(element, { offsetLeft: { value: index * 60 }, offsetWidth: { value: 60 } });
    });

    const press = new MouseEvent('pointerdown', { bubbles: true, button: 0, buttons: 1 });
    tab.dispatchEvent(Object.assign(press, { pointerId: 1 }));
    capsule.dispatchEvent(new MouseEvent('mouseleave'));
    await pause(TAB_HOLD_DURATION_MS + TAB_RELEASE_GRACE_MS + RENDER_DELAY_MS);

    expect(Element.prototype.setPointerCapture).not.toHaveBeenCalled();
    Element.prototype.setPointerCapture = setPointerCapture;
  });
});
