import type { GlassArtwork, GlassBoard, GlassMoment } from '../glass/artwork';
import type { GlassFrame as Frame } from '../glass/frame';
import type { Quaternion, Vec2, Vec3 } from '../glass/math';
import type { Snowbank } from '../glass/snowbank';
import type { GlassTint } from '../glass/surfaces';
import type { GlassText, GlassTypesetter } from '../glass/typesetter';

import { addBackdrop, addSnowfall, GlassMoment as Moment } from '../glass/artwork';
import { GlassFrame } from '../glass/frame';
import {
  add3, getRemainder, invertRotation, mix, rotate, smoothstep, subtract3,
} from '../glass/math';
import {
  createRevolution, createSculpture, createTube, smoothCurve,
} from '../glass/mesh';
import { getCountProgress } from '../glass/numbers';
import { createPose } from '../glass/pose';
import { createSnowbank } from '../glass/snowbank';
import { createEvenTint, SURFACES, TINTS } from '../glass/surfaces';
import { createTurnPose } from '../glass/turntable';
import { LABEL_OPACITY, NUMBER_SIZE } from '../glass/typesetter';
import { inWorkshop } from '../glass/workshop';

interface TransfersOptions {
  sent: number;
  received: number;
  sentTitle: string;
  receivedTitle: string;
  format: (count: number) => string;
}

interface Candle {
  x: number;
  tint: GlassTint;
  count: number;
  height: number;
  /** Turns another side of the melted wax to the viewer */
  yaw: number;
  title: GlassText;
  start: number;
}

/** The snow that both candles stand in */
const GROUND = createPose([0, -101, 0], { pitch: 11 });
/** Each candle has a hill of its own with two swells in front, and one in the back joins the hills */
const BANK: Snowbank = {
  swells: [
    { place: [-90, -6], reach: [82, 82], height: 20 }, { place: [92, -8], reach: [80, 80], height: 20 },
    { place: [5, -16], reach: [62, 72], height: 24 }, { place: [-130, 34], reach: [52, 54], height: 19 },
    { place: [-64, 52], reach: [60, 50], height: 20.5 }, { place: [60, 44], reach: [46, 47], height: 18 },
    { place: [121, 38], reach: [59, 56], height: 21 },
  ],
};
/** Ahead of the page, so that the first candle comes up in the snow */
const BANK_START = -0.12;

const CANDLE_RADIUS = 46;
const CANDLE_DISTANCE = 90;
/** The bottom of the candles on the board */
const CANDLE_BASE = -85;
const TALLEST_CANDLE = 224;
const CANDLE_PITCH = 17;
/**
 * In the candle's radii from the height where it stretches: its bottom under it, its rim and its pool of melted wax
 * over it
 */
const CANDLE_FOOT = 0.42;
const CANDLE_RIM = 1.13;
const POOL_HEIGHT = 0.96;
const SHORTEST_CANDLE = (CANDLE_FOOT + CANDLE_RIM) * CANDLE_RADIUS;
const RED: GlassTint = { light: [1, 0.32, 0.25], dark: [0.90, 0.12, 0.12], edge: [0.70, 0.07, 0.09] };
const GREEN: GlassTint = { light: [0.42, 0.88, 0.50], dark: [0.12, 0.66, 0.33], edge: [0.07, 0.48, 0.23] };
/**
 * Each drip of wax runs down at an angle from the front to the right, to a height; half its width and how far it stands
 * out
 */
const DRIPS = [
  { angle: -2.05, end: 0.36, width: 0.19, depth: 0.16 }, { angle: -0.62, end: 0.32, width: 0.20, depth: 0.17 },
  { angle: -0.14, end: 0.62, width: 0.17, depth: 0.14 }, { angle: 0.85, end: 0.42, width: 0.20, depth: 0.16 },
  { angle: 1.45, end: 0.50, width: 0.19, depth: 0.13 }, { angle: 2.30, end: 0.34, width: 0.20, depth: 0.17 },
  { angle: 2.98, end: 0.52, width: 0.20, depth: 0.16 },
];

/** Half of the candlestick's dish in the candle's radii, from the middle of its bottom around its rim */
const DISH_OUTLINE: Vec2[] = [
  [0, -0.44], [0.4, -0.44], [0.74, -0.41], [0.98, -0.32], [1.12, -0.19], [1.23, -0.10], [1.28, 0], [1.23, 0.09],
  [1.13, 0.08], [1.07, -0.02], [0.98, -0.14], [0.80, -0.22], [0.4, -0.25], [0, -0.25],
];
/** The middle of the dish over the candle's bottom */
const DISH_HEIGHT = 14;

const WICK_RADIUS = 2.4;
/** The middle of the bent wick, which grows out of the pool, in points */
const WICK_LINE: Vec3[] = [[0, -4, 0], [0.4, 4, 0], [-0.4, 11, 0], [1.6, 19, 0]];
const WICK_TINT = createEvenTint([0.13, 0.04, 0.05]);

