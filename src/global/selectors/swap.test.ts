import type { Account, GlobalState } from '../types';

import { ETH, TONCOIN, TRC20_USDT_MAINNET, TRX } from '../../config';
import { getSwapEstimateResetParams } from '../helpers/swap';
import { INITIAL_STATE } from '../initialState';
import { selectCurrentCexProviderName, selectIsSwapFromMultisigWallet } from './swap';

const ACCOUNT_ID = '0-mainnet';

describe('selectCurrentCexProviderName', () => {
  it('names the provider of a cross-chain estimate', () => {
    expect(selectCurrentCexProviderName(buildGlobal({ route: 'cex', currentCexLabel: 'near-intents' })))
      .toBe('NEAR Intents');
  });

  it('names the provider the estimate gives', () => {
    expect(selectCurrentCexProviderName(buildGlobal({
      route: 'cex', currentCexLabel: 'changelly', currentCexProviderName: 'Changelly Pro',
    }))).toBe('Changelly Pro');
  });

  it('names no provider once the estimate of a cross-chain swap is lost', () => {
    const global = buildGlobal({
      tokenInId: ETH.tokenId,
      tokenOutId: TRC20_USDT_MAINNET.tokenId,
      route: 'cex',
      currentCexLabel: 'changelly',
      currentCexProviderName: 'Changelly',
    });

    expect(selectCurrentCexProviderName({
      ...global,
      currentSwap: { ...global.currentSwap, ...getSwapEstimateResetParams(global) },
    })).toBeUndefined();
  });

  it('names no provider for an on-chain estimate', () => {
    expect(selectCurrentCexProviderName(buildGlobal({
      route: 'dex', currentCexLabel: 'changelly', currentCexProviderName: 'Changelly',
    }))).toBeUndefined();
  });

  it('names the exchange of a later hop of a route whose first hop is on a DEX', () => {
    const swapRoute = {
      hops: [{ estimate: { route: 'dex' } }, { estimate: { route: 'cex', cexLabel: 'near-intents' } }],
    } as GlobalState['currentSwap']['swapRoute'];

    expect(selectCurrentCexProviderName(buildGlobal({ route: 'dex', currentCexLabel: 'near-intents', swapRoute })))
      .toBe('NEAR Intents');
  });
});

describe('selectIsSwapFromMultisigWallet', () => {
  const TON_WALLET = { address: 'ton-address' };
  const MULTISIG_TRON_WALLET = { address: 'tron-address', isMultisig: true } as const;

  it.each([TRX.tokenId, TRC20_USDT_MAINNET.tokenId])('is true for a sale of %s from it', (tokenInId) => {
    const global = buildAccountGlobal(
      { ton: TON_WALLET, tron: MULTISIG_TRON_WALLET }, { tokenInId, tokenOutId: TONCOIN.tokenId },
    );

    expect(selectIsSwapFromMultisigWallet(global)).toBe(true);
  });

  it('is false for a purchase into it', () => {
    const global = buildAccountGlobal(
      { ton: TON_WALLET, tron: MULTISIG_TRON_WALLET }, { tokenInId: TONCOIN.tokenId, tokenOutId: TRX.tokenId },
    );

    expect(selectIsSwapFromMultisigWallet(global)).toBe(false);
  });

  it('is true when a later hop of the route sends from it', () => {
    const swapRoute = {
      hops: [{ from: TONCOIN.tokenId }, { from: TRX.tokenId }],
    } as GlobalState['currentSwap']['swapRoute'];
    const global = buildAccountGlobal(
      { ton: TON_WALLET, tron: MULTISIG_TRON_WALLET },
      { tokenInId: TONCOIN.tokenId, tokenOutId: TRC20_USDT_MAINNET.tokenId, swapRoute },
    );

    expect(selectIsSwapFromMultisigWallet(global)).toBe(true);
  });

  it('is false for a sale from an outside wallet', () => {
    const global = buildAccountGlobal({ ton: TON_WALLET }, { tokenInId: TRX.tokenId, tokenOutId: TONCOIN.tokenId });

    expect(selectIsSwapFromMultisigWallet(global)).toBe(false);
  });
});

function buildAccountGlobal(
  byChain: Account['byChain'], currentSwap: Partial<GlobalState['currentSwap']>,
): GlobalState {
  return {
    ...buildGlobal(currentSwap),
    currentAccountId: ACCOUNT_ID,
    accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain } } },
  };
}

function buildGlobal(currentSwap: Partial<GlobalState['currentSwap']>): GlobalState {
  return {
    ...INITIAL_STATE,
    currentSwap: { ...INITIAL_STATE.currentSwap, ...currentSwap },
  };
}
