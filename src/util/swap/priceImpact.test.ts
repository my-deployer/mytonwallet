import type { LangFn } from '../langProvider';

import { formatPriceImpact, getRateWarning, splitRateGap } from './priceImpact';

const lang = ((key: string, values?: Record<string, string>) => (
  values ? `${key} ${JSON.stringify(values)}` : key
)) as LangFn;

describe('formatPriceImpact', () => {
  it.each([
    [2.41, '2.41%'],
    [0, '0%'],
    [-1, '—'],
    // What Jupiter answers for 3 000 000 SOL into USDC
    [83.01904516401225, '83.02%'],
    [35_621_738.45, '35\u202F621\u202F738.45%'],
    [0.01234, '0.01%'],
    [0.0056, '0.01%'],
    [0.004, '0%'],
    [undefined, undefined],
  ])('formats %p as %p', (priceImpact, expected) => {
    expect(formatPriceImpact(priceImpact)).toBe(expected);
  });
});

describe('splitRateGap', () => {
  it('reads the gap as a price impact unless the venue puts the rate above the market', () => {
    expect(splitRateGap(0.78)).toEqual({ priceImpact: 0.78, rateAboveMarket: undefined });
    expect(splitRateGap(35_621_738.45, true)).toEqual({ priceImpact: 0, rateAboveMarket: 35_621_738.45 });
  });
});

describe('getRateWarning', () => {
  it('warns that the rate is below the market by the price impact', () => {
    expect(getRateWarning(lang, 83.01904516401225)).toEqual({
      title: 'The exchange rate is below market value! {"value":"83.02%"}',
      message: 'We do not recommend to perform an exchange, try to specify a lower amount.',
    });
  });

  it('warns that the rate is above the market when the venue values the output above the input', () => {
    expect(getRateWarning(lang, 0, 35_621_738.45)).toEqual({
      title: 'The exchange rate is above market value! {"value":"35\u202F621\u202F738.45%"}',
      message: 'The price of one of the tokens may be wrong. Make sure that both tokens are genuine.',
    });
  });
});
