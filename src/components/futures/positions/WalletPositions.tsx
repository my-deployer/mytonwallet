import React, { memo } from '../../../lib/teact/teact';
import { getActions, withGlobal } from '../../../global';

import type { ApiPerpsAccountPosition, ApiPerpsMarketAsset } from '../../../api/types';

import {
  selectCurrentAccountId,
  selectCurrentAccountPerps,
  selectIsPerpsWalletBlockReading,
  selectIsPerpsWalletBlockVisible,
  selectPerpsMarketAssetsById,
  selectPerpsPositionsTitle,
  selectShouldLoadPerpsOnce,
} from '../../../global/selectors';
import { POSITIONS_PREVIEW_LIMIT, POSITIONS_SECTION_ID } from '../helpers/buildPerpsSections';

import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';
import useCataloguePositions from '../hooks/useCataloguePositions';
import usePerpsSnapshotPolling from '../hooks/usePerpsSnapshotPolling';

import PositionList from './PositionList';

import futuresStyles from '../Futures.module.scss';
import styles from './WalletPositions.module.scss';

interface StateProps {
  titleKey: string;
  accountId?: string;
  isVisible: boolean;
  isReading: boolean;
  positions?: ApiPerpsAccountPosition[];
  assetsById?: Record<string, ApiPerpsMarketAsset>;
  shouldLoadOnce: boolean;
}

function WalletPositions({
  accountId, isVisible, isReading, positions, assetsById, shouldLoadOnce, titleKey,
}: StateProps) {
  const { openFuturesSection } = getActions();

  const lang = useLang();
  const positionsCount = useCataloguePositions(positions, assetsById)?.length;

  // Under a list, which covers the block, `TotalBalancePerpsReader` reads the positions instead
  usePerpsSnapshotPolling(isReading, shouldLoadOnce, accountId);

  const handleShowAllClick = useLastCallback(() => {
    openFuturesSection({ sectionId: POSITIONS_SECTION_ID });
  });

  // The block shows only with positions, as on iOS, so the Wallet does not jump when the first snapshot arrives empty
  if (!isVisible || !positionsCount) return undefined;

  return (
    <section className={styles.root}>
      <h2 className={styles.caption}>{lang(titleKey)}</h2>
      <div className={futuresStyles.card}>
        <PositionList
          limit={POSITIONS_PREVIEW_LIMIT}
          onShowAllClick={handleShowAllClick}
        />
      </div>
    </section>
  );
}

export default memo(withGlobal((global): StateProps => {
  const accountPerps = selectCurrentAccountPerps(global);

  return {
    titleKey: selectPerpsPositionsTitle(global),
    accountId: selectCurrentAccountId(global),
    isVisible: selectIsPerpsWalletBlockVisible(global),
    isReading: selectIsPerpsWalletBlockReading(global),
    positions: accountPerps?.snapshot?.positions,
    assetsById: selectPerpsMarketAssetsById(global),
    shouldLoadOnce: selectShouldLoadPerpsOnce(global),
  };
})(WalletPositions));
