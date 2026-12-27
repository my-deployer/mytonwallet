import type {
  ApiFuturesActivity, ApiOperation, ApiPerpsAccountPosition, ApiPerpsFill, ApiPerpsOperation, ApiPerpsOrderOperation,
  ApiPerpsQuote,
} from '../../api/types';
import type { Account, PerpsAccountSnapshot, PerpsOperationReceipt, PerpsTradeState } from '../types';

import { Big } from '../../lib/big.js';
import {
  buildFuturesActivityFill,
  buildPerpsDraft,
  findMarketByTickers,
  findPerpsOperationFill,
  findPerpsReceiptPosition,
  getIsPerpsAccountDisabled,
  getPerpsErrorCode,
  getPerpsErrorDetails,
  getPerpsErrorKey,
  getPerpsFractionAmount,
  getPerpsStoppedProceedsWithdrawal,
  getPerpsUncertainStep,
  isPerpsAmountEqual,
  isPerpsOperationStopped,
  isPerpsOrderAwaitingTrade,
  isPerpsTradeUnderWay,
  matchFuturesActivityFills,
  matchFuturesActivityQuotes,
  matchFuturesActivityWithdrawalStops,
} from './perps';

const BASE_TRADE: PerpsTradeState = {
  id: 'trade-1',
  accountId: '0-mainnet',
  step: 'form',
  assetId: 'hyperliquid:hl:BTC',
  side: 'long',
  amount: '100',
  leverage: 5,
};

const EDIT_TRADE: PerpsTradeState = {
  ...BASE_TRADE,
  kind: 'edit',
  amount: '120',
  currentAmount: '100.23',
  currentCollateral: '100.234567',
  leverage: 2,
};

describe('getIsPerpsAccountDisabled', () => {
  const byChain = { arbitrum: { address: '0x1' } };

  it.each([
    ['allows a multichain software wallet', { type: 'mnemonic', byChain }, false],
    ['refuses a wallet without an Arbitrum address', { type: 'mnemonic', byChain: {} }, true],
    ['refuses a view-only wallet', { type: 'view', byChain }, true],
    ['refuses a Ledger wallet', { type: 'hardware', byChain }, true],
    ['refuses a wallet that needs recovery', { type: 'mnemonic', byChain, isRecoveryRequired: true }, true],
  ])('%s', (_, account, expected) => {
    expect(getIsPerpsAccountDisabled(account as Account)).toBe(expected);
  });
});

describe('buildPerpsDraft', () => {
  it('sends the full dollar budget for a new position', () => {
    expect(buildPerpsDraft({ ...BASE_TRADE, kind: 'open' })).toEqual({
      assetId: BASE_TRADE.assetId, side: 'long', leverage: 5, amount: '100', amountIncludesFees: true,
    });
  });

  it('sends the target collateral of an edit', () => {
    expect(buildPerpsDraft(EDIT_TRADE)).toMatchObject({ amount: '120', editing: true, leverage: 2 });
  });

  it('quotes the amount filled by a signed adjustment', () => {
    expect(buildPerpsDraft({ ...EDIT_TRADE, amount: '75.18', fraction: -25 })).toEqual({
      assetId: BASE_TRADE.assetId,
      side: 'long',
      leverage: 2,
      amount: '75.18',
      editing: true,
    });
  });

  it('fixes an opening share to the budget displayed in the field', () => {
    expect(buildPerpsDraft({ ...BASE_TRADE, kind: 'open', amount: '25.5', fraction: 50 }))
      .toEqual({ assetId: BASE_TRADE.assetId, side: 'long', leverage: 5, amount: '25.5', amountIncludesFees: true });
  });

  it.each([
    ['a new position', { kind: 'open' as const }],
    ['an edit', EDIT_TRADE],
  ])('pays %s from the Hyperliquid balance the user chose', (_, trade) => {
    expect(buildPerpsDraft({ ...BASE_TRADE, ...trade, fundingSource: 'balance' }))
      .toMatchObject({ funding: 'balance' });
    expect(buildPerpsDraft({ ...BASE_TRADE, ...trade, fundingSource: 'bridge' })).not.toHaveProperty('funding');
  });

  it('closes the whole position', () => {
    expect(buildPerpsDraft({ ...BASE_TRADE, kind: 'close', amount: '0' })).toMatchObject({
      amount: '0', editing: true, close: true,
    });
  });
});

