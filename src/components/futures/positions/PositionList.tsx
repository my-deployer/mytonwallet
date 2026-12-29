import type { TeactNode } from '../../../lib/teact/teact';
import React, { memo } from '../../../lib/teact/teact';
import { getActions, withGlobal } from '../../../global';

import type { ApiPerpsAccountPosition, ApiPerpsMarketAsset } from '../../../api/types';
import type { PerpsCurrency, PerpsState } from '../../../global/types';

import {
  isPerpsPositionAtRisk,
  isPerpsSnapshotStale,
  selectCurrentAccountPerps,
  selectPerpsCurrency,
  selectPerpsMarketAssetsById,
} from '../../../global/selectors';
import buildClassName from '../../../util/buildClassName';

import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';
import useCataloguePositions from '../hooks/useCataloguePositions';

import ShowAllButton from '../../common/ShowAllButton';
import Spinner from '../../ui/Spinner';
import LoadError from '../LoadError';
import PositionRow from './PositionRow';

import styles from './PositionList.module.scss';

interface OwnProps {
  limit?: number;
  isStale?: boolean;
  renderContainer?: (list: TeactNode, hasHiddenPositions: boolean) => TeactNode;
  onShowAllClick?: NoneToVoidFunction;
}

interface StateProps {
  positions?: ApiPerpsAccountPosition[];
  isSnapshotStale: boolean;
  liveContextById?: PerpsState['liveContextById'];
  isLoadFailed?: boolean;
  assetsById?: Record<string, ApiPerpsMarketAsset>;
  currency: PerpsCurrency;
  isSensitiveDataHidden?: true;
}

function PositionList({
  limit,
  isStale,
  positions,
  isSnapshotStale,
  liveContextById,
  isLoadFailed,
  assetsById,
  currency,
  isSensitiveDataHidden,
  renderContainer,
  onShowAllClick,
}: OwnProps & StateProps) {
  const { openFuturesPosition, openFutures, loadPerpsSnapshot } = getActions();

  const lang = useLang();
  const shownPositions = useCataloguePositions(positions, assetsById);

  // The Wallet screen also lists positions. `openFutures` keeps the position screen, which a tap on the tab would reset.
  const handlePositionClick = useLastCallback((assetId: string) => {
    openFuturesPosition({ assetId });
    openFutures(undefined, { forceOnHeavyAnimation: true });
  });

  if (!shownPositions) {
    return isLoadFailed
      ? <LoadError className="content-centered" onRetry={loadPerpsSnapshot} />
      : <div className={buildClassName(styles.status, 'content-centered')}><Spinner /></div>;
  }

  // The full list shows an empty-state message, while a preview renders nothing and its block hides
  if (!shownPositions.length) {
    return limit === undefined ? <p className={styles.status}>{lang('$perps_no_positions')}</p> : undefined;
  }

  const rows = shownPositions.map(renderPosition);
  const hasHiddenPositions = rows.includes(undefined);
  const list = <div className={styles.rows}>{rows}</div>;
  if (renderContainer) return renderContainer(list, hasHiddenPositions);

  return (
    <>
      {list}
      {onShowAllClick && hasHiddenPositions && (
        <ShowAllButton
          icon="icon-show-all-positions"
          label={lang('Show All Positions')}
          amount={shownPositions.length}
          onClick={onShowAllClick}
        />
      )}
    </>
  );

  function renderPosition(position: ApiPerpsAccountPosition, index: number) {
    const isAtRisk = isPerpsPositionAtRisk(position, liveContextById?.[position.assetId], isSnapshotStale);
    if (limit !== undefined && index >= limit && !isAtRisk) return undefined;

    return (
      <PositionRow
        key={position.id}
        position={position}
        asset={assetsById?.[position.assetId]}
        currency={currency}
        isSensitiveDataHidden={isSensitiveDataHidden}
        isStale={isStale}
        isAtRisk={isAtRisk}
        onClick={handlePositionClick}
      />
    );
  }
}

export default memo(withGlobal<OwnProps>((global): StateProps => {
  const accountPerps = selectCurrentAccountPerps(global);

  return {
    positions: accountPerps?.snapshot?.positions,
    isSnapshotStale: isPerpsSnapshotStale(accountPerps?.snapshot),
    liveContextById: global.perps.liveContextById,
    isLoadFailed: accountPerps?.isSnapshotLoadFailed,
    assetsById: selectPerpsMarketAssetsById(global),
    currency: selectPerpsCurrency(global),
    isSensitiveDataHidden: global.settings.isSensitiveDataHidden,
  };
})(PositionList));
