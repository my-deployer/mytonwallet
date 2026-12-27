import React, { memo, useMemo } from '../../../lib/teact/teact';

import type { ApiPerpsMarketAsset, ApiPerpsQuote } from '../../../api/types';
import type { PerpsCurrency } from '../../../global/types';

import { isPerpsNumber } from '../../../global/helpers/perps';
import { formatNumber } from '../../../util/formatNumber';
import { isPerpsMarginChange } from '../../../api/common/perps';
import { buildPerpsToken } from '../helpers/buildPerpsSections';
import {
  convertPerpsMoney, formatLeverageDirection, formatPerpsPreciseNumber, formatPositionLabel, getPerpsCurrencySymbol,
} from '../helpers/formatPerps';

import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

import TradeSummary from './TradeSummary';

interface OwnProps {
  quote: ApiPerpsQuote;
  isSensitiveDataHidden?: true;
  asset?: ApiPerpsMarketAsset;
  /** The market icon goes above the amount, which then goes without its gray box */
  currency: PerpsCurrency;
  hasIcon?: boolean;
  className?: string;
}

/**
 * The amount of a reviewed operation: the estimated collateral of a new position, the old and the new collateral of
 * an edited one, or the profit or loss of a closed one. An increase paid through a route shows the least collateral
 * the position gets, which the order is held to.
 */
function PositionSummary({
  quote, asset, currency, hasIcon, className, isSensitiveDataHidden,
}: OwnProps) {
  const lang = useLang();

  const token = useMemo(() => (hasIcon && asset ? buildPerpsToken(asset) : undefined), [asset, hasIcon]);
  const isClose = quote.kind === 'close';
  const isMarginChange = isPerpsMarginChange(quote.kind);
  const leastCollateral = quote.kind === 'increase' ? quote.route?.minimum?.collateral : undefined;

  // With cents, rounded half up, as Invested
  const formatCentsAmount = useLastCallback((amount: string) => formatNumber(amount, undefined, true));

  function convert(value?: string) {
    return isPerpsNumber(value) ? convertPerpsMoney(value, currency) : value;
  }

  return (
    <TradeSummary
      isSensitiveDataHidden={isSensitiveDataHidden}
      amount={isMarginChange ? quote.marginTopUp?.amount ?? quote.paymentAmount
        : convert(isClose ? quote.profitLoss : leastCollateral ?? quote.estimatedCollateral ?? quote.collateral)}
      isAmountMinimum={leastCollateral !== undefined}
      prevAmount={quote.kind === 'open' || isClose || isMarginChange ? undefined : convert(quote.previousCollateral)}
      currency={isMarginChange ? 'USDC' : getPerpsCurrencySymbol(currency)}
      formatAmount={isMarginChange ? formatPerpsPreciseNumber : formatCentsAmount}
      token={token}
      badge={token ? formatLeverageDirection(lang, quote.leverage, quote.side) : undefined}
      label={token ? undefined : formatPositionLabel(lang, asset?.symbol ?? '', quote.leverage, quote.side)}
      side={quote.side}
      withSign={isClose}
      isToned={isClose && Boolean(token)}
      className={className}
    />
  );
}

export default memo(PositionSummary);