describe('getPerpsErrorCode', () => {
  it.each([
    [new Error('PerpsQuoteExpired'), 'PerpsQuoteExpired'],
    [new Error('PerpsOrderRejected: insufficient margin'), 'PerpsOrderRejected'],
    [new Error('Wallet is unavailable.'), 'PerpsUnavailable'],
  ])('reads %s as %s', (error, code) => {
    expect(getPerpsErrorCode(error)).toBe(code);
  });
});

describe('getPerpsErrorKey', () => {
  it.each([
    ['PerpsOrderNotPlaced: [HL_EXCHANGE_ERROR] Insufficient balance', 'PerpsOrderNotPlaced'],
    ['Insufficient liquidity', 'Insufficient liquidity'],
    ['PerpsBookUnavailable', 'PerpsDataOutdated'],
    ['PerpsOrderSizeRounding', 'PerpsOrderSizeRounding'],
    ['PerpsOrderNotSigned: Invalid build', 'PerpsOrderNotSigned'],
    ['HTTP Error 503', 'PerpsUnavailable'],
    ['Pair not found', 'Invalid Pair'],
    ['Too small amount', '$swap_too_small_amount'],
    ['No swap quote available', '$swap_quote_unavailable'],
    ['Swap routers are unavailable', '$swap_service_unavailable'],
  ])('shows the specific message for %s', (message, key) => {
    expect(getPerpsErrorKey(getPerpsErrorCode(new Error(message)))).toBe(key);
  });

  it('reads a Hyperliquid refusal as a rejected order', () => {
    expect(getPerpsErrorKey('[HL_EXCHANGE_ERROR] Invalid nonce: duplicate nonce 1795355339367'))
      .toBe('PerpsOrderRejected');
    expect(getPerpsErrorKey('PerpsWithdrawalRejected: [HL_EXCHANGE_ERROR] Insufficient balance'))
      .toBe('PerpsWithdrawalRejected');
  });

  it('names what the user\'s region leaves when the backend refuses by region', () => {
    expect(getPerpsErrorKey('PerpsRegionCloseOnly')).toBe('PerpsRegionCloseOnly');
    expect(getPerpsErrorKey('PerpsRegionRestricted')).toBe('PerpsRegionRestricted');
  });
});

describe('getPerpsErrorDetails', () => {
  it('reads the amounts the SDK attaches to the error', () => {
    const error = Object.assign(new Error('PerpsAmountTooSmall'), { minimumAmount: '10.5', isMinimumExclusive: true });

    expect(getPerpsErrorDetails(error)).toEqual({ minimumAmount: '10.5', isMinimumExclusive: true });
    expect(getPerpsErrorDetails(Object.assign(new Error('PerpsInsufficientBalance'), {
      requiredBalance: undefined, availableBalance: '.5',
    }))).toEqual({ availableBalance: '.5' });
  });

  it('reads the payment token and its network, whose name may have a space', () => {
    expect(getPerpsErrorDetails(Object.assign(new Error('PerpsRouteUnavailable'), {
      symbol: 'BCH', network: 'Bitcoin Cash',
    }))).toEqual({ symbol: 'BCH', network: 'Bitcoin Cash' });
  });

  it('drops amounts that are not plain decimals and a flag that is not a boolean', () => {
    const error = Object.assign(new Error('PerpsAmountTooSmall'), {
      minimumAmount: '1e3',
      isMinimumExclusive: 'true',
      minimumReduction: '-1',
      requiredBalance: 3,
      availableBalance: '1.2.3',
    });

    expect(getPerpsErrorDetails(error)).toBeUndefined();
    expect(getPerpsErrorDetails(Object.assign(new Error('PerpsAmountTooSmall'), {
      minimumAmount: '10', isMinimumExclusive: 1,
    }))).toEqual({ minimumAmount: '10' });
    expect(getPerpsErrorDetails('PerpsAmountTooSmall')).toBeUndefined();
  });
});

describe('isPerpsAmountEqual', () => {
  it.each([
    ['100', '100.0', true],
    ['100.', '100', true],
    ['100.01', '100', false],
    ['', '', false],
    [undefined, '100', false],
  ])('compares %s with %s', (amount, other, expected) => {
    expect(isPerpsAmountEqual(amount, other)).toBe(expected);
  });
});

