import type { ApiPerpsFill, ApiPerpsMarketAsset, ApiPerpsOperation, ApiPerpsQuote } from '../../../api/types';
import type { PerpsCurrency } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';

import { TON_USDT_MAINNET, TONCOIN, WHOLE_PART_DELIMITER } from '../../../config';
import { MISSING_VALUE } from '../../../util/formatNumber';
import {
  formatPerpsAssetValue,
  formatPerpsDepositEstimate,
  formatPerpsFeedbackMoney,
  formatPerpsFeeRounded,
  formatPerpsFillSlippage,
  formatPerpsFundingPercent,
  formatPerpsFundingRate,
  formatPerpsMarginLimits,
  formatPerpsMoney,
  formatPerpsMoneyRounded,
  formatPerpsNetworkFee,
  formatPerpsPreciseNumber,
  formatPerpsPrice,
  formatPerpsQuantity,
  formatPerpsReturnPercent,
  formatPerpsRoundedNumber,
  formatPerpsShownPnl,
  formatPerpsSignedMoney,
  formatPerpsSignedMoneyRounded,
  formatPerpsSlippage,
  formatPerpsTokenEstimate,
  formatPerpsUsdc,
  formatPerpsUsdcRounded,
  getFillActivityTitle,
  getOperationActivityTitle,
  getOperationMessage,
  getPerpsErrorText,
  getPerpsInvestedHint,
  getPerpsShownPnl,
  getPerpsValueTone,
  getUncertainOperationTitle,
  getWithdrawalFailedTitle,
} from './formatPerps';

const lang = ((key: string, vars?: Record<string, string>) => (
  vars ? `${key} ${Object.values(vars).join(' ')}` : key
)) as LangFn;

const USD: PerpsCurrency = { code: 'USD', rate: '1' };
const RUB: PerpsCurrency = { code: 'RUB', rate: '80' };
const GRAM: PerpsCurrency = { code: 'TON', rate: '0.3136' };

describe('formatPerpsMarginLimits', () => {
  it('rounds the least that stays up, and takes the most that goes from the amount on screen', () => {
    expect(formatPerpsMarginLimits('94.995', '100', USD)).toEqual({ minimum: '$95', removable: '$5' });
    // $1.31375 of $0.6 at 80 ₽: 105.1 ₽ on screen less 48 ₽
    expect(formatPerpsMarginLimits('0.6', '105.1', RUB, 1)).toEqual({ minimum: '48 ₽', removable: '57.1 ₽' });
    // $95.000001 takes $95.01, which is €80.9804 at this rate: €80.98 would be cut down to $95
    expect(formatPerpsMarginLimits('95.000001', '85.23', { code: 'EUR', rate: '0.852335' }).minimum).toBe('€80.99');
  });

  it('leaves out what comes to nothing', () => {
    expect(formatPerpsMarginLimits('99.999', '100', USD)).toEqual({ minimum: '$100', removable: undefined });
  });
});
const BTC: PerpsCurrency = { code: 'BTC', rate: '0.00001' };

function buildQuote(quote: Partial<ApiPerpsQuote>) {
  return { paymentAmount: '20', ...quote } as ApiPerpsQuote;
}

