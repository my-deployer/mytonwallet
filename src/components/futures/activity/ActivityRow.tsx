import React, { memo } from '../../../lib/teact/teact';
import { getActions } from '../../../global';

import type {
  ApiPerpsFill, ApiPerpsMarginTopUpActivity, ApiPerpsMarketAsset, ApiPerpsOperation, ApiPerpsQuote,
} from '../../../api/types';
import type {
  PerpsStoppedProceedsWithdrawal, PerpsUncertainStep, PerpsWithdrawalStop,
} from '../../../global/helpers/perps';
import type { AppTheme, PerpsCurrency } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';
import type { PerpsActionKind } from '../helpers/perpsActivity';

import {
  getPerpsFillKey, getPerpsUncertainHintKey, isPerpsNumber, isPerpsPartialFill,
} from '../../../global/helpers/perps';
import buildClassName from '../../../util/buildClassName';
import { formatTime, formatTimeOrShortDay } from '../../../util/dateFormat';
import { isolateLtr } from '../../../util/stringFormat';
import { isPerpsMarginChange } from '../../../api/common/perps';
import {
  formatLeverageDirection,
  formatPerpsAssetValue,
  formatPerpsMoneyRounded,
  formatPerpsUsdc,
  getFillActivityTitle,
  getOperationActivityTitle,
  getPerpsExpectedPnlCaptionKey,
  getSideLabel,
} from '../helpers/formatPerps';
import {
  getPerpsActionIcon,
  getPerpsFillActionKind,
  getPerpsProfitLossAmount,
  getPerpsQuoteInvested,
  getPerpsTradeAmount,
  getPerpsTradeCaptionKey,
} from '../helpers/perpsActivity';
import { PERPS_ROW_AMOUNT_MASK, PERPS_ROW_CAPTION_MASK } from '../helpers/sensitiveDataMasks';

import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

import TokenLabel from '../../common/TokenLabel';
import ActivityStatusIcon from '../../main/sections/Content/ActivityStatusIcon';
import PlotMarkerDetails from '../../tokenInfo/sections/PlotMarkerDetails';
import AnimatedCounter from '../../ui/AnimatedCounter';
import SensitiveData from '../../ui/SensitiveData';

import styles from './ActivityRow.module.scss';

interface OwnProps {
  fill: ApiPerpsFill;
  asset?: ApiPerpsMarketAsset;
  /** Leverage of the row. The fill carries the journal value; the list adds the reviewed quote when that is missing. */
  leverage?: number;
  currency: PerpsCurrency;
  isSensitiveDataHidden?: true;
  /** A short list without dates shows the day of an older trade in place of its time */
  isPreview?: boolean;
  /** The order of the trade sent its proceeds to the wallet no further, which the row tells beside the trade */
  withdrawalStop?: PerpsWithdrawalStop;
  /**
   * The order of this app a failed trade failed for, with the quote it was reviewed with, whose amount and caption the
   * row shows, as the order's row did
   */
  failedOrder?: { operation: ApiPerpsOperation; quote?: ApiPerpsQuote };
  appTheme: AppTheme;
  onClick: (fill: ApiPerpsFill) => void;
}

const FillAmount = memo(function FillAmount({
  fill, currency, isSensitiveDataHidden, className,
}: Pick<OwnProps, 'fill' | 'currency' | 'isSensitiveDataHidden'> & { className: string }) {
  return (
    <SensitiveData
      isActive={isSensitiveDataHidden}
      {...PERPS_ROW_AMOUNT_MASK}
      seed={String(fill.time)}
      align="right"
      className={className}
    >
      {renderFillAmount(fill, currency)}
    </SensitiveData>
  );
});

// The caption under an amount hides behind a mask of its own while amounts are hidden, as the second line of a row of
// the wallet feed does, so a hidden row keeps its height and tells neither the amount nor a profit from a loss
const AmountCaption = memo(function AmountCaption({
  caption, seed, isSensitiveDataHidden,
}: { caption: string; seed: string; isSensitiveDataHidden?: true }) {
  return (
    <SensitiveData
      isActive={isSensitiveDataHidden}
      {...PERPS_ROW_CAPTION_MASK}
      seed={`${seed}-caption`}
      align="right"
      className={styles.amountDetail}
    >
      {caption}
    </SensitiveData>
  );
});

