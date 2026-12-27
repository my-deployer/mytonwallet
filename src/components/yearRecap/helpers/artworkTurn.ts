import type { Vec2 } from '../glass/math';

import {
  add2, getLength2, scale2, subtract2,
} from '../glass/math';

/** How far an artwork turns aside and up or down at the most, in radians */
const LIMIT: Vec2 = [0.45, 0.2];
/** In pixels, for a radian far from the limit */
const DRAG_PER_RADIAN = 150;
/** An artwork that is let go swings back to its place, passing it a few times */
const SPRING_PERIOD = 0.75;
const SPRING_DAMPING = 0.42;
/** In seconds */
const LONGEST_STEP = 1 / 480;
const LONGEST_FRAME = 0.05;
/** Milliseconds before the release over which the speed of the finger is taken */
const VELOCITY_WINDOW = 80;
/** The artwork is at rest when it is as close to its place, in radians, and as slow, in radians a second */
const REST_LEAN = 0.0005;
const REST_VELOCITY = 0.005;

interface Hold {
  /** How far the artwork had leaned when the finger took it, and where the finger was then */
  start: Vec2;
  origin: Vec2;
  /** The latest places of the finger, with their times in milliseconds */
  trail: { place: Vec2; time: number }[];
}

/**
 * How far the user has turned the artwork of a page. It follows a finger or a mouse the slower the farther it has
 * turned, so that nobody sees its back, and swings back once it is let go.
 */
export class ArtworkTurn {
  /** Where the artwork would be without its limit, in radians to the right and down */
  private lean: Vec2 = [0, 0];
  private velocity: Vec2 = [0, 0];
  private hold?: Hold;

  /** In radians to the right and down */
  get value() {
    return this.lean.map((lean, axis) => LIMIT[axis] * Math.tanh(lean / LIMIT[axis])) as Vec2;
  }

  /** `offset` is how far the finger has come, in pixels to the right and down. Every hold starts from its first one. */
  drag({ x, y }: { x: number; y: number }, time: number) {
    const place: Vec2 = [x, y];
    this.hold ??= { start: this.lean, origin: place, trail: [] };
    const { start, origin, trail } = this.hold;
    trail.push({ place, time });
    this.hold.trail = getLatestPlaces(trail, time);
    this.lean = add2(start, scale2(subtract2(place, origin), 1 / DRAG_PER_RADIAN));
  }

  release(time: number) {
    if (!this.hold) return;

    // A finger that has stopped before it lets go does not throw the artwork
    const trail = getLatestPlaces(this.hold.trail, time);
    const [first, last] = [trail[0], trail[trail.length - 1]];
    this.velocity = trail.length > 1 && last.time > first.time
      ? scale2(subtract2(last.place, first.place), 1000 / (last.time - first.time) / DRAG_PER_RADIAN)
      : [0, 0];
    this.hold = undefined;
  }

  /** Puts the artwork in its place at once */
  reset() {
    this.lean = [0, 0];
    this.velocity = [0, 0];
    this.hold = undefined;
  }

  /** Moves on by `duration` seconds */
  advance(duration: number) {
    if (this.hold || (getLength2(this.lean) < REST_LEAN && getLength2(this.velocity) < REST_VELOCITY)) return;

    const elapsed = Math.min(duration, LONGEST_FRAME);
    const stepCount = Math.ceil(elapsed / LONGEST_STEP);
    const step = elapsed / stepCount;
    const pace = 2 * Math.PI / SPRING_PERIOD;
    for (let index = 0; index < stepCount; index++) {
      const pull = add2(scale2(this.lean, pace ** 2), scale2(this.velocity, 2 * SPRING_DAMPING * pace));
      this.velocity = subtract2(this.velocity, scale2(pull, step));
      this.lean = add2(this.lean, scale2(this.velocity, step));
    }
    if (getLength2(this.lean) < REST_LEAN && getLength2(this.velocity) < REST_VELOCITY) this.reset();
  }
}

function getLatestPlaces(trail: Hold['trail'], time: number) {
  return trail.filter((step) => time - step.time <= VELOCITY_WINDOW);
}
