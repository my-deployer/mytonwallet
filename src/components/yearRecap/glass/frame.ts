import type { Vec2, Vec3 } from './math';
import type { GlassMesh } from './mesh';
import type { GlassPose } from './pose';
import type { GlassSurface, GlassTint } from './surfaces';
import type { GlassText } from './typesetter';

export interface GlassBody {
  mesh: GlassMesh;
  pose: GlassPose;
  tint: GlassTint;
  surface: GlassSurface;
  /** How much longer the mesh is along its own axes; its rounded ends keep their shape */
  stretch?: Vec3;
  opacity?: number;
  /** From 0 to 1, how much the body shines by itself */
  light?: number;
  /** The scale at rest of a body that grows, so that its grain grows with it */
  restScale?: number;
  /**
   * A picture from -1 to 1 of the mesh's own space: a round one on both faces of an enamel coin, or a white one on silk
   */
  picture?: GlassPicture;
  noShadow?: boolean;
  /**
   * Makes the body more and more transparent from the place `end` in its own space to `start`, down to `opacity`
   */
  fade?: { start: Vec2; end: Vec2; opacity: number };
}

/** The same picture is uploaded once, so it is kept and not drawn anew for each frame */
export type GlassPicture = HTMLCanvasElement | ImageBitmap;

/** White figures, flat as a page's texts or standing out of a body */
export interface GlassFigures {
  text: GlassText;
  pose: GlassPose;
  light?: Vec3;
  /** The sides away from the lamp */
  dark?: Vec3;
  /**
   * How deep the figures stand, in the text's points, with rounded edges and a shadow; at 0 they are flat and of one
   * color
   */
  depth?: number;
  opacity?: number;
}

/** How far the eye is from the artwork, in points, for a gentle perspective */
export const EYE_DISTANCE = 1300;
/** In the order of the numbers that the shader knows them by */
const LIGHT_KINDS = ['dot', 'ring', 'glow', 'flame', 'ray', 'flake'] as const;

/** A shape of light facing the viewer */
export interface GlassLight {
  kind: typeof LIGHT_KINDS[number];
  position: Vec3;
  /** Its height and width, and the length of a ray */
  size: number;
  color?: Vec3;
  opacity?: number;
  /** In radians */
  turn?: number;
  /** The seconds a flame waves with, or how far a snowflake has tumbled, in radians */
  time?: number;
  /** The length of a ray over its width, or the angle of the axis across a snowflake that it tumbles over */
  shape?: number;
}

/** A glowing line through `points` */
export interface GlassLine {
  points: Vec3[];
  width: number;
  color?: Vec3;
  glow: number;
  opacity?: number;
  /** How much of the opacity the line has at its first point, from where it gathers toward the last one */
  startOpacity?: number;
}

/** A light inside the scene, such as a flame, that colors the bodies around it */
interface GlassLamp {
  position: Vec3;
  /** How far its light goes */
  reach: number;
  color: Vec3;
  strength: number;
}

type GlassItem = { kind: 'body'; body: GlassBody } | { kind: 'figures'; figures: GlassFigures }
  | { kind: 'lights'; lights: GlassLight[] } | { kind: 'line'; line: GlassLine };

/**
 * What a scene shows at one moment, from the farthest item to the nearest. Lengths are in points; the origin is the
 * middle of the artwork's area, y points up and z toward the viewer.
 */
export class GlassFrame {
  readonly items: GlassItem[] = [];
  /** How far above the origin the light behind the artwork stands */
  glowHeight = 0;
  /** Up to four of them light the bodies */
  readonly lamps: GlassLamp[] = [];

  addBodies(...bodies: GlassBody[]) {
    for (const body of bodies) this.items.push({ kind: 'body', body });
  }

  addFigures(figures: GlassFigures) {
    this.items.push({ kind: 'figures', figures });
  }

  addLights(...lights: GlassLight[]) {
    this.items.push({ kind: 'lights', lights });
  }

  addLine(line: GlassLine) {
    this.items.push({ kind: 'line', line });
  }

  /** Adds what another frame holds, moved from its own space by `pose` */
  addScene({ items, lamps }: GlassFrame, pose?: GlassPose) {
    this.items.push(...(pose ? items.map((item) => moveItem(item, pose)) : items));
    this.lamps.push(...(pose
      ? lamps.map((lamp) => ({ ...lamp, position: pose.transform(lamp.position) }))
      : lamps));
  }
}

function moveItem(item: GlassItem, pose: GlassPose): GlassItem {
  switch (item.kind) {
    case 'body':
      return { ...item, body: { ...item.body, pose: pose.place(item.body.pose) } };
    case 'figures':
      return { ...item, figures: { ...item.figures, pose: pose.place(item.figures.pose) } };
    case 'lights':
      return {
        ...item, lights: item.lights.map((light) => ({ ...light, position: pose.transform(light.position) })),
      };
    case 'line':
      return { ...item, line: { ...item.line, points: item.line.points.map((point) => pose.transform(point)) } };
  }
}

export function getLightNumber(kind: GlassLight['kind']) {
  return LIGHT_KINDS.indexOf(kind);
}
