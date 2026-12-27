import type GarlandSimulation from './GarlandSimulation';

import { clamp, lerp } from '../../../util/math';

import {
  BOX_ANGLE,
  BOX_X,
  BOX_Y,
  BULB_COUNT,
  BULB_SCALE,
  GARLAND_CARD_WIDTH,
  GarlandMode,
  LIGHT_COLORS,
  PALETTE_SIZE,
  SOCKET_LENGTH,
} from './GarlandSimulation';

export interface GarlandView {
  /** The tilt of the card from `useCardPress`: the side that moves away from the viewer, from -1 to 1 in screen axes */
  tiltX: number;
  tiltY: number;
  isLightCard?: boolean;
  hasLens?: boolean;
}

/** An affine transform from a bulb's own units to card units: [a, b, c, d, e, f], as `DOMMatrix` and `setTransform` */
export type BulbMatrix = [number, number, number, number, number, number];

type SpriteStop = [offset: number, red: number, green: number, blue: number, alpha: number];
type AlphaStop = [offset: number, alpha: number];
type HaloStop = [offset: number, alpha: number, white: number];
type FilamentStop = [offset: number, white: number, alpha: number];

interface AnchoredSprite {
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
}

interface LightSprites {
  pools: HTMLCanvasElement[];
  halos: HTMLCanvasElement[];
  filaments: HTMLCanvasElement[];
  glint: HTMLCanvasElement;
  sparkGlow: HTMLCanvasElement;
  sparkHalos: HTMLCanvasElement[];
  sparkColors: string[];
}

// The canvas reaches past the card so the light and a bulb that flies up or is lifted are not cut, in card units
const CANVAS_LEFT = -24;
const CANVAS_TOP = -44;
export const CANVAS_WIDTH = 426;
export const CANVAS_HEIGHT = 154;

// The bulb sprite's box in the bulb's own units, which are the sprite's: from the top of the socket with the axis down.
// `writeBulbMatrix` scales them by `BULB_SCALE` into card units.
export const BULB_BOX = { left: -10, top: -3, width: 20, height: 32 };
// The glass, as an ellipse in the same units
export const GLASS_CENTER = 15.5;
export const GLASS_RADIUS_X = 7.1;
export const GLASS_RADIUS_Y = 9.8;

const CARD_HEIGHT = 238;

const ATLAS_SCALE = 4;
const BULB_SPRITE = { width: 80, height: 128, anchorX: 40, anchorY: 12, onY: 128 };
const BULB_SHADOW_SPRITE = { x: 0, y: 256, width: 116, height: 164, anchorX: 58, anchorY: 30 };
const BOX_SPRITE = { x: 116, y: 256, width: 88, height: 64 };
const BOX_SHADOW_SPRITE = { x: 204, y: 256, width: 136, height: 112 };

// Heights over the card, which set how far a part shifts when the card tilts
const WIRE_Z = 6;
const SOCKET_Z = 7;
const GLASS_Z = 10;
const BOX_Z = 4;
const LIFT_SOCKET_Z = 5;
const LIFT_GLASS_Z = 10;
const LIFT_SCALE = 2;
const LIFT_SHADOW_ALPHA = 0.3;
const LIFT_SHADOW_SHIFT = 0.8;
const LIFT_SHADOW_SCALE = 0.25;
const LENS_GLASS_ALPHA = 0.08;
const LENS_FILAMENT_DIM = 0.4;
const PARALLAX = 0.45;
const SHADOW_TILT = 0.12;
const PERSPECTIVE_SCALE = 0.004;

const MIN_WEIGHT = 0.01;
const MIN_INTENSITY = 0.01;
const FILAMENT_Y = 13;

const HALO_RADIUS = 34;
const HALO_ALPHA = 0.9;
const HALO_STOPS: HaloStop[] = [
  [0, 1, 0.55], [0.06, 0.85, 0.35], [0.12, 0.55, 0.15], [0.25, 0.25, 0], [0.45, 0.09, 0], [0.7, 0.03, 0], [1, 0, 0],
];
const POOL_X = 1.5 * BULB_SCALE;
const POOL_Y = 5 * BULB_SCALE;
const POOL_RADIUS_X = 20 * BULB_SCALE;
const POOL_RADIUS_Y = 13 * BULB_SCALE;
const POOL_ALPHA = 0.45;
const POOL_STOPS: AlphaStop[] = [[0, 1], [0.5, 1 / 3], [1, 0]];
const FILAMENT_RADIUS = 5;
const FILAMENT_ALPHA = 0.9;
const FILAMENT_STOPS: FilamentStop[] = [[0, 0.85, 1], [0.35, 0.4, 0.45], [1, 0, 0]];
const LIGHT_CARD_HALO = 0.7;
const LIGHT_CARD_POOL = 1.3;
// How deeply each palette color tints the lit glass: the warm white of the `Warm` mode tints its pale glass only
// lightly, and the colored bulbs need a full tint or they look pastel
const GLASS_TINTS = [1, 1, 1, 1, 1, 0.45];
// The warm white light glows yellow-white like a filament lamp: a dimmer white-hot middle and no reddish spill
const HALO_WHITES = [1, 1, 1, 1, 1, 0.2];
const FILAMENT_SHARES = [1, 1, 1, 1, 1, 0.35];
const TINT_STOPS: AlphaStop[] = [[0, 0.15], [0.55, 0.55], [0.9, 0.6], [1, 0]];
const TINT_MAX_ALPHA = 0.6;
const GLINT_X = 0.6;
const GLINT_Y = 18.6;
const GLINT_RADIUS = 1.1;
const GLINT_ALPHA = 0.35;
const GLINT_TILT = 0.8;
const GLINT_STOPS: SpriteStop[] = [[0, 1, 1, 1, 1], [1, 1, 1, 1, 0]];

