/*
 * Physics and lights of the New Year garland over the card, in units of a card 378 wide with `y` pointing down.
 * The iOS (`GarlandSimulation.swift`) and Android (`GarlandSimulation.kt`) apps port this file.
 */

import { clamp, isBetween, lerp } from '../../../util/math';
import { random, sample } from '../../../util/random';
import { type Point, spring } from '../../../util/spring';
import { addGarlandTear, getGarlandDamage } from './garlandDamage';

export type GarlandFeedback = 'toggle' | 'mode' | 'snap' | 'clink' | 'break' | 'tear';

export enum GarlandMode {
  Steady,
  Wave,
  Chase,
  Twinkle,
  Breathe,
  Alternate,
  Flash,
  Rainbow,
  Warm,
}

export const GARLAND_CARD_WIDTH = 378;
export const BULB_COUNT = 13;
// The bulbs and the box are drawn at this share of their sprites' size, which is in units of the bulb sprite
export const BULB_SCALE = 0.84;
// In the bulb sprite's units
export const SOCKET_LENGTH = 5.5;
// Sprite order: yellow, red, lime, cyan, purple, warm white
export const PALETTE_SIZE = 6;
export const LIGHT_COLORS = [
  [1, 0.62, 0.1], [1, 0.06, 0.08], [0.45, 1, 0.05], [0.05, 0.72, 1], [0.66, 0.2, 1], [1, 0.8, 0.45],
];
export const BOX_X = 16;
export const BOX_Y = 11;
export const BOX_ANGLE = 4 * Math.PI / 180;

const BULB_RADIUS = 7.2 * BULB_SCALE;
const BULB_GLASS_LENGTH = 20 * BULB_SCALE;
const BULB_BODY_LENGTH = SOCKET_LENGTH * BULB_SCALE + BULB_GLASS_LENGTH * 0.5;
const BULB_MIN_DISTANCE = BULB_RADIUS * 1.9;
// Even bulbs take red, lime and purple and odd ones yellow and cyan, as on a two-channel string, so in the alternate
// mode each color lights in one phase only
const BULB_COLORS = [1, 0, 2, 3, 4, 0, 1, 3, 2, 0, 4, 3, 1];
const RAINBOW_COLORS = [1, 0, 2, 3, 4];
const WARM_COLOR = 5;
const FIRST_SOCKET_X = 26;
const LAST_SOCKET_X = 352;
const SOCKET_X = Array.from(
  { length: BULB_COUNT }, (_, bulb) => lerp(FIRST_SOCKET_X, LAST_SOCKET_X, bulb / (BULB_COUNT - 1)),
);
const ROPE_ANCHORS = [[22, 9], [66.75, 1.5], [148.25, 1.5], [229.75, 1.5], [311.25, 1.5], [368, 7]];
const ROPE_SEGMENT = 4.6;
const ROPE_SAG = 3;
const SOFT_ANCHOR_WEIGHT = 0.3;
const SOFT_ANCHOR_PULL = 0.3;
const BULB_WEIGHT = 0.45;
const LINK_STIFFNESS = 1;
const BEND_STIFFNESS = 0.15;
const BEND_REST_SHARE = 0.975;
const MIN_DISTANCE = 1e-6;
const MIN_COLLISION_DISTANCE = 1e-4;

const GRAVITY = 1500;
const GRAVITY_TILT_BIAS = 0.3;
const GRAVITY_RATE = 10;
const INERTIA_SCALE = 60;
const INERTIA_DECAY = 6;
const INERTIA_RATE = 20;
const SHAKE_ACCELERATION = 14;
const SHAKE_FLICKER_CHANCE = 0.15;
const SHAKE_FLICKER_MIN = 0.08;
const SHAKE_FLICKER_MAX = 0.18;
const STEP = 1 / 120;
const MAX_STEPS_PER_FRAME = 5;
const MIN_FRAME_TIME = 1e-3;
const MAX_FRAME_TIME = 0.05;
const ITERATIONS = 12;
const ROPE_DAMPING = 0.993;
const BULB_DAMPING = 0.9955;
const MAX_SPEED = 5;
const MAX_GRAB_SPEED = 20;
const SETTLE_STEPS = 300;
const SETTLE_DAMPING = 0.95;

const TOUCH_RADIUS = 13;
const MOUSE_RADIUS = 7;
const HOVER_RADIUS = 3;
const HOVER_TIME = 0.25;
const HOVER_PUSH_SPEED = 140;
const FINGER_SPEED_SMOOTHING = 0.6;
const FINGER_REACH = 6;
const FINGER_BULB_REACH = BULB_RADIUS * 0.9;
const FINGER_WIRE_REACH = 1;
const FINGER_MAX_STEP = 6;
const FINGER_DRAG = 0.55;
const FINGER_BULB_FOLLOW = 0.09;
const FINGER_WIRE_FOLLOW = 0.035;
const FINGER_BULB_PUSH = 0.025;
const FINGER_WIRE_PUSH = 0.01;
const FINGER_CENTER_DISTANCE = 1e-3;
const MAX_PUSHED_SPEED = 2.6;
const CONTACT_DISTANCE = 7;
const CONTACT_RELEASE_DISTANCE = 11;
const CONTACT_NONE = 0;
const CONTACT_SWIPED = 1;
const CONTACT_PENDING = 2;
const SWIPE_THRESHOLD = 6;
const SWIPE_LEAVE_THRESHOLD = 3;
const BULB_HIT_DISTANCE = BULB_RADIUS + 11;
const WIRE_HIT_DISTANCE = 12;
const BOX_HIT_RADIUS_X = 30;
const BOX_HIT_RADIUS_Y = 24;
const BOX_HIT_PREFERENCE = 1.2;
const FIRST_BULB_HIT_RADIUS = BULB_RADIUS + 6;
const STRIP_MARGIN_X = 12;
const STRIP_MARGIN_TOP = 8;
const STRIP_MARGIN_BOTTOM = 10;
const GRAB_START_DISTANCE = 5;
const GRAB_SIDEWAYS_RATIO = 1.5;
const GRAB_SNAP_DISTANCE = 110;
const GRAB_PULL = 0.45;
const MOVE_DISTANCE = 7;
const TAP_TIME = 0.32;
const TAP_KICK = 0.7;
const START_KICK = 1.2;
const KICK_UP_BIAS = 0.7;
const KICK_VERTICAL_SHARE = 0.5;

const SWEEP_DELAY = 0.7;
const SWEEP_INTERVAL = 0.055;
const POWER_FLASH = 0.9;
const FLASH_DECAY = 7;
const FLASH_INTERVAL = 0.09;
const FLASH_CHANCE = 0.32;
const FLASH_LEVEL = 0.8;
const LIGHT_RISE_RATE = 26;
const LIGHT_FALL_RATE = 8;
const COLOR_RATE = 5;
const LOOSE_CONTACT_SPEED = 430;
const LOOSE_CONTACT_CHANCE = 0.05;
const LOOSE_FLICKER_MIN = 0.06;
const LOOSE_FLICKER_MAX = 0.16;
const FLICKER_DARK_CHANCE = 0.5;
const FLICKER_DARK_LEVEL = 0.08;
const CLINK_SPEED = 90;
const CLINK_INTERVAL = 0.09;
const SNAP_FLICKER = 0.25;
const MODE_FLICKER = 0.07;
const LED_FLASH_DECAY = 5;
const LED_LEVEL = 0.75;
const LED_PULSE = 0.2;
const LED_PULSE_SPEED = 3;
const LED_IDLE_LEVEL = 0.2;
const LED_RAINBOW_SPEED = 0.3;
const RAINBOW_SPEED = 0.11;
const TWINKLE_RATE_MIN = 1.4;
const TWINKLE_RATE_MAX = 3.8;
const SECOND_TWINKLE_RATE_MIN = 2.2;
const SECOND_TWINKLE_RATE_MAX = 5.2;

