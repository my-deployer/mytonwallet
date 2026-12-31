import type {
  ApiPerpsAccountPosition, ApiPerpsFill, ApiPerpsOperation, ApiPerpsQuote,
} from '../../../api/types';

import { NEAR_INTENTS_EXPLORER_URL, RELAY_EXPLORER_URL } from '../../../config';
import {
  buildBalanceWithdrawalReceipt, buildFillReceipt, buildMarginTopUpReceipt, buildOperationReceipt,
  getPerpsReceiptStatus, getPerpsReceiptSummary,
} from './perpsReceipt';

const quote = {
  id: 'quote-1',
  accountId: 'account',
  assetId: 'hyperliquid:hl:BTC',
  kind: 'open',
  side: 'long',
  leverage: 5,
  collateral: '100',
  estimatedCollateral: '99.5',
  notional: '500',
  markPrice: '60000',
  estimatedLiquidationPrice: '48000',
  paymentAmount: '101',
  estimatedFees: { trading: '0.3', bridge: '1', total: '1.3' },
} as ApiPerpsQuote;

const operation = {
  id: 'op-1',
  accountId: 'account',
  assetId: 'hyperliquid:hl:BTC',
  kind: 'open',
  state: 'running',
  stage: 'trade',
  createdAt: 1,
  orderId: 7,
} as ApiPerpsOperation;

it('keeps the previous notional separate from the reviewed result until execution', () => {
  const increase = { ...operation, kind: 'increase' } as const;
  const reviewed = { ...quote, kind: 'increase', previousNotional: '500', notional: '625' } as const;
  expect(buildOperationReceipt(increase, reviewed)).toMatchObject({ sizeBefore: '500', sizeAfter: '625' });
  expect(buildOperationReceipt({ ...increase, state: 'failed' }, reviewed)).toMatchObject({
    sizeBefore: '500', sizeAfter: undefined,
  });
});

it('opens a margin receipt without a local quote and only shows the new collateral after settlement', () => {
  const entry = {
    kind: 'marginTopUp', activityId: 'a', positionId: 'p', assetId: 'btc', side: 'short', leverage: 5,
    marginAmount: '0.000001', collateralBefore: '10', collateralAfter: '10.000001', timestamp: 23,
  } as const;
  const pending = buildMarginTopUpReceipt({ ...entry, status: 'pending' });
  expect(getPerpsReceiptStatus(pending).status).toBe('pending');
  expect(pending.amount).toBe('10');
  const removed = buildMarginTopUpReceipt({
    ...entry, status: 'completed', kind: 'marginRemoval', collateralAfter: '9.999999',
  });
  const local = buildOperationReceipt({
    ...operation, kind: 'marginRemoval', state: 'completed',
  }, { ...quote, kind: 'marginRemoval', equity: '10', paymentAmount: '0.000001' });
  for (const change of [removed, local]) {
    expect(change).toMatchObject({
      event: 'marginRemoval', amountBefore: '10', amount: '9.999999', received: '0.000001', leverage: 5,
    });
    expect(change?.paid).toBeUndefined();
  }

  const receipt = buildMarginTopUpReceipt({ ...entry, status: 'completed' });
  expect(receipt).toMatchObject({
    event: 'marginTopUp', state: 'completed', paid: '0.000001', amountBefore: '10', amount: '10.000001', time: 23,
  });
});

