import type { GlobalState, SearchOrigin } from '../types';
import {
  ContentTab, SettingsState, StakingState, SwapState, TransferState,
} from '../types';

import { selectIsSearchResultScreenOpen, selectOtherSearchResultScreenCount, selectSearchOrigin } from './search';

const ACCOUNT_ID = 'account';

function buildGlobal(global: Partial<GlobalState>, accountState: AnyLiteral = {}) {
  return {
    currentAccountId: ACCOUNT_ID,
    byAccountId: { [ACCOUNT_ID]: accountState },
    settings: { state: SettingsState.Initial },
    currentTransfer: { state: TransferState.None },
    currentSwap: { state: SwapState.None },
    currentStaking: { state: StakingState.None },
    perps: { navigation: { screen: 'home' } },
    ...global,
  } as unknown as GlobalState;
}

describe('selectSearchOrigin', () => {
  const COLLECTION = { currentCollection: { chain: 'ton', address: 'EQ' } };

  it.each<[string, Partial<GlobalState>, AnyLiteral, SearchOrigin | undefined]>([
    ['Market', { isMarketOpen: true }, {}, 'tokens'],
    ['Explore', { isExploreOpen: true }, { currentTokenId: 'ton:native' }, 'apps'],
    ['Futures', { isFuturesOpen: true }, {}, 'futures'],
    ['Settings over the Agent', { areSettingsOpen: true, isAgentOpen: true }, {}, 'settings'],
    ['the Agent', { isAgentOpen: true }, {}, 'chats'],
    ['News', { isNewsOpen: true }, {}, undefined],
    ['Portfolio', { isPortfolioOpen: true }, {}, undefined],
    ['a token', {}, { currentTokenId: 'ton:native', activeContentTab: ContentTab.Nft }, 'tokens'],
    ['a collection', {}, { nfts: COLLECTION }, 'collectibles'],
    ['Collectibles', {}, { activeContentTab: ContentTab.Nft }, 'collectibles'],
    ['the full list of assets', {}, { activeContentTab: ContentTab.Assets }, 'tokens'],
    ['the overview of Home', {}, { activeContentTab: ContentTab.Overview }, undefined],
    ['Activity', {}, { activeContentTab: ContentTab.Activity }, undefined],
    ['Home', {}, {}, undefined],
  ])('takes the results of %s', (_, global, accountState, origin) => {
    expect(selectSearchOrigin(buildGlobal(global, accountState))).toBe(origin);
  });
});

describe('selectIsSearchResultScreenOpen', () => {
  it('follows the token screen of the current account', () => {
    expect(selectIsSearchResultScreenOpen(buildGlobal({}, { currentTokenId: 'ton:native' }), 'token')).toBe(true);
    expect(selectIsSearchResultScreenOpen(buildGlobal({}), 'token')).toBe(false);
  });

  it('treats the list of settings as closed, as it is where back from a setting leads', () => {
    const settings = { state: SettingsState.Appearance } as GlobalState['settings'];

    expect(selectIsSearchResultScreenOpen(buildGlobal({ areSettingsOpen: true, settings }), 'settings')).toBe(true);
    expect(selectIsSearchResultScreenOpen(buildGlobal({ areSettingsOpen: true }), 'settings')).toBe(false);
  });

  it('follows a market or a position of the open Futures, but not their home or a list', () => {
    const marketGlobal = buildGlobal({
      perps: { navigation: { screen: 'market', assetId: 'BTC' } } as GlobalState['perps'],
    });
    const positionGlobal = buildGlobal({
      isFuturesOpen: true, perps: { navigation: { screen: 'position', assetId: 'BTC' } } as GlobalState['perps'],
    });
    const sectionGlobal = buildGlobal({
      isFuturesOpen: true, perps: { navigation: { screen: 'section', sectionId: 'top' } } as GlobalState['perps'],
    });

    expect(selectIsSearchResultScreenOpen({ ...marketGlobal, isFuturesOpen: true }, 'futuresMarket')).toBe(true);
    expect(selectIsSearchResultScreenOpen(positionGlobal, 'futuresMarket')).toBe(true);
    // The market stays in the navigation of Futures after the wallet takes its place
    expect(selectIsSearchResultScreenOpen(marketGlobal, 'futuresMarket')).toBe(false);
    expect(selectIsSearchResultScreenOpen(sectionGlobal, 'futuresMarket')).toBe(false);
  });

  it('follows the state of a modal flow', () => {
    const currentTransfer = { state: TransferState.Confirm } as GlobalState['currentTransfer'];

    expect(selectIsSearchResultScreenOpen(buildGlobal({ currentTransfer }), 'transfer')).toBe(true);
    expect(selectIsSearchResultScreenOpen(buildGlobal({}), 'transfer')).toBe(false);
  });
});

describe('selectOtherSearchResultScreenCount', () => {
  it('counts the result screens shown besides the given one, without the Agent', () => {
    const global = buildGlobal(
      { isAgentOpen: true, currentBrowserOptions: { url: 'https://example.com' } },
      { currentNftForAttributes: {}, nfts: { currentCollection: { chain: 'ton', address: 'EQ' } } },
    );

    expect(selectOtherSearchResultScreenCount(global, 'nft')).toBe(2);
    expect(selectOtherSearchResultScreenCount(global, 'agentChat')).toBe(3);
  });
});
