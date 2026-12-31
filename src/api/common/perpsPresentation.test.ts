import type { ApiPerpsListedAsset, ApiPerpsPosition } from '../types/perps';
import type { ApiPerpsQuote } from '../types/perpsTrading';

import { ARBITRUM_USDC_MAINNET, TONCOIN } from '../../config';
import { Big } from '../../lib/big.js';
import depositFixture from '../../../tests/fixtures/perpsDeposit.json';
import {
  applyPerpsLeverageChangeDeposit,
  applyPerpsLeverageChangeMargin,
  applyPerpsWorstPrice,
  assertPerpsBalanceCovers,
  getPerpsBalanceFundingRequirements,
  getPerpsBalanceWithdrawalPreview,
  getPerpsBuildSlippage,
  getPerpsConfirmedWorstPrice,
  getPerpsFundingRequirements,
  getPerpsMarketTradingAvailability,
  getPerpsOpenBudgetBreakdown,
  getPerpsOpenInterestUsd,
  getPerpsOpenPreview,
  getPerpsPaymentAmount,
  getPerpsPaymentFee,
  getPerpsReceiveEstimate,
  getPerpsReviewedLimitPrice,
  getPerpsWireAssetIndex,
  limitPerpsLeverageChangeDeposit,
  normalizePerpsPosition,
  normalizePerpsSlippage,
  readPerpsSpendableUsdc,
  resolvePerpsDraft,
  validatePerpsOrderSize,
  validatePerpsReviewedBuild,
} from './perpsPresentation';

const asset = {
  id: 'hyperliquid:hl:BTC',
  index: 0,
  name: 'BTC',
  symbol: 'BTC',
  dex: '',
  wireAssetIndex: 0,
  chain: 'hyperliquid',
  provider: 'hyperliquid',
  szDecimals: 5,
  maxLeverage: 40,
  image: 'https://example.org/btc.svg',
  context: { markPx: '100000', prevDayPx: '99000' },
} as ApiPerpsListedAsset;
const raw = {
  coin: 'BTC',
  leverage: { type: 'isolated', value: 10 },
  szi: '0.01',
  marginUsed: '110',
  unrealizedPnl: '10',
  entryPx: '99000',
  liquidationPx: '90500',
  positionValue: '1000',
} as ApiPerpsPosition;
const depositLimits = {
  minOpenDepositUsdc: '10.2', minIncreaseDepositUsdc: '0.2', minPositionMarginUsdc: '10',
};
const params = {
  accountId: '0-mainnet',
  address: '0x1111111111111111111111111111111111111111',
  asset,
  availableUsdc: '200',
  depositLimits,
  now: Date.now(),
  id: 'quote',
  draft: { assetId: asset.id, side: 'long' as const, amount: '50', leverage: 10 },
};

test('previews a budget at the live mid in whole lots without producing an executable order', () => {
  const market = { ...asset, context: { ...asset.context, midPx: '50000' } };
  const trade = { ...params.draft, accountId: params.accountId, amount: '100', leverage: 2 };
  // One lot is $0.50. At 2x, 5% slippage and the 0.14% fee reserve leave room for 379 lots.
  const preview = getPerpsOpenPreview(market, { ...trade, fundingSource: 'balance' });
  expect(preview).toMatchObject({
    id: '', expiresAt: 0, referencePrice: '50000', size: '0.00379', notional: '189.5',
    estimatedCollateral: '94.75', bridgeFee: '0', estimatedBalanceCharge: '95.0153',
  });
  expect(preview?.openFromBalance).toBeUndefined();
  expect(getPerpsPaymentAmount(preview!)).toBe('100');

  const funding = getPerpsFundingRequirements({
    ...params, availableEth: '0', requiredGasUsdc: '0.8',
  });
  expect(getPerpsOpenPreview(market, { ...trade, funding })).toMatchObject({
    paymentAmount: '99.2', bridgeFee: '0.2', size: '0.00376', estimatedNetworkFeeUsdc: '0.8',
  });
  const native = getPerpsFundingRequirements({
    ...params, availableEth: '1', nativeFee: { eth: '0.0005', usd: '1' },
  });
  expect(getPerpsOpenPreview(market, { ...trade, funding: native })).toMatchObject({
    paymentAmount: '100', estimatedNetworkFeeEth: '0.0005',
  });
});

test('shows a small native fee only when the full reserve is missing, and always shows $0.50', () => {
  const quote = {
    swapDeposit: { blockchain: 'ton', contract: 'jetton', amountIn: '12' },
    originNetworkFee: { amount: '0.1', symbol: 'GRAM' },
    networkFeeLimit: { amount: '101000000', isUsdc: false },
  } as ApiPerpsQuote;
  const token = { ...TONCOIN, priceUsd: 4.99, percentChange24h: 0 };
  const tokens = { [token.tokenId]: token };
  const balance = { [token.tokenId]: 101000000n };

  expect(getPerpsPaymentFee(quote, balance, tokens)).toBeUndefined();
  expect(getPerpsPaymentFee(quote, { [token.tokenId]: 100999999n }, tokens)).toMatchObject({
    amount: '0.1', symbol: 'GRAM', isInsufficient: true,
  });
  expect(getPerpsPaymentFee(quote, balance, { [token.tokenId]: { ...token, priceUsd: 5 } }))
    .toMatchObject({ amount: '0.1', isInsufficient: false });
});

test('hides a small fee in USDC as one in the native coin', () => {
  const getFee = (estimatedNetworkFeeUsdc: string) => getPerpsPaymentFee({
    paymentAmount: '11.969683', estimatedNetworkFeeUsdc, spendBudget: '12',
  } as ApiPerpsQuote, { [ARBITRUM_USDC_MAINNET.tokenId]: 20_000000n }, {});

  expect(getFee('0.030016')).toBeUndefined();
  expect(getFee('0.5')).toMatchObject({ amount: '0.5', symbol: 'USDC', isInsufficient: false });
});

test('separates gas from a payment in the same token and checks the balance left after the transfer', () => {
  const quote = {
    swapDeposit: { blockchain: 'ton', amountIn: '9' },
    originNetworkFee: { amount: '0.1', symbol: 'GRAM' },
    networkFeeLimit: { amount: '101000000', isUsdc: false },
  } as ApiPerpsQuote;
  expect(getPerpsPaymentAmount(quote)).toBe('9');
  expect(getPerpsPaymentFee(quote, { [TONCOIN.tokenId]: 9_100000000n }, {})).toMatchObject({ isInsufficient: true });
  expect(getPerpsPaymentAmount({
    paymentAmount: '11.97576', estimatedNetworkFeeUsdc: '0.024', spendBudget: '12',
  } as ApiPerpsQuote)).toBe('11.97576');
});

test.each(['', 'xyz'])('a market on %s without the canonical wire index cannot be traded', (dex) => {
  const market = { ...asset, dex, wireAssetIndex: undefined };
  expect(getPerpsWireAssetIndex(market)).toBeUndefined();
  expect(getPerpsMarketTradingAvailability(market).isAvailable).toBe(false);
  expect(getPerpsWireAssetIndex({ ...market, wireAssetIndex: 110005 })).toBe(110005);
});

// eslint-disable-next-line no-null/no-null -- Invalid JSON metadata makes the market untradable.
test.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1', null])(
  'invalid wire index %s makes the market untradable', (wireAssetIndex) => {
    const invalid = { ...asset, wireAssetIndex } as ApiPerpsListedAsset;
    expect(getPerpsWireAssetIndex(invalid)).toBeUndefined();
    expect(getPerpsMarketTradingAvailability(invalid).isAvailable).toBe(false);
  },
);

test.each([{ wireAssetIndex: -1 }, { isDelisted: true }])('unavailable market %j cannot be traded', (fields) => {
  expect(getPerpsMarketTradingAvailability({ ...asset, ...fields }))
    .toEqual({ isAvailable: false, reason: 'PerpsTradingUnavailable' });
});

test('an empty opening checks both Arbitrum funding minimums without requiring an order amount', () => {
  expect(getPerpsFundingRequirements({
    ...params, draft: { ...params.draft, amount: '' }, availableUsdc: '0', availableEth: '0',
  })).toEqual({
    requiredUsdc: '10.2', requiredBridgeFeeUsdc: '0.2', requiredGasUsdc: '0', requiredEth: '0', requiredEthUsd: '0',
    usdcBalance: '0', availableCollateral: '0', ethBalance: '0', needsUsdc: true, needsEth: false, buyUsdc: '10.2',
  });
});

test('a covered native fee is required in ETH and does not reserve USDC', () => {
  expect(getPerpsFundingRequirements({
    ...params, availableEth: '0.001', nativeFee: { eth: '0.000012', usd: '0.024' },
  })).toMatchObject({
    requiredEth: '0.000012', requiredEthUsd: '0.024', requiredGasUsdc: '0', needsEth: false, needsUsdc: false,
  });
  expect(getPerpsFundingRequirements({
    ...params, availableEth: '0', nativeFee: { eth: '0.000012' },
  })).toMatchObject({ requiredEth: '0.0001', requiredEthUsd: '0.25', needsEth: true, requiredGasUsdc: '0' });
});

test('a gas reserve adds to the deposit USDC requirement and nothing else', () => {
  const opening = { ...params, availableUsdc: '0', availableEth: '0', requiredGasUsdc: '0.05' };
  expect(getPerpsFundingRequirements(opening)).toMatchObject({
    requiredGasUsdc: '0.05', requiredEth: '0', needsUsdc: true, needsEth: false,
  });
  expect(getPerpsFundingRequirements({ ...opening, availableUsdc: '49.123456' }).buyUsdc).toBe('1.126544');
  expect(getPerpsFundingRequirements({ ...opening, availableUsdc: '50.27' }))
    .toMatchObject({ requiredGasUsdc: '0.05', needsUsdc: false });
  const position = normalizePerpsPosition(params.accountId, asset, raw);
  expect(getPerpsFundingRequirements({ ...opening, position, draft: { ...params.draft, editing: true, amount: '75' } }))
    .toMatchObject({ requiredGasUsdc: '0', requiredEth: '0', needsEth: false });
});

test('a gasless reserve shrinks available collateral so a 100% fraction still fits the wallet', () => {
  const availableUsdc = '27.87';
  const requiredGasUsdc = '0.0264';
  const funding = getPerpsFundingRequirements({
    ...params, availableUsdc, availableEth: '0', requiredGasUsdc,
  });
  expect(funding.availableCollateral).toBe('27.6436');
  const maximum = resolvePerpsDraft({
    ...params, availableUsdc, reservedUsdc: requiredGasUsdc, draft: { ...params.draft, fraction: 100 },
  });
  expect(funding.availableCollateral).toBe(maximum.inputAmount);
  expect(maximum.paymentAmount).toBe('27.8436');
  expect(getPerpsFundingRequirements({
    ...params, availableUsdc, availableEth: '0', requiredGasUsdc, draft: { ...params.draft, fraction: 100 },
  })).toMatchObject({ requiredUsdc: '27.8436', requiredGasUsdc, needsUsdc: false });
});

test('funding checks honor backend minimums, the current draft and exact boundary balances', () => {
  const limits = { minOpenDepositUsdc: '12.2', minIncreaseDepositUsdc: '15.2' };
  const empty = {
    ...params, depositLimits: limits, draft: { ...params.draft, amount: '' },
    availableUsdc: '12.2', availableEth: '0.0001',
  };
  expect(getPerpsFundingRequirements(empty)).toMatchObject({ requiredUsdc: '12.2', needsUsdc: false, needsEth: false });
  expect(getPerpsFundingRequirements({ ...empty, draft: params.draft }))
    .toMatchObject({ requiredUsdc: '50.2', needsUsdc: true, needsEth: false });
  expect(getPerpsFundingRequirements({ ...empty, availableEth: '0' }))
    .toMatchObject({ needsUsdc: false, needsEth: false });
  const position = normalizePerpsPosition(params.accountId, asset, raw);
  expect(getPerpsFundingRequirements({ ...empty, position, draft: { ...params.draft, editing: true, amount: '110' } }))
    .toMatchObject({ requiredUsdc: '15.2', requiredBridgeFeeUsdc: '0.2', needsUsdc: true });
});

