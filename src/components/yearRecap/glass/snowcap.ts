import type { Vec2, Vec3 } from './math';
import type { Outline } from './outline';

import {
  add2, cross3, getLength2, mix, mix2, normalize2, normalize3, scale2, scale3, subtract2, subtract3,
} from './math';
import { MeshBuilder } from './mesh';
import { getOutward, resampleOutline } from './outline';
import { STAR_CORNERS } from './plates';

/**
 * Lengths are in shares of the snow's thickness: how long a swell is on average, how far it reaches into the next one
 * and how far over the end of the snow, and how round the snow is there
 */
const SWELL_LENGTH = 5.4;
const OVERLAP = 1.2;
const END_OVERLAP = 0.8;
const END_ROUNDNESS = 1.3;
/** The least length of the snow, which is thinner on a shorter side */
const LEAST_LENGTH = 3.4;
/** How far the middle line of the snow is under the plate's edge, and how far over it at both ends, which bulge */
const SINK = 0.12;
const END_LIFT = 0.16;
/** How far a swell goes up from there, down over the plate's face and out in front of it */
const RISE = 1.12;
const HANG = 0.85;
const LIP = 0.42;
/** How much the snow rather piles up than sticks out of a slope, from 0 up */
const WEIGHT = 1.4;
/** The radius of the sharpest inner corner it goes into */
const LEAST_CORNER = 1;
/**
 * How flat the top of a swell is, from 2 for an ellipse up: along the edge and across it, where a wide one is flatter
 */
const FLATNESS = 2.5;
const CROSS_FLATNESS = 1.36;
/**
 * How softly two swells blend, how much wider than that the shade in the fold between them is, and how long the normals
 * are where it is the darkest. Their length is how open a place is.
 */
const FOLD = 0.16;
const SHADE_SPREAD = 2;
const SHADE_OPENNESS = 0.75;
/** How far to the front a star goes near its border, in its radii, and how steep a side of it snow stays on */
const STAR_DEPTH = 0.14;
const STAR_STEEPNESS = 0.15;
const SIDES = 32;
const LEAST_STEPS = 24;
/** Points of a border to each side that round off its corners, and the least of them that are long enough for snow */
const SMOOTHING_REACH = 5;
const LEAST_COUNT = 13;

/** A point of the plate's border and the way out of the plate there */
interface EdgeSpot {
  point: Vec2;
  outward: Vec2;
}

interface CapSwell {
  /** Where its middle is on the way along the edge, and how far it goes to both sides */
  place: number;
  reach: number;
  /** How high it is, how low it hangs and how far it is moved to the viewer, all three in shares of the usual */
  height: number;
  hang: number;
  shift: number;
}

interface SnowcapOptions {
  /** From the middle of the plate to a face */
  depth: number;
  thickness: number;
  /** How steep a side snow stays on, from 0 to 1 */
  steepness: number;
  /** Whether only the highest of the sides has snow */
  isOnlyOnTop?: boolean;
  /** Makes the swells differ from those on another plate */
  seed?: number;
}

/**
 * Thick snow on the upper sides of a plate that faces the viewer, in one mesh: a few swells in a row on each that have
 * grown into one another, with a full round border that bulges over both faces of the plate
 */
export function createSnowcap(outline: Outline, {
  depth, thickness, steepness, isOnlyOnTop = false, seed = 0,
}: SnowcapOptions) {
  const step = thickness / 6;
  const sharpestTurn = step / (LEAST_CORNER * thickness);
  let sides = resampleOutline(outline, step).flatMap((border) => findUpperSides(border, steepness, sharpestTurn));
  if (isOnlyOnTop) {
    const getTop = (side: EdgeSpot[]) => Math.max(...side.map(({ point }) => point[1]));
    sides = sides.sort((a, b) => getTop(b) - getTop(a)).slice(0, 1);
  }
  const builder = new MeshBuilder();
  sides.forEach((edge, index) => addSnow(builder, edge, { step, depth, thickness, seed: seed + index }));

  return builder.build();
}

/** The snow on a star, `thickness` high in its radii */
export function createStarSnow(thickness: number) {
  return createSnowcap([STAR_CORNERS], { depth: STAR_DEPTH, thickness, steepness: STAR_STEEPNESS });
}

/**
 * The parts of a closed `border` that turn up and are long enough for snow, its corners rounded off. They end at an
 * inner corner where the border turns by more than `sharpestTurn` between two points.
 */
function findUpperSides(border: Vec2[], steepness: number, sharpestTurn: number) {
  const count = border.length;
  let line = border;
  for (let pass = 0; pass < 2; pass++) {
    const previous = line;
    line = previous.map((_, index) => {
      let sum: Vec2 = [0, 0];
      for (let offset = -SMOOTHING_REACH; offset <= SMOOTHING_REACH; offset++) {
        sum = add2(sum, previous[(index + offset + count) % count]);
      }

      return scale2(sum, 1 / (2 * SMOOTHING_REACH + 1));
    });
  }
  const spots = line.map((point, index): EdgeSpot => ({ point, outward: getOutward(line, index) }));
  const isBare = spots.map(({ outward }, index) => {
    const next = spots[(index + 1) % count].outward;

    return outward[1] < 1 - steepness || outward[1] * next[0] - outward[0] * next[1] > sharpestTurn;
  });
  const start = isBare.indexOf(true);
  if (start < 0) return [];

  const sides: EdgeSpot[][] = [[]];
  for (let offset = 0; offset < count; offset++) {
    const index = (start + offset) % count;
    if (isBare[index]) sides.push([]);
    else sides[sides.length - 1].push(spots[index]);
  }

  return sides.filter((side) => side.length >= LEAST_COUNT);
}

