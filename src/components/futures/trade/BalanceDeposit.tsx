import React, { memo, useEffect, useMemo } from '../../../lib/teact/teact';
import { getActions, withGlobal } from '../../../global';

import type {
  ApiBalanceByTokenId, ApiBaseCurrency, ApiChain, ApiCurrencyRates, ApiPerpsDepositAsset, ApiTokenWithPrice,
} from '../../../api/types';
import type { PerpsTradeState } from '../../../global/types';
import type { TokenType } from '../../../util/tokenSearch';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import { hasPerpsAmount } from '../../../global/helpers/perps';
import { selectCurrentAccount, selectCurrentAccountState } from '../../../global/selectors';
import buildClassName from '../../../util/buildClassName';
import { formatNumber } from '../../../util/formatNumber';
import resolveSlideTransitionName from '../../../util/resolveSlideTransitionName';
import { isPerpsRouteDepositAsset, toPerpsDepositPaymentAsset } from '../../../api/common/perps';
import { getBalanceDepositRecipient } from '../helpers/balanceDeposit';
import { formatPerpsDepositEstimate } from '../helpers/formatPerps';
import { buildPickerTokens } from '../helpers/perpsFundingTokens';

import useFlag from '../../../hooks/useFlag';
import useHistoryBack from '../../../hooks/useHistoryBack';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

import TokenSelector from '../../common/TokenSelector';
import TradeAmountInput from '../../swap/TradeAmountInput';
import TradeCounterRow from '../../swap/TradeCounterRow';
import Button from '../../ui/Button';
import ModalFooter from '../../ui/ModalFooter';
import ModalHeader from '../../ui/ModalHeader';
import Transition from '../../ui/Transition';
import DetailRow from '../DetailRow';
import ErrorText from './ErrorText';

import tradeStyles from '../../swap/TokenTrade.module.scss';
import modalStyles from '../../ui/Modal.module.scss';
import styles from './TradeModal.module.scss';

interface OwnProps {
  isActive: boolean;
  trade: PerpsTradeState;
}

interface StateProps {
  depositAssets?: ApiPerpsDepositAsset[];
  balancesByTokenId?: ApiBalanceByTokenId;
  availableChains?: Partial<Record<ApiChain, unknown>>;
  recipient?: string;
  tokensByTokenId: Record<string, ApiTokenWithPrice>;
  baseCurrency: ApiBaseCurrency;
  currencyRates: ApiCurrencyRates;
}

const enum Slide {
  Form,
  Tokens,
}

const QUOTE_DEBOUNCE_MS = 300;

