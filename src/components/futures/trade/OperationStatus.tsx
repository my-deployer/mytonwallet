import React, { memo, useMemo } from '../../../lib/teact/teact';
import { getActions, withGlobal } from '../../../global';

import type {
  ApiOperation, ApiPerpsFill, ApiPerpsMarketAsset, ApiPerpsOperation, ApiPerpsQuote,
} from '../../../api/types';
import type { PerpsCurrency, PerpsTradeState } from '../../../global/types';

import {
  findPerpsOperationFill, getPerpsStoppedProceedsWithdrawal, getPerpsUncertainHintKey, getPerpsUncertainStep,
  isPerpsOperationStopped, isPerpsPartialClose, isPerpsTradeFilled, isPerpsWithdrawalRejected,
} from '../../../global/helpers/perps';
import {
  selectCurrentAccountPerps,
  selectCurrentAccountPerpsOperation,
  selectCurrentAccountState,
  selectPerpsCurrency,
} from '../../../global/selectors';
import buildClassName from '../../../util/buildClassName';
import { formatShortDay } from '../../../util/dateFormat';
import {
  formatPerpsPrice,
  formatPerpsQuantity,
  formatPerpsUsdc,
  getOperationActivityTitle,
  getOperationBannerTitle,
  getOperationMessage,
  getWithdrawalFailedTitle,
} from '../helpers/formatPerps';

import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';
import usePerpsOperationRefresh from '../hooks/usePerpsOperationRefresh';

import Button from '../../ui/Button';
import ModalHeader from '../../ui/ModalHeader';
import WarningMessage from '../../ui/WarningMessage';
import DetailRow from '../DetailRow';
import BalanceWithdrawalSummary from './BalanceWithdrawalSummary';
import ErrorText from './ErrorText';
import PositionSummary from './PositionSummary';
import TransferId from './TransferId';
import WithdrawalDetails from './WithdrawalDetails';

import modalStyles from '../../ui/Modal.module.scss';
import styles from './TradeModal.module.scss';

const FAILED_TITLES = {
  open: 'Position Didn\'t Open',
  close: 'Position Didn\'t Close',
  reduce: 'Position Didn\'t Reduce',
  increase: 'Position Didn\'t Increase',
};

interface OwnProps {
  trade: PerpsTradeState;
  asset?: ApiPerpsMarketAsset;
}

interface StateProps {
  operation?: ApiPerpsOperation;
  quote?: ApiPerpsQuote;
  fills?: ApiPerpsFill[];
  longOperations?: ApiOperation[];
  currency: PerpsCurrency;
  isSensitiveDataHidden?: true;
}

