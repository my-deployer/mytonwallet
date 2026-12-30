import type { GlassMoment } from '../glass/artwork';
import type { GlassFrame, GlassLight, GlassPicture } from '../glass/frame';
import type { Vec2, Vec3 } from '../glass/math';
import type { GlassMesh } from '../glass/mesh';
import type { GlassTint } from '../glass/surfaces';
import type { GlassTypesetter } from '../glass/typesetter';

import {
  add3, addScaled3, createRotationBetween, dot3, getLength3, invertRotation, mix, mix2, mix3, normalize3, rotate,
  scale3, smoothstep, subtract3,
} from '../glass/math';
import { createCylinder, createSculpture, smoothCurve } from '../glass/mesh';
import { createNeedles } from '../glass/needles';
import { COIN_FACE, createCoin } from '../glass/plates';
import { createPose, GlassPose } from '../glass/pose';
import { mapInSlices } from '../glass/slices';
import { SURFACES, TINTS } from '../glass/surfaces';
import { createTrunk } from '../glass/trunk';
import { inWorkshop } from '../glass/workshop';

interface TierLook {
  radius: number;
  boughCount: number;
  /** How far it is turned to the right once it has opened, in radians */
  rest: number;
  /** So many coins hang evenly from the tips of its boughs, the first one from the front */
  coinCount: number;
  coinScale: number;
}

/** A coin in the space of a tier, in points */
interface HungCoin {
  middle: Vec3;
  /** Away from the tree */
  front: Vec3;
  radius: number;
  /** Whether the needles over its top are those it hangs from */
  isOwn: boolean;
}

/**
 * The tiers from the lowest one up. From tier to tier the coins are half a step apart, so that they hang as on a
 * chequered board.
 */
const TIERS: TierLook[] = [
  {
    radius: 113, boughCount: 12, rest: -0.1, coinCount: 0, coinScale: 1,
  }, {
    radius: 93, boughCount: 12, rest: 0.3 - Math.PI / 4, coinCount: 4, coinScale: 1,
  }, {
    radius: 72, boughCount: 8, rest: 0.3, coinCount: 4, coinScale: 0.92,
  }, {
    radius: 50, boughCount: 8, rest: 0.3 - Math.PI / 4, coinCount: 4, coinScale: 0.76,
  },
];
/** Half of a tier's section in its radii, from the middle of the bottom around the hem to the top */
const TIER_SECTION: Vec2[] = [
  [0, -0.02], [0.50, -0.05], [0.82, -0.10], [0.94, -0.10], [1, -0.03], [0.985, 0.06], [0.90, 0.14], [0.76, 0.23],
  [0.60, 0.37], [0.43, 0.58], [0.28, 0.82], [0.14, 0.97], [0, 1.01],
];
const SECTION = smoothCurve(TIER_SECTION, 5);
/** The dark body under the needles: a little smaller and flat underneath, so that the hem is all needles */
const BODY_SECTION = SECTION.map(([radius, height]): Vec2 => [radius * 0.98, Math.max(height, -0.02) - 0.015]);
/** The point of the section where the hem is the widest */
const HEM = SECTION.reduce((widest, [radius], index) => (radius > SECTION[widest][0] ? index : widest), 0);
/** The last point of the section that needles still grow over */
const NEEDLES_END = SECTION.reduce((last, [radius], index) => (radius > 0.04 ? index : last), 0);
/** How far in the hem goes between two boughs and how far down their tips hang, in the tier's radii */
const BOUGH_DEPTH = 0.17;
const BOUGH_DROOP = 0.12;
const BOUGH_SEGMENTS = 24;
/** How high over a hem the next tier stands, in the tier's radii */
const TIER_STEP = 0.62;
/** In points: how long a twig is, how wide, thick and long its needles are, and how far they hang below the hem */
const TWIG_LENGTH = 30;
const NEEDLE_SIZE: Vec3 = [3.7, 1.1, 15];
const NEEDLE_OVERHANG = 16;
/** How far a twig turns to the side of the bough it grows from, in radians */
const TWIG_LEAN = 0.35;

