import '../../../../tests/initFakeTimers';

import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';

import useStoryPlayer from './useStoryPlayer';

import StoryFrame from './StoryFrame';

const PAGE_DURATIONS = [6, 6, 6];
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
    const onPageDrag = jest.fn();
    const onPageDragEnd = jest.fn();
    const props = { pageDurations: undefined, onPageDrag, onPageDragEnd };

    beforeEach(() => {
      onPageDrag.mockClear();
      onPageDragEnd.mockClear();
    });

    it('stays on a page that is tapped or swiped', async () => {
      await renderStories(props);

      getTapArea().click();
      drag([-60, 0]);
      await jest.advanceTimersByTimeAsync(10000);
      expect(getShownCopy()).toBe('Page 0');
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

    it('reports a drag aside to its end, wherever it goes', async () => {
      await renderStories(props);

      drag([10, 0], [40, 5], [40, 90]);

      expect(onPageDrag.mock.calls.map(([offset]) => offset)).toEqual([{ x: 40, y: 5 }, { x: 40, y: 90 }]);
      expect(onPageDragEnd).toHaveBeenCalledTimes(1);
    });

    it('leaves a drag down to the window', async () => {
      await renderStories(props);

      drag([5, 20], [80, 30]);

      expect(onPageDrag).not.toHaveBeenCalled();
      expect(onPageDragEnd).not.toHaveBeenCalled();
    });

    it('ends a drag whose mouse button was let go unseen', async () => {
      await renderStories(props);

      fireMouse(getTapArea(), 'mousedown', [0, 0]);
      fireMouse(document, 'mousemove', [40, 0]);
      fireMouse(document, 'mousemove', [80, 0], 0);
      fireMouse(document, 'mousemove', [120, 0], 0);

      expect(onPageDrag).toHaveBeenCalledTimes(1);
      expect(onPageDragEnd).toHaveBeenCalledTimes(1);
    });

    it('takes a new drag after the stories closed in the middle of another one', async () => {
      await renderStories(props);
      fireMouse(getTapArea(), 'mousedown', [0, 0]);
      fireMouse(document, 'mousemove', [0, 40]);
      await renderStories({ ...props, isOpen: false });
      await renderStories(props);

      drag([40, 0]);

      expect(onPageDrag).toHaveBeenCalledTimes(1);
    });
  });

  async function renderStories(props: Partial<TestProps> = {}) {
    TeactDOM.render(<TestStories source={source} pageDurations={PAGE_DURATIONS} onClose={onClose} {...props} />, root);
    await jest.advanceTimersByTimeAsync(3000);
  }
});

interface TestProps {
  isOpen?: boolean;
  source: HTMLElement;
  pageDurations?: number[];
  onPageDrag?: NoneToVoidFunction;
  onPageDragEnd?: NoneToVoidFunction;
  onClose: NoneToVoidFunction;
}

function TestStories({
  isOpen = true, source, pageDurations, onPageDrag, onPageDragEnd, onClose,
}: TestProps) {
  const player = useStoryPlayer({
    isOpen,
    isMotionDisabled: false,
    pageCount: PAGE_DURATIONS.length,
    pageDurations,
    copyState: undefined,
    sourceRef: { current: source, onChange: undefined },
    onPageDrag,
    onPageDragEnd,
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
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, buttons });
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
