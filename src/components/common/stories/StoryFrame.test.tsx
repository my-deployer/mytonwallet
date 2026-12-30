import '../../../../tests/initFakeTimers';

import type { ElementRef } from '../../../lib/teact/teact';
import React, { useState } from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';

import type { StoryPainter, StoryRehearsal } from './useStoryWindow';

import {
  disableStrict, enableStrict, requestMutation, setHandler,
} from '../../../lib/fasterdom/fasterdom';
import { pause } from '../../../util/schedulers';
import useStoryPlayer from './useStoryPlayer';

import Modal from '../../ui/Modal';
import StoryFrame from './StoryFrame';

const PAGE_DURATIONS = [6, 6, 6];
const WIDTH = 400;
const HEIGHT = 700;
const DESKTOP_WIDTH = 1280;
const mockLang = Object.assign((key: string) => key, { code: 'en', isRtl: false });

jest.mock('../../../hooks/useLang', () => ({
  __esModule: true,
  default: () => mockLang,
}));

describe('StoryFrame', () => {
  const onClose = jest.fn();
  let root: HTMLDivElement;
  let dialogRoot: HTMLDivElement;
  let source: HTMLButtonElement;
  let sourceRef: ElementRef<HTMLElement>;

  beforeEach(() => {
    onClose.mockClear();
    mockLang.isRtl = false;
    jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(WIDTH);
    jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(HEIGHT);
    jest.replaceProperty(window, 'innerWidth', WIDTH);
    global.ResizeObserver ??= class {
      observe() {}

      unobserve() {}

      disconnect() {}
    };
    root = document.createElement('div');
    dialogRoot = document.createElement('div');
    source = document.createElement('button');
    sourceRef = { current: source, onChange: undefined };
    document.body.append(root, dialogRoot, source, Object.assign(document.createElement('div'), { id: 'portals' }));
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    TeactDOM.render(undefined, dialogRoot);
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

  it('scales the page behind on a layer of its own, which goes with the stories', async () => {
    await renderStories();
    expect(Number(root.style.scale)).toBeCloseTo(0.94);
    expect(root.style.willChange).toBe('transform');

    await renderStories({ isOpen: false });
    expect(root.style.scale).toBeFalsy();
    expect(root.style.willChange).toBe('');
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

  it('opens again whenever that is asked for on the way back to the source', async () => {
    source.getBoundingClientRect = () => new DOMRect(10, 100, 200, 100);
    for (let delay = 0; delay < 700; delay += 36) {
      await renderStories();
      renderFrame({ isOpen: false });
      await jest.advanceTimersByTimeAsync(delay);
      await renderStories();
      expect(getWindow()?.style.opacity).toBe('');
      expect(Number(root.style.scale)).toBeLessThan(1);
    }
  });

  it('does not fly out of the source when closed in the frame that it opens in', async () => {
    source.getBoundingClientRect = () => new DOMRect(10, 100, 200, 100);
    renderFrame({});
    renderFrame({ isOpen: false });
    await jest.advanceTimersByTimeAsync(3000);

    expect(source.style.filter).toBe('');
    expect(root.style.scale).toBeFalsy();
  });

  describe('on a device that is not ready', () => {
    const FILTER = 'blur(1px)';
    let finishWarmUp: NoneToVoidFunction;
    let painter: StoryPainter;
    let isBusy: boolean;
    const fade = jest.fn(() => ({ cancel: jest.fn(), finished: new Promise(() => {}) }));

    beforeEach(() => {
      // jsdom has no animations
      Object.assign(HTMLElement.prototype, { animate: fade });
      fade.mockClear();
      // The stories do not play in the background
      window.dispatchEvent(new Event('focus'));
      const warmingUp = new Promise<void>((resolve) => {
        finishWarmUp = resolve;
      });
      isBusy = false;
      painter = {
        warmUp: () => warmingUp,
        finishWork: async (getIsLate) => {
          while (isBusy && !getIsLate()) await pause(5);
        },
      };
      source.style.filter = FILTER;
      source.getBoundingClientRect = () => new DOMRect(10, 100, 200, 100);
    });

    afterEach(() => {
      delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
      disableStrict();
      setHandler();
    });

    it('waits unseen over the source on its first page, which does not play yet, and then opens', async () => {
      await renderWaiting();
      expectWaiting();
      expect(getIsPlaying()).toBe(false);
      pressKey('ArrowRight');
      await jest.advanceTimersByTimeAsync(40);
      expect(getShownCopy()).toBe('Page 0');

      finishWarmUp();
      await jest.advanceTimersByTimeAsync(3000);
      expectOpen();
      expect(getIsPlaying()).toBe(true);
    });

    it('leaves the focus on the page until the window shows, and then takes it', async () => {
      jest.spyOn(Element.prototype, 'getClientRects').mockReturnValue([new DOMRect()] as unknown as DOMRectList);
      source.focus();
      await renderWaiting();
      expectWaiting();
      expect(document.activeElement).toBe(source);
      pressKey('Tab');
      expect(document.activeElement).toBe(source);

      finishWarmUp();
      await jest.advanceTimersByTimeAsync(3000);
      expect(document.activeElement).toBe(getWindow());
      pressKey('Tab');
      expect(document.activeElement!.id).toBe('back');
    });

    it('leaves the focus to a dialog that has opened over the waiting window', async () => {
      source.focus();
      await renderWaiting();
      const button = document.createElement('button');
      document.body.append(button);
      button.focus();
      finishWarmUp();
      await jest.advanceTimersByTimeAsync(3000);

      expectOpen();
      expect(document.activeElement).toBe(button);
    });

    it('gives way to a dialog that opens in the frame that the wait ends in', async () => {
      await renderWaiting();
      finishWarmUp();
      await Promise.resolve();
      await Promise.resolve();
      requestMutation(openDialog);
      await jest.advanceTimersByTimeAsync(3000);

      await expectGivenWay();
    });

    it('gives way to a dialog that has opened while it waits', async () => {
      await renderWaiting();
      openDialog();
      await jest.advanceTimersByTimeAsync(40);
      expect(onClose).not.toHaveBeenCalled();

      finishWarmUp();
      await jest.advanceTimersByTimeAsync(3000);
      await expectGivenWay();
    });

    it('changes the look of the page only when the browser is ready for that', async () => {
      const onError = jest.fn();
      setHandler(onError);
      enableStrict();
      isBusy = true;
      renderFrame({ painter });
      await jest.advanceTimersByTimeAsync(100);
      isBusy = false;
      finishWarmUp();
      await jest.advanceTimersByTimeAsync(3000);

      expectOpen();
      expect(onError.mock.calls.filter(([{ message }]) => message.includes('style'))).toEqual([]);
    });

    it('flies out of a pill in the color that the page under the pill has by then', async () => {
      const getFill = () => document.querySelector('[data-story-snapshot]')!.parentElement!.style.backgroundColor;
      source.style.borderTopLeftRadius = '15px';
      source.getBoundingClientRect = () => new DOMRect(10, 100, 200, 30);
      document.body.style.backgroundColor = 'rgb(255, 255, 255)';
      await renderWaiting();
      expectWaiting();
      expect(getFill()).toBe('rgb(255, 255, 255)');

      document.body.style.backgroundColor = 'rgb(20, 20, 20)';
      finishWarmUp();
      await getFlightTop();
      expect(getFill()).toBe('rgb(20, 20, 20)');

      await jest.advanceTimersByTimeAsync(3000);
      renderFrame({ painter, isOpen: false });
      await jest.advanceTimersByTimeAsync(100);
      expect(getFill()).toBe('rgb(20, 20, 20)');
      document.body.style.backgroundColor = '';
    });

    it('waits on while the device gets ready what the flight is drawn with', async () => {
      isBusy = true;
      finishWarmUp();
      renderFrame({ painter });
      await jest.advanceTimersByTimeAsync(150);
      expectWaiting();

      isBusy = false;
      await jest.advanceTimersByTimeAsync(1000);
      expectOpen();
    });

    it.each([
      ['with what the page is drawn with', () => {
        isBusy = true;
        finishWarmUp();
      }],
      ['with the story', () => undefined],
    ])('holds the user up for a third of a second at most when the device never gets ready %s', async (_, hang) => {
      hang();
      renderFrame({ painter });
      await jest.advanceTimersByTimeAsync(330);
      expect(Number(getWindow()!.style.opacity || 1)).toBeGreaterThan(0.01);

      await jest.advanceTimersByTimeAsync(3000);

      expectOpen();
    });

    it('goes through the whole flight unseen, and leaves the page behind alone', async () => {
      const { transforms, opacities, dims, scales } = await collectLooks(220);

      expect(transforms.size).toBeGreaterThan(2);
      expect(Math.max(...opacities)).toBeLessThan(0.01);
      expect(Math.min(...opacities)).toBeGreaterThan(0);
      expect(Math.max(...dims)).toBeLessThan(0.01);
      expect(Math.min(...scales)).toBeGreaterThan(0.9999);
    });

    it('goes through the flight again on a device that was busy the first time', async () => {
      isBusy = true;
      expect((await collectLooks(130)).transforms.size).toBeGreaterThan(2);

      isBusy = false;
      expect((await collectLooks(110)).transforms.size).toBeGreaterThan(1);
    });

    it('flies with what the browser has drawn in the wait, unless the page has changed', async () => {
      await renderWaiting();
      const waitingSnapshot = document.querySelector('[data-story-snapshot]');
      expect(waitingSnapshot).not.toBeNull();
      finishWarmUp();
      await getFlightTop();

      expect(document.querySelector('[data-story-snapshot]')).toBe(waitingSnapshot);
    });

    it('flies with the given picture of the source, and closes with the source as it is', async () => {
      const sourceCopy = source.cloneNode(true) as HTMLElement;
      source.textContent = 'opening';
      renderFrame({ painter, sourceCopy });
      await jest.advanceTimersByTimeAsync(100);
      expect(document.querySelector('[data-story-snapshot] button')!.textContent).toBe('');

      finishWarmUp();
      await jest.advanceTimersByTimeAsync(3000);
      source.textContent = 'open';
      renderFrame({ painter, sourceCopy, isOpen: false });
      await jest.advanceTimersByTimeAsync(100);
      expect(document.querySelector('[data-story-snapshot] button')!.textContent).toBe('open');
    });

    it('opens from where the source has gone meanwhile', async () => {
      await renderWaiting();
      source.getBoundingClientRect = () => new DOMRect(10, 330, 200, 100);
      finishWarmUp();

      expect(await getFlightTop()).toBeCloseTo(330, -1);
    });

    it('opens anew in a window of another size', async () => {
      await renderWaiting();
      const waitingSnapshot = document.querySelector('[data-story-snapshot]');
      jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(300);
      finishWarmUp();
      await getFlightTop();

      expect(document.querySelector('[data-story-snapshot]')).not.toBe(waitingSnapshot);
    });

    it('opens from the element that has taken the place of the source meanwhile', async () => {
      await renderWaiting();
      const newSource = document.createElement('button');
      newSource.getBoundingClientRect = () => new DOMRect(10, 330, 200, 100);
      source.replaceWith(newSource);
      sourceRef.current = newSource;
      finishWarmUp();

      expect(await getFlightTop()).toBeCloseTo(330, -1);
      expect(newSource.style.filter).toBe('opacity(0)');
      expect(source.style.filter).toBe(FILTER);
    });

    it('leaves at once when the stories close before they open, and waits again the next time', async () => {
      await renderWaiting();
      renderFrame({ painter, isOpen: false });
      await jest.advanceTimersByTimeAsync(20);
      expect(getWindow()).toBeNull();
      expect(source.style.filter).toBe(FILTER);

      renderFrame({ painter });
      await jest.advanceTimersByTimeAsync(150);
      expectWaiting();
    });

    it('waits again when the stories open anew before they have left the page', async () => {
      await renderWaiting();
      renderFrame({ painter, isOpen: false });
      renderFrame({ painter });
      await jest.advanceTimersByTimeAsync(150);

      expectWaiting();
      expect(getIsPlaying()).toBe(false);
    });

    // Every moment of the frames that the window starts in
    const delays = Array.from({ length: 26 }, (_, i) => 2 * i);
    it.each(delays)('stays closed when closed %d ms after the device is ready', async (delay) => {
      TeactDOM.render(
        <ClosingStories sourceRef={sourceRef} pageDurations={PAGE_DURATIONS} painter={painter} />, root,
      );
      await jest.advanceTimersByTimeAsync(150);
      source.getBoundingClientRect = () => new DOMRect(10, 330, 200, 100);
      finishWarmUp();
      await jest.advanceTimersByTimeAsync(delay);
      pressKey('Escape');
      await jest.advanceTimersByTimeAsync(3000);

      expect(getWindow()).toBeNull();
      expect(source.style.filter).toBe(FILTER);
      expect(root.style.scale).toBeFalsy();
      // A window that nobody has seen does not fade out
      expect(fade).not.toHaveBeenCalled();
    });

    it('shows nothing when closed in the frame that it opens in', async () => {
      renderFrame({ painter });
      renderFrame({ painter, isOpen: false });
      await jest.advanceTimersByTimeAsync(3000);

      expect(getWindow()).toBeNull();
      expect(source.style.filter).toBe(FILTER);
      expect(fade).not.toHaveBeenCalled();
    });

    it.each([100, 330])('fades in when motion is switched off meanwhile, the source %d px down', async (top) => {
      await renderWaiting();
      source.getBoundingClientRect = () => new DOMRect(10, top, 200, 100);
      renderFrame({ painter, isMotionDisabled: true });
      await jest.advanceTimersByTimeAsync(100);
      finishWarmUp();
      await jest.advanceTimersByTimeAsync(3000);

      expectStillWindow();
    });

    it('fades in when it opens anew with motion switched off before it has left the page', async () => {
      await renderWaiting();
      renderFrame({ painter, isMotionDisabled: true });
      renderFrame({ painter, isMotionDisabled: true, isOpen: false });
      renderFrame({ painter, isMotionDisabled: true });
      await jest.advanceTimersByTimeAsync(3000);

      expectStillWindow();
    });

    it('opens out of a source that has come onto the screen meanwhile', async () => {
      source.getBoundingClientRect = () => new DOMRect(10, -50, 200, 100);
      await renderWaiting();
      source.getBoundingClientRect = () => new DOMRect(10, 330, 200, 100);
      finishWarmUp();

      expect(await getFlightTop()).toBeCloseTo(330, -1);
      expect(source.style.filter).toBe('opacity(0)');
    });

    it('does not make a device that is late wait for what is left of the flight', async () => {
      isBusy = true;
      finishWarmUp();
      renderFrame({ painter });
      await jest.advanceTimersByTimeAsync(230);
      isBusy = false;
      await jest.advanceTimersByTimeAsync(120);

      expect(source.style.filter).toBe('opacity(0)');
    });

    it('does not open the stories that have closed once the device is ready', async () => {
      await renderWaiting();
      await renderStories({ painter, isOpen: false });
      finishWarmUp();
      await jest.advanceTimersByTimeAsync(3000);

      expect(getWindow()).toBeNull();
      expect(source.style.filter).toBe(FILTER);
    });

    it('waits only for the story the next time that it opens from the same source', async () => {
      finishWarmUp();
      await renderStories({ painter });
      TeactDOM.render(undefined, root);
      await jest.advanceTimersByTimeAsync(3000);
      painter.warmUp = () => new Promise(() => {});
      const { transforms, opacities } = await collectLooks(220);

      expect(transforms.size).toBe(1);
      expect(Math.max(...opacities)).toBeLessThan(0.01);
    });

    it('gives the source its look back when the stories close or leave before they open', async () => {
      await renderWaiting();
      await renderStories({ painter, isOpen: false });
      expect(getWindow()).toBeNull();
      expect(source.style.filter).toBe(FILTER);

      await renderWaiting();
      expectWaiting();
      TeactDOM.render(undefined, root);
      await jest.advanceTimersByTimeAsync(3000);
      expect(source.style.filter).toBe(FILTER);
    });

    it('opens at once the next time', async () => {
      finishWarmUp();
      await renderStories({ painter });
      await renderStories({ painter, isOpen: false });
      isBusy = true;
      renderFrame({ painter });
      await jest.advanceTimersByTimeAsync(100);

      expect(source.style.filter).toBe('opacity(0)');
    });

    describe('before the user opens the stories', () => {
      const onEnd = jest.fn();
      let rehearsal: StoryRehearsal;
      let isAtRest: boolean;

      beforeEach(() => {
        onEnd.mockClear();
        isAtRest = true;
        rehearsal = {
          getIsAtRest: () => isAtRest,
          waitForRest: () => (isAtRest ? undefined : waitForRest()),
          onEnd,
        };
      });

      it('goes unseen through the flight and leaves the page', async () => {
        finishWarmUp();
        const { transforms, opacities, dims, scales } = await collectLooks(2000, { isOpen: false, rehearsal });

        expect(transforms.size).toBeGreaterThan(3);
        expect(Math.max(...opacities, ...dims)).toBeLessThan(0.01);
        expect(Math.max(...opacities)).toBeGreaterThan(0);
        expect(Math.min(...scales)).toBeGreaterThan(0.9999);
        expect(onEnd).toHaveBeenCalledTimes(1);

        renderFrame({ painter, isOpen: false });
        expect(getWindow()).toBeNull();
        expect(source.style.filter).toBe(FILTER);
      });

      it('takes the window the way that it flies, with the same tilt', async () => {
        finishWarmUp();
        const rehearsed = await collectLooks(2000, { isOpen: false, rehearsal });
        renderFrame({ painter, isOpen: false });
        const flown = await collectLooks(1000);
        const way = [...flown.transforms].filter(Boolean).map(getWindowCorners);

        expect(way.length).toBeGreaterThan(15);
        for (const corners of [...rehearsed.transforms].filter(Boolean).map(getWindowCorners)) {
          expect(Math.min(...way.slice(1).map((to, i) => getDistanceToStep(corners, way[i], to)))).toBeLessThan(3);
        }
      });

      it('goes on only while the page is at rest, with nothing left to draw in between', async () => {
        finishWarmUp();
        renderFrame({ painter, rehearsal, isOpen: false });
        await jest.advanceTimersByTimeAsync(100);
        isAtRest = false;
        await jest.advanceTimersByTimeAsync(200);
        const { transform } = getWindow()!.style;
        const { opacities, dims, transforms } = await collectLooks(1000, { isOpen: false, rehearsal });

        expect(transforms).toEqual(new Set([transform]));
        expect(Math.max(...opacities, ...dims)).toBe(0);
        expect(root.style.scale).toBeFalsy();
        expect(source.style.filter).toBe(FILTER);
        expect(onEnd).not.toHaveBeenCalled();

        isAtRest = true;
        await jest.advanceTimersByTimeAsync(2000);
        expect(onEnd).toHaveBeenCalledTimes(1);
      });

      it('leaves the page as soon as the user moves it, however busy the device is', async () => {
        finishWarmUp();
        isBusy = true;
        renderFrame({ painter, rehearsal, isOpen: false });
        await jest.advanceTimersByTimeAsync(200);
        expect(source.style.filter).not.toBe(FILTER);

        isAtRest = false;
        await jest.advanceTimersByTimeAsync(100);
        expect(source.style.filter).toBe(FILTER);
        expect(getWindow()!.style.opacity).toBe('0');
      });

      it('leaves the taps and the focus to the page', async () => {
        source.focus();
        renderFrame({ painter, rehearsal, isOpen: false });
        await jest.advanceTimersByTimeAsync(300);

        expect(getWindow()!.parentElement!.inert).toBe(true);
        expect(document.activeElement).toBe(source);
        pressKey('Escape');
        expect(onClose).not.toHaveBeenCalled();
      });

      it('flies at once when the stories open after it, however busy the device is', async () => {
        finishWarmUp();
        renderFrame({ painter, rehearsal, isOpen: false });
        await jest.advanceTimersByTimeAsync(2000);
        renderFrame({ painter, isOpen: false });
        isBusy = true;
        renderFrame({ painter });
        await jest.advanceTimersByTimeAsync(70);

        expect(source.style.filter).toBe('opacity(0)');
      });

      it('goes on with what the browser has drawn when the stories open in the middle of it', async () => {
        renderFrame({ painter, rehearsal, isOpen: false });
        await jest.advanceTimersByTimeAsync(100);
        const snapshot = document.querySelector('[data-story-snapshot]');
        expect(snapshot).not.toBeNull();
        renderFrame({ painter });
        await getFlightTop();

        expect(document.querySelector('[data-story-snapshot]')).toBe(snapshot);
      });

      // Every part of it, from the first frame to the time after the last one
      const moments = Array.from({ length: 60 }, (_, i) => 26 * i);
      it.each(moments)('gives way to the stories that open %d ms after its start', async (moment) => {
        finishWarmUp();
        renderFrame({ painter, rehearsal, isOpen: false });
        await jest.advanceTimersByTimeAsync(moment);
        renderFrame({ painter });
        await jest.advanceTimersByTimeAsync(330);
        expect(Number(getWindow()!.style.opacity || 1)).toBeGreaterThan(0.01);

        await jest.advanceTimersByTimeAsync(3000);
        expectOpen();
        await renderStories({ painter, isOpen: false });
        expect(getWindow()).toBeNull();
        expect(source.style.filter).toBe(FILTER);
      });

      it.each(moments.slice(0, 12))('leaves nothing behind when it ends %d ms after its start', async (moment) => {
        finishWarmUp();
        renderFrame({ painter, rehearsal, isOpen: false });
        await jest.advanceTimersByTimeAsync(moment);
        renderFrame({ painter, isOpen: false });
        await jest.advanceTimersByTimeAsync(1000);

        expect(getWindow()).toBeNull();
        expect(source.style.filter).toBe(FILTER);
        expect(onEnd).not.toHaveBeenCalled();
      });

      it('has nothing to do without motion', async () => {
        renderFrame({ painter, rehearsal, isOpen: false, isMotionDisabled: true });
        await jest.advanceTimersByTimeAsync(300);

        expect(getWindow()).toBeNull();
      });

      async function waitForRest() {
        while (!isAtRest) await pause(5);
      }

      function getWindowCorners(transform: string) {
        const [a, d, , g, b, e, , h, , , , , c, f] = transform.slice('matrix3d('.length).split(', ').map(Number);

        return [[0, 0], [400, 0], [400, 800], [0, 800]].flatMap(([x, y]) => {
          const w = g * x + h * y + 1;

          return [(a * x + b * y + c) / w, (d * x + e * y + f) / w];
        });
      }

      /** How far the corners are, in pixels, from where they pass between two frames */
      function getDistanceToStep(corners: number[], from: number[], to: number[]) {
        const shares = Array.from({ length: 21 }, (_, i) => i / 20);

        return Math.min(...shares.map((share) => (
          Math.max(...corners.map((value, i) => Math.abs(value - from[i] - (to[i] - from[i]) * share)))
        )));
      }
    });

    /** How the window and the page behind look after every frame since the stories come to the page */
    async function collectLooks(duration: number, props?: Partial<TestProps>) {
      const transforms = new Set<string>();
      const opacities: number[] = [];
      const dims: number[] = [];
      const scales: number[] = [];
      renderFrame({ painter, ...props });
      const end = performance.now() + duration;
      while (performance.now() < end) {
        const frame = new Promise((resolve) => {
          requestAnimationFrame(() => setTimeout(resolve));
        });
        await jest.advanceTimersByTimeAsync(17);
        await frame;
        const dialog = getWindow()!;
        transforms.add(dialog.style.transform);
        opacities.push(Number(dialog.style.opacity || 1));
        dims.push(Number((dialog.previousElementSibling as HTMLElement).style.opacity || 1));
        scales.push(Number(root.style.scale || 1));
      }

      return { transforms, opacities, dims, scales };
    }

    /** The device has not got the story ready yet */
    async function renderWaiting() {
      renderFrame({ painter });
      await jest.advanceTimersByTimeAsync(150);
    }

    /** Where the window that shows starts its flight */
    async function getFlightTop() {
      while (Number(getWindow()!.style.opacity || 1) < 0.01) await jest.advanceTimersByTimeAsync(4);

      return parseFloat(getWindow()!.style.transform.split(', ')[13]);
    }

    function openDialog() {
      TeactDOM.render(<Modal isOpen onClose={jest.fn()}>A dApp asks to sign</Modal>, dialogRoot);
    }

    async function expectGivenWay() {
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(Number(getWindow()!.style.opacity || 1)).toBeLessThan(0.01);

      renderFrame({ painter, isOpen: false });
      await jest.advanceTimersByTimeAsync(100);
      expect(getWindow()!.textContent).toBe('A dApp asks to sign');
      expect(source.style.filter).toBe(FILTER);
      expect(root.style.scale).toBeFalsy();
    }

    function expectStillWindow() {
      const { opacity, transform, clipPath } = getWindow()!.style;
      expect([opacity, transform, clipPath]).toEqual(['', '', '']);
      expect(fade).toHaveBeenCalled();
      expect(source.style.filter).toBe(FILTER);
      expect(root.style.scale).toBeFalsy();
    }

    function expectWaiting() {
      expect(Number(getWindow()!.style.opacity)).toBeLessThan(0.01);
      expect(getWindow()!.style.opacity).not.toBe('');
      expect(Number(source.style.filter.match(/opacity\((.+)\)/)![1])).toBeGreaterThan(0.99);
    }

    function expectOpen() {
      expect(getWindow()!.style.opacity).toBe('');
      expect(source.style.filter).toBe('opacity(0)');
      expect(Number(root.style.scale)).toBeCloseTo(0.94);
    }
  });

  describe('out of a banner as wide as the stories', () => {
    const BANNER_TOP = 100;
    const BANNER_HEIGHT = 100;

    beforeEach(() => {
      source.getBoundingClientRect = () => new DOMRect(0, BANNER_TOP, WIDTH, BANNER_HEIGHT);
    });

    it('keeps the desktop page still while the story moves out of the banner and back', async () => {
      jest.replaceProperty(window, 'innerWidth', DESKTOP_WIDTH);
      renderFrame({});
      await jest.advanceTimersByTimeAsync(150);
      const card = document.querySelector<HTMLElement>('[role="dialog"]')!;
      expect(card.style.transform).toBeTruthy();
      expect(root.style.scale).toBe('');

      await jest.advanceTimersByTimeAsync(1000);
      expect(card.style.transform).toBe('');

      renderFrame({ isOpen: false });
      await jest.advanceTimersByTimeAsync(100);
      expect(card.style.transform).toBeTruthy();
      expect(root.style.scale).toBe('');
    });

    it('restores the page when the user turns on reduced motion while the story is open', async () => {
      jest.replaceProperty(window, 'innerWidth', WIDTH);
      await renderStories();
      expect(Number(root.style.scale)).toBeCloseTo(0.94);

      renderFrame({ isMotionDisabled: true });
      await jest.advanceTimersByTimeAsync(100);
      expect(root.style.scale).toBe('');
      expect(root.style.transformOrigin).toBe('');
    });

    it.each([
      { time: 16, isOpening: true },
      { time: 150, isOpening: true },
      { time: 1000, isOpening: false },
    ])('stops scaling the page when a full-screen story becomes a card at $time ms', async ({ time, isOpening }) => {
      jest.replaceProperty(window, 'innerWidth', WIDTH);
      renderFrame({});
      await jest.advanceTimersByTimeAsync(time);
      expect(root.style.scale).toBeTruthy();

      jest.replaceProperty(window, 'innerWidth', DESKTOP_WIDTH);
      window.dispatchEvent(new Event('resize'));
      await jest.advanceTimersByTimeAsync(50);
      const card = document.querySelector<HTMLElement>('[role="dialog"]')!;
      expect(Boolean(card.style.transform)).toBe(isOpening);
      expect(root.style.scale).toBe('');

      renderFrame({ isOpen: false });
      await jest.advanceTimersByTimeAsync(100);
      expect(root.style.scale).toBe('');
    });

    it('scales the page when a desktop story becomes full-screen and restores it on dismissal', async () => {
      jest.replaceProperty(window, 'innerWidth', DESKTOP_WIDTH);
      await renderStories();
      expect(root.style.scale).toBe('');

      jest.replaceProperty(window, 'innerWidth', WIDTH);
      window.dispatchEvent(new Event('resize'));
      await jest.advanceTimersByTimeAsync(50);
      expect(Number(root.style.scale)).toBeCloseTo(0.94);

      renderFrame({ isOpen: false });
      await jest.advanceTimersByTimeAsync(100);
      expect(Number(root.style.scale)).toBeGreaterThan(0.94);
      expect(Number(root.style.scale)).toBeLessThan(1);
      await jest.advanceTimersByTimeAsync(1000);
      expect(root.style.scale).toBe('');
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
    TeactDOM.render(
      <TestStories sourceRef={sourceRef} pageDurations={PAGE_DURATIONS} onClose={onClose} {...props} />,
      root,
    );
  }
});

interface TestProps {
  isOpen?: boolean;
  sourceRef: ElementRef<HTMLElement>;
  pageDurations?: number[];
  sourceCopy?: HTMLElement;
  painter?: StoryPainter;
  rehearsal?: StoryRehearsal;
  isMotionDisabled?: boolean;
  onClose: NoneToVoidFunction;
}

/** Closes a frame after it is asked to, as the page that has the stories does */
function ClosingStories(props: Omit<TestProps, 'isOpen' | 'onClose'>) {
  const [isOpen, setIsOpen] = useState(true);

  return <TestStories {...props} isOpen={isOpen} onClose={() => setIsOpen(false)} />;
}

function TestStories({
  isOpen = true, sourceRef, sourceCopy, pageDurations, painter, rehearsal, isMotionDisabled = false, onClose,
}: TestProps) {
  const player = useStoryPlayer({
    isOpen,
    isMotionDisabled,
    pageCount: PAGE_DURATIONS.length,
    pageDurations,
    copyState: undefined,
    sourceRef,
    sourceCopy,
    painter,
    rehearsal,
    onClose,
  });

  return (
    <StoryFrame
      player={player}
      labelId="copy"
      renderCopy={(index, _, isShown) => <p id={isShown ? 'copy' : undefined}>Page {index}</p>}
      controls={(
        <>
          {!player.isPaused && <p id="playing" />}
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

function getIsPlaying() {
  return Boolean(document.getElementById('playing'));
}

function getWindow() {
  return document.querySelector<HTMLElement>('[role="dialog"]');
}

function getTapArea() {
  return document.querySelector<HTMLElement>('[role="dialog"] > div')!;
}

function getShownCopy() {
  return document.getElementById('copy')?.textContent;
}
