import type { MotionStop } from './storyMotion';

import { drawEase, invertEasing } from './storyMotion';

export type ChartPoint = [x: number, y: number];

interface ChartScale {
  width: number;
  height: number;
  /** The line ends at the card's padding */
  lineEnd: number;
  x: (index: number) => number;
  y: (price: number) => number;
}

const LINE_END_INSET = 16;
const PLOT_INSET = 4;
// The dot glides through this many stops even in time, so it does not step from point to point
const RIDE_STOP_COUNT = 40;

export function createChartScale(
  width: number, height: number, intervalCount: number, [low, high]: [number, number],
): ChartScale {
  const lineEnd = width - LINE_END_INSET;

  return {
    width,
    height,
    lineEnd,
    x: (index) => (lineEnd * index) / intervalCount,
    y: (price) => PLOT_INSET + (height - 2 * PLOT_INSET) * (1 - (price - low) / (high - low)),
  };
}

/** The price range of the given series with a margin above and below */
export function getPaddedRange(...series: number[][]): [number, number] {
  const low = Math.min(...series.map((prices) => Math.min(...prices)));
  const high = Math.max(...series.map((prices) => Math.max(...prices)));
  const margin = (high - low) * 0.1;

  return [low - margin, high + margin];
}

export function toChartPoints(scale: ChartScale, prices: number[], firstIndex: number): ChartPoint[] {
  return prices.map((price, i) => [scale.x(firstIndex + i), scale.y(price)]);
}

/** A smooth curve through the points (Catmull-Rom with tension 0.5) */
export function buildSmoothPath(points: ChartPoint[]) {
  const commands = [`M${formatCoordinate(points[0][0])} ${formatCoordinate(points[0][1])}`];
  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0] = points[Math.max(i - 1, 0)];
    const [x1, y1] = points[i];
    const [x2, y2] = points[i + 1];
    const [x3, y3] = points[Math.min(i + 2, points.length - 1)];
    const control1 = [x1 + (x2 - x0) / 6, y1 + (y2 - y0) / 6];
    const control2 = [x2 - (x3 - x1) / 6, y2 - (y3 - y1) / 6];
    commands.push(`C${[...control1, ...control2, x2, y2].map(formatCoordinate).join(' ')}`);
  }

  return commands.join(' ');
}

/** The moments the line, drawn from `start` over `duration`, reaches each point */
export function getDrawTimes(points: ChartPoint[], start: number, duration: number) {
  const firstX = points[0][0];
  const span = points[points.length - 1][0] - firstX;

  return points.map(([x]) => start + duration * invertEasing(drawEase, (x - firstX) / span));
}

/** The tip dot's stops along a line that draws between the first and the last of `times` on `ease` */
export function buildRideStops(points: ChartPoint[], times: number[], ease = drawEase): MotionStop[] {
  const start = times[0];
  const end = times[times.length - 1];
  const [firstX, firstY] = points[0];
  const lastX = points[points.length - 1][0];
  const stops: MotionStop[] = [
    [0, { transform: translate(firstX, firstY) }],
    [start, { transform: translate(firstX, firstY) }],
  ];
  for (let i = 1; i <= RIDE_STOP_COUNT; i++) {
    const progress = i / RIDE_STOP_COUNT;
    const x = firstX + (lastX - firstX) * ease(progress);
    stops.push([start + (end - start) * progress, { transform: translate(x, getLineY(points, x)) }]);
  }

  return stops;
}

/** Indices of every `step`-th point, always with the last one */
export function sampleIndices(count: number, step: number) {
  const indices: number[] = [];
  for (let i = 0; i < count; i += step) indices.push(i);
  if (indices[indices.length - 1] !== count - 1) indices.push(count - 1);

  return indices;
}

export function translate(x: number, y: number) {
  return `translate(${formatCoordinate(x)}px, ${formatCoordinate(y)}px)`;
}

function getLineY(points: ChartPoint[], x: number) {
  if (x <= points[0][0]) return points[0][1];

  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    if (x0 <= x && x <= x1) {
      return y0 + (y1 - y0) * (x1 > x0 ? (x - x0) / (x1 - x0) : 0);
    }
  }

  return points[points.length - 1][1];
}

function formatCoordinate(value: number) {
  return String(Math.round(value * 100) / 100);
}
