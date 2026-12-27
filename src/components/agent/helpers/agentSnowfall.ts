/**
 * Snow falling behind the messages of a chat the user asked to "let it snow", as on iOS and Android.
 *
 * The snow the user's phrase brings begins at the top: a few flakes come in first, more follow, and once the slowest
 * has fallen across the screen the snow falls as it does from then on. The snow of a chat that opens is already
 * falling and fades in. When the snow stops, no more flakes come in, those in sight fall out at the bottom, and the slow
 * few still on the screen after `FALL_OUT_S` fade away over `LAST_FLAKES_FADE_S`. Snow that begins again while the
 * stopped snow falls out comes in beside it.
 *
 * Each flake's place is a function of the snow's time, so the snow can be drawn at any moment, as often as it shows.
 * Sizes and speeds are in CSS pixels and seconds.
 */

import { timingFunctions } from '../../../util/animation';
import { clamp, lerp, smoothStep } from '../../../util/math';
import { sample } from '../../../util/random';
import { getShare } from './agentMotion';

type FlakeStyle =
  /** A soft dot swaying from side to side */
  | 'swaying'
  /** A soft dot circling as it falls, as if caught in an eddy */
  | 'spiraling'
  /** A crystal turning flat to the screen */
  | 'spinning'
  /** A crystal turning over in the air, so it narrows and widens again */
  | 'tumbling';

/** Six arms with twigs, a hexagon with spokes, feathered arms, or forked arms with short ones between them */
type CrystalShape = 'dendrite' | 'plate' | 'fern' | 'star';

/** Periods and phases are in seconds and in parts of a period */
interface Flake {
  /** 0 is the farthest flake, the smallest, faintest and slowest; 1 the nearest */
  depth: number;
  style: FlakeStyle;
  shape: CrystalShape;
  x: number;
  fallPhase: number;
  swayPhase: number;
  swayHalfPeriod: number;
  driftPhase: number;
  driftHalfPeriod: number;
  /** Negative for a flake that turns counterclockwise */
  spinDuration: number;
  tumbleDuration: number;
  /**
   * The points of the flake's own loop of wandering, each an across and an along from -1 to 1, so that it hurries,
   * lingers and veers on its way down as if in eddies of air, unlike the flakes around it
   */
  wanderPoints: number[];
  wanderDuration: number;
  wanderPhase: number;
  /**
   * A random value from 0 to 1. A flake that would first come in within `THICKENING_S` waits one more fall when this
   * value is at least its share of that time.
   */
  entryChance: number;
}

/** A flake's way down the snow as laid out */
interface Track {
  flake: Flake;
  size: number;
  fallSpeed: number;
  swayAmplitude: number;
  spiralRadius: number;
  driftAmplitude: number;
  wanderAcross: number;
  wanderAlong: number;
  /** Past the top and bottom by as far as the flake circles and wanders along its fall, so it comes in and goes out */
  fallMargin: number;
  fallDuration: number;
  /** Past either edge by as far as the flake swings, so it wraps around out of sight */
  minX: number;
  span: number;
  /**
   * When a fall of the flake from above the top begins, from which its later falls follow: its first one, before the
   * snow began for snow already falling, or the one in progress as a taller screen lengthens its falls
   */
  fallStart: number;
  /** When the flake's last fall ends, once the snow has stopped */
  fallEnd: number;
  /** When the snow dropped the flake, as the screen narrowed, so it fades away */
  dropTime?: number;
  // The place the frame shows the flake in, and how it turns and fades there
  isShown: boolean;
  x: number;
  y: number;
  angle: number;
  scaleX: number;
  fade: number;
}

interface Fall {
  tracks: Track[];
  droppedTracks: Track[];
  shouldFallIn: boolean;
  /**
   * When the snow began, which its fall in at the top or its fade-in counts from, as do the sway, drift, wandering and
   * turns of every flake, those the snow adds later included
   */
  startTime: number;
  /** When the snow stopped, after which it adds no flakes while those in sight fall out */
  stopTime?: number;
  /** When the few flakes still falling begin to fade away */
  fadeTime?: number;
  /** When the last flake is gone */
  endTime?: number;
}

export interface AgentSnowfallImages {
  dot: CanvasImageSource;
  crystals: Record<CrystalShape, CanvasImageSource>;
  /** The opacity of the theme's color, which the images are drawn opaque in */
  opacity: number;
}