describe('getPerpsFractionAmount', () => {
  it('fills a share of the collateral the wallet can open with, in cents', () => {
    expect(getPerpsFractionAmount('51.005', 50)).toBe('25.5');
    expect(getPerpsFractionAmount('12.345678', 100))
      .toBe('12.34');
  });

  it('compounds signed adjustments on the entered amount', () => {
    const increased = getPerpsFractionAmount('37.41', 125, 2, Big.roundHalfUp);
    expect(increased).toBe('46.76');
    expect(getPerpsFractionAmount(increased, 95, 2, Big.roundHalfUp)).toBe('44.42');
  });

  it('waits for the amount a percentage applies to', () => {
    expect(getPerpsFractionAmount(undefined, 25)).toBeUndefined();
    expect(getPerpsFractionAmount('', 125)).toBeUndefined();
  });
});

describe('findPerpsReceiptPosition', () => {
  const operation = {
    id: 'op-1', accountId: '0-mainnet', assetId: BASE_TRADE.assetId, kind: 'open', state: 'completed', createdAt: 1,
  } as ApiPerpsOperation;
  const quote = { side: 'long', leverage: 5 } as ApiPerpsQuote;
  const position = {
    assetId: BASE_TRADE.assetId, dex: '', side: 'long', size: '0.2',
    raw: { leverage: { value: 5 }, liquidationPx: '48000' },
  } as ApiPerpsAccountPosition;
  const snapshot = { positions: [position], unavailableDexs: [], timestamp: 2 } as unknown as PerpsAccountSnapshot;

  it('captures the matching size without copying the live liquidation price into history', () => {
    const fill = { sizeAfter: '0.20' } as ApiPerpsFill;
    const saved = findPerpsReceiptPosition(operation, quote, snapshot, fill);

    expect(saved?.size).toBe('0.2');
    expect(saved?.raw.liquidationPx).toBeNull();
    expect(position.raw.liquidationPx).toBe('48000');
  });

  it('ignores a position with another size', () => {
    const fill = { sizeAfter: '0.21' } as ApiPerpsFill;

    expect(findPerpsReceiptPosition(operation, quote, snapshot, fill)).toBeUndefined();
  });
});

describe('isPerpsTradeUnderWay', () => {
  const trade = { id: 'o', accountId: 'a', assetId: 'hyperliquid:hl:BTC', createdAt: 1 } as const;

  it.each([
    ['running', 'trade', true],
    ['running', 'deposit', true],
    ['partial', 'withdrawal', true],
    ['unknown', 'trade', false],
    ['running', 'preparing', false],
    ['completed', 'finished', false],
    ['failed', 'finished', false],
  ] as const)('a trade %s at %s is under way: %p', (state, stage, expected) => {
    expect(isPerpsTradeUnderWay({ ...trade, kind: 'open', state, stage } as ApiPerpsOperation)).toBe(expected);
  });

  it('shows an unconfirmed close kept on Futures as a dismissible trade warning', () => {
    const close = { ...trade, kind: 'close', state: 'unknown', stage: 'trade', withdrawToWallet: false } as const;
    expect(isPerpsTradeUnderWay(close)).toBe(false);
    expect(isPerpsOperationStopped(close)).toBe(true);
    expect(getPerpsUncertainStep(close)).toBe('trade');
  });

  it.each([
    ['PerpsRegionCloseOnly', undefined], ['PerpsRegionRestricted', undefined], ['HTTP Error 403', 'trade'],
  ] as const)('a failed order without a record and with %s has the uncertain step %s', (error, expected) => {
    const open = { ...trade, kind: 'open', state: 'failed', stage: 'finished', error } as const;
    expect(getPerpsUncertainStep(open)).toBe(expected);
  });

  it('never counts a balance withdrawal, which shows whatever its state', () => {
    const withdrawal = { ...trade, kind: 'withdraw', state: 'running', stage: 'withdrawal' } as ApiPerpsOperation;
    expect(isPerpsTradeUnderWay(withdrawal)).toBe(false);
  });
});

