import type { MeshCap, MeshGrid, MeshLevel } from './levels';
import type { Vec2, Vec3 } from './math';

import { joinGrids } from './levels';
import {
  add3, addScaled3, cross3, dot3, getDistance3, getLength3, mix, mix3, normalize3, scale3, subtract3,
} from './math';
import { giveWay, mapInSlices } from './slices';

/** A closed surface, wound counter-clockwise as seen from outside */
export interface GlassMesh {
  /** Points and outward normals one after another */
  vertices: Float32Array;
  /** The numbers of the corners of its triangles, then of those of its levels */
  indices: Uint32Array;
  /** How many of them the whole mesh takes */
  count: number;
  /** The same surface through fewer and fewer points, for where it is small */
  levels: MeshLevel[];
  /** How far the mesh reaches from its middle across the screen */
  reach: number;
  /** Its equal parts around the y axis, from the back over the left side, if some of them can be left out */
  sectors?: MeshPart[];
}

/** Some of a mesh's indices, one after another */
export interface MeshPart {
  start: number;
  count: number;
}

export interface Spot {
  point: Vec3;
  normal: Vec3;
}

const NUMBERS_PER_VERTEX = 6;
const NORMAL_STEP = 0.1;
/**
 * How far a sector of a mesh turns away from the eye, from 0 to -1, before it is left out. What is a little beyond its
 * edge still shows.
 */
const FAR_SIDE = -0.55;

/** Collects the points and the triangles of a mesh */
export class MeshBuilder {
  private readonly vertices: number[] = [];
  /** The triangles that are neither in a grid nor in a cap */
  private readonly indices: number[] = [];
  private readonly grids: MeshGrid[] = [];
  private readonly caps: MeshCap[] = [];

  get count() {
    return this.vertices.length / NUMBERS_PER_VERTEX;
  }

  /** Returns the number of the vertex */
  addVertex(point: Vec3, normal: Vec3) {
    this.vertices.push(point[0], point[1], point[2], normal[0], normal[1], normal[2]);

    return this.count - 1;
  }

  addTriangle(a: number, b: number, c: number) {
    this.indices.push(a, b, c);
  }

  /** Rings of the same number of points, each of them closed and joined to the next one */
  addRings(rings: Spot[][], isLoop = false, options?: Pick<MeshGrid, 'isOpen' | 'isBorder'>) {
    const start = this.count;
    const sides = rings[0].length;
    for (const ring of rings) {
      for (const { point, normal } of ring) this.addVertex(point, normal);
    }
    this.grids.push({
      start, ringCount: rings.length, sideCount: sides, isLoop, ...options,
    });
  }

  /** Closes the end of a surface of rings with a flat cap */
  addCap(ring: Spot[], isFirst: boolean) {
    const sides = ring.length;
    // Points far from one another, as those of a sharp corner lie in one place
    const outward = normalize3(cross3(
      subtract3(ring[Math.floor(sides / 3)].point, ring[0].point),
      subtract3(ring[Math.floor(2 * sides / 3)].point, ring[0].point),
    ));
    const normal = scale3(outward, isFirst ? -1 : 1);
    const middle = scale3(ring.reduce<Vec3>((sum, spot) => add3(sum, spot.point), [0, 0, 0]), 1 / sides);
    const start = this.addVertex(middle, normal);
    for (const { point } of ring) this.addVertex(point, normal);
    this.caps.push({ start, sideCount: sides, isFirst });
  }

  build(): GlassMesh {
    const vertices = new Float32Array(this.vertices);
    const mesh = buildMesh(vertices, new Uint32Array());

    return { ...mesh, ...joinGrids(vertices, mesh.reach, this.grids, this.caps, this.indices) };
  }
}

export function buildMesh(vertices: Float32Array, indices: Uint32Array, sectors?: MeshPart[]): GlassMesh {
  let reach = 0;
  for (let start = 0; start < vertices.length; start += NUMBERS_PER_VERTEX) {
    reach = Math.max(reach, Math.hypot(vertices[start], vertices[start + 1]));
  }

  return {
    vertices, indices, count: indices.length, levels: [], reach, sectors,
  };
}