/** A canvas the snow is drawn on, at `offsetX` and `offsetY` from the snow's top left corner, in CSS pixels */
export interface AgentSnowfallTarget {
  context: CanvasRenderingContext2D;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  pixelRatio: number;
}

const AREA_PER_FLAKE = 5000;
const MIN_FLAKES = 24;
const MAX_FLAKES = 120;
// How long the snow takes to thicken to its full fall at the top as it begins
const THICKENING_S = 2;
// How long the flakes of the snow that stops fall on before the few still on the screen fade, by when most have fallen
// out
const FALL_OUT_S = 9;
// How long those last flakes take to fade away, slowly, so they seem to melt
const LAST_FLAKES_FADE_S = 4;
const FADE_IN_S = 0.3;
// How long a flake the snow drops for a narrower screen takes to fade away
const DROPPED_FLAKE_FADE_S = 0.3;
// How far a flake wanders past the farthest point of its loop: the curve through the points goes up to a third of their
// reach beyond them
const WANDER_REACH = 4 / 3;
const WANDER_POINTS = 7;
// A spiraling flake circles faster than a swaying one sways
const SPIRAL_PERIOD_SHARE = 0.6;
// A spiraling flake circles less far along its fall than across it
const SPIRAL_ALONG_SHARE = 0.8;
const QUARTER_TURN = 0.25;
const CRYSTAL_SHAPES: CrystalShape[] = ['dendrite', 'plate', 'fern', 'star'];
// Most flakes are far away and small, as a few big ones pass close by: a random value to this power is a flake's depth
const DEPTH_SKEW = 1.7;
// Half the flakes nearer than this are crystals, and the rest are soft dots, a few of them spiraling
const CRYSTAL_MIN_DEPTH = 0.62;
const CRYSTAL_CHANCE = 0.5;
const SPIRALING_CHANCE = 0.3;
// The ranges a flake's look and motion take, from the farthest flake's to the nearest's, in pixels and seconds
const DOT_SIZE = [3, 9] as const;
const CRYSTAL_SIZE = [10, 18] as const;
const FALL_SPEED = [24, 70] as const;
const SWAY_AMPLITUDE = [4, 16] as const;
const SPIRAL_RADIUS = [8, 18] as const;
const DRIFT_AMPLITUDE = [10, 36] as const;
const WANDER_ACROSS = [5, 14] as const;
const WANDER_ALONG = [2, 9] as const;
const FLAKE_OPACITY = [0.55, 0.95] as const;
// The ranges the periods of a flake's motion are picked from at random
const SWAY_HALF_PERIOD = [1.4, 2.6] as const;
const DRIFT_HALF_PERIOD = [9, 17] as const;
const SPIN_DURATION = [7, 14] as const;
const TUMBLE_DURATION = [2.6, 4.2] as const;
const WANDER_DURATION = [6, 10] as const;
// The flakes' color and its opacity: dimmed on the dark background, where white flakes would be as bright as the
// messages' text
const LIGHT_COLOR = [143, 179, 230, 1] as const;
const DARK_COLOR = [179, 194, 219, 0.6] as const;
const DOT_SIDE = 16;
// The dot's opacity halfway out
const DOT_MIDDLE_OPACITY = 0.85;
const DOT_MIDDLE_STOP = 0.45;
const CRYSTAL_SIDE = 32;
const CRYSTAL_LINE = 1.8;
// The crystal's arms end this far inside its image, so their round caps are not cut off
const CRYSTAL_INSET = 1.5;
const CRYSTAL_RADIUS = CRYSTAL_SIDE / 2 - CRYSTAL_INSET;
const FERN_CENTER = 4.8;
// The twigs of each crystal's arms, in pairs of how far along the arm a pair grows and how long it is, in parts of the
// arm's length, and the angle they point outward at
const DENDRITE_TWIGS = [0.45, 0.3, 0.7, 0.22];
const PLATE_TWIGS = [0.78, 0.18];
const FERN_TWIGS = [0.32, 0.2, 0.52, 0.24, 0.72, 0.18];
const STAR_TWIGS = [1, 0.22];
const DENDRITE_TWIG_ANGLE = Math.PI / 3;
const PLATE_TWIG_ANGLE = Math.PI / 4;
const FERN_TWIG_ANGLE = Math.PI / 4;
const STAR_TWIG_ANGLE = Math.PI / 5;
// The plate's hexagon, and the star's long and short arms, in parts of the crystal's radius
const PLATE_SHARE = 0.4;
const STAR_LONG_ARM_SHARE = 0.82;
const STAR_SHORT_ARM_SHARE = 0.42;
const CRYSTAL_ARMS = 6;
// The twigs of a pair grow to the left and to the right of their arm
const TWIG_SIDES = [-1, 1];

