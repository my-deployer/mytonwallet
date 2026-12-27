import type {
  ApiOperation,
  ApiPerpsAccountPosition,
  ApiPerpsFill,
  ApiPerpsMarginTopUpActivity,
  ApiPerpsMarketAsset,
  ApiPerpsOperation,
  ApiPerpsPositionSide,
  ApiPerpsQuote,
} from '../../../api/types';
import type { PerpsStoppedProceedsWithdrawal, PerpsWithdrawalStop } from '../../../global/helpers/perps';
import type { PerpsCurrency, PerpsOpenedTrade, PerpsOperationReceipt } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';
import type { PlotAnnotations, PlotLevel, PlotMarker } from '../../tokenInfo/sections/Plot';

import { Big } from '../../../lib/big.js';
import {
  findPerpsOrderOperation,
  getPerpsFillKey,
  getPerpsStoppedProceedsWithdrawal,
  getPerpsWithdrawalStop,
  isPerpsNumber,
  isPerpsOperationTrade,
} from '../../../global/helpers/perps';
import { SECOND } from '../../../util/dateFormat';
import { isPerpsMarginChange } from '../../../api/common/perps';
import {
  formatPerpsAssetValue,
  formatPerpsMoneyRounded,
  formatPerpsSignedMoneyRounded,
  getPerpsPnlCaptionKey,
  getPerpsValueTone,
} from './formatPerps';

export type PerpsActivityListItem = PerpsOpenedTrade & {
  key: string;
  isCurrentPosition?: boolean;
  /** The order of this app that made the trade sent its proceeds to the wallet no further, which the trade tells */
  withdrawalStop?: PerpsWithdrawalStop;
  /** The order of this app a failed trade failed for, whose amount and caption the trade shows, as the order's row did */
  failedOrder?: ApiPerpsOperation;
};

export type PerpsActivityEntry = PerpsActivityListItem | {
  key: string;
  operation: ApiPerpsOperation | ApiPerpsMarginTopUpActivity;
  /** Present on an order whose trade went through and whose withdrawal of the proceeds then stopped */
  stoppedWithdrawal?: PerpsStoppedProceedsWithdrawal;
};

export function getActivityEntryTime(entry: PerpsActivityEntry) {
  if ('fill' in entry) return entry.fill.time;
  return 'timestamp' in entry.operation ? entry.operation.timestamp : entry.operation.createdAt;
}

function compareActivityEntries(a: PerpsActivityEntry, b: PerpsActivityEntry) {
  return getActivityEntryTime(b) - getActivityEntryTime(a);
}

/** The trades with the orders still under way among them by their time, newest first */
export function mergeActivityOperations(
  items: PerpsActivityListItem[], operations?: ApiPerpsOperation[], longOperations?: ApiOperation[],
  marginTopUps?: ApiPerpsMarginTopUpActivity[],
): PerpsActivityEntry[] {
  if (!operations?.length && !marginTopUps?.length) return items;

  const entries: PerpsActivityEntry[] = [...items];
  const journal = new Map(marginTopUps?.map((item) => [item.activityId, item]));
  for (const operation of operations ?? []) {
    const stoppedWithdrawal = getPerpsStoppedProceedsWithdrawal(operation, longOperations);
    if (isPerpsMarginChange(operation.kind)) {
      const id = operation.activityId ?? findPerpsOrderOperation(operation, longOperations)?.order?.activityId;
      const remote = id && journal.get(id);
      if (remote) {
        if (remote.status !== 'pending' || (operation.state !== 'completed' && operation.state !== 'failed')) continue;
        journal.delete(remote.activityId);
      }
    } else {
      // An order stands in for its trade until the history lists it. An order whose withdrawal of the proceeds stopped
      // is that trade, which tells the stop, as the wallet feed does, unless the history lists it as failed. A failed
      // trade of an order that failed shows what the order's row showed, as on iOS and Android.
      const tradeIndex = entries.findIndex((entry) => (
        'fill' in entry && isPerpsOperationTrade(entry.fill, operation, longOperations)
      ));
      if (tradeIndex !== -1) {
        const trade = entries[tradeIndex] as PerpsActivityListItem;
        if (stoppedWithdrawal && trade.fill.status !== 'failed') {
          entries[tradeIndex] = { ...trade, withdrawalStop: getPerpsWithdrawalStop(operation, longOperations) };
        } else if (trade.fill.status === 'failed' && operation.state === 'failed') {
          entries[tradeIndex] = { ...trade, failedOrder: operation };
        }
        continue;
      }
    }
    entries.push({ key: operation.id, operation, stoppedWithdrawal });
  }
  for (const operation of journal.values()) {
    entries.push({ key: `margin-${operation.activityId}`, operation });
  }

  return entries.sort(compareActivityEntries);
}

