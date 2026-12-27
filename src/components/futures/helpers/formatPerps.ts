import type {
  ApiFuturesActivityOperation,
  ApiPerpsDepositAsset,
  ApiPerpsFill,
  ApiPerpsMarginTopUpActivity,
  ApiPerpsMarketAsset,
  ApiPerpsOperation,
  ApiPerpsOperationKind,
  ApiPerpsPositionSide,
  ApiPerpsQuote,
} from '../../../api/types';
import type { PerpsStoppedProceedsWithdrawal, PerpsUncertainStep } from '../../../global/helpers/perps';
import type { PerpsCurrency, PerpsErrorDetails } from '../../../global/types';
import type { RoundingMode } from '../../../lib/big.js';
import type { LangFn } from '../../../util/langProvider';

import {
  ARBITRUM, ARBITRUM_USDC_MAINNET, CURRENCIES, DEFAULT_PRICE_CURRENCY, SENSITIVE_DATA_MASK,
} from '../../../config';
import { Big } from '../../../lib/big.js';
import {
  getPerpsAssetIdSymbol,
  getPerpsErrorKey,
  isPerpsNumber,
  isPerpsPartialFill,
  isPerpsWithdrawalRejected,
  PERPS_AMOUNT_DECIMALS,
} from '../../../global/helpers/perps';
import { getAssetAmountFractionDigits } from '../../../util/assetPrecision';
import { formatTimeUnit } from '../../../util/dateFormat';
import {
  formatCurrency,
  formatCurrencyExact,
  formatCurrencyExtended,
  formatCurrencySimple,
  formatNumber,
  getIsCurrencySymbolAtStart,
  getShortCurrencySymbol,
  MISSING_VALUE,
} from '../../../util/formatNumber';
import { toNativeDigits } from '../../../util/nativeDigits';
import { isolateLtr } from '../../../util/stringFormat';
import { getPerpsOpenTokenPrice, isPerpsMarginChange, isPerpsSwapFunding } from '../../../api/common/perps';

const ONE_CENT = '0.01';
// Hyperliquid rejects an order worth less than this, in dollars
const MIN_ORDER_VALUE = '10';
const QUANTITY_DECIMALS = 12;
const FUNDING_DECIMALS = 6;
// The example of the Invested hint: margin and the size it buys at 5x, in whole units of the base currency
const INVESTED_HINT_AMOUNT = '100';
const INVESTED_HINT_SIZE = '500';

const SIDE_LABEL_KEYS: Record<ApiPerpsPositionSide, string> = {
  long: 'Long',
  short: 'Short',
};

const OPERATION_TITLE_KEYS: Record<ApiPerpsOperationKind, string> = {
  open: 'Open Position',
  increase: 'Increase Position',
  reduce: 'Reduce Position',
  close: 'Close Position',
  leverage: 'PerpsChangeLeverage',
  marginTopUp: 'Add Margin',
  marginRemoval: 'Remove Margin',
};
const ORDER_IN_PROGRESS_KEYS = {
  open: 'Opening %leverage% %side% %asset%',
  increase: 'Increasing %leverage% %side% %asset%',
  reduce: 'Reducing %leverage% %side% %asset%',
  close: 'Closing %leverage% %side% %asset%',
};
const ORDER_SIDE_KEYS: Record<ApiPerpsPositionSide, string> = {
  long: '$perps_feedback_long',
  short: '$perps_feedback_short',
};

export function getSideLabel(lang: LangFn, side: ApiPerpsPositionSide) {
  return lang(SIDE_LABEL_KEYS[side]);
}

export function formatLeverage(leverage: number) {
  return toNativeDigits(`${leverage}x`);
}

/** The leverage and the side, as in "5x Long" */
export function formatLeverageDirection(lang: LangFn, leverage: number, side: ApiPerpsPositionSide) {
  return lang('$perps_leverage_direction', [toNativeDigits(String(leverage)), getSideLabel(lang, side)]) as string;
}

/** The hint of Invested, whose example is in the base currency without a rate, as in "100 ₽" */
export function getPerpsInvestedHint(lang: LangFn, currency: PerpsCurrency) {
  const symbol = getPerpsCurrencySymbol(currency);

  return lang('$perps_invested_hint', {
    amount: isolateLtr(lang, formatCurrencySimple(INVESTED_HINT_AMOUNT, symbol)),
    size: isolateLtr(lang, formatCurrencySimple(INVESTED_HINT_SIZE, symbol)),
  }) as string;
}

/** The ticker, the leverage and the side, as in "BTC 5x Long" */
export function formatPositionLabel(lang: LangFn, symbol: string, leverage: number, side: ApiPerpsPositionSide) {
  // An isolated ticker leaves the direction of the line to the translated words after it
  return `${isolateLtr(lang, symbol)} ${formatLeverageDirection(lang, leverage, side)}`;
}

