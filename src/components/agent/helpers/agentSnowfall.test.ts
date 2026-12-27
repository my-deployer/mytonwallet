import type { AgentSnowfall, AgentSnowfallImages } from './agentSnowfall';

import { createAgentSnowfall } from './agentSnowfall';

interface DrawnFlake {
  x: number;
  y: number;
  opacity: number;
}

/** The part of the snow a canvas shows, in CSS pixels from the snow's top left corner */
interface Area {
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
}

const WIDTH = 400;
const HEIGHT = 800;
// As when a phone's keyboard opens, and as on a taller window
const LOWER_HEIGHT = 500;
const TALLER_HEIGHT = 1000;
// So low that every flake falls across it in under 9 seconds, as a phone held sideways with its keyboard open
const LOWEST_HEIGHT = 150;
const SCREEN: Area = {
  offsetX: 0, offsetY: 0, width: WIDTH, height: HEIGHT,
};
// Past either edge by far more than a flake swings out of sight, so the flakes there count too
const ACROSS: Area = {
  offsetX: -500, offsetY: 0, width: 2000, height: HEIGHT,
};
// Past the top and the bottom too, so every flake falling is drawn, in the same order each time
const EVERYWHERE: Area = {
  offsetX: ACROSS.offsetX, offsetY: -1000, width: ACROSS.width, height: TALLER_HEIGHT + 2000,
};
const IMAGE = {} as CanvasImageSource;
const IMAGES: AgentSnowfallImages = {
  dot: IMAGE,
  crystals: {
    dendrite: IMAGE, plate: IMAGE, fern: IMAGE, star: IMAGE,
  },
  opacity: 1,
};