const BULB_SHADOW_X = 1.5;
const BULB_SHADOW_Y = 3.2;
const BOX_SHADOW_X = 1.5;
const BOX_SHADOW_Y = 3.5;
const BOX_PRESS_SCALE = 0.05;
const LED_X = 4.2;
const LED_Y = -1.6;
const LED_RADIUS = 1;
const LED_MIN_ALPHA = 0.4;
const LED_GLOW_RADIUS = 4.5;
const LED_GLOW_ALPHA = 0.7;
const WIRE_COLOR = '#12201a';
const WIRE_WIDTH = 1.6;
const WIRE_SHINE_COLOR = 'rgba(255, 255, 255, 0.25)';
const WIRE_SHINE_WIDTH = 0.55;
const WIRE_SHINE_DASH = [1.4, 1.9];
const NO_DASH: number[] = [];
const WIRE_SHINE_X = -0.25;
const WIRE_SHINE_Y = -0.35;
const CAP_LENGTH = 2.2;
const CAP_WIDTH = 1.6;
const CORE_COLOR = '#d08a4a';
const CORE_LENGTH = 1.3;
const CORE_WIDTH = 0.7;
const SPARK_HOT_COLOR = [1, 1, 0.9];
const SPARK_COOL_COLOR = [1, 0.7, 0.25];
const SPARK_COLOR_STEPS = 16;
const SPARK_RADIUS = 1.5;
const SPARK_HALO_RADIUS = 4.5;
const SPARK_HALO_ALPHA = 0.4;
const SPARK_TAIL = 0.045;
const SPARK_TAIL_WIDTH = 1;
const SPARK_TAIL_ALPHA = 0.8;
const SPARK_GLOW_SPRITE_RADIUS = 32;
const SPARK_GLOW_MIDDLE = 0.4;
const SPARK_GLOW_MIDDLE_ALPHA = 0.35;

const SPRITE_DENSITY = 6;
const MIN_SPRITE_SIZE = 16;
const MAX_SPRITE_SIZE = 192;
const CHANNEL_MAX = 255;
const RAINBOW_COLOR_KEY_MASK = 0xF0F0F0;

let lightSprites: LightSprites | undefined;

/**
 * Draws the garland on two canvases over the card: the parts on `context`, and their light on `lightContext`,
 * which the page adds to the card under it
 */
export default class GarlandRenderer {
  private readonly context: CanvasRenderingContext2D;

  private readonly lightContext: CanvasRenderingContext2D;

  private readonly bulbMatrices: BulbMatrix[] = Array.from({ length: BULB_COUNT }, () => [1, 0, 0, 1, 0, 0]);

  private readonly shadowMatrix: BulbMatrix = [1, 0, 0, 1, 0, 0];

  private readonly color = new Float32Array(3);

  private readonly tintGradients: (CanvasGradient | undefined)[] = new Array(BULB_COUNT).fill(undefined);

  private readonly tintColors = new Int32Array(BULB_COUNT).fill(-1);

  private readonly tintStrengths = new Float32Array(BULB_COUNT);

  private ledGlow?: CanvasGradient;

  private ledFill = '';

  private ledColor = -1;

  constructor(context: CanvasRenderingContext2D, lightContext: CanvasRenderingContext2D) {
    this.context = context;
    this.lightContext = lightContext;
  }

  draw(atlas: HTMLImageElement, simulation: GarlandSimulation, view: GarlandView, scale: number, lightScale: number) {
    const { context, lightContext } = this;
    const sprites = getLightSprites();
    clearCanvas(context, scale);
    clearCanvas(lightContext, lightScale);

    for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
      writeBulbMatrix(this.bulbMatrices[bulb], simulation, bulb, view, PARALLAX, 0, 0, 1, true);
    }

    const wireShiftX = view.tiltX * WIRE_Z * PARALLAX;
    const wireShiftY = view.tiltY * WIRE_Z * PARALLAX;
    const boxX = BOX_X + view.tiltX * BOX_Z * PARALLAX;
    const boxY = BOX_Y + view.tiltY * BOX_Z * PARALLAX;
    const boxScale = (1 - simulation.boxPress * BOX_PRESS_SCALE) * getPerspectiveScale(view, BOX_Z, boxX, boxY)
      * BULB_SCALE;
    this.updateLedColor(simulation);

