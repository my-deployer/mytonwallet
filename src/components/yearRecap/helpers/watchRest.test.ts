import '../../../../tests/initFakeTimers';

import { beginHeavyAnimation } from '../../../lib/teact/teact';

import { watchRest } from './watchRest';

describe('watchRest', () => {
  let source: HTMLElement;
  let place: DOMRect;
  let topElement: Element | undefined;
  let animations: Partial<Animation>[];
  let rest: ReturnType<typeof watchRest>;
  const onRest = jest.fn();

  beforeEach(() => {
    onRest.mockClear();
    source = document.createElement('div');
    source.append(document.createElement('span'));
    document.body.append(source);
    place = new DOMRect(10, 100, 200, 80);
    topElement = source.firstElementChild!;
    animations = [];
    source.getBoundingClientRect = () => place;
    // jsdom has neither
    Object.assign(document, { elementFromPoint: () => topElement, getAnimations: () => animations });
    rest = watchRest(() => source);
  });

  afterEach(() => {
    rest.stop();
    source.remove();
  });

  it('waits until the page has been still for a while', async () => {
    void rest.wait().then(onRest);
    await jest.advanceTimersByTimeAsync(400);
    expect(onRest).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(400);
    expect(onRest).toHaveBeenCalledTimes(1);
  });

  it('lets the next work go on at once while the page stays still', async () => {
    await jest.advanceTimersByTimeAsync(1000);
    void rest.wait().then(onRest);
    await Promise.resolve();

    expect(onRest).toHaveBeenCalledTimes(1);
  });

  it('does not take for a move what nobody sees', async () => {
    await jest.advanceTimersByTimeAsync(1000);
    place = new DOMRect(10.02, 100.4, 199.9, 80);
    await jest.advanceTimersByTimeAsync(200);
    void rest.wait().then(onRest);
    await Promise.resolve();

    expect(onRest).toHaveBeenCalledTimes(1);
  });

  it('does not count the time in the background, where nothing is drawn', async () => {
    const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    void rest.wait().then(onRest);
    await jest.advanceTimersByTimeAsync(3000);
    expect(onRest).not.toHaveBeenCalled();

    visibility.mockReturnValue('visible');
    await jest.advanceTimersByTimeAsync(400);
    expect(onRest).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1100);
    expect(onRest).toHaveBeenCalledTimes(1);
    visibility.mockRestore();
  });

  it('is not at rest in the background, however long it has been before', async () => {
    await jest.advanceTimersByTimeAsync(1000);
    expect(rest.getIsAtRest()).toBe(true);
    const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    void rest.wait().then(onRest);
    await jest.advanceTimersByTimeAsync(3000);
    expect(onRest).not.toHaveBeenCalled();
    visibility.mockRestore();
  });

  it.each(['pointerdown', 'touchmove', 'wheel', 'scroll', 'keydown'])('waits anew after a %s', async (type) => {
    await jest.advanceTimersByTimeAsync(1000);
    source.dispatchEvent(new Event(type));
    void rest.wait().then(onRest);
    await jest.advanceTimersByTimeAsync(400);
    expect(onRest).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(400);
    expect(onRest).toHaveBeenCalledTimes(1);
  });

  const RUNNING = { playState: 'running' } as const;
  it.each<[string, NoneToVoidFunction, NoneToVoidFunction]>([
    ['the source moves', () => {
      place = new DOMRect(10, place.y + 1, 200, 80);
    }, () => undefined],
    ['the source is off the screen', () => {
      place = new DOMRect(10, -40, 200, 80);
    }, () => {
      place = new DOMRect(10, 100, 200, 80);
    }],
    ['a picture of the source loads', () => {
      if (source.querySelector('img')) return;

      source.append(Object.defineProperty(document.createElement('img'), 'complete', { value: false }));
    }, () => {
      source.querySelector('img')!.remove();
    }],
    ['something covers the source', () => {
      topElement = document.body;
    }, () => {
      topElement = source;
    }],
    ['an animation runs', () => {
      animations = [{ ...RUNNING, effect: { getComputedTiming: () => ({ endTime: 300 }) } as AnimationEffect }];
    }, () => {
      animations = [];
    }],
    ['the app is in a transition', () => {
      beginHeavyAnimation(150);
    }, () => undefined],
  ])('does not count the time while %s', async (_, disturb, settle) => {
    void rest.wait().then(onRest);
    for (let i = 0; i < 20; i++) {
      disturb();
      await jest.advanceTimersByTimeAsync(100);
    }
    expect(onRest).not.toHaveBeenCalled();

    settle();
    await jest.advanceTimersByTimeAsync(900);
    expect(onRest).toHaveBeenCalledTimes(1);
  });

  it('does not wait for an animation that never ends', async () => {
    animations = [{ ...RUNNING, effect: { getComputedTiming: () => ({ endTime: Infinity }) } as AnimationEffect }];
    void rest.wait().then(onRest);
    await jest.advanceTimersByTimeAsync(800);

    expect(onRest).toHaveBeenCalledTimes(1);
  });

  it('holds nobody once it is stopped', async () => {
    void rest.wait().then(onRest);
    rest.stop();
    void rest.wait().then(onRest);
    await Promise.resolve();

    expect(onRest).toHaveBeenCalledTimes(2);
  });
});