test.each([
  { amount: '100' }, { amount: '75' }, { amount: '0', close: true }, { amount: '100', leverage: 5 },
])('nondepositing edits do not require Arbitrum funds: %s', (change) => {
  const position = normalizePerpsPosition(params.accountId, asset, raw);
  expect(getPerpsFundingRequirements({
    ...params, position, availableUsdc: '0', availableEth: '0', draft: { ...params.draft, editing: true, ...change },
  })).toMatchObject({
    requiredUsdc: '0', requiredBridgeFeeUsdc: '0', requiredEth: '0', needsUsdc: false, needsEth: false,
  });
});

test('funding requirements share fraction interpretation with order preparation', () => {
  expect(getPerpsFundingRequirements({ ...params, availableEth: '0.0001', draft: { ...params.draft, fraction: 100 } }))
    .toMatchObject({ requiredUsdc: '200', needsUsdc: false });
});

test.each(['200', '200.123456'])(
  'the available collateral input uses the same maximum as order preparation for %s USDC', (availableUsdc) => {
    const context = { ...params, availableUsdc };
    const funding = getPerpsFundingRequirements({ ...context, availableEth: '0.0001' });
    const maximum = resolvePerpsDraft({ ...context, draft: { ...params.draft, fraction: 100 } });
    expect(funding.availableCollateral).toBe(maximum.inputAmount);
    const entered = resolvePerpsDraft({ ...context,
      draft: { ...params.draft, amount: funding.availableCollateral! } });
    expect(entered.paymentAmount).toBe(availableUsdc);
  },
);

test.each(['0', '0.1', '0.2'])('available collateral cannot be negative for %s USDC', (availableUsdc) => {
  expect(getPerpsFundingRequirements({ ...params, availableUsdc, availableEth: '0',
    draft: { ...params.draft, amount: '' } }).availableCollateral).toBe('0');
});

test('reductions round up to release the requested USDC amount', () => {
  const liveAsset = { ...asset, context: { ...asset.context, markPx: '79604.675' } };
  const position = normalizePerpsPosition(params.accountId, liveAsset, {
    ...raw, szi: '0.00025', leverage: { type: 'isolated', value: 2 },
    marginUsed: '9.935083', unrealizedPnl: '0.016925', entryPx: '79551',
  });
  const editing = {
    ...params,
    asset: liveAsset,
    position,
    depositLimits: { ...depositLimits, minPositionMarginUsdc: '1' },
    draft: { ...params.draft, editing: true, leverage: 2, amount: '5' },
  };
  expect(resolvePerpsDraft(editing).orderSize).toBe('0.00013');
  const valid = resolvePerpsDraft({ ...editing, draft: { ...editing.draft, amount: '4.5' } });
  expect(valid.orderSize).toBe('0.00014');
  expect(Big(valid.orderSize!).mul(valid.markPrice).gte(10)).toBe(true);
  expect(resolvePerpsDraft({ ...editing, draft: { ...editing.draft, close: true } }).kind).toBe('close');
});

describe('the share of the position a reduction sells', () => {
  const reductionOf = (values: Partial<ApiPerpsPosition>, amount: string, markPx = '100000', leverage = 2) => {
    const market = { ...asset, context: { ...asset.context, markPx } };
    const position = normalizePerpsPosition(params.accountId, market, {
      ...raw, leverage: { type: 'isolated', value: leverage }, unrealizedPnl: '0', ...values,
    });
    const quote = resolvePerpsDraft({
      ...params, asset: market, position, now: Date.now(), draft: { ...params.draft, leverage, editing: true, amount },
    });
    return { quote, position, market };
  };
  const readRefusal = (run: () => unknown) => {
    try {
      run();
    } catch (err: any) {
      return { message: err.message, ...err };
    }
    return undefined;
  };
  const sides = [['long', ''], ['short', '-']] as const;
  // $100 invested each: $80 of profit, $50 of loss, and $50 at opening with $50 added later
  const positions = [
    ['profit', { szi: '0.002', marginUsed: '180', unrealizedPnl: '80' }, ['0.0005', '0.001', '0.0015'],
      ['45', '90', '135']],
    ['loss', { szi: '0.002', marginUsed: '50', unrealizedPnl: '-50' }, ['0.0005', '0.001', '0.0015'],
      ['12.5', '25', '37.5']],
    ['added margin', { szi: '0.001', marginUsed: '100' }, ['0.00025', '0.0005', '0.00075'], ['25', '50', '75']],
  ] as const;

  test.each(sides.flatMap(([side, sign]) => positions.map(([state, values, sizes, released]) => (
    [side, state, { ...values, szi: `${sign}${values.szi}` }, sizes, released] as const
  ))))('a %s with %s sells 25%%, 50%% and 75%% for 75, 50 and 25 of 100', (side, _, values, sizes, released) => {
    ['75', '50', '25'].forEach((amount, index) => {
      expect(reductionOf(values, amount).quote).toMatchObject({
        kind: 'reduce', side, collateral: amount, estimatedCollateral: amount, orderSize: sizes[index],
        size: Big(values.szi).abs().minus(sizes[index]).toFixed(),
        modify: { reduceOnly: true, size: sizes[index], depositAmount: released[index] },
      });
    });
  });

  test('a Short that doubled its margin takes every amount down to its minimum', () => {
    const short = { szi: '-0.002', marginUsed: '180', unrealizedPnl: '80', entryPx: '100000', positionValue: '120' };
    const sell = (amount: string) => reductionOf(short, amount, '60000').quote;
    expect(sell('75')).toMatchObject({ orderSize: '0.0005', notional: '90', modify: { depositAmount: '45' } });
    expect(sell('50')).toMatchObject({ orderSize: '0.001', notional: '60', modify: { depositAmount: '90' } });
    expect(sell('40')).toMatchObject({ orderSize: '0.0012', notional: '48', modify: { depositAmount: '108' } });
    // 12 of its 200 lots keep $10.80 of margin, and 11 would keep $9.90
    expect(() => sell('5')).toThrow(expect.objectContaining({ message: 'PerpsAmountTooSmall', minimumAmount: '6' }));
    expect(sell('6').orderSize).toBe('0.00188');
    expect(() => sell('5.99')).toThrow('PerpsAmountTooSmall');
  });

  test('added margin does not enlarge the order, which keeps its $10 minimum', () => {
    // $1,000 invested in $400 of size, then $100 in $40
    const sell = (amount: string) => reductionOf({ szi: '0.004', marginUsed: '1000' }, amount).quote.orderSize;
    expect(['900', '800', '750', '500'].map(sell)).toEqual(['0.0004', '0.0008', '0.001', '0.002']);
    const small = { szi: '0.0004', marginUsed: '100' };
    for (const amount of ['90', '80', '75']) {
      expect(() => reductionOf(small, amount)).toThrow('PerpsOrderTooSmall');
    }
    expect(reductionOf(small, '50').quote.orderSize).toBe('0.0002');
  });

  test('a position that lost half of its margin sells half of itself', () => {
    const { quote } = reductionOf(
      { szi: '0.01', marginUsed: '50', unrealizedPnl: '-50', entryPx: '100000', positionValue: '950' },
      '50', '95000', 10,
    );
    expect(quote).toMatchObject({ orderSize: '0.005', size: '0.005', modify: { depositAmount: '25' } });
  });

  test.each([
    ['75', '0.0025'], ['66.67', '0.00334'], ['90.01', '0.001'], ['50.05', '0.005'], ['98.9', '0.00011'],
  ])('a position at its entry price without added margin sells %s as its leverage does', (amount, size) => {
    expect(reductionOf({ marginUsed: '100' }, amount, '100000', 10).quote.orderSize).toBe(size);
  });

  test('the size differs from the share by less than a lot, and the named minimum passes in whole cents', () => {
    let reductions = 0;
    let minimums = 0;
    for (const szi of ['0.00321', '-0.0147', '0.25']) {
      for (const marginUsed of ['37.123456', '180.5', '2411.000001']) {
        for (const unrealizedPnl of ['0', '21.377', '-33.3', '-950.123456', '35.9']) {
          const invested = Big(marginUsed).minus(unrealizedPnl);
          for (const percent of [1, 7, 24.99, 33.33, 50, 68, 75, 91, 99, 99.9]) {
            const amount = invested.mul(100 - percent).div(100).round(2).toFixed();
            const sell = (value: string) => reductionOf({ szi, marginUsed, unrealizedPnl }, value, '61234.5');
            try {
              const { orderSize } = sell(amount).quote;
              const excess = Big(orderSize!).div(Big(szi).abs()).minus(invested.minus(amount).div(invested))
                .mul(Big(szi).abs());
              expect(excess.gt('-1e-12') && excess.lt('0.00001')).toBe(true);
              reductions++;
            } catch (err: any) {
              if (err.message === 'PerpsOrderTooSmall' || err.minimumReduction) continue;
              expect(err.message).toBe('PerpsAmountTooSmall');
              const minimum = Big(err.minimumAmount).round(2, Big.roundUp);
              expect(minimum.gt(amount) && minimum.lt(invested)).toBe(true);
              expect(sell(minimum.toFixed()).quote.kind).toBe('reduce');
              minimums++;
            }
          }
        }
      }
    }
    expect(reductions).toBeGreaterThan(200);
    expect(minimums).toBeGreaterThan(20);
  });

  test('a reduction that would sell the whole position names what to keep, or says that nothing can go', () => {
    const market = { ...asset, szDecimals: 0, context: { ...asset.context, markPx: '100' } };
    const sell = (szi: string, marginUsed: string, amount: string) => resolvePerpsDraft({
      ...params, asset: market, draft: { ...params.draft, leverage: 5, editing: true, amount },
      position: normalizePerpsPosition('a', market, {
        ...raw, szi, marginUsed, unrealizedPnl: '0', leverage: { type: 'isolated', value: 5 },
      }),
    });
    expect(() => sell('3', '60', '10'))
      .toThrow(expect.objectContaining({ message: 'PerpsAmountTooSmall', minimumAmount: '20' }));
    expect(sell('3', '60', '20')).toMatchObject({ orderSize: '2', size: '1', estimatedCollateral: '20' });
    expect(readRefusal(() => sell('1', '20', '15'))).toEqual({ message: 'PerpsAmountTooSmall' });
  });

  test('a large loss names the least margin in the invested amount', () => {
    // $100 invested is down to $12 of margin, so half would leave $6. $10 is 83.4% of it in whole lots
    const values = { szi: '0.01', marginUsed: '12', unrealizedPnl: '-88' };
    expect(readRefusal(() => reductionOf(values, '50', '100000', 10)))
      .toEqual({ message: 'PerpsAmountTooSmall', minimumAmount: '83.4', isMinimumExclusive: false });
    expect(reductionOf(values, '83.4', '100000', 10).quote).toMatchObject({
      orderSize: '0.00166', estimatedCollateral: '83.4', modify: { depositAmount: '1.992' },
    });
    expect(() => reductionOf(values, '83.39', '100000', 10)).toThrow('PerpsAmountTooSmall');
  });

  test.each([
    ['less than the least margin', '9.5', '-90.5', ['99.9', '95', '50', '1']],
    ['no more than the bridge fee above it', '10.15', '-89.85', ['99.9', '50']],
  ])('a position with %s names no amount to try', (_, marginUsed, unrealizedPnl, amounts) => {
    for (const amount of amounts) {
      expect(readRefusal(() => reductionOf({ szi: '0.01', marginUsed, unrealizedPnl }, amount, '100000', 10)))
        .toEqual({ message: 'PerpsAmountTooSmall' });
    }
  });

  test('the bridge fee is compared with the margin set free and named in the invested amount', () => {
    // $100 invested is down to $20 of margin, so $1 less frees $0.20
    const values = { szi: '0.01', marginUsed: '20', unrealizedPnl: '-80' };
    expect(readRefusal(() => reductionOf(values, '99', '100000', 10)))
      .toEqual({ message: 'PerpsAmountTooSmall', minimumReduction: '1' });
    expect(reductionOf(values, '98.99', '100000', 10).quote.modify?.depositAmount).toBe('0.22');
  });

  test('the least reduction is counted in whole lots, between the bridge fee and the least margin', () => {
    // 11 of the 550 lots free $0.204 and leave $10.006. 12 lots leave less than $10
    const sell = (amount: string) => reductionOf(
      { szi: '0.0055', marginUsed: '10.21', unrealizedPnl: '-9.79' }, amount, '100000', 28,
    ).quote.orderSize;
    expect(readRefusal(() => sell('19.9'))).toEqual({ message: 'PerpsAmountTooSmall', minimumReduction: '0.36' });
    expect(() => sell('19.64')).toThrow('PerpsAmountTooSmall');
    expect(['19.63', '19.6'].map(sell)).toEqual(['0.00011', '0.00011']);
    expect(() => sell('19.59')).toThrow('PerpsAmountTooSmall');
  });

  test('an amount one cent past the named least reduction always passes, and the named one does not', () => {
    const counts = { named: 0, order: 0, unnamed: 0 };
    for (const szDecimals of [0, 2, 5]) {
      for (const price of ['95', '61234.5']) {
        for (const notional of [150, 1100, 5400]) {
          const market = { ...asset, szDecimals, context: { ...asset.context, markPx: price } };
          const size = Big(notional).div(price).round(szDecimals, Big.roundUp).toFixed();
          for (const marginUsed of ['10.21', '12', '20.5', '61.234567']) {
            for (const unrealizedPnl of ['-250.5', '-41.123456', '-9.79', '0', '5.5']) {
              const position = normalizePerpsPosition('a', market, {
                ...raw, szi: size, marginUsed, unrealizedPnl, leverage: { type: 'isolated', value: 40 },
              });
              const invested = Big(position.collateral);
              const sell = (target: Big) => resolvePerpsDraft({
                ...params, asset: market, position,
                draft: { ...params.draft, leverage: 40, editing: true, amount: target.toFixed() },
              });
              const refusal = readRefusal(() => sell(invested.minus('0.01').round(2, Big.roundDown)));
              if (!refusal?.minimumReduction) {
                counts[refusal?.message === 'PerpsOrderTooSmall' ? 'order' : 'unnamed']++;
                continue;
              }
              // The input takes whole cents, so these are the first amount past the named reduction and the one before
              const accepted = invested.minus(refusal.minimumReduction).minus('0.000001').round(2, Big.roundDown);
              expect(sell(accepted).kind).toBe('reduce');
              expect(() => sell(accepted.plus('0.01'))).toThrow('PerpsAmountTooSmall');
              counts.named++;
            }
          }
        }
      }
    }
    expect(counts.named).toBeGreaterThan(20);
    expect(counts.order).toBeGreaterThan(20);
  });

  test('a reduction below both the bridge fee and the $10 order names the order, which is larger', () => {
    // $0.10 of $100 at 10x frees $0.10 and sells $1. A reduction of $0.21 would still sell only $2.10
    expect(readRefusal(() => reductionOf({ marginUsed: '100' }, '99.9', '100000', 10)))
      .toEqual({ message: 'PerpsOrderTooSmall' });
  });

  test.each(['0.00049', '0.00051', '0.0015', '0.002'])('a build that sells %s in place of 0.0005 is refused', (s) => {
    const { quote, market } = reductionOf({ szi: '0.002', marginUsed: '180', unrealizedPnl: '80' }, '75');
    const build = (size: string) => ({ marketReferencePrice: '100000', action: {
      orders: [{ a: 0, b: false, r: true, s: size, p: '95500', t: { limit: { tif: 'Ioc' } } }],
    } });
    expect(() => validatePerpsReviewedBuild(quote, market, build('0.0005'))).not.toThrow();
    expect(() => validatePerpsReviewedBuild(quote, market, build(s))).toThrow('PerpsReviewChanged');
    expect(() => validatePerpsOrderSize(quote, market, s)).toThrow('PerpsReviewChanged');
  });
});

