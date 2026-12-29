import type { GlassFrame, GlassLight } from './frame';
import type { Vec3 } from './math';
import type { Stage } from './renderer';

import { REST_TIME } from '../constants';
import { EYE_DISTANCE } from './frame';
import { clamp } from './math';

/**
 * The artwork of a page. It is drawn on a board that is fitted into the room above the page's text on any screen, so an
 * artwork places its parts by the board alone. Only its large number stands by the text.
 */
export interface GlassArtwork {
  /**
   * What the page shows depends on the moment alone, so any one can be drawn at any time. It goes on for as long as the
   * page is open.
   */
  createFrame: (moment: GlassMoment, board: GlassBoard) => GlassFrame;
  /** Gets what takes long to come or to make. Until then the page does without it. */
  load?: () => Promise<void>;
}

/** In points, y up */
export interface ScreenArea {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** How large everything but the number and the titles is, and how much higher it stands than in the middle */
export interface BoardFit {
  share: number;
  lift: number;
}

interface BoardOptions {
  /** The room for the artwork on the screen, y down */
  area: { x: number; y: number; width: number; height: number };
  size: { width: number; height: number };
  /** Whether the page's text starts under the area */
  hasCopy?: boolean;
  fit?: BoardFit;
  numberGap?: number;
  labelGap?: number;
}

const BOARD_WIDTH = 402;
const BOARD_HEIGHT = 540;
/** How far above the page's text its large number stands */
const NUMBER_GAP = 23;
/** How far the middle of a number's small title is over the number's top */
const LABEL_GAP = 42;
/** The screen that the stars and the snow are laid out for. On another one they are as much larger as it fits into it. */
const SKY_WIDTH = 457;
const SKY_HEIGHT = 865;
const STAR_COUNT = 20;
/** How far down the screen a star can be, as a share of it. Lower, still dots would stand beside the texts. */
const STAR_REACH = 0.56;
const SNOW_COUNT = 34;
/** How many of the flakes in the sky are near enough to see their arms */
const FLAKE_COUNT = 15;
/** The large flakes in front of the artwork */
const NEAR_COUNT = 7;

/** The board as large as it fits into the free area of a screen */
export class GlassBoard {
  /** Points of the screen in a point of the board */
  readonly scale: number;
  /** The whole screen in the board's points, y up, for what runs to its edges */
  readonly screen: ScreenArea;
  /** The lower edge of the board */
  readonly end: number;
  /** The line the large number of a page stands on, at one height on all of them */
  readonly numberLine: number;
  /**
   * How large the number and the page's titles are on the board, and how far the small one is from the number at the
   * full size
   */
  readonly numberScale: number;
  readonly labelGap: number;
  private readonly copyTop?: number;
  private readonly haloHeight: number;

  constructor({
    area, size, hasCopy = false, fit: { share, lift } = { share: 1, lift: 0 }, numberGap = NUMBER_GAP,
    labelGap = LABEL_GAP,
  }: BoardOptions) {
    const full = Math.max(0.01, Math.min(area.width / BOARD_WIDTH, area.height / BOARD_HEIGHT));
    const middleX = area.x + area.width / 2;
    const middleY = area.y + area.height / 2 - lift;
    const bottom = area.y + area.height;
    this.scale = full * share;
    this.screen = {
      minX: -middleX / this.scale,
      maxX: (size.width - middleX) / this.scale,
      minY: (middleY - size.height) / this.scale,
      maxY: middleY / this.scale,
    };
    this.end = (middleY - bottom) / this.scale;
    this.numberLine = this.end + numberGap / share;
    this.numberScale = 1 / share;
    this.labelGap = labelGap;
    this.copyTop = hasCopy ? bottom / this.scale : undefined;
    // The sky does not go up with the artwork, so that it is the same behind all pages
    this.haloHeight = -lift / this.scale;
  }

  /** `contentAlpha` is how much of everything but the sky shows */
  getStage(contentAlpha = 1): Stage {
    const {
      minX, maxX, minY, maxY,
    } = this.screen;

    return {
      width: maxX - minX,
      height: maxY - minY,
      originX: -minX,
      originY: maxY,
      haloHeight: this.haloHeight,
      copyTop: this.copyTop,
      copyScale: this.numberScale,
      contentAlpha,
    };
  }
}

/** A moment of a page, in seconds from its start, and how far its movements have come by then */
export class GlassMoment {
  /**
   * `skyTime` is that of the stars and the snow, in seconds too, which go on from page to page. `turn` is how far the
   * artwork is turned to the side, in degrees.
   */
  constructor(readonly time: number, readonly skyTime = time, readonly turn = 0) {}

  /**
   * The seconds of a slow and even turn that comes to where it looks best at `REST_TIME`, when they are 0. It sways
   * around that place from then on.
   */
  getDrift() {
    const time = this.time - REST_TIME;

    return time < 0 ? time : 2 * Math.sin(time / 2);
  }

  /** From 0 at `start` to 1 after `duration`, slowing down toward the end */
  getProgress(start: number, duration: number) {
    return 1 - (1 - clamp((this.time - start) / duration, 0, 1)) ** 3;
  }

  /** From 0 at `start` past 1 and back to rest at it, in about 0.7 s */
  spring(start: number) {
    const elapsed = this.time - start;
    if (elapsed <= 0) return 0;
    if (elapsed >= 1.5) return 1;

    return 1 - Math.exp(-6.5 * elapsed) * (Math.cos(9 * elapsed) + 0.72 * Math.sin(9 * elapsed));
  }

