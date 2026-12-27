import type { GlassShape } from './typesetter';

/**
 * A tight and a wide rounding together make a soft edge round a face that swells just a little toward its middle. They
 * and the shadow are blurs of the shape, in ems.
 */
const NEAR_BLUR = 0.016;
const FAR_BLUR = 0.034;
const NEAR_SHARE = 0.75;
const SHADOW_BLUR = 0.03;
/** How far a blur goes, in its sigmas */
const BLUR_REACH = 2.6;

/**
 * The picture of a raised figure: its coverage, its relief and its shadow, in full numbers, as 8 bits would show the
 * relief's steps in its highlights. Its smaller copies come after it.
 */
export function createRelief({ canvas, em }: GlassShape) {
  const { width, height } = canvas;
  const pixels = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
  const mask = new Float32Array(width * height);
  for (let index = 0; index < mask.length; index++) mask[index] = pixels[index * 4 + 3] / 255;
  const near = blur(mask, width, height, em * NEAR_BLUR);
  const far = blur(mask, width, height, em * FAR_BLUR);
  const shadow = blur(mask, width, height, em * SHADOW_BLUR);
  const relief = new Float32Array(width * height * 4);
  for (let index = 0; index < mask.length; index++) {
    relief[index * 4] = mask[index];
    relief[index * 4 + 1] = NEAR_SHARE * near[index] + (1 - NEAR_SHARE) * far[index];
    relief[index * 4 + 2] = shadow[index];
    relief[index * 4 + 3] = 1;
  }

  const levels = [relief];
  for (let level = 1; width >> level || height >> level; level++) {
    levels.push(shrink(levels[level - 1], [width, height].map((size) => Math.max(1, size >> (level - 1)))));
  }

  return { levels };
}

function shrink(source: Float32Array, [width, height]: number[]) {
  const [newWidth, newHeight] = [Math.max(1, width >> 1), Math.max(1, height >> 1)];
  const target = new Float32Array(newWidth * newHeight * 4);
  for (let row = 0; row < newHeight; row++) {
    for (let column = 0; column < newWidth; column++) {
      const x = [column * 2, Math.min(width - 1, column * 2 + 1)];
      const y = [row * 2, Math.min(height - 1, row * 2 + 1)];
      for (let channel = 0; channel < 4; channel++) {
        target[(row * newWidth + column) * 4 + channel] = (
          source[(y[0] * width + x[0]) * 4 + channel] + source[(y[0] * width + x[1]) * 4 + channel]
          + source[(y[1] * width + x[0]) * 4 + channel] + source[(y[1] * width + x[1]) * 4 + channel]
        ) / 4;
      }
    }
  }

  return target;
}

function blur(source: Float32Array, width: number, height: number, sigma: number) {
  const reach = Math.ceil(sigma * BLUR_REACH);
  const weights = Array.from({ length: 2 * reach + 1 }, (_, index) => (
    Math.exp(-((index - reach) ** 2) / (2 * sigma * sigma))
  ));
  const sum = weights.reduce((total, weight) => total + weight, 0);
  const kernel = weights.map((weight) => weight / sum);
  const rows = convolve(source, kernel, height, width, width, 1);

  return convolve(rows, kernel, width, height, 1, width);
}

/**
 * Blurs each of the lines, whose points are `step` apart and whose starts are `lineStep` apart. The ends go on to the
 * sides.
 */
function convolve(
  source: Float32Array, kernel: number[], lineCount: number, length: number, lineStep: number, step: number,
) {
  const target = new Float32Array(source.length);
  const reach = (kernel.length - 1) / 2;
  for (let line = 0; line < lineCount; line++) {
    for (let place = 0; place < length; place++) {
      let sum = 0;
      for (let index = 0; index < kernel.length; index++) {
        const from = Math.min(length - 1, Math.max(0, place + index - reach));
        sum += source[line * lineStep + from * step] * kernel[index];
      }
      target[line * lineStep + place * step] = sum;
    }
  }

  return target;
}
