import type { Vec3 } from './math';

import {
  addScaled3, getRemainder, mix, normalize3, scale3, smoothstep,
} from './math';
import { MeshBuilder } from './mesh';
import { mapInSlices } from './slices';

/**
 * The roots around the y axis: at which angle from the front to the right each one lies, how far it goes out of the
 * trunk and how high it starts to, in points
 */
const ROOTS = [
  { angle: -1.42, reach: 4.0, height: 26 }, { angle: -0.24, reach: 4.0, height: 21 },
  { angle: 1.16, reach: 4.0, height: 25 }, { angle: 2.36, reach: 3.8, height: 24 },
  { angle: 3.54, reach: 3.6, height: 24 },
];
/**
 * The ridges: at which angle each one is at the top, the root it runs down into, how far beside the root's middle it
 * gets there, in radians, how wide it is, as a share of the others, and how far it stands out of them, in points
 */
const RIDGES = [
  {
    angle: -1.72, root: 0, side: -0.10, width: 1, lift: 0,
  }, {
    angle: -1.15, root: 0, side: 0.12, width: 1, lift: 0,
  }, {
    angle: -0.58, root: 1, side: -0.12, width: 1.05, lift: 0.1,
  }, {
    angle: -0.01, root: 1, side: 0.13, width: 0.95, lift: -0.2,
  }, {
    angle: 0.56, root: 2, side: -0.14, width: 1.05, lift: 0.1,
  }, {
    angle: 1.12, root: 2, side: 0.10, width: 1, lift: 0,
  }, {
    angle: 1.70, root: 3, side: -0.12, width: 1, lift: 0,
  }, {
    angle: 2.30, root: 3, side: 0.12, width: 1, lift: 0,
  }, {
    angle: 2.88, root: 4, side: -0.20, width: 1, lift: 0,
  }, {
    angle: 3.46, root: 4, side: 0, width: 1, lift: 0,
  }, {
    angle: 4.04, root: 4, side: 0.20, width: 1, lift: 0,
  },
];
/** In points: how wide a ridge is to each side, how far down it goes there, and how softly two of them meet */
const RIDGE_WIDTH = 4.2;
const RIDGE_DEPTH = 2.2;
const RIDGE_SOFTNESS = 0.22;
/** How wide the ridges get in a root, where they lie over each other */
const ROOT_WIDTH = 1.08;
/** How deep the wood is under the backs of the ridges and, at the foot, between the roots */
const FOLD_DEPTH = 3;
const FOOT_DEPTH = 2.6;
/** How far to its sides a place looks for what hides the light from it, in points */
const FOLD_REACHES = [1.5, 3, 5, 8];
/** Up to here there is a ring at every point, and only a few of them are over it, where the lowest boughs hide them */
const DENSE_HEIGHT = 54;
const UPPER_HEIGHTS = [62, 74];
const SEGMENTS = 160;

/**
 * The trunk of an old fir from the ground up, in points: thick ridges run down it, gather and spread into roots. The
 * snow hides its foot, which stays open.
 *
 * A normal is as long as its place is open, from 0 deep in a fold to 1.
 */
export async function createTrunk(radius: number, length: number) {
  const step = 2 * Math.PI / SEGMENTS;
  const heights = [...Array.from({ length: DENSE_HEIGHT + 1 }, (_, height) => height), ...UPPER_HEIGHTS, length];
  const reaches = await mapInSlices(heights, (height) => (
    Array.from({ length: SEGMENTS }, (_, segment) => getTrunkReach(segment * step, height, radius))
  ));
  const last = heights.length - 1;
  const builder = new MeshBuilder();
  builder.addRings(await mapInSlices(heights, (height, ring) => {
    const below = Math.max(ring - 1, 0);
    const above = Math.min(ring + 1, last);

    return reaches[ring].map((reach, segment) => {
      const getReach = (aside: number) => reaches[ring][(segment + aside + SEGMENTS) % SEGMENTS];
      /** How much of the light from one side what rises there hides */
      const getShade = (side: number) => {
        const slope = Math.max(...FOLD_REACHES.map((distance) => (
          (getReach(side * Math.round(distance / radius / step)) - reach) / distance
        )));

        return Math.max(0, slope) / Math.sqrt(1 + slope * slope);
      };
      const angle = segment * step;
      const out: Vec3 = [Math.sin(angle), 0, Math.cos(angle)];
      const right: Vec3 = [Math.cos(angle), 0, -Math.sin(angle)];
      const aroundSlope = (getReach(1) - getReach(-1)) / (2 * step * reach);
      const upSlope = (reaches[above][segment] - reaches[below][segment]) / (heights[above] - heights[below]);
      const normal = normalize3(addScaled3(addScaled3(out, right, -aroundSlope), [0, 1, 0], -upSlope));

      return {
        point: addScaled3([0, height, 0], out, reach),
        normal: scale3(normal, 1 - 0.45 * (getShade(-1) + getShade(1))),
      };
    });
  }));
  const top = builder.addVertex([0, length, 0], [0, 1, 0]);
  const rim = last * SEGMENTS;
  for (let segment = 0; segment < SEGMENTS; segment++) {
    builder.addTriangle(rim + segment, rim + (segment + 1) % SEGMENTS, top);
  }

  return builder.build();
}

/** How far from the y axis the trunk's surface is */
function getTrunkReach(angle: number, height: number, radius: number) {
  // A soft maximum of the ridges and of the wood under them
  const wood = Math.exp(-mix(FOLD_DEPTH, FOOT_DEPTH, smoothstep(28, 4, height)) / RIDGE_SOFTNESS);
  const sum = RIDGES.reduce((total, ridge, index) => {
    const root = ROOTS[ridge.root];
    const gather = smoothstep(root.height + 6, 3, height);
    // The root goes out faster and faster, until it turns down into the snow
    const way = 1.9 * Math.max(0, 1 - height / root.height) ** 2.4;
    const spread = way / (1 + way ** 4) ** 0.25;
    const wave = 0.05 * Math.sin(0.11 * height + 2.4 * index);
    const middle = mix(ridge.angle + wave, root.angle + ridge.side, gather);
    const width = RIDGE_WIDTH * mix(ridge.width, ROOT_WIDTH, gather);
    const aside = Math.abs(getRemainder(angle - middle, 2 * Math.PI)) * radius / width;
    const rise = mix(ridge.lift, 0, gather) + root.reach * spread - RIDGE_DEPTH * aside ** 2.3;

    return total + Math.exp(rise / RIDGE_SOFTNESS);
  }, wood);

  return radius + RIDGE_SOFTNESS * Math.log(sum);
}
