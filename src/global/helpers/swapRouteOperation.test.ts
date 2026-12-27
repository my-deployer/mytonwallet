import type { ApiSwapRouteOperation } from '../../api/types';
import type { LangFn } from '../../util/langProvider';

import { buildSwapRouteDisplayData, getSwapRouteFunds } from './swapRouteOperation';

const lang = ((key: string, values?: Record<string, string>) => (
  values ? `${key}(${Object.values(values).join(',')})` : key
)) as unknown as LangFn;
const rtlLang = Object.assign(lang.bind(undefined), { isRtl: true });

function buildRoute(fields: Partial<ApiSwapRouteOperation> = {}): ApiSwapRouteOperation {
  return {
    id: 'route', kind: 'swapRoute', accountId: '0-mainnet', state: 'running', createdAt: 0, updatedAt: 0,
    steps: [{ id: 'hop1', state: 'done' }, { id: 'hop2', state: 'running' }],
    route: {
      from: { tokenId: 'ton:usdt', symbol: 'USDT' }, to: { tokenId: 'base:usdc', symbol: 'USDC' },
      fromAmount: '100', toAmount: '97.5', toMinAmount: '94',
    },
    hops: [
      { from: { tokenId: 'ton:usdt', symbol: 'USDT' }, to: { tokenId: 'ton:native', symbol: 'TON' }, toAmount: '19.9' },
      { from: { tokenId: 'ton:native', symbol: 'TON' }, to: { tokenId: 'base:usdc', symbol: 'USDC' } },
    ],
    ...fields,
  };
}