    this.drawBulbShadows(atlas, simulation, view);
    drawSprite(
      context, atlas, BOX_SHADOW_SPRITE,
      BOX_X + BOX_SHADOW_X + view.tiltX * BOX_Z * SHADOW_TILT,
      BOX_Y + BOX_SHADOW_Y + view.tiltY * BOX_Z * SHADOW_TILT,
      BOX_ANGLE, BULB_SCALE,
    );
    drawWire(context, simulation, wireShiftX, wireShiftY, boxX, boxY);
    this.drawBulbs(atlas, simulation, view, sprites);
    this.drawBox(atlas, simulation, boxX, boxY, boxScale);

    lightContext.globalCompositeOperation = 'lighter';
    drawPools(lightContext, simulation, view, sprites);
    this.drawHalos(simulation, view, sprites);
    this.drawFilaments(simulation, view, sprites);
    this.drawLed(simulation, boxX, boxY, boxScale);
    drawSparks(lightContext, simulation, wireShiftX, wireShiftY, sprites);
    lightContext.globalCompositeOperation = 'source-over';
    lightContext.globalAlpha = 1;
  }

  getBulbMatrix(bulb: number): Readonly<BulbMatrix> {
    return this.bulbMatrices[bulb];
  }

  private drawBulbShadows(atlas: HTMLImageElement, simulation: GarlandSimulation, view: GarlandView) {
    const { context, shadowMatrix: matrix } = this;

    for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
      const opacity = simulation.opacity[simulation.ropeCount + bulb];
      if (!opacity) continue;

      const lift = simulation.lift[bulb];
      const shift = 1 + lift * LIFT_SHADOW_SHIFT;
      context.save();
      context.globalAlpha = (1 - lift * LIFT_SHADOW_ALPHA) * opacity;
      const scale = 1 + lift * LIFT_SHADOW_SCALE;
      writeBulbMatrix(
        matrix, simulation, bulb, view, SHADOW_TILT, BULB_SHADOW_X * shift, BULB_SHADOW_Y * shift, scale, false,
      );
      context.transform(...matrix);
      drawAnchoredSprite(context, atlas, BULB_SHADOW_SPRITE, BULB_SHADOW_SPRITE.x, BULB_SHADOW_SPRITE.y);
      context.restore();
    }
  }

  private drawBulbs(atlas: HTMLImageElement, simulation: GarlandSimulation, view: GarlandView, sprites: LightSprites) {
    const { context } = this;
    const glintX = GLINT_X - view.tiltX * GLINT_TILT;
    const glintY = GLINT_Y - view.tiltY * GLINT_TILT;

    for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
      const opacity = simulation.opacity[simulation.ropeCount + bulb];
      if (!opacity) continue;

      const matrix = this.bulbMatrices[bulb];
      context.save();
      context.transform(...matrix);
      const glassAlpha = view.hasLens ? lerp(1, LENS_GLASS_ALPHA, simulation.lift[bulb]) : 1;
      const level = simulation.intensity[bulb];

      if (glassAlpha < 1) {
        drawClippedBulbLayers(context, atlas, simulation, bulb, level, opacity, BULB_BOX.top, SOCKET_LENGTH);
        drawClippedBulbLayers(
          context, atlas, simulation, bulb, level, glassAlpha * opacity, SOCKET_LENGTH, BULB_BOX.top + BULB_BOX.height,
        );
      } else {
        drawBulbLayers(context, atlas, simulation, bulb, level, opacity);
      }

      if (level >= MIN_INTENSITY) this.drawTint(simulation, bulb, level * simulation.shimmer[bulb] * glassAlpha);

      context.globalAlpha = GLINT_ALPHA * opacity;
      context.drawImage(
        sprites.glint, glintX - GLINT_RADIUS, glintY - GLINT_RADIUS, GLINT_RADIUS * 2, GLINT_RADIUS * 2,
      );
      context.restore();
    }

    context.globalAlpha = 1;
  }

  private drawTint(simulation: GarlandSimulation, bulb: number, level: number) {
    const { context, color } = this;
    mixBulbColor(color, simulation, bulb);
    const packedColor = packColor(color);
    const colorKey = getColorKey(simulation, packedColor);
    const strength = level * getPaletteShare(simulation, bulb, GLASS_TINTS);
    // Stops that the strength would push past full alpha are clipped, so such a gradient holds the strength itself
    const clippedStrength = strength * TINT_MAX_ALPHA > 1 ? strength : 0;
    let gradient = this.tintGradients[bulb];
    if (!gradient || this.tintColors[bulb] !== colorKey || this.tintStrengths[bulb] !== clippedStrength) {
      gradient = context.createRadialGradient(0, 0, 0, 0, 0, GLASS_RADIUS_X);

      for (const [offset, alpha] of TINT_STOPS) {
        const stopAlpha = clippedStrength ? Math.min(1, clippedStrength * alpha) : alpha / TINT_MAX_ALPHA;
        gradient.addColorStop(offset, formatColor(packedColor, stopAlpha));
      }

      this.tintGradients[bulb] = gradient;
      this.tintColors[bulb] = colorKey;
      this.tintStrengths[bulb] = clippedStrength;
    }

    context.save();
    traceGlass(context);
    context.clip();
    context.translate(0, GLASS_CENTER);
    context.scale(1, GLASS_RADIUS_Y / GLASS_RADIUS_X);
    context.globalAlpha = clippedStrength ? 1 : strength * TINT_MAX_ALPHA;
    context.fillStyle = gradient;
    context.fillRect(-GLASS_RADIUS_X, -GLASS_RADIUS_X, GLASS_RADIUS_X * 2, GLASS_RADIUS_X * 2);
    context.restore();
  }

  private drawBox(atlas: HTMLImageElement, simulation: GarlandSimulation, x: number, y: number, scale: number) {
    const { context } = this;
    context.save();
    transformToBox(context, x, y, scale);
    drawSprite(context, atlas, BOX_SPRITE, 0, 0, 0, 1);

    context.beginPath();
    context.arc(LED_X, LED_Y, LED_RADIUS, 0, Math.PI * 2);
    context.globalAlpha = lerp(LED_MIN_ALPHA, 1, simulation.ledLevel);
    context.fillStyle = this.ledFill;
    context.fill();
    context.restore();
  }

  private drawHalos(simulation: GarlandSimulation, view: GarlandView, sprites: LightSprites) {
    const { intensity, shimmer } = simulation;
    const alpha = HALO_ALPHA * (view.isLightCard ? LIGHT_CARD_HALO : 1);

    for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
      const level = intensity[bulb] * shimmer[bulb];
      if (level < MIN_INTENSITY) continue;

      const matrix = this.bulbMatrices[bulb];
      const centerX = matrix[2] * GLASS_CENTER + matrix[4];
      const centerY = matrix[3] * GLASS_CENTER + matrix[5];
      const halo = HALO_RADIUS * Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));
      drawPaletteLight(
        this.lightContext, simulation, bulb, sprites.halos, centerX - halo, centerY - halo, halo * 2, halo * 2,
        level * alpha,
      );
    }
  }

  private drawFilaments(simulation: GarlandSimulation, view: GarlandView, sprites: LightSprites) {
    const { lightContext } = this;
    const { intensity, shimmer } = simulation;

    for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
      const lens = view.hasLens ? simulation.lift[bulb] * LENS_FILAMENT_DIM : 0;
      const level = intensity[bulb] * shimmer[bulb] * (1 - lens);
      if (level * getPaletteShare(simulation, bulb, FILAMENT_SHARES) < MIN_INTENSITY) continue;

      const matrix = this.bulbMatrices[bulb];
      lightContext.save();
      lightContext.transform(...matrix);
      drawPaletteLight(
        lightContext, simulation, bulb, sprites.filaments,
        -FILAMENT_RADIUS, FILAMENT_Y - FILAMENT_RADIUS, FILAMENT_RADIUS * 2, FILAMENT_RADIUS * 2,
        level * FILAMENT_ALPHA, FILAMENT_SHARES,
      );
      lightContext.restore();
    }
  }

  private drawLed(simulation: GarlandSimulation, x: number, y: number, scale: number) {
    const { lightContext } = this;
    lightContext.save();
    transformToBox(lightContext, x, y, scale);
    lightContext.globalAlpha = simulation.ledLevel * LED_GLOW_ALPHA;
    lightContext.fillStyle = this.ledGlow!;
    lightContext.fillRect(LED_X - LED_GLOW_RADIUS, LED_Y - LED_GLOW_RADIUS, LED_GLOW_RADIUS * 2, LED_GLOW_RADIUS * 2);
    lightContext.restore();
  }

  private updateLedColor(simulation: GarlandSimulation) {
    const packedColor = packColor(simulation.ledColor);
    const colorKey = getColorKey(simulation, packedColor);
    if (colorKey === this.ledColor) return;

    this.ledColor = colorKey;
    this.ledFill = formatColor(packedColor, 1);
    this.ledGlow = this.lightContext.createRadialGradient(LED_X, LED_Y, 0, LED_X, LED_Y, LED_GLOW_RADIUS);
    this.ledGlow.addColorStop(0, this.ledFill);
    this.ledGlow.addColorStop(1, formatColor(packedColor, 0));
  }
}

