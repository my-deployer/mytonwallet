import '../../../../tests/initFakeTimers';

import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';

import useStoryPlayer from './useStoryPlayer';

import StoryFrame from './StoryFrame';

const PAGE_DURATIONS = [6, 6, 6];
const WIDTH = 400;
const HEIGHT = 700;
const mockLang = Object.assign((key: string) => key, { code: 'en', isRtl: false });

jest.mock('../../../hooks/useLang', () => ({
  __esModule: true,
  default: () => mockLang,
}));

describe('StoryFrame', () => {
  const onClose = jest.fn();
  let root: HTMLDivElement;
  let source: HTMLButtonElement;

  beforeEach(() => {
    onClose.mockClear();
    mockLang.isRtl = false;
    jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(WIDTH);
    jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(HEIGHT);
    global.ResizeObserver ??= class {
      observe() {}

      unobserve() {}

      disconnect() {}
    };
    root = document.createElement('div');
    source = document.createElement('button');
    document.body.append(root, source, Object.assign(document.createElement('div'), { id: 'portals' }));
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    document.body.replaceChildren();
    jest.restoreAllMocks();
  });

  it('turns the page once for two keys that come before it changes', async () => {
    await renderStories();

    pressKey('ArrowRight');
    pressKey('ArrowRight');
    await jest.advanceTimersByTimeAsync(100);

    expect(getShownCopy()).toBe('Page 1');
    // The copy of the page that has been left is still fading out
    expect(document.body.textContent!.match(/Page 0/g)).toHaveLength(1);
  });

  it('goes forward with the left arrow in a right-to-left language', async () => {
    mockLang.isRtl = true;
    await renderStories();

    pressKey('ArrowLeft');
    await jest.advanceTimersByTimeAsync(100);
    expect(getShownCopy()).toBe('Page 1');
  });

  it('closes after the last page', async () => {
    await renderStories();
    await turnPages(3);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('goes on when a page has run its time, is tapped or is swiped', async () => {
    await renderStories();

    endProgress(6);
    await jest.advanceTimersByTimeAsync(100);
    expect(getShownCopy()).toBe('Page 1');

    drag([-60, 0]);
    await jest.advanceTimersByTimeAsync(100);
    expect(getShownCopy()).toBe('Page 2');

    getTapArea().click();
    await jest.advanceTimersByTimeAsync(100);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  describe('without page durations', () => {
    const props = { pageDurations: undefined };

    it('stays on a page that is swiped or pulled down and leaves one that is tapped', async () => {
      await renderStories(props);

      drag([-60, 0]);
      drag([0, 300]);
      await jest.advanceTimersByTimeAsync(10000);
      expect(getShownCopy()).toBe('Page 0');
      expect(onClose).not.toHaveBeenCalled();

      drag([0, 0]);
      await jest.advanceTimersByTimeAsync(100);
      expect(getShownCopy()).toBe('Page 1');
    });

    it('turns the pages with the buttons and keeps the last one open', async () => {
      await renderStories(props);

      await clickButton('next');
      await clickButton('next');
      expect(getShownCopy()).toBe('Page 2');

      await clickButton('next');
      expect(getShownCopy()).toBe('Page 2');
      expect(onClose).not.toHaveBeenCalled();

      await clickButton('back');
      expect(getShownCopy()).toBe('Page 1');
    });
  });

  describe('out of a banner as wide as the stories', () => {
    const BANNER_TOP = 100;
    const BANNER_HEIGHT = 100;

    beforeEach(() => {
      source.getBoundingClientRect = () => new DOMRect(0, BANNER_TOP, WIDTH, BANNER_HEIGHT);
    });

    it('keeps the round corners of the banner on the way out of it and back', async () => {
      source.style.borderTopLeftRadius = '24px';

      await expectCorners(24);
    });

    it('draws the squircle corners of the banner as round ones that look the same', async () => {
      // Browsers with `corner-shape` get the radius of 24px enlarged to this one
      source.style.borderTopLeftRadius = '41.16px';
      const { getPropertyValue } = CSSStyleDeclaration.prototype;
      jest.spyOn(CSSStyleDeclaration.prototype, 'getPropertyValue').mockImplementation(function getValue(
        this: CSSStyleDeclaration, name,
      ) {
        if (name !== 'corner-shape') return getPropertyValue.call(this, name);

        return this.borderTopLeftRadius === '41.16px' ? 'superellipse(2)' : 'round';
      });

      await expectCorners(24);
    });

    it('goes on with the corners it was dragged with when a quick flick closes the stories', async () => {
      source.style.borderTopLeftRadius = '24px';
      source.getBoundingClientRect = () => new DOMRect(10, BANNER_TOP, WIDTH - 20, BANNER_HEIGHT);
      await renderStories();

      const dragged: number[] = [];
      fireMouse(getTapArea(), 'mousedown', [0, 0]);
      for (const offset of [20, 40, 60, 80]) {
        fireMouse(document, 'mousemove', [0, offset]);
        dragged.push(...await collectRadii(16));
      }
      fireMouse(document, 'mouseup', [0, 80], 0);
      expect(onClose).toHaveBeenCalledTimes(1);
      const closing = await collectRadii(1000, { isOpen: false });

      expect(Math.abs(closing[0] - dragged[dragged.length - 1])).toBeLessThan(1);
      expect(closing[closing.length - 1]).toBeGreaterThan(20);
    });

    /** Opens and closes the stories, whose window has the corners of `radius` pixels at the banner and nowhere rounder */
    async function expectCorners(radius: number) {
      const opening = await collectRadii(3000, {});
      const closing = await collectRadii(3000, { isOpen: false });

      expect(opening.length).toBeGreaterThan(10);
      expect(closing.length).toBeGreaterThan(10);
      expect(opening[0]).toBeCloseTo(radius, 0);
      expect(closing[closing.length - 1]).toBeCloseTo(radius, 0);
      expect(Math.max(...opening, ...closing)).toBeCloseTo(radius, 0);
    }

    /** The corners that the window has in every frame of its way, in the pixels of the stories, as wide as the banner */
    async function collectRadii(duration: number, props?: Partial<TestProps>) {
      const radii: number[] = [];
      if (props) renderFrame(props);
      for (let time = 0; time < duration; time += 16) {
        await jest.advanceTimersByTimeAsync(16);
        const clipPath = document.querySelector<HTMLElement>('[role="dialog"]')?.style.clipPath;
        if (clipPath) radii.push(parseFloat(clipPath.split('round ')[1]));
      }

      return radii;
    }
  });

  async function renderStories(props: Partial<TestProps> = {}) {
    renderFrame(props);
    await jest.advanceTimersByTimeAsync(3000);
  }

  function renderFrame(props: Partial<TestProps>) {
    TeactDOM.render(<TestStories source={source} pageDurations={PAGE_DURATIONS} onClose={onClose} {...props} />, root);
  }
});

interface TestProps {
  isOpen?: boolean;
  source: HTMLElement;
  pageDurations?: number[];
  onClose: NoneToVoidFunction;
}

function TestStories({
  isOpen = true, source, pageDurations, onClose,
}: TestProps) {
  const player = useStoryPlayer({
    isOpen,
    isMotionDisabled: false,
    pageCount: PAGE_DURATIONS.length,
    pageDurations,
    copyState: undefined,
    sourceRef: { current: source, onChange: undefined },
    onClose,
  });

  return (
    <StoryFrame
      player={player}
      labelId="copy"
      renderCopy={(index, _, isShown) => <p id={isShown ? 'copy' : undefined}>Page {index}</p>}
      controls={(
        <>
          <button type="button" id="back" onClick={player.showPreviousPage} />
          <button type="button" id="next" onClick={player.showNextPage} />
        </>
      )}
    >
      <div />
    </StoryFrame>
  );
}

async function turnPages(count: number) {
  for (let i = 0; i < count; i++) {
    pressKey('ArrowRight');
    await jest.advanceTimersByTimeAsync(100);
  }
}

function pressKey(key: string) {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

async function clickButton(id: string) {
  document.getElementById(id)!.click();
  await jest.advanceTimersByTimeAsync(100);
}

/** Presses the mouse on the page, moves it to each of the `offsets` and lets it go */
function drag(...offsets: [number, number][]) {
  fireMouse(getTapArea(), 'mousedown', [0, 0]);
  offsets.forEach((offset) => fireMouse(document, 'mousemove', offset));
  fireMouse(document, 'mouseup', offsets[offsets.length - 1], 0);
}

function fireMouse(target: EventTarget, type: string, [x, y]: [number, number], buttons = 1) {
  const event = new MouseEvent(type, {
    bubbles: true, cancelable: true, buttons, clientX: 100 + x, clientY: 100 + y,
  });
  // jsdom has no page coordinates
  Object.defineProperties(event, { pageX: { value: 100 + x }, pageY: { value: 100 + y } });
  target.dispatchEvent(event);
}

/** Ends the animation of the current page's bar after `elapsedTime` seconds */
function endProgress(elapsedTime: number) {
  const event = Object.assign(new Event('animationend', { bubbles: true }), { elapsedTime });
  document.querySelector('[style*="--progress-duration"]')!.dispatchEvent(event);
}

function getTapArea() {
  return document.querySelector<HTMLElement>('[role="dialog"] > div')!;
}

function getShownCopy() {
  return document.getElementById('copy')?.textContent;
}
