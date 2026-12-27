import type { ApiPerpsMarketAsset, ApiPerpsOperation, ApiPerpsQuote } from '../../../api/types';
import type { PerpsCurrency, PerpsTradeState, SuccessToastType } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';

import { ARBITRUM_USDC_MAINNET, SENSITIVE_DATA_MASK } from '../../../config';
import { Big } from '../../../lib/big.js';
import { isPerpsNumber, isPerpsTradeFilled } from '../../../global/helpers/perps';
import { isolateLtr } from '../../../util/stringFormat';
import { buildPerpsToken } from './buildPerpsSections';
import {
  formatLeverage, formatPerpsFeedbackMoney, formatPerpsUsdc, formatPositionLabel, getSideLabel,
} from './formatPerps';
import { getPerpsQuoteInvested } from './perpsActivity';

/** What a filled order did, the first line of its toast */
export const PERPS_DONE_TITLES = {
  open: 'Position Opened',
  increase: 'Position Increased',
  reduce: 'Position Reduced',
  close: 'Position Closed',
} as const;
const STARTED_TITLES = {
  open: '$perps_toast_opening',
  increase: '$perps_toast_increasing',
  reduce: '$perps_toast_reducing',
  close: '$perps_toast_closing',
} as const;

export default function buildPerpsSuccessToast(
  lang: LangFn,
  trade: PerpsTradeState,
  operation: ApiPerpsOperation,
  asset: ApiPerpsMarketAsset | undefined,
  currency: PerpsCurrency,
  isSensitiveDataHidden?: boolean,
): SuccessToastType {
  const target = { type: 'perpsOperation', operationId: operation.id } as const;

  if (operation.kind === 'withdraw') {
    const amount = trade.balanceWithdrawal?.receiveAmount ?? operation.withdrawalAmount;
    const amountText = isolateLtr(lang, isSensitiveDataHidden ? SENSITIVE_DATA_MASK : formatPerpsUsdc(amount));

    return {
      tone: 'green',
      title: lang('$perps_withdrawing', { amount: amountText }) as string,
      detail: amountText,
      assets: [{ type: 'token', token: ARBITRUM_USDC_MAINNET }],
      target,
    };
  }

  const { kind, side, leverage, funding } = trade.quote!;
  const isOpening = kind === 'open' || kind === 'increase';
  const amountText = formatPerpsOrderAmount(trade.quote!, currency, isSensitiveDataHidden);
  const symbol = asset?.symbol ?? operation.assetId;
  const label = formatPositionLabel(lang, symbol, leverage, side);
  const isStarted = !isOpening || funding !== 'balance' || !isPerpsTradeFilled(operation);
  const title = isStarted
    ? lang(STARTED_TITLES[kind as keyof typeof STARTED_TITLES], {
      position: lang('$perps_feedback_position', {
        asset: symbol,
        direction: getSideLabel(lang, side),
        leverage: formatLeverage(leverage),
      }),
    }) as string
    : lang(PERPS_DONE_TITLES[kind as keyof typeof PERPS_DONE_TITLES]);

  const startedDetail = amountText ? isolateLtr(lang, amountText) : label;

  return {
    tone: isOpening
      ? (side === 'short' ? 'red' : 'green')
      : (isPerpsNumber(trade.quote!.profitLoss) && Big(trade.quote!.profitLoss).lt(0) ? 'red' : 'green'),
    title,
    detail: isStarted ? startedDetail : formatPerpsOrderDetail(lang, label, amountText),
    assets: asset ? [{ type: 'token', token: buildPerpsToken(asset) }] : [],
    target,
    // An order paid from the balance may fill before the toast, which then tells of the trade
  };
}

/**
 * What an order puts in, or for a close the profit or loss it realizes, with its sign: as reviewed, or [profitLoss]
 * once its trade tells it
 */
export function formatPerpsOrderAmount(
  quote: ApiPerpsQuote, currency: PerpsCurrency, isSensitiveDataHidden?: boolean, profitLoss?: string,
  noEstimate?: boolean,
) {
  if (isSensitiveDataHidden) return SENSITIVE_DATA_MASK;

  const isClose = quote.kind === 'close';
  // A close filled in part realized only part of what its review expected, so only its trade tells the result
  const estimate = noEstimate ? undefined : quote.profitLoss;
  // What an opening or an increase puts in, as Activity names it Invested: an increase's collateral is the whole
  // position's
  const amount = isClose
    ? profitLoss ?? estimate
    : getPerpsQuoteInvested(quote) ?? quote.estimatedCollateral ?? quote.collateral;

  return isPerpsNumber(amount) ? formatPerpsFeedbackMoney(amount, currency, isClose) : undefined;
}

/** The second line of a filled order's toast: the position and its amount, as "2x Long BTC · $10" */
export function formatPerpsOrderDetail(lang: LangFn, label: string, amountText?: string) {
  return amountText ? `${label} · ${isolateLtr(lang, amountText)}` : label;
}