  /** From -1 to 1 and back over `period` seconds */
  sway(period: number, phase = 0) {
    return Math.sin(2 * Math.PI * (this.time / period + phase));
  }
}

/** From 1 to rest at 0 in the seconds `elapsed`, passing it every half of `period` */
export function settle(elapsed: number, period: number, damping: number) {
  const time = Math.max(0, elapsed);

  return Math.exp(-damping * time) * Math.cos(2 * Math.PI * time / period);
}

/** Stars and snow that falls slowly at three depths, behind the artwork */
export function addBackdrop(
  frame: GlassFrame, { skyTime: time }: GlassMoment, screen: ScreenArea, starOpacity = 1,
) {
  const sky = new Sky(screen);
  const stars = Array.from({ length: STAR_COUNT }, (_, seed) => seed).flatMap((seed): GlassLight[] => {
    const height = 0.72 * getRandom(seed, 2);
    if (height >= STAR_REACH) return [];

    return [{
      kind: 'dot',
      position: sky.getPlace(sky.minX + getRandom(seed, 1) * sky.width, sky.maxY - height * sky.height, -200),
      size: (2.4 + 1.6 * getRandom(seed, 4)) * sky.scale,
      opacity: starOpacity * (0.33 + 0.56 * (0.5 + 0.5 * Math.sin(time * (0.8 + getRandom(seed, 3)) + seed * 2.4))),
    }];
  });
  const snow = Array.from({ length: SNOW_COUNT }, (_, index): GlassLight => {
    const depth = (index % 3) / 2;

    return {
      kind: 'dot',
      position: getFlakePlace(index + 100, 16 + 30 * depth, -150, time, sky),
      size: (4 + 5 * depth) * sky.scale,
      opacity: 0.22 + 0.33 * depth,
    };
  });
  const flakes = Array.from({ length: FLAKE_COUNT }, (_, index): GlassLight => {
    const seed = index + 300;
    const side = index % 2 === 0 ? 1 : -1;

    return {
      kind: 'flake',
      position: getFlakePlace(seed, 15 + 14 * getRandom(seed, 5), -150, time, sky),
      size: (11 + 8 * getRandom(seed, 4)) * sky.scale,
      opacity: 0.62 + 0.30 * getRandom(seed, 6),
      turn: 2 * Math.PI * getRandom(seed, 7) + side * 0.4 * time,
      time: 2 * Math.PI * getRandom(seed, 8) + side * (0.9 + 1.1 * getRandom(seed, 9)) * time,
      shape: Math.PI * getRandom(seed, 10) + 0.15 * time,
    };
  });
  frame.addLights(...stars, ...snow, ...flakes);
}

/** A few large flakes out of focus, falling close to the viewer in front of the artwork */
export function addSnowfall(frame: GlassFrame, { skyTime }: GlassMoment, screen: ScreenArea) {
  const sky = new Sky(screen);
  frame.addLights(...Array.from({ length: NEAR_COUNT }, (_, index): GlassLight => {
    const seed = index + 200;

    return {
      kind: 'dot',
      position: getFlakePlace(seed, 62 + 26 * getRandom(seed, 5), 160, skyTime, sky),
      size: (8 + 6 * getRandom(seed, 4)) * sky.scale,
      opacity: 0.55,
    };
  }));
}

/**
 * The room of the stars and the snow, in points of its own around the middle of the screen. It is laid out by the
 * screen alone, so that one sky stands behind all pages, however large and high their boards are.
 */
class Sky {
  /** Points of the board in a point of the sky */
  readonly scale: number;
  readonly width: number;
  readonly height: number;
  readonly minX: number;
  readonly maxY: number;

  constructor(private readonly screen: ScreenArea) {
    const width = screen.maxX - screen.minX;
    const height = screen.maxY - screen.minY;
    this.scale = Math.min(width / SKY_WIDTH, height / SKY_HEIGHT);
    this.width = width / this.scale;
    this.height = height / this.scale;
    this.minX = -this.width / 2;
    this.maxY = this.height / 2;
  }

  /** Where on the board something `depth` toward the viewer is seen at a point of the sky */
  getPlace(x: number, y: number, depth: number): Vec3 {
    const {
      minX, maxX, minY, maxY,
    } = this.screen;
    const closeness = 1 - depth / EYE_DISTANCE;

    return [
      ((minX + maxX) / 2 + this.scale * x) * closeness, ((minY + maxY) / 2 + this.scale * y) * closeness, depth,
    ];
  }
}

function getFlakePlace(seed: number, speed: number, depth: number, time: number, sky: Sky) {
  const travel = sky.height + 60;
  const fall = (getRandom(seed, 1) * travel + time * speed) % travel;
  const drift = 14 * Math.sin(time * (0.4 + 0.5 * getRandom(seed, 3)) + seed);

  return sky.getPlace(sky.minX + getRandom(seed, 2) * sky.width + drift, sky.maxY + 30 - fall, depth);
}

/** A number from 0 to 1 that is always the same for the same seed */
function getRandom(seed: number, salt: number) {
  const value = Math.sin(seed * 12.9898 + salt * 78.233) * 43758.5453;

  return value - Math.floor(value);
}
