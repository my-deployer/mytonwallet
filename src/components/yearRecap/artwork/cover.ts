import type { GlassArtwork, GlassMoment, ScreenArea } from '../glass/artwork';
import type { GlassLight } from '../glass/frame';
import type { Vec2, Vec3 } from '../glass/math';
import type { GlassTint } from '../glass/surfaces';
import type { GlassTypesetter } from '../glass/typesetter';
import type { Burst } from './fireworks';

import { addBackdrop, addSnowfall, settle } from '../glass/artwork';
import { GlassFrame } from '../glass/frame';
import {
  add3, copySign, getDistance2, mix, mix2, scale2, subtract3,
} from '../glass/math';
import {
  createBall, createRevolution, createSculpture, smoothCurve,
} from '../glass/mesh';
import { addLargeText } from '../glass/numbers';
import { outlineLine } from '../glass/outline';
import { createFigure, createStar } from '../glass/plates';
import { createPose } from '../glass/pose';
import { giveWay, mapInSlices } from '../glass/slices';
import { createSnowcap, createStarSnow } from '../glass/snowcap';
import { createEvenTint, SURFACES, TINTS } from '../glass/surfaces';
import { inWorkshop } from '../glass/workshop';
import { addFireworks, SPARKS } from './fireworks';
import { createHanger, makeHangerParts } from './hanger';

/** How far above the screen everything on a string drops in from */
const DROP_MARGIN = 60;

/**
 * Half the width of a digit's line, where its flat face starts, half its thickness and how round its inner corners are
 */
const DIGIT_RADIUS = 24;
const DIGIT_SHAPE = {
  radius: DIGIT_RADIUS, bevel: 10, thickness: 13, fillet: 3,
};
/** Between two points of a digit's line */
const LINE_STEP = 2.8;
/** Between two points of its arcs, in degrees */
const ARC_STEP = 4;
/** How far under its place a digit starts to grow */
const DIGIT_RISE = 80;
const DIGIT_SCALE = 0.92;
/**
 * The four digits row by row: the middle of each at rest, what it is turned by there, in degrees, and when it starts to
 * grow. The lower ones stand a little wider.
 */
const DIGITS: { tint: GlassTint; place: Vec3; yaw: number; roll: number; start: number }[] = [
  { tint: createEvenTint([0.10, 0.50, 1]), place: [-81, 136, 0], yaw: 10, roll: 4, start: 0.1 },
  { tint: createEvenTint([0.98, 0.27, 0.24]), place: [81, 136, 0], yaw: -8, roll: -4, start: 0.25 },
  { tint: createEvenTint([0.16, 0.74, 0.38]), place: [-86, -76, 0], yaw: 8, roll: -4, start: 0.4 },
  { tint: createEvenTint([1, 0.76, 0.14]), place: [86, -76, 0], yaw: -8, roll: 4, start: 0.55 },
];
/** The most the title under them takes */
const TITLE_WIDTH = 300;

/**
 * How thick the snow on the top of a digit is, before the digit is scaled, and how steep a side it stays on, from 0 to
 * 1
 */
const SNOW_THICKNESS = 9;
const SNOW_STEEPNESS = 0.2;
/** In radii of what hangs on a string: how thick the snow on a bauble and on the star is */
const BAUBLE_SNOW = 0.19;
const STAR_SNOW = 0.17;

const CAP_RADIUS = 5.6;
const EYELET_RADIUS = 3.5;
/** From a bauble to the top of the eyelet it hangs by */
const HOOK_LENGTH = 14;

const LAVENDER: GlassTint = { light: [0.84, 0.74, 1], dark: [0.48, 0.30, 0.98], edge: [0.44, 0.28, 0.94] };
/** Small baubles far behind the digits: where they are at rest, how large they are and when they drop in */
const BAUBLES: { place: Vec3; radius: number; tint: GlassTint; start: number }[] = [
  { place: [-193, 69, -90], radius: 16, tint: TINTS.red, start: 0.9 },
  { place: [193, 10, -90], radius: 13, tint: TINTS.green, start: 1 },
  { place: [0, -142, -90], radius: 14, tint: LAVENDER, start: 1.1 },
];
const STRING_LENGTH = 60;