it('a reduction reads the invested amounts of its review, and one that sold less those of the journal', () => {
  // A quarter of a position with $100 invested and $80 of profit
  const reviewed = {
    ...quote, kind: 'reduce', previousCollateral: '100', collateral: '75', estimatedCollateral: '75', size: '0.0015',
  } as const;
  const reduced = { ...operation, kind: 'reduce', state: 'completed' } as const;
  const fill = {
    coin: 'BTC', time: 2, feeToken: 'USDC', eventKind: 'reduced', collateralBefore: '180', collateralAfter: '135',
    sizeAfter: '0.00150', withdrawal: { status: 'completed', receivedAmount: '44.77' },
  } as ApiPerpsFill;
  expect(buildOperationReceipt(reduced, reviewed, undefined, { fill }))
    .toMatchObject({ amountBefore: '100', amount: '75', received: '44.77' });
  const refusedWithdrawal = { ...reduced, state: 'partial', error: 'PerpsWithdrawalRejected: refused' } as const;
  expect(buildOperationReceipt(refusedWithdrawal, reviewed, undefined, { fill }))
    .toMatchObject({ amountBefore: '100', amount: '75' });
  const partial = { ...reduced, error: 'PerpsPartialFill', filledSize: '0.0002' };
  expect(buildOperationReceipt(partial, reviewed, undefined, {
    fill: { ...fill, collateralAfter: '162', sizeAfter: '0.0018' },
  })).toMatchObject({ amountBefore: '180', amount: '162' });
});

describe('buildOperationReceipt', () => {
  it('shows the estimates of the quote until the execution reports', () => {
    const receipt = buildOperationReceipt(operation, quote);

    expect(receipt).toMatchObject({
      amount: '99.5', sizeAfter: '500', fees: quote.estimatedFees,
    });
    expect(receipt).not.toHaveProperty('liquidationAfter');
    expect(receipt?.price).toBeUndefined();
    expect(receipt?.areFeesEstimated).toBe(true);
  });

  it('keeps the estimate until a history row reports a fee, including zero', () => {
    const fill = { coin: 'BTC', oid: 7, feeToken: 'USDC' } as ApiPerpsFill;
    expect(buildOperationReceipt(operation, quote, undefined, { fill })).toMatchObject({
      symbol: 'BTC', name: 'BTC', fees: quote.estimatedFees, areFeesEstimated: true,
    });
    expect(buildOperationReceipt(operation, quote, undefined, { fill: { ...fill, fee: '0' } })).toMatchObject({
      fee: '0', feeToken: 'USDC',
    });
  });

  it('replaces the estimates with the fill and the position', () => {
    const fill = {
      coin: 'BTC', oid: 7, time: 2, px: '60100', collateralAfter: '98.7', notionalAfter: '501', fee: '0.31',
      feeToken: 'USDC', eventKind: 'opened', deposit: { grossAmount: '100.9', bridgeFee: '1', creditedAmount: '99.9' },
    } as ApiPerpsFill;
    const position = {
      collateral: '98.7', raw: { positionValue: '502', liquidationPx: '48100' },
    } as ApiPerpsAccountPosition;

    const receipt = buildOperationReceipt({ ...operation, state: 'completed' }, quote, undefined, { fill, position });

    expect(receipt).toMatchObject({
      amount: '98.7', sizeAfter: '501', price: '60100', paid: '100.9', fee: '0.31',
    });
    expect(receipt).not.toHaveProperty('liquidationAfter');
    expect(receipt?.fees).toBeUndefined();
    expect(receipt?.areFeesEstimated).toBeUndefined();
  });

  it('shows how far the trade went from the reviewed price once the SDK reports it', () => {
    const details = { slippage: '-0.001667', reviewedPrice: '60000' };
    const completed = { ...operation, state: 'completed' as const, averagePrice: '60100' };

    expect(buildOperationReceipt(completed, quote, undefined, { details }))
      .toMatchObject({ price: '60100', ...details });
    expect(buildOperationReceipt(completed, quote)?.slippage).toBeUndefined();
  });

  it('shows the payment of the quote until the deposit reports', () => {
    expect(buildOperationReceipt(operation, quote)?.paid).toBe('101');
    expect(buildOperationReceipt(operation, { ...quote, funding: 'balance', estimatedBalanceCharge: '101.05' })?.paid)
      .toBe('101.05');
  });

  it.each([
    ['includes the stored fee in', 'open', { trading: '0.05', total: '0.05' }, '101.05'],
    ['shows only the margin without a fee estimate in', 'open', undefined, '101'],
    ['does not charge a trading fee for a leverage change in', 'leverage', { trading: '0.05', total: '0.05' }, '101'],
  ] as const)('%s a legacy balance-funded receipt', (_, kind, estimatedFees, paid) => {
    const receipt = buildOperationReceipt({ ...operation, kind, state: 'completed' }, {
      ...quote,
      kind,
      funding: 'balance',
      bridgeFee: '0',
      estimatedFees,
    });

    expect(receipt?.paid).toBe(paid);
  });

  it('shows no estimates for a failed operation', () => {
    const receipt = buildOperationReceipt({ ...operation, state: 'failed' }, quote);

    expect(receipt?.amount).toBeUndefined();
    expect(receipt?.fees).toBeUndefined();
    expect(receipt?.areFeesEstimated).toBeUndefined();
  });

  it('shows no payment of the quote when the outcome is unknown', () => {
    expect(buildOperationReceipt({ ...operation, state: 'unknown' }, quote)?.paid).toBeUndefined();
  });

  it('adds the bridge fee of the reconciled details to the trading fee of the fill', () => {
    const fill = {
      coin: 'BTC', oid: 7, time: 2, feeToken: 'USDC', eventKind: 'opened',
      receiptFees: { trading: '0.05', total: '0.05' },
    } as ApiPerpsFill;
    const details = { fees: { trading: '0.050', bridge: '1', total: '1.05' } };

    const receipt = buildOperationReceipt({ ...operation, state: 'completed' }, quote, undefined, { fill, details });

    expect(receipt?.fees).toEqual({ trading: '0.05', bridge: '1', total: '1.05' });
  });

  it('builds no receipt for a withdrawal from the balance', () => {
    expect(buildOperationReceipt({ ...operation, kind: 'withdraw' }, quote)).toBeUndefined();
  });

  it('leaves the fee out while nothing reports it', () => {
    const receipt = buildOperationReceipt({ ...operation, state: 'failed' }, quote);

    expect(receipt?.fees).toBeUndefined();
    expect(receipt?.fee).toBeUndefined();
  });
});