test('minimum order validation checks rounded leveraged size but leaves full dust closes available', () => {
  expect(() => resolvePerpsDraft({ ...params, draft: { ...params.draft, amount: '5', leverage: 1 } }))
    .toThrow('PerpsAmountTooSmall');
  const position = normalizePerpsPosition(params.accountId, asset, { ...raw, szi: '0.00001' });
  const close = resolvePerpsDraft({ ...params, position, draft: { ...params.draft, editing: true, close: true } });
  expect(close.orderSize).toBe('0.00001');
});

test.each([
  ['79762', 5, true, '83750'],
  ['79762', 5, false, '75774'],
  ['1.23456', 4, true, '1.29'],
  ['1.23456', 4, false, '1.18'],
  ['100000', 5, true, '105000'],
  ['1.1985', 3, true, '1.258'],
  ['138.397', 5, true, '145.3'],
  ['100.01', 5, true, '105'],
  ['0.000123456', 0, true, '0.000129'],
  ['0.000123456', 0, false, '0.000118'],
])('reviewed IOC price %s (%s decimals, buy=%s) is rounded within the limit', (price, decimals, buy, expected) => {
  expect(getPerpsReviewedLimitPrice(Big(price), decimals, buy)).toBe(expected);
});

test('market requests preserve amount intent, and only a reduction sends its size', () => {
  const position = normalizePerpsPosition(params.accountId, asset, raw);
  for (const quote of [
    resolvePerpsDraft(params),
    resolvePerpsDraft({ ...params, position, draft: { ...params.draft, editing: true, amount: '120' } }),
    resolvePerpsDraft({ ...params, position, draft: { ...params.draft, editing: true, amount: '75' } }),
  ]) {
    const request = quote.open ?? quote.modify!;
    expect(request).toMatchObject({ asset: asset.id, slippage: 0.045 });
    for (const field of ['price', 'tif']) expect(request).not.toHaveProperty(field);
    expect(quote.modify?.size).toBe(quote.kind === 'reduce' ? '0.0025' : undefined);
  }
  const close = resolvePerpsDraft({ ...params, position, draft: { ...params.draft, editing: true, close: true } });
  expect(close.close).toMatchObject({ asset: asset.id, slippage: 0.045 });
  expect(close.orderSize).toBe('0.01');
});

test.each([
  ['long before threshold', '84.01', '1', '80', false],
  ['long at threshold', '84', '1', '80', true],
  ['long beyond liquidation', '79', '1', '80', true],
  ['long profitable', '110', '1', '80', false],
  ['short before threshold', '115.99', '-1', '120', false],
  ['short at threshold', '116', '-1', '120', true],
  ['short beyond liquidation', '121', '-1', '120', true],
  ['short profitable', '90', '-1', '120', false],
  ['missing liquidation', '84', '1', null, false], // eslint-disable-line no-null/no-null -- API uses null for missing liquidation prices.
  ['invalid liquidation direction', '110', '1', '120', false],
  ['zero entry distance', '100', '1', '100', false],
  ['closed position', '80', '0', '80', false],
  ['invalid price', 'bad', '1', '80', false],
])('liquidation warning: %s', (_, mark, size, liquidation, expected) => {
  const position = { ...raw, entryPx: '100', szi: size, liquidationPx: liquidation };
  const normalized = normalizePerpsPosition('a', { ...asset, context: { ...asset.context, markPx: mark } }, position);
  expect(normalized.isNearLiquidation).toBe(expected);
  if (expected) expect(normalized.liquidationWarningPrice).toBe(size === '1' ? '84' : '116');
});

test('open keeps gross deposit, collateral and leveraged base quantity distinct', () => {
  const q = resolvePerpsDraft(params);
  expect(q.paymentAmount).toBe('50.2');
  expect(q.collateral).toBe('50');
  expect(q.orderSize).toBe('0.005');
  expect(q.notional).toBe('500');
});
test('isolated equity already includes P&L; cross margin does not', () => {
  expect(normalizePerpsPosition('a', asset, raw)).toMatchObject({
    equity: '110', collateral: '100', returnOnEquity: '0.1',
  });
  expect(
    normalizePerpsPosition('a', asset, { ...raw, leverage: { type: 'cross', value: 10 } }),
  ).toMatchObject({ equity: '120', collateral: '110' });
});
test('increase sends the delta size and deposit, not the new target', () => {
  const q = resolvePerpsDraft({
    ...params,
    position: normalizePerpsPosition('a', asset, raw),
    draft: { ...params.draft, amount: '150', editing: true },
  });
  expect(q.kind).toBe('increase');
  expect(q.modify).not.toHaveProperty('size');
  expect(q.orderSize).toBe('0.005');
  expect(q.modify?.depositAmount).toBe('50.2');
  expect(q.size).toBe('0.015');
});
test('partial reduction releases a gross USDC amount with no incoming payment', () => {
  const q = resolvePerpsDraft({
    ...params,
    position: normalizePerpsPosition('a', asset, raw),
    draft: { ...params.draft, amount: '75', editing: true },
  });
  expect(q.kind).toBe('reduce');
  expect(q.modify).toMatchObject({ depositAmount: '27.5', size: '0.0025', reduceOnly: true });
  expect(q.paymentAmount).toBe('0');
  expect(q.bridgeFee).toBe('0.2');
  expect(q.size).toBe('0.0075');
  expect(q.previousNotional).toBe('1000');
  expect(q.notional).toBe('750');
  expect(q.receiveStatus).toBe('pending');
  expect(q).not.toHaveProperty('receiveAmount');
  expect(q.liquidationPrice).toBe('90500');
  expect(q.estimatedLiquidationPrice).toBeUndefined();
});

test.each(['10', '-10', '0'])('close review keeps P&L %s distinct from equity and pending withdrawal', (pnl) => {
  const position = normalizePerpsPosition('a', asset, { ...raw, unrealizedPnl: pnl });
  const q = resolvePerpsDraft({
    ...params, position, draft: { ...params.draft, amount: '0', editing: true, close: true },
  });
  expect(q.profitLoss).toBe(pnl);
  expect(q.equity).toBe('110');
  expect(q.profitLoss).not.toBe(q.equity);
  expect(q.returnOnEquity).toBe(position.returnOnEquity);
  expect(q.receiveStatus).toBe('pending');
  expect(q).not.toHaveProperty('receiveAmount');
  expect(q.paymentAmount).toBe('0');
  expect(q.bridgeFee).toBe('0.2');
});