/** The star in the middle of the four digits */
const STAR_PLACE: Vec3 = [1, 38, -40];
const STAR_RADIUS = 20;
const STAR_START = 0.6;
const STAR_EYELET = 5;
/** How deep the star's tip goes into its eyelet */
const STAR_TIP = 2.4;

/**
 * The strings of lights behind the upper and the lower digits: their middles, how fast they rise to the sides, how much
 * they lean to the right and when they drop in
 */
const GARLANDS: { place: Vec3; rise: number; tilt: number; start: number }[] = [
  { place: [0, 200, -70], rise: 0.0015, tilt: -0.02, start: 0.2 },
  { place: [0, -22, -70], rise: 0.0012, tilt: 0.15, start: 0.35 },
];
const GARLAND_STEPS = 20;
const BULB_SPACING = 37;
/** The outline of a lamp that hangs from the origin with its tip down, for a radius of 1 */
const BULB_PROFILE: Vec2[] = [
  [0, -3.1], [0.34, -2.9], [0.8, -2.2], [1, -1.45], [0.9, -0.75], [0.6, -0.2], [0, 0],
];
const BULB_RADIUS = 4;
const SOCKET_LENGTH = 3;
const BULB_AMBER: GlassTint = { light: [1, 0.70, 0.20], dark: [1, 0.52, 0.10], edge: [0.98, 0.46, 0.06] };
const BULB_HEART: Vec3 = [1, 0.96, 0.78];
/** Redder than it looks, as it adds to the blue of the sky */
const WARM_GLOW: Vec3 = [1, 0.46, 0.10];

const FIREWORKS: Burst[] = [
  { x: -96, y: 266, radius: 104, color: SPARKS.rose, heart: SPARKS.gold, start: 0.9 },
  { x: 112, y: 290, radius: 86, color: SPARKS.gold, heart: SPARKS.mint, start: 1.2 },
  { x: 0, y: 322, radius: 38, color: SPARKS.mint, heart: SPARKS.ice, start: 1.9 },
  { x: 26, y: 284, radius: 112, color: SPARKS.mint, heart: SPARKS.gold, start: 2.7 },
  { x: -134, y: 306, radius: 42, color: SPARKS.gold, heart: SPARKS.rose, start: 3.4 },
  { x: 104, y: 270, radius: 104, color: SPARKS.rose, heart: SPARKS.gold, start: 4 },
  { x: -84, y: 284, radius: 100, color: SPARKS.gold, heart: SPARKS.rose, start: 4.8 },
  { x: 136, y: 318, radius: 40, color: SPARKS.mint, heart: SPARKS.gold, start: 5.3 },
];
/** After so many seconds the fireworks start over */
const FIREWORKS_PERIOD = 6;

