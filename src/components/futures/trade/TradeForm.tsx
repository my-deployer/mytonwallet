import React, { memo, useEffect, useMemo, useRef, useState } from '../../../lib/teact/teact';
import { getActions, withGlobal } from '../../../global';

import type {
  ApiBalanceByTokenId,
  ApiBaseCurrency,
  ApiChain,
  ApiCurrencyRates,
  ApiPerpsAccountPosition,
  ApiPerpsDepositAsset,
  ApiPerpsMarketAsset,
  ApiPerpsQuote,
  ApiSwapAsset,
  ApiTokenWithPrice,
} from '../../../api/types';
import type { PerpsCurrency, PerpsTradeState } from '../../../global/types';
import type { RoundingMode } from '../../../lib/big.js';
import type { TokenType } from '../../../util/tokenSearch';
import type { TabWithProperties } from '../../ui/TabList';
import type { PerpsUsdcBalances } from '../helpers/perpsFunding';
import type { PerpsCoinUnit } from '../hooks/usePerpsAmountInput';

import { ARBITRUM, ARBITRUM_USDC_MAINNET } from '../../../config';
import { Big } from '../../../lib/big.js';
import {
  getPerpsFractionAmount,
  hasPerpsAmount,
  isPerpsAmountEqual,
  isPerpsNumber,
  isPerpsTradeReducing,
  isRetryablePerpsPreviewError,
  PERPS_AMOUNT_DECIMALS,
} from '../../../global/helpers/perps';
import {
  buildUserTokenFromTokenInfo,
  isPerpsSnapshotStale,
  selectCurrentAccount,
  selectCurrentAccountPerps,
  selectCurrentAccountPerpsPosition,
  selectCurrentAccountState,
  selectCurrentAccountTokenBalance,
  selectIsSwapDisabled,
  selectPerpsCurrency,
  selectPerpsTradeBlockReason,
} from '../../../global/selectors';
import buildClassName from '../../../util/buildClassName';
import { SECOND } from '../../../util/dateFormat';
import { fromDecimal, toDecimal } from '../../../util/decimals';
import { stopEvent } from '../../../util/domEvents';
import {
  formatCurrencyExact, formatNumber, formatPercent,
} from '../../../util/formatNumber';
import { vibrate } from '../../../util/haptics';
import { animateContentShift, animateFadeIn } from '../../../util/layoutChangeAnimation';
import resolveSlideTransitionName from '../../../util/resolveSlideTransitionName';
import { isolateLtr } from '../../../util/stringFormat';
import { findSwapDepositBalance, getSwapDepositTokenIds } from '../../../util/swapDeposit';
import { getPerpsOpenTokenPrice, isPerpsRouteDepositAsset, isPerpsSwapFunding } from '../../../api/common/perps';
import {
  getPerpsPaymentAmount, getPerpsPaymentFee, getPerpsUsdcShortfall,
} from '../../../api/common/perpsPresentation';
import {
  formatLeverage,
  formatPerpsDepositEstimate,
  formatPerpsInputMoney,
  formatPerpsMarginLimits,
  formatPerpsMoney,
  formatPerpsMoneyRounded,
  formatPerpsPreciseNumber,
  formatPerpsPrice,
  formatPerpsQuantity,
  formatPerpsRoundedNumber,
  formatPerpsTokenEstimate,
  formatPerpsUsdc,
  formatPerpsUsdcFeeRounded,
  getPerpsAssetName,
  getPerpsCurrencySymbol,
  getPerpsErrorText,
} from '../helpers/formatPerps';
import {
  findDepositAssetWorthMore, findFundingSourceForIncrease, findLargestFundingSource, getPerpsUsdcBalances,
} from '../helpers/perpsFunding';
import { buildPickerTokens, resolveArbitrumUsdc, resolveDepositToken } from '../helpers/perpsFundingTokens';

import useEffectWithPrevDeps from '../../../hooks/useEffectWithPrevDeps';
import useFlag from '../../../hooks/useFlag';
import useHeightChange from '../../../hooks/useHeightChange';
import useInterval from '../../../hooks/useInterval';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';
import usePerpsAmountInput from '../hooks/usePerpsAmountInput';
import usePerpsTradeQuotes from '../hooks/usePerpsTradeQuotes';

import TokenSelector from '../../common/TokenSelector';
import TradeCounterRow from '../../swap/TradeCounterRow';
import TradeNotice from '../../swap/TradeNotice';
import TradePercentRow from '../../swap/TradePercentRow';
import Button from '../../ui/Button';
import TabList from '../../ui/TabList';
import Transition from '../../ui/Transition';
import AmountInput from './AmountInput';
import FormHeader from './FormHeader';
import FundingNotice, { getPerpsFundingBlock } from './FundingNotice';
import LeverageModal from './LeverageModal';
import PercentMenu from './PercentMenu';

import tradeStyles from '../../swap/TokenTrade.module.scss';
import modalStyles from '../../ui/Modal.module.scss';
import styles from './TradeForm.module.scss';

interface OwnProps {
  isActive: boolean;
  trade: PerpsTradeState;
  asset?: ApiPerpsMarketAsset;
}

interface StateProps {
  position?: ApiPerpsAccountPosition;
  hasOpenPreview: boolean;
  tradeBlockReason?: string;
  usdcBalance: bigint;
  ethBalance: bigint;
  /** The USDC on the Hyperliquid balance that an order in the `dex` of the market can post as margin */
  spendableUsdc?: string;
  /** Origin tokens from `GET /perps/depositAssets`, loaded when this form opens */
  depositAssets?: ApiPerpsDepositAsset[];
  balancesByTokenId?: ApiBalanceByTokenId;
  availableChains?: Partial<Record<ApiChain, unknown>>;
  tokensByTokenId: Record<string, ApiTokenWithPrice>;
  swapAssetsByTokenId: Record<string, ApiSwapAsset>;
  isSwapDisabled: boolean;
  baseCurrency: ApiBaseCurrency;
  currencyRates: ApiCurrencyRates;
  currency: PerpsCurrency;
}

const enum Slide {
  Form,
  Tokens,
}

