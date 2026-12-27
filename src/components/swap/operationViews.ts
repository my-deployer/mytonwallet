import { getActions, getGlobal } from '../../global';

import type { UiAddonOperationView } from '../../addons';

import { buildFuturesRouteOrderDisplayData } from '../../global/helpers/futuresRouteOrderOperation';
import { isOperationDepositDone } from '../../global/helpers/operationState';
import { buildSwapRouteDisplayData } from '../../global/helpers/swapRouteOperation';
import {
  selectCurrentAccountPerpsPosition, selectPerpsMarketAsset, selectPerpsTradeBlockReason,
} from '../../global/selectors';

/** What a swap route's banner shows and does, loaded once one shows */
const swapRouteView: UiAddonOperationView = {
  buildDisplayData: (lang, operation, options) => (
    operation.kind === 'swapRoute'
      ? buildSwapRouteDisplayData(lang, operation, options?.isSensitiveDataHidden)
      : undefined
  ),
  // A route opens on the swap screen, which shows how its hops go; one waiting for the user goes on instead
  open: (operation) => {
    if (operation.state === 'needsAuthorization') {
      swapRouteView.finish(operation);
    } else {
      getActions().openSwapRoute({ operationId: operation.id, accountId: operation.accountId });
    }
  },
  finish: ({ id, accountId }) => getActions().startSwapRouteFinish({ operationId: id, accountId }),
  // The swap starts over from the form, with the pair and amount of the stopped one, which is cleared. A pair the app
  // does not know opens no form, and the stopped route stays where it tells where its funds are, as on iOS and Android
  retry: (operation) => {
    if (operation.kind !== 'swapRoute') return;
    const { byTokenId } = getGlobal().swapTokenInfo;
    if (!byTokenId[operation.route.from.tokenId] || !byTokenId[operation.route.to.tokenId]) {
      getActions().showError({ error: 'Token Not Found' });
      return;
    }
    getActions().dismissOperation({ id: operation.id });
    getActions().startSwap({
      tokenInId: operation.route.from.tokenId,
      tokenOutId: operation.route.to.tokenId,
      amountIn: operation.route.fromAmount,
    });
  },
};

/** What the banner of a Futures route order shows and does, from its swap to its position */
const futuresRouteOrderView: UiAddonOperationView = {
  buildDisplayData: (lang, operation, options) => (
    operation.kind === 'futuresRouteOrder'
      ? buildFuturesRouteOrderDisplayData(lang, operation, {
        marketSymbol: selectPerpsMarketAsset(getGlobal(), operation.order.assetId)?.symbol,
        isSensitiveDataHidden: options?.isSensitiveDataHidden,
      })
      : undefined
  ),
  // The order has no screen of its own: its banner tells how it goes, and its market shows the position it opens or
  // adds to. One waiting for the user goes on instead
  open: (operation) => {
    if (operation.state === 'needsAuthorization') {
      futuresRouteOrderView.finish(operation);
    } else if (operation.kind === 'futuresRouteOrder') {
      getActions().openFuturesMarket({ assetId: operation.order.assetId });
    }
  },
  // The authorization of a route's steps asks for the order's signature as it asks for a hop's
  finish: ({ id, accountId }) => getActions().startSwapRouteFinish({ operationId: id, accountId }),
  // The order starts over from its form, paid from where the stopped one left the funds, and the stopped one is
  // cleared: the form of a new position, or the edit of the open one for an increase. A market that cannot be traded
  // now, or an increase whose position is gone, opens no form, and the stopped order stays where it tells where its
  // funds are
  retry: (operation) => {
    if (operation.kind !== 'futuresRouteOrder') return;
    const { route, order } = operation;
    const global = getGlobal();
    const isIncrease = order.kind === 'increase';
    if (!selectPerpsMarketAsset(global, order.assetId)
      || selectPerpsTradeBlockReason(global, order.assetId, order.kind) !== undefined
      || (isIncrease && !selectCurrentAccountPerpsPosition(global, order.assetId))) {
      getActions().showError({ error: 'This action is no longer available.' });
      return;
    }
    const funding = isOperationDepositDone(operation)
      ? { isPaidFromBalance: true as const }
      : { depositTokenId: route.receivedAmount ? route.to.tokenId : route.from.tokenId };
    getActions().dismissOperation({ id: operation.id });
    if (isIncrease) {
      getActions().startPerpsTrade({ kind: 'edit', assetId: order.assetId, form: funding });
    } else {
      getActions().startPerpsTrade({
        kind: 'open', assetId: order.assetId, side: order.side, form: { leverage: order.leverage, ...funding },
      });
    }
  },
};

export default { swapRoute: swapRouteView, futuresRouteOrder: futuresRouteOrderView };