export interface AgentSnowfall {
  /** Begins snow that falls in at the top when `shouldFallIn`, or snow already falling, which fades in */
  start: (time: number, shouldFallIn: boolean) => void;
  /** Stops the snow: no more flakes come in, and those in sight fall out and fade away */
  stop: (time: number) => void;
  /**
   * Lays the snow out on a screen of the new size, every flake falling on where it is. As the screen gets wider or
   * narrower, only the flakes the new width needs are added or dropped. The snow keeps the tallest height it has had,
   * so a lower screen, as when a phone's keyboard opens, only hides its bottom, and a taller one lets the flakes fall
   * on to the new bottom.
   */
  resize: (width: number, height: number, time: number) => void;
  /** Works out where the flakes are at `time` and lets go of the snow that has fallen out. False once none is left. */
  update: (time: number) => boolean;
  /** Draws the flakes as `update` placed them, those that show on `target` */
  draw: (target: AgentSnowfallTarget, images: AgentSnowfallImages, time: number) => void;
}

export function createAgentSnowfall(): AgentSnowfall {
  let falls: Fall[] = [];
  let width = 0;
  // The tallest height the screen has had, which the snow is laid out on
  let height = 0;

  return {
    start(time, shouldFallIn) {
      const fall: Fall = {
        tracks: [], droppedTracks: [], shouldFallIn, startTime: time,
      };
      falls.push(fall);
      buildTracks(fall, time);
    },

    stop(time) {
      falls.forEach((fall) => {
        if (fall.stopTime !== undefined) return;

        fall.stopTime = time;
        fall.droppedTracks = [];
        fall.tracks = fall.tracks.filter((track) => {
          placeFlake(track, fall.startTime, time);
          if (!getIsInSight(track, height)) return false;
          track.fallEnd = getFallEnd(track, time);
          return true;
        });
        setFallEnd(fall);
      });
    },

    resize(newWidth, newHeight, time) {
      // A screen that is not laid out, as one hidden under another, keeps the snow as it was
      if (!newWidth || !newHeight || (newWidth === width && newHeight <= height)) return;

      const isTaller = newHeight > height;
      width = newWidth;
      height = Math.max(height, newHeight);
      falls.forEach((fall) => {
        if (!fall.tracks.length) {
          buildTracks(fall, time);
          return;
        }
        if (isTaller) extendTracks(fall, time);
        resizeTracks(fall, time);
      });
    },

    update(time) {
      falls = falls.filter((fall) => fall.endTime === undefined || time < fall.endTime);
      falls.forEach((fall) => {
        fall.tracks.forEach((track) => placeFlake(track, fall.startTime, time));
        fall.droppedTracks.forEach((track) => placeFlake(track, fall.startTime, time));
        fall.droppedTracks = fall.droppedTracks.filter(({ fade }) => fade > 0);
      });
      return falls.length > 0;
    },

    draw(target, images, time) {
      const { context } = target;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, context.canvas.width, context.canvas.height);
      falls.forEach((fall) => {
        const fallOpacity = getFallOpacity(fall, time) * images.opacity;
        if (fallOpacity <= 0) return;

        fall.tracks.forEach((track) => drawFlake(target, images, track, fallOpacity));
        fall.droppedTracks.forEach((track) => drawFlake(target, images, track, fallOpacity));
      });
      context.globalAlpha = 1;
      context.setTransform(1, 0, 0, 1, 0, 0);
    },
  };

  function buildTracks(fall: Fall, time: number) {
    if (fall.stopTime !== undefined || !width || !height) return;

    const entryStart = fall.shouldFallIn ? fall.startTime : undefined;
    fall.tracks = Array.from(
      { length: getFlakeCount() },
      () => makeTrack(makeFlake(), fall.startTime, time, entryStart),
    );
  }

  // The screen got taller: each flake keeps its place and falls on to the new bottom, where the stopped snow falls out
  function extendTracks(fall: Fall, time: number) {
    [...fall.tracks, ...fall.droppedTracks].forEach((track) => {
      if (time >= track.fallEnd) return;

      // The fall in progress goes on from where the flake is
      if (time >= track.fallStart) track.fallStart = time - ((time - track.fallStart) % track.fallDuration);
      track.fallDuration = getFallDuration(track.fallMargin, track.fallSpeed);
      if (fall.stopTime !== undefined) track.fallEnd = getFallEnd(track, time);
    });
    if (fall.stopTime !== undefined) setFallEnd(fall);
  }

  // A dropped flake fades away quickly, and a new one waits above the top until it comes in
  function resizeTracks(fall: Fall, time: number) {
    const count = fall.stopTime !== undefined ? fall.tracks.length : getFlakeCount();
    fall.tracks.forEach((track) => {
      track.span = width - 2 * track.minX;
    });
    while (fall.tracks.length > count) {
      const track = fall.tracks.pop()!;
      track.dropTime = time;
      fall.droppedTracks.push(track);
    }
    while (fall.tracks.length < count) {
      fall.tracks.push(makeTrack(makeFlake(), fall.startTime, time, time));
    }
  }

  function getFlakeCount() {
    return clamp(Math.floor((width * height) / AREA_PER_FLAKE), MIN_FLAKES, MAX_FLAKES);
  }

  function getFallDuration(fallMargin: number, fallSpeed: number) {
    return (height + 2 * fallMargin) / fallSpeed;
  }

  /**
   * `entryStart` is when the flake begins its wait above the top, as the snow begins, or nothing for snow that falls as
   * if it had fallen since long before `startTime`
   */
  function makeTrack(flake: Flake, startTime: number, time: number, entryStart?: number): Track {
    const { depth } = flake;
    const size = pickByDepth(getIsCrystal(flake.style) ? CRYSTAL_SIZE : DOT_SIZE, depth);
    const fallSpeed = pickByDepth(FALL_SPEED, depth);
    const swayAmplitude = pickByDepth(SWAY_AMPLITUDE, depth);
    const spiralRadius = pickByDepth(SPIRAL_RADIUS, depth);
    const driftAmplitude = pickByDepth(DRIFT_AMPLITUDE, depth);
    const wanderAcross = pickByDepth(WANDER_ACROSS, depth);
    const wanderAlong = pickByDepth(WANDER_ALONG, depth);
    const spiralMargin = flake.style === 'spiraling' ? spiralRadius * SPIRAL_ALONG_SHARE : 0;
    const fallMargin = size + spiralMargin + wanderAlong * WANDER_REACH;
    const fallDuration = getFallDuration(fallMargin, fallSpeed);
    const reach = driftAmplitude + Math.max(swayAmplitude, spiralRadius) + wanderAcross * WANDER_REACH;
    const minX = -(reach + size);
    const track: Track = {
      flake,
      size,
      fallSpeed,
      swayAmplitude,
      spiralRadius,
      driftAmplitude,
      wanderAcross,
      wanderAlong,
      fallMargin,
      fallDuration,
      minX,
      span: width - 2 * minX,
      fallStart: entryStart === undefined
        ? startTime - flake.fallPhase * fallDuration
        : entryStart + getEntryDelay(flake, fallDuration),
      fallEnd: Infinity,
      isShown: false,
      x: 0,
      y: 0,
      angle: 0,
      scaleX: 1,
      fade: 1,
    };
    placeFlake(track, startTime, time);
    return track;
  }
}

