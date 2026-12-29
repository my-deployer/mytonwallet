import type { Vec2, Vec3 } from './math';

import {
  cross3, dot2, mix, normalize3, scale3, smoothstep, subtract3,
} from './math';
import { MeshBuilder } from './mesh';
import { giveWay } from './slices';

interface PadSwell {
  middle: Vec2;
  /** How far it goes to the sides and down the slope, in the pad's size */
  reach: Vec2;
  height: number;
}

/** How much flatter than an ellipsoid the top of a pad is, from 0 up */
const FLATNESS = 0.6;
/** The square of a height over which two swells blend, in a pad's size */
const BLEND = 0.045;
/**
 * How high over the slope the widest place of a pad is, in its size, and how far it goes down from there, as a share of
 * how high it rises over it
 */
const LIFT = 0.20;
const UNDERSIDE = 0.75;
/** How long the normals are in the deepest fold between two swells. Their length is how open a place is. */
const FOLD_OPENNESS = 0.55;
/** The swells of pads of different shapes, of which boughs side by side take turns */
const SHAPES: PadSwell[][] = [
  [
    { middle: [-0.20, 0.02], reach: [0.80, 0.60], height: 0.44 },
    { middle: [0.55, 0.04], reach: [0.45, 0.46], height: 0.34 },
  ],
  [{ middle: [0, 0], reach: [1, 0.62], height: 0.42 }],
  [
    { middle: [0.28, 0.05], reach: [0.70, 0.64], height: 0.46 },
    { middle: [-0.50, -0.05], reach: [0.50, 0.46], height: 0.34 },
  ],
  [{ middle: [-0.05, 0.04], reach: [0.88, 0.70], height: 0.48 }],
  [
    { middle: [-0.42, -0.02], reach: [0.56, 0.52], height: 0.38 },
    { middle: [0.30, 0.04], reach: [0.68, 0.60], height: 0.44 },
  ],
];
/** The furthest a pad can go to a side and up or down the slope, in its size */
const FURTHEST_END = 1.6;
const FURTHEST_BORDER = 1.5;
const SECTION_COUNT = 22;
/** Steps of a search for a border, each of which halves the error */
const SEARCH_STEPS = 12;

/**
 * A plump cushion of fresh snow on a slope: a swell or two grown into one another, with a full round border. A place in
 * it is how far to the right of its middle and how far down the slope from there it is.
 */
export class SnowPad {
  private readonly swells: PadSwell[];

  /** `size` is about half of its width */
  constructor(shape: number, private readonly size: number) {
    this.swells = SHAPES[shape % SHAPES.length];
  }

  /** How thick the snow is at a place, 0 around the pad */
  getThickness(aside: number, down: number) {
    const { square } = this.getSurface(aside / this.size, down / this.size);

    return square > 0 ? (LIFT + Math.sqrt(square)) * this.size : 0;
  }

  /**
   * The sections of its surface from left to right, each a ring from the lower border over the top and back under the
   * snow: a place with the height over the slope there, and how open it is
   */
  createRings(sides: number) {
    const left = -this.findEnd(-1);
    const right = this.findEnd(1);

    return Array.from({ length: SECTION_COUNT + 1 }, (_, step) => {
      const aside = mix(left, right, 0.5 - 0.5 * Math.cos(step / SECTION_COUNT * Math.PI));
      const crest = this.findCrest(aside);
      const isInside = this.getSurface(aside, crest).square > 0;
      const down = isInside ? this.findBorder(aside, crest, 1) : 0;
      const up = isInside ? this.findBorder(aside, crest, -1) : 0;

      return Array.from({ length: sides }, (__, side) => {
        const angle = side / sides * 2 * Math.PI;
        const along = crest + mix(-up, down, 0.5 + 0.5 * Math.cos(angle));
        const { square, fold } = this.getSurface(aside, along);
        const height = Math.sqrt(Math.max(0, square)) * (angle < Math.PI ? 1 : -UNDERSIDE);

        return {
          point: scale3([aside, along, LIFT + height], this.size), openness: mix(1, FOLD_OPENNESS, fold),
        };
      });
    });
  }