/** Adds rings around the middle line from one end of the snow to the other, which close to a point there */
function addSnow(builder: MeshBuilder, edge: EdgeSpot[], {
  step, depth, thickness: fullThickness, seed,
}: { step: number; depth: number; thickness: number; seed: number }) {
  const last = edge.length - 1;
  const length = step * last;
  const thickness = Math.min(fullThickness, length / LEAST_LENGTH);
  const swells = createSwells(length, thickness, seed);

  /**
   * How full the snow is `distance` along the edge, how low it hangs, how far it is moved to the viewer and how much of
   * the shade of a fold is there
   */
  function getSection(distance: number) {
    const squares = swells.map(({ place, reach, height }) => (
      height * height * (1 - Math.min(3, Math.abs(distance - place) / reach) ** FLATNESS)
    ));
    const top = Math.max(...squares);
    // The highest swell counts fully and those under it less
    const near = squares.map((square) => Math.exp((square - top) / FOLD));
    const wide = squares.map((square) => Math.exp((square - top) / (SHADE_SPREAD * FOLD)));
    const sum = getSum(near);
    const shade = 2 * (1 - getSum(wide.map((weight) => weight * weight)) / getSum(wide) ** 2);
    const end = Math.max(0, 1 - Math.min(distance, length - distance) / (END_ROUNDNESS * thickness));

    return {
      fullness: Math.sqrt(Math.max(0, (top + FOLD * Math.log(sum)) * (1 - end * end))),
      hang: getSum(swells.map(({ hang }, index) => hang * near[index])) / sum,
      shift: getSum(swells.map(({ shift }, index) => shift * near[index])) / sum,
      shade: Math.min(1, shade),
    };
  }

  /**
   * Points around the middle line at a `share` of the way along the edge, from the front over the top to the back, and
   * how open the snow is there
   */
  function createSnowRing(share: number) {
    const place = share * last;
    const low = Math.min(Math.floor(place), last - 1);
    const {
      fullness, hang, shift, shade,
    } = getSection(place * step);
    const outward = mix2(edge[low].outward, edge[low + 1].outward, place - low);
    const up = normalize2([outward[0], outward[1] + WEIGHT]);
    const point = mix2(edge[low].point, edge[low + 1].point, place - low);
    const middle = add2(point, scale2(up, mix(END_LIFT, -SINK, fullness) * thickness));
    const rise = RISE * thickness * fullness;
    // The border goes up at the folds
    const fall = HANG * thickness * fullness * fullness * hang;
    const reach = (depth + LIP * thickness) * fullness * (2 - fullness);
    const flatness = Math.max(2, CROSS_FLATNESS * reach / Math.max(rise, 0.01 * thickness));
    const points = Array.from({ length: SIDES }, (_, side): Vec3 => {
      const turn = side / SIDES * 2 * Math.PI;
      const bulge = Math.sqrt(1 - Math.abs(Math.cos(turn)) ** flatness);
      const [x, y] = add2(middle, scale2(up, (Math.sin(turn) > 0 ? rise : -fall) * bulge));

      return [x, y, reach * Math.cos(turn) + shift * thickness * fullness];
    });

    return { points, openness: mix(1, SHADE_OPENNESS, shade) };
  }

  const steps = Math.max(LEAST_STEPS, Math.floor(edge.length / 1.4));
  // Closer to one another at both ends
  const rings = Array.from({ length: steps + 1 }, (_, index) => (
    createSnowRing((1 - Math.cos(index / steps * Math.PI)) / 2)
  ));
  const ends = [subtract2(edge[0].point, edge[1].point), subtract2(edge[last].point, edge[last - 1].point)]
    .map((way): Vec3 => [way[0] / getLength2(way), way[1] / getLength2(way), 0]);
  builder.addRings(rings.map(({ points, openness }, index) => points.map((point, side) => {
    if (index === 0 || index === steps) return { point, normal: scale3(ends[index === 0 ? 0 : 1], openness) };
    const around = subtract3(points[(side + 1) % SIDES], points[(side + SIDES - 1) % SIDES]);
    const along = subtract3(rings[index + 1].points[side], rings[index - 1].points[side]);

    return { point, normal: scale3(normalize3(cross3(around, along)), openness) };
  })));
}

function createSwells(length: number, thickness: number, seed: number) {
  const count = Math.max(1, Math.round(length / SWELL_LENGTH / thickness));

  function vary(index: number, way: number) {
    return Math.sin(2.4 * index + 1.7 * seed + way);
  }

  // Every other one is large
  const sizes = Array.from({ length: count }, (_, index) => (
    (index + seed) % 2 === 0 ? 1.3 + 0.2 * vary(index, 0) : 0.8 + 0.15 * vary(index, 1)
  ));
  const whole = getSum(sizes);
  let start = 0;

  return sizes.map((size, index): CapSwell => {
    const end = start + length * size / whole;
    const from = start - (index === 0 ? END_OVERLAP : OVERLAP) * thickness;
    const to = end + (index === count - 1 ? END_OVERLAP : OVERLAP) * thickness;
    start = end;

    return {
      place: (from + to) / 2,
      reach: (to - from) / 2,
      height: Math.min(1.1, Math.sqrt(size)),
      hang: 1 + 0.25 * vary(index, 2),
      shift: 0.3 * vary(index, 4),
    };
  });
}

function getSum(values: number[]) {
  return values.reduce((sum, value) => sum + value, 0);
}
