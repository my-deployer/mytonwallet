import type { Vec2, Vec3 } from '../glass/math';
import type { Outline } from '../glass/outline';

import {
  add2, dot2, getDistance2, getFraction, getLength2, normalize2, scale2, subtract2,
} from '../glass/math';
import { createSticks } from '../glass/mesh';
import { createPlate } from '../glass/plates';
import { giveWay, mapInSlices } from '../glass/slices';
import { createSnowcap } from '../glass/snowcap';

interface TelegramStarOptions {
  /** The snow on its edges, in shares of its size, and how steep a side it stays on, from 0 to 1 */
  snowThickness: number;
  snowSteepness: number;
  /** The sprinkles are a mesh for each of so many colors. None touches another or an edge. */
  colorCount: number;
}

interface Corner {
  place: Vec2;
  radius: number;
}

/** A straight line with round ends on the star's face, by its two ends and its middle */
type Sprinkle = [Vec2, Vec2, Vec2];

/**
 * The size of a star in its mesh. The points along a mesh's border are always as far apart, so a large one has rounder
 * corners.
 */
export const STAR_MESH_RADIUS = 200;
/** In shares of that: how far out its tips and its notches would be if they were sharp, and how round they are */
const TIP_REACH = 1.26;
const TIP_RADIUS = 0.16;
const NOTCH_REACH = 0.56;
const NOTCH_RADIUS = 0.08;
/** The corners of the narrowing cut that the notch under the left arm runs on into, as in the sign of Telegram Stars */
const CUT_CORNER = 3;
const CUT: Corner[] = [
  { place: [-0.62, -0.05], radius: 0.26 }, { place: [0.16, 0.06], radius: 0.024 },
  { place: [-0.55, -0.31], radius: 0.26 },
];
const ARC_STEPS = 24;
/** Where its flat face starts and half its thickness */
const BEVEL = 0.10;
const THICKNESS = 0.17;
/**
 * How far the paper plane stands out of the star, and the tips of the star that it does not have: the top and the right
 * foot
 */
const PLANE_HEIGHT = 0.018;
const TIPS_BEHIND_PLANE = [0, 6];
/**
 * The sprinkles on the star's face, in shares of its size: how long they are without their round ends, half their
 * thickness, and how far their middle lines are from one another, from the outline of what they lie on and from the
 * plane beside it
 */
const SPRINKLE_LENGTH = 0.048;
const SPRINKLE_RADIUS = 0.019;
const SPRINKLE_GAP = 0.065;
const SPRINKLE_MARGIN = 0.085;
const SPRINKLE_PLANE_MARGIN = 0.035;
/** How far from the plane's edge over the right foot none lies on the plane, which slopes down there */
const SPRINKLE_SLOPE = 0.13;
/** The lowest place for the middle of one, over the stars that stand before its feet */
const SPRINKLE_BOTTOM = -0.62;
const SPRINKLE_TRIES = 1200;

/**
 * A golden star in the shape of the sign of Telegram Stars facing the viewer: the star and the paper plane that stands
 * out of it
 */
export async function createTelegramStar({ snowThickness, snowSteepness, colorCount }: TelegramStarOptions) {
  const outline = createStarOutline();
  const plane = createStarOutline(TIPS_BEHIND_PLANE);
  const bodies = await mapInSlices([
    { border: outline, thickness: THICKNESS }, { border: plane, thickness: THICKNESS + PLANE_HEIGHT },
  ], ({ border, thickness }) => (
    createPlate(scaleOutline(border), { bevel: BEVEL * STAR_MESH_RADIUS, thickness: thickness * STAR_MESH_RADIUS })
  ));
  await giveWay();
  const snow = createSnowcap(scaleOutline(outline), {
    depth: THICKNESS * STAR_MESH_RADIUS, thickness: snowThickness * STAR_MESH_RADIUS, steepness: snowSteepness,
  });
  const sprinkles = await mapInSlices(await placeSprinkles(outline[0], plane[0], colorCount), (lines) => createSticks(
    lines.map(([from, , to]) => [placeOnFace(from, plane[0]), placeOnFace(to, plane[0])]),
    SPRINKLE_RADIUS * STAR_MESH_RADIUS,
  ));

  return { bodies, snow, sprinkles };
}

/** The outline of the sign around the origin. Where it has no tip, it goes straight from notch to notch. */
function createStarOutline(missingTips: number[] = []): Outline {
  // From the top counter-clockwise, every other one a notch
  const corners = Array.from({ length: 10 }, (_, index) => index)
    .filter((index) => !missingTips.includes(index))
    .flatMap((index): Corner[] => {
      if (index === CUT_CORNER) return CUT;
      const isTip = index % 2 === 0;

      return [{
        place: getCornerPlace(index, isTip ? TIP_REACH : NOTCH_REACH), radius: isTip ? TIP_RADIUS : NOTCH_RADIUS,
      }];
    });

  return [corners.flatMap(({ place, radius }, index) => {
    const before = corners[(index + corners.length - 1) % corners.length].place;
    const after = corners[(index + 1) % corners.length].place;

    return roundCorner(before, place, after, radius);
  })];
}

