import type { GlassArtwork } from '../glass/artwork';
import type { GlassLight } from '../glass/frame';
import type { Vec2, Vec3 } from '../glass/math';
import type { Snowbank } from '../glass/snowbank';
import type { GlassTint } from '../glass/surfaces';
import type { GlassTypesetter } from '../glass/typesetter';
import type { ConfettiFloor } from './confetti';

import { addBackdrop, addSnowfall, settle } from '../glass/artwork';
import { GlassFrame } from '../glass/frame';
import { add2, add3, subtract2 } from '../glass/math';
import { GlassCounter } from '../glass/numbers';
import { createPose } from '../glass/pose';
import { giveWay } from '../glass/slices';
import { createSnowbank, getSnowHeight } from '../glass/snowbank';
import { SURFACES, TINTS } from '../glass/surfaces';
import { createTurnPose } from '../glass/turntable';
import { inWorkshop } from '../glass/workshop';
import { createCandyCane, getIsUnderCandyCane, makeCandyCaneParts } from './candyCane';
import { createConfetti, makeConfettiParts } from './confetti';
import {
  createBow, createPresent, getIsOverPresent, makePresentParts,
} from './present';

interface GiftsOptions {
  /** Over the number */
  title: string;
  count: number;
  /** A mark before the number */
  unit: HTMLCanvasElement;
  /** Makes the text of `count` and of the numbers it counts up through */
  format: (count: number) => string;
}

/** How far above the screen the box falls from */
const DROP_MARGIN = 40;

/** The middle of the snow, which the viewer looks at from a little above */
const GROUND = createPose([0, -101, 0], { pitch: 11 });
/**
 * The lower box stands on the first swell and presses down the snow at its nearest corner, and the cane sticks in the
 * last one
 */
const BANK: Snowbank = {
  depth: 4,
  swells: [
    { place: [0, -12], reach: [140, 78], height: 17 }, { place: [-117, -14], reach: [54, 54], height: 23 },
    { place: [118, -40], reach: [56, 46], height: 25 }, { place: [-113, 46], reach: [65, 47], height: 19 },
    { place: [-12, 68], reach: [62, 38], height: 20 }, { place: [66, 62], reach: [46, 42], height: 14.5 },
    { place: [130, 34], reach: [50, 54], height: 22 },
  ],
};

/**
 * Wrapped in foil of these colors, which gets deeper where it reflects the ground, with large snowflakes of the last
 * one
 */
const LOWER_FOIL: GlassTint = { light: [0.92, 0.50, 1], dark: [0.40, 0.09, 0.78], edge: [1, 0.10, 0.60] };
const UPPER_FOIL: GlassTint = { light: [1, 0.62, 0.84], dark: [0.88, 0.06, 0.46], edge: [0.46, 0.12, 0.90] };
/** The sizes of the boxes without their lids, in points */
const LOWER_SIZE: Vec3 = [180, 132, 160];
const UPPER_SIZE: Vec3 = [144, 113, 115];
const LOWER_PLACE: Vec3 = [0, 9, -14];
const LOWER_YAW = -13;
/** How the upper box stands on the lower one: how far from the middle of the lid, x and z, and how it is turned */
const UPPER_SHIFT: Vec2 = [3, 2];
const UPPER_YAW = 25;
/** In widths of the upper box */
const BOW_SIZE = 0.68;

/** The boxes fall one after another */
const FALL_DURATION = 0.36;
const UPPER_START = 0.62;
const CANE_START = 1.05;

const SPLASH_COUNT = 22;
const SPLASH_DURATION = 0.75;

/** How tall the mark before the number is, in heights of the number's capitals */
const UNIT_HEIGHT = 0.88;

/** How far from the edges of the lower lid and from the upper box confetti comes down between them */
const LEDGE_MARGIN = 7;

const makeParts = inWorkshop('gifts', async () => ({
  bank: await createSnowbank(BANK),
  lower: makePresentParts(LOWER_SIZE),
  upper: makePresentParts(UPPER_SIZE),
  bow: createBow(),
  cane: await makeCandyCaneParts(),
  confetti: makeConfettiParts(),
}));

/**
 * The number of Telegram gifts under two boxes that fall on top of each other beside a candy cane, in a shower of
 * confetti
 */
