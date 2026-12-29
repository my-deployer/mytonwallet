import type { Vec2, Vec3 } from './math';

import {
  add2, getLength2, mix, normalize2, normalize3, scale2, scale3, smoothstep, subtract2,
} from './math';
import { bendMesh, MeshBuilder } from './mesh';
import { giveWay, mapInSlices } from './slices';

interface Swell {
  /** Where its middle is on the ground, x and z */
  place: Vec2;
  /** How far it goes to the sides and to the viewer */
  reach: Vec2;
  /** Over the widest place of the snow */
  height: number;
}

export interface Snowbank {
  /** How far under the ground the widest place is */
  depth?: number;
  swells: Swell[];
}

/** How round the border of a swell is, as a share of its height. The rest of its top is a low dome. */
const ROUNDNESS = 0.68;
/** The least that is, at which a swell is an ellipsoid */
const LEAST_FLATNESS = 2;
/** How far the snow goes down under its widest place, as a share of how high it rises over it */
const UNDERSIDE = 0.75;
/**
 * How much wider the shade in a fold is than the fold itself, how far apart the slopes of its two sides are where it is
 * the darkest, and how long the normals are there. Their length is how open a place is.
 */
const SHADE_SPREAD = 1.8;
const DEEPEST_SHADE = 1;
const SHADE_OPENNESS = 0.45;
/** How far to both sides of a fold its swells round off into each other, in points */
const FOLD_SOFTNESS = 4;
/** How long the line is that the mesh is spread from, as a share of the snow's width */
const LINE_SHARE = 0.62;
/** The rings of the mesh under the widest place of the snow and over it */
const LOWER_RINGS = 10;
const UPPER_RINGS = 44;
const BORDER_STEPS = 16;

/**
 * The upper edge of an upright coin of a hundred points, which snow lies on: half its depth between its round rims, and
 * their radius
 */
const LEDGE_RADIUS = 100;
const LEDGE_DEPTH = 2;
const LEDGE_RIM = 11;

/** How high over the ground the snow is at a place of it, x and z, or `undefined` where there is none */
export function getSnowHeight(bank: Snowbank, place: Vec2) {
  const { square } = getSurface(bank, place);

  return square > 0 ? Math.sqrt(square) - (bank.depth ?? 0) : undefined;
}

/** A thick pillow of fresh snow: a few large swells that have grown into one another, with a full round border */
export async function createSnowbank(bank: Snowbank, segments = 270) {
  const { depth = 0, swells } = bank;
  // From the middle of the bottom around the border to the middle of the top. Little of the bottom is seen.
  const turns = Array.from({ length: LOWER_RINGS + UPPER_RINGS + 1 }, (_, index) => {
    const step = index - LOWER_RINGS;

    return step / (step < 0 ? LOWER_RINGS : UPPER_RINGS) * Math.PI / 2;
  });
  // The ways to the border fan out from a line across the snow and go almost straight to the front, so that each of
  // them crosses the border once, also where swells part
  const line = LINE_SHARE * Math.max(...swells.map(({ place, reach }) => Math.abs(place[0]) + reach[0]));
  const angles = Array.from({ length: segments }, (_, segment) => segment / segments * 2 * Math.PI);
  const ways = await mapInSlices(angles, (angle) => {
    const start: Vec2 = [line * Math.sin(angle), 0];

    return { start, end: findBorder(bank, start, normalize2([Math.sin(angle) ** 3, Math.cos(angle)])) };
  });
  const builder = new MeshBuilder();
  builder.addRings(await mapInSlices(turns, (turn) => {
    const share = turn < 0 ? -UNDERSIDE : 1;

    return ways.map(({ start, end }) => {
      const place = add2(start, scale2(subtract2(end, start), Math.cos(turn)));
      const { square, slope, shade } = getSurface(bank, place);
      const height = Math.sqrt(Math.max(0, square));
      const normal = normalize3([-slope[0], 2 * height / share, -slope[1]]);

      return {
        point: [place[0], share * height - depth, place[1]] as Vec3,
        normal: scale3(normal, mix(1, SHADE_OPENNESS, shade)),
      };
    });
  }));

  return builder.build();
}

