/*
 * A lifted bulb shows the card behind it as a glass ball does: magnified in the middle and squeezed at the rim.
 * A sample for a point p of the glass comes from c + (p - c) * m(r), where c is the middle of the glass and r is
 * the distance to its rim from 0 to 1. The page draws it with `backdrop-filter` and an SVG displacement map.
 */

import type { BulbMatrix } from './GarlandRenderer';
import type GarlandSimulation from './GarlandSimulation';

import { smooth } from '../../../util/card/surfaceMotion';
import { clamp, lerp } from '../../../util/math';
import { IS_FIREFOX } from '../../../util/windowEnvironment';

import {
  BULB_BOX, GLASS_CENTER, GLASS_RADIUS_X, GLASS_RADIUS_Y,
} from './GarlandRenderer';
import { BULB_COUNT } from './GarlandSimulation';

const MAGNIFICATION = 4;
const FLAT_RADIUS = 0.8;
const RIM_SQUEEZE = 0.8;
// Past the rim of the ellipse the squeeze fades out over this share of the radius, so the sprite's own edge,
// which the ellipse only approximates, shows no seam
const RIM_FADE = 0.15;
// The largest shift of a sample in bulb units, which the displacement map spans
const MAX_SHIFT = 10;
const MAP_SCALE = 8;
const CHANNEL_MAX = 255;
const RGBA_CHANNELS = 4;
const CHANNEL_MIDDLE = 127.5;
const UNUSED_CHANNEL = 128;
const MIN_LIFT = 0.01;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

let mapUrl: string | undefined;
let isSupported: boolean | undefined;

/** Chromium, Electron included, draws an SVG filter behind an element. WebKit and Firefox parse one there and skip it. */
export function isGarlandLensSupported() {
  isSupported ??= !IS_FIREFOX
    && typeof CSS !== 'undefined'
    && CSS.supports('backdrop-filter', 'url(#lens)')
    && !CSS.supports('-webkit-backdrop-filter', 'none');

  return isSupported;
}

/** The bulb lifted the most, which the page shows the card through, or -1 when none is lifted */
export function getLensBulb(simulation: GarlandSimulation) {
  let best = -1;

  for (let bulb = 0; bulb < BULB_COUNT; bulb++) {
    if (simulation.lift[bulb] > MIN_LIFT && (best < 0 || simulation.lift[bulb] > simulation.lift[best])) best = bulb;
  }

  return best;
}

/**
 * The SVG filter for the lens element, whose box is the bulb sprite's (`BULB_BOX`) at `unit` CSS pixels per bulb unit.
 * The red and green channels of the map hold the sample shift along x and y.
 */
export function createGarlandLensFilter(id: string) {
  const svg = document.createElementNS(SVG_NAMESPACE, 'svg');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.position = 'absolute';

  const filter = document.createElementNS(SVG_NAMESPACE, 'filter');
  filter.id = id;
  filter.setAttribute('filterUnits', 'userSpaceOnUse');
  filter.setAttribute('primitiveUnits', 'userSpaceOnUse');
  filter.setAttribute('color-interpolation-filters', 'sRGB');

  const image = document.createElementNS(SVG_NAMESPACE, 'feImage');
  image.setAttribute('href', getLensMapUrl());
  image.setAttribute('preserveAspectRatio', 'none');
  image.setAttribute('result', 'map');

  const displacement = document.createElementNS(SVG_NAMESPACE, 'feDisplacementMap');
  displacement.setAttribute('in', 'SourceGraphic');
  displacement.setAttribute('in2', 'map');
  displacement.setAttribute('xChannelSelector', 'R');
  displacement.setAttribute('yChannelSelector', 'G');

  filter.append(image, displacement);
  svg.append(filter);

  function resize(unit: number) {
    const width = String(BULB_BOX.width * unit);
    const height = String(BULB_BOX.height * unit);

    for (const element of [filter, image]) {
      element.setAttribute('x', '0');
      element.setAttribute('y', '0');
      element.setAttribute('width', width);
      element.setAttribute('height', height);
    }

    displacement.setAttribute('scale', String(2 * MAX_SHIFT * unit));
  }

  return { svg, resize };
}

/** The lens element's `transform`: the bulb's matrix in CSS pixels, from the sprite box's top left corner */
export function getGarlandLensTransform(matrix: Readonly<BulbMatrix>, unit: number) {
  const [a, b, c, d, e, f] = matrix;
  const x = (e + a * BULB_BOX.left + c * BULB_BOX.top) * unit;
  const y = (f + b * BULB_BOX.left + d * BULB_BOX.top) * unit;

  return `matrix(${a}, ${b}, ${c}, ${d}, ${x}, ${y})`;
}

function getLensMapUrl() {
  if (mapUrl) return mapUrl;

  const width = BULB_BOX.width * MAP_SCALE;
  const height = BULB_BOX.height * MAP_SCALE;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  const data = context.createImageData(width, height);

  for (let pixelY = 0; pixelY < height; pixelY++) {
    for (let pixelX = 0; pixelX < width; pixelX++) {
      const x = BULB_BOX.left + (pixelX + 0.5) / MAP_SCALE;
      const y = BULB_BOX.top + (pixelY + 0.5) / MAP_SCALE - GLASS_CENTER;
      const radius = Math.hypot(x / GLASS_RADIUS_X, y / GLASS_RADIUS_Y);
      const shift = getLensMagnification(radius) - 1;
      const offset = (pixelY * width + pixelX) * RGBA_CHANNELS;
      data.data[offset] = encodeLensShift(x * shift);
      data.data[offset + 1] = encodeLensShift(y * shift);
      data.data[offset + 2] = UNUSED_CHANNEL;
      data.data[offset + 3] = CHANNEL_MAX;
    }
  }

  context.putImageData(data, 0, 0);
  mapUrl = canvas.toDataURL('image/png');

  return mapUrl;
}

function getLensMagnification(radius: number) {
  if (radius >= 1) return 1 + RIM_SQUEEZE * (1 - smooth((radius - 1) / RIM_FADE));
  if (radius >= FLAT_RADIUS) return 1 + RIM_SQUEEZE * smooth((radius - FLAT_RADIUS) / (1 - FLAT_RADIUS));

  return lerp(1 / MAGNIFICATION, 1, smooth(radius / FLAT_RADIUS));
}

function encodeLensShift(shift: number) {
  return Math.round(clamp(CHANNEL_MIDDLE + (shift / (2 * MAX_SHIFT)) * CHANNEL_MAX, 0, CHANNEL_MAX));
}