test('open interest is converted to USD with decimal precision and unavailable data stays absent', () => {
  const withContext = (openInterest: string, markPx: string) => ({
    ...asset, context: { ...asset.context, openInterest, markPx },
  });
  expect(getPerpsOpenInterestUsd(withContext('171497500.0', '1.3375'))).toBe('229377906.25');
  expect(getPerpsOpenInterestUsd(withContext('0', '100'))).toBe('0');
  expect(getPerpsOpenInterestUsd(asset)).toBeUndefined();
  expect(getPerpsOpenInterestUsd(withContext('100', '0'))).toBeUndefined();
  expect(getPerpsOpenInterestUsd(withContext('-1', '100'))).toBeUndefined();
});
test('zero target uses close; unchanged leverage-only does not make a deposit', () => {
  const position = normalizePerpsPosition('a', asset, raw);
  expect(
    resolvePerpsDraft({ ...params, position, draft: { ...params.draft, amount: '0', editing: true } }).kind,
  ).toBe('close');
  const q = resolvePerpsDraft({
    ...params,
    position,
    draft: { ...params.draft, amount: '100', leverage: 5, editing: true },
  });
  expect(q.modify).toMatchObject({ leverage: 5 });
  expect(q.paymentAmount).toBe('0');
  expect(q.modify?.depositAmount).toBeUndefined();
});
test('modify estimate deposit funds a leverage decrease and stays zero on an increase', () => {
  const position = normalizePerpsPosition('a', asset, raw);
  const decrease = resolvePerpsDraft({
    ...params,
    position,
    draft: { ...params.draft, amount: '100', leverage: 5, editing: true },
  });
  applyPerpsLeverageChangeDeposit(decrease, '100.2', params.availableUsdc);
  expect(decrease.paymentAmount).toBe('105.2');
  expect(decrease.bridgeFee).toBe('0.2');
  expect(decrease.collateral).toBe('205');
  expect(decrease.size).toBe('0.01');
  expect(decrease.modify).toMatchObject({ leverage: 5, depositAmount: '105.2' });

  const quoted = resolvePerpsDraft({
    ...params,
    position,
    availableUsdc: '80',
    draft: { ...params.draft, amount: '100', leverage: 5, editing: true },
  });
  applyPerpsLeverageChangeDeposit(quoted, '45.2', '80');
  expect(() => validatePerpsReviewedBuild(quoted, asset, {
    updateLeverage: { action: { asset: 0, leverage: 5, isCross: false } },
    updateIsolatedMargin: { action: { type: 'updateIsolatedMargin', asset: 0, isBuy: true, ntli: 50_000_000 } },
    deposit: { ...depositFixture, requiresPermitSignature: true as const },
  })).not.toThrow();
  expect(() => validatePerpsReviewedBuild(quoted, asset, {
    updateLeverage: { action: { asset: 0, leverage: 5, isCross: false } },
    deposit: { ...depositFixture, requiresPermitSignature: true as const },
  })).toThrow('PerpsReviewChanged');

  const increase = resolvePerpsDraft({
    ...params,
    position,
    draft: { ...params.draft, amount: '100', leverage: 20, editing: true },
  });
  applyPerpsLeverageChangeDeposit(increase, '0', params.availableUsdc);
  expect(increase.paymentAmount).toBe('0');
  expect(increase.bridgeFee).toBe('0');
  expect(increase.collateral).toBe('100');
  expect(increase.modify?.depositAmount).toBe('0');
  expect(() => validatePerpsReviewedBuild(increase, asset, {
    updateLeverage: { action: { asset: 0, leverage: 20, isCross: false } },
  })).not.toThrow();
  expect(() => validatePerpsReviewedBuild(increase, asset, {
    updateLeverage: { action: { asset: 0, leverage: 20, isCross: false } },
    deposit: { ...depositFixture, requiresPermitSignature: true as const },
  })).toThrow('PerpsReviewChanged');
  expect(() => applyPerpsLeverageChangeDeposit(increase, '500', '10')).toThrow('PerpsInsufficientUsdc');
});
test.each([
  ['the wallet covers the headroom', '56', '55.2', '155'],
  ['the wallet covers only part of the headroom', '52', '52', '151.8'],
  ['the wallet holds exactly the need', '50.2', '50.2', '150'],
  ['a preview reads no wallet', undefined, '55.2', '155'],
])('a leverage decrease reviews half a percent of the position above its need when %s', (
  _, available, deposit, collateral,
) => {
  const quote = resolvePerpsDraft({ ...params, position: normalizePerpsPosition('a', asset, raw),
    draft: { ...params.draft, amount: '100', leverage: 5, editing: true } });
  applyPerpsLeverageChangeDeposit(quote, '50.2', available);
  expect(quote).toMatchObject({ paymentAmount: deposit, collateral, modify: { depositAmount: deposit } });
});
test.each([
  ['covers the headroom', '56', '55.2', '155'],
  ['covers only part of the headroom', '52', '52', '151.8'],
  ['does not cover the need', '40', '55.2', '155'],
])('a previewed leverage deposit is limited by a wallet that %s', (_, available, deposit, collateral) => {
  const quote = resolvePerpsDraft({ ...params, position: normalizePerpsPosition('a', asset, raw),
    draft: { ...params.draft, amount: '100', leverage: 5, editing: true } });
  applyPerpsLeverageChangeDeposit(quote, '50.2');
  limitPerpsLeverageChangeDeposit(quote, '50.2', available);
  expect(quote).toMatchObject({ paymentAmount: deposit, collateral, modify: { depositAmount: deposit } });
});
test.each([[-25, 'reduce', '0'], [-5, 'reduce', '0'], [5, 'increase', '5.2'], [25, 'increase', '25.2']] as const)(
  'a %i%% position edit needs no wallet balance', (fraction, kind, paymentAmount) => {
    const position = normalizePerpsPosition(params.accountId, asset, raw);
    const quote = resolvePerpsDraft({
      ...params, availableUsdc: undefined, position, draft: { ...params.draft, editing: true, fraction },
    });
    expect(quote).toMatchObject({ kind, paymentAmount });
  },
);

test.each([['0.25', '-0.25'], ['-0.25', '0.25'], ['0', '0']])(
  'a position with cumFunding.sinceOpen %s reports funding %s, positive when received', (sinceOpen, funding) => {
    const cumFunding = { allTime: '1', sinceChange: '1', sinceOpen };
    expect(normalizePerpsPosition(params.accountId, asset, { ...raw, cumFunding }).funding).toBe(funding);
  },
);

test('the receive estimate is the share of the position value less trading and bridge fees', () => {
  const estimatedFees = { trading: '0.3', bridge: '0.2', total: '0.5' };
  const quote = { equity: '110', orderSize: '0.0025', previousSize: '0.01', estimatedFees } as ApiPerpsQuote;

  expect(getPerpsReceiveEstimate({ ...quote, kind: 'reduce' })).toBe('27');
  expect(getPerpsReceiveEstimate({ ...quote, kind: 'close' })).toBe('109.5');
  expect(getPerpsReceiveEstimate({ ...quote, kind: 'close', estimatedFees: undefined })).toBeUndefined();
  expect(getPerpsReceiveEstimate({ ...quote, kind: 'reduce', equity: '2' })).toBeUndefined();
  expect(getPerpsReceiveEstimate({ ...quote, kind: 'increase' })).toBeUndefined();
});

test('fractions reserve bridge fee and enforce available collateral', () => {
  const q = resolvePerpsDraft({ ...params, draft: { ...params.draft, fraction: 100 } });
  expect(q.paymentAmount).toBe('200');
  expect(() => resolvePerpsDraft({ ...params, availableUsdc: '50' })).toThrow('PerpsInsufficientUsdc');
});

test.each([
  // 64.6% of the size keeps $10.007 of the margin, and 64.5% less than $10
  { marginUsed: '15.49', unrealizedPnl: '-0.2', minimumAmount: '10.13574' },
  { marginUsed: '12', unrealizedPnl: '-3.69', minimumAmount: '13.08546' },
])('minimum amount explains the required collateral for a losing position: %j', (values) => {
  const position = normalizePerpsPosition('a', asset, { ...raw, ...values });
  const resolve = (amount: string) => resolvePerpsDraft({
    ...params, position, draft: { ...params.draft, editing: true, amount },
  });
  expect(() => resolve('10')).toThrow(expect.objectContaining({
    message: 'PerpsAmountTooSmall', minimumAmount: values.minimumAmount, isMinimumExclusive: false,
  }));
  expect(resolve(values.minimumAmount).kind).toBe('reduce');
});

test('minimum amount covers both bridge and margin limits, and a small reduction names the $10 order', () => {
  expect(() => resolvePerpsDraft({
    ...params, draft: { ...params.draft, amount: '1' },
    depositLimits: { ...depositLimits, minPositionMarginUsdc: '15' },
  })).toThrow(expect.objectContaining({ minimumAmount: '15', isMinimumExclusive: false }));
  expect(() => resolvePerpsDraft({
    ...params, draft: { ...params.draft, amount: '1' },
    depositLimits: { ...depositLimits, minOpenDepositUsdc: '20.2' },
  })).toThrow(expect.objectContaining({ minimumAmount: '20', isMinimumExclusive: false }));
  const position = normalizePerpsPosition('a', asset, raw);
  expect(() => resolvePerpsDraft({
    ...params, position, draft: { ...params.draft, editing: true, amount: '101.5' },
    depositLimits: { ...depositLimits, minIncreaseDepositUsdc: '2.2' },
  })).toThrow(expect.objectContaining({ minimumAmount: '102', isMinimumExclusive: true }));
  expect(() => resolvePerpsDraft({
    ...params, position, draft: { ...params.draft, editing: true, amount: '99.9' },
  })).toThrow('PerpsOrderTooSmall');
});

test('a reduction whose order is worth less than the market minimum is refused', () => {
  const position = normalizePerpsPosition('a', asset, raw);
  const resolve = (amount: string) => resolvePerpsDraft({
    ...params, position, draft: { ...params.draft, editing: true, amount },
  });
  // Taking 1% off sells 0.0001 BTC: $10 at the $100,000 mark, but $9.55 at the $95,500 limit its build takes at the
  // default 5% slippage. Taking 1.1% off sells 0.00011 BTC, $10.505 at that limit.
  expect(() => resolve('99.5')).toThrow('PerpsOrderTooSmall');
  expect(() => resolve('99')).toThrow('PerpsOrderTooSmall');
  expect(resolve('98.9').kind).toBe('reduce');
  // The limit follows the mid, whatever the mark lags at
  const lagging = { ...asset, context: { ...asset.context, markPx: '110000', midPx: '100000' } };
  expect(resolvePerpsDraft({
    ...params, asset: lagging, position: normalizePerpsPosition('a', lagging, raw),
    draft: { ...params.draft, editing: true, amount: '98.9' },
  }).kind).toBe('reduce');
});

