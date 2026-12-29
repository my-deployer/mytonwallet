import type { Vec2, Vec3 } from '../glass/math';
import type { Snowbank } from '../glass/snowbank';

import {
  add2, clamp, dot2, getDistance2, getLength2, mix, mix2, mix3, scale2, smoothstep, subtract2,
} from '../glass/math';
import { createSurface } from '../glass/mesh';
import { giveWay } from '../glass/slices';
import { getSnowHeight } from '../glass/snowbank';
import { SnowMap } from '../glass/snowMap';

/** A tongue of snow: the middles of its round ends, and half its width at the lower one */
interface Tongue {
  top: Vec2;
  end: Vec2;
  width: number;
}

/** The ridge follows the balance across this half width and between these heights */
export const RIDGE_REACH = 138;
const RIDGE_BOTTOM = -36;
const RIDGE_TOP = 142;
/** The share of the highest balance that the ridge's height covers at least, so that a steady balance looks steady */
const SMALLEST_RANGE = 0.3;
/** How much of the height a steady balance leaves free is above it */
const SPARE_HEIGHT_SHARE = 0.4;
const SAMPLE_COUNT = 240;
/** How much of the year blends into each moment of the ridge, and how wide the summit is */
const SMOOTHING = 0.038;
const SUMMIT_WIDTH = 0.042;
const LINE_POINT_COUNT = 360;

/** The mountain's foot, hidden in the snow */
export const FOOT_HEIGHT = -124;
/** The least distance between two spurs on the ridge */
const SPUR_GAP = 70;
/**
 * The knots of the mountain's faces from the ridge down to the foot: how high each row is, how far out the spurs are
 * there and how far the valleys between them, in shares of the mountain's height and of its depth
 */
const FACE_ROWS = [
  { height: 1, spur: 0, valley: 0 }, { height: 0.80, spur: 0.19, valley: 0.07 },
  { height: 0.55, spur: 0.45, valley: 0.14 }, { height: 0.28, spur: 0.75, valley: 0.27 },
  { height: 0, spur: 1, valley: 0.50 },
];
/**
 * The knots from one spur to the next: which share of the way there they are, and how far they lie back from 0 on a
 * spur to 1 in a valley
 */
const FACE_COLUMNS = [
  { share: 0.24, valley: 0.32 }, { share: 0.54, valley: 1 }, { share: 0.76, valley: 0.6 }, { share: 1, valley: 0 },
];
/**
 * How deep a spur is at the foot and how far an end of the mountain spreads aside there, at the foot's own height and
 * for each point that the ridge rises over it
 */
const LEAST_SPUR_REACH = 88;
const SPUR_REACH_RISE = 0.22;
const LEAST_END_REACH = 26;
const END_REACH_RISE = 0.06;
/** How much of the snowbank is in front of a spur's foot at least */
const SPUR_COVER = 18;
/** How far aside the outer spurs turn on their way down, and how deep the back is next to the front */
const SPUR_FAN = 12;
const BACK_SHARE = 0.5;
/** How far the knots stray aside, in points, and up and out, in shares of the mountain's height and depth */
const STRAYING_ASIDE = 5;
const STRAYING_UP = 0.05;
const STRAYING_OUT = 0.05;
/** How steeply a dip in the ridge goes down to the front */
const DIP_SLOPE = 0.35;
/** Points along each side of a face. The ground of the snow needs a multiple of `GROUND_RINGS` down it. */
const ACROSS_STEPS = 14;
const DOWN_STEPS = 15;
const GROUND_RINGS = 3;
/** How thick the snow is, how far from its border it is that thick, and the step of the map of it, in points */
const SNOW_THICKNESS = 13;
const SNOW_ROUNDING = 15;
const SNOW_STEP = 3;
/** How far over the ridge the line of light runs, on the snow, and how far past it the snow goes */
export const CREST_RISE = 6.5;
const CREST_BRIM = 2;
/**
 * How far down from the line snow lies everywhere, across it, as a share of how high the ridge is on average and at
 * least
 */
const BAND_SHARE = 0.18;
const LEAST_BAND = 25;
/**
 * Tongues of snow down the spurs: the rows of faces where they end and how much that varies, and half their width, as a
 * share of their length and at least and at most, and how much wider they are at the ridge
 */
