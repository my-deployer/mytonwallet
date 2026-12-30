import type { Vec2, Vec3 } from './math';
import type { MeshPart } from './mesh';

import {
  add3, addScaled3, clamp, cross3, dot3, getDistance3, getLength3, mix, mix3, normalize3, scale3, smoothstep, subtract3,
} from './math';
import { buildMesh } from './mesh';
import { giveWay, mapInSlices } from './slices';

/** Takes how far up a slope a place is, from 0 where the slope is the widest to 1, and its angle around the y axis */
type Slope = (share: number, angle: number) => Vec3;

interface NeedlesOptions {
  slope: Slope;
  boughCount: number;
  twigLength: number;
  /** How wide, thick and long a needle is */
  size: Vec3;
  /** How far below the slope the lowest ones hang */
  getOverhang: (angle: number) => number;
  /** How far a twig is turned from straight down, in radians */
  getLean: (angle: number) => number;
  /** How thick snow lies at a place: no needles stick out of it */
  getSnowThickness?: (share: number, angle: number) => number;
  /** Whether something else is there, through which no needle grows */
  isTaken?: (point: Vec3) => boolean;
}

/** A place on the slope or hanging below it: the way down it, to the right of that and out of it */
interface Place {
  point: Vec3;
  down: Vec3;
  side: Vec3;
  out: Vec3;
}

interface Needle {
  root: Vec3;
  way: Vec3;
  /** Where its flat face looks */
  face: Vec3;
  across: Vec3;
  length: number;
  width: number;
  /** How far its tip hangs down from the way */
  bend: number;
  /** From 0 to 1: how light it is among the others, and how young */
  tone: number;
  youth: number;
  /** In the layer under the others, which closes the gaps between them */
  isDeep: boolean;
  /** Of its root: how far up the slope and over it, and what each goes by along the needle */
  distance: number;
  height: number;
  descent: number;
  rise: number;
}

/**
 * Which part of the tree a twig is in. Those of the hem come out from under the snow, the ones over it go under it, and
 * the deep ones are dark and close the gaps between the others.
 */
type Layer = 'hem' | 'slope' | 'deep';

interface TwigOptions {
  start: number;
  angle: number;
  turn: number;
  length: number;
  lift: number;
  layer: Layer;
}

/** A point of a needle's section */
interface SectionSpot {
  side: number;
  up: number;
  normal: Vec2;
  /** Whether it is the bottom of the groove */
  isGroove?: boolean;
}

/** Half of a needle's outline from its root to its tip: how far along it and how wide it is there, each from 0 to 1 */
const OUTLINE: Vec2[] = [[0, 0.6], [0.3, 1], [0.88, 0.86]];
const DEEP_OUTLINE: Vec2[] = [[0, 0.8], [0.8, 0.9]];
/** Without a needle's underside, which is not seen */
const SECTION: SectionSpot[] = [
  { side: 1, up: 0, normal: [0.95, 0.30] }, { side: 0.66, up: 0.95, normal: [0.30, 0.95] },
  { side: 0, up: 0.62, normal: [0, 1], isGroove: true }, { side: -0.66, up: 0.95, normal: [-0.30, 0.95] },
  { side: -1, up: 0, normal: [-0.95, 0.30] },
];
/** Those deep under the others are plain */
const DEEP_SECTION: SectionSpot[] = [
  { side: 1, up: 0, normal: [0.7, 0.7] }, { side: 0, up: 0.8, normal: [0, 1] },
  { side: -1, up: 0, normal: [-0.7, 0.7] },
];
/** How far the needles turn from their twig, in radians. Those of the hem hang closer to it. */
const SPREAD = 0.66;
const HEM_SPREAD = 0.50;
/** In shares of a needle's width */
const CELL_SIZE = 0.4;
const SLOPE_STEPS = 40;
const SHARE_STEPS = 160;
const SNOW_CHECKS = 10;
const TAKEN_CHECKS = 5;
/** The ways to the places around one that can shade it, in cells: up the slope, to the side and how far */
const SURROUNDINGS = Array.from({ length: 8 }, (_, index): Vec3[] => {
  const near = index * Math.PI / 4;
  const far = near + 0.4;

  return [[2.5 * Math.cos(near), 2.5 * Math.sin(near), 2.5], [6 * Math.cos(far), 6 * Math.sin(far), 6]];
}).flat();
/** How many parts around the slope can be left out on its far side */
const SECTOR_COUNT = 24;
const NUMBERS_PER_VERTEX = 6;
const FULL_TURN = 2 * Math.PI;

