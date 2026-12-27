import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import type { ApiSwapRouteQuote } from '../../api/types';
import type { UserSwapToken } from '../../global/types';

import SwapRouteDetails from './SwapRouteDetails';

let mockIsRtl = false;

jest.mock('../../hooks/useLang', () => ({
  __esModule: true,
  default: () => Object.assign(
    (key: string, values?: { route: string }) => values?.route ?? key, { isRtl: mockIsRtl },
  ),
}));

const TOKENS = [
  { tokenId: 'solana:wif', symbol: '$WIF' },
  { tokenId: 'solana:native', symbol: 'SOL' },
  { tokenId: 'ton:coin', symbol: 'عملة' },
] as UserSwapToken[];
const ROUTE = {
  hops: [
    { from: 'solana:wif', to: 'solana:native', estimate: { route: 'dex', dexRouterLabel: 'jupiter' } },
    { from: 'solana:native', to: 'ton:coin', estimate: { route: 'cex', cexLabel: 'near-intents' } },
  ],
  impact: 1,
  toMinAmount: '5',
  networkFeeByChain: {},
  gasReserves: {},
} as unknown as ApiSwapRouteQuote;

describe('SwapRouteDetails', () => {
  function renderDetails(isRtl: boolean) {
    mockIsRtl = isRtl;
    const root = document.createElement('div');
    TeactDOM.render(<SwapRouteDetails route={ROUTE} tokens={TOKENS} />, root);

    return root.textContent;
  }

  it('reads the route and each hop from left to right in a right-to-left language', () => {
    const text = renderDetails(true);

    expect(text).toContain('\u2066\u2066$WIF\u2069 → \u2066SOL\u2069 → \u2066عملة\u2069\u2069');
    expect(text).toContain('\u2066\u2066$WIF\u2069 → \u2066SOL\u2069\u2069Jupiter');
    expect(text).toContain('\u2066\u2066SOL\u2069 → \u2066عملة\u2069\u2069NEAR Intents');
    expect(text).toContain('Minimum Received\u20665 عملة\u2069');
  });

  it('isolates only what has an Arabic symbol in a left-to-right language', () => {
    const text = renderDetails(false);

    expect(text).toContain('\u2066$WIF → SOL → \u2066عملة\u2069\u2069');
    expect(text).toContain('$WIF → SOLJupiter');
    expect(text).toContain('\u2066SOL → \u2066عملة\u2069\u2069NEAR Intents');
  });
});
