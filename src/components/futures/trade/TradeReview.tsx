import React, { memo, useRef } from '../../../lib/teact/teact';
import { getActions, withGlobal } from '../../../global';

import type { ApiPerpsMarketAsset, ApiPerpsQuote } from '../../../api/types';
import type { PerpsCurrency, PerpsTradeState } from '../../../global/types';
import type { DropdownItem } from '../../ui/Dropdown';

import { Big } from '../../../lib/big.js';
import {
  getDoesPerpsOperationNeedRiskDisclosure, isPerpsNumber,
} from '../../../global/helpers/perps';
import {
  isPerpsTradeDisabledBy, selectAreProviderTermsAccepted, selectPerpsCurrency, selectPerpsTradeBlockReason,
} from '../../../global/selectors';
import buildClassName from '../../../util/buildClassName';
import { formatCurrency, formatCurrencyExact, MISSING_VALUE } from '../../../util/formatNumber';
import { vibrate } from '../../../util/haptics';
import { animateFadeIn, animateHeightReveal, animateShift } from '../../../util/layoutChangeAnimation';
import { toNativeDigits } from '../../../util/nativeDigits';
import { isolateLtr } from '../../../util/stringFormat';
import { isPerpsMarginChange, isPerpsSwapFunding, PERPS_SLIPPAGE_OPTIONS } from '../../../api/common/perps';
import {
  getPerpsOpenBudgetBreakdown, getPerpsPaymentAmount, normalizePerpsSlippage,
} from '../../../api/common/perpsPresentation';
import {
  formatPerpsAssetValue,
  formatPerpsMoneyRounded,
  formatPerpsNetworkFee,
  formatPerpsPrice,
  formatPerpsSlippage,
  formatPerpsTokenEstimate,
  formatPerpsUsdc,
  formatPerpsUsdcRounded,
  getOperationTitle,
  getPerpsErrorText,
  getPerpsInvestedHint,
} from '../helpers/formatPerps';

import useEffectWithPrevDeps from '../../../hooks/useEffectWithPrevDeps';
import useFlag from '../../../hooks/useFlag';
import useHeightChange from '../../../hooks/useHeightChange';
import useHistoryBack from '../../../hooks/useHistoryBack';
import useInterval from '../../../hooks/useInterval';
import useIsMotionDisabled from '../../../hooks/useIsMotionDisabled';
import useIsPageVisible from '../../../hooks/useIsPageVisible';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';
import useTimeout from '../../../hooks/useTimeout';

import StatusRow from '../../common/StatusRow';
import Button from '../../ui/Button';
import Checkbox from '../../ui/Checkbox';
import Dropdown from '../../ui/Dropdown';
import ModalFooter from '../../ui/ModalFooter';
import ModalHeader from '../../ui/ModalHeader';
import Spinner from '../../ui/Spinner';
import WarningMessage from '../../ui/WarningMessage';
import DetailRow from '../DetailRow';
import RiskDisclosureSheet from '../RiskDisclosureSheet';
import ErrorText from './ErrorText';
import { MarginTopUpDetails } from './MarginTopUp';
import PositionSummary from './PositionSummary';
import RemainingCollateral from './RemainingCollateral';

import modalStyles from '../../ui/Modal.module.scss';
import styles from './TradeModal.module.scss';

import liquidationWarningUrl from '../../../assets/futures/liquidationWarning.svg';

// A timer may fire a moment before the quote expires, and the refresh accepts only an expired quote
const QUOTE_REFRESH_MARGIN = 250; // ms
const OPEN_REVIEW_MARKET_INTERVAL = 3_000;

const SLIPPAGE_ITEMS: DropdownItem[] = PERPS_SLIPPAGE_OPTIONS.map((slippage) => ({
  value: String(slippage),
  name: formatPerpsSlippage(slippage),
}));

interface OwnProps {
  isActive: boolean;
  trade: PerpsTradeState;
  asset?: ApiPerpsMarketAsset;
}

interface StateProps {
  tradeBlockReason?: string;
  animationLevel: number;
  areRisksAccepted: boolean;
  currency: PerpsCurrency;
  slippage?: number;
}

