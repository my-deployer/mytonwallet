import type { getActions } from '../../index';
import type { GlobalState } from '../../types';

import { isPerpsMarginChange } from '../../../api/common/perps';
import { persistCache } from '../../cache';
import {
  getIsPerpsReviewAgainFailure, isPerpsOperationUnderWay, isPerpsOrderCompleted, isPerpsTradeFilled,
} from '../../helpers/perps';
import {
  finishPerpsFeedback, followPerpsAuthorization, followPerpsOperationEnd, startPerpsFeedback,
} from '../../helpers/perpsFeedback';
import { executingOperationIds } from '../../helpers/perpsSubmission';
import { addActionHandler, setGlobal } from '../../index';
import {
  clearPerpsTrade,
  prunePerpsReceipts,
  updatePerpsLiveContexts,
  updatePerpsNavigation,
  updatePerpsOperation,
  updatePerpsTrade,
} from '../../reducers';
import {
  selectAccountPerpsOperation,
  selectAccountState,
  selectCurrentAccountId,
  selectCurrentAccountPerps,
  selectOpenSection,
} from '../../selectors';

addActionHandler('apiUpdate', (global, actions, update) => {
  switch (update.type) {
    case 'perpsOperationUpdated': {
      const { operation } = update;
      // `submitPerpsTrade` gets the same refusal as its result, and only it knows whether the review opens again
      if (executingOperationIds.has(operation.id) && getIsPerpsReviewAgainFailure(operation)) break;

      const accountState = selectAccountState(global, operation.accountId);
      const previous = selectAccountPerpsOperation(global, operation.accountId, operation.id);
      const isOrderJustCompleted = previous !== undefined
        && (isPerpsOperationUnderWay(previous) || previous.state === 'unknown')
        && (isPerpsOrderCompleted(operation, accountState?.operations)
          || (isPerpsMarginChange(operation.kind) && operation.state === 'completed'));
      global = updatePerpsOperation(global, operation);
      // Storing an operation may drop old resolved ones from the journal, and their receipts go with them
      global = prunePerpsReceipts(global, operation.accountId);
      const { trade } = global.perps;

      // The execution result handles an operation that failed before submission
      const isSubmitted = operation.stage !== 'preparing'
        && !(operation.state === 'partial' && trade?.withdrawalAmount !== undefined);
      const isProgressDone = trade?.step === 'progress' && trade.operationId === operation.id && isSubmitted;
      const quote = isProgressDone ? trade.quote : undefined;
      const isHandedOver = isProgressDone && quote?.kind !== 'leverage' && !isPerpsMarginChange(quote?.kind);
      const isDeposit = quote !== undefined && (quote.kind === 'open' || quote.kind === 'increase')
        && quote.funding !== 'balance';
      const isFollowedOnHome = isHandedOver && (isDeposit || trade.balanceWithdrawal !== undefined);
      if (isHandedOver) {
        global = clearPerpsTrade(global);
        if (isFollowedOnHome && selectOpenSection(global) === 'futures') {
          global = updatePerpsNavigation(global, { screen: 'home' });
        }
      } else if (isProgressDone) {
        global = updatePerpsTrade(global, { step: 'receipt' });
      }
      setGlobal(global);
      if (isHandedOver) startPerpsFeedback(operation);
      if (isPerpsTradeFilled(operation)) {
        finishPerpsFeedback(operation);
        // The close toast needs the realized PnL before the withdrawal finishes
        if (operation.kind === 'close' && operation.orderId !== undefined
          && operation.accountId === selectCurrentAccountId(global)
          && (previous?.orderId === undefined || !isPerpsTradeFilled(previous))) {
          actions.loadPerpsHistory({ source: 'public' });
        }
      }
      followPerpsAuthorization(previous, operation);
      followPerpsOperationEnd(operation);
      if (isOrderJustCompleted && selectCurrentAccountId(global) === operation.accountId) {
        readTradeOfCompletedOrder(global, actions, operation.assetId);
      }
      persistCache();
      break;
    }

    case 'updatePerpsAssets': {
      const { market } = global.perps;
      // A catalogue in another language than the app is about to be replaced by the next refresh. A catalogue the
      // market is already built from needs no reload.
      const isOtherLanguage = update.langCode !== undefined && update.langCode !== global.settings.langCode;
      const isApplied = market !== undefined
        && market.langCode === update.langCode
        && market.assetsFetchedAt >= update.fetchedAt;
      if (!isOtherLanguage && !isApplied) {
        actions.loadPerpsMarket();
      }
      break;
    }

    case 'updatePerpsPreviewPrice': {
      const { trade } = global.perps;
      if (trade?.step === 'form' && trade.assetId === update.assetId && trade.accountId === update.accountId) {
        setGlobal(updatePerpsTrade(global, { previewBookPrice: update.price ?? '' }));
      }
      break;
    }

    case 'updatePerpsPrices':
      setGlobal(updatePerpsLiveContexts(global, update.prices));
      break;

    case 'walletWithdraw':
      if (!update.error || update.accountId !== selectCurrentAccountId(global)) break;
      actions.showDialog({ message: 'PerpsWithdrawalLeftOnBalance' });
      break;

    default:
      break;
  }
});

// The history lists an order's trade only once it is read after the order ends, so this reads it at once, as on iOS,
// in place of the submission's own reads
function readTradeOfCompletedOrder(global: GlobalState, actions: ReturnType<typeof getActions>, assetId: string) {
  actions.loadPerpsSnapshot();
  actions.loadPerpsHistory();
  if (selectCurrentAccountPerps(global)?.marketDetailById?.[assetId]) {
    actions.loadPerpsMarketDetail({ assetId });
  }
}