// The badge tells USDC on the Hyperliquid balance from USDC in the Arbitrum wallet
const HYPERLIQUID_USDC = { ...ARBITRUM_USDC_MAINNET, chain: 'hyperliquid' as const };

const OPEN_FRACTIONS = [25, 50, 100];
// Changes of the current collateral
const EDIT_FRACTIONS = [-25, -5, 5, 25];
// A longer market name gives way to its ticker in the title
const MAX_TITLE_NAME_LENGTH = 12;
const MAX_VALUE_COIN_DECIMALS = 8;
const SCROLL_CONTAINER_SELECTOR = '.custom-scroll';
const COIN_PRICE_REFRESH_INTERVAL = 10 * SECOND;

/** Opening uses a total spending budget. Edits use the change in collateral. */
function TradeForm({
  isActive, trade, asset, position, hasOpenPreview, tradeBlockReason, usdcBalance, ethBalance, spendableUsdc,
  depositAssets, balancesByTokenId,
  availableChains, tokensByTokenId, swapAssetsByTokenId, isSwapDisabled, baseCurrency, currencyRates, currency,
}: OwnProps & StateProps) {
  const {
    setPerpsTradeAmount, resetPerpsTradeAmount, preparePerpsTrade,
    loadPerpsTradePreview, loadPerpsFundingRequirements, setPerpsTradeFundingSource, showDialog, cancelPerpsTrade,
    startTokenTrade, switchPerpsEditTab,
  } = getActions();
  const lang = useLang();

  const topCardRef = useRef<HTMLDivElement>();
  const noticeRef = useRef<HTMLDivElement>();
  const bodyRef = useRef<HTMLDivElement>();
  const footerRef = useRef<HTMLDivElement>();
  const lastNoticeRef = useRef<string>();
  const lastNetworkFeeRef = useRef<{ fundingValue: string; fee: ReturnType<typeof getPerpsPaymentFee> }>();
  const isMarginReturnedRef = useRef(false);

  const [isLeverageModalOpen, openLeverageModal, closeLeverageModal] = useFlag();
  const [isPickerOpen, openPicker, closePicker] = useFlag();

  const {
    kind, side, amount, leverage, preview, isPreparing, isPreviewLoading,
  } = trade;
  const isMargin = kind === 'margin';
  const isEdit = kind === 'edit' || isMargin;
  const isFromBalance = trade.fundingSource === 'balance';
  const funding = !isEdit && isFromBalance ? undefined : trade.funding;
  const symbol = asset?.symbol ?? '';
  const assetName = asset ? getPerpsAssetName(asset) : symbol;
  const isAmountChanged = isEdit && !isPerpsAmountEqual(amount, trade.currentAmount);

  const isValidAmount = isPerpsNumber(amount);
  const hasAmount = isValidAmount && hasPerpsAmount(amount);
  // A lower target hides the picker even before the estimate determines the proceeds.
  const isReducing = isPerpsTradeReducing(trade);
  // A wallet balance that cannot be read must not keep the user in a position
  const fundingError = isReducing ? undefined : trade.fundingError;
  const isFundingLoading = !isReducing && trade.isFundingLoading;
  const depositAsset = trade.depositTokenId && !isReducing
    ? depositAssets?.find((item) => item.tokenId === trade.depositTokenId)
    : undefined;
  const depositBalance = depositAsset && balancesByTokenId
    ? findSwapDepositBalance(balancesByTokenId, depositAsset) : 0n;
  const originBalance = depositAsset && balancesByTokenId
    ? toDecimal(depositBalance, depositAsset.decimals) : undefined;
  const depositPrice = depositAsset && (isEdit ? depositAsset.priceUsd
    : getPerpsOpenTokenPrice(depositAsset.tokenId, depositAsset.priceUsd));
  const originBudget = originBalance && depositPrice && depositPrice > 0
    ? Big(originBalance).times(depositPrice).toFixed()
    : undefined;
  const walletBalance = balancesByTokenId?.[ARBITRUM_USDC_MAINNET.tokenId] !== undefined
    ? toDecimal(usdcBalance, ARBITRUM_USDC_MAINNET.decimals) : funding?.usdcBalance;
  const availableBudget = trade.depositTokenId ? originBudget : isFromBalance ? spendableUsdc : walletBalance;
  const amountError = !hasAmount ? undefined
    : kind === 'open' ? getOpenAmountError(trade, availableBudget, isFromBalance, depositAsset, originBalance)
      : getRouteIncreaseAmountError(preview, depositAsset, originBalance);
  const margin = isMargin ? preview?.marginTopUp : undefined;
  const hasPositionChanged = isMargin && (position?.raw.leverage.type !== 'isolated'
    || position.side !== side || position.raw.leverage.value !== leverage
    || !isPerpsAmountEqual(position.collateral, trade.currentCollateral));
  const error = hasPositionChanged ? 'PerpsPositionChanged' : trade.error ?? tradeBlockReason ?? margin?.error
    ?? (kind === 'open' && position ? 'PerpsPositionExists' : amountError?.error);
  const isRemovalOverLimit = isReducing && error === 'PerpsInsufficientMargin'
    && margin?.minimumCollateral !== undefined && margin.maxRemovableMargin !== undefined;
  const errorDetails = trade.error ? trade.errorDetails : amountError?.errorDetails;
  const feeTokenId = trade.error === 'PerpsInsufficientDeposit' ? trade.errorDetails?.feeTokenId : undefined;
  // An order paid through a route, an increase too, pays the network fee of its swap beside the token
  const networkFee = preview && (preview.route || (kind === 'open' && preview.openPayment))
    ? getPerpsPaymentFee(preview, balancesByTokenId, tokensByTokenId, feeTokenId) : undefined;
  const isFeeInsufficient = networkFee?.isInsufficient;
  const requiredUsdc = amountError?.error === 'PerpsInsufficientUsdc'
    ? amountError.errorDetails.requiredBalance : undefined;
  const fundingBlock = useMemo(
    () => funding && getPerpsFundingBlock(lang, funding, currency, isEdit, requiredUsdc, walletBalance),
    [lang, funding, currency, isEdit, requiredUsdc, walletBalance],
  );
  const buyUsdc = !fundingBlock && !isSwapDisabled && error === 'PerpsInsufficientUsdc' && requiredUsdc && walletBalance
    ? getPerpsUsdcShortfall(requiredUsdc, walletBalance) : undefined;
  const depositBuyToken = useMemo(() => {
    if (buyUsdc) return ARBITRUM_USDC_MAINNET;
    if (error !== 'PerpsInsufficientDeposit' || !depositAsset || isSwapDisabled) return undefined;

    if (feeTokenId) return swapAssetsByTokenId[feeTokenId];
    return getSwapDepositTokenIds(depositAsset).map((tokenId) => swapAssetsByTokenId[tokenId]).find(Boolean);
  }, [error, depositAsset, feeTokenId, isSwapDisabled, swapAssetsByTokenId, buyUsdc]);

  const feeBuyToken = networkFee?.isInsufficient && !isSwapDisabled
    && networkFee.tokenId !== fundingBlock?.tokenId && (feeTokenId || networkFee.tokenId !== depositBuyToken?.tokenId)
    ? swapAssetsByTokenId[networkFee.tokenId] : undefined;

  // A failed review stops polling. Retry when the user tops up the native token of the swap chain.
  const feeBalance = feeTokenId && balancesByTokenId?.[feeTokenId];
  useEffectWithPrevDeps(([previousToken, previousBalance]) => {
    if (isActive && feeTokenId && previousToken === feeTokenId && previousBalance !== feeBalance) {
      loadPerpsTradePreview();
    }
  }, [feeTokenId, feeBalance, isActive]);

  usePerpsTradeQuotes(
    trade,
    isActive,
    usdcBalance,
    ethBalance,
    depositBalance,
    isLeverageModalOpen || isPickerOpen || requiredUsdc !== undefined || hasPositionChanged,
    Boolean(fundingBlock),
    depositAsset?.priceUsd,
  );
  const markPrice = asset?.context.markPx;
  // In coins, the field takes the live price only as often as the estimate refreshes, so a price tick doesn't change
  // the order
  const [coinPrice, setCoinPrice] = useState(markPrice);
  const coinDecimals = asset?.szDecimals;
  const coinUnit = useMemo(
    () => (isEdit ? buildValueCoinUnit(symbol, coinPrice) : buildCoinUnit(symbol, coinDecimals, coinPrice, leverage)),
    [isEdit, symbol, coinDecimals, coinPrice, leverage],
  );
  // A digit typed during an animation goes to the amount that the field shows, so the field needs every change at once
  const updateAmount = useLastCallback((payload: Parameters<typeof setPerpsTradeAmount>[0]) => {
    setPerpsTradeAmount(payload, { forceOnHeavyAnimation: true });
  });
  const amountInput = usePerpsAmountInput(
    amount, currency, (value, typedAmount) => updateAmount({ amount: value ?? '', typedAmount }),
    coinUnit, isEdit ? trade : undefined,
  );

  useEffect(() => {
    if (!amountInput.isCoinUnit) setCoinPrice(markPrice);
  }, [amountInput.isCoinUnit, markPrice]);

  const updateCoinPrice = useLastCallback(() => {
    setCoinPrice(markPrice);
  });

  useInterval(updateCoinPrice, amountInput.isCoinUnit ? COIN_PRICE_REFRESH_INTERVAL : undefined, true);

  const canUseFractions = isEdit ? hasPerpsAmount(amountInput.value)
    : !fundingBlock && isPerpsNumber(availableBudget) && Big(availableBudget).gt(0);
  const isChanged = !isEdit || isAmountChanged;
  const canReview = Boolean(asset && (kind === 'open' ? hasOpenPreview : preview && preview.kind !== 'unchanged'))
    && (!isMargin || (margin && !isPreviewLoading))
    && !isFeeInsufficient && error === undefined && !fundingError && !fundingBlock && isChanged && hasAmount;
  // The notice of an edit stays while the estimate of the next amount loads, so the form does not jump
  const isAwaitingEditEstimate = isAmountChanged && hasAmount && !preview && !error && !fundingError && !fundingBlock;
  // An unchanged amount has nothing to review, so it loads without the button telling so
  const isEstimateLoading = isEdit
    ? isAmountChanged && ((isPreviewLoading && !error && !preview) || (isFundingLoading && !fundingBlock))
    : isPreviewLoading && !error && !hasOpenPreview;
  const keptNotice = isAwaitingEditEstimate ? lastNoticeRef.current : undefined;
  // So does the row of the payment: whether a smaller margin is returned is known with its estimate
  isMarginReturnedRef.current = isMargin && isReducing
    && (isAwaitingEditEstimate ? isMarginReturnedRef.current : !isRemovalOverLimit);
  const hasNotice = Boolean(fundingBlock || error || fundingError || isFeeInsufficient || keptNotice);
  const fundingValue = trade.depositTokenId ?? trade.fundingSource ?? 'bridge';
  // The line of the fee stays while the next estimate of the same payment loads, so the form does not jump. A smaller
  // amount is not paid for.
  const isAwaitingEstimate = isEdit ? isAwaitingEditEstimate
    : hasAmount && !hasOpenPreview && !error && !fundingBlock;
  const keptNetworkFee = isAwaitingEstimate && !isReducing && lastNetworkFeeRef.current?.fundingValue === fundingValue
    ? lastNetworkFeeRef.current.fee : undefined;
  const shownNetworkFee = networkFee ?? keptNetworkFee;
  lastNetworkFeeRef.current = { fundingValue, fee: shownNetworkFee };

  // A token that pays through a route pays for an open or an increase, and for no change of the margin alone
  const fundingAssets = useMemo(
    () => (isMargin ? depositAssets?.filter((item) => !isPerpsRouteDepositAsset(item)) : depositAssets),
    [isMargin, depositAssets],
  );
  const pickerTokens = useMemo(
    () => buildPickerTokens(
      isEdit ? fundingAssets : fundingAssets?.filter((item) => item.priceUsd > 0),
      balancesByTokenId, availableChains, tokensByTokenId, baseCurrency, currencyRates,
    ),
    [isEdit, fundingAssets, balancesByTokenId, availableChains, tokensByTokenId, baseCurrency, currencyRates],
  );
  const pickerBalance = useMemo(() => {
    if (!isPerpsNumber(spendableUsdc) || !Big(spendableUsdc).gt(0)) return undefined;

    const usdc = resolveArbitrumUsdc(tokensByTokenId);
    const balance = fromDecimal(Big(spendableUsdc).round(usdc.decimals, Big.roundDown).toString(), usdc.decimals);

    return {
      title: lang('PerpsBalance'),
      token: buildUserTokenFromTokenInfo(
        { ...usdc, chain: HYPERLIQUID_USDC.chain, label: undefined }, balance, baseCurrency, currencyRates,
      ),
    };
  }, [lang, spendableUsdc, tokensByTokenId, baseCurrency, currencyRates]);
  const canPickFunding = !isReducing && (
    (Boolean(pickerBalance) && fundingValue !== 'balance')
    || pickerTokens.some(({ tokenId }) => getWalletFundingValue(tokenId) !== fundingValue)
  );

  const canPreselectDeposit = isActive && trade.step === 'form' && kind === 'open'
    && !trade.hasSelectedFundingSource && !trade.depositTokenId && (trade.fundingSource ?? 'bridge') === 'bridge';
  useEffect(() => {
    if (!canPreselectDeposit || !fundingAssets?.length) return;

    const depositTokenId = findDepositAssetWorthMore(
      fundingAssets, balancesByTokenId, availableChains, tokensByTokenId,
    );
    if (depositTokenId) setPerpsTradeFundingSource({ depositTokenId, isAutomatic: true });
  }, [canPreselectDeposit, fundingAssets, balancesByTokenId, availableChains, tokensByTokenId]);

  // Both tabs of an edit pay from one source: the one worth the most, unless the user picks another. Balances of chains
  // load one by one, so it follows them until the amount changes.
  const canPreselectFunding = isActive && trade.step === 'form' && isEdit && !isReducing && !isPreparing
    && !trade.hasSelectedFundingSource && !(trade.isFundingPreselected && isAmountChanged)
    && balancesByTokenId !== undefined;
  const pickedUsdcRef = useRef<PerpsUsdcBalances>();
  useEffect(() => {
    if (!canPreselectFunding) return;

    pickedUsdcRef.current = getPerpsUsdcBalances(spendableUsdc, balancesByTokenId);
    const source = findLargestFundingSource(
      spendableUsdc, fundingAssets, balancesByTokenId, availableChains, tokensByTokenId,
    );
    setPerpsTradeFundingSource({ ...source, isAutomatic: true });
  }, [
    canPreselectFunding, trade.hasLoadedDepositAssets, spendableUsdc, fundingAssets, balancesByTokenId, availableChains,
    tokensByTokenId,
  ]);

  // A changed amount keeps the source while it covers what the edit adds to the exact collateral. The form moves only
  // from a source it has picked itself, and prices alone don't move it.
  const addedAmount = isAmountChanged && hasAmount && !isReducing
    ? Big(amount).minus(trade.currentCollateral ?? trade.currentAmount!).toNumber() : undefined;
  // An amount entered before the deposit assets load waits for them here
  const isAutomatic = Boolean(trade.isFundingPreselected && !trade.hasSelectedFundingSource);
  useEffect(() => {
    if (!isActive || !addedAmount || isPreparing || !isAutomatic) return;

    pickedUsdcRef.current ??= getPerpsUsdcBalances(spendableUsdc, balancesByTokenId);
    const source = findFundingSourceForIncrease({
      current: trade,
      required: addedAmount,
      pickedUsdc: pickedUsdcRef.current,
      spendableUsdc,
      depositAssets: fundingAssets,
      balancesByTokenId,
      availableChains,
      tokensByTokenId,
    });
    if (source) setPerpsTradeFundingSource({ ...source, isAutomatic: true });
  // eslint-disable-next-line react-hooks-static-deps/exhaustive-deps
  }, [addedAmount, isAutomatic, spendableUsdc, fundingAssets, balancesByTokenId]);

  const editTabs = useMemo((): TabWithProperties<'edit' | 'margin'>[] => [
    { id: 'edit', title: lang('Position') },
    { id: 'margin', title: lang('Margin') },
  ], [lang]);
  // A smaller amount is not paid for, whatever the source is
  const isPaidFromBalance = isFromBalance && !isReducing;
  const payToken = useMemo(() => (
    (depositAsset && resolveDepositToken(depositAsset, tokensByTokenId))
    ?? (isPaidFromBalance ? HYPERLIQUID_USDC : ARBITRUM_USDC_MAINNET)
  ), [depositAsset, isPaidFromBalance, tokensByTokenId]);

  // A notice fades in, and the controls below the top card slide there from their old place when it changes the height
  // of the card. The button stays at the bottom of the form.
  useEffectWithPrevDeps(([prevHasNotice]) => {
    if (hasNotice && prevHasNotice === false && noticeRef.current) animateFadeIn(noticeRef.current);
  }, [hasNotice]);

  const handleTopCardHeightChange = useLastCallback((prevHeight: number, nextHeight: number) => {
    for (
      let element = bodyRef.current!.firstElementChild;
      element && element !== footerRef.current;
      element = element.nextElementSibling
    ) {
      animateContentShift(element as HTMLElement, SCROLL_CONTAINER_SELECTOR, prevHeight - nextHeight);
    }
  });

  useHeightChange(topCardRef, handleTopCardHeightChange);

  const handleFundingRetry = useLastCallback(() => {
    loadPerpsFundingRequirements();
  });

  const handlePreviewRetry = useLastCallback(() => {
    loadPerpsTradePreview();
  });

  const handleBuyDeposit = useLastCallback(() => {
    if (!depositBuyToken || fundingBlock) return;
    startTokenTrade({ tokenId: depositBuyToken.tokenId, direction: 'buy', buyUsdc });
  });

  const handleBuyFeeToken = useLastCallback(() => {
    if (feeBuyToken) startTokenTrade({ tokenId: feeBuyToken.tokenId, direction: 'buy' });
  });

  const handleEditTabSwitch = useLastCallback((tab: 'edit' | 'margin') => {
    // An amount set by a button has no typed text, and the other tab takes the text it shows
    const unit = amountInput.isCoinUnit ? 'coin' : currency.code;
    switchPerpsEditTab({ kind: tab, shownAmount: { text: amountInput.value, unit } });
  });
  const handleMaxMargin = useLastCallback(() => {
    if (!isMargin || !trade.currentCollateral || !spendableUsdc || isPreparing) return;
    const target = Big(trade.currentCollateral).plus(spendableUsdc).round(HYPERLIQUID_USDC.decimals, Big.roundDown);
    updateAmount({ amount: target.toFixed() });
  });

  const handleReset = useLastCallback(() => {
    resetPerpsTradeAmount();
  });

  const handleClearClick = useLastCallback(() => {
    updateAmount({ amount: '' });
  });

  const handleTokenSelect = useLastCallback(({ tokenId, chain }: TokenType) => {
    const value = tokenId === HYPERLIQUID_USDC.tokenId && chain === HYPERLIQUID_USDC.chain
      ? 'balance'
      : getWalletFundingValue(tokenId);

    if (value === 'bridge' || value === 'balance') {
      setPerpsTradeFundingSource({ fundingSource: value });
      return;
    }

    setPerpsTradeFundingSource({ depositTokenId: value });
  });

  const handlePositionSizeHelp = useLastCallback(() => {
    showDialog({ title: lang('Position Size'), message: lang('PerpsPositionSizeApproximation') });
  });

  const handleFractionClick = useLastCallback((fraction: number) => {
    vibrate();

    if (isEdit) {
      amountInput.adjustAmount(fraction);
      return;
    }

    // A share sets the margin in the base currency, whichever token pays for it
    amountInput.selectCurrencyUnit();
    updateAmount({ amount: getPerpsFractionAmount(availableBudget, fraction) ?? '', fraction });
  });

  const handleUnitToggle = useLastCallback(() => {
    vibrate();
    if (isEdit) {
      amountInput.toggleUnit();
      return;
    }
    // The field takes the zero coins the chip shows, so the two always read the same
    const size = amountInput.isCoinUnit ? undefined : getUnitSize();
    amountInput.toggleUnit(size !== undefined && Big(size).eq(0) ? '0' : undefined);
  });

  // The minimum collateral as the size it opens, rounded up so that typing it passes
  const formatCoinMinimum = useLastCallback((minimum: string) => {
    const size = coinUnit!.toSize(minimum, Big.roundUp);
    // An edit tells every digit, as its coins are no sizes of the market, and fewer would fall short of the minimum
    const amount = formatPerpsQuantity(symbol, size, isEdit ? undefined : markPrice);
    return { amount, dollars: coinUnit!.toDollars(size) };
  });

  const handleSubmit = useLastCallback((e: React.FormEvent | React.UIEvent) => {
    stopEvent(e);
    if (!canReview || isPreparing) return;

    vibrate();
    preparePerpsTrade();
  });

  function getTitle() {
    if (isEdit) return lang(side === 'long' ? '$perps_edit_long' : '$perps_edit_short', { asset: symbol }) as string;

    const titleName = assetName.length > MAX_TITLE_NAME_LENGTH ? symbol : assetName;

    return lang(side === 'long' ? '$perps_order_long' : '$perps_order_short', { asset: titleName }) as string;
  }

  // The tabs take the place of the title, which still names the form for a screen reader
  function renderEditTabs() {
    return (
      <div className={styles.editTabs} role="group" aria-label={getTitle()}>
        <TabList
          isActive={isActive}
          tabs={editTabs}
          activeTab={editTabs.findIndex(({ id }) => id === kind)}
          className={styles.editTabList}
          isKeyboardNavigable
          onSwitchTab={handleEditTabSwitch}
        />
      </div>
    );
  }

  function getErrorText() {
    if (isMargin && isReducing && error === 'PerpsMarketUnavailable') return lang('PerpsMarginRemovalUnavailable');
    if (isRemovalOverLimit) return getMarginLimitText();

    return getPerpsErrorText(
      lang, currency, error ?? fundingError, errorDetails, amountInput.isCoinUnit ? formatCoinMinimum : undefined,
      kind === 'open' && depositPrice ? { symbol: payToken.symbol, priceUsd: depositPrice } : undefined,
    );
  }

  function getMarginLimitText() {
    const { minimumCollateral } = margin!;
    const { minimum, removable } = formatPerpsMarginLimits(
      minimumCollateral!, amountInput.currentValue!, currency, amountInput.currencyDecimals,
    );
    const text = lang('$perps_margin_minimum', { amount: isolateLtr(lang, minimum) }) as string;
    if (removable === undefined) return text;

    return `${text} ${lang('$perps_margin_removable', { amount: isolateLtr(lang, removable) }) as string}`;
  }

  // An error waits in a notice below the position details. A temporary estimate failure and a failed load of the
  // payment requirements can be retried, while any other error of the estimate stays until the form changes.
  function renderErrorNotice() {
    if (keptNotice) return <TradeNotice ref={noticeRef} message={keptNotice} className={styles.errorNotice} />;

    lastNoticeRef.current = undefined;
    if (fundingBlock || (isFeeInsufficient && feeTokenId) || (!error && !fundingError)) return undefined;

    lastNoticeRef.current = getErrorText();
    const canRetry = !error || isRetryablePerpsPreviewError(trade);
    const actionTitle = depositBuyToken ? lang('Buy %token%', { token: depositBuyToken.symbol })
      : canRetry ? lang('Retry') : undefined;

    return (
      <TradeNotice
        ref={noticeRef}
        message={lastNoticeRef.current}
        actionTitle={actionTitle}
        className={styles.errorNotice}
        onActionClick={depositBuyToken ? handleBuyDeposit : error ? handlePreviewRetry : handleFundingRetry}
      />
    );
  }

  // The payment notice takes the place of the position details and the leverage, as the order waits for the funds
  function renderFundingNotice() {
    return (
      <div ref={noticeRef} className={buildClassName(styles.fundingNoticeSlot, isEdit && styles.edit)}>
        <FundingNotice
          block={fundingBlock!}
          isSwapDisabled={isSwapDisabled}
          isUpdating={isEdit && (isPreviewLoading || isFundingLoading)}
        />
      </div>
    );
  }

  function renderLeverageButton() {
    return (
      <button
        type="button"
        className={styles.leverageButton}
        onClick={openLeverageModal}
      >
        {lang('$perps_leverage_value', { value: formatLeverage(leverage) })}
        <i className={buildClassName(styles.leverageCaret, 'icon-expand')} aria-hidden />
      </button>
    );
  }

  function renderDetails() {
    const isCurrentPosition = isEdit && !isAmountChanged;
    const notional = isMargin ? position?.raw.positionValue
      : preview?.notional ?? (isCurrentPosition ? position?.raw.positionValue : undefined);
    const isPositionSizeEstimated = !isMargin && !isCurrentPosition && isPerpsNumber(notional);
    const positionSizeLabel = lang(isEdit ? 'Position' : 'Position Size');
    const positionSizeValue = formatPerpsMoneyRounded(notional, currency);
    const positionSize = (
      <span className={styles.positionSize}>
        <span className={styles.detailsText}>{positionSizeLabel}:</span>
        <bdi className={styles.positionSizeValue}>
          {positionSizeValue}
        </bdi>
        {!isEdit && isPositionSizeEstimated && (
          <button
            type="button"
            className={styles.positionSizeHelp}
            aria-label={positionSizeLabel}
            aria-haspopup="dialog"
            onClick={handlePositionSizeHelp}
          >
            <i className="icon-question" aria-hidden />
          </button>
        )}
      </span>
    );

    if (!isEdit) {
      return fundingBlock ? renderFundingNotice() : (
        <div className={styles.details}>
          {renderLeverageButton()}
          {notional !== undefined && positionSize}
        </div>
      );
    }

    const liquidationPrice = (isCurrentPosition ? position?.raw.liquidationPx
      : isRemovalOverLimit ? undefined : preview?.estimatedLiquidationPrice) ?? undefined;
    const price = formatPerpsPrice(liquidationPrice, currency, asset?.szDecimals);
    const liquidationText = `${lang('Liquidation')}: ${isolateLtr(lang, price)}`;

    return (
      <>
        {/* The line keeps its place while it is empty, so the details below do not move */}
        <div className={styles.current}>
          {isAmountChanged && (
            <button
              type="button"
              className={styles.currentButton}
              title={lang('Reset to Current Amount')}
              // Keeps the focus in the amount, so typing goes on
              onMouseDown={stopEvent}
              onClick={handleReset}
            >
              {lang('Current:')}{' '}
              <bdi className={styles.currentValue}>{formatPerpsInputMoney(amountInput.currentValue, currency)}</bdi>
            </button>
          )}
        </div>
        {fundingBlock ? renderFundingNotice() : (
          <div className={buildClassName(styles.details, styles.detailsEdit)}>
            <span className={styles.detailsText}>{liquidationText}</span>
            {positionSize}
          </div>
        )}
      </>
    );
  }

  // The coins the chip converts the amount of a new position to: the size its quote opens after fees, none where the fees take all of it,
  // and until the quote comes the size at the mark price, none for less than one step of the market, as on iOS and
  // Android. An empty or zero field converts to zero coins.
  function getUnitSize() {
    if (isPerpsNumber(preview?.size)) return preview.size;
    if (!hasAmount) return '0';

    return coinUnit && isPerpsNumber(amount) ? coinUnit.toSize(amount, Big.roundDown, true) : undefined;
  }

  function getUnitText() {
    if (isEdit && amountInput.isCoinUnit) {
      return formatPerpsInputMoney(hasAmount ? amountInput.currencyValue : '0', currency);
    }
    if (amountInput.isCoinUnit) return formatPerpsMoney(hasAmount && isPerpsNumber(amount) ? amount : '0', currency);
    // An edit shows what the amount is worth in coins, not the size of the position, so its tabs read the same
    if (isEdit) {
      if (!hasAmount || !isPerpsNumber(amount)) return formatPerpsQuantity(symbol, '0', markPrice);
      return coinUnit && formatPerpsQuantity(symbol, coinUnit.toSize(amount), markPrice);
    }

    // Without the price the chip shows the coins loading, as `AmountInput` does
    const size = getUnitSize();
    return size !== undefined ? formatPerpsQuantity(symbol, size, markPrice) : undefined;
  }

  function renderPayRow() {
    // The quote of a removal over the limit still tells the sum, which nobody receives
    if (isMarginReturnedRef.current) {
      const hasChange = isAmountChanged && hasAmount;
      return (
        <TradeCounterRow
          token={HYPERLIQUID_USDC}
          label={lang(hasChange ? 'You Receive' : 'You Pay or Receive')}
          amount={preview && formatPerpsPreciseNumber(preview.paymentAmount)}
          symbol={HYPERLIQUID_USDC.symbol}
          isLabelMuted={!hasChange}
        />
      );
    }

    if (preview?.kind === 'reduce') {
      const { estimatedReceiveAmount } = preview;

      return (
        <TradeCounterRow
          token={ARBITRUM_USDC_MAINNET}
          label={lang('You Receive')}
          amount={estimatedReceiveAmount !== undefined ? formatPerpsRoundedNumber(estimatedReceiveAmount) : undefined}
          symbol={ARBITRUM_USDC_MAINNET.symbol}
        />
      );
    }

    const isPaying = !isEdit || preview?.kind === 'increase' || preview?.kind === 'marginTopUp';
    const payment = preview
      && (preview.route || (kind === 'open' ? preview.openPayment : isPaying && (!depositAsset || isMargin)))
      ? getPerpsPaymentAmount(preview) : undefined;
    // The form reads the USDC the Arbitrum wallet bridges, and any other token, short; Review keeps every digit
    const isOtherToken = Boolean(preview?.route) || isPerpsSwapFunding(preview?.funding);
    const isBridgedUsdc = !isOtherToken && preview?.funding === undefined;
    let amountText = payment && (isOtherToken ? formatNumber(payment, undefined, true)
      : isBridgedUsdc ? formatPerpsRoundedNumber(payment) : formatPerpsPreciseNumber(payment));
    if (!payment && depositAsset && depositAsset.priceUsd > 0 && hasAmount) {
      const credit = kind === 'open' ? amount : preview?.kind === 'increase' ? preview.paymentAmount : undefined;
      amountText = credit && formatPerpsDepositEstimate(credit, depositAsset, kind === 'open');
    } else if (!payment && kind === 'open' && amountInput.currencyValue) {
      // A size typed in coins pays the collateral it takes
      const { currencyValue } = amountInput;
      const inputSymbol = getPerpsCurrencySymbol(currency);
      const isTokenUnit = inputSymbol === payToken.symbol || (currency.code === 'USD' && payToken.symbol === 'USDC');
      amountText = isTokenUnit ? currencyValue : `${formatCurrencyExact(currencyValue, inputSymbol)} ·`;
    }

    return (
      <TradeCounterRow
        token={payToken}
        label={lang(isPaying ? 'You Pay' : 'You Pay or Receive')}
        amount={amountText}
        symbol={payToken.symbol}
        isLabelMuted={!isPaying}
        hasCaret={canPickFunding}
        onClick={!isPreparing && canPickFunding ? openPicker : undefined}
      />
    );
  }

  function renderNetworkFee() {
    if (!shownNetworkFee || fundingBlock) return undefined;

    const { tokenId, symbol: feeSymbol, amount: feeAmount, isInsufficient } = shownNetworkFee;
    const feeText = tokenId === ARBITRUM_USDC_MAINNET.tokenId
      ? formatPerpsUsdcFeeRounded(feeAmount) : formatPerpsTokenEstimate(feeSymbol, feeAmount);

    return (
      <div className={buildClassName(styles.networkFee, isInsufficient && styles.networkFeeError)}>
        {lang('$fee_value', { fee: isolateLtr(lang, `~ ${feeText}`) })}
      </div>
    );
  }

  function renderMarginLimits() {
    if (isReducing && margin?.minimumCollateral !== undefined && margin.maxRemovableMargin !== undefined) {
      if (margin.removalRestricted || isRemovalOverLimit) return undefined;
      const { minimum } = formatPerpsMarginLimits(
        margin.minimumCollateral, amountInput.currentValue!, currency, amountInput.currencyDecimals,
      );
      return (
        <div className={styles.marginLimits}>
          <span>{lang('Max Removable')} <bdi>{formatPerpsUsdc(margin.maxRemovableMargin)}</bdi></span>
          <span>{lang('Minimum amount', { value: isolateLtr(lang, minimum) })}</span>
        </div>
      );
    }

    if (isReducing || !isFromBalance) return undefined;
    return (
      <div className={styles.marginLimits}>
        <span>{lang('PerpsBalance')} <bdi>{formatPerpsUsdc(spendableUsdc)}</bdi></span>
        {hasPerpsAmount(spendableUsdc) && (
          <Button isSmall isText isDisabled={isPreparing} onClick={handleMaxMargin}>{lang('Max')}</Button>
        )}
      </div>
    );
  }

  function renderForm() {
    const unitText = getUnitText();

    return (
      <form className={tradeStyles.form} onSubmit={handleSubmit}>
        <div ref={topCardRef} className={tradeStyles.topCard}>
          <FormHeader
            title={isEdit ? renderEditTabs() : getTitle()}
            asset={asset}
            preview={preview}
            isEdit={isEdit}
          />
          <div className={tradeStyles.amountArea}>
            <AmountInput
              value={amountInput.value}
              decimals={amountInput.decimals}
              currency={currency}
              coinSymbol={amountInput.isCoinUnit ? symbol : undefined}
              unitText={unitText}
              loadingUnit={!unitText && hasAmount ? symbol : undefined}
              onUnitToggle={coinUnit ? handleUnitToggle : undefined}
              shouldFocus={isActive && !isPickerOpen && !isLeverageModalOpen}
              canClear={!isEdit}
              action={isEdit && (
                <PercentMenu
                  isActive={isActive && !isPickerOpen}
                  percents={EDIT_FRACTIONS}
                  isDisabled={!canUseFractions}
                  onSelect={handleFractionClick}
                />
              )}
              onChange={amountInput.onChange}
              onSubmit={handleSubmit}
              onClear={handleClearClick}
            />
            {renderDetails()}
            {renderNetworkFee()}
            {renderErrorNotice()}
            {isMargin && isReducing && hasAmount && !error && !keptNotice && (
              <TradeNotice message={lang('PerpsMarginRemovalWarning')} className={styles.errorNotice} />
            )}
            {networkFee?.isInsufficient && (
              <TradeNotice
                message={lang('$dapp_insufficient_network_fee_warning', { token: networkFee.symbol })}
                actionTitle={feeBuyToken && lang('Buy %token%', { token: networkFee.symbol })}
                onActionClick={handleBuyFeeToken}
                className={styles.errorNotice}
                isWarning
              />
            )}
          </div>
        </div>
        <div ref={bodyRef} className={tradeStyles.body}>
          {!isEdit && (
            <TradePercentRow
              percents={OPEN_FRACTIONS}
              isDisabled={!canUseFractions}
              formatPercent={formatPercent}
              onSelect={handleFractionClick}
            />
          )}
          {renderPayRow()}
          {isMargin && renderMarginLimits()}
          <div ref={footerRef} className={tradeStyles.footer}>
            <Button
              isPrimary
              isSubmit
              isDisabled={!canReview}
              isLoading={isPreparing || isEstimateLoading}
              className={modalStyles.buttonFullWidth}
            >
              {fundingBlock?.buttonText ?? (
                error === 'PerpsInsufficientBalance' || error === 'PerpsInsufficientUsdc'
                  ? lang('Not Enough %symbol%', { symbol: ARBITRUM_USDC_MAINNET.symbol })
                  : lang('Continue')
              )}
            </Button>
          </div>
        </div>
      </form>
    );
  }

  function renderSlide(isSlideActive: boolean, _: boolean, currentKey: Slide) {
    if (currentKey === Slide.Tokens) {
      return (
        <TokenSelector
          isActive={isActive && isSlideActive}
          tradeDirection="buy"
          accountTokens={pickerTokens}
          externalBalance={pickerBalance}
          onTokenSelect={handleTokenSelect}
          onBack={closePicker}
          onClose={cancelPerpsTrade}
        />
      );
    }

    return renderForm();
  }

  return (
    <>
      <Transition
        name={resolveSlideTransitionName()}
        slideClassName={modalStyles.transitionSlide}
        activeKey={isPickerOpen ? Slide.Tokens : Slide.Form}
      >
        {renderSlide}
      </Transition>
      {asset && !isEdit && (
        <LeverageModal
          isOpen={isLeverageModalOpen}
          trade={trade}
          asset={asset}
          currency={currency}
          onClose={closeLeverageModal}
        />
      )}
    </>
  );
}