function getCornerPlace(index: number, reach: number): Vec2 {
  const angle = (0.5 + index / 5) * Math.PI;

  return [Math.cos(angle) * reach, Math.sin(angle) * reach];
}

/** The arc of `radius` that touches both sides of a corner */
function roundCorner(before: Vec2, corner: Vec2, after: Vec2, radius: number) {
  const toBefore = normalize2(subtract2(before, corner));
  const toAfter = normalize2(subtract2(after, corner));
  const halfAngle = Math.acos(dot2(toBefore, toAfter)) / 2;
  const middle = add2(corner, scale2(normalize2(add2(toBefore, toAfter)), radius / Math.sin(halfAngle)));
  const start = subtract2(add2(corner, scale2(toBefore, radius / Math.tan(halfAngle))), middle);
  const end = subtract2(add2(corner, scale2(toAfter, radius / Math.tan(halfAngle))), middle);
  const angle = Math.atan2(start[0] * end[1] - start[1] * end[0], dot2(start, end));

  return Array.from({ length: ARC_STEPS + 1 }, (_, step): Vec2 => {
    const turn = angle * step / ARC_STEPS;

    return add2(middle, [
      start[0] * Math.cos(turn) - start[1] * Math.sin(turn), start[0] * Math.sin(turn) + start[1] * Math.cos(turn),
    ]);
  });
}

function scaleOutline(outline: Outline): Outline {
  return outline.map((border) => border.map((point) => scale2(point, STAR_MESH_RADIUS)));
}

/** Where sprinkles of each color lie on the face of a star and of the plane that stands out of it */
async function placeSprinkles(star: Vec2[], plane: Vec2[], colorCount: number) {
  const sprinkles = Array.from({ length: colorCount }, (): Sprinkle[] => []);
  for (let index = 1; index <= SPRINKLE_TRIES; index++) {
    await giveWay();
    // The multiples of these numbers, without what is before the point, fill a cube evenly
    const middle: Vec2 = [2 * getFraction(0.81917 * index) - 1, 2 * getFraction(0.67104 * index) - 1];
    if (middle[1] <= SPRINKLE_BOTTOM) continue;
    const angle = getFraction(0.54970 * index) * Math.PI;
    const half: Vec2 = [Math.cos(angle) * SPRINKLE_LENGTH / 2, Math.sin(angle) * SPRINKLE_LENGTH / 2];
    const points: Sprinkle = [subtract2(middle, half), middle, add2(middle, half)];
    const isFree = sprinkles.every((color) => color.every((other) => (
      other.every((spot) => points.every((point) => getDistance2(point, spot) > SPRINKLE_GAP))
    )));
    if (!isFree || !getIsOnFace(points, star, plane)) continue;

    // Each gets the color whose nearest sprinkle is the farthest
    const distances = sprinkles.map((color) => Math.min(...color.map((other) => getDistance2(other[1], middle))));
    sprinkles[distances.indexOf(Math.max(...distances))].push(points);
  }

  return sprinkles.map((color) => color.filter(([, middle]) => !getIsOnSlope(middle)));
}

/** Whether all points lie on the plane or on the rest of the star, far enough from the edges */
function getIsOnFace(points: Vec2[], star: Vec2[], plane: Vec2[]) {
  const isOnPlane = points.every((point) => getDepthInside(point, plane) > SPRINKLE_MARGIN);

  return isOnPlane || points.every((point) => (
    getDepthInside(point, star) > SPRINKLE_MARGIN && getDepthInside(point, plane) < -SPRINKLE_PLANE_MARGIN
  ));
}

/** Whether a place on the plane is by its edge from the notch between the feet to the one over the right foot */
function getIsOnSlope(point: Vec2) {
  const from = getCornerPlace(5, NOTCH_REACH);
  const to = getCornerPlace(7, NOTCH_REACH);
  const way = normalize2(subtract2(to, from));
  const place = subtract2(point, from);
  const height = way[0] * place[1] - way[1] * place[0];

  return place[0] >= 0 && place[0] <= to[0] && height >= 0 && height < SPRINKLE_SLOPE;
}

function placeOnFace(point: Vec2, plane: Vec2[]): Vec3 {
  const height = THICKNESS + (getDepthInside(point, plane) > 0 ? PLANE_HEIGHT : 0) + 0.6 * SPRINKLE_RADIUS;

  return [point[0] * STAR_MESH_RADIUS, point[1] * STAR_MESH_RADIUS, height * STAR_MESH_RADIUS];
}

/** How far inside a border a point is, below 0 outside it */
function getDepthInside(point: Vec2, border: Vec2[]) {
  let distance = Infinity;
  let isInside = false;
  border.forEach((from, index) => {
    const to = border[(index + 1) % border.length];
    const way = subtract2(to, from);
    const place = subtract2(point, from);
    const share = Math.min(1, Math.max(0, dot2(place, way) / Math.max(dot2(way, way), 1e-12)));
    distance = Math.min(distance, getLength2(subtract2(place, scale2(way, share))));
    if ((from[1] <= point[1]) !== (to[1] <= point[1]) && place[0] < way[0] * place[1] / way[1]) isInside = !isInside;
  });

  return isInside ? distance : -distance;
}
