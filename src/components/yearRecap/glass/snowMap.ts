import type { Vec2, Vec3 } from './math';

import {
  clamp, getLength3, mix, mix2, scale3, smoothstep,
} from './math';
import { MeshBuilder } from './mesh';
import { giveWay } from './slices';

/**
 * How high over the smoothed shape of the body the border of the snow is, and which share of the snow's thickness an
 * edge of the body takes up at most where it stands out of that shape
 */
const LIFT = 2;
const EDGE_SHARE = 0.65;
/**
 * How far behind the front of the body the snow goes on from its border, round as the front, how much narrower it gets
 * there, and at which angles of this curve the mesh has points
 */
const SINKING = 8;
const NARROWING = 5;
const UNDERSIDE_TURNS = [0.7, 1.35];
/**
 * How far below its surroundings a hollow is where its shade is the darkest, and how long the normals are there. Their
 * length is how open a place is.
 */
const DEEPEST_HOLLOW = 3.5;
const SHADE_OPENNESS = 0.45;
/** The squares of shares of the whole thickness at which the mesh is cut, so that the round border is even */
const CUTS = [0, 0.05, 0.18, 0.42, 0.75];

/**
 * Snow on the front of a body, as a map of places with x to the right and y up. Its surface is one height toward the
 * viewer over each place, so that it cannot fold or tear, whatever it lies on.
 */
export class SnowMap {
  readonly origin: Vec2;
  readonly columns: number;
  readonly rows: number;
  /**
   * How far inside the border each place is, below 0 around the snow, row by row from the origin up. The border stays a
   * few places away from the ends of the map.
   */
  readonly insides: Float64Array;
  /** How far to the viewer the front of the body is there, 0 where there is none */
  readonly ground: Float64Array;

  constructor(low: Vec2, high: Vec2, readonly step: number) {
    this.origin = low;
    this.columns = Math.ceil((high[0] - low[0]) / step) + 1;
    this.rows = Math.ceil((high[1] - low[1]) / step) + 1;
    this.insides = new Float64Array(this.columns * this.rows).fill(-Infinity);
    this.ground = new Float64Array(this.columns * this.rows);
  }

  getPlace(index: number): Vec2 {
    return [
      this.origin[0] + (index % this.columns) * this.step,
      this.origin[1] + Math.floor(index / this.columns) * this.step,
    ];
  }

  /** How far each place is from the line through `points`, or `reach` where it is farther */
  getDistances(points: Vec2[], reach: number) {
    const { origin, step, columns, rows } = this;
    const squares = new Float64Array(this.insides.length).fill(reach * reach);
    const findRange = (from: number, to: number, start: number, count: number): Vec2 => [
      Math.max(0, Math.trunc((Math.min(from, to) - reach - start) / step)),
      Math.min(count, Math.trunc((Math.max(from, to) + reach - start) / step) + 1),
    ];
    for (let number = 1; number < points.length; number++) {
      const from = points[number - 1];
      const to = points[number];
      const wayX = to[0] - from[0];
      const wayY = to[1] - from[1];
      const length = Math.max(wayX * wayX + wayY * wayY, 0.001);
      const [firstRow, rowEnd] = findRange(from[1], to[1], origin[1], rows);
      const [firstColumn, columnEnd] = findRange(from[0], to[0], origin[0], columns);
      for (let row = firstRow; row < rowEnd; row++) {
        const up = origin[1] + row * step - from[1];
        for (let column = firstColumn; column < columnEnd; column++) {
          const aside = origin[0] + column * step - from[0];
          const share = clamp((aside * wayX + up * wayY) / length, 0, 1);
          const x = aside - share * wayX;
          const y = up - share * wayY;
          const index = row * columns + column;
          squares[index] = Math.min(squares[index], x * x + y * y);
        }
      }
    }

    return squares.map(Math.sqrt);
  }