describe('formatPerpsNetworkFee', () => {
  it('shows up to five significant digits for token estimates', () => {
    const quote = buildQuote({ originNetworkFee: { amount: '0.01872513', symbol: 'GRAM' } });

    expect(formatPerpsNetworkFee(quote, USD)).toBe('0.018725 GRAM');
    expect(formatPerpsTokenEstimate('ETH', '0.000000123455')).toBe('0.00000012346 ETH');
    expect(formatPerpsTokenEstimate('ETH', '0.0162')).toBe('0.0162 ETH');
  });

  it('shows the gas of a deposit in dollars, or in ETH while its price is unknown', () => {
    const quote = buildQuote({ estimatedNetworkFeeUsd: '0.25', estimatedNetworkFeeEth: '0.0001' });

    expect(formatPerpsNetworkFee(quote, USD)).toContain('0.25');
    expect(formatPerpsNetworkFee(buildQuote({ estimatedNetworkFeeEth: '0.0001' }), USD)).toContain('ETH');
  });

  it('shows the gas in USDC when the wallet lacks ETH for it', () => {
    expect(formatPerpsNetworkFee(buildQuote({ estimatedNetworkFeeUsdc: '0.024' }), USD)).toBe('0.024 USDC');
  });

  it('reads the gas in USDC to the cent for the order form, and keeps a fee in another token', () => {
    const usdcQuote = buildQuote({ estimatedNetworkFeeUsdc: '0.030016' });
    const gramQuote = buildQuote({ originNetworkFee: { amount: '0.01872513', symbol: 'GRAM' } });

    expect(formatPerpsNetworkFee(usdcQuote, USD, true)).toBe('0.03 USDC');
    expect(formatPerpsNetworkFee(usdcQuote, USD)).toBe('0.030016 USDC');
    expect(formatPerpsNetworkFee(gramQuote, USD, true)).toBe('0.018725 GRAM');
  });

  it('shows a dash for a deposit the SDK could not estimate', () => {
    expect(formatPerpsNetworkFee(buildQuote({}), USD)).toBe(MISSING_VALUE);
  });

  it.each([
    ['an order paid from the Hyperliquid balance', { funding: 'balance' as const }],
    ['a reduce, which returns the margin', { receiveStatus: 'pending' as const }],
    ['a change without a deposit', { paymentAmount: '0' }],
  ])('leaves out %s', (_, quote) => {
    expect(formatPerpsNetworkFee(buildQuote(quote), USD)).toBeUndefined();
  });
});

describe('prices', () => {
  it('shows the market precision for prices including averages and sub-cent assets', () => {
    expect(formatPerpsPrice('57.911324', USD, 2)).toBe('$57.911');
    expect(formatPerpsPrice('0.00412345', USD, 0)).toBe('$0.004123');
    expect(formatPerpsPrice('102345', USD, 5)).toBe(`$102${WHOLE_PART_DELIMITER}345`);
  });
});

describe('base currency', () => {
  it('converts dollars at the rate of the currency', () => {
    expect(formatPerpsMoney('52.05', RUB)).toBe(`4${WHOLE_PART_DELIMITER}164 ₽`);
    expect(formatPerpsSignedMoney('-1.5', RUB)).toBe('\u2212\u202F120 ₽');
  });

  it('keeps small fees after converting to the base currency', () => {
    expect(formatPerpsFeeRounded('0.0001', RUB)).toBe('0.008 ₽');
    expect(formatPerpsFeeRounded('0.25', RUB)).toBe('20 ₽');
    expect(formatPerpsFeeRounded('0.05', BTC)).toBe('0.0000005 BTC');
    expect(formatPerpsSignedMoneyRounded('-0.149', BTC, 'funding')).toBe('−\u202F0.00000149 BTC');
  });

  it('puts a currency code after the amount', () => {
    expect(formatPerpsMoney('100', { code: 'BTC', rate: '0.00001' })).toBe('0.001 BTC');
  });
});

describe('getPerpsInvestedHint', () => {
  it('gives the example in whole units of the base currency, without a rate', () => {
    expect(getPerpsInvestedHint(lang, USD)).toBe('$perps_invested_hint $100 $500');
    expect(getPerpsInvestedHint(lang, RUB)).toBe('$perps_invested_hint 100 ₽ 500 ₽');
  });
});

