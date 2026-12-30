import type { GlassArtwork, GlassMoment } from '../glass/artwork';
import type { GlassFrame as Frame, GlassLight, GlassPicture } from '../glass/frame';
import type { Vec2, Vec3 } from '../glass/math';
import type { GlassTint } from '../glass/surfaces';
import type { GlassTypesetter } from '../glass/typesetter';

import { addBackdrop, addSnowfall } from '../glass/artwork';
import { EYE_DISTANCE, GlassFrame } from '../glass/frame';
import {
  add3, addScaled3, clamp, mix3, subtract3,
} from '../glass/math';
import { GlassCounter } from '../glass/numbers';
import { createPose, GlassPose } from '../glass/pose';
import { giveWay } from '../glass/slices';
import { createSnowbank } from '../glass/snowbank';
import { SURFACES, TINTS } from '../glass/surfaces';
import { inWorkshop } from '../glass/workshop';
import { createFlag, makeFlagParts } from './flag';
import {
  BANK_PLACE, createMountain, CREST_RISE, FOOT_HEIGHT, MOUNTAIN_BANK, RIDGE_REACH,
} from './mountain';

interface PeakOptions {
  /** Two or more of the year's balances with time and share of the highest balance from 0 to 1 */
  points: Vec2[];
  /** Over the amount */
  title: string;
  amount: number;
  /** Makes the text of `amount` and of the numbers it counts up through */
  format: (amount: number) => string;
  /** A square picture with a white logo on blue, whose white is printed on the flag */
  logo?: GlassPicture;
}

/** Where the mountain stands with all that is on it and around it, over the page's number and its title */
const SCENE = createPose([0, 28, 0], { scale: 0.93 });
/** How the whole of it is turned, and how far it turns to and fro, in degrees */
const MOUNTAIN_YAW = -9;
const MOUNTAIN_SWING = 6;
const MOUNTAIN_PITCH = 12;
const ICE: GlassTint = { light: [0.92, 1, 1], dark: [0.30, 0.55, 0.97], edge: [0.20, 0.44, 0.95] };
/**
 * The flag flies away from the board's end, to the left where the summit is this far to the right, as a share of the
 * ridge
 */
const LEFT_FLAG_SHARE = 0.4;

const CORE_WIDTH = 9;
const GOLD_WIDTH = 26.5;
const GLOW_WIDTH = 59.5;
const GLOW_STEP = 6;
/**
 * Which share of the way to the eye the line is brought closer, so that nothing covers it. The lights there are as much
 * smaller as they are closer, so they look their size.
 */
const LINE_SHARE = 0.1;
const LINE_SCALE = 1 - LINE_SHARE;
const WHITE: Vec3 = [1, 1, 1];
const GOLD_LIGHT: Vec3 = [1, 0.66, 0.16];
const WARM_LIGHT: Vec3 = [1, 0.93, 0.80];
const DRAWING_START = 0.4;
const DRAWING_DURATION = 1.25;
/** How often a glint runs along the finished line, and how long it takes */
const GLINT_PERIOD = 3.2;
const GLINT_DURATION = 1.3;
const SPARK_COUNT = 12;

const makeParts = inWorkshop('peak', async (points: Vec2[]) => ({
  mountain: await createMountain(points),
  flag: makeFlagParts(),
  bank: await createSnowbank(MOUNTAIN_BANK),
}));

/**
 * The year's balance as the ridge of a mountain of ice and snow, which turns slowly to and fro: spurs run down from it
 * on all sides, and a line of light runs along it to the flag on its summit
 */
