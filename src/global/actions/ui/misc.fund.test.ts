import './misc';

import type { ApiChain } from '../../../api/types';
import type { GlobalState } from '../../types';

import { getDisplayOrderedChains } from '../../../util/chain';
import { getGlobal, getPromiseActions, setGlobal } from '../../index';
import { INITIAL_STATE } from '../../initialState';
import { selectCurrentAccountState } from '../../selectors';

const ACCOUNT_ID = '0-mainnet';

describe('Fund chain selection', () => {
  function setAccount(chains: ApiChain[], fundChainOrder?: ApiChain[]) {
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      accounts: {
        byId: {
          [ACCOUNT_ID]: {
            type: 'mnemonic',
            byChain: Object.fromEntries(chains.map((chain) => [chain, { address: `${chain}-address` }])),
          },
        },
      },
      settings: { ...INITIAL_STATE.settings, fundChainOrder },
    } as unknown as GlobalState);
  }

  it('saves the app order with the dragged chain in its new place', async () => {
    // The tabs read Bitcoin, TON, TRON, and TRON goes first
    setAccount(['bitcoin', 'ton', 'tron']);
    const remainingChains = getDisplayOrderedChains().filter((chain) => chain !== 'tron');

    await getPromiseActions().moveFundChain({ chain: 'tron', targetChain: 'bitcoin' });

    expect(getGlobal().settings.fundChainOrder).toEqual(['tron', ...remainingChains]);
    expect(selectCurrentAccountState(getGlobal())?.receiveModalChain).toBe('ton');
  });

  it('keeps the relative order of chains the account lacks', async () => {
    // Bitcoin goes past TON, and Ethereum, Solana and Hyperliquid stay ahead of TON for an account that has them
    setAccount(['bitcoin', 'ton', 'tron']);
    await getPromiseActions().moveFundChain({ chain: 'bitcoin', targetChain: 'ton' });

    expect(getGlobal().settings.fundChainOrder?.slice(0, 6))
      .toEqual(['ethereum', 'solana', 'hyperliquid', 'ton', 'bitcoin', 'tron']);
  });

  it('moves a chain an older saved order lacks from where the tabs show it', async () => {
    // The saved order has only TON and Bitcoin, so the tabs read TON, Bitcoin, TRON
    setAccount(['bitcoin', 'ton', 'tron'], ['ton', 'bitcoin']);
    await getPromiseActions().moveFundChain({ chain: 'tron', targetChain: 'bitcoin' });

    expect(getGlobal().settings.fundChainOrder?.slice(0, 4)).toEqual(['ton', 'tron', 'bitcoin', 'ethereum']);
  });

  it('pins the first available tab if the requested chain is absent', async () => {
    setAccount(['bitcoin', 'tron']);
    await getPromiseActions().openReceiveModal({ chain: 'ton' });
    await getPromiseActions().moveFundChain({ chain: 'tron', targetChain: 'bitcoin' });

    expect(selectCurrentAccountState(getGlobal())?.receiveModalChain).toBe('bitcoin');
  });

  it('pins the selected chain while moving another tab', async () => {
    setAccount(['bitcoin', 'ton', 'tron']);
    await getPromiseActions().setReceiveActiveTab({ chain: 'tron' });
    await getPromiseActions().moveFundChain({ chain: 'ton', targetChain: 'bitcoin' });

    expect(selectCurrentAccountState(getGlobal())?.receiveModalChain).toBe('tron');
  });

  it.each([
    ['bitcoin', 'tron'],
    ['tron', 'ton'],
    ['ton', 'ton'],
  ] as const)('ignores a stale or empty move from %s to %s', async (chain, targetChain) => {
    setAccount(['bitcoin', 'ton']);
    await getPromiseActions().moveFundChain({ chain, targetChain });

    expect(getGlobal().settings.fundChainOrder).toBeUndefined();
    expect(selectCurrentAccountState(getGlobal())?.receiveModalChain).toBeUndefined();
  });

  it('steps from the latest selection without waiting for a render', async () => {
    setAccount(['bitcoin', 'ton', 'tron'], ['bitcoin', 'ton', 'tron']);
    const { switchReceiveChain } = getPromiseActions();
    await Promise.all([switchReceiveChain({ step: 1 }), switchReceiveChain({ step: 1 })]);

    expect(selectCurrentAccountState(getGlobal())?.receiveModalChain).toBe('tron');
  });

  it('keeps an explicit selection on the last tab when stepping beyond it', async () => {
    setAccount(['ton', 'tron']);
    await getPromiseActions().setReceiveActiveTab({ chain: 'tron' });
    await getPromiseActions().switchReceiveChain({ step: 1 });

    expect(selectCurrentAccountState(getGlobal())?.receiveModalChain).toBe('tron');
  });

  it('leaves the default implicit when the pager starts and when stepping past the edge', async () => {
    setAccount(['ton', 'tron']);
    await getPromiseActions().setReceiveActiveTab({ chain: 'ton' });
    await getPromiseActions().switchReceiveChain({ step: -1 });

    expect(selectCurrentAccountState(getGlobal())?.receiveModalChain).toBeUndefined();
  });
});