describe('a Near Intents deposit', () => {
  const deposit = {
    grossAmount: '11.2',
    bridgeFee: '0',
    creditedAmount: '11',
    txHash: 'ton-hash',
    correlationId: 'swap-1',
    depositAddress: 'UQDeposit',
  };

  it('links the swap next to the transfer, by its deposit address', () => {
    const fill = {
      coin: 'BTC', time: 2, feeToken: 'USDC', eventKind: 'opened', positionSide: 'long', notional: '22', deposit,
    } as ApiPerpsFill;

    expect(buildFillReceipt(fill)).toMatchObject({
      transferId: 'ton-hash',
      depositSwapId: 'swap-1',
      depositSwapUrl: `${NEAR_INTENTS_EXPLORER_URL}${encodeURIComponent('UQDeposit')}`,
    });
  });

  it('shows the swap on the receipt that follows the deposit, before the history activity arrives', () => {
    const receipt = buildOperationReceipt({
      ...operation,
      depositTxHash: 'ton-hash',
      swapDeposit: { source: 'nearIntents', correlationId: 'swap-1', depositAddress: 'UQDeposit' },
    }, { ...quote, funding: 'nearIntents' });

    expect(receipt).toMatchObject({
      transferId: 'ton-hash',
      depositSwapId: 'swap-1',
      depositSwapUrl: `${NEAR_INTENTS_EXPLORER_URL}${encodeURIComponent('UQDeposit')}`,
    });
  });

  it('gives a deposit with a memo no link, as a Near Intents swap does', () => {
    const fill = {
      coin: 'BTC', time: 2, feeToken: 'USDC', eventKind: 'opened', positionSide: 'long', notional: '22',
      deposit: { ...deposit, depositMemo: 'comment' },
    } as ApiPerpsFill;

    expect(buildFillReceipt(fill)).toMatchObject({ depositSwapId: 'swap-1' });
    expect(buildFillReceipt(fill)?.depositSwapUrl).toBeUndefined();
  });
});