export function getPerpsAssetName(asset: Pick<ApiPerpsMarketAsset, 'displayName' | 'symbol'>) {
  return asset.displayName ?? asset.symbol;
}

/** The ticker of a market before the catalogue loads, as in "SKHX" for the coin "xyz:SKHX" of a HIP-3 market */
export function getPerpsCoinSymbol(coin: string) {
  return coin.slice(coin.indexOf(':') + 1);
}

export function formatOrderInProgressTitle(
  lang: LangFn, kind: keyof typeof ORDER_IN_PROGRESS_KEYS, symbol: string, leverage: number, side: ApiPerpsPositionSide,
) {
  return lang(ORDER_IN_PROGRESS_KEYS[kind], {
    leverage: formatLeverage(leverage), side: lang(ORDER_SIDE_KEYS[side]), asset: symbol,
  }) as string;
}

const ORDER_ACTIVITY_TITLE_KEYS = {
  open: {
    done: '$perps_activity_opened', underWay: '$perps_activity_opening', failed: '$perps_activity_open_action',
  },
  increase: {
    done: '$perps_activity_increased',
    underWay: '$perps_activity_increasing',
    failed: '$perps_activity_increase_action',
  },
  reduce: {
    done: '$perps_activity_reduced', underWay: '$perps_activity_reducing', failed: '$perps_activity_reduce_action',
  },
  close: {
    done: '$perps_activity_closed', underWay: '$perps_activity_closing', failed: '$perps_activity_close_action',
  },
} as const;
const FILL_EVENT_KINDS = {
  opened: 'open',
  increased: 'increase',
  reduced: 'reduce',
  closed: 'close',
} as const;

type PerpsActivityPhase = keyof typeof ORDER_ACTIVITY_TITLE_KEYS['open'];

export function getOperationTitle(lang: LangFn, kind: ApiPerpsOperationKind) {
  return lang(OPERATION_TITLE_KEYS[kind]);
}

export function formatPerpsPreciseAmount(value: string | undefined, symbol: string) {
  return isPerpsNumber(value) ? formatCurrencySimple(formatPerpsPreciseNumber(value), symbol) : MISSING_VALUE;
}

/** Converted fees and funding can need more fractional digits than the original USDC amount */
export function formatPerpsPreciseNumber(value: string, currency?: PerpsCurrency) {
  const decimals = Math.max(ARBITRUM_USDC_MAINNET.decimals, currency ? CURRENCIES[currency.code].decimals : 0);
  const amount = Big(value);
  const rounded = amount.round(Math.max(decimals, 1 - amount.e), Big.roundHalfUp);

  return formatNumber(rounded, decimals, true, true);
}

export function formatPerpsUsdc(value?: string) {
  return formatPerpsPreciseAmount(value, ARBITRUM_USDC_MAINNET.symbol);
}

/**
 * The Arbitrum gas of the deposit an order makes, or `undefined` for an order that deposits nothing and pays no gas.
 * A wallet without enough ETH pays the gas in USDC, which reads to the cent with `shouldRoundUsdc`, as on the order
 * form. A deposit the SDK could not estimate shows a dash.
 */
export function formatPerpsNetworkFee(quote: ApiPerpsQuote, currency: PerpsCurrency, shouldRoundUsdc = false) {
  const { originNetworkFee, estimatedNetworkFeeUsdc, estimatedNetworkFeeUsd, estimatedNetworkFeeEth } = quote;
  if (originNetworkFee) return formatPerpsTokenEstimate(originNetworkFee.symbol, originNetworkFee.amount);
  if (isPerpsSwapFunding(quote.funding)) return undefined;
  if (isPerpsNumber(estimatedNetworkFeeUsdc)) {
    return shouldRoundUsdc
      ? formatPerpsUsdcFeeRounded(estimatedNetworkFeeUsdc)
      : formatPerpsTokenEstimate(ARBITRUM_USDC_MAINNET.symbol, estimatedNetworkFeeUsdc);
  }
  if (isPerpsNumber(estimatedNetworkFeeUsd)) return formatPerpsFeeRounded(estimatedNetworkFeeUsd, currency);
  if (isPerpsNumber(estimatedNetworkFeeEth)) return formatPerpsTokenEstimate(ARBITRUM.symbol, estimatedNetworkFeeEth);

  // A reduce or a close returns the margin, and the Hyperliquid balance pays without a deposit
  const isDeposit = quote.funding !== 'balance' && quote.receiveStatus !== 'pending' && Number(quote.paymentAmount) > 0;

  return isDeposit ? MISSING_VALUE : undefined;
}