/**
 * What to draw of a mesh for an eye in the direction `way` from it, in its own space: all but the sectors on its far
 * side, which are fewer the higher the eye is
 */
export function getSeenParts({ count: whole, sectors }: GlassMesh, way: Vec3): MeshPart[] {
  if (!sectors) return [{ start: 0, count: whole }];

  const parts: MeshPart[] = [];
  sectors.forEach(({ start, count }, index) => {
    const angle = ((index + 0.5) / sectors.length - 0.5) * 2 * Math.PI;
    if (Math.sin(angle) * way[0] + Math.cos(angle) * way[2] <= FAR_SIDE) return;

    const last = parts[parts.length - 1];
    if (last && last.start + last.count === start) last.count += count;
    else parts.push({ start, count });
  });

  return parts;
}

function createRingMesh(rings: Spot[][], { isCapped = false, isLoop = false } = {}) {
  const builder = new MeshBuilder();
  builder.addRings(rings, isLoop);
  if (isCapped) {
    builder.addCap(rings[0], true);
    builder.addCap(rings[rings.length - 1], false);
  }

  return builder.build();
}

/** A surface of revolution through `profile`, points of radius and height from the bottom of the axis to its top */
export function createRevolution(
  profile: Vec2[], { axis = 'y', segments = 96 }: { axis?: 'y' | 'z'; segments?: number } = {},
) {
  return createRingMesh(profile.map((point, index) => {
    const before = profile[Math.max(index - 1, 0)];
    const after = profile[Math.min(index + 1, profile.length - 1)];
    const length = Math.hypot(after[0] - before[0], after[1] - before[1]);
    const outward: Vec2 = point[0] < 1e-4
      ? [0, index === 0 ? -1 : 1]
      : [(after[1] - before[1]) / length, -(after[0] - before[0]) / length];

    return Array.from({ length: segments }, (_, segment): Spot => {
      const angle = segment / segments * 2 * Math.PI;
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      // Around y it runs clockwise from above, so the outside winds counter-clockwise
      return axis === 'y' ? {
        point: [point[0] * cosine, point[1], -point[0] * sine],
        normal: [outward[0] * cosine, outward[1], -outward[0] * sine],
      } : {
        point: [point[0] * cosine, point[0] * sine, point[1]],
        normal: [outward[0] * cosine, outward[0] * sine, outward[1]],
      };
    });
  }));
}

/**
 * A surface around the y axis through `profile`, points of radius and height from the bottom to the top, that `shape`
 * bends into waves, drips or scallops: it takes a point of the profile with the angle around the axis, from the front
 * to the right, and returns where the point goes. An end of the profile that stays on the axis closes the surface.
 */
export async function createSculpture(
  profile: Vec2[], shape: (point: Vec2, angle: number) => Vec2, segments = 160,
) {
  const spots = findSpots(await mapInSlices(profile, (point) => (
    Array.from({ length: segments }, (_, segment): Vec3 => {
      const angle = segment / segments * 2 * Math.PI;
      const [radius, height] = shape(point, angle);

      return [radius * Math.sin(angle), height, radius * Math.cos(angle)];
    })
  )));
  await giveWay();
  const builder = new MeshBuilder();
  builder.addRings(spots);

  return builder.build();
}

/**
 * A surface through rings of the same number of points, from its foot to its top, which run around it from the front to
 * the right
 */
export function createSurface(points: Vec3[][]) {
  return createSurfaces([points]);
}

/** Several surfaces, each through rings as those of `createSurface`, all in one mesh */
export function createSurfaces(parts: Vec3[][][]) {
  const builder = new MeshBuilder();
  for (const part of parts) builder.addRings(findSpots(part));

  return builder.build();
}

