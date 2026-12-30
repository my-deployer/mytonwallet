import type { GlassArtwork, GlassMoment } from '../glass/artwork';
import type { GlassFrame as Frame } from '../glass/frame';
import type { Vec3 } from '../glass/math';
import type { GlassPose } from '../glass/pose';
import type { Snowbank } from '../glass/snowbank';
import type { GlassTint } from '../glass/surfaces';
import type { GlassTypesetter } from '../glass/typesetter';

import { addBackdrop, addSnowfall } from '../glass/artwork';
import { GlassFrame } from '../glass/frame';
import { getEdgeTint } from '../glass/logo';
import { add3 } from '../glass/math';
import { GlassCounter } from '../glass/numbers';
import { createRimmedCoin, createSlab, createStar } from '../glass/plates';
import { createPose } from '../glass/pose';
import { giveWay } from '../glass/slices';
import { createSnowbank } from '../glass/snowbank';
import { SURFACES, TINTS } from '../glass/surfaces';
import { createTurnPose } from '../glass/turntable';
import { inWorkshop } from '../glass/workshop';
import {
  createFirTree, makeFirTreeParts, TREE_PITCH, TRUNK_LENGTH,
} from './firTree';
import { createBow } from './present';

interface StakingOptions {
  /** Over the amount */
  title: string;
  amount: number;
  /** Makes the text of `amount` and of the numbers it counts up through, without a currency, which `unit` stands for */
  format: (amount: number) => string;
  unit?: HTMLCanvasElement;
  /** The token's round logo on the coins */
  logo?: HTMLCanvasElement;
}

/** Lying coins are seen at a sharp angle, so a deeper gold parts one from another */
const STACK_GOLD: GlassTint = { light: [1, 0.91, 0.50], dark: [0.80, 0.50, 0.08], edge: [0.66, 0.36, 0.04] };

/** The middle of the lowest hem */
const TREE_PLACE: Vec3 = [0, -16, 0];
const TREE_POSE = createPose(TREE_PLACE, { pitch: TREE_PITCH });

/** The star comes out on the first tier and goes up with the top of the tree */
const STAR_START = 0.12;
const STAR_RADIUS = 33;
const STAR_HALO: Vec3 = [1, 0.80, 0.27];

/**
 * The snow that the tree and everything around it stand in. The first swell is under the tree, the next two rise behind
 * the stacks, each gift has one, and the coin in front of the trunk lies on the last but one.
 */
const BANK: Snowbank = {
  depth: 10,
  swells: [
    { place: [2, -10], reach: [112, 66], height: 13 }, { place: [-34, -50], reach: [66, 36], height: 22 },
    { place: [66, -46], reach: [58, 34], height: 19 }, { place: [-107, 30], reach: [49, 52], height: 12 },
    { place: [109, 14], reach: [48, 48], height: 12 }, { place: [-12, 58], reach: [52, 37], height: 15.5 },
    { place: [62, 48], reach: [41, 36], height: 13.5 },
  ],
};

/** The stacks of coins around the trunk from the far one to the near one, on the ground */
const STACK_COIN = 23;
const STACK_STEP = 6.1;
const STACKS: { place: Vec3; count: number }[] = [
  { place: [55, 4, -13], count: 4 }, { place: [-57, 4, -4], count: 3 }, { place: [-13, 8.5, 61], count: 1 },
];
const STACK_START = 0.35;
const STACK_INTERVAL = 0.04;
/**
 * Wrapped in foil of these colors, which gets deeper where it reflects the ground, with large snowflakes of the last
 * one
 */
const PURPLE_FOIL: GlassTint = { light: [0.92, 0.50, 1], dark: [0.40, 0.09, 0.78], edge: [1, 0.10, 0.60] };
const BLUE_FOIL: GlassTint = { light: [0.45, 0.86, 1], dark: [0.02, 0.36, 0.86], edge: [1, 0.10, 0.60] };
const GIFTS: { place: Vec3; size: number; yaw: number; tint: GlassTint }[] = [
  {
    place: [97, 15, 22], size: 37, yaw: -26, tint: BLUE_FOIL,
  }, {
    place: [-97, 18, 37], size: 46, yaw: 24, tint: PURPLE_FOIL,
  },
];
const GIFT_START = 0.45;
/** A box one point wide and its ribbon, whose bow is almost as wide as the box */
const BOX_SIZE: Vec3 = [1, 0.86, 1];
const RIBBON_SIZE: Vec3 = [0.19, 0.89, 1.03];
const BOW_SIZE = 0.92;