/**
 * The flat needles of a Nordmann fir, combed to both sides of its twigs and over them. The twigs hang down `slope` in
 * rows, one over another like shingles, and fan out from the middle of each bough.
 *
 * A normal is longer than 1 and carries what the shader paints a needle with: see `needles.vert`.
 */
export async function createNeedles(options: NeedlesOptions) {
  await giveWay();
  const bed = new NeedleBed(options);
  await bed.grow();

  return bed.build();
}

/** The needles over one slope. They are all laid first, as how dark each place is depends on those over it. */
class NeedleBed {
  private readonly slope: Slope;
  private readonly size: Vec3;
  /** How long the slope is */
  private readonly whole: number;
  /** How far up the slope, from 0 to 1, evenly spread distances along it are */
  private readonly shares: number[];
  private readonly snow?: SlopeMap;
  private readonly needles: Needle[] = [];
  private seed = 7;

  constructor(private readonly options: NeedlesOptions) {
    const { slope, size, getSnowThickness } = options;
    this.slope = slope;
    this.size = size;
    const places = Array.from({ length: SLOPE_STEPS + 1 }, (_, step) => slope(step / SLOPE_STEPS, 0));
    const lengths = [0];
    places.slice(1).forEach((place, index) => lengths.push(lengths[index] + getDistance3(places[index], place)));
    this.whole = lengths[SLOPE_STEPS];
    let high = 1;
    this.shares = Array.from({ length: SHARE_STEPS + 1 }, (_, step) => {
      const distance = this.whole * step / SHARE_STEPS;
      while (high < SLOPE_STEPS && lengths[high] < distance) high++;

      return (high - 1 + (distance - lengths[high - 1]) / (lengths[high] - lengths[high - 1])) / SLOPE_STEPS;
    });
    if (getSnowThickness) {
      this.snow = this.createMap(0);
      this.snow.fill(getSnowThickness);
    }
  }

  async grow() {
    const { boughCount, twigLength, getOverhang, getLean } = this.options;
    const length = this.size[2];
    const tips = 0.8 * length;
    const step = 0.45 * twigLength;

    /** How many twigs `spread` apart lie around the slope at a distance up it */
    const countTwigs = (distance: number, spread: number) => {
      const middle = this.slope(this.getShare(distance), 0);
      const around = FULL_TURN * Math.hypot(middle[0], middle[2]) / (spread * length);

      return around > 0.8 * boughCount
        ? boughCount * Math.max(1, Math.round(around / boughCount))
        : Math.max(6, Math.round(around));
    };
    const getTwigAngle = (number: number, count: number, shift: number) => (
      (number + shift + 0.05 * this.getRandom()) / count * FULL_TURN
    );

    // The hem, each layer of it a little shorter than the one over it
    const hemCount = countTwigs(0, 1);
    for (let layer = 0; layer < 3; layer++) {
      await giveWay();
      for (let number = 0; number < hemCount; number++) {
        const angle = getTwigAngle(number, hemCount, layer === 1 ? 0.5 : 0);
        const end = 0.04 * twigLength * this.getRandom() - getOverhang(angle) + 0.35 * length * layer;
        // From just under the snow, or from as far up as it is long
        const snowFoot = this.findSnowFoot(angle);
        const start = Math.min(snowFoot === undefined ? Infinity : snowFoot + 0.35 * length, end + tips + twigLength);
        this.addTwig({
          start,
          angle,
          turn: getLean(angle) + 0.04 * this.getRandom(),
          length: Math.max(start - end - tips, 0.3 * twigLength),
          lift: (number % 2 === 0 ? 0.25 : 0.7) - 0.6 * layer,
          layer: layer < 2 ? 'hem' : 'deep',
        });
      }
    }

    // The rows up the slope, of which the last one covers the very top
    const first = tips + twigLength + step;
    const last = this.whole + 0.2 * twigLength + getOverhang(0);
    const rowCount = Math.max(1, Math.round((last - first) / step));
    for (let row = 0; row <= rowCount; row++) {
      await giveWay();
      const distance = mix(first, last, row / rowCount);
      // As many as fit around where they are the widest, which is nearer to their ends at the top
      const count = countTwigs(
        distance - getOverhang(0) - mix(0.6, 0.95, distance / this.whole) * twigLength, 1.3,
      );
      for (let number = 0; number < count; number++) {
        const angle = getTwigAngle(number, count, row % 2 === 0 ? 0.5 : 0);
        const start = Math.min(distance - getOverhang(angle) + 0.03 * twigLength * this.getRandom(), this.whole);
        this.addTwig({
          start,
          angle,
          turn: getLean(angle) + 0.04 * this.getRandom(),
          length: twigLength,
          // Every other one lies higher, so that neighbors do not grow through each other
          lift: number % 2 === 0 ? 0.25 : 0.75,
          layer: 'slope',
        });
        if (row % 2 === 0) {
          const deepAngle = angle + Math.PI / count;
          this.addTwig({
            start, angle: deepAngle, turn: getLean(deepAngle), length: twigLength, lift: 0, layer: 'deep',
          });
        }
      }
    }
  }

