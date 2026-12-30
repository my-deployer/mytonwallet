import type { GlassBody } from '../glass/frame';
import type { Quaternion, Vec2, Vec3 } from '../glass/math';
import type { GlassMesh } from '../glass/mesh';
import type { GlassSurface, GlassTint } from '../glass/surfaces';

import {
  createRotation, getFraction, mix, mixRotations, normalize3, smoothstep,
} from '../glass/math';
import { createSheet } from '../glass/mesh';
import { createPose, GlassPose } from '../glass/pose';
import { SURFACES } from '../glass/surfaces';

/** What is under a place of the ground: its height, something that confetti cannot lie on, or nothing */
export type ConfettiFloor = number | 'blocked' | undefined;

interface ConfettiParts {
  scrap: GlassMesh;
  curl: GlassMesh;
}

interface Piece {
  mesh: GlassMesh;
  tint: GlassTint;
  surface: GlassSurface;
  size: number;
  /** When it comes in, in seconds of the page */
  start: number;
  /** When it lands, in seconds after its start, or never */
  landing: number;
  /** Whether it stays where it has landed. The others get smaller as they come down and are gone there. */
  isKept: boolean;
  /** The place it comes down on, x and z */
  spot: Vec2;
  /** How high that is */
  floor: number;
  fallSpeed: number;
  phase: number;
  spin: number;
  axis: Vec3;
  rest: Quaternion;
}

const PIECE_COUNT = 330;
/**
 * The pieces come in from above during these seconds of the page, the first of them being in the air as it opens. Then
 * the same ones fall again and again, each to the place where it lies already, so that the ground does not fill up.
 */
const SHOWER_START = -7;
const SHOWER_END = 6;
const SHOWER_PERIOD = SHOWER_END - SHOWER_START;
/** How high over the ground the pieces start, above the screen */
const START_HEIGHT = 585;
/** How far to each side they fall, and how far from the viewer and to them */
const WIDTH = 212;
const DEPTHS: Vec2 = [-150, 100];
/** Where the pieces fall that would hit the boxes: behind them, or every third one in front of them */
const DETOUR = { behind: -150, front: 114 };
/** In points a second */
const FALL_SPEED: Vec2 = [82, 150];
/**
 * How far the air carries a piece to the sides and to the viewer, and how high over its landing place it does so in
 * full
 */
const FLUTTER: Vec2 = [12, 7];
const FLUTTER_HEIGHT = 160;
/** In radians a second */
const SPIN: Vec2 = [2.6, 5.4];
/** How long before its landing a piece starts to turn flat */
const SETTLING_DURATION = 0.3;
/** How high a piece lies over the snow, whose surface is uneven */
const REST_HEIGHT = 2.5;
/** Nothing lies on the ground before the boxes stand on it */
const FIRST_LANDING = 1;
/** Where a piece that misses the snow gets smaller and where it is gone */
const VANISHING_START = -4;
const VANISHING_END = -40;

/** The colors of the boxes' print and gold */
const PIECE_TINTS: GlassTint[] = [
  { light: [1, 0.42, 0.72], dark: [0.94, 0.08, 0.48], edge: [0.74, 0.02, 0.36] },
  { light: [0.42, 0.95, 0.94], dark: [0.04, 0.66, 0.74], edge: [0.02, 0.46, 0.56] },
  { light: [1, 0.90, 0.48], dark: [0.96, 0.66, 0.10], edge: [0.76, 0.46, 0.04] },
  { light: [0.82, 0.62, 1], dark: [0.52, 0.22, 0.96], edge: [0.36, 0.10, 0.76] },
  { light: [1, 1, 1], dark: [0.80, 0.87, 0.98], edge: [0.64, 0.72, 0.88] },
];
/** The lengths of a scrap of paper and of a curl, in points */
const SCRAP_SIZE: Vec2 = [9, 13];
const CURL_SIZE: Vec2 = [17, 23];
/** In a scrap's lengths: half of its width and how far it is bent */
const SCRAP_HALF_WIDTH = 0.30;
const SCRAP_BEND = 0.13;
/** In a curl's lengths: half of its strip's width and the radius of its turns */
const CURL_HALF_WIDTH = 0.10;
const CURL_RADIUS = 0.17;
const CURL_TURNS = 1.6;
const THICKNESS = 0.024;

export function makeConfettiParts(): ConfettiParts {
  const scrap = createSheet({ rows: 8, sides: 12, thickness: THICKNESS }, (across, along) => (
    [SCRAP_HALF_WIDTH * across, along - 0.5, SCRAP_BEND * (1 - (2 * along - 1) ** 2)]
  ));
  const curl = createSheet({ rows: 44, sides: 10, thickness: THICKNESS }, (across, along) => {
    const angle = CURL_TURNS * 2 * Math.PI * along;

    return [along - 0.5 + CURL_HALF_WIDTH * across, CURL_RADIUS * Math.sin(angle), CURL_RADIUS * Math.cos(angle)];
  });

  return { scrap, curl };
}

