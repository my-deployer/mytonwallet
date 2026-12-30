import type { GlassArtwork, GlassMoment } from '../glass/artwork';
import type { GlassBody, GlassFrame as Frame, GlassLight } from '../glass/frame';
import type { Vec2, Vec3 } from '../glass/math';
import type { GlassPose } from '../glass/pose';
import type { Snowbank } from '../glass/snowbank';
import type { GlassTint } from '../glass/surfaces';
import type { GlassTypesetter } from '../glass/typesetter';

import { addBackdrop, addSnowfall, settle } from '../glass/artwork';
import { GlassFrame } from '../glass/frame';
import {
  clamp, getFraction, mix, smoothstep,
} from '../glass/math';
import { GlassCounter } from '../glass/numbers';
import { createPose } from '../glass/pose';
import { giveWay } from '../glass/slices';
import { createSnowbank, getSnowHeight } from '../glass/snowbank';
import { createEvenTint, SURFACES, TINTS } from '../glass/surfaces';
import { createTurnPose } from '../glass/turntable';
import { inWorkshop } from '../glass/workshop';
import { createTelegramStar, STAR_MESH_RADIUS } from './telegramStar';

interface StarsOptions {
  /** Over the number */
  title: string;
  count: number;
  /** The mark before the number */
  unit?: HTMLCanvasElement;
  /** Makes the text of `count` and of the numbers it counts up through */
  format: (count: number) => string;
}

/** How far above the screen everything falls from */
const DROP_MARGIN = 40;

/** The middle of the snow, which the viewer looks at from a little above */
const GROUND = createPose([0, -101, 0], { pitch: 11 });
/** The large star stands on the two swells in the back, and the small ones lie on the four in front of them */
const BANK: Snowbank = {
  swells: [
    { place: [-58, -22], reach: [104, 50], height: 16 }, { place: [74, -20], reach: [88, 48], height: 26 },
    { place: [-100, 32], reach: [70, 53], height: 23 }, { place: [0, 52], reach: [53, 43], height: 20.5 },
    { place: [84, 43], reach: [49, 43], height: 22 }, { place: [135, 6], reach: [43, 44], height: 18 },
  ],
};

const GOLD: GlassTint = { light: [1, 0.72, 0.09], dark: [1, 0.70, 0.08], edge: [1, 0.70, 0.08] };
const HALO: Vec3 = [1, 0.80, 0.27];

/**
 * The large star: its size, where the snow holds it, how far above that place its middle is and how it is turned, in
 * degrees
 */
const STAR_RADIUS = 166;
const STAR_FOOT_DEPTH = -14;
const STAR_HEIGHT = 146;
const STAR_ROLL = 7;
const STAR_YAW = -16;
const STAR_FALL = 0.42;
/** How thick the snow on it is, in points, and how steep a side it stays on, from 0 to 1 */
const STAR_SNOW = 11;
const STAR_SNOW_STEEPNESS = 0.30;
const SPRINKLE_TINTS = ([
  [1, 0.42, 0.66], [1, 1, 1], [0.16, 0.56, 1], [0.30, 0.86, 0.62], [0.98, 0.24, 0.26], [0.66, 0.46, 1],
] as Vec3[]).map(createEvenTint);

/** The snow flying up from under the large star */
const SPLASH_COUNT = 22;
const SPLASH_DURATION = 0.75;

/**
 * The stars around it: where on the snow they lie, how far over it, how large they are and how they are turned, in
 * degrees
 */
const PILE: { place: Vec2; lift: number; radius: number; yaw: number; pitch: number; roll: number }[] = [
  {
    place: [-80, 66], lift: 5, radius: 24, yaw: 14, pitch: -46, roll: -12,
  }, {
    place: [73, 70], lift: 3, radius: 23, yaw: -10, pitch: -50, roll: -12,
  }, {
    place: [-6, 72], lift: 5, radius: 23, yaw: 6, pitch: -52, roll: 8,
  }, {
    place: [-132, 46], lift: 9, radius: 20, yaw: 30, pitch: -40, roll: 34,
  }, {
    place: [132, 28], lift: 7, radius: 20, yaw: -26, pitch: -36, roll: 10,
  },
];
const PILE_START = 0.45;
const PILE_INTERVAL = 0.09;
const PILE_FALL = 0.45;
/** How much nearer to the viewer they start, so that they pass the large one */
const PILE_APPROACH = 90;

/**
 * The stars that keep falling behind the snow: how far to the side, how large they are and the share of the way they
 * start at
 */
const SHOWER = [
  { x: -132, radius: 13, phase: 0 }, { x: 118, radius: 15, phase: 0.05 }, { x: -52, radius: 11, phase: 0.12 },
  { x: 70, radius: 12, phase: 0.18 }, { x: 164, radius: 11, phase: 0.25 }, { x: -166, radius: 14, phase: 0.30 },
  { x: 14, radius: 12, phase: 0.36 }, { x: -98, radius: 11, phase: 0.43 }, { x: 134, radius: 13, phase: 0.49 },
  { x: -22, radius: 12, phase: 0.56 },
];
const SHOWER_START = 1.3;
const SHOWER_PERIOD = 6.5;
const SHOWER_DEPTH = -110;

const makeParts = inWorkshop('stars', async () => ({
  star: await createTelegramStar({
    snowThickness: STAR_SNOW / STAR_RADIUS, snowSteepness: STAR_SNOW_STEEPNESS, colorCount: SPRINKLE_TINTS.length,
  }),
  bank: await createSnowbank(BANK),
}));

