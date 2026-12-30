import '../../../tests/initFakeTimers';

import type { ElementRef } from '../../lib/teact/teact';
import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { getGlobal, setGlobal } from '../../global';

import type { YearRecapEntry } from '../../global/types';
import type { StoryRehearsal } from '../common/stories/useStoryWindow';
import type { GlassMoment } from './glass/artwork';
import type { GlassFonts } from './glass/typesetter';
import type { RecapStudio } from './helpers/studio';

import { ANIMATION_LEVEL_MIN } from '../../config';
import { requestMeasure } from '../../lib/fasterdom/fasterdom';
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

let mockCanDraw = true;
let mockDrawnArtwork: unknown;
const mockDrawnTimes: number[] = [];
// jsdom has no WebGL
const mockGetArtwork = jest.fn((createArtwork: AnyFunction) => new Promise(() => {}));
const STUDIO = {
  canvas: document.createElement('canvas'),
  releaseCanvas: jest.fn(),
  canDraw: true,
  getIsReady: () => mockCanDraw,
  draw: (artwork: unknown, moment: GlassMoment) => {
    mockDrawnArtwork = artwork;
    mockDrawnTimes.push(moment.time);
    return true;
  },
  getArtwork: (createArtwork: AnyFunction) => mockGetArtwork(createArtwork),
  getLoadedArtwork: (createArtwork: AnyFunction) => mockGetArtwork(createArtwork),
} as unknown as RecapStudio;

// jsdom draws nothing on a canvas
const mockDrawRecapPicture = jest.fn(() => new Promise(() => {}));
jest.mock('./helpers/drawRecapPicture', () => ({
  PICTURE_TYPE: 'image/jpeg',
  drawRecapPicture: () => mockDrawRecapPicture(),
}));

jest.mock('./YearRecapStories.module.scss', () => ({
  hidden: 'hidden', canvasHost: 'canvasHost', lastFrame: 'lastFrame',
}));

