import React, { memo, useEffect, useMemo } from '../../../lib/teact/teact';
import { getActions, withGlobal } from '../../../global';

import type { ApiPerpsLiveContext, ApiPerpsMarketAsset, ApiPerpsOperation } from '../../../api/types';
import type { PerpsCurrency, PerpsTradeState, PerpsTradeStep } from '../../../global/types';
import { SwapState } from '../../../global/types';

import { getIsPerpsAccountDisabled } from '../../../global/helpers/perps';
import { selectCurrentAccountState, selectPerpsCurrency, selectPerpsMarketAsset } from '../../../global/selectors';
import buildClassName from '../../../util/buildClassName';
import resolveSlideTransitionName from '../../../util/resolveSlideTransitionName';
import { getPerpsOpenPreview } from '../../../api/common/perpsPresentation';
import buildPerpsSuccessToast from '../helpers/buildPerpsSuccessToast';

import useCurrentOrPrev from '../../../hooks/useCurrentOrPrev';
import useFlag from '../../../hooks/useFlag';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';
import useModalTransitionKeys from '../../../hooks/useModalTransitionKeys';
import usePrevious from '../../../hooks/usePrevious';
import useTimeout from '../../../hooks/useTimeout';
import usePerpsLiveAsset from '../hooks/usePerpsLiveAsset';

import AccountSwitcherSlide from '../../common/AccountSwitcherSlide';
import Modal from '../../ui/Modal';
import Transition from '../../ui/Transition';
import BalanceDeposit from './BalanceDeposit';
import BalanceDepositMfa from './BalanceDepositMfa';
import BalanceDepositReview from './BalanceDepositReview';
import BalanceWithdrawal from './BalanceWithdrawal';
import OperationStatus from './OperationStatus';
import TradeForm from './TradeForm';
import TradePassword from './TradePassword';
import TradeReceipt from './TradeReceipt';
import TradeReview from './TradeReview';
import Withdrawal from './Withdrawal';

import modalStyles from '../../ui/Modal.module.scss';
import styles from './TradeModal.module.scss';

interface StateProps {
  trade?: PerpsTradeState;
  slippage?: number;
  catalogueAsset?: ApiPerpsMarketAsset;
  /** The live data the price stream has for the market */
  liveContext?: ApiPerpsLiveContext;
  currency: PerpsCurrency;
  isFundingModalOpen: boolean;
  operations?: Record<string, ApiPerpsOperation>;
  isSensitiveDataHidden?: true;
}

// Later steps get larger keys, so the slide transition plays forward as the trade goes on
const enum Slide {
  Form,
  SelectAccount,
  Review,
  BalanceDeposit,
  BalanceDepositReview,
  Status,
  Withdrawal,
  BalanceWithdrawal,
  Password,
  BalanceDepositMfa,
}

// The receipt opens in a modal of its own, so the trade modal keeps its last slide while it closes
const SLIDE_BY_STEP: Record<PerpsTradeStep, Slide> = {
  form: Slide.Form,
  selectAccount: Slide.SelectAccount,
  review: Slide.Review,
  password: Slide.Password,
  // The password screen stays while the order is sent and while the receipt shows in its own modal
  progress: Slide.Password,
  receipt: Slide.Password,
  status: Slide.Status,
  withdrawal: Slide.Withdrawal,
  withdrawalPassword: Slide.Password,
  balanceWithdrawal: Slide.BalanceWithdrawal,
  balanceWithdrawalPassword: Slide.Password,
  balanceDeposit: Slide.BalanceDeposit,
  balanceDepositReview: Slide.BalanceDepositReview,
  balanceDepositPassword: Slide.Password,
  balanceDepositMfa: Slide.BalanceDepositMfa,
};

// By then the veil of the success toast covers the password screen
const CLOSE_UNDER_VEIL_DELAY = 150;

