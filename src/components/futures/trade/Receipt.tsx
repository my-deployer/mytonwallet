import type { TeactNode } from '../../../lib/teact/teact';
import React, { memo, useMemo } from '../../../lib/teact/teact';

import type { ApiPerpsFees, ApiPerpsMarketAsset, ApiPerpsPositionSide } from '../../../api/types';
import type { PerpsCurrency } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';
import type { PerpsReceiptData, PerpsReceiptEvent, PerpsReceiptStatus } from '../helpers/perpsReceipt';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import { isPerpsNumber } from '../../../global/helpers/perps';
import {
  DAY, formatFullDay, formatTime, formatTimeUnit, HOUR, MINUTE,
} from '../../../util/dateFormat';
import { formatNumber } from '../../../util/formatNumber';
import { shareUrl } from '../../../util/share';
import { shortenAddress } from '../../../util/shortenAddress';
import { isolateLtr } from '../../../util/stringFormat';
import { getPerpsExplorerTransactionUrl } from '../../../util/url';
import { isPerpsMarginChange } from '../../../api/common/perps';
import { buildPerpsToken } from '../helpers/buildPerpsSections';
import {
  convertPerpsMoney,
  formatLeverageDirection,
  formatPerpsAssetValue,
  formatPerpsFillSlippage,
  formatPerpsMoneyRounded,
  formatPerpsPreciseAmount,
  formatPerpsPrice,
  formatPerpsSignedMoneyRounded,
  formatPerpsUsdc,
  getPerpsCurrencySymbol,
  getPerpsErrorText,
  getPerpsInvestedHint,
  getPerpsValueTone,
  getSideLabel,
} from '../helpers/formatPerps';
import { buildPerpsWithdrawalFee } from '../helpers/perpsFees';
import { getPerpsReceiptStatus, getPerpsReceiptSummary } from '../helpers/perpsReceipt';

import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

import Button from '../../ui/Button';
import ModalHeader from '../../ui/ModalHeader';
import WarningMessage from '../../ui/WarningMessage';
import DetailRow from '../DetailRow';
import RemainingCollateral from './RemainingCollateral';
import TradeSummary from './TradeSummary';
import TransferId, { DepositSwapId } from './TransferId';

import styles from './TradeModal.module.scss';

interface OwnProps {
  data: PerpsReceiptData;
  /** Gives the compact receipt the market icon */
  asset?: ApiPerpsMarketAsset;
  currency: PerpsCurrency;
  isSensitiveDataHidden?: true;
  onStatusClick?: NoneToVoidFunction;
  onClose: NoneToVoidFunction;
}

const TITLE_KEYS: Record<PerpsReceiptEvent, string> = {
  opened: 'Position Opened',
  increased: 'Position Increased',
  reduced: 'Position Reduced',
  closed: 'Position Closed',
  liquidated: 'Position Liquidated',
  leverage: 'Leverage',
  marginTopUp: 'Margin Added',
  marginRemoval: 'Margin Removed',
  balanceWithdrawal: 'PerpsWithdrawalCompleted',
};