/**
 * The number of Telegram Stars under a large golden star with sprinkles, which has fallen into the snow with smaller
 * ones around it
 */
export async function createStarsArtwork(typesetter: GlassTypesetter, {
  title, count, unit, format,
}: StarsOptions): Promise<GlassArtwork> {
  const { star: { bodies, snow, sprinkles }, bank } = await makeParts();
  const pileHeights = PILE.map(({ place, lift }) => (getSnowHeight(BANK, place) ?? 0) + lift);
  await giveWay();
  const number = new GlassCounter(typesetter, {
    title, value: count, unit, format: (value) => format(Math.round(value)),
  });

  function placeStar(pose: GlassPose) {
    return bodies.map((mesh): GlassBody => ({
      mesh, pose, tint: GOLD, surface: SURFACES.enamel,
    }));
  }

  function addStar(frame: Frame, top: number, moment: GlassMoment) {
    const fall = clamp(moment.time / STAR_FALL, 0, 1);
    const elapsed = moment.time - STAR_FALL;
    const foot = GROUND.place(createPose([0, (top + STAR_RADIUS) * (1 - fall * fall), STAR_FOOT_DEPTH], {
      roll: STAR_ROLL + 6 * settle(elapsed, 1.1, 3.2),
    }));
    const pose = foot.place(createPose([0, STAR_HEIGHT, 0], {
      yaw: STAR_YAW, scale: STAR_RADIUS / STAR_MESH_RADIUS,
    }));
    frame.addLights({
      kind: 'glow',
      position: foot.transform([0, STAR_HEIGHT, -90]),
      size: 3.1 * STAR_RADIUS * moment.getProgress(STAR_FALL, 0.8),
      color: HALO,
      opacity: 0.30 + 0.04 * moment.sway(3.8),
    });
    frame.addBodies(
      ...placeStar(pose),
      {
        mesh: snow, pose, tint: TINTS.snow, surface: SURFACES.snow,
      },
      ...sprinkles.map((mesh, index) => ({
        mesh, pose, tint: SPRINKLE_TINTS[index], surface: SURFACES.enamel,
      })),
    );
    addSplash(frame, elapsed);
  }

  function addPiledStar(frame: Frame, index: number, top: number, moment: GlassMoment) {
    const {
      place, radius, yaw, pitch, roll,
    } = PILE[index];
    const start = PILE_START + PILE_INTERVAL * index;
    const side = index % 2 === 0 ? 1 : -1;
    const fall = clamp((moment.time - start) / PILE_FALL, 0, 1);
    if (fall <= 0) return;

    const away = 1 - fall * fall;
    const rocking = 10 * settle(moment.time - start - PILE_FALL, 0.6, 6);
    const height = pileHeights[index] + (top - GROUND.position[1]) * away;
    frame.addBodies(...placeStar(GROUND.place(createPose([place[0], height, place[1] + PILE_APPROACH * away], {
      yaw: yaw + side * 60 * away,
      pitch: pitch + rocking,
      roll: roll + side * 120 * away,
      scale: radius / STAR_MESH_RADIUS,
    }))));
  }

  function addShower(frame: Frame, top: number, moment: GlassMoment) {
    SHOWER.forEach(({ x, radius, phase }, index) => {
      const way = (moment.time - SHOWER_START) / SHOWER_PERIOD - phase;
      if (way <= 0) return;

      const share = getFraction(way);
      const bottom = GROUND.position[1] - 10;
      const place: Vec3 = [x + 6 * moment.sway(3.3, phase), mix(top, bottom, share), SHOWER_DEPTH];
      frame.addBodies(...placeStar(createPose(place, {
        yaw: 50 * moment.sway(3.1, phase),
        pitch: 14,
        roll: (index % 2 === 0 ? 220 : -220) * way,
        scale: radius / STAR_MESH_RADIUS * (1 - smoothstep(0.93, 1, share)),
      })));
    });
  }

  return {
    createFrame(moment, board) {
      const frame = new GlassFrame();
      addBackdrop(frame, moment, board.screen);
      const top = board.screen.maxY + DROP_MARGIN;
      addShower(frame, top, moment);
      const scene = new GlassFrame();
      scene.addBodies({
        mesh: bank,
        pose: GROUND.place(createPose([0, 0, 0], { scale: moment.spring(0) })),
        tint: TINTS.snow,
        surface: SURFACES.snow,
      });
      addStar(scene, top, moment);
      PILE.forEach((_, index) => addPiledStar(scene, index, top, moment));
      frame.addScene(scene, createTurnPose(GROUND, moment.turn));
      addSnowfall(frame, moment, board.screen);
      number.addTo(frame, moment, board);

      return frame;
    },
  };
}

/** The snow that the large star throws up `elapsed` seconds after its landing */
function addSplash(frame: Frame, elapsed: number) {
  if (elapsed <= 0 || elapsed >= SPLASH_DURATION) return;
  const share = elapsed / SPLASH_DURATION;
  frame.addLights(...Array.from({ length: SPLASH_COUNT }, (_, index): GlassLight => {
    const across = 2 * (index + 0.5) / SPLASH_COUNT - 1;
    const vigor = 0.6 + 0.4 * Math.sin(index * 2.4);

    return {
      kind: 'dot',
      position: GROUND.transform([across * (90 + 95 * share), 24 + 4 * share * (1 - share) * 105 * vigor, 40]),
      size: (7 + 7 * vigor) * (1 - share),
      opacity: 0.9,
    };
  }));
}