/**
 * How far over the pool the flame starts, its middle over its start, where the light comes from, and its height with
 * the light around it
 */
const FLAME_LIFT = 9;
const FLAME_MIDDLE = 34;
const FLAME_SIZE = 104;
const FLAME_DEPTH = 24;

/** The warm air around a flame, from the widest light to the closest one */
const HALO_DEPTH = -20;
const HALOS: { size: number; color: Vec3; opacity: number }[] = [
  { size: 380, color: [1, 0.72, 0.28], opacity: 0.26 }, { size: 200, color: [1, 0.78, 0.30], opacity: 0.48 },
];

/** The width a candle has on the board for its number and its title */
const LABEL_ROOM = 164;

/** How long the second candle waits after the first one */
const CANDLE_DELAY = 0.18;
const GROWTH_START = 0.3;
/** The growth's spring takes twice the time of the others */
const GROWTH_PACE = 0.5;
const FLAME_START = 0.35;

const makeParts = inWorkshop('transfers', async () => ({
  bank: await createSnowbank(BANK),
  wax: await createWax(),
  dish: createRevolution(smoothCurve(DISH_OUTLINE, 6)),
  wick: createTube(smoothCurve(WICK_LINE, 6), WICK_RADIUS, 16),
}));

/** Two burning wax candles, as tall as the numbers of transfers sent and received */
export async function createTransfersArtwork(typesetter: GlassTypesetter, {
  sent, received, sentTitle, receivedTitle, format,
}: TransfersOptions): Promise<GlassArtwork> {
  const {
    bank, wax, dish, wick,
  } = await makeParts();
  const candles: Candle[] = [
    {
      x: -CANDLE_DISTANCE,
      tint: RED,
      count: sent,
      height: getHeight(sent),
      yaw: 0,
      title: typesetter.setLabel(sentTitle),
      start: 0,
    },
    {
      x: CANDLE_DISTANCE,
      tint: GREEN,
      count: received,
      height: getHeight(received),
      yaw: 150,
      title: typesetter.setLabel(receivedTitle),
      start: CANDLE_DELAY,
    },
  ];
  // What the numbers and the titles still have room at, the same for both of each, so that they stand as pairs
  const largestNumberScale = getLargestScale(
    [sent, received].map((count) => typesetter.setNumber(format(count), NUMBER_SIZE)),
  );
  const largestTitleScale = getLargestScale(candles.map(({ title }) => title));

  function getHeight(count: number) {
    return Math.max(SHORTEST_CANDLE, TALLEST_CANDLE * count / Math.max(sent, received, 1));
  }

  function addCandle(frame: Frame, candle: Candle, moment: GlassMoment, toScene: Quaternion) {
    const {
      x, tint, yaw, start,
    } = candle;
    const entry = moment.spring(start);
    const growth = new Moment(moment.time * GROWTH_PACE).spring((start + GROWTH_START) * GROWTH_PACE);
    const height = mix(SHORTEST_CANDLE, candle.height, growth);
    const pose = createPose([x, CANDLE_BASE, 0], { pitch: CANDLE_PITCH, roll: (1 - entry) * 24, scale: entry });
    const pool = height - (CANDLE_RIM - POOL_HEIGHT) * CANDLE_RADIUS;
    const stretch = height - SHORTEST_CANDLE;
    const flameStart = pose.transform([0, pool + FLAME_LIFT, 0]);

    const placeAt = (level: number, scale = 1) => pose.place(createPose([0, level, 0], { yaw, scale }));

    addLight(frame, candle, flameStart, moment);
    frame.addBodies(
      {
        // A light of its own keeps the wick dark next to the flame
        mesh: wick, pose: placeAt(pool), tint: WICK_TINT, surface: SURFACES.paint, light: 0.85,
      },
      {
        mesh: wax,
        pose: placeAt(CANDLE_FOOT * CANDLE_RADIUS + stretch / 2, CANDLE_RADIUS),
        tint,
        surface: SURFACES.wax,
        stretch: [0, stretch / CANDLE_RADIUS, 0],
      },
      {
        mesh: dish, pose: placeAt(DISH_HEIGHT, CANDLE_RADIUS), tint: TINTS.brass, surface: SURFACES.brass,
      },
    );
    addFlame(frame, candle, flameStart, moment, toScene);
  }

  function addLabel(frame: Frame, { x, count, title }: Candle, moment: GlassMoment, board: GlassBoard) {
    // There as the page opens, ahead of the candles
    const entry = mix(0.8, 1, moment.spring(0));
    const numberScale = Math.min(board.numberScale, largestNumberScale);
    const titleScale = Math.min(board.numberScale, largestTitleScale);
    const text = typesetter.setNumber(format(Math.round(count * getCountProgress(moment.time))), NUMBER_SIZE);
    const height = text.height * numberScale;
    frame.addFigures({
      text, pose: createPose([x, board.numberLine + height / 2, 0], { scale: entry * numberScale }),
    });
    frame.addFigures({
      text: title,
      pose: createPose(
        [x, board.numberLine + height + board.labelGap * board.numberScale, 0], { scale: entry * titleScale },
      ),
      opacity: LABEL_OPACITY,
    });
  }

  return {
    createFrame(moment, board) {
      const frame = new GlassFrame();
      addBackdrop(frame, moment, board.screen);
      const scene = new GlassFrame();
      scene.addBodies({
        mesh: bank,
        pose: GROUND.place(createPose([0, 0, 0], { scale: moment.spring(BANK_START) })),
        tint: TINTS.snow,
        surface: SURFACES.snow,
      });
      const turned = createTurnPose(GROUND, moment.turn);
      // The flames face the viewer however the scene is turned, and stand right over their wicks on the screen
      const toScene = invertRotation(turned.rotation);
      candles.forEach((candle) => addCandle(scene, candle, moment, toScene));
      frame.addScene(scene, turned);
      addSnowfall(frame, moment, board.screen);
      candles.forEach((candle) => addLabel(frame, candle, moment, board));

      return frame;
    },
  };
}