function Receipt({
  data, asset, currency, isSensitiveDataHidden, onStatusClick, onClose,
}: OwnProps) {
  const lang = useLang();

  const {
    event, side, leverage, withdrawal,
  } = data;
  const token = useMemo(
    () => (withdrawal ? ARBITRUM_USDC_MAINNET : asset && buildPerpsToken(asset)),
    [asset, withdrawal],
  );
  const { status, messageKey, errorCode } = getPerpsReceiptStatus(data);
  const message = messageKey
    ? lang(messageKey)
    : errorCode !== undefined ? getPerpsErrorText(lang, currency, errorCode) : undefined;
  const hasStatusButton = Boolean(message && onStatusClick);
  const title = getReceiptTitle(lang, data, status);
  const badge = getPositionBadge(lang, side, leverage);
  const summary = getPerpsReceiptSummary(data);
  const isClosing = event === 'closed' || event === 'liquidated';
  const captionKey = isSensitiveDataHidden && isClosing && summary.captionKey ? 'Profit and Loss' : summary.captionKey;
  const liquidationTitleKey = data.isPartialLiquidation
    ? '$perps_partially_liquidated_title'
    : event === 'liquidated' ? '$perps_liquidated_title' : undefined;

  const isMarginChange = isPerpsMarginChange(event);
  // With cents, rounded half up, as Invested
  const formatSummaryAmount = useLastCallback((amount: string) => formatNumber(amount, undefined, true));

  const handleShareClick = useLastCallback(() => {
    void shareUrl(getPerpsExplorerTransactionUrl('hyperliquid', data.txHash!));
  });

  function renderDate() {
    return `${formatFullDay(lang.code!, data.time)}, ${formatTime(data.time)}`;
  }

  function renderHeldTime() {
    if (!isClosing || data.openedAt === undefined || data.openedAt > data.time) return undefined;

    return <DetailRow label={lang('Time in Position')} value={formatDuration(lang, data.time - data.openedAt)} />;
  }

  function renderPrice() {
    if (data.entryPrice !== undefined || data.exitPrice !== undefined) {
      if (!isPerpsNumber(data.entryPrice) && !isPerpsNumber(data.exitPrice)) return undefined;

      const key = liquidationTitleKey ? 'Entry / Liquidation Price' : 'Entry / Exit Price';
      const exitPrice = formatPerpsPrice(data.exitPrice, currency, asset?.szDecimals);

      return (
        <DetailRow
          label={lang(key)}
          value={`${formatPerpsPrice(data.entryPrice, currency, asset?.szDecimals)} / ${exitPrice}`}
        />
      );
    }

    return data.price !== undefined && (
      <DetailRow
        label={lang('$perps_asset_price', { asset: data.name })}
        value={formatPerpsPrice(data.price, currency, asset?.szDecimals)}
      />
    );
  }

  function renderSlippage() {
    if (data.slippage === undefined || data.reviewedPrice === undefined) return undefined;

    return (
      <DetailRow
        label={lang('Slippage')}
        hint={lang('$perps_slippage_receipt_hint', {
          price: isolateLtr(lang, formatPerpsPrice(data.reviewedPrice, currency, asset?.szDecimals)),
        }) as string}
        value={formatPerpsFillSlippage(data.slippage)}
      />
    );
  }

  function renderSize() {
    const size = data.sizeAfter ?? data.sizeBefore;
    if (size === undefined) return undefined;

    const prevSize = data.sizeAfter !== undefined ? data.sizeBefore : undefined;
    const hint = prevSize !== undefined ? '$perps_position_size_change_hint' : '$perps_position_size_details_hint';

    return (
      <DetailRow
        label={lang(data.isTradeSize ? 'Trade Size' : 'Position Size')}
        hint={data.isTradeSize ? undefined : lang(hint)}
        isSensitiveDataHidden={isSensitiveDataHidden}
        value={formatPerpsMoneyRounded(size, currency)}
        prevValue={prevSize !== undefined ? formatPerpsMoneyRounded(prevSize, currency) : undefined}
      />
    );
  }

  function renderFee() {
    const total = data.fees ? data.fees.total : data.fee;
    if (!isPerpsNumber(total)) return undefined;

    const symbol = data.feeToken ?? ARBITRUM_USDC_MAINNET.symbol;
    const parts = data.fees && !isSensitiveDataHidden ? getFeeParts(lang, data.fees, symbol) : undefined;
    const hint = [
      parts ?? lang('$perps_fees_hint'),
      data.areFeesEstimated ? lang('PerpsFeeEstimateHint') : undefined,
    ].filter(Boolean).join('\n\n');

    return (
      <DetailRow
        label={lang(isClosing && !parts ? 'Fees' : 'Fee')}
        hint={hint}
        isSensitiveDataHidden={isSensitiveDataHidden}
        value={formatPerpsPreciseAmount(total, symbol)}
      />
    );
  }

  function renderWithdrawalDetails() {
    const { amount, destination } = withdrawal!;
    const fee = buildPerpsWithdrawalFee(lang, withdrawal!);
    const feeHint = isSensitiveDataHidden
      ? undefined
      : fee.lines.map(({ label, value }) => `${label}: ${isolateLtr(lang, value)}`).join('\n');
    const note = status === 'pending'
      ? lang('PerpsWithdrawalProcessing')
      : status === 'submitted' || status === 'completed' ? lang('PerpsWithdrawalOnItsWay') : undefined;

    return (
      <div className={styles.cardGroup}>
        <div className={styles.card}>
          {summary.amount && (
            <DetailRow
              label={lang('You Receive')}
              value={formatPerpsUsdc(summary.amount)}
              isSensitiveDataHidden={isSensitiveDataHidden}
            />
          )}
          <DetailRow
            label={lang('PerpsWithdrawalFromHyperliquid')}
            value={formatPerpsUsdc(amount)}
            isSensitiveDataHidden={isSensitiveDataHidden}
          />
          <DetailRow
            label={lang('Fee')}
            hint={feeHint}
            isSensitiveDataHidden={isSensitiveDataHidden}
            value={fee.total}
          />
          <DetailRow label={lang('PerpsWithdrawalToWallet')} value={shortenAddress(destination)} />
        </div>
        {note && <p className={styles.cardNote}>{note}</p>}
      </div>
    );
  }

  // The rows go in cards as on iOS: what the position brought, the position itself, and what moved through the wallet
  function renderDetails() {
    if (withdrawal) return renderWithdrawalDetails();

    // A change of the position keeps its size apart from the prices
    const isChange = event === 'opened' || event === 'increased' || event === 'leverage';
    const profitTone = getPerpsValueTone(data.profit);
    const isLoss = profitTone === 'negative';

    const investedRow = data.invested !== undefined && (
      <DetailRow
        label={lang('Invested')}
        hint={getPerpsInvestedHint(lang, currency)}
        isSensitiveDataHidden={isSensitiveDataHidden}
        value={formatPerpsAssetValue(data.invested, currency)}
      />
    );
    const profitRow = event === 'reduced' && data.profit !== undefined && (
      <DetailRow
        label={lang(isSensitiveDataHidden ? 'Profit and Loss' : isLoss ? 'Loss' : 'Profit')}
        hint={isSensitiveDataHidden ? undefined : lang(isLoss ? '$perps_loss_hint' : '$perps_profit_hint')}
        isSensitiveDataHidden={isSensitiveDataHidden}
        value={formatPerpsSignedMoneyRounded(data.profit, currency)}
        valueClassName={profitTone === 'positive' ? styles.positive : undefined}
      />
    );
    const closingValueRow = data.closingValue !== undefined && (
      <DetailRow
        label={lang('Closing Value')}
        hint={lang('$perps_closing_value_hint')}
        isSensitiveDataHidden={isSensitiveDataHidden}
        value={formatPerpsMoneyRounded(data.closingValue, currency)}
      />
    );
    const paidRow = isPerpsNumber(data.paid) && (
      <DetailRow
        label={lang(event === 'marginTopUp' ? 'Add Margin' : event === 'opened' ? 'You Pay' : 'You Paid')}
        isSensitiveDataHidden={isSensitiveDataHidden}
        value={formatPerpsUsdc(data.paid)}
      />
    );
    const receivedRow = isPerpsNumber(data.received) && (
      <DetailRow
        label={lang(event === 'marginRemoval' ? 'Remove Margin' : 'You Received')}
        value={formatPerpsUsdc(data.received)}
        isSensitiveDataHidden={isSensitiveDataHidden}
      />
    );

    return (
      <>
        {liquidationTitleKey && (
          <WarningMessage>
            {lang(liquidationTitleKey)} {lang('$perps_liquidated_message')}
          </WarningMessage>
        )}
        {renderCard(investedRow, profitRow, closingValueRow)}
        {isChange ? (
          <>
            {renderCard(renderSize())}
            {renderCard(renderPrice(), renderSlippage())}
          </>
        ) : renderCard(renderSize(), renderPrice(), renderSlippage())}
        {renderCard(renderHeldTime())}
        {renderCard(paidRow, receivedRow, renderFee())}
        {data.remainingCollateral && (
          <RemainingCollateral amount={data.remainingCollateral} isSensitiveDataHidden={isSensitiveDataHidden} />
        )}
        {(data.transferId || data.depositSwapId) && (
          <div className={styles.card}>
            {data.transferId && <TransferId hash={data.transferId} chain={data.transferChain} />}
            {data.depositSwapId && <DepositSwapId id={data.depositSwapId} url={data.depositSwapUrl} />}
          </div>
        )}
      </>
    );
  }

  function renderCard(first: TeactNode, second?: TeactNode, third?: TeactNode) {
    if (!first && !second && !third) return undefined;

    return (
      <div className={styles.card}>
        {first}
        {second}
        {third}
      </div>
    );
  }

  return (
    <>
      <ModalHeader
        title={(
          <div className={styles.receiptTitle}>
            <span className={styles.receiptTitleText}>{title}</span>
            <span className={styles.receiptDate}>{renderDate()}</span>
          </div>
        )}
        onShareClick={data.txHash && status !== 'failed' ? handleShareClick : undefined}
        onClose={onClose}
      />
      <div className={styles.receiptContent}>
        <TradeSummary
          amount={summary.amount && convertPerpsMoney(summary.amount, currency)}
          prevAmount={summary.prevAmount && convertPerpsMoney(summary.prevAmount, currency)}
          currency={getPerpsCurrencySymbol(currency)}
          label={isMarginChange && !token ? data.symbol : undefined}
          formatAmount={formatSummaryAmount}
          token={token}
          caption={captionKey && lang(captionKey)}
          isSensitiveDataHidden={isSensitiveDataHidden}
          badge={badge}
          side={side}
          withSign={data.isAmountSigned}
          isToned={isClosing}
          shouldHideMissingAmount
        />
        {message && <WarningMessage>{message}</WarningMessage>}
        <div className={styles.receiptDetails}>
          {renderDetails()}
        </div>
        {hasStatusButton && (
          <div className={styles.resultButtons}>
            <Button className={styles.resultButton} onClick={onStatusClick}>
              {lang(withdrawal ? 'PerpsWithdrawalStatus' : 'PerpsOperationStatus')}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

export default memo(Receipt);

function getPositionBadge(lang: LangFn, side?: ApiPerpsPositionSide, leverage?: number) {
  if (!side) return undefined;

  return leverage ? formatLeverageDirection(lang, leverage, side) : getSideLabel(lang, side);
}

function getReceiptTitle(
  lang: LangFn, { event, isPartialLiquidation }: PerpsReceiptData, status: PerpsReceiptStatus,
) {
  switch (status) {
    case 'pending':
    case 'submitted':
      return lang('In Progress');
    case 'failed':
      return lang('Failed');
    case 'attention':
      return lang(event === 'balanceWithdrawal' ? 'PerpsWithdrawalStatus' : 'PerpsOperationStatus');
    default:
      return lang(isPartialLiquidation ? 'Position Partially Liquidated' : TITLE_KEYS[event]);
  }
}

function getFeeParts(lang: LangFn, fees: ApiPerpsFees, symbol: string) {
  const parts: [string, string | undefined][] = fees.exchange !== undefined && fees.service !== undefined
    ? [['PerpsExchangeFee', fees.exchange], ['PerpsServiceFee', fees.service]]
    : [['Trading Fee', fees.trading]];
  parts.push(['PerpsBridgeFee', fees.bridge]);
  if (fees.firstTransfer !== undefined) parts.push(['PerpsFirstWithdrawalFee', fees.firstTransfer]);
  if (fees.bridge !== undefined) parts.push(['PerpsTotalFees', fees.total]);

  return parts
    .map(([key, value]) => `${lang(key)}: ${isolateLtr(lang, formatPerpsPreciseAmount(value, symbol))}`)
    .join('\n');
}

/** The time a position was held, in at most two units, as on iOS */
function formatDuration(lang: LangFn, durationMs: number) {
  const days = Math.floor(durationMs / DAY);
  const hours = Math.floor((durationMs % DAY) / HOUR);
  const minutes = Math.floor((durationMs % HOUR) / MINUTE);

  const units: [number, 'day' | 'hour' | 'minute'][] = days
    ? [[days, 'day'], [hours, 'hour']]
    : [[hours, 'hour'], [minutes, 'minute']];

  return units
    .filter(([value], index) => value > 0 || index === units.length - 1)
    .map(([value, unit]) => formatTimeUnit(lang.code!, value, unit))
    .join(' ');
}