/** The garland winds once around a tier between these radii of its slope, a little over the boughs */
const GARLAND_START_RADIUS = 0.78;
const GARLAND_END_RADIUS = 0.62;
const GARLAND_GAP = 0.14;
const BULBS_PER_BOUGH = 2;
const STRING_STEPS = 6;
const STRING_WIDTH = 1.8;
const STRING_OPACITY = 0.25;
/** The colors of the bulbs, which take turns along the garland */
const BULB_COLORS: Vec3[] = [
  [1, 0.24, 0.20], [1, 0.76, 0.18], [0.30, 0.92, 0.42], [0.24, 0.62, 1], [0.90, 0.36, 1],
];
const WHITE: Vec3 = [1, 1, 1];
/** The bulbs light up one after another from the foot of the tree to its star */
const GARLAND_START = 0.5;
const GARLAND_DURATION = 0.4;

const TRUNK_RADIUS = 15;
/** From the lowest hem down to the ground */
export const TRUNK_LENGTH = 89;
/** The viewer looks at the tree from a little above, in degrees */
export const TREE_PITCH = 11;

/** The trunk rises out of the snow, and the tiers open on it one after another from the lowest one up */
const TRUNK_START = 0;
const TIER_START = 0.04;
const TIER_INTERVAL = 0.08;
/** How much farther a tier has to turn when it starts to open, in radians */
const TIER_TURN = 1.6;
const TIER_TURN_DURATION = 1.1;
/** From when a tier starts to open to its first coin, and from one coin to the next */
const COIN_DELAY = 0.22;
const COIN_INTERVAL = 0.04;

const COIN_RADIUS = 20;
const CAP_RADIUS = 5;
/** From the hem to a coin's top */
const COIN_GAP = 5;
/** How far a coin goes outward for a point down, to lie on the tier under it */
const COIN_LEAN = 0.5;
const PERCENT_SIZE = 34;

const DEGREES = 180 / Math.PI;

interface FirTreeParts {
  /** Of each tier */
  boughs: GlassMesh[];
  trunk: GlassMesh;
  cylinder: GlassMesh;
  coin: GlassMesh;
}

const makeNeedles = inWorkshop('firTreeNeedles', createTierNeedles);

export async function makeFirTreeParts(): Promise<FirTreeParts> {
  return {
    boughs: await mapInSlices(TIERS, ({ boughCount }) => createSculpture(
      BODY_SECTION, (point, angle) => bendBough(point, angle, boughCount), boughCount * BOUGH_SEGMENTS,
    )),
    trunk: await createTrunk(TRUNK_RADIUS, TRUNK_LENGTH),
    cylinder: createCylinder(0.3),
    coin: createCoin({ isSmall: true }),
  };
}

/**
 * A Christmas tree with garlands, hung with coins. `logo` is a token's round logo on the coins with the colors of their
 * rim; without one they are golden and bear a percent sign.
 */
