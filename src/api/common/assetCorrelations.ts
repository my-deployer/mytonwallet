import type { ApiHistoryList } from '../types';

import { DAY, SECOND } from '../../util/dateFormat';

export const MIN_MATCHED_DAYS = 14;

/** The chart endpoint timestamps points in seconds and can append a live point. Exclude the unfinished UTC day. */
export function getDailyReturns(points: ApiHistoryList, now: number) {
  const today = Math.floor(now / DAY);
  const closes = new Map<number, [number, number]>();
  for (const point of points) {
    const [timestamp, price] = point;
    const day = Math.floor(timestamp * SECOND / DAY);
    // The first day in the window needs the close from the day before it.
    if (!Number.isFinite(day) || day < today - 31 || day >= today || !(price > 0) || !Number.isFinite(price)) continue;
    const previous = closes.get(day);
    if (!previous || timestamp > previous[0]) closes.set(day, point);
  }

  const returns = new Map<number, number>();
  for (const [day, [, close]] of closes) {
    const previous = closes.get(day - 1);
    if (previous) returns.set(day, close / previous[1] - 1);
  }
  return returns;
}

/** Pearson correlation over the intersection of daily returns. Gaps never become zero returns. */
export function correlateDailyReturns(reference: Map<number, number>, candidate: Map<number, number>) {
  let meanX = 0;
  let meanY = 0;
  let sampleCount = 0;
  let covariance = 0;
  let varianceX = 0;
  let varianceY = 0;
  // Welford's update keeps the variance of a constant series at zero even when its sum would round.
  for (const [day, x] of reference) {
    const y = candidate.get(day);
    if (y === undefined) continue;
    sampleCount++;
    const dx = x - meanX;
    const dy = y - meanY;
    meanX += dx / sampleCount;
    meanY += dy / sampleCount;
    covariance += dx * (y - meanY);
    varianceX += dx * (x - meanX);
    varianceY += dy * (y - meanY);
  }
  if (sampleCount < MIN_MATCHED_DAYS) return undefined;
  if (varianceX <= Number.EPSILON ** 2 * sampleCount || varianceY <= Number.EPSILON ** 2 * sampleCount) {
    return undefined;
  }
  const correlation = covariance / Math.sqrt(varianceX * varianceY);
  if (!Number.isFinite(correlation)) return undefined;
  return { correlation: Math.max(-1, Math.min(1, correlation)), sampleCount };
}
