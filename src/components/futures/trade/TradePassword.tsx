import React, { memo } from '../../../lib/teact/teact';
import { getActions } from '../../../global';

import type { ApiPerpsMarketAsset } from '../../../api/types';
import type { PerpsCurrency, PerpsTradeState } from '../../../global/types';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import { getDoesUsePinPad } from '../../../util/biometrics';
import { formatBalanceDepositCredit } from '../helpers/balanceDeposit';

import useHistoryBack from '../../../hooks/useHistoryBack';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

import ModalHeader from '../../ui/ModalHeader';
import PasswordForm from '../../ui/PasswordForm';
import PerpsConfirmationHeader from './PerpsConfirmationHeader';
import TradeSummary from './TradeSummary';
import WithdrawalConfirmationHeader from './WithdrawalConfirmationHeader';

import styles from './TradeModal.module.scss';

interface OwnProps {
  isActive: boolean;
  trade: PerpsTradeState;
  asset?: ApiPerpsMarketAsset;
  currency: PerpsCurrency;
}

// The secret reads of a swap (the backend auth token, the signature and the submit) and those of the order it pays for
const ROUTE_ORDER_AUTH_USAGES = 3 + 5;

function TradePassword({
  isActive, trade, asset, currency,
}: OwnProps) {
  const {
    submitPerpsTrade, submitFuturesRouteOrder, submitPerpsWithdrawal, submitPerpsBalanceWithdrawal,
    submitPerpsBalanceDeposit, setPerpsTradeStep, cancelPerpsTrade,
  } = getActions();
  const lang = useLang();

  const {
    step, quote, operationId, withdrawalAmount, balanceWithdrawal, balanceDeposit, isPreparing,
  } = trade;
  const isSending = step === 'progress';
  const isWithdrawal = step === 'withdrawalPassword' || (isSending && withdrawalAmount !== undefined);
  const isBalanceWithdrawal = step === 'balanceWithdrawalPassword'
    || (isSending && !quote && Boolean(balanceWithdrawal));
  const isBalanceDeposit = Boolean(balanceDeposit);
  const isBackable = isBalanceWithdrawal || isBalanceDeposit;
  const titleKey = 'Confirm';
  const title = lang(titleKey);

  const isRouteOrder = Boolean(quote?.route);
  // A swap signs for history and the transfer alongside the exchange action. A capped open allows one retry. An open
  // paid through a route also reads the secret as a swap does, before its order.
  const extraAuthUsages = isRouteOrder ? ROUTE_ORDER_AUTH_USAGES - 1
    : quote?.spendBudget && quote.networkFeeLimit ? (quote.swapDeposit ? 4 : 1)
      : quote?.swapDeposit ? 2 : undefined;

  const handleAuthorize = useLastCallback((enclaveToken: string) => {
    if (isWithdrawal) {
      submitPerpsWithdrawal({ operationId: operationId!, enclaveToken });
    } else if (isBalanceWithdrawal) {
      submitPerpsBalanceWithdrawal({ enclaveToken });
    } else if (isRouteOrder) {
      submitFuturesRouteOrder({ enclaveToken, quoteId: quote?.id });
    } else {
      submitPerpsTrade({ enclaveToken, quoteId: quote?.id });
    }
  });

  // Keep the quote ID of this keyed password form even if a later render shows another deposit.
  function handleDepositAuthorize(enclaveToken: string) {
    const quoteId = balanceDeposit?.quote?.id;
    if (!quoteId) return false;

    submitPerpsBalanceDeposit({ enclaveToken, quoteId });
    return undefined;
  }

  const handleBack = useLastCallback(() => {
    setPerpsTradeStep({ step: getPreviousStep() });
  });

  useHistoryBack({ isActive, onBack: handleBack });

  function getPreviousStep() {
    if (isWithdrawal) return 'withdrawal';
    if (isBalanceWithdrawal) return 'balanceWithdrawal';
    if (isBalanceDeposit) return 'balanceDepositReview';

    return 'review';
  }

  function renderSummary() {
    if (balanceDeposit?.quote) {
      return (
        <TradeSummary
          className={styles.authSummary}
          token={ARBITRUM_USDC_MAINNET}
          amount={balanceDeposit.quote.receiveAmount}
          formatAmount={formatBalanceDepositCredit}
          caption={lang('PerpsToFuturesBalance')}
        />
      );
    }

    if (isBalanceWithdrawal || isWithdrawal) {
      const amount = isBalanceWithdrawal ? balanceWithdrawal?.receiveAmount : withdrawalAmount;

      return amount && (
        <WithdrawalConfirmationHeader
          amount={amount}
          currency={isBalanceWithdrawal ? currency : undefined}
          accountId={trade.accountId}
          releasedOperationId={isWithdrawal ? operationId : undefined}
        />
      );
    }

    return quote && quote.kind !== 'unchanged' && (
      <PerpsConfirmationHeader quote={{ ...quote, kind: quote.kind }} asset={asset} currency={currency} />
    );
  }

  return (
    <>
      {!getDoesUsePinPad() && (
        <ModalHeader
          title={title}
          onClose={cancelPerpsTrade}
          onBackButtonClick={isBackable ? handleBack : undefined}
        />
      )}
      {/* Every order and withdrawal needs a fresh password or biometrics, as on iOS */}
      <PasswordForm
        key={balanceDeposit?.quote?.id ?? quote?.id ?? trade.id}
        isActive={isActive}
        isLoading={isSending || ((isBalanceDeposit || isRouteOrder) && isPreparing)}
        noAutoConfirm
        extraAuthUsages={extraAuthUsages}
        operationTitle={titleKey}
        submitLabel={title}
        cancelLabel={lang('Back')}
        onAuthorize={isBalanceDeposit ? handleDepositAuthorize : handleAuthorize}
        onCancel={handleBack}
      >
        {renderSummary()}
      </PasswordForm>
    </>
  );
}

export default memo(TradePassword);
