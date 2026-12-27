import React, { memo, useMemo } from '../../../lib/teact/teact';
import { getActions, withGlobal } from '../../../global';

import type { ApiOperation, ApiPerpsMarketAsset, ApiPerpsOperation } from '../../../api/types';
import type { PerpsHistoryState, PerpsMarketDetailState } from '../../../global/types';

import {
  getPerpsStoppedProceedsWithdrawal,
  hasPerpsFailedTrade,
  isPerpsOrderAwaitingTrade,
  isPerpsOrderFailed,
  isPerpsTradeUnderWay,
  mergePerpsJournalEntries,
} from '../../../global/helpers/perps';
import {
  isPerpsHistoryStale,
  selectCurrentAccountPerps,
  selectCurrentAccountState,
  selectIsTransportEnabled,
  selectPerpsMarketAsset,
  selectPerpsOperations,
} from '../../../global/selectors';
import { isPerpsMarginChange } from '../../../api/common/perps';
import { buildPositionActivityItems, mergeAccountFills } from '../helpers/perpsActivity';
import { PERPS_REFRESH_INTERVAL } from '../helpers/perpsRefresh';

import useLastCallback from '../../../hooks/useLastCallback';
import usePolling from '../../../hooks/usePolling';
import usePerpsStaleness from '../hooks/usePerpsStaleness';

import ActivityList from './ActivityList';

interface OwnProps {
  assetId: string;
  isActive?: boolean;
}

interface StateProps {
  isTransportEnabled: boolean;
  detail?: PerpsMarketDetailState;
  accountHistory?: PerpsHistoryState;
  asset?: ApiPerpsMarketAsset;
  operations?: ApiPerpsOperation[];
  longOperations?: ApiOperation[];
}

/**
 * Every trade of the account in the market, over all its positions, under the dates of their days with no title over
 * them, older ones loading as the screen scrolls, as the activity of a token does. The market detail brings only the
 * account's own trades.
 */
function MarketActivity({
  assetId, isActive, isTransportEnabled, detail, accountHistory, asset, operations, longOperations,
}: OwnProps & StateProps) {
  const { loadPerpsMarketDetail } = getActions();

  const refresh = useLastCallback(() => {
    loadPerpsMarketDetail({ assetId });
  });

  // The transport refreshes the open market when the account history changes.
  usePolling(refresh, isActive, isTransportEnabled ? undefined : PERPS_REFRESH_INTERVAL,
    [assetId, isTransportEnabled], 'hide');

  const history = detail?.history;
  const marketFills = history?.fills;
  const accountFills = accountHistory?.fills;
  const fills = useMemo(
    () => mergeAccountFills(assetId, accountFills, marketFills),
    [assetId, accountFills, marketFills],
  );
  const items = useMemo(() => buildPositionActivityItems(fills).items, [fills]);
  const marginTopUps = useMemo(() => mergePerpsJournalEntries(
    history?.marginTopUps, accountHistory?.marginTopUps?.filter((item) => item.assetId === assetId),
  ), [accountHistory?.marginTopUps, assetId, history?.marginTopUps]);
  const isStale = usePerpsStaleness(
    isPerpsHistoryStale(history ?? accountHistory), Boolean(fills.length || marginTopUps?.length),
  );
  const pendingOperations = useMemo(() => operations?.filter((operation) => (
    operation.assetId === assetId && (
      isPerpsTradeUnderWay(operation) || isPerpsOrderAwaitingTrade(operation, longOperations, fills)
      || Boolean(getPerpsStoppedProceedsWithdrawal(operation, longOperations))
      || hasPerpsFailedTrade(operation, longOperations, fills) || isPerpsOrderFailed(operation)
      || (isPerpsMarginChange(operation.kind) && operation.state === 'completed')
    )
  )), [assetId, fills, longOperations, operations]);

  const handleLoadMore = useLastCallback(() => {
    loadPerpsMarketDetail({ assetId, isNextPage: true });
  });

  return (
    <ActivityList
      items={items}
      operations={pendingOperations}
      marginTopUps={marginTopUps}
      nextCursor={history?.nextCursor ?? history?.nextMarginTopUpCursor}
      isStale={isStale}
      asset={asset}
      onRetry={detail?.hasError ? refresh : undefined}
      onLoadMore={handleLoadMore}
    />
  );
}

export default memo(withGlobal<OwnProps>((global, { assetId }): StateProps => {
  const perps = selectCurrentAccountPerps(global);

  return {
    isTransportEnabled: selectIsTransportEnabled(global),
    detail: perps?.marketDetailById?.[assetId],
    accountHistory: perps?.history,
    asset: selectPerpsMarketAsset(global, assetId),
    operations: selectPerpsOperations(global),
    longOperations: selectCurrentAccountState(global)?.operations,
  };
})(MarketActivity));
