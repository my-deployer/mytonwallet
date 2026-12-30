import type { Vec2 } from './math';
import type { MeshPart } from './mesh';

/** Points of a mesh in rings one after another, each point joined with the next ones around its ring and up the rings */
export interface MeshGrid {
  /** The number of its first vertex */
  start: number;
  ringCount: number;
  sideCount: number;
  /** Whether the last ring is joined with the first one */
  isLoop: boolean;
  /** Whether the first point of a ring is not joined with its last one */
  isOpen?: boolean;
  /** Whether other triangles go through all the rings, so none of them can go */
  isBorder?: boolean;
}

/** The flat end of the mesh's first grid: a middle and the points around it, one after another */
export interface MeshCap {
  start: number;
  sideCount: number;
  isFirst: boolean;
}

/** The triangles of a mesh through fewer of its points */
export interface MeshLevel extends MeshPart {
  /** How far its surface can be from the whole one, in the mesh's own space */
  shift: number;
}

/** The rings and the sides of a grid that a level goes through */
interface Choice {
  rings: number[];
  sides: number[];
}

const NUMBERS_PER_VERTEX = 6;
/** How far the rings of each level are from the whole mesh, and its sides as well, in the mesh's reaches */
const SHIFTS = [1 / 3000, 1 / 1200, 1 / 500, 1 / 200, 1 / 80, 1 / 30];
/** A level with more triangles than such a share of the ones before it is not worth its memory */
const LARGEST_SHARE = 0.75;
const LEAST_RINGS = 3;
const LEAST_SIDES = 6;
/** A point that slides along the surface changes how it looks less than one that leaves it */
const SLIDE_SHARE = 0.1;
/** How far a normal can be from the whole mesh's one, and how far in a cell so small that few pixels show it */
const TURN = 0.04;
const SMALL_TURN = 4;

/** All the triangles of a mesh of `grids`, their `caps` and `others`, then those of its levels */
export function joinGrids(
  vertices: Float32Array, reach: number, grids: MeshGrid[], caps: MeshCap[], others: number[],
) {
  const whole = joinLevel(grids, grids.map(({ ringCount, sideCount }) => ({
    rings: getNumbers(ringCount), sides: getNumbers(sideCount),
  })), caps, others);
  const parts = [whole];
  const levels: MeshLevel[] = [];
  const bends = grids.map((grid) => measureBends(vertices, grid));
  let start = whole.length;
  for (const share of grids.length ? SHIFTS : []) {
    const shift = share * reach;
    const choices = grids.map((grid, index): Choice => ({
      rings: grid.isBorder ? getNumbers(grid.ringCount) : thin(bends[index].rings, shift, grid.isLoop, LEAST_RINGS),
      sides: thin(bends[index].sides, shift, !grid.isOpen, grid.isOpen ? 2 : LEAST_SIDES),
    }));
    const count = countLevel(grids, choices, caps, others);
    if (count > LARGEST_SHARE * parts[parts.length - 1].length) continue;

    parts.push(joinLevel(grids, choices, caps, others));
    levels.push({ start, count, shift: 2 * shift });
    start += count;
  }
  const indices = new Uint32Array(start);
  let place = 0;
  for (const part of parts) {
    indices.set(part, place);
    place += part.length;
  }

  return { indices, count: whole.length, levels };
}

/** The fewest triangles that are no farther than `shift` from the whole mesh, or `undefined` for all of them */
export function findLevel(levels: MeshLevel[], shift: number) {
  for (let index = levels.length - 1; index >= 0; index--) {
    if (levels[index].shift <= shift) return levels[index];
  }

  return undefined;
}

/** The numbers of the points of a closed line that are left where it stays within `shift` of itself, with its normals */
export function thinLine(points: Vec2[], normals: Vec2[], shift: number) {
  const vertices = new Float32Array(points.flatMap(([x, y], index) => [x, y, 0, ...normals[index], 0]));
  const { rings } = measureBends(vertices, {
    start: 0, ringCount: points.length, sideCount: 1, isLoop: true, isOpen: true,
  });

  return thin(rings, shift, true, LEAST_SIDES);
}

/** How far each line of points across a grid is from the middle between the lines next to it */
interface Bends {
  shifts: Float32Array;
  turns: Float32Array;
  /** The way to the next line */
  lengths: Float32Array;
}