describe('a Relay deposit', () => {
  const deposit = {
    grossAmount: '11.2',
    bridgeFee: '0',
    creditedAmount: '11',
    txHash: 'ton-hash',
    correlationId: '0xrequest',
    depositAddress: 'UQDeposit',
    source: 'relay' as const,
  };

  it('links the swap next to the transfer, by its request id', () => {
    const fill = {
      coin: 'BTC', time: 2, feeToken: 'USDC', eventKind: 'opened', positionSide: 'long', notional: '22', deposit,
    } as ApiPerpsFill;

    expect(buildFillReceipt(fill)).toMatchObject({
      transferId: 'ton-hash',
      depositSwapId: '0xrequest',
      depositSwapUrl: `${RELAY_EXPLORER_URL}0xrequest`,
    });
  });

  it('shows the swap on the receipt that follows the deposit, before the history activity arrives', () => {
    const receipt = buildOperationReceipt({
      ...operation,
      depositTxHash: 'ton-hash',
      swapDeposit: { source: 'relay', correlationId: '0xrequest', depositAddress: 'UQDeposit' },
    }, { ...quote, funding: 'relay' });

    expect(receipt).toMatchObject({
      depositSwapId: '0xrequest',
      depositSwapUrl: `${RELAY_EXPLORER_URL}0xrequest`,
    });
  });
});

describe('buildFillReceipt', () => {
  it('keeps a failed trade failed when the wallet feed or a local order reports another state', () => {
    const fill = { coin: 'BTC', time: 2, feeToken: 'USDC', eventKind: 'opened', positionSide: 'long' } as ApiPerpsFill;

    // Another device submitted the operation, so this app holds no operation to tell its state
    expect(getPerpsReceiptStatus(buildFillReceipt(fill, undefined, undefined, true)!)).toEqual({ status: 'submitted' });
    expect(getPerpsReceiptStatus(buildFillReceipt(fill)!)).toEqual({ status: 'completed' });

    const failed = { ...fill, oid: 7, status: 'failed' as const };
    expect(getPerpsReceiptStatus(buildFillReceipt(failed, undefined, undefined, true)!).status).toBe('failed');
    expect(getPerpsReceiptStatus(buildFillReceipt(failed, undefined, operation)!).status).toBe('failed');
    const completed = { ...operation, state: 'completed' as const };
    expect(getPerpsReceiptStatus(buildFillReceipt(failed, undefined, completed)!).status).toBe('failed');
  });

  it('sums up a trade with its size when the history does not know its collateral', () => {
    const fill = {
      coin: 'BTC', oid: 7, time: 2, notional: '500', feeToken: 'USDC', eventKind: 'increased', positionSide: 'long',
      collateralBefore: '50',
    } as ApiPerpsFill;

    expect(buildFillReceipt(fill)).toMatchObject({ amount: '500', isAmountTradeSize: true });
    expect(buildFillReceipt(fill)?.amountBefore).toBeUndefined();
  });

  it('sums up a resize with its trade size when the history does not know its collateral, as on iOS', () => {
    const fill = {
      activityId: 'fill-1',
      coin: 'BTC', oid: 7, time: 2, notional: '125',
      feeToken: 'USDC', eventKind: 'increased', positionSide: 'long',
      notionalBefore: '500', notionalAfter: '625',
    } as ApiPerpsFill;

    expect(getPerpsReceiptSummary(buildFillReceipt(fill)!)).toEqual({ amount: '125', captionKey: 'Trade Size' });
  });

  it('shows an unchanged collateral once', () => {
    const fill = {
      activityId: 'fill-1', coin: 'BTC', oid: 7, time: 2, notional: '61',
      feeToken: 'USDC', eventKind: 'reduced', positionSide: 'short',
      collateralBefore: '25.16', collateralAfter: '25.16',
    } as ApiPerpsFill;

    expect(getPerpsReceiptSummary(buildFillReceipt(fill)!)).toMatchObject({ amount: '25.16', prevAmount: undefined });
  });

  it('marks the receipt of a partial liquidation', () => {
    const fill = {
      coin: 'BTC', time: 2, feeToken: 'USDC', eventKind: 'reduced', positionSide: 'long',
      isPartialLiquidation: true, netPnl: '-5', entryPrice: '100', px: '95',
    } as ApiPerpsFill;

    expect(buildFillReceipt(fill)).toMatchObject({
      event: 'reduced', isPartialLiquidation: true, profit: '-5', entryPrice: '100', exitPrice: '95',
    });
    expect(buildFillReceipt({ ...fill, isPartialLiquidation: undefined })!.isPartialLiquidation).toBeUndefined();
  });

  it('sums up a trade with its collateral when the history knows it', () => {
    const fill = {
      coin: 'BTC', oid: 7, time: 2, notional: '500', feeToken: 'USDC', eventKind: 'opened', positionSide: 'long',
      collateralAfter: '100',
    } as ApiPerpsFill;

    expect(buildFillReceipt(fill)).toMatchObject({ amount: '100', isAmountTradeSize: false });
  });
});

