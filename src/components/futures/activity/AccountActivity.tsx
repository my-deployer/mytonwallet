import React, { memo, useMemo } from '../../../lib/teact/teact';
import { getActions, withGlobal } from '../../../global';

import type { ApiOperation, ApiPerpsMarketAsset, ApiPerpsOperation } from '../../../api/types';
import type { PerpsHistoryState } from '../../../global/types';

import {
  getIsPerpsReviewAgainFailure,
  getPerpsStoppedProceedsWithdrawal,
  hasPerpsFailedTrade,
  isPerpsOrderAwaitingTrade,
  isPerpsOrderFailed,
  isPerpsTradeUnderWay,
} from '../../../global/helpers/perps';
import {
  isPerpsHistoryStale,
  selectCurrentAccountPerps,
  selectCurrentAccountState,
  selectPerpsActivityPreviewLimit,
  selectPerpsMarketAssetsByName,
  selectPerpsOperations,
} from '../../../global/selectors';
import { isPerpsMarginChange } from '../../../api/common/perps';
import { buildPerpsActivityItems } from '../helpers/perpsActivity';

import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';
import usePerpsStaleness from '../hooks/usePerpsStaleness';

import ActivityList from './ActivityList';

interface OwnProps {
  /** A preview shows the newest trades, as many as its menu sets, with "Show All Actions" for the rest */
  isPreview?: boolean;
  /** The screen that shows only the trades names them in its header */
  noTitle?: boolean;
  onShowAllClick?: NoneToVoidFunction;
}

interface StateProps {
  history?: PerpsHistoryState;
  assetsByName?: Record<string, ApiPerpsMarketAsset>;
  operations?: ApiPerpsOperation[];
  longOperations?: ApiOperation[];
  previewLimit: number;
}

/** The trades of the account: a preview on Futures Home, and all of them on a screen of their own */
function AccountActivity({
  isPreview, noTitle, onShowAllClick, history, assetsByName, operations, longOperations, previewLimit,
}: OwnProps & StateProps) {
  const { loadPerpsHistory, setPerpsActivityPreviewLimit } = getActions();
  const lang = useLang();

  // A refresh replaces `history` once to mark the loading and once with the result, while `fills` changes only with it
  const fills = history?.fills;
  const items = useMemo(() => buildPerpsActivityItems(fills ?? [], assetsByName), [assetsByName, fills]);
  // The history has no balance withdrawals, so they come from the operations. A withdrawal that only sent the user
  // back to the review moved no funds, so it is left out. A completed order or margin addition stays in place of its
  // trade until the history lists it, as does an order whose withdrawal of the proceeds stopped, which its trade then
  // tells. A failed order whose failed trade the history lists gives that trade what to show, and one without lists
  // as failed, as on iOS and Android.
  const activityOperations = useMemo(() => operations?.filter((operation) => (
    operation.kind === 'withdraw' || isPerpsMarginChange(operation.kind)
      ? !getIsPerpsReviewAgainFailure(operation)
      : isPerpsTradeUnderWay(operation) || isPerpsOrderAwaitingTrade(operation, longOperations, fills)
        || Boolean(getPerpsStoppedProceedsWithdrawal(operation, longOperations))
        || hasPerpsFailedTrade(operation, longOperations, fills) || isPerpsOrderFailed(operation)
  )), [fills, longOperations, operations]);
  const isStale = usePerpsStaleness(
    isPerpsHistoryStale(history), Boolean(fills?.length || history?.marginTopUps?.length),
  );

  const handleLoadMore = useLastCallback(() => {
    loadPerpsHistory({ isNextPage: true });
  });

  const handleRetry = useLastCallback(() => {
    loadPerpsHistory();
  });

  const handleLimitChange = useLastCallback((limit: number) => {
    setPerpsActivityPreviewLimit({ limit });
  });

  return (
    <ActivityList
      title={noTitle ? undefined : lang('Activity')}
      items={items}
      operations={activityOperations}
      marginTopUps={history?.marginTopUps}
      nextCursor={history?.nextCursor ?? history?.nextMarginTopUpCursor}
      isStale={isStale}
      assetsByName={assetsByName}
      limit={isPreview ? previewLimit : undefined}
      onShowAllClick={onShowAllClick}
      onLimitChange={isPreview ? handleLimitChange : undefined}
      onRetry={history?.hasError ? handleRetry : undefined}
      onLoadMore={handleLoadMore}
    />
  );
}

export default memo(withGlobal<OwnProps>((global): StateProps => {
  return {
    history: selectCurrentAccountPerps(global)?.history,
    operations: selectPerpsOperations(global),
    longOperations: selectCurrentAccountState(global)?.operations,
    assetsByName: selectPerpsMarketAssetsByName(global),
    previewLimit: selectPerpsActivityPreviewLimit(global),
  };
})(AccountActivity));