describe('getPerpsStoppedProceedsWithdrawal', () => {
  const close = { id: 'o', kind: 'close', state: 'completed', stage: 'finished' } as ApiPerpsOperation;
  function stopped(order: object) {
    return [{
      id: 'o',
      kind: 'perpsOrder',
      state: 'needsAttention',
      steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'failed' }],
      order: { kind: 'close', amount: '0', ...order },
    } as ApiOperation];
  }

  it('names what the withdrawal tried to send, and nothing in place of an amount it never knew', () => {
    expect(getPerpsStoppedProceedsWithdrawal(close, stopped({ withdrawalAmount: '12' }))).toEqual({ amount: '12' });
    expect(getPerpsStoppedProceedsWithdrawal(close, stopped({}))).toEqual({ amount: undefined });
  });

  it('reads only a close or a reduce as stopped at sending its proceeds, as an opening sends none', () => {
    const reduce = { ...close, kind: 'reduce' } as ApiPerpsOperation;
    const opening = { ...close, kind: 'open' } as ApiPerpsOperation;
    const failedOpening = {
      ...opening, state: 'failed', filledSize: '1', submittedOrderSize: '1',
    } as ApiPerpsOperation;

    expect(getPerpsStoppedProceedsWithdrawal(reduce, stopped({ withdrawalAmount: '12' }))).toEqual({ amount: '12' });
    expect(getPerpsStoppedProceedsWithdrawal(opening, stopped({ withdrawalAmount: '12' }))).toBeUndefined();
    expect(getPerpsStoppedProceedsWithdrawal(failedOpening)).toBeUndefined();
  });
});

describe('isPerpsOrderAwaitingTrade', () => {
  const MINUTE = 60 * 1000;
  const now = 100 * MINUTE;
  const order = {
    id: 'o', accountId: 'a', assetId: 'hyperliquid:hl:BTC', kind: 'open', state: 'completed', stage: 'finished',
    createdAt: now - 3 * MINUTE, orderId: 42,
  } as ApiPerpsOperation;

  it('keeps an order completed minutes ago in place of its trade', () => {
    expect(isPerpsOrderAwaitingTrade(order, undefined, undefined, now)).toBe(true);
  });

  it('counts from the completion of its long operation, as an order paid from the wallet waits for its deposit', () => {
    const paidFromWallet = { ...order, createdAt: now - 9 * MINUTE };
    function buildLongOperations(updatedAt: number, state: ApiOperation['state'] = 'completed') {
      return [{ id: 'o', state, updatedAt } as ApiOperation];
    }

    function isAwaiting(longOperations: ApiOperation[]) {
      return isPerpsOrderAwaitingTrade(paidFromWallet, longOperations, undefined, now);
    }

    expect(isAwaiting(buildLongOperations(now - MINUTE))).toBe(true);
    expect(isAwaiting(buildLongOperations(now - 6 * MINUTE))).toBe(false);
    expect(isAwaiting(buildLongOperations(now - MINUTE, 'running'))).toBe(false);
  });

  it('gives way to its trade once the history lists it', () => {
    const fills = [{ activityId: 't', oid: 42, time: now } as ApiPerpsFill];

    expect(isPerpsOrderAwaitingTrade(order, undefined, fills, now)).toBe(false);
  });

  it('keeps an order the backend placed once its deposit arrived, known only by that activity, until its trade', () => {
    const placedByBackend = { ...order, orderId: undefined };
    const longOperations = [{
      id: 'o', kind: 'perpsOrder', state: 'completed', updatedAt: now - MINUTE, order: { activityId: 'backend' },
    } as ApiOperation];
    const fills = [{ activityId: 'backend', time: now } as ApiPerpsFill];

    expect(isPerpsOrderAwaitingTrade(placedByBackend, longOperations, undefined, now)).toBe(true);
    expect(isPerpsOrderAwaitingTrade(placedByBackend, longOperations, fills, now)).toBe(false);
  });

  it.each([
    ['still running', { state: 'running', stage: 'trade' }],
    ['failed', { state: 'failed' }],
    ['without an order on the venue', { orderId: undefined }],
    ['a change of the leverage', { kind: 'leverage' }],
    ['a balance withdrawal', { kind: 'withdraw' }],
    ['paid from the balance and started more than 5 minutes ago', { createdAt: now - 6 * MINUTE }],
  ] as const)('leaves out an order %s', (_, change) => {
    const changed = { ...order, ...change } as ApiPerpsOperation;

    expect(isPerpsOrderAwaitingTrade(changed, undefined, undefined, now)).toBe(false);
  });
});

