import React, { useRef, useState } from '../lib/teact/teact';
import TeactDOM from '../lib/teact/teact-dom';

import type { NavigationTab } from '../global/types';

import { getIsSwipeToCloseDisabled } from '../util/modalSwipeManager';
import { pause } from '../util/schedulers';
import { getTabShift, moveTab } from '../util/tabReorder';
import { waitForCondition } from '../../tests/util/async';
import useTabReorder, { TAB_HOLD_DURATION_MS, TAB_RELEASE_GRACE_MS } from './useTabReorder';

const LIFT_WAIT_MS = TAB_HOLD_DURATION_MS + TAB_RELEASE_GRACE_MS + 50;
const TAB_HEIGHT_PX = 48;
const ORDER: NavigationTab[] = ['wallet', 'market', 'agent', 'explore', 'settings'];

const CHAIN_ORDER = ['bitcoin', 'ethereum', 'ton', 'tron', 'bnb'];
const CHAIN_TAB_WIDTHS_PX = [60, 100, 40, 80, 70];
const TAB_GAP_PX = 4;
const BAR_WIDTH_PX = 200;

// The bar captures the pointer as it lifts a tab, and renders the lifted tab next
async function waitForLift() {
  const { calls } = jest.mocked(Element.prototype.setPointerCapture).mock;
  const count = calls.length;
  await waitForCondition(() => calls.length > count, { timeout: 5000 });
  await pause(50);
}