export default memo(withGlobal<OwnProps>((global, { trade, asset }): StateProps => ({
  position: selectCurrentAccountPerpsPosition(global, trade.assetId),
  hasOpenPreview: global.perps.trade?.preview?.kind === 'open',
  tradeBlockReason: trade.kind === 'margin'
    ? isPerpsSnapshotStale(selectCurrentAccountPerps(global)?.snapshot, asset?.dex)
      ? 'PerpsDataOutdated' : selectPerpsTradeBlockReason(global, trade.assetId, 'marginTopUp')
    : trade.kind === 'open' ? selectPerpsTradeBlockReason(global, trade.assetId, 'open') : undefined,
  usdcBalance: selectCurrentAccountTokenBalance(global, ARBITRUM_USDC_MAINNET.tokenId),
  ethBalance: selectCurrentAccountTokenBalance(global, ARBITRUM.tokenId),
  spendableUsdc: asset && selectCurrentAccountPerps(global)?.snapshot?.spendableUsdcByDex?.[asset.dex],
  depositAssets: global.perps.depositAssets,
  balancesByTokenId: selectCurrentAccountState(global)?.balances?.byTokenId,
  availableChains: selectCurrentAccount(global)?.byChain,
  tokensByTokenId: global.tokenInfo.byTokenId,
  swapAssetsByTokenId: global.swapTokenInfo.byTokenId,
  isSwapDisabled: selectIsSwapDisabled(global),
  baseCurrency: global.settings.baseCurrency,
  currencyRates: global.currencyRates,
  currency: selectPerpsCurrency(global),
}))(TradeForm));

