import type { UiAddonOperationKind } from '../../addons';
import type { ApiOperation } from '../../api/types';

/** The kinds of long operation the app itself has, which the shared banners show beside the addon's */
export const CORE_OPERATION_KINDS: Record<string, UiAddonOperationKind> = {
  swapRoute: {
    getTokenIds: (operation: ApiOperation) => (operation.kind === 'swapRoute'
      ? [operation.route.from.tokenId, operation.route.to.tokenId]
      : []),
  },
  // The token it pays with, the native coin the token swaps to, and the market it opens a position in
  futuresRouteOrder: {
    getTokenIds: (operation: ApiOperation) => (operation.kind === 'futuresRouteOrder'
      ? [operation.route.from.tokenId, operation.route.to.tokenId]
      : []),
    getFuturesAssetId: (operation: ApiOperation) => (operation.kind === 'futuresRouteOrder'
      ? operation.order.assetId
      : undefined),
  },
};