describe('useTabReorder', () => {
  let root: HTMLDivElement;
  let onReorder: jest.Mock;
  let onOpen: jest.Mock;
  // Whether each render of the bar had a tab lifted and whether the tabs eased back
  let renders: { isDragging: boolean; isEasingBack: boolean }[];
  const offsetTopDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')!;
  const { setPointerCapture } = Element.prototype;

  function Bar() {
    const rootRef = useRef<HTMLDivElement>();
    const [order, setOrder] = useState(ORDER);
    const {
      drag, isEasingBack, consumeDragEndClick, pointerHandlers,
    } = useTabReorder({
      rootRef,
      tabClassName: 'tab',
      axis: 'y',
      onReorder: (fromIndex, toIndex) => {
        const newOrder = moveTab(order, fromIndex, toIndex);
        onReorder(newOrder);
        setOrder(newOrder);
      },
    });
    renders.push({ isDragging: Boolean(drag), isEasingBack });

    return (
      <div ref={rootRef} {...pointerHandlers}>
        {order.map((tab, index) => (
          <button
            key={tab}
            className="tab"
            data-tab={tab}
            data-shift={getTabShift(index, drag)}
            data-lifted={drag?.fromIndex === index || undefined}
            onClick={() => {
              if (!consumeDragEndClick()) onOpen(tab);
            }}
          >
            {tab}
          </button>
        ))}
      </div>
    );
  }

  beforeEach(async () => {
    // The tabs stack in rows, which jsdom does not lay out
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        return this.parentElement ? Array.from(this.parentElement.children).indexOf(this) * TAB_HEIGHT_PX : 0;
      },
    });
    Element.prototype.setPointerCapture = jest.fn();
    onReorder = jest.fn();
    onOpen = jest.fn();
    renders = [];
    root = document.createElement('div');
    document.body.appendChild(root);
    TeactDOM.render(<Bar />, root);
    await pause(20);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', offsetTopDescriptor);
    Element.prototype.setPointerCapture = setPointerCapture;
  });

  function getTab(tab: NavigationTab) {
    return root.querySelector<HTMLElement>(`[data-tab="${tab}"]`)!;
  }

  function getShifts() {
    return ORDER.map((tab) => {
      const element = getTab(tab);
      return element.hasAttribute('data-lifted')
        ? parseFloat(element.parentElement!.style.getPropertyValue('--tab-drag-offset') || '0')
        : Number(element.dataset.shift);
    });
  }

  // Moves keep the button pressed unless told otherwise, as between a press and its release
  function dispatchPointerNow(target: Element, type: string, clientY: number, isPressed = type === 'pointermove') {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX: 10, clientY, button: 0, buttons: isPressed ? 1 : 0,
    });
    target.dispatchEvent(Object.assign(event, { pointerId: 1 }));
  }

  async function dispatchPointer(target: Element, type: string, clientY: number, isPressed?: boolean) {
    dispatchPointerNow(target, type, clientY, isPressed);
    await pause(20);
  }

  it('follows the pointer inside one slot without rendering the bar again', async () => {
    const market = getTab('market');
    const bar = market.parentElement!;
    await dispatchPointer(market, 'pointerdown', 60);
    await waitForLift();
    const count = renders.length;

    await dispatchPointer(market, 'pointermove', 70);
    await dispatchPointer(market, 'pointermove', 80);
    expect(renders).toHaveLength(count);
    expect(bar.style.getPropertyValue('--tab-drag-offset')).toBe('20px');

    await dispatchPointer(market, 'pointermove', 90);
    expect(renders).toHaveLength(count + 1);
    expect(bar.style.getPropertyValue('--tab-drag-offset')).toBe('30px');

    await dispatchPointer(market, 'pointerup', 90);
    expect(bar.style.getPropertyValue('--tab-drag-offset')).toBe('');
  });

  it('lifts a tab held still, makes room as it is dragged and saves the order without opening it', async () => {
    const market = getTab('market');
    await dispatchPointer(market, 'pointerdown', 60);
    await waitForLift();
    await dispatchPointer(market, 'pointermove', 161);

    expect(getShifts()).toEqual([0, 101, -TAB_HEIGHT_PX, -TAB_HEIGHT_PX, 0]);

    await dispatchPointer(market, 'pointerup', 161);
    market.click();

    expect(onReorder).toHaveBeenCalledWith(['wallet', 'agent', 'explore', 'market', 'settings']);
    expect(onOpen).not.toHaveBeenCalled();
    expect(getShifts()).toEqual([0, 0, 0, 0, 0]);
    expect(Array.from(root.querySelectorAll<HTMLElement>('.tab')).map(({ dataset }) => dataset.tab))
      .toEqual(['wallet', 'agent', 'explore', 'market', 'settings']);

    const wallet = getTab('wallet');
    await dispatchPointer(wallet, 'pointerdown', 10);
    await dispatchPointer(wallet, 'pointerup', 10);
    wallet.click();

    expect(onOpen).toHaveBeenCalledWith('wallet');
  });

  it('opens a tab tapped while the page is frozen past the hold', async () => {
    const market = getTab('market');
    dispatchPointerNow(market, 'pointerdown', 60);
    window.setTimeout(() => {
      dispatchPointerNow(market, 'pointerup', 60);
      market.click();
    }, TAB_HOLD_DURATION_MS + 5);
    // Both timers are due when the page wakes up, and the one of the hold runs first
    const wakeUpAt = performance.now() + TAB_HOLD_DURATION_MS + 100;
    while (performance.now() < wakeUpAt);
    await pause(LIFT_WAIT_MS);

    expect(onOpen).toHaveBeenCalledWith('market');
    expect(renders.some(({ isDragging }) => isDragging)).toBe(false);
  });

  // What follows the tabs, such as the highlight of the active one, eases along from the render that drops the tab
  it('eases the tabs back from the drop of a tab in its own place, not of one in another place', async () => {
    const market = getTab('market');
    await dispatchPointer(market, 'pointerdown', 60);
    await waitForLift();
    await dispatchPointer(market, 'pointermove', 80);
    await dispatchPointer(market, 'pointerup', 80);
    await pause(100);

    const dropIndex = renders.findIndex(({ isDragging }, index) => !isDragging && renders[index - 1]?.isDragging);
    expect(onReorder).not.toHaveBeenCalled();
    expect(renders[dropIndex].isEasingBack).toBe(true);
    expect(renders[renders.length - 1].isEasingBack).toBe(false);

    renders = [];
    await dispatchPointer(market, 'pointerdown', 60);
    await waitForLift();
    await dispatchPointer(market, 'pointermove', 161);
    await dispatchPointer(market, 'pointerup', 161);
    await pause(100);

    expect(onReorder).toHaveBeenCalled();
    expect(renders.some(({ isEasingBack }) => isEasingBack)).toBe(false);
  });

  // The chain tabs of Fund are in a modal, which a finger moving down closes
  it('keeps a swipe down from closing a modal only while a tab is lifted', async () => {
    const market = getTab('market');
    await dispatchPointer(market, 'pointerdown', 60);
    expect(getIsSwipeToCloseDisabled()).toBe(false);

    await waitForCondition(getIsSwipeToCloseDisabled);

    await dispatchPointer(market, 'pointerup', 60);
    // The effects of the render that drops the tab run a few frames later
    await waitForCondition(() => !getIsSwipeToCloseDisabled());
  });

  it('takes a tab to the first place however far the pointer goes', async () => {
    const settings = getTab('settings');
    await dispatchPointer(settings, 'pointerdown', 200);
    await waitForLift();
    await dispatchPointer(settings, 'pointermove', -800);
    await dispatchPointer(settings, 'pointerup', -800);

    expect(onReorder).toHaveBeenCalledWith(['settings', 'wallet', 'market', 'agent', 'explore']);
  });

  it('leaves every tab in place for a pointer moving on with no button pressed after the drop', async () => {
    const market = getTab('market');
    await dispatchPointer(market, 'pointerdown', 60);
    await waitForLift();
    await dispatchPointer(market, 'pointermove', 161);
    // The mouse moves on before the bar renders the drop, when the tab taking the dropped one's place has its index
    dispatchPointerNow(market, 'pointerup', 161);
    dispatchPointerNow(market, 'pointermove', 170, false);
    await pause(20);
    await dispatchPointer(market, 'pointermove', 40, false);

    expect(onReorder).toHaveBeenCalledTimes(1);
    expect(getShifts()).toEqual([0, 0, 0, 0, 0]);
  });

  it('drops a tab whose release the bar did not see once the pointer moves with no button pressed', async () => {
    const market = getTab('market');
    await dispatchPointer(market, 'pointerdown', 60);
    await waitForLift();
    await dispatchPointer(market, 'pointermove', 161);
    await dispatchPointer(market, 'pointermove', 200, false);
    await dispatchPointer(market, 'pointermove', 10, false);

    expect(onReorder).toHaveBeenCalledWith(['wallet', 'agent', 'explore', 'market', 'settings']);
    expect(getShifts()).toEqual([0, 0, 0, 0, 0]);
  });

  it('cancels the pending drop frame when the bar unmounts', async () => {
    const market = getTab('market');
    await dispatchPointer(market, 'pointerdown', 60);
    await waitForLift();

    const cancelFrame = jest.spyOn(window, 'cancelAnimationFrame');
    dispatchPointerNow(market, 'pointerup', 60);
    TeactDOM.render(undefined, root);
    await pause(100);

    expect(cancelFrame).toHaveBeenCalled();
    cancelFrame.mockRestore();
  });

  it('leaves the remaining tabs in place when the held tab disappears before the lift', async () => {
    const market = getTab('market');
    await dispatchPointer(market, 'pointerdown', 60);
    market.remove();
    await pause(LIFT_WAIT_MS);

    expect(Element.prototype.setPointerCapture).not.toHaveBeenCalled();
    expect(getIsSwipeToCloseDisabled()).toBe(false);
  });

  it('never lifts a tab for a mouse that leaves the bar before the hold ends', async () => {
    const market = getTab('market');
    await dispatchPointer(market, 'pointerdown', 60);
    root.querySelector('div')!.dispatchEvent(new MouseEvent('mouseleave'));
    await pause(LIFT_WAIT_MS);
    await dispatchPointer(market, 'pointermove', 161);

    expect(Element.prototype.setPointerCapture).not.toHaveBeenCalled();
    expect(getShifts()).toEqual([0, 0, 0, 0, 0]);
  });

  it('never lifts a tab whose pointer was let go where the bar did not see it', async () => {
    jest.mocked(Element.prototype.setPointerCapture).mockImplementation(() => {
      throw new DOMException('No active pointer', 'NotFoundError');
    });
    const market = getTab('market');
    await dispatchPointer(market, 'pointerdown', 60);
    await pause(LIFT_WAIT_MS);
    await dispatchPointer(market, 'pointermove', 161);

    expect(getShifts()).toEqual([0, 0, 0, 0, 0]);
    expect(onReorder).not.toHaveBeenCalled();
  });

  it('never lifts a tab for a pointer that moves before the hold ends', async () => {
    const wallet = getTab('wallet');
    await dispatchPointer(wallet, 'pointerdown', 10);
    await dispatchPointer(wallet, 'pointermove', 20);
    await pause(LIFT_WAIT_MS);
    await dispatchPointer(wallet, 'pointermove', 110);

    expect(getShifts()).toEqual([0, 0, 0, 0, 0]);

    await dispatchPointer(wallet, 'pointerup', 110);
    wallet.click();

    expect(onReorder).not.toHaveBeenCalled();
    expect(onOpen).toHaveBeenCalledWith('wallet');
  });
});

