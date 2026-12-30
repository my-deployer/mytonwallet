import type { ApiSwapActivity, ApiSwapRouteSummary } from '../../api/types';

import { makeRouteHopRow, makeRouteRow, makeSwapRoute } from '../../../tests/helpers/swapRouteFixtures';
import { getActivityTokenIds, getSwapTitle } from '../activities';
import { getRouteHopActivity, getRouteHopDisplays, getSwapDisplay } from './route';

const translate = ((key: string) => key) as Parameters<typeof getSwapTitle>[1];

/** The route with one hop changed */
function makeRouteWithHop(
  index: number, hop: Partial<ApiSwapRouteSummary['hops'][number]>, overrides: Partial<ApiSwapRouteSummary> = {},
) {
  const { hops } = makeSwapRoute();
  return makeSwapRoute({ hops: hops.map((item, i) => (i === index ? { ...item, ...hop } : item)), ...overrides });
}

describe('getSwapDisplay', () => {
  it('reads the row of a route as one swap from the first token to the last, under way until the route is over', () => {
    const running = makeRouteRow();

    expect(getSwapDisplay(running)).toEqual({
      from: 'ton:dust', to: 'solana:pump', fromAmount: '1000', toAmount: '353.8',
      status: 'pendingTrusted', isPending: true, isOnHold: false, isFailed: false,
    });
    expect(getSwapTitle(running, translate)).toBe('Swapping');

    const completed = makeRouteRow({ route: makeSwapRoute({ state: 'completed', toAmount: '351.2' }) });
    expect(getSwapDisplay(completed)).toMatchObject({
      to: 'solana:pump', toAmount: '351.2', status: 'completed', isPending: false,
    });
    expect(getSwapTitle(completed, translate)).toBe('Swapped');
  });

  it('does not call a route failed for what the row of its first swap says', () => {
    // The hash of the first swap never came and its row expired, while the balances may show it went
    const uncertain = makeRouteRow({ status: 'expired', route: makeSwapRoute({ isUncertain: true }) });

    expect(getSwapDisplay(uncertain)).toMatchObject({ isPending: true, isFailed: false });
    expect(getSwapTitle(uncertain, translate)).toBe('Swapping');
  });

  it('is on hold while the exchange holds the hop under way', () => {
    const held = makeRouteRow({ route: makeRouteWithHop(1, { isOnHold: true }) });

    expect(getSwapDisplay(held)).toMatchObject({ isPending: true, isOnHold: true });
    expect(getSwapTitle(held, translate)).toBe('$swap_action');
  });

  it('reads the row as its own swap once the route stopped', () => {
    const stopped = makeRouteRow({ route: makeSwapRoute({ state: 'stopped' }) });

    expect(getSwapDisplay(stopped)).toMatchObject({
      from: 'ton:dust', to: 'ton:native', toAmount: '20.2', status: 'completed', isPending: false,
    });
    expect(getActivityTokenIds(stopped)).toEqual(['ton:dust', 'ton:native']);
  });
});

describe('getActivityTokenIds', () => {
  it('counts a shown route into the history of every token it passes through', () => {
    expect(getActivityTokenIds(makeRouteRow())).toEqual(['ton:dust', 'ton:native', 'solana:native', 'solana:pump']);
  });
});

describe('getRouteHopDisplays', () => {
  it('names the venue once a hop has one, and marks the amounts that are still quotes', () => {
    expect(getRouteHopDisplays(makeSwapRoute())).toEqual([
      {
        from: 'ton:dust', to: 'ton:native', state: 'done', venueName: 'Omniston',
        fromAmount: '1000', isFromAmountEstimated: false, toAmount: '20.14', isToAmountEstimated: false,
      },
      {
        from: 'ton:native', to: 'solana:native', state: 'running', venueName: 'NEAR Intents',
        fromAmount: '19.64', isFromAmountEstimated: false, toAmount: '0.4', isToAmountEstimated: true,
      },
      {
        from: 'solana:native', to: 'solana:pump', state: 'waiting', venueName: undefined,
        fromAmount: '0.39', isFromAmountEstimated: true, toAmount: '353.8', isToAmountEstimated: true,
      },
    ]);
  });
});

describe('getRouteHopActivity', () => {
  it('shows a hop as a plain swap of its own', () => {
    const hop = getRouteHopActivity(makeRouteRow(), 0)!;

    expect(hop).toMatchObject({ id: '101::backend-swap', from: 'ton:dust', to: 'ton:native', status: 'completed' });
    // What the hop delivered, which its own row may only have the quote of
    expect(hop.toAmount).toBe('20.14');
    expect(getSwapTitle(hop, translate)).toBe('Swapped');

    const second = getRouteHopActivity(makeRouteRow(), 1, makeRouteHopRow())!;
    expect(second.shouldHide).toBeUndefined();
    expect(second.routeSwapId).toBeUndefined();
  });

  it('never fails a hop under way, nor asks to pay its deposit', () => {
    const show = (overrides: Partial<ApiSwapActivity>, route = makeSwapRoute()) => (
      getRouteHopActivity(makeRouteRow({ route }), 1, makeRouteHopRow(overrides))!
    );
    const cex = makeRouteHopRow().cex!;

    for (const status of ['new', 'waiting', 'expired', 'overdue', 'failed', 'finished'] as const) {
      const hop = show({ status: status === 'failed' ? 'failed' : 'pendingTrusted', cex: { ...cex, status } });
      expect(hop).toMatchObject({ status: 'pendingTrusted', cex: { status: 'confirming' } });
      expect(getSwapTitle(hop, translate)).toBe('Swapping');
    }
    // What the exchange says of a deposit it has is told as it is
    expect(show({ cex: { ...cex, status: 'sending' } }).cex!.status).toBe('sending');
    expect(show({ cex: { ...cex, status: 'hold' } }).cex!.status).toBe('hold');
    expect(show({ cex }, makeRouteWithHop(1, { isOnHold: true })).cex!.status).toBe('hold');
  });

  it('reads a delivered hop as completed though its own row never learned it went', () => {
    const route = makeRouteWithHop(1, { state: 'done', toAmount: '0.41' });
    const hop = getRouteHopActivity(makeRouteRow({ route }), 1, makeRouteHopRow({ status: 'expired' }))!;

    expect(hop).toMatchObject({ status: 'completed', toAmount: '0.41', cex: { status: 'finished' } });
    expect(getSwapTitle(hop, translate)).toBe('Swapped');
  });

  it('has nothing to show for a hop that is not made, was given up unsent, or is not loaded', () => {
    const activity = makeRouteRow({ route: makeRouteWithHop(1, { state: 'ready' }) });

    expect(getRouteHopActivity(activity, 1, makeRouteHopRow())).toBeUndefined();
    expect(getRouteHopActivity(activity, 2)).toBeUndefined();
    expect(getRouteHopActivity(makeRouteRow(), 1)).toBeUndefined();
  });
});