const TONGUE_END = 1.8;
const TONGUE_STRAYING = 0.45;
const TONGUE_WIDTH_SHARE = 0.34;
const LEAST_TONGUE_WIDTH = 25;
const MOST_TONGUE_WIDTH = 34;
const TONGUE_SPREAD = 1.3;
/** How far under the line in the higher one of the valleys next to it a tongue ends at least */
const TONGUE_DROP = 29;
/** Over which difference in distance the band and the tongues blend, and the tongues with one another */
const SNOW_BLEND = 24;
const TONGUE_BLEND = 80;
/**
 * The snowbank around the foot. The first swell is under it, and the others come out of the valleys from the left to
 * the right.
 */
export const MOUNTAIN_BANK: Snowbank = {
  swells: [
    { place: [0, -8], reach: [170, 90], height: 11 }, { place: [-128, 34], reach: [57, 60], height: 15.5 },
    { place: [-50, 76], reach: [60, 48], height: 17 }, { place: [60, 81], reach: [57, 43], height: 16.5 },
    { place: [140, 40], reach: [54, 60], height: 15.5 },
  ],
};
export const BANK_PLACE: Vec3 = [0, -119, 38];

/**
 * A mountain of ice with snow on its upper part, whose ridge follows `points`: two or more of the year's balances with
 * time and share of the highest balance from 0 to 1
 */
export async function createMountain(points: Vec2[]) {
  const ridge = createRidge(points);
  const line = createLine(ridge);
  const massif = new Massif(ridge);
  const faces = massif.createFaces();
  await giveWay();
  const ice = createSurface(faces);
  await giveWay();
  const snow = massif.createSnow(line.map(([x, y]) => [x, y + CREST_RISE]), faces);
  await giveWay();

  return {
    /** Points at even steps along the ridge */
    line,
    ice,
    snow: await snow.createMesh(SNOW_THICKNESS, SNOW_ROUNDING),
  };
}

/** Heights of the smoothed balance at even steps of the year, the highest one only at the summit */
function createRidge(points: Vec2[]) {
  let span = 0;
  const balances = Array.from({ length: SAMPLE_COUNT + 1 }, (_, index) => {
    const share = index / SAMPLE_COUNT;
    while (span < points.length - 2 && points[span + 1][0] < share) span++;
    const from = points[span];
    const to = points[span + 1];

    return mix(from[1], to[1], smoothstep(from[0], to[0], share));
  });
  const [summit] = points.reduce((highest, point) => (point[1] > highest[1] ? point : highest));
  const reach = Math.floor(SMOOTHING * 3 * SAMPLE_COUNT);
  const weights = Array.from({ length: 2 * reach + 1 }, (_, index) => (
    getBell((index - reach) / SAMPLE_COUNT, SMOOTHING)
  ));
  const whole = weights.reduce((sum, weight) => sum + weight, 0);
  const smoothed = balances.map((_, index) => {
    const sum = weights.reduce((total, weight, number) => (
      total + weight * balances[clamp(index + number - reach, 0, SAMPLE_COUNT)]
    ), 0);

    return mix(sum / whole, 1, getBell(index / SAMPLE_COUNT - summit, SUMMIT_WIDTH));
  });

  // Fills the dents between the summit and a plateau next to it that the balance itself does not have
  const middle = summit * SAMPLE_COUNT;
  for (const [start, way] of [[Math.ceil(middle), 1], [Math.floor(middle), -1]]) {
    fillDents(smoothed, balances, start, way, reach);
  }

  const fall = 1 - Math.min(...smoothed);
  const range = Math.max(fall, SMALLEST_RANGE);
  const room = RIDGE_TOP - RIDGE_BOTTOM;
  const top = RIDGE_TOP - (1 - fall / range) * SPARE_HEIGHT_SHARE * room;

  return smoothed.map((share) => top - (1 - share) / range * room);
}

/** Raises the smoothed values from `start` on in one `way` to what the balance has both before and after them */
function fillDents(smoothed: number[], balances: number[], start: number, way: number, reach: number) {
  const end = clamp(start + way * reach, 0, SAMPLE_COUNT);
  const count = Math.abs(end - start) + 1;
  let lowest = Infinity;
  for (let number = 0; number < count; number++) {
    const index = start + way * number;
    lowest = Math.min(lowest, balances[index]);
    let highest = -Infinity;
    for (let next = number; next < count; next++) highest = Math.max(highest, smoothed[start + way * next]);
    smoothed[index] = Math.max(smoothed[index], Math.min(lowest, highest));
  }
}

function getBell(distance: number, width: number) {
  return Math.exp(-distance * distance / (2 * width * width));
}