function TradeReview({
  isActive, trade, asset, tradeBlockReason, animationLevel, areRisksAccepted, currency, slippage,
}: OwnProps & StateProps) {
  const {
    setPerpsTradeStep, cancelPerpsTrade, confirmPerpsTrade, preparePerpsTrade, pausePerpsReviewRefresh,
    acceptProviderTerms, setPerpsSlippage,
  } = getActions();
  const lang = useLang();
  const [isRiskDisclosureOpen, openRiskDisclosure, closeRiskDisclosure] = useFlag();
  const headerRef = useRef<HTMLDivElement>();
  // The quote on screen when the risks opened, which their acceptance confirms
  const disclosedQuoteIdRef = useRef<string>();
  const detailsRef = useRef<HTMLDivElement>();
  const isPageVisible = useIsPageVisible();
  const isMotionDisabled = useIsMotionDisabled(animationLevel);

  const {
    kind, quote, isPreparing, reviewNotice, error, errorDetails,
  } = trade;
  // Only a prepared quote can be refreshed or confirmed. The local preview just fills the rows during preparation.
  const displayQuote = quote ?? (kind === 'open' ? trade.preview : undefined);
  const isPreview = !quote && Boolean(displayQuote);
  const quoteId = quote?.id;
  const symbol = asset?.symbol ?? '';
  // A close starts on this screen, so it has nothing to go back to
  const isClose = kind === 'close';
  // A market that stops trading while the screen is open disables the button, so the screen names the reason
  const isBlocked = isPerpsTradeDisabledBy(tradeBlockReason);
  const shownError = error || (isBlocked ? tradeBlockReason : undefined);
  const hasPositionChanged = error === 'PerpsPositionChanged' || error === 'PerpsPositionExists';
  const hasReviewNotice = hasPositionChanged || Boolean(reviewNotice);
  // A failed refresh or order leaves the screen without a price to confirm, so the button asks for a new one
  const isAmountTooSmall = kind === 'open' && (error === 'PerpsAmountTooSmall' || error === 'PerpsOrderTooSmall');
  const canRetry = Boolean(error) && !isAmountTooSmall && !hasPositionChanged && !isBlocked;
  const canConfirm = Boolean(quote?.id) && !error && !isBlocked && !isPreparing;
  const canRefresh = isActive && isPageVisible && trade.step === 'review' && Boolean(quote)
    && !isPreparing && !shownError && !isRiskDisclosureOpen;

  function refreshQuote() {
    if (canRefresh && quote) preparePerpsTrade({ tradeId: trade.id, quoteId: quote.id });
  }
  const isLiveOpen = kind === 'open' && Boolean(displayQuote?.spendBudget);
  const marketPrice = asset?.context?.midPx ?? asset?.context?.markPx;
  const lastMarketPrice = useRef(marketPrice);
  // The ticker signals a move; the price and size shown together come from the executable order-book quote.
  useInterval(() => {
    if (marketPrice === lastMarketPrice.current) return;
    lastMarketPrice.current = marketPrice;
    refreshQuote();
  }, canRefresh && isLiveOpen ? OPEN_REVIEW_MARKET_INTERVAL : undefined, true);
  // Depth, exchange rates and fees can change even while the ticker is quiet.
  useInterval(refreshQuote, canRefresh && isLiveOpen ? 15_000 : undefined, true);
  useTimeout(refreshQuote, canRefresh ? Math.max(0, quote.expiresAt - Date.now()) + QUOTE_REFRESH_MARGIN : undefined,
    [trade.id, quoteId]);

  useEffectWithPrevDeps(([previousQuoteId]) => {
    if (!isActive || isLiveOpen || isMotionDisabled || !previousQuoteId || !quoteId || quoteId === previousQuoteId) {
      return;
    }

    animateFadeIn(headerRef.current!);
    if (detailsRef.current) animateFadeIn(detailsRef.current);
  }, [quoteId, isActive, isMotionDisabled, isLiveOpen]);

  const handleHeaderHeightChange = useLastCallback((previousHeight: number, height: number) => {
    if (!isActive || trade.step !== 'review' || isMotionDisabled || !hasReviewNotice || !detailsRef.current) return;

    animateHeightReveal(headerRef.current!, previousHeight, height);
    animateShift(detailsRef.current, 0, previousHeight - height);
  });

  useHeightChange(headerRef, handleHeaderHeightChange);

  const handleBack = useLastCallback(() => {
    if (isClose) {
      cancelPerpsTrade();
    } else {
      setPerpsTradeStep({ step: 'form' });
    }
  });

  const handleConfirm = useLastCallback(() => {
    vibrate();
    if (!quote) return;
    if (getDoesPerpsOperationNeedRiskDisclosure(quote.kind) && !areRisksAccepted) {
      if (isLiveOpen) pausePerpsReviewRefresh({ quoteId: quote.id });
      disclosedQuoteIdRef.current = quote.id;
      openRiskDisclosure();
      return;
    }

    confirmPerpsTrade({ quoteId: quote.id });
  });

  const handleRiskDisclosureConfirm = useLastCallback(() => {
    acceptProviderTerms({ terms: 'futures' });
    closeRiskDisclosure();
    // A quote that changed meanwhile is not confirmed, and the review shows it for another Confirm
    confirmPerpsTrade({ quoteId: disclosedQuoteIdRef.current! });
  });

  const handleRetry = useLastCallback(() => {
    preparePerpsTrade();
  });

  const handleSlippageChange = useLastCallback((value: string) => {
    setPerpsSlippage({ slippage: Number(value) });
  });

  useHistoryBack({ isActive, onBack: handleBack });

  function formatPrice(price?: string) {
    return formatPerpsPrice(price, currency, asset?.szDecimals);
  }

  // The released margin is known only after the reduce or the close settles, so "You Receive" shows the SDK estimate
  function renderPositionDetails(reviewed: ApiPerpsQuote) {
    if (isPerpsMarginChange(reviewed.kind)) {
      const networkFee = formatPerpsNetworkFee(reviewed, currency);
      return (
        <>
          <MarginTopUpDetails quote={reviewed} currency={currency} szDecimals={asset?.szDecimals} />
          {reviewed.funding !== 'balance' && (
            <div className={styles.card}>
              <DetailRow label={lang('You Pay')} value={formatPayment(reviewed, lang('PerpsBalance'), isPreview)} />
              {reviewed.funding === undefined && (
                <DetailRow label={lang('PerpsBridgeFee')} value={formatPerpsUsdc(reviewed.bridgeFee)} />
              )}
              {networkFee && <DetailRow label={lang('Network Fee')} value={networkFee} />}
            </div>
          )}
          {reviewed.kind === 'marginRemoval' && <p className={styles.cardNote}>{lang('PerpsMarginRemovalWarning')}</p>}
        </>
      );
    }
    const isReceiving = reviewed.kind === 'reduce';
    const hasPrevious = reviewed.kind !== 'open';
    const sizeHint = lang(hasPrevious ? '$perps_position_size_change_hint' : '$perps_position_size_details_hint');
    const { route, swapDeposit } = reviewed;
    const isRoutedIncrease = reviewed.kind === 'increase' && Boolean(route);
    // The slippage of an order paid through a route counts from the price it is confirmed with
    const price = isLiveOpen || route ? reviewed.referencePrice ?? reviewed.markPrice : reviewed.markPrice;
    const leastNotional = route?.minimum && isPerpsNumber(route.minimum.notional) && isPerpsNumber(reviewed.notional)
      ? route.minimum.notional : undefined;
    // An open paid through a route opens for what its swap delivers: between the least the swap may deliver and the
    // quoted delivery
    const leastSize = leastNotional && !isRoutedIncrease ? formatPerpsMoneyRounded(leastNotional, currency) : undefined;
    // An increase paid through a route shows the least size the position gets, which the order is held to
    const leastIncreasedSize = leastNotional && isRoutedIncrease
      ? `≥ ${formatPerpsMoneyRounded(leastNotional, currency)}` : undefined;
    const increaseFee = reviewed.kind === 'increase' ? getPerpsOpenBudgetBreakdown(reviewed).nativeFee : undefined;
    const routeSizeHint = route && swapDeposit
      ? `\n\n${lang('$futures_route_size_hint', { to: swapDeposit.symbol }) as string}` : '';

    return (
      <>
        <div className={styles.card}>
          <DetailRow
            label={lang('Position Size')}
            hint={`${sizeHint}\n\n${lang('PerpsPositionSizeApproximation')}${routeSizeHint}`}
            value={leastIncreasedSize
              ?? (leastSize ? `${leastSize} – ${formatPerpsMoneyRounded(reviewed.notional, currency)}`
                : formatPerpsMoneyRounded(reviewed.notional, currency))}
            prevValue={hasPrevious && reviewed.previousNotional !== undefined
              ? formatPerpsMoneyRounded(reviewed.previousNotional, currency)
              : undefined}
          />
        </div>
        <div className={styles.card}>
          <DetailRow
            label={lang('$perps_asset_price', { asset: symbol })}
            value={formatPrice(price)}
          />
          {renderSlippage(reviewed)}
          {/* The previous price alone would read as the new one, so it shows only next to an estimate */}
          <DetailRow
            label={lang('Liquidation Price')}
            hint={lang('$perps_liquidation_price_hint')}
            value={formatPrice(reviewed.estimatedLiquidationPrice)}
            prevValue={reviewed.liquidationPrice !== undefined && reviewed.estimatedLiquidationPrice !== undefined
              ? formatPerpsPrice(reviewed.liquidationPrice, currency, asset?.szDecimals)
              : undefined}
          />
        </div>
        <div className={styles.card}>
          <DetailRow
            label={lang(isReceiving ? 'You Receive' : 'You Pay')}
            hint={isReceiving ? getReceiveHint(reviewed) : undefined}
            value={isReceiving
              ? formatPerpsUsdcRounded(reviewed.estimatedReceiveAmount)
              : formatPayment(reviewed, lang('PerpsBalance'), isPreview)}
          />
          {route && swapDeposit && renderRouteSwap(route, swapDeposit.symbol)}
          {/* An increase paid through a route adds the network fee of its swap to that of its deposit */}
          {increaseFee && (
            <DetailRow
              label={lang('Network Fee')}
              value={formatPerpsTokenEstimate(increaseFee.symbol, increaseFee.amount)}
            />
          )}
          {isLiveOpen && renderOpenBudget(reviewed)}
        </div>
        {route && swapDeposit && (
          <p className={styles.cardNote}>
            {lang(isRoutedIncrease ? '$futures_route_increase_notice' : '$futures_route_notice', {
              from: route.symbol,
              to: swapDeposit.symbol,
              asset: symbol,
              percent: formatPerpsSlippage(normalizePerpsSlippage(reviewed.slippage)),
            })}
          </p>
        )}

        <div className={styles.riskCard}>
          <img src={liquidationWarningUrl} alt="" className={styles.riskIcon} />
          <p className={styles.riskText}>{lang('$perps_liquidation_acknowledgment')}</p>
        </div>
      </>
    );
  }

  // What the swap is quoted to deliver, and the part of it that stays in the wallet for the deposit's network fee
  function renderRouteSwap({ quote: swap }: NonNullable<ApiPerpsQuote['route']>, coin: string) {
    const reserve = Big(swap.toAmount).minus(swap.spendAmount);

    return (
      <>
        <DetailRow label={lang('$futures_route_swap')} value={formatCurrency(swap.toAmount, coin)} />
        {reserve.gt(0) && (
          <DetailRow
            label={lang('$futures_route_gas_reserve')}
            hint={lang('$futures_route_gas_reserve_hint', { coin }) as string}
            value={formatCurrency(reserve.toFixed(), coin)}
          />
        )}
      </>
    );
  }

  function renderOpenBudget(reviewed: ApiPerpsQuote) {
    const { feesUsdc, nativeFee, remaining } = getPerpsOpenBudgetBreakdown(reviewed);
    const nativeFeeText = nativeFee ? ` + ${formatPerpsTokenEstimate(nativeFee.symbol, nativeFee.amount)}` : '';

    return (
      <>
        <DetailRow label={lang('Position Margin')} value={formatEstimatedUsdc(reviewed.estimatedCollateral)} />
        <DetailRow
          label={lang('Fees')}
          hint={lang(isPerpsSwapFunding(reviewed.funding) ? 'PerpsOpenSwapFeesHint' : '$perps_fees_hint')}
          value={feesUsdc === undefined ? MISSING_VALUE : `${formatPerpsUsdcRounded(feesUsdc)}${nativeFeeText}`}
        />
        <DetailRow
          label={lang('PerpsFreeRemainder')}
          hint={lang('PerpsFreeRemainderHint')}
          value={formatEstimatedUsdc(remaining)}
        />
      </>
    );
  }

  const handleWithdrawalChange = useLastCallback((shouldKeepFunds: boolean) => {
    getActions().setPerpsWithdrawalChoice({ withdrawToWallet: !shouldKeepFunds });
  });

  function renderCloseDetails(reviewed: ApiPerpsQuote) {
    const shouldWithdrawToWallet = trade.withdrawToWallet !== false;
    const isCurrentDestination = shouldWithdrawToWallet === (reviewed.withdrawToWallet !== false);

    return (
      <>
        <div className={styles.card}>
          <DetailRow
            label={lang('Invested')}
            hint={getPerpsInvestedHint(lang, currency)}
            value={formatPerpsAssetValue(reviewed.previousCollateral, currency)}
          />
          <DetailRow
            label={lang('Current Value')}
            hint={lang('$perps_current_value_hint')}
            value={formatPerpsAssetValue(reviewed.equity, currency)}
          />
        </div>
        <div className={styles.card}>
          <DetailRow
            label={lang('$perps_price_when_opened', { asset: symbol })}
            value={formatPerpsPrice(reviewed.entryPrice, currency, asset?.szDecimals)}
          />
          <DetailRow
            label={lang('$perps_price_now', { asset: symbol })}
            value={formatPerpsPrice(reviewed.markPrice, currency, asset?.szDecimals)}
          />
          {renderSlippage(reviewed)}
        </div>
        <div className={styles.card}>
          <DetailRow
            label={lang(shouldWithdrawToWallet ? 'You Receive' : 'PerpsToFuturesBalance')}
            hint={isCurrentDestination ? getReceiveHint(reviewed) : undefined}
            value={formatPerpsUsdcRounded(isCurrentDestination ? reviewed.estimatedReceiveAmount : undefined)}
          />
        </div>
        <Checkbox
          className={styles.withdrawalChoice}
          checked={!shouldWithdrawToWallet}
          isDisabled={isPreparing || hasPositionChanged}
          onChange={handleWithdrawalChange}
        >
          {lang('PerpsKeepFundsOnExchange')}
        </Checkbox>
      </>
    );
  }

  function renderSlippage(reviewed: ApiPerpsQuote) {
    if (reviewed.slippage === undefined) return undefined;

    return (
      <DetailRow
        label={lang('Max. Slippage')}
        hint={lang('$perps_max_slippage_hint')}
        value={(
          <Dropdown
            items={SLIPPAGE_ITEMS}
            selectedValue={String(slippage ?? reviewed.slippage)}
            theme="inherit"
            arrow="expand"
            className={styles.slippageDropdown}
            disabled={isPreparing}
            withPortal
            onChange={handleSlippageChange}
          />
        )}
      />
    );
  }

  function getReceiveHint({ estimatedReceiveAmount }: ApiPerpsQuote) {
    if (!isPerpsNumber(estimatedReceiveAmount)) return undefined;

    return lang('$perps_receive_estimate_hint', {
      amount: isolateLtr(lang, formatPerpsUsdc(estimatedReceiveAmount)),
    }) as string;
  }

  function renderReviewNotice(reviewed: ApiPerpsQuote) {
    if (!hasPositionChanged && trade.previousReviewSize && reviewed.orderSize) {
      const previous = `${toNativeDigits(trade.previousReviewSize)} ${symbol}`.trim();
      const current = `${toNativeDigits(reviewed.orderSize)} ${symbol}`.trim();
      return (
        <WarningMessage className={styles.reviewNotice}>
          {reviewNotice === 'PerpsNetworkFeeChanged'
            ? lang('$perps_fee_changed_size', {
              previous: isolateLtr(lang, previous), current: isolateLtr(lang, current),
            })
            : <>{lang('Position Size')}: <bdi>{previous} → {current}</bdi></>}
        </WarningMessage>
      );
    }
    if (!hasPositionChanged && (reviewNotice === 'PerpsReviewUpdated' || reviewNotice === 'PerpsNetworkFeeChanged')) {
      return (
        <StatusRow status={{
          icon: 'updated',
          title: reviewNotice === 'PerpsNetworkFeeChanged'
            ? lang('PerpsNetworkFeeChanged') : lang('$perps_review_updated_title'),
          detail: lang('$perps_review_updated_message'), isWarning: true,
        }}
        />
      );
    }
    return (
      <WarningMessage className={styles.reviewNotice}>
        {getPerpsErrorText(lang, currency, hasPositionChanged ? 'PerpsPositionChanged' : reviewNotice)}
      </WarningMessage>
    );
  }

  function renderContent() {
    const reviewed = displayQuote?.kind !== 'unchanged' ? displayQuote : undefined;
    const errorText = shownError && !hasPositionChanged && (
      <ErrorText error={shownError} details={error ? errorDetails : undefined} />
    );

    return (
      <div
        className={buildClassName(
          modalStyles.transitionContent, styles.content, reviewed ? styles.reviewContent : styles.progress,
        )}
      >
        <div ref={headerRef} className={reviewed ? styles.reviewHeader : undefined}>
          {reviewed ? (
            <>
              <PositionSummary
                quote={reviewed}
                asset={asset}
                currency={currency}
                className={styles.reviewSummary}
              />

              {hasReviewNotice && <div role="status">{renderReviewNotice(reviewed)}</div>}
            </>
          ) : error ? <ErrorText error={error} details={errorDetails} /> : <Spinner />}
        </div>

        {reviewed && (
          <div ref={detailsRef} className={styles.reviewBody}>
            {reviewed.kind === 'close' ? renderCloseDetails(reviewed) : renderPositionDetails(reviewed)}

            {!isLiveOpen && reviewed.estimatedRemainingCollateral && (
              <RemainingCollateral amount={reviewed.estimatedRemainingCollateral} />
            )}

            {reviewed.switchesToUnified && <p className={styles.cardNote}>{lang('PerpsSwitchesToUnifiedAccount')}</p>}
          </div>
        )}

        {(reviewed || canRetry) && (
          <>
            <ModalFooter>
              <div className={styles.footer}>
                {reviewed && errorText}
                <Button
                  isPrimary
                  isLoading={isPreparing && kind !== 'open'}
                  isDisabled={!canConfirm && !canRetry}
                  className={modalStyles.buttonFullWidth}
                  onClick={canRetry ? handleRetry : handleConfirm}
                >
                  {lang(canRetry ? 'Refresh' : 'Confirm')}
                </Button>
              </div>
            </ModalFooter>

            <RiskDisclosureSheet
              isOpen={isActive && isRiskDisclosureOpen}
              onConfirm={handleRiskDisclosureConfirm}
              onClose={closeRiskDisclosure}
            />
          </>
        )}
      </div>
    );
  }

  const title = displayQuote && displayQuote.kind !== 'unchanged'
    ? getOperationTitle(lang, displayQuote.kind)
    : lang(isClose ? 'Close Position' : 'Review');

  return (
    <>
      <ModalHeader
        title={title}
        onBackButtonClick={isClose ? undefined : handleBack}
        onClose={cancelPerpsTrade}
      />
      {renderContent()}
    </>
  );
}

