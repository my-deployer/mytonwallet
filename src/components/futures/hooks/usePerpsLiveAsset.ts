import { useMemo } from '../../../lib/teact/teact';

import type { ApiPerpsLiveContext, ApiPerpsMarketAsset } from '../../../api/types';

import { withPerpsLiveContext } from '../../../global/helpers/perps';

/** The catalogue market with the live data the price stream has for it */
export default function usePerpsLiveAsset(asset?: ApiPerpsMarketAsset, liveContext?: ApiPerpsLiveContext) {
  return useMemo(() => asset && withPerpsLiveContext(asset, liveContext), [asset, liveContext]);
}