/** The form estimates the payment locally. Review prices the swap and its network fee. */
export function formatPerpsDepositEstimate(
  amount: string, asset: Pick<ApiPerpsDepositAsset, 'tokenId' | 'priceUsd' | 'decimals'>, isOpening = false,
) {
  if (!(asset.priceUsd > 0) || !isPerpsNumber(amount) || !Big(amount).gt(0)) return undefined;

  const price = isOpening ? getPerpsOpenTokenPrice(asset.tokenId, asset.priceUsd) : asset.priceUsd;
  const tokens = Big(amount).div(price).round(asset.decimals, Big.roundDown);
  return tokens.gt(0) ? formatNumber(tokens, tokens.lt(1) ? 4 : 2, !isOpening) : undefined;
}

/** A dollar amount from the SDK in the base currency of the user */
export function convertPerpsMoney(value: string, { rate }: PerpsCurrency) {
  return Big(value).mul(rate).toString();
}

export function getPerpsCurrencySymbol({ code }: PerpsCurrency) {
  return getShortCurrencySymbol(code);
}

/** Equity uses separate counters for the whole and fractional parts, with the sign before a leading symbol. */
export function getPerpsEquityParts(value: string | undefined, currency: PerpsCurrency) {
  if (value === undefined) return { wholePart: MISSING_VALUE };

  const [wholePart, fractionPart] = formatNumber(convertPerpsMoney(value, currency)).split('.');
  const symbol = getPerpsCurrencySymbol(currency);
  if (!getIsCurrencySymbolAtStart(symbol)) return { wholePart, fractionPart, suffix: symbol };

  const isNegative = wholePart.startsWith('-');
  return {
    prefix: isNegative ? `-${symbol}` : symbol,
    wholePart: isNegative ? wholePart.slice(1) : wholePart,
    fractionPart,
  };
}

/**
 * The fraction digits of the order amount field. The form holds whole cents, so more decimals would only add noise, as
 * in "15.896908747 GRAM": the field keeps the fewest that still tell one cent apart at the current rate, and never more
 * than the currency has.
 */
export function getPerpsInputDecimals({ code, rate }: PerpsCurrency) {
  const maxDecimals = CURRENCIES[code].decimals;
  const cent = Big(rate).div(100);
  let decimals = 0;
  while (decimals < maxDecimals && cent.lt(Big('0.1').pow(decimals))) decimals++;

  return decimals;
}

/**
 * A dollar amount from the SDK, as Hyperliquid quotes every market and settles every position in USDC, shown in the
 * base currency of the user. A missing or broken value shows a dash, never zero.
 */
export function formatPerpsMoney(value: string | undefined, currency: PerpsCurrency) {
  if (!isPerpsNumber(value)) return MISSING_VALUE;

  return formatCurrency(convertPerpsMoney(value, currency), getPerpsCurrencySymbol(currency));
}

/** Hyperliquid quotes up to five significant digits, with a separate decimal limit for each USD market. */
export function formatPerpsPrice(value: string | undefined, currency: PerpsCurrency, szDecimals?: number) {
  if (!isPerpsNumber(value)) return MISSING_VALUE;

  const price = Big(convertPerpsMoney(value, currency));
  const limit = currency.code === DEFAULT_PRICE_CURRENCY && szDecimals !== undefined ? 6 - szDecimals : Infinity;
  const decimals = Math.max(0, Math.min(limit, 4 - price.e));
  const rounded = price.round(decimals, Big.roundHalfUp);
  return formatCurrencyExact((rounded.eq(0) ? price.prec(5) : rounded).toFixed(), getPerpsCurrencySymbol(currency));
}

/** Small BTC positions need at least two significant digits to distinguish collateral from leveraged size */
export function roundPerpsAmount(amount: string, currency?: PerpsCurrency) {
  const value = Big(amount);
  const { amountDecimals } = CURRENCIES[currency?.code ?? DEFAULT_PRICE_CURRENCY];
  if (amountDecimals > PERPS_AMOUNT_DECIMALS) {
    return value.round(Math.max(amountDecimals, 1 - value.e), Big.roundHalfUp);
  }

  return value.abs().lt(ONE_CENT) ? value.prec(2) : value.round(PERPS_AMOUNT_DECIMALS, Big.roundHalfUp);
}

/**
 * An amount rounded to its cents, with no trailing zeros, as the lists and receipts of the wallet show amounts. Only a
 * hero, as the balance on the wallet card, shows them.
 */
export function formatPerpsRoundedNumber(amount: string, currency?: PerpsCurrency) {
  const { decimals } = CURRENCIES[currency?.code ?? DEFAULT_PRICE_CURRENCY];
  return formatNumber(roundPerpsAmount(amount, currency), decimals, true);
}

