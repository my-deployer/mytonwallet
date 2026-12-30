import type { GlassArtwork, GlassMoment } from '../glass/artwork';
import type { GlassFrame as Frame, GlassLight } from '../glass/frame';
import type { Vec2, Vec3 } from '../glass/math';
import type { GlassPose } from '../glass/pose';
import type { Snowbank } from '../glass/snowbank';
import type { GlassTint } from '../glass/surfaces';
import type { GlassTypesetter } from '../glass/typesetter';

import { addBackdrop, addSnowfall, settle } from '../glass/artwork';
import { GlassFrame } from '../glass/frame';
import { getEdgeTint } from '../glass/logo';
import { getFraction, mix, smoothstep } from '../glass/math';
import { createBall, createRevolution, smoothCurve } from '../glass/mesh';
import { GlassCounter } from '../glass/numbers';
import { createCoin } from '../glass/plates';
import { createPose } from '../glass/pose';
import { giveWay } from '../glass/slices';
import { createHeap, createSnowbank } from '../glass/snowbank';
import { SURFACES, TINTS } from '../glass/surfaces';
import { createTurnPose } from '../glass/turntable';
import { inWorkshop } from '../glass/workshop';
import { createHanger, makeHangerParts } from './hanger';
import { createSmallFir, makeSmallFirParts } from './smallFir';

interface ChainOptions {
  /** Over the name of the network */
  title: string;
  name: string;
  /** Covers both faces of the network's coin */
  logo: HTMLCanvasElement;
}

/** How far above the screen the globe falls from */
const DROP_MARGIN = 40;
const FALL_DURATION = 0.4;

/** The middle of the snow, which the viewer looks at from a little above */
const GROUND = createPose([0, -89, 0], { pitch: 11 });
/** The globe presses down the first swell, and the others lie around it from the left to the right */
const BANK: Snowbank = {
  depth: 4,
  swells: [
    { place: [0, 0], reach: [122, 124], height: 15.5 }, { place: [-112, -44], reach: [62, 50], height: 27 },
    { place: [-131, 34], reach: [49, 56], height: 18 }, { place: [-66, 83], reach: [66, 46], height: 17.5 },
    { place: [34, 90], reach: [58, 41], height: 17 }, { place: [118, 54], reach: [57, 52], height: 19 },
    { place: [127, -18], reach: [48, 56], height: 22 },
  ],
};

/** How high over the ground the foot of the globe is, sunk into the snow */
const FOOT_HEIGHT = 9;
/** The outline of the turned wooden base from its foot up, points of radius and height */
const BASE_PROFILE: Vec2[] = [
  [0, 0], [110, 0], [114, 3], [115, 9], [113, 15], [108, 18.5], [100, 20], [96, 24], [94, 31], [94.5, 38], [97, 43],
  [98, 46], [102, 47], [105, 50], [105.5, 54], [104, 57.5], [100, 59], [0, 60],
];
const BASE_TINT: GlassTint = { light: [0.24, 0.48, 1], dark: [0.08, 0.22, 0.76], edge: [0.05, 0.14, 0.58] };
const ORANGE: GlassTint = { light: [1, 0.63, 0.24], dark: [1, 0.42, 0.06], edge: [1, 0.50, 0.12] };
/** The outline of the brass band that holds the ball, in the same way */
const BAND_PROFILE: Vec2[] = [
  [94, 57], [102, 58], [103.5, 60], [102, 62], [100.5, 63], [100.5, 67], [103, 69], [103, 72], [100, 73], [94, 72],
];

const BALL_RADIUS = 136;
/** The middle of the ball over the foot of the base */
const BALL_HEIGHT = 164;
/** Where the ball ends inside the base, below its middle */
const BALL_FOOT = 102;
const BALL_STEPS = 60;
/** The snow inside, from the middle of the ball: how high its middle and its border at the glass are */
const FLOOR = -66;
const FLOOR_BORDER = -92;
/** The first swell fills the ball up to the glass, and the coin stands in the second one */
const FLOOR_SNOW: Snowbank = {
  swells: [
    { place: [0, 0], reach: [97, 97], height: 19 }, { place: [8, 16], reach: [64, 58], height: 30 },
    { place: [-44, 24], reach: [46, 48], height: 25 }, { place: [55, 28], reach: [36, 42], height: 22.5 },
  ],
};

const COIN_RADIUS = 87;
const COIN_PLACE: Vec3 = [0, 14, 6];
const COIN_SNOW: Snowbank = {
  depth: -3,
  swells: [
    { place: [2, 0], reach: [54, 21], height: 10 }, { place: [17, 1], reach: [44, 22], height: 16.5 },
    { place: [-47, 0], reach: [33, 19], height: 12.5 }, { place: [58, 0], reach: [25, 17.5], height: 10.5 },
  ],
};

/** Where the firs stand, from the middle of the ball, how far they are turned, in degrees, and how high they are */
const FIRS: { place: Vec3; yaw: number; height: number }[] = [
  { place: [-69, -75, -16], yaw: 0, height: 86 }, { place: [70, -75, -14], yaw: 20, height: 68 },
];

