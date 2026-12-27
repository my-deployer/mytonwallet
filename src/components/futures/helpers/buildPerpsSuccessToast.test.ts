import type { ApiPerpsMarketAsset, ApiPerpsOperation, ApiPerpsQuote } from '../../../api/types';
import type { PerpsCurrency, PerpsTradeState } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';

import buildPerpsSuccessToast, { formatPerpsOrderAmount } from './buildPerpsSuccessToast';
import { formatPerpsFeedbackMoney } from './formatPerps';

const USD: PerpsCurrency = { code: 'USD', rate: '1' };

describe('formatPerpsOrderAmount', () => {
  it('shows what an increase puts in, as Activity names it Invested, not the margin of the whole position', () => {
    const increase = {
      kind: 'increase', collateral: '140', estimatedCollateral: '150', previousCollateral: '100',
    } as ApiPerpsQuote;

    expect(formatPerpsOrderAmount(increase, USD)).toBe(formatPerpsFeedbackMoney('50', USD));
  });

  it('shows the whole margin of a new position', () => {
    const opening = { kind: 'open', collateral: '45', estimatedCollateral: '50' } as ApiPerpsQuote;

    expect(formatPerpsOrderAmount(opening, USD)).toBe(formatPerpsFeedbackMoney('50', USD));
  });
});

describe('buildPerpsSuccessToast', () => {
  function buildFilledOpeningDetail(isRtl: boolean) {
    const translate = (key: string) => (key === '$perps_leverage_direction' ? 'لونغ برافعة 2×' : key);
    const lang = Object.assign(translate as unknown as LangFn, { isRtl });
    const quote = {
      kind: 'open', side: 'long', leverage: 2, funding: 'balance', collateral: '18.8',
    } as ApiPerpsQuote;
    const operation = { id: 'open', kind: 'open', state: 'completed' } as ApiPerpsOperation;

    return buildPerpsSuccessToast(
      lang, { quote } as PerpsTradeState, operation, { symbol: 'BTC' } as ApiPerpsMarketAsset, USD,
    ).detail;
  }

  it('keeps the ticker and the amount whole in a right-to-left language', () => {
    expect(buildFilledOpeningDetail(true)).toBe('\u2066BTC\u2069 لونغ برافعة 2× · \u2066$18.8\u2069');
  });

  it('adds no invisible marks in a left-to-right language', () => {
    expect(buildFilledOpeningDetail(false)).toBe('BTC لونغ برافعة 2× · $18.8');
  });

  function buildStartedCloseDetail(isRtl: boolean) {
    const lang = Object.assign(((key: string) => key) as unknown as LangFn, { isRtl });
    const quote = { kind: 'close', side: 'long', leverage: 2, profitLoss: '-12.5' } as ApiPerpsQuote;
    const operation = { id: 'close', kind: 'close', state: 'running' } as ApiPerpsOperation;

    return buildPerpsSuccessToast(
      lang, { quote } as PerpsTradeState, operation, { symbol: 'BTC' } as ApiPerpsMarketAsset, USD,
    ).detail;
  }

  it('keeps the minus of a started close before the amount in a right-to-left language', () => {
    expect(buildStartedCloseDetail(true)).toMatch(/^\u2066−.*\$12\.5\u2069$/);
  });

  it('adds no invisible marks to a started close in a left-to-right language', () => {
    expect(buildStartedCloseDetail(false)).toMatch(/^−.*\$12\.5$/);
  });

  it('keeps the number of a withdrawal before the currency in a right-to-left language', () => {
    const translate = (key: string, params?: { amount?: string }) => `جارٍ سحب ${params?.amount}`;
    const lang = Object.assign(translate as unknown as LangFn, { isRtl: true });
    const operation = {
      id: 'withdraw', kind: 'withdraw', state: 'running', withdrawalAmount: '90',
    } as ApiPerpsOperation;

    const { title, detail } = buildPerpsSuccessToast(lang, {} as PerpsTradeState, operation, undefined, USD);

    expect(title).toBe('جارٍ سحب \u206690 USDC\u2069');
    expect(detail).toBe('\u206690 USDC\u2069');
  });
});