/**
 * A value in the base currency as the asset rows of the wallet show it: up to two fraction digits from 1, rounded half
 * up, and up to two significant digits below 1
 */
export function formatPerpsAssetValue(value: string | undefined, currency: PerpsCurrency) {
  if (!isPerpsNumber(value)) return MISSING_VALUE;

  return formatCurrency(convertPerpsMoney(value, currency), getPerpsCurrencySymbol(currency), undefined, true);
}

export function formatPerpsMoneyRounded(value: string | undefined, currency: PerpsCurrency) {
  if (!isPerpsNumber(value)) return MISSING_VALUE;

  return formatCurrencySimple(
    formatPerpsRoundedNumber(convertPerpsMoney(value, currency), currency), getPerpsCurrencySymbol(currency),
  );
}

/** An amount already in the base currency, as the amount field holds it */
export function formatPerpsInputMoney(value: string | undefined, currency: PerpsCurrency) {
  return isPerpsNumber(value) ? formatCurrencyExact(value, getPerpsCurrencySymbol(currency)) : MISSING_VALUE;
}

export function formatPerpsSignedMoneyRounded(value: string | undefined, currency: PerpsCurrency, kind?: 'funding') {
  if (!isPerpsNumber(value)) return MISSING_VALUE;

  const amount = Big(convertPerpsMoney(value, currency));
  const absolute = amount.abs().toFixed();
  const symbol = getPerpsCurrencySymbol(currency);
  const formatted = kind === 'funding'
    ? formatPerpsPreciseNumber(absolute, currency)
    : formatPerpsRoundedNumber(absolute, currency);
  const text = formatCurrencySimple(formatted, symbol);
  return amount.eq(0) ? text : `${amount.lt(0) ? '−' : '+'}\u202F${text}`;
}

export function formatPerpsFeedbackMoney(value: string, currency: PerpsCurrency, shouldShowSign?: boolean) {
  return shouldShowSign ? formatPerpsSignedMoneyRounded(value, currency) : formatPerpsMoneyRounded(value, currency);
}

export function formatPerpsUsdcRounded(value?: string) {
  if (!isPerpsNumber(value)) return MISSING_VALUE;

  return formatCurrencySimple(formatPerpsRoundedNumber(value), ARBITRUM_USDC_MAINNET.symbol);
}

/** The paymaster's network fee in Arbitrum USDC on the order form, to the cent as the transfer it is paid with */
export function formatPerpsUsdcFeeRounded(value: string) {
  return toNativeDigits(formatPerpsUsdcRounded(value));
}

export function formatPerpsFeeRounded(value: string | undefined, currency: PerpsCurrency) {
  if (!isPerpsNumber(value)) return MISSING_VALUE;

  const amount = formatPerpsPreciseNumber(convertPerpsMoney(value, currency), currency);
  return formatCurrencySimple(amount, getPerpsCurrencySymbol(currency));
}

/** A signed dollar amount, as in "+ $30". Zero has no sign. */
export function formatPerpsSignedMoney(value: string | undefined, currency: PerpsCurrency) {
  if (!isPerpsNumber(value)) return MISSING_VALUE;

  const amount = Big(value);
  if (amount.eq(0)) return formatPerpsMoney(value, currency);

  return formatCurrencyExtended(
    convertPerpsMoney(value, currency), getPerpsCurrencySymbol(currency), false, undefined, amount.lt(0),
  );
}

/**
 * The profit or loss of a position, or of all of them, as the value shown less the Invested shown, in the base
 * currency, so the three always add up on screen: the value cut down, as the balance on the wallet card, and Invested
 * rounded half up, as `formatPerpsAssetValue` shows it
 */
export function getPerpsShownPnl(equity: string, invested: string, currency: PerpsCurrency) {
  const value = roundPerpsShownAmount(convertPerpsMoney(equity, currency), Big.roundDown);

  return value.minus(roundPerpsShownAmount(convertPerpsMoney(invested, currency), Big.roundHalfUp)).toFixed();
}

/** A profit or loss of `getPerpsShownPnl`, with its sign unless `isUnsigned` */
export function formatPerpsShownPnl(pnl: string, currency: PerpsCurrency, isUnsigned?: boolean) {
  const symbol = getPerpsCurrencySymbol(currency);
  const amount = Big(pnl);
  if (isUnsigned || amount.eq(0)) return formatCurrency(amount.abs(), symbol);

  return formatCurrencyExtended(pnl, symbol, false, undefined, amount.lt(0));
}

/** The colour role of a signed amount. Zero is neutral. */
export function getPerpsValueTone(value?: string): 'positive' | 'negative' | undefined {
  if (!isPerpsNumber(value)) return undefined;

  const amount = Big(value);
  if (amount.eq(0)) return undefined;

  return amount.gt(0) ? 'positive' : 'negative';
}