function ActivityRow({
  fill, asset, leverage, currency, isSensitiveDataHidden, isPreview, withdrawalStop, failedOrder, appTheme, onClick,
}: OwnProps) {
  const { openPerpsOperation } = getActions();
  const lang = useLang();

  // A trade whose proceeds stopped opens the order's status, which shows the stop with its Retry, not the receipt
  const handleClick = useLastCallback(() => {
    if (withdrawalStop) openPerpsOperation({ operationId: withdrawalStop.operationId });
    else onClick(fill);
  });

  const symbol = asset?.symbol ?? fill.coin;
  const badge = getFillBadge(lang, fill, leverage ?? fill.leverage);
  // A trade whose proceeds didn't reach the wallet is marked as failed beside it, or tells where to look when they may
  // have, as its row in the wallet feed does
  const isFailed = fill.status === 'failed' || (withdrawalStop !== undefined && !withdrawalStop.isUncertain);
  const icon = getPerpsActionIcon(getPerpsFillActionKind(fill), fill.positionSide);

  return (
    <button type="button" className={styles.row} onClick={handleClick}>
      <span className={buildClassName(styles.icon, (icon.isNegative || isFailed) && styles.iconRed)} aria-hidden>
        <i className={icon.glyph} />
        {isFailed && <ActivityStatusIcon isError appTheme={appTheme} />}
      </span>
      <span className={styles.text}>
        <span className={styles.titleRow}>
          <span className={styles.title}>{getFillActivityTitle(lang, fill, symbol)}</span>
          {badge && <TokenLabel label={badge} />}
        </span>
        {renderStateAndTime(lang, fill.time, getFillState(lang, fill, withdrawalStop), isPreview)}
      </span>
      {failedOrder ? (
        <OperationAmount
          operation={failedOrder.operation}
          quote={failedOrder.quote}
          currency={currency}
          isSensitiveDataHidden={isSensitiveDataHidden}
          seed={String(fill.time)}
          didFail
        />
      ) : (
        <span className={styles.amountColumn}>
          <FillAmount
            fill={fill}
            currency={currency}
            isSensitiveDataHidden={isSensitiveDataHidden}
            className={styles.amount}
          />
          {fill.status !== 'failed' && (
            <AmountCaption
              caption={lang(getPerpsTradeCaptionKey(fill))}
              seed={String(fill.time)}
              isSensitiveDataHidden={isSensitiveDataHidden}
            />
          )}
        </span>
      )}
    </button>
  );
}

export function CompactActivityList({
  fills, asset, currency, isSensitiveDataHidden,
}: Pick<OwnProps, 'asset' | 'currency' | 'isSensitiveDataHidden'> & { fills: ApiPerpsFill[] }) {
  const lang = useLang();
  const symbol = asset?.symbol ?? fills[0].coin;

  return (
    <PlotMarkerDetails
      rows={fills.map((fill) => {
        const { text, tone } = getFillAmount(fill, currency, lang);

        return {
          key: getPerpsFillKey(fill),
          time: fill.time,
          title: getFillActivityTitle(lang, fill, symbol),
          amount: text,
          amountTone: tone,
        };
      })}
      isSensitiveDataHidden={isSensitiveDataHidden}
    />
  );
}

