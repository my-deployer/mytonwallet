import type { ApiFuturesRouteOrderErrorCode, ApiFuturesRouteOrderOperation } from '../../api/types';
import type { LangFn } from '../../util/langProvider';

import { buildFuturesRouteOrderDisplayData, getFuturesRouteOrderFunds } from './futuresRouteOrderOperation';

const lang = ((key: string, values?: Record<string, string>) => (
  values ? `${key}(${Object.values(values).join(',')})` : key
)) as unknown as LangFn;

const POSITION = 'BTC $perps_leverage_direction(5,Long)';

// 300 DUST swap to GRAM, which pays for a 5x long of BTC
function buildOrder(fields: Partial<ApiFuturesRouteOrderOperation> = {}): ApiFuturesRouteOrderOperation {
  return {
    id: 'order', kind: 'futuresRouteOrder', accountId: '0-mainnet', state: 'running', createdAt: 0, updatedAt: 0,
    steps: [{ id: 'swap', state: 'running' }, { id: 'deposit', state: 'pending' }, { id: 'trade', state: 'pending' }],
    route: {
      from: { tokenId: 'ton:dust', symbol: 'DUST' }, to: { tokenId: 'ton:native', symbol: 'GRAM' },
      fromAmount: '300', toAmount: '20', toMinAmount: '19',
    },
    order: { kind: 'open', assetId: 'hyperliquid:hl:BTC', side: 'long', leverage: 5, price: '100000' },
    ...fields,
  };
}

/** The order once its swap delivered 19.9 GRAM, as its steps then stand */
function buildDelivered(
  deposit: 'pending' | 'running' | 'done' | 'failed', trade: 'pending' | 'running' | 'done' | 'failed',
  fields: Partial<ApiFuturesRouteOrderOperation> = {},
) {
  const order = buildOrder();

  return buildOrder({
    steps: [{ id: 'swap', state: 'done' }, { id: 'deposit', state: deposit }, { id: 'trade', state: trade }],
    route: { ...order.route, receivedAmount: '19.9' },
    order: { ...order.order, fromAmount: '19.4' },
    ...fields,
  });
}

function buildStopped(code: ApiFuturesRouteOrderErrorCode, operation = buildDelivered('pending', 'pending')) {
  return { ...operation, state: 'needsAttention' as const, error: { code, message: '' } };
}