export function createFirTree({
  boughs, trunk, cylinder, coin,
}: FirTreeParts, typesetter: GlassTypesetter, logo?: { picture: GlassPicture; rim: GlassTint }) {
  const garlands = TIERS.map(({ boughCount, rest }) => {
    const string = createGarland(rest, boughCount);

    return { string, bulbs: string.filter((_, index) => index % STRING_STEPS === 0) };
  });
  const needles: GlassMesh[] = [];
  const percent = typesetter.setNumber('%', PERCENT_SIZE);

  /**
   * A tier's garland, along which a wave of light runs. The coins cover it, although it winds around the tree in front
   * of them.
   */
  function addGarland(frame: GlassFrame, tier: number, pose: GlassPose, growth: number, moment: GlassMoment) {
    const { string, bulbs } = garlands[tier];
    frame.addLine({
      points: string.map((point) => pose.transform(point)), width: STRING_WIDTH, glow: 0, opacity: STRING_OPACITY,
    });
    frame.addLights(...bulbs.flatMap((bulb, index): GlassLight[] => {
      const share = (tier + index / bulbs.length) / TIERS.length;
      const light = moment.getProgress(GARLAND_START + GARLAND_DURATION * share, 0.3);
      const shine = 0.62 + 0.38 * moment.sway(2.4, -index / 5);
      const position = add3(pose.transform(bulb), [0, 0, 5]);
      const color = BULB_COLORS[index % BULB_COLORS.length];

      return [
        {
          kind: 'glow',
          position,
          size: 32 * light,
          // Deeper than the bulb, as it adds to the color behind it
          color: color.map((value) => value * value) as Vec3,
          opacity: shine,
        },
        { kind: 'dot', position, size: 13 * growth, color },
        {
          kind: 'dot', position, size: 9, color: mix3(color, WHITE, 0.7), opacity: shine * light,
        },
      ];
    }));
  }

  /** Hangs a coin from the tip of a bough at `angle` around a tier, which is turned by `turn` */
  function hangCoin(frame: GlassFrame, tier: GlassPose, angle: number, turn: number, scale: number) {
    const hook = tier.transform([0.95 * Math.sin(angle), -0.18, 0.95 * Math.cos(angle)]);
    const right = Math.sin(angle + turn);
    const down = getHangingWay(right, Math.cos(angle + turn));
    const radius = COIN_RADIUS * scale;
    const pose = createPose(addScaled3(hook, down, COIN_GAP + radius), { yaw: 50 * right })
      .place(createPose([0, 0, 0], { pitch: -14, scale: radius }));
    frame.addBodies(
      {
        mesh: cylinder,
        pose: new GlassPose(
          addScaled3(hook, down, COIN_GAP / 2), createRotationBetween([0, -1, 0], down), CAP_RADIUS * scale,
        ),
        tint: TINTS.brass,
        surface: SURFACES.brass,
      },
      {
        mesh: coin, pose, tint: logo?.rim ?? TINTS.gold, surface: SURFACES.enamel, picture: logo?.picture,
      },
    );
    if (logo) return;
    frame.addFigures({
      text: percent, pose: pose.place(createPose([0, 0, COIN_FACE + 0.02], { scale: 1 / COIN_RADIUS })), depth: 3,
    });
  }

  return {
    /** Grows the needles, which are too many to do it at once */
    async load() {
      for (let tier = 0; tier < TIERS.length; tier++) {
        needles[tier] = await makeNeedles(tier);
      }
    },

    /** Grows the tree out of the snow and returns where its top is. `tree` is the middle of the lowest hem. */
    addTo(frame: GlassFrame, moment: GlassMoment, tree: GlassPose) {
      const trunkGrowth = moment.spring(TRUNK_START);
      let height = TRUNK_LENGTH * (trunkGrowth - 1);
      let top = height;
      frame.addBodies({
        mesh: trunk,
        pose: tree.place(createPose([0, -TRUNK_LENGTH, 0], { scale: trunkGrowth })),
        tint: TINTS.wood,
        surface: SURFACES.wood,
        restScale: 1,
      });
      TIERS.forEach(({
        radius, rest, coinCount, coinScale,
      }, index) => {
        const start = TIER_START + TIER_INTERVAL * index;
        const growth = moment.spring(start);
        const turn = rest - TIER_TURN * (1 - moment.getProgress(start, TIER_TURN_DURATION));
        const pose = tree.place(createPose([0, height, 0], { yaw: turn * DEGREES, scale: radius * growth }));
        const coins = Array.from({ length: coinCount }, (_, place) => ({
          angle: 2 * Math.PI * place / coinCount,
          scale: coinScale * moment.spring(start + COIN_DELAY + COIN_INTERVAL * place),
        }));
        const hangCoins = (isInFront: boolean) => {
          for (const { angle, scale } of coins) {
            const isAhead = Math.cos(angle + turn) >= 0;
            if (isAhead === isInFront) hangCoin(frame, pose, angle, turn, scale);
          }
        };

        hangCoins(false);
        frame.addBodies({
          mesh: boughs[index], pose, tint: TINTS.bough, surface: SURFACES.bough, restScale: radius,
        });
        if (needles[index]) {
          frame.addBodies({
            mesh: needles[index], pose, tint: TINTS.fir, surface: SURFACES.needles, restScale: radius,
          });
        }
        addGarland(frame, index, pose, growth, moment);
        hangCoins(true);
        top = Math.max(top, height + radius * growth);
        height += radius * TIER_STEP * growth;
      });

      return tree.transform([0, top, 0]);
    },
  };
}

/** The way a coin hangs down, by how far to the right and to the front of the tree it is */
function getHangingWay(right: number, front: number) {
  return normalize3([COIN_LEAN * right, -1, COIN_LEAN * front]);
}

/** Where a point of the section goes at `angle` around the tier: out and down to the tips of its `count` boughs */
function bendBough([radius, height]: Vec2, angle: number, count: number): Vec2 {
  const tip = Math.sqrt(Math.cos(angle * count / 2) ** 2 + 0.02);
  const share = smoothstep(0.2, 1, radius);

  return [radius * (1 - BOUGH_DEPTH * share * (1 - tip)), height - BOUGH_DROOP * share * tip];
}