export default memo(withGlobal<OwnProps>((global, { trade }): StateProps => {
  const kind = trade.quote?.kind ?? (trade.kind === 'open' ? 'open' : undefined);

  return {
    tradeBlockReason: selectPerpsTradeBlockReason(global, trade.assetId, kind === 'unchanged' ? undefined : kind),
    animationLevel: global.settings.animationLevel,
    areRisksAccepted: selectAreProviderTermsAccepted(global, 'futures'),
    currency: selectPerpsCurrency(global),
    slippage: global.perps.slippage,
  };
})(TradeReview));

function formatEstimatedUsdc(amount?: string) {
  return isPerpsNumber(amount) ? formatPerpsUsdcRounded(amount) : MISSING_VALUE;
}

// A payment from the Hyperliquid balance names its source, since a payment from the wallet is the usual one
function formatPayment(quote: ApiPerpsQuote, balanceLabel: string, isPreview: boolean) {
  const { funding, swapDeposit, route } = quote;
  // An open paid through a route sends exactly this much of the token, whatever its swap then delivers
  if (route) return formatCurrencyExact(route.amountIn, route.symbol);
  if (isPreview && isPerpsSwapFunding(funding)) return MISSING_VALUE;

  const amount = getPerpsPaymentAmount(quote);
  const value = swapDeposit ? formatCurrencyExact(amount, swapDeposit.symbol) : formatPerpsUsdc(amount);

  return funding === 'balance' ? `${value} · ${balanceLabel}` : value;
}