function getLargestScale(texts: GlassText[]) {
  return LABEL_ROOM / Math.max(...texts.map(({ width }) => width));
}

function getFlicker({ start }: Candle, moment: GlassMoment) {
  return 0.6 * moment.sway(1.3, start) + 0.4 * moment.sway(0.47, start);
}

/** Adds what a flame lights around itself: the air, brighter for a moment when it catches, and the wax */
function addLight(frame: Frame, candle: Candle, place: Vec3, moment: GlassMoment) {
  const age = moment.time - candle.start - FLAME_START;
  if (age <= 0) return;

  const size = moment.spring(candle.start + FLAME_START);
  const light = size * (1 + 0.7 * Math.exp(-3.2 * age)) * (1 + 0.08 * getFlicker(candle, moment));
  // One shines through the wax under the flame, the other on the pool and the front of the rim
  frame.lamps.push(
    {
      position: subtract3(place, [0, 14, 0]), reach: 88, color: [1, 0.60, 0.24], strength: 1.35 * light,
    },
    {
      position: add3(place, [0, 4, 26]), reach: 46, color: [1, 0.74, 0.34], strength: 0.55 * light,
    },
  );
  const middle = add3(place, [0, FLAME_MIDDLE * size, HALO_DEPTH]);
  frame.addLights(...HALOS.map((halo) => ({
    kind: 'glow' as const, position: middle, size: halo.size * light, color: halo.color, opacity: halo.opacity,
  })));
}

/** `toScene` turns the way up of the screen into that of the scene */
function addFlame(frame: Frame, candle: Candle, place: Vec3, moment: GlassMoment, toScene: Quaternion) {
  const flicker = getFlicker(candle, moment);
  const size = FLAME_SIZE * moment.spring(candle.start + FLAME_START) * (1 + 0.05 * flicker);
  frame.addLights({
    kind: 'flame',
    position: add3(place, rotate(toScene, [0, 0.44 * size, FLAME_DEPTH])),
    size,
    turn: 2.5 * flicker * Math.PI / 180,
    time: moment.time + 3 * candle.start,
  });
}

/**
 * A candle of radius 1 with a melted rim, a shallow pool inside it and drips down its wall. It stretches under the
 * drips, so they and the rim keep their shape at any height.
 */
function createWax() {
  const outline: Vec2[] = [
    [0, -CANDLE_FOOT], [0.45, -CANDLE_FOOT], [0.76, -0.40], [0.93, -0.28],
    ...Array.from({ length: 8 }, (_, step): Vec2 => [1, -0.12 + 0.14 * step]),
    [1, 0.95], [0.96, 1.07], [0.88, CANDLE_RIM], [0.80, 1.11], [0.735, 1.03], [0.65, 0.97], [0.42, POOL_HEIGHT],
    [0, POOL_HEIGHT],
  ];

  return createSculpture(smoothCurve(outline, 6), ([radius, height], angle) => {
    const rim = smoothstep(0.6, 1.1, height) * smoothstep(0.5, 0.86, radius);
    const outside = smoothstep(0.84, 0.98, radius);
    const swell = DRIPS.reduce((sum, drip) => {
      const across = getRemainder(angle - drip.angle, 2 * Math.PI);
      const along = Math.min(0, height - drip.end);
      const drop = Math.exp(-(((height - drip.end) / 0.16) ** 2));
      const width = drip.width * (1.02 + 0.40 * drop + 0.9 * smoothstep(0.72, 1.05, height));
      const share = Math.max(0, 1 - (across * across + along * along) / (width * width));

      return sum + drip.depth * (0.85 + 0.40 * drop) * share ** 1.6;
    }, 0);

    return [
      radius + outside * (0.035 * rim + swell),
      height + rim * (0.055 * Math.sin(2 * angle + 0.7) + 0.035 * Math.sin(3 * angle + 2.1)),
    ];
  }, 256);
}