/**
 * The baubles lying beside the globe: where on the ground their middles are, how large they are, how far they are
 * turned, in degrees, and for how many seconds the landing throws them up
 */
const BAUBLES: { place: Vec3; radius: number; roll: number; hop: number; tint: GlassTint }[] = [
  {
    place: [-147, 29, 26], radius: 17, roll: 38, hop: 0.29, tint: ORANGE,
  }, {
    place: [-124, 23.5, 58], radius: 12, roll: -52, hop: 0.38, tint: TINTS.green,
  }, {
    place: [146, 24, 34], radius: 14, roll: -36, hop: 0.34, tint: TINTS.gold,
  },
];

const FLAKE_COUNT = 160;
/** How far from the middle of the ball the flakes can be */
const FLAKE_REACH = 129;
/** The radius of the coin with its snow, which they go around */
const COIN_REACH = 100;

const SPLASH_COUNT = 44;
const SPLASH_DURATION = 0.75;

const makeParts = inWorkshop('chain', async () => ({
  bank: await createSnowbank(BANK),
  base: createRevolution(smoothCurve(BASE_PROFILE, 6)),
  band: createRevolution(smoothCurve(BAND_PROFILE, 5)),
  ball: createBallWall(),
  floor: await createSnowbank(FLOOR_SNOW, 180),
  coin: createCoin(),
  coinSnow: await createHeap(COIN_SNOW),
  fir: await makeSmallFirParts(),
  bauble: createBall(),
  hanger: await makeHangerParts(),
}));

/**
 * The network a person has used the most: its coin in a snow globe, which falls into the snow and whirls up the snow
 * inside
 */
export async function createChainArtwork(
  typesetter: GlassTypesetter, { title, name, logo }: ChainOptions,
): Promise<GlassArtwork> {
  const {
    bank, base, band, ball, floor, coin, coinSnow, bauble, fir: firParts, hanger: hangerParts,
  } = await makeParts();
  const fir = createSmallFir(firParts);
  const hanger = createHanger(hangerParts);
  const rim = getEdgeTint(logo) ?? TINTS.blue;
  await giveWay();
  const label = new GlassCounter(typesetter, { title, value: 0, format: () => name });

  /** The baubles in the snow, which hop as the globe lands beside them */
  function addBaubles(frame: Frame, ground: GlassPose, landing: number) {
    for (const {
      place, radius, roll, hop, tint,
    } of BAUBLES) {
      const pose = ground.place(createPose([place[0], place[1] + getHopHeight(landing, hop), place[2]], {
        pitch: 24, roll: roll + 14 * settle(landing, 0.7, 5),
      }));
      frame.addBodies(
        hanger.placeEyelet(pose, 1.34 * radius, 0.24 * radius),
        hanger.placeCap(pose, 0.92 * radius, 0.34 * radius),
        {
          mesh: bauble, pose: pose.place(createPose([0, 0, 0], { scale: radius })), tint, surface: SURFACES.lacquer,
        },
      );
    }
  }

  /** What stands inside the ball around `middle` */
  function addContent(frame: Frame, middle: GlassPose, landing: number, moment: GlassMoment) {
    const content = middle.place(createPose([0, 0, 0], { yaw: -9 + 7 * moment.sway(7) }));
    frame.addBodies({
      mesh: floor, pose: content.place(createPose([0, FLOOR_BORDER, 0])), tint: TINTS.snow, surface: SURFACES.snow,
    });
    for (const { place, yaw, height } of FIRS) {
      frame.addBodies(...fir.placeBodies(content.place(createPose(place, { yaw, scale: height }))));
    }
    const [x, y, z] = COIN_PLACE;
    const foot = content.place(createPose([x, y - COIN_RADIUS, z], {
      pitch: -7, roll: 5 * settle(landing, 0.62, 4) - 5,
    }));
    const pose = foot.place(createPose([0, COIN_RADIUS, 0], { scale: COIN_RADIUS }));
    frame.addBodies(
      {
        mesh: coin, pose, tint: rim, surface: SURFACES.enamel, picture: logo,
      },
      {
        mesh: coinSnow, pose, tint: TINTS.snow, surface: SURFACES.snow,
      },
    );
  }

  return {
    createFrame(moment, board) {
      const frame = new GlassFrame();
      addBackdrop(frame, moment, board.screen);
      const scene = new GlassFrame();
      const ground = GROUND.place(createPose([0, 0, 0], { scale: moment.spring(0) }));
      scene.addBodies({
        mesh: bank, pose: ground, tint: TINTS.snow, surface: SURFACES.snow,
      });

      const fall = Math.min(1, moment.time / FALL_DURATION);
      const landing = moment.time - FALL_DURATION;
      const top = board.screen.maxY + DROP_MARGIN - GROUND.position[1];
      const globe = GROUND.place(createPose([0, FOOT_HEIGHT + top * (1 - fall * fall), 0], {
        roll: 4.5 * settle(landing, 0.5, 5),
      }));
      scene.addBodies(
        {
          mesh: base, pose: globe, tint: BASE_TINT, surface: SURFACES.lacquer,
        },
        {
          mesh: band, pose: globe, tint: TINTS.brass, surface: SURFACES.brass,
        },
      );
      addBaubles(scene, ground, landing);

      const middle = globe.place(createPose([0, BALL_HEIGHT, 0]));
      addContent(scene, middle, landing, moment);
      addFlakes(scene, middle, landing);
      scene.addBodies({
        mesh: ball, pose: middle, tint: TINTS.clear, surface: SURFACES.clear, noShadow: true,
      });
      addSplash(scene, landing);
      frame.addScene(scene, createTurnPose(GROUND, moment.turn));
      addSnowfall(frame, moment, board.screen);
      label.addTo(frame, moment, board);

      return frame;
    },
  };
}

