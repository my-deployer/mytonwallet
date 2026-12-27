import React, { memo, useMemo } from '../../lib/teact/teact';
import { getActions, withGlobal } from '../../global';

import type {
  ApiPerpsAccountPosition, ApiPerpsFill, ApiPerpsLiveContext, ApiPerpsMarketAsset,
} from '../../api/types';
import type { PerpsCurrency } from '../../global/types';

import { getPerpsFillKey } from '../../global/helpers/perps';
import {
  getIsPerpsRegionReason,
  getIsPerpsWalletSwitchReason,
  isPerpsPositionAtRisk,
  isPerpsSnapshotStale,
  isPerpsTradeDisabledBy,
  selectCurrentAccountPerps,
  selectCurrentAccountPerpsPosition,
  selectIsCurrentAccountViewMode,
  selectPerpsAssetDescription,
  selectPerpsCurrency,
  selectPerpsMarketAsset,
  selectPerpsRegionBlockReason,
  selectPerpsTradeBlockReason,
} from '../../global/selectors';
import buildClassName from '../../util/buildClassName';
import { isolateLtr } from '../../util/stringFormat';
import { buildPerpsToken } from './helpers/buildPerpsSections';
import {
  formatLeverageDirection,
  formatPerpsAssetValue,
  formatPerpsMoneyRounded,
  formatPerpsPrice,
  formatPerpsQuantity,
  formatPerpsReturnPercent,
  formatPerpsShownPnl,
  formatPerpsSignedMoneyRounded,
  getPerpsCoinSymbol,
  getPerpsCurrencySymbol,
  getPerpsEquityParts,
  getPerpsErrorText,
  getPerpsInvestedHint,
  getPerpsShownPnl,
  getPerpsValueTone,
} from './helpers/formatPerps';
import { buildPositionChartAnnotations, mergeAccountFills } from './helpers/perpsActivity';
import { PERPS_AMOUNT_MASK, PERPS_CHANGE_MASK, PERPS_ROW_AMOUNT_MASK } from './helpers/sensitiveDataMasks';

import useCurrentOrPrev from '../../hooks/useCurrentOrPrev';
import { useDeviceScreen } from '../../hooks/useDeviceScreen';
import useHideBottomBar from '../../hooks/useHideBottomBar';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import usePerpsLiveAsset from './hooks/usePerpsLiveAsset';
import usePerpsStaleness from './hooks/usePerpsStaleness';

import OperationBanners from '../common/OperationBanners';
import TokenIcon from '../common/TokenIcon';
import TradeNotice from '../swap/TradeNotice';
import AnimatedCounter from '../ui/AnimatedCounter';
import SensitiveData from '../ui/SensitiveData';
import Skeleton from '../ui/Skeleton';
import ActionButton from './ActionButton';
import { CompactActivityList } from './activity/ActivityRow';
import MarketActivity from './activity/MarketActivity';
import Chart from './Chart';
import DataStatusRow from './DataStatusRow';
import DetailRow from './DetailRow';
import OnboardingButton from './OnboardingButton';
import PerpsInfo from './PerpsInfo';
import Screen from './Screen';
import { WalletStatusCard } from './StatusCard';

import futuresStyles from './Futures.module.scss';
import styles from './PositionCard.module.scss';

interface OwnProps {
  assetId: string;
  isActive?: boolean;
  onBackClick: NoneToVoidFunction;
}

interface StateProps {
  catalogueAsset?: ApiPerpsMarketAsset;
  /** The live data the price stream has for the market */
  liveContext?: ApiPerpsLiveContext;
  /** The mark price of the market's detail or of the catalogue, whichever loaded later */
  markPrice?: string;
  description?: string;
  position?: ApiPerpsAccountPosition;
  accountFills?: ApiPerpsFill[];
  marketFills?: ApiPerpsFill[];
  currency: PerpsCurrency;
  isSnapshotLoaded: boolean;
  isSnapshotStale: boolean;
  /** The close of this position prepares its quote, and its Review screen opens with it */
  isClosePreparing: boolean;
  closeBlockReason?: string;
  editBlockReason?: string;
  isViewMode: boolean;
  isSensitiveDataHidden?: true;
}