test('insufficient balance reports the incremental payment and only a known fee', () => {
  const quote = resolvePerpsDraft({
    ...params, position: normalizePerpsPosition('a', asset, raw),
    draft: { ...params.draft, editing: true, amount: '103', funding: 'balance' },
  });
  expect(() => assertPerpsBalanceCovers({ ...quote, estimatedFees: { trading: '0.019', total: '0.019' } }, asset, '2'))
    .toThrow(expect.objectContaining({ requiredBalance: '3.019', availableBalance: '2' }));
  expect(() => assertPerpsBalanceCovers(quote, asset, '2'))
    .toThrow(expect.objectContaining({ requiredBalance: undefined, availableBalance: '2' }));
});
test('rejects unsupported leverage, dust and stale position intentions', () => {
  expect(() => resolvePerpsDraft({ ...params, draft: { ...params.draft, leverage: 41 } })).toThrow(
    'PerpsInvalidLeverage',
  );
  expect(() => resolvePerpsDraft({ ...params, draft: { ...params.draft, amount: '0.01' } })).toThrow(
    'PerpsAmountTooSmall',
  );
  expect(() => resolvePerpsDraft({
    ...params,
    depositLimits: { minOpenDepositUsdc: '60', minIncreaseDepositUsdc: '0.2', minPositionMarginUsdc: '10' },
  })).toThrow('PerpsAmountTooSmall');
  expect(() => resolvePerpsDraft({
    ...params,
    position: normalizePerpsPosition('a', asset, raw),
    depositLimits: { minOpenDepositUsdc: '10.2', minIncreaseDepositUsdc: '80', minPositionMarginUsdc: '10' },
    draft: { ...params.draft, amount: '150', editing: true },
  })).toThrow('PerpsAmountTooSmall');
  const position = normalizePerpsPosition('a', asset, raw);
  const smallIncrease = resolvePerpsDraft({
    ...params,
    position,
    draft: { ...params.draft, amount: '102', editing: true },
  });
  expect(smallIncrease.kind).toBe('increase');
  expect(smallIncrease.paymentAmount).toBe('2.2');
  expect(() => resolvePerpsDraft({
    ...params,
    position,
    depositLimits: { minOpenDepositUsdc: '10.2', minIncreaseDepositUsdc: '0.5', minPositionMarginUsdc: '10' },
    draft: { ...params.draft, amount: '100.3', editing: true },
  })).toThrow('PerpsAmountTooSmall');
  expect(resolvePerpsDraft({
    ...params,
    position,
    draft: { ...params.draft, amount: '10', editing: true },
  }).kind).toBe('reduce');
  expect(resolvePerpsDraft({
    ...params,
    position,
    draft: { ...params.draft, amount: '9.1', editing: true },
  }).kind).toBe('reduce');
  expect(() => resolvePerpsDraft({ ...params, draft: { ...params.draft, editing: true } })).toThrow(
    'PerpsPositionChanged',
  );
});
test.each([
  { marginUsed: '120', unrealizedPnl: '20', amount: '9', accepted: true },
  { marginUsed: '80', unrealizedPnl: '-20', amount: '12', accepted: false },
  // Hyperliquid reports a short's rawUsd as its margin plus its position value, which is not margin to spare.
  { marginUsed: '80', unrealizedPnl: '-20', szi: '-0.01', rawUsd: '1080', amount: '12', accepted: false },
])('minimum margin uses the backend balance independently of invested collateral: %j', (values) => {
  const leverage = { ...raw.leverage, rawUsd: values.rawUsd };
  const position = normalizePerpsPosition('a', asset, {
    ...raw, marginUsed: values.marginUsed, unrealizedPnl: values.unrealizedPnl, szi: values.szi ?? raw.szi, leverage,
  });
  const resolve = () => resolvePerpsDraft({
    ...params, position, draft: { ...params.draft, editing: true, amount: values.amount },
  });
  if (values.accepted) expect(resolve().kind).toBe('reduce');
  else expect(resolve).toThrow('PerpsAmountTooSmall');
});

test('a build switches the account to Unified only when the reviewed quote says so', () => {
  const q = resolvePerpsDraft({ ...params, now: Date.now() });
  const build = {
    marketReferencePrice: '100000',
    action: { orders: [{ a: 0, b: true, r: false, s: '0.00497', p: '100500', t: { limit: { tif: 'Ioc' } } }] },
    deposit: { ...depositFixture, requiresPermitSignature: true as const },
    updateLeverage: { action: { asset: 0, leverage: 10, isCross: false } },
  };
  const setAbstraction = { action: { type: 'userSetAbstraction', abstraction: 'unifiedAccount' } };
  expect(() => validatePerpsReviewedBuild(q, asset, { ...build, setAbstraction })).toThrow('PerpsReviewChanged');

  const disclosed = { ...q, switchesToUnified: true };
  expect(() => validatePerpsReviewedBuild(disclosed, asset, { ...build, setAbstraction })).not.toThrow();
  expect(() => validatePerpsReviewedBuild(disclosed, asset, build)).toThrow('PerpsReviewChanged');
});

test.each([
  { reviewed: undefined, built: 88, isSigned: true },
  { reviewed: 44, built: 0, isSigned: true },
  { reviewed: 0, built: 0, isSigned: true },
  { reviewed: 0, built: 88, isSigned: false },
  { reviewed: 44, built: 45, isSigned: false },
  { reviewed: undefined, built: 89, isSigned: false },
])('a build may lower the service fee its review quoted, never raise it: %j', ({ reviewed, built, isSigned }) => {
  const quote = { ...resolvePerpsDraft({ ...params, now: Date.now() }), builderFee: reviewed };
  const build = {
    marketReferencePrice: '100000',
    action: {
      builder: { b: '0x0000000000000000000000000000000000000001', f: built },
      orders: [{ a: 0, b: true, r: false, s: '0.00497', p: '100500', t: { limit: { tif: 'Ioc' } } }],
    },
    deposit: { ...depositFixture, requiresPermitSignature: true as const },
    updateLeverage: { action: { asset: 0, leverage: 10, isCross: false } },
  };

  const validate = () => validatePerpsReviewedBuild(quote, asset, build);

  if (isSigned) expect(validate).not.toThrow();
  else expect(validate).toThrow('PerpsReviewChanged');
});

test('the review shows the worst price the signed order may fill at', () => {
  const position = normalizePerpsPosition(params.accountId, asset, raw);
  expect(resolvePerpsDraft(params)).toMatchObject({ worstPrice: '105000', slippage: 0.05 });
  const midAsset = { ...asset, context: { ...asset.context, midPx: '100010' } };
  expect(resolvePerpsDraft({ ...params, asset: midAsset }).worstPrice).toBe('105010');
  const close = resolvePerpsDraft({ ...params, position, draft: { ...params.draft, editing: true, close: true } });
  expect(close.worstPrice).toBe('95000');
  const leverage = resolvePerpsDraft({ ...params, position,
    draft: { ...params.draft, editing: true, leverageOnly: true, leverage: 5 } });
  expect(leverage.worstPrice).toBeUndefined();
  expect(leverage.slippage).toBeUndefined();
});

test('a build whose limit is past the reviewed worst price is not signed', () => {
  const quote = resolvePerpsDraft({ ...params, now: Date.now() });
  const order = { a: 0, b: true, r: false, s: '0.00497', p: '104510', t: { limit: { tif: 'Ioc' } } };
  const build = {
    marketReferencePrice: '100010', action: { orders: [order] },
    deposit: { ...depositFixture, requiresPermitSignature: true as const },
    updateLeverage: { action: { asset: 0, leverage: 10, isCross: false } },
  };
  expect(() => validatePerpsReviewedBuild(quote, asset, build)).not.toThrow();
  expect(() => validatePerpsReviewedBuild(quote, asset, {
    ...build, marketReferencePrice: '104000', action: { orders: [{ ...order, p: '105010' }] },
  })).toThrow('PerpsReviewChanged');
});

test('a build is checked against the mid its quote was priced from, not a lagging catalogue', () => {
  const quote = resolvePerpsDraft({ ...params, now: Date.now() });
  applyPerpsWorstPrice(quote, { ...asset, context: { ...asset.context, midPx: '106000' } });
  expect(quote.referencePrice).toBe('106000');
  const order = { a: 0, b: true, r: false, s: '0.0047', p: '110000', t: { limit: { tif: 'Ioc' } } };
  expect(() => validatePerpsReviewedBuild(quote, asset, {
    marketReferencePrice: '106000', action: { orders: [order] },
    deposit: { ...depositFixture, requiresPermitSignature: true as const },
    updateLeverage: { action: { asset: 0, leverage: 10, isCross: false } },
  })).not.toThrow();
});

test('signed order must match reviewed asset, size, direction, slippage and deposit', () => {
  const q = resolvePerpsDraft({ ...params, now: Date.now() });
  const order = { a: 0, b: true, r: false, s: '0.00497', p: '100500', t: { limit: { tif: 'Ioc' } } };
  const build = {
    marketReferencePrice: '100000',
    action: { orders: [order] }, deposit: { ...depositFixture, requiresPermitSignature: true as const },
    updateLeverage: { action: { asset: 0, leverage: 10, isCross: false } },
  };
  expect(() => validatePerpsReviewedBuild(q, asset, build)).not.toThrow();
  for (const change of [{ a: 1 }, { b: false }, { s: '0.05' }, { p: '105001' }, { r: true },
    { t: { limit: { tif: 'Gtc' } } }, { t: { limit: { tif: 'Alo' } } },
    { t: { trigger: { isMarket: true, triggerPx: '100000', tpsl: 'tp' } } },
    { t: { limit: { tif: 'Ioc' }, trigger: { isMarket: true } } },
    { t: undefined },
  ]) {
    expect(() =>
      validatePerpsReviewedBuild(q, asset, { ...build, action: { orders: [{ ...order, ...change }] } }),
    ).toThrow('PerpsReviewChanged');
  }
  expect(() => validatePerpsReviewedBuild(q, asset, {
    ...build, deposit: { ...build.deposit, amountUsdc: '51' },
  })).toThrow('PerpsReviewChanged');
});

test.each(['open', 'increase', 'reduce', 'close', 'leverage'] as const)(
  '%s validates every action against the pinned canonical wire index', (kind) => {
    const canonical = { ...asset, wireAssetIndex: 110005 };
    const position = kind === 'open' ? undefined : normalizePerpsPosition(params.accountId, canonical, raw);
    const quote = resolvePerpsDraft({ ...params, asset: canonical, position,
      draft: { ...params.draft, editing: kind !== 'open',
        amount: kind === 'open' ? '50' : kind === 'increase' ? '150' : kind === 'reduce' ? '75' : '100',
        leverage: kind === 'leverage' ? 5 : 10, close: kind === 'close' } });
    expect(quote.kind).toBe(kind);
    expect(quote.wireAssetIndex).toBe(110005);
    const order = { a: 110005, b: kind === 'open' || kind === 'increase', r: kind === 'reduce' || kind === 'close',
      s: quote.orderSize, p: '99500', t: { limit: { tif: 'Ioc' } } };
    const build = {
      marketReferencePrice: '100000',
      action: kind === 'leverage' ? undefined : { orders: [order] },
      updateLeverage: { action: { asset: 110005, leverage: quote.leverage, isCross: quote.isCross } },
      deposit: kind === 'open' || kind === 'increase'
        ? { ...depositFixture, requiresPermitSignature: true as const } : undefined,
    };
    expect(() => validatePerpsReviewedBuild(quote, canonical, build)).not.toThrow();
    expect(() => validatePerpsReviewedBuild(quote, canonical, {
      ...build, updateLeverage: { action: { ...build.updateLeverage.action, asset: canonical.index } },
    })).toThrow('PerpsReviewChanged');
    if (kind !== 'leverage') {
      expect(() => validatePerpsReviewedBuild(quote, canonical, {
        ...build, action: { orders: [{ ...order, a: canonical.index }] },
      })).toThrow('PerpsReviewChanged');
    }
    expect(() => validatePerpsReviewedBuild(quote, { ...canonical, wireAssetIndex: 110006 }, build))
      .toThrow('PerpsReviewChanged');
    expect(() => validatePerpsReviewedBuild(quote, { ...canonical, id: 'another-market' }, build))
      .toThrow('PerpsReviewChanged');
    expect(() => validatePerpsReviewedBuild({ ...quote, wireAssetIndex: undefined }, canonical, build))
      .toThrow('PerpsReviewChanged');
  },
);

