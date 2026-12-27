import type { GarlandFeedback } from './GarlandSimulation';

import { randomSequence } from '../../../util/card/surfaceMotion';
import { addGarlandTear, getGarlandDamage, resetGarlandDamage } from './garlandDamage';

import GarlandSimulation, { BOX_X, BOX_Y, BULB_COUNT, GarlandMode } from './GarlandSimulation';

const FRAME = 1 / 60;
const SWIPE_LEFT_X = 22;
const SWIPE_RIGHT_X = 362;
const SWIPE_SPEED = 470;
const SWIPE_TIME = 0.8;
const PULL_START_DISTANCE = 8;
const SLIP_DISTANCE = 200;
// Under two neighboring bulbs, out of reach of their glass and of the wire
const UNDER_BULBS_OFFSET = 14;

beforeEach(() => {
  resetGarlandDamage();
});

afterEach(() => {
  jest.restoreAllMocks();
});

function createGarland() {
  const simulation = new GarlandSimulation();
  simulation.settle();

  return simulation;
}

function advance(simulation: GarlandSimulation, seconds: number, onFrame?: (time: number) => void) {
  const frameCount = Math.round(seconds / FRAME);
  for (let frame = 0; frame < frameCount; frame++) {
    onFrame?.(frame * FRAME);
    simulation.advance(FRAME);
  }
}

function swipeAcross(simulation: GarlandSimulation, isToRight: boolean) {
  const bulbY = simulation.y[simulation.ropeCount];
  const startX = isToRight ? SWIPE_LEFT_X : SWIPE_RIGHT_X;
  const speed = isToRight ? SWIPE_SPEED : -SWIPE_SPEED;
  simulation.press(startX, bulbY, true);
  advance(simulation, SWIPE_TIME, (time) => simulation.movePointer(startX + time * speed, bulbY));
  simulation.release();
}

function pullDown(simulation: GarlandSimulation, bulb: number, distance: number) {
  const bulbNode = simulation.ropeCount + bulb;
  const x = simulation.x[bulbNode];
  const y = simulation.y[bulbNode];
  simulation.press(x, y, true);
  simulation.movePointer(x, y + PULL_START_DISTANCE);
  simulation.movePointer(x, y + distance);
}

function pullUntilSlip(simulation: GarlandSimulation, bulb: number, onFrame?: NoneToVoidFunction) {
  pullDown(simulation, bulb, SLIP_DISTANCE);
  advance(simulation, 0.1, onFrame);
  simulation.release();
  advance(simulation, 1, onFrame);
}

function getPointBetweenBulbs(simulation: GarlandSimulation, bulb: number) {
  const bulbNode = simulation.ropeCount + bulb;
  const x = (simulation.x[bulbNode] + simulation.x[bulbNode + 1]) / 2;
  const y = Math.max(simulation.y[bulbNode], simulation.y[bulbNode + 1]) + UNDER_BULBS_OFFSET;

  return [x, y] as const;
}

function getTornLinks(simulation: GarlandSimulation) {
  return Array.from(simulation.tornLinks.keys()).filter((link) => simulation.tornLinks[link]);
}

function getBulbOpacity(simulation: GarlandSimulation, bulb: number) {
  return simulation.opacity[simulation.ropeCount + bulb];
}

function countFlashes(simulation: GarlandSimulation, seconds: number) {
  const counts = new Array<number>(BULB_COUNT).fill(0);
  let glowCount = simulation.sparkGlowCount;
  advance(simulation, seconds, () => {
    if (simulation.sparkGlowCount > glowCount) {
      const glow = simulation.sparkGlowCount - 1;
      let nearest = 0;
      let nearestDistance = Infinity;

      for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
        const socket = simulation.attach[bulb];
        const distance = Math.hypot(
          simulation.x[socket] - simulation.sparkGlowX[glow],
          simulation.y[socket] - simulation.sparkGlowY[glow],
        );
        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearest = bulb;
        }
      }

      counts[nearest]++;
    }

    glowCount = simulation.sparkGlowCount;
  });

  return counts;
}

