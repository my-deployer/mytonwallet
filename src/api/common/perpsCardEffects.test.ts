import type { ApiPerpsFill } from '../types';

import { findWorstClosedTrade } from './perpsCardEffects';

function fill(activityId: string, time: number, closedPnl: string, extra?: Partial<ApiPerpsFill>): ApiPerpsFill {
  return {
    activityId, time, closedPnl, assetId: 'hyperliquid:hl:BTC', coin: 'BTC', feeToken: 'USDC',
    positionSide: 'long', eventKind: 'closed', ...extra,
  };
}

test('a reduction counts once towards the matching close, even across overlapping pages', () => {
  const part = fill('part', 120, '-20', { eventKind: 'reduced', positionOpenedAt: 50 });
  const trades = [
    fill('open', 181, '-500', { eventKind: 'reduced' }),
    fill('small', 180, '-15'),
    fill('end', 160, '4', { eventKind: 'liquidated', positionOpenedAt: 50, leverage: 5 }),
    fill('failed', 140, '-200', { status: 'failed' }),
    fill('short', 130, '-14', { positionSide: 'short' }),
    part, part, fill('old', 99, '-200'), fill('future', 201, '-400'),
  ];
  expect(findWorstClosedTrade(trades, 100, 200)).toEqual({
    activityId: 'end', assetId: 'hyperliquid:hl:BTC', coin: 'BTC', time: 160, side: 'long',
    leverage: 5, realizedPnl: '-16',
  });
});

test('the most recent loss wins a tie without rounding away smaller differences', () => {
  const trades = [
    fill('old', 100, '-1.00000000000000001'), fill('new', 150, '-1.00000000000000001'), fill('latest', 200, '-1'),
  ];
  expect(findWorstClosedTrade(trades, 100, 200)?.activityId).toBe('new');
});

test('leaves a profitable week and an open losing position alone', () => {
  const trades = [fill('win', 100, '4'), fill('open', 101, '-5', { eventKind: 'reduced' })];
  expect(findWorstClosedTrade(trades, 100, 200)).toBeUndefined();
});
