import type { GlassMoment } from '../glass/artwork';
import type { GlassFrame, GlassPicture } from '../glass/frame';
import type { Vec3 } from '../glass/math';
import type { GlassMesh } from '../glass/mesh';
import type { GlassTint } from '../glass/surfaces';

import { scale3, smoothstep } from '../glass/math';
import { createBall, createCylinder, createSheet } from '../glass/mesh';
import { createPose } from '../glass/pose';
import { SURFACES, TINTS } from '../glass/surfaces';
import { inWorkshop } from '../glass/workshop';

const POLE_HEIGHT = 92;
const POLE_RADIUS = 4;
/** The ball on its top */
const KNOB_RADIUS = 9;
const CLOTH_WIDTH = 98;
const CLOTH_HEIGHT = 64;
const CLOTH_THICKNESS = 0.9;
const CLOTH_TINT: GlassTint = { light: [0.20, 0.68, 1], dark: [0, 0.44, 0.98], edge: [0, 0.24, 0.76] };
/**
 * How large the picture printed on the cloth is. What reaches its top and its bottom goes on to the edges of the cloth.
 */
const LOGO_SIZE = 64;
const WAVE_HEIGHT = 7.5;
const WAVE_LENGTH = 66;
const WAVE_PERIOD = 2.2;
/**
 * How far up a wave goes for each step toward the viewer, as they look at it from a little above. The shader knows it
 * too.
 */
const WAVE_SLANT = 0.45;
/** Shapes of the cloth in one period of its wave */
const WAVE_STEPS = 60;

interface FlagParts {
  pole: GlassMesh;
  knob: GlassMesh;
}

const makeCloth = inWorkshop('flagCloth', (step: number, side: number) => Promise.resolve(createCloth(step, side)));

export function makeFlagParts(): FlagParts {
  return { pole: createCylinder(0.36), knob: createBall() };
}

/**
 * A flag on a pole that flies to `side`, 1 for the right and -1 for the left. `logo` is a square picture with a white
 * logo on blue, whose white is printed on it.
 */
export function createFlag({ pole, knob }: FlagParts, side: 1 | -1, logo?: GlassPicture) {
  /** The cloth at each step of its wave */
  const cloths: GlassMesh[] = [];

  function getCloth(step: number) {
    cloths[step] ??= createCloth(step, side);

    return cloths[step];
  }

  return {
    /** Makes the shapes of the cloth ahead of the wave */
    async load() {
      for (let step = 0; step < WAVE_STEPS; step++) {
        if (cloths[step]) continue;
        const cloth = await makeCloth(step, side);
        // The page can have needed it in the meantime
        cloths[step] ??= cloth;
      }
    },

    /** The flag stands on `foot` */
    addTo(frame: GlassFrame, moment: GlassMoment, foot: Vec3, scale: number) {
      const pose = createPose(foot, { roll: -3 * side, scale });
      const step = Math.floor(Math.max(0, moment.time) / WAVE_PERIOD * WAVE_STEPS) % WAVE_STEPS;
      // Its edge is inside the pole all the way down
      const hoist = createPose([side * 1.5, POLE_HEIGHT - 6 - CLOTH_HEIGHT / 2, 0], { yaw: -14 * side });
      const cloth = hoist.place(createPose([side * CLOTH_WIDTH / 2, 0, 0], { scale: LOGO_SIZE / 2 }));
      frame.addBodies(
        {
          mesh: pole,
          pose: pose.place(createPose([0, POLE_HEIGHT / 2, 0], { scale: POLE_RADIUS })),
          tint: TINTS.silver,
          surface: SURFACES.silver,
          stretch: [0, POLE_HEIGHT / POLE_RADIUS - 2, 0],
        },
        {
          mesh: knob,
          pose: pose.place(createPose([0, POLE_HEIGHT + 0.7 * KNOB_RADIUS, 0], { scale: KNOB_RADIUS })),
          tint: TINTS.red,
          surface: SURFACES.lacquer,
        },
        {
          mesh: getCloth(step), pose: pose.place(cloth), tint: CLOTH_TINT, surface: SURFACES.silk, picture: logo,
        },
      );
    },
  };
}

/**
 * The cloth bent by waves at a `step` of their period, which gather from the pole on and lean as the cloth hangs. It
 * faces the viewer, and its measures are in halves of the logo.
 */
function createCloth(step: number, side: number) {
  const phase = step / WAVE_STEPS;

  return createSheet({ rows: 64, sides: 56, thickness: CLOTH_THICKNESS / (LOGO_SIZE / 2) }, (across, along) => {
    const distance = along * CLOTH_WIDTH;
    const turn = 2 * Math.PI * (distance / WAVE_LENGTH - phase);
    const folds = Math.sin(turn + 0.7 * across) + 0.30 * Math.sin(2 * turn + 1.9 * across + 0.9);
    const wave = folds * WAVE_HEIGHT * smoothstep(-4, 62, distance);
    const height = side * across * CLOTH_HEIGHT / 2 - 5 * along * along + WAVE_SLANT * wave;

    return scale3([side * (distance - CLOTH_WIDTH / 2), height, wave], 1 / (LOGO_SIZE / 2));
  });
}
