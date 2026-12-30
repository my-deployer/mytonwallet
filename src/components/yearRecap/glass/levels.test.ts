import type { Vec2, Vec3 } from './math';
import type { GlassMesh } from './mesh';

import { findLevel, thinLine } from './levels';
import { cross3, dot3, getLength3, subtract3 } from './math';
import { createBall, createTube, smoothCurve } from './mesh';

const NUMBERS_PER_VERTEX = 6;

const MESHES: [string, GlassMesh][] = [
  ['a ball', createBall()],
  ['a bent tube', createTube(smoothCurve<Vec3>([[-1, 0, 0], [0, 0.8, 0.2], [1, 0, 0]], 60), 0.2)],
];

describe.each(MESHES)('the levels of %s', (_, mesh) => {
  it('have fewer and fewer triangles', () => {
    expect(mesh.levels.length).toBeGreaterThan(1);
    const counts = [mesh.count, ...mesh.levels.map(({ count }) => count)];
    counts.slice(1).forEach((count, index) => expect(count).toBeLessThan(counts[index]));
  });

  it('have no holes', () => {
    [{ start: 0, count: mesh.count }, ...mesh.levels].forEach((level) => {
      expect(countOpenEdges(mesh, level)).toBe(0);
    });
  });

  it('stay as near the whole mesh as they say', () => {
    mesh.levels.forEach((level) => {
      const triangles = getTriangles(mesh, level);
      const farthest = Math.max(...getPoints(mesh).filter((_point, index) => index % 13 === 0).map((point) => (
        Math.min(...triangles.map((triangle) => getDistance(point, triangle)))
      )));
      expect(farthest).toBeLessThanOrEqual(level.shift);
    });
  });
});

it('finds the fewest triangles that are near enough', () => {
  const [, mesh] = MESHES[0];
  const last = mesh.levels[mesh.levels.length - 1];

  expect(findLevel(mesh.levels, mesh.levels[0].shift / 2)).toBeUndefined();
  expect(findLevel(mesh.levels, mesh.levels[1].shift)).toBe(mesh.levels[1]);
  expect(findLevel(mesh.levels, 1)).toBe(last);
});

it('leaves few points on the straight parts of a line and many on its bends', () => {
  const steps = Array.from({ length: 100 }, (_, index) => index / 100);
  // A stadium: two straight sides and two half circles
  const spots = [
    ...steps.map((step) => ({ point: [2 - 4 * step, 1], normal: [0, 1] })),
    ...steps.map((step) => getArcSpot(-2, Math.PI * (0.5 + step))),
    ...steps.map((step) => ({ point: [-2 + 4 * step, -1], normal: [0, -1] })),
    ...steps.map((step) => getArcSpot(2, Math.PI * (1.5 + step))),
  ] as { point: Vec2; normal: Vec2 }[];

  const left = thinLine(spots.map(({ point }) => point), spots.map(({ normal }) => normal), 0.001);
  const [straight, bent] = [0, 1].map((part) => (
    left.filter((index) => Math.floor(index / 100) % 2 === part).length
  ));

  expect(straight).toBeLessThan(10);
  expect(bent).toBeGreaterThan(50);
  expect(bent).toBeLessThan(150);
});

function getArcSpot(middle: number, angle: number) {
  return { point: [middle + Math.cos(angle), Math.sin(angle)], normal: [Math.cos(angle), Math.sin(angle)] };
}

function getPoint({ vertices }: GlassMesh, index: number): Vec3 {
  const start = index * NUMBERS_PER_VERTEX;

  return [vertices[start], vertices[start + 1], vertices[start + 2]];
}

function getPoints(mesh: GlassMesh) {
  return Array.from({ length: mesh.vertices.length / NUMBERS_PER_VERTEX }, (_, index) => getPoint(mesh, index));
}

function getTriangles(mesh: GlassMesh, { start, count }: { start: number; count: number }) {
  return Array.from({ length: count / 3 }, (_, triangle) => (
    [0, 1, 2].map((corner) => getPoint(mesh, mesh.indices[start + triangle * 3 + corner]))
  ));
}

/** The sides of triangles that no other triangle has the other way round. Points at one place count as one. */
function countOpenEdges(mesh: GlassMesh, level: { start: number; count: number }) {
  const getKey = (point: Vec3) => point.map((value) => Math.round(value * 1e4)).join();
  const edges = new Map<string, number>();
  getTriangles(mesh, level).forEach((triangle) => {
    const keys = triangle.map(getKey);
    if (new Set(keys).size < 3) return;

    keys.forEach((key, index) => {
      const next = keys[(index + 1) % 3];
      const [edge, step] = key < next ? [`${key}|${next}`, 1] : [`${next}|${key}`, -1];
      edges.set(edge, (edges.get(edge) ?? 0) + step);
    });
  });

  return [...edges.values()].filter((sum) => sum !== 0).length;
}

function getDistance(point: Vec3, [a, b, c]: Vec3[]) {
  const normal = cross3(subtract3(b, a), subtract3(c, a));
  const length = getLength3(normal);
  const isOver = length > 1e-12 && [[a, b], [b, c], [c, a]].every(([from, to]) => (
    dot3(cross3(subtract3(to, from), subtract3(point, from)), normal) >= 0
  ));
  if (isOver) return Math.abs(dot3(subtract3(point, a), normal)) / length;

  return Math.min(...[[a, b], [b, c], [c, a]].map(([from, to]) => {
    const way = subtract3(to, from);
    const share = Math.min(1, Math.max(0, dot3(subtract3(point, from), way) / (dot3(way, way) || 1)));

    return getLength3(subtract3(point, from.map((value, index) => value + way[index] * share) as Vec3));
  }));
}
