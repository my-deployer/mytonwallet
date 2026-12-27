import type { Vec2 } from './math';

import {
  add2, dot2, getDistance2, mix2, normalize2, scale2, subtract2,
} from './math';

/** Closed lines with the figure to the left of the way along each */
export type Outline = Vec2[][];

/** Cells of a map across the longest side of a figure */
const MAP_SIZE = 200;
/** Cells around a figure on its map */
const MAP_MARGIN = 2;
/** The least points of a border that is worth drawing */
const LEAST_BORDER = 5;

/**
 * For each case of the corners of a cell that are inside, from the left lower one counter-clockwise, the sides that the
 * border comes in and goes out through, with the inside to its left. The sides go from the lower one counter-clockwise.
 */
const CELL_CROSSINGS: [number, number][][] = [
  [], [[0, 3]], [[1, 0]], [[1, 3]], [[2, 1]], [[0, 3], [2, 1]], [[2, 0]], [[2, 3]],
  [[3, 2]], [[0, 2]], [[1, 0], [3, 2]], [[1, 2]], [[3, 1]], [[0, 1]], [[3, 0]], [],
];
/** The same for two opposite corners inside that are joined through the middle of the cell */
const JOINED_CROSSINGS: Record<number, [number, number][]> = {
  5: [[0, 1], [2, 3]],
  10: [[3, 0], [1, 2]],
};

/** Values at the points of a square grid, row by row from the origin up */
interface PlaneMap {
  origin: Vec2;
  step: number;
  columns: number;
  rows: number;
  values: Float32Array;
}

/**
 * The border of a thick line along `line`, `radius` to each side of it. The last point is joined to the first if
 * `isLoop`.
 */
export function outlineLine(line: Vec2[], isLoop: boolean, radius: number): Outline {
  const map = createMap([line], radius);
  const distances = measureDistances(map, [isLoop ? [...line, line[0]] : line], radius + (MAP_MARGIN + 2) * map.step);

  return traceBorders({ ...map, values: distances.map((distance) => radius - distance) });
}

/** The figure without what is closer than `distance` to its border */
export function insetOutline(outline: Outline, distance: number): Outline {
  const map = createMap(outline, 0);
  const distances = measureDistances(
    map, outline.map((border) => [...border, border[0]]), distance + 2 * map.step,
  );
  const isInside = findInside(map, outline);

  return traceBorders({
    ...map, values: distances.map((value, index) => (isInside[index] ? value : -value) - distance),
  });
}

/** Points about `step` apart along each closed line of `outline` */
export function resampleOutline(outline: Outline, step: number): Outline {
  return outline.map((line) => {
    const distances = [0];
    line.forEach((point, index) => {
      distances.push(distances[index] + getDistance2(point, line[(index + 1) % line.length]));
    });
    const length = distances[line.length];
    const count = Math.floor(length / step);
    let span = 0;

    return Array.from({ length: count }, (_, index) => {
      const distance = length * index / count;
      while (distances[span + 1] <= distance) span++;
      const share = (distance - distances[span]) / (distances[span + 1] - distances[span]);

      return mix2(line[span], line[(span + 1) % line.length], share);
    });
  }).filter((line) => line.length >= LEAST_BORDER);
}

/**
 * Triangles that fill one figure with the holes in it, by the numbers of their corners. The points of `borders` are
 * numbered one border after another.
 */
export function triangulate(borders: Outline): [number, number, number][] {
  const points = borders.flat();

  function getTurn(a: number, b: number, c: number) {
    const [ax, ay] = points[a];

    return (points[b][0] - ax) * (points[c][1] - ay) - (points[b][1] - ay) * (points[c][0] - ax);
  }

  function getArea(ring: number[]) {
    let area = 0;
    for (let index = 1; index < ring.length - 1; index++) area += getTurn(ring[0], ring[index], ring[index + 1]);

    return area;
  }

  let start = 0;
  const rings = borders.map((border) => {
    const ring = border.map((_, index) => start + index);
    start += border.length;

    return ring;
  }).sort((a, b) => getArea(b) - getArea(a));

  // Each hole is joined to the outer border by a cut between their points closest to each other, which crosses nothing
  const ring = rings.shift()!;
  while (rings.length) {
    const cut = { hole: 0, from: 0, to: 0, length: Infinity };
    rings.forEach((border, hole) => {
      ring.forEach((outer, from) => {
        border.forEach((inner, to) => {
          const length = getDistance2(points[outer], points[inner]);
          if (length < cut.length) Object.assign(cut, { hole, from, to, length });
        });
      });
    });
    const [hole] = rings.splice(cut.hole, 1);
    ring.splice(cut.from + 1, 0, ...hole.slice(cut.to), ...hole.slice(0, cut.to + 1), ring[cut.from]);
  }

  // Corners that no other point is in are cut off one after another
  const triangles: [number, number, number][] = [];
  let index = 0;
  let misses = 0;
  while (ring.length > 3 && misses < ring.length) {
    index %= ring.length;
    const before = ring[(index + ring.length - 1) % ring.length];
    const corner = ring[index];
    const after = ring[(index + 1) % ring.length];
    const isFree = getTurn(before, corner, after) > 0 && !ring.some((point) => (
      !areSamePoints(points[point], points[before]) && !areSamePoints(points[point], points[corner])
      && !areSamePoints(points[point], points[after])
      && getTurn(before, corner, point) >= 0 && getTurn(corner, after, point) >= 0 && getTurn(after, before, point) >= 0
    ));
    if (isFree) {
      triangles.push([before, corner, after]);
      ring.splice(index, 1);
      misses = 0;
    } else {
      misses++;
    }
    // Not next to the last one, which would make a fan of slivers
    index++;
  }
  triangles.push([ring[0], ring[1], ring[2]]);

  return triangles;
}

