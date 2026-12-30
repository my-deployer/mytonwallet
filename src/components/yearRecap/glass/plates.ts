import type { Vec2, Vec3 } from './math';
import type { Spot } from './mesh';
import type { Outline } from './outline';

import { thinLine } from './levels';
import {
  add2, addScaled3, copySign, cross3, getLength2, mix, mix2, normalize2, normalize3, scale2, scale3, subtract2,
  subtract3,
} from './math';
import { createRevolution, MeshBuilder, smoothCurve } from './mesh';
import { getOutward, insetOutline, outlineLine, resampleOutline, triangulate } from './outline';
import { giveWay } from './slices';

/**
 * How much a figure's edge is like a square's, from 2 for a round one up, and the edge from the front face to the back
 * one: how far out a point is and how far to the front, each from 0 to 1
 */
const FIGURE_SQUARENESS = 2.6;
const FIGURE_EDGE = Array.from({ length: 17 }, (_, step): Vec2 => {
  const angle = (0.5 - step / 16) * Math.PI;

  return [
    Math.max(0, Math.cos(angle)) ** (2 / FIGURE_SQUARENESS),
    copySign(Math.abs(Math.sin(angle)) ** (2 / FIGURE_SQUARENESS), Math.sin(angle)),
  ];
});
/** Between two points of a plate's border, for a figure as large as a page's digits */
const FIGURE_STEP = 2;
/** How far from its line a plate's border can be, in the plate's reaches */
const BORDER_SHIFT = 1 / 3000;

/** The corners of a rectangle counter-clockwise from the right upper one, each on its side of the middle */
const QUADRANTS: Vec2[] = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
/**
 * The curves of the right upper corner of iOS's continuous rounded rectangle, from the right side to the top: how far
 * their ends and controls are from the two sides, in radii
 */
const CONTINUOUS_CORNER: Vec2[][] = [
  [[0, 1.528665], [0, 1.088490], [0, 0.868407], [0.074911, 0.631494]],
  [[0.074911, 0.631494], [0.169060, 0.372824], [0.372824, 0.169060], [0.631494, 0.074911]],
  [[0.631494, 0.074911], [0.868407, 0], [1.088490, 0], [1.528665, 0]],
];

/** How far in front of a coin's middle its face is, in its radii */
export const COIN_FACE = 0.14;

interface PlateOptions {
  /** How far inside the outline the plate is */
  inset?: number;
  /** How far from the border the faces start */
  bevel: number;
  /** From the middle of the plate to a face */
  thickness: number;
  /** Between two points of the border */
  step?: number;
}

interface FlatSpot {
  point: Vec2;
  outward: Vec2;
}

/**
 * A plate in the shape of a thick line along `line`, one figure even where the line meets itself. `radius` is half the
 * line's width, and `fillet` is how round the corners are where strokes meet.
 */
export function createFigure(line: Vec2[], {
  isLoop = false, radius, fillet, ...rest
}: { isLoop?: boolean; radius: number; fillet: number } & Omit<PlateOptions, 'inset'>) {
  // Drawn too thick and cut back, which leaves the corners between strokes round
  return createPlate(outlineLine(line, isLoop, radius + fillet), { ...rest, inset: fillet });
}

