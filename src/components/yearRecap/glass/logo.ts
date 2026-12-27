import type { Vec3 } from './math';
import type { GlassTint } from './surfaces';

import { mix3, scale3 } from './math';

/** Where a logo's edge gives its color, in shares of the logo's radius */
const EDGE_START = 0.78;
const EDGE_END = 0.92;
const SAMPLE_SIDE = 32;
const WHITE: Vec3 = [1, 1, 1];

/** The colors of a coin's rim that go with the round `logo` on its faces, if it has a color near its edge */
export function getEdgeTint(logo: HTMLCanvasElement): GlassTint | undefined {
  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_SIDE;
  canvas.height = SAMPLE_SIDE;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(logo, 0, 0, SAMPLE_SIDE, SAMPLE_SIDE);
  const { data } = context.getImageData(0, 0, SAMPLE_SIDE, SAMPLE_SIDE);

  const middle = (SAMPLE_SIDE - 1) / 2;
  const sum: Vec3 = [0, 0, 0];
  let weight = 0;
  for (let index = 0; index < SAMPLE_SIDE * SAMPLE_SIDE; index++) {
    const x = index % SAMPLE_SIDE - middle;
    const y = Math.floor(index / SAMPLE_SIDE) - middle;
    const distance = Math.hypot(x, y) / (SAMPLE_SIDE / 2);
    if (distance < EDGE_START || distance > EDGE_END) continue;
    const alpha = data[index * 4 + 3] / 255;
    for (let channel = 0; channel < 3; channel++) sum[channel] += data[index * 4 + channel] / 255 * alpha;
    weight += alpha;
  }
  if (weight <= 1) return undefined;

  const color = scale3(sum, 1 / weight);

  return { light: mix3(color, WHITE, 0.62), dark: mix3(color, WHITE, 0.08), edge: scale3(color, 0.8) };
}

/** `picture` without the empty margins around its shape */
export function trimPicture(picture: HTMLCanvasElement) {
  const { width, height } = picture;
  const { data } = picture.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, width, height);
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  for (let index = 0; index < width * height; index++) {
    if (data[index * 4 + 3] === 0) continue;
    const x = index % width;
    const y = Math.floor(index / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  if (right < 0) return picture;

  const trimmed = document.createElement('canvas');
  trimmed.width = right - left + 1;
  trimmed.height = bottom - top + 1;
  trimmed.getContext('2d')!.drawImage(picture, -left, -top);

  return trimmed;
}