describe('buildSwapRouteDisplayData', () => {
  it('names the pair, its path, the hop under way and one step per hop', () => {
    expect(buildSwapRouteDisplayData(lang, buildRoute())).toMatchObject({
      phase: 'inProgress',
      title: '$swap_route_title_in_progress(USDT,USDC)',
      subtitle: 'USDT → TON → USDC',
      status: '$swap_route_hop_in_progress(TON,USDC)',
      steps: [{ id: 'hop1', title: 'USDT → TON', state: 'done' }, { id: 'hop2', title: 'TON → USDC', state: 'active' }],
    });
  });

  it('tells under each step where its hop swaps and, once known, what it swapped and delivered', () => {
    const route = buildRoute({
      hops: [
        { ...buildRoute().hops[0], route: 'dex', label: 'dedust-router-v2', fromAmount: '100' },
        { ...buildRoute().hops[1], route: 'cex', label: 'near-intents' },
      ],
    });

    expect(buildSwapRouteDisplayData(lang, route).steps).toEqual([
      expect.objectContaining({ id: 'hop1', detail: expect.stringMatching(/^DeDust · 100 USDT → 19\.9 TON$/) }),
      expect.objectContaining({ id: 'hop2', detail: 'NEAR Intents' }),
    ]);
  });

  it('reads the path and each hop from left to right in a right-to-left language', () => {
    const [hop, nextHop] = buildRoute().hops;
    const route = buildRoute({ hops: [{ ...hop, from: { ...hop.from, symbol: 'عملة' } }, nextHop] });

    expect(buildSwapRouteDisplayData(rtlLang, route)).toMatchObject({
      title: '$swap_route_title_in_progress(\u2066USDT\u2069,\u2066USDC\u2069)',
      status: '$swap_route_hop_in_progress(\u2066\u2066TON\u2069,\u2066USDC\u2069\u2069)',
      subtitle: '\u2066\u2066عملة\u2069 → \u2066TON\u2069 → \u2066USDC\u2069\u2069',
      steps: [
        { title: '\u2066\u2066عملة\u2069 → \u2066TON\u2069\u2069' },
        { title: '\u2066\u2066TON\u2069 → \u2066USDC\u2069\u2069' },
      ],
    });
  });

  it('isolates Arabic symbols alone in a left-to-right language', () => {
    const [hop, nextHop] = buildRoute().hops;
    const route = buildRoute({ hops: [hop, { ...nextHop, to: { ...nextHop.to, symbol: 'عملة' } }] });

    expect(buildSwapRouteDisplayData(lang, route).status)
      .toBe('$swap_route_hop_in_progress(TON,\u2066عملة\u2069)');
  });

  it('keeps what a hop swapped before what it delivered in a right-to-left language', () => {
    const [hop, nextHop] = buildRoute().hops;
    const route = buildRoute({
      hops: [{ ...hop, route: 'dex', label: 'dedust-router-v2', fromAmount: '100' }, nextHop],
    });

    expect(buildSwapRouteDisplayData(rtlLang, route).steps?.[0].detail)
      .toBe('DeDust · \u2066\u2066100 USDT\u2069 → \u206619.9 TON\u2069\u2069');
  });

  it('keeps each amount of the status beside its token in a right-to-left language', () => {
    const stopped = buildRoute({ state: 'needsAttention', error: { code: 'price_moved', message: '' } });

    expect(buildSwapRouteDisplayData(rtlLang, stopped).status)
      .toBe('$swap_route_price_moved $swap_route_funds(\u206619.9 TON\u2069)');
    expect(buildSwapRouteDisplayData(rtlLang, buildRoute({ state: 'completed' })).status)
      .toBe('\u206697.5 USDC\u2069');
  });

  it('tells why a route stopped and that its funds are where the last hop that delivered left them', () => {
    const route = buildRoute({ state: 'needsAttention', error: { code: 'price_moved', message: '' } });

    expect(getSwapRouteFunds(route)).toEqual({ symbol: 'TON', amount: '19.9' });
    expect(buildSwapRouteDisplayData(lang, route).status)
      .toMatch(/^\$swap_route_price_moved \$swap_route_funds\(19\.9 TON\)$/);
  });

  it.each([
    ['is not in the wallet', 'hop_not_arrived', '$swap_route_hop_not_arrived'],
    ['may not be in the wallet', 'hop_funds_unknown', '$swap_route_hop_not_sent'],
  ] as const)('tells nothing of where the funds are once the coin for the next hop %s', (_, code, status) => {
    const route = buildRoute({ state: 'needsAttention', error: { code, message: '' } });

    expect(buildSwapRouteDisplayData(lang, route)).toMatchObject({ phase: 'failed', status });
  });

  it('tells nothing of where the funds are while a hop\'s outcome is not known', () => {
    const route = buildRoute({ state: 'needsAttention', error: { code: 'hop_uncertain', message: '' } });

    // The uncertain hop may have spent what the hop before it left
    expect(buildSwapRouteDisplayData(lang, route).status).toBe('$swap_route_hop_uncertain');
  });

  it('shows no amount of a route while sensitive data is hidden', () => {
    const hops = [{ ...buildRoute().hops[0], route: 'dex' as const, label: 'dedust-router-v2', fromAmount: '100' }];
    const stopped = buildRoute({ state: 'needsAttention', error: { code: 'price_moved', message: '' }, hops });
    const completed = buildRoute({ state: 'completed', hops });

    expect(buildSwapRouteDisplayData(lang, stopped, true).status)
      .toBe('$swap_route_price_moved $swap_route_funds(*** TON)');
    expect(buildSwapRouteDisplayData(lang, completed, true).status).toBe('*** USDC');
    expect(buildSwapRouteDisplayData(lang, stopped, true).steps?.[0]?.detail).toBe('DeDust · *** USDT → *** TON');
  });

  it('reads a route whose first hop was not sent as one that moved nothing', () => {
    const route = buildRoute({
      state: 'failed', error: { code: 'route_not_sent', message: '' }, hops: buildRoute().hops.map((hop) => ({
        ...hop, toAmount: undefined,
      })),
    });

    expect(buildSwapRouteDisplayData(lang, route)).toMatchObject({
      phase: 'failed', status: '$swap_route_not_sent',
    });
  });
});