  async build() {
    const cover = await this.createCover();
    let vertexCount = 0;
    let indexCount = 0;
    for (const { isDeep } of this.needles) {
      const sides = (isDeep ? DEEP_SECTION : SECTION).length;
      const rings = (isDeep ? DEEP_OUTLINE : OUTLINE).length;
      vertexCount += sides * rings + 1;
      indexCount += (sides - 1) * (6 * (rings - 1) + 3);
    }
    const vertices = new Float32Array(vertexCount * NUMBERS_PER_VERTEX);
    // After the needles as they are, the same ones without the relief across them, which is enough for their shadows
    const flatCount = this.needles.reduce((sum, { isDeep }) => sum + (isDeep ? 9 : 15), 0);
    const indices = new Uint32Array(indexCount + flatCount);
    let flatIndex = indexCount;
    let vertex = 0;
    let index = 0;

    const writeNeedle = (needle: Needle) => {
      const outline = needle.isDeep ? DEEP_OUTLINE : OUTLINE;
      const section = needle.isDeep ? DEEP_SECTION : SECTION;
      this.writeVertices(needle, cover, vertices, vertex * NUMBERS_PER_VERTEX);

      const sides = section.length;
      const tip = vertex + outline.length * sides;
      let right = vertex;
      for (; right + sides < tip; right += sides) {
        const left = right + sides - 1;
        indices.set([left, right, left + sides, right, right + sides, left + sides], flatIndex);
        flatIndex += 6;
      }
      indices.set([right + sides - 1, right, tip], flatIndex);
      flatIndex += 3;
      for (let side = 0; side < sides - 1; side++) {
        let a = vertex + side + 1;
        let b = vertex + side;
        for (; b + sides < tip; a += sides, b += sides) {
          indices[index++] = a;
          indices[index++] = b;
          indices[index++] = a + sides;
          indices[index++] = b;
          indices[index++] = b + sides;
          indices[index++] = a + sides;
        }
        indices[index++] = a;
        indices[index++] = b;
        indices[index++] = tip;
      }
      vertex = tip + 1;
    };

    const sectors = await mapInSlices(this.splitIntoSectors(), (needles): MeshPart => {
      const start = index;
      needles.forEach(writeNeedle);

      return { start, count: index - start };
    });

    return {
      ...buildMesh(vertices, indices, sectors),
      count: indexCount,
      levels: [{ start: indexCount, count: flatCount, shift: this.size[1] / 2 }],
    };
  }

  private splitIntoSectors() {
    const sectors = Array.from({ length: SECTOR_COUNT }, (): Needle[] => []);
    for (const needle of this.needles) {
      const share = getAngle(getMiddle(needle, 0.5)) / FULL_TURN + 0.5;
      sectors[Math.min(Math.floor(share * SECTOR_COUNT), SECTOR_COUNT - 1)].push(needle);
    }

    return sectors;
  }

  /** The next of a row of numbers from -1 to 1 that is always the same */
  private getRandom() {
    this.seed = (Math.imul(this.seed, 1_664_525) + 1_013_904_223) >>> 0;

    return (this.seed >>> 8) / 2 ** 23 - 1;
  }

  private getShare(distance: number) {
    const last = this.shares.length - 1;
    const place = distance / this.whole * last;
    if (place <= 0) return 0;
    if (place >= last) return 1;
    const low = Math.floor(place);

    return mix(this.shares[low], this.shares[low + 1], place - low);
  }