/** What a row of the wallet feed, the Futures feed or the history of a position did: to the position, or to the money */
export type PerpsActionKind =
  'open' | 'increase' | 'reduce' | 'close' | 'liquidation' | 'leverage' | 'deposit' | 'withdrawal';

interface PerpsTradeAmount {
  text: string;
  tone?: 'positive' | 'negative';
}

const ENTRY_PRICE_TOLERANCE = 0.0001;
const HISTORY_PRICE_STEP = 0.000001;
const ACTION_ICONS: Record<PerpsActionKind, string> = {
  open: 'icon-perps-open',
  increase: 'icon-perps-increase',
  reduce: 'icon-perps-reduce',
  close: 'icon-perps-close',
  liquidation: 'icon-perps-liquidation',
  leverage: 'icon-perps-leverage',
  // Money into Futures goes up, and out of them comes down
  deposit: 'icon-perps-withdrawal',
  withdrawal: 'icon-perps-deposit',
};
const TRADE_ACTION_KINDS = new Set<PerpsActionKind>(['open', 'increase', 'reduce', 'close']);
const ACTION_KIND_BY_FILL_EVENT: Record<ApiPerpsFill['eventKind'], PerpsActionKind> = {
  opened: 'open',
  increased: 'increase',
  reduced: 'reduce',
  closed: 'close',
  liquidated: 'liquidation',
};

/**
 * The trades of the history, newest first. A trade in a market the loaded catalogue does not list cannot open its
 * market, so it is left out, as on iOS.
 */
export function buildPerpsActivityItems(
  fills: ApiPerpsFill[],
  assetsByName?: Record<string, ApiPerpsMarketAsset>,
): PerpsActivityListItem[] {
  return fills
    .filter(({ eventKind, coin }) => eventKind !== undefined && (!assetsByName || assetsByName[coin]))
    .map((fill) => ({ fill, key: getPerpsFillKey(fill) }));
}

export function buildPositionChartAnnotations(
  lang: LangFn,
  fills: ApiPerpsFill[],
  position: ApiPerpsAccountPosition,
): PlotAnnotations {
  const { items } = buildPositionActivityItems(fills, position);
  const markers: PlotMarker[] = items
    .filter(({ fill, isCurrentPosition }) => isCurrentPosition && fill.status !== 'failed' && isPerpsNumber(fill.px))
    .map(({ fill, key }) => ({
      key,
      time: fill.time / SECOND,
      price: Number(fill.px),
      ...getChartMarkerAppearance(fill),
    }));

  const { entryPx, liquidationPx } = position.raw;
  const levels: PlotLevel[] = [];
  if (isPerpsNumber(entryPx ?? undefined)) {
    levels.push({ key: 'entry', price: Number(entryPx), label: lang('$perps_chart_entry') });
  }
  if (isPerpsNumber(liquidationPx ?? undefined)) {
    levels.push({
      key: 'liquidation', price: Number(liquidationPx), label: lang('$perps_chart_liquidation'), tone: 'negative',
    });
  }

  return { markers, levels };
}