/** Twigs over the boughs of a tier, where the coins do not hide them */
function createTierNeedles(tier: number) {
  const { boughCount, radius } = TIERS[tier];
  const coins = [
    ...createHungCoins(tier, tier), ...(tier + 1 < TIERS.length ? createHungCoins(tier + 1, tier) : []),
  ];

  return createNeedles({
    slope: (share, angle) => {
      const position = mix(HEM, NEEDLES_END, share);
      const index = Math.min(Math.floor(position), SECTION.length - 2);
      const point = mix2(SECTION[index], SECTION[index + 1], position - index);
      const [distance, height] = bendBough(point, angle, boughCount);

      return [distance * Math.sin(angle), height, distance * Math.cos(angle)];
    },
    boughCount,
    twigLength: TWIG_LENGTH / radius,
    size: scale3(NEEDLE_SIZE, 1 / radius),
    // Less at the tips of the boughs, which hang lower than the rest of the hem
    getOverhang: (angle) => NEEDLE_OVERHANG / radius * (1 - 0.4 * Math.cos(angle * boughCount / 2) ** 2),
    getLean: (angle) => TWIG_LEAN * Math.sin(angle * boughCount),
    isTaken: (point) => {
      const place = scale3(point, radius);

      return coins.some((coin) => getIsCoinHidden(coin, place));
    },
  });
}

/** Whether a needle at `point` grows through the coin or in front of it */
function getIsCoinHidden({
  middle, front, radius, isOwn,
}: HungCoin, point: Vec3) {
  const way = subtract3(point, middle);
  const depth = dot3(way, front);
  const aside = addScaled3(way, front, -depth);
  const distance = getLength3(aside);
  // Tips of the hem may cover its cap and touch its top
  if (isOwn && aside[1] > radius - 6) return false;

  return (Math.abs(depth) < 4 && distance < radius) || (depth > 0 && distance < 0.95 * radius);
}

/** The coins that hang from the tier `index` once it has opened, as they are around the tier `other` */
function createHungCoins(index: number, other: number) {
  const {
    radius: tierRadius, rest, coinCount, coinScale,
  } = TIERS[index];
  const view = invertRotation(createPose([0, 0, 0], { yaw: rest * DEGREES, pitch: TREE_PITCH }).rotation);
  const toOther = createPose([0, index === other ? 0 : TIERS[other].radius * TIER_STEP, 0], {
    yaw: (rest - TIERS[other].rest) * DEGREES,
  });

  return Array.from({ length: coinCount }, (_, place): HungCoin => {
    const angle = 2 * Math.PI * place / coinCount;
    const radius = COIN_RADIUS * coinScale;
    const outward: Vec3 = [Math.sin(angle), 0, Math.cos(angle)];
    const down = rotate(view, getHangingWay(Math.sin(angle + rest), Math.cos(angle + rest)));
    const hook = scale3(add3(scale3(outward, 0.95), [0, -0.18, 0]), tierRadius);

    return {
      middle: toOther.transform(addScaled3(hook, down, COIN_GAP + radius)),
      front: rotate(toOther.rotation, outward),
      radius,
      isOwn: index === other,
    };
  });
}

/**
 * The garland's way around a tier, from the low end to the high one. They meet at the back of a tier turned by `rest`.
 */
function createGarland(rest: number, count: number) {
  const steps = count * BULBS_PER_BOUGH * STRING_STEPS;

  return Array.from({ length: steps }, (_, step): Vec3 => {
    const share = step / steps;
    const angle = 2 * Math.PI * share + Math.PI - rest + 0.6;
    const radius = mix(GARLAND_START_RADIUS, GARLAND_END_RADIUS, share);
    const index = SECTION.reduce((last, [distance], number) => (distance >= radius ? number : last), 0);
    const low = SECTION[index];
    const high = SECTION[index + 1];
    // Straight from bough to bough, as the tips stick out the farthest
    const [distance, height] = bendBough(mix2(low, high, (low[0] - radius) / (low[0] - high[0])), 0, count);

    return [
      (distance + GARLAND_GAP) * Math.sin(angle), height + GARLAND_GAP, (distance + GARLAND_GAP) * Math.cos(angle),
    ];
  });
}