test.each(['open', 'increase', 'reduce', 'close', 'leverage'] as const)(
  'HIP-3 %s validates backend builds against the canonical index', (kind) => {
    const market = { ...asset, id: 'hyperliquid:xyz:NVDA', name: 'xyz:NVDA', symbol: 'NVDA', dex: 'xyz', index: 12,
      wireAssetIndex: 110012, szDecimals: 2, context: { ...asset.context, markPx: '190', prevDayPx: '189' } };
    const position = kind === 'open' ? undefined : normalizePerpsPosition(params.accountId, market, {
      ...raw, coin: market.name, szi: '10', marginUsed: '200', unrealizedPnl: '0',
    });
    const quote = resolvePerpsDraft({ ...params, asset: market, position, now: Date.now(),
      draft: { ...params.draft, assetId: market.id, editing: kind !== 'open',
        amount: kind === 'open' ? '50' : kind === 'increase' ? '250' : kind === 'reduce' ? '150' : '200',
        leverage: kind === 'leverage' ? 5 : 10, close: kind === 'close' } });
    if (kind === 'leverage') applyPerpsLeverageChangeDeposit(quote, '40.7', params.availableUsdc);
    const isBuy = kind === 'open' || kind === 'increase';
    const order = { a: 110012, b: isBuy, r: !isBuy, s: quote.orderSize,
      p: isBuy ? '199.5' : '180.5', t: { limit: { tif: 'Ioc' } } };
    const build = {
      marketReferencePrice: '190',
      action: kind === 'leverage' ? undefined : { type: 'order', grouping: 'na', orders: [order] },
      updateLeverage: kind === 'open' || kind === 'leverage'
        ? { action: { type: 'updateLeverage', asset: 110012, leverage: quote.leverage, isCross: false } } : undefined,
      updateIsolatedMargin: kind === 'leverage'
        ? { action: { type: 'updateIsolatedMargin', asset: 110012, isBuy: true, ntli: 50000000 } } : undefined,
      deposit: kind === 'open' || kind === 'increase' || kind === 'leverage'
        ? { ...depositFixture, requiresPermitSignature: true as const } : undefined,
    };
    expect(quote.wireAssetIndex).toBe(110012);
    expect(() => validatePerpsReviewedBuild(quote, market, build)).not.toThrow();
    if (kind === 'leverage') {
      expect(() => validatePerpsReviewedBuild(quote, market, {
        ...build, updateIsolatedMargin: { action: { ...build.updateIsolatedMargin!.action, asset: 110013 } },
      })).toThrow('PerpsReviewChanged');
    } else {
      for (const a of [-1, 1.5, '110012', Number.MAX_SAFE_INTEGER + 1]) {
        expect(() => validatePerpsReviewedBuild(quote, market, {
          ...build, action: { orders: [{ ...order, a }] },
        })).toThrow('PerpsReviewChanged');
      }
      if (build.updateLeverage) {
        expect(() => validatePerpsReviewedBuild(quote, market, {
          ...build, updateLeverage: { action: { ...build.updateLeverage!.action, asset: 110013 } },
        })).toThrow('PerpsReviewChanged');
      }
    }
  },
);

test('the current collateral and a reset describe an unchanged position without creating an order', () => {
  const position = normalizePerpsPosition('a', asset, raw);
  const quote = resolvePerpsDraft({ ...params, position, draft: { ...params.draft, amount: '100', editing: true } });
  expect(quote.kind).toBe('unchanged');
  expect(quote.inputAmount).toBe('100');
  expect(quote.modify).toBeUndefined();
  expect(() => validatePerpsReviewedBuild(quote, asset, {})).toThrow('PerpsUnchanged');
  const reset = resolvePerpsDraft({ ...params, position,
    draft: { ...params.draft, amount: '250', editing: true, reset: true } });
  expect(reset.kind).toBe('unchanged');
  expect(reset.inputAmount).toBe('100');
});

test('short reductions buy back only the reviewed delta and keep the margin mode', () => {
  const position = normalizePerpsPosition('a', asset, { ...raw, szi: '-0.01' });
  const quote = resolvePerpsDraft({ ...params, position, draft: { ...params.draft, amount: '75', editing: true } });
  expect(quote.side).toBe('short');
  const build = { marketReferencePrice: '100000', action: {
    orders: [{ a: 0, b: true, r: true, s: '0.0025', p: '100500', t: { limit: { tif: 'Ioc' } } }],
  } };
  expect(() => validatePerpsReviewedBuild(quote, asset, build)).not.toThrow();
  expect(() => validatePerpsReviewedBuild(quote, asset, {
    ...build, updateLeverage: { action: { asset: 0, leverage: 10, isCross: true } },
  })).toThrow('PerpsReviewChanged');
});

test('backend limits govern the gross deposit and preserve the entered target', () => {
  expect(() => resolvePerpsDraft({
    ...params, depositLimits: {
      minOpenDepositUsdc: '60', minIncreaseDepositUsdc: '10.2', minPositionMarginUsdc: '10',
    },
  }))
    .toThrow('PerpsAmountTooSmall');
  const quote = resolvePerpsDraft({ ...params,
    depositLimits: { minOpenDepositUsdc: '10.2', minIncreaseDepositUsdc: '10.2', minPositionMarginUsdc: '10' } });
  expect(quote.collateral).toBe('50');
  expect(quote.open?.depositAmount).toBe('50.2');
  expect(quote.open).not.toHaveProperty('size');
});

test('HIP-3 eligibility uses backend canonical metadata without an account-mode policy', () => {
  const hip3 = { ...asset, dex: 'xyz', wireAssetIndex: 110005 };
  expect(getPerpsMarketTradingAvailability(hip3)).toEqual({ isAvailable: true });
  expect(resolvePerpsDraft({ ...params, asset: hip3 }).wireAssetIndex).toBe(110005);
});

test.each(['', 'xyz'])('market builds on %s validate the captured mid across an ordinary tick', (dex) => {
  const market = { ...asset, dex, wireAssetIndex: dex ? 110005 : 0 };
  const quote = resolvePerpsDraft({ ...params, asset: market, now: Date.now() });
  const order = { a: market.wireAssetIndex, b: true, r: false, s: '0.00499', p: '104510',
    t: { limit: { tif: 'Ioc' } } };
  const build = {
    marketReferencePrice: '100010',
    action: { orders: [order] },
    deposit: { ...depositFixture, requiresPermitSignature: true as const },
    updateLeverage: { action: { asset: market.wireAssetIndex, leverage: 10, isCross: false } },
  };
  expect(() => validatePerpsReviewedBuild(quote, market, build)).not.toThrow();
  for (const change of [{ p: '105001' }, { s: '0.01' }, { s: '0.00001' }, { a: 99 }, { b: false }]) {
    expect(() => validatePerpsReviewedBuild(quote, market,
      { ...build, action: { orders: [{ ...order, ...change }] } })).toThrow('PerpsReviewChanged');
  }
  expect(() => validatePerpsReviewedBuild(quote, market, { ...build, marketReferencePrice: '200000' }))
    .toThrow('PerpsReviewChanged');
  expect(() => validatePerpsReviewedBuild(quote, market, { ...build, marketReferencePrice: undefined }))
    .toThrow('PerpsReviewChanged');
});

describe('getPerpsOpenBudgetBreakdown', () => {
  const walletQuote = {
    spendBudget: '14', paymentAmount: '13.99', bridgeFee: '0.2', estimatedCollateral: '12.9',
    estimatedFees: { trading: '0.035', bridge: '0.2', total: '0.235' }, estimatedRemainingCollateral: '0.855',
  } as ApiPerpsQuote;

  it('adds only the estimated gas to the bridge and trading fees, leaving the free deposit intact', () => {
    expect(getPerpsOpenBudgetBreakdown({
      ...walletQuote, estimatedNetworkFeeUsdc: '0.009', networkFeeLimit: { amount: '9090', isUsdc: true },
    })).toEqual({ feesUsdc: '0.244', remaining: '0.855', nativeFee: undefined });
  });

  it('keeps an origin-chain fee in its own currency and uses only the leftover USDC credited by the swap', () => {
    expect(getPerpsOpenBudgetBreakdown({
      ...walletQuote, funding: 'nearIntents', paymentAmount: '13.1', bridgeFee: '0',
      estimatedFees: { trading: '0.035', total: '0.035' }, estimatedRemainingCollateral: '0.165',
      originNetworkFee: { amount: '0.014', symbol: 'GRAM' },
    })).toEqual({ feesUsdc: '0.035', remaining: '0.165', nativeFee: { amount: '0.014', symbol: 'GRAM' } });
  });

  it('shows how much of the opening budget stays available when trading from the Futures balance', () => {
    expect(getPerpsOpenBudgetBreakdown({
      ...walletQuote, funding: 'balance', estimatedBalanceCharge: '12.935', estimatedRemainingCollateral: undefined,
      estimatedFees: { trading: '0.035', total: '0.035' }, bridgeFee: '0',
    })).toEqual({ feesUsdc: '0.035', remaining: '1.065', nativeFee: undefined });
  });
});

describe('reviewed slippage', () => {
  const position = normalizePerpsPosition(params.accountId, asset, raw);
  // At 2%, which the cases below are worked out around, rather than the default
  const buy = resolvePerpsDraft({ ...params, now: Date.now(), draft: { ...params.draft, slippage: 0.02 } });
  const sell = resolvePerpsDraft({
    ...params, position, draft: { ...params.draft, amount: '75', editing: true, slippage: 0.02 },
  });
  const at = (markPx: string) => ({ ...asset, context: { ...asset.context, markPx } });

  test.each([
    [undefined, 0.05], [0, 0.05], [-0.01, 0.05], [Number.NaN, 0.05], [Infinity, 0.05],
    [0.005, 0.005], [0.05, 0.05], [0.1, 0.05], [0.5, 0.05],
  ])('a draft slippage of %p reviews as %p', (slippage, expected) => {
    expect(normalizePerpsSlippage(slippage)).toBe(expected);
  });

  test('the worst price of an order follows its slippage, and a leverage change has neither', () => {
    expect(buy).toMatchObject({ kind: 'open', slippage: 0.02, worstPrice: '102000' });
    expect(sell).toMatchObject({ kind: 'reduce', slippage: 0.02, worstPrice: '98000' });
    const leverage = resolvePerpsDraft({ ...params, position,
      draft: { ...params.draft, editing: true, leverageOnly: true, amount: '100', leverage: 5, slippage: 0.02 } });
    expect(leverage.kind).toBe('leverage');
    expect(leverage.slippage).toBeUndefined();
    expect(getPerpsBuildSlippage(leverage, asset)).toBeUndefined();
  });

  // 90% of the room, as 4.5% is of the widest 5%
  test.each([
    ['100000', 0.018], ['101000', 0.00891089], ['98000', 0.0367347], ['90000', 0.045],
  ])('a buy with the market at %s builds within the room left to 102000', (markPx, expected) => {
    expect(getPerpsBuildSlippage(buy, at(markPx))).toBeCloseTo(expected, 6);
  });

  test.each([
    ['100000', 0.018], ['99000', 0.00909091], ['102000', 0.0352941], ['110000', 0.045],
  ])('a sell with the market at %s builds within the room left to 98000', (markPx, expected) => {
    expect(getPerpsBuildSlippage(sell, at(markPx))).toBeCloseTo(expected, 6);
  });

  test.each([
    ['buy', '101000', 0.00891089], ['sell', '99000', 0.00909091],
  ] as const)('a %s measures the room from the mid at %s rather than the mark', (kind, midPx, expected) => {
    const market = { ...asset, context: { ...asset.context, markPx: '100000', midPx } };
    expect(getPerpsBuildSlippage(kind === 'buy' ? buy : sell, market)).toBeCloseTo(expected, 6);
  });

  test('a market at or past the worst price, or without a price, refuses the build', () => {
    for (const markPx of ['102000', '102001', '110000']) {
      expect(() => getPerpsBuildSlippage(buy, at(markPx))).toThrow('PerpsReviewChanged');
    }
    for (const markPx of ['98000', '97999', '90000']) {
      expect(() => getPerpsBuildSlippage(sell, at(markPx))).toThrow('PerpsReviewChanged');
    }
    expect(() => getPerpsBuildSlippage(buy, at('0'))).toThrow('PerpsMarketUnavailable');
  });

  test('a build may reach the worst price of the picked slippage and no further', () => {
    const build = (p: string, isBuy: boolean, s = sell.orderSize!) => ({
      marketReferencePrice: '100000',
      action: { orders: [{ a: 0, b: isBuy, r: !isBuy, s, p, t: { limit: { tif: 'Ioc' } } }] },
      ...(isBuy && {
        deposit: { ...depositFixture, requiresPermitSignature: true as const },
        updateLeverage: { action: { asset: 0, leverage: 10, isCross: false } },
      }),
    });
    expect(() => validatePerpsReviewedBuild(buy, asset, build('102000', true, '0.00497'))).not.toThrow();
    expect(() => validatePerpsReviewedBuild(buy, asset, build('102001', true, '0.00497')))
      .toThrow('PerpsReviewChanged');
    expect(() => validatePerpsReviewedBuild(sell, asset, build('98000', false))).not.toThrow();
    expect(() => validatePerpsReviewedBuild(sell, asset, build('97999', false)))
      .toThrow('PerpsReviewChanged');
  });
});