function PositionCard({
  assetId,
  isActive,
  catalogueAsset,
  liveContext,
  markPrice,
  description,
  position,
  accountFills,
  marketFills,
  currency,
  isSnapshotLoaded,
  isSnapshotStale,
  isClosePreparing,
  closeBlockReason,
  editBlockReason,
  isViewMode,
  isSensitiveDataHidden,
  onBackClick,
}: OwnProps & StateProps) {
  const { startPerpsTrade } = getActions();
  const lang = useLang();
  const { isPortrait } = useDeviceScreen();
  const asset = usePerpsLiveAsset(catalogueAsset, liveContext);

  // The header keeps naming the position after it closes or gets liquidated
  const renderedPosition = useCurrentOrPrev(position, true);
  const isClosed = isSnapshotLoaded && !position;
  const symbol = asset?.symbol ?? getPerpsCoinSymbol(renderedPosition?.raw.coin ?? '');
  const token = useMemo(() => asset && buildPerpsToken(asset), [asset]);
  const isEditDisabled = isClosed || position?.raw.leverage.type === 'cross' || isPerpsTradeDisabledBy(editBlockReason);
  const isCloseDisabled = isClosed || isPerpsTradeDisabledBy(closeBlockReason);
  const isWalletSwitchRequired = getIsPerpsWalletSwitchReason(closeBlockReason);
  const editLockReason = getIsPerpsRegionReason(editBlockReason)
    ? getPerpsErrorText(lang, currency, editBlockReason)
    : undefined;
  const closeLockReason = getIsPerpsRegionReason(closeBlockReason)
    ? getPerpsErrorText(lang, currency, closeBlockReason)
    : undefined;
  const isStale = usePerpsStaleness(isSnapshotStale, isSnapshotLoaded);
  const amountsClassName = buildClassName(futuresStyles.dimmable, isStale && futuresStyles.stale);
  const hasActions = !isWalletSwitchRequired && Boolean(position || isClosed);

  useHideBottomBar(Boolean(isActive) && hasActions);

  const fills = useMemo(
    () => mergeAccountFills(assetId, accountFills, marketFills),
    [assetId, accountFills, marketFills],
  );
  const chartAnnotations = useMemo(
    () => position && buildPositionChartAnnotations(lang, fills, position),
    [lang, fills, position],
  );

  const title = renderedPosition ? (
    <span className={styles.positionTitle}>
      <span className={styles.positionTicker}>{symbol}</span>
      <span
        className={buildClassName(
          styles.leverageBadge,
          renderedPosition.side === 'long' ? styles.leverageBadgeLong : styles.leverageBadgeShort,
        )}
      >
        {formatLeverageDirection(lang, renderedPosition.raw.leverage.value, renderedPosition.side)}
      </span>
    </span>
  ) : symbol;

  const handleEditClick = useLastCallback(() => {
    startPerpsTrade({ kind: 'edit', assetId });
  });

  const handleCloseClick = useLastCallback(() => {
    startPerpsTrade({ kind: 'close', assetId });
  });

  const renderChartTrades = useLastCallback((keys: string[]) => (
    <CompactActivityList
      fills={keys.map((key) => fills.find((fill) => getPerpsFillKey(fill) === key)!)}
      asset={asset}
      currency={currency}
      isSensitiveDataHidden={isSensitiveDataHidden}
    />
  ));

  // A closed position keeps its last metrics, while its value is gone. The value reads as the balance on the wallet
  // card: up to two fraction digits, cut down.
  function renderSummary(shownPosition: ApiPerpsAccountPosition) {
    const { prefix, wholePart, fractionPart, suffix } = getPerpsEquityParts(
      isClosed ? undefined : shownPosition.equity, currency,
    );
    // As the value less Invested, so the three add up on screen
    const pnl = getPerpsShownPnl(shownPosition.equity, shownPosition.collateral, currency);
    const pnlPercent = formatPerpsReturnPercent(shownPosition.returnOnEquity);
    const pnlTone = getPerpsValueTone(pnl);

    return (
      <div className={styles.summary}>
        {/* The market can arrive after the position, so a placeholder keeps the room of its icon */}
        {token
          ? <TokenIcon token={token} size="xx-large" className={styles.icon} />
          : <Skeleton className={buildClassName(styles.icon, styles.iconSkeleton)} />}

        <SensitiveData
          isActive={isSensitiveDataHidden}
          withDust
          align="center"
          {...PERPS_AMOUNT_MASK}
          className={buildClassName(styles.amount, 'rounded-font', amountsClassName)}
        >
          {prefix && <span className={styles.amountCurrency}>{prefix}</span>}
          <AnimatedCounter text={wholePart} />
          {fractionPart && (
            <span className={styles.amountFraction}>
              <AnimatedCounter text={`.${fractionPart}`} />
            </span>
          )}
          {/* A symbol that the currency writes after the amount, as "₽" or "BTC", follows it, as in the trade review */}
          {suffix && <span className={styles.amountFraction}>&thinsp;{suffix}</span>}
        </SensitiveData>

        {pnlTone && (
          <SensitiveData
            isActive={isSensitiveDataHidden}
            withDust
            align="center"
            {...PERPS_CHANGE_MASK}
            className={buildClassName(styles.change, styles[pnlTone], amountsClassName)}
            // A hidden amount must not show by its color whether it is a profit or a loss
            concealedClassName={styles.concealed}
          >
            {pnlTone === 'positive' ? '↑' : '↓'}&thinsp;
            {pnlPercent !== undefined && <AnimatedCounter text={pnlPercent} />}
            {pnlPercent !== undefined && ' · '}
            <AnimatedCounter text={formatPerpsShownPnl(pnl, currency, true)} />
          </SensitiveData>
        )}
      </div>
    );
  }

  function renderDetails(shownPosition: ApiPerpsAccountPosition) {
    const { raw } = shownPosition;
    const fundingTone = getPerpsValueTone(shownPosition.funding);
    const funding = formatPerpsSignedMoneyRounded(shownPosition.funding, currency, 'funding');

    return (
      <div className={futuresStyles.card}>
        <DetailRow
          label={lang('Invested')}
          hint={getPerpsInvestedHint(lang, currency)}
          value={renderSensitiveValue('invested', formatPerpsAssetValue(shownPosition.collateral, currency))}
          className={styles.detailsRow}
          labelClassName={styles.detailsLabel}
          valueClassName={amountsClassName}
        />
        <DetailRow
          label={lang('Position Size')}
          hint={lang('$perps_position_size_details_hint')}
          value={renderSensitiveValue('size', formatPositionSize(shownPosition))}
          className={styles.detailsRow}
          labelClassName={styles.detailsLabel}
          valueClassName={amountsClassName}
        />
        <DetailRow
          label={lang('Entry Price')}
          hint={lang('$perps_entry_price_hint')}
          value={<AnimatedCounter text={formatPerpsPrice(raw.entryPx ?? undefined, currency, asset?.szDecimals)} />}
          className={styles.detailsRow}
          labelClassName={styles.detailsLabel}
          valueClassName={amountsClassName}
        />
        <DetailRow
          label={lang('Current Price')}
          hint={lang('$perps_current_price_hint')}
          value={<AnimatedCounter text={formatPerpsPrice(markPrice, currency, asset?.szDecimals)} />}
          className={styles.detailsRow}
          labelClassName={styles.detailsLabel}
        />
        <DetailRow
          label={lang('Liquidation Price')}
          hint={lang('$perps_liquidation_price_hint')}
          value={
            <AnimatedCounter text={formatPerpsPrice(raw.liquidationPx ?? undefined, currency, asset?.szDecimals)} />
          }
          className={styles.detailsRow}
          labelClassName={styles.detailsLabel}
          valueClassName={amountsClassName}
        />
        {/* A positive value is funding the position received */}
        <DetailRow
          label={lang('Funding Payments')}
          hint={lang('$perps_funding_payments_hint')}
          value={renderSensitiveValue('funding', funding)}
          className={styles.detailsRow}
          labelClassName={styles.detailsLabel}
          valueClassName={buildClassName(fundingTone && styles[fundingTone], amountsClassName)}
        />
      </div>
    );
  }

  // The value and the coins of the position, as in "$2,345 · 0.00047 BTC". When the base currency is the coin of
  // the market, as BTC for the BTC market, both would read almost the same, so only the coins show.
  function formatPositionSize(shownPosition: ApiPerpsAccountPosition) {
    const quantity = formatPerpsQuantity(symbol, shownPosition.size, asset?.context.markPx);
    if (getPerpsCurrencySymbol(currency) === symbol) return quantity;

    const value = formatPerpsMoneyRounded(shownPosition.raw.positionValue, currency);
    // The left-to-right mark keeps the two numbers from swapping around the dot in Arabic and Persian
    return `${value}\u200E · ${quantity}`;
  }

  // Prices stay visible, since they do not tell how much the account holds
  function renderSensitiveValue(name: string, value: string) {
    return (
      <SensitiveData
        isActive={isSensitiveDataHidden}
        {...PERPS_ROW_AMOUNT_MASK}
        seed={`${assetId}:${name}`}
        align="right"
      >
        <AnimatedCounter text={value} />
      </SensitiveData>
    );
  }

  function renderActions() {
    if (!hasActions) return undefined;

    return (
      <div className={buildClassName(futuresStyles.inlineActions, styles.actions)}>
        <ActionButton
          kind="secondary"
          label={lang('Edit Position')}
          isDisabled={isEditDisabled || isClosePreparing}
          lockReason={isClosed ? undefined : editLockReason}
          onClick={handleEditClick}
        />
        <ActionButton
          kind="primary"
          label={lang('Close Position')}
          isDisabled={isCloseDisabled}
          isLoading={isClosePreparing}
          lockReason={isClosed ? undefined : closeLockReason}
          onClick={handleCloseClick}
        />
      </div>
    );
  }

  return (
    <Screen
      title={title}
      bodyClassName={futuresStyles.fullWidthBody}
      footer={isPortrait ? renderActions() : undefined}
      onBackClick={onBackClick}
    >
      {renderedPosition && renderSummary(renderedPosition)}

      {!isPortrait && renderActions()}

      <OperationBanners assetId={assetId} className={futuresStyles.tradeBlockNotice} />

      {isWalletSwitchRequired ? (
        <WalletStatusCard
          isViewOnly={isViewMode}
          className={futuresStyles.tradeBlockNotice}
        />
      ) : (
        <>
          {editBlockReason && editBlockReason !== 'PerpsOperationPending' && !editLockReason && asset && !isClosed
            && !isViewMode && (
            editBlockReason === 'PerpsDataOutdated' ? (
              <DataStatusRow className={futuresStyles.tradeBlockNotice} />
            ) : (
              <TradeNotice
                message={getPerpsErrorText(lang, currency, editBlockReason)}
                className={futuresStyles.tradeBlockNotice}
              />
            )
          )}
        </>
      )}

      {position && isPerpsPositionAtRisk(position, liveContext, isSnapshotStale) && (
        <TradeNotice
          isWarning
          title={lang('Liquidation Risk')}
          message={lang('$perps_near_liquidation', {
            asset: symbol,
            price: isolateLtr(
              lang, formatPerpsPrice(position.raw.liquidationPx ?? undefined, currency, asset?.szDecimals),
            ),
          })}
          className={futuresStyles.tradeBlockNotice}
        />
      )}

      {renderedPosition && renderDetails(renderedPosition)}

      <div className={futuresStyles.panels}>
        <Chart
          key={assetId}
          assetId={assetId}
          annotations={chartAnnotations}
          renderMarkerDetails={renderChartTrades}
          isActive={isActive}
          className={futuresStyles.panel}
        />
        <PerpsInfo
          key={assetId}
          asset={asset}
          description={description}
          currency={currency}
          className={futuresStyles.panel}
        />
      </div>

      {/* Above the activity, which loads older trades as the screen scrolls, so it never ends */}
      {asset && <OnboardingButton />}
      <MarketActivity assetId={assetId} isActive={isActive} />
    </Screen>
  );
}

