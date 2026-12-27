import type { PointerVelocityTracker } from './pointerVelocity';

import { forceMutation, requestMeasure, requestMutation } from '../lib/fasterdom/fasterdom';
import { SECOND } from './dateFormat';
import { stopEvent } from './domEvents';
import { clamp } from './math';
import { createPointerVelocityTracker } from './pointerVelocity';
import { createCarouselIdle, createCarouselSnap } from './snapCarouselMotion';

/** Items farther than this from the settled item are not mounted, unless the carousel is given another radius */
export const SNAP_CAROUSEL_WINDOW_RADIUS = 1;

const SAME_POSITION_DISTANCE_PX = 0.1;
// On a screen with a fractional pixel ratio the browser snaps a settled item to the nearest whole pixel of the screen
const REST_DISTANCE_PX = 1;
const EDGE_DISTANCE_PX = 0.5;
const SIZE_TOLERANCE_PX = 0.5;
const WHEEL_LINE_HEIGHT_PX = 16;
const MOMENTUM_IDLE_MS = 120;
const WHEEL_GESTURE_IDLE_MS = 120;
/** A packet of a new trackpad swipe is at least this long, which the last packets of momentum are not */
const WHEEL_NEW_SWIPE_MIN_PX = 3;
/** Momentum is told by this many fading packets in a row, which a finger still on the trackpad doesn't make */
const WHEEL_MOMENTUM_PACKETS = 4;
/** The next swipe can't begin sooner after the item is reached */
const WHEEL_NEW_SWIPE_DELAY_MS = 150;
const MAX_FRAME_SECONDS = 1 / 60;
const MIN_FLICK_VELOCITY_PX_PER_MS = 0.3;
/** The items land after a mouse drag at about the speed the drag gave them, without being pulled into place */
const MOUSE_SNAP_FREQUENCY = 20;
const FINGER_DRAG_THRESHOLD_PX = 12;
// A gesture or an animated snap moves at most one item away from the settled item, so it never reaches an unmounted
// item
const GESTURE_RADIUS = 1;

/**
 * What is moving the viewport now. A spring and wheel packets have no input of their own.
 * `momentum` means the finger is off the screen and the browser finishes the native scroll.
 */
type SnapCarouselInput = 'none' | 'finger' | 'momentum' | 'mouse';

interface FingerDrag {
  touchId: number;
  startX: number;
  startY: number;
  startLeft: number;
  isDragging: boolean;
  velocityTracker: PointerVelocityTracker;
}

interface SnapCarouselLayout {
  /** The distance between neighbouring items */
  step: number;
  /** Any other sizes the poses depend on, whose change lays the items out again as a new step does */
  sizes?: number[];
}

interface SnapCarouselOptions {
  /** A horizontal scroller that snaps to its items */
  viewport: HTMLElement;
  snapDisabledClassName: string;
  /** What the layout depends on besides the viewport */
  resizeTargets?: HTMLElement[];
  /** Elements laid over the viewport, whose sideways wheel moves the items too */
  wheelTargets?: HTMLElement[];
  /** Items farther than this from the settled item are not mounted, so a selection beyond it jumps there */
  windowRadius?: number;
  /** How far the items move per pixel of a mouse drag */
  mouseDragGain?: number;
  /**
   * The carousel follows a sideways finger itself, for a viewport that leaves only vertical panning to the browser, as
   * under `touch-action: pan-y`
   */
  hasOwnTouchDrag?: boolean;
  getIds: () => string[];
  getStartId: () => string;
  getIsMotionDisabled: () => boolean;
  /** Reads the layout in the measure phase */
  measureLayout: () => SnapCarouselLayout;
  /** Runs on each resize once the layout is measured, before any write of the carousel's own */
  onResize?: NoneToVoidFunction;
  /** Runs when the layout changes, before the viewport scrolls to the selected item */
  onLayoutChange?: (step: number) => void;
  /** Draws the items at a position counted in items from the first, writing through `forceMutation` */
  onPose: (position: number, nearestIndex: number) => void;
  /** A jump to a far item waits for this, so the old item stays until the new one can be painted */
  getFarJumpWait?: (index: number) => Promise<unknown> | undefined;
  /** The index of the item a click landed on, or -1. A click on a neighbour brings it in. */
  getClickedIndex?: (e: MouseEvent) => number;
  onSelectedChange: (id: string) => void;
  onMovingChange: (isMoving: boolean) => void;
  onSettle: (id: string) => void;
}