  /** The snow, `thickness` thick from `rounding` inside its border on, and with a round border */
  async createMesh(thickness: number, rounding: number) {
    // The square of a quarter circle has an even slope at the border and none at the top
    const squares = this.smooth(this.insides.map((inside) => {
      const share = Math.min(1, inside / rounding);

      return share > 0 ? share * (2 - share) : Math.max(-1, 2 * share);
    }), 1);
    await giveWay();
    const smoothGround = this.smooth(this.ground, 4);
    await giveWay();
    const bed = this.smooth(this.widen(smoothGround.map((smooth, index) => (
      Math.max(smooth + LIFT, this.ground[index] + 1 - EDGE_SHARE * thickness * Math.max(0, squares[index]))
    )), 2), 1);
    await giveWay();
    const openness = this.smooth(this.smooth(bed, 4).map((smooth, index) => (
      mix(1, SHADE_OPENNESS, smoothstep(0, DEEPEST_HOLLOW, smooth - bed[index]))
    )), 2);

    return new SnowCutter(this, { squares, bed, openness, thickness }).cut();
  }

  /** Means of `values` over so many places to each side, taken three times, which is close to a bell */
  private smooth(values: Float64Array, reach: number) {
    const takeMean = (line: Float64Array) => {
      const last = line.length - 1;
      let sum = 0;
      for (let place = -reach - 1; place < reach; place++) sum += line[clamp(place, 0, last)];

      return line.map((_, index) => {
        sum += line[Math.min(index + reach, last)] - line[Math.max(index - reach - 1, 0)];

        return sum / (2 * reach + 1);
      });
    };

    return this.filter(this.filter(this.filter(values, takeMean), takeMean), takeMean);
  }

  /** The highest of `values` over so many places to each side */
  private widen(values: Float64Array, reach: number) {
    return this.filter(values, (line) => line.map((_, index) => (
      Math.max(...line.subarray(Math.max(0, index - reach), index + reach + 1))
    )));
  }

  /** `values` with `change` used on each row and then on each column of them */
  private filter(values: Float64Array, change: (line: Float64Array) => Float64Array) {
    const { columns, rows } = this;
    const changed = new Float64Array(values.length);
    for (let row = 0; row < rows; row++) {
      changed.set(change(values.subarray(row * columns, (row + 1) * columns)), row * columns);
    }
    const line = new Float64Array(rows);
    for (let column = 0; column < columns; column++) {
      for (let row = 0; row < rows; row++) line[row] = changed[row * columns + column];
      change(line).forEach((value, row) => {
        changed[row * columns + column] = value;
      });
    }

    return changed;
  }
}

interface SnowShape {
  /** The squares of shares of the whole thickness, below 0 around the snow */
  squares: Float64Array;
  /** What the snow lies on */
  bed: Float64Array;
  openness: Float64Array;
  thickness: number;
}

/** Makes a mesh of the part of a map that is under snow */
class SnowCutter {
  private readonly builder = new MeshBuilder();
  /** The numbers of the vertices over the places that have one */
  private readonly vertices = new Map<number, number>();

  constructor(private readonly map: SnowMap, private readonly shape: SnowShape) {}

  async cut() {
    const { columns, rows } = this.map;
    const { squares } = this.shape;
    for (let row = 1; row < rows - 2; row++) {
      await giveWay();
      for (let column = 1; column < columns - 2; column++) {
        const a = row * columns + column;
        const b = a + 1;
        const c = a + columns;
        const d = c + 1;
        const halves = (row + column) % 2 === 0 ? [[a, b, d], [a, d, c]] : [[a, b, c], [b, d, c]];
        for (const places of halves) {
          if (places.some((place) => squares[place] > 0)) this.fill(places);
        }
      }
    }

    return this.builder.build();
  }