/** The amount the Futures balance gets, the wallet asset that pays for it and the estimate of that payment */
function BalanceDeposit({
  isActive, trade, depositAssets, balancesByTokenId, availableChains, tokensByTokenId, baseCurrency,
  currencyRates, recipient,
}: OwnProps & StateProps) {
  const {
    setPerpsBalanceDeposit, loadPerpsBalanceDepositQuote, confirmPerpsBalanceDeposit, setPerpsTradeStep,
    cancelPerpsTrade,
  } = getActions();
  const lang = useLang();
  const [isPickerOpen, openPicker, closePicker] = useFlag();

  const {
    amount, isPreparing, error, errorDetails,
  } = trade;
  const { asset, quote } = trade.balanceDeposit!;
  // A token that pays through a route pays only for an open: the balance takes what a deposit takes
  const tokens = useMemo(
    () => buildPickerTokens(
      depositAssets?.filter((item) => !isPerpsRouteDepositAsset(item)),
      balancesByTokenId, availableChains, tokensByTokenId, baseCurrency, currencyRates,
    ),
    [depositAssets, balancesByTokenId, availableChains, tokensByTokenId, baseCurrency, currencyRates],
  );
  const selected = tokens.find(({ tokenId }) => tokenId === asset.tokenId);
  const hasAmount = hasPerpsAmount(amount);
  const canPickToken = tokens.length > 1 || !selected;
  const isBridge = asset.tokenId === ARBITRUM_USDC_MAINNET.tokenId;
  const isPaymentInvalid = error === 'PerpsReviewChanged' || error === 'PerpsQuoteExpired';
  const shouldQuote = isBridge && isActive && !isPickerOpen && hasAmount && !quote && !error;

  useEffect(() => {
    if (!shouldQuote) return undefined;

    const timeout = window.setTimeout(loadPerpsBalanceDepositQuote, QUOTE_DEBOUNCE_MS);
    return () => window.clearTimeout(timeout);
  }, [shouldQuote, amount, asset.tokenId, loadPerpsBalanceDepositQuote]);

  const handleAmountChange = useLastCallback((value?: string) => {
    setPerpsBalanceDeposit({ amount: value ?? '' });
  });

  useHistoryBack({ isActive: isActive && !isPickerOpen, onBack: cancelPerpsTrade });

  const handleTokenSelect = useLastCallback(({ tokenId }: TokenType) => {
    const token = tokens.find((item) => item.tokenId === tokenId);
    if (!token) return;

    setPerpsBalanceDeposit({ asset: toPerpsDepositPaymentAsset(token) });
  });

  const handleClear = useLastCallback(() => {
    handleAmountChange();
  });

  const handleSubmit = useLastCallback(() => {
    if (isPreparing) return;

    // The bridge retries its estimate. A conversion only requests a firm quote on Continue.
    if (error && isBridge) {
      setPerpsTradeStep({ step: 'balanceDeposit' });
      return;
    }

    confirmPerpsBalanceDeposit();
  });

  const depositAsset = !isBridge && depositAssets?.find((item) => item.tokenId === asset.tokenId);
  const paymentAmount = depositAsset ? formatPerpsDepositEstimate(amount, depositAsset)
    : quote && formatNumber(quote.source.amount, asset.decimals, true);

  function renderForm() {
    return (
      <>
        <ModalHeader title={lang('PerpsDeposit')} onClose={cancelPerpsTrade} />
        <div className={buildClassName(modalStyles.transitionContent, styles.content)}>
          <div className={tradeStyles.amountBlock}>
            <span className={tradeStyles.valueChip}>{lang('You Receive')}</span>
            <TradeAmountInput
              id="perps-trade-amount"
              suffix={ARBITRUM_USDC_MAINNET.symbol}
              decimals={ARBITRUM_USDC_MAINNET.decimals}
              value={amount}
              onChange={handleAmountChange}
              onPressEnter={handleSubmit}
              onClear={handleClear}
            />
          </div>
          <TradeCounterRow
            token={selected}
            label={lang('You Pay')}
            amount={paymentAmount}
            symbol={asset.symbol}
            hasCaret={canPickToken}
            onClick={!isPreparing && canPickToken ? openPicker : undefined}
          />
          <div className={styles.card}>
            <DetailRow label={lang('PerpsBalance')} value={getBalanceDepositRecipient(quote?.address ?? recipient)} />
          </div>
          {isPaymentInvalid ? (
            <p className={styles.errorText}>{lang('PerpsBalanceDepositInvalid')}</p>
          ) : error && <ErrorText error={error} details={errorDetails} />}
          <ModalFooter>
            <Button
              isPrimary
              isDisabled={!selected || !hasAmount}
              isLoading={isPreparing || (isBridge && Boolean(selected) && hasAmount && !quote && !error)}
              className={modalStyles.buttonFullWidth}
              onClick={handleSubmit}
            >
              {error ? lang('Retry') : lang('Continue')}
            </Button>
          </ModalFooter>
        </div>
      </>
    );
  }

  function renderSlide(isSlideActive: boolean, _: boolean, currentKey: Slide) {
    if (currentKey === Slide.Tokens) {
      return (
        <TokenSelector
          isActive={isActive && isSlideActive}
          tradeDirection="buy"
          accountTokens={tokens}
          onTokenSelect={handleTokenSelect}
          onBack={closePicker}
          onClose={cancelPerpsTrade}
        />
      );
    }

    return renderForm();
  }

  return (
    <Transition
      name={resolveSlideTransitionName()}
      slideClassName={modalStyles.transitionSlide}
      activeKey={isPickerOpen ? Slide.Tokens : Slide.Form}
    >
      {renderSlide}
    </Transition>
  );
}

export default memo(withGlobal<OwnProps>((global): StateProps => ({
  depositAssets: global.perps.depositAssets,
  balancesByTokenId: selectCurrentAccountState(global)?.balances?.byTokenId,
  availableChains: selectCurrentAccount(global)?.byChain,
  recipient: selectCurrentAccount(global)?.byChain.arbitrum?.address,
  tokensByTokenId: global.tokenInfo.byTokenId,
  baseCurrency: global.settings.baseCurrency,
  currencyRates: global.currencyRates,
}))(BalanceDeposit));