/** The points of a surface with its outward normals there */
function findSpots(points: Vec3[][]) {
  const segments = points[0].length;

  return points.map((ring, index) => ring.map((point, segment): Spot => {
    const around = subtract3(ring[(segment + 1) % segments], ring[(segment + segments - 1) % segments]);
    if (getLength3(around) <= 1e-6) return { point, normal: [0, index === 0 ? -1 : 1, 0] };
    const up = subtract3(
      points[Math.min(index + 1, points.length - 1)][segment], points[Math.max(index - 1, 0)][segment],
    );

    return { point, normal: normalize3(cross3(around, up)) };
  }));
}

/** A ball of radius 1 */
export function createBall() {
  return createRevolution(Array.from({ length: 41 }, (_, step): Vec2 => {
    const angle = step / 40 * Math.PI;
    // The sine of `Math.PI` is above 0
    return [step === 40 ? 0 : Math.sin(angle), -Math.cos(angle)];
  }), { segments: 72 });
}

/** A round tube bent into a ring of radius 1 facing the viewer, `width` across the ring and `depth` along its axis */
export function createRing(width: number, depth: number) {
  const middle = 1 - width / 2;
  const sides = 32;
  const segments = 128;

  // Squared off a little, as a coin's lip is
  function swell(value: number) {
    return Math.sign(value) * Math.abs(value) ** 0.72;
  }

  function getSection(angle: number): Vec2 {
    return [swell(Math.cos(angle)) * width / 2, swell(Math.sin(angle)) * depth / 2];
  }

  return createRingMesh(Array.from({ length: segments }, (_, segment) => {
    const turn = segment / segments * 2 * Math.PI;
    const cosine = Math.cos(turn);
    const sine = Math.sin(turn);

    return Array.from({ length: sides }, (__, side): Spot => {
      // Offset by half a step, so no point falls on the poles, where the section's slope is undefined
      const angle = -(side + 0.5) / sides * 2 * Math.PI;
      const point = getSection(angle);
      const [beforeX, beforeY] = getSection(angle - 0.02);
      const [afterX, afterY] = getSection(angle + 0.02);
      const length = Math.hypot(afterX - beforeX, afterY - beforeY);
      const outward = (afterY - beforeY) / length;

      return {
        point: [(middle + point[0]) * cosine, (middle + point[0]) * sine, point[1]],
        normal: [outward * cosine, outward * sine, -(afterX - beforeX) / length],
      };
    });
  }), { isLoop: true });
}

/** A cylinder of radius 1 and height 2 around the y axis, its rims rounded off by `rounding` */
export function createCylinder(rounding: number) {
  const steps = 10;
  const rim = Array.from({ length: steps + 1 }, (_, step): Vec2 => {
    const angle = step / steps * Math.PI / 2;

    return [1 - rounding + rounding * Math.sin(angle), -1 + rounding - rounding * Math.cos(angle)];
  });
  const bottom: Vec2[] = [[0, -1], ...rim];

  return createRevolution([...bottom, ...bottom.slice().reverse().map(([radius, height]): Vec2 => [radius, -height])]);
}

/** A round tube of `radius` through `points`, with round ends */
export function createTube(points: Vec3[], radius: number, sides = 28) {
  const last = points.length - 1;
  const capSteps = 10;
  const rings: Spot[][] = [];
  let side: Vec3 | undefined;
  points.forEach((point, index) => {
    const tangent = normalize3(subtract3(points[Math.min(index + 1, last)], points[Math.max(index - 1, 0)]));
    // Each ring's frame is the one before it turned with the path, so the tube never twists
    side ??= getSide(tangent);
    side = normalize3(addScaled3(side, tangent, -dot3(side, tangent)));
    if (index === 0) {
      for (let step = 0; step < capSteps; step++) {
        rings.push(createTubeRing(point, side, tangent, -(1 - step / capSteps) * Math.PI / 2, radius, sides));
      }
    }
    rings.push(createTubeRing(point, side, tangent, 0, radius, sides));
    if (index === last) {
      for (let step = 1; step <= capSteps; step++) {
        rings.push(createTubeRing(point, side, tangent, step / capSteps * Math.PI / 2, radius, sides));
      }
    }
  });

  return createRingMesh(rings);
}

