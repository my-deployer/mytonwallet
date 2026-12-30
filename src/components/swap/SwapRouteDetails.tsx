import React, { memo } from '../../lib/teact/teact';

import type { ApiChain, ApiSwapRouteQuote } from '../../api/types';
import type { UserSwapToken } from '../../global/types';

import { MAX_PRICE_IMPACT_VALUE } from '../../config';
import buildClassName from '../../util/buildClassName';
import { formatCurrency } from '../../util/formatNumber';
import { formatLtrPath, isolateLtr } from '../../util/stringFormat';
import { formatPriceImpact, splitRateGap } from '../../util/swap/priceImpact';
import { getSwapVenueName } from '../../util/swap/venue';
import { findNativeToken, getChainByTokenId } from '../../util/tokens';

import useLang from '../../hooks/useLang';

import styles from './Swap.module.scss';

interface OwnProps {
  route: ApiSwapRouteQuote;
  tokens?: UserSwapToken[];
}

/**
 * What a swap route does before the user confirms it: its hops and venues, its price impact over all hops, the least it
 * delivers and what it costs
 */
function SwapRouteDetails({ route, tokens }: OwnProps) {
  const lang = useLang();
  const getSymbol = (tokenId: string) => (
    tokens?.find((token) => token.tokenId === tokenId)?.symbol
    ?? findNativeToken(getChainByTokenId(tokenId))?.symbol
    ?? ''
  );
  const lastHop = route.hops[route.hops.length - 1];
  const { priceImpact } = splitRateGap(route.impact, route.isRateAboveMarket);
  const isPriceImpactError = priceImpact >= MAX_PRICE_IMPACT_VALUE;
  const path = formatLtrPath(lang, [...route.hops.map(({ from }) => getSymbol(from)), getSymbol(lastHop.to)]);

  function renderNativeAmounts(amounts: Partial<Record<ApiChain, string>>) {
    return Object.entries(amounts)
      .map(([chain, amount]) => formatCurrency(amount, findNativeToken(chain)?.symbol ?? ''))
      .join(', ');
  }

  return (
    <>
      <p className={styles.cexDescription}>{lang('$swap_route_description', { route: path })}</p>
      <div className={styles.advancedBlock}>
        {route.hops.map(({ from, to, estimate }) => (
          <div key={`${from}-${to}`} className={styles.advancedRow}>
            <span className={styles.advancedDescription}>{formatLtrPath(lang, [getSymbol(from), getSymbol(to)])}</span>
            <span className={styles.advancedValue}>
              {estimate.route === 'cex'
                ? getSwapVenueName('cex', estimate.cexLabel, estimate.providerName)
                : getSwapVenueName('dex', estimate.dexRouterLabel) ?? ''}
            </span>
          </div>
        ))}
        <div className={styles.advancedRow}>
          <span className={buildClassName(styles.advancedDescription, isPriceImpactError && styles.advancedError)}>
            {lang('Price Impact')}
          </span>
          <span className={buildClassName(styles.advancedValue, isPriceImpactError && styles.advancedError)}>
            {formatPriceImpact(priceImpact)}
          </span>
        </div>
        <div className={styles.advancedRow}>
          <span className={styles.advancedDescription}>{lang('Minimum Received')}</span>
          <span className={styles.advancedValue}>
            {isolateLtr(lang, formatCurrency(route.toMinAmount, getSymbol(lastHop.to)))}
          </span>
        </div>
        {Object.keys(route.networkFeeByChain).length > 0 && (
          <div className={styles.advancedRow}>
            <span className={styles.advancedDescription}>{lang('Blockchain Fee')}</span>
            <span className={styles.advancedValue}>{renderNativeAmounts(route.networkFeeByChain)}</span>
          </div>
        )}
        {Object.keys(route.gasReserves).length > 0 && (
          <div className={styles.advancedRow}>
            <span className={styles.advancedDescription}>{lang('$swap_route_gas_reserve')}</span>
            <span className={styles.advancedValue}>{renderNativeAmounts(route.gasReserves)}</span>
          </div>
        )}
      </div>
    </>
  );
}

export default memo(SwapRouteDetails);