describe('useTabReorder on a bar of tabs that differ in width', () => {
  let root: HTMLDivElement;
  let onReorder: jest.Mock;
  let scrollLeft: number;
  const descriptors = ['offsetLeft', 'offsetWidth'].map((name) => (
    [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)!] as const
  ));
  const { setPointerCapture } = Element.prototype;

  function Bar() {
    const rootRef = useRef<HTMLDivElement>();
    const [order, setOrder] = useState(CHAIN_ORDER);
    const { pointerHandlers } = useTabReorder({
      rootRef,
      tabClassName: 'tab',
      axis: 'x',
      onReorder: (fromIndex, toIndex) => {
        const newOrder = moveTab(order, fromIndex, toIndex);
        onReorder(newOrder);
        setOrder(newOrder);
      },
    });

    return (
      <div ref={rootRef} className="bar" {...pointerHandlers}>
        {order.map((tab) => <button key={tab} className="tab" data-tab={tab}>{tab}</button>)}
      </div>
    );
  }

  function getWidth(element: HTMLElement) {
    return CHAIN_TAB_WIDTHS_PX[CHAIN_ORDER.indexOf(element.dataset.tab!)];
  }

  beforeEach(async () => {
    // jsdom lays out nothing: the tabs sit in a row, and the bar shows 200 pixels of it and scrolls the rest
    Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
      configurable: true,
      get(this: HTMLElement) {
        const tabs = Array.from(this.parentElement?.children ?? []) as HTMLElement[];
        return tabs.slice(0, tabs.indexOf(this)).reduce((left, tab) => left + getWidth(tab) + TAB_GAP_PX, 0);
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.tab ? getWidth(this) : 0;
      },
    });
    Element.prototype.setPointerCapture = jest.fn();
    onReorder = jest.fn();
    scrollLeft = 0;
    root = document.createElement('div');
    document.body.appendChild(root);
    TeactDOM.render(<Bar />, root);
    await pause(20);

    const bar = root.querySelector<HTMLElement>('.bar')!;
    const contentWidth = CHAIN_TAB_WIDTHS_PX.reduce((sum, width) => sum + width + TAB_GAP_PX, -TAB_GAP_PX);
    Object.defineProperties(bar, {
      clientWidth: { value: BAR_WIDTH_PX },
      scrollWidth: { value: contentWidth },
      scrollLeft: {
        get: () => scrollLeft,
        set: (value: number) => {
          scrollLeft = Math.max(0, Math.min(value, contentWidth - BAR_WIDTH_PX));
        },
      },
    });
    bar.getBoundingClientRect = () => ({ left: 0, right: BAR_WIDTH_PX } as DOMRect);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
    descriptors.forEach(([name, descriptor]) => Object.defineProperty(HTMLElement.prototype, name, descriptor));
    Element.prototype.setPointerCapture = setPointerCapture;
  });

  function getTab(tab: string) {
    return root.querySelector<HTMLElement>(`[data-tab="${tab}"]`)!;
  }

  async function dispatchPointer(target: Element, type: string, clientX: number) {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX, clientY: 10, button: 0, buttons: type === 'pointerup' ? 0 : 1,
    });
    target.dispatchEvent(Object.assign(event, { pointerId: 1 }));
    await pause(20);
  }

  async function lift(tab: string, clientX: number) {
    await dispatchPointer(getTab(tab), 'pointerdown', clientX);
    await waitForLift();
  }

  it('keeps a short tab in its place until it covers half of the longer tab after it', async () => {
    // Bitcoin is 60 pixels long and Ethereum 100: Bitcoin takes Ethereum's place 104 pixels on
    await lift('bitcoin', 30);
    await dispatchPointer(getTab('bitcoin'), 'pointermove', 30 + 45);
    await dispatchPointer(getTab('bitcoin'), 'pointerup', 30 + 45);

    expect(onReorder).not.toHaveBeenCalled();

    await lift('bitcoin', 30);
    await dispatchPointer(getTab('bitcoin'), 'pointermove', 30 + 60);
    await dispatchPointer(getTab('bitcoin'), 'pointerup', 30 + 60);

    expect(onReorder).toHaveBeenCalledWith(['ethereum', 'bitcoin', 'ton', 'tron', 'bnb']);
  });

  it('scrolls the bar while a tab is held at its edge, and the tab takes the places the scroll brings', async () => {
    await lift('ethereum', 110);
    await dispatchPointer(getTab('ethereum'), 'pointermove', BAR_WIDTH_PX - 4);
    await pause(500);

    // The 366-pixel row has scrolled to its end
    expect(scrollLeft).toBe(166);

    await dispatchPointer(getTab('ethereum'), 'pointerup', BAR_WIDTH_PX - 4);

    expect(onReorder).toHaveBeenCalledWith(['bitcoin', 'ton', 'tron', 'bnb', 'ethereum']);
  });

  it('keeps the bar and a tab lifted at its edge in place until the tab is dragged toward that edge', async () => {
    // TON spans 168 to 208 pixels, past the 200-pixel bar, and is held 20 pixels from the bar's end
    await lift('ton', 180);
    await pause(500);

    expect(scrollLeft).toBe(0);

    await dispatchPointer(getTab('ton'), 'pointermove', BAR_WIDTH_PX - 4);
    await pause(500);

    expect(scrollLeft).toBe(166);

    await dispatchPointer(getTab('ton'), 'pointerup', BAR_WIDTH_PX - 4);

    expect(onReorder).toHaveBeenCalledWith(['bitcoin', 'ethereum', 'tron', 'bnb', 'ton']);
  });

  it.each(['pointercancel', 'lostpointercapture', 'blur'])('cancels the drag on %s without saving', async (event) => {
    await lift('ethereum', 110);
    await dispatchPointer(getTab('ethereum'), 'pointermove', BAR_WIDTH_PX - 4);
    if (event === 'blur') {
      window.dispatchEvent(new Event('blur'));
    } else {
      await dispatchPointer(root.querySelector('.bar')!, event, BAR_WIDTH_PX - 4);
    }
    await pause(500);

    expect(onReorder).not.toHaveBeenCalled();
    expect(getIsSwipeToCloseDisabled()).toBe(false);
    expect(scrollLeft).toBeLessThan(166);
    expect(root.querySelector<HTMLElement>('.bar')!.style.getPropertyValue('--tab-drag-offset')).toBe('');
  });

  it('uses the release position when the pointer crosses the midpoint after the last move', async () => {
    await lift('bitcoin', 30);
    await dispatchPointer(getTab('bitcoin'), 'pointermove', 81);
    await dispatchPointer(getTab('bitcoin'), 'pointerup', 83);

    expect(onReorder).toHaveBeenCalledWith(['ethereum', 'bitcoin', 'ton', 'tron', 'bnb']);
  });

  it('scrolls by elapsed time, even when frames have different lengths', async () => {
    const now = jest.spyOn(performance, 'now').mockReturnValue(0);
    try {
      await dispatchPointer(getTab('ethereum'), 'pointerdown', 110);
      // The drag effects disable swipe-to-close and start the scroll clock in the same frame.
      await waitForCondition(getIsSwipeToCloseDisabled);
      await dispatchPointer(getTab('ethereum'), 'pointermove', BAR_WIDTH_PX);

      now.mockReturnValue(10);
      await waitForCondition(() => scrollLeft > 0);
      expect(scrollLeft).toBeCloseTo(7.2);

      const firstScrollLeft = scrollLeft;
      now.mockReturnValue(30);
      await waitForCondition(() => scrollLeft > firstScrollLeft);
      expect(scrollLeft).toBeCloseTo(21.6);
    } finally {
      now.mockRestore();
    }
  });

  it('scrolls back when the pointer returns to the edge where it lifted the tab', async () => {
    await lift('bitcoin', 5);
    await dispatchPointer(getTab('bitcoin'), 'pointermove', BAR_WIDTH_PX - 4);
    await pause(500);
    expect(scrollLeft).toBe(166);

    await dispatchPointer(getTab('bitcoin'), 'pointermove', 5);
    await pause(500);
    expect(scrollLeft).toBe(0);
  });
});
