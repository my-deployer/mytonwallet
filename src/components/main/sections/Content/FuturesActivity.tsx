import type { Ref, RefObject } from 'react';
import React, { memo } from '../../../../lib/teact/teact';
import { getActions } from '../../../../global';

import type {
  ApiFuturesActivity,
  ApiFuturesActivityOperationKind,
  ApiPerpsFill,
  ApiPerpsMarketAsset,
  ApiTokenWithPrice,
} from '../../../../api/types';
import type { PerpsWithdrawalStop } from '../../../../global/helpers/perps';
import type { AppTheme, PerpsCurrency } from '../../../../global/types';
import type { PerpsActionKind } from '../../../futures/helpers/perpsActivity';
import type { Color as PendingIndicatorColor } from './ActivityStatusIcon';

import { ARBITRUM_USDC_MAINNET, UNKNOWN_TOKEN, WHOLE_PART_DELIMITER } from '../../../../config';
import { getPerpsAssetIdSymbol, isPerpsNumber } from '../../../../global/helpers/perps';
import { getHasFuturesWalletLeg, getIsActivityPendingForUser } from '../../../../util/activities';
import { getAssetAmountFractionDigits } from '../../../../util/assetPrecision';
import buildClassName from '../../../../util/buildClassName';
import { formatTime, formatTimeOrShortDay } from '../../../../util/dateFormat';
import { formatCurrencyExtended } from '../../../../util/formatNumber';
import {
  formatLeverageDirection,
  formatPerpsAssetValue,
  formatPerpsMoneyRounded,
  getFuturesActivityTitle,
  getPerpsExpectedPnlCaptionKey,
  getSideLabel,
} from '../../../futures/helpers/formatPerps';
import {
  getPerpsActionIcon, getPerpsProfitLossAmount, getPerpsTradeAmount, getPerpsTradeCaptionKey,
} from '../../../futures/helpers/perpsActivity';

import useLang from '../../../../hooks/useLang';
import useLastCallback from '../../../../hooks/useLastCallback';

import TokenIcon from '../../../common/TokenIcon';
import TokenLabel from '../../../common/TokenLabel';
import AnimatedCounter from '../../../ui/AnimatedCounter';
import Button from '../../../ui/Button';
import SensitiveData from '../../../ui/SensitiveData';
import ActivityStatusIcon from './ActivityStatusIcon';

import styles from './Activity.module.scss';

type OwnProps = {
  ref?: Ref<HTMLElement>;
  activity: ApiFuturesActivity;
  tokensByTokenId: Record<string, ApiTokenWithPrice> | undefined;
  /** The perps catalogue, which names the market of the trade. It may not be loaded on the wallet screen. */
  perpsAssetsById?: Record<string, ApiPerpsMarketAsset>;
  /** The currency the amounts show in, the base currency of the user as on the Futures screens (`selectPerpsCurrency`) */
  perpsCurrency?: PerpsCurrency;
  /** The trade of the row in the Futures history, which tells its result (`selectFuturesActivityFills`) */
  perpsFill?: ApiPerpsFill;
  /**
   * The whole position's expected P&L, shown only for a full close until its trade arrives
   * (`selectFuturesActivityQuotes`)
   */
  perpsExpectedPnl?: string;
  /**
   * How the withdrawal of the proceeds of the row's close or reduce stopped, which the row tells beside its trade, as the
   * Futures feed does (`selectFuturesActivityWithdrawalStops`)
   */
  perpsWithdrawalStop?: PerpsWithdrawalStop;
  isLast?: boolean;
  isActive?: boolean;
  className?: string;
  appTheme: AppTheme;
  isSensitiveDataHidden?: boolean;
  isFuture?: boolean;
  isPreview?: boolean;
  onClick?: (id: string) => void;
};

interface RowAmount {
  text: string;
  tone?: 'positive' | 'negative';
  captionKey?: string;
}

const FUTURES_ACTIVITY_HEIGHT = 4; // rem
const DETAILS_DELIMITER = `${WHOLE_PART_DELIMITER}∙${WHOLE_PART_DELIMITER}`;

const ACTION_KINDS: Record<ApiFuturesActivityOperationKind, PerpsActionKind> = {
  open: 'open',
  increase: 'increase',
  reduce: 'reduce',
  close: 'close',
  leverage: 'leverage',
  liquidate: 'liquidation',
};

/**
 * A perps operation that moves the wallet's money. A row of a trade reads as the Futures feed shows that trade: what
 * it did to the position, its leverage and side, the time, and in the base currency what it realized or put in.
 * A transfer that funds or settles no trade shows the amount the wallet sends or receives.
 */