/**
 * The coins of the market as the unit of the amount field, where the amount is the size of the position, as on Android.
 * A size takes its value at the mark price divided by the leverage as collateral. An edit starts from the size and the
 * collateral of the open position, and the coins it adds or removes take or return collateral at the same rate.
 */
function buildCoinUnit(
  symbol: string,
  decimals: number | undefined,
  markPrice: string | undefined,
  leverage: number,
): PerpsCoinUnit | undefined {
  if (decimals === undefined || !isPerpsNumber(markPrice) || !Big(markPrice).gt(0) || !(leverage > 0)) return undefined;

  const marginPrice = Big(markPrice).div(leverage);
  const smallestSize = Big(1).div(Big(10).pow(decimals));

  return {
    symbol,
    decimals,
    toDollars: (size) => Big(size).times(marginPrice).round(PERPS_AMOUNT_DECIMALS, Big.roundDown).toFixed(),
    toSize(dollars, rounding: RoundingMode = Big.roundDown, canBeZero?: boolean) {
      const size = Big(dollars).div(marginPrice);
      if (!size.gt(0)) return '0';

      // A positive amount in the field never turns into zero coins
      const rounded = size.round(decimals, rounding);
      return (rounded.gt(0) || canBeZero ? rounded : smallestSize).toFixed();
    },
  };
}