describe('findPerpsOperationFill', () => {
  const operation = { orderId: 7, assetId: 'hyperliquid:hl:BTC' };

  function makeFill(patch: Partial<ApiPerpsFill>) {
    return { activityId: 'trade', coin: 'BTC', oid: 7, ...patch } as ApiPerpsFill;
  }

  it('finds the trade of the order in the market of the operation', () => {
    const fills = [
      makeFill({ activityId: 'trade-ETH', assetId: 'hyperliquid:hl:ETH', coin: 'ETH' }),
      makeFill({ activityId: 'trade-BTC', assetId: 'hyperliquid:hl:BTC' }),
    ];

    expect(findPerpsOperationFill(operation, fills)?.activityId).toBe('trade-BTC');
  });

  it('tells the market of a trade that names no asset by its wire name', () => {
    const fills = [makeFill({ activityId: 'trade-ETH', coin: 'ETH' }), makeFill({ activityId: 'trade-BTC' })];

    expect(findPerpsOperationFill(operation, fills, undefined, 'BTC')?.activityId).toBe('trade-BTC');
  });
});

describe('buildFuturesActivityFill', () => {
  function makeFuturesActivity(patch: Partial<ApiFuturesActivity> = {}) {
    return {
      kind: 'perps',
      id: 'journal-1::backend-perps',
      timestamp: 1_800_000_000_000,
      status: 'completed',
      direction: 'deposit',
      stage: 'executed',
      source: 'bridge',
      tokenId: 'arbitrum:0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
      amount: '99.8',
      hashes: ['0xburn'],
      operation: {
        kind: 'open', positionId: 'position-1', assetId: 'hyperliquid:xyz:TSLA', side: 'long', leverage: 5, orderId: 7,
      },
      deposit: { grossAmount: '100', bridgeFee: '0.2', creditedAmount: '99.8', txHash: '0xburn' },
      ...patch,
    } as ApiFuturesActivity;
  }

  it.each(['failed', 'expired'] as const)('reports a %s row as failed in its receipt', (status) => {
    expect(buildFuturesActivityFill(makeFuturesActivity({ status }))?.status).toBe('failed');
  });

  it('tells the receipt what the journal knows of the trade', () => {
    expect(buildFuturesActivityFill(makeFuturesActivity(), { name: 'xyz:TSLA' })).toEqual({
      activityId: 'journal-1',
      assetId: 'hyperliquid:xyz:TSLA',
      leverage: 5,
      coin: 'xyz:TSLA',
      oid: 7,
      time: 1_800_000_000_000,
      feeToken: 'USDC',
      eventKind: 'opened',
      positionSide: 'long',
      deposit: { grossAmount: '100', bridgeFee: '0.2', creditedAmount: '99.8', txHash: '0xburn' },
    });
  });

  it('names a market the catalogue has not loaded by its ticker', () => {
    expect(buildFuturesActivityFill(makeFuturesActivity())!.coin).toBe('TSLA');
  });

  it('carries the withdrawal of a close', () => {
    const withdrawal = {
      amount: '120', bridgeFee: '0.2', receivedAmount: '119.8', status: 'completed' as const, txHash: '0xmint',
    };
    const closed = makeFuturesActivity({
      direction: 'withdraw',
      stage: 'withdrawn',
      operation: { kind: 'close', positionId: 'position-1', assetId: 'hyperliquid:hl:BTC', side: 'short' },
      withdrawal,
    } as Partial<ApiFuturesActivity>);

    expect(buildFuturesActivityFill(closed)).toMatchObject({ eventKind: 'closed', positionSide: 'short', withdrawal });
  });

  it('has no receipt for a leverage change or a bare transfer', () => {
    const leverage = makeFuturesActivity({
      operation: { kind: 'leverage', positionId: 'position-1', assetId: 'hyperliquid:hl:BTC', side: 'long' },
    });

    expect(buildFuturesActivityFill(leverage)).toBeUndefined();
    expect(buildFuturesActivityFill(makeFuturesActivity({ operation: undefined }))).toBeUndefined();
  });
});