function createLine(ridge: number[]) {
  const points = ridge.map((height, index): Vec2 => [getRidgePlace(index), height]);
  const lengths = [0];
  points.slice(1).forEach((point, index) => lengths.push(lengths[index] + getDistance2(points[index], point)));
  const whole = lengths[lengths.length - 1];
  let span = 0;

  return Array.from({ length: LINE_POINT_COUNT }, (_, index): Vec3 => {
    const length = whole * index / (LINE_POINT_COUNT - 1);
    while (span < points.length - 2 && lengths[span + 1] < length) span++;
    const share = (length - lengths[span]) / (lengths[span + 1] - lengths[span]);

    return [...mix2(points[span], points[span + 1], share), 0];
  });
}

/** How far to the right a step of the ridge is */
function getRidgePlace(index: number) {
  return (index / SAMPLE_COUNT * 2 - 1) * RIDGE_REACH;
}

/**
 * A mountain under a ridge: flat faces between knots, which stand out on its spurs and lie back in the valleys between
 * them, and the snow that lies on its upper part
 */
class Massif {
  /** Places on the ridge from the left to the right, 0 on a spur to 1 in a valley */
  private readonly columns: { x: number; valley: number }[];
  /**
   * The knots of its front and then of its back, around it from the left to the right and back, row by row from the
   * ridge
   */
  private readonly knots: Vec3[][];

  /** `ridge` has the heights at even steps from the mountain's left to its right */
  constructor(private readonly ridge: number[]) {
    const tops = this.findTops();
    this.columns = [
      { x: tops[0], valley: 0 },
      ...tops.slice(1).flatMap((top, index) => (
        FACE_COLUMNS.map(({ share, valley }) => ({ x: mix(tops[index], top, share), valley }))
      )),
    ];
    // The back is as the front without its ends, a mirror of it that is not as deep
    this.knots = FACE_ROWS.map((_, row) => {
      const front = this.columns.map((__, index) => this.createKnot(index, row));
      const back = front.slice(1, -1).reverse().map(([x, y, z]): Vec3 => [x, y, -BACK_SHARE * z]);

      return [...front, ...back];
    });
  }

  /** Rings of points on the faces, from the foot up */
  createFaces() {
    const rows = (FACE_ROWS.length - 1) * DOWN_STEPS;
    const count = this.knots[0].length * ACROSS_STEPS;

    return Array.from({ length: rows + 1 }, (_, step) => (
      Array.from({ length: count }, (__, column) => this.getPoint(column / ACROSS_STEPS, (rows - step) / DOWN_STEPS))
    ));
  }

  /**
   * The snow on the faces with these `rings`, under the line of light `crest` along the ridge: a band along the line
   * and tongues down the spurs, grown into one another
   */
  createSnow(crest: Vec2[], rings: Vec3[][]) {
    const tongues = this.createTongues(crest);
    // The upper border goes on from the line down the outer edges of the mountain
    const feet = this.knots[this.knots.length - 1];
    const path = [flatten(feet[0]), ...crest, flatten(feet[this.columns.length - 1])];

    const rise = this.ridge.reduce((sum, height) => sum + height, 0) / this.ridge.length - FOOT_HEIGHT;
    const band = Math.max(BAND_SHARE * rise, LEAST_BAND);
    const crestHeights = crest.map(([, y]) => y);
    const bottom = Math.min(
      Math.min(...crestHeights) - band, ...tongues.map(({ end, width }) => end[1] - width),
    ) - SNOW_BLEND / 2;
    const margin = CREST_BRIM + 4 * SNOW_STEP;
    const map = new SnowMap(
      [path[0][0] - margin, bottom - margin],
      [path[path.length - 1][0] + margin, Math.max(...crestHeights) + margin],
      SNOW_STEP,
    );
    this.fillGround(map, rings);

    const toLine = map.getDistances(crest, band + SNOW_BLEND);
    const toBorder = map.getDistances(path, SNOW_ROUNDING);
    let next = 1;
    for (let column = 0; column < map.columns; column++) {
      const [x] = map.getPlace(column);
      while (next < path.length - 1 && path[next][0] < x) next++;
      const from = path[next - 1];
      const to = path[next];
      const top = mix(from[1], to[1], clamp((x - from[0]) / Math.max(to[0] - from[0], 0.001), 0, 1));
      for (let index = column; index < map.insides.length; index += map.columns) {
        const place = map.getPlace(index);
        const isUnder = place[1] < top;
        if (!isUnder && toBorder[index] >= SNOW_ROUNDING) continue;
        const inside = join(
          band - toLine[index],
          tongues.reduce((sum, tongue) => join(sum, getDepthInTongue(tongue, place), TONGUE_BLEND), -Infinity),
          SNOW_BLEND,
        );
        map.insides[index] = Math.min(inside, CREST_BRIM + (isUnder ? toBorder[index] : -toBorder[index]));
      }
    }

    return map;
  }

