import type { UserSwapToken } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';

import buildSwapSuccessToast from './buildSwapSuccessToast';

describe('buildSwapSuccessToast', () => {
  function buildDetail(isRtl: boolean, symbolIn = 'TON') {
    const lang = Object.assign(((key: string) => key) as unknown as LangFn, { isRtl });

    return buildSwapSuccessToast(lang, {
      tokenIn: { symbol: symbolIn, decimals: 9 } as UserSwapToken,
      tokenOut: { symbol: 'USDC', decimals: 6 } as UserSwapToken,
      amountIn: '20',
      amountOut: '30',
      isOnChain: true,
    }).detail;
  }

  it('keeps what was paid before what was received in a right-to-left language', () => {
    expect(buildDetail(true)).toBe('\u2066\u206620 TON\u2069 → \u206630 USDC\u2069\u2069');
  });

  it('keeps each amount beside its token in a left-to-right language when a symbol is in Arabic letters', () => {
    expect(buildDetail(false, 'عملة')).toBe('\u2066\u206620 عملة\u2069 → 30 USDC\u2069');
  });

  it('adds no invisible marks to Latin symbols in a left-to-right language', () => {
    expect(buildDetail(false)).toBe('20 TON → 30 USDC');
  });
});