describe('matchFuturesActivityQuotes', () => {
  const BTC = 'hyperliquid:hl:BTC';
  const TIME = 1_800_000_000_000;

  function makeRow(id: string, operation: Partial<NonNullable<ApiFuturesActivity['operation']>>) {
    return {
      kind: 'perps',
      id: `${id}::backend-perps`,
      timestamp: TIME,
      status: 'pendingTrusted',
      direction: 'withdraw',
      stage: 'withdrawPending',
      tokenId: 'arbitrum-usdc',
      amount: '10',
      hashes: [],
      operation: { kind: 'close', positionId: 'position-1', assetId: BTC, side: 'long', ...operation },
    } as ApiFuturesActivity;
  }

  function makeOrder(id: string, patch: Partial<ApiPerpsOperation>) {
    return {
      id, accountId: 'account', assetId: BTC, kind: 'close', state: 'running', stage: 'withdrawal', createdAt: TIME,
      ...patch,
    } as ApiPerpsOperation;
  }

  const quote = (profitLoss: string) => ({ quote: { profitLoss, side: 'long' } as ApiPerpsQuote });

  it('reserves an exact order match and uses a nearby quote only once on the same side', () => {
    const operations = {
      exact: makeOrder('exact', { orderId: 7 }),
      nearby: makeOrder('nearby', { createdAt: TIME + 1 }),
    };
    const receipts = { exact: quote('1'), nearby: quote('2') } as Record<string, PerpsOperationReceipt>;
    expect(matchFuturesActivityQuotes([
      makeRow('short', { side: 'short' }), makeRow('long', {}), makeRow('extra', {}), makeRow('exact', { orderId: 7 }),
    ], operations, receipts)).toEqual({
      'long::backend-perps': receipts.nearby.quote,
      'exact::backend-perps': receipts.exact.quote,
    });
  });

  it('gives the closest eligible row the only usable quote regardless of feed order', () => {
    const operations = {
      rejected: makeOrder('rejected', { state: 'failed' }),
      partial: makeOrder('partial', { orderId: 7, state: 'completed', error: 'PerpsPartialFill' }),
      close: makeOrder('close', { createdAt: TIME + 1 }),
    };
    const receipts = {
      rejected: quote('1'), partial: quote('2'), close: quote('3'),
    } as Record<string, PerpsOperationReceipt>;

    expect(matchFuturesActivityQuotes([
      { ...makeRow('failed', {}), status: 'failed' },
      { ...makeRow('partial', { orderId: 7 }), timestamp: TIME + 1 },
      { ...makeRow('far', {}), timestamp: TIME - 60_000 },
      makeRow('near', {}),
    ], operations, receipts)).toEqual({ 'near::backend-perps': receipts.close.quote });
  });

  it('finds the order of a row by its order ID, or else the closest order of its kind within five minutes', () => {
    const operations = {
      byOrder: makeOrder('byOrder', { orderId: 7, createdAt: TIME - 10 * 60_000 }),
      closest: makeOrder('closest', { createdAt: TIME + 60_000 }),
      farther: makeOrder('farther', { createdAt: TIME - 3 * 60_000 }),
      tooFar: makeOrder('tooFar', { kind: 'reduce', createdAt: TIME - 6 * 60_000 }),
    };
    const receipts = {
      byOrder: quote('1'), closest: quote('2'), farther: quote('3'), tooFar: quote('4'),
    } as unknown as Record<string, PerpsOperationReceipt>;

    expect(matchFuturesActivityQuotes([
      makeRow('journal-1', { orderId: 7 }),
      makeRow('journal-2', {}),
      makeRow('journal-3', { kind: 'reduce' }),
      makeRow('journal-4', { kind: 'open' }),
    ], operations, receipts)).toEqual({
      'journal-1::backend-perps': receipts.byOrder.quote,
      'journal-2::backend-perps': receipts.closest.quote,
    });
  });
});