/**
 * A stripe that winds around a tube of `radius` through the same `points`, which lie in the plane of x and y, and over
 * its round far end. It makes a turn every `pitch` and covers `share` of it.
 */
export function createStripe(points: Vec3[], {
  radius, pitch, share,
}: { radius: number; pitch: number; share: number }) {
  const lengths = [0];
  points.slice(1).forEach((point, index) => lengths.push(lengths[index] + getDistance3(points[index], point)));
  const whole = lengths[lengths.length - 1];
  const end = whole + radius * Math.PI / 2;
  const sides = 28;
  const columns = 6;
  const builder = new MeshBuilder();
  const rows = Math.floor((end / pitch + share) * sides);

  function addSpot(distance: number, turn: number) {
    const along = Math.min(Math.max(0, distance), whole);
    const high = Math.max(1, lengths.findIndex((length) => length >= along));
    const low = high - 1;
    const point = mix3(points[low], points[high], (along - lengths[low]) / (lengths[high] - lengths[low]));
    const tangent = normalize3(subtract3(points[Math.min(high + 1, points.length - 1)], points[Math.max(low - 1, 0)]));
    const side: Vec3 = [tangent[1], -tangent[0], 0];
    const cap = Math.min(Math.max(0, distance - whole) / radius, Math.PI / 2);
    const around = addScaled3(scale3(side, Math.cos(turn)), cross3(tangent, side), Math.sin(turn));
    const normal = addScaled3(scale3(around, Math.cos(cap)), tangent, Math.sin(cap));
    // A little over the tube, so that it does not flicker
    builder.addVertex(addScaled3(point, normal, radius * 1.015), normal);
  }

  for (let row = 0; row <= rows; row++) {
    const turn = row / sides - share;
    for (let column = 0; column <= columns; column++) {
      addSpot(Math.min(end, pitch * (turn + share * column / columns)), turn * 2 * Math.PI);
    }
  }
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const a = row * (columns + 1) + column;
      const b = a + columns + 1;
      builder.addTriangle(a, b, a + 1);
      builder.addTriangle(b, b + 1, a + 1);
    }
  }

  return builder.build();
}

/** Straight sticks with round ends along `lines`, all in one mesh */
export function createSticks(lines: [Vec3, Vec3][], radius: number) {
  const capSteps = 4;
  const sides = 12;
  const builder = new MeshBuilder();
  for (const [from, to] of lines) {
    const tangent = normalize3(subtract3(to, from));
    const side = getSide(tangent);
    const angles = Array.from({ length: capSteps + 1 }, (_, step) => step / capSteps * Math.PI / 2);
    builder.addRings([
      ...angles.slice().reverse().map((angle) => createTubeRing(from, side, tangent, -angle, radius, sides)),
      ...angles.map((angle) => createTubeRing(to, side, tangent, angle, radius, sides)),
    ]);
  }

  return builder.build();
}