function OperationStatus({
  trade, asset, operation, quote, fills, longOperations, currency, isSensitiveDataHidden,
}: OwnProps & StateProps) {
  const {
    cancelPerpsTrade, preparePerpsWithdrawal, startPerpsBalanceWithdrawal,
  } = getActions();
  const lang = useLang();

  const symbol = asset?.symbol ?? '';

  const operationFill = useMemo(
    () => operation && findPerpsOperationFill(operation, fills, longOperations), [fills, longOperations, operation],
  );
  // The trade of the operation in the history, once a done operation needs no message. Like the history list, it needs
  // the market in the loaded catalogue.
  const fill = operationFill?.eventKind && operationFill.coin === asset?.name ? operationFill : undefined;

  usePerpsOperationRefresh(Boolean(operationFill), operation, longOperations);

  // The banner of an operation that ended stays after its status closes, until the user hides it or acts on it, as on
  // iOS and Android
  const handleClose = useLastCallback(() => {
    cancelPerpsTrade();
  });

  const handleWithdraw = useLastCallback(() => {
    preparePerpsWithdrawal({ operationId: operation!.id });
  });

  const handleRetry = useLastCallback(() => {
    startPerpsBalanceWithdrawal({ retryOperationId: operation!.id });
  });

  if (!operation) return undefined;

  const { state } = operation;
  const isBalanceWithdrawal = operation.kind === 'withdraw';
  // What stopped where it may have gone through reads as neither done nor failed and is not sent again: the summary
  // tells where to look
  const uncertainStep = getPerpsUncertainStep(operation, longOperations);
  // An order that traded and then stopped at sending its proceeds shows that withdrawal, which failed, with its Retry, as
  // its banner does and as on iOS and Android
  const stoppedWithdrawal = !uncertainStep && (state === 'completed' || state === 'failed')
    ? getPerpsStoppedProceedsWithdrawal(operation, longOperations)
    : undefined;
  const isAttentionNeeded = operation.error === 'PerpsPartialFill' || isPerpsWithdrawalRejected(operation);
  const isDone = state === 'completed' && !isAttentionNeeded && !uncertainStep && !stoppedWithdrawal;
  const isFailed = state === 'failed' && !uncertainStep;

  function renderWithdrawalDetails(current: ApiPerpsOperation) {
    const { balanceWithdrawal } = current;
    const status = state === 'running' ? 'In Progress'
      : isFailed ? 'Failed'
        : state === 'completed' ? 'PerpsWithdrawalCompleted' : 'PerpsWithdrawalNotConfirmedTitle';

    return (
      <>
        <div className={styles.card}>
          {/* A failed withdrawal moved nothing */}
          {balanceWithdrawal && !isFailed && (
            <DetailRow
              label={lang('You Receive')}
              value={formatPerpsUsdc(balanceWithdrawal.receiveAmount)}
              isSensitiveDataHidden={isSensitiveDataHidden}
            />
          )}
          <DetailRow label={lang('Status')} value={lang(status)} />
          <DetailRow label={lang('Date')} value={formatShortDay(lang.code!, current.createdAt, true)} />
        </div>
        {isFailed && <WarningMessage>{lang('PerpsWithdrawalFailedNotice')}</WarningMessage>}
        {balanceWithdrawal && (
          <WithdrawalDetails withdrawal={balanceWithdrawal} isSensitiveDataHidden={isSensitiveDataHidden} />
        )}
      </>
    );
  }

  function renderTradeDetails(current: ApiPerpsOperation) {
    return (
      <>
        <div className={styles.card}>
          <DetailRow label={lang('Order')} value={getOperationBannerTitle(lang, current, symbol)} />
          <DetailRow label={lang('Date')} value={formatShortDay(lang.code!, current.createdAt, true)} />
          {current.orderId !== undefined && (
            <DetailRow label={lang('Order ID')} value={String(current.orderId)} />
          )}
        </div>
        {/* The average price shows only together with the filled size */}
        {current.filledSize !== undefined && (
          <div className={styles.card}>
            <DetailRow
              label={lang('Position Size')}
              value={formatPerpsQuantity(symbol, current.filledSize, asset?.context.markPx)}
              isSensitiveDataHidden={isSensitiveDataHidden}
            />
            {current.averagePrice !== undefined && (
              <DetailRow
                label={lang('Price')}
                value={formatPerpsPrice(current.averagePrice, currency, asset?.szDecimals)}
              />
            )}
          </div>
        )}
        {current.depositTxHash && (
          <div className={styles.card}>
            <TransferId hash={current.depositTxHash} chain={current.depositChain} />
          </div>
        )}
      </>
    );
  }

  function renderTitle(current: ApiPerpsOperation) {
    // A close filled in part did trade, so it reads as the reduce it made, and its summary warns of the rest
    const isPartialClose = isPerpsPartialClose(current);
    const isStopped = Boolean(stoppedWithdrawal)
      || (!uncertainStep && !isPartialClose && (state === 'failed' || isPerpsOperationStopped(current)));
    // As the order's row in Activity titles it, as on iOS and Android
    const title = isDone
      ? lang(isBalanceWithdrawal ? 'PerpsWithdrawalCompleted' : 'PerpsCompleted')
      : stoppedWithdrawal ? lang('Futures Withdrawal')
        : getOperationActivityTitle(
          lang, current, symbol || undefined, isStopped ? 'failed' : isPartialClose ? 'done' : 'underWay',
          Boolean(uncertainStep),
        );

    return (
      <div className={styles.receiptTitle}>
        <span className={buildClassName(styles.receiptTitleText, styles.statusTitleRow)}>
          {title}
          {!isDone && !uncertainStep && (!isPartialClose || isStopped) && (
            <span className={buildClassName(styles.statusBadge, isStopped && styles.statusBadge_failed)}>
              {lang(isStopped ? 'Failed' : 'In Progress')}
            </span>
          )}
        </span>
        <span className={styles.receiptDate}>{formatShortDay(lang.code!, current.createdAt, true)}</span>
      </div>
    );
  }

  function renderSummary(current: ApiPerpsOperation) {
    const message = isDone && fill
      ? undefined
      : uncertainStep ? lang(getPerpsUncertainHintKey(uncertainStep))
        // The trade went through, so its proceeds stayed in the Futures balance, as on iOS and Android
        : stoppedWithdrawal && state === 'completed' ? lang('$perps_operation_in_balance')
          : getOperationMessage(lang, current, currency);
    // A close or reduce that filled stopped at sending its proceeds to the wallet, so the withdrawal is what failed
    const failedTitleKey = FAILED_TITLES[current.kind as keyof typeof FAILED_TITLES];
    // What a stopped withdrawal tried to send comes first, as its row in Activity shows it
    const withdrawalAmount = stoppedWithdrawal
      ? stoppedWithdrawal.amount
      : current.balanceWithdrawal?.amount ?? current.withdrawalAmount;
    // Hidden amounts leave it out, as the banner and the toast do
    const failedTitle = stoppedWithdrawal || isBalanceWithdrawal || isPerpsTradeFilled(current)
      ? getWithdrawalFailedTitle(lang, isSensitiveDataHidden ? undefined : withdrawalAmount)
      : failedTitleKey && lang(failedTitleKey);
    const caption = isFailed || stoppedWithdrawal ? failedTitle : undefined;

    return (
      <>
        {quote && quote.kind !== 'unchanged' && (
          <PositionSummary
            quote={quote}
            asset={asset}
            currency={currency}
            hasIcon
            isSensitiveDataHidden={isSensitiveDataHidden}
          />
        )}
        {current.balanceWithdrawal && (
          <BalanceWithdrawalSummary
            withdrawal={current.balanceWithdrawal}
            currency={currency}
            isSensitiveDataHidden={isSensitiveDataHidden}
          />
        )}
        {caption || message ? (
          <div className={styles.status}>
            {caption && <h3 className={styles.statusTitle}>{caption}</h3>}
            {message && <p className={styles.statusText}>{message}</p>}
          </div>
        ) : undefined}
      </>
    );
  }

  return (
    <>
      <ModalHeader title={renderTitle(operation)} onClose={handleClose} />
      <div className={styles.receiptContent}>
        {renderSummary(operation)}

        <div className={styles.receiptDetails}>
          {isBalanceWithdrawal ? renderWithdrawalDetails(operation) : renderTradeDetails(operation)}
        </div>

        {trade.error && <ErrorText error={trade.error} />}

        {/* Only what the operation waits on the user for, as on iOS and Android: the header closes it */}
        {state === 'partial' && !uncertainStep && (
          <div className={styles.statusFooter}>
            <Button
              isPrimary
              isLoading={trade.isPreparing}
              className={modalStyles.buttonFullWidth}
              onClick={handleWithdraw}
            >
              {lang('$perps_operation_finish')}
            </Button>
          </div>
        )}
        {/* A withdrawal of proceeds that failed is sent again from the balance it stayed in, as its banner does */}
        {((isBalanceWithdrawal && isFailed) || stoppedWithdrawal) && (
          <div className={styles.statusFooter}>
            <Button isPrimary className={modalStyles.buttonFullWidth} onClick={handleRetry}>
              {lang('Retry')}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

export default memo(withGlobal<OwnProps>((global, { trade }): StateProps => {
  return {
    operation: trade.operationId ? selectCurrentAccountPerpsOperation(global, trade.operationId) : undefined,
    quote: trade.operationId ? selectCurrentAccountState(global)?.perpsReceipts?.[trade.operationId]?.quote : undefined,
    fills: selectCurrentAccountPerps(global)?.history?.fills,
    longOperations: selectCurrentAccountState(global)?.operations,
    currency: selectPerpsCurrency(global),
    isSensitiveDataHidden: global.settings.isSensitiveDataHidden,
  };
})(OperationStatus));