/**
 * Scraps of paper and foil that tumble down from above all the time. Those of the first seconds stay where they land.
 * `getFloor` is what a place of the ground, x and z, has under it.
 */
export function createConfetti(parts: ConfettiParts, getFloor: (place: Vec2) => ConfettiFloor) {
  const pieces = Array.from({ length: PIECE_COUNT }, (_, index) => createPiece(index, parts, getFloor));

  /** The pieces at the `time` of the page over the `ground` */
  function place(ground: GlassPose, time: number) {
    return pieces.flatMap((piece): GlassBody[] => {
      const elapsed = time - piece.start;
      const round = Math.floor(elapsed / SHOWER_PERIOD);
      const isLying = piece.isKept && elapsed >= piece.landing;
      // One that is not kept is left out where it would land too early
      const isFalling = piece.isKept || piece.landing === Infinity ? round >= 0 : round > 0;
      const age = elapsed - round * SHOWER_PERIOD;

      return [
        ...(isLying ? placePiece(piece, ground, piece.landing) : []),
        ...(isFalling && age < piece.landing ? placePiece(piece, ground, age) : []),
      ];
    });
  }

  return { place };
}

function createPiece(
  index: number, { scrap, curl }: ConfettiParts, getFloor: (place: Vec2) => ConfettiFloor,
): Piece {
  // The multiples of these numbers, without what is before the point, fill a cube evenly
  const seed = [0.81917, 0.67104, 0.54970].map((step) => getFraction(step * (index + 1)));
  const other = seed.map((value) => getFraction(value * 7.3));
  const isCurl = index % 6 === 5;
  const spot: Vec2 = [WIDTH * (2 * seed[0] - 1), mix(...DEPTHS, seed[1])];
  const ground = getFloor(spot);
  const floor = typeof ground === 'number' ? ground + REST_HEIGHT : 0;
  if (ground === 'blocked') spot[1] = index % 3 === 0 ? DETOUR.front : DETOUR.behind;
  const fallSpeed = mix(...FALL_SPEED, other[1]);
  const start = mix(SHOWER_START, SHOWER_END, seed[2]);
  const landing = typeof ground === 'number' ? (START_HEIGHT - floor) / fallSpeed : Infinity;

  return {
    mesh: isCurl ? curl : scrap,
    tint: PIECE_TINTS[Math.floor(other[0] * PIECE_TINTS.length)],
    surface: isCurl || other[2] < 0.4 ? SURFACES.brass : SURFACES.paint,
    size: mix(...(isCurl ? CURL_SIZE : SCRAP_SIZE), other[2]),
    start,
    landing,
    isKept: landing !== Infinity && start + landing >= FIRST_LANDING,
    spot,
    floor,
    fallSpeed,
    phase: 2 * Math.PI * other[0],
    spin: mix(...SPIN, other[0]) * (other[1] < 0.5 ? 1 : -1),
    axis: normalize3([1, 2 * other[1] - 1, 2 * other[2] - 1]),
    rest: createPose([0, 0, 0], {
      yaw: 360 * other[1], pitch: isCurl ? 0 : -90 + 20 * (other[2] - 0.5),
    }).rotation,
  };
}

/** `time` is in seconds after the piece's start, up to its landing */
function placePiece({
  mesh, tint, surface, size, landing, isKept, spot, floor, fallSpeed, phase, spin, axis, rest,
}: Piece, ground: GlassPose, time: number): GlassBody[] {
  const height = START_HEIGHT - fallSpeed * time;
  const settling = landing === Infinity ? 0 : smoothstep(landing - SETTLING_DURATION, landing, time);
  const scale = size * smoothstep(VANISHING_END, VANISHING_START, height) * (isKept ? 1 : 1 - settling);
  if (time <= 0 || scale <= 0) return [];

  const flutter = smoothstep(0, FLUTTER_HEIGHT, height - floor);
  const position: Vec3 = [
    spot[0] + flutter * FLUTTER[0] * Math.sin(2.3 * time + phase),
    height,
    spot[1] + flutter * FLUTTER[1] * Math.sin(1.7 * time + 2 * phase),
  ];
  const rotation = mixRotations(createRotation(phase + spin * time, axis), rest, settling);

  return [{
    mesh,
    pose: ground.place(new GlassPose(position, rotation, scale)),
    tint,
    surface,
    // The shadow of a piece in the air is too small to look like more than dirt
    noShadow: time !== landing,
  }];
}