describe('GarlandSimulation', () => {
  it('switches to the next mode on a tap on the box', () => {
    const simulation = createGarland();

    expect(simulation.press(BOX_X, BOX_Y, true)).toBe(true);
    simulation.release();

    expect(simulation.mode).toBe(GarlandMode.Chase);
  });

  it('leaves touches away from the garland to the card', () => {
    const simulation = createGarland();

    expect(simulation.press(189, 150, true)).toBe(false);
  });

  it('takes a touch that starts on the strip along the bulbs, between them', () => {
    const simulation = createGarland();
    const [x, y] = getPointBetweenBulbs(simulation, 5);

    expect(simulation.hitTest(x, y)).toBe(true);
    expect(simulation.press(x, y, true)).toBe(true);
  });

  it('leaves the strip along the bulbs to the card once the garland is torn', () => {
    addGarlandTear(createGarland().attach[11]);
    const torn = createGarland();
    const [x, y] = getPointBetweenBulbs(torn, 1);

    expect(torn.hitTest(x, y)).toBe(false);
  });

  it('lights the bulbs a pressed finger crosses to the right and puts them out to the left', () => {
    const simulation = createGarland();
    simulation.lightUp();

    swipeAcross(simulation, false);
    advance(simulation, 1);

    expect(Array.from(simulation.intensity).every((level) => level < 0.05)).toBe(true);

    swipeAcross(simulation, true);
    advance(simulation, 1);

    expect(Array.from(simulation.intensity).filter((level) => level > 0.5)).toHaveLength(BULB_COUNT);
  });

  it('swings the bulbs when the card tilts and lets them hang as before while the tilt holds', () => {
    // Both garlands start with the same kicks
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
    const still = createGarland();
    const tilted = createGarland();
    advance(still, 3);
    advance(tilted, 3);
    const bulb = still.ropeCount + 5;

    tilted.setCardTilt(1, 0);
    advance(still, 0.1);
    advance(tilted, 0.1);

    // The bulbs lag behind the side of the card that moves away
    expect(tilted.x[bulb]).toBeLessThan(still.x[bulb] - 0.3);

    // The swing dies out slowly, as a real garland's does
    advance(still, 12);
    advance(tilted, 12);

    expect(Math.abs(tilted.x[bulb] - still.x[bulb])).toBeLessThan(0.05);
    expect(Math.abs(tilted.y[bulb] - still.y[bulb])).toBeLessThan(0.05);
  });

  it('lifts a pulled bulb and keeps it up for at least 0.22 s when let go at once', () => {
    const simulation = createGarland();
    simulation.lightUp();
    advance(simulation, 1);

    pullDown(simulation, 5, PULL_START_DISTANCE);
    advance(simulation, 0.05);
    simulation.release();
    advance(simulation, 0.15);

    expect(simulation.lift[5]).toBeGreaterThan(0.9);

    advance(simulation, 0.4);

    expect(simulation.lift[5]).toBeLessThan(0.05);
  });

  it('does not lift a tapped bulb', () => {
    const simulation = createGarland();
    simulation.lightUp();
    advance(simulation, 1);
    const bulbNode = simulation.ropeCount + 5;
    let maxLift = 0;

    simulation.press(simulation.x[bulbNode], simulation.y[bulbNode], true);
    advance(simulation, 0.1, () => {
      maxLift = Math.max(maxLift, simulation.lift[5]);
    });
    simulation.release();
    advance(simulation, 0.5, () => {
      maxLift = Math.max(maxLift, simulation.lift[5]);
    });

    expect(maxLift).toBeLessThan(0.01);
  });
});

describe('GarlandSimulation rest', () => {
  it('comes to rest a while after the start and wakes under a finger', () => {
    const simulation = createGarland();
    simulation.lightUp();
    advance(simulation, 1);

    expect(simulation.isAtRest()).toBe(false);

    advance(simulation, 30);

    expect(simulation.isAtRest()).toBe(true);

    const bulbNode = simulation.ropeCount + 5;
    simulation.press(simulation.x[bulbNode], simulation.y[bulbNode], true);

    expect(simulation.isAtRest()).toBe(false);
  });

  it('wakes when the card tilts or the device turns', () => {
    const simulation = createGarland();
    simulation.lightUp();
    advance(simulation, 30);

    simulation.setCardTilt(0.5, 0);

    expect(simulation.isAtRest()).toBe(false);

    simulation.setCardTilt(0, 0);
    advance(simulation, 30);
    simulation.setGravity(0.3, 1, 0);

    expect(simulation.isAtRest()).toBe(false);
  });

  it('keeps the lights static only once all bulbs are out', () => {
    const simulation = createGarland();
    simulation.lightUp();
    advance(simulation, 30);

    expect(simulation.areLightsStatic()).toBe(false);

    swipeAcross(simulation, false);
    advance(simulation, 30);

    expect(simulation.isAtRest()).toBe(true);
    expect(simulation.areLightsStatic()).toBe(true);
  });
});