/** The caption of a realized result. A zero result is a profit, as on iOS. */
export function getPerpsPnlCaptionKey(value?: string) {
  if (!isPerpsNumber(value)) return 'Profit and Loss';

  return getPerpsValueTone(value) === 'negative' ? 'Loss' : 'Profit';
}

/** A profit or a loss that the review expects, until the trade tells the one it made, so it never reads as the result */
export function getPerpsExpectedPnlCaptionKey(value: string) {
  return getPerpsValueTone(value) === 'negative' ? 'Est. Loss' : 'Est. Profit';
}

export function formatPerpsTokenEstimate(symbol: string, value: string) {
  if (!isPerpsNumber(value)) return MISSING_VALUE;

  return toNativeDigits(formatCurrencyExact(Big(value).abs().prec(5, Big.roundHalfUp).toFixed(), symbol));
}

/** A coin amount, as in "1,250.005 BTC" */
/**
 * An amount of a market's coin, such as a position's size, with the digits the wallet shows a token of its price
 * with (`getAssetAmountFractionDigits`), as iOS and Android show it: four significant ones for a coin of $1,000 and
 * more, such as BTC, two for one of a dollar, none for a cheap one in whole coins. Without the price, every digit of
 * the size.
 */
export function formatPerpsQuantity(symbol: string, value?: string, priceUsd?: string) {
  if (!isPerpsNumber(value)) return MISSING_VALUE;

  const amount = Big(value).abs();
  const price = Number(priceUsd);
  const fractionDigits = price > 0
    ? getAssetAmountFractionDigits({ priceUsd: price }, amount.toString())
    : QUANTITY_DECIMALS;

  return toNativeDigits(formatCurrency(amount, symbol, fractionDigits, false, true));
}

/** An amount the SDK reports in full precision, rounded for a notice, as in "0.000125" */
export function formatPerpsRequiredAmount(value: string) {
  if (!isPerpsNumber(value)) return MISSING_VALUE;

  return toNativeDigits(Big(value).round(FUNDING_DECIMALS, Big.roundHalfUp).toFixed());
}

/** `slippage` is a fraction of the price, such as 0.005 for 0.5% */
export function formatPerpsSlippage(slippage: number) {
  return toNativeDigits(`${Big(slippage).times(100).toFixed()}%`);
}

/** `slippage` is a fraction of the price; a negative one is a worse price for the user */
export function formatPerpsFillSlippage(slippage: string) {
  const percent = Big(slippage).times(100).round(2, Big.roundHalfUp);
  const sign = percent.gt(0) ? '+' : percent.lt(0) ? '−' : '';

  return toNativeDigits(`${sign}${percent.abs().toFixed()}%`);
}

/** A ratio from the SDK, such as `returnOnEquity`, as a percentage to two fraction digits without their trailing zeros */
export function formatPerpsReturnPercent(ratio?: string) {
  if (!isPerpsNumber(ratio)) return undefined;

  const percent = Big(ratio).abs().times(100);
  const text = percent.gt(0) && percent.lt('0.01') ? '<0.01' : percent.round(2, Big.roundHalfUp).toFixed();
  return toNativeDigits(`${text}%`);
}

/** The funding rate of the market, as in "0.0013%" */
export function formatPerpsFundingPercent({ context }: ApiPerpsMarketAsset) {
  if (!isPerpsNumber(context.fundingPercent)) return MISSING_VALUE;

  return toNativeDigits(`${Big(context.fundingPercent).round(FUNDING_DECIMALS, Big.roundHalfUp).toFixed()}%`);
}

/** The funding rate together with its interval, as in "0.0013% · 1h" */
export function formatPerpsFundingRate(lang: LangFn, asset: ApiPerpsMarketAsset) {
  const rate = formatPerpsFundingPercent(asset);
  const { fundingIntervalHours } = asset.context;
  if (rate === MISSING_VALUE) return rate;

  const isolatedRate = isolateLtr(lang, rate);
  if (!fundingIntervalHours) return isolatedRate;

  return `${isolatedRate} · ${formatTimeUnit(lang.code!, fundingIntervalHours, 'hour')}`;
}

// The payment equivalent uses the dollars the displayed size takes after rounding up to a whole lot.
type FormatCoinMinimum = (minimum: string) => { amount: string; dollars: string };

