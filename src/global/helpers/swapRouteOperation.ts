import type { ApiSwapRouteErrorCode, ApiSwapRouteHop, ApiSwapRouteOperation } from '../../api/types';
import type { LangFn } from '../../util/langProvider';
import type { OperationDisplayData } from './operationDisplay';

import { SENSITIVE_DATA_MASK } from '../../config';
import { formatCurrency } from '../../util/formatNumber';
import { formatLtrPath, isolateLtr, isolateLtrPair } from '../../util/stringFormat';
import { getSwapVenueName } from '../../util/swap/venue';
import { buildOperationDisplayData } from './operationDisplay';
import { isOperationOutcomeUnknown } from './operationState';

/** Why a route stopped, as its status tells */
const FAILURE_KEYS: Record<ApiSwapRouteErrorCode, string> = {
  route_not_sent: '$swap_route_not_sent',
  price_moved: '$swap_route_price_moved',
  no_quote: '$swap_route_no_quote',
  hop_not_sent: '$swap_route_hop_not_sent',
  hop_not_arrived: '$swap_route_hop_not_arrived',
  hop_funds_unknown: '$swap_route_hop_not_sent',
  hop_failed: '$swap_route_hop_failed',
  hop_short: '$swap_route_hop_short',
  hop_uncertain: '$swap_route_hop_uncertain',
  hop_expired: '$swap_route_hop_expired',
};

/**
 * How a swap route reads on its banner: the pair, the path, the hop under way or where its funds are. With
 * `isSensitiveDataHidden`, no amount shows
 */
export function buildSwapRouteDisplayData(
  lang: LangFn, operation: ApiSwapRouteOperation, isSensitiveDataHidden?: boolean,
): OperationDisplayData {
  const { route, hops } = operation;
  const formatAmount = (amount: string, symbol: string) => (
    isSensitiveDataHidden ? `${SENSITIVE_DATA_MASK} ${symbol}` : formatCurrency(amount, symbol)
  );
  const pair = { from: isolateLtr(lang, route.from.symbol), to: isolateLtr(lang, route.to.symbol) };

  return buildOperationDisplayData(operation, {
    titles: {
      inProgress: lang('$swap_route_title_in_progress', pair) as string,
      completed: lang('$swap_route_title_completed', pair) as string,
      failed: lang('$swap_route_title_failed', pair) as string,
    },
    subtitle: formatLtrPath(lang, [...hops.map(({ from }) => from.symbol), route.to.symbol]),
    status: buildStatus(lang, operation, formatAmount),
    actionTitles: { needsAction: lang('Continue') },
    stepTitles: Object.fromEntries(operation.steps.map(({ id }, index) => [
      id, formatLtrPath(lang, [hops[index]?.from.symbol ?? '', hops[index]?.to.symbol ?? '']),
    ])),
    stepDetails: Object.fromEntries(operation.steps.map(({ id }, index) => [
      id, buildHopDetail(lang, hops[index], formatAmount),
    ])),
  });
}

type FormatAmount = (amount: string, symbol: string) => string;

/** Where a hop swaps and, once known, what it swaps and what it delivered */
function buildHopDetail(lang: LangFn, hop: ApiSwapRouteHop | undefined, formatAmount: FormatAmount) {
  if (!hop) return undefined;

  const { from, to, fromAmount, toAmount } = hop;
  const amounts = fromAmount
    ? formatLtrPath(
      lang, [formatAmount(fromAmount, from.symbol), ...(toAmount ? [formatAmount(toAmount, to.symbol)] : [])],
    )
    : undefined;
  const parts = [getSwapVenueName(hop.route, hop.label), amounts].filter(Boolean);

  return parts.length ? parts.join(' · ') : undefined;
}

/**
 * Where the funds of a route that stopped are: in what the last hop that delivered left in the wallet, or still in the
 * token it started with
 */
export function getSwapRouteFunds({ route, hops }: ApiSwapRouteOperation) {
  const delivered = hops.filter(({ toAmount }) => toAmount !== undefined).at(-1);
  return delivered
    ? { symbol: delivered.to.symbol, amount: delivered.toAmount! }
    : { symbol: route.from.symbol, amount: route.fromAmount };
}

function buildStatus(lang: LangFn, operation: ApiSwapRouteOperation, formatAmount: FormatAmount) {
  switch (operation.state) {
    case 'completed':
      return isolateLtr(
        lang, formatAmount(operation.route.receivedAmount ?? operation.route.toAmount, operation.route.to.symbol),
      );
    case 'needsAuthorization':
      return lang('$swap_route_needs_confirmation');
    case 'needsAttention':
    case 'failed':
    case 'cancelled': {
      const reason = operation.error ? lang(FAILURE_KEYS[operation.error.code] ?? '$swap_route_stopped') : undefined;
      // Where the funds are is not known while a hop's outcome is not: it may have spent what the hop before it left
      const isAway = operation.error?.code === 'hop_not_arrived' || operation.error?.code === 'hop_funds_unknown';
      if (isOperationOutcomeUnknown(operation) || operation.state === 'failed' || isAway) {
        return (reason ?? lang('$swap_route_stopped'));
      }
      const { symbol, amount } = getSwapRouteFunds(operation);
      const funds = lang('$swap_route_funds', { amount: isolateLtr(lang, formatAmount(amount, symbol)) });
      return reason ? `${reason} ${funds as string}` : funds as string;
    }
    default: {
      const index = operation.steps.findIndex(({ state }) => state !== 'done');
      const hop = operation.hops[Math.max(0, index)];
      return lang('$swap_route_hop_in_progress', isolateLtrPair(lang, hop.from.symbol, hop.to.symbol)) as string;
    }
  }
}