describe('rounded amounts of a review', () => {
  it('rounds margin and remaining funds to cents and keeps the trading fee precise', () => {
    expect(formatPerpsUsdcRounded('10.33106')).toBe('10.33 USDC');
    expect(formatPerpsUsdc('0.027481')).toBe('0.027481 USDC');
    expect(formatPerpsUsdcRounded('0.641459')).toBe('0.64 USDC');
    expect(formatPerpsUsdc('0.000003')).toBe('0.000003 USDC');
    expect(formatPerpsMoneyRounded('20.66956', USD)).toBe('$20.67');
  });

  it('rounds a half cent up and keeps a sub-cent remainder visible', () => {
    expect(formatPerpsUsdcRounded('1.065')).toBe('1.07 USDC');
    expect(formatPerpsUsdcRounded('0.004')).toBe('0.004 USDC');
  });

  it('shows collateral and leveraged size to cents, without trailing zeros', () => {
    expect(formatPerpsMoneyRounded('10.681503', USD)).toBe('$10.68');
    expect(formatPerpsMoneyRounded('21.4378', USD)).toBe('$21.44');
    expect(formatPerpsMoneyRounded('10.695', USD)).toBe('$10.7');
    expect(formatPerpsMoneyRounded('11.69', RUB)).toBe('935.2 ₽');
    expect(formatPerpsMoneyRounded('11.69', GRAM)).toBe('3.67 GRAM');
    expect(formatPerpsUsdcRounded('11.69')).toBe('11.69 USDC');
  });

  it('distinguishes estimates in cents from actual USDC payments', () => {
    expect(formatPerpsMoneyRounded('0.228497', USD)).toBe('$0.23');
    expect(formatPerpsUsdcRounded('0.021')).toBe('0.02 USDC');
    expect(formatPerpsUsdc('0.228497')).toBe('0.228497 USDC');
    expect(formatPerpsPreciseNumber('12.345678')).toBe('12.345678');
  });

  it('keeps small changes, funding and return percentages visible', () => {
    expect(formatPerpsSignedMoneyRounded('0.00391', USD)).toBe('+\u202F$0.0039');
    expect(formatPerpsSignedMoneyRounded('-0.000267', USD, 'funding')).toBe('−\u202F$0.000267');
    expect(formatPerpsReturnPercent('-0.002')).toBe('0.2%');
    expect(formatPerpsReturnPercent('0.00002')).toBe('<0.01%');
  });

  it('rounds bitcoins half up to four decimals and keeps at least two significant digits', () => {
    expect(formatPerpsMoneyRounded('308.9', BTC)).toBe('0.0031 BTC');
    expect(formatPerpsMoneyRounded('135', BTC)).toBe('0.0014 BTC');
    expect(formatPerpsMoneyRounded('134.99', BTC)).toBe('0.0013 BTC');
    expect(formatPerpsRoundedNumber('0.00014', BTC)).toBe('0.00014');
    expect(formatPerpsMoneyRounded('28', BTC)).toBe('0.00028 BTC');
    expect(formatPerpsMoneyRounded('1230', BTC)).toBe('0.0123 BTC');
    expect(formatPerpsMoneyRounded('123456', BTC)).toBe('1.2346 BTC');
    expect(formatPerpsMoneyRounded('5', BTC)).toBe('0.00005 BTC');
  });

  it('rounds a profit or a loss and keeps its sign', () => {
    expect(formatPerpsSignedMoneyRounded('-165.69', USD)).toBe('\u2212\u202F$165.69');
    expect(formatPerpsSignedMoneyRounded('0.38', USD)).toBe('+\u202F$0.38');
    expect(formatPerpsSignedMoneyRounded('0', USD)).toBe('$0');
  });

  it('rounds an amount in the base currency for a large figure', () => {
    expect(formatPerpsRoundedNumber('1234.5', USD)).toBe(`1${WHOLE_PART_DELIMITER}234.5`);
    expect(formatPerpsRoundedNumber('0.0123', BTC)).toBe('0.0123');
    expect(formatPerpsRoundedNumber('0.42', USD)).toBe('0.42');
  });

  it('shows a local estimate in the payment token only with a known price', () => {
    expect(formatPerpsDepositEstimate('11', { ...TONCOIN, priceUsd: 0.75 })).toBe('14.67');
    expect(formatPerpsDepositEstimate('11', { ...TONCOIN, priceUsd: 0 })).toBeUndefined();
  });

  it('keeps the stablecoin input above and below the peg only for an opening estimate', () => {
    const token = { ...TON_USDT_MAINNET, priceUsd: 0.9992 };
    expect(formatPerpsDepositEstimate('12', token, true)).toBe('12');
    expect(formatPerpsDepositEstimate('12', token)).toBe('12.01');
    expect(formatPerpsDepositEstimate('12', { ...token, priceUsd: 1.2 }, true)).toBe('12');
  });

  it('shows the fee without losing fractional cents', () => {
    expect(formatPerpsFeeRounded('0.228497', USD)).toBe('$0.228497');
    expect(formatPerpsFeeRounded('1.5', USD)).toBe('$1.5');
  });
});

describe('formatPerpsFeedbackMoney', () => {
  it('keeps cents and sub-cent values in operation feedback', () => {
    expect(formatPerpsFeedbackMoney('0.5', USD)).toBe('$0.5');
    expect(formatPerpsFeedbackMoney('0.5', USD, true)).toBe('+\u202F$0.5');
    expect(formatPerpsFeedbackMoney('-0.5', USD, true)).toBe('\u2212\u202F$0.5');
    expect(formatPerpsFeedbackMoney('0.005', USD, true)).toBe('+\u202F$0.005');
    expect(formatPerpsFeedbackMoney('1.5', USD, true)).toBe('+\u202F$1.5');
    expect(formatPerpsFeedbackMoney('50000', BTC, true)).toBe('+\u202F0.5 BTC');
  });
});