export async function createGiftsArtwork(typesetter: GlassTypesetter, {
  title, count, unit, format,
}: GiftsOptions): Promise<GlassArtwork> {
  const { bank, bow, ...parts } = await makeParts();
  const lower = createPresent(LOWER_SIZE, LOWER_FOIL, parts.lower);
  const upper = createPresent(UPPER_SIZE, UPPER_FOIL, parts.upper);
  const cane = createCandyCane(parts.cane);
  const confetti = createConfetti(parts.confetti, (place) => getConfettiFloor(place, lower.ribbonTop));
  await giveWay();
  const number = new GlassCounter(typesetter, {
    title, value: count, unit, unitHeight: UNIT_HEIGHT, format: (value) => format(Math.round(value)),
  });

  return {
    createFrame(moment, board) {
      const { time } = moment;
      const { maxY } = board.screen;
      const frame = new GlassFrame();
      addBackdrop(frame, moment, board.screen);
      const scene = new GlassFrame();
      scene.addBodies({
        mesh: bank,
        pose: GROUND.place(createPose([0, 0, 0], { scale: moment.spring(0) })),
        tint: TINTS.snow,
        surface: SURFACES.snow,
      });

      const top = maxY + DROP_MARGIN;
      const landed = time - FALL_DURATION;
      const upperLanded = time - UPPER_START - FALL_DURATION;
      // The lower box shakes again under the upper one
      const shake = 3.5 * settle(landed, 0.36, 5) - (upperLanded < 0 ? 0 : 1.6 * settle(upperLanded, 0.3, 6));
      const lowerPose = GROUND.place(createPose(
        add3(LOWER_PLACE, [0, getDropHeight(top - GROUND.position[1], time), 0]), { yaw: LOWER_YAW, roll: shake },
      ));
      scene.addBodies(...lower.place(lowerPose));
      if (time > UPPER_START) {
        const height = lower.height + getDropHeight(top - lowerPose.position[1], time - UPPER_START);
        const upperPose = lowerPose.place(createPose(
          [UPPER_SHIFT[0], height, UPPER_SHIFT[1]], { yaw: UPPER_YAW, roll: 4 * settle(upperLanded, 0.34, 6) },
        ));
        scene.addBodies(...upper.place(upperPose), {
          mesh: bow,
          pose: upperPose.place(createPose([0, upper.ribbonTop, 0], { scale: BOW_SIZE * UPPER_SIZE[0] })),
          tint: TINTS.pearl,
          surface: SURFACES.pearl,
        });
      }
      scene.addBodies(...cane.place(GROUND, maxY, time - CANE_START), ...confetti.place(GROUND, time));
      addSplash(scene, landed);
      frame.addScene(scene, createTurnPose(GROUND, moment.turn));
      addSnowfall(frame, moment, board.screen);
      number.addTo(frame, moment, board);

      return frame;
    },
  };
}

/** How far over its place a box is `elapsed` seconds after it has started to fall from `height` */
function getDropHeight(height: number, elapsed: number) {
  const share = Math.min(1, elapsed / FALL_DURATION);

  return height * (1 - share * share);
}

/** Adds the snow that the lower box throws up `elapsed` seconds after its landing */
function addSplash(frame: GlassFrame, elapsed: number) {
  if (elapsed <= 0 || elapsed >= SPLASH_DURATION) return;

  const share = elapsed / SPLASH_DURATION;
  frame.addLights(...Array.from({ length: SPLASH_COUNT }, (_, index): GlassLight => {
    const across = 2 * (index + 0.5) / SPLASH_COUNT - 1;
    const vigor = 0.6 + 0.4 * Math.sin(index * 2.4);

    return {
      kind: 'dot',
      position: GROUND.transform([across * (110 + 80 * share), 24 + 4 * share * (1 - share) * 90 * vigor, 80]),
      size: (7 + 7 * vigor) * (1 - share),
      opacity: 0.9,
    };
  }));
}

/**
 * What confetti comes down on at a place of the ground, x and z. `lidTop` is how high the lower box is with its ribbon.
 */
function getConfettiFloor(place: Vec2, lidTop: number): ConfettiFloor {
  const lowerMiddle: Vec2 = [LOWER_PLACE[0], LOWER_PLACE[2]];
  const fromLower = subtract2(place, lowerMiddle);
  const fromUpper = subtract2(place, add2(lowerMiddle, UPPER_SHIFT));
  if (getIsOverPresent(fromUpper, UPPER_SIZE, LOWER_YAW + UPPER_YAW, LEDGE_MARGIN)) return 'blocked';
  if (getIsOverPresent(fromLower, LOWER_SIZE, LOWER_YAW, -LEDGE_MARGIN)) return LOWER_PLACE[1] + lidTop;
  if (getIsOverPresent(fromLower, LOWER_SIZE, LOWER_YAW, LEDGE_MARGIN) || getIsUnderCandyCane(place)) return 'blocked';

  return getSnowHeight(BANK, place);
}