  /** Where spurs run down from the ridge: its ends and its highest places that are far enough from one another */
  private findTops() {
    const tops = [-RIDGE_REACH, RIDGE_REACH];
    this.ridge
      .map((height, index) => ({ height, x: getRidgePlace(index) }))
      .sort((a, b) => b.height - a.height)
      .forEach(({ x }) => {
        if (tops.every((top) => Math.abs(top - x) >= SPUR_GAP)) tops.push(x);
      });

    return tops.sort((a, b) => a - b);
  }

  private createKnot(index: number, row: number): Vec3 {
    const { x, valley } = this.columns[index];
    const face = FACE_ROWS[row];
    const down = 1 - face.height;
    const top = this.getHeight(x);
    const rise = top - FOOT_HEIGHT;
    const depth = Math.min(LEAST_SPUR_REACH + SPUR_REACH_RISE * rise, getBankReach(x) - SPUR_COVER);
    // The ridge and the foot keep their heights
    const up = row === 0 || row === FACE_ROWS.length - 1 ? 0 : STRAYING_UP * getChance(index, row);
    const y = FOOT_HEIGHT + rise * (face.height + up);
    if (index === 0 || index === this.columns.length - 1) {
      return [x + Math.sign(x) * getEndReach(top) * down, y, 0.12 * depth * down];
    }
    if (row === 0) return [x, y, 0];
    const aside = SPUR_FAN * x / RIDGE_REACH * down + STRAYING_ASIDE * getChance(index, row + 20);
    const out = mix(face.spur, face.valley, valley) + STRAYING_OUT * getChance(index, row + 40);

    return [x + aside, y, depth * out];
  }

  private createTongues(crest: Vec2[]) {
    const spurs = this.columns.flatMap(({ valley }, index) => (valley === 0 ? [index] : []));
    /** The lowest place of the line between a spur and the next one */
    const valleys = spurs.slice(1).map((spur, number) => {
      const from = this.columns[spurs[number]].x;
      const to = this.columns[spur].x;

      return Math.min(...crest.filter(([x]) => x >= from && x <= to).map(([, y]) => y));
    });

    return spurs.map((index, number): Tongue => {
      const top = flatten(this.knots[0][index]);
      const isInner = number > 0 && number < valleys.length;
      const end = flatten(this.getPoint(index, TONGUE_END + TONGUE_STRAYING * getChance(index, 9)));
      if (isInner) end[1] = Math.min(end[1], Math.max(valleys[number - 1], valleys[number]) - TONGUE_DROP);
      const way = subtract2(end, top);
      const length = getLength2(way);
      const width = clamp(TONGUE_WIDTH_SHARE * length, LEAST_TONGUE_WIDTH, MOST_TONGUE_WIDTH);
      if (isInner) return { top, end: subtract2(end, scale2(way, width / length)), width };
      // Along the outer edge on this side of it, from the end of the line or the slope next to it, whichever is higher
      const aside = number === 0 ? width : -width;

      return {
        top: [top[0] + aside, Math.max(top[1], this.getHeight(top[0] + aside))],
        end: add2(end, [aside, width]),
        width,
      };
    });
  }

  /** Makes the front of the faces the ground of `map` */
  private fillGround(map: SnowMap, rings: Vec3[][]) {
    const { origin, step } = map;
    const sides = (this.columns.length - 1) * ACROSS_STEPS;
    // Places down the faces under each column, height and depth, from the rings that have all knots
    const ways = Array.from({ length: map.columns }, (): Vec2[] => []);
    for (let number = rings.length - 1; number >= 0; number -= GROUND_RINGS) {
      const ring = rings[number];
      let side = 0;
      ways.forEach((way, column) => {
        const x = origin[0] + column * step;
        if (x < ring[0][0] || x > ring[sides][0]) return;
        while (side < sides - 1 && ring[side + 1][0] < x) side++;
        const from = ring[side];
        const place = mix3(from, ring[side + 1], (x - from[0]) / Math.max(ring[side + 1][0] - from[0], 0.001));
        way.push([place[1], place[2]]);
      });
    }
    ways.forEach((way, column) => {
      for (let number = 1; number < way.length; number++) {
        const from = way[number - 1];
        const to = way[number];
        if (from[0] === to[0]) continue;
        const low = Math.max(0, Math.ceil((Math.min(from[0], to[0]) - origin[1]) / step));
        const high = Math.floor((Math.max(from[0], to[0]) - origin[1]) / step);
        for (let row = low; row <= high; row++) {
          const place = row * map.columns + column;
          const share = (origin[1] + row * step - from[0]) / (to[0] - from[0]);
          map.ground[place] = Math.max(map.ground[place], mix(from[1], to[1], share));
        }
      }
    });
  }

