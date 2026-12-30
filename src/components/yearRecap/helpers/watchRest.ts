import { getIsHeavyAnimating } from '../../../lib/teact/teact';

import { requestMeasure } from '../../../lib/fasterdom/fasterdom';

export type RestWatch = ReturnType<typeof watchRest>;

/** In milliseconds. A page that has just moved, or got an input, is likely to go on. */
const REST_PERIOD = 500;
const CHECK_PERIOD = 100;
/** The same while the source is out of sight, which it can be for as long as the app is open */
const IDLE_CHECK_PERIOD = 500;
/** In pixels. The flight that the window gets ready for moves the page behind it by less, which nobody sees. */
const LEAST_MOVE = 1;
const INPUT_EVENTS = ['pointerdown', 'touchmove', 'wheel', 'scroll', 'keydown'];

/** Tells when the page around the source is still, so that nobody sees the frames that other work holds up */
export function watchRest(getSource: () => HTMLElement | undefined) {
  let movedAt = performance.now();
  let place: number[] | undefined;
  let isStopped = false;
  let waiting: NoneToVoidFunction[] = [];

  const getIsAtRest = () => isStopped || (
    document.visibilityState === 'visible' && Boolean(place) && performance.now() - movedAt >= REST_PERIOD
  );

  function handleMove() {
    movedAt = performance.now();
  }

  function releaseWaiting() {
    const released = waiting;
    waiting = [];
    released.forEach((resolve) => resolve());
  }

  function check() {
    if (isStopped) return;

    const previousPlace = place;
    const source = document.visibilityState === 'visible' ? getSource() : undefined;
    place = source && getVisiblePlace(source);
    const isStill = place && previousPlace && !getHasMoved(previousPlace, place);
    if (!isStill || getIsLoading(source!) || getIsAnimating()) handleMove();
    if (getIsAtRest()) releaseWaiting();
    timer = window.setTimeout(() => requestMeasure(check), place ? CHECK_PERIOD : IDLE_CHECK_PERIOD);
  }

  let timer = window.setTimeout(() => requestMeasure(check), CHECK_PERIOD);
  INPUT_EVENTS.forEach((type) => window.addEventListener(type, handleMove, { capture: true, passive: true }));

  return {
    getIsAtRest,
    wait() {
      return new Promise<void>((resolve) => {
        if (getIsAtRest()) resolve();
        else waiting.push(resolve);
      });
    },
    /** From now on nobody waits */
    stop() {
      isStopped = true;
      window.clearTimeout(timer);
      INPUT_EVENTS.forEach((type) => window.removeEventListener(type, handleMove, { capture: true }));
      releaseWaiting();
    },
  };
}

/** The window takes a copy of the source with it, which should have its pictures */
function getIsLoading(source: HTMLElement) {
  return Array.from(source.querySelectorAll('img')).some(({ complete }) => !complete);
}

function getIsAnimating() {
  // The animations that never end are only marks of something that loads or waits
  return getIsHeavyAnimating() || document.getAnimations().some(({ playState, effect }) => (
    playState === 'running' && effect?.getComputedTiming().endTime !== Infinity
  ));
}

/** Where the element stands, unless the user does not see it whole */
function getVisiblePlace(element: HTMLElement) {
  const {
    left, top, right, bottom,
  } = element.getBoundingClientRect();
  if (left < 0 || top < 0 || right > window.innerWidth || bottom > window.innerHeight) return undefined;

  const topElement = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);

  return element.contains(topElement) ? [left, top, right, bottom] : undefined;
}

function getHasMoved(from: number[], to: number[]) {
  return to.some((side, i) => Math.abs(side - from[i]) >= LEAST_MOVE);
}
