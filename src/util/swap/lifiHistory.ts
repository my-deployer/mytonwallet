import type { ApiSwapActivity, ApiSwapAsset, ApiTokenWithPrice } from '../../api/types';

import { getShownRoute } from './route';

/**
 * LI.FI can settle into a different token that is not yet in our asset catalogue. A row that shows a route buys the last
 * token of the route, which the settlement of its first hop says nothing about.
 */
export function getLifiReceivedToken(
  activity: ApiSwapActivity,
  catalogToken?: ApiSwapAsset | ApiTokenWithPrice,
): ApiSwapAsset | ApiTokenWithPrice | undefined {
  if (catalogToken || getShownRoute(activity)) return catalogToken;
  const received = activity.lifi?.received;
  if (!received) return undefined;

  return {
    name: received.symbol || 'Token',
    symbol: received.symbol || 'Token',
    chain: received.chain,
    tokenId: activity.to,
    decimals: received.decimals,
    isPopular: false,
    priceUsd: 0,
    tokenAddress: received.tokenAddress,
  };
}