/** A plate that faces the viewer. Its faces are flat, and its edge is as round as a coin's. */
export async function createPlate(outline: Outline, {
  inset = 0, bevel, thickness, step = FIGURE_STEP,
}: PlateOptions) {
  await giveWay();
  // Few points are enough along the straight parts
  const spots = resampleOutline(insetOutline(outline, inset + bevel), step).map((border) => {
    const outwards = border.map((_, index) => getOutward(border, index));
    const reach = Math.max(...border.map(getLength2));

    return thinLine(border, outwards, BORDER_SHIFT * reach)
      .map((index): FlatSpot => ({ point: border[index], outward: outwards[index] }));
  });
  const borders = spots.map((border) => border.map(({ point }) => point));
  await giveWay();
  const builder = new MeshBuilder();
  const sides = FIGURE_EDGE.length;
  for (const border of spots) {
    builder.addRings(border.map(({ point, outward }) => FIGURE_EDGE.map(([out, front]): Spot => {
      const slopeOut = out ** (FIGURE_SQUARENESS - 1) / bevel;
      const slopeFront = copySign(Math.abs(front) ** (FIGURE_SQUARENESS - 1), front) / thickness;
      const place = add2(point, scale2(outward, bevel * out));

      return {
        point: [place[0], place[1], thickness * front],
        normal: normalize3([outward[0] * slopeOut, outward[1] * slopeOut, slopeFront]),
      };
    })), true, { isOpen: true, isBorder: true });
  }
  await giveWay();
  // The points of the borders are the first ones of the edge and, on the back, the last ones
  for (const [a, b, c] of triangulate(borders)) {
    builder.addTriangle(a * sides, b * sides, c * sides);
    builder.addTriangle((c + 1) * sides - 1, (b + 1) * sides - 1, (a + 1) * sides - 1);
  }

  return builder.build();
}

/** A coin of radius 1 facing the viewer, in the shape of the logo's coin on the wallet's first screen */
export function createCoin({ isSmall = false } = {}) {
  const steps = isSmall ? 28 : 64;

  return createRevolution(Array.from({ length: steps + 1 }, (_, step): Vec2 => {
    const share = step / steps;
    const height = -Math.cos(share * Math.PI);

    return [
      Math.sin(Math.min(share, 1 - share) * Math.PI) ** (2 / 7),
      copySign(Math.sqrt(Math.abs(height)), height) * COIN_FACE,
    ];
  }), { axis: 'z', segments: isSmall ? 64 : 128 });
}

/** A small coin of radius 1 facing the viewer, with a raised rim around its faces */
export function createRimmedCoin() {
  const face = COIN_FACE * 0.62;
  const front: Vec2[] = [
    [1, 0], [1, 0.5 * COIN_FACE], [0.985, 0.86 * COIN_FACE], [0.94, COIN_FACE], [0.88, COIN_FACE],
    [0.83, 0.86 * COIN_FACE], [0.80, face], [0.76, face], [0.4, face], [0, face],
  ];
  const back = front.slice(1).reverse().map(([radius, height]): Vec2 => [radius, -height]);

  return createRevolution(smoothCurve([...back, ...front], 2), { axis: 'z', segments: 64 });
}

/** A slab of `size` facing the viewer, its corners rounded by `corner` and its rims by `rim` */
export function createSlab(size: Vec3, corner: number, rim: number) {
  const steps = 16;
  const half: Vec2 = [size[0] / 2 - corner, size[1] / 2 - corner];
  const outline = QUADRANTS.flatMap(([signX, signY], index) => (
    Array.from({ length: steps + 1 }, (_, step): FlatSpot => {
      const angle = (index + step / steps) * Math.PI / 2;
      const outward: Vec2 = [Math.cos(angle), Math.sin(angle)];

      return { point: [half[0] * signX + corner * outward[0], half[1] * signY + corner * outward[1]], outward };
    })
  ));

  return createFlatPlate(outline, size[2], rim);
}

/**
 * A slab with the corners of iOS's continuous rounded rectangles. They are smaller where `size` has no room for them.
 */
export function createPane(size: Vec3, corner: number, rim: number) {
  const steps = 12;
  const half: Vec2 = [size[0] / 2, size[1] / 2];
  const radius = Math.min(corner, Math.min(...half) / CONTINUOUS_CORNER[0][0][1]);
  const bend = CONTINUOUS_CORNER.flatMap(([a, b, c, d]) => Array.from({ length: steps + 1 }, (_, step) => {
    const t = step / steps;
    const left = 1 - t;
    const inset = [0, 1].map((axis) => (
      a[axis] * left ** 3 + 3 * b[axis] * left * left * t + 3 * c[axis] * left * t * t + d[axis] * t ** 3
    )) as Vec2;
    const way = [0, 1].map((axis) => (
      (b[axis] - a[axis]) * left * left + 2 * (c[axis] - b[axis]) * left * t + (d[axis] - c[axis]) * t * t
    )) as Vec2;

    return { inset: scale2(inset, radius), outward: normalize2([-way[1], way[0]]) };
  }));
  const outline = QUADRANTS.flatMap(([signX, signY], index) => (
    index % 2 === 0 ? bend : bend.slice().reverse()
  ).map(({ inset, outward }): FlatSpot => ({
    point: [(half[0] - inset[0]) * signX, (half[1] - inset[1]) * signY],
    outward: [outward[0] * signX, outward[1] * signY],
  })));

  return createFlatPlate(outline, size[2], rim);
}

