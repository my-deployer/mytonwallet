import type { GlassBody } from '../glass/frame';
import type { Vec2, Vec3 } from '../glass/math';
import type { GlassMesh } from '../glass/mesh';
import type { GlassPose } from '../glass/pose';
import type { GlassTint } from '../glass/surfaces';

import {
  add2, add3, addScaled3, copySign, cross3, mix, normalize3, scale2, scale3, smoothstep, subtract3,
} from '../glass/math';
import { createSurface, createSurfaces } from '../glass/mesh';
import { createSlab } from '../glass/plates';
import { createPose } from '../glass/pose';
import { SURFACES, TINTS } from '../glass/surfaces';

export type Present = ReturnType<typeof createPresent>;

type PlacedMesh = [GlassMesh, GlassPose];

interface PresentParts {
  box: GlassMesh;
  lid: GlassMesh;
  /** The strips of the ribbon over the walls of both, and along the lid's depth and width */
  boxStrip: GlassMesh;
  lidStrip: GlassMesh;
  topStrips: [GlassMesh, GlassMesh];
}

/**
 * How far a lid reaches over the walls of its box and how high it is, in shares of the box's width as everything below
 */
const LID_REACH = 0.035;
const LID_HEIGHT = 0.16;
const WALL = 0.022;
const EDGE = 0.004;
const CORNER = 0.035;
/** How wide the ribbon is and how far it stands out of the foil */
const RIBBON_WIDTH = 0.155;
const RIBBON_LIFT = 0.008;

/**
 * The bow's tiers from the lowest loops to the one in the middle: how many loops there are, how far they rise in
 * radians, how long and how high they are
 */
const BOW_TIERS = [
  { count: 7, rise: 0.20, length: 0.52, height: 0.17 }, { count: 5, rise: 0.72, length: 0.44, height: 0.16 },
  { count: 3, rise: 1.18, length: 0.34, height: 0.13 }, { count: 1, rise: 1.57, length: 0.27, height: 0.10 },
];
const LOOP_STEPS = 30;
const LOOP_SIDES = 14;
const LOOP_HALF_WIDTH = 0.105;
const LOOP_HALF_THICKNESS = 0.007;

export function makePresentParts(size: Vec3): PresentParts {
  const { boxSize, lidSize } = getPartSizes(size);

  return {
    box: createOpenBox(boxSize),
    lid: createOpenBox(lidSize),
    boxStrip: createRibbonStrip(boxSize[1]),
    lidStrip: createRibbonStrip(lidSize[1]),
    topStrips: [createRibbonStrip(lidSize[2]), createRibbonStrip(lidSize[0])],
  };
}

/**
 * A closed box in foil with a ribbon, one wide in its meshes, as the print of the foil is made for that. `size` is that
 * of the box without its lid, in points.
 */
export function createPresent(size: Vec3, foil: GlassTint, {
  box, lid, boxStrip, lidStrip, topStrips,
}: PresentParts) {
  const [width] = size;
  const { boxSize, lidSize } = getPartSizes(size);
  const boxRibbon = placeWallRibbon(boxStrip, boxSize);
  const lidRibbon = [...placeWallRibbon(lidStrip, lidSize), ...placeBottomRibbon(topStrips)];
  /** How high the top of its lid is, in points */
  const height = size[1] + WALL * width;

  /** The box whose bottom is at `pose` */
  function place(pose: GlassPose): GlassBody[] {
    const foot = pose.place(createPose([0, 0, 0], { scale: width }));
    // The lid is a box turned over
    const top = pose.place(createPose([0, height, 0], { roll: 180, scale: width }));

    return [
      ...([[box, foot], [lid, top]] as PlacedMesh[]).map(([mesh, partPose]): GlassBody => ({
        mesh, pose: partPose, tint: foil, surface: SURFACES.wrapping,
      })),
      ...([[boxRibbon, foot], [lidRibbon, top]] as const).flatMap(([ribbon, base]) => (
        ribbon.map(([mesh, partPose]): GlassBody => ({
          mesh, pose: base.place(partPose), tint: TINTS.pearl, surface: SURFACES.pearl,
        }))
      )),
    ];
  }

  return { height, ribbonTop: height + RIBBON_LIFT * width, place };
}

/** Whether `place`, x and z from the middle of a box of `size`, is over its lid or no farther than `margin` from it */
export function getIsOverPresent(place: Vec2, size: Vec3, yaw: number, margin: number) {
  const angle = yaw * Math.PI / 180;
  const x = Math.cos(angle) * place[0] - Math.sin(angle) * place[1];
  const z = Math.sin(angle) * place[0] + Math.cos(angle) * place[1];
  const reach = LID_REACH * size[0] + margin;

  return Math.abs(x) < size[0] / 2 + reach && Math.abs(z) < size[2] / 2 + reach;
}