const WAVE_MIN = 0.08;
const WAVE_SPEED = 3.4;
const WAVE_STEP = 0.62;
const WAVE_SHARPNESS = 1.6;
const CHASE_SPEED = 6;
const CHASE_GROUP = 3;
const CHASE_OFF_LEVEL = 0.04;
const TWINKLE_MIN = 0.15;
const TWINKLE_SHARPNESS = 0.8;
const BREATHE_MIN = 0.06;
const BREATHE_SPEED = 1.6;
const ALTERNATE_MIN = 0.04;
const ALTERNATE_SPEED = 1.6;
const FLASH_OFF_LEVEL = 0.03;
const WARM_LEVEL = 0.93;
const WARM_FLICKER = 0.07;
const WARM_FLICKER_SPEED = 7.3;
const WARM_FLICKER_STEP = 2.1;
const WARM_SECOND_FLICKER_SPEED = 4.1;

const TILT_FREQUENCY = 32;
const TILT_SWING = 2;
const LIFT_FREQUENCY = 2 * Math.PI / 0.25;
const LIFT_MIN_TIME = 0.22;
const LIFT_HOLD_TIME = 0.12;
const FLEX_MAX = 0.08;
const FLEX_PER_SPEED = 0.0002;
const FLEX_FREQUENCY = 2 * Math.PI / 0.444;
const FLEX_DAMPING_RATIO = 0.56;
const SHIMMER_DEPTH = 0.03;
const SHIMMER_MIN_PERIOD = 1.7;
const SHIMMER_PERIOD_RANGE = 1.2;
const GOLDEN_RATIO_FRACTION = 0.618;
const GOLDEN_ANGLE = 2.399;

const SPARK_INTERVAL_MIN = 0.6;
const SPARK_INTERVAL_MAX = 2.2;
const SPARK_AT_PULLED_SHARE = 0.9;
const SPARK_COUNT_MIN = 6;
const SPARK_COUNT_MAX = 14;
const SPARK_SPEED_MIN = 60;
const SPARK_SPEED_MAX = 160;
const SPARK_LIFE_MIN = 0.25;
const SPARK_LIFE_MAX = 0.6;
const SPARK_UP_SHARE = 2 / 3;
const SPARK_GRAVITY = 400;
const SPARK_GLOW_RADIUS = 16;
const SPARK_GLOW_LIFE = 0.12;
const SPARK_FLICKER_TIME = 0.15;
const SPARK_FLICKER_INTERVAL = 0.03;
const SPARK_FLICKER_MIN = 0.3;
const BREAK_BURST_DURATION = 0.8;
const BREAK_WAVES = [0, 0.25, 0.5];
const BREAK_WAVE_SPARKS_MIN = 24;
const BREAK_WAVE_SPARKS_MAX = 30;
const BREAK_SPEED_MIN = 100;
const BREAK_SPEED_MAX = 260;
const BREAK_LIFE_MIN = 0.3;
const BREAK_LIFE_MAX = 0.8;
const BREAK_GLOW_RADIUS = 40;
const BREAK_GLOW_LIFE = 0.25;
const BREAK_DRIP_START = 0.5;
const BREAK_DRIP_TIME = 0.4;
const BREAK_DRIP_INTERVAL = 0.04;
const BREAK_DRIP_SPEED_MIN = 20;
const BREAK_DRIP_SPEED_MAX = 60;
const BREAK_DRIP_LIFE_MIN = 0.3;
const BREAK_DRIP_LIFE_MAX = 0.5;
const BREAK_FLICKER_INTERVAL = 0.025;
const BREAK_FLICKER_MAX = 1.3;
const MAX_SPARKS = 192;
const MAX_SPARK_GLOWS = 8;
const FALL_FADE_TIME = 0.4;

const REST_STEP = 0.002;
const REST_SPRING_OFFSET = 1e-3;
const REST_SPRING_VELOCITY = 1e-2;
const REST_FLEX = 1e-4;
const REST_GRAVITY = 5e-3;
const REST_INERTIA = 30;
const REST_FLASH = 0.01;
const REST_LIGHT_CHANGE = 1e-4;

const MODE_LED_COLORS = [
  [1, 0.79, 0.24], [0, 0.7, 0.91], [1, 0.16, 0.24], [0.56, 0.83, 0.23],
  [0.6, 0.3, 1], [0.2, 0.9, 0.75], [1, 0.42, 0.66], [1, 1, 1], [1, 0.68, 0.35],
];
const MODE_COUNT = MODE_LED_COLORS.length;
const HUE_OFFSETS = [5, 3, 1];

interface SettledRope {
  x: Float32Array;
  y: Float32Array;
  previousX: Float32Array;
  previousY: Float32Array;
}

const settledRopes = new Map<string, SettledRope>();

export default class GarlandSimulation {
  readonly ropeCount: number;

  // Rope nodes come first, then one node per bulb center
  readonly x: Float32Array;

  readonly y: Float32Array;

  readonly attach: Int32Array;

  readonly intensity = new Float32Array(BULB_COUNT);

  readonly colorWeights = new Float32Array(BULB_COUNT * PALETTE_SIZE);

  // A slight unsteadiness of each lit filament, as a factor of its brightness
  readonly shimmer = new Float32Array(BULB_COUNT).fill(1);

  readonly ledColor = new Float32Array(3);

  // How far each bulb is lifted towards the viewer, from 0 to 1
  readonly lift = new Float32Array(BULB_COUNT);

  // Stretch of each bulb along an angle θ, kept as amount * (cos 2θ, sin 2θ) so opposite directions blend smoothly
  readonly flexX = new Float32Array(BULB_COUNT);

  readonly flexY = new Float32Array(BULB_COUNT);

  // Flying sparks in card units: position, velocity in units a second, age and life in seconds
  readonly sparkX = new Float32Array(MAX_SPARKS);

  readonly sparkY = new Float32Array(MAX_SPARKS);

  readonly sparkVelocityX = new Float32Array(MAX_SPARKS);

  readonly sparkVelocityY = new Float32Array(MAX_SPARKS);

  readonly sparkAge = new Float32Array(MAX_SPARKS);

  readonly sparkLife = new Float32Array(MAX_SPARKS);

  sparkCount = 0;

  readonly sparkGlowX = new Float32Array(MAX_SPARK_GLOWS);

  readonly sparkGlowY = new Float32Array(MAX_SPARK_GLOWS);

  readonly sparkGlowRadius = new Float32Array(MAX_SPARK_GLOWS);

  readonly sparkGlowAge = new Float32Array(MAX_SPARK_GLOWS);

  readonly sparkGlowLife = new Float32Array(MAX_SPARK_GLOWS);

  sparkGlowCount = 0;

  /** 1 for each torn link of the wire, between rope nodes `i` and `i + 1` */
  readonly tornLinks: Uint8Array;

  /** The opacity of each node, rope nodes first and bulbs after: a piece that tore off fades out as it falls */
  readonly opacity: Float32Array;

  mode = GarlandMode.Wave;

  boxPress = 0;

  ledLevel = 0;

  onFeedback?: (kind: GarlandFeedback) => void;

  private readonly previousX: Float32Array;

  private readonly previousY: Float32Array;

  private readonly weight: Float32Array;

  private readonly restX: Float32Array;

  private readonly restY: Float32Array;

  private readonly restLength: Float32Array;

  private readonly softAnchors: number[] = [];

  private readonly power = new Uint8Array(BULB_COUNT);

  // The brightness of each bulb before sparks make it flicker
  private readonly level = new Float32Array(BULB_COUNT);

  private readonly sparkFlickerUntil = new Float32Array(BULB_COUNT);

  private readonly sparkFlickerNext = new Float32Array(BULB_COUNT);

  private readonly sparkFlickerFactor = new Float32Array(BULB_COUNT).fill(1);

  // When each node began to fall, or -1 while it hangs
  private readonly fallStart: Float32Array;

  private tearCount = 0;

  private nextSparkTime = 0;

  private burstStart = 0;

  // A garland that is torn from the start, because another garland on the page tore, is dark at once
  private burstUntil = 0;

  private burstWave = BREAK_WAVES.length;

  private burstLink = 0;

  private nextDripTime = Infinity;

  private breakX = 0;

  private breakY = 0;

  private readonly flash = new Float32Array(BULB_COUNT);

  private readonly flicker = new Float32Array(BULB_COUNT);

  private readonly flashOn = new Uint8Array(BULB_COUNT);

  private readonly lastClink = new Float32Array(BULB_COUNT);