/**
 * The coins of the market as the unit of the amount of an open position, the same on both tabs: what the money is worth
 * at the mark price, with no leverage and none of the market's size steps
 */
function buildValueCoinUnit(symbol: string, markPrice?: string): PerpsCoinUnit | undefined {
  if (!isPerpsNumber(markPrice) || !Big(markPrice).gt(0)) return undefined;

  const price = Big(markPrice);
  // Enough digits to tell one cent from another: a coin of $100,000 takes seven
  const decimals = Math.min(Math.max(Math.ceil(Math.log10(Number(markPrice))) + 2, 0), MAX_VALUE_COIN_DECIMALS);

  return {
    symbol,
    decimals,
    toDollars: (coins) => Big(coins).times(price).round(PERPS_AMOUNT_DECIMALS, Big.roundDown).toFixed(),
    // From whole cents, as the field shows the amount, so the exact margin and its cents make the same coins
    toSize: (dollars, rounding: RoundingMode = Big.roundDown) => (
      Big(dollars).round(PERPS_AMOUNT_DECIMALS, rounding).div(price).round(decimals, rounding).toFixed()
    ),
  };
}

function getWalletFundingValue(tokenId: string) {
  return tokenId === ARBITRUM_USDC_MAINNET.tokenId ? 'bridge' : tokenId;
}

