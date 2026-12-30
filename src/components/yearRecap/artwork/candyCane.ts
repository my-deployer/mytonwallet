import type { GlassBody } from '../glass/frame';
import type { Vec2, Vec3 } from '../glass/math';
import type { GlassMesh } from '../glass/mesh';
import type { GlassPose } from '../glass/pose';

import { add3, scale3 } from '../glass/math';
import { createStripe, createTube } from '../glass/mesh';
import { createPose } from '../glass/pose';
import { createSnowbank } from '../glass/snowbank';
import { SURFACES, TINTS } from '../glass/surfaces';

/** Where it sticks in the snow, leaning to the right */
const PLACE: Vec3 = [116, 18, 50];
const ROLL = -12;
const YAW = 14;
const RADIUS = 6.4;
/**
 * How deep it is in the snow, how high its straight part is over it, how wide its hook bends and how far that comes
 * down
 */
const DEPTH = 10;
const HEIGHT = 47;
const BEND = 14.5;
const DROP = 6.5;
const STRIPE = { pitch: 21.5, share: 0.46 };
const FLIGHT = 0.4;
/**
 * It flies in from over the screen: how much farther to the right and nearer to the viewer it is there, and how far
 * over it
 */
const WAY = { right: 70, near: 90, margin: 60 };
/** The snow it pushes up, half of which is under the surface */
const HEAP = { depth: 3, swells: [{ place: [1, 2] as Vec2, reach: [18, 13] as Vec2, height: 6.5 }] };

/** Up the straight part of the cane, over its hook to the right and down to its tip. The snow's surface is at 0. */
const PATH: Vec3[] = [
  [0, -DEPTH, 0],
  [0, HEIGHT / 2, 0],
  ...Array.from({ length: 25 }, (_, step): Vec3 => {
    const angle = step / 24 * Math.PI;

    return [BEND * (1 - Math.cos(angle)), HEIGHT + BEND * Math.sin(angle), 0];
  }),
  [2 * BEND, HEIGHT - DROP, 0],
];

interface CandyCaneParts {
  cane: GlassMesh;
  stripe: GlassMesh;
  heap: GlassMesh;
}

export async function makeCandyCaneParts(): Promise<CandyCaneParts> {
  return {
    cane: createTube(PATH, RADIUS),
    stripe: createStripe(PATH, { radius: RADIUS, ...STRIPE }),
    heap: await createSnowbank(HEAP, 64),
  };
}

/** A candy cane that flies in and sticks in the snow beside the boxes */
export function createCandyCane({ cane, stripe, heap }: CandyCaneParts) {
  /** The cane over the `ground`, `elapsed` seconds after it has started to fall from `top` on the screen */
  function place(ground: GlassPose, top: number, elapsed: number): GlassBody[] {
    if (elapsed <= 0) return [];

    const fall = Math.min(1, elapsed / FLIGHT);
    const landed = Math.max(0, elapsed - FLIGHT);
    const way = scale3([WAY.right, top + WAY.margin - ground.position[1], WAY.near], 1 - fall * fall);
    // It trembles after it has stuck
    const tremble = 9 * Math.exp(-6 * landed) * Math.sin(24 * landed);
    const pose = ground.place(createPose(add3(PLACE, way), { yaw: YAW, roll: ROLL + tremble }));

    return [
      {
        mesh: cane, pose, tint: TINTS.sugar, surface: SURFACES.lacquer,
      },
      {
        mesh: stripe, pose, tint: TINTS.red, surface: SURFACES.lacquer,
      },
      {
        mesh: heap,
        pose: ground.place(createPose(PLACE, { scale: Math.min(1, landed / 0.2) })),
        tint: TINTS.snow,
        surface: SURFACES.snow,
        noShadow: true,
      },
    ];
  }

  return { place };
}

/** Whether it is over a place of the ground, x and z */
export function getIsUnderCandyCane([x, z]: Vec2) {
  return Math.abs(x - PLACE[0] - BEND) < BEND + 2 * RADIUS && Math.abs(z - PLACE[2]) < 2 * RADIUS;
}
