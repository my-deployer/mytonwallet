import type { ApiTokenWithPrice } from '../../api/types';
import type { GlobalState, NavigationTab, PortfolioHistoryByAccountId } from '../types';
import { ContentTab, SettingsState } from '../types';

import { TONCOIN } from '../../config';
import { omit } from '../../util/iteratees';
import { INITIAL_STATE } from '../initialState';
import {
  createAccount, createAccountsFromGlobal, openFirstNavigationTab, openSection, updateBalances, updateTokens,
} from './misc';

const ACCOUNT_ID = 'mainnet-0';

function makeToken(tokenId: string, priceUsd: number): ApiTokenWithPrice {
  return {
    tokenId,
    name: tokenId,
    symbol: tokenId.toUpperCase(),
    decimals: 9,
    chain: 'ton',
    priceUsd,
    percentChange24h: priceUsd,
  };
}

function makeGlobal(tokens: ApiTokenWithPrice[]): GlobalState {
  return {
    ...INITIAL_STATE,
    tokenInfo: {
      byTokenId: Object.fromEntries(tokens.map((token) => [token.tokenId, token])),
    },
  };
}

describe('updateTokens', () => {
  it('merges partial updates and applies explicit removals', () => {
    const retained = makeToken('retained', 1);
    const changed = makeToken('changed', 1);
    const removed = makeToken('removed', 1);
    const incoming = makeToken('changed', 2);

    const global = updateTokens(
      makeGlobal([retained, changed, removed]),
      { [incoming.tokenId]: incoming },
      'partial',
      [removed.tokenId],
    );

    expect(global.tokenInfo.byTokenId).toEqual({
      [retained.tokenId]: retained,
      [incoming.tokenId]: incoming,
    });
  });

  it('keeps the global for a partial update that changes nothing', () => {
    const retained = makeToken('retained', 1);
    const global = makeGlobal([retained]);

    expect(updateTokens(global, { [retained.tokenId]: { ...retained } }, 'partial', ['absent'], true)).toBe(global);
    expect(updateTokens(global, {}, 'partial', [retained.tokenId], true)).not.toBe(global);
    expect(updateTokens(global, { [retained.tokenId]: makeToken('retained', 2) }, 'partial', [], true)).not.toBe(
      global,
    );
  });

  it('replaces the token map for full updates', () => {
    const omitted = makeToken('omitted', 1);
    const incoming = makeToken('incoming', 2);

    const global = updateTokens(makeGlobal([omitted]), { [incoming.tokenId]: incoming }, 'full');

    expect(global.tokenInfo.byTokenId).toEqual({ [incoming.tokenId]: incoming });
  });

  it('replaces the token map but preserves existing prices for cache updates', () => {
    const cached = { ...makeToken('cached', 0.98), priceUsdForTrade: 0.98 };
    const omitted = makeToken('omitted', 1);
    const incoming = { ...makeToken('cached', 0.999), priceUsdForTrade: 1 };

    const global = updateTokens(makeGlobal([cached, omitted]), { [incoming.tokenId]: incoming }, 'fromCache');

    expect(global.tokenInfo.byTokenId).toEqual({ [incoming.tokenId]: cached });
  });
});

describe('openSection', () => {
  it('closes the other sections when Futures opens', () => {
    const global = openSection({
      ...INITIAL_STATE,
      isFuturesEnabled: true,
      areSettingsOpen: true,
      isAgentOpen: true,
      isExploreOpen: true,
      isMarketOpen: true,
      isPortfolioOpen: true,
    }, 'futures');

    expect(global).toMatchObject({
      areSettingsOpen: false,
      isAgentOpen: undefined,
      isExploreOpen: undefined,
      isMarketOpen: undefined,
      isFuturesOpen: true,
      isPortfolioOpen: undefined,
    });
  });

  it('closes Futures when another section opens', () => {
    expect(openSection({ ...INITIAL_STATE, isFuturesOpen: true }, 'market').isFuturesOpen).toBeUndefined();
  });
});

describe('openFirstNavigationTab', () => {
  const ACCOUNT_ID = '0-mainnet';

  function makeStartGlobal(navigationTabOrder?: NavigationTab[], currentTokenId?: string): GlobalState {
    return {
      ...INITIAL_STATE,
      isFuturesEnabled: true,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: {} } } },
      byAccountId: { [ACCOUNT_ID]: { activeContentTab: ContentTab.Activity, currentTokenId } },
      settings: { ...INITIAL_STATE.settings, navigationTabOrder, state: SettingsState.Language },
    } as GlobalState;
  }

  function getOpenSections(global: GlobalState) {
    const {
      areSettingsOpen, isAgentOpen, isExploreOpen, isMarketOpen, isFuturesOpen, isPortfolioOpen,
    } = global;

    return Object.entries({
      settings: areSettingsOpen, agent: isAgentOpen, explore: isExploreOpen, market: isMarketOpen,
      futures: isFuturesOpen, portfolio: isPortfolioOpen,
    }).filter(([, isOpen]) => isOpen).map(([section]) => section);
  }

  it('keeps the wallet open when it comes first', () => {
    const global = makeStartGlobal();

    expect(openFirstNavigationTab(global)).toBe(global);
    expect(openFirstNavigationTab(makeStartGlobal(['wallet', 'agent']))).toEqual(makeStartGlobal(['wallet', 'agent']));
  });

  it.each(['market', 'futures', 'explore'] as const)('opens %s when it comes first', (tab) => {
    const global = openFirstNavigationTab(makeStartGlobal([tab, 'wallet']));

    expect(getOpenSections(global)).toEqual([tab]);
    expect(global.byAccountId[ACCOUNT_ID].activeContentTab).toBe(ContentTab.Activity);
  });

  it('opens the Agent with its content tab, as the tab bars do', () => {
    const global = openFirstNavigationTab(makeStartGlobal(['agent', 'wallet']));

    expect(getOpenSections(global)).toEqual(['agent']);
    expect(global.byAccountId[ACCOUNT_ID].activeContentTab).toBe(ContentTab.Agent);
  });

  it('opens Settings on its first page', () => {
    const global = openFirstNavigationTab(makeStartGlobal(['settings', 'wallet']));

    expect(getOpenSections(global)).toEqual(['settings']);
    expect(global.settings.state).toBe(SettingsState.Initial);
  });

  it('keeps the wallet under a token screen restored from the cache', () => {
    const global = makeStartGlobal(['market', 'wallet'], 'ton:native');

    expect(openFirstNavigationTab(global)).toBe(global);
  });
});

