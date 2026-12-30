import type { GlassArtwork, GlassMoment } from '../glass/artwork';
import type { Vec2, Vec3 } from '../glass/math';
import type { GlassPose } from '../glass/pose';
import type { Snowbank } from '../glass/snowbank';
import type { GlassTint } from '../glass/surfaces';
import type { GlassTypesetter } from '../glass/typesetter';

import { addBackdrop, addSnowfall } from '../glass/artwork';
import { GlassFrame } from '../glass/frame';
import { getEdgeTint } from '../glass/logo';
import {
  add3, mix, scale2, smoothstep, subtract3,
} from '../glass/math';
import { GlassCounter } from '../glass/numbers';
import {
  COIN_FACE, createArrow, createCoin, createStar,
} from '../glass/plates';
import { createPose } from '../glass/pose';
import { giveWay, mapInSlices } from '../glass/slices';
import { createHeap } from '../glass/snowbank';
import { createStarSnow } from '../glass/snowcap';
import { SURFACES, TINTS } from '../glass/surfaces';
import { createTurnPose } from '../glass/turntable';
import { inWorkshop } from '../glass/workshop';

interface SwapToken {
  /** Stand for the token until its logo has loaded */
  initials: string;
  loadLogo: () => Promise<HTMLCanvasElement | undefined>;
}

interface SwapsOptions {
  /** Over the number */
  title: string;
  count: number;
  /** Makes the text of `count` and of the numbers it counts up through */
  format: (count: number) => string;
  /** Three at most */
  tokens: SwapToken[];
}

/** The ring has this many places even without tokens */
const LEAST_PLACE_COUNT = 2;
/** The tokens' radius, and how far from the middle of the ring they are, for two and for three of them */
const TOKEN_SIZES = [{ radius: 88, distance: 112 }, { radius: 63, distance: 124 }];
/** How far the tokens turn around as they change places, in degrees */
const TOKEN_TURN = 180;
/** The snow on the tokens, in another shape on each */
const HEAPS: Snowbank[] = [
  {
    depth: -3,
    swells: [
      { place: [-4, 0], reach: [54, 21], height: 10 }, { place: [-16, 1], reach: [40, 22], height: 17 },
      { place: [44, 0], reach: [34, 19], height: 13 }, { place: [-54, 0], reach: [26, 17.5], height: 10 },
    ],
  },
  {
    depth: -3,
    swells: [
      { place: [2, 0], reach: [54, 21], height: 10 }, { place: [22, 1], reach: [42, 22], height: 16.5 },
      { place: [-45, 0], reach: [34, 19], height: 12.5 }, { place: [57, 0], reach: [25, 17.5], height: 10.5 },
    ],
  },
  {
    depth: -3,
    swells: [
      { place: [0, 0], reach: [54, 21], height: 10 }, { place: [3, 1], reach: [38, 22], height: 17 },
      { place: [-50, 0], reach: [31, 18], height: 11.5 }, { place: [49, 0], reach: [31, 19], height: 13.5 },
    ],
  },
];
/** How thick the snow on the star is, in its radii */
const STAR_SNOW = 0.11;
/** The size of a token's initials and the room for them, in shares of its radius */
const INITIALS_SIZE = 0.93;
const INITIALS_ROOM = 1.26;
const INITIALS_DEPTH = 5;
const LAVENDER: GlassTint = { light: [0.80, 0.82, 1], dark: [0.45, 0.42, 0.98], edge: [0.53, 0.53, 1] };

/**
 * The ring of tokens and of the arrows between them, turned a little so that its right side is nearer. Angles on it run
 * counter-clockwise from its right.
 */
const RING_PLACE: Vec3 = [0, 42, 0];
const RING_YAW = -16;
const RING_PITCH = 8;
/** What the ring turns on */
const GROUND = createPose(RING_PLACE, { pitch: RING_PITCH });
/** Where the first of two and of three tokens is at `REST_TIME`, which they sway around from then on, in radians */
const REST_ANGLES = [2.25, 1.45];
/** In radians a second */
const DRIFT_SPEED = 0.05;
const ENTRANCE_START = 0.12;
const ENTRANCE_DURATION = 1.9;
/** In radians */
const ENTRANCE_TURN = 5;
const EXCHANGE_START = 2.9;
const EXCHANGE_DURATION = 1.5;
/** The share of its size that the ring loses as it turns the fastest, so that the tokens stay on the screen */
const ENTRANCE_SQUEEZE = 0.2;
const EXCHANGE_SQUEEZE = 0.08;

const CYAN: GlassTint = { light: [0.80, 0.95, 1], dark: [0.52, 0.82, 1], edge: [0.40, 0.72, 1] };
/** How far from the middle of the ring the arrows are */
const ARROW_DISTANCE = 150;
const ARROW_SHAPE = { width: 9, head: [29, 24] as Vec2, thickness: 5 };
/** How transparent an arrow gets toward its tail, and the share of its way that takes */
const TAIL_OPACITY = 0.45;
const TAIL_SHARE = 0.55;
/** From a token's rim to where the arrow away from it starts, and to the tip of the arrow coming to it */
const TAIL_ROOM = 13;
const HEAD_ROOM = 13;

const makeParts = inWorkshop('swaps', async (placeCount: number, arrowStart: number, arrowEnd: number) => ({
  heaps: await mapInSlices(HEAPS.slice(0, placeCount), createHeap),
  coin: createCoin(),
  star: createStar(),
  starSnow: createStarSnow(STAR_SNOW),
  arrow: createArrow({
    radius: ARROW_DISTANCE, start: arrowStart, end: arrowEnd, ...ARROW_SHAPE,
  }),
}));