export const OperationActivityRow = memo(function OperationActivityRow({
  operation, quote, symbol, currency, isSensitiveDataHidden, isPreview, uncertainStep, stoppedWithdrawal, appTheme,
}: {
  operation: ApiPerpsOperation | ApiPerpsMarginTopUpActivity;
  quote?: ApiPerpsQuote;
  symbol?: string;
  currency: PerpsCurrency;
  isSensitiveDataHidden?: true;
  isPreview?: boolean;
  /** The step that stopped where what it did may have gone through, so the row tells where to look, not that it failed */
  uncertainStep?: PerpsUncertainStep;
  /** Present on an order whose trade went through and whose withdrawal of the proceeds then stopped */
  stoppedWithdrawal?: PerpsStoppedProceedsWithdrawal;
  appTheme: AppTheme;
}) {
  const { openPerpsOperation, openPerpsActivity } = getActions();
  const lang = useLang();
  const handleClick = useLastCallback(() => {
    if ('timestamp' in operation) openPerpsActivity({ marginTopUp: operation });
    else openPerpsOperation({ operationId: operation.id });
  });
  // A margin change from the journal has no order of this app behind it
  const isJournal = 'timestamp' in operation;
  const status = isJournal ? operation.status : operation.state;
  const seed = isJournal ? operation.activityId : operation.id;
  const isFailed = (status === 'failed' || Boolean(stoppedWithdrawal)) && !uncertainStep;
  const isPending = !isFailed && !uncertainStep && status !== 'completed';
  // An order that traded and then stopped at sending its proceeds is that close or reduce, which did happen, marked as
  // failed beside it, or telling where to look when the withdrawal may have gone through, as in the wallet feed
  const phase = stoppedWithdrawal ? 'done' : isFailed ? 'failed' : isPending ? 'underWay' : 'done';
  const isWithdrawal = operation.kind === 'withdraw';
  const state = uncertainStep ? lang(getPerpsUncertainHintKey(uncertainStep))
    : stoppedWithdrawal ? lang('PerpsWithdrawalFailedTitle')
      : isFailed ? lang('Failed') : isPending ? lang('In Progress') : undefined;
  const isMarginChange = isPerpsMarginChange(operation.kind);
  const position = isJournal ? operation : quote;
  const badge = position && !isWithdrawal
    ? formatLeverageDirection(lang, position.leverage, position.side)
    : undefined;
  // Margin added to a position is money going into Futures, as a deposit
  const icon = getPerpsActionIcon(
    isWithdrawal || operation.kind === 'marginRemoval' ? 'withdrawal'
      : isMarginChange ? 'deposit' : operation.kind as PerpsActionKind,
    position?.side,
  );

  return (
    <button type="button" className={styles.row} onClick={handleClick}>
      <span
        className={buildClassName(
          styles.icon, isFailed ? styles.iconRed : icon.isIncoming && styles.iconGreen,
        )}
        aria-hidden
      >
        <i className={icon.glyph} />
        <ActivityStatusIcon isPending={isPending} isError={isFailed} appTheme={appTheme} />
      </span>
      <span className={styles.text}>
        <span className={styles.titleRow}>
          <span className={styles.title}>
            {getOperationActivityTitle(lang, operation, symbol, phase, Boolean(uncertainStep) && !stoppedWithdrawal)}
          </span>
          {badge && <TokenLabel label={badge} />}
        </span>
        {renderStateAndTime(lang, isJournal ? operation.timestamp : operation.createdAt, state, isPreview)}
      </span>
      <OperationAmount
        operation={operation}
        quote={quote}
        currency={currency}
        isSensitiveDataHidden={isSensitiveDataHidden}
        seed={seed}
        didFail={isFailed && !stoppedWithdrawal}
      />
    </button>
  );
});

/**
 * The amount of an order's row and its caption. A close shows the result its review expects, as on iOS and Android,
 * until its trade tells the profit or the loss, also when its proceeds then didn't reach the wallet. A close that failed
 * ([didFail]) keeps the result it showed while it ran, and without a review shows nothing, as what it was to send to the
 * wallet never came. A reduce realizes only part of the position's quoted P&L, so it shows what it is, or was, to bring. An opening or an increase shows the
 * margin it puts in, or was to. One filled in part shows nothing until its trade tells what it did.
 */