/** Runs down to the left into its ring and around it */
const SIX: Vec2[] = [
  ...Array.from({ length: 16 }, (_, step) => {
    const share = step / 16;
    const bend: Vec2 = [-49, 16];

    return mix2(mix2([20, 76], bend, share), mix2(bend, [-49, -32], share), share);
  }),
  ...createArc([0, -32], [49, 44], 180, 540),
];
/** The middle lines of the digits from 0 to 9, 152 tall, of round arcs and straight strokes */
const DIGIT_LINES: Vec2[][] = [
  [
    ...createArc([0, 26], [50, 50], 90, 180), ...createArc([0, -26], [50, 50], 180, 360),
    ...createArc([0, 26], [50, 50], 0, 84),
  ],
  [[-28, 50], ...createArc([6, 70], [6, 6], 130, 0), [12, -76]],
  [...createArc([0, 30], [46, 46], 172, -48), ...createArc([-38, -68], [8, 8], 132, 270), [50, -76]],
  [
    ...createArc([0, 40], [42, 36], 158, -90), ...createArc([-12, 4], [0.5, 0.5], 90, 270),
    ...createArc([0, -36], [50, 40], 90, -156),
  ],
  [[54, -45], ...createArc([-38, -37], [8, 8], 270, 157), ...createArc([10, 64], [12, 12], 157, 0), [22, -76]],
  [
    [40, 76], ...createArc([-26, 66], [10, 10], 90, 172), ...createArc([-37, 17], [6, 6], 172, 300),
    ...createArc([0, -26], [50, 50], 120, -152),
  ],
  SIX,
  [[-46, 76], ...createArc([34, 66], [10, 10], 90, -20), [-8, -76]],
  [...createArc([0, 40], [43, 36], 270, 624), ...createArc([0, -36], [50, 40], 84, -270)],
  SIX.map(([x, y]): Vec2 => [-x, -y]),
];
/** The only digit whose line closes on itself */
const LOOPED_DIGIT = 0;

const makeParts = inWorkshop('cover', async (year: string) => ({
  digits: await mapInSlices(Array.from(year), (digit, index) => createDigit(Number(digit), index)),
  hanger: await makeHangerParts(),
  ball: createBall(),
  ballSnow: await createBallSnow(),
  star: createStar(),
  starSnow: createStarSnow(STAR_SNOW),
  bulb: createRevolution(smoothCurve(BULB_PROFILE, 5), { segments: 32 }),
}));

/**
 * The year in thick enamel digits with a little snow on them, which float in the air, two over two, with strings of
 * lights, small baubles and fireworks behind them and a large title below. `year` has four digits.
 */