/** A tile with a half side of 1 facing the viewer, its outline a squircle as an app icon's, `depth` deep */
export function createSquircle(depth: number) {
  const power = 4.6;
  const count = 128;
  const outline = Array.from({ length: count }, (_, index): FlatSpot => {
    const angle = index / count * 2 * Math.PI;
    const way: Vec2 = [Math.cos(angle), Math.sin(angle)];
    const point = scale2(way, (Math.abs(way[0]) ** power + Math.abs(way[1]) ** power) ** (-1 / power));

    return {
      point,
      outward: normalize2(point.map((value) => copySign(Math.abs(value) ** (power - 1), value)) as Vec2),
    };
  });

  return createFlatPlate(outline, depth, depth * 0.45);
}

/** A plate `depth` deep facing the viewer, whose `outline` goes counter-clockwise, its rims rounded by `rim` */
function createFlatPlate(outline: FlatSpot[], depth: number, rim: number) {
  const turns = Array.from({ length: 11 }, (_, step) => step / 10 * Math.PI / 2);

  function createRim(turn: number, side: number) {
    return outline.map(({ point, outward }): Spot => {
      const place = add2(point, scale2(outward, -rim * (1 - Math.cos(turn))));

      return {
        point: [place[0], place[1], side * (depth / 2 - rim + rim * Math.sin(turn))],
        normal: [outward[0] * Math.cos(turn), outward[1] * Math.cos(turn), side * Math.sin(turn)],
      };
    });
  }

  const rings = [
    ...turns.slice().reverse().map((turn) => createRim(turn, -1)), ...turns.map((turn) => createRim(turn, 1)),
  ];
  const builder = new MeshBuilder();
  builder.addRings(rings);
  builder.addCap(rings[0], true);
  builder.addCap(rings[rings.length - 1], false);

  return builder.build();
}

/**
 * The corners of a star of radius 1 before they are rounded, from the top counter-clockwise, every other one a notch
 */
export const STAR_CORNERS = Array.from({ length: 10 }, (_, index): Vec2 => {
  const angle = (0.5 + index / 5) * Math.PI;

  return scale2([Math.cos(angle), Math.sin(angle)], index % 2 === 0 ? 1.08 : 0.54);
});

/** A star of radius 1 facing the viewer, puffed up in the middle, its corners rounded */
export function createStar() {
  const depth = 0.42;
  const corners = STAR_CORNERS;
  const outline = corners.flatMap((corner, index) => {
    const before = corners[(index + corners.length - 1) % corners.length];
    const after = corners[(index + 1) % corners.length];
    const from = mix2(corner, before, 0.3);
    const to = mix2(corner, after, 0.3);
    const next = mix2(corner, after, 0.7);
    // A curve across the corner, then the straight edge to where the next one starts
    return [
      ...Array.from({ length: 11 }, (_, step) => (
        mix2(mix2(from, corner, step / 10), mix2(corner, to, step / 10), step / 10)
      )),
      ...Array.from({ length: 4 }, (_, step) => mix2(to, next, (step + 1) / 5)),
    ];
  });
  const count = outline.length;
  const steps = 26;

  function getPoint(share: number, index: number, side: number): Vec3 {
    const [x, y] = scale2(outline[(index + count) % count], share);

    return [x, y, side * depth * Math.max(0, 1 - share ** 2.2) ** 0.62];
  }

  function createStarRing(share: number, side: number) {
    const here = Math.min(Math.max(share, 0.02), 0.985);

    return outline.map((_, index): Spot => ({
      point: getPoint(share, index, side),
      normal: scale3(normalize3(cross3(
        subtract3(getPoint(here + 0.012, index, side), getPoint(here - 0.012, index, side)),
        subtract3(getPoint(here, index + 1, side), getPoint(here, index - 1, side)),
      )), side),
    }));
  }

  const radii = Array.from({ length: steps + 1 }, (_, step) => Math.sin(step / steps * Math.PI / 2));
  const builder = new MeshBuilder();
  builder.addRings([
    ...radii.map((share) => createStarRing(share, -1)),
    ...radii.slice(0, -1).reverse().map((share) => createStarRing(share, 1)),
  ]);

  return builder.build();
}

