import type { CarouselScroll } from './carouselScroll';

import { startCarouselScroll } from './carouselScroll';

jest.mock('../windowEnvironment', () => ({ REM: 16 }));

const CARD_STEP_PX = 308;
// A 300 px card in a 332 px viewport has a 16 px gutter on each side. The turned outer edge of a neighbour, 147.361 px
// from its centre and 135.572 px once shrunk to 0.92, peeks out by 8 px when the neighbour stands 22.428 px away, which
// is less than the 40 px minimum step.
const COVER_FLOW_VIEWPORT_WIDTH_PX = 332;
const COVER_FLOW_STEP_PX = 40;
const COVER_FLOW_NEIGHBOR_PX = 22.428058;
const COVER_FLOW_NEIGHBOR_SCALE = 0.92;
// The pose of a turned card, from `CATransform3D` for a 300 px tile: `m34` = -1/312.5, a pivot 180 px away
const COVER_FLOW_SIDE_MATRIX = [
  0.965925826, 0, 0.258819045, -0.000828221,
  0, 1, 0, 0,
  -0.258819045, 0, 0.965925826, -0.003090963,
  6.133351268, 0, -46.587428118, 1.14907977,
];
const WHEEL_GESTURE_IDLE_MS = 200;

// jsdom has no layout, so a case lists the elements drawn under the pointer itself
const elementsFromPoint = jest.fn<Element[], [number, number]>();

document.elementsFromPoint = elementsFromPoint;

let root: HTMLDivElement;
let viewport: HTMLDivElement;
let carousel: CarouselScroll;
let isMoving: boolean;
let isCarouselMotionDisabled: boolean;
const onSettle = jest.fn();
const onSelectedChange = jest.fn();

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
  isMoving = false;
  onSettle.mockClear();
});