/** An increase paid through a route spends the token itself for the dollars it adds, so the wallet has to hold it */
function getRouteIncreaseAmountError(
  preview?: ApiPerpsQuote, depositAsset?: ApiPerpsDepositAsset, originBalance?: string,
): ReturnType<typeof getOpenAmountError> {
  if (!preview?.route || !depositAsset || !isPerpsNumber(originBalance)
    || Big(preview.route.amountIn).lte(originBalance)) return undefined;

  return {
    error: 'PerpsInsufficientDeposit',
    errorDetails: { symbol: depositAsset.symbol, availableBalance: originBalance },
  };
}

function getOpenAmountError(
  { amount, preview }: PerpsTradeState, available: string | undefined,
  isFromBalance: boolean, depositAsset?: ApiPerpsDepositAsset, originBalance?: string,
) {
  const payment = preview?.openPayment;
  if (depositAsset && !payment) return undefined;
  const required = payment?.fee ? payment.amount : amount;
  const balance = depositAsset && payment?.fee ? originBalance : available;
  if (!isPerpsNumber(balance) || Big(required).lte(balance)) return undefined;

  if (depositAsset) {
    return {
      error: 'PerpsInsufficientDeposit',
      errorDetails: { symbol: depositAsset.symbol, availableBalance: originBalance },
    };
  }

  return {
    error: isFromBalance ? 'PerpsInsufficientBalance' : 'PerpsInsufficientUsdc',
    errorDetails: { availableBalance: available, requiredBalance: required },
  };
}