/** The snow inside, `elapsed` seconds after the landing has thrown it up. It whirls ever slower as it sinks. */
function addFlakes(frame: Frame, middle: GlassPose, elapsed: number) {
  if (elapsed <= 0) return;
  const whirl = 1 - Math.exp(-1.1 * elapsed);
  const flakes: GlassLight[] = [];
  for (let index = 0; index < FLAKE_COUNT; index++) {
    // The multiples of these numbers, without what is before the point, fill a cube evenly
    const seed = [0.81917, 0.67104, 0.54970].map((number) => getFraction(number * (index + 1)));
    const other = [0.75488, 0.56984, 0.41421].map((number) => getFraction(number * (index + 1)));
    const way = 0.75 * seed[0] + elapsed / mix(8, 20, other[0]);
    const isFirstRound = way < 1;
    const share = getFraction(way);
    // Half of it stays down once it has come there
    if (!isFirstRound && index % 2 !== 0) continue;

    // The snow is lower near the glass
    const height = (1 - Math.exp(-mix(2, 7, other[1]) * elapsed)) * (1 - share);
    const y = mix(mix(FLOOR, FLOOR_BORDER, 0.8 * seed[1]), 0.94 * FLAKE_REACH, height);
    const room = Math.sqrt(FLAKE_REACH ** 2 - y * y);
    const coinRoom = Math.sqrt(Math.max(0, COIN_REACH ** 2 - (y - COIN_PLACE[1]) ** 2));
    const angle = 2 * Math.PI * seed[2] + (1.6 + 1.6 * other[1]) * whirl + 0.10 * elapsed
      + 0.12 * Math.sin(1.3 * elapsed + 9 * other[2]);
    const x = mix(coinRoom, room, 0.1 + 0.9 * seed[1]) * Math.sin(angle);
    const z = room * mix(0.4, 1, other[1]) * Math.cos(angle);
    // Fainter in front of the logo
    const apart = Math.hypot(x - COIN_PLACE[0], y - COIN_PLACE[1]) / COIN_RADIUS;
    const clearness = 1 - 0.55 * smoothstep(0, 40, z) * smoothstep(1, 0.6, apart);
    flakes.push({
      kind: 'dot',
      position: middle.transform([x, y, z]),
      size: mix(2.4, 7, other[2] ** 2),
      opacity: smoothstep(0, 0.08, height) * (isFirstRound ? 1 : smoothstep(0, 0.08, share)) * clearness,
    });
  }
  frame.addLights(...flakes);
}

/** The snow that the globe throws up `elapsed` seconds after its landing */
function addSplash(frame: Frame, elapsed: number) {
  if (elapsed <= 0 || elapsed >= SPLASH_DURATION) return;
  const share = elapsed / SPLASH_DURATION;
  frame.addLights(...Array.from({ length: SPLASH_COUNT }, (_, index): GlassLight => {
    // Away from the foot of the globe on all sides but the far one
    const angle = mix(-1.9, 1.9, index / (SPLASH_COUNT - 1));
    const seed = getFraction(0.75488 * index);
    const away = 124 + 72 * share * mix(0.4, 1, seed);
    const height = 12 + 4 * share * (1 - share) * mix(25, 125, getFraction(0.56984 * index));

    return {
      kind: 'dot',
      position: GROUND.transform([away * Math.sin(angle), height, away * Math.cos(angle)]),
      size: mix(6, 17, seed) * (1 - share),
      opacity: 0.9,
    };
  }));
}

/** The ball around its middle, open where it goes into the base */
function createBallWall() {
  const start = Math.asin(BALL_FOOT / BALL_RADIUS);

  return createRevolution(Array.from({ length: BALL_STEPS + 1 }, (_, step): Vec2 => {
    const angle = mix(-start, Math.PI / 2, step / BALL_STEPS);
    // The cosine at the top is a little off 0
    return [step === BALL_STEPS ? 0 : Math.cos(angle) * BALL_RADIUS, Math.sin(angle) * BALL_RADIUS];
  }), { segments: 144 });
}

/** How high something is `elapsed` seconds after it is thrown up for `duration`. It hops once more for half as long. */
function getHopHeight(elapsed: number, duration: number) {
  return 900 * Math.max(0, elapsed * (duration - elapsed), (elapsed - duration) * (1.5 * duration - elapsed));
}