function clearCanvas(context: CanvasRenderingContext2D, scale: number) {
  const { canvas } = context;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalAlpha = 1;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.setTransform(scale, 0, 0, scale, -CANVAS_LEFT * scale, -CANVAS_TOP * scale);
}

function drawWire(
  context: CanvasRenderingContext2D,
  simulation: GarlandSimulation,
  shiftX: number,
  shiftY: number,
  boxX: number,
  boxY: number,
) {
  const { x, y, ropeCount } = simulation;
  const localBoxX = boxX - shiftX;
  const localBoxY = boxY - shiftY;
  const last = ropeCount - 1;
  const angle = Math.atan2(y[last] - y[last - 1], x[last] - x[last - 1]);

  context.save();
  context.translate(shiftX, shiftY);
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.strokeStyle = WIRE_COLOR;
  context.lineWidth = WIRE_WIDTH;
  strokeWire(context, simulation, localBoxX, localBoxY, true);

  context.save();
  context.translate(x[last], y[last]);
  context.rotate(angle);
  traceCap(context);
  context.fillStyle = WIRE_COLOR;
  context.fill();
  context.restore();

  context.translate(WIRE_SHINE_X, WIRE_SHINE_Y);
  context.setLineDash(WIRE_SHINE_DASH);
  context.strokeStyle = WIRE_SHINE_COLOR;
  context.lineWidth = WIRE_SHINE_WIDTH;
  strokeWire(context, simulation, localBoxX, localBoxY, false);
  context.setLineDash(NO_DASH);
  context.translate(x[last], y[last]);
  context.rotate(angle);
  context.fillStyle = WIRE_SHINE_COLOR;
  context.fillRect(
    -CAP_LENGTH / 2 + WIRE_SHINE_WIDTH, -WIRE_SHINE_WIDTH / 2, CAP_LENGTH - WIRE_SHINE_WIDTH * 2, WIRE_SHINE_WIDTH,
  );
  context.restore();
}