describe('buildFuturesRouteOrderDisplayData', () => {
  it('names the position, the path from the token to it, the step under way and its three steps', () => {
    expect(buildFuturesRouteOrderDisplayData(lang, buildOrder(), { marketSymbol: 'BTC' })).toMatchObject({
      id: 'order',
      phase: 'inProgress',
      title: 'Opening %leverage% %side% %asset%(5x,$perps_feedback_long,BTC)',
      subtitle: `DUST → GRAM → ${POSITION}`,
      status: '$swap_route_hop_in_progress(DUST,GRAM)',
      steps: [
        { id: 'swap', title: 'DUST → GRAM', state: 'active' },
        { id: 'deposit', title: 'PerpsDeposit', state: 'pending' },
        { id: 'trade', title: '$futures_operation_open', state: 'pending' },
      ],
    });
  });

  it('reads as an increase of the position when the order adds to it, from its start to its end', () => {
    const increase = { ...buildOrder().order, kind: 'increase' as const };

    expect(buildFuturesRouteOrderDisplayData(lang, buildOrder({ order: increase }), { marketSymbol: 'BTC' }))
      .toMatchObject({
        phase: 'inProgress',
        title: 'Increasing %leverage% %side% %asset%(5x,$perps_feedback_long,BTC)',
        subtitle: `DUST → GRAM → ${POSITION}`,
        steps: [
          { id: 'swap', title: 'DUST → GRAM' },
          { id: 'deposit', title: 'PerpsDeposit' },
          { id: 'trade', title: '$futures_operation_increase' },
        ],
      });
    const done = buildDelivered('done', 'done', { state: 'completed', order: { ...increase, amount: '38.5' } });
    expect(buildFuturesRouteOrderDisplayData(lang, done, { marketSymbol: 'BTC' })).toMatchObject({
      phase: 'completed', title: `$perps_toast_increased(${POSITION})`,
    });
    const stopped = buildStopped('price_moved', buildDelivered('pending', 'pending', { order: increase }));
    expect(buildFuturesRouteOrderDisplayData(lang, stopped, { marketSymbol: 'BTC' })).toMatchObject({
      phase: 'failed', title: 'Position Didn\'t Increase',
    });
  });

  it('names the market by the ticker in its ID while the catalogue has not told its symbol', () => {
    const order = buildOrder({ order: { ...buildOrder().order, assetId: 'hyperliquid:xyz:SKHX', side: 'short' } });

    expect(buildFuturesRouteOrderDisplayData(lang, order)).toMatchObject({
      title: 'Opening %leverage% %side% %asset%(5x,$perps_feedback_short,SKHX)',
      subtitle: 'DUST → GRAM → SKHX $perps_leverage_direction(5,Short)',
    });
  });

  it('tells the step it stands at once the swap delivered, and asks for the user when the order waits for them', () => {
    const statusOf = (operation: ApiFuturesRouteOrderOperation) => (
      buildFuturesRouteOrderDisplayData(lang, operation).status
    );

    expect(statusOf(buildDelivered('pending', 'pending'))).toBe('$operation_step_deposit');
    expect(statusOf(buildDelivered('running', 'pending'))).toBe('$operation_step_arrival');
    expect(statusOf(buildDelivered('done', 'running'))).toBe('$operation_step_order');

    const waiting = buildDelivered('pending', 'pending', { state: 'needsAuthorization' });
    expect(buildFuturesRouteOrderDisplayData(lang, waiting)).toMatchObject({
      phase: 'needsAction',
      title: 'Opening %leverage% %side% %asset%(5x,$perps_feedback_long,BTC)',
      status: '$operation_step_authorize',
      actionTitle: 'Continue',
      steps: [{ id: 'swap', state: 'done' }, { id: 'deposit', state: 'needsAction' }, { id: 'trade' }],
    });
  });

  it('tells under each step what it moves, once known', () => {
    expect(buildFuturesRouteOrderDisplayData(lang, buildOrder()).steps).toEqual([
      expect.objectContaining({ id: 'swap', detail: '300 DUST' }),
      { id: 'deposit', title: 'PerpsDeposit', state: 'pending' },
      expect.objectContaining({ id: 'trade', detail: POSITION }),
    ]);

    const filled = buildDelivered('done', 'done', {
      state: 'completed', order: { ...buildDelivered('done', 'done').order, amount: '14.3' },
    });
    expect(buildFuturesRouteOrderDisplayData(lang, filled)).toMatchObject({
      phase: 'completed',
      title: '%leverage% %side% %asset% Opened(5x,$perps_feedback_long,BTC)',
      status: '14.3 USDC',
      steps: [
        { id: 'swap', detail: '300 DUST → 19.9 GRAM', state: 'done' },
        { id: 'deposit', detail: '19.4 GRAM', state: 'done' },
        { id: 'trade', detail: `${POSITION} · 14.3 USDC`, state: 'done' },
      ],
    });
  });

  it('keeps the amounts of each step in their order in a right-to-left language', () => {
    const rtlLang = Object.assign(((key: string) => key) as unknown as LangFn, { isRtl: true });
    const filled = buildDelivered('done', 'done', {
      state: 'completed', order: { ...buildDelivered('done', 'done').order, amount: '14.3' },
    });

    expect(buildFuturesRouteOrderDisplayData(rtlLang, filled)).toMatchObject({
      subtitle: 'DUST → GRAM → BTC $perps_leverage_direction',
      steps: [
        { detail: '\u2066300 DUST → 19.9 GRAM\u2069' },
        { detail: '\u206619.4 GRAM\u2069' },
        { detail: 'BTC $perps_leverage_direction · \u206614.3 USDC\u2069' },
      ],
    });
  });

  it('keeps the pair of the swap under way in its order in a right-to-left language', () => {
    const rtlLang = Object.assign(lang.bind(undefined), { isRtl: true });

    expect(buildFuturesRouteOrderDisplayData(rtlLang, buildOrder()).status)
      .toBe('$swap_route_hop_in_progress(\u2066\u2066DUST\u2069,\u2066GRAM\u2069\u2069)');
  });

  it('keeps each amount of the status beside its token in a right-to-left language', () => {
    const rtlLang = Object.assign(lang.bind(undefined), { isRtl: true });
    const filled = buildDelivered('done', 'done', {
      state: 'completed', order: { ...buildDelivered('done', 'done').order, amount: '14.3' },
    });

    expect(buildFuturesRouteOrderDisplayData(rtlLang, filled).status).toBe('\u206614.3 USDC\u2069');
    expect(buildFuturesRouteOrderDisplayData(rtlLang, buildStopped('price_moved')).status)
      .toBe('$futures_route_price_moved $swap_route_funds(\u206619.9 GRAM\u2069)');
  });

  it('tells that the funds of an order whose swap moved nothing are in the token', () => {
    const unsent = buildStopped('route_not_sent', buildOrder());
    const refunded = buildStopped('hop_failed', buildOrder());

    expect(getFuturesRouteOrderFunds(unsent)).toEqual({ symbol: 'DUST', amount: '300' });
    expect(buildFuturesRouteOrderDisplayData(lang, unsent)).toMatchObject({
      phase: 'failed',
      title: 'Position Didn\'t Open',
      status: '$swap_route_not_sent $swap_route_funds(300 DUST)',
    });
    expect(buildFuturesRouteOrderDisplayData(lang, refunded).status)
      .toBe('$swap_route_hop_failed $swap_route_funds(300 DUST)');
  });

  it.each([
    ['hop_short', '$swap_route_hop_short'],
    ['price_moved', '$futures_route_price_moved'],
    ['open_not_sent', '$futures_route_open_not_sent'],
    ['open_expired', '$futures_route_open_expired'],
  ] as const)('tells that the funds of an order stopped by %s are in the native coin the swap delivered', (
    code, reason,
  ) => {
    const stopped = buildStopped(code);

    expect(getFuturesRouteOrderFunds(stopped)).toEqual({ symbol: 'GRAM', amount: '19.9' });
    expect(buildFuturesRouteOrderDisplayData(lang, stopped)).toMatchObject({
      phase: 'failed', status: `${reason} $swap_route_funds(19.9 GRAM)`,
    });
  });

  it('tells that the funds of an order that did not go through after its deposit are in the Futures balance', () => {
    const stopped = buildStopped('order_failed', buildDelivered('done', 'failed'));

    expect(buildFuturesRouteOrderDisplayData(lang, stopped)).toMatchObject({
      phase: 'failed',
      status: '$perps_operation_in_balance',
      steps: [{ id: 'swap', state: 'done' }, { id: 'deposit', state: 'done' }, { id: 'trade', state: 'failed' }],
    });
  });

  it.each([
    ['hop_uncertain', buildOrder(), '$swap_route_hop_uncertain'],
    ['deposit_uncertain', buildDelivered('running', 'pending'), '$operation_check_activity'],
    ['order_uncertain', buildDelivered('done', 'running'), '$operation_check_positions'],
  ] as const)('tells where to look, and nothing of where the funds are, while the outcome of %s is not known', (
    code, operation, status,
  ) => {
    // It reads as while it ran, and offers no action: a retry could repeat what went through
    expect(buildFuturesRouteOrderDisplayData(lang, buildStopped(code, operation))).toMatchObject({
      phase: 'failed',
      isOutcomeUnknown: true,
      title: 'Opening %leverage% %side% %asset%(5x,$perps_feedback_long,BTC)',
      status,
    });
  });

  it('shows no amount of an order while sensitive data is hidden', () => {
    const options = { isSensitiveDataHidden: true };
    const stopped = buildStopped('price_moved');
    const filled = buildDelivered('done', 'done', {
      state: 'completed', order: { ...buildDelivered('done', 'done').order, amount: '14.3' },
    });

    expect(buildFuturesRouteOrderDisplayData(lang, stopped, options).status)
      .toBe('$futures_route_price_moved $swap_route_funds(*** GRAM)');
    expect(buildFuturesRouteOrderDisplayData(lang, filled, options)).toMatchObject({
      status: '*** USDC',
      steps: [
        { detail: '*** DUST → *** GRAM' }, { detail: '*** GRAM' }, { detail: `${POSITION} · *** USDC` },
      ],
    });
  });
});
