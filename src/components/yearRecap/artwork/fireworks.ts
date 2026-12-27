import type { GlassMoment } from '../glass/artwork';
import type { GlassFrame, GlassLight } from '../glass/frame';
import type { Vec3 } from '../glass/math';

import {
  add3, addScaled3, getLength3, mix3, scale3, smoothstep, subtract3,
} from '../glass/math';

/** A ball of one color around a smaller one of another: where on the board it opens, and when */
export interface Burst {
  x: number;
  y: number;
  radius: number;
  color: Vec3;
  heart: Vec3;
  start: number;
}

export const SPARKS = {
  gold: [1, 0.76, 0.30],
  rose: [1, 0.42, 0.62],
  mint: [0.36, 1, 0.70],
  ice: [0.55, 0.88, 1],
} satisfies Record<string, Vec3>;

const WHITE: Vec3 = [1, 1, 1];
/** What a color's light around a spark is multiplied by to stay clean over the blue sky */
const HALO_FILTER: Vec3 = [1, 0.6, 0.5];

const DEPTH = -90;
const BURST_LIFE = 3;
/** How fast the air stops the sparks, and how far they droop by the end */
const BURST_DRAG = 3.4;
const BURST_DROOP = 52;
/** Sparks in a point of the radius */
const BURST_DENSITY = 0.72;
/** Between two sparks around the vertical axis, in radians, which spreads them evenly over the ball */
const GOLDEN_ANGLE = 2.39996;
/** How long a rocket flies up before it opens, and from how far below */
const ROCKET_FLIGHT = 0.6;
const ROCKET_CLIMB = 260;

/** Fireworks far behind everything else on a page. They start over every `period` seconds. */
export function addFireworks(frame: GlassFrame, bursts: Burst[], { time }: GlassMoment, period: number) {
  bursts.forEach((burst, index) => addBurst(frame, burst, index, time, period));
}

/** Sends a rocket up and opens it into a ball of sparks that slow down, droop and go out */
function addBurst(frame: GlassFrame, burst: Burst, index: number, pageTime: number, period: number) {
  const middle: Vec3 = [burst.x, burst.y, DEPTH];
  const elapsed = pageTime - burst.start + ROCKET_FLIGHT;
  const time = elapsed % period - ROCKET_FLIGHT;
  if (elapsed <= 0 || time >= BURST_LIFE) return;

  if (time <= 0) {
    addRocket(frame, burst, middle, -time / ROCKET_FLIGHT);
    return;
  }

  function getSparkPlace(direction: Vec3, sparkTime: number) {
    const [x, y, z] = addScaled3(middle, direction, burst.radius * (1 - Math.exp(-BURST_DRAG * sparkTime)));

    return [x, y - BURST_DROOP * (sparkTime / BURST_LIFE) ** 1.6, z] as Vec3;
  }

  const age = time / BURST_LIFE;
  const fade = 1 - smoothstep(0.5, 1, age);
  const count = Math.floor(burst.radius * BURST_DENSITY);
  const smoke = 0.17 * smoothstep(0, 0.1, time) * Math.exp(-0.8 * time) * fade;
  const flash = smoothstep(0, 0.05, time) * Math.exp(-6 * time);
  const lights: GlassLight[] = [
    {
      kind: 'dot', position: middle, size: burst.radius * 2.6, color: burst.color, opacity: smoke,
    },
    {
      kind: 'glow', position: middle, size: burst.radius * 2, opacity: flash,
    },
  ];
  for (let seed = 0; seed < count; seed++) {
    const isHeart = seed % 3 === 0;
    const color = isHeart ? burst.heart : burst.color;
    const white = mix3(color, WHITE, 2 / 3);
    const height = 1 - 2 * (seed + 0.5) / count;
    const around = Math.sqrt(1 - height * height);
    const angle = seed * GOLDEN_ANGLE + index;
    const reach = (isHeart ? 0.52 : 0.9) * (1 + 0.14 * Math.sin(seed * 2.4));
    const direction = scale3([around * Math.cos(angle), height, around * Math.sin(angle)], reach);
    // The sparks twinkle as they burn out
    const shine = fade * (1 - 0.75 * smoothstep(0.35, 0.65, age) * (0.5 + 0.5 * Math.sin(time * 13 + seed * 2.1)));
    const head = getSparkPlace(direction, time);
    const way = subtract3(head, getSparkPlace(direction, 0.12 * time));
    // The hot part of the trail, which gets shorter as the spark slows down
    const tip = scale3(way, Math.min(1, (6 + 60 * Math.exp(-2 * time)) / Math.max(getLength3(way), 1)));
    const ember = add3(
      getSparkPlace(scale3(direction, 0.8 + 0.3 * Math.sin(seed * 5.3)), time),
      [4 * Math.sin(seed * 7.1), 4 * Math.cos(seed * 3.7) - 5 * age, 0],
    );
    lights.push(
      {
        kind: 'glow',
        position: head,
        size: 16,
        color: color.map((value, channel) => value * HALO_FILTER[channel]) as Vec3,
        opacity: 0.6 * shine,
      },
      createStroke(head, way, 3.6, color, shine * Math.exp(-0.35 * time)),
      createStroke(addScaled3(head, tip, 0.25), tip, 4.6, white, shine),
      {
        kind: 'dot',
        position: ember,
        size: 2.6,
        color: white,
        opacity: shine * (0.6 + 0.4 * Math.sin(time * 11 + seed * 3.3)),
      },
    );
  }
  frame.addLights(...lights);
}

/** `left` is how much of its way up is ahead of the rocket, from 1 to 0 */
function addRocket(frame: GlassFrame, { x, color }: Burst, middle: Vec3, left: number) {
  function getPlace(share: number) {
    return subtract3(middle, [0.3 * x * share, ROCKET_CLIMB * share * share, 0]);
  }

  const head = getPlace(left);
  frame.addLights(
    createStroke(head, subtract3(head, getPlace(left + 0.18)), 4, mix3(color, WHITE, 0.5), 1),
    { kind: 'glow', position: head, size: 26, color },
    { kind: 'dot', position: head, size: 5 },
  );
}

/** A streak of light that `way` leads to its `head`, thinning out at both ends */
function createStroke(head: Vec3, way: Vec3, width: number, color: Vec3, opacity: number): GlassLight {
  const length = 1.3 * Math.max(width, Math.hypot(way[0], way[1]));

  return {
    kind: 'ray',
    position: addScaled3(head, way, -0.5),
    size: length,
    color,
    opacity,
    turn: Math.atan2(way[1], way[0]),
    shape: length / width,
  };
}