const makeParts = inWorkshop('staking', async () => ({
  tree: await makeFirTreeParts(),
  bank: await createSnowbank(BANK),
  star: createStar(),
  stackCoin: createRimmedCoin(),
  box: createSlab(BOX_SIZE, 0.12, 0.12),
  ribbon: createSlab(RIBBON_SIZE, 0.05, 0.05),
  bow: createBow(),
}));

/** The year's rewards under a Christmas tree, which stands in the snow among coins and gifts and is hung with them */
export async function createStakingArtwork(typesetter: GlassTypesetter, {
  title, amount, format, unit, logo,
}: StakingOptions): Promise<GlassArtwork> {
  const rim = logo && getEdgeTint(logo);
  const {
    tree: treeParts, bank, star, stackCoin, box, ribbon, bow,
  } = await makeParts();
  const tree = createFirTree(treeParts, typesetter, rim && { picture: logo, rim });
  await giveWay();
  const number = new GlassCounter(typesetter, {
    title, value: amount, isAmount: true, unit, format,
  });

  function addStar(frame: Frame, [x, y, z]: Vec3, moment: GlassMoment) {
    const growth = moment.spring(STAR_START);
    const place: Vec3 = [x, y + 8 + 14 * growth, z + 14];
    frame.addLights({
      kind: 'glow', position: add3(place, [0, 0, -44]), size: 220 * growth, color: STAR_HALO, opacity: 0.34,
    });
    frame.lamps.push({
      position: add3(place, [0, -6, -5]), reach: 52, color: STAR_HALO, strength: 1.5 * growth,
    });
    frame.addBodies({
      mesh: star,
      pose: createPose(place, {
        yaw: 120 * (1 - growth), roll: 5, scale: STAR_RADIUS * growth,
      }),
      tint: TINTS.brass,
      surface: SURFACES.brass,
    });
  }

  function addStacks(frame: Frame, ground: GlassPose, moment: GlassMoment) {
    let start = STACK_START;
    for (const { place, count } of STACKS) {
      for (let index = 0; index < count; index++) {
        const growth = moment.spring(start);
        start += STACK_INTERVAL;
        // A stack is never quite straight
        const offset: Vec3 = [
          1.6 * Math.sin(index * 2.4 + place[0]), STACK_STEP * index + 24 * Math.max(0, 1 - growth), 0,
        ];
        frame.addBodies({
          mesh: stackCoin,
          pose: ground.place(createPose(add3(place, offset), { pitch: -90, scale: STACK_COIN * growth })),
          tint: STACK_GOLD,
          surface: SURFACES.brass,
        });
      }
    }
  }

  function addGifts(frame: Frame, ground: GlassPose, moment: GlassMoment) {
    GIFTS.forEach(({
      place, size, yaw, tint,
    }, index) => {
      const pose = ground.place(createPose(place, { yaw, scale: size * moment.spring(GIFT_START + 0.12 * index) }));
      frame.addBodies({
        mesh: box, pose, tint, surface: SURFACES.foil, restScale: size,
      });
      for (const [mesh, partPose] of [
        [ribbon, createPose([0, 0, 0], { yaw: 90 })],
        [ribbon, createPose()],
        [bow, createPose([0, RIBBON_SIZE[1] / 2, 0], { scale: BOW_SIZE })],
      ] as const) {
        frame.addBodies({
          mesh, pose: pose.place(partPose), tint: TINTS.pearl, surface: SURFACES.pearl,
        });
      }
    });
  }

  return {
    load: tree.load,

    createFrame(moment, board) {
      const frame = new GlassFrame();
      addBackdrop(frame, moment, board.screen);
      const scene = new GlassFrame();
      const ground = TREE_POSE.place(createPose([0, -TRUNK_LENGTH, 0]));
      scene.addBodies({
        mesh: bank,
        pose: ground.place(createPose([0, 0, 0], { scale: moment.spring(0) })),
        tint: TINTS.snow,
        surface: SURFACES.snow,
      });
      addStacks(scene, ground, moment);
      const top = tree.addTo(scene, moment, TREE_POSE);
      addGifts(scene, ground, moment);
      addStar(scene, top, moment);
      frame.addScene(scene, createTurnPose(TREE_POSE, moment.turn));
      addSnowfall(frame, moment, board.screen);
      number.addTo(frame, moment, board);

      return frame;
    },
  };
}