describe('formatPerpsSignedMoney and getPerpsValueTone', () => {
  it('shows zero without a sign and a colour, as on iOS', () => {
    expect(formatPerpsSignedMoney('0', USD)).toBe('$0');
    expect(getPerpsValueTone('0')).toBeUndefined();
    expect(getPerpsValueTone('-1')).toBe('negative');
  });
});

describe('formatPerpsQuantity', () => {
  it('groups the digits of a coin amount', () => {
    expect(formatPerpsQuantity('BTC', '-1250.005')).toBe(`1${WHOLE_PART_DELIMITER}250.005 BTC`);
  });

  it('shows the digits the wallet shows a token of the coin\'s price with', () => {
    // Four significant digits for a coin of $1,000 and more, as iOS and Android show them
    expect(formatPerpsQuantity('BTC', '0.02085', '100000')).toBe('0.02085 BTC');
    expect(formatPerpsQuantity('ETH', '0.4084', '2448')).toBe('0.4084 ETH');
    expect(formatPerpsQuantity('SOL', '12.3456', '150')).toBe('12.34 SOL');
    expect(formatPerpsQuantity('DOGE', '123', '0.1')).toBe('123 DOGE');
    expect(formatPerpsQuantity('DOGE', '5.5', '0.1')).toBe('5.5 DOGE');
  });
});

describe('formatPerpsFundingPercent', () => {
  it('rounds the rate to six decimals', () => {
    const asset = { context: { fundingPercent: '0.00123456789' } } as ApiPerpsMarketAsset;

    expect(formatPerpsFundingPercent(asset)).toBe('0.001235%');
  });
});

describe('formatPerpsFundingRate', () => {
  const asset = { context: { fundingPercent: '-0.0012', fundingIntervalHours: 1 } } as ApiPerpsMarketAsset;
  const arabicLang = Object.assign((() => '') as unknown as LangFn, { isRtl: true, code: 'ar' as const });

  it('isolates a negative rate from the interval in a right-to-left language', () => {
    expect(formatPerpsFundingRate(arabicLang, asset)).toMatch(/^\u2066-0\.0012%\u2069 · /);
  });

  it('isolates a negative rate without an interval in a right-to-left language', () => {
    const assetWithoutInterval = { context: { fundingPercent: '-0.0012' } } as ApiPerpsMarketAsset;

    expect(formatPerpsFundingRate(arabicLang, assetWithoutInterval)).toBe('\u2066-0.0012%\u2069');
  });

  it('adds no marks in a left-to-right language', () => {
    const englishLang = Object.assign((() => '') as unknown as LangFn, { isRtl: false, code: 'en' as const });

    expect(formatPerpsFundingRate(englishLang, asset)).toBe('-0.0012% · 1h');
  });
});

describe('amounts inside the texts of a right-to-left language', () => {
  const rtlLang = Object.assign(((key: string, vars: Record<string, string>) => (
    [key, ...Object.values(vars)].join(' ')
  )) as unknown as LangFn, { isRtl: true });
  const operation = { kind: 'withdraw', withdrawalAmount: '90' } as ApiPerpsOperation;

  it.each([
    [
      'a failed withdrawal', getWithdrawalFailedTitle(rtlLang, '90'),
      '$operation_withdrawal_failed_title \u206690 USDC\u2069',
    ],
    [
      'an uncertain withdrawal', getUncertainOperationTitle(rtlLang, operation, 'withdrawal', {}),
      '$perps_withdrawing \u206690 USDC\u2069',
    ],
    [
      'an uncertain deposit', getUncertainOperationTitle(rtlLang, operation, 'deposit', { quote: buildQuote({}) }),
      '$perps_adding \u206620 USDC\u2069',
    ],
    [
      'the minimum of an order', getPerpsErrorText(rtlLang, RUB, 'PerpsAmountTooSmall', { minimumAmount: '10' }),
      '$perps_minimum_value \u2066800 ₽\u2069',
    ],
    [
      'the example of Invested', getPerpsInvestedHint(rtlLang, RUB),
      '$perps_invested_hint \u2066100 ₽\u2069 \u2066500 ₽\u2069',
    ],
  ])('isolates the amount of %s', (_, text, expected) => {
    expect(text).toBe(expected);
  });
});