  /** Fills the part under snow of a triangle, its places counter-clockwise, cut along lines of even thickness */
  private fill(places: number[]) {
    const { squares } = this.shape;
    const [low, middle, high] = places.slice().sort((a, b) => squares[a] - squares[b]);
    const isTurned = places[(places.indexOf(low) + 1) % 3] !== middle;
    const append = (polygon: number[]) => {
      for (let index = 1; index < polygon.length - 1; index++) {
        if (isTurned) this.builder.addTriangle(polygon[0], polygon[index + 1], polygon[index]);
        else this.builder.addTriangle(polygon[0], polygon[index], polygon[index + 1]);
      }
    };
    const getShare = (square: number, from: number, to: number) => (
      (square - squares[from]) / (squares[to] - squares[from])
    );

    let polygon = squares[low] > 0 ? [this.addCorner(low)] : [];
    let isPastMiddle = false;
    for (const square of CUTS) {
      if (square < squares[low] || square >= squares[high]) continue;
      if (!isPastMiddle && squares[middle] <= square) {
        isPastMiddle = true;
        if (polygon.length) polygon.push(this.addCorner(middle));
      }
      const [from, to] = isPastMiddle ? [middle, high] : [low, middle];
      const long = getShare(square, low, high);
      const short = getShare(square, from, to);
      const line = [this.addPoint(low, high, long), this.addPoint(from, to, short)];
      if (polygon.length) {
        append([...polygon, line[1], line[0]]);
      } else {
        let rim = line;
        for (const turn of UNDERSIDE_TURNS) {
          const next = [this.addPoint(low, high, long, turn), this.addPoint(from, to, short, turn)];
          append([rim[1], rim[0], ...next]);
          rim = next;
        }
      }
      polygon = line;
    }
    append([...polygon, ...(isPastMiddle ? [] : [this.addCorner(middle)]), this.addCorner(high)]);
  }

  private addCorner(place: number) {
    let vertex = this.vertices.get(place);
    if (vertex === undefined) {
      vertex = this.addPoint(place, place, 0);
      this.vertices.set(place, vertex);
    }

    return vertex;
  }

  /** Adds a point a `share` of the way from one place to another, on the snow or at a `turn` of its round underside */
  private addPoint(from: number, to: number, share: number, turn = 0) {
    const { map } = this;
    const {
      squares, bed, openness, thickness,
    } = this.shape;
    const blend = (values: Float64Array) => mix(values[from], values[to], share);
    const blendSlope = (values: Float64Array) => mix2(this.getSlope(values, from), this.getSlope(values, to), share);

    const [slopeX, slopeY] = blendSlope(squares);
    const outwardX = -0.5 * thickness * thickness * slopeX;
    const outwardY = -0.5 * thickness * thickness * slopeY;
    const bottom = blend(bed);
    const [x, y] = mix2(map.getPlace(from), map.getPlace(to), share);
    let point: Vec3;
    let normal: Vec3;
    if (turn > 0) {
      const length = Math.max(Math.hypot(outwardX, outwardY), 0.001);
      const sideX = outwardX / length;
      const sideY = outwardY / length;
      const inward = NARROWING * (1 - Math.cos(turn));
      const depth = (bottom - Math.min(map.ground[from], map.ground[to]) + SINKING) * Math.sin(turn);
      point = [x - inward * sideX, y - inward * sideY, bottom - depth];
      normal = [sideX * Math.cos(turn), sideY * Math.cos(turn), -Math.sin(turn)];
    } else {
      const height = thickness * Math.sqrt(Math.max(0, blend(squares)));
      const [bedX, bedY] = blendSlope(bed);
      point = [x, y, bottom + height];
      normal = [outwardX - height * bedX, outwardY - height * bedY, height];
    }

    return this.builder.addVertex(point, scale3(normal, blend(openness) / Math.max(getLength3(normal), 0.001)));
  }

  private getSlope(values: Float64Array, place: number): Vec2 {
    const { columns, step } = this.map;

    return [
      (values[place + 1] - values[place - 1]) / (2 * step),
      (values[place + columns] - values[place - columns]) / (2 * step),
    ];
  }
}