export function getPerpsErrorText(
  lang: LangFn,
  currency: PerpsCurrency,
  code?: string,
  details?: PerpsErrorDetails,
  formatMinimum?: FormatCoinMinimum,
  payment?: Pick<ApiPerpsDepositAsset, 'symbol' | 'priceUsd'>,
) {
  if (code === 'PerpsOrderTooSmall') {
    return lang('$perps_order_too_small', {
      amount: isolateLtr(lang, formatPerpsMinimumOrderValue(currency)),
    }) as string;
  }

  return (code && details && getPerpsErrorDetailsText(lang, code, details, currency, formatMinimum, payment))
    || lang(getPerpsErrorKey(code));
}

export function getOperationMessage(lang: LangFn, operation: ApiPerpsOperation, currency: PerpsCurrency) {
  if (isPerpsWithdrawalRejected(operation)) return getPerpsErrorText(lang, currency, operation.error);
  if (operation.kind === 'withdraw') return getWithdrawalMessage(lang, operation, currency);

  switch (operation.state) {
    case 'running':
      return lang('PerpsProcessing');
    case 'partial':
      return lang('PerpsWithdrawalPending');
    case 'unknown':
      return lang('PerpsExecutionUnknown');
    case 'failed':
      if (isPerpsMarginChange(operation.kind)) return getPerpsErrorText(lang, currency, operation.error);
      if (getPerpsErrorKey(operation.error) === 'PerpsUnavailable') {
        return lang(operation.kind === 'open' || operation.kind === 'increase'
          ? 'PerpsOrderNotPlaced' : 'PerpsWithdrawalLeftOnBalance');
      }
      return getPerpsErrorText(lang, currency, operation.error);
    default:
      return lang(operation.error === 'PerpsPartialFill' ? 'PerpsPartialFill' : 'PerpsReconciled');
  }
}

/**
 * The title of an order's row in Activity, as a swap's: its trade's once done, as "Opened BTC", in the present
 * while the order is under way, as "Opening BTC", and what didn't happen once it failed, as "Opening BTC" beside
 * "Failed". One that stopped where what it did may have gone through reads as under way, beside where to look. A
 * withdrawal and a change of the leverage have their banner's title.
 */
export function getOperationActivityTitle(
  lang: LangFn, operation: ApiPerpsOperation | ApiPerpsMarginTopUpActivity,
  symbol: string | undefined,
  phase: PerpsActivityPhase,
  isUncertain?: boolean,
) {
  if (operation.kind === 'marginRemoval') {
    return formatTitleWithSymbol(lang(phase === 'done' && !isUncertain ? 'Margin Removed' : 'Remove Margin'), symbol);
  }
  if (operation.kind === 'marginTopUp') {
    return formatTitleWithSymbol(lang(phase === 'done' && !isUncertain ? 'Margin Added' : 'Add Margin'), symbol);
  }
  if (operation.kind === 'withdraw' || operation.kind === 'leverage') {
    return getOperationBannerTitle(lang, operation, operation.kind === 'withdraw' ? undefined : symbol);
  }
  // A close filled in part left the position open, as a reduce does
  const kind = operation.kind === 'close' && isPerpsPartialFill(operation) ? 'reduce' : operation.kind;

  return lang(ORDER_ACTIVITY_TITLE_KEYS[kind][isUncertain ? 'underWay' : phase], {
    // Before the market loads, the asset's ID names it, as `hyperliquid:hl:BTC` names BTC
    asset: symbol ?? getPerpsAssetIdSymbol(operation.assetId),
  }) as string;
}

/**
 * What didn't happen once a withdrawal stopped, of the balance or of an order's proceeds, as "Couldn't Withdraw 12 USDC",
 * as on iOS and Android
 */
export function getWithdrawalFailedTitle(lang: LangFn, amount?: string) {
  return isPerpsNumber(amount)
    ? lang('$operation_withdrawal_failed_title', { amount: isolateLtr(lang, formatPerpsUsdc(amount)) }) as string
    : lang('PerpsWithdrawalFailedTitle');
}

/**
 * The title of a perps row of the wallet feed, as the Futures feed names the same trade, as in "Closed BTC" or
 * "Closing BTC"
 */
export function getFuturesActivityTitle(
  lang: LangFn, { kind, isMarginTopUp }: ApiFuturesActivityOperation, symbol: string, phase: PerpsActivityPhase,
) {
  switch (kind) {
    case 'leverage':
      if (isMarginTopUp) return formatTitleWithSymbol(lang(phase === 'done' ? 'Margin Added' : 'Add Margin'), symbol);
      return lang('$futures_operation_leverage');
    case 'liquidate':
      return lang('$perps_activity_liquidated', { asset: symbol }) as string;
    default:
      return lang(ORDER_ACTIVITY_TITLE_KEYS[kind][phase], { asset: symbol }) as string;
  }
}