/** The trades of a market, the account's own in place of their copies in the market history */
export function mergeAccountFills(assetId: string, accountFills?: ApiPerpsFill[], marketFills?: ApiPerpsFill[]) {
  const ownFills = accountFills?.filter((fill) => fill.assetId === assetId) ?? [];
  const ownKeys = new Set(ownFills.map(getPerpsFillKey));

  return ownFills.concat(marketFills?.filter((fill) => !ownKeys.has(getPerpsFillKey(fill))) ?? []);
}

/**
 * All trades of one market, newest first, with those of the current position marked. The newest trade tells when the
 * position opened only when it left the position as it is now, so otherwise no trade is marked. An opening also has to
 * be at the entry price, up to the six decimals the history keeps, since a history that lags behind may end with the
 * opening of a closed position of the same size.
 */
export function buildPositionActivityItems(fills: ApiPerpsFill[], position?: ApiPerpsAccountPosition) {
  const newest = fills.reduce<ApiPerpsFill | undefined>((found, fill) => (
    fill.status !== 'failed' && (!found || fill.time > found.time) ? fill : found
  ), undefined);
  const openedAt = position && newest && isPositionSizeEqual(position.size, newest.sizeAfter)
    && newest.positionSide === position.side
    && (newest.eventKind !== 'opened' || isEntryPrice(newest.px, position.raw.entryPx ?? undefined))
    ? newest.positionOpenedAt
    : undefined;
  const items: PerpsActivityListItem[] = fills
    .filter(({ eventKind }) => eventKind !== undefined)
    .map((fill) => ({
      fill,
      key: getPerpsFillKey(fill),
      isCurrentPosition: openedAt !== undefined && (fill.positionOpenedAt === openedAt || (
        fill.positionOpenedAt === undefined && fill.status === 'failed' && fill.time >= openedAt
        && fill.eventKind !== 'opened' && fill.positionSide === position?.side
      )),
    }))
    .sort(compareActivityEntries);

  return { items, openedAt };
}

/**
 * The operation this app submitted for a history trade. The receipt and the list both match it by the venue order
 * and the market, so a fill without a journal row still finds the quote the user reviewed.
 */
export function findSubmittedPerpsOperation(
  fill: ApiPerpsFill,
  catalogAssetId: string | undefined,
  operations?: Record<string, ApiPerpsOperation>,
): ApiPerpsOperation | undefined {
  const assetId = fill.assetId ?? catalogAssetId;
  if (fill.oid === undefined || assetId === undefined || !operations) return undefined;

  return Object.values(operations).find((operation) => (
    operation.orderId === fill.oid && operation.assetId === assetId
  ));
}

/**
 * Leverage for a history row. The journal writes it onto the fill. Until that match exists, the row uses the
 * leverage of the quote this app submitted, which the receipt already shows.
 */
export function readActivityLeverage(
  fill: ApiPerpsFill,
  assetId: string | undefined,
  operations?: Record<string, ApiPerpsOperation>,
  receipts?: Record<string, PerpsOperationReceipt>,
): number | undefined {
  if (fill.leverage !== undefined) return fill.leverage;

  const operation = findSubmittedPerpsOperation(fill, assetId, operations);
  return operation ? receipts?.[operation.id]?.quote.leverage : undefined;
}

// The history keeps the size as the backend writes it, and the SDK writes the size of the position on its own, so the
// same size may come as `0.20` and `0.2`
function isPositionSizeEqual(positionSize: string, fillSize?: string) {
  return isPerpsNumber(fillSize) && Big(fillSize).abs().eq(positionSize);
}

export function getPerpsFillInvested({ eventKind, collateralBefore, collateralAfter }: ApiPerpsFill) {
  return getCollateralAdded(collateralAfter, collateralBefore, eventKind === 'opened');
}

export function getPerpsQuoteInvested({ kind, estimatedCollateral, previousCollateral }: ApiPerpsQuote) {
  if (kind !== 'open' && kind !== 'increase') return undefined;

  return getCollateralAdded(estimatedCollateral, previousCollateral, kind === 'open');
}

/**
 * What a trade shows on the right of its row: the profit or the loss a reduce, a close or a liquidation realized after
 * the trading fee, and the margin other trades put in. The wallet feed, the Futures feed and the history of a position
 * show the same, as on iOS and Android.
 */