describe('getPerpsErrorText', () => {
  it.each([
    ['rounds a minimum up to a cent that passes', '10.001', false, '$10.01'],
    ['keeps a minimum in whole cents', '10', false, '$10'],
    ['adds a cent to an exclusive minimum rounded down', '5.009', true, '$5.01'],
    ['adds a cent to an exclusive minimum in whole cents', '5', true, '$5.01'],
  ])('%s', (_, minimumAmount, isMinimumExclusive, shown) => {
    expect(getPerpsErrorText(lang, USD, 'PerpsAmountTooSmall', { minimumAmount, isMinimumExclusive }))
      .toBe(`$perps_minimum_value ${shown}`);
  });

  it.each([
    // 10.01 USDC at 80.123 is 802.03123 RUB, which the field, taking tenths at this rate, rounds up to 802.1
    ['rounded up on the precision of the amount field', { code: 'RUB', rate: '80.123' }, '802.1 ₽'],
    // 10.01 USDC at 0.00001 is 0.0001001 BTC, which the field keeps to seven fraction digits at this rate
    ['in Bitcoin', BTC, '0.0001001 BTC'],
  ] as [string, PerpsCurrency, string][])('tells the minimum margin in the currency of the amount field, %s', (
    _, currency, shown,
  ) => {
    expect(getPerpsErrorText(lang, currency, 'PerpsAmountTooSmall', { minimumAmount: '10.001' }))
      .toBe(`$perps_minimum_value ${shown}`);
  });

  it.each([
    ['about four significant digits', 'TON', 3.2, '3.129'],
    ['at least whole cents', 'TRX', 0.3, '33.37'],
    ['as many decimals as a small amount needs', 'BTC', 100_000, '0.0001001'],
  ])('shows the minimum budget with a token equivalent rounded up to %s', (_, symbol, priceUsd, shown) => {
    // $10.001 rounds up to $10.01 before conversion to the payment token
    expect(getPerpsErrorText(lang, USD, 'PerpsAmountTooSmall', { minimumAmount: '10.001' }, undefined, {
      symbol, priceUsd,
    })).toBe(`$perps_minimum_value $10.01 (${shown} ${symbol})`);
  });

  it('tells the minimum margin as a size when the amount field takes coins', () => {
    // An exclusive minimum of $5 passes from $5.01, which the field in coins tells as the size it opens
    const formatMinimum = (minimum: string) => ({ amount: `${minimum} as BTC`, dollars: minimum });

    expect(getPerpsErrorText(
      lang, USD, 'PerpsAmountTooSmall', { minimumAmount: '5', isMinimumExclusive: true }, formatMinimum,
    )).toBe('$perps_minimum_value 5.01 as BTC');
  });

  it('prices the payment token at the rounded minimum size in coins', () => {
    // At $100,000 and 2x, $10.01 rounds up to 0.00021 BTC, which takes $10.50 or 3.28125 TON
    const formatMinimum = () => ({ amount: '0.00021 BTC', dollars: '10.5' });
    const payment = { symbol: 'TON', priceUsd: 3.2 };

    expect(getPerpsErrorText(lang, USD, 'PerpsAmountTooSmall', { minimumAmount: '10.01' }, formatMinimum, payment))
      .toBe('$perps_minimum_value 0.00021 BTC (3.282 TON)');
  });

  it('tells by how much a reduce must exceed the bridge fee', () => {
    expect(getPerpsErrorText(lang, USD, 'PerpsAmountTooSmall', { minimumReduction: '1.2345678' }))
      .toBe('$perps_minimum_reduction 1.234568');
  });

  it('tells the balance an order needs and the balance there is', () => {
    expect(getPerpsErrorText(
      lang, USD, 'PerpsInsufficientBalance', { requiredBalance: '3.01', availableBalance: '0.5' },
    )).toBe('$perps_required_balance 3.01 0.5');
    expect(getPerpsErrorText(lang, USD, 'PerpsInsufficientBalance', { availableBalance: '0.5' }))
      .toBe('$perps_available_balance 0.5');
  });

  it('names the origin token when a Near Intents deposit is short', () => {
    expect(getPerpsErrorText(lang, USD, 'PerpsInsufficientDeposit', {
      requiredBalance: '1.5', availableBalance: '0.2', symbol: 'TON',
    })).toBe('$perps_required_deposit 1.5 0.2 TON');
  });

  it('names a payment token no provider quotes, with its network where it is known', () => {
    expect(getPerpsErrorText(lang, USD, 'PerpsRouteUnavailable', { symbol: 'USD₮', network: 'TON' }))
      .toBe('$perps_payment_token_unavailable USD₮ TON');
    expect(getPerpsErrorText(lang, USD, 'PerpsRouteUnavailable', { symbol: 'GRAM' }))
      .toBe('$perps_payment_token_unavailable GRAM');
    expect(getPerpsErrorText(lang, USD, 'PerpsRouteUnavailable')).toBe('PerpsRouteUnavailable');
  });

  it.each([
    ['in dollars', USD, '$10'],
    // 10 × 80.123 = 801.23, and at this rate the field keeps one fraction digit
    ['rounded up on the precision of the amount field', { code: 'RUB', rate: '80.123' }, '801.3 ₽'],
    ['in Bitcoin', BTC, '0.0001 BTC'],
  ] as [string, PerpsCurrency, string][])('tells the minimum order value of $10 %s', (_, currency, shown) => {
    expect(getPerpsErrorText(lang, currency, 'PerpsOrderTooSmall')).toBe(`$perps_order_too_small ${shown}`);
  });

  it('shows the text of the code without the amounts it needs', () => {
    expect(getPerpsErrorText(lang, USD, 'PerpsAmountTooSmall')).toBe('PerpsAmountTooSmall');
    expect(getPerpsErrorText(lang, USD, 'PerpsInsufficientBalance', { requiredBalance: '3.01' }))
      .toBe('PerpsInsufficientBalance');
    expect(getPerpsErrorText(lang, USD, 'PerpsQuoteExpired', { minimumAmount: '10' })).toBe('PerpsQuoteExpired');
  });
});