function traceCap(context: CanvasRenderingContext2D) {
  const radius = CAP_WIDTH / 2;
  const centerX = CAP_LENGTH / 2 - radius;
  context.beginPath();
  context.arc(-centerX, 0, radius, Math.PI / 2, Math.PI * 1.5);
  context.arc(centerX, 0, radius, Math.PI * 1.5, Math.PI / 2);
  context.closePath();
}

function strokeWire(
  context: CanvasRenderingContext2D,
  simulation: GarlandSimulation,
  boxX: number,
  boxY: number,
  shouldDrawTornEnds: boolean,
) {
  const { ropeCount, tornLinks, opacity } = simulation;
  const last = ropeCount - 1;
  let from = 0;

  for (let to = 0; to <= last; to++) {
    if (to < last && !tornLinks[to]) continue;

    // The piece at the box hangs from it even when it is one node long
    if (opacity[from] && (to > from || !from)) {
      context.globalAlpha = opacity[from];
      tracePiece(context, simulation, from, to, boxX, boxY);
      context.stroke();
      if (shouldDrawTornEnds && to > from) drawTornEnds(context, simulation, from, to);
    }

    from = to + 1;
  }

  context.globalAlpha = 1;
}

function tracePiece(
  context: CanvasRenderingContext2D,
  simulation: GarlandSimulation,
  from: number,
  to: number,
  boxX: number,
  boxY: number,
) {
  const { x, y } = simulation;
  context.beginPath();

  if (from) {
    context.moveTo(x[from], y[from]);
    context.lineTo((x[from] + x[from + 1]) / 2, (y[from] + y[from + 1]) / 2);
  } else {
    context.moveTo(boxX, boxY);
    context.lineTo(x[0], y[0]);
  }

  for (let node = from + 1; node < to; node++) {
    context.quadraticCurveTo(x[node], y[node], (x[node] + x[node + 1]) / 2, (y[node] + y[node + 1]) / 2);
  }

  context.lineTo(x[to], y[to]);
}

function drawTornEnds(context: CanvasRenderingContext2D, simulation: GarlandSimulation, from: number, to: number) {
  context.save();
  context.strokeStyle = CORE_COLOR;
  context.lineWidth = CORE_WIDTH;
  drawTornEnd(context, simulation, from, from + 1);
  drawTornEnd(context, simulation, to, to - 1);
  context.restore();
}

function drawTornEnd(context: CanvasRenderingContext2D, simulation: GarlandSimulation, end: number, inner: number) {
  const { x, y, ropeCount } = simulation;
  if (!end || end === ropeCount - 1) return;

  const deltaX = x[end] - x[inner];
  const deltaY = y[end] - y[inner];
  const length = Math.hypot(deltaX, deltaY) || 1;
  context.beginPath();
  context.moveTo(x[end], y[end]);
  context.lineTo(x[end] + deltaX / length * CORE_LENGTH, y[end] + deltaY / length * CORE_LENGTH);
  context.stroke();
}

function drawClippedBulbLayers(
  context: CanvasRenderingContext2D,
  atlas: HTMLImageElement,
  simulation: GarlandSimulation,
  bulb: number,
  level: number,
  alpha: number,
  top: number,
  bottom: number,
) {
  context.save();
  context.beginPath();
  context.rect(BULB_BOX.left, top, BULB_BOX.width, bottom - top);
  context.clip();
  drawBulbLayers(context, atlas, simulation, bulb, level, alpha);
  context.restore();
}

function drawBulbLayers(
  context: CanvasRenderingContext2D,
  atlas: HTMLImageElement,
  simulation: GarlandSimulation,
  bulb: number,
  level: number,
  alpha: number,
) {
  drawBulbLayer(context, atlas, simulation, bulb, 0, alpha);
  if (level >= MIN_INTENSITY) drawBulbLayer(context, atlas, simulation, bulb, BULB_SPRITE.onY, level * alpha);
}