export async function createCoverArtwork(
  typesetter: GlassTypesetter, { year, title }: { year: string; title: string },
): Promise<GlassArtwork> {
  const titleLines = typesetter.setLargeText(title, TITLE_WIDTH);
  const {
    digits, ball, ballSnow, star, starSnow, bulb, hanger: hangerParts,
  } = await makeParts(year);
  const hanger = createHanger(hangerParts);

  /** A string of lamps from edge to edge of the screen, which light up one after another */
  function addGarland(frame: GlassFrame, index: number, moment: GlassMoment, { maxX, maxY }: ScreenArea) {
    const {
      place, rise, tilt, start,
    } = GARLANDS[index];
    const phase = 0.4 * index;
    const lift = (maxY + DROP_MARGIN - place[1]) * (1 - moment.spring(start)) + 3 * moment.sway(5.2, phase);
    const getPoint = (x: number) => add3(place, [x, lift + (rise * x + tilt) * x, 0]);
    const bulbsAside = Math.ceil(maxX / BULB_SPACING);
    const end = (bulbsAside + 1) * BULB_SPACING;
    frame.addLine({
      points: Array.from({ length: 2 * GARLAND_STEPS + 1 }, (_, step) => getPoint(end * (step / GARLAND_STEPS - 1))),
      width: 1.3,
      glow: 0.1,
      opacity: 0.7,
    });

    const lights: GlassLight[] = [];
    for (let seed = 0; seed < 2 * bulbsAside; seed++) {
      const [x, y, z] = getPoint((seed - bulbsAside + 0.5) * BULB_SPACING);
      const socket = createPose([x, y - SOCKET_LENGTH, z]);
      const light = Math.min(1, moment.spring(start + 0.8 + 0.08 * seed))
        * (0.86 + 0.14 * moment.sway(1.9, phase + seed * 0.37));
      const heart = socket.transform([0, -1.5 * BULB_RADIUS, 0]);
      frame.addBodies(
        {
          mesh: bulb,
          pose: socket.place(createPose([0, 0, 0], { scale: BULB_RADIUS })),
          tint: BULB_AMBER,
          surface: SURFACES.paint,
          light: 0.9 * light,
        },
        hanger.placeCap(socket, -1, 0.75 * BULB_RADIUS),
      );
      lights.push(
        {
          kind: 'glow', position: subtract3(heart, [0, 0, 8]), size: 52, color: WARM_GLOW, opacity: 0.6 * light,
        },
        {
          kind: 'dot', position: add3(heart, [0, 0, 6]), size: 8, color: BULB_HEART, opacity: light,
        },
      );
    }
    frame.addLights(...lights);
  }

  function addBauble(frame: GlassFrame, index: number, moment: GlassMoment, screen: ScreenArea) {
    const {
      place, radius, tint, start,
    } = BAUBLES[index];
    const pose = hang(frame, place, radius + HOOK_LENGTH, start, moment, screen);
    frame.addBodies(
      hanger.placeEyelet(pose, radius + HOOK_LENGTH - EYELET_RADIUS, EYELET_RADIUS),
      hanger.placeCap(pose, radius - 0.7, CAP_RADIUS),
      {
        mesh: ball, pose: pose.place(createPose([0, 0, 0], { scale: radius })), tint, surface: SURFACES.lacquer,
      },
      {
        mesh: ballSnow,
        // Seen from another side on each
        pose: pose.place(createPose([0, 0, 0], { yaw: 130 * index, scale: radius })),
        tint: TINTS.snow,
        surface: SURFACES.snow,
      },
    );
  }

  /** A golden star in the light between the digits */
  function addStar(frame: GlassFrame, moment: GlassMoment, screen: ScreenArea) {
    const eyeletHeight = STAR_RADIUS + STAR_EYELET - STAR_TIP;
    const pose = hang(frame, STAR_PLACE, eyeletHeight + STAR_EYELET, STAR_START, moment, screen);
    const starPose = pose.place(createPose([0, 0, 0], { yaw: 22 * moment.sway(5.6), scale: STAR_RADIUS }));
    frame.addLights({
      kind: 'glow',
      position: subtract3(pose.position, [0, 0, 30]),
      size: 110,
      color: WARM_GLOW,
      opacity: 0.4 + 0.06 * moment.sway(2.4),
    });
    frame.addBodies(
      hanger.placeEyelet(pose, eyeletHeight, STAR_EYELET),
      {
        mesh: star, pose: starPose, tint: TINTS.brass, surface: SURFACES.brass,
      },
      {
        mesh: starSnow, pose: starPose, tint: TINTS.snow, surface: SURFACES.snow,
      },
    );
  }

  /** Adds a digit with its snow, which grows on its way up and stays afloat at its place, bobbing at its own pace */
  function addDigit(frame: GlassFrame, index: number, moment: GlassMoment) {
    const {
      tint, place, yaw, roll, start,
    } = DIGITS[index];
    const elapsed = moment.time - start;
    const phase = 0.27 * index;
    const side = place[0] < 0 ? 1 : -1;
    const shortage = settle(elapsed, 2.2, 3.4);
    const lift = 4 * moment.sway(4.4 + 0.35 * index, phase) - DIGIT_RISE * shortage;
    const pose = createPose(add3(place, [0, lift, 0]), {
      yaw: yaw + side * 70 * settle(elapsed, 2.4, 2) + 5 * moment.sway(6.3, phase),
      roll: roll + side * 9 * settle(elapsed, 2.6, 1.4),
      scale: DIGIT_SCALE * (1 - shortage),
    });
    const { plate, snow } = digits[index];
    frame.addBodies(
      {
        mesh: plate, pose, tint, surface: SURFACES.enamel,
      },
      {
        mesh: snow, pose, tint: TINTS.snow, surface: SURFACES.snow,
      },
    );
  }

  return {
    createFrame(moment, board) {
      const frame = new GlassFrame();
      addBackdrop(frame, moment, board.screen);
      addFireworks(frame, FIREWORKS, moment, FIREWORKS_PERIOD);
      GARLANDS.forEach((_, index) => addGarland(frame, index, moment, board.screen));
      BAUBLES.forEach((_, index) => addBauble(frame, index, moment, board.screen));
      addStar(frame, moment, board.screen);
      DIGITS.forEach((_, index) => addDigit(frame, index, moment));
      addLargeText(frame, titleLines, board.numberLine, moment, board.numberScale);
      addSnowfall(frame, moment, board.screen);

      return frame;
    },
  };
}

