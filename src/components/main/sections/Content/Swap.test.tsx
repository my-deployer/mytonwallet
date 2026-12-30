import React from '../../../../lib/teact/teact';
import TeactDOM from '../../../../lib/teact/teact-dom';

import type { ApiSwapActivity, ApiSwapRouteSummary, ApiTokenWithPrice } from '../../../../api/types';

import { pause } from '../../../../util/schedulers';
import { makeRouteRow, makeSwapRoute } from '../../../../../tests/helpers/swapRouteFixtures';

import Swap from './Swap';

jest.mock('./ActivityStatusIcon', () => () => undefined);

const makeToken = (tokenId: string, symbol: string) => ({
  tokenId, symbol, name: symbol, decimals: 9, chain: tokenId.split(':')[0], priceUsd: 1,
}) as ApiTokenWithPrice;
const TOKENS = {
  'ton:dust': makeToken('ton:dust', 'DUST'),
  'ton:native': makeToken('ton:native', 'TON'),
  'solana:pump': makeToken('solana:pump', 'PUMP'),
};

describe('Swap', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
  });

  async function render(overrides: Partial<ApiSwapActivity>) {
    TeactDOM.render(
      <Swap
        activity={makeRouteRow(overrides)}
        tokensByTokenId={TOKENS}
        swapTokensByTokenId={{}}
        accountChains={{}}
        appTheme="light"
      />,
      root,
    );
    await pause(0);

    return root.textContent!.replace(/\s/g, ' ');
  }

  it('shows a route as one swap from its first token to its last, under way until the last hop', async () => {
    const running = await render({});
    expect(running).toContain('Swapping');
    expect(running).toContain('In Progress');
    expect(running).toContain('DUST');
    expect(running).toMatch(/353\.8 PUMP/);
    expect(running).not.toContain('TON');

    const completed = await render({ route: makeSwapRoute({ state: 'completed' }) });
    expect(completed).toContain('Swapped');
    expect(completed).not.toContain('In Progress');
  });

  it('says of a route only what is true of the whole of it', async () => {
    const [firstHop, secondHop, lastHop] = makeSwapRoute().hops;
    const heldHops: ApiSwapRouteSummary['hops'] = [firstHop, { ...secondHop, isOnHold: true }, lastHop];

    expect(await render({ route: makeSwapRoute({ hops: heldHops }) })).toContain('On Hold');
    // The row of the first swap expired with no hash, and the balances showed the swap went
    expect(await render({ status: 'expired' })).not.toContain('Failed');
  });

  it('shows the swap of the row alone once the route stopped', async () => {
    const stopped = await render({ route: makeSwapRoute({ state: 'stopped' }) });

    expect(stopped).toContain('Swapped');
    expect(stopped).toMatch(/20\.2 TON/);
    expect(stopped).not.toContain('PUMP');
  });
});