/** The title of a trade in Activity, as "Closed BTC", or of the order that failed to make it, as "Closing BTC" */
export function getFillActivityTitle(lang: LangFn, fill: ApiPerpsFill, symbol: string) {
  if (!fill.eventKind) return symbol;
  if (fill.isPartialLiquidation) return lang('$perps_activity_partially_liquidated', { asset: symbol }) as string;
  if (fill.status === 'failed' && fill.eventKind !== 'liquidated') {
    return lang(ORDER_ACTIVITY_TITLE_KEYS[FILL_EVENT_KINDS[fill.eventKind]].failed, { asset: symbol }) as string;
  }

  return lang(`$perps_activity_${fill.eventKind}`, { asset: symbol }) as string;
}

/**
 * What an order or a withdrawal reads as once the outcome of its step is unknown: what it read as while that step ran,
 * as "Closing 2x Long BTC", "Adding 10 USDC" or "Withdrawing 12 USDC", on its banner and its toast
 */
export function getUncertainOperationTitle(
  lang: LangFn,
  operation: ApiPerpsOperation,
  step: PerpsUncertainStep,
  { quote, symbol, isSensitiveDataHidden, stoppedWithdrawal }: {
    quote?: ApiPerpsQuote;
    symbol?: string;
    isSensitiveDataHidden?: boolean;
    /** The withdrawal of an order's proceeds that stopped, whose amount alone is what it sent, when known */
    stoppedWithdrawal?: PerpsStoppedProceedsWithdrawal;
  },
) {
  if (step === 'withdrawal') {
    const amount = stoppedWithdrawal
      ? stoppedWithdrawal.amount
      : operation.balanceWithdrawal?.receiveAmount ?? operation.withdrawalAmount;
    // A withdrawal that never learned its amount names none, rather than the order's estimate or a dash
    if (!isPerpsNumber(amount)) return lang('Futures Withdrawal');

    return lang('$perps_withdrawing', {
      amount: isolateLtr(lang, isSensitiveDataHidden ? SENSITIVE_DATA_MASK : formatPerpsUsdc(amount)),
    }) as string;
  }
  if (step === 'deposit' && quote) {
    return lang('$perps_adding', {
      amount: isolateLtr(lang, isSensitiveDataHidden ? SENSITIVE_DATA_MASK : formatPerpsUsdc(quote.paymentAmount)),
    }) as string;
  }

  const { kind } = operation;

  return symbol && quote && kind !== 'leverage' && !isPerpsMarginChange(kind) && kind !== 'withdraw'
    ? formatOrderInProgressTitle(lang, kind, symbol, quote.leverage, quote.side)
    : getOperationBannerTitle(lang, operation, symbol);
}

/** The operation and its market, as in "Increase Position · BTC" */
export function getOperationBannerTitle(lang: LangFn, operation: ApiPerpsOperation, symbol?: string) {
  if (operation.kind === 'withdraw') return formatTitleWithSymbol(lang('Withdrawal'), ARBITRUM_USDC_MAINNET.symbol);

  const title = operation.kind === 'leverage' ? lang('Edit Position') : getOperationTitle(lang, operation.kind);

  return formatTitleWithSymbol(title, symbol);
}

/** A title together with its market, as in "Increase Position · BTC" */
function formatTitleWithSymbol(title: string, symbol?: string) {
  return symbol ? `${title} · ${symbol}` : title;
}

function formatPerpsMinimumOrderValue(currency: PerpsCurrency) {
  return formatPerpsMinimumFieldValue(MIN_ORDER_VALUE, currency);
}

// A dollar minimum in the currency of the amount field, rounded up on its precision so that typing it passes
function formatPerpsMinimumFieldValue(
  minimum: string, currency: PerpsCurrency, decimals = getPerpsInputDecimals(currency),
) {
  return formatPerpsFieldAmount(
    Big(convertPerpsMoney(minimum, currency)).round(decimals, Big.roundUp), currency, decimals,
  );
}

/**
 * What the margin of a position can lose: the least that must stay, and the most that can go, or `undefined` for none.
 * The field takes whole cents, so the least is rounded up to pass once typed. The most is what that leaves of `current`,
 * the margin as the field shows it, so taking it off the amount on screen passes too.
 */
export function formatPerpsMarginLimits(
  minimum: string, current: string, currency: PerpsCurrency, decimals = getPerpsInputDecimals(currency),
) {
  const minimumCents = Big(minimum).round(PERPS_AMOUNT_DECIMALS, Big.roundUp).toFixed();
  const least = Big(convertPerpsMoney(minimumCents, currency)).round(decimals, Big.roundUp);
  const most = Big(current).minus(least);

  return {
    minimum: formatPerpsFieldAmount(least, currency, decimals),
    removable: most.gt(0) ? formatPerpsFieldAmount(most, currency, decimals) : undefined,
  };
}