describe('YearRecapStories', () => {
  const onShow = jest.fn();
  let root: HTMLDivElement;
  let sourceRef: ElementRef<HTMLElement>;

  beforeEach(async () => {
    global.ResizeObserver ??= class {
      observe() {}

      unobserve() {}

      disconnect() {}
    };
    mockDrawRecapPicture.mockClear();
    mockGetArtwork.mockReset().mockReturnValue(new Promise(() => {}));
    mockCanDraw = true;
    root = document.createElement('div');
    sourceRef = { current: root, onChange: undefined };
    document.body.append(root, Object.assign(document.createElement('div'), { id: 'portals' }));
    setGlobal({ ...INITIAL_STATE });
    renderStories();
    await jest.advanceTimersByTimeAsync(3000);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    document.body.replaceChildren();
    jest.restoreAllMocks();
  });

  function renderStories(isOpen = true, studio = STUDIO, rehearsal?: StoryRehearsal) {
    TeactDOM.render(
      <YearRecapStories
        isOpen={isOpen}
        entry={ENTRY}
        fonts={FONTS}
        studio={studio}
        sourceRef={sourceRef}
        rehearsal={rehearsal}
        onShow={onShow}
        onClose={jest.fn()}
      />,
      root,
    );
  }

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

  it('makes the artworks of the following pages only once the window has come to its place', async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    giveWindowSize();
    mockGetArtwork.mockReset().mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => resolve({}), 100);
    }));

    renderStories();
    await jest.advanceTimersByTimeAsync(300);
    expect(getMadeArtworkCount()).toBe(1);

    await jest.advanceTimersByTimeAsync(1000);
    expect(getMadeArtworkCount()).toBe(3);
  });

  describe('with pages that take long to draw', () => {
    beforeEach(async () => {
      TeactDOM.render(undefined, root);
      await jest.advanceTimersByTimeAsync(1000);
      giveWindowSize();
      jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
      jest.spyOn(global, 'ResizeObserver').mockImplementation((onResize) => ({
        observe: () => onResize([], undefined!), unobserve: jest.fn(), disconnect: jest.fn(),
      }));
      window.dispatchEvent(new Event('focus'));
      mockGetArtwork.mockReset().mockResolvedValue({});
      // jsdom neither draws nor animates the page that fades out
      jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: jest.fn() } as any);
      HTMLElement.prototype.animate ??= jest.fn(() => ({ playState: 'finished', cancel: jest.fn() }) as any);
    });

    it('writes the results out until the device is ready to draw them', async () => {
      mockCanDraw = false;
      renderStories();
      await jest.advanceTimersByTimeAsync(3000);
      expect(getAreResultsWritten()).toBe(true);

      await click('Next', 50);
      expect(getAreResultsWritten()).toBe(true);

      mockCanDraw = true;
      await jest.advanceTimersByTimeAsync(100);
      expect(getAreResultsWritten()).toBe(false);
    });

    it('draws nothing unseen while the page behind moves', async () => {
      mockDrawnTimes.length = 0;
      let isAtRest = false;
      const studio = {
        ...STUDIO, canHoldUpPage: true, warmUp: () => Promise.resolve(), finishWork: () => Promise.resolve(),
      } as unknown as RecapStudio;
      renderStories(false, studio, { getIsAtRest: () => isAtRest, waitForRest: () => undefined, onEnd: jest.fn() });
      await jest.advanceTimersByTimeAsync(300);
      expect(mockDrawnTimes).toHaveLength(0);

      isAtRest = true;
      await jest.advanceTimersByTimeAsync(300);
      expect(mockDrawnTimes.length).toBeGreaterThan(0);
    });

    it('writes out nothing on the way to a page that is drawn soon', async () => {
      renderStories();
      for (let time = 0; time < 2000; time += 20) {
        await jest.advanceTimersByTimeAsync(20);
        expect(getAreResultsWritten()).toBe(false);
      }

      mockGetArtwork.mockImplementation(() => new Promise((resolve) => {
        setTimeout(() => resolve({}), 400);
      }));
      await click('Next', 0);
      for (let time = 0; time < 2000; time += 20) {
        await jest.advanceTimersByTimeAsync(20);
        expect(getAreResultsWritten()).toBe(false);
      }
    });

    it('does not leave the picture of the page before over a page whose own one is late', async () => {
      renderStories();
      await jest.advanceTimersByTimeAsync(2000);
      let finishArtwork!: AnyFunction;
      mockGetArtwork.mockReturnValue(new Promise((resolve) => {
        finishArtwork = resolve;
      }));
      await click('Next', 600);
      expect(getAreResultsWritten()).toBe(true);

      const fade = jest.spyOn(HTMLElement.prototype, 'animate').mockClear();
      finishArtwork({});
      await jest.advanceTimersByTimeAsync(100);
      expect(getAreResultsWritten()).toBe(false);
      // The picture that has gone long ago does not come back to fade out
      expect(fade).not.toHaveBeenCalled();
    });

    it('shows either the results or a picture, whenever the picture comes', async () => {
      renderStories();
      await jest.advanceTimersByTimeAsync(2000);
      for (let delay = 496; delay < 520; delay++) {
        const artwork = {};
        mockGetArtwork.mockImplementation(() => new Promise((resolve) => {
          setTimeout(() => resolve(artwork), delay);
        }));
        await click(getButtons().includes('Next') ? 'Next' : 'Back', 495);
        let wereWritten = false;
        for (let time = 495; time < delay + 40; time++) {
          await jest.advanceTimersByTimeAsync(1);
          const areWritten = getAreResultsWritten();
          if (areWritten) expect(getShownCanvasCount()).toBe(0);
          if (areWritten && !wereWritten) expect(mockDrawnArtwork).not.toBe(artwork);
          wereWritten = areWritten;
        }
        await jest.advanceTimersByTimeAsync(50);
        expect(getAreResultsWritten()).toBe(false);
      }
    });

    it('does not count from zero to results that have been written out', async () => {
      renderStories();
      await jest.advanceTimersByTimeAsync(2000);
      let finishArtwork!: AnyFunction;
      mockGetArtwork.mockReturnValue(new Promise((resolve) => {
        finishArtwork = resolve;
      }));
      await click('Next', 600);
      window.dispatchEvent(new Event('blur'));
      mockDrawnTimes.length = 0;
      finishArtwork({});
      await jest.advanceTimersByTimeAsync(100);

      expect(getAreResultsWritten()).toBe(false);
      // The numbers have run up to the results by then
      expect(mockDrawnTimes[0]).toBeGreaterThan(4);
    });

    it('writes the results out on a device that fails to draw them', async () => {
      const studio = createDevice();
      studio.draw = () => {
        studio.canDraw = false;
        mockCanDraw = false;
        studio.onContextChange!();
        return false;
      };
      renderStories(true, studio as RecapStudio);
      await jest.advanceTimersByTimeAsync(2000);
      expect(getAreResultsWritten()).toBe(true);

      Object.assign(studio, { canDraw: true, draw: STUDIO.draw.bind(STUDIO) });
      studio.onContextChange!();
      await jest.advanceTimersByTimeAsync(50);
      expect(getAreResultsWritten()).toBe(true);

      mockCanDraw = true;
      await jest.advanceTimersByTimeAsync(100);
      expect(getAreResultsWritten()).toBe(false);
    });

    it('does not count again to results that were written out while the device was lost', async () => {
      const studio = createDevice();
      renderStories(true, studio as RecapStudio);
      await click('Next', 200);
      studio.canDraw = false;
      mockCanDraw = false;
      studio.onContextChange!();
      await jest.advanceTimersByTimeAsync(3000);
      expect(getAreResultsWritten()).toBe(true);

      window.dispatchEvent(new Event('blur'));
      mockDrawnTimes.length = 0;
      studio.canDraw = true;
      mockCanDraw = true;
      studio.onContextChange!();
      await jest.advanceTimersByTimeAsync(100);
      expect(getAreResultsWritten()).toBe(false);
      expect(mockDrawnTimes[0]).toBeGreaterThan(4);
    });

    it('does not count again to results that were written out from the very start', async () => {
      const studio = createDevice();
      studio.canDraw = false;
      mockCanDraw = false;
      renderStories(true, studio as RecapStudio);
      await jest.advanceTimersByTimeAsync(300);
      expect(getAreResultsWritten()).toBe(true);

      mockDrawnTimes.length = 0;
      // The page is drawn later in the same frame, before it renders again
      requestMeasure(() => {
        studio.canDraw = true;
        mockCanDraw = true;
        studio.onContextChange!();
      });
      await jest.advanceTimersByTimeAsync(100);
      expect(getAreResultsWritten()).toBe(false);
      expect(mockDrawnTimes[0]).toBeGreaterThan(4);
    });

    it('does not count again to results that were shown still, once the user turns motion on', async () => {
      const { settings } = getGlobal();
      setGlobal({ ...getGlobal(), settings: { ...settings, animationLevel: ANIMATION_LEVEL_MIN } });
      renderStories();
      await jest.advanceTimersByTimeAsync(2000);
      await click('Next', 1000);

      setGlobal({ ...getGlobal(), settings });
      mockDrawnTimes.length = 0;
      await jest.advanceTimersByTimeAsync(100);
      expect(mockDrawnTimes[0]).toBeGreaterThan(4);
    });

    it('goes on drawing in a browser that has no memory for the page that fades out', async () => {
      renderStories();
      await jest.advanceTimersByTimeAsync(2000);
      jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(undefined as any);
      await click('Next', 100);

      mockDrawnTimes.length = 0;
      await jest.advanceTimersByTimeAsync(500);
      expect(mockDrawnTimes.length).toBeGreaterThan(10);
      expect(getAreResultsWritten()).toBe(false);
    });

    it('leaves the results written out until a device that was lost has drawn them again', async () => {
      const studio = createDevice();
      renderStories(true, studio as RecapStudio);
      await jest.advanceTimersByTimeAsync(2000);
      expect(getAreResultsWritten()).toBe(false);

      studio.canDraw = false;
      mockCanDraw = false;
      studio.onContextChange!();
      await jest.advanceTimersByTimeAsync(50);
      expect(getAreResultsWritten()).toBe(true);

      studio.canDraw = true;
      studio.onContextChange!();
      await jest.advanceTimersByTimeAsync(50);
      expect(getAreResultsWritten()).toBe(true);

      mockCanDraw = true;
      await jest.advanceTimersByTimeAsync(100);
      expect(getAreResultsWritten()).toBe(false);
    });
  });

  it('leaves the focus alone under another dialog', async () => {
    const studio = createDevice();
    renderStories(true, studio as RecapStudio);
    await click('Next', 100);
    await click('Next', 1000);
    getButton('Share').focus();
    await click('Share', 1000);

    studio.canDraw = false;
    studio.onContextChange!();
    await jest.advanceTimersByTimeAsync(100);
    expect(document.activeElement).toBe(document.body);
  });

  it('offers no pictures to share once the device cannot draw them any more', async () => {
    const studio = createDevice();
    renderStories(true, studio as RecapStudio);
    await click('Next', 100);
    await click('Next', 1000);
    expect(getButtons()).toEqual(['Back', 'Share']);

    getButton('Share').focus();
    studio.canDraw = false;
    studio.onContextChange!();
    await jest.advanceTimersByTimeAsync(100);
    expect(getButtons()).toEqual(['Back']);
    expect(document.activeElement!.getAttribute('role')).toBe('dialog');
  });

  it('gives back the memory of the canvas once the stories have left the page', async () => {
    const releaseCanvas = jest.mocked(STUDIO.releaseCanvas).mockClear();
    renderStories(true);
    await jest.advanceTimersByTimeAsync(1000);
    expect(releaseCanvas).not.toHaveBeenCalled();

    TeactDOM.render(undefined, root);
    expect(releaseCanvas).toHaveBeenCalled();
  });

  it('tells that the stories are on the screen only once their window is', async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    giveWindowSize();
    let finishWarmUp!: NoneToVoidFunction;
    const studio = {
      ...STUDIO,
      canHoldUpPage: true,
      warmUp: () => new Promise<void>((resolve) => {
        finishWarmUp = resolve;
      }),
      finishWork: () => Promise.resolve(),
    } as unknown as RecapStudio;
    onShow.mockClear();

    renderStories(true, studio);
    await jest.advanceTimersByTimeAsync(150);
    expect(onShow).not.toHaveBeenCalled();
    // An old browser gives the focus to an inert dialog as well
    expect(document.activeElement).toBe(document.body);

    finishWarmUp();
    await jest.advanceTimersByTimeAsync(100);
    expect(onShow).toHaveBeenCalled();
  });

  it('does not take stories that open again before their window has shown for ones on the screen', async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    giveWindowSize();
    const studio = {
      ...STUDIO, canHoldUpPage: true, warmUp: () => new Promise(() => {}), finishWork: () => Promise.resolve(),
    } as unknown as RecapStudio;
    renderStories(true, studio);
    await jest.advanceTimersByTimeAsync(100);
    renderStories(false, studio);
    await jest.advanceTimersByTimeAsync(100);
    onShow.mockClear();

    renderStories(true, studio);
    await jest.advanceTimersByTimeAsync(100);
    expect(onShow).not.toHaveBeenCalled();
  });

  it('tells at once that stories open again while they close are on the screen', async () => {
    renderStories(false);
    await jest.advanceTimersByTimeAsync(100);
    onShow.mockClear();

    renderStories();
    await jest.advanceTimersByTimeAsync(100);
    expect(onShow).toHaveBeenCalled();
  });

  it('goes on with the page from where it was once the device can draw again', async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    giveWindowSize();
    jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
    jest.spyOn(global, 'ResizeObserver').mockImplementation((onResize) => ({
      observe: () => onResize([], undefined!), unobserve: jest.fn(), disconnect: jest.fn(),
    }));
    window.dispatchEvent(new Event('focus'));
    mockGetArtwork.mockReset().mockResolvedValue({});
    renderStories();
    await jest.advanceTimersByTimeAsync(2000);
    const lastTime = mockDrawnTimes[mockDrawnTimes.length - 1];
    expect(lastTime).toBeGreaterThan(1);

    mockCanDraw = false;
    await jest.advanceTimersByTimeAsync(3000);
    mockDrawnTimes.length = 0;
    mockCanDraw = true;
    await jest.advanceTimersByTimeAsync(50);
    expect(mockDrawnTimes[0]).toBeGreaterThan(lastTime);
    expect(mockDrawnTimes[0]).toBeLessThan(lastTime + 0.1);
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

/** One that can stop drawing, and start again */
function createDevice() {
  return { ...STUDIO } as Partial<RecapStudio> & { canDraw: boolean };
}

/** The window flies only between places that have a size, which jsdom gives to nothing */
function giveWindowSize() {
  jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(400);
  jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(700);
}

function getMadeArtworkCount() {
  return new Set(mockGetArtwork.mock.calls.map(([createArtwork]) => createArtwork)).size;
}

/** They are there for a screen reader even while their picture shows */
function getAreResultsWritten() {
  const label = document.querySelector('[role="dialog"]')!.getAttribute('aria-labelledby')!.split(' ')[0];

  return !document.getElementById(label)!.classList.contains('visually-hidden');
}

function getShownCanvasCount() {
  return document.querySelectorAll('.canvasHost:not(.hidden), .lastFrame:not(.hidden)').length;
}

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