  /** The place at a distance up the slope, or below its foot when it is negative, where things hang straight down */
  private getPlace(distance: number, angle: number): Place {
    const share = this.getShare(distance);
    const low = this.slope(Math.max(0, share - 0.04), angle);
    const high = this.slope(Math.min(1, share + 0.04), angle);
    const level = Math.max(share, 0.001);
    const side = normalize3(subtract3(this.slope(level, angle + 0.03), this.slope(level, angle - 0.03)));
    const hanging = smoothstep(0.5 * this.size[2], -0.5 * this.size[2], distance);
    const straight: Vec3 = [0.55 * Math.sin(angle), -1, 0.55 * Math.cos(angle)];
    const down = normalize3(mix3(normalize3(subtract3(low, high)), straight, hanging));

    return {
      point: addScaled3(this.slope(share, angle), down, Math.max(0, -distance)),
      down,
      side,
      out: normalize3(cross3(down, side)),
    };
  }

  /** How far up the slope the snow begins at an angle */
  private findSnowFoot(angle: number) {
    if (!this.snow) return undefined;
    for (let distance = 0; distance < 0.6 * this.whole; distance += 0.1 * this.size[2]) {
      if (this.snow.getHeight(distance, angle) > 0) return distance;
    }

    return undefined;
  }

  /** A twig that lies on the slope and rises from it toward its end, over the roots of the next ones */
  private addTwig({
    start, angle, turn, length, lift, layer,
  }: TwigOptions) {
    const isDeep = layer === 'deep';
    const [needleWidth, , needleLength] = this.size;
    const tone = this.getRandom();
    const stations = Math.max(2, Math.round(length / ((isDeep ? 1.9 : 1.45) * needleWidth)));
    const cosine = Math.cos(turn);
    const sine = Math.sin(turn);
    let distance = start;
    let turned = angle;
    for (let station = 0; station <= stations; station++) {
      const along = station / stations;
      const place = this.getPlace(distance, turned);
      const twig = {
        place,
        way: addScaled3(scale3(place.down, cosine), place.side, sine),
        across: addScaled3(scale3(place.side, cosine), place.down, -sine),
        distance,
        height: needleWidth * (isDeep ? 0.1 + lift : 0.2 + lift + along),
        tone,
        youth: layer === 'hem' ? 0.35 + 0.35 * along : smoothstep(0.45, 1, along),
        layer,
      };
      const size = mix(1, 0.86, along);
      if (station === stations) {
        this.addNeedle(twig, -1.45, 0.30, 0.88 * size);
        this.addNeedle(twig, 1.45, 0.30, 0.88 * size);
        this.addNeedle(twig, 0, 0, 1.04 * size);
      } else {
        const spread = layer === 'slope' ? SPREAD : HEM_SPREAD;
        this.addNeedle(twig, -1.45, spread, size);
        this.addNeedle(twig, 1.45, spread, size);
        // The row over the twig
        if (!isDeep) this.addNeedle(twig, 0, 0.22, 0.75 * size);
      }
      distance -= length / stations * cosine;
      turned += length / stations * sine / Math.max(Math.hypot(place.point[0], place.point[2]), needleLength);
    }
  }

  /** `turn` around the twig is 0 out of the slope and a right angle to its sides */
  private addNeedle({
    place, way, across, distance, height, tone, youth, layer,
  }: {
    place: Place;
    way: Vec3;
    across: Vec3;
    distance: number;
    height: number;
    tone: number;
    youth: number;
    layer: Layer;
  }, turn: number, spread: number, size: number) {
    const [needleWidth, , needleLength] = this.size;
    const around = turn + 0.06 * this.getRandom();
    const angle = spread + 0.05 * this.getRandom();
    const aside = addScaled3(scale3(place.out, Math.cos(around)), across, Math.sin(around));
    const needleWay = addScaled3(scale3(way, Math.cos(angle)), aside, Math.sin(angle));
    // It is twisted at its root, so that its face looks to the sky
    const look = addScaled3(
      add3(place.out, [0, 0.35, 0]), across, 0.22 * Math.sin(around) + 0.05 * this.getRandom(),
    );
    const face = normalize3(addScaled3(look, needleWay, -dot3(look, needleWay)));
    const needle: Needle = {
      root: addScaled3(place.point, place.out, height),
      way: needleWay,
      face,
      across: cross3(needleWay, face),
      length: needleLength * size * (1 + 0.07 * this.getRandom()),
      width: needleWidth * (1 + 0.05 * this.getRandom()),
      bend: needleLength * (0.07 + 0.03 * this.getRandom()),
      tone: 0.5 + 0.3 * tone + 0.2 * this.getRandom(),
      youth,
      isDeep: layer === 'deep',
      distance,
      height,
      descent: dot3(needleWay, place.down),
      rise: dot3(needleWay, place.out),
    };
    if (!this.isBlocked(needle) && !this.isInSnow(needle, layer === 'hem')) this.needles.push(needle);
  }

