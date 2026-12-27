import React, { memo, useMemo } from '../../../lib/teact/teact';
import { getActions, withGlobal } from '../../../global';

import type {
  ApiOperation, ApiPerpsFill, ApiPerpsMarginTopUpActivity, ApiPerpsMarketAsset, ApiPerpsOperation,
} from '../../../api/types';
import type { PerpsCurrency, PerpsOperationReceipt, Theme } from '../../../global/types';
import type { PerpsActivityEntry, PerpsActivityListItem } from '../helpers/perpsActivity';

import { getPerpsUncertainStep } from '../../../global/helpers/perps';
import { selectCurrentAccountState, selectPerpsCurrency } from '../../../global/selectors';
import buildClassName from '../../../util/buildClassName';
import { formatHumanDay, getDayStartAt } from '../../../util/dateFormat';
import { isPerpsMarginChange } from '../../../api/common/perps';
import { getActivityEntryTime, mergeActivityOperations, readActivityLeverage } from '../helpers/perpsActivity';

import useAppTheme from '../../../hooks/useAppTheme';
import useInfiniteLoader from '../../../hooks/useInfiniteLoader';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

import ShowAllButton from '../../common/ShowAllButton';
import LoadError from '../LoadError';
import ActivityRow, { OperationActivityRow } from './ActivityRow';

import activitiesStyles from '../../main/sections/Content/Activities.module.scss';
import futuresStyles from '../Futures.module.scss';
import styles from './ActivityList.module.scss';

interface ActivityListDay {
  dayStart: number;
  entries: PerpsActivityEntry[];
}

interface OwnProps {
  /** The heading above the list. A screen that shows only the list names it in its header instead. */
  title?: string;
  items: PerpsActivityListItem[];
  operations?: ApiPerpsOperation[];
  marginTopUps?: ApiPerpsMarginTopUpActivity[];
  nextCursor?: string;
  isStale: boolean;
  /** The market of every trade, when the list shows one market */
  asset?: ApiPerpsMarketAsset;
  assetsByName?: Record<string, ApiPerpsMarketAsset>;
  /**
   * A preview shows this many of the newest entries without dates and no further pages, as Activity on the wallet screen
   * of iOS and Android does, with "Show All Actions" under them
   */
  limit?: number;
  onShowAllClick?: NoneToVoidFunction;
  /** Present on a preview whose row of "Show All Actions" offers a menu of how many of the newest entries it shows */
  onLimitChange?: (limit: number) => void;
  /**
   * Present when the history failed to load, so an empty list offers a retry. A journal read can fail while the
   * exchange still returns trades.
   */
  onRetry?: NoneToVoidFunction;
  onLoadMore: NoneToVoidFunction;
}

interface StateProps {
  currency: PerpsCurrency;
  isSensitiveDataHidden?: true;
  /** The operations this app submitted, whose reviewed quotes give the leverage a trade in the history lacks */
  operationsById?: Record<string, ApiPerpsOperation>;
  receipts?: Record<string, PerpsOperationReceipt>;
  longOperations?: ApiOperation[];
  theme: Theme;
}