// Blends the palette sprites by their weights: each next sprite covers the sum so far in its share of it
function drawBulbLayer(
  context: CanvasRenderingContext2D,
  atlas: HTMLImageElement,
  simulation: GarlandSimulation,
  bulb: number,
  spriteY: number,
  alpha: number,
) {
  let sum = 0;

  for (let color = 0; color < PALETTE_SIZE; color++) {
    const weight = simulation.colorWeights[bulb * PALETTE_SIZE + color];
    if (weight < MIN_WEIGHT) continue;

    sum += weight;
    context.globalAlpha = Math.min(1, alpha * (weight / sum));
    drawAnchoredSprite(context, atlas, BULB_SPRITE, color * BULB_SPRITE.width, spriteY);
  }
}

function drawAnchoredSprite(
  context: CanvasRenderingContext2D,
  atlas: HTMLImageElement,
  sprite: AnchoredSprite,
  spriteX: number,
  spriteY: number,
) {
  context.drawImage(
    atlas, spriteX, spriteY, sprite.width, sprite.height,
    -sprite.anchorX / ATLAS_SCALE, -sprite.anchorY / ATLAS_SCALE,
    sprite.width / ATLAS_SCALE, sprite.height / ATLAS_SCALE,
  );
}

function traceGlass(context: CanvasRenderingContext2D) {
  context.beginPath();
  context.ellipse(0, GLASS_CENTER, GLASS_RADIUS_X, GLASS_RADIUS_Y, 0, 0, Math.PI * 2);
}

function drawPools(
  context: CanvasRenderingContext2D,
  simulation: GarlandSimulation,
  view: GarlandView,
  sprites: LightSprites,
) {
  const {
    x, y, ropeCount, intensity, shimmer,
  } = simulation;
  const alpha = POOL_ALPHA * (view.isLightCard ? LIGHT_CARD_POOL : 1);

  for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
    const level = intensity[bulb] * shimmer[bulb];
    if (level < MIN_INTENSITY) continue;

    const bulbNode = ropeCount + bulb;
    const left = x[bulbNode] + POOL_X - POOL_RADIUS_X;
    const top = y[bulbNode] + POOL_Y - POOL_RADIUS_Y;
    drawPaletteLight(
      context, simulation, bulb, sprites.pools, left, top, POOL_RADIUS_X * 2, POOL_RADIUS_Y * 2, level * alpha,
    );
  }
}

function drawSparks(
  context: CanvasRenderingContext2D,
  simulation: GarlandSimulation,
  shiftX: number,
  shiftY: number,
  sprites: LightSprites,
) {
  if (!simulation.sparkCount && !simulation.sparkGlowCount) return;

  context.save();
  context.translate(shiftX, shiftY);

  for (let glow = 0; glow < simulation.sparkGlowCount; glow++) {
    const radius = simulation.sparkGlowRadius[glow];
    context.globalAlpha = 1 - simulation.sparkGlowAge[glow] / simulation.sparkGlowLife[glow];
    context.drawImage(
      sprites.sparkGlow,
      simulation.sparkGlowX[glow] - radius, simulation.sparkGlowY[glow] - radius, radius * 2, radius * 2,
    );
  }

  context.lineCap = 'round';
  context.lineWidth = SPARK_TAIL_WIDTH;

  for (let spark = 0; spark < simulation.sparkCount; spark++) {
    const x = simulation.sparkX[spark];
    const y = simulation.sparkY[spark];
    const age = simulation.sparkAge[spark] / simulation.sparkLife[spark];
    const step = Math.round(age * (SPARK_COLOR_STEPS - 1));
    const alpha = 1 - age;
    context.beginPath();
    context.moveTo(x, y);
    const tailX = x - simulation.sparkVelocityX[spark] * SPARK_TAIL;
    const tailY = y - simulation.sparkVelocityY[spark] * SPARK_TAIL;
    context.lineTo(tailX, tailY);
    context.globalAlpha = alpha * SPARK_TAIL_ALPHA;
    context.strokeStyle = sprites.sparkColors[step];
    context.stroke();
    context.globalAlpha = alpha * SPARK_HALO_ALPHA;
    context.drawImage(
      sprites.sparkHalos[step],
      x - SPARK_HALO_RADIUS, y - SPARK_HALO_RADIUS, SPARK_HALO_RADIUS * 2, SPARK_HALO_RADIUS * 2,
    );
    context.beginPath();
    context.arc(x, y, SPARK_RADIUS, 0, Math.PI * 2);
    context.globalAlpha = alpha;
    context.fillStyle = sprites.sparkColors[step];
    context.fill();
  }

  context.restore();
}

