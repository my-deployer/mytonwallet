import { clamp } from './math';

/** In milliseconds, so short that the browser still draws every frame of the page on the screen. A worker has none. */
const SLICE_DURATION = typeof window === 'undefined' ? 50 : 5;
/** Where the frames themselves take longer, a slice takes as long as they do up to this, or the work would hardly go on */
const LONGEST_SLICE_DURATION = 50;

// One for all the work at once, so that one part of it does not take another's slice for the browser's own time
const waiting: NoneToVoidFunction[] = [];
let sliceEnd = 0;
let pausedAt = 0;

/** What `callback` makes of the items one after another, giving way between them */
export async function mapInSlices<Item, Result>(
  items: Item[], callback: (item: Item, index: number) => MaybePromise<Result>,
) {
  const results: Result[] = [];
  for (const item of items) {
    await giveWay();
    results.push(await callback(item, results.length));
  }

  return results;
}

/** Lets the browser draw and react to the user if the work has kept it from that for a while */
export async function giveWay() {
  if (performance.now() < sliceEnd) return;

  pausedAt = performance.now();
  await new Promise<void>((resolve) => {
    waiting.push(resolve);
    // The latest work goes on first, as it is mostly for the page that has just been opened
    setTimeout(() => waiting.pop()!());
  });
  const now = performance.now();
  sliceEnd = now + clamp(now - pausedAt, SLICE_DURATION, LONGEST_SLICE_DURATION);
}
