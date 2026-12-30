import type { LangFn } from '../langProvider';

import { Big } from '../../lib/big.js';
import { applyThousandsGrouping, MISSING_VALUE } from '../formatNumber';

const FRACTION_DIGITS = 2;

// `formatNumber` keeps two significant digits below 1, which would read 0.0056% where the other platforms read 0.01%
function formatRateGap(percent: number) {
  return `${applyThousandsGrouping(new Big(percent).round(FRACTION_DIGITS, Big.roundHalfUp).toString())}%`;
}

export function formatPriceImpact(priceImpact: number | undefined) {
  if (priceImpact === undefined) return undefined;

  // The swap service reports an impact the venue does not measure as a negative number
  return priceImpact < 0 ? MISSING_VALUE : formatRateGap(priceImpact);
}

/**
 * The swap service reports one gap to the market for both sides of it. A rate above the market is not a loss, so it
 * leaves no price impact; a pool never pays more than the market, so it is a warning of its own.
 */
export function splitRateGap(impact: number, isRateAboveMarket?: boolean) {
  return isRateAboveMarket
    ? { priceImpact: 0, rateAboveMarket: impact }
    : { priceImpact: impact, rateAboveMarket: undefined };
}

export function getRateWarning(lang: LangFn, priceImpact: number, rateAboveMarket?: number) {
  return rateAboveMarket
    ? {
      title: lang('The exchange rate is above market value!', { value: formatRateGap(rateAboveMarket) }),
      message: lang('The price of one of the tokens may be wrong. Make sure that both tokens are genuine.'),
    }
    : {
      title: lang('The exchange rate is below market value!', { value: formatRateGap(priceImpact) }),
      message: lang('We do not recommend to perform an exchange, try to specify a lower amount.'),
    };
}