export async function createPeakArtwork(typesetter: GlassTypesetter, {
  points, title, amount, format, logo,
}: PeakOptions): Promise<GlassArtwork> {
  const { mountain: { line, ice, snow }, flag: flagParts, bank } = await makeParts(points);
  const last = line.length - 1;
  const summitIndex = line.reduce((highest, [, y], index) => (y > line[highest][1] ? index : highest), 0);
  const summit = line[summitIndex];
  const summitStart = getPassingTime(summitIndex / last);
  const flag = createFlag(flagParts, summit[0] > RIDGE_REACH * LEFT_FLAG_SHARE ? -1 : 1, logo);
  await giveWay();
  const number = new GlassCounter(typesetter, {
    title, value: amount, isAmount: true, format,
  });

  /** The light that rises behind the summit */
  function addDawn(frame: Frame, moment: GlassMoment) {
    const glow = moment.spring(summitStart);
    const place = placeMountain(moment, 1).transform(summit);
    frame.lamps.push({
      position: add3(place, [0, 6, 37]), reach: 80, color: [1, 0.80, 0.45], strength: 0.4 * glow,
    });
    frame.addLights({
      kind: 'glow', position: add3(place, [0, 9, -140]), size: 300 * glow, color: [1, 0.62, 0.25], opacity: 0.32,
    });
  }

  /** The line up to its bright head, and later the glint that runs along it */
  function addLine(frame: Frame, moment: GlassMoment, mountain: GlassPose) {
    const head = getCourse(moment.time - DRAWING_START, DRAWING_DURATION);
    if (head <= 0) return;
    const drawn = [...line.slice(0, Math.floor(head * last) + 1), getLinePoint(head * last)]
      .map((point) => bringRidgePointCloser(point, mountain));
    frame.addLights(...drawn.filter((_, index) => index % GLOW_STEP === 0).map((position): GlassLight => ({
      kind: 'glow', position, size: GLOW_WIDTH * LINE_SCALE, color: [1, 0.6, 0.2], opacity: 0.09,
    })));
    frame.addLights(...drawn.map((position): GlassLight => ({
      kind: 'dot', position, size: GOLD_WIDTH * LINE_SCALE, color: GOLD_LIGHT, opacity: 0.16,
    })));
    frame.addLights(...drawn.map((position): GlassLight => ({
      kind: 'dot', position, size: CORE_WIDTH * LINE_SCALE,
    })));

    const rest = Math.max(0, moment.time - DRAWING_START - DRAWING_DURATION) % GLINT_PERIOD;
    const glint = head < 1 ? head : getCourse(rest - GLINT_PERIOD + GLINT_DURATION, GLINT_DURATION);
    frame.addLights({
      kind: 'glow',
      position: bringRidgePointCloser(getLinePoint(glint * last), mountain),
      size: 68 * LINE_SCALE,
      color: WARM_LIGHT,
      opacity: Math.min(1, 8 * glint * (1 - glint)),
    });
  }

  function getLinePoint(index: number) {
    const low = Math.floor(index);

    return mix3(line[low], line[Math.min(low + 1, last)], index - low);
  }

  /** The light thrown out of the summit as the line comes to it */
  function addBurst(frame: Frame, moment: GlassMoment, mountain: GlassPose) {
    const spread = moment.getProgress(summitStart, 1.3);
    const fading = 1 - moment.getProgress(summitStart + 0.25, 1.2);
    if (spread <= 0 || fading <= 0) return;
    const middle = add3(bringRidgePointCloser(summit, mountain), [0, 0, 4]);
    frame.addLights(
      {
        kind: 'glow',
        position: middle,
        size: (64 + 213 * spread) * LINE_SCALE,
        color: WARM_LIGHT,
        opacity: 0.8 * fading * fading,
      },
      {
        kind: 'ring', position: middle, size: 277 * spread * LINE_SCALE, color: WARM_LIGHT, opacity: 0.6 * fading,
      },
      ...Array.from({ length: SPARK_COUNT }, (_, index): GlassLight => {
        const isLarge = index % 2 === 0;
        const angle = (index + 0.3) / SPARK_COUNT * 2 * Math.PI;
        const reach = (isLarge ? 126 : 89) * spread;
        const way: Vec3 = [Math.cos(angle) * reach, Math.sin(angle) * reach - 28 * spread * spread, 0];

        return {
          kind: 'dot',
          position: addScaled3(middle, way, LINE_SCALE),
          size: (isLarge ? 9.6 : 6.4) * fading * Math.min(1, 2 * spread) * LINE_SCALE,
          color: index % 3 === 0 ? [1, 0.84, 0.36] : WHITE,
        };
      }),
    );
  }

  return {
    load: flag.load,

    createFrame(moment, board) {
      const frame = new GlassFrame();
      addBackdrop(frame, moment, board.screen);
      addDawn(frame, moment);
      const mountain = placeMountain(moment, moment.spring(0.1));
      const ground = placeMountain(moment, moment.spring(0));
      frame.addBodies(
        {
          mesh: ice, pose: mountain, tint: ICE, surface: SURFACES.ice, restScale: SCENE.scale,
        },
        {
          mesh: snow, pose: mountain, tint: TINTS.snow, surface: SURFACES.snow, restScale: SCENE.scale,
        },
        {
          mesh: bank, pose: ground.place(createPose(BANK_PLACE)), tint: TINTS.snow, surface: SURFACES.snow,
        },
      );
      flag.addTo(
        frame,
        moment,
        mountain.transform(subtract3(summit, [0, 8, 0])),
        SCENE.scale * moment.spring(summitStart + 0.12),
      );
      addLine(frame, moment, mountain);
      addBurst(frame, moment, mountain);
      addSnowfall(frame, moment, board.screen);
      number.addTo(frame, moment, board);

      return frame;
    },
  };
}

/** Where the mountain is when it has grown to `scale`: its foot stays in place as it grows and turns */
function placeMountain(moment: GlassMoment, scale: number) {
  const foot: Vec3 = [0, FOOT_HEIGHT, 0];
  const pose = createPose([0, 0, 0], {
    yaw: MOUNTAIN_YAW + MOUNTAIN_SWING * moment.sway(9) + moment.turn, pitch: MOUNTAIN_PITCH, scale,
  });

  return SCENE.place(new GlassPose(subtract3(foot, pose.transform(foot)), pose.rotation, scale));
}

/** Where a point of the ridge is on the snow, close enough to the eye that nothing covers it */
function bringRidgePointCloser([x, y, z]: Vec3, mountain: GlassPose) {
  return mix3(mountain.transform([x, y + CREST_RISE, z]), [0, 0, EYE_DISTANCE], LINE_SHARE);
}

/** How far along the line its head is after `elapsed` seconds, from 0 to 1, gathering speed and slowing down */
function getCourse(elapsed: number, duration: number) {
  return (1 - Math.cos(Math.PI * clamp(elapsed / duration, 0, 1))) / 2;
}

/** When the line's head has come a `share` of its way */
function getPassingTime(share: number) {
  return DRAWING_START + DRAWING_DURATION * Math.acos(1 - 2 * share) / Math.PI;
}