  /**
   * The square of the height over the widest place, which is below 0 around the pad, and how deep in a fold a place is,
   * from 0 to 1
   */
  private getSurface(aside: number, down: number) {
    const slope: Vec2 = [0, 0];
    let sum = 0;
    let steepness = 0;
    for (const { middle, reach, height } of this.swells) {
      const across = (aside - middle[0]) / reach[0];
      const along = (down - middle[1]) / reach[1];
      const share = across * across + along * along;
      const weight = Math.exp(height * height * (1 - share * (1 + FLATNESS * (share - 1))) / BLEND);
      const fall = -2 * height * (1 + FLATNESS * (2 * share - 1));
      const own: Vec2 = [fall * across / reach[0], fall * along / reach[1]];
      sum += weight;
      slope[0] += weight * own[0];
      slope[1] += weight * own[1];
      steepness += weight * dot2(own, own);
    }

    return {
      square: BLEND * Math.log(sum),
      // The slopes of the swells are far apart in a fold
      fold: smoothstep(0, 1, Math.sqrt(Math.max(0, steepness / sum - dot2(slope, slope) / (sum * sum)))),
    };
  }

  /** Where it is the highest between the upper and the lower border `aside` of its middle */
  private findCrest(aside: number) {
    let upper = -1;
    let lower = 1;
    for (let step = 0; step < 14; step++) {
      const third = (lower - upper) / 3;
      if (this.getSurface(aside, upper + third).square > this.getSurface(aside, lower - third).square) lower -= third;
      else upper += third;
    }

    return (upper + lower) / 2;
  }

  /** How far it goes down the slope from a place inside it, or up the slope where `way` is -1 */
  private findBorder(aside: number, down: number, way: number) {
    return findLimit(FURTHEST_BORDER, (distance) => this.getSurface(aside, down + way * distance).square > 0);
  }

  /** How far it reaches to a side */
  private findEnd(side: number) {
    return findLimit(FURTHEST_END, (distance) => (
      this.getSurface(side * distance, this.findCrest(side * distance)).square > 0
    ));
  }
}

/**
 * Many pads in one mesh, their sections of so many `sides`. `placeOnSlope` takes the number of a pad, a place in it and
 * the height over the slope.
 */
export async function createSnowPads(
  pads: SnowPad[], sides: number, placeOnSlope: (pad: number, place: Vec3) => Vec3,
) {
  const builder = new MeshBuilder();
  for (const [index, pad] of pads.entries()) {
    await giveWay();
    const spots = pad.createRings(sides);
    const rings = spots.map((ring) => ring.map(({ point }) => placeOnSlope(index, point)));
    const lastRing = rings.length - 1;
    // From right to left, so that the outside winds counter-clockwise
    builder.addRings(rings.map((ring, number) => {
      const last = rings[Math.max(number - 1, 0)];
      const next = rings[Math.min(number + 1, lastRing)];
      // The first and the last ring are a point each, so the ring next to them tells how the snow turns there
      const around = number === 0 ? next : number === lastRing ? last : ring;

      return ring.map((point, side) => {
        const normal = normalize3(cross3(
          subtract3(next[side], last[side]),
          subtract3(around[(side + 1) % sides], around[(side + sides - 1) % sides]),
        ));

        return { point, normal: scale3(normal, spots[number][side].openness) };
      });
    }).reverse());
  }

  return builder.build();
}

/** The greatest distance up to `most` at which `isInside` still holds */
function findLimit(most: number, isInside: (distance: number) => boolean) {
  let inside = 0;
  let outside = most;
  for (let step = 0; step < SEARCH_STEPS; step++) {
    const middle = (inside + outside) / 2;
    if (isInside(middle)) inside = middle;
    else outside = middle;
  }

  return inside;
}