/**
 * Drops a string in from above the screen at `start` and returns where what hangs on it is: its middle comes to rest at
 * `place`, and the string holds it `reach` above the middle
 */
function hang(
  frame: GlassFrame, place: Vec3, reach: number, start: number, moment: GlassMoment, { maxY }: ScreenArea,
) {
  const elapsed = moment.time - start;
  const drop = (maxY + DROP_MARGIN - place[1]) * settle(elapsed, 1.5, 4.8);
  const knot = createPose(add3(place, [0, reach + STRING_LENGTH + drop, 0]), {
    roll: 5 * settle(elapsed, 1.9, 1.1),
  });
  frame.addLine({
    points: [knot.position, knot.transform([0, -STRING_LENGTH, 0])], width: 1.2, glow: 0.15, startOpacity: 0,
  });

  return knot.place(createPose([0, -STRING_LENGTH - reach, 0]));
}

async function createDigit(value: number, index: number) {
  const isLoop = value === LOOPED_DIGIT;
  const filled = fillLine(DIGIT_LINES[value], isLoop);
  const places = filled.map(([x]) => x);
  const middle = (Math.min(...places) + Math.max(...places)) / 2;
  const line = filled.map(([x, y]): Vec2 => [x - middle, y]);

  const plate = await createFigure(line, { ...DIGIT_SHAPE, isLoop });
  await giveWay();

  return {
    plate,
    snow: createSnowcap(outlineLine(line, isLoop, DIGIT_RADIUS), {
      depth: DIGIT_SHAPE.thickness,
      thickness: SNOW_THICKNESS,
      steepness: SNOW_STEEPNESS,
      isOnlyOnTop: true,
      seed: index,
    }),
  };
}

/** The snow on a ball of radius 1: a cap whose round border hangs lower at some places */
function createBallSnow() {
  // Around the border from inside the ball, then over the top
  const section = Array.from({ length: 37 }, (_, step): Vec2 => [mix(-0.7, Math.PI / 2, step / 36), 0]);

  return createSculpture(section, ([turn], angle) => {
    const share = Math.cos(turn);
    const polar = share * (0.98 + 0.12 * Math.sin(2 * angle + 0.6) + 0.07 * Math.sin(3 * angle + 2));
    const height = 0.4 + 0.6 * copySign(Math.sqrt(1 - share ** 7), turn);
    const radius = 1 + BAUBLE_SNOW * height * (1 + 0.3 * polar * Math.sin(angle + 1));

    return scale2([Math.sin(polar), Math.cos(polar)], radius);
  }, 72);
}

/** Points along an ellipse between two angles in degrees, counted counter-clockwise from its right */
function createArc(middle: Vec2, radii: Vec2, from: number, to: number) {
  const steps = Math.ceil(Math.abs(to - from) / ARC_STEP);

  return Array.from({ length: steps + 1 }, (_, step): Vec2 => {
    const angle = mix(from, to, step / steps) * Math.PI / 180;

    return [middle[0] + radii[0] * Math.cos(angle), middle[1] + radii[1] * Math.sin(angle)];
  });
}

/** `line` with points along its straight strokes too */
function fillLine(line: Vec2[], isLoop: boolean) {
  const last = line[line.length - 1];
  const ends = isLoop ? [...line, line[0]] : line;
  const points = ends.slice(1).flatMap((to, index) => {
    const from = ends[index];
    const steps = Math.max(0, Math.ceil(getDistance2(from, to) / LINE_STEP - 0.01));

    return Array.from({ length: steps }, (_, step) => mix2(from, to, step / steps));
  });

  return isLoop ? points : [...points, last];
}