describe('Garland wear', () => {
  it('sparks from the 3rd to the 15th slip and tears from the 5th to the 25th, 3 slips after sparks or later', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
    expect(getGarlandDamage()).toMatchObject({ snapCount: 0, sparkAt: 3, breakAt: 6 });

    resetGarlandDamage();
    jest.spyOn(Math, 'random').mockReturnValue(0.9999);
    expect(getGarlandDamage()).toMatchObject({ snapCount: 0, sparkAt: 15, breakAt: 25 });

    jest.restoreAllMocks();

    for (let attempt = 0; attempt < 200; attempt++) {
      resetGarlandDamage();
      const { sparkAt, breakAt } = getGarlandDamage();
      expect(sparkAt).toBeGreaterThanOrEqual(3);
      expect(sparkAt).toBeLessThanOrEqual(15);
      expect(breakAt).toBeGreaterThanOrEqual(5);
      expect(breakAt).toBeLessThanOrEqual(25);
      expect(breakAt - sparkAt).toBeGreaterThanOrEqual(3);
    }
  });

  it('does not count a pulled bulb that is let go before it slips away', () => {
    const simulation = createGarland();
    simulation.lightUp();
    advance(simulation, 1);

    pullDown(simulation, 5, 30);
    advance(simulation, 0.3);
    simulation.release();
    advance(simulation, 0.5);

    expect(getGarlandDamage().snapCount).toBe(0);
  });

  it('sparks from the slip `sparkAt` on, tears on the slip `breakAt` and goes dark', () => {
    // The garland sparks from the 3rd slip and tears on the 6th
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const simulation = createGarland();
    const feedback: GarlandFeedback[] = [];
    simulation.onFeedback = (kind) => feedback.push(kind);
    simulation.lightUp();
    advance(simulation, 1);
    let hasSparked = false;
    function watchSparks() {
      hasSparked ||= simulation.sparkCount > 0;
    }

    pullUntilSlip(simulation, 5, watchSparks);
    pullUntilSlip(simulation, 5, watchSparks);

    expect(feedback.filter((kind) => kind === 'snap')).toHaveLength(2);
    expect(hasSparked).toBe(false);

    pullUntilSlip(simulation, 5, watchSparks);

    expect(hasSparked).toBe(true);
    expect(getTornLinks(simulation)).toEqual([]);
    expect(Array.from(simulation.intensity).filter((level) => level > 0.5).length).toBeGreaterThan(0);

    pullUntilSlip(simulation, 5);
    pullUntilSlip(simulation, 5);

    expect(getTornLinks(simulation)).toEqual([]);

    pullUntilSlip(simulation, 5);

    expect(feedback.filter((kind) => kind === 'break')).toHaveLength(1);
    const tornLinks = getTornLinks(simulation);
    expect(tornLinks).toHaveLength(1);
    const [link] = tornLinks;
    expect(Math.hypot(
      simulation.x[link + 1] - simulation.x[link],
      simulation.y[link + 1] - simulation.y[link],
    )).toBeGreaterThan(10);
    expect(Array.from(simulation.intensity).every((level) => level === 0)).toBe(true);
    expect(simulation.ledLevel).toBe(0);

    simulation.press(BOX_X, BOX_Y, true);
    simulation.release();

    expect(simulation.mode).toBe(GarlandMode.Steady);

    hasSparked = false;
    advance(simulation, 1);
    pullUntilSlip(simulation, 5, watchSparks);

    expect(getGarlandDamage().snapCount).toBe(7);
    expect(getTornLinks(simulation)).toEqual([link]);
    expect(hasSparked).toBe(false);
  });

  it('hangs torn from the start, dark and without a burst, once another garland of the page has torn', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const torn = createGarland();
    torn.lightUp();
    advance(torn, 1);
    for (let slip = 0; slip < 6; slip++) pullUntilSlip(torn, 5);

    const garland = createGarland();
    garland.lightUp();
    let hasSparked = false;
    advance(garland, 1, () => {
      hasSparked ||= garland.sparkCount > 0;
    });

    expect(getTornLinks(garland)).toEqual(getTornLinks(torn));
    expect(hasSparked).toBe(false);
    expect(Array.from(garland.intensity).every((level) => level === 0)).toBe(true);
  });

  it('sparks by the sockets of the pulled bulbs 9 times out of 10, evenly among them', () => {
    jest.spyOn(Math, 'random').mockImplementation(randomSequence(7));
    Object.assign(getGarlandDamage(), { sparkAt: 1, breakAt: 99 });
    const simulation = createGarland();
    simulation.lightUp();
    advance(simulation, 1);

    pullUntilSlip(simulation, 2);
    const counts = countFlashes(simulation, 150);
    const total = counts.reduce((sum, count) => sum + count, 0);

    expect(total).toBeGreaterThan(90);
    // 0.9 of the flashes by the pulled socket, and 1 / 13 of the other 0.1 too
    expect(counts[2] / total).toBeGreaterThan(0.82);
    expect(counts[2] / total).toBeLessThan(0.98);

    pullUntilSlip(simulation, 9);
    pullUntilSlip(simulation, 2);
    const twoCounts = countFlashes(simulation, 150);
    const twoTotal = twoCounts.reduce((sum, count) => sum + count, 0);

    expect((twoCounts[2] + twoCounts[9]) / twoTotal).toBeGreaterThan(0.82);
    expect((twoCounts[2] + twoCounts[9]) / twoTotal).toBeLessThan(0.98);
    expect(twoCounts[2] / twoTotal).toBeGreaterThan(0.32);
    expect(twoCounts[9] / twoTotal).toBeGreaterThan(0.32);
  });

  it('tears again from 2 to 5 slips after each tear', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
    Object.assign(getGarlandDamage(), { snapCount: 9 });
    addGarlandTear(30);

    expect(getGarlandDamage()).toMatchObject({ breakAt: 11, breakLinks: [30] });

    jest.spyOn(Math, 'random').mockReturnValue(0.9999);
    addGarlandTear(50);

    expect(getGarlandDamage()).toMatchObject({ breakAt: 14, breakLinks: [30, 50] });
  });

  it('tears a torn piece towards its farther hook, and drops a piece left on no hook', () => {
    // The garland tears on the 6th slip, and then on every 2nd one
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const simulation = createGarland();
    const feedback: GarlandFeedback[] = [];
    simulation.onFeedback = (kind) => feedback.push(kind);
    simulation.lightUp();
    advance(simulation, 1);
    const { attach } = simulation;
    for (let slip = 0; slip < 6; slip++) pullUntilSlip(simulation, 5);

    // Bulb 5 at x 162 is left of the middle and tears the wire on its right, so the piece of bulbs 6 to 12 holds on the
    // hooks at x 230 and 311 and on the right end
    expect(getTornLinks(simulation)).toEqual([attach[5]]);

    // The outermost holds of that piece are the hook at x 230, 41 to the left of bulb 9, and the end at x 368
    pullUntilSlip(simulation, 9);
    pullUntilSlip(simulation, 9);

    expect(feedback.filter((kind) => kind === 'tear')).toHaveLength(1);
    expect(getTornLinks(simulation)).toEqual([attach[5], attach[9]]);
    expect(Array.from(simulation.opacity).every((opacity) => opacity === 1)).toBe(true);
    expect(simulation.sparkCount).toBe(0);

    // The piece of bulbs 0 to 5 holds only on the left end and the hooks at x 67 and 148, all left of bulb 5
    const bulbNode = simulation.ropeCount + 5;
    pullUntilSlip(simulation, 5);
    pullDown(simulation, 5, SLIP_DISTANCE);
    advance(simulation, 0.1);
    simulation.release();

    expect(getTornLinks(simulation)).toEqual([attach[5] - 1, attach[5], attach[9]]);
    expect(feedback.filter((kind) => kind === 'tear')).toHaveLength(2);

    const tornY = simulation.y[bulbNode];
    advance(simulation, 0.2);

    const fallingOpacity = getBulbOpacity(simulation, 5);
    expect(fallingOpacity).toBeGreaterThan(0);
    expect(fallingOpacity).toBeLessThan(1);
    expect(simulation.y[bulbNode]).toBeGreaterThan(tornY + 10);
    expect(getBulbOpacity(simulation, 4)).toBe(1);

    advance(simulation, 0.3);
    const goneX = simulation.x[bulbNode];
    const goneY = simulation.y[bulbNode];
    advance(simulation, 0.5);

    expect(getBulbOpacity(simulation, 5)).toBe(0);
    expect(simulation.x[bulbNode]).toBe(goneX);
    expect(simulation.y[bulbNode]).toBe(goneY);
    expect(simulation.hitTest(goneX, goneY)).toBe(false);

    const garland = createGarland();

    expect(getTornLinks(garland)).toEqual(getTornLinks(simulation));
    expect(getBulbOpacity(garland, 5)).toBe(0);
    expect(Array.from({ length: BULB_COUNT }, (_, bulb) => getBulbOpacity(garland, bulb)).filter((opacity) => !opacity))
      .toHaveLength(1);
  });
});