describe('getPerpsReceiptSummary', () => {
  const closeQuote = { ...quote, kind: 'close', profitLoss: '5', previousCollateral: '100' } as ApiPerpsQuote;
  const closeOperation = { ...operation, kind: 'close', state: 'completed' } as ApiPerpsOperation;
  const closeFill = {
    coin: 'BTC', oid: 7, time: 2, netPnl: '5', feeToken: 'USDC', eventKind: 'closed',
    withdrawal: { status: 'completed', receivedAmount: '105' },
  } as ApiPerpsFill;

  it('only reports an amount received once the withdrawal is confirmed', () => {
    const details = { receiveAmount: '107' };
    expect(buildOperationReceipt(closeOperation, closeQuote, undefined, { details })?.received).toBeUndefined();
    expect(buildOperationReceipt(closeOperation, closeQuote, undefined, { details, fill: closeFill })?.received)
      .toBe('105');
  });

  it('names the profit of a closed position', () => {
    expect(getPerpsReceiptSummary(buildFillReceipt(closeFill)!)).toEqual({
      amount: '5', captionKey: 'Profit',
    });
  });

  it('names the loss of a closed position', () => {
    const fill = { ...closeFill, netPnl: '-0.026' };

    expect(getPerpsReceiptSummary(buildFillReceipt(fill)!)).toEqual({
      amount: '-0.026', captionKey: 'Loss',
    });
  });

  it('sums up a closed position with its result while its operation runs', () => {
    expect(getPerpsReceiptSummary(buildOperationReceipt(closeOperation, closeQuote)!)).toEqual({
      amount: '5', captionKey: 'Profit',
    });
  });

  it('names what an open put in', () => {
    const fill = {
      coin: 'BTC', oid: 7, time: 2, notional: '500', feeToken: 'USDC', eventKind: 'opened', positionSide: 'long',
      collateralAfter: '100',
    } as ApiPerpsFill;

    expect(getPerpsReceiptSummary(buildFillReceipt(fill)!)).toEqual({ amount: '100', captionKey: 'Invested' });
  });

  it('names the size of a trade the history knows without its collateral', () => {
    const fill = {
      coin: 'BTC', oid: 7, time: 2, notional: '500', feeToken: 'USDC', eventKind: 'opened', positionSide: 'long',
    } as ApiPerpsFill;

    expect(getPerpsReceiptSummary(buildFillReceipt(fill)!)).toMatchObject({ amount: '500', captionKey: 'Trade Size' });
  });

  it('leaves out an unknown amount together with its caption', () => {
    expect(getPerpsReceiptSummary(buildOperationReceipt({ ...closeOperation, state: 'failed' }, closeQuote)!))
      .toEqual({});
  });
});