/** A bow of ribbon loops around the y axis, half as wide as 1 to each side */
export function createBow() {
  return createSurfaces(BOW_TIERS.flatMap(({
    count, rise, length, height,
  }, tier) => Array.from({ length: count }, (_, loop) => {
    const turn = (loop + 0.45 * tier) / count * 2 * Math.PI + 0.3;
    const flat: Vec3 = [Math.sin(turn), 0, Math.cos(turn)];
    const way = add3(scale3(flat, Math.cos(rise)), [0, Math.sin(rise), 0]);
    const across = normalize3(cross3([0, 1, 0], flat));
    const up = cross3(way, across);

    /** The middle of the ribbon, which goes out along the way, turns around and comes back over itself */
    function getMiddle(angle: number) {
      return addScaled3(
        scale3(way, length * (1 - Math.cos(angle)) / 2), up, -height * Math.sin(angle) * Math.sin(angle / 2) ** 1.3,
      );
    }

    return Array.from({ length: LOOP_STEPS + 1 }, (__, step) => {
      const angle = mix(0.3, 2 * Math.PI - 0.3, step / LOOP_STEPS);
      const middle = getMiddle(angle);
      const ahead = normalize3(subtract3(getMiddle(angle + 0.02), getMiddle(angle - 0.02)));
      const out = cross3(ahead, across);
      // Gathered where the loop is tied
      const halfWidth = LOOP_HALF_WIDTH * mix(0.45, 1, smoothstep(0, 0.55, (1 - Math.cos(angle)) / 2));

      return Array.from({ length: LOOP_SIDES }, (___, side) => {
        const sideTurn = side / LOOP_SIDES * 2 * Math.PI;
        const lift = copySign(Math.abs(Math.sin(sideTurn)) ** 0.35, Math.sin(sideTurn));

        return addScaled3(
          addScaled3(middle, across, Math.cos(sideTurn) * halfWidth), out, lift * LOOP_HALF_THICKNESS,
        );
      });
    });
  })));
}

/** The sizes of the open box and of its lid turned over, where the box is one wide */
function getPartSizes(size: Vec3) {
  const boxSize = scale3(size, 1 / size[0]);
  const lidSize: Vec3 = [1 + 2 * LID_REACH, LID_HEIGHT, boxSize[2] + 2 * LID_REACH];

  return { boxSize, lidSize };
}

/** A box of `size` without a top, standing on the origin */
function createOpenBox([width, height, depth]: Vec3) {
  const rim = WALL / 2;
  // How far inside the box's outline and how high each ring is: up the outer side, over the rim and down to the inner
  // bottom
  const section: Vec2[] = [
    [0.45 * depth, 0], [2 * EDGE, 0], [0, 2 * EDGE], [0, 4 * EDGE], [0, height - 2 * rim],
    ...Array.from({ length: 9 }, (_, step): Vec2 => {
      const angle = step / 8 * Math.PI;

      return [rim * (1 - Math.cos(angle)), height - rim + rim * Math.sin(angle)];
    }),
    [WALL, height - 2 * rim], [WALL, WALL + 2 * EDGE], [WALL + 2 * EDGE, WALL], [0.45 * depth, WALL],
  ];

  return createSurface(section.map(([inset, level]) => (
    createOutline(width - 2 * inset, depth - 2 * inset, Math.max(0.002, CORNER - inset))
      .map(([x, z]): Vec3 => [x, level, z])
  )));
}

/** A rectangle with round corners from the right end of the front around to the right, as points of x and z */
function createOutline(width: number, depth: number, corner: number) {
  const steps = 8;
  const half: Vec2 = [width / 2 - corner, depth / 2 - corner];

  return ([[1, 1], [1, -1], [-1, -1], [-1, 1]] as Vec2[]).flatMap(([signX, signZ], index) => (
    Array.from({ length: steps + 1 }, (_, step) => {
      const angle = (index + step / steps) * Math.PI / 2;

      return add2([half[0] * signX, half[1] * signZ], scale2([Math.sin(angle), Math.cos(angle)], corner));
    })
  ));
}

/** The ribbon over the walls of an open box of `size`, in the box's own space */
function placeWallRibbon(strip: GlassMesh, [width, height, depth]: Vec3): PlacedMesh[] {
  const [x, z] = [width / 2 - WALL / 2, depth / 2 - WALL / 2];

  return ([[0, z], [0, -z], [x, 0], [-x, 0]] as Vec2[]).map(([right, front], index) => (
    [strip, createPose([right, height / 2, front], { yaw: index < 2 ? 0 : 90 })]
  ));
}

/** The two strips of the ribbon under the bottom of an open box, which is the top of a lid */
function placeBottomRibbon([alongDepth, alongWidth]: PresentParts['topStrips']): PlacedMesh[] {
  const place = createPose([0, WALL / 2, 0]);

  return [
    [alongDepth, place.place(createPose([0, 0, 0], { pitch: 90 }))],
    [
      alongWidth,
      place.place(createPose([0, 0, 0], { yaw: 90 })).place(createPose([0, 0, 0], { pitch: 90 })),
    ],
  ];
}

function createRibbonStrip(length: number) {
  const depth = WALL + 2 * RIBBON_LIFT;

  return createSlab([RIBBON_WIDTH, length + 2 * RIBBON_LIFT, depth], 0.45 * depth, 0.45 * depth);
}