afterEach(async () => {
  carousel.stop();
  await jest.advanceTimersByTimeAsync(50);
  root.remove();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function startCarousel(accountIds: string[], isMotionDisabled = false, isCoverFlow = false) {
  isCarouselMotionDisabled = isMotionDisabled;
  root = document.createElement('div');
  viewport = document.createElement('div');

  const track = document.createElement('div');

  accountIds.forEach(() => {
    const item = document.createElement('div');
    const pose = document.createElement('div');
    const face = document.createElement('div');

    item.setAttribute('data-card-carousel-item', '');
    pose.setAttribute('data-card-carousel-pose', '');
    face.setAttribute('data-card-face', '');
    pose.append(face);
    item.append(pose);
    track.append(item);

    if (isCoverFlow) {
      const veil = document.createElement('div');

      veil.setAttribute('data-card-carousel-veil', '');
      pose.append(veil);
    }
  });

  viewport.append(track);
  root.append(viewport);
  document.body.append(root);

  carousel = startCarouselScroll({
    root,
    viewport,
    snapDisabledClassName: 'snapDisabled',
    isCoverFlow,
    getAccountIds: () => accountIds,
    getStartAccountId: () => accountIds[0],
    getIsMotionDisabled: () => isCarouselMotionDisabled,
    onSelectedChange,
    onMovingChange: (value) => {
      isMoving = value;
    },
    onSettle,
    onCardWidthChange: jest.fn(),
  });

  onSettle.mockClear();
  onSelectedChange.mockClear();
}

function getPoseTransforms() {
  return Array.from(viewport.querySelectorAll<HTMLElement>('[data-card-carousel-pose]'), ({ style }) => {
    const [, shift, scale, matrix] = style.transform
      .match(/^translateX\((\S+)px\) scale\((\S+)\)(?: matrix3d\(([^)]+)\))?$/) ?? [];

    return { shift: Number(shift), scale: Number(scale), matrix: matrix?.split(',').map(Number) };
  });
}

function getVeils() {
  return Array.from(viewport.querySelectorAll<HTMLElement>('[data-card-carousel-veil]'), ({ style }) => style.opacity);
}

function dispatchTouch(type: string, touches: unknown[], target: EventTarget = viewport) {
  const event = new Event(type, { bubbles: true });

  Object.assign(event, { touches });
  target.dispatchEvent(event);
}

function dispatchFingerTouch(type: string, clientX: number, clientY = 0) {
  dispatchTouch(type, [{ identifier: 0, clientX, clientY }]);
}

function clickCard(index: number) {
  const click = new MouseEvent('click', { bubbles: true, cancelable: true });

  viewport.querySelectorAll('[data-card-face]')[index].dispatchEvent(click);

  return click;
}

function addArtwork(itemIndex: number) {
  const image = document.createElement('img');
  let finishDecoding!: NoneToVoidFunction;

  image.decode = () => new Promise<void>((resolve) => {
    finishDecoding = resolve;
  });
  viewport.querySelectorAll('[data-card-carousel-pose]')[itemIndex].append(image);

  return () => finishDecoding();
}

function scrollViewport(left: number) {
  viewport.scrollLeft = left;
  viewport.dispatchEvent(new Event('scroll'));
}

// Trackpads send a wheel packet about every frame
const PACKET_INTERVAL_MS = 16;

function dispatchWheel(init: WheelEventInit) {
  const event = new WheelEvent('wheel', { cancelable: true, ...init });

  viewport.dispatchEvent(event);

  return event;
}

describe('touch', () => {
  it('keeps native scrolling after pointercancel while the finger is still down', async () => {
    startCarousel(['first', 'second']);
    dispatchTouch('touchstart', [{}]);
    scrollViewport(170);

    const cancel = new Event('pointercancel', { bubbles: true });

    Object.assign(cancel, { pointerId: 1, pointerType: 'touch' });
    viewport.dispatchEvent(cancel);
    await jest.advanceTimersByTimeAsync(300);

    expect(viewport.scrollLeft).toBe(170);
    expect(isMoving).toBe(true);
    expect(onSettle).not.toHaveBeenCalled();
  });

  it('lets native momentum finish and settles on scrollend, without a second snap', async () => {
    startCarousel(['first', 'second']);
    dispatchTouch('touchstart', [{}]);
    scrollViewport(170);
    dispatchTouch('touchend', [], window);
    await jest.advanceTimersByTimeAsync(60);
    scrollViewport(270);
    await jest.advanceTimersByTimeAsync(60);

    expect(viewport.scrollLeft).toBe(270);
    expect(onSettle).not.toHaveBeenCalled();

    scrollViewport(CARD_STEP_PX - 0.2);
    viewport.dispatchEvent(new Event('scrollend'));
    await jest.advanceTimersByTimeAsync(50);

    expect(viewport.scrollLeft).toBe(CARD_STEP_PX - 0.2);
    expect(isMoving).toBe(false);
    expect(onSettle).toHaveBeenCalledTimes(1);
    expect(onSettle).toHaveBeenCalledWith('second');
  });

  it('settles immediately after the last card returns from native overscroll', async () => {
    startCarousel(['first', 'second']);
    dispatchTouch('touchstart', [{}]);
    scrollViewport(270);
    dispatchTouch('touchend', [], window);
    scrollViewport(330);

    expect(isMoving).toBe(true);
    expect(onSettle).not.toHaveBeenCalled();

    scrollViewport(CARD_STEP_PX);

    expect(isMoving).toBe(false);
    expect(onSettle).toHaveBeenCalledWith('second');

    dispatchWheel({ deltaX: 5 });

    expect(isMoving).toBe(false);

    await jest.advanceTimersByTimeAsync(150);

    expect(onSettle).toHaveBeenCalledTimes(1);
  });

  it('keeps the edge under the finger until the touch ends', () => {
    startCarousel(['first', 'second']);
    dispatchTouch('touchstart', [{}]);
    scrollViewport(CARD_STEP_PX);

    expect(isMoving).toBe(true);
    expect(onSettle).not.toHaveBeenCalled();

    dispatchTouch('touchend', [], window);

    expect(isMoving).toBe(false);
    expect(onSettle).toHaveBeenCalledTimes(1);
  });
});

describe('wheel', () => {
  it('consumes a trackpad packet that crosses the boundary before native rubber-banding can start', () => {
    startCarousel(['first', 'second']);
    scrollViewport(270);

    expect(dispatchWheel({ deltaX: 150 }).defaultPrevented).toBe(true);
    expect(viewport.scrollLeft).toBe(CARD_STEP_PX);
    expect(isMoving).toBe(false);
    expect(onSettle).toHaveBeenCalledWith('second');

    for (let i = 0; i < 5; i++) {
      expect(dispatchWheel({ deltaX: 30 }).defaultPrevented).toBe(true);
      expect(viewport.scrollLeft).toBe(CARD_STEP_PX);
    }

    dispatchWheel({ deltaX: -500 });

    expect(viewport.scrollLeft).toBe(0);
  });

  it('preserves trackpad delta and momentum within the carousel bounds', () => {
    startCarousel(['first', 'second']);
    dispatchWheel({ deltaX: 70 });
    dispatchWheel({ deltaX: 35 });

    expect(viewport.scrollLeft).toBe(105);
    expect(isMoving).toBe(true);
  });

  it('moves one card per trackpad flick', async () => {
    startCarousel(['first', 'second', 'third', 'fourth']);
    dispatchWheel({ deltaX: 1000 });

    expect(viewport.scrollLeft).toBe(CARD_STEP_PX);

    await jest.advanceTimersByTimeAsync(50);

    expect(onSettle).toHaveBeenCalledWith('second');

    dispatchWheel({ deltaX: 200 });

    expect(viewport.scrollLeft).toBe(CARD_STEP_PX);

    await jest.advanceTimersByTimeAsync(WHEEL_GESTURE_IDLE_MS);
    dispatchWheel({ deltaX: 200 });

    expect(viewport.scrollLeft).toBe(CARD_STEP_PX + 200);
  });

  it('moves on to the next card on a trackpad swipe that starts before the momentum of the last one ends', async () => {
    startCarousel(['first', 'second', 'third', 'fourth']);
    dispatchWheel({ deltaX: 1000 });

    for (const momentum of [300, 250, 200, 150, 100, 70, 50, 35, 25, 15]) {
      await jest.advanceTimersByTimeAsync(PACKET_INTERVAL_MS);
      dispatchWheel({ deltaX: momentum });
    }

    expect(onSettle).toHaveBeenCalledWith('second');
    expect(viewport.scrollLeft).toBe(CARD_STEP_PX);

    for (const swipe of [10, 25, 60]) {
      await jest.advanceTimersByTimeAsync(PACKET_INTERVAL_MS);
      dispatchWheel({ deltaX: swipe });
    }

    expect(viewport.scrollLeft).toBe(CARD_STEP_PX + 60);
  });

  it('keeps a trackpad swipe on the next card while it presses on after reaching it', async () => {
    startCarousel(['first', 'second', 'third', 'fourth']);
    dispatchWheel({ deltaX: 1000 });

    // A finger slows down for a moment and speeds up again within one swipe
    for (const swipe of [400, 300, 350, 420, 500, 300, 200, 260, 330, 400]) {
      await jest.advanceTimersByTimeAsync(PACKET_INTERVAL_MS);
      dispatchWheel({ deltaX: swipe });
    }

    expect(viewport.scrollLeft).toBe(CARD_STEP_PX);
  });

  it('keeps the next card while its momentum fades and flickers', async () => {
    startCarousel(['first', 'second', 'third', 'fourth']);
    dispatchWheel({ deltaX: 1000 });

    for (const momentum of [300, 200, 150, 100, 110, 80, 60, 64, 40, 20, 10, 5, 6, 3]) {
      await jest.advanceTimersByTimeAsync(PACKET_INTERVAL_MS);
      dispatchWheel({ deltaX: momentum });
    }

    expect(viewport.scrollLeft).toBe(CARD_STEP_PX);
  });

  it('leaves a vertical wheel to the page', () => {
    startCarousel(['first', 'second']);

    const event = dispatchWheel({ deltaX: 2, deltaY: 120 });

    expect(event.defaultPrevented).toBe(false);
    expect(viewport.scrollLeft).toBe(0);
    expect(isMoving).toBe(false);
  });
});

describe('mouse', () => {
  it('limits a drag to the neighbouring cards', () => {
    startCarousel(['first', 'second', 'third', 'fourth']);
    carousel.alignTo('third');
    carousel.startMouseDrag();
    carousel.moveMouseDrag(-1000);

    expect(viewport.scrollLeft).toBe(3 * CARD_STEP_PX);

    carousel.moveMouseDrag(1000);

    expect(viewport.scrollLeft).toBe(CARD_STEP_PX);
  });

  it('does not take the card away from a drag', async () => {
    startCarousel(['first', 'second', 'third']);
    carousel.startMouseDrag();
    carousel.moveMouseDrag(-100);
    viewport.dispatchEvent(new Event('scroll'));
    await jest.advanceTimersByTimeAsync(300);

    expect(viewport.scrollLeft).toBe(100);
    expect(onSettle).not.toHaveBeenCalled();
  });

  it('settles on the card under a released drag', () => {
    startCarousel(['first', 'second', 'third']);
    carousel.startMouseDrag();
    carousel.moveMouseDrag(-CARD_STEP_PX);

    expect(isMoving).toBe(true);

    carousel.finishMouseDrag(0);

    expect(isMoving).toBe(false);
    expect(onSettle).toHaveBeenCalledWith('second');
  });

  it.each([
    ['turns the card after a fast release', -1, 'second'],
    ['returns to the card after a slow release', -0.1, 'first'],
  ])('%s', async (_, pointerVelocity, settledId) => {
    startCarousel(['first', 'second', 'third']);
    carousel.startMouseDrag();
    carousel.moveMouseDrag(-CARD_STEP_PX / 4);
    carousel.finishMouseDrag(pointerVelocity);
    await jest.advanceTimersByTimeAsync(1000);

    expect(onSettle).toHaveBeenLastCalledWith(settledId);
  });
});

describe('alignment with the current account', () => {
  it('jumps to a card outside the mounted window without animation', () => {
    startCarousel(['first', 'second', 'third', 'fourth', 'fifth']);
    carousel.alignTo('fifth');

    expect(viewport.scrollLeft).toBe(4 * CARD_STEP_PX);
    expect(isMoving).toBe(false);
    expect(onSettle).toHaveBeenCalledWith('fifth');
  });

  it('waits for the artwork of a far card before jumping to it', async () => {
    startCarousel(['first', 'second', 'third', 'fourth', 'fifth']);

    const finishDecoding = addArtwork(4);

    carousel.alignTo('fifth');
    await jest.advanceTimersByTimeAsync(100);

    expect(viewport.scrollLeft).toBe(0);

    finishDecoding();
    await jest.advanceTimersByTimeAsync(50);

    expect(viewport.scrollLeft).toBe(4 * CARD_STEP_PX);
    expect(onSettle).toHaveBeenCalledWith('fifth');
  });

  it('jumps anyway when the artwork takes too long', async () => {
    startCarousel(['first', 'second', 'third', 'fourth', 'fifth']);
    addArtwork(4);
    carousel.alignTo('fifth');
    await jest.advanceTimersByTimeAsync(450);

    expect(viewport.scrollLeft).toBe(4 * CARD_STEP_PX);
  });

  it('drops a pending jump when another account is aligned', async () => {
    startCarousel(['first', 'second', 'third', 'fourth', 'fifth']);

    const finishDecoding = addArtwork(4);

    carousel.alignTo('fifth');
    carousel.alignTo('first');
    finishDecoding();
    await jest.advanceTimersByTimeAsync(50);

    expect(viewport.scrollLeft).toBe(0);
  });

  it('drops a pending jump when the user turns to another card', async () => {
    startCarousel(['first', 'second', 'third', 'fourth', 'fifth']);

    const finishDecoding = addArtwork(4);

    carousel.alignTo('fifth');
    dispatchTouch('touchstart', [{}]);
    scrollViewport(CARD_STEP_PX);
    dispatchTouch('touchend', [], window);
    await jest.advanceTimersByTimeAsync(200);
    finishDecoding();
    await jest.advanceTimersByTimeAsync(50);

    expect(viewport.scrollLeft).toBe(CARD_STEP_PX);
    expect(onSettle).toHaveBeenLastCalledWith('second');
  });

  it('animates to a neighbouring card', async () => {
    startCarousel(['first', 'second', 'third']);
    carousel.alignTo('second');

    expect(isMoving).toBe(true);

    await jest.advanceTimersByTimeAsync(500);

    expect(viewport.scrollLeft).toBe(CARD_STEP_PX);
    expect(isMoving).toBe(false);
  });

  it('keeps following a resting finger after the account changes outside the carousel', async () => {
    startCarousel(['first', 'second', 'third', 'fourth', 'fifth']);
    dispatchTouch('touchstart', [{}]);
    carousel.alignTo('fifth');
    scrollViewport(4 * CARD_STEP_PX - 100);
    await jest.advanceTimersByTimeAsync(300);

    expect(viewport.scrollLeft).toBe(4 * CARD_STEP_PX - 100);
    expect(onSettle).not.toHaveBeenCalled();
  });

  it('settles an external instant jump when a stationary finger releases', async () => {
    startCarousel(['first', 'second', 'third', 'fourth', 'fifth']);
    dispatchTouch('touchstart', [{}]);
    carousel.alignTo('fifth');
    viewport.dispatchEvent(new Event('scroll'));
    dispatchTouch('touchend', [], window);
    viewport.dispatchEvent(new Event('scrollend'));
    await jest.advanceTimersByTimeAsync(500);

    expect(viewport.scrollLeft).toBe(4 * CARD_STEP_PX);
    expect(onSettle).toHaveBeenCalledWith('fifth');
  });

  it('settles on the aligned card while the viewport is hidden', async () => {
    startCarousel(['first', 'second', 'third']);
    // A viewport under `display: none` has no width and reads its scroll position as zero
    jest.spyOn(viewport, 'clientWidth', 'get').mockReturnValue(0);
    jest.spyOn(viewport, 'scrollLeft', 'get').mockReturnValue(0);
    carousel.alignTo('second');
    await jest.advanceTimersByTimeAsync(500);

    expect(onSettle).toHaveBeenLastCalledWith('second');
  });

  it('keeps the selected card when the hidden viewport reports a scroll', async () => {
    startCarousel(['first', 'second', 'third']);
    carousel.alignTo('second');
    await jest.advanceTimersByTimeAsync(500);
    jest.spyOn(viewport, 'clientWidth', 'get').mockReturnValue(0);
    jest.spyOn(viewport, 'scrollLeft', 'get').mockReturnValue(0);
    viewport.dispatchEvent(new Event('scroll'));
    await jest.advanceTimersByTimeAsync(500);

    expect(onSettle).toHaveBeenLastCalledWith('second');
  });

  it('does not report the cards it passes while following the current account', async () => {
    startCarousel(['first', 'second', 'third']);
    carousel.alignTo('second');
    await jest.advanceTimersByTimeAsync(500);

    expect(onSelectedChange).not.toHaveBeenCalled();
    expect(onSettle).toHaveBeenLastCalledWith('second');
  });

  it('does not take the card away from the finger', () => {
    startCarousel(['first', 'second', 'third']);
    dispatchTouch('touchstart', [{}]);
    scrollViewport(100);
    carousel.alignTo('third');

    expect(viewport.scrollLeft).toBe(100);
  });
});

it('changes the card order only when the nearest card changes', () => {
  startCarousel(['first', 'second', 'third']);

  const items = Array.from(viewport.querySelectorAll<HTMLElement>('[data-card-carousel-item]'));
  const setZIndex = jest.spyOn(items[0].style, 'zIndex', 'set');

  dispatchTouch('touchstart', [{}]);
  scrollViewport(50);
  scrollViewport(100);

  expect(setZIndex).not.toHaveBeenCalled();

  scrollViewport(200);

  expect(setZIndex).toHaveBeenCalledTimes(1);
  expect(Number(items[1].style.zIndex)).toBeGreaterThan(Number(items[0].style.zIndex));
});

it('restores snapping when it stops in the middle of a movement', async () => {
  startCarousel(['first', 'second']);
  dispatchWheel({ deltaX: 70 });

  expect(viewport.classList.contains('snapDisabled')).toBe(true);

  carousel.stop();
  await jest.advanceTimersByTimeAsync(50);

  expect(viewport.classList.contains('snapDisabled')).toBe(false);
});

it('poses only the cards near the viewport', () => {
  startCarousel(['first', 'second', 'third', 'fourth', 'fifth', 'sixth']);

  const poses = Array.from(viewport.querySelectorAll<HTMLElement>('[data-card-carousel-pose]'));

  expect(poses[0].style.transform).not.toBe('');
  expect(poses[1].style.transform).not.toBe('');
  expect(poses[2].style.transform).toBe('');
  expect(poses[5].style.transform).toBe('');
});

describe('cover flow', () => {
  function mockViewportWidth(viewportWidth: number) {
    jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this === viewport ? viewportWidth : 300;
    });
  }

  beforeEach(() => mockViewportWidth(COVER_FLOW_VIEWPORT_WIDTH_PX));

  it('turns to the next card after half of the minimum step', () => {
    startCarousel(['first', 'second', 'third'], false, true);
    dispatchFingerTouch('touchstart', 200);
    dispatchFingerTouch('touchmove', 188);
    dispatchFingerTouch('touchmove', 169);

    expect(viewport.scrollLeft).toBe(19);
    expect(onSelectedChange).not.toHaveBeenCalled();
    expect(viewport.style.getPropertyValue('--carousel-slot-width')).toBe(`${COVER_FLOW_STEP_PX}px`);

    dispatchFingerTouch('touchmove', 167);

    expect(onSelectedChange).toHaveBeenLastCalledWith('second');
  });

  it('keeps a finger drag within one card of the settled card', () => {
    startCarousel(['first', 'second', 'third', 'fourth'], false, true);
    dispatchFingerTouch('touchstart', 300);
    dispatchFingerTouch('touchmove', 280);
    dispatchFingerTouch('touchmove', 100);

    expect(viewport.scrollLeft).toBe(COVER_FLOW_STEP_PX);
    expect(onSelectedChange).toHaveBeenLastCalledWith('second');
    expect(onSelectedChange).not.toHaveBeenCalledWith('third');
  });

  it('settles on the card nearest to where the finger lifts', async () => {
    startCarousel(['first', 'second', 'third'], false, true);
    dispatchFingerTouch('touchstart', 300);
    dispatchFingerTouch('touchmove', 280);
    dispatchFingerTouch('touchmove', 250);
    await jest.advanceTimersByTimeAsync(200);
    dispatchTouch('touchend', [], window);
    await jest.advanceTimersByTimeAsync(500);

    expect(viewport.scrollLeft).toBe(COVER_FLOW_STEP_PX);
    expect(isMoving).toBe(false);
    expect(onSettle).toHaveBeenLastCalledWith('second');
  });

  it('turns the card after a quick flick of the finger', async () => {
    startCarousel(['first', 'second', 'third'], false, true);
    dispatchFingerTouch('touchstart', 300);
    dispatchFingerTouch('touchmove', 280);
    await jest.advanceTimersByTimeAsync(16);
    dispatchFingerTouch('touchmove', 270);
    dispatchTouch('touchend', [], window);
    await jest.advanceTimersByTimeAsync(500);

    expect(viewport.scrollLeft).toBe(COVER_FLOW_STEP_PX);
    expect(onSettle).toHaveBeenLastCalledWith('second');
  });

  it('returns to the card when the finger slows down before the release', async () => {
    startCarousel(['first', 'second', 'third'], false, true);
    dispatchFingerTouch('touchstart', 300);
    dispatchFingerTouch('touchmove', 288);
    dispatchFingerTouch('touchmove', 280);
    await jest.advanceTimersByTimeAsync(150);
    dispatchFingerTouch('touchmove', 278);
    dispatchTouch('touchend', [], window);
    await jest.advanceTimersByTimeAsync(500);

    expect(viewport.scrollLeft).toBe(0);
    expect(onSettle).toHaveBeenLastCalledWith('first');
  });

  it('turns the card after a swipe with a single move', async () => {
    startCarousel(['first', 'second', 'third'], false, true);
    dispatchFingerTouch('touchstart', 300);
    await jest.advanceTimersByTimeAsync(16);
    dispatchFingerTouch('touchmove', 230);
    dispatchTouch('touchend', [], window);
    await jest.advanceTimersByTimeAsync(500);

    expect(viewport.scrollLeft).toBe(COVER_FLOW_STEP_PX);
    expect(onSettle).toHaveBeenLastCalledWith('second');
  });

  it('drags from where a far jump under the resting finger has left the cards', async () => {
    startCarousel(['first', 'second', 'third', 'fourth', 'fifth', 'sixth'], false, true);

    const finishDecoding = addArtwork(4);

    carousel.alignTo('fifth');
    dispatchFingerTouch('touchstart', 300);
    finishDecoding();
    await jest.advanceTimersByTimeAsync(50);
    dispatchFingerTouch('touchmove', 230);

    expect(viewport.scrollLeft).toBe(5 * COVER_FLOW_STEP_PX);
    expect(onSelectedChange).toHaveBeenLastCalledWith('sixth');
  });

  it('follows only the finger that started the gesture', () => {
    const firstFinger = { identifier: 1, clientX: 240, clientY: 0 };
    const secondFinger = { identifier: 2, clientX: 110, clientY: 0 };

    startCarousel(['first', 'second', 'third'], false, true);
    dispatchTouch('touchstart', [firstFinger]);
    dispatchTouch('touchstart', [firstFinger, secondFinger]);
    dispatchTouch('touchend', [secondFinger], window);
    dispatchTouch('touchmove', [{ ...secondFinger, clientX: 109 }]);

    expect(viewport.scrollLeft).toBe(0);
    expect(onSelectedChange).not.toHaveBeenCalled();
  });

  it('leaves a vertical swipe to the page', () => {
    startCarousel(['first', 'second'], false, true);
    dispatchFingerTouch('touchstart', 300, 100);
    dispatchFingerTouch('touchmove', 295, 140);
    dispatchFingerTouch('touchmove', 200, 160);

    expect(viewport.scrollLeft).toBe(0);
    expect(isMoving).toBe(false);
  });

  it('steps by the distance to a neighbour, which then follows the pointer, when it exceeds the minimum', () => {
    mockViewportWidth(500);
    startCarousel(['first', 'second'], false, true);

    // 100 px of room on each side: the shrunk neighbour peeks out by 50 px from 64.428 px away
    expect(Number.parseFloat(viewport.style.getPropertyValue('--carousel-slot-width'))).toBeCloseTo(64.428058, 5);
    expect(getPoseTransforms()[1].shift).toBeCloseTo(0, 6);
  });

  it('shifts and turns the cards, with the farther ones right behind the neighbours', () => {
    startCarousel(['first', 'second', 'third', 'fourth', 'fifth'], false, true);
    carousel.alignTo('third');

    const [farLeft, left, center, right, farRight] = getPoseTransforms();

    expect(center.shift).toBeCloseTo(0, 6);
    expect(center.scale).toBe(1);
    expect(center.matrix[0]).toBeCloseTo(1, 9);
    [farLeft, left, right, farRight].forEach(({ scale }) => expect(scale).toBeCloseTo(COVER_FLOW_NEIGHBOR_SCALE, 9));
    // Each card stands a step from the next one in the strip and is moved to the neighbour's place
    expect(right.shift).toBeCloseTo(COVER_FLOW_NEIGHBOR_PX - COVER_FLOW_STEP_PX, 5);
    expect(farRight.shift).toBeCloseTo(COVER_FLOW_NEIGHBOR_PX - 2 * COVER_FLOW_STEP_PX, 5);
    expect(left.shift).toBeCloseTo(COVER_FLOW_STEP_PX - COVER_FLOW_NEIGHBOR_PX, 5);
    expect(farLeft.shift).toBeCloseTo(2 * COVER_FLOW_STEP_PX - COVER_FLOW_NEIGHBOR_PX, 5);
    [right, farRight].forEach(({ matrix }) => {
      matrix.forEach((value, index) => expect(value).toBeCloseTo(COVER_FLOW_SIDE_MATRIX[index], 6));
    });
    expect(left.matrix[2]).toBeCloseTo(-0.258819045, 6);
    expect(left.matrix[12]).toBeCloseTo(-6.133351268, 6);
  });

  it('veils the neighbours by half and the cards behind them fully', () => {
    startCarousel(['first', 'second', 'third', 'fourth', 'fifth'], false, true);
    carousel.alignTo('third');

    expect(getVeils()).toEqual(['1', '0.5', '0', '0.5', '1']);
  });

  it('lifts the veil from a card as it comes to the centre', () => {
    startCarousel(['first', 'second', 'third'], false, true);
    dispatchTouch('touchstart', [{}]);
    scrollViewport(COVER_FLOW_STEP_PX / 2);

    expect(getVeils()).toEqual(['0.25', '0.25', '0.75']);
  });

  it('keeps the shift without the turn when motion is disabled', () => {
    startCarousel(['first', 'second'], true, true);

    const [, next] = getPoseTransforms();

    expect(next).toEqual({
      shift: expect.closeTo(COVER_FLOW_NEIGHBOR_PX - COVER_FLOW_STEP_PX, 5),
      scale: COVER_FLOW_NEIGHBOR_SCALE,
      matrix: undefined,
    });
    expect(getVeils()[1]).toBe('0.5');
  });

  it('stacks the cards from the centre outwards', () => {
    startCarousel(['first', 'second', 'third', 'fourth', 'fifth'], false, true);
    carousel.alignTo('third');

    const zIndexes = Array.from(viewport.querySelectorAll<HTMLElement>('[data-card-carousel-item]'), ({ style }) => (
      Number(style.zIndex)
    ));

    expect(zIndexes[2]).toBeGreaterThan(zIndexes[1]);
    expect(zIndexes[1]).toBeGreaterThan(zIndexes[0]);
    expect(zIndexes[2]).toBeGreaterThan(zIndexes[3]);
    expect(zIndexes[3]).toBeGreaterThan(zIndexes[4]);
  });

  it('animates to a neighbouring card that the user picks', async () => {
    startCarousel(['first', 'second', 'third'], false, true);

    const click = clickCard(1);

    expect(click.defaultPrevented).toBe(true);
    expect(isMoving).toBe(true);

    await jest.advanceTimersByTimeAsync(500);

    expect(viewport.scrollLeft).toBe(COVER_FLOW_STEP_PX);
    expect(isMoving).toBe(false);
    expect(onSelectedChange).toHaveBeenLastCalledWith('second');
    expect(onSettle).toHaveBeenLastCalledWith('second');
  });

  it('ignores a card picked while the cards move', async () => {
    startCarousel(['first', 'second', 'third'], false, true);
    carousel.alignTo('second');
    await jest.advanceTimersByTimeAsync(500);
    onSettle.mockClear();
    clickCard(2);

    const click = clickCard(0);

    await jest.advanceTimersByTimeAsync(500);

    expect(click.defaultPrevented).toBe(true);
    expect(viewport.scrollLeft).toBe(2 * COVER_FLOW_STEP_PX);
    expect(onSettle).toHaveBeenCalledTimes(1);
    expect(onSettle).toHaveBeenLastCalledWith('third');
  });

  it('ignores a picked card farther than a neighbour', async () => {
    startCarousel(['first', 'second', 'third'], false, true);

    const click = clickCard(2);

    await jest.advanceTimersByTimeAsync(500);

    expect(click.defaultPrevented).toBe(true);
    expect(viewport.scrollLeft).toBe(0);
    expect(isMoving).toBe(false);
    expect(onSettle).not.toHaveBeenCalled();
  });

  it('leaves a card picked under the finger to the finger', async () => {
    startCarousel(['first', 'second', 'third'], false, true);
    dispatchTouch('touchstart', [{}]);
    clickCard(1);
    await jest.advanceTimersByTimeAsync(500);

    expect(viewport.scrollLeft).toBe(0);
    expect(isMoving).toBe(false);
  });

  it('turns to the neighbour that the tilted shown card uncovers under the pointer', async () => {
    startCarousel(['first', 'second', 'third'], false, true);

    const shownPose = viewport.querySelector('[data-card-carousel-pose]')!;
    const nextFace = viewport.querySelectorAll('[data-card-face]')[1];
    const click = new MouseEvent('click', {
      bubbles: true, cancelable: true, clientX: 310, clientY: 20,
    });

    // The face of the shown card has turned away from the pointer, while its pose stays where it was
    elementsFromPoint.mockImplementation((x, y) => (x === 310 && y === 20 ? [shownPose, nextFace, viewport] : []));
    shownPose.dispatchEvent(click);
    await jest.advanceTimersByTimeAsync(500);

    expect(click.defaultPrevented).toBe(true);
    expect(onSettle).toHaveBeenLastCalledWith('second');
  });

  it('leaves a click to the shown card where its tilt uncovers no card', async () => {
    startCarousel(['first', 'second', 'third'], false, true);

    const shownPose = viewport.querySelector('[data-card-carousel-pose]')!;
    const click = new MouseEvent('click', {
      bubbles: true, cancelable: true, clientX: 310, clientY: 2,
    });

    elementsFromPoint.mockImplementation((x, y) => (x === 310 && y === 2 ? [shownPose, viewport] : []));
    shownPose.dispatchEvent(click);
    await jest.advanceTimersByTimeAsync(500);

    expect(click.defaultPrevented).toBe(false);
    expect(viewport.scrollLeft).toBe(0);
    expect(onSettle).not.toHaveBeenCalled();
  });

  it('turns the cards slower than the mouse moves', () => {
    startCarousel(['first', 'second', 'third'], false, true);
    carousel.startMouseDrag();
    // 60 px of the pointer move the cards by 18 px, short of half the 40 px step
    carousel.moveMouseDrag(-60);

    expect(viewport.scrollLeft).toBeCloseTo(18, 6);
    expect(onSelectedChange).not.toHaveBeenCalled();

    // 70 px move them by 21 px
    carousel.moveMouseDrag(-70);

    expect(onSelectedChange).toHaveBeenLastCalledWith('second');
  });

  it.each([
    ['turns the card after a quick flick of the mouse', -2, 'second'],
    ['returns to the card after a mouse release that a finger would flick', -0.6, 'first'],
  ])('%s', async (_, pointerVelocity, settledId) => {
    startCarousel(['first', 'second', 'third'], false, true);
    carousel.startMouseDrag();
    carousel.moveMouseDrag(-20);
    carousel.finishMouseDrag(pointerVelocity);
    await jest.advanceTimersByTimeAsync(1000);

    expect(onSettle).toHaveBeenLastCalledWith(settledId);
  });

  it('lands the cards softer after a mouse drag than after a finger', async () => {
    startCarousel(['first', 'second', 'third'], false, true);
    // Both leave the cards a quarter of the step from the card they land on, and rest before the release
    dispatchFingerTouch('touchstart', 300);
    dispatchFingerTouch('touchmove', 258);
    await jest.advanceTimersByTimeAsync(200);
    dispatchTouch('touchend', [], window);
    await jest.advanceTimersByTimeAsync(200);

    expect(viewport.scrollLeft).toBe(COVER_FLOW_STEP_PX);
    expect(isMoving).toBe(false);

    carousel.startMouseDrag();
    carousel.moveMouseDrag(100);
    await jest.advanceTimersByTimeAsync(200);
    carousel.finishMouseDrag(0);
    await jest.advanceTimersByTimeAsync(200);

    expect(isMoving).toBe(true);

    await jest.advanceTimersByTimeAsync(300);

    expect(viewport.scrollLeft).toBe(0);
    expect(isMoving).toBe(false);
  });

  it('poses the cards that a gesture can bring out', () => {
    startCarousel(['first', 'second', 'third', 'fourth', 'fifth', 'sixth'], false, true);

    const poses = Array.from(viewport.querySelectorAll<HTMLElement>('[data-card-carousel-pose]'));

    expect(poses[2].style.transform).not.toBe('');
    expect(poses[3].style.transform).toBe('');
  });

  it('hides the cards that a far jump leaves behind', () => {
    startCarousel(['first', 'second', 'third', 'fourth', 'fifth', 'sixth'], false, true);
    carousel.alignTo('sixth');

    const poses = Array.from(viewport.querySelectorAll<HTMLElement>('[data-card-carousel-pose]'));

    expect(poses.map(({ style }) => Boolean(style.transform))).toEqual([false, false, false, true, true, true]);
  });

  it('turns the neighbours flat once motion turns off', () => {
    startCarousel(['first', 'second'], false, true);

    expect(getPoseTransforms()[1].matrix).toHaveLength(16);

    isCarouselMotionDisabled = true;
    carousel.repose();

    expect(getPoseTransforms()[1].matrix).toBeUndefined();
  });
});
