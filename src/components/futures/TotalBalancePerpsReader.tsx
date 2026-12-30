import { memo } from '../../lib/teact/teact';
import { withGlobal } from '../../global';

import { selectCurrentAccountId, selectTotalBalancePerpsReading } from '../../global/selectors';

import usePerpsSnapshotPolling from './hooks/usePerpsSnapshotPolling';

interface StateProps {
  accountId?: string;
  reading?: 'poll' | 'once';
}

/**
 * Keeps the current account's positions that its total balance counts up to date on every screen, also those that
 * replace the wallet's, such as Portfolio, Settings and the Agent in portrait
 */
function TotalBalancePerpsReader({ accountId, reading }: StateProps) {
  usePerpsSnapshotPolling(Boolean(reading), reading === 'once', accountId);

  return undefined;
}

export default memo(withGlobal((global): StateProps => {
  return {
    accountId: selectCurrentAccountId(global),
    reading: selectTotalBalancePerpsReading(global),
  };
})(TotalBalancePerpsReader));
