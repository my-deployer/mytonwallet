import type { Vec3 } from './math';

/** The colors of a matte body */
export interface GlassTint {
  light: Vec3;
  dark: Vec3;
  /** In the folds of the grain */
  edge: Vec3;
}

/** The tiles that `grain.frag` draws, in its order */
export const GRAINS = [
  'plaster', 'snow', 'needles', 'weave', 'wood', 'rock', 'drift', 'wax', 'foil', 'print',
] as const;
/** Laid from three sides, running down around the upright axis, or not there at all */
const WRAPS = ['sides', 'slope', 'none'] as const;
/**
 * Foil has a print of snowflakes on it, pearl shimmers in all colors, light goes through wax, needles are darker at
 * their roots, a tile is as flat as the icons in the app's settings, silver is polished, clear is a thin wall of clear
 * glass, and a pane is a flat piece of glass in one color
 */
const FINISHES = [
  'matt', 'metal', 'foil', 'pearl', 'wax', 'needles', 'tile', 'silver', 'silk', 'clear', 'pane',
] as const;

interface SurfaceOptions {
  grain?: typeof GRAINS[number];
  /** The points a tile takes */
  tile?: number;
  relief?: number;
  /** How much the color differs along the grain */
  tone?: number;
  /** How far light gets into it */
  softness?: number;
  wrap?: typeof WRAPS[number];
  /** How much of the edge's color is in the folds of its mesh, whose normals are as long as a place is open */
  folds?: number;
  /** How high drifts rise on it, in points */
  drift?: number;
  /** How bright the wide soft highlight on it is */
  sheen?: number;
  finish?: typeof FINISHES[number];
}

/** What a body is made of, with the numbers that the shader knows its grain, wrap and finish by */
export type GlassSurface = ReturnType<typeof createSurface>;

export const TINTS = {
  blue: { light: [0.16, 0.56, 0.98], dark: [0.02, 0.30, 0.86], edge: [0.02, 0.20, 0.66] },
  green: { light: [0.36, 0.74, 0.42], dark: [0.12, 0.54, 0.28], edge: [0.06, 0.36, 0.20] },
  red: { light: [0.92, 0.36, 0.32], dark: [0.78, 0.16, 0.17], edge: [0.54, 0.08, 0.10] },
  gold: { light: [1, 0.80, 0.24], dark: [0.95, 0.64, 0.08], edge: [0.72, 0.42, 0.04] },
  fir: { light: [0.19, 0.57, 0.28], dark: [0.045, 0.365, 0.19], edge: [0.01, 0.21, 0.12] },
  /** The deep of a fir between its twigs */
  bough: { light: [0.07, 0.36, 0.22], dark: [0.01, 0.22, 0.15], edge: [0.01, 0.15, 0.10] },
  wood: { light: [0.80, 0.53, 0.32], dark: [0.50, 0.28, 0.14], edge: [0.37, 0.19, 0.09] },
  sugar: { light: [1, 0.99, 0.97], dark: [0.84, 0.88, 0.96], edge: [0.66, 0.72, 0.86] },
  pearl: { light: [0.95, 0.98, 1], dark: [0.36, 0.50, 0.68], edge: [0.36, 0.50, 0.68] },
  brass: { light: [1, 0.87, 0.55], dark: [0.62, 0.42, 0.15], edge: [0.50, 0.32, 0.10] },
  silver: { light: [0.80, 0.84, 0.91], dark: [0.34, 0.39, 0.52], edge: [0.34, 0.39, 0.52] },
  /** With a deep shade, which shows how it swells */
  snow: { light: [0.97, 0.985, 1], dark: [0.68, 0.80, 1], edge: [0.58, 0.71, 1] },
  clear: { light: [0.93, 0.97, 1], dark: [0.66, 0.76, 1], edge: [0.72, 0.82, 1] },
} satisfies Record<string, GlassTint>;

/**
 * Metal, wrapping foil and pearl mirror the sky a little: the look of the rest is in the grain and in how light spreads
 * on it
 */
export const SURFACES = {
  paint: createSurface({ relief: 0.5, tone: 0.10 }),
  /** What the logo's coin on the wallet's first screen is made of */
  enamel: createSurface({ wrap: 'none' }),
  /** Smooth fresh snow, with a blue shade in the folds between its swells */
  snow: createSurface({
    grain: 'snow', tile: 60, relief: 0.8, tone: 0.03, softness: 0.45, folds: 1, drift: 1.2,
  }),
  bough: createSurface({
    grain: 'needles', tile: 92, relief: 1.7, tone: 0.40, softness: 0.25, wrap: 'slope',
  }),
  needles: createSurface({ tile: 46, softness: 0.35, finish: 'needles' }),
  /** Thin cloth, on whose front a picture is printed */
  silk: createSurface({ grain: 'weave', tile: 11, relief: 0.10, softness: 0.5, finish: 'silk' }),
  wood: createSurface({ grain: 'wood', tile: 70, relief: 0.6, tone: 0.24, wrap: 'slope', folds: 1 }),
  ice: createSurface({ grain: 'rock', tile: 300, relief: 0.7, tone: 0.10, softness: 0.12 }),
  /** From the tint's light color at the top to the dark one at the bottom, just as they are */
  tile: createSurface({ finish: 'tile' }),
  /** Of what is behind it, only the sky shows through it */
  pane: createSurface({ finish: 'pane' }),
  /** Wrapping paper of a box */
  foil: createSurface({ grain: 'foil', tile: 38, relief: 4.2, finish: 'foil' }),
  /** The same foil around a large box, on which its folds are wider */
  wrapping: createSurface({ grain: 'foil', tile: 70, relief: 1.1, finish: 'foil' }),
  pearl: createSurface({ grain: 'foil', tile: 60, relief: 0.25, finish: 'pearl' }),
  lacquer: createSurface({ relief: 0.12, tone: 0.04, softness: 0.15, sheen: 0.34 }),
  brass: createSurface({ relief: 0.12, finish: 'metal' }),
  silver: createSurface({ finish: 'silver' }),
  wax: createSurface({ grain: 'wax', tile: 130, relief: 0.8, tone: 0.10, softness: 0.75, finish: 'wax' }),
  /** The wall of a glass ball. It goes after all that is seen through it and hides nothing. */
  clear: createSurface({ wrap: 'none', finish: 'clear' }),
};

function createSurface({
  grain = 'plaster', tile = 90, relief = 0, tone = 0, softness = 0.1, wrap = 'sides', folds = 0, drift = 0, sheen = 0,
  finish = 'matt',
}: SurfaceOptions) {
  return {
    grain: GRAINS.indexOf(grain),
    tile,
    relief,
    tone,
    softness,
    wrap: WRAPS.indexOf(wrap),
    folds,
    drift,
    sheen,
    finish: FINISHES.indexOf(finish),
    isClear: finish === 'clear',
  };
}

export function createEvenTint(color: Vec3): GlassTint {
  return { light: color, dark: color, edge: color };
}
