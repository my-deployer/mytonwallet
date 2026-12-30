import type { GlassMoment } from '../glass/artwork';
import type { GlassFrame } from '../glass/frame';
import type { Vec3 } from '../glass/math';
import type { GlassMesh } from '../glass/mesh';
import type { Snowbank } from '../glass/snowbank';

import { settle } from '../glass/artwork';
import { getEdgeTint } from '../glass/logo';
import { clamp, mix3 } from '../glass/math';
import { createCoin } from '../glass/plates';
import { createPose } from '../glass/pose';
import { createHeap } from '../glass/snowbank';
import { SURFACES, TINTS } from '../glass/surfaces';
import { createHanger, makeHangerParts } from './hanger';

interface FinaleCoinParts {
  coin: GlassMesh;
  snow: GlassMesh;
  hanger: Awaited<ReturnType<typeof makeHangerParts>>;
}

interface CoinPlace {
  /** Of the coin's middle on the board */
  height: number;
  scale: number;
  /** Of the screen, toward which the string fades out */
  top: number;
}

export const COIN_RADIUS = 134;
/** The snow on the coin, with the ornament's cap in the fold between its swells */
const SNOW: Snowbank = {
  depth: -3,
  swells: [
    { place: [0, 0], reach: [48, 22], height: 13.5 }, { place: [-41, 1], reach: [37, 21.5], height: 18 },
    { place: [39, 0], reach: [36, 19.5], height: 14.5 },
  ],
};
const TURN_DURATION = 1.7;

/** In the coin's own points over its middle: the cap, which stands in the snow, and the eyelet over it */
const CAP_HEIGHT = 138;
const CAP_RADIUS = 18;
const EYELET_HEIGHT = 171;
const EYELET_RADIUS = 10;
/** How far over the coin's middle its eyelet ends, at the full size */
export const COIN_TOP = EYELET_HEIGHT + EYELET_RADIUS;
/** Where the string is tied, over the top of any screen */
const KNOT_HEIGHT = 640;
const STRING_OPACITY = 0.6;

export async function makeFinaleCoinParts(): Promise<FinaleCoinParts> {
  return { coin: createCoin(), snow: await createHeap(SNOW), hanger: await makeHangerParts() };
}

/**
 * A large coin with snow on its edge, hung as an ornament. It comes down on its string and turns around once on the
 * way. `logo` covers both its faces.
 */
export function createFinaleCoin({ coin, snow, hanger: hangerParts }: FinaleCoinParts, logo: HTMLCanvasElement) {
  const hanger = createHanger(hangerParts);
  const rim = getEdgeTint(logo) ?? TINTS.blue;

  return {
    addTo(frame: GlassFrame, moment: GlassMoment, { height, scale, top }: CoinPlace) {
      const turn = 360 * (moment.getProgress(0, TURN_DURATION) - 1);
      const drop = (KNOT_HEIGHT - height) * settle(moment.time, 1.5, 4.8);
      const swing = 1.6 * settle(moment.time, 2.6, 0.9);
      const knot: Vec3 = [0, KNOT_HEIGHT + drop, 0];
      const pose = createPose(knot, { roll: swing }).place(createPose([0, height - KNOT_HEIGHT, 0], {
        yaw: turn - 14 + 9 * moment.sway(5.6) + moment.turn, pitch: 8, roll: swing, scale,
      }));
      const coinPose = pose.place(createPose([0, 0, 0], { scale: COIN_RADIUS }));
      // While the coin is over the screen, so is a short piece of the string
      const end = pose.transform([0, COIN_TOP, 0]);
      const start = mix3(end, knot, clamp((top - end[1]) / (knot[1] - end[1]), 0.1, 1));
      frame.addLine({
        points: [start, end], width: 1.5, glow: 0.08, opacity: STRING_OPACITY, startOpacity: 0,
      });
      frame.addBodies(
        hanger.placeEyelet(pose, EYELET_HEIGHT, EYELET_RADIUS),
        hanger.placeCap(pose, CAP_HEIGHT, CAP_RADIUS),
        {
          mesh: coin, pose: coinPose, tint: rim, surface: SURFACES.enamel, picture: logo,
        },
        {
          mesh: snow, pose: coinPose, tint: TINTS.snow, surface: SURFACES.snow,
        },
      );
    },
  };
}
