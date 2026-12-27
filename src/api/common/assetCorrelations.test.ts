import { correlateDailyReturns, getDailyReturns } from './assetCorrelations';

test('uses the last price of each completed UTC day without bridging gaps or using the live price', () => {
  const returns = getDailyReturns([
    [0, 100], [86399, 80], [86400, 50], [172799, 100], [90000, 60],
    [172800, 0], [259200, 200], [345600, 80], [432000, 900],
  ], 432_300_000);
  expect([...returns]).toEqual([[1, 0.25], [4, -0.6]]);
});

test('uses the preceding close for the first of 30 returns without including an earlier return', () => {
  // Day 32 is still open. Day 1 is the baseline for the first change on day 2.
  const closes: [number, number][] = Array.from({ length: 33 }, (_, day) => [day * 86400, day % 2 ? 80 : 100]);
  const changes = getDailyReturns(closes, 32 * 86_400_000);
  expect(changes.size).toBe(30);
  expect(changes.get(2)).toBe(0.25);
  expect(changes.has(1)).toBe(false);
  expect(changes.has(32)).toBe(false);
});

test.each([0.9, -0.9])('rejects a constant paired return of %s even with an unmatched outlier', (value) => {
  const reference = new Map<number, number>();
  const candidate = new Map<number, number>();
  for (let day = 0; day < 30; day++) {
    reference.set(day, value);
    candidate.set(day, value);
  }
  candidate.set(30, 0);
  expect(correlateDailyReturns(reference, candidate)).toBeUndefined();
});

test('compares only common dates and rejects short or constant series', () => {
  const reference = new Map<number, number>();
  const inverse = new Map<number, number>();
  const flat = new Map<number, number>();
  for (let day = 0; day < 14; day++) {
    reference.set(day, day % 2 ? 0.1 : -0.2);
    inverse.set(day, day % 2 ? -0.2 : 0.4);
    flat.set(day, 0);
  }
  inverse.set(14, 0.5);
  expect(correlateDailyReturns(reference, inverse)).toEqual({ correlation: -1, sampleCount: 14 });
  expect(correlateDailyReturns(reference, flat)).toBeUndefined();
  inverse.delete(1);
  expect(correlateDailyReturns(reference, inverse)).toBeUndefined();
});