describe('getPerpsReceiptStatus', () => {
  function getStatus(changes: Partial<ApiPerpsOperation>) {
    return getPerpsReceiptStatus(buildOperationReceipt({ ...operation, ...changes }, quote)!);
  }

  it.each([
    ['in progress before the submission', { stage: 'preparing' as const }, 'pending'],
    ['submitted once the deposit or the order goes out', { stage: 'deposit' as const }, 'submitted'],
    ['done once the operation completes', { state: 'completed' as const }, 'completed'],
  ])('is %s', (_, changes, status) => {
    expect(getStatus(changes)).toEqual({ status });
  });

  it('tells that the USDC stayed on Hyperliquid when the withdrawal of a close was refused', () => {
    const error = 'PerpsWithdrawalRejected: insufficient balance';

    expect(getStatus({ kind: 'close', state: 'completed', error })).toEqual({ status: 'attention', errorCode: error });
  });

  it('shows no estimates for a refused withdrawal', () => {
    const receipt = buildOperationReceipt(
      { ...operation, state: 'completed', error: 'PerpsWithdrawalRejected: refused' }, quote, undefined,
    );

    expect(receipt?.amount).toBeUndefined();
    expect(receipt?.fees).toBeUndefined();
    expect(receipt?.areFeesEstimated).toBeUndefined();
  });

  it.each([
    ['a partial fill', { state: 'completed' as const, error: 'PerpsPartialFill' }, 'PerpsPartialFill'],
    ['a pending withdrawal', { state: 'partial' as const }, 'PerpsWithdrawalPending'],
    ['an unknown outcome', { state: 'unknown' as const }, 'PerpsExecutionUnknown'],
  ])('asks for attention after %s', (_, changes, messageKey) => {
    expect(getStatus(changes)).toEqual({ status: 'attention', messageKey });
  });

  it('shows the remaining collateral of the quote until the execution reports it', () => {
    const receipt = buildOperationReceipt(operation, { ...quote, estimatedRemainingCollateral: '0.4' });

    expect(receipt).toMatchObject({ remainingCollateral: '0.4' });
  });
});

describe('buildBalanceWithdrawalReceipt', () => {
  const withdrawalOperation = {
    ...operation,
    kind: 'withdraw',
    balanceWithdrawal: {
      id: 'w-1', accountId: 'account', balance: '20', amount: '19', bridgeFee: '0.2', receiveAmount: '18.8',
      destination: '0xabc', expiresAt: 3,
    },
  } as ApiPerpsOperation;

  function getWithdrawal(changes: Partial<ApiPerpsOperation>) {
    const receipt = buildBalanceWithdrawalReceipt({ ...withdrawalOperation, ...changes })!;

    return { ...getPerpsReceiptStatus(receipt), amount: getPerpsReceiptSummary(receipt).amount };
  }

  it.each([
    ['in progress before it is sent', { stage: 'preparing' as const }, { status: 'pending', amount: '18.8' }],
    ['sent at its withdrawal stage', { stage: 'withdrawal' as const }, { status: 'submitted', amount: '18.8' }],
    ['done once it completes', { state: 'completed' as const }, { status: 'completed', amount: '18.8' }],
    ['unknown when its outcome is', { state: 'unknown' as const }, {
      status: 'attention', messageKey: 'PerpsWithdrawalUnknown', amount: '18.8',
    }],
    ['failed with nothing on its way', { state: 'failed' as const, error: 'PerpsRejected' }, {
      status: 'failed', errorCode: 'PerpsRejected', amount: undefined,
    }],
  ])('is %s', (_, changes, expected) => {
    expect(getWithdrawal(changes)).toEqual(expected);
  });
});