function FuturesActivity({
  ref,
  activity,
  tokensByTokenId,
  perpsAssetsById,
  perpsCurrency,
  perpsFill,
  perpsExpectedPnl,
  perpsWithdrawalStop,
  isLast,
  isActive,
  className,
  appTheme,
  isSensitiveDataHidden,
  isFuture,
  isPreview,
  onClick,
}: OwnProps) {
  const lang = useLang();

  const {
    id, timestamp, status, direction, tokenId, operation,
  } = activity;
  const token = tokensByTokenId?.[tokenId];
  const amount = Number(activity.amount);
  const isIncoming = direction === 'withdraw';
  const isPending = getIsActivityPendingForUser(activity);
  const isError = status === 'failed' || status === 'expired';
  // A close or reduce that traded and whose proceeds then didn't reach the wallet is marked as failed beside its trade
  const isWithdrawalFailed = perpsWithdrawalStop !== undefined && !perpsWithdrawalStop.isUncertain;
  const hasWalletLeg = getHasFuturesWalletLeg(activity);

  const futuresAsset = operation && perpsAssetsById?.[operation.assetId];
  const futuresSymbol = operation && (futuresAsset?.symbol ?? getPerpsAssetIdSymbol(operation.assetId));
  const fill = isError ? undefined : perpsFill;

  // A close whose proceeds stopped opens its order's status, which shows the stop with its Retry, as in Futures
  const handleClick = useLastCallback(() => {
    if (perpsWithdrawalStop) getActions().openPerpsOperation({ operationId: perpsWithdrawalStop.operationId });
    else onClick!(id);
  });

  function renderIcon() {
    if (!operation) return renderTransferIcon();

    const action = operation.isMarginTopUp ? 'increase' : ACTION_KINDS[operation.kind];
    const icon = getPerpsActionIcon(action, operation.side);

    return (
      <i
        className={buildClassName(
          styles.icon, icon.isNegative || isError || isWithdrawalFailed ? styles.colorNegative : styles.colorOut,
          icon.glyph,
        )}
        aria-hidden
      >
        <ActivityStatusIcon isPending={isPending} isError={isError || isWithdrawalFailed} appTheme={appTheme} />
      </i>
    );
  }

  function renderTransferIcon() {
    let colorClass = isIncoming ? styles.colorIn : styles.colorOut;
    let pendingIndicatorColor: PendingIndicatorColor = isIncoming ? 'Green' : 'Gray';

    if (isError) {
      colorClass = styles.colorNegative;
      pendingIndicatorColor = 'Red';
    }

    const { glyph } = getPerpsActionIcon(isIncoming ? 'withdrawal' : 'deposit');

    return (
      <i className={buildClassName(styles.icon, glyph, colorClass)} aria-hidden>
        <ActivityStatusIcon
          isPending={isPending}
          isError={isError}
          color={pendingIndicatorColor}
          appTheme={appTheme}
        />
      </i>
    );
  }

  function renderTitle() {
    if (!operation) {
      return (
        <div className={buildClassName(styles.operationName, isFuture && styles.atMiddle)}>
          {lang(direction === 'deposit' ? 'Futures Deposit' : 'Futures Withdrawal')}
        </div>
      );
    }

    const phase = isError ? 'failed' : isPending ? 'underWay' : 'done';
    const leverage = fill?.leverage ?? operation.leverage;
    const badge = leverage !== undefined
      ? formatLeverageDirection(lang, leverage, operation.side)
      : getSideLabel(lang, operation.side);

    return (
      <div className={buildClassName(styles.futuresTitle, isFuture && styles.atMiddle)}>
        <span className={styles.operationName}>
          {getFuturesActivityTitle(lang, operation, futuresSymbol!, phase)}
        </span>
        <TokenLabel label={badge} />
      </div>
    );
  }

  function renderAmount(rowAmount?: RowAmount) {
    if (operation) {
      if (!rowAmount) return undefined;

      return (
        <SensitiveData
          isActive={isSensitiveDataHidden}
          min={5}
          max={13}
          seed={timestamp.toString()}
          rows={2}
          cellSize={8}
          align="right"
          contentClassName={buildClassName(
            styles.baseCurrencyAmount,
            rowAmount.tone === 'positive' && styles.futuresProfit,
          )}
        >
          <AnimatedCounter text={rowAmount.text} />
        </SensitiveData>
      );
    }

    if (!hasWalletLeg || !Number.isFinite(amount)) return undefined;

    return (
      <SensitiveData
        isActive={isSensitiveDataHidden}
        min={5}
        max={13}
        seed={timestamp.toString()}
        rows={2}
        cellSize={8}
        align="right"
        contentClassName={buildClassName(styles.amount, isIncoming && !isError && styles.colorIn)}
      >
        {formatCurrencyExtended(
          isIncoming ? Math.abs(amount) : -Math.abs(amount),
          token?.symbol || UNKNOWN_TOKEN.symbol,
          false,
          getAssetAmountFractionDigits(token ?? {}, Math.abs(amount)),
        )}
        {token && <TokenIcon token={token} size="x-small" className={styles.amountTokenIcon} />}
      </SensitiveData>
    );
  }

  // The day shows in the date above the activities of that day, and in a preview without dates in place of the time
  function renderStateAndTime() {
    const state = isError ? lang('Failed')
      : perpsWithdrawalStop
        ? lang(perpsWithdrawalStop.isUncertain ? '$operation_check_activity' : 'PerpsWithdrawalFailedTitle')
        : operation && isPending ? lang('In Progress') : undefined;
    const time = isFuture ? undefined : isPreview ? formatTimeOrShortDay(lang.code!, timestamp) : formatTime(timestamp);

    return (
      <div className={styles.date}>
        {state && <span className={styles.subheaderHighlight}>{state}</span>}
        {state && time && DETAILS_DELIMITER}
        {time}
      </div>
    );
  }

  // The caption hides behind a mask of its own while amounts are hidden, as the second line of a transfer does
  function renderCaption(rowAmount?: RowAmount) {
    if (!rowAmount?.captionKey) return undefined;

    return (
      <SensitiveData
        isActive={isSensitiveDataHidden}
        min={3}
        max={5}
        seed={`${timestamp}-caption`}
        rows={2}
        cellSize={8}
        align="right"
        contentClassName={styles.futuresCaption}
      >
        {lang(rowAmount.captionKey)}
      </SensitiveData>
    );
  }

  const rowAmount = operation && perpsCurrency
    ? getRowAmount(activity, fill, perpsCurrency, token, {
      hasWalletLeg, isPending, isError, expectedPnl: perpsExpectedPnl,
    })
    : undefined;

  return (
    <Button
      ref={ref as RefObject<HTMLButtonElement>}
      className={buildClassName(
        styles.item,
        isLast && styles.itemLast,
        isActive && styles.active,
        onClick && styles.interactive,
        className,
      )}
      onClick={onClick ? handleClick : undefined}
      isSimple
    >
      {renderIcon()}
      <div className={styles.header}>
        {renderTitle()}
        {renderAmount(rowAmount)}
      </div>
      <div className={styles.subheader}>
        {renderStateAndTime()}
        {renderCaption(rowAmount)}
      </div>
    </Button>
  );
}