// Works out where the frame at `time` shows the flake of the snow that began at `startTime`
function placeFlake(track: Track, startTime: number, time: number) {
  const { flake } = track;
  const fallen = time - track.fallStart;
  track.fade = track.dropTime === undefined ? 1 : 1 - (time - track.dropTime) / DROPPED_FLAKE_FADE_S;
  if (fallen < 0 || time >= track.fallEnd || track.fade <= 0) {
    track.isShown = false;
    return;
  }

  // The sway, drift, wandering and turns count from when the snow began, not from the fall, so they go on unbroken as a
  // taller screen lengthens the fall
  const snowTime = time - startTime;
  let x = track.minX + flake.x * track.span;
  let y = -track.fallMargin + (fallen % track.fallDuration) * track.fallSpeed;
  // A quick sway on a slow drift, with periods unlike the fall's, so a flake takes a new line every time it falls again
  if (flake.style === 'spiraling') {
    // A swing across and one along the fall a quarter turn later make a loop
    const halfPeriod = flake.swayHalfPeriod * SPIRAL_PERIOD_SHARE;
    x += computeSwing(snowTime, track.spiralRadius, halfPeriod, flake.swayPhase);
    y += computeSwing(snowTime, track.spiralRadius * SPIRAL_ALONG_SHARE, halfPeriod, flake.swayPhase + QUARTER_TURN);
  } else {
    x += computeSwing(snowTime, track.swayAmplitude, flake.swayHalfPeriod, flake.swayPhase);
  }
  x += computeSwing(snowTime, track.driftAmplitude, flake.driftHalfPeriod, flake.driftPhase);
  const wanderShare = (snowTime / flake.wanderDuration + flake.wanderPhase) % 1;
  x += computeWander(flake.wanderPoints, wanderShare, 0) * track.wanderAcross;
  y += computeWander(flake.wanderPoints, wanderShare, 1) * track.wanderAlong;
  track.x = x;
  track.y = y;
  track.angle = getIsCrystal(flake.style)
    ? Math.sign(flake.spinDuration) * 2 * Math.PI * ((snowTime / Math.abs(flake.spinDuration) + flake.fallPhase) % 1)
    : 0;
  track.scaleX = flake.style === 'tumbling'
    ? Math.cos(2 * Math.PI * (snowTime / flake.tumbleDuration + flake.swayPhase))
    : 1;
  track.isShown = true;
}