test('an increase or a reduction that clears the $10 order passes', () => {
  const position = normalizePerpsPosition(params.accountId, asset, raw);
  const increase = resolvePerpsDraft({ ...params, position,
    draft: { ...params.draft, editing: true, amount: '101' } });
  const reduce = resolvePerpsDraft({ ...params, position,
    draft: { ...params.draft, editing: true, amount: '98.8' } });
  expect(increase.modify).toMatchObject({ depositAmount: '1.2', reduceOnly: false });
  expect(reduce.modify).toMatchObject({ depositAmount: '1.32', size: '0.00012', reduceOnly: true });
  expect(() => validatePerpsReviewedBuild(reduce, asset, {
    marketReferencePrice: '100010', action: {
      orders: [{ a: 0, b: false, r: true, s: '0.00012', p: '95010', t: { limit: { tif: 'Ioc' } } }],
    },
  })).not.toThrow();
});

test('leverage-only intent ignores a stale amount field and keeps position size unchanged', () => {
  const position = normalizePerpsPosition(params.accountId, asset, raw);
  const quote = resolvePerpsDraft({ ...params, position,
    draft: { ...params.draft, editing: true, leverageOnly: true, amount: '123', leverage: 5 } });
  expect(quote).toMatchObject({ kind: 'leverage', collateral: '100', size: '0.01', previousLeverage: 10 });
});

test('an explicit resize draft cannot turn into a leverage change when the live position changes', () => {
  const position = normalizePerpsPosition(params.accountId, asset, {
    ...raw, leverage: { type: 'isolated', value: 5 },
  });
  expect(() => resolvePerpsDraft({
    ...params, position,
    draft: { ...params.draft, editing: true, leverageOnly: false, amount: position.collateral },
  })).toThrow('PerpsPositionChanged');
});

describe('the confirmation of an expired open', () => {
  const reviewed = {
    accountId: '0-mainnet', assetId: 'btc', kind: 'open', side: 'long', leverage: 2, spendBudget: '20',
    orderSize: '0.0003', slippage: 0.05, referencePrice: '100000', worstPrice: '105000', funding: 'relay',
    wireAssetIndex: 0, networkFeeLimit: { amount: '100', isUsdc: false },
    swapDeposit: { tokenId: 'toncoin', amountIn: '10', amountOut: '20' },
  } as ApiPerpsQuote;
  const short = { ...reviewed, side: 'short', worstPrice: '95000' } as ApiPerpsQuote;

  it.each([
    ['a long with the same price', reviewed, {}, '105000'],
    ['a long with a better price', reviewed, { referencePrice: '99000', worstPrice: '103950' }, '103950'],
    ['a long with a worse price', reviewed, { referencePrice: '101000', worstPrice: '106050' }, '105000'],
    ['a short with a better price', short, { referencePrice: '101000', worstPrice: '95950' }, '95950'],
    ['a short with a worse price', short, { referencePrice: '99000', worstPrice: '94050' }, '95000'],
    ['a cheaper payment', reviewed,
      { swapDeposit: { tokenId: 'toncoin', amountIn: '9.9', amountOut: '19.95' } }, '105000'],
    ['a route that promises no less',
      { ...reviewed, route: { amountIn: '20', minimum: { depositAmount: '19' } } } as ApiPerpsQuote,
      { route: { amountIn: '20', minimum: { depositAmount: '19.00' } } }, '105000'],
    ['a lower service fee', reviewed, { builderFee: 0 }, '105000'],
    ['a lower network fee', reviewed, { networkFeeLimit: { amount: '99', isUsdc: false } }, '105000'],
    ['the same size written differently', reviewed, { orderSize: '0.00030' }, '105000'],
  ])('carries over to %s', (_, previous, change, expected) => {
    expect(getPerpsConfirmedWorstPrice(previous, { ...previous, ...change } as ApiPerpsQuote)).toBe(expected);
  });

  it('keeps the first confirmed price through several renewals', () => {
    const renewed = { ...reviewed, worstPrice: '106050', confirmedWorstPrice: '105000' };
    expect(getPerpsConfirmedWorstPrice(renewed, { ...reviewed, worstPrice: '106000' })).toBe('105000');
  });

  it.each([
    ['a long price at the confirmed limit', reviewed, { referencePrice: '105000', worstPrice: '110250' }],
    ['a short price at the confirmed limit', short, { referencePrice: '95000', worstPrice: '90250' }],
    ['a worse limit without a reference price', reviewed, { referencePrice: undefined, worstPrice: '106050' }],
    ['another size', reviewed, { orderSize: '0.0002' }],
    ['a higher network fee', reviewed, { networkFeeLimit: { amount: '101', isUsdc: false } }],
    ['a network fee in another coin', reviewed, { networkFeeLimit: { amount: '100', isUsdc: true } }],
    ['a higher service fee', { ...reviewed, builderFee: 0 } as ApiPerpsQuote, { builderFee: undefined }],
    ['a dearer transfer of USDC', { ...reviewed, funding: undefined, swapDeposit: undefined, paymentAmount: '19' },
      { paymentAmount: '20' }],
    ['a dearer payment', reviewed, { swapDeposit: { tokenId: 'toncoin', amountIn: '10.1', amountOut: '20' } }],
    ['a swap that delivers noticeably less', reviewed,
      { swapDeposit: { tokenId: 'toncoin', amountIn: '10', amountOut: '19.89' } }],
    ['a second renewal whose swap delivers less again', { ...reviewed, confirmedWorstPrice: '105000' },
      { swapDeposit: { tokenId: 'toncoin', amountIn: '10', amountOut: '19.99' } }],
    ['a dearer deposit behind the same route payment', { ...reviewed, route: { amountIn: '20' } } as ApiPerpsQuote,
      { swapDeposit: { tokenId: 'toncoin', amountIn: '10.1', amountOut: '20' } }],
    ['a worse price of a routed order', { ...reviewed, route: { amountIn: '20' } } as ApiPerpsQuote,
      { referencePrice: '101000', worstPrice: '106050' }],
    ['a route that promises a cent less',
      { ...reviewed, route: { amountIn: '20', minimum: { depositAmount: '19' } } } as ApiPerpsQuote,
      { route: { amountIn: '20', minimum: { depositAmount: '18.99' } } }],
    ['a route that promises the same deposit and a smaller position',
      { ...reviewed, route: { amountIn: '20', minimum: { depositAmount: '19', orderSize: '2' } } } as ApiPerpsQuote,
      { route: { amountIn: '20', minimum: { depositAmount: '19', orderSize: '1' } } }],
    ['a route that promises nothing any more',
      { ...reviewed, route: { amountIn: '20', minimum: { depositAmount: '19' } } } as ApiPerpsQuote,
      { route: { amountIn: '20' } }],
    ['another payment token', reviewed, { swapDeposit: { tokenId: 'tron', amountIn: '10', amountOut: '20' } }],
    ['another funding route', reviewed, { funding: 'nearIntents' }],
    ['another budget', reviewed, { spendBudget: '21' }],
    ['another leverage', reviewed, { leverage: 3 }],
    ['another slippage', reviewed, { slippage: 0.02 }],
    ['a switch of the account to Unified', reviewed, { switchesToUnified: true }],
    ['another market index', reviewed, { wireAssetIndex: 1 }],
    ['another account', reviewed, { accountId: '1-mainnet' }],
    ['another side', reviewed, { side: 'short', referencePrice: '110000', worstPrice: '106000' }],
    ['an order without a budget', reviewed, { spendBudget: undefined }],
    ['an increase', { ...reviewed, kind: 'increase' } as ApiPerpsQuote, {}],
  ])('does not carry over to %s', (_, previous, change) => {
    expect(getPerpsConfirmedWorstPrice(previous, { ...previous, ...change } as ApiPerpsQuote)).toBeUndefined();
  });
});

describe('balance withdrawal preview', () => {
  test.each([
    [{ withdrawable: '1.5' }, { balance: '1.5', amount: '1.47', receiveAmount: '1.27' }],
    [{ withdrawable: '0', spotUsdcAvailable: '1.5' }, { balance: '1.5', amount: '1.47', receiveAmount: '1.27' }],
    [{ withdrawable: '3', spotUsdcAvailable: '1.5' }, { balance: '3', amount: '2.97', receiveAmount: '2.77' }],
    [{ withdrawable: '1.5', spotUsdcAvailable: '3' }, { balance: '3', amount: '2.97', receiveAmount: '2.77' }],
    [{ withdrawable: '1.23456789' }, { balance: '1.23456789', amount: '1.204567', receiveAmount: '1.004567' }],
    [{ withdrawable: '0.250001' }, { balance: '0.250001', amount: '0.220001', receiveAmount: '0.020001' }],
  ])('sends the larger source less the reserve: %j', (balances, expected) => {
    expect(getPerpsBalanceWithdrawalPreview({ ...balances, firstTransferFeeUsdc: '0' }))
      .toEqual({ ...expected, bridgeFee: '0.2' });
  });

  test('leaves an unpaid first transfer fee on the balance and shows it', () => {
    expect(getPerpsBalanceWithdrawalPreview({ withdrawable: '10.941402', firstTransferFeeUsdc: '1' })).toEqual({
      balance: '10.941402', amount: '9.911402', bridgeFee: '0.2', firstTransferFee: '1', receiveAmount: '9.711402',
    });
    expect(getPerpsBalanceWithdrawalPreview({ withdrawable: '10', firstTransferFeeUsdc: '0' })?.firstTransferFee)
      .toBeUndefined();
  });

  test('offers nothing when the first transfer fee leaves too little to send', () => {
    expect(getPerpsBalanceWithdrawalPreview({ withdrawable: '1.25', firstTransferFeeUsdc: '1' })).toBeUndefined();
    expect(getPerpsBalanceWithdrawalPreview({ withdrawable: '1.26', firstTransferFeeUsdc: '1' })?.receiveAmount)
      .toBe('0.03');
  });

  test.each([
    [{}],
    [{ withdrawable: '0.25' }],
    [{ withdrawable: '0.2', spotUsdcAvailable: '0.25' }],
    [{ withdrawable: 'NaN', spotUsdcAvailable: '-5' }],
  ])('offers nothing at or below the minimum balance: %j', (balances) => {
    expect(getPerpsBalanceWithdrawalPreview({ ...balances, firstTransferFeeUsdc: '0' })).toBeUndefined();
  });
});

