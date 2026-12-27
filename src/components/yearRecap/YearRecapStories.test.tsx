import '../../../tests/initFakeTimers';

import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { getGlobal, setGlobal } from '../../global';

import type { YearRecapEntry } from '../../global/types';
import type { GlassFonts } from './glass/typesetter';

import { INITIAL_STATE } from '../../global/initialState';

import YearRecapStories from './YearRecapStories';

const ENTRY: YearRecapEntry = {
  recap: {
    year: 2026,
    swapCount: 1,
    topSwapTokenIds: [],
    sentCount: 0,
    receivedCount: 0,
    boughtStarCount: 0,
    giftCount: 0,
    balanceHistory: [],
  },
  baseCurrency: 'USD',
  addressByChain: {},
};
const FONT = { family: 'sans-serif', weight: 400 };
const FONTS: GlassFonts = {
  number: FONT, title: FONT, label: FONT, row: FONT, boldRow: FONT,
};

// jsdom has no WebGL
jest.mock('./helpers/studio', () => ({
  RecapStudio: class {
    readonly canvas = global.document.createElement('canvas');

    readonly canDraw = true;

    getArtwork = () => new Promise(() => {});

    getLoadedArtwork = () => new Promise(() => {});

    destroy() {}
  },
}));

// jsdom draws nothing on a canvas
const mockDrawRecapPicture = jest.fn(() => new Promise(() => {}));
jest.mock('./helpers/drawRecapPicture', () => ({
  PICTURE_TYPE: 'image/jpeg',
  drawRecapPicture: () => mockDrawRecapPicture(),
}));

describe('YearRecapStories', () => {
  let root: HTMLDivElement;

  beforeEach(async () => {
    global.ResizeObserver ??= class {
      observe() {}

      unobserve() {}

      disconnect() {}
    };
    mockDrawRecapPicture.mockClear();
    root = document.createElement('div');
    document.body.append(root, Object.assign(document.createElement('div'), { id: 'portals' }));
    setGlobal({ ...INITIAL_STATE });
    TeactDOM.render(
      <YearRecapStories
        isOpen
        entry={ENTRY}
        fonts={FONTS}
        sourceRef={{ current: root, onChange: undefined }}
        onClose={jest.fn()}
      />,
      root,
    );
    await jest.advanceTimersByTimeAsync(3000);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    document.body.replaceChildren();
  });

  it('offers Next on every page but the last one, and Back on every page but the first one', async () => {
    expect(getButtons()).toEqual(['Next']);

    await click('Next', 100);
    expect(getButtons()).toEqual(['Back', 'Next']);

    await click('Next', 100);
    expect(getButtons()).toEqual(['Back', 'Share']);

    await click('Back', 100);
    expect(getButtons()).toEqual(['Back', 'Next']);
  });

  it('keeps the focus in the dialog when the focused button goes with its page', async () => {
    await click('Next', 100);
    getButton('Back').focus();
    await click('Back', 100);

    expect(getButtons()).toEqual(['Next']);
    expect(document.activeElement!.getAttribute('role')).toBe('dialog');
  });

  it('opens the pictures with Share, but not with the second click of a double one on Next', async () => {
    await click('Next', 100);
    await click('Next', 1000);
    // The page that opened held up the click for 0.8 seconds
    await click('Share', 1000, 800);
    expect(getIsShareOpen()).toBe(false);

    await click('Share', 1000);
    expect(getIsShareOpen()).toBe(true);
  });

  it('draws the pictures anew once the balance is hidden, as the ones drawn before show the amounts', async () => {
    await click('Next', 100);
    await click('Next', 1000);
    await click('Share', 1000);
    expect(mockDrawRecapPicture).toHaveBeenCalledTimes(1);

    const global = getGlobal();
    setGlobal({ ...global, settings: { ...global.settings, isSensitiveDataHidden: true } });
    await jest.advanceTimersByTimeAsync(1000);

    expect(mockDrawRecapPicture).toHaveBeenCalledTimes(2);
  });

  it('makes no address for a picture that is drawn after the window to share is gone', async () => {
    const createObjectURL = jest.fn(() => 'blob:picture');
    Object.assign(URL, { createObjectURL, revokeObjectURL: jest.fn() });
    let finishDrawing!: (picture: Blob) => void;
    mockDrawRecapPicture.mockImplementationOnce(() => new Promise((resolve) => {
      finishDrawing = resolve;
    }));
    await click('Next', 100);
    await click('Next', 1000);
    await click('Share', 1000);
    expect(mockDrawRecapPicture).toHaveBeenCalledTimes(1);

    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(100);
    finishDrawing(new Blob(['picture'], { type: 'image/jpeg' }));
    await jest.advanceTimersByTimeAsync(100);

    expect(createObjectURL).not.toHaveBeenCalled();
  });
});

function getStoryButtons() {
  return Array.from(document.querySelectorAll<HTMLElement>('[aria-modal] button'))
    .filter((button) => getName(button) !== 'Close');
}

function getName(button: HTMLElement) {
  return button.getAttribute('aria-label') ?? button.textContent;
}

function getButtons() {
  return getStoryButtons().map(getName);
}

function getButton(name: string) {
  return getStoryButtons().find((button) => getName(button) === name)!;
}

/** Clicks a button and waits for `duration`. The click was made `delay` milliseconds before the page gets it. */
async function click(name: string, duration: number, delay = 0) {
  const event = new MouseEvent('click', { bubbles: true });
  // The clock of jsdom's events is not a fake one
  Object.defineProperty(event, 'timeStamp', { value: performance.now() - delay });
  getButton(name).dispatchEvent(event);
  await jest.advanceTimersByTimeAsync(duration);
}

function getIsShareOpen() {
  return document.body.textContent!.includes('Choose a Picture');
}