export default memo(FuturesActivity);

export function getFuturesActivityHeight() {
  return FUTURES_ACTIVITY_HEIGHT;
}

/**
 * The amount of a row of a trade, in the base currency: what the trade realized after the trading fee or put in, once
 * the Futures history has it. Until then an opening or an increase under way shows the margin it is expected to put
 * in: the deposit credited after the bridge fee, or what the wallet sent. Any other row shows what the wallet sent or
 * receives, as an order under way does in the Futures feed, with no caption, since it is not the margin of the trade.
 */
function getRowAmount(
  activity: ApiFuturesActivity,
  fill: ApiPerpsFill | undefined,
  currency: PerpsCurrency,
  token: ApiTokenWithPrice | undefined,
  { hasWalletLeg, isPending, isError, expectedPnl }: {
    hasWalletLeg: boolean; isPending: boolean; isError: boolean; expectedPnl?: string;
  },
): RowAmount | undefined {
  if (fill) return { ...getPerpsTradeAmount(fill, currency), captionKey: getPerpsTradeCaptionKey(fill) };

  const kind = activity.operation?.kind;
  // A close under way shows what it is to realize, as the review expected it, until its trade comes. A reduction
  // realizes only part of the position's quoted P&L, so it shows none.
  if (isPending && !isError && kind === 'close' && isPerpsNumber(expectedPnl)) {
    return {
      ...getPerpsProfitLossAmount(expectedPnl, currency),
      captionKey: getPerpsExpectedPnlCaptionKey(expectedPnl),
    };
  }

  const isPuttingIn = isPending && !isError && (kind === 'open' || kind === 'increase');
  const creditedAmount = activity.direction === 'deposit' ? activity.deposit?.creditedAmount : undefined;
  if (isPuttingIn && isPerpsNumber(creditedAmount)) {
    return { text: formatPerpsAssetValue(creditedAmount, currency), captionKey: 'Invested' };
  }

  // Futures count Arbitrum USDC as dollars, and a deposit through an exchange pays in another token
  const priceUsd = activity.tokenId === ARBITRUM_USDC_MAINNET.tokenId ? 1 : token?.priceUsd;
  const amount = Number(activity.amount);
  if (!hasWalletLeg || !priceUsd || !Number.isFinite(amount)) return undefined;

  return {
    text: isPuttingIn
      ? formatPerpsAssetValue(String(amount * priceUsd), currency)
      : formatPerpsMoneyRounded(String(amount * priceUsd), currency),
    captionKey: isPuttingIn ? 'Invested' : undefined,
  };
}