  private isBlocked(needle: Needle) {
    const { isTaken } = this.options;
    if (!isTaken) return false;
    for (let step = 1; step <= TAKEN_CHECKS; step++) {
      if (isTaken(getMiddle(needle, step / TAKEN_CHECKS))) return true;
    }

    return false;
  }

  /**
   * Whether snow hides the needle or the needle lies on it. It may go under the snow's edge or, at its foot, come out
   * from there.
   */
  private isInSnow(needle: Needle, isFromUnder: boolean) {
    const { snow } = this;
    if (!snow) return false;
    const thickness = this.size[1];
    // How many places along it are under the snow and in or over it, and the first and the last of both
    let hidden = 0;
    let over = 0;
    let first = SNOW_CHECKS;
    let last = 0;
    for (let step = 0; step <= SNOW_CHECKS; step++) {
      const along = step / SNOW_CHECKS;
      const distance = getDistanceUp(needle, along);
      let lowest = 0;
      let highest = 0;
      if (snow.hasAny(distance)) {
        const middle = getMiddle(needle, along);
        const depths = [-0.5, 0, 0.5].map((share) => (
          snow.getHeight(distance, getAngle(addScaled3(middle, needle.across, share * needle.width)))
        ));
        lowest = Math.min(...depths);
        highest = Math.max(...depths);
      }
      // Under the slope it is hidden too
      if (lowest > getHeightOver(needle, along) + thickness / 2) hidden++;
      else if (highest > 0) over++;
      else continue;
      first = Math.min(first, step);
      last = step;
    }
    const covered = hidden + over;
    if (covered === 0) return false;
    // What is seen of it has to be in one piece, and long enough not to look like a stub
    if (isFromUnder) return covered > 5 || last >= covered || over > (hidden === 0 ? 2 : 1);

    return hidden === 0 ? over > 1 : covered > 7 || first <= SNOW_CHECKS - covered || over > 2;
  }

  /** Writes a needle down as vertices, each with how open its place is */
  private writeVertices(needle: Needle, cover: SlopeMap, vertices: Float32Array, start: number) {
    const {
      way, face, across, width, tone, youth, isDeep,
    } = needle;
    const thickness = this.size[1];
    const paint = 2 * Math.floor(3.99 * tone) + 8 * Math.floor(3.99 * youth);
    let offset = start;

    const getOpenness = (point: Vec3, along: number, height: number) => (
      cover.getOpenness(getDistanceUp(needle, along), getAngle(point), height) * (isDeep ? 0.6 : mix(0.62, 1, along))
    );
    const write = (point: Vec3, normal: Vec3, openness: number, own = 0) => {
      const length = (paint + own + 1.05 + 0.9 * openness) / getLength3(normal);
      vertices[offset++] = point[0];
      vertices[offset++] = point[1];
      vertices[offset++] = point[2];
      vertices[offset++] = normal[0] * length;
      vertices[offset++] = normal[1] * length;
      vertices[offset++] = normal[2] * length;
    };

    for (const [along, breadth] of isDeep ? DEEP_OUTLINE : OUTLINE) {
      const middle = getMiddle(needle, along);
      const top = getHeightOver(needle, along) + thickness / 4;
      const edge = breadth * width / 2;
      const lift = thickness / 2 * (0.4 + 0.6 * breadth);
      const left = getOpenness(addScaled3(middle, across, -edge), along, top);
      const center = getOpenness(middle, along, top);
      const right = getOpenness(addScaled3(middle, across, edge), along, top);
      for (const {
        side, up, normal, isGroove,
      } of isDeep ? DEEP_SECTION : SECTION) {
        write(
          addScaled3(addScaled3(middle, across, side * edge), face, up * lift),
          addScaled3(scale3(across, normal[0]), face, normal[1]),
          side === 0 ? center : side < 0 ? left : right,
          isGroove ? 1 : 0,
        );
      }
    }
    const tip = getMiddle(needle, 1);
    write(tip, addScaled3(way, face, 0.5), getOpenness(tip, 1, getHeightOver(needle, 1)));
  }

