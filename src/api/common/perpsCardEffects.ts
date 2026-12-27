import type { ApiPerpsActivitiesSnapshot, ApiPerpsListedAsset, ApiPerpsPositionSide } from '../types/perps';
import type { ApiPerpsFill, ApiPerpsWorstTrade } from '../types/perpsTrading';

import { Big } from '../../lib/big.js';
import { normalizePerpsActivityPage } from './perpsActivities';
import { estimatePerpsOpenLiquidationPrice } from './perpsPresentation';

/** Use a single price snapshot for every scenario. Nothing here changes the leverage on an order. */
export function getCardLiquidationScenarios(asset: ApiPerpsListedAsset, side: ApiPerpsPositionSide) {
  return [5, 10, 50].flatMap((leverage) => {
    if (leverage > asset.maxLeverage) return [];
    const liquidationPrice = estimatePerpsOpenLiquidationPrice(asset, side, leverage);
    return liquidationPrice ? [{ leverage, liquidationPrice }] : [];
  });
}

/** History hides markets missing from the catalogue. An omitted loss could change the ranking. */
export function normalizeWorstTradePage(snapshot: ApiPerpsActivitiesSnapshot, address: string) {
  const history = normalizePerpsActivityPage(snapshot, address);
  for (const trade of snapshot.activities) {
    if (trade.status === 'failed' || trade.kind === 'open' || trade.kind === 'increase') continue;
    if (!trade.assetId || !trade.coin || trade.realizedPnl === undefined) throw new Error('PerpsIncompleteData');
  }
  return history;
}

/** Rank positions closed in the window by realized P&L in that window, before fees and funding. */
export function findWorstClosedTrade(fills: ApiPerpsFill[], start: number, end: number) {
  let worst: ApiPerpsWorstTrade | undefined;
  const seen = new Set<string>();
  const reductions = new Map<string, Big>();
  // Keep the venue's execution order within a block. One position can close and reopen in the same millisecond.
  const ordered = fills.slice().sort((a, b) => a.time - b.time);
  for (const fill of ordered) {
    const { activityId, assetId, coin, eventKind, time, positionSide, positionOpenedAt, closedPnl, leverage } = fill;
    if (!assetId || time < start || time > end || fill.status === 'failed' || seen.has(activityId)) continue;
    seen.add(activityId);
    const key = `${assetId}:${positionSide}:${positionOpenedAt ?? ''}`;
    if (eventKind === 'opened') reductions.delete(key);
    if (eventKind !== 'closed' && eventKind !== 'liquidated' && eventKind !== 'reduced') continue;

    const partial = reductions.get(key);
    const total = Big(closedPnl ?? 0).plus(partial ?? 0);
    if (eventKind === 'reduced') {
      reductions.set(key, total);
      continue;
    }

    reductions.delete(key);
    if (closedPnl === undefined || total.gte(0)) continue;
    if (worst && total.gt(worst.realizedPnl)) continue;
    worst = { activityId, assetId, coin, side: positionSide, leverage, time, realizedPnl: total.toFixed() };
  }
  return worst;
}