describe('createAgentSnowfall', () => {
  // The flakes are random: a fixed sequence lays out the same snow each run
  let seed: number;
  function restartRandom() {
    seed = 7;
  }

  // Snow already falling on a screen of `height`, the same snow each time
  function startSnow(height = HEIGHT) {
    restartRandom();
    const snowfall = createAgentSnowfall();
    snowfall.resize(WIDTH, height, 0);
    snowfall.start(0, false);
    return snowfall;
  }

  beforeEach(() => {
    restartRandom();
    jest.spyOn(Math, 'random').mockImplementation(() => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('brings snow in at the very top, a few flakes first and then more', () => {
    const snowfall = createAgentSnowfall();
    snowfall.resize(WIDTH, HEIGHT, 0);
    snowfall.start(0, true);
    expect(drawAt(snowfall, 0.5)).toEqual([]);
    const early = drawAt(snowfall, 2);
    expect(early.length).toBeGreaterThan(0);
    expect(early.every(({ y }) => y < 60)).toBe(true);
    const thicker = drawAt(snowfall, 5);
    expect(thicker.length).toBeGreaterThan(early.length);
    expect(drawAt(snowfall, 40).length).toBeGreaterThan(thicker.length);
  });

  it('shows the snow of a chat that opens already falling over the whole screen, fading in', () => {
    const snowfall = createAgentSnowfall();
    snowfall.resize(WIDTH, HEIGHT, 0);
    snowfall.start(0, false);

    const opening = drawAt(snowfall, 0.05);
    expect(opening.some(({ y }) => y > HEIGHT / 2)).toBe(true);
    expect(getMaxOpacity(opening)).toBeLessThan(getMinOpacity(drawAt(snowfall, 1)));
  });

  it('brings no more flakes in after a stop, and fades the last few 9 seconds on over 4 seconds', () => {
    // The same snow twice, one of which stops
    const [falling, stopping] = [createAgentSnowfall(), createAgentSnowfall()];
    [falling, stopping].forEach((snowfall) => {
      restartRandom();
      snowfall.resize(WIDTH, HEIGHT, 0);
      snowfall.start(0, false);
    });
    const stopTime = 60;
    stopping.stop(stopTime);

    // Flakes keep coming in at the top of the snow that falls on, and none of the snow that stopped
    expect(drawAt(falling, stopTime + 4).some(getIsNearTop)).toBe(true);
    expect(drawAt(stopping, stopTime + 4).some(getIsNearTop)).toBe(false);

    // The slowest of those in sight are still falling, as bright as they were, when they begin to fade
    const fallingOn = drawAt(falling, stopTime + 8.9);
    const lastFew = drawAt(stopping, stopTime + 8.9);
    expect(lastFew.length).toBeGreaterThan(0);
    expect(lastFew.length).toBeLessThan(fallingOn.length);
    expect(lastFew.map((flake) => flake.opacity / findSame(fallingOn, flake).opacity)).toEqual(lastFew.map(() => 1));

    // Then they fade, some of them still in sight, and are gone 4 seconds on
    const stillFalling = drawAt(falling, stopTime + 11);
    const fading = drawAt(stopping, stopTime + 11);
    expect(fading.length).toBeGreaterThan(0);
    expect(fading.every((flake) => flake.opacity < findSame(stillFalling, flake).opacity)).toBe(true);

    expect(stopping.update(stopTime + 12.9)).toBe(true);
    expect(stopping.update(stopTime + 13.05)).toBe(false);
    expect(drawAt(stopping, stopTime + 13.05)).toEqual([]);
  });

  it('brings snow that begins again while the stopped snow falls out in at the top beside it', () => {
    const snowfall = startSnow();
    snowfall.stop(30);
    snowfall.start(31, true);

    const flakes = drawAt(snowfall, 34);
    // Those of the stopped snow, still falling on below, and the first of the new snow at the top
    expect(flakes.some(({ y }) => y > HEIGHT / 2)).toBe(true);
    expect(flakes.some(getIsNearTop)).toBe(true);
    expect(snowfall.update(45)).toBe(true);
  });

  it('brings in none of the flakes still above the top as the snow stops, even those about to come in', () => {
    const [falling, stopping] = [startSnow(), startSnow()];
    // Two flakes of this snow are a few pixels above the top at this moment
    const stopTime = 60;
    const inSight = identify(falling, stopTime, drawAt(falling, stopTime, ACROSS));
    stopping.stop(stopTime);

    const moments = [0.25, 0.5, 1, 1.5, 2, 3].map((delay) => stopTime + delay);
    // The snow that falls on brings them in
    expect(moments.some((time) => (
      identify(falling, time, drawAt(falling, time, ACROSS)).some((flake) => !inSight.includes(flake))
    ))).toBe(true);
    // The snow that stopped shows only the flakes that were in sight
    moments.forEach((time) => {
      const flakes = identify(falling, time, drawAt(stopping, time, ACROSS));
      expect(flakes.length).toBeGreaterThan(0);
      expect(flakes.filter((flake) => !inSight.includes(flake))).toEqual([]);
    });
  });

  it('keeps every flake at its height as the screen widens, and brings the flakes it adds in at the top', () => {
    const [widened, kept] = [startSnow(), startSnow()];
    const resizeTime = 30;
    const before = drawAt(widened, resizeTime, ACROSS);
    widened.resize(WIDTH + 200, HEIGHT, resizeTime);
    expect(getHeights(drawAt(widened, resizeTime, ACROSS))).toEqual(getHeights(before));

    // Every flake but those falling as in the snow that kept its width shows first at the top and falls on from there,
    // a few pixels lower each twentieth of a second
    let added: DrawnFlake[] = [];
    for (let time = resizeTime; time < resizeTime + 6; time += 0.05) {
      const heights = getHeights(drawAt(kept, time, ACROSS));
      const nowAdded = drawAt(widened, time, ACROSS).filter(({ y }) => !heights.includes(y));
      expect(nowAdded.filter((flake) => (
        !getIsNearTop(flake) && !added.some((other) => getIsNear(other, flake, 10))
      ))).toEqual([]);
      added = nowAdded;
    }
    expect(added.length).toBeGreaterThan(0);
    // Once they all have come in, the wider screen has more flakes
    const allIn = resizeTime + 60;
    expect(drawAt(widened, allIn, ACROSS).length).toBeGreaterThan(drawAt(kept, allIn, ACROSS).length);
  });

  it('keeps the flakes of stopped snow falling out as the screen narrows', () => {
    const [stopping, narrowed] = [startSnow(), startSnow()];
    const stopTime = 60;
    [stopping, narrowed].forEach((snowfall) => snowfall.stop(stopTime));
    const resizeTime = stopTime + 1;
    const before = drawAt(narrowed, resizeTime, ACROSS);
    narrowed.resize(WIDTH - 200, HEIGHT, resizeTime);

    expect(before.length).toBeGreaterThan(0);
    expect(getHeights(drawAt(narrowed, resizeTime, ACROSS))).toEqual(getHeights(before));
    const later = drawAt(narrowed, stopTime + 5, ACROSS);
    expect(later.length).toBeGreaterThan(0);
    expect(getHeights(later)).toEqual(getHeights(drawAt(stopping, stopTime + 5, ACROSS)));
  });

  it('keeps every flake in place as the screen gets lower and taller again, as a keyboard opens and closes', () => {
    const [resized, kept] = [startSnow(), startSnow()];
    const lowerTime = 30;
    const tallerTime = 40;
    const lower = { ...ACROSS, height: LOWER_HEIGHT };

    resized.resize(WIDTH, LOWER_HEIGHT, lowerTime);
    // The lower screen shows the top of the same snow, none of its flakes fading
    [0, 0.5, 2, 5, 9.9].forEach((delay) => {
      expectSameFlakes(drawAt(resized, lowerTime + delay, lower), drawAt(kept, lowerTime + delay, lower));
    });

    resized.resize(WIDTH, HEIGHT, tallerTime);
    expectSameFlakes(drawAt(resized, tallerTime, ACROSS), drawAt(kept, tallerTime, ACROSS));
    // The flakes fall on to the bottom again, about as many near it as in the snow that kept its height
    const nearBottom = countNearBottom(drawAt(kept, tallerTime + 5, ACROSS), HEIGHT);
    expect(nearBottom).toBeGreaterThan(0);
    expect(countNearBottom(drawAt(resized, tallerTime + 5, ACROSS), HEIGHT)).toBeGreaterThanOrEqual(nearBottom * 0.75);
  });

  it('keeps the snow of a screen that gets narrower and lower at once as on one that only narrows', () => {
    const [narrowedLower, narrowed] = [startSnow(), startSnow()];
    const resizeTime = 30;
    narrowedLower.resize(WIDTH - 100, LOWER_HEIGHT, resizeTime);
    narrowed.resize(WIDTH - 100, HEIGHT, resizeTime);

    // The lower screen shows the top of the same snow, none of its flakes fading for the lower height
    const lower = { ...ACROSS, height: LOWER_HEIGHT };
    [0, 0.35, 5].forEach((delay) => {
      const expected = drawAt(narrowed, resizeTime + delay, lower);
      expect(expected.length).toBeGreaterThan(0);
      expectSameFlakes(drawAt(narrowedLower, resizeTime + delay, lower), expected);
    });
  });

  it('lets snow that began on a lower screen fall on to the bottom of a taller one', () => {
    const [grown, tall] = [startSnow(LOWER_HEIGHT), startSnow()];
    const tallerTime = 30;
    const lower = { ...ACROSS, height: LOWER_HEIGHT };
    const before = drawAt(grown, tallerTime, lower);
    grown.resize(WIDTH, HEIGHT, tallerTime);
    expectSameFlakes(drawAt(grown, tallerTime, lower), before);

    // No flake falls past where the lower screen ended until it grows, and then about as many as on a screen that
    // was always that tall
    expect(countNearBottom(drawAt(grown, tallerTime, ACROSS), HEIGHT)).toBe(0);
    const nearBottom = countNearBottom(drawAt(tall, tallerTime + 10, ACROSS), HEIGHT);
    expect(nearBottom).toBeGreaterThan(0);
    expect(countNearBottom(drawAt(grown, tallerTime + 10, ACROSS), HEIGHT)).toBeGreaterThanOrEqual(nearBottom * 0.75);
  });

  it.each([
    ['lower', LOWER_HEIGHT],
    ['taller', TALLER_HEIGHT],
  ])('keeps the flakes of stopped snow falling out and fading on time as the screen gets %s', (_, height) => {
    const [falling, stopping, resized] = [startSnow(), startSnow(), startSnow()];
    const stopTime = 60;
    [stopping, resized].forEach((snowfall) => snowfall.stop(stopTime));
    const resizeTime = stopTime + 1;
    resized.resize(WIDTH, height, resizeTime);
    // Where the screen showed the snow before and shows it still
    const shown = { ...ACROSS, height: Math.min(height, HEIGHT) };
    const whole = { ...ACROSS, height };

    const atResize = drawAt(resized, resizeTime, shown);
    expect(atResize.length).toBeGreaterThan(0);
    expectSameFlakes(atResize, drawAt(stopping, resizeTime, shown));
    if (height > HEIGHT) {
      // Flakes fall on past where the screen ended before
      expect(drawAt(resized, stopTime + 5, whole).some(({ y }) => y > HEIGHT + 100)).toBe(true);
    }

    // The slowest are still falling, as bright as they were, when they begin to fade
    const fallingOn = drawAt(falling, stopTime + 8.9, shown);
    const lastFew = drawAt(resized, stopTime + 8.9, shown);
    expect(lastFew.length).toBeGreaterThan(0);
    expect(lastFew.filter((flake) => !findNear(fallingOn, flake))).toEqual([]);

    // Then they fade and are gone 4 seconds on
    const stillFalling = drawAt(falling, stopTime + 11, shown);
    const fading = drawAt(resized, stopTime + 11, shown);
    expect(fading.length).toBeGreaterThan(0);
    expect(fading.filter((flake) => (
      !stillFalling.some((other) => getIsNear(other, flake) && other.opacity > flake.opacity)
    ))).toEqual([]);

    expect(resized.update(stopTime + 12.9)).toBe(true);
    expect(resized.update(stopTime + 13.05)).toBe(false);
    expect(drawAt(resized, stopTime + 13.05, EVERYWHERE)).toEqual([]);
  });

  it('lets the flakes of snow stopped on a very low screen fall to the bottom of a taller one, fading on time', () => {
    const [falling, stopping, grown] = [startSnow(LOWEST_HEIGHT), startSnow(LOWEST_HEIGHT), startSnow(LOWEST_HEIGHT)];
    const stopTime = 60;
    [stopping, grown].forEach((snowfall) => snowfall.stop(stopTime));
    const tallerTime = stopTime + 1;
    [falling, grown].forEach((snowfall) => snowfall.resize(WIDTH, HEIGHT, tallerTime));

    const atResize = drawAt(grown, tallerTime, ACROSS);
    expect(atResize.length).toBeGreaterThan(0);
    expectSameFlakes(atResize, drawAt(stopping, tallerTime, ACROSS));
    // On the screen that stays low, the flakes in sight have all fallen out within 9 seconds
    expect(stopping.update(stopTime + 9)).toBe(false);

    // On the taller one they fall on past where the low screen ended, as bright as the snow that falls on, until
    // they begin to fade 9 seconds after the stop
    const fallingOn = drawAt(falling, stopTime + 8.9, ACROSS);
    const lastFew = drawAt(grown, stopTime + 8.9, ACROSS);
    expect(lastFew.some(({ y }) => y > LOWEST_HEIGHT + 100)).toBe(true);
    expect(lastFew.filter((flake) => !findNear(fallingOn, flake))).toEqual([]);

    // Then they fade and are gone 4 seconds on
    const stillFalling = drawAt(falling, stopTime + 11, ACROSS);
    const fading = drawAt(grown, stopTime + 11, ACROSS);
    expect(fading.length).toBeGreaterThan(0);
    expect(fading.filter((flake) => (
      !stillFalling.some((other) => getIsNear(other, flake) && other.opacity > flake.opacity)
    ))).toEqual([]);

    expect(grown.update(stopTime + 12.9)).toBe(true);
    expect(grown.update(stopTime + 13.05)).toBe(false);
    expect(drawAt(grown, stopTime + 13.05, EVERYWHERE)).toEqual([]);
  });

  it('keeps falling snow as it was through a screen that is not laid out', () => {
    const [hidden, kept] = [startSnow(), startSnow()];
    hidden.resize(0, 0, 10);
    hidden.resize(WIDTH, HEIGHT, 15);

    [15, 16, 20, 40].forEach((time) => {
      expectSameFlakes(drawAt(hidden, time, ACROSS), drawAt(kept, time, ACROSS));
    });
  });

  it.each([
    ['before any layout', false],
    ['after a layout of no size', true],
  ])('shows snow that began %s once the screen is laid out, as if laid out first', (_, isLaidOutEmpty) => {
    restartRandom();
    const late = createAgentSnowfall();
    if (isLaidOutEmpty) late.resize(0, 0, 0);
    late.start(0, false);
    const layoutTime = 5;
    late.resize(WIDTH, HEIGHT, layoutTime);
    const laidOutFirst = startSnow();

    [layoutTime, layoutTime + 1, layoutTime + 15].forEach((time) => {
      const expected = drawAt(laidOutFirst, time, ACROSS);
      expect(expected.length).toBeGreaterThan(0);
      expectSameFlakes(drawAt(late, time, ACROSS), expected);
    });
  });

  it('keeps stopped snow falling out through a screen that is not laid out', () => {
    const [hidden, kept] = [startSnow(), startSnow()];
    const stopTime = 60;
    [hidden, kept].forEach((snowfall) => snowfall.stop(stopTime));
    hidden.resize(0, 0, stopTime + 1);
    hidden.resize(WIDTH, HEIGHT, stopTime + 3);

    const shown = drawAt(hidden, stopTime + 3, ACROSS);
    expect(shown.length).toBeGreaterThan(0);
    expectSameFlakes(shown, drawAt(kept, stopTime + 3, ACROSS));
    [8.9, 11].forEach((delay) => {
      expectSameFlakes(drawAt(hidden, stopTime + delay, ACROSS), drawAt(kept, stopTime + delay, ACROSS));
    });
  });
});

function getIsNearTop({ y }: DrawnFlake) {
  return y < 30;
}

function countNearBottom(flakes: DrawnFlake[], height: number) {
  return flakes.filter(({ y }) => y > height - 200 && y < height).length;
}

function getHeights(flakes: DrawnFlake[]) {
  return flakes.map(({ y }) => y).sort((a, b) => a - b);
}

function getMinOpacity(flakes: DrawnFlake[]) {
  return Math.min(...flakes.map(({ opacity }) => opacity));
}

// The flake of the same snow, falling on where `flake` is
function findSame(flakes: DrawnFlake[], flake: DrawnFlake) {
  return flakes.find(({ x, y }) => x === flake.x && y === flake.y)!;
}

// Whether `flake` is within `distance` pixels of where `other` is, across and along
function getIsNear(flake: DrawnFlake, other: DrawnFlake, distance = 1) {
  return Math.abs(flake.x - other.x) <= distance && Math.abs(flake.y - other.y) <= distance;
}

// The flake within a pixel of where `flake` is and as bright as it
function findNear(flakes: DrawnFlake[], flake: DrawnFlake) {
  return flakes.find((other) => getIsNear(other, flake) && Math.abs(other.opacity - flake.opacity) < 0.001);
}

// The same flakes as `expected`, each within a pixel of its place and as bright
function expectSameFlakes(flakes: DrawnFlake[], expected: DrawnFlake[]) {
  const unmatched = [...flakes];
  const missing = expected.filter((flake) => {
    const match = findNear(unmatched, flake);
    if (!match) return true;
    unmatched.splice(unmatched.indexOf(match), 1);
    return false;
  });
  expect({ missing, unmatched }).toEqual({ missing: [], unmatched: [] });
}

/**
 * Which flakes of `falling`, snow that never stops, the `flakes` of the same snow drawn on `ACROSS` at `time` are, each
 * as its place in the order `falling` draws its flakes in. On `EVERYWHERE` it draws every flake it has, and both areas
 * show the same flake at the same `x`.
 */
function identify(falling: AgentSnowfall, time: number, flakes: DrawnFlake[]) {
  const everyFlake = drawAt(falling, time, EVERYWHERE);
  return flakes.map((flake) => everyFlake.findIndex(({ x }) => x === flake.x));
}

function getMaxOpacity(flakes: DrawnFlake[]) {
  return Math.max(...flakes.map(({ opacity }) => opacity));
}

// Places the flakes at `time`, in seconds, and draws them on a canvas showing `area` of the snow
function drawAt(snowfall: AgentSnowfall, time: number, area = SCREEN) {
  const drawn: DrawnFlake[] = [];
  let x = 0;
  let y = 0;
  const context = {
    canvas: { width: area.width, height: area.height },
    globalAlpha: 1,
    setTransform: (...matrix: number[]) => {
      [x, y] = matrix.slice(4);
    },
    clearRect: () => undefined,
    drawImage(this: { globalAlpha: number }) {
      drawn.push({ x, y, opacity: this.globalAlpha });
    },
  } as unknown as CanvasRenderingContext2D;
  snowfall.update(time);
  snowfall.draw({ context, ...area, pixelRatio: 1 }, IMAGES, time);
  return drawn;
}