describe('getOperationMessage', () => {
  const SERVER_FAILURE_KEYS = {
    open: 'PerpsOrderNotPlaced',
    increase: 'PerpsOrderNotPlaced',
    reduce: 'PerpsWithdrawalLeftOnBalance',
    close: 'PerpsWithdrawalLeftOnBalance',
    marginTopUp: 'PerpsUnavailable',
    marginRemoval: 'PerpsUnavailable',
  };

  it.each(Object.entries(SERVER_FAILURE_KEYS))('tells a refused signature of %s from a server failure', (kind, key) => {
    const operation = { id: 'op', assetId: 'BTC', kind, state: 'failed', createdAt: 0 } as ApiPerpsOperation;

    expect(getOperationMessage(lang, { ...operation, error: 'PerpsOrderNotSigned: Invalid build' }, USD))
      .toBe('PerpsOrderNotSigned');
    expect(getOperationMessage(lang, { ...operation, error: 'HTTP Error 503' }, USD)).toBe(key);
  });
});

describe('slippage', () => {
  it.each([[0.005, '0.5%'], [0.01, '1%'], [0.02, '2%'], [0.05, '5%']])('offers %p as %s', (slippage, expected) => {
    expect(formatPerpsSlippage(slippage)).toBe(expected);
  });

  it.each([
    ['-0.001234', '−0.12%'], ['0.0015', '+0.15%'], ['-0.0215', '−2.15%'], ['0.00004', '0%'],
  ])('shows the slippage of a trade %s as %s', (slippage, expected) => {
    expect(formatPerpsFillSlippage(slippage)).toBe(expected);
  });
});

