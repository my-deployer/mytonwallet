import React, { memo, useMemo } from '../../lib/teact/teact';
import { getActions, withGlobal } from '../../global';

import type { ApiPerpsLiveContext, ApiPerpsMarketAsset } from '../../api/types';
import type { PerpsCurrency } from '../../global/types';

import {
  getIsPerpsRegionReason,
  getIsPerpsWalletSwitchReason,
  isPerpsTradeDisabledBy,
  selectIsPerpsMarketStale,
  selectPerpsAssetDescription,
  selectPerpsCurrency,
  selectPerpsMarketAsset,
  selectPerpsTradeBlockReason,
} from '../../global/selectors';
import buildClassName from '../../util/buildClassName';
import { buildPerpsToken } from './helpers/buildPerpsSections';
import { getPerpsAssetName, getPerpsErrorText } from './helpers/formatPerps';

import useCurrentOrPrev from '../../hooks/useCurrentOrPrev';
import { useDeviceScreen } from '../../hooks/useDeviceScreen';
import useHideBottomBar from '../../hooks/useHideBottomBar';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import usePerpsLiveAsset from './hooks/usePerpsLiveAsset';
import usePerpsStaleness from './hooks/usePerpsStaleness';

import TradeNotice from '../swap/TradeNotice';
import ActionButton from './ActionButton';
import MarketActivity from './activity/MarketActivity';
import Chart from './Chart';
import DataStatusRow from './DataStatusRow';
import OnboardingButton from './OnboardingButton';
import PerpsInfo from './PerpsInfo';
import Screen from './Screen';
import { WalletStatusCard } from './StatusCard';

import styles from './Futures.module.scss';

interface OwnProps {
  assetId: string;
  isActive?: boolean;
  onBackClick: NoneToVoidFunction;
}

interface StateProps {
  catalogueAsset?: ApiPerpsMarketAsset;
  /** The live data the price stream has for the market */
  liveContext?: ApiPerpsLiveContext;
  description?: string;
  tradeBlockReason?: string;
  isMarketStale: boolean;
  currency: PerpsCurrency;
}

function MarketCard({
  assetId, isActive, catalogueAsset, liveContext, description, tradeBlockReason, isMarketStale, currency, onBackClick,
}: OwnProps & StateProps) {
  const { startPerpsTrade } = getActions();
  const lang = useLang();
  const { isPortrait } = useDeviceScreen();
  const asset = usePerpsLiveAsset(catalogueAsset, liveContext);

  // A market that leaves the catalogue keeps its card until the user goes back
  const renderedAsset = useCurrentOrPrev(asset, true);
  const token = useMemo(() => renderedAsset && buildPerpsToken(renderedAsset), [renderedAsset]);
  const isTradingDisabled = !asset || isPerpsTradeDisabledBy(tradeBlockReason);
  const isWalletSwitchRequired = getIsPerpsWalletSwitchReason(tradeBlockReason);
  const regionLockReason = getIsPerpsRegionReason(tradeBlockReason)
    ? getPerpsErrorText(lang, currency, tradeBlockReason)
    : undefined;
  const isStale = usePerpsStaleness(isMarketStale, Boolean(asset));
  const hasActions = Boolean(renderedAsset) && !isWalletSwitchRequired;

  useHideBottomBar(Boolean(isActive) && hasActions);

  const handleLongClick = useLastCallback(() => {
    startPerpsTrade({ kind: 'open', assetId, side: 'long' });
  });

  const handleShortClick = useLastCallback(() => {
    startPerpsTrade({ kind: 'open', assetId, side: 'short' });
  });

  function renderActions(isAtTop?: boolean) {
    return (
      <>
        <ActionButton
          kind="long"
          label={lang('Long')}
          isDisabled={isTradingDisabled}
          lockReason={regionLockReason}
          isTipBelow={isAtTop}
          onClick={handleLongClick}
        />
        <ActionButton
          kind="short"
          label={lang('Short')}
          isDisabled={isTradingDisabled}
          lockReason={regionLockReason}
          isTipBelow={isAtTop}
          onClick={handleShortClick}
        />
      </>
    );
  }

  return (
    <Screen
      assetId={assetId}
      title={renderedAsset ? lang('$perps_market_title', { asset: getPerpsAssetName(renderedAsset) }) as string : ''}
      bodyClassName={styles.fullWidthBody}
      footer={hasActions && isPortrait ? renderActions() : undefined}
      top={hasActions && !isPortrait ? (
        <div className={buildClassName(styles.inlineActions, styles.topActions)}>
          {renderActions(true)}
        </div>
      ) : undefined}
      onBackClick={onBackClick}
    >

      {renderedAsset && (
        <>
          {isWalletSwitchRequired ? (
            <WalletStatusCard
              isViewOnly={tradeBlockReason === 'PerpsRequiresOwnWallet'}
              className={styles.tradeBlockNotice}
            />
          ) : tradeBlockReason === 'PerpsDataOutdated' ? (
            <DataStatusRow className={styles.tradeBlockNotice} />
          ) : tradeBlockReason && tradeBlockReason !== 'PerpsOperationPending' && !regionLockReason && (
            <TradeNotice
              message={getPerpsErrorText(lang, currency, tradeBlockReason)}
              className={styles.tradeBlockNotice}
            />
          )}

          <div className={styles.panels}>
            <Chart
              key={renderedAsset.id}
              assetId={renderedAsset.id}
              token={token}
              isActive={isActive}
              className={styles.panel}
            />
            <PerpsInfo
              key={renderedAsset.id}
              asset={renderedAsset}
              description={description}
              currency={currency}
              isStale={isStale}
              className={styles.panel}
            />
          </div>
        </>
      )}

      {/* Above the activity, which loads older trades as the screen scrolls, so it never ends */}
      {asset && <OnboardingButton />}
      <MarketActivity assetId={assetId} isActive={isActive} />
    </Screen>
  );
}

export default memo(withGlobal<OwnProps>((global, { assetId }): StateProps => {
  return {
    catalogueAsset: selectPerpsMarketAsset(global, assetId),
    liveContext: global.perps.liveContextById?.[assetId],
    description: selectPerpsAssetDescription(global, assetId),
    tradeBlockReason: selectPerpsTradeBlockReason(global, assetId, 'open'),
    isMarketStale: selectIsPerpsMarketStale(global),
    currency: selectPerpsCurrency(global),
  };
})(MarketCard));