interface ArrowOptions {
  /** How far from the origin it is */
  radius: number;
  /** The angles that it starts and ends at, clockwise, in radians */
  start: number;
  end: number;
  width: number;
  /** The width of its head and its length */
  head: Vec2;
  thickness: number;
}

/** A flat arrow bent around the origin, one plate that faces the viewer */
export function createArrow({
  radius, start, end, width, head, thickness,
}: ArrowOptions) {
  const length = (start - end) * radius;
  const half = width / 2;
  const neck = length - head[1];
  const rim = thickness * 0.4;
  // One side of the arrow: how far along it a point is and how far from its middle line
  const barb: Vec2 = [neck, head[0] / 2];
  const tip: Vec2 = [length, 0];
  const inner: Vec2 = [neck, half];
  const side: Vec2[] = [
    ...Array.from({ length: 11 }, (_, step): Vec2 => {
      const angle = step / 10 * Math.PI / 2;

      return [half - half * Math.cos(angle), half * Math.sin(angle)];
    }),
    ...Array.from({ length: 23 }, (_, step): Vec2 => [mix(half, neck - 2, (step + 1) / 24), half]),
    ...roundCorner(inner, [half, half], barb, 1.6),
    ...roundCorner(barb, inner, tip, 7.5),
    ...roundCorner(tip, barb, [barb[0], -barb[1]], 7).slice(0, 5),
  ];
  const turns = [1, 2, 3, 4, 5].map((step) => step / 5 * Math.PI / 2);
  const allTurns = [...turns.slice().reverse().map((turn) => -turn), ...turns];
  const rings = side.map((place, index) => {
    const way = normalize2(subtract2(side[Math.min(index + 1, side.length - 1)], side[Math.max(index - 1, 0)]));
    const outward: Vec2 = index === 0 ? [-1, 0] : index === side.length - 1 ? [1, 0] : [-way[1], way[0]];

    function createSpot(turn: number, sign: number): Spot {
      const [along, across] = add2(place, scale2(outward, -rim * (1 - Math.cos(turn))));
      const aside = Math.max(0, across) * sign;
      const angle = start - along / radius;
      const away: Vec3 = [Math.cos(angle), Math.sin(angle), 0];
      const ahead: Vec3 = [Math.sin(angle), -Math.cos(angle), 0];
      const flat = addScaled3(scale3(ahead, outward[0]), away, outward[1] * sign);

      return {
        point: addScaled3(
          [0, 0, copySign(thickness / 2 - rim, turn) + rim * Math.sin(turn)], away, radius + aside,
        ),
        normal: addScaled3([0, 0, Math.sin(turn)], flat, Math.cos(turn)),
      };
    }

    return [
      ...allTurns.map((turn) => createSpot(turn, 1)),
      ...allTurns.slice().reverse().map((turn) => createSpot(turn, -1)),
    ];
  });
  const builder = new MeshBuilder();
  builder.addRings(rings);

  return builder.build();
}

/** A round corner at `corner` between two straight ways, `reach` long along each */
function roundCorner(corner: Vec2, from: Vec2, to: Vec2, reach: number) {
  const [a, b] = [from, to].map((end) => {
    const way = subtract2(end, corner);

    return add2(corner, scale2(way, reach / getLength2(way)));
  });

  return Array.from({ length: 9 }, (_, step) => (
    mix2(mix2(a, corner, step / 8), mix2(corner, b, step / 8), step / 8)
  ));
}
