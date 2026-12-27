import { type Point, spring } from './spring';

const SNAP_FREQUENCY = 40;
const SNAP_SETTLED_DISTANCE_PX = 0.5;
const SNAP_SETTLED_VELOCITY_PX_PER_S = 12;
const DEFAULT_IDLE_DELAY_MS = 16;

/** Critically damped snapping with velocity continuity across interrupted selections */
export function createCarouselSnap(
  initialPosition: number, target: number, initialVelocity = 0, frequency = SNAP_FREQUENCY,
) {
  const distance = target - initialPosition;
  const position: Point = [initialPosition, 0];
  const targetPoint: Point = [target, 0];

  // The limits keep a fast fling from reversing away from the selected item or overshooting it
  const velocity: Point = [
    Math.sign(distance) * Math.min(
      Math.max(0, initialVelocity * Math.sign(distance)),
      Math.abs(distance) * frequency,
    ),
    0,
  ];

  return {
    get position() {
      return position[0];
    },
    get velocity() {
      return velocity[0];
    },
    get isSettled() {
      return Math.abs(target - position[0]) < SNAP_SETTLED_DISTANCE_PX
        && Math.abs(velocity[0]) < SNAP_SETTLED_VELOCITY_PX_PER_S;
    },
    advance(elapsedSeconds: number) {
      spring(position, velocity, targetPoint, frequency, Math.max(0, elapsedSeconds));

      return position[0];
    },
  };
}

/** Waits briefly, then lets the input and scroll events of the next frame cancel the callback */
export function createCarouselIdle(onIdle: NoneToVoidFunction, delayMs = DEFAULT_IDLE_DELAY_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;

  function cancel() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    frame = 0;
  }

  return {
    cancel,
    schedule() {
      cancel();

      timer = setTimeout(() => {
        frame = requestAnimationFrame(() => {
          frame = 0;
          onIdle();
        });
      }, delayMs);
    },
  };
}