describe('balance funding', () => {
  const balanceDraft = { ...params.draft, funding: 'balance' as const };
  const balance = { ...params, availableUsdc: undefined, spendableUsdc: '200', draft: balanceDraft };
  const position = normalizePerpsPosition(params.accountId, asset, raw);
  const order = { a: 0, b: true, r: false, s: '0.005', p: '105000', t: { limit: { tif: 'Ioc' } } };
  const orderBuild = {
    marketReferencePrice: '100000', action: { orders: [order] },
    updateLeverage: { action: { asset: 0, leverage: 10, isCross: false } },
  };

  test('an open posts the whole amount and sizes the order without a bridge fee or deposit minimum', () => {
    const quote = resolvePerpsDraft({ ...balance, depositLimits: { ...depositLimits, minOpenDepositUsdc: '60' } });
    expect(quote).toMatchObject({
      kind: 'open', funding: 'balance', paymentAmount: '50', collateral: '50', bridgeFee: '0', orderSize: '0.005',
      openFromBalance: {
        chain: 'hyperliquid', address: params.address, asset: asset.id, side: 'long', amount: '50', leverage: 10,
        isCross: false, slippage: 0.045,
      },
    });
    expect(quote.open).toBeUndefined();
    expect(() => resolvePerpsDraft({ ...params, depositLimits: { ...depositLimits, minOpenDepositUsdc: '60' } }))
      .toThrow('PerpsAmountTooSmall');
    expect(() => resolvePerpsDraft({ ...balance, draft: { ...balanceDraft, amount: '5' } }))
      .toThrow('PerpsAmountTooSmall');
  });

  test('an increase takes its margin from the balance below the bridge deposit minimum', () => {
    const quote = resolvePerpsDraft({ ...balance, position,
      depositLimits: { ...depositLimits, minIncreaseDepositUsdc: '80' },
      draft: { ...balanceDraft, editing: true, amount: '101' } });
    expect(quote).toMatchObject({
      kind: 'increase', funding: 'balance', paymentAmount: '1', bridgeFee: '0', orderSize: '0.0001',
      modify: { depositAmount: '1', reduceOnly: false, fundingSource: 'balance' },
    });
    // The whole 1 USDC is margin; a bridge credit would leave nothing to size the order with.
    expect(() => validatePerpsReviewedBuild(quote, asset, {
      marketReferencePrice: '100000', action: { orders: [{ ...order, s: '0.0001' }] },
    })).not.toThrow();
  });

  test.each(['balance', 'bridge'] as const)(
    'an increase whose order is under $10 is refused like an open when paid from the %s',
    (source) => {
      const draft = source === 'balance' ? balanceDraft : params.draft;
      const context = source === 'balance' ? balance : params;
      expect(() => resolvePerpsDraft({
        ...context, position, draft: { ...draft, editing: true, amount: '100.5' },
      })).toThrow(expect.objectContaining({ message: 'PerpsAmountTooSmall', minimumAmount: '101' }));
    },
  );

  test.each([{ amount: '75' }, { amount: '0', close: true }])(
    'a reduction ignores the funding source: %j', (change) => {
      const draft = { ...params.draft, editing: true, ...change };
      expect(resolvePerpsDraft({ ...balance, position, draft: { ...draft, funding: 'balance' } }))
        .toEqual(resolvePerpsDraft({ ...params, position, draft }));
    },
  );

  test.each([
    ['the native book at 10×', asset, 10, '197.238658'],
    ['the native book at 1×', asset, 1, '199.720391'],
    ['a HIP-3 book at 10×', { ...asset, dex: 'xyz', wireAssetIndex: 110005 }, 10, '193.050193'],
  ] as const)('the most a balance funds on %s leaves trading-fee headroom', (_, market, leverage, available) => {
    expect(getPerpsBalanceFundingRequirements(market, leverage, '200')).toEqual({
      requiredUsdc: '0', requiredBridgeFeeUsdc: '0', requiredGasUsdc: '0', requiredEth: '0', requiredEthUsd: '0',
      usdcBalance: '200',
      availableCollateral: available, ethBalance: '0', needsUsdc: false, needsEth: false,
    });
    const maximum = resolvePerpsDraft({ ...balance, asset: market,
      draft: { ...balanceDraft, leverage, fraction: 100 } });
    expect(maximum).toMatchObject({ inputAmount: available, paymentAmount: available });
    expect(() => assertPerpsBalanceCovers(maximum, market, '200')).not.toThrow();
    expect(resolvePerpsDraft({ ...balance, asset: market, draft: { ...balanceDraft, leverage, fraction: 25 } })
      .paymentAmount).toBe(Big(available).div(4).round(6, Big.roundUp).toFixed());
  });

  test('the maximum stays covered by a native-book fee estimate at the highest taker rate', () => {
    const maximum = resolvePerpsDraft({ ...balance, draft: { ...balanceDraft, fraction: 100 } });
    const trading = Big(maximum.paymentAmount).mul(10).mul('0.00133').round(6, Big.roundUp).plus('0.000001');
    expect(() => assertPerpsBalanceCovers({ ...maximum,
      estimatedFees: { trading: trading.toFixed(), total: trading.toFixed() } }, asset, '200')).not.toThrow();
  });

  test('a quote is refused when its margin and estimated trading fee exceed the spendable balance', () => {
    const quote = resolvePerpsDraft(balance);
    const fees = { trading: '0.665', total: '0.665' };
    expect(() => assertPerpsBalanceCovers({ ...quote, estimatedFees: fees }, asset, '50.665')).not.toThrow();
    expect(() => assertPerpsBalanceCovers({ ...quote, estimatedFees: fees }, asset, '50.664999'))
      .toThrow('PerpsInsufficientBalance');
    // Without a fee estimate the margin may not exceed the headroom maximum: 50.7 / 1.014 = 50.
    expect(() => assertPerpsBalanceCovers(quote, asset, '50.7')).not.toThrow();
    expect(() => assertPerpsBalanceCovers(quote, asset, '50.699999')).toThrow('PerpsInsufficientBalance');
    expect(() => assertPerpsBalanceCovers(resolvePerpsDraft(params), asset, '0')).not.toThrow();
  });

  test('a leverage change takes the estimated margin from the balance and pays no trading fee', () => {
    const quote = resolvePerpsDraft({ ...balance, position,
      draft: { ...balanceDraft, editing: true, leverageOnly: true, amount: '100', leverage: 5 } });
    expect(quote).toMatchObject({ kind: 'leverage', funding: 'balance', bridgeFee: '0',
      modify: { leverage: 5, fundingSource: 'balance' } });
    applyPerpsLeverageChangeMargin(quote, '100');
    expect(quote).toMatchObject({ paymentAmount: '105', bridgeFee: '0', collateral: '205' });
    expect(quote.modify?.depositAmount).toBeUndefined();
    expect(() => assertPerpsBalanceCovers(quote, asset, '105')).not.toThrow();
    expect(() => assertPerpsBalanceCovers(quote, asset, '104.999999')).toThrow('PerpsInsufficientBalance');
    expect(() => applyPerpsLeverageChangeMargin(quote, '1.0000001')).toThrow('PerpsInvalidAmount');
    expect(() => applyPerpsLeverageChangeMargin(resolvePerpsDraft({ ...params, position,
      draft: { ...params.draft, editing: true, leverageOnly: true, amount: '100', leverage: 5 } }), '100'))
      .toThrow('PerpsReviewChanged');
  });

  test.each([
    ['missing', undefined, '0'], ['another book', { xyz: '5' }, '0'], ['malformed', { '': 'n/a' }, '0'],
    ['negative', { '': '-1' }, '0'], ['known', { '': '12.5' }, '12.5'],
  ])('a %s spendable figure reads as its spendable USDC', (_, spendableUsdcByDex, expected) => {
    expect(readPerpsSpendableUsdc(spendableUsdcByDex, '')).toBe(expected);
  });

  test('an order build paid from the balance keeps every order check and carries no bridge transfer', () => {
    const quote = resolvePerpsDraft(balance);
    expect(() => validatePerpsReviewedBuild(quote, asset, orderBuild)).not.toThrow();
    const deposit = { ...depositFixture, requiresPermitSignature: true as const };
    const spotToPerp = { action: { type: 'usdClassTransfer', amount: '50', toPerp: true } };
    for (const change of [{ deposit }, { spotToPerp }, { action: { orders: [{ ...order, s: '0.006' }] } },
      { action: { orders: [{ ...order, b: false }] } }, { marketReferencePrice: undefined }]) {
      expect(() => validatePerpsReviewedBuild(quote, asset, { ...orderBuild, ...change }))
        .toThrow('PerpsReviewChanged');
    }
    // The wallet build of the same order still needs its deposit.
    expect(() => validatePerpsReviewedBuild(resolvePerpsDraft(params), asset, orderBuild))
      .toThrow('PerpsReviewChanged');
  });

  test('a small low-leverage order rounded down to the lot validates against its review', () => {
    const quote = resolvePerpsDraft({ ...balance, draft: { ...balanceDraft, amount: '15.5', leverage: 1 } });
    expect(quote.orderSize).toBe('0.00015');
    expect(() => validatePerpsReviewedBuild(quote, asset, {
      ...orderBuild, action: { orders: [{ ...order, s: '0.00015' }] },
      updateLeverage: { action: { asset: 0, leverage: 1, isCross: false } },
    })).not.toThrow();
  });

  test.each([
    ['covers the headroom', '106', '105', false],
    ['covers only part of the headroom', '102', '102', false],
    ['does not cover the need', '99', '105', true],
    ['holds a fraction of a micro-USDC', '102.0000006', '102', false],
  ])('a leverage change keeps its headroom within a balance that %s', (_, spendable, margin, isRefused) => {
    const quote = resolvePerpsDraft({ ...balance, position,
      draft: { ...balanceDraft, editing: true, leverageOnly: true, amount: '100', leverage: 5 } });
    applyPerpsLeverageChangeMargin(quote, '100', spendable);
    expect(quote.paymentAmount).toBe(margin);
    const covers = () => assertPerpsBalanceCovers(quote, asset, spendable);
    if (isRefused) expect(covers).toThrow('PerpsInsufficientBalance');
    else expect(covers).not.toThrow();
  });

  test('an isolated leverage decrease adds exactly the reviewed margin', () => {
    const quote = resolvePerpsDraft({ ...balance, position,
      draft: { ...balanceDraft, editing: true, leverageOnly: true, leverage: 5 } });
    applyPerpsLeverageChangeMargin(quote, '12.345678');
    const updateLeverage = { action: { type: 'updateLeverage', asset: 0, leverage: 5, isCross: false } };
    const margin = { type: 'updateIsolatedMargin', asset: 0, isBuy: true, ntli: 17_350_000 };
    const build = { updateLeverage, updateIsolatedMargin: { action: margin } };
    expect(() => validatePerpsReviewedBuild(quote, asset, build)).not.toThrow();
    const changes = [
      { updateIsolatedMargin: undefined }, { updateIsolatedMargin: { action: { ...margin, ntli: 17_349_999 } } },
      { updateIsolatedMargin: { action: { ...margin, isBuy: false } } },
      { updateIsolatedMargin: { action: { ...margin, asset: 1 } } },
    ];
    for (const change of [...changes, { deposit: { ...depositFixture, requiresPermitSignature: true as const } }]) {
      expect(() => validatePerpsReviewedBuild(quote, asset, { ...build, ...change })).toThrow('PerpsReviewChanged');
    }
  });

  test('a leverage increase needing no margin carries no isolated-margin top-up', () => {
    const quote = resolvePerpsDraft({ ...balance, position,
      draft: { ...balanceDraft, editing: true, leverageOnly: true, leverage: 20 } });
    applyPerpsLeverageChangeMargin(quote, '0');
    const updateLeverage = { action: { type: 'updateLeverage', asset: 0, leverage: 20, isCross: false } };
    expect(() => validatePerpsReviewedBuild(quote, asset, { updateLeverage })).not.toThrow();
    expect(() => validatePerpsReviewedBuild(quote, asset, { updateLeverage, updateIsolatedMargin: {
      action: { type: 'updateIsolatedMargin', asset: 0, isBuy: true, ntli: 1 },
    } })).toThrow('PerpsReviewChanged');
  });
});

test('a reduction rounded up to the whole position is refused', () => {
  const quote = {
    kind: 'reduce', side: 'long', leverage: 2, previousSize: '0.00021', orderSize: '0.0002',
  } as ApiPerpsQuote;
  expect(() => validatePerpsOrderSize(quote, asset, '0.0002')).not.toThrow();
  expect(() => validatePerpsOrderSize({ ...quote, orderSize: '0.00021' }, asset, '0.00021'))
    .toThrow('PerpsReviewChanged');
});
