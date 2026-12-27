import React, { memo } from '../../lib/teact/teact';
import { getActions, withGlobal } from '../../global';

import type { ApiPerpsMarketAsset, ApiPerpsOperation, ApiPerpsOperationKind, ApiPerpsQuote } from '../../api/types';
import type { PerpsUncertainStep } from '../../global/helpers/perps';
import type { PerpsCurrency, PerpsState } from '../../global/types';
import type { LangFn } from '../../util/langProvider';

import { ARBITRUM_USDC_MAINNET, SENSITIVE_DATA_MASK } from '../../config';
import {
  findPerpsOperationFill,
  getPerpsAssetIdSymbol,
  getPerpsStoppedProceedsWithdrawal,
  getPerpsUncertainHintKey,
  getPerpsUncertainStep,
  isPerpsNumber,
  isPerpsPartialClose,
  isPerpsTradeFilled,
} from '../../global/helpers/perps';
import {
  selectCurrentAccountState,
  selectPerpsCurrency,
  selectPerpsMarketAsset,
  selectPerpsToastFeedback,
} from '../../global/selectors';
import buildClassName from '../../util/buildClassName';
import { isPerpsMarginChange } from '../../api/common/perps';
import { buildPerpsToken } from './helpers/buildPerpsSections';
import {
  formatPerpsOrderAmount, formatPerpsOrderDetail, PERPS_DONE_TITLES,
} from './helpers/buildPerpsSuccessToast';
import {
  formatOrderInProgressTitle,
  formatPerpsUsdc,
  formatPositionLabel,
  getOperationBannerTitle,
  getUncertainOperationTitle,
  getWithdrawalFailedTitle,
} from './helpers/formatPerps';

import useCurrentOrPrev from '../../hooks/useCurrentOrPrev';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';

import TokenIcon from '../common/TokenIcon';
import Toast from '../ui/Toast';

import styles from './StatusCard.module.scss';

interface StateProps {
  feedback?: PerpsState['feedback'];
  operation?: ApiPerpsOperation;
  quote?: ApiPerpsQuote;
  asset?: ApiPerpsMarketAsset;
  symbol?: string;
  profitLoss?: string;
  withdrawalAmount?: string;
  /** The order traded and the withdrawal of its proceeds failed, which the toast tells of as its banner does */
  isWithdrawalStopped?: boolean;
  /** The step whose outcome is unknown, which the toast tells of as its banner does */
  uncertainStep?: PerpsUncertainStep;
  currency: PerpsCurrency;
  isSensitiveDataHidden?: boolean;
  isHiddenByOthers: boolean;
}

const FAILED_TITLES = {
  open: 'PerpsToastOpenFailed',
  close: 'PerpsToastCloseFailed',
  increase: 'PerpsToastIncreaseFailed',
  reduce: 'PerpsToastReduceFailed',
} satisfies Record<Exclude<ApiPerpsOperationKind, 'withdraw' | 'leverage' | 'marginTopUp' | 'marginRemoval'>, string>;
const ICONS = {
  done: buildClassName('icon-check-circle', styles.done),
  failed: buildClassName('icon-close-filled', styles.failed),
  needsAction: buildClassName('icon-exclamation', styles.needsAction),
};

type ShownToast = Pick<
  StateProps,
  'quote' | 'asset' | 'symbol' | 'profitLoss' | 'withdrawalAmount' | 'isWithdrawalStopped' | 'uncertainStep'
  | 'isSensitiveDataHidden'
> & {
  feedback: NonNullable<StateProps['feedback']>;
  operation: ApiPerpsOperation;
};

function OperationToast({
  feedback, operation, quote, asset, symbol, profitLoss, withdrawalAmount, isWithdrawalStopped, uncertainStep, currency,
  isSensitiveDataHidden, isHiddenByOthers,
}: StateProps) {
  const { openPerpsOperation, preparePerpsWithdrawal } = getActions();
  const lang = useLang();
  const isOpen = Boolean(feedback && operation && operation.kind !== 'leverage' && !isPerpsMarginChange(operation.kind)
    && (quote || operation.kind === 'withdraw'));
  const rendered = useCurrentOrPrev(
    isOpen ? {
      feedback: feedback!,
      operation: operation!,
      quote,
      asset,
      symbol,
      profitLoss,
      withdrawalAmount,
      isWithdrawalStopped,
      uncertainStep: feedback!.phase === 'failed' ? uncertainStep : undefined,
      isSensitiveDataHidden,
    } : undefined,
    true,
  );

  const handleClick = useLastCallback(() => {
    if (!rendered) return;

    const operationId = rendered.operation.id;
    openPerpsOperation({ operationId });
    // A step waiting for the user opens its confirmation, as the banner's action does
    if (rendered.feedback.phase === 'authorize') preparePerpsWithdrawal({ operationId });
  });

  if (!rendered) return undefined;

  const lines = getLines(lang, rendered, currency);
  if (!lines) return undefined;

  const { uncertainStep: shownUncertainStep, feedback: { phase } } = rendered;
  const isAuthorize = phase === 'authorize';
  // What went through shows the token it was about, as the toast after the confirmation does
  const doneToken = phase === 'done' ? getDoneToken(rendered) : undefined;

  return (
    <Toast
      isOpen={isOpen && !isHiddenByOthers}
      canOpenDetails
      isProblem={phase !== 'done'}
      isPersistent
      icon={doneToken ? undefined : ICONS[shownUncertainStep || isAuthorize ? 'needsAction' : phase]}
      iconContent={doneToken && <TokenIcon token={doneToken} iconClassName={styles.toastToken} />}
      message={lines.message}
      description={lines.description}
      onClick={handleClick}
    />
  );
}