/** A list of trades under the dates of their days, older pages loading on scroll, or a preview of the newest trades */
function ActivityList({
  title,
  items,
  operations,
  marginTopUps,
  nextCursor,
  isStale,
  asset,
  assetsByName,
  limit,
  currency,
  isSensitiveDataHidden,
  operationsById,
  receipts,
  longOperations,
  theme,
  onShowAllClick,
  onLimitChange,
  onRetry,
  onLoadMore,
}: OwnProps & StateProps) {
  const { openPerpsActivity } = getActions();
  const lang = useLang();
  const appTheme = useAppTheme(theme);

  const handleItemClick = useLastCallback((fill: ApiPerpsFill) => {
    openPerpsActivity({ fill });
  });

  const { handleIntersection } = useInfiniteLoader({ loadMore: onLoadMore });
  const isPreview = limit !== undefined;

  // The loader gets a new element with each page, so a page that leaves it in view loads the next one too. A preview
  // loads no further pages.
  const loader = nextCursor && !isPreview && (
    <div key={nextCursor} ref={handleIntersection} className={styles.loader} />
  );

  const entries = useMemo(
    () => mergeActivityOperations(items, operations, longOperations, marginTopUps),
    [items, operations, longOperations, marginTopUps],
  );

  const days = useMemo(() => (isPreview ? undefined : groupEntriesByDay(entries)), [entries, isPreview]);

  // A page can hold only trades the list skips, so the loader alone fetches the next one
  if (!entries.length && !onRetry) return loader || undefined;

  function renderEntry(item: PerpsActivityEntry) {
    if ('operation' in item) {
      // A margin addition from the journal has no order of this app behind it
      const local = 'id' in item.operation ? item.operation : undefined;
      const quote = local && receipts?.[local.id]?.quote;
      const operationAsset = asset ?? Object.values(assetsByName ?? {})
        .find(({ id }) => id === item.operation.assetId);

      return (
        <OperationActivityRow
          key={item.key}
          operation={item.operation}
          quote={quote}
          symbol={operationAsset?.symbol ?? (isPerpsMarginChange(item.operation.kind)
            ? item.operation.assetId.split(':').pop() : undefined)}
          currency={currency}
          isSensitiveDataHidden={isSensitiveDataHidden}
          isPreview={isPreview}
          uncertainStep={local && getPerpsUncertainStep(local, longOperations)}
          stoppedWithdrawal={item.stoppedWithdrawal}
          appTheme={appTheme}
        />
      );
    }

    const rowAsset = asset ?? assetsByName?.[item.fill.coin];

    return (
      <ActivityRow
        key={item.key}
        fill={item.fill}
        asset={rowAsset}
        leverage={readActivityLeverage(item.fill, rowAsset?.id, operationsById, receipts)}
        currency={currency}
        isSensitiveDataHidden={isSensitiveDataHidden}
        isPreview={isPreview}
        withdrawalStop={item.withdrawalStop}
        failedOrder={item.failedOrder
          && { operation: item.failedOrder, quote: receipts?.[item.failedOrder.id]?.quote }}
        appTheme={appTheme}
        onClick={handleItemClick}
      />
    );
  }

  return (
    <section className={styles.root}>
      {title && <h2 className={styles.heading}>{title}</h2>}
      {Boolean(entries.length) && (
        <div className={buildClassName(futuresStyles.card, futuresStyles.dimmable, isStale && futuresStyles.stale)}>
          {days ? days.map(({ dayStart, entries: dayEntries }) => (
            <div key={dayStart}>
              <div className={styles.dateRow}>
                <div className={activitiesStyles.date}>{formatHumanDay(lang, dayStart)}</div>
              </div>
              <div>{dayEntries.map(renderEntry)}</div>
            </div>
          )) : entries.slice(0, limit).map(renderEntry)}
          {loader}
          {isPreview && onShowAllClick && (
            <ShowAllButton
              icon="icon-show-all-actions"
              label={lang('Show All Actions')}
              limit={limit}
              onClick={onShowAllClick}
              onLimitChange={onLimitChange}
            />
          )}
        </div>
      )}
      {onRetry && <LoadError onRetry={onRetry} />}
    </section>
  );
}

export default memo(withGlobal<OwnProps>((global): StateProps => {
  const accountState = selectCurrentAccountState(global);

  return {
    currency: selectPerpsCurrency(global),
    isSensitiveDataHidden: global.settings.isSensitiveDataHidden,
    operationsById: accountState?.perpsOperations,
    receipts: accountState?.perpsReceipts,
    longOperations: accountState?.operations,
    theme: global.settings.theme,
  };
})(ActivityList));

/**
 * The entries under the dates of their days. A day starts only where the days go back, so an entry out of order joins
 * the day above it and each date shows once, as in the wallet feed.
 */
function groupEntriesByDay(entries: PerpsActivityEntry[]) {
  const days: ActivityListDay[] = [];

  for (const entry of entries) {
    const dayStart = getDayStartAt(getActivityEntryTime(entry));
    const lastDay = days[days.length - 1];

    if (lastDay && dayStart >= lastDay.dayStart) {
      lastDay.entries.push(entry);
    } else {
      days.push({ dayStart, entries: [entry] });
    }
  }

  return days;
}