function measureBends(vertices: Float32Array, {
  start, ringCount, sideCount, isLoop, isOpen,
}: MeshGrid) {
  const getBends = (
    count: number, crossCount: number, isAround: boolean, getVertex: (line: number, cross: number) => number,
  ): Bends => {
    const [shifts, turns, lengths] = [0, 0, 0].map(() => new Float32Array(count));
    for (let line = 0; line < count; line++) {
      const isEnd = !isAround && (line === 0 || line === count - 1);
      for (let cross = 0; cross < crossCount; cross++) {
        const here = getVertex(line, cross);
        const after = getVertex((line + 1) % count, cross);
        const wayX = vertices[after] - vertices[here];
        const wayY = vertices[after + 1] - vertices[here + 1];
        const wayZ = vertices[after + 2] - vertices[here + 2];
        const length = Math.sqrt(wayX * wayX + wayY * wayY + wayZ * wayZ);
        if (length > lengths[line]) lengths[line] = length;
        if (isEnd) continue;

        const before = getVertex((line + count - 1) % count, cross);
        const x = wayX + vertices[before] - vertices[here];
        const y = wayY + vertices[before + 1] - vertices[here + 1];
        const z = wayZ + vertices[before + 2] - vertices[here + 2];
        const normalX = vertices[here + 3];
        const normalY = vertices[here + 4];
        const normalZ = vertices[here + 5];
        const slide = Math.sqrt(x * x + y * y + z * z);
        const shift = Math.abs(x * normalX + y * normalY + z * normalZ) + SLIDE_SHARE * slide;
        if (shift > shifts[line]) shifts[line] = shift;
        const turnX = vertices[before + 3] + vertices[after + 3] - 2 * normalX;
        const turnY = vertices[before + 4] + vertices[after + 4] - 2 * normalY;
        const turnZ = vertices[before + 5] + vertices[after + 5] - 2 * normalZ;
        const turn = Math.sqrt(turnX * turnX + turnY * turnY + turnZ * turnZ);
        if (turn > turns[line]) turns[line] = turn;
      }
    }

    return { shifts, turns, lengths };
  };

  return {
    rings: getBends(ringCount, sideCount, isLoop, (ring, side) => (
      (start + ring * sideCount + side) * NUMBERS_PER_VERTEX
    )),
    sides: getBends(sideCount, ringCount, !isOpen, (side, ring) => (
      (start + ring * sideCount + side) * NUMBERS_PER_VERTEX
    )),
  };
}

/** The numbers of the lines that are left where the others are no farther than `shift` from the surface through them */
function thin({ shifts, turns, lengths }: Bends, shift: number, isAround: boolean, least: number) {
  const count = shifts.length;
  const end = isAround ? count : count - 1;
  const longest = Math.max(1, Math.floor(end / least));
  const lines: number[] = [];
  for (let line = 0; line < end;) {
    lines.push(line);
    let span = 1;
    while (span < longest && line + span < end && getIsNear(line, span + 1)) span++;
    line += span;
  }
  if (!isAround) lines.push(end);

  return lines;

  /** Whether all the lines between two of them, `span` apart, can go */
  function getIsNear(from: number, span: number) {
    let length = 0;
    for (let index = 0; index < span; index++) length += lengths[(from + index) % count];
    const mostTurn = Math.max(TURN, SMALL_TURN * shift / Math.max(length, 1e-9));
    // How far a line bent at some places is from the straight one between its ends is a sum of these bends
    for (let place = 1; place < span; place++) {
      let shiftSum = 0;
      let turnSum = 0;
      for (let bend = 1; bend < span; bend++) {
        const weight = Math.min(place, bend) * (span - Math.max(place, bend)) / span;
        shiftSum += weight * shifts[(from + bend) % count];
        turnSum += weight * turns[(from + bend) % count];
      }
      if (shiftSum > shift || turnSum > mostTurn) return false;
    }

    return true;
  }
}

function countLevel(grids: MeshGrid[], choices: Choice[], caps: MeshCap[], others: number[]) {
  const sum = grids.reduce((total, { isLoop, isOpen }, index) => {
    const { rings, sides } = choices[index];

    return total + 6 * (isLoop ? rings.length : rings.length - 1) * (isOpen ? sides.length - 1 : sides.length);
  }, others.length);

  return sum + caps.length * 3 * (choices[0]?.sides.length ?? 0);
}

function joinLevel(grids: MeshGrid[], choices: Choice[], caps: MeshCap[], others: number[]) {
  const indices = new Uint32Array(countLevel(grids, choices, caps, others));
  let place = 0;
  grids.forEach(({
    start, sideCount, isLoop, isOpen,
  }, number) => {
    const { rings, sides } = choices[number];
    for (let ring = 0; ring < (isLoop ? rings.length : rings.length - 1); ring++) {
      const here = start + rings[ring] * sideCount;
      const next = start + rings[(ring + 1) % rings.length] * sideCount;
      for (let index = 0; index < (isOpen ? sides.length - 1 : sides.length); index++) {
        const side = sides[index];
        const after = sides[(index + 1) % sides.length];
        indices[place++] = here + side;
        indices[place++] = here + after;
        indices[place++] = next + side;
        indices[place++] = here + after;
        indices[place++] = next + after;
        indices[place++] = next + side;
      }
    }
  });
  for (const { start, isFirst } of caps) {
    const { sides } = choices[0];
    sides.forEach((side, index) => {
      const a = start + 1 + side;
      const b = start + 1 + sides[(index + 1) % sides.length];
      indices[place++] = start;
      indices[place++] = isFirst ? b : a;
      indices[place++] = isFirst ? a : b;
    });
  }
  indices.set(others, place);

  return indices;
}

function getNumbers(count: number) {
  return Array.from({ length: count }, (_, number) => number);
}
