// Every story scene runs on one timeline of this length, and its keyframes are given in seconds from its start
export const STORY_DURATION_S = 7;
export const STORY_DURATION_MS = STORY_DURATION_S * 1000;

export const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
export const SPRING = 'cubic-bezier(0.34, 1.36, 0.64, 1)';
// A chart line draws, and the leverage thumb drags, on this curve
export const DRAW_EASING = 'cubic-bezier(0.45, 0, 0.3, 1)';
// The funding and finale scenes use only these two curves, the same as on iOS and Android
export const SHARED_EASE_OUT = 'cubic-bezier(0.33, 1, 0.68, 1)';
export const SHARED_EASE_IN_OUT = 'cubic-bezier(0.65, 0, 0.35, 1)';
export const PRESS_EASING = 'cubic-bezier(0.2, 0, 0.2, 1)';
export const STEP_EASING = 'steps(1, end)';
const LINEAR_EASING = 'linear';

export const drawEase = createCubicBezier(0.45, 0, 0.3, 1);
export const easeOut = createCubicBezier(0.22, 1, 0.36, 1);
export const sharedEaseInOut = createCubicBezier(0.65, 0, 0.35, 1);

const BISECTION_STEPS = 40;

export type MotionStyle = Record<string, string | number>;
/** The style an element has at a moment, and the curve it takes from there to the next stop */
export type MotionStop = [seconds: number, style: MotionStyle, easing?: string];
/** Stops, or a function that builds them once the scene is laid out, so they can follow measured text */
export type MotionTrack = MotionStop[] | (() => MotionStop[]);
/** Returns a ref callback that animates its element along the track */
export type StoryMotion = (track: MotionTrack) => (element?: Element) => void;

/** Keyframes over the whole story: the first style holds from the start and the last one until the end */
export function buildKeyframes(stops: MotionStop[]): Keyframe[] {
  const sorted = [...stops].sort(([a], [b]) => a - b);
  const [firstTime, firstStyle] = sorted[0];
  const [lastTime, lastStyle] = sorted[sorted.length - 1];
  if (firstTime > 0) sorted.unshift([0, firstStyle]);
  if (lastTime < STORY_DURATION_S) sorted.push([STORY_DURATION_S, lastStyle]);

  return sorted.map(([seconds, style, easing = LINEAR_EASING]) => ({
    ...style,
    offset: Math.min(Math.max(seconds / STORY_DURATION_S, 0), 1),
    easing,
  }));
}

export function buildFadeInStops(seconds: number, duration: number, easing: string): MotionStop[] {
  return [[0, { opacity: 0 }], [seconds, { opacity: 0 }, easing], [seconds + duration, { opacity: 1 }]];
}

/** The same curve as CSS `cubic-bezier()`, solved by bisection */
function createCubicBezier(x1: number, y1: number, x2: number, y2: number) {
  return (progress: number) => sampleBezier(y1, y2, solveBezier(x1, x2, progress));
}

/** The progress at which `ease` reaches `value` */
export function invertEasing(ease: (progress: number) => number, value: number) {
  let low = 0;
  let high = 1;
  for (let i = 0; i < BISECTION_STEPS; i++) {
    const middle = (low + high) / 2;
    if (ease(middle) < value) {
      low = middle;
    } else {
      high = middle;
    }
  }

  return (low + high) / 2;
}

function solveBezier(a: number, b: number, x: number) {
  let low = 0;
  let high = 1;
  for (let i = 0; i < BISECTION_STEPS; i++) {
    const middle = (low + high) / 2;
    if (sampleBezier(a, b, middle) < x) {
      low = middle;
    } else {
      high = middle;
    }
  }

  return (low + high) / 2;
}

function sampleBezier(a: number, b: number, s: number) {
  return 3 * a * (1 - s) ** 2 * s + 3 * b * (1 - s) * s * s + s ** 3;
}