function drawPaletteLight(
  context: CanvasRenderingContext2D,
  simulation: GarlandSimulation,
  bulb: number,
  sprites: HTMLCanvasElement[],
  x: number,
  y: number,
  width: number,
  height: number,
  alpha: number,
  shares?: number[],
) {
  for (let color = 0; color < PALETTE_SIZE; color++) {
    const weight = simulation.colorWeights[bulb * PALETTE_SIZE + color];
    if (weight < MIN_WEIGHT) continue;

    drawLight(context, sprites[color], x, y, width, height, alpha * weight * (shares ? shares[color] : 1));
  }
}

// `lighter` adds the light up, so an alpha over 1 takes several passes
function drawLight(
  context: CanvasRenderingContext2D,
  sprite: HTMLCanvasElement,
  x: number,
  y: number,
  width: number,
  height: number,
  alpha: number,
) {
  for (let rest = alpha; rest > 0; rest--) {
    context.globalAlpha = Math.min(1, rest);
    context.drawImage(sprite, x, y, width, height);
  }
}

function drawSprite(
  context: CanvasRenderingContext2D,
  atlas: HTMLImageElement,
  sprite: { x: number; y: number; width: number; height: number },
  centerX: number,
  centerY: number,
  angle: number,
  scale: number,
) {
  const width = sprite.width / ATLAS_SCALE;
  const height = sprite.height / ATLAS_SCALE;
  context.save();
  context.translate(centerX, centerY);
  context.rotate(angle);
  context.scale(scale, scale);
  context.drawImage(atlas, sprite.x, sprite.y, sprite.width, sprite.height, -width / 2, -height / 2, width, height);
  context.restore();
}

function transformToBox(context: CanvasRenderingContext2D, x: number, y: number, scale: number) {
  context.translate(x, y);
  context.rotate(BOX_ANGLE);
  context.scale(scale, scale);
}

/**
 * The transform from the bulb's own units, with the origin at the top of its socket and the axis down, to card units.
 * The socket and the glass shift by their heights over the card times `depth`, so a bulb leans towards the side of
 * the card that moves away. A lifted bulb rises, grows around the middle of its glass and stretches with its motion.
 */
function writeBulbMatrix(
  out: BulbMatrix,
  simulation: GarlandSimulation,
  bulb: number,
  view: GarlandView,
  depth: number,
  shiftX: number,
  shiftY: number,
  extraScale: number,
  shouldApplyPerspective: boolean,
) {
  const { x, y, attach, ropeCount } = simulation;
  const socket = attach[bulb];
  const bulbNode = ropeCount + bulb;
  const lift = simulation.lift[bulb];
  const socketZ = (SOCKET_Z + lift * LIFT_SOCKET_Z) * depth;
  const glassZ = (GLASS_Z + lift * LIFT_GLASS_Z) * depth;
  const socketX = x[socket] + shiftX + view.tiltX * socketZ;
  const socketY = y[socket] + shiftY + view.tiltY * socketZ;
  const glassX = x[bulbNode] + shiftX + view.tiltX * glassZ;
  const glassY = y[bulbNode] + shiftY + view.tiltY * glassZ;
  const angle = Math.atan2(socketX - glassX, glassY - socketY);
  const perspective = shouldApplyPerspective ? getPerspectiveScale(view, GLASS_Z, glassX, glassY) : 1;
  const scale = perspective * extraScale * BULB_SCALE;
  const grow = lerp(1, LIFT_SCALE, lift);

  // The stretch along θ in the bulb's own axes: a symmetric matrix [[xx, xy], [xy, yy]] with determinant 1
  const flexX = simulation.flexX[bulb];
  const flexY = simulation.flexY[bulb];
  const amount = Math.hypot(flexX, flexY);
  const theta = Math.atan2(flexY, flexX) / 2 - angle;
  const along = 1 + amount;
  const across = 1 / along;
  const cosine = Math.cos(theta);
  const sine = Math.sin(theta);
  const stretchXX = (along * cosine * cosine + across * sine * sine) * grow;
  const stretchXY = (along - across) * cosine * sine * grow;
  const stretchYY = (along * sine * sine + across * cosine * cosine) * grow;

  // Around the middle of the glass: T(0, G) * flex * grow * T(0, -G), then the socket's rotation and scale
  const offsetX = -stretchXY * GLASS_CENTER;
  const offsetY = GLASS_CENTER - stretchYY * GLASS_CENTER;
  const rotationCosine = Math.cos(angle) * scale;
  const rotationSine = Math.sin(angle) * scale;
  out[0] = rotationCosine * stretchXX - rotationSine * stretchXY;
  out[1] = rotationSine * stretchXX + rotationCosine * stretchXY;
  out[2] = rotationCosine * stretchXY - rotationSine * stretchYY;
  out[3] = rotationSine * stretchXY + rotationCosine * stretchYY;
  out[4] = socketX + rotationCosine * offsetX - rotationSine * offsetY;
  out[5] = socketY + rotationSine * offsetX + rotationCosine * offsetY;
}