// Draws the flake where it shows on `target`, its opacity multiplied by `fallOpacity`
function drawFlake(target: AgentSnowfallTarget, images: AgentSnowfallImages, track: Track, fallOpacity: number) {
  if (!track.isShown) return;

  const {
    context, offsetX, offsetY, width, height, pixelRatio,
  } = target;
  const x = track.x - offsetX;
  const y = track.y - offsetY;
  const half = track.size / 2;
  if (y + half < 0 || y - half > height || x + half < 0 || x - half > width) return;

  const opacity = fallOpacity * getFlakeOpacity(track.flake) * track.fade;
  if (opacity <= 0) return;

  const image = getIsCrystal(track.flake.style) ? images.crystals[track.flake.shape] : images.dot;
  const cosine = Math.cos(track.angle) * pixelRatio;
  const sine = Math.sin(track.angle) * pixelRatio;
  context.globalAlpha = Math.min(1, opacity);
  context.setTransform(cosine * track.scaleX, sine * track.scaleX, -sine, cosine, x * pixelRatio, y * pixelRatio);
  context.drawImage(image, -half, -half, track.size, track.size);
}

/** The flakes' images, in the theme's color drawn opaque, so that crossing strokes do not add up their opacity */
export function renderAgentSnowfallImages(isDark: boolean, pixelRatio: number): AgentSnowfallImages {
  const [red, green, blue, opacity] = isDark ? DARK_COLOR : LIGHT_COLOR;
  const color = `rgb(${red}, ${green}, ${blue})`;
  return {
    dot: renderDot(red, green, blue, pixelRatio),
    crystals: {
      dendrite: renderCrystal('dendrite', color, pixelRatio),
      plate: renderCrystal('plate', color, pixelRatio),
      fern: renderCrystal('fern', color, pixelRatio),
      star: renderCrystal('star', color, pixelRatio),
    },
    opacity,
  };
}

/** A soft round flake, dense in the middle and fading out to its edge */
function renderDot(red: number, green: number, blue: number, pixelRatio: number) {
  const side = Math.ceil(DOT_SIDE * pixelRatio);
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;
  const context = canvas.getContext('2d')!;
  const center = side / 2;
  const gradient = context.createRadialGradient(center, center, 0, center, center, center);
  gradient.addColorStop(0, `rgba(${red}, ${green}, ${blue}, 1)`);
  gradient.addColorStop(DOT_MIDDLE_STOP, `rgba(${red}, ${green}, ${blue}, ${DOT_MIDDLE_OPACITY})`);
  gradient.addColorStop(1, `rgba(${red}, ${green}, ${blue}, 0)`);
  context.fillStyle = gradient;
  context.beginPath();
  context.arc(center, center, center, 0, 2 * Math.PI);
  context.fill();
  return canvas;
}