function OperationAmount({
  operation, quote, currency, isSensitiveDataHidden, seed, didFail,
}: {
  operation: ApiPerpsOperation | ApiPerpsMarginTopUpActivity;
  quote?: ApiPerpsQuote;
  currency: PerpsCurrency;
  isSensitiveDataHidden?: true;
  seed: string;
  didFail?: boolean;
}) {
  const lang = useLang();
  // A margin change from the journal has no order of this app behind it
  const isJournal = 'timestamp' in operation;
  const isWithdrawal = operation.kind === 'withdraw';
  const isMarginChange = isPerpsMarginChange(operation.kind);
  const isClosing = !isJournal && isReceiving(operation);
  const isFailedClose = didFail && operation.kind === 'close';
  const isPartialFill = !isJournal && isPerpsPartialFill(operation);
  // The quote estimates the whole position's P&L, so only a full close can show it before its trade arrives
  const expectedPnl = operation.kind === 'close' && !isPartialFill && isPerpsNumber(quote?.profitLoss)
    ? quote.profitLoss
    : undefined;
  const invested = !isWithdrawal && quote ? getPerpsQuoteInvested(quote) : undefined;
  const amount = isJournal ? operation.marginAmount
    : isPartialFill || isFailedClose ? undefined
      : isMarginChange ? quote?.marginTopUp?.amount ?? quote?.paymentAmount
        : operation.kind === 'withdraw' ? (operation.balanceWithdrawal?.receiveAmount ?? operation.withdrawalAmount)
          : isClosing ? quote?.estimatedReceiveAmount : invested ?? quote?.notional;

  if (expectedPnl !== undefined) {
    return (
      <span className={styles.amountColumn}>
        <SensitiveData
          isActive={isSensitiveDataHidden}
          {...PERPS_ROW_AMOUNT_MASK}
          seed={seed}
          align="right"
          className={styles.amount}
        >
          {renderProfitLossAmount(expectedPnl, currency)}
        </SensitiveData>
        <AmountCaption
          caption={lang(getPerpsExpectedPnlCaptionKey(expectedPnl))}
          seed={seed}
          isSensitiveDataHidden={isSensitiveDataHidden}
        />
      </span>
    );
  }

  if (amount === undefined) return undefined;

  return (
    <span className={styles.amountColumn}>
      <SensitiveData
        isActive={isSensitiveDataHidden}
        {...PERPS_ROW_AMOUNT_MASK}
        seed={seed}
        align="right"
        className={styles.amount}
      >
        {isWithdrawal
          ? formatPerpsUsdc(amount)
          : (
            <AnimatedCounter text={isMarginChange || (invested !== undefined && !isClosing)
              ? formatPerpsAssetValue(amount, currency)
              : formatPerpsMoneyRounded(amount, currency)}
            />
          )}
      </SensitiveData>
      {!isWithdrawal && !isClosing && !isMarginChange && (
        <AmountCaption
          caption={lang(invested !== undefined ? 'Invested' : 'Trade Size')}
          seed={seed}
          isSensitiveDataHidden={isSensitiveDataHidden}
        />
      )}
    </span>
  );
}

// What a trade's row tells beside its time: that it failed, or that its proceeds didn't reach the wallet
function getFillState(lang: LangFn, fill: ApiPerpsFill, withdrawalStop?: PerpsWithdrawalStop) {
  if (fill.status === 'failed') return lang('Failed');
  if (!withdrawalStop) return undefined;

  return lang(withdrawalStop.isUncertain ? '$operation_check_activity' : 'PerpsWithdrawalFailedTitle');
}

// The day shows in the date above the trades of that day, and in a preview without dates beside an older trade
function renderStateAndTime(lang: LangFn, time: number, state?: string, isPreview?: boolean) {
  return (
    <span className={styles.date}>
      {state && <span className={styles.state}>{state}</span>}
      {state && ' ∙ '}
      {isPreview ? formatTimeOrShortDay(lang.code!, time) : formatTime(time)}
    </span>
  );
}

function isReceiving({ kind }: ApiPerpsOperation) {
  return kind === 'reduce' || kind === 'close';
}

export default memo(ActivityRow);

function renderFillAmount(fill: ApiPerpsFill, currency: PerpsCurrency) {
  if (fill.status === 'failed') return <AnimatedCounter text={formatPerpsMoneyRounded(fill.notional, currency)} />;

  const { text, tone } = getPerpsTradeAmount(fill, currency);

  return <AnimatedCounter text={text} className={tone && styles[tone]} />;
}

function renderProfitLossAmount(value: string, currency: PerpsCurrency) {
  const { text, tone } = getPerpsProfitLossAmount(value, currency);

  return <AnimatedCounter text={text} className={tone && styles[tone]} />;
}

function getFillAmount(fill: ApiPerpsFill, currency: PerpsCurrency, lang: LangFn) {
  if (fill.status === 'failed') return { text: lang('Failed'), tone: 'negative' as const };

  const { text, tone } = getPerpsTradeAmount(fill, currency);

  return { text: isolateLtr(lang, text), tone };
}

/** The leverage and the side of the position, as in "5x Long". A trade without the leverage shows only the side. */
function getFillBadge(lang: LangFn, { positionSide }: ApiPerpsFill, leverage?: number) {
  if (!positionSide) return undefined;

  return leverage ? formatLeverageDirection(lang, leverage, positionSide) : getSideLabel(lang, positionSide);
}