  /** How high the needles stand over each cell of the slope */
  private async createCover() {
    const cover = this.createMap(4 * this.size[2]);
    for (const needle of this.needles) {
      await giveWay();
      const steps = Math.floor(needle.length / cover.cell) + 1;
      for (let step = 0; step <= steps; step++) {
        const along = step / steps;
        const middle = getMiddle(needle, along);
        const distance = getDistanceUp(needle, along);
        const height = getHeightOver(needle, along) + this.size[1] / 2;
        for (let side = -1; side <= 1; side++) {
          cover.raise(distance, getAngle(addScaled3(middle, needle.across, side * 0.36 * needle.width)), height);
        }
      }
    }

    return cover;
  }

  private createMap(below: number) {
    return new SlopeMap({
      cell: CELL_SIZE * this.size[0],
      whole: this.whole,
      below,
      getShare: (distance) => this.getShare(distance),
      slope: this.slope,
    });
  }
}

/** Heights over the slope, in rows of cells around it */
class SlopeMap {
  readonly cell: number;
  /** The number of the lowest row, which is under the slope's foot */
  private readonly low: number;
  private readonly rows: { start: number; count: number; share: number }[] = [];
  private readonly heights: Float32Array;
  private readonly highest: Float32Array;

  constructor({
    cell, whole, below, getShare, slope,
  }: { cell: number; whole: number; below: number; getShare: (distance: number) => number; slope: Slope }) {
    this.cell = cell;
    this.low = -Math.floor(below / cell);
    let start = 0;
    for (let row = this.low; row <= Math.floor(whole / cell); row++) {
      const share = getShare(row * cell);
      const point = slope(share, 0);
      const count = Math.max(6, Math.floor(FULL_TURN * Math.hypot(point[0], point[2]) / cell));
      this.rows.push({ start, count, share });
      start += count;
    }
    this.heights = new Float32Array(start);
    this.highest = new Float32Array(this.rows.length);
  }

  /** `getThickness` takes how far up the slope a place is, from 0 to 1, and its angle */
  fill(getThickness: (share: number, angle: number) => number) {
    this.rows.forEach(({ start, count, share }, index) => {
      for (let column = 0; column < count; column++) {
        const height = getThickness(share, (column + 0.5) / count * FULL_TURN);
        this.heights[start + column] = height;
        this.highest[index] = Math.max(this.highest[index], height);
      }
    });
  }

  raise(distance: number, angle: number, height: number) {
    const cell = this.findCell(distance, angle);
    this.heights[cell] = Math.max(this.heights[cell], height);
  }

  /** `aside` is how many cells to the right of the angle */
  getHeight(distance: number, angle: number, aside = 0) {
    return this.heights[this.findCell(distance, angle, aside)];
  }

  /** Whether anything is over the slope at this distance up it */
  hasAny(distance: number) {
    return this.highest[this.findRow(distance)] > 0;
  }

  /** From 0 deep between the needles to 1 where nothing around stands higher */
  getOpenness(distance: number, angle: number, height: number) {
    let shade = 0;
    for (const [up, aside, reach] of SURROUNDINGS) {
      const rise = this.getHeight(distance + up * this.cell, angle, aside) - height;
      shade += clamp(rise / (reach * this.cell) - 0.12, 0, 1);
    }

    return Math.max(0, 1 - shade / 7);
  }

  private findRow(distance: number) {
    return clamp(Math.round(distance / this.cell) - this.low, 0, this.rows.length - 1);
  }

  private findCell(distance: number, angle: number, aside = 0) {
    const { start, count } = this.rows[this.findRow(distance)];
    const column = Math.floor(angle / FULL_TURN * count + aside) % count;

    return start + (column < 0 ? column + count : column);
  }
}

function getMiddle({
  root, way, face, length, bend,
}: Needle, along: number): Vec3 {
  return addScaled3(addScaled3(root, way, length * along), face, -bend * along * along);
}

function getDistanceUp({ distance, descent, length }: Needle, along: number) {
  return distance - descent * length * along;
}

function getHeightOver({
  height, rise, length, bend,
}: Needle, along: number) {
  return height + rise * length * along - bend * along * along;
}

function getAngle(point: Vec3) {
  return Math.atan2(point[0], point[2]);
}