export type SnapCarousel = ReturnType<typeof startSnapCarousel>;

/**
 * A native snapping scroller with one item per stop. Touch scrolls it natively, unless the carousel follows the finger
 * itself. A mouse drags it through `useDragScroll` with `startMouseDrag`, `moveMouseDrag` and `finishMouseDrag`, and
 * a horizontal wheel moves it one item per swipe.
 */
export function startSnapCarousel({
  viewport,
  snapDisabledClassName,
  resizeTargets = [],
  wheelTargets = [],
  windowRadius = SNAP_CAROUSEL_WINDOW_RADIUS,
  mouseDragGain = 1,
  hasOwnTouchDrag,
  getIds,
  getStartId,
  getIsMotionDisabled,
  measureLayout,
  onResize,
  onLayoutChange,
  onPose,
  getFarJumpWait,
  getClickedIndex,
  onSelectedChange,
  onMovingChange,
  onSettle,
}: SnapCarouselOptions) {
  let input: SnapCarouselInput = 'none';
  let isMoving = false;
  let selectedId = getStartId();
  let step = 0;
  let sizes: number[] = [];
  let measuredViewportWidth = 0;
  let lastPosedLeft = NaN;
  let fingerDrag: FingerDrag | undefined;
  let mouseDragStartLeft = 0;
  let snap: ReturnType<typeof createCarouselSnap> | undefined;
  let snapFrame = 0;
  let lockedWheelDirection = 0;
  let wheelLockedAt = 0;
  let previousWheelSize = 0;
  let wheelFadeCount = 0;
  let wheelFadeCountBeforeRise = 0;
  let smallestFadedWheelSize = Infinity;
  let wheelRiseCount = 0;
  let jumpId: string | undefined;
  // The carousel follows an item chosen elsewhere, so an item it passes is not one the user chose, even when another
  // flow chooses another item on the way
  let isAligning = false;

  let centerIndex = Math.max(0, getIds().indexOf(selectedId));

  const snapAfterIdle = createCarouselIdle(() => {
    if (input === 'none') snapToId(selectedId);
  });
  const settleAfterMomentum = createCarouselIdle(() => {
    if (input === 'momentum') settleScroll();
  }, MOMENTUM_IDLE_MS);
  const finishWheelGesture = createCarouselIdle(() => {
    lockedWheelDirection = 0;
  }, WHEEL_GESTURE_IDLE_MS);
  const resizeObserver = new ResizeObserver(handleResize);

  function alignTo(id: string) {
    // A moving carousel is reconciled with the item when the movement ends
    if (isMoving) return false;

    jumpId = undefined;

    const index = getIds().indexOf(id);
    isAligning = index >= 0;
    const farJumpWait = index >= 0 && Math.abs(index - centerIndex) > windowRadius
      ? getFarJumpWait?.(index)
      : undefined;

    if (farJumpWait) {
      void jumpAfter(id, farJumpWait);
    } else {
      snapToId(id);
    }

    return true;
  }

  async function jumpAfter(id: string, wait: Promise<unknown>) {
    jumpId = id;

    await wait;

    requestMeasure(() => {
      if (jumpId !== id || isMoving) return;

      jumpId = undefined;
      snapToId(id, true);
    });
  }

  function stop() {
    jumpId = undefined;
    snapAfterIdle.cancel();
    settleAfterMomentum.cancel();
    finishWheelGesture.cancel();
    stopSnap();
    resizeObserver.disconnect();
    viewport.removeEventListener('scroll', handleScroll);
    viewport.removeEventListener('scrollend', handleScrollEnd);
    viewport.removeEventListener('touchstart', handleTouchStart);
    viewport.removeEventListener('touchmove', handleTouchMove);
    viewport.removeEventListener('click', handleClick, { capture: true });
    viewport.removeEventListener('dragstart', stopEvent);
    viewport.removeEventListener('wheel', handleWheel);
    wheelTargets.forEach((target) => target.removeEventListener('wheel', handleWheel));
    window.removeEventListener('touchend', handleTouchEnd);
    window.removeEventListener('touchcancel', handleTouchEnd);
    window.removeEventListener('blur', handleWindowBlur);

    // The viewport outlives this instance when the item list changes in the middle of a gesture
    requestMutation(() => {
      viewport.classList.remove(snapDisabledClassName);
    });
  }

  function handleScroll() {
    // The spring has already drawn this position, so its scroll event is only an echo
    if (snapFrame) return;
    if (getIsLayoutStale()) return;

    trackScrollPosition(viewport.scrollLeft);
  }

  function handleScrollEnd() {
    if (input === 'momentum') settleScroll();
  }

  function handleResize() {
    const { step: nextStep, sizes: nextSizes = [] } = measureLayout();
    const isLayoutChanged = Math.abs(step - nextStep) >= SIZE_TOLERANCE_PX
      || nextSizes.length !== sizes.length
      || nextSizes.some((size, index) => Math.abs(size - sizes[index]) >= SIZE_TOLERANCE_PX);
    const left = Math.max(0, getIds().indexOf(selectedId)) * nextStep;

    measuredViewportWidth = viewport.clientWidth;
    onResize?.();

    if (!isLayoutChanged) return;

    stopSnap();
    step = nextStep;
    sizes = nextSizes;
    lastPosedLeft = NaN;

    onLayoutChange?.(nextStep);

    viewport.scrollLeft = left;
    pose(left);

    if (isMoving) settleScroll();
  }

  function handleTouchStart(e: TouchEvent) {
    input = 'finger';
    isAligning = false;
    stopSnap();
    snapAfterIdle.cancel();
    settleAfterMomentum.cancel();

    if (!hasOwnTouchDrag) {
      setIsSnapDisabled(false);
      return;
    }

    if (e.touches.length !== 1) return;

    const { identifier, clientX, clientY } = e.touches[0];

    fingerDrag = {
      touchId: identifier,
      startX: clientX,
      startY: clientY,
      startLeft: viewport.scrollLeft,
      isDragging: false,
      velocityTracker: createPointerVelocityTracker(clientX),
    };
  }

  function handleTouchMove(e: TouchEvent) {
    if (!fingerDrag || e.touches.length !== 1) return;

    const { identifier, clientX, clientY } = e.touches[0];
    if (identifier !== fingerDrag.touchId) return;

    if (!fingerDrag.isDragging) {
      const distanceX = Math.abs(clientX - fingerDrag.startX);
      const distanceY = Math.abs(clientY - fingerDrag.startY);

      if (Math.max(distanceX, distanceY) < FINGER_DRAG_THRESHOLD_PX) return;

      if (distanceY > distanceX) {
        fingerDrag = undefined;
        return;
      }

      fingerDrag.isDragging = true;
      fingerDrag.startLeft = viewport.scrollLeft;
      fingerDrag.startX += Math.sign(clientX - fingerDrag.startX) * FINGER_DRAG_THRESHOLD_PX;
      setIsSnapDisabled(true);
    }

    fingerDrag.velocityTracker.addSample(clientX);

    const [minLeft, maxLeft] = getGestureBounds();
    const left = clamp(fingerDrag.startLeft + fingerDrag.startX - clientX, minLeft, maxLeft);

    markMoving();
    viewport.scrollLeft = left;
    pose(left);
  }

  function handleTouchEnd(e: TouchEvent) {
    if (input === 'finger' && !e.touches.length) releaseFinger();
  }

  function handleClick(e: MouseEvent) {
    const index = getClickedIndex?.(e) ?? -1;
    const id = getIds()[index];
    if (!id || id === selectedId) return;

    stopEvent(e);

    if (isMoving || input === 'finger' || input === 'mouse' || Math.abs(index - centerIndex) > GESTURE_RADIUS) return;

    isAligning = false;
    snapToId(id);
  }

  function handleWindowBlur() {
    if (input === 'finger') releaseFinger();
  }

  function handleWheel(e: WheelEvent) {
    if (e.ctrlKey || e.metaKey || !e.deltaX || Math.abs(e.deltaX) < Math.abs(e.deltaY)) return;

    // Trackpads supply momentum in their wheel packets. Each packet is consumed here,
    // because WebKit can rubber-band a native scroll even from a position within bounds.
    e.preventDefault();
    finishWheelGesture.schedule();

    const delta = getWheelDeltaPixels(e.deltaX, e.deltaMode, viewport.clientWidth);
    const direction = Math.sign(delta);
    const size = Math.abs(delta);

    if (direction === lockedWheelDirection) {
      // Momentum packets keep arriving after the neighbouring item is reached, and they must not move the next one.
      // A new swipe, though, can follow before they stop, and it moves on from the item shown now.
      if (!getIsNewWheelSwipe(size)) return;

      centerIndex = Math.max(0, getIds().indexOf(selectedId));
    }

    lockedWheelDirection = 0;

    const [minLeft, maxLeft] = getGestureBounds();
    const nextLeft = clamp(viewport.scrollLeft + delta, minLeft, maxLeft);

    if (nextLeft === minLeft || nextLeft === maxLeft) lockWheel(direction, size);

    if (Math.abs(nextLeft - viewport.scrollLeft) < SAME_POSITION_DISTANCE_PX) return;

    stopSnap();
    snapAfterIdle.cancel();
    isAligning = false;
    setIsSnapDisabled(true);
    markMoving();
    viewport.scrollLeft = nextLeft;
    pose(nextLeft);

    if (!settleAtEdge(nextLeft)) snapAfterIdle.schedule();
  }

  function lockWheel(direction: number, size: number) {
    lockedWheelDirection = direction;
    wheelLockedAt = performance.now();
    previousWheelSize = size;
    wheelFadeCount = 0;
    wheelFadeCountBeforeRise = 0;
    smallestFadedWheelSize = Infinity;
    wheelRiseCount = 0;
  }

  // Momentum only fades. Packets that grow twice in a row, to twice the faintest of the momentum before them, belong to
  // the next swipe, which may begin once the momentum has shown itself. A finger still pressing on after reaching the
  // item makes no such run of fading packets, so one swipe never moves past one item.
  function getIsNewWheelSwipe(size: number) {
    if (size <= previousWheelSize) {
      wheelFadeCount += 1;
      wheelRiseCount = 0;
      smallestFadedWheelSize = Math.min(smallestFadedWheelSize, size);
    } else {
      if (!wheelRiseCount) wheelFadeCountBeforeRise = wheelFadeCount;
      wheelFadeCount = 0;
      wheelRiseCount += 1;
    }
    previousWheelSize = size;

    return performance.now() - wheelLockedAt >= WHEEL_NEW_SWIPE_DELAY_MS
      && wheelFadeCountBeforeRise >= WHEEL_MOMENTUM_PACKETS
      && wheelRiseCount >= 2
      && size >= Math.max(WHEEL_NEW_SWIPE_MIN_PX, smallestFadedWheelSize * 2);
  }

  function trackScrollPosition(left: number) {
    // The final programmatic write emits a scroll event after `settleScroll`, and the browser may then snap the item
    // by a part of a pixel. The item has just settled in place, so it must not start moving again.
    const selectedLeft = getIds().indexOf(selectedId) * step;

    if (!isMoving && Math.abs(left - selectedLeft) < REST_DISTANCE_PX) {
      pose(left);
      return;
    }

    markMoving();
    pose(left);

    if (settleAtEdge(left)) return;

    if (input === 'momentum') {
      settleAfterMomentum.schedule();
    } else if (input === 'none') {
      snapAfterIdle.schedule();
    }
  }

  function releaseFinger() {
    if (hasOwnTouchDrag) {
      const velocity = fingerDrag?.isDragging ? fingerDrag.velocityTracker.getReleaseVelocity() : 0;

      fingerDrag = undefined;
      finishDrag(velocity);
      return;
    }

    input = isMoving ? 'momentum' : 'none';

    if (!isMoving) {
      settleScroll();
    } else if (!settleAtEdge(viewport.scrollLeft)) {
      settleAfterMomentum.schedule();
    }
  }

  function startMouseDrag() {
    input = 'mouse';
    isAligning = false;
    stopSnap();
    snapAfterIdle.cancel();
    mouseDragStartLeft = viewport.scrollLeft;
    setIsSnapDisabled(true);
  }

  /** The distance is in pixels of the pointer from where the drag started */
  function moveMouseDrag(distance: number) {
    // A drag that started before the carousel restarted has no start position here
    if (input !== 'mouse') return;

    const [minLeft, maxLeft] = getGestureBounds();
    const left = clamp(mouseDragStartLeft - distance * mouseDragGain, minLeft, maxLeft);

    markMoving();
    viewport.scrollLeft = left;
    pose(left);
  }

  function finishMouseDrag(pointerVelocity: number) {
    finishDrag(pointerVelocity * mouseDragGain, MOUSE_SNAP_FREQUENCY);
  }

  function finishDrag(pointerVelocity: number, snapFrequency?: number) {
    input = 'none';

    if (!step) {
      snapToId(selectedId);
      return;
    }

    // The content moves against the pointer
    const velocity = -pointerVelocity;
    const position = viewport.scrollLeft / step;
    let index = Math.round(position);

    // A fast release turns the item in its direction, as a touch fling does
    if (velocity > MIN_FLICK_VELOCITY_PX_PER_MS) index = Math.ceil(position);
    if (velocity < -MIN_FLICK_VELOCITY_PX_PER_MS) index = Math.floor(position);

    const [minIndex, maxIndex] = getGestureIndexBounds();
    snapToId(getIds()[clamp(index, minIndex, maxIndex)], false, velocity * SECOND, snapFrequency);
  }

  function repose() {
    if (getIsLayoutStale()) return;

    lastPosedLeft = NaN;
    pose();
  }

  function snapToId(id: string, isInstant = false, releaseVelocity = snap?.velocity ?? 0, snapFrequency?: number) {
    const index = getIds().indexOf(id);
    if (index < 0) return;

    // Items as wide as a hidden viewport have no step, so the item is only chosen, and the next resize scrolls to it
    if (!step) {
      selectedId = id;
      centerIndex = index;
      settleScroll();
      return;
    }

    const left = index * step;

    stopSnap();
    snapAfterIdle.cancel();
    settleAfterMomentum.cancel();

    if (input === 'momentum') input = 'none';

    if (
      isInstant
      || getIsMotionDisabled()
      || getIsLayoutStale()
      || Math.abs(index - centerIndex) > GESTURE_RADIUS
      || Math.abs(viewport.scrollLeft - left) < SAME_POSITION_DISTANCE_PX
    ) {
      viewport.scrollLeft = left;
      centerIndex = index;
      pose(left);
      settleScroll();
      return;
    }

    startSnap(left, releaseVelocity, snapFrequency);
  }

  function startSnap(targetLeft: number, releaseVelocity: number, frequency?: number) {
    markMoving();
    setIsSnapDisabled(true);

    // The spring drives both the position and the pose. Browser smooth scrolling has its own short
    // acceleration, which differs between platforms and jerks the incoming item.
    const currentSnap = createCarouselSnap(viewport.scrollLeft, targetLeft, releaseVelocity, frequency);
    let previousAt = performance.now();

    function advanceSnap(now: number) {
      // A missed frame must not turn into a catch-up jump on the next one
      const position = currentSnap.advance(Math.min(MAX_FRAME_SECONDS, (now - previousAt) / SECOND));
      const left = currentSnap.isSettled ? targetLeft : position;

      previousAt = now;
      viewport.scrollLeft = left;
      pose(left);

      if (currentSnap.isSettled) {
        stopSnap();
        settleScroll();
      } else {
        snapFrame = requestAnimationFrame(advanceSnap);
      }
    }

    snap = currentSnap;
    snapFrame = requestAnimationFrame(advanceSnap);
  }

  function stopSnap() {
    cancelAnimationFrame(snapFrame);
    snapFrame = 0;
    snap = undefined;
  }

  function settleAtEdge(left: number) {
    if (input === 'finger' || input === 'mouse' || !isMoving) return false;

    const lastLeft = (getIds().length - 1) * step;

    // An overscrolled frame can still be reported, so the position is compared with both ends of the list by distance
    if (Math.abs(left) > EDGE_DISTANCE_PX && Math.abs(left - lastLeft) > EDGE_DISTANCE_PX) return false;

    snapAfterIdle.cancel();
    settleScroll();

    return true;
  }

  function settleScroll() {
    if (input === 'finger' || input === 'mouse') return;

    input = 'none';
    isAligning = false;
    settleAfterMomentum.cancel();
    setIsSnapDisabled(false);

    if (!getIsLayoutStale()) pose();

    if (isMoving) {
      isMoving = false;
      onMovingChange(false);
    }

    centerIndex = Math.max(0, getIds().indexOf(selectedId));
    onSettle(selectedId);
  }

  function markMoving() {
    if (isMoving) return;

    isMoving = true;
    onMovingChange(true);
  }

  function pose(left = viewport.scrollLeft) {
    if (!step || left === lastPosedLeft) return;

    lastPosedLeft = left;

    const position = left / step;
    const ids = getIds();
    const nearestIndex = clamp(Math.round(position), 0, ids.length - 1);
    const nearestId = ids[nearestIndex];

    onPose(position, nearestIndex);

    if (nearestId !== selectedId) {
      selectedId = nearestId;

      if (!isAligning) {
        jumpId = undefined;
        onSelectedChange(nearestId);
      }
    }
  }

  // A viewport under `display: none`, such as Home behind another tab, ignores scroll writes and reads its position as
  // zero, which would select the first item. When its width changes, as when it shows again, the items still have the
  // sizes of the last measurement, so the position is wrong too. The next resize scrolls to the selected item.
  function getIsLayoutStale() {
    return !viewport.clientWidth || viewport.clientWidth !== measuredViewportWidth;
  }

  function getGestureBounds(): [number, number] {
    const [minIndex, maxIndex] = getGestureIndexBounds();

    return [minIndex * step, maxIndex * step];
  }

  function getGestureIndexBounds(): [number, number] {
    const lastIndex = getIds().length - 1;

    return [
      Math.max(0, centerIndex - GESTURE_RADIUS),
      Math.min(lastIndex, centerIndex + GESTURE_RADIUS),
    ];
  }

  function setIsSnapDisabled(isDisabled: boolean) {
    forceMutation(() => {
      viewport.classList.toggle(snapDisabledClassName, isDisabled);
    }, viewport);
  }

  resizeObserver.observe(viewport);
  resizeTargets.forEach((target) => resizeObserver.observe(target));

  viewport.addEventListener('scroll', handleScroll, { passive: true });
  viewport.addEventListener('scrollend', handleScrollEnd);
  viewport.addEventListener('touchstart', handleTouchStart, { passive: true });
  viewport.addEventListener('dragstart', stopEvent);
  viewport.addEventListener('wheel', handleWheel, { passive: false });
  wheelTargets.forEach((target) => target.addEventListener('wheel', handleWheel, { passive: false }));

  if (hasOwnTouchDrag) viewport.addEventListener('touchmove', handleTouchMove, { passive: true });
  if (getClickedIndex) viewport.addEventListener('click', handleClick, { capture: true });

  window.addEventListener('touchend', handleTouchEnd, { passive: true });
  window.addEventListener('touchcancel', handleTouchEnd, { passive: true });
  window.addEventListener('blur', handleWindowBlur);

  // The previous instance can stop in the middle of a gesture, when the item list changes
  onSelectedChange(selectedId);
  onMovingChange(false);

  handleResize();

  return {
    alignTo,
    repose,
    startMouseDrag,
    moveMouseDrag,
    finishMouseDrag,
    stop,
  };
}

export function getWheelDeltaPixels(delta: number, deltaMode: number, pageSize: number) {
  if (deltaMode === WheelEvent.DOM_DELTA_LINE) return delta * WHEEL_LINE_HEIGHT_PX;
  if (deltaMode === WheelEvent.DOM_DELTA_PAGE) return delta * pageSize;

  return delta;
}