describe('updateBalances', () => {
  it('keeps the global when the balances of a chain do not change', () => {
    const global = updateBalances({
      ...INITIAL_STATE,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address: 'ton-address' } } } } },
    } as GlobalState, ACCOUNT_ID, 'ton', { [TONCOIN.tokenId]: 5n });

    expect(updateBalances(global, ACCOUNT_ID, 'ton', { [TONCOIN.tokenId]: 5n })).toBe(global);

    const changed = updateBalances(global, ACCOUNT_ID, 'ton', { [TONCOIN.tokenId]: 6n });
    expect(changed.byAccountId[ACCOUNT_ID].balances!.byTokenId[TONCOIN.tokenId]).toBe(6n);
  });
});

describe('createAccount', () => {
  const REUSED_ID = '1-mainnet';
  const NEW_WALLET = { type: 'mnemonic', byChain: { ton: { address: 'EQnew' } } } as const;

  function makeStaleGlobal(): GlobalState {
    return {
      ...INITIAL_STATE,
      currentAccountId: REUSED_ID,
      accounts: {
        byId: {
          '0-mainnet': { type: 'mnemonic', title: 'My Wallet', byChain: { ton: { address: 'EQfirst' } } },
          [REUSED_ID]: { type: 'mnemonic', title: 'Removed', byChain: { ton: { address: 'EQremoved' } } },
        },
      },
      byAccountId: { [REUSED_ID]: { currentTokenId: 'known' } },
      portfolio: {
        historyByAccountId: { [REUSED_ID]: {} as PortfolioHistoryByAccountId[string] },
        pnlChangeByAccountId: { [REUSED_ID]: { range: '1D', baseCurrency: 'USD', amount: 1 } },
      },
      settings: { ...INITIAL_STATE.settings, byAccountId: { [REUSED_ID]: { alwaysHiddenItemIds: ['hidden'] } } },
    };
  }

  it('replaces the removed wallet that is left under the ID', () => {
    const global = createAccount({ global: makeStaleGlobal(), accountId: REUSED_ID, ...NEW_WALLET });

    expect(global.accounts.byId[REUSED_ID]).toEqual({ ...NEW_WALLET, title: 'My Wallet 2' });
    expect(global.byAccountId[REUSED_ID]).toBeUndefined();
    expect(global.settings.byAccountId[REUSED_ID]).toBeUndefined();
    expect(global.portfolio).toEqual({ historyByAccountId: {}, pnlChangeByAccountId: {} });
    expect(global.currentAccountId).toBe(REUSED_ID);
  });

  it('drops the data of a removed wallet that shares an address with the new one', () => {
    const stale = makeStaleGlobal();
    const { byChain } = stale.accounts!.byId[REUSED_ID];
    const global = createAccount({ global: stale, accountId: REUSED_ID, type: 'view', byChain });

    expect(global.byAccountId[REUSED_ID]).toBeUndefined();
  });

  it('keeps the data that a wallet received before it was added', () => {
    const stale = makeStaleGlobal();
    const global = createAccount({
      global: { ...stale, accounts: { byId: omit(stale.accounts!.byId, [REUSED_ID]) } },
      accountId: REUSED_ID,
      ...NEW_WALLET,
    });

    expect(global.byAccountId[REUSED_ID]).toEqual({ currentTokenId: 'known' });
  });
});

describe('createAccountsFromGlobal', () => {
  it('keeps the balances that a wallet received before a repeated confirmation', () => {
    const byChain = { ton: { address: 'EQnew' } };
    let global: GlobalState = {
      ...INITIAL_STATE,
      auth: { ...INITIAL_STATE.auth, accounts: [{ accountId: '0-mainnet', byChain }] },
    };

    global = createAccountsFromGlobal(global, true);
    global = updateBalances(global, '0-mainnet', 'ton', { [TONCOIN.tokenId]: 5n });
    global = createAccountsFromGlobal(global, true);

    expect(global.byAccountId['0-mainnet'].balances!.byTokenId[TONCOIN.tokenId]).toBe(5n);
  });
});