describe('activity titles', () => {
  function buildOperation(operation: Partial<ApiPerpsOperation>) {
    return {
      id: 'op', assetId: 'BTC', kind: 'close', state: 'failed', createdAt: 0, ...operation,
    } as ApiPerpsOperation;
  }

  it('names what didn\'t happen once an order failed, as a failed swap, rather than the trade it didn\'t make', () => {
    const operation = buildOperation({ kind: 'close' });

    expect(getOperationActivityTitle(lang, operation, 'BTC', 'failed')).toBe('$perps_activity_close_action BTC');
    expect(getOperationActivityTitle(lang, operation, 'BTC', 'underWay')).toBe('$perps_activity_closing BTC');
    expect(getOperationActivityTitle(lang, operation, 'BTC', 'done')).toBe('$perps_activity_closed BTC');
  });

  it('names a close filled in part as the reduce it made, since the position stays open', () => {
    const operation = buildOperation({ kind: 'close', state: 'completed', error: 'PerpsPartialFill' });

    expect(getOperationActivityTitle(lang, operation, 'BTC', 'done')).toBe('$perps_activity_reduced BTC');
  });

  it('names the market by the end of the asset\'s ID before the market loads', () => {
    const operation = buildOperation({ kind: 'close', assetId: 'hyperliquid:hl:BTC' });

    expect(getOperationActivityTitle(lang, operation, undefined, 'done')).toBe('$perps_activity_closed BTC');
  });

  it('reads an order that may have gone through as under way', () => {
    expect(getOperationActivityTitle(lang, buildOperation({ kind: 'close' }), 'BTC', 'failed', true))
      .toBe('$perps_activity_closing BTC');
  });

  it('titles the banner and the toast of what may have gone through as while that step ran', () => {
    const quote = buildQuote({ leverage: 2, side: 'long' });
    const operation = buildOperation({ kind: 'close', withdrawalAmount: '12' });

    expect(getUncertainOperationTitle(lang, operation, 'trade', { quote, symbol: 'BTC' })).toBe(
      'Closing %leverage% %side% %asset% 2x $perps_feedback_long BTC',
    );
    expect(getUncertainOperationTitle(lang, operation, 'deposit', { quote, symbol: 'BTC' }))
      .toBe('$perps_adding 20 USDC');
    expect(getUncertainOperationTitle(lang, operation, 'withdrawal', { quote, symbol: 'BTC' }))
      .toBe('$perps_withdrawing 12 USDC');
    expect(getUncertainOperationTitle(lang, operation, 'withdrawal', { isSensitiveDataHidden: true }))
      .toBe('$perps_withdrawing ***');
    // A withdrawal of the proceeds names what it sent, and none when it never learned it, not the order's estimate
    expect(getUncertainOperationTitle(lang, operation, 'withdrawal', { stoppedWithdrawal: { amount: '9.5' } }))
      .toBe('$perps_withdrawing 9.5 USDC');
    expect(getUncertainOperationTitle(lang, operation, 'withdrawal', { stoppedWithdrawal: { amount: undefined } }))
      .toBe('Futures Withdrawal');
  });

  it('names a failed trade by its action and a trade by what it did', () => {
    const fill = { coin: 'BTC', eventKind: 'closed', time: 0, feeToken: 'USDC' } as ApiPerpsFill;

    expect(getFillActivityTitle(lang, { ...fill, status: 'failed' }, 'BTC')).toBe('$perps_activity_close_action BTC');
    expect(getFillActivityTitle(lang, fill, 'BTC')).toBe('$perps_activity_closed BTC');
  });
});

describe('formatPerpsAssetValue', () => {
  it('shows a value of 1 or more with up to two fraction digits rounded half up, as the asset rows do', () => {
    expect(formatPerpsAssetValue('15.785', USD)).toBe('$15.79');
    expect(formatPerpsAssetValue('16', USD)).toBe('$16');
  });

  it('shows a value below 1 with up to two significant digits', () => {
    expect(formatPerpsAssetValue('0.4234', USD)).toBe('$0.42');
  });

  it('shows a dash for a value the SDK does not know', () => {
    expect(formatPerpsAssetValue(undefined, USD)).toBe(MISSING_VALUE);
  });
});

describe('getPerpsShownPnl', () => {
  it('reads the value shown less the Invested shown, so the three add up', () => {
    // The value of $11.0098 shows as $11.00 and Invested of $11.806 as $11.81, while the loss of $0.7962 alone would
    // show as $0.80
    expect(getPerpsShownPnl('11.0098', '11.806', USD)).toBe('-0.81');
    expect(formatPerpsShownPnl('-0.81', USD)).toBe('\u2212\u202F$0.81');
    expect(formatPerpsShownPnl('-0.81', USD, true)).toBe('$0.81');
  });

  it('rounds both in the base currency', () => {
    // $5 is 10 and $4.004 is 8.008, shown as 8.01
    expect(getPerpsShownPnl('5', '4.004', { code: 'EUR', rate: '2' })).toBe('1.99');
  });
});