/** The tokens swapped most often changing places along the arrows between them, over the number of swaps */
export async function createSwapsArtwork(typesetter: GlassTypesetter, {
  title, count, format, tokens,
}: SwapsOptions): Promise<GlassArtwork> {
  const placeCount = Math.max(LEAST_PLACE_COUNT, tokens.length);
  const { radius, distance } = TOKEN_SIZES[placeCount - LEAST_PLACE_COUNT];
  const restAngle = REST_ANGLES[placeCount - LEAST_PLACE_COUNT];
  const halfWay = Math.PI / placeCount;
  const tail = halfWay - getRimAngle(radius + TAIL_ROOM, distance);
  const tip = getRimAngle(radius + HEAD_ROOM, distance) - halfWay;
  // The star takes the place of a missing token
  const {
    heaps, coin, star, starSnow, arrow,
  } = await makeParts(placeCount, tail, tip);
  const arrowFade = {
    start: getRingPoint(tail, ARROW_DISTANCE),
    end: getRingPoint(mix(tail, tip, TAIL_SHARE), ARROW_DISTANCE),
    opacity: TAIL_OPACITY,
  };

  await giveWay();
  const number = new GlassCounter(typesetter, {
    title, value: count, format: (value) => format(Math.round(value)),
  });
  const initials = tokens.map(({ initials: text }) => {
    const size = INITIALS_SIZE * radius;
    const { width } = typesetter.setNumber(text, size);

    return typesetter.setNumber(text, size * Math.min(1, INITIALS_ROOM * radius / width));
  });
  const logos: ({ picture: HTMLCanvasElement; rim: GlassTint } | undefined)[] = [];

  /** Adds tokens and arrows taking turns. They whirl in, and later every token moves on to the next one's place. */
  function addRing(frame: GlassFrame, moment: GlassMoment) {
    const { time } = moment;
    const growth = moment.spring(ENTRANCE_START);
    const whirl = 1 - moment.getProgress(ENTRANCE_START, ENTRANCE_DURATION);
    const exchange = smoothstep(0, 1, (time - EXCHANGE_START) / EXCHANGE_DURATION);
    const squeeze = ENTRANCE_SQUEEZE * Math.sqrt(whirl) + EXCHANGE_SQUEEZE * Math.sin(Math.PI * exchange);
    const ring = createPose(add3(RING_PLACE, [0, 4 * moment.sway(5), 0]), {
      yaw: RING_YAW + 5 * moment.sway(6.5), pitch: RING_PITCH, scale: growth * (1 - squeeze),
    });
    const step = 2 * Math.PI / placeCount;
    const lead = restAngle - DRIFT_SPEED * moment.getDrift() + ENTRANCE_TURN * whirl + step * (1 - exchange);

    frame.addLights({
      kind: 'glow',
      position: subtract3(RING_PLACE, [0, 0, 90]),
      size: 420 * growth,
      color: [0.45, 0.78, 1],
      opacity: 0.22,
    });
    for (let index = 0; index < placeCount; index++) {
      frame.addBodies({
        mesh: arrow,
        // With the middle of its way there
        pose: ring.place(createPose([0, 0, 0], { roll: (lead - step * (index + 0.5)) * 180 / Math.PI })),
        tint: CYAN,
        surface: SURFACES.lacquer,
        fade: arrowFade,
      });
    }
    for (let index = 0; index < placeCount; index++) {
      addToken(frame, index, createPose(ring.transform([...getRingPoint(lead - step * index, distance), 0]), {
        yaw: 6 * moment.sway(4.4, index / 3) - 12 + TOKEN_TURN * exchange, pitch: 10, scale: radius * ring.scale,
      }));
    }
  }

  function addToken(frame: GlassFrame, index: number, pose: GlassPose) {
    if (index >= tokens.length) {
      frame.addBodies(
        {
          mesh: star, pose, tint: TINTS.brass, surface: SURFACES.brass,
        },
        {
          mesh: starSnow, pose, tint: TINTS.snow, surface: SURFACES.snow,
        },
      );
      return;
    }

    const logo = logos[index];
    frame.addBodies(
      {
        mesh: coin, pose, tint: logo?.rim ?? LAVENDER, surface: SURFACES.enamel, picture: logo?.picture,
      },
      {
        mesh: heaps[index], pose, tint: TINTS.snow, surface: SURFACES.snow,
      },
    );
    if (logo) return;

    for (const yaw of [0, 180]) {
      const face = pose.place(createPose([0, 0, 0], { yaw }));
      frame.addFigures({
        text: initials[index],
        pose: face.place(createPose([0, 0, COIN_FACE + 0.02], { scale: 1 / radius })),
        depth: INITIALS_DEPTH,
      });
    }
  }

  return {
    async load() {
      await Promise.all(tokens.map(async ({ loadLogo }, index) => {
        const picture = await loadLogo();
        if (picture) logos[index] = { picture, rim: getEdgeTint(picture) ?? LAVENDER };
      }));
    },

    createFrame(moment, board) {
      const frame = new GlassFrame();
      addBackdrop(frame, moment, board.screen);
      const scene = new GlassFrame();
      addRing(scene, moment);
      frame.addScene(scene, createTurnPose(GROUND, moment.turn));
      // Under the number, so that no flake covers it
      addSnowfall(frame, moment, board.screen);
      number.addTo(frame, moment, board);

      return frame;
    },
  };
}

function getRingPoint(angle: number, distance: number) {
  return scale2([Math.cos(angle), Math.sin(angle)], distance);
}

/**
 * The angle between a token `distance` from the middle of the ring and a point of the arrows' circle that is `side`
 * from it
 */
function getRimAngle(side: number, distance: number) {
  return Math.acos((ARROW_DISTANCE ** 2 + distance ** 2 - side ** 2) / (2 * ARROW_DISTANCE * distance));
}
