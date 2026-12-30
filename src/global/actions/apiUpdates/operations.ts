import { getUiAddon } from '../../../addons';
import { getNewlyCompletedIds, OPERATION_RECENT_COMPLETION_MS } from '../../helpers/operationState';
import { followPerpsWithdrawalStop } from '../../helpers/perpsFeedback';
import { addActionHandler, getGlobal, setGlobal } from '../../index';
import { settleLocalSwapRoutes, updateAccountState } from '../../reducers';
import { selectAccountState } from '../../selectors';

addActionHandler('apiUpdate', (global, actions, update) => {
  if (update.type !== 'updateOperations') return;

  const accountState = selectAccountState(global, update.accountId);
  if (!accountState) return;

  const previous = accountState.operations ?? [];
  const justCompletedIds = getNewlyCompletedIds(previous, update.operations);

  global = updateAccountState(global, update.accountId, { operations: update.operations });
  global = settleLocalSwapRoutes(global, update.accountId);
  global = getUiAddon()?.onOperationsUpdate?.(global, update.accountId, previous, update.operations) ?? global;
  if (justCompletedIds.length) {
    getUiAddon()?.onOperationsComplete?.(
      global, update.accountId, update.operations.filter(({ id }) => justCompletedIds.includes(id)),
    );

    global = {
      ...global,
      recentlyCompletedOperationIds: [...(global.recentlyCompletedOperationIds ?? []), ...justCompletedIds],
    };
    setTimeout(() => {
      const current = getGlobal();
      setGlobal({
        ...current,
        recentlyCompletedOperationIds: current.recentlyCompletedOperationIds?.filter(
          (id) => !justCompletedIds.includes(id),
        ),
      });
    }, OPERATION_RECENT_COMPLETION_MS);
  }

  setGlobal(global);
  followPerpsWithdrawalStop(update.accountId, previous, update.operations);
});