// A part over the side of the card that moves away looks a little smaller, and over the side that comes closer larger
function getPerspectiveScale(view: GarlandView, z: number, x: number, y: number) {
  const offsetX = (2 * x) / GARLAND_CARD_WIDTH - 1;
  const offsetY = (2 * y) / CARD_HEIGHT - 1;

  return 1 - z * PERSPECTIVE_SCALE * (view.tiltX * offsetX + view.tiltY * offsetY);
}

function mixBulbColor(out: Float32Array, simulation: GarlandSimulation, bulb: number) {
  out.fill(0);

  for (let color = 0; color < PALETTE_SIZE; color++) {
    const weight = simulation.colorWeights[bulb * PALETTE_SIZE + color];
    out[0] += LIGHT_COLORS[color][0] * weight;
    out[1] += LIGHT_COLORS[color][1] * weight;
    out[2] += LIGHT_COLORS[color][2] * weight;
  }
}

function getPaletteShare(simulation: GarlandSimulation, bulb: number, shares: number[]) {
  let share = 0;

  for (let color = 0; color < PALETTE_SIZE; color++) {
    share += shares[color] * simulation.colorWeights[bulb * PALETTE_SIZE + color];
  }

  return share;
}

function getLightSprites() {
  lightSprites ??= createLightSprites();

  return lightSprites;
}

function createLightSprites(): LightSprites {
  const sparkColors: string[] = [];
  const sparkHalos: HTMLCanvasElement[] = [];

  for (let step = 0; step < SPARK_COLOR_STEPS; step++) {
    const share = step / (SPARK_COLOR_STEPS - 1);
    const [red, green, blue] = SPARK_HOT_COLOR.map((hot, channel) => lerp(hot, SPARK_COOL_COLOR[channel], share));
    sparkColors.push(formatColor(packColor([red, green, blue]), 1));
    sparkHalos.push(createRadialSprite(SPARK_HALO_RADIUS, [[0, red, green, blue, 1], [1, red, green, blue, 0]]));
  }

  const [hotRed, hotGreen, hotBlue] = SPARK_HOT_COLOR;
  const [coolRed, coolGreen, coolBlue] = SPARK_COOL_COLOR;

  return {
    pools: LIGHT_COLORS.map(([red, green, blue]) => createRadialSprite(
      POOL_RADIUS_X,
      POOL_STOPS.map(([offset, alpha]): SpriteStop => [offset, red, green, blue, alpha]),
    )),
    halos: LIGHT_COLORS.map((lightColor, color) => createRadialSprite(
      HALO_RADIUS,
      HALO_STOPS.map(([offset, alpha, white]): SpriteStop => (
        [offset, ...mixWhite(lightColor, white * HALO_WHITES[color]), alpha]
      )),
    )),
    filaments: LIGHT_COLORS.map((lightColor) => createRadialSprite(
      FILAMENT_RADIUS,
      FILAMENT_STOPS.map(([offset, white, alpha]): SpriteStop => [offset, ...mixWhite(lightColor, white), alpha]),
    )),
    glint: createRadialSprite(GLINT_RADIUS, GLINT_STOPS),
    sparkGlow: createRadialSprite(SPARK_GLOW_SPRITE_RADIUS, [
      [0, hotRed, hotGreen, hotBlue, 1],
      [SPARK_GLOW_MIDDLE, coolRed, coolGreen, coolBlue, SPARK_GLOW_MIDDLE_ALPHA],
      [1, coolRed, coolGreen, coolBlue, 0],
    ]),
    sparkHalos,
    sparkColors,
  };
}

function createRadialSprite(radius: number, stops: SpriteStop[]) {
  const size = clamp(Math.round(radius * 2 * SPRITE_DENSITY), MIN_SPRITE_SIZE, MAX_SPRITE_SIZE);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d')!;
  context.scale(size / (radius * 2), size / (radius * 2));
  const gradient = context.createRadialGradient(radius, radius, 0, radius, radius, radius);

  for (const [offset, red, green, blue, alpha] of stops) {
    gradient.addColorStop(offset, formatColor(packColor([red, green, blue]), alpha));
  }

  context.fillStyle = gradient;
  context.fillRect(0, 0, radius * 2, radius * 2);

  return canvas;
}

function mixWhite([red, green, blue]: number[], white: number): [number, number, number] {
  return [lerp(red, 1, white), lerp(green, 1, white), lerp(blue, 1, white)];
}

function packColor(color: ArrayLike<number>) {
  return (convertToChannel(color[0]) << 16) | (convertToChannel(color[1]) << 8) | convertToChannel(color[2]);
}

function getColorKey(simulation: GarlandSimulation, packedColor: number) {
  return simulation.mode === GarlandMode.Rainbow ? packedColor & RAINBOW_COLOR_KEY_MASK : packedColor;
}

function formatColor(packedColor: number, alpha: number) {
  const red = packedColor >> 16;
  const green = (packedColor >> 8) & CHANNEL_MAX;
  const blue = packedColor & CHANNEL_MAX;

  return `rgba(${red}, ${green}, ${blue}, ${clamp(alpha, 0, 1)})`;
}

function convertToChannel(value: number) {
  return Math.round(clamp(value, 0, 1) * CHANNEL_MAX);
}
