import type { NavigationTab } from '../global/types';
import type { TabDrag } from './tabReorder';

import {
  getTabDragPosition, getTabPlaces, getTabShift, moveTab,
} from './tabReorder';

describe('moveTab', () => {
  it('moves a tab in both directions without changing the source', () => {
    const order: NavigationTab[] = ['wallet', 'market', 'agent', 'explore', 'settings'];

    expect(moveTab(order, 0, 3)).toEqual(['market', 'agent', 'explore', 'wallet', 'settings']);
    expect(moveTab(order, 4, 1)).toEqual(['wallet', 'settings', 'market', 'agent', 'explore']);
    expect(order).toEqual(['wallet', 'market', 'agent', 'explore', 'settings']);
  });
});

describe('getTabPlaces', () => {
  it('gives tabs of one length a place every step', () => {
    // Five tabs 48 pixels long, side by side, the second one lifted
    expect(getTabPlaces([0, 48, 96, 144, 192], [48, 48, 48, 48, 48], 1))
      .toEqual({ slots: [-48, 0, 48, 96, 144], room: 48 });
  });

  it('lines a tab up with the start of a place before its own and the end of a place after it', () => {
    // Tabs 60, 100 and 40 pixels long, 4 pixels apart, the middle one lifted: it starts at 0 in the first place,
    // ends at 208 in the last one, and the tab it passes moves 104 pixels to make room
    expect(getTabPlaces([0, 64, 168], [60, 100, 40], 1)).toEqual({ slots: [-64, 0, 44], room: 104 });
  });

  it('takes the room of the last tab from the gap before it', () => {
    expect(getTabPlaces([0, 64, 168], [60, 100, 40], 2)).toEqual({ slots: [-168, -104, 0], room: 44 });
  });

  it('follows a bar that runs right to left', () => {
    // The same tabs from the right edge of a 300-pixel bar: the middle one ends at 300 in the first place
    expect(getTabPlaces([240, 136, 92], [60, 100, 40], 1)).toEqual({ slots: [64, 0, -44], room: -104 });
  });

  it('lifts nothing from a bar that has no layout', () => {
    expect(getTabPlaces([0, 0], [0, 0], 0)).toBeUndefined();
  });
});

describe('getTabDragPosition', () => {
  const lifted = [-48, 0, 48, 96, 144];

  it('takes the place whose middle the tab has passed', () => {
    expect(getTabDragPosition(lifted, 23)).toEqual({ offset: 23, toIndex: 1 });
    expect(getTabDragPosition(lifted, 25)).toEqual({ offset: 25, toIndex: 2 });
    expect(getTabDragPosition(lifted, -30)).toEqual({ offset: -30, toIndex: 0 });
  });

  it('keeps the tab on the bar, so it reaches the first and the last place', () => {
    expect(getTabDragPosition(lifted, -500)).toEqual({ offset: -48, toIndex: 0 });
    expect(getTabDragPosition(lifted, 500)).toEqual({ offset: 144, toIndex: 4 });
  });

  it('takes the place of a longer tab once it has covered half of it', () => {
    // A 60-pixel tab before a 100-pixel one, 4 pixels apart, whose place it takes 104 pixels on
    const short = [0, 104, 148];

    expect(getTabDragPosition(short, 51).toIndex).toBe(0);
    expect(getTabDragPosition(short, 53).toIndex).toBe(1);
  });

  it('follows a bar that runs right to left', () => {
    const rtl = [80, 0, -80, -160, -240];

    expect(getTabDragPosition(rtl, -170)).toEqual({ offset: -170, toIndex: 3 });
    expect(getTabDragPosition(rtl, 500)).toEqual({ offset: 80, toIndex: 0 });
  });
});

describe('getTabShift', () => {
  it('moves the passed tabs a place back', () => {
    const drag: TabDrag = { fromIndex: 1, toIndex: 3, slots: [-48, 0, 48, 96, 144], room: 48 };

    expect([0, 1, 2, 3, 4].map((index) => getTabShift(index, drag))).toEqual([0, 0, -48, -48, 0]);
  });

  it('moves the passed tabs a place forward for a tab dragged back', () => {
    const drag: TabDrag = {
      fromIndex: 3, toIndex: 0, slots: [240, 160, 80, 0, -80], room: -80,
    };

    expect([0, 1, 2, 3, 4].map((index) => getTabShift(index, drag))).toEqual([-80, -80, -80, 0, 0]);
  });

  it('leaves the tabs in place without a drag', () => {
    expect(getTabShift(2)).toBe(0);
  });
});