  private readonly contact = new Uint8Array(BULB_COUNT);

  private readonly contactX = new Float32Array(BULB_COUNT);

  private readonly twinkleRate: Float32Array;

  private readonly twinklePhase: Float32Array;

  private readonly secondTwinkleRate: Float32Array;

  private readonly secondTwinklePhase: Float32Array;

  private time = 0;

  private accumulator = 0;

  private flashTimer = 0;

  private ledFlash = 0;

  private levelChange = 0;

  private colorChange = 0;

  private gravityX = 0;

  private gravityY = 1;

  private targetGravityX = 0;

  private targetGravityY = 1;

  private inertiaX = 0;

  private inertiaY = 0;

  private targetInertiaX = 0;

  private targetInertiaY = 0;

  private readonly cardTilt: Point = [0, 0];

  private readonly tilt: Point = [0, 0];

  private readonly tiltVelocity: Point = [0, 0];

  private fingerX = 0;

  private fingerY = 0;

  private fingerTargetX = 0;

  private fingerTargetY = 0;

  private fingerSpeed = 0;

  private fingerRadius = TOUCH_RADIUS;

  private isFingerOn = false;

  private isFingerPressed = false;

  private hoverUntil = 0;

  private grab = -1;

  private readonly liftVelocity = new Float32Array(BULB_COUNT);

  private readonly liftTarget = new Float32Array(BULB_COUNT);

  private readonly liftSince = new Float32Array(BULB_COUNT).fill(-1);

  private readonly flexVelocityX = new Float32Array(BULB_COUNT);

  private readonly flexVelocityY = new Float32Array(BULB_COUNT);

  private grabOffsetX = 0;

  private grabOffsetY = 0;

  private downBulb = -1;

  private downTime = 0;

  private downX = 0;

  private downY = 0;

  private isDown = false;

  private isDownOnBox = false;

  private isDownMoved = false;

  private isGrabPending = false;

  private sweepTime = -1;

  private sweepIndex = BULB_COUNT;

  private isSweepOn = false;

  constructor() {
    const ropeX: number[] = [];
    const ropeY: number[] = [];
    const lengths: number[] = [];
    const isPinned: boolean[] = [];

    for (let anchor = 0; anchor < ROPE_ANCHORS.length - 1; anchor++) {
      const [startX, startY] = ROPE_ANCHORS[anchor];
      const [endX, endY] = ROPE_ANCHORS[anchor + 1];
      const span = Math.hypot(endX - startX, endY - startY);
      const length = span + 8 * ROPE_SAG * ROPE_SAG / (3 * span);
      const count = Math.ceil(length / ROPE_SEGMENT);

      for (let segment = anchor ? 1 : 0; segment <= count; segment++) {
        const share = segment / count;
        ropeX.push(lerp(startX, endX, share));
        ropeY.push(lerp(startY, endY, share) + 4 * ROPE_SAG * share * (1 - share));
        isPinned.push(segment === 0 || segment === count);
        if (segment > 0) lengths.push(length / count);
      }
    }

    const ropeCount = ropeX.length;
    const count = ropeCount + BULB_COUNT;
    this.ropeCount = ropeCount;
    this.x = new Float32Array(count);
    this.y = new Float32Array(count);
    this.previousX = new Float32Array(count);
    this.previousY = new Float32Array(count);
    this.weight = new Float32Array(count);
    this.restX = Float32Array.from(ropeX);
    this.restY = Float32Array.from(ropeY);
    this.restLength = Float32Array.from(lengths);
    this.tornLinks = new Uint8Array(ropeCount - 1);
    this.opacity = new Float32Array(count).fill(1);
    this.fallStart = new Float32Array(count).fill(-1);

    for (let node = 0; node < ropeCount; node++) {
      const isSoft = isPinned[node] && node > 0 && node < ropeCount - 1;
      this.x[node] = ropeX[node];
      this.y[node] = ropeY[node];
      this.weight[node] = isPinned[node] ? (isSoft ? SOFT_ANCHOR_WEIGHT : 0) : 1;
      if (isSoft) this.softAnchors.push(node);
    }

    this.attach = Int32Array.from(SOCKET_X.map((socketX) => {
      let best = 1;
      let bestDistance = Infinity;

      for (let node = 1; node < ropeCount - 1; node++) {
        const distance = Math.abs(ropeX[node] - socketX);
        if (!isPinned[node] && distance < bestDistance) {
          bestDistance = distance;
          best = node;
        }
      }

      return best;
    }));

    for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
      const bulbNode = ropeCount + bulb;
      this.x[bulbNode] = this.x[this.attach[bulb]];
      this.y[bulbNode] = this.y[this.attach[bulb]] + BULB_BODY_LENGTH;
      this.weight[bulbNode] = BULB_WEIGHT;
      this.colorWeights[bulb * PALETTE_SIZE + BULB_COLORS[bulb]] = 1;
    }

    this.previousX.set(this.x);
    this.previousY.set(this.y);

    const { breakLinks } = getGarlandDamage();
    for (const link of breakLinks) this.cut(link, true);

    this.nextSparkTime = getRandomBetween(SPARK_INTERVAL_MIN, SPARK_INTERVAL_MAX);
    this.twinkleRate = createRandomArray(TWINKLE_RATE_MIN, TWINKLE_RATE_MAX);
    this.twinklePhase = createRandomArray(0, Math.PI * 2);
    this.secondTwinkleRate = createRandomArray(SECOND_TWINKLE_RATE_MIN, SECOND_TWINKLE_RATE_MAX);
    this.secondTwinklePhase = createRandomArray(0, Math.PI * 2);