describe('matchFuturesActivityWithdrawalStops', () => {
  const BTC = 'hyperliquid:hl:BTC';
  const TIME = 1_800_000_000_000;

  function makeRow(id: string, orderId: number, patch?: Partial<ApiFuturesActivity>) {
    return {
      kind: 'perps',
      id: `${id}::backend-perps`,
      timestamp: TIME,
      status: 'completed',
      direction: 'withdraw',
      stage: 'executed',
      tokenId: 'arbitrum-usdc',
      amount: '10',
      hashes: [],
      operation: { kind: 'close', positionId: 'position-1', assetId: BTC, side: 'long', orderId },
      ...patch,
    } as ApiFuturesActivity;
  }

  function makeRecord(id: string, code: string) {
    return {
      id,
      kind: 'perpsOrder',
      state: 'needsAttention',
      steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'failed' }],
      error: { code, message: '' },
      order: { kind: 'close', assetId: BTC, address: '0x1', amount: '10' },
    } as unknown as ApiOperation;
  }

  it('tells the rows whose close traded and whose withdrawal then failed or may have gone through', () => {
    const order = (id: string, orderId: number) => ({
      id, accountId: 'account', assetId: BTC, kind: 'close', state: 'completed', stage: 'finished', createdAt: TIME,
      orderId,
    } as ApiPerpsOperation);
    const operations = { failed: order('failed', 1), uncertain: order('uncertain', 2), sent: order('sent', 3) };
    const longOperations = [makeRecord('failed', 'withdrawal_failed'), makeRecord('uncertain', 'withdrawal_uncertain')];

    expect(matchFuturesActivityWithdrawalStops([
      makeRow('journal-1', 1),
      makeRow('journal-2', 2),
      makeRow('journal-3', 3),
      // The proceeds reached the wallet
      makeRow('journal-4', 1, { stage: 'withdrawn' }),
    ], operations, longOperations)).toEqual({
      'journal-1::backend-perps': { isUncertain: false, operationId: 'failed' },
      'journal-2::backend-perps': { isUncertain: true, operationId: 'uncertain' },
    });
  });

  it('gives a stopped order to one row only, the closest of those without its order ID', () => {
    const operations = {
      failed: {
        id: 'failed', accountId: 'account', assetId: BTC, kind: 'close', state: 'completed', stage: 'finished',
        createdAt: TIME,
      } as ApiPerpsOperation,
    };
    const longOperations = [makeRecord('failed', 'withdrawal_failed')];
    const withoutOrderId = (id: string, timestamp: number) => {
      const row = makeRow(id, 0, { timestamp });
      return { ...row, operation: { ...row.operation!, orderId: undefined } };
    };

    expect(matchFuturesActivityWithdrawalStops([
      // Newer, and farther from the order than the other close
      withoutOrderId('journal-1', TIME + 2 * 60_000),
      withoutOrderId('journal-2', TIME + 30_000),
    ], operations, longOperations)).toEqual({
      'journal-2::backend-perps': { isUncertain: false, operationId: 'failed' },
    });
  });

  it('gives a stopped order without its order ID only to a close of its side, as on iOS and Android', () => {
    const operations = {
      failed: {
        id: 'failed', accountId: 'account', assetId: BTC, kind: 'close', state: 'completed', stage: 'finished',
        createdAt: TIME,
      } as ApiPerpsOperation,
    };
    const record = makeRecord('failed', 'withdrawal_failed') as ApiPerpsOrderOperation;
    const longOperations = [{ ...record, order: { ...record.order, side: 'short' } }] as ApiOperation[];
    const row = makeRow('journal-1', 0);

    // The close of a long a moment after the short's order
    expect(matchFuturesActivityWithdrawalStops([
      { ...row, operation: { ...row.operation!, orderId: undefined } },
    ], operations, longOperations)).toEqual({});
  });
});