  /** A point of the faces, `column` and `row` counted in knots around the mountain and down from its ridge */
  private getPoint(column: number, row: number): Vec3 {
    const { knots } = this;
    const left = Math.floor(column);
    const top = Math.min(Math.floor(row), knots.length - 2);
    const right = (left + 1) % knots[0].length;
    const x = column - left;
    const y = row - top;
    const a = knots[top][left];
    const b = knots[top][right];
    const c = knots[top + 1][left];
    const d = knots[top + 1][right];
    // Two flat faces in every square between knots
    let weights: [number, number, number, number];
    if ((left + top) % 2 === 0) {
      weights = x + y < 1 ? [1 - x - y, x, y, 0] : [0, 1 - y, 1 - x, x + y - 1];
    } else {
      weights = x > y ? [1 - x, x - y, 0, y] : [1 - y, 0, y - x, x];
    }
    const point = [0, 1, 2].map((axis) => (
      a[axis] * weights[0] + b[axis] * weights[1] + c[axis] * weights[2] + d[axis] * weights[3]
    )) as Vec3;
    // The upper faces end in the ridge itself
    if (top === 0) point[1] += (this.getHeight(mix(a[0], b[0], x)) - mix(a[1], b[1], x)) * (1 - y);
    // A dip or a steep slope goes on from the ridge to the front and the back of the mountain, which rise over it
    // otherwise
    point[1] = Math.min(point[1], this.getHeight(point[0]) - DIP_SLOPE * Math.abs(point[2]));

    return point;
  }

  /** The height of the ridge, and of the outer edges that go down from its ends */
  private getHeight(x: number) {
    const { ridge } = this;
    if (Math.abs(x) >= RIDGE_REACH) {
      const end = x < 0 ? ridge[0] : ridge[ridge.length - 1];

      return mix(end, FOOT_HEIGHT, (Math.abs(x) - RIDGE_REACH) / getEndReach(end));
    }
    const place = (x / RIDGE_REACH + 1) / 2 * SAMPLE_COUNT;
    const index = Math.min(Math.floor(place), SAMPLE_COUNT - 1);

    return mix(ridge[index], ridge[index + 1], place - index);
  }
}

/** How far aside an end of the mountain spreads at its foot, under a `height` of the ridge */
function getEndReach(height: number) {
  return LEAST_END_REACH + END_REACH_RISE * (height - FOOT_HEIGHT);
}

/** How far to the viewer the snowbank goes */
function getBankReach(x: number) {
  for (let reach = LEAST_SPUR_REACH * 2; reach > LEAST_SPUR_REACH; reach -= 2) {
    if (getSnowHeight(MOUNTAIN_BANK, [x - BANK_PLACE[0], reach - BANK_PLACE[2]]) !== undefined) return reach;
  }

  return LEAST_SPUR_REACH;
}

/** How far inside the border of a tongue a place is */
function getDepthInTongue({ top, end, width }: Tongue, place: Vec2) {
  const way = subtract2(end, top);
  const share = clamp(dot2(subtract2(place, top), way) / dot2(way, way), 0, 1);

  return width * mix(TONGUE_SPREAD, 1, share) - getDistance2(place, mix2(top, end, share));
}

/** The larger of two distances inside a border, and more where they differ by less than `reach` */
function join(one: number, other: number, reach: number) {
  const blend = Math.max(0, 1 - Math.abs(one - other) / reach);

  return Math.max(one, other) + reach / 4 * blend * blend;
}

/**
 * A number from -1 to 1 that is always the same for the same knot. It is as good as random, so it is rounded as on the
 * other platforms, where numbers are half as long.
 */
function getChance(column: number, row: number) {
  const seed = Math.fround(Math.fround(column * Math.fround(12.9898)) + Math.fround(row * Math.fround(78.233)));
  const value = Math.fround(Math.fround(Math.sin(seed)) * Math.fround(437.585));

  return 2 * (value - Math.floor(value)) - 1;
}

function flatten([x, y]: Vec3): Vec2 {
  return [x, y];
}