function renderCrystal(shape: CrystalShape, color: string, pixelRatio: number) {
  const side = Math.ceil(CRYSTAL_SIDE * pixelRatio);
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;
  const context = canvas.getContext('2d')!;
  context.translate(side / 2, side / 2);
  context.scale(pixelRatio, pixelRatio);
  context.strokeStyle = color;
  context.fillStyle = color;
  context.lineWidth = CRYSTAL_LINE;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  switch (shape) {
    case 'dendrite':
      drawArms(context, 0, CRYSTAL_RADIUS, DENDRITE_TWIGS, DENDRITE_TWIG_ANGLE);
      break;
    case 'plate': {
      const plateRadius = CRYSTAL_RADIUS * PLATE_SHARE;
      context.beginPath();
      for (let corner = 0; corner < CRYSTAL_ARMS; corner++) {
        const angle = (corner * 2 * Math.PI) / CRYSTAL_ARMS - Math.PI / 2;
        context.lineTo(plateRadius * Math.cos(angle), plateRadius * Math.sin(angle));
      }
      context.closePath();
      context.stroke();
      drawArms(context, plateRadius, CRYSTAL_RADIUS, PLATE_TWIGS, PLATE_TWIG_ANGLE);
      break;
    }
    case 'fern':
      drawArms(context, 0, CRYSTAL_RADIUS, FERN_TWIGS, FERN_TWIG_ANGLE);
      context.beginPath();
      context.arc(0, 0, FERN_CENTER / 2, 0, 2 * Math.PI);
      context.fill();
      break;
    case 'star':
      drawArms(context, 0, CRYSTAL_RADIUS * STAR_LONG_ARM_SHARE, STAR_TWIGS, STAR_TWIG_ANGLE);
      // The short arms stand between the long ones
      context.rotate(Math.PI / CRYSTAL_ARMS);
      drawArms(context, 0, CRYSTAL_RADIUS * STAR_SHORT_ARM_SHARE, [], 0);
      break;
  }
  return canvas;
}

/**
 * The arms from `start` out to `length`, each with pairs of twigs: `twigs` holds, for each pair, how far along the arm it
 * grows and how long it is, in parts of the arm's length, and the twigs point outward at `twigAngle` from it
 */
function drawArms(
  context: CanvasRenderingContext2D, start: number, length: number, twigs: number[], twigAngle: number,
) {
  const twigSin = Math.sin(twigAngle);
  const twigCos = Math.cos(twigAngle);
  for (let arm = 0; arm < CRYSTAL_ARMS; arm++) {
    context.save();
    context.rotate((arm * 2 * Math.PI) / CRYSTAL_ARMS);
    context.beginPath();
    context.moveTo(0, -start);
    context.lineTo(0, -length);
    for (let index = 0; index < twigs.length; index += 2) {
      const baseY = -length * twigs[index];
      const twigLength = length * twigs[index + 1];
      TWIG_SIDES.forEach((side) => {
        context.moveTo(0, baseY);
        context.lineTo(side * twigLength * twigSin, baseY - twigLength * twigCos);
      });
    }
    context.stroke();
    context.restore();
  }
}

function makeFlake(): Flake {
  const depth = Math.random() ** DEPTH_SKEW;
  let style: FlakeStyle;
  if (depth > CRYSTAL_MIN_DEPTH && Math.random() < CRYSTAL_CHANCE) {
    style = getIsHeads() ? 'tumbling' : 'spinning';
  } else {
    style = Math.random() < SPIRALING_CHANCE ? 'spiraling' : 'swaying';
  }
  return {
    depth,
    style,
    shape: sample(CRYSTAL_SHAPES),
    x: Math.random(),
    fallPhase: Math.random(),
    swayPhase: Math.random(),
    swayHalfPeriod: pickRandom(SWAY_HALF_PERIOD),
    driftPhase: Math.random(),
    driftHalfPeriod: pickRandom(DRIFT_HALF_PERIOD),
    spinDuration: pickRandom(SPIN_DURATION) * (getIsHeads() ? 1 : -1),
    tumbleDuration: pickRandom(TUMBLE_DURATION),
    wanderPoints: Array.from({ length: WANDER_POINTS * 2 }, () => lerp(-1, 1, Math.random())),
    wanderDuration: pickRandom(WANDER_DURATION),
    wanderPhase: Math.random(),
    entryChance: Math.random(),
  };
}