export default memo(withGlobal<OwnProps>((global, { assetId }): StateProps => {
  const accountPerps = selectCurrentAccountPerps(global);
  const { trade } = global.perps;
  // Both tiles check the block reason of a close, so a filled close or reduce of another market that waits for its
  // withdrawal does not disable them. Confirmation checks the kind of the actual quote, so an increase still waits
  // for that withdrawal.
  const closeBlockReason = selectPerpsTradeBlockReason(global, assetId, 'close');
  const asset = selectPerpsMarketAsset(global, assetId);
  const liveContext = global.perps.liveContextById?.[assetId];
  const detail = accountPerps?.marketDetailById?.[assetId];
  // The screen polls the detail every 20 seconds and the catalogue refreshes once a minute at most, but a detail kept
  // from an earlier visit or after a failed refresh is the older one
  const isDetailNewer = (detail?.history?.fetchedAt ?? 0) > (global.perps.market?.assetsFetchedAt ?? 0);

  return {
    catalogueAsset: asset,
    liveContext,
    markPrice: liveContext?.markPx ?? (isDetailNewer ? detail?.asset : asset)?.context.markPx,
    description: selectPerpsAssetDescription(global, assetId),
    position: selectCurrentAccountPerpsPosition(global, assetId),
    accountFills: accountPerps?.history?.fills,
    marketFills: detail?.history?.fills,
    currency: selectPerpsCurrency(global),
    isSnapshotLoaded: Boolean(accountPerps?.snapshot),
    isSnapshotStale: isPerpsSnapshotStale(accountPerps?.snapshot),
    isClosePreparing: trade?.kind === 'close' && trade.assetId === assetId && !trade.quote,
    closeBlockReason,
    editBlockReason: isPerpsTradeDisabledBy(closeBlockReason)
      ? closeBlockReason
      : selectPerpsRegionBlockReason(global, 'increase') ?? closeBlockReason,
    isViewMode: selectIsCurrentAccountViewMode(global),
    isSensitiveDataHidden: global.settings.isSensitiveDataHidden,
  };
})(PositionCard));
