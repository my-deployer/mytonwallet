import type { ApiSwapCexLabel, ApiSwapDexRouterLabel } from '../../api/types';

import { getCexProviderName } from './cex';

const ROUTER_NAMES: Record<ApiSwapDexRouterLabel, string> = {
  'dedust-router-v2': 'DeDust',
  omniston: 'Omniston',
  jupiter: 'Jupiter',
  uniswap: 'Uniswap',
  lifi: 'LI.FI',
  layerzero: 'LayerZero',
};

/**
 * The name of the venue a swap goes through: the exchange of a CEX swap, the router of a DEX one. A router this build
 * does not know is named as it is labelled, and a DEX swap that names none has no venue to show.
 */
export function getSwapVenueName(route: 'dex' | 'cex' | undefined, label?: string, providerName?: string) {
  if (route === 'cex') return getCexProviderName(label as ApiSwapCexLabel | undefined, providerName);
  if (!label) return undefined;
  return Object.hasOwn(ROUTER_NAMES, label) ? ROUTER_NAMES[label as ApiSwapDexRouterLabel] : label;
}