export function getPerpsTradeAmount(fill: ApiPerpsFill, currency: PerpsCurrency): PerpsTradeAmount {
  if (!isPerpsTradeRealizingPnl(fill)) {
    const invested = getPerpsFillInvested(fill);

    // Invested keeps its cents, as on the position
    return {
      text: invested !== undefined
        ? formatPerpsAssetValue(invested, currency)
        : formatPerpsMoneyRounded(fill.notional, currency),
    };
  }

  return getPerpsProfitLossAmount(fill.netPnl, currency);
}

/**
 * A profit or a loss as a row shows it, a realized one or one a close or a reduce under way expects. A loss reads in
 * the text color, as a sent transfer does, and a profit in green.
 */
export function getPerpsProfitLossAmount(value: string | undefined, currency: PerpsCurrency): PerpsTradeAmount {
  const tone = getPerpsValueTone(value) === 'positive' ? 'positive' : undefined;

  return { text: formatPerpsSignedMoneyRounded(value, currency), tone };
}

/** The caption under the amount of `getPerpsTradeAmount` */
export function getPerpsTradeCaptionKey(fill: ApiPerpsFill) {
  if (isPerpsTradeRealizingPnl(fill)) return getPerpsPnlCaptionKey(fill.netPnl);

  return getPerpsFillInvested(fill) !== undefined ? 'Invested' : 'Trade Size';
}

function isPerpsTradeRealizingPnl({ eventKind }: ApiPerpsFill) {
  return eventKind === 'reduced' || eventKind === 'closed' || eventKind === 'liquidated';
}

export function getPerpsFillActionKind({ eventKind, isPartialLiquidation }: ApiPerpsFill): PerpsActionKind {
  // A reduction a liquidation forced shows as a liquidation, as the whole one does
  if (isPartialLiquidation) return 'liquidation';

  return ACTION_KIND_BY_FILL_EVENT[eventKind];
}

/**
 * The icon of a perps action, the same in the wallet feed, the Futures feed and the history of a position. A
 * liquidation, whole or partial, is red, and a withdrawal to the wallet is green, as a received transfer. A trade of a
 * short position shows its chart falling, as on iOS and Android.
 */
export function getPerpsActionIcon(
  kind: PerpsActionKind, side?: ApiPerpsPositionSide,
): { glyph: string; isNegative?: true; isIncoming?: true } {
  const glyph = side === 'short' && TRADE_ACTION_KINDS.has(kind)
    ? `${ACTION_ICONS[kind]} perps-glyph-falling`
    : ACTION_ICONS[kind];

  return {
    glyph,
    ...(kind === 'liquidation' && { isNegative: true }),
    ...(kind === 'withdrawal' && { isIncoming: true }),
  };
}

function getCollateralAdded(after: string | undefined, before: string | undefined, isOpen: boolean) {
  if (!isPerpsNumber(after) || (!isOpen && !isPerpsNumber(before))) return undefined;

  const added = Big(after).minus(isPerpsNumber(before) ? before : 0);

  return added.gt(0) ? added.toFixed() : undefined;
}

function isEntryPrice(price?: string, entryPrice?: string) {
  return isPerpsNumber(price) && isPerpsNumber(entryPrice)
    && Big(price).minus(entryPrice).abs().lte(
      Big(entryPrice).abs().times(ENTRY_PRICE_TOLERANCE).plus(HISTORY_PRICE_STEP),
    );
}

function getChartMarkerAppearance({
  eventKind, isPartialLiquidation, positionSide,
}: ApiPerpsFill): Pick<PlotMarker, 'icon' | 'tone'> {
  if (eventKind === 'liquidated' || isPartialLiquidation) return { icon: 'icon-exclamation', tone: 'negative' };

  const isBuy = (eventKind === 'opened' || eventKind === 'increased') === (positionSide === 'long');
  return isBuy ? { icon: 'icon-trend-up', tone: 'positive' } : { icon: 'icon-trend-down', tone: 'negative' };
}