    this.updateLed();
  }

  settle() {
    const key = this.tornLinks.join('');
    const settledRope = settledRopes.get(key);
    if (settledRope) {
      this.x.set(settledRope.x);
      this.y.set(settledRope.y);
      this.previousX.set(settledRope.previousX);
      this.previousY.set(settledRope.previousY);
    } else {
      for (let step = 0; step < SETTLE_STEPS; step++) this.step(0, 0, 0, 0, SETTLE_DAMPING);
      settledRopes.set(key, {
        x: this.x.slice(),
        y: this.y.slice(),
        previousX: this.previousX.slice(),
        previousY: this.previousY.slice(),
      });
    }

    for (let bulb = 0; bulb < BULB_COUNT; bulb++) this.kick(bulb, START_KICK);
  }

  centerStepPhase() {
    this.accumulator = STEP / 2;
  }

  lightUp() {
    this.mode = GarlandMode.Steady;
    this.power.fill(1);

    if (!this.tearCount) {
      this.level.fill(1);
      this.intensity.fill(1);
    }

    this.updateLed();
  }

  startSweep(delay = SWEEP_DELAY) {
    this.sweepTime = this.time + delay;
    this.sweepIndex = 0;
    this.isSweepOn = true;
  }

  switchToNextMode() {
    if (this.tearCount) return;

    this.mode = (this.mode + 1) % MODE_COUNT;
    this.ledFlash = 1;
    this.flicker.fill(MODE_FLICKER);
    if (!this.power.some(Boolean)) this.startSweep(0);
    this.onFeedback?.('mode');
  }

  /** Screen-space gravity: `x` to the right, `y` down, `z` towards the viewer, of any length */
  setGravity(x: number, y: number, z: number) {
    const biasedY = y + GRAVITY_TILT_BIAS * Math.hypot(x, y, z);
    const length = Math.hypot(x, biasedY, z);
    if (!length) return;

    this.targetGravityX = x / length;
    this.targetGravityY = biasedY / length;
  }

  /** Screen-space acceleration of the device in m/s², `y` down */
  setAcceleration(x: number, y: number) {
    this.targetInertiaX = -x * INERTIA_SCALE;
    this.targetInertiaY = -y * INERTIA_SCALE;
    if (Math.hypot(x, y) <= SHAKE_ACCELERATION) return;

    for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
      if (Math.random() < SHAKE_FLICKER_CHANCE) {
        this.flicker[bulb] = getRandomBetween(SHAKE_FLICKER_MIN, SHAKE_FLICKER_MAX);
      }
    }
  }

  /** The direction of the card tilt in screen axes from -1 to 1: the side of the card that moves away from the viewer */
  setCardTilt(x: number, y: number) {
    this.cardTilt[0] = x;
    this.cardTilt[1] = y;
  }

  hitTest(x: number, y: number) {
    return this.isOverBox(x, y) || this.findBulb(x, y) >= 0 || this.isOverWire(x, y) || this.isOverStrip(x, y);
  }

  press(x: number, y: number, isTouch: boolean) {
    if (this.isDown) return false;

    const isOverBox = this.isOverBox(x, y);
    const bulb = isOverBox ? -1 : this.findBulb(x, y);
    if (!isOverBox && bulb < 0 && !this.isOverWire(x, y) && !this.isOverStrip(x, y)) return false;

    this.isDown = true;
    this.isDownMoved = false;
    this.downTime = this.time;
    this.downX = x;
    this.downY = y;
    this.fingerRadius = isTouch ? TOUCH_RADIUS : MOUSE_RADIUS;
    this.fingerX = x;
    this.fingerY = y;
    this.fingerTargetX = x;
    this.fingerTargetY = y;
    this.hoverUntil = 0;

    if (isOverBox) {
      this.isDownOnBox = true;
      this.isFingerOn = false;
      this.boxPress = 1;
      return true;
    }

    this.isDownOnBox = false;
    this.isFingerOn = true;
    this.isFingerPressed = true;
    this.downBulb = bulb;
    this.isGrabPending = bulb >= 0;

    return true;
  }

  movePointer(x: number, y: number) {
    if (!this.isDown) return;

    this.fingerTargetX = x;
    this.fingerTargetY = y;

    if (this.isDownOnBox && !this.isOverBox(x, y)) {
      this.isDownMoved = true;
      this.boxPress = 0;
    }

    const distance = Math.hypot(x - this.downX, y - this.downY);
    if (this.isGrabPending && distance > GRAB_START_DISTANCE) {
      this.isGrabPending = false;

      if (Math.abs(x - this.downX) < GRAB_SIDEWAYS_RATIO * Math.abs(y - this.downY)) {
        const bulbNode = this.ropeCount + this.downBulb;
        this.grab = this.downBulb;
        this.grabOffsetX = this.x[bulbNode] - x;
        this.grabOffsetY = this.y[bulbNode] - y;
      }
    }

    if (distance > MOVE_DISTANCE) this.isDownMoved = true;
  }

  release() {
    if (!this.isDown) return;

    if (this.isDownOnBox) {
      this.boxPress = 0;
      if (!this.isDownMoved) this.switchToNextMode();
    } else if (this.downBulb >= 0 && !this.isDownMoved && this.time - this.downTime < TAP_TIME) {
      this.setPower(this.downBulb, !this.power[this.downBulb]);
      this.kick(this.downBulb, TAP_KICK);
    }

    this.cancelPress();
  }

  cancelPress() {
    this.isDown = false;
    this.isDownOnBox = false;
    this.isGrabPending = false;
    this.isFingerOn = false;
    this.isFingerPressed = false;
    this.boxPress = 0;
    this.grab = -1;
    this.contact.fill(CONTACT_NONE);
  }

  hover(x: number, y: number) {
    if (this.isDown) return;

    if (!this.isFingerOn) {
      this.fingerX = x;
      this.fingerY = y;
    }

    this.isFingerOn = true;
    this.isFingerPressed = false;
    this.fingerRadius = HOVER_RADIUS;
    this.fingerTargetX = x;
    this.fingerTargetY = y;
    this.hoverUntil = this.time + HOVER_TIME;
  }

  advance(frameTime: number) {
    const elapsed = Math.min(MAX_FRAME_TIME, frameTime);
    this.time += elapsed;

    const gravityShare = 1 - Math.exp(-elapsed * GRAVITY_RATE);
    this.gravityX = lerp(this.gravityX, this.targetGravityX, gravityShare);
    this.gravityY = lerp(this.gravityY, this.targetGravityY, gravityShare);

    spring(this.tilt, this.tiltVelocity, this.cardTilt, TILT_FREQUENCY, elapsed);

    const decay = Math.exp(-elapsed * INERTIA_DECAY);
    this.targetInertiaX *= decay;
    this.targetInertiaY *= decay;
    const inertiaShare = 1 - Math.exp(-elapsed * INERTIA_RATE);
    this.inertiaX = lerp(this.inertiaX, this.targetInertiaX, inertiaShare);
    this.inertiaY = lerp(this.inertiaY, this.targetInertiaY, inertiaShare);

    if (this.isFingerOn && !this.isFingerPressed && this.hoverUntil && this.time > this.hoverUntil) {
      this.isFingerOn = false;
      this.hoverUntil = 0;
    }

    const startX = this.fingerX;
    const startY = this.fingerY;
    const fingerStep = Math.hypot(this.fingerTargetX - startX, this.fingerTargetY - startY);
    const stepSpeed = fingerStep / Math.max(elapsed, MIN_FRAME_TIME);
    this.fingerSpeed = lerp(stepSpeed, this.fingerSpeed, FINGER_SPEED_SMOOTHING);

    this.accumulator += elapsed;
    let steps = Math.floor(this.accumulator / STEP);
    if (steps > MAX_STEPS_PER_FRAME) {
      steps = MAX_STEPS_PER_FRAME;
      this.centerStepPhase();
    } else {
      this.accumulator -= steps * STEP;
    }

    for (let step = 0; step < steps; step++) {
      const fromX = this.fingerX;
      const fromY = this.fingerY;
      const share = (step + 1) / steps;
      this.fingerX = lerp(startX, this.fingerTargetX, share);
      this.fingerY = lerp(startY, this.fingerTargetY, share);
      this.step(fromX, fromY, this.fingerX, this.fingerY);
    }

    this.updateSweep();
    this.updateFall();
    this.updateDamage();
    this.updateSparks(elapsed);
    this.updateLights(elapsed);
    this.updateLift(elapsed);
    this.updateFlex(elapsed);
    this.updateLed();
    this.ledFlash *= Math.exp(-elapsed * LED_FLASH_DECAY);
  }

  isAtRest() {
    if (this.isDown || this.isFingerOn || this.sweepIndex < BULB_COUNT || this.sparkCount || this.sparkGlowCount) {
      return false;
    }
    if (this.time < this.burstUntil || this.nextDripTime < this.getDripEnd()) return false;
    if (!isSpringAtRest(this.tilt, this.tiltVelocity, this.cardTilt)) return false;
    if (Math.abs(this.targetGravityX - this.gravityX) > REST_GRAVITY) return false;
    if (Math.abs(this.targetGravityY - this.gravityY) > REST_GRAVITY) return false;
    if (Math.hypot(this.inertiaX, this.inertiaY) > REST_INERTIA) return false;
    if (Math.hypot(this.targetInertiaX, this.targetInertiaY) > REST_INERTIA) return false;
    if (this.ledFlash > REST_FLASH) return false;

    for (let node = 0; node < this.x.length; node++) {
      if (this.fallStart[node] >= 0 && this.opacity[node]) return false;
      if (!this.weight[node]) continue;

      const stepX = this.x[node] - this.previousX[node];
      const stepY = this.y[node] - this.previousY[node];
      if (stepX * stepX + stepY * stepY > REST_STEP * REST_STEP) return false;
    }

    for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
      if (this.flicker[bulb] > 0 || this.flash[bulb] > REST_FLASH || this.time < this.sparkFlickerUntil[bulb]) {
        return false;
      }
      if (this.lift[bulb] > REST_SPRING_OFFSET || Math.abs(this.liftVelocity[bulb]) > REST_SPRING_VELOCITY) {
        return false;
      }
      if (Math.abs(this.flexX[bulb]) > REST_FLEX || Math.abs(this.flexY[bulb]) > REST_FLEX) return false;
      if (Math.abs(this.flexVelocityX[bulb]) > REST_FLEX || Math.abs(this.flexVelocityY[bulb]) > REST_FLEX) {
        return false;
      }
    }

    return true;
  }

  areLightsStatic() {
    if (this.mode === GarlandMode.Rainbow || this.colorChange > REST_LIGHT_CHANGE) return false;
    if (this.tearCount) return true;

    const damage = getGarlandDamage();

    return !this.power.some(Boolean) && damage.snapCount < damage.sparkAt && this.levelChange <= REST_LIGHT_CHANGE;
  }

  private step(fromX: number, fromY: number, toX: number, toY: number, extraDamping = 1) {
    const {
      x, y, previousX, previousY, weight, ropeCount,
    } = this;
    const count = x.length;
    const swingX = (this.tilt[0] - this.cardTilt[0]) * TILT_SWING * GRAVITY;
    const swingY = (this.tilt[1] - this.cardTilt[1]) * TILT_SWING * GRAVITY;
    const accelerationX = (this.gravityX * GRAVITY + this.inertiaX + swingX) * STEP * STEP;
    const accelerationY = (this.gravityY * GRAVITY + this.inertiaY + swingY) * STEP * STEP;
    const maxSpeed = this.grab >= 0 ? MAX_GRAB_SPEED : MAX_SPEED;
    const ropeDamping = ROPE_DAMPING * extraDamping;
    const bulbDamping = BULB_DAMPING * extraDamping;

    for (let node = 0; node < count; node++) {
      if (!weight[node]) continue;

      const damping = node < ropeCount ? ropeDamping : bulbDamping;
      const velocityX = (x[node] - previousX[node]) * damping;
      const velocityY = (y[node] - previousY[node]) * damping;
      const speedLimit = getSpeedLimit(velocityX, velocityY, maxSpeed);
      previousX[node] = x[node];
      previousY[node] = y[node];
      x[node] += velocityX * speedLimit + accelerationX;
      y[node] += velocityY * speedLimit + accelerationY;
    }

    if (this.grab >= 0) {
      const bulbNode = ropeCount + this.grab;
      x[bulbNode] = lerp(x[bulbNode], toX + this.grabOffsetX, GRAB_PULL);
      y[bulbNode] = lerp(y[bulbNode], toY + this.grabOffsetY, GRAB_PULL);
    }

    if (this.isFingerOn && (this.isFingerPressed || this.fingerSpeed > HOVER_PUSH_SPEED)) {
      this.pushFinger(fromX, fromY, toX, toY);
    }

    const { tornLinks } = this;

    for (let iteration = 0; iteration < ITERATIONS; iteration++) {
      for (let node = 0; node < ropeCount - 1; node++) {
        if (!tornLinks[node]) this.constrain(node, node + 1, this.restLength[node], LINK_STIFFNESS, false);
      }

      if (iteration % 2) {
        for (let node = 0; node < ropeCount - 2; node++) {
          if (tornLinks[node] || tornLinks[node + 1]) continue;

          const rest = (this.restLength[node] + this.restLength[node + 1]) * BEND_REST_SHARE;
          this.constrain(node, node + 2, rest, BEND_STIFFNESS, true);
        }
      }

      for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
        this.constrain(this.attach[bulb], ropeCount + bulb, BULB_BODY_LENGTH, LINK_STIFFNESS, false);
      }

      for (const node of this.softAnchors) {
        x[node] = lerp(x[node], this.restX[node], SOFT_ANCHOR_PULL);
        y[node] = lerp(y[node], this.restY[node], SOFT_ANCHOR_PULL);
      }
    }

    this.collideBulbs();

    if (this.grab >= 0) {
      const bulbNode = ropeCount + this.grab;
      const pullX = toX + this.grabOffsetX - x[bulbNode];
      const pullY = toY + this.grabOffsetY - y[bulbNode];
      if (Math.hypot(pullX, pullY) > GRAB_SNAP_DISTANCE) this.snap();
    }
  }

  private constrain(first: number, second: number, rest: number, stiffness: number, isPushOnly: boolean) {
    const firstWeight = this.weight[first];
    const secondWeight = this.weight[second];
    const weightSum = firstWeight + secondWeight;
    if (!weightSum) return;

    const deltaX = this.x[second] - this.x[first];
    const deltaY = this.y[second] - this.y[first];
    const distance = Math.hypot(deltaX, deltaY) || MIN_DISTANCE;
    if (isPushOnly && distance >= rest) return;

    const correction = (distance - rest) / (distance * weightSum) * stiffness;
    this.x[first] += deltaX * correction * firstWeight;
    this.y[first] += deltaY * correction * firstWeight;
    this.x[second] -= deltaX * correction * secondWeight;
    this.y[second] -= deltaY * correction * secondWeight;
  }

  private pushFinger(fromX: number, fromY: number, toX: number, toY: number) {
    const {
      x, y, previousX, previousY, ropeCount,
    } = this;
    const pathX = toX - fromX;
    const pathY = toY - fromY;
    const pathLengthSquared = pathX * pathX + pathY * pathY;
    const fingerVelocityX = clamp(pathX, -FINGER_MAX_STEP, FINGER_MAX_STEP) * FINGER_DRAG;
    const fingerVelocityY = clamp(pathY, -FINGER_MAX_STEP, FINGER_MAX_STEP) * FINGER_DRAG;

    for (let node = 0; node < x.length; node++) {
      if (!this.weight[node]) continue;

      const isBulb = node >= ropeCount;
      const bulb = node - ropeCount;
      if (isBulb && bulb === this.grab) continue;

      const pathShare = pathLengthSquared
        ? clamp(((x[node] - fromX) * pathX + (y[node] - fromY) * pathY) / pathLengthSquared, 0, 1)
        : 0;
      let deltaX = x[node] - (fromX + pathX * pathShare);
      let deltaY = y[node] - (fromY + pathY * pathShare);
      const distance = Math.hypot(deltaX, deltaY);
      const reach = this.fingerRadius + (isBulb ? FINGER_BULB_REACH : FINGER_WIRE_REACH);
      const outerReach = reach + FINGER_REACH;

      if (distance < outerReach) {
        const follow = (isBulb ? FINGER_BULB_FOLLOW : FINGER_WIRE_FOLLOW) * (1 - distance / outerReach);
        let velocityX = lerp(x[node] - previousX[node], fingerVelocityX, follow);
        let velocityY = lerp(y[node] - previousY[node], fingerVelocityY, follow);

        if (distance < reach) {
          if (distance < FINGER_CENTER_DISTANCE) {
            deltaX = -pathY || 1;
            deltaY = pathX;
          }

          const pushLength = Math.hypot(deltaX, deltaY) || 1;
          const push = (reach - distance) * (isBulb ? FINGER_BULB_PUSH : FINGER_WIRE_PUSH);
          velocityX += deltaX / pushLength * push;
          velocityY += deltaY / pushLength * push;
        }

        const speedLimit = getSpeedLimit(velocityX, velocityY, MAX_PUSHED_SPEED);
        previousX[node] = x[node] - velocityX * speedLimit;
        previousY[node] = y[node] - velocityY * speedLimit;
      }

      if (!isBulb) continue;

      if (distance < reach + CONTACT_DISTANCE) {
        if (this.contact[bulb] === CONTACT_NONE) {
          this.contact[bulb] = CONTACT_PENDING;
          this.contactX[bulb] = toX;
        }

        if (this.contact[bulb] === CONTACT_PENDING && this.swipeBulb(bulb, toX, SWIPE_THRESHOLD)) {
          this.contact[bulb] = CONTACT_SWIPED;
        }
      } else if (distance > reach + CONTACT_RELEASE_DISTANCE) {
        if (this.contact[bulb] === CONTACT_PENDING) this.swipeBulb(bulb, toX, SWIPE_LEAVE_THRESHOLD);
        this.contact[bulb] = CONTACT_NONE;
      }
    }
  }

  private swipeBulb(bulb: number, fingerX: number, threshold: number) {
    if (!this.isFingerPressed || this.grab >= 0) return true;

    const deltaX = fingerX - this.contactX[bulb];
    if (Math.abs(deltaX) <= threshold) return false;

    this.setPower(bulb, deltaX > 0);
    return true;
  }

  private collideBulbs() {
    const {
      x, y, previousX, previousY, ropeCount,
    } = this;

    for (let bulb = 0; bulb < BULB_COUNT - 1; bulb++) {
      const node = ropeCount + bulb;
      const nextNode = node + 1;
      if (!this.weight[node] || !this.weight[nextNode]) continue;

      const deltaX = x[nextNode] - x[node];
      const deltaY = y[nextNode] - y[node];
      const distance = Math.hypot(deltaX, deltaY);
      if (distance >= BULB_MIN_DISTANCE || distance < MIN_COLLISION_DISTANCE) continue;

      const normalX = deltaX / distance;
      const normalY = deltaY / distance;
      const half = (BULB_MIN_DISTANCE - distance) * 0.5;
      const relativeVelocityX = (x[nextNode] - previousX[nextNode]) - (x[node] - previousX[node]);
      const relativeVelocityY = (y[nextNode] - previousY[nextNode]) - (y[node] - previousY[node]);
      const approach = -(relativeVelocityX * normalX + relativeVelocityY * normalY);
      x[node] -= normalX * half;
      y[node] -= normalY * half;
      x[nextNode] += normalX * half;
      y[nextNode] += normalY * half;

      if (approach / STEP > CLINK_SPEED && this.time - this.lastClink[bulb] > CLINK_INTERVAL) {
        this.lastClink[bulb] = this.time;
        this.onFeedback?.('clink');
      }
    }
  }

  private updateSweep() {
    while (this.sweepIndex < BULB_COUNT && this.time >= this.sweepTime + this.sweepIndex * SWEEP_INTERVAL) {
      const index = this.sweepIndex;
      this.setPower(this.isSweepOn ? index : BULB_COUNT - 1 - index, this.isSweepOn, index % 2 === 1);
      this.sweepIndex++;
    }
  }

  private updateLift(elapsed: number) {
    for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
      const isHeld = this.isHeld(bulb);
      if (isHeld && this.liftSince[bulb] < 0) this.liftSince[bulb] = this.time;
      const isUp = isHeld || (this.liftSince[bulb] >= 0 && this.time - this.liftSince[bulb] < LIFT_MIN_TIME);
      if (!isUp) this.liftSince[bulb] = -1;
      this.liftTarget[bulb] = isUp ? 1 : 0;
    }

    spring(this.lift, this.liftVelocity, this.liftTarget, LIFT_FREQUENCY, elapsed);
  }

  private isHeld(bulb: number) {
    return this.grab === bulb
      || (this.isDown && this.isGrabPending && this.downBulb === bulb && this.time - this.downTime >= LIFT_HOLD_TIME);
  }

  private updateFlex(elapsed: number) {
    const substeps = Math.max(1, Math.ceil(elapsed / STEP));
    const substepTime = elapsed / substeps;

    for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
      const bulbNode = this.ropeCount + bulb;
      const velocityX = (this.x[bulbNode] - this.previousX[bulbNode]) / STEP;
      const velocityY = (this.y[bulbNode] - this.previousY[bulbNode]) / STEP;
      const speed = Math.hypot(velocityX, velocityY);
      const amount = Math.min(FLEX_MAX, speed * FLEX_PER_SPEED) * this.lift[bulb];
      // The motion's angle θ as cos 2θ and sin 2θ
      const targetX = speed > 0 ? amount * (velocityX * velocityX - velocityY * velocityY) / (speed * speed) : 0;
      const targetY = speed > 0 ? amount * 2 * velocityX * velocityY / (speed * speed) : 0;

      for (let substep = 0; substep < substeps; substep++) {
        this.flexVelocityX[bulb] += (-FLEX_FREQUENCY * FLEX_FREQUENCY * (this.flexX[bulb] - targetX)
          - 2 * FLEX_DAMPING_RATIO * FLEX_FREQUENCY * this.flexVelocityX[bulb]) * substepTime;
        this.flexVelocityY[bulb] += (-FLEX_FREQUENCY * FLEX_FREQUENCY * (this.flexY[bulb] - targetY)
          - 2 * FLEX_DAMPING_RATIO * FLEX_FREQUENCY * this.flexVelocityY[bulb]) * substepTime;
        this.flexX[bulb] += this.flexVelocityX[bulb] * substepTime;
        this.flexY[bulb] += this.flexVelocityY[bulb] * substepTime;
      }
    }
  }

  private updateLights(elapsed: number) {
    if (this.mode === GarlandMode.Flash) {
      this.flashTimer -= elapsed;

      if (this.flashTimer <= 0) {
        this.flashTimer = FLASH_INTERVAL;
        for (let bulb = 0; bulb < BULB_COUNT; bulb++) this.flashOn[bulb] = Math.random() < FLASH_CHANCE ? 1 : 0;
      }
    }

    const colorShare = 1 - Math.exp(-elapsed * COLOR_RATE);
    const flashDecay = Math.exp(-elapsed * FLASH_DECAY);
    this.levelChange = 0;
    this.colorChange = 0;

    for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
      const bulbNode = this.ropeCount + bulb;
      const speed = Math.hypot(this.x[bulbNode] - this.previousX[bulbNode], this.y[bulbNode] - this.previousY[bulbNode])
        / STEP;
      if (speed > LOOSE_CONTACT_SPEED && Math.random() < LOOSE_CONTACT_CHANCE) {
        this.flicker[bulb] = getRandomBetween(LOOSE_FLICKER_MIN, LOOSE_FLICKER_MAX);
      }

      let loose = 1;

      if (this.flicker[bulb] > 0) {
        this.flicker[bulb] -= elapsed;
        loose = Math.random() < FLICKER_DARK_CHANCE ? FLICKER_DARK_LEVEL : 1;
      }

      this.flash[bulb] *= flashDecay;
      const target = this.power[bulb] * (this.getModeLevel(bulb) * loose + this.flash[bulb] * FLASH_LEVEL);
      const rate = target > this.level[bulb] ? LIGHT_RISE_RATE : LIGHT_FALL_RATE;
      const levelChange = (target - this.level[bulb]) * (1 - Math.exp(-rate * elapsed));
      this.level[bulb] += levelChange;
      this.intensity[bulb] = this.level[bulb] * this.getSparkFlicker(bulb);
      const shimmerPeriod = SHIMMER_MIN_PERIOD + SHIMMER_PERIOD_RANGE * ((bulb * GOLDEN_RATIO_FRACTION) % 1);
      this.shimmer[bulb] = 1
        + SHIMMER_DEPTH * Math.sin(this.time * 2 * Math.PI / shimmerPeriod + bulb * GOLDEN_ANGLE);

      this.levelChange = Math.max(this.levelChange, Math.abs(levelChange));
      this.colorChange = Math.max(this.colorChange, this.updateColor(bulb, colorShare));
    }
  }

  private getSparkFlicker(bulb: number) {
    const isBroken = this.tearCount > 0;
    if (isBroken && this.time >= this.burstUntil) return 0;
    if (!isBroken && this.time >= this.sparkFlickerUntil[bulb]) return 1;

    if (this.time >= this.sparkFlickerNext[bulb]) {
      this.sparkFlickerFactor[bulb] = isBroken
        ? Math.random() * BREAK_FLICKER_MAX
        : getRandomBetween(SPARK_FLICKER_MIN, 1);
      this.sparkFlickerNext[bulb] = this.time + (isBroken ? BREAK_FLICKER_INTERVAL : SPARK_FLICKER_INTERVAL);
    }

    return this.sparkFlickerFactor[bulb];
  }

  private getModeLevel(bulb: number) {
    const { time } = this;

    switch (this.mode) {
      case GarlandMode.Wave: {
        const wave = 0.5 + 0.5 * Math.sin(time * WAVE_SPEED - bulb * WAVE_STEP);
        return lerp(WAVE_MIN, 1, wave ** WAVE_SHARPNESS);
      }
      case GarlandMode.Chase:
        return ((Math.floor(time * CHASE_SPEED) - bulb) % CHASE_GROUP + CHASE_GROUP) % CHASE_GROUP === 0
          ? 1
          : CHASE_OFF_LEVEL;
      case GarlandMode.Twinkle: {
        const first = 0.5 + 0.5 * Math.sin(time * this.twinkleRate[bulb] + this.twinklePhase[bulb]);
        const second = 0.5 + 0.5 * Math.sin(time * this.secondTwinkleRate[bulb] + this.secondTwinklePhase[bulb]);
        return lerp(TWINKLE_MIN, 1, (first * second) ** TWINKLE_SHARPNESS);
      }
      case GarlandMode.Breathe:
        return lerp(BREATHE_MIN, 1, 0.5 - 0.5 * Math.cos(time * BREATHE_SPEED));
      case GarlandMode.Alternate: {
        const phase = time * ALTERNATE_SPEED + (bulb % 2) * Math.PI;
        return lerp(ALTERNATE_MIN, 1, 0.5 - 0.5 * Math.cos(phase));
      }
      case GarlandMode.Flash:
        return this.flashOn[bulb] ? 1 : FLASH_OFF_LEVEL;
      case GarlandMode.Warm:
        return WARM_LEVEL + WARM_FLICKER * Math.sin(time * WARM_FLICKER_SPEED + bulb * WARM_FLICKER_STEP)
          * Math.sin(time * WARM_SECOND_FLICKER_SPEED + bulb);
      default:
        return 1;
    }
  }

  private updateColor(bulb: number, share: number) {
    const offset = bulb * PALETTE_SIZE;
    let first = BULB_COLORS[bulb];
    let second = first;
    let mix = 0;

    if (this.mode === GarlandMode.Warm) {
      first = WARM_COLOR;
      second = WARM_COLOR;
    } else if (this.mode === GarlandMode.Rainbow) {
      const position = ((this.time * RAINBOW_SPEED + bulb / BULB_COUNT) % 1) * RAINBOW_COLORS.length;
      const index = Math.floor(position);
      first = RAINBOW_COLORS[index];
      second = RAINBOW_COLORS[(index + 1) % RAINBOW_COLORS.length];
      mix = position - index;
    }

    let maxChange = 0;

    for (let color = 0; color < PALETTE_SIZE; color++) {
      const target = (color === first ? 1 - mix : 0) + (color === second ? mix : 0);
      const change = (target - this.colorWeights[offset + color]) * share;
      this.colorWeights[offset + color] += change;
      maxChange = Math.max(maxChange, Math.abs(change));
    }

    return maxChange;
  }

  private updateLed() {
    if (this.mode === GarlandMode.Rainbow) {
      setHue(this.ledColor, (this.time * LED_RAINBOW_SPEED) % 1);
    } else {
      this.ledColor.set(MODE_LED_COLORS[this.mode]);
    }

    if (this.tearCount) {
      this.ledLevel = this.time < this.burstUntil ? Math.random() : 0;
      return;
    }

    this.ledLevel = this.power.some(Boolean)
      ? Math.min(1, LED_LEVEL + LED_PULSE * Math.sin(this.time * LED_PULSE_SPEED) + this.ledFlash)
      : LED_IDLE_LEVEL;
  }

  private setPower(bulb: number, isOn: boolean, isQuiet = false) {
    if (Boolean(this.power[bulb]) === isOn || this.tearCount) return;

    this.power[bulb] = isOn ? 1 : 0;
    if (isOn) this.flash[bulb] = POWER_FLASH;
    if (!isQuiet) this.onFeedback?.('toggle');
  }

  private kick(bulb: number, strength: number) {
    const bulbNode = this.ropeCount + bulb;
    this.previousX[bulbNode] += (Math.random() - 0.5) * strength;
    this.previousY[bulbNode] += (Math.random() - KICK_UP_BIAS) * strength * KICK_VERTICAL_SHARE;
  }

  private snap() {
    const bulb = this.grab;
    this.flicker[bulb] = SNAP_FLICKER;
    this.grab = -1;
    this.onFeedback?.('snap');
    this.wear(bulb);
  }

  private wear(bulb: number) {
    const damage = getGarlandDamage();
    if (!damage.pulledBulbs.includes(bulb)) damage.pulledBulbs.push(bulb);
    damage.snapCount++;

    if (damage.snapCount >= damage.breakAt) {
      this.tear(bulb);
    } else if (!this.tearCount && damage.snapCount >= damage.sparkAt) {
      this.throwSparks(bulb);
    }
  }

  private tear(bulb: number) {
    const link = this.findTearLink(this.attach[bulb]);
    if (link < 0) return;

    const isFirst = !this.tearCount;
    addGarlandTear(link);
    this.cut(link);

    if (!isFirst) {
      this.onFeedback?.('tear');
      return;
    }

    this.burstLink = link;
    this.breakX = (this.x[link] + this.x[link + 1]) / 2;
    this.breakY = (this.y[link] + this.y[link + 1]) / 2;
    this.burstStart = this.time;
    this.burstUntil = this.time + BREAK_BURST_DURATION;
    this.burstWave = 0;
    this.nextDripTime = this.time + BREAK_DRIP_START;
    this.onFeedback?.('break');
  }

  // The wire tears right by the socket of the pulled bulb, on the side of the farther outermost hook of its piece, or
  // on the side of its hooks when they all are on one side
  private findTearLink(socket: number) {
    let left = -1;
    for (let node = this.getPieceStart(socket); node < socket && left < 0; node++) {
      if (this.isAnchor(node)) left = node;
    }

    let right = -1;
    for (let node = this.getPieceEnd(socket); node > socket && right < 0; node--) {
      if (this.isAnchor(node)) right = node;
    }

    if (left < 0) return right < 0 ? -1 : socket;
    return right < 0 || socket - left >= right - socket ? socket - 1 : socket;
  }

  private cut(link: number, isAtOnce = false) {
    this.tornLinks[link] = 1;
    this.tearCount++;
    this.dropLoosePiece(link, isAtOnce);
    this.dropLoosePiece(link + 1, isAtOnce);
  }

  private dropLoosePiece(node: number, isAtOnce: boolean) {
    const from = this.getPieceStart(node);
    const to = this.getPieceEnd(node);
    for (let pieceNode = from; pieceNode <= to; pieceNode++) {
      if (this.isAnchor(pieceNode)) return;
    }

    for (let pieceNode = from; pieceNode <= to; pieceNode++) this.drop(pieceNode, isAtOnce);

    for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
      if (isBetween(this.attach[bulb], from, to)) this.drop(this.ropeCount + bulb, isAtOnce);
    }
  }

  private drop(node: number, isAtOnce: boolean) {
    this.fallStart[node] = this.time;

    if (isAtOnce) {
      this.opacity[node] = 0;
      this.weight[node] = 0;
    }
  }

  private getPieceStart(node: number) {
    let start = node;
    while (start > 0 && !this.tornLinks[start - 1]) start--;
    return start;
  }

  private getPieceEnd(node: number) {
    let end = node;
    while (end < this.ropeCount - 1 && !this.tornLinks[end]) end++;
    return end;
  }

  private isAnchor(node: number) {
    return node === 0 || node === this.ropeCount - 1 || this.softAnchors.includes(node);
  }

  private updateFall() {
    for (let node = 0; node < this.x.length; node++) {
      if (this.fallStart[node] < 0 || !this.opacity[node]) continue;

      this.opacity[node] = Math.max(0, 1 - (this.time - this.fallStart[node]) / FALL_FADE_TIME);
      if (!this.opacity[node]) this.weight[node] = 0;
    }
  }

  private updateDamage() {
    const damage = getGarlandDamage();
    // Another garland of the page tore: this one tears the same, without a burst of its own
    while (this.tearCount < damage.breakLinks.length) this.cut(damage.breakLinks[this.tearCount]);

    if (!this.tearCount) {
      if (damage.snapCount >= damage.sparkAt && this.time >= this.nextSparkTime) {
        this.throwSparks(pickSparkBulb(damage.pulledBulbs));
      }

      return;
    }

    while (this.burstWave < BREAK_WAVES.length && this.time >= this.burstStart + BREAK_WAVES[this.burstWave]) {
      const count = random(BREAK_WAVE_SPARKS_MIN, BREAK_WAVE_SPARKS_MAX);
      for (let spark = 0; spark < count; spark++) {
        this.addSpark(this.breakX, this.breakY, BREAK_SPEED_MIN, BREAK_SPEED_MAX, BREAK_LIFE_MIN, BREAK_LIFE_MAX);
      }

      if (!this.burstWave) {
        this.addSparkGlow(this.breakX, this.breakY, BREAK_GLOW_RADIUS, BREAK_GLOW_LIFE);
      }

      this.burstWave++;
    }

    const dripEnd = this.getDripEnd();
    while (this.nextDripTime <= this.time && this.nextDripTime < dripEnd) {
      this.dripSpark(this.burstLink);
      this.dripSpark(this.burstLink + 1);
      this.nextDripTime += BREAK_DRIP_INTERVAL;
    }
  }

  private getDripEnd() {
    return this.burstStart + BREAK_DRIP_START + BREAK_DRIP_TIME;
  }

  private dripSpark(end: number) {
    this.addSpark(
      this.x[end], this.y[end], BREAK_DRIP_SPEED_MIN, BREAK_DRIP_SPEED_MAX, BREAK_DRIP_LIFE_MIN, BREAK_DRIP_LIFE_MAX,
    );
  }

  private throwSparks(bulb: number) {
    const socket = this.attach[bulb];
    const count = random(SPARK_COUNT_MIN, SPARK_COUNT_MAX);
    for (let spark = 0; spark < count; spark++) {
      this.addSpark(
        this.x[socket], this.y[socket], SPARK_SPEED_MIN, SPARK_SPEED_MAX, SPARK_LIFE_MIN, SPARK_LIFE_MAX,
      );
    }

    this.addSparkGlow(this.x[socket], this.y[socket], SPARK_GLOW_RADIUS, SPARK_GLOW_LIFE);

    for (let neighbor = Math.max(0, bulb - 1); neighbor <= Math.min(BULB_COUNT - 1, bulb + 1); neighbor++) {
      this.sparkFlickerUntil[neighbor] = this.time + SPARK_FLICKER_TIME;
      this.sparkFlickerNext[neighbor] = this.time;
    }

    this.nextSparkTime = this.time + getRandomBetween(SPARK_INTERVAL_MIN, SPARK_INTERVAL_MAX);
  }

  private addSpark(x: number, y: number, speedMin: number, speedMax: number, lifeMin: number, lifeMax: number) {
    if (this.sparkCount >= MAX_SPARKS) return;

    const spark = this.sparkCount++;
    // The upper half of the circle, where `y` is negative, takes `SPARK_UP_SHARE` of the sparks
    const angle = Math.PI * Math.random() + (Math.random() < SPARK_UP_SHARE ? Math.PI : 0);
    const speed = getRandomBetween(speedMin, speedMax);
    this.sparkX[spark] = x;
    this.sparkY[spark] = y;
    this.sparkVelocityX[spark] = Math.cos(angle) * speed;
    this.sparkVelocityY[spark] = Math.sin(angle) * speed;
    this.sparkAge[spark] = 0;
    this.sparkLife[spark] = getRandomBetween(lifeMin, lifeMax);
  }

  private addSparkGlow(x: number, y: number, radius: number, life: number) {
    if (this.sparkGlowCount >= MAX_SPARK_GLOWS) return;

    const glow = this.sparkGlowCount++;
    this.sparkGlowX[glow] = x;
    this.sparkGlowY[glow] = y;
    this.sparkGlowRadius[glow] = radius;
    this.sparkGlowAge[glow] = 0;
    this.sparkGlowLife[glow] = life;
  }

  private updateSparks(elapsed: number) {
    for (let spark = this.sparkCount - 1; spark >= 0; spark--) {
      this.sparkAge[spark] += elapsed;

      if (this.sparkAge[spark] >= this.sparkLife[spark]) {
        this.removeSpark(spark);
        continue;
      }

      this.sparkVelocityY[spark] += SPARK_GRAVITY * elapsed;
      this.sparkX[spark] += this.sparkVelocityX[spark] * elapsed;
      this.sparkY[spark] += this.sparkVelocityY[spark] * elapsed;
    }

    for (let glow = this.sparkGlowCount - 1; glow >= 0; glow--) {
      this.sparkGlowAge[glow] += elapsed;
      if (this.sparkGlowAge[glow] >= this.sparkGlowLife[glow]) this.removeSparkGlow(glow);
    }
  }

  private removeSpark(spark: number) {
    const last = --this.sparkCount;
    this.sparkX[spark] = this.sparkX[last];
    this.sparkY[spark] = this.sparkY[last];
    this.sparkVelocityX[spark] = this.sparkVelocityX[last];
    this.sparkVelocityY[spark] = this.sparkVelocityY[last];
    this.sparkAge[spark] = this.sparkAge[last];
    this.sparkLife[spark] = this.sparkLife[last];
  }

  private removeSparkGlow(glow: number) {
    const last = --this.sparkGlowCount;
    this.sparkGlowX[glow] = this.sparkGlowX[last];
    this.sparkGlowY[glow] = this.sparkGlowY[last];
    this.sparkGlowRadius[glow] = this.sparkGlowRadius[last];
    this.sparkGlowAge[glow] = this.sparkGlowAge[last];
    this.sparkGlowLife[glow] = this.sparkGlowLife[last];
  }

  private findBulb(x: number, y: number) {
    let best = -1;
    let bestDistance = BULB_HIT_DISTANCE;

    for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
      const bulbNode = this.ropeCount + bulb;
      if (this.fallStart[bulbNode] >= 0) continue;

      const distance = Math.hypot(this.x[bulbNode] - x, this.y[bulbNode] - y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = bulb;
      }
    }

    return best;
  }

  private isOverWire(x: number, y: number) {
    for (let node = 0; node < this.ropeCount; node++) {
      if (this.fallStart[node] < 0 && Math.hypot(this.x[node] - x, this.y[node] - y) < WIRE_HIT_DISTANCE) return true;
    }

    return false;
  }

  private isOverStrip(x: number, y: number) {
    if (this.tearCount) return false;

    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;

    for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
      const bulbNode = this.ropeCount + bulb;
      left = Math.min(left, this.x[bulbNode]);
      right = Math.max(right, this.x[bulbNode]);
      bottom = Math.max(bottom, this.y[bulbNode] + BULB_RADIUS);
    }

    for (let node = 0; node < this.ropeCount; node++) top = Math.min(top, this.y[node]);

    return isBetween(x, left - STRIP_MARGIN_X, right + STRIP_MARGIN_X)
      && isBetween(y, top - STRIP_MARGIN_TOP, bottom + STRIP_MARGIN_BOTTOM);
  }

  // The first bulb hangs next to the box and wins the touches closer to it
  private isOverBox(x: number, y: number) {
    const boxOffsetX = x - BOX_X;
    const boxOffsetY = y - BOX_Y;
    if ((boxOffsetX / BOX_HIT_RADIUS_X) ** 2 + (boxOffsetY / BOX_HIT_RADIUS_Y) ** 2 >= 1) return false;

    const firstBulbNode = this.ropeCount;
    if (this.fallStart[firstBulbNode] >= 0) return true;

    const bulbDistance = (this.x[firstBulbNode] - x) ** 2 + (this.y[firstBulbNode] - y) ** 2;
    const boxDistance = boxOffsetX * boxOffsetX + boxOffsetY * boxOffsetY;
    return bulbDistance > boxDistance * BOX_HIT_PREFERENCE || bulbDistance > FIRST_BULB_HIT_RADIUS ** 2;
  }
}