function getSide(tangent: Vec3) {
  return normalize3(cross3(tangent, Math.abs(tangent[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0]));
}

/** A tube's ring around `point`, or one of its rounded end `angle` along from the rim toward the tip */
function createTubeRing(point: Vec3, side: Vec3, tangent: Vec3, angle: number, radius: number, sides: number) {
  const other = cross3(tangent, side);

  return Array.from({ length: sides }, (_, index): Spot => {
    const turn = index / sides * 2 * Math.PI;
    const around = addScaled3(scale3(side, Math.cos(turn)), other, Math.sin(turn));
    const normal = addScaled3(scale3(around, Math.cos(angle)), tangent, Math.sin(angle));

    return { point: addScaled3(point, normal, radius), normal };
  });
}

/**
 * A thin body with round edges around a bent sheet. `getMiddle` takes how far across the sheet a place is, from -1 to
 * 1, and how far along it, from 0 to 1.
 */
export function createSheet(
  { rows, sides, thickness }: { rows: number; sides: number; thickness: number },
  getMiddle: (across: number, along: number) => Vec3,
) {
  return createSurface(Array.from({ length: rows + 1 }, (_, row) => {
    // Closer to one another at both ends
    const turn = mix(0.02, Math.PI - 0.02, row / rows);
    const along = (1 - Math.cos(turn)) / 2;

    return Array.from({ length: sides }, (__, side) => {
      const angle = side / sides * 2 * Math.PI;
      const across = -Math.cos(angle);
      const right = subtract3(
        getMiddle(Math.min(1, across + 0.01), along), getMiddle(Math.max(-1, across - 0.01), along),
      );
      const ahead = subtract3(
        getMiddle(across, Math.min(1, along + 0.01)), getMiddle(across, Math.max(0, along - 0.01)),
      );
      const lift = Math.sign(Math.sin(angle)) * Math.abs(Math.sin(angle) * Math.sin(turn)) ** 0.4;

      return addScaled3(getMiddle(across, along), normalize3(cross3(right, ahead)), lift * thickness / 2);
    });
  }));
}

/** This mesh with every point where `shape` takes it. The normals turn with the surface and keep their lengths. */
export function bendMesh({
  vertices, indices, count, levels, reach,
}: GlassMesh, shape: (point: Vec3) => Vec3) {
  const bent = new Float32Array(vertices.length);
  for (let start = 0; start < vertices.length; start += NUMBERS_PER_VERTEX) {
    const place: Vec3 = [vertices[start], vertices[start + 1], vertices[start + 2]];
    const normal: Vec3 = [vertices[start + 3], vertices[start + 4], vertices[start + 5]];
    const [x, y, z] = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).map((axis) => subtract3(
      shape(addScaled3(place, axis, NORMAL_STEP)), shape(addScaled3(place, axis, -NORMAL_STEP)),
    ));
    const turned = addScaled3(
      addScaled3(scale3(cross3(y, z), normal[0]), cross3(z, x), normal[1]), cross3(x, y), normal[2],
    );
    bent.set(shape(place), start);
    bent.set(scale3(normalize3(turned), getLength3(normal)), start + 3);
  }

  const mesh = buildMesh(bent, indices);
  const growth = mesh.reach / reach;

  return { ...mesh, count, levels: levels.map((level) => ({ ...level, shift: level.shift * growth })) };
}

/** A smooth curve through `controls`, without loops at sharp turns */
export function smoothCurve<Point extends number[]>(controls: Point[], steps: number): Point[] {
  const count = controls.length;

  function getControl(index: number) {
    if (index < 0) return blend(controls[1], controls[0], 2);

    return index < count ? controls[index] : blend(controls[count - 2], controls[count - 1], 2);
  }

  const points: Point[] = [];
  for (let span = 0; span < count - 1; span++) {
    const p = [-1, 0, 1, 2].map((offset) => getControl(span + offset));
    const knots = [0];
    for (let index = 0; index < 3; index++) {
      const square = p[index].reduce((sum, value, axis) => sum + (p[index + 1][axis] - value) ** 2, 0);
      knots.push(knots[index] + Math.sqrt(Math.max(Math.sqrt(square), 1e-6)));
    }
    for (let step = 0; step < steps; step++) {
      const time = knots[1] + (knots[2] - knots[1]) * step / steps;
      const mixKnots = (a: Point, b: Point, from: number, to: number) => (
        blend(a, b, (time - knots[from]) / (knots[to] - knots[from]))
      );
      const a = mixKnots(p[0], p[1], 0, 1);
      const b = mixKnots(p[1], p[2], 1, 2);
      const c = mixKnots(p[2], p[3], 2, 3);
      points.push(mixKnots(mixKnots(a, b, 0, 2), mixKnots(b, c, 1, 3), 1, 2));
    }
  }

  return [...points, controls[count - 1]];
}

function blend<Point extends number[]>(a: Point, b: Point, share: number) {
  return a.map((value, axis) => value + (b[axis] - value) * share) as Point;
}