function pickRandom([from, to]: readonly [number, number]) {
  return lerp(from, to, Math.random());
}

function pickByDepth([farthest, nearest]: readonly [number, number], depth: number) {
  return lerp(farthest, nearest, depth);
}

function getIsHeads() {
  return Math.random() < 0.5;
}

function getIsCrystal(style: FlakeStyle) {
  return style === 'spinning' || style === 'tumbling';
}

function getFlakeOpacity(flake: Flake) {
  return pickByDepth(FLAKE_OPACITY, flake.depth);
}

/** Whether the flake has come in and is in sight, as of the last placing */
function getIsInSight(track: Track, height: number) {
  return track.isShown && track.y + track.size / 2 > 0 && track.y - track.size / 2 < height;
}

/** When the fall in progress at `time` ends */
function getFallEnd(track: Track, time: number) {
  return track.fallStart + (Math.floor((time - track.fallStart) / track.fallDuration) + 1) * track.fallDuration;
}

/**
 * When the stopped snow ends: once its last flake has fallen out, or, if some fall on for longer than `FALL_OUT_S`
 * after the stop, once those have faded away
 */
function setFallEnd(fall: Fall) {
  const stopTime = fall.stopTime!;
  const end = Math.max(stopTime, ...fall.tracks.map(({ fallEnd }) => fallEnd));
  if (end - stopTime > FALL_OUT_S) {
    fall.fadeTime = stopTime + FALL_OUT_S;
    fall.endTime = fall.fadeTime + LAST_FLAKES_FADE_S;
  } else {
    fall.fadeTime = undefined;
    fall.endTime = end;
  }
}

/**
 * How long after the snow begins `flake` first comes in at the top: when it would come in again had the snow been
 * falling all along, so that the snow falls as always once the flake's first fall is over. Of the flakes that would
 * come in while the snow thickens, fewer come in the earlier they would, and the rest wait one fall more.
 */
function getEntryDelay(flake: Flake, fallDuration: number) {
  const delay = (1 - flake.fallPhase) * fallDuration;
  if (delay >= THICKENING_S || flake.entryChance < delay / THICKENING_S) return delay;
  return delay + fallDuration;
}

/** How much of the snow shows at `time`: fading in when it shows already falling, and away as it ends */
function getFallOpacity(fall: Fall, time: number) {
  if (fall.fadeTime !== undefined && time > fall.fadeTime) {
    return 1 - timingFunctions.easeInOut(getShare(time, fall.fadeTime, fall.fadeTime + LAST_FLAKES_FADE_S));
  }
  if (!fall.shouldFallIn && time - fall.startTime < FADE_IN_S) {
    return timingFunctions.easeOutQuad(getShare(time, fall.startTime, fall.startTime + FADE_IN_S));
  }
  return 1;
}

/**
 * A swing from -`amplitude` to `amplitude` and back, over twice `halfPeriod` seconds, eased at both ends, at `time`
 * seconds and `phase` parts of the way through it
 */
function computeSwing(time: number, amplitude: number, halfPeriod: number, phase: number) {
  const cycle = (time / (2 * halfPeriod) + phase) % 1;
  const share = cycle < 0.5 ? cycle * 2 : 2 - cycle * 2;
  return amplitude * (2 * smoothStep(0, 1, share) - 1);
}

/**
 * The across (`axis` 0) or along (`axis` 1) place, at `share` of the way around the loop, on a smooth closed curve
 * through the flake's wander `points`: each stretch between two of them takes as long, so the flake moves faster along
 * the longer ones
 */
function computeWander(points: number[], share: number, axis: 0 | 1) {
  const place = share * WANDER_POINTS;
  const index = clamp(Math.floor(place), 0, WANDER_POINTS - 1);
  const progress = place - index;
  function getPoint(offset: number) {
    return points[((index + offset + WANDER_POINTS) % WANDER_POINTS) * 2 + axis];
  }
  // A Catmull-Rom curve, which turns smoothly at every point, the one where the loop closes included
  const previous = getPoint(-1);
  const from = getPoint(0);
  const to = getPoint(1);
  const next = getPoint(2);
  const square = progress * progress;
  const quadratic = (2 * previous - 5 * from + 4 * to - next) * square;
  const cubic = (3 * from - previous - 3 * to + next) * square * progress;
  return 0.5 * (2 * from + (to - previous) * progress + quadratic + cubic);
}