function formatPerpsFieldAmount(amount: Big, currency: PerpsCurrency, decimals: number) {
  return toNativeDigits(formatCurrency(amount, getPerpsCurrencySymbol(currency), decimals));
}

// Rounds up to about four significant digits, and to no less than whole cents
function formatPaymentMinimum(minimum: string, priceUsd: number) {
  const amount = Big(minimum).div(priceUsd);
  if (!amount.gt(0)) return toNativeDigits(amount.toFixed());

  const decimals = Math.max(PERPS_AMOUNT_DECIMALS, 3 - Math.floor(Math.log10(amount.toNumber())));

  return toNativeDigits(amount.round(decimals, Big.roundUp).toFixed());
}

function getPerpsErrorDetailsText(
  lang: LangFn,
  code: string,
  details: PerpsErrorDetails,
  currency: PerpsCurrency,
  formatMinimum?: FormatCoinMinimum,
  payment?: Pick<ApiPerpsDepositAsset, 'symbol' | 'priceUsd'>,
) {
  const { minimumAmount, isMinimumExclusive, minimumReduction, requiredBalance, availableBalance } = details;

  if (code === 'PerpsAmountTooSmall' && minimumAmount !== undefined) {
    const minimum = getPerpsShownMinimum(minimumAmount, isMinimumExclusive);
    const coin = formatMinimum?.(minimum);
    let amount = coin?.amount ?? formatPerpsMinimumFieldValue(minimum, currency);
    if (payment && payment.symbol !== ARBITRUM_USDC_MAINNET.symbol && payment.priceUsd > 0) {
      const equivalent = formatPaymentMinimum(coin?.dollars ?? minimum, payment.priceUsd);
      amount += ` (${equivalent} ${payment.symbol})`;
    }

    return lang('$perps_minimum_value', { amount: isolateLtr(lang, amount) }) as string;
  }
  if (code === 'PerpsAmountTooSmall' && minimumReduction !== undefined) {
    return lang('$perps_minimum_reduction', { amount: formatPerpsRequiredAmount(minimumReduction) }) as string;
  }
  if (code === 'PerpsInsufficientDeposit' && details.symbol && availableBalance !== undefined) {
    const available = formatPerpsRequiredAmount(availableBalance);
    const symbol = details.symbol;
    if (requiredBalance === undefined) return lang('$perps_available_deposit', { available, symbol }) as string;

    return lang('$perps_required_deposit', {
      required: formatPerpsRequiredAmount(requiredBalance), available, symbol,
    }) as string;
  }
  if (code === 'PerpsRouteUnavailable' && details.symbol) {
    const token = [details.symbol, details.network].filter(Boolean).join(' ');

    return lang('$perps_payment_token_unavailable', { token: isolateLtr(lang, token) }) as string;
  }
  if (code !== 'PerpsInsufficientBalance' || availableBalance === undefined) return undefined;

  const available = formatPerpsRequiredAmount(availableBalance);
  if (requiredBalance === undefined) return lang('$perps_available_balance', { available }) as string;

  return lang('$perps_required_balance', { required: formatPerpsRequiredAmount(requiredBalance), available }) as string;
}

// The order takes whole cents, so the minimum rounds up to an amount that passes. An exclusive minimum is passed only
// by an amount above it, which is one cent more than its value rounded down.
function getPerpsShownMinimum(minimumAmount: string, isExclusive?: boolean) {
  if (!isExclusive) return Big(minimumAmount).round(PERPS_AMOUNT_DECIMALS, Big.roundUp).toFixed();

  return Big(minimumAmount).round(PERPS_AMOUNT_DECIMALS, Big.roundDown).plus(ONE_CENT).toFixed();
}

// A withdrawal from the Hyperliquid balance reaches the wallet minutes after Hyperliquid accepts it
function getWithdrawalMessage(lang: LangFn, operation: ApiPerpsOperation, currency: PerpsCurrency) {
  switch (operation.state) {
    case 'running':
      return lang('PerpsWithdrawalProcessing');
    case 'unknown':
      return lang('PerpsWithdrawalUnknown');
    case 'failed':
      return getPerpsErrorText(lang, currency, operation.error);
    default:
      return lang('PerpsWithdrawalOnItsWay');
  }
}

// As `formatNumber` rounds an amount to show it: two fraction digits from 1, and two significant digits below
function roundPerpsShownAmount(amount: string, roundingMode: RoundingMode) {
  const value = Big(amount);
  const magnitude = value.abs();
  if (magnitude.eq(0)) return magnitude;

  const rounded = magnitude.lt(1) ? Big(magnitude.toPrecision(2, roundingMode)) : magnitude.round(2, roundingMode);

  return value.lt(0) ? rounded.neg() : rounded;
}