function areSamePoints(a: Vec2, b: Vec2) {
  return a[0] === b[0] && a[1] === b[1];
}

function createMap(lines: Vec2[][], reach: number): Omit<PlaneMap, 'values'> {
  const points = lines.flat();
  const low: Vec2 = [Infinity, Infinity];
  const high: Vec2 = [-Infinity, -Infinity];
  points.forEach(([x, y]) => {
    low[0] = Math.min(low[0], x);
    low[1] = Math.min(low[1], y);
    high[0] = Math.max(high[0], x);
    high[1] = Math.max(high[1], y);
  });
  const step = (Math.max(high[0] - low[0], high[1] - low[1]) + 2 * reach) / MAP_SIZE;
  const margin = reach + MAP_MARGIN * step;

  return {
    origin: [low[0] - margin, low[1] - margin],
    step,
    columns: Math.ceil((high[0] - low[0] + 2 * margin) / step) + 1,
    rows: Math.ceil((high[1] - low[1] + 2 * margin) / step) + 1,
  };
}

/** How far each point of the map is from the nearest of `lines`, `reach` where it is further */
function measureDistances(
  { origin, step, columns, rows }: Omit<PlaneMap, 'values'>, lines: Vec2[][], reach: number,
) {
  const squares = new Float32Array(columns * rows).fill(reach * reach);
  for (const line of lines) {
    for (let index = 1; index < line.length; index++) {
      const from = line[index - 1];
      const way = subtract2(line[index], from);
      const length = Math.max(dot2(way, way), 1e-12);
      const lowColumn = Math.max(0, Math.floor((Math.min(from[0], line[index][0]) - reach - origin[0]) / step));
      const highColumn = Math.min(
        columns, Math.ceil((Math.max(from[0], line[index][0]) + reach - origin[0]) / step) + 1,
      );
      const lowRow = Math.max(0, Math.floor((Math.min(from[1], line[index][1]) - reach - origin[1]) / step));
      const highRow = Math.min(rows, Math.ceil((Math.max(from[1], line[index][1]) + reach - origin[1]) / step) + 1);
      for (let row = lowRow; row < highRow; row++) {
        const up = origin[1] + row * step - from[1];
        for (let column = lowColumn; column < highColumn; column++) {
          const aside = origin[0] + column * step - from[0];
          const share = Math.min(1, Math.max(0, (aside * way[0] + up * way[1]) / length));
          const x = aside - share * way[0];
          const y = up - share * way[1];
          const square = x * x + y * y;
          if (square < squares[row * columns + column]) squares[row * columns + column] = square;
        }
      }
    }
  }

  return squares.map(Math.sqrt);
}

/** Whether each point of the map is in the figure, by how many borders a way from the left to it crosses */
function findInside({ origin, step, columns, rows }: Omit<PlaneMap, 'values'>, outline: Outline) {
  const isInside = new Uint8Array(columns * rows);
  for (let row = 0; row < rows; row++) {
    const y = origin[1] + row * step;
    for (const border of outline) {
      border.forEach((from, index) => {
        const to = border[(index + 1) % border.length];
        if ((from[1] <= y) === (to[1] <= y)) return;
        const x = from[0] + (to[0] - from[0]) * (y - from[1]) / (to[1] - from[1]);
        for (let column = Math.max(0, Math.ceil((x - origin[0]) / step)); column < columns; column++) {
          isInside[row * columns + column] ^= 1;
        }
      });
    }
  }

  return isInside;
}

/** The lines where the values of a map go through 0, with those above it to the left */
function traceBorders({
  origin, step, columns, rows, values,
}: PlaneMap): Outline {
  // Each side of a cell has a number, twice that of its first point, and one more for an upright one
  const next = new Map<number, number>();
  for (let row = 0; row < rows - 1; row++) {
    for (let column = 0; column < columns - 1; column++) {
      const index = row * columns + column;
      const corners = [index, index + 1, index + columns + 1, index + columns];
      const kind = corners.reduce((sum, corner, bit) => sum + (values[corner] > 0 ? 1 << bit : 0), 0);
      if (kind === 0 || kind === 15) continue;
      const sides = [2 * index, 2 * (index + 1) + 1, 2 * (index + columns), 2 * index + 1];
      const isJoined = kind in JOINED_CROSSINGS && corners.reduce((sum, corner) => sum + values[corner], 0) > 0;
      const crossings = isJoined ? JOINED_CROSSINGS[kind] : CELL_CROSSINGS[kind];
      crossings.forEach(([from, to]) => next.set(sides[from], sides[to]));
    }
  }

  function getCrossing(side: number): Vec2 {
    const from = side >> 1;
    const isUpright = Boolean(side & 1);
    const to = isUpright ? from + columns : from + 1;
    const share = values[from] / (values[from] - values[to]);
    const corner: Vec2 = [from % columns, Math.floor(from / columns)];

    return add2(origin, scale2(add2(corner, isUpright ? [0, share] : [share, 0]), step));
  }

  const lines: Outline = [];
  while (next.size) {
    const line: Vec2[] = [];
    let side: number | undefined = next.keys().next().value;
    while (side !== undefined && next.has(side)) {
      line.push(getCrossing(side));
      const following: number = next.get(side)!;
      next.delete(side);
      side = following;
    }
    lines.push(line);
  }

  return lines;
}

/** The way out of the figure at each point of a border */
export function getOutward(border: Vec2[], index: number): Vec2 {
  const [x, y] = normalize2(
    subtract2(border[(index + 1) % border.length], border[(index + border.length - 1) % border.length]),
  );

  return [y, -x];
}