describe('matchFuturesActivityFills', () => {
  const BTC = 'hyperliquid:hl:BTC';
  const ETH = 'hyperliquid:hl:ETH';
  const TIME = 1_800_000_000_000;

  function makeRow(id: string, operation: Partial<NonNullable<ApiFuturesActivity['operation']>>, timestamp = TIME) {
    return {
      kind: 'perps',
      id: `${id}::backend-perps`,
      timestamp,
      status: 'completed',
      direction: 'withdraw',
      stage: 'withdrawn',
      tokenId: 'arbitrum-usdc',
      amount: '10',
      hashes: [],
      operation: { kind: 'close', positionId: 'position-1', assetId: BTC, side: 'long', ...operation },
    } as ApiFuturesActivity;
  }

  function makeFill(activityId: string, patch: Partial<ApiPerpsFill>): ApiPerpsFill {
    return {
      activityId, assetId: BTC, coin: 'BTC', time: TIME, feeToken: 'USDC', eventKind: 'closed', positionSide: 'long',
      ...patch,
    };
  }

  it('finds the trade of the backend activity of a row, then the trade of its order in its market', () => {
    const byActivity = makeFill('journal-1', { oid: 9 });
    const ethTrade = makeFill('trade-2', { oid: 7, assetId: ETH, coin: 'ETH' });
    const btcTrade = makeFill('trade-3', { oid: 7 });

    expect(matchFuturesActivityFills([
      makeRow('journal-1', { orderId: 1 }),
      makeRow('journal-2', { orderId: 7 }),
      { ...makeRow('failed', {}), status: 'failed' },
      { ...makeRow('expired', { orderId: 7 }), status: 'expired' },
    ], [byActivity, ethTrade, btcTrade, makeFill('failed', {})])).toEqual({
      'journal-1::backend-perps': byActivity,
      'journal-2::backend-perps': btcTrade,
    });
  });

  it('gives a row without an order the closest free trade of its kind in its market within five minutes', () => {
    const takenByOrder = makeFill('trade-1', { oid: 5, time: TIME });
    const closest = makeFill('trade-2', { time: TIME + 60_000 });
    const farther = makeFill('trade-3', { time: TIME - 3 * 60_000 });
    const otherSide = makeFill('short', { positionSide: 'short' });
    const otherKind = makeFill('trade-4', { eventKind: 'opened', time: TIME });
    const otherMarket = makeFill('trade-5', { assetId: ETH, coin: 'ETH', time: TIME });

    const matches = matchFuturesActivityFills([
      makeRow('journal-1', { orderId: 5 }),
      { ...makeRow('failed', {}), status: 'failed' },
      makeRow('journal-2', {}),
      makeRow('journal-3', {}),
      makeRow('journal-4', { kind: 'liquidate' }, TIME - 10 * 60_000),
    ], [takenByOrder, closest, farther, otherKind, otherMarket, otherSide]);

    expect(matches['failed::backend-perps']).toBeUndefined();
    expect(matches['journal-2::backend-perps']).toBe(closest);
    expect(matches['journal-3::backend-perps']).toBe(farther);
    expect(matches['journal-4::backend-perps']).toBeUndefined();
  });

  it('matches a venue fill to the nearest row and ignores a failed journal entry', () => {
    const failed = makeFill('failed-trade', { status: 'failed' });
    const filled = makeFill('trade', { time: TIME + 1 });
    expect(matchFuturesActivityFills([
      makeRow('far', {}, TIME - 60_000),
      makeRow('near', {}),
    ], [failed, filled])).toEqual({ 'near::backend-perps': filled });
  });

  it('leaves a row whose order the history has not loaded without a trade', () => {
    expect(matchFuturesActivityFills([makeRow('journal-1', { orderId: 1 })], [makeFill('trade-1', {})])).toEqual({});
  });
});

describe('findMarketByTickers', () => {
  function market(id: string, symbol: string, dex = '', isDelisted?: boolean) {
    return {
      id, symbol, dex, isDelisted,
    };
  }

  it('finds Gram on a builder book by its ticker when no market is named TON', () => {
    const assets = [market('hyperliquid:hl:BTC', 'BTC'), market('hyperliquid:xyz:GRAM', 'GRAM', 'xyz')];

    expect(findMarketByTickers(assets, ['GRAM', 'TON'])?.id).toBe('hyperliquid:xyz:GRAM');
  });

  it('prefers the main book to a builder book for the same ticker', () => {
    const assets = [market('hyperliquid:xyz:GRAM', 'GRAM', 'xyz'), market('hyperliquid:hl:GRAM', 'GRAM')];

    expect(findMarketByTickers(assets, ['GRAM', 'TON'])?.id).toBe('hyperliquid:hl:GRAM');
  });

  it('falls back to the next ticker, on the main book first', () => {
    const assets = [market('hyperliquid:abc:TON', 'TON', 'abc'), market('hyperliquid:hl:TON', 'TON')];

    expect(findMarketByTickers(assets, ['GRAM', 'TON'])?.id).toBe('hyperliquid:hl:TON');
  });

  it('prefers the first ticker on a builder book to the second ticker on the main book', () => {
    const assets = [market('hyperliquid:hl:TON', 'TON'), market('hyperliquid:xyz:GRAM', 'GRAM', 'xyz')];

    expect(findMarketByTickers(assets, ['GRAM', 'TON'])?.id).toBe('hyperliquid:xyz:GRAM');
  });

  it('skips a delisted market', () => {
    const assets = [market('hyperliquid:hl:GRAM', 'GRAM', '', true), market('hyperliquid:xyz:GRAM', 'GRAM', 'xyz')];

    expect(findMarketByTickers(assets, ['GRAM'])?.id).toBe('hyperliquid:xyz:GRAM');
  });

  it('finds nothing without a listed market or a catalogue', () => {
    expect(findMarketByTickers([market('hyperliquid:hl:BTC', 'BTC')], ['GRAM', 'TON'])).toBeUndefined();
    expect(findMarketByTickers(undefined, ['BTC'])).toBeUndefined();
  });
});