function TradeModal({
  trade, slippage, catalogueAsset, liveContext, currency, isFundingModalOpen, operations, isSensitiveDataHidden,
}: StateProps) {
  const {
    cancelPerpsTrade, setPerpsTradeStep, switchPerpsTradeAccount, showSuccessToast,
  } = getActions();
  const lang = useLang();
  const asset = usePerpsLiveAsset(catalogueAsset, liveContext);

  const handleAccountSelect = useLastCallback((accountId: string) => {
    switchPerpsTradeAccount({ accountId });
  });

  const handleAccountSelectBack = useLastCallback(() => {
    setPerpsTradeStep({ step: 'form' });
  });

  const displayTrade = useMemo(() => {
    if (!asset || trade?.kind !== 'open' || (trade.step !== 'form' && trade.step !== 'review') || trade.quote) {
      return trade;
    }

    // Reprice the live position size using the USDC proceeds of the validated swap.
    const amount = trade.preview?.swapDeposit?.amountOut ?? trade.amount;
    const preview = getPerpsOpenPreview(asset, { ...trade, amount }, slippage);
    if (preview && trade.preview) {
      preview.openPayment = trade.preview.openPayment;
      if (trade.preview.funding !== 'balance') preview.paymentAmount = trade.preview.paymentAmount;
      preview.estimatedNetworkFeeEth = trade.preview.estimatedNetworkFeeEth;
      preview.estimatedNetworkFeeUsd = trade.preview.estimatedNetworkFeeUsd;
      preview.estimatedNetworkFeeUsdc = trade.preview.estimatedNetworkFeeUsdc;
      preview.originNetworkFee = trade.preview.originNetworkFee;
      preview.networkFeeLimit = trade.preview.networkFeeLimit;
      preview.swapDeposit = trade.preview.swapDeposit;
      preview.route = trade.preview.route;
      preview.spendBudget = trade.preview.spendBudget;
    }
    return { ...trade, preview };
  }, [asset, trade, slippage]);

  // Closing modals keep showing the trade they were opened for
  const renderedTrade = useCurrentOrPrev(displayTrade, true);
  const renderedAsset = useCurrentOrPrev(asset, true);
  // The purchase of a missing token covers the form, and the form comes back with the same values afterwards. A
  // balance withdrawal and a close open only after their first quote arrives. Until then, the button that started
  // them shows a spinner.
  const prevTrade = usePrevious(trade);
  // The success toast draws from the password screen, so the modal stays open until the toast's veil covers it
  const sentOperation = !trade && prevTrade?.step === 'progress' && prevTrade.operationId
    && prevTrade.withdrawalAmount === undefined && (prevTrade.quote || prevTrade.balanceWithdrawal)
    ? operations?.[prevTrade.operationId] : undefined;
  const isHandedOver = sentOperation && sentOperation.stage !== 'preparing'
    && sentOperation.state !== 'failed' && sentOperation.state !== 'unknown';
  const [isClosingUnderVeil, markClosingUnderVeil, unmarkClosingUnderVeil] = useFlag();
  useTimeout(unmarkClosingUnderVeil, isClosingUnderVeil ? CLOSE_UNDER_VEIL_DELAY : undefined);
  const isOpen = (Boolean(trade && trade.step !== 'receipt' && trade.step !== 'status')
    && !(trade?.step === 'balanceWithdrawal' && !trade.balanceWithdrawal)
    && !(trade?.kind === 'close' && !trade.quote)
    && !isFundingModalOpen) || isHandedOver || isClosingUnderVeil;
  const isReceiptOpen = trade?.step === 'receipt';
  const receiptTrade = useCurrentOrPrev(isReceiptOpen ? trade : undefined, true);
  const isStatusOpen = trade?.step === 'status';
  const statusTrade = useCurrentOrPrev(isStatusOpen ? trade : undefined, true);
  const { renderingKey } = useModalTransitionKeys(
    renderedTrade ? SLIDE_BY_STEP[renderedTrade.step] : Slide.Form, isOpen,
  );

  useEffect(() => {
    if (!isHandedOver || !prevTrade) return;

    markClosingUnderVeil();
    showSuccessToast(
      buildPerpsSuccessToast(lang, prevTrade, sentOperation, renderedAsset, currency, isSensitiveDataHidden),
    );
  }, [isHandedOver, prevTrade, sentOperation, lang, renderedAsset, currency, isSensitiveDataHidden, showSuccessToast]);

  function renderContent(isActive: boolean, _: boolean, currentKey: Slide) {
    switch (currentKey) {
      case Slide.Form:
        return <TradeForm isActive={isOpen && isActive} trade={renderedTrade!} asset={renderedAsset} />;
      case Slide.SelectAccount:
        return (
          <AccountSwitcherSlide
            isActive={isActive}
            getIsAccountDisabled={getIsPerpsAccountDisabled}
            onAccountSelect={handleAccountSelect}
            onBack={handleAccountSelectBack}
            onClose={cancelPerpsTrade}
          />
        );
      case Slide.Review:
        return <TradeReview isActive={isOpen && isActive} trade={renderedTrade!} asset={renderedAsset} />;
      case Slide.Password:
        return (
          <TradePassword
            isActive={isOpen && isActive}
            trade={renderedTrade!}
            asset={renderedAsset}
            currency={currency}
          />
        );
      case Slide.Status:
        return <OperationStatus trade={renderedTrade!} asset={renderedAsset} />;
      case Slide.Withdrawal:
        return <Withdrawal isActive={isActive} trade={renderedTrade!} />;
      case Slide.BalanceWithdrawal:
        return <BalanceWithdrawal isActive={isActive} trade={renderedTrade!} currency={currency} />;
      case Slide.BalanceDeposit:
        // A slide that leaves during the next trade keeps no deposit to show
        return renderedTrade?.balanceDeposit && (
          <BalanceDeposit isActive={isOpen && isActive} trade={renderedTrade} />
        );
      case Slide.BalanceDepositReview:
        return renderedTrade?.balanceDeposit?.quote && (
          <BalanceDepositReview isActive={isOpen && isActive} trade={renderedTrade} />
        );
      case Slide.BalanceDepositMfa:
        return <BalanceDepositMfa isActive={isOpen && isActive} trade={renderedTrade!} />;
    }
  }

  return (
    <>
      <Modal isOpen={isOpen} dialogClassName={styles.dialog} onClose={cancelPerpsTrade}>
        <Transition
          name={resolveSlideTransitionName()}
          className={buildClassName(modalStyles.transition, 'custom-scroll')}
          slideClassName={modalStyles.transitionSlide}
          activeKey={renderingKey}
        >
          {renderContent}
        </Transition>
      </Modal>
      <Modal isOpen={isReceiptOpen} dialogClassName={styles.receiptDialog} onClose={cancelPerpsTrade}>
        {receiptTrade && <TradeReceipt trade={receiptTrade} asset={renderedAsset} />}
      </Modal>
      <Modal isOpen={isStatusOpen} dialogClassName={styles.receiptDialog} onClose={cancelPerpsTrade}>
        {statusTrade && <OperationStatus trade={statusTrade} asset={renderedAsset} />}
      </Modal>
    </>
  );
}

export default memo(withGlobal((global): StateProps => {
  const { trade } = global.perps;

  return {
    trade,
    slippage: global.perps.slippage,
    catalogueAsset: trade && selectPerpsMarketAsset(global, trade.assetId),
    liveContext: trade && global.perps.liveContextById?.[trade.assetId],
    currency: selectPerpsCurrency(global),
    isFundingModalOpen: global.currentSwap.state !== SwapState.None
      || Boolean(global.isReceiveModalOpen || global.onRampWidgetModal),
    operations: selectCurrentAccountState(global)?.perpsOperations,
    isSensitiveDataHidden: global.settings.isSensitiveDataHidden,
  };
})(TradeModal));