function isSpringAtRest(value: Point, velocity: Point, target: Point) {
  for (let axis = 0; axis < value.length; axis++) {
    if (Math.abs(value[axis] - target[axis]) > REST_SPRING_OFFSET) return false;
    if (Math.abs(velocity[axis]) > REST_SPRING_VELOCITY) return false;
  }

  return true;
}

function getSpeedLimit(velocityX: number, velocityY: number, maxSpeed: number) {
  const speed = Math.hypot(velocityX, velocityY);

  return speed > maxSpeed ? maxSpeed / speed : 1;
}

function pickSparkBulb(pulledBulbs: number[]) {
  return Math.random() < SPARK_AT_PULLED_SHARE ? sample(pulledBulbs) : random(0, BULB_COUNT - 1);
}

function createRandomArray(min: number, max: number) {
  return Float32Array.from({ length: BULB_COUNT }, () => getRandomBetween(min, max));
}

function getRandomBetween(min: number, max: number) {
  return lerp(min, max, Math.random());
}

function setHue(target: Float32Array, hue: number) {
  for (let channel = 0; channel < 3; channel++) {
    const position = (hue * 6 + HUE_OFFSETS[channel]) % 6;
    target[channel] = 1 - clamp(Math.min(position, 4 - position), 0, 1);
  }
}