/** Snow on the edge of an upright coin of radius 1, for which `bank` has a hundred points */
export async function createHeap(bank: Snowbank) {
  const snowbank = await createSnowbank(bank, 90);
  await giveWay();

  return bendMesh(snowbank, (point) => {
    const [x, y, z] = bendOverLedge(point);

    return [x / LEDGE_RADIUS, y / LEDGE_RADIUS + 1, z / LEDGE_RADIUS];
  });
}

/**
 * Where a point over flat ground gets, from the middle of the ledge, as the ground bends over it: to the sides around
 * the coin, and to the front and the back over the rims and down
 */
function bendOverLedge([x, y, z]: Vec3): Vec3 {
  const turn = x / LEDGE_RADIUS;
  const ahead = Math.max(0, Math.abs(z) - LEDGE_DEPTH);
  const bend = Math.min(ahead / LEDGE_RIM, Math.PI / 2);
  const distance = LEDGE_RADIUS - LEDGE_RIM + (LEDGE_RIM + y) * Math.cos(bend) - (ahead - LEDGE_RIM * bend);
  const depth = Math.min(Math.abs(z), LEDGE_DEPTH) + (LEDGE_RIM + y) * Math.sin(bend);

  return [distance * Math.sin(turn), distance * Math.cos(turn) - LEDGE_RADIUS, z < 0 ? -depth : depth];
}

/**
 * The square of the height over the widest place, which is below 0 around the snow, its slope, and how much of the
 * shade of a fold there is, from 0 to 1
 */
function getSurface({ swells }: Snowbank, place: Vec2) {
  const meanHeight = swells.reduce((sum, { height }) => sum + height, 0) / swells.length;
  const softness = FOLD_SOFTNESS * meanHeight;
  const parts = swells.map(({ place: middle, reach, height }) => {
    const way: Vec2 = [(place[0] - middle[0]) / reach[0], (place[1] - middle[1]) / reach[1]];
    const share = Math.max(1e-4, getLength2(way));
    const flatness = Math.max(LEAST_FLATNESS, 2 * ROUNDNESS * Math.min(...reach) / height);
    const steepness = -height * height * flatness * share ** (flatness - 2);

    return {
      square: height * height * (1 - share ** flatness),
      slope: [steepness * way[0] / reach[0], steepness * way[1] / reach[1]] as Vec2,
    };
  });
  const top = Math.max(...parts.map(({ square }) => square));

  /**
   * How much the swells count together, the highest one fully and those under it less, the mean of their slopes and how
   * far these are from it
   */
  function getMean(blend: number) {
    const weights = parts.map(({ square }) => Math.exp((square - top) / blend));
    const sum = weights.reduce((total, weight) => total + weight, 0);
    const slope = scale2(
      parts.reduce<Vec2>((total, part, index) => add2(total, scale2(part.slope, weights[index])), [0, 0]), 1 / sum,
    );
    const spread = parts.reduce((total, part, index) => (
      total + getLength2(subtract2(part.slope, slope)) ** 2 * weights[index]
    ), 0) / sum;

    return { sum, slope, spread: Math.sqrt(spread) };
  }

  const { sum, slope } = getMean(softness);
  const { spread } = getMean(SHADE_SPREAD * softness);

  return {
    square: top + softness * Math.log(sum), slope, shade: smoothstep(0, DEEPEST_SHADE, spread / meanHeight),
  };
}

/** Where the snow ends on the `way` from `start` */
function findBorder(bank: Snowbank, start: Vec2, way: Vec2) {
  let inside = 0;
  let outside = Math.max(...bank.swells.map(({ place, reach }) => getLength2(place) + Math.max(...reach))) * 1.2;
  for (let step = 0; step < BORDER_STEPS; step++) {
    const middle = (inside + outside) / 2;
    if (getSurface(bank, add2(start, scale2(way, middle))).square > 0) inside = middle;
    else outside = middle;
  }

  return add2(start, scale2(way, inside));
}