export default memo(withGlobal((global): StateProps => {
  const feedback = selectPerpsToastFeedback(global);
  const account = selectCurrentAccountState(global);
  const operation = feedback && account?.perpsOperations?.[feedback.operationId];
  const asset = operation && selectPerpsMarketAsset(global, operation.assetId);
  const fill = operation?.kind === 'close' && feedback?.phase === 'done'
    ? findPerpsOperationFill(operation, account?.perps?.history?.fills) : undefined;
  const isFeedbackHidden = Boolean(global.perps.feedback && !feedback);
  const { isSensitiveDataHidden } = global.settings;
  const stoppedWithdrawal = operation && getPerpsStoppedProceedsWithdrawal(operation, account?.operations);

  return {
    feedback,
    profitLoss: isSensitiveDataHidden ? undefined : fill?.netPnl ?? fill?.closedPnl,
    // A stopped withdrawal of proceeds names only what it tried to send, which may be unknown
    withdrawalAmount: isSensitiveDataHidden ? undefined : stoppedWithdrawal
      ? stoppedWithdrawal.amount
      : operation?.balanceWithdrawal?.amount ?? operation?.withdrawalAmount,
    isWithdrawalStopped: Boolean(stoppedWithdrawal),
    uncertainStep: operation && getPerpsUncertainStep(operation, account?.operations),
    operation,
    quote: feedback && account?.perpsReceipts?.[feedback.operationId]?.quote,
    asset,
    symbol: asset?.symbol,
    currency: selectPerpsCurrency(global),
    isSensitiveDataHidden,
    isHiddenByOthers: isFeedbackHidden || Boolean(global.successToast),
  };
})(OperationToast));

// A withdrawal brings USDC to the wallet, and an order trades the market's asset
function getDoneToken({ operation, asset }: ShownToast) {
  if (operation.kind === 'withdraw') return ARBITRUM_USDC_MAINNET;

  return asset && buildPerpsToken(asset);
}

/**
 * The toast's two lines, as the toast after the confirmation has them: what happened, and what it was about. When a
 * filled close or reduce fails, it is the withdrawal of the USDC to the wallet that failed.
 */
function getLines(
  lang: LangFn,
  {
    feedback: { phase }, operation, quote, symbol, profitLoss, withdrawalAmount, isWithdrawalStopped, uncertainStep,
    isSensitiveDataHidden,
  }: ShownToast,
  currency: PerpsCurrency,
): { message: string; description?: string } | undefined {
  if (operation.kind === 'leverage' || isPerpsMarginChange(operation.kind)) return undefined;
  // A step waiting for the user names the order as its banner does
  if (phase === 'authorize') {
    return {
      message: operation.kind !== 'withdraw' && symbol && quote
        ? formatOrderInProgressTitle(lang, operation.kind, symbol, quote.leverage, quote.side)
        : getOperationBannerTitle(lang, operation, symbol),
      description: lang('$operation_step_authorize'),
    };
  }
  // What may have gone through reads as it did while it ran, as its banner does
  if (uncertainStep) {
    return {
      message: getUncertainOperationTitle(lang, operation, uncertainStep, {
        quote,
        symbol,
        isSensitiveDataHidden,
        // Hidden amounts leave it unknown here, so it names none
        stoppedWithdrawal: isWithdrawalStopped ? { amount: withdrawalAmount } : undefined,
      }),
      description: lang(getPerpsUncertainHintKey(uncertainStep)),
    };
  }

  const label = quote && formatPositionLabel(
    lang, symbol ?? getPerpsAssetIdSymbol(operation.assetId), quote.leverage, quote.side,
  );
  if (operation.kind === 'withdraw' || (phase === 'failed' && (isWithdrawalStopped || isPerpsTradeFilled(operation)))) {
    if (phase === 'failed') {
      return {
        message: getWithdrawalFailedTitle(lang, withdrawalAmount),
        description: label ?? lang('Futures Withdrawal'),
      };
    }
    const amount = isSensitiveDataHidden
      ? SENSITIVE_DATA_MASK
      : isPerpsNumber(withdrawalAmount) ? formatPerpsUsdc(withdrawalAmount) : lang('Futures Withdrawal');
    return { message: lang('PerpsWithdrawalCompleted'), description: amount };
  }
  if (!quote || !label) return undefined;

  if (phase === 'failed') return { message: lang(FAILED_TITLES[operation.kind]), description: label };

  // A close filled in part left the position open, so it says it closed in part, as its banner does, as on iOS and
  // Android
  const isPartialClose = isPerpsPartialClose(operation);

  return {
    message: lang(isPartialClose ? 'Position Partially Closed' : PERPS_DONE_TITLES[operation.kind]),
    description: formatPerpsOrderDetail(
      lang, label, formatPerpsOrderAmount(quote, currency, isSensitiveDataHidden, profitLoss, isPartialClose),
    ),
  };
}
