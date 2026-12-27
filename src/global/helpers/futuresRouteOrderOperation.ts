import type {
  ApiFuturesRouteOrderErrorCode, ApiFuturesRouteOrderOperation, ApiFuturesRouteOrderStep,
} from '../../api/types';
import type { LangFn } from '../../util/langProvider';
import type { OperationDisplayData } from './operationDisplay';

import { ARBITRUM_USDC_MAINNET, SENSITIVE_DATA_MASK } from '../../config';
import { formatCurrency } from '../../util/formatNumber';
import { toNativeDigits } from '../../util/nativeDigits';
import { isolateLtr, isolateLtrPair } from '../../util/stringFormat';
import { buildOperationDisplayData } from './operationDisplay';
import { isOperationDepositDone, isOperationOutcomeUnknown } from './operationState';

/** Why an order stopped, or where to look for what became of it, as its status tells */
const FAILURE_KEYS: Record<ApiFuturesRouteOrderErrorCode, string> = {
  route_not_sent: '$swap_route_not_sent',
  hop_failed: '$swap_route_hop_failed',
  hop_short: '$swap_route_hop_short',
  hop_uncertain: '$swap_route_hop_uncertain',
  price_moved: '$futures_route_price_moved',
  open_not_sent: '$futures_route_open_not_sent',
  open_expired: '$futures_route_open_expired',
  deposit_uncertain: '$operation_check_activity',
  order_failed: '$perps_operation_in_balance',
  order_uncertain: '$operation_check_positions',
};

const SIDE_KEYS = { long: '$perps_feedback_long', short: '$perps_feedback_short' } as const;

type FormatAmount = (amount: string, symbol: string) => string;

/**
 * How a Futures route order reads on its banner: the position it opens or adds to, the path from the token to it, the
 * step under way or where its funds are. `marketSymbol` is the ticker of the market, which the order's ID stands in for while the
 * catalogue is not loaded. With `isSensitiveDataHidden`, no amount shows
 */
export function buildFuturesRouteOrderDisplayData(
  lang: LangFn,
  operation: ApiFuturesRouteOrderOperation,
  options?: { marketSymbol?: string; isSensitiveDataHidden?: boolean },
): OperationDisplayData {
  const { route, order } = operation;
  const formatAmount: FormatAmount = (amount, symbol) => (
    options?.isSensitiveDataHidden ? `${SENSITIVE_DATA_MASK} ${symbol}` : formatCurrency(amount, symbol)
  );
  const asset = options?.marketSymbol ?? order.assetId.slice(order.assetId.lastIndexOf(':') + 1);
  const position = {
    leverage: toNativeDigits(`${order.leverage}x`), side: lang(SIDE_KEYS[order.side]), asset,
  };
  const positionLabel = `${asset} ${lang('$perps_leverage_direction', [
    toNativeDigits(String(order.leverage)), lang(order.side === 'long' ? 'Long' : 'Short'),
  ]) as string}`;
  const swapTitle = `${route.from.symbol} → ${route.to.symbol}`;
  const isIncrease = order.kind === 'increase';
  const stepTitles: Record<ApiFuturesRouteOrderStep, string> = {
    swap: swapTitle,
    deposit: lang('PerpsDeposit'),
    trade: lang(isIncrease ? '$futures_operation_increase' : '$futures_operation_open'),
  };

  return buildOperationDisplayData(operation, {
    titles: isIncrease ? {
      inProgress: lang('Increasing %leverage% %side% %asset%', position) as string,
      completed: lang('$perps_toast_increased', { position: positionLabel }) as string,
      failed: lang('Position Didn\'t Increase'),
    } : {
      inProgress: lang('Opening %leverage% %side% %asset%', position) as string,
      completed: lang('%leverage% %side% %asset% Opened', position) as string,
      failed: lang('Position Didn\'t Open'),
    },
    subtitle: [route.from.symbol, route.to.symbol, positionLabel].join(' → '),
    status: buildStatus(lang, operation, positionLabel, formatAmount),
    actionTitles: { needsAction: lang('Continue') },
    stepTitles,
    stepDetails: buildStepDetails(lang, operation, positionLabel, formatAmount),
  });
}

/** What each step moves, once known: the swap's amounts, the native coin the order deposits, and the position */
function buildStepDetails(
  lang: LangFn, { route, order }: ApiFuturesRouteOrderOperation, positionLabel: string, formatAmount: FormatAmount,
): Record<ApiFuturesRouteOrderStep, string | undefined> {
  const sent = formatAmount(route.fromAmount, route.from.symbol);

  return {
    swap: isolateLtr(
      lang, route.receivedAmount ? `${sent} → ${formatAmount(route.receivedAmount, route.to.symbol)}` : sent,
    ),
    deposit: order.fromAmount ? isolateLtr(lang, formatAmount(order.fromAmount, route.to.symbol)) : undefined,
    trade: order.amount
      ? `${positionLabel} · ${isolateLtr(lang, formatAmount(order.amount, ARBITRUM_USDC_MAINNET.symbol))}`
      : positionLabel,
  };
}

/**
 * Where the funds of an order that stopped before its deposit are: in the native coin once the swap delivered, with
 * what it delivered, or still in the token the user pays with
 */
export function getFuturesRouteOrderFunds({ route }: ApiFuturesRouteOrderOperation) {
  return route.receivedAmount
    ? { symbol: route.to.symbol, amount: route.receivedAmount }
    : { symbol: route.from.symbol, amount: route.fromAmount };
}

function buildStatus(
  lang: LangFn, operation: ApiFuturesRouteOrderOperation, positionLabel: string, formatAmount: FormatAmount,
) {
  const { state, steps, route, order } = operation;

  switch (state) {
    case 'completed':
      return order.amount
        ? isolateLtr(lang, formatAmount(order.amount, ARBITRUM_USDC_MAINNET.symbol))
        : positionLabel;
    case 'needsAuthorization':
      return lang('$operation_step_authorize');
    case 'needsAttention':
    case 'failed':
    case 'cancelled': {
      const key = operation.error && FAILURE_KEYS[operation.error.code];
      // From the deposit on, the status tells where to look or that the funds are in the Futures balance. Before the
      // swap's outcome is known, where the funds are is not.
      if (isOperationOutcomeUnknown(operation)) return lang(key ?? '$operation_check_activity');
      if (isOperationDepositDone(operation) || operation.error?.code === 'order_failed') {
        return lang('$perps_operation_in_balance');
      }
      if (state === 'failed') return lang(key ?? '$operation_check_activity');

      const { symbol, amount } = getFuturesRouteOrderFunds(operation);
      const funds = lang('$swap_route_funds', { amount: isolateLtr(lang, formatAmount(amount, symbol)) }) as string;
      return key ? `${lang(key)} ${funds}` : funds;
    }
    default: {
      const step = steps.find((item) => item.state !== 'done');
      if (!step || step.id === 'swap') {
        return lang('$swap_route_hop_in_progress', isolateLtrPair(lang, route.from.symbol, route.to.symbol)) as string;
      }
      if (step.id === 'trade') return lang('$operation_step_order');
      // The deposit is sent once the order is signed, and then waits to arrive
      return lang(step.state === 'running' ? '$operation_step_arrival' : '$operation_step_deposit');
    }
  }
}
