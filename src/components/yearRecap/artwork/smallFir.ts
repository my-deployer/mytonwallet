import type { GlassBody } from '../glass/frame';
import type { Vec3 } from '../glass/math';
import type { GlassMesh } from '../glass/mesh';
import type { GlassPose } from '../glass/pose';

import {
  addScaled3, getRemainder, normalize3,
} from '../glass/math';
import { createSurfaces } from '../glass/mesh';
import { createNeedles } from '../glass/needles';
import { giveWay, mapInSlices } from '../glass/slices';
import { createSnowPads, SnowPad } from '../glass/snowPad';
import { SURFACES, TINTS } from '../glass/surfaces';

interface SmallFirParts {
  boughs: GlassMesh;
  snow: GlassMesh;
  /** Of each tier */
  needles: GlassMesh[];
}

/** The snow on a bough, the angle of its middle around the tier and how far up the slope that is, as a share of it */
interface BoughSnow {
  pad: SnowPad;
  angle: number;
  share: number;
}

/** The tiers from the lowest one up, in shares of the tree's height. `snow` is how large the snow on a bough is. */
const TIERS = [
  {
    radius: 0.38, foot: 0.03, height: 0.46, boughCount: 7, snow: 0.098,
  }, {
    radius: 0.30, foot: 0.30, height: 0.42, boughCount: 6, snow: 0.088,
  }, {
    radius: 0.21, foot: 0.58, height: 0.42, boughCount: 5, snow: 0.072,
  },
];
/** How far in a hem goes between two boughs and how far down their tips hang, in the tier's radii */
const BOUGH_DEPTH = 0.24;
const BOUGH_DROOP = 0.20;
/** Under a hem, to where the bottom of a tier rises */
const HOLLOW = 0.08;
const SEGMENTS = 84;
const SLOPE_STEPS = 16;
const PAD_SIDES = 16;
/**
 * How much farther down a tier's slope the tip of a bough is than the hem between two of them, as a share of the slope
 */
const BOUGH_REACH = 0.06;
/** In shares of the tree's height */
const TWIG_LENGTH = 0.17;
const NEEDLE_SIZE: Vec3 = [0.026, 0.008, 0.09];
const NEEDLE_OVERHANG = 0.05;
/** How far up a tier its twigs begin, a little under the point it ends in */
const TWIGS_END = 0.96;
/** How far a twig turns to the side of the bough it grows from, in radians */
const TWIG_LEAN = 0.35;

export async function makeSmallFirParts(): Promise<SmallFirParts> {
  await giveWay();
  const boughs = createSurfaces(TIERS.map(({ foot, height }, tier) => [
    createLevel(() => [0, foot + HOLLOW, 0]),
    ...Array.from({ length: SLOPE_STEPS }, (_, step) => (
      createLevel((angle) => getSlopePoint(tier, step / SLOPE_STEPS, angle))
    )),
    createLevel(() => [0, foot + height, 0]),
  ]));

  const tierSnow = TIERS.map((_, tier) => createSnowOnBoughs(tier));
  const pads = tierSnow.flatMap((snow, tier) => snow.map((boughSnow) => ({ tier, boughSnow })));
  const snow = await createSnowPads(pads.map(({ boughSnow }) => boughSnow.pad), PAD_SIDES, (index, place) => (
    getSnowPoint(pads[index].tier, pads[index].boughSnow, place)
  ));

  const needles = await mapInSlices(TIERS, ({ boughCount }, tier) => createNeedles({
    slope: (share, angle) => getSlopePoint(tier, share * TWIGS_END, angle),
    boughCount,
    twigLength: TWIG_LENGTH,
    size: NEEDLE_SIZE,
    getOverhang: () => NEEDLE_OVERHANG,
    getLean: (angle) => TWIG_LEAN * Math.sin(angle * boughCount + 2 * tier),
    getSnowThickness: (share, angle) => getSnowThickness(tier, tierSnow[tier], share * TWIGS_END, angle),
  }));

  return { boughs, snow, needles };
}

/** A small fir with snow on its boughs, which stands in the snow */
export function createSmallFir({ boughs, snow, needles }: SmallFirParts) {
  return {
    /** The tree whose foot is at `pose`, as high as its scale */
    placeBodies: (pose: GlassPose): GlassBody[] => [
      {
        mesh: boughs, pose, tint: TINTS.bough, surface: SURFACES.bough,
      },
      {
        mesh: snow, pose, tint: TINTS.snow, surface: SURFACES.snow,
      },
      ...needles.map((mesh) => ({
        mesh, pose, tint: TINTS.fir, surface: SURFACES.needles,
      })),
    ],
  };
}

function createLevel(getPoint: (angle: number) => Vec3) {
  return Array.from({ length: SEGMENTS }, (_, segment) => getPoint(segment / SEGMENTS * 2 * Math.PI));
}

/** A place on a tier, `share` of the way from its hem to its top */
function getSlopePoint(tier: number, share: number, angle: number): Vec3 {
  const {
    radius: hemRadius, foot, height, boughCount,
  } = TIERS[tier];
  const low = 1 - share;
  const tip = Math.sqrt(Math.cos(angle * boughCount / 2 + tier) ** 2 + 0.02);
  const radius = hemRadius * low ** 0.85 * (1 - BOUGH_DEPTH * low * (1 - tip));

  return [
    radius * Math.sin(angle),
    foot + height * share - BOUGH_DROOP * hemRadius * tip * low * low,
    radius * Math.cos(angle),
  ];
}

/** The snow on the boughs of a tier. It is a little larger or smaller, higher or lower on each. */
function createSnowOnBoughs(tier: number) {
  const { boughCount, snow } = TIERS[tier];

  return Array.from({ length: boughCount }, (_, index): BoughSnow => {
    const seed = index * index + 3 * tier + index;

    return {
      pad: new SnowPad(2 * index + tier, snow * (1 + 0.13 * Math.sin(2.4 * seed + 1))),
      angle: (index * Math.PI - tier) * 2 / boughCount,
      share: 0.36 + 0.05 * Math.sin(3.1 * seed),
    };
  });
}

/** How far a slope goes along the height of its tier */
function getSlopeLength(tier: number) {
  return Math.hypot(TIERS[tier].radius, TIERS[tier].height);
}

/** How much farther up the slope of a tier the hem is at `angle` than at the tips of its boughs */
function getHemRise(tier: number, angle: number) {
  return BOUGH_REACH * (1 - Math.abs(Math.cos(angle * TIERS[tier].boughCount / 2 + tier)));
}

/** Where a place in the snow on a bough is, with its height over the slope */
function getSnowPoint(tier: number, snow: BoughSnow, [aside, down, lift]: Vec3) {
  const { radius, height } = TIERS[tier];
  const angle = snow.angle + aside / (radius * (1 - snow.share));
  const outward = normalize3([height * Math.sin(angle), radius, height * Math.cos(angle)]);
  const share = snow.share - down / getSlopeLength(tier) - getHemRise(tier, angle);

  return addScaled3(getSlopePoint(tier, share, angle), outward, lift);
}

/** How thick the snow is `share` of the way up a tier */
function getSnowThickness(tier: number, tierSnow: BoughSnow[], share: number, angle: number) {
  const { boughCount, radius } = TIERS[tier];
  const snow = tierSnow[Math.round((angle * boughCount / 2 + tier) / Math.PI) % boughCount];
  const aside = getRemainder(angle - snow.angle, 2 * Math.PI);
  const down = (snow.share - share - getHemRise(tier, angle)) * getSlopeLength(tier);

  return snow.pad.getThickness(aside * radius * (1 - snow.share), down);
}
