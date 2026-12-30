import type { ApiSwapActivity, ApiSwapRouteSummary } from '../../src/api/types';

export const ROUTE_STARTED_AT = 1_788_376_000_000;

/** DUST -> TON on STON.fi, TON -> SOL on NEAR Intents, SOL -> PUMP on Jupiter: one hop delivered, the second under way */
export function makeSwapRoute(overrides: Partial<ApiSwapRouteSummary> = {}): ApiSwapRouteSummary {
  return {
    operationId: 'route-1',
    revision: 5,
    state: 'running',
    toAmount: '353.8',
    hops: [
      {
        from: 'ton:dust', to: 'ton:native', state: 'done', fromAmount: '1000', toAmount: '20.14',
        route: 'dex', label: 'omniston', swapId: '101',
      },
      {
        from: 'ton:native', to: 'solana:native', state: 'running', fromAmount: '19.64', toAmount: '0.4',
        route: 'cex', label: 'near-intents', swapId: '102',
      },
      { from: 'solana:native', to: 'solana:pump', state: 'waiting', fromAmount: '0.39', toAmount: '353.8' },
    ],
    ...overrides,
  };
}

/** The row of the first hop's swap, which carries the route */
export function makeRouteRow(overrides: Partial<ApiSwapActivity> = {}): ApiSwapActivity {
  return {
    kind: 'swap',
    id: '101::backend-swap',
    timestamp: ROUTE_STARTED_AT,
    status: 'completed',
    from: 'ton:dust',
    fromAmount: '1000',
    fromAddress: 'EQwallet',
    to: 'ton:native',
    toAmount: '20.2',
    networkFee: '0.05',
    swapFee: '0',
    hashes: ['hop-1-hash'],
    transactionIds: {},
    route: makeSwapRoute(),
    ...overrides,
  };
}

/** The row of the second hop's swap, hidden under the route */
export function makeRouteHopRow(overrides: Partial<ApiSwapActivity> = {}): ApiSwapActivity {
  return {
    kind: 'swap',
    id: '102::backend-swap',
    timestamp: ROUTE_STARTED_AT + 60_000,
    status: 'pendingTrusted',
    from: 'ton:native',
    fromAmount: '19.64',
    fromAddress: 'EQwallet',
    to: 'solana:native',
    toAmount: '0.4',
    networkFee: '0',
    swapFee: '0',
    hashes: ['hop-2-hash'],
    transactionIds: {},
    cexLabel: 'near-intents',
    cex: { payinAddress: 'payin', payoutAddress: 'payout', transactionId: 'provider-id', status: 'waiting' },
    routeSwapId: '101',
    shouldHide: true,
    ...overrides,
  };
}
