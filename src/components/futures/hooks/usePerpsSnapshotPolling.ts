import { getActions } from '../../../global';

import { PERPS_REFRESH_INTERVAL } from '../helpers/perpsRefresh';

import usePolling from '../../../hooks/usePolling';

/**
 * Refreshes positions while visible if the account stream has stopped or the screen has no subscription.
 *
 * With `shouldLoadOnce` the screen loads them once, when it shows. The Wallet screen does so for an account without
 * positions: one load is enough to notice a position opened on another device, and the polling then starts.
 *
 * A screen that stays mounted across a wallet switch passes `accountId`, so the positions of the new wallet load
 * at once.
 */
export default function usePerpsSnapshotPolling(isActive?: boolean, shouldLoadOnce?: boolean, accountId?: string) {
  const { loadPerpsSnapshot } = getActions();

  usePolling(
    () => loadPerpsSnapshot({ isFallback: true }),
    isActive,
    shouldLoadOnce ? undefined : PERPS_REFRESH_INTERVAL,
    [shouldLoadOnce, accountId],
    'hide',
  );
}
