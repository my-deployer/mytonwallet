import type { StoredDappConnection } from '../../../api/dappProtocols/storage';
import type { ApiPerpsAccountPosition, ApiSite, ApiWalletWithVersionInfo,
} from '../../../api/types';
import type { Account, UserSwapToken, UserToken } from '../../../global/types';
import type { SearchActionAvailability, SearchResultDocument, SearchSettingAvailability } from './sources';
import { SettingsState } from '../../../global/types';

import { MYCOIN_MAINNET, MYCOIN_TESTNET, TON_USDT_MAINNET, TON_USDT_TESTNET } from '../../../config';
import { getChainConfig, getSupportedChains } from '../../../util/chain';
import { searchDocuments } from '../../../util/search/searchEngine';
import { makeSearchMarket, makeSearchNft, searchLang as lang } from '../../../../tests/helpers/search';
import {
  buildActionDocuments,
  buildAppDocuments,
  buildFuturesMarketDocuments,
  buildSettingDocuments,
  buildSiteDocuments,
  buildTokenDocuments,
  buildWalletDocuments,
  getHasHiddenNfts,
} from './sources';

const ACTIONS_AVAILABLE: SearchActionAvailability = {
  isViewMode: false,
  isSwapDisabled: false,
  isStakingDisabled: false,
  canBuyWithCard: true,
};

const SETTINGS_BASE: SearchSettingAvailability = {
  isViewMode: false,
  isMultichain: false,
  hasPassword: false,
  hasConnectedApps: false,
  hasHiddenNfts: false,
};

const ALWAYS_AVAILABLE_SETTINGS = [
  SettingsState.Appearance,
  SettingsState.PushNotifications,
  SettingsState.Assets,
  SettingsState.Language,
  SettingsState.Disclaimer,
  SettingsState.About,
];

const MNEMONIC_ACCOUNT: Account = { type: 'mnemonic', byChain: { ton: { address: 'UQ-ton' } } };
const MULTICHAIN_ACCOUNT: Account = {
  type: 'mnemonic',
  byChain: { ton: { address: 'UQ-ton' }, tron: { address: 'T-tron' } },
};
const VIEW_ACCOUNT: Account = { type: 'view', byChain: { ton: { address: 'UQ-view' } } };
const TEMPORARY_VIEW_ACCOUNT: Account = { ...VIEW_ACCOUNT, isTemporary: true };
const HARDWARE_ACCOUNT: Account = { type: 'hardware', byChain: { ton: { address: 'UQ-ledger' } } };

function getIds(documents: SearchResultDocument[]) {
  return documents.map(({ id }) => id);
}

function findIds(documents: SearchResultDocument[], query: string) {
  return searchDocuments(documents, query, () => ({ preferences: [], priorities: [] }))
    .map(({ document }) => document.id);
}

function getSettingStates(availability: Partial<SearchSettingAvailability>) {
  return buildSettingDocuments(lang, { ...SETTINGS_BASE, ...availability }).map(({ payload }) => (
    payload.kind === 'setting' ? payload.entry.state : undefined
  ));
}

function makeVersion(version: ApiWalletWithVersionInfo['version'], lastTxId?: string) {
  return { address: `UQ-${version}`, balance: 0n, version, lastTxId } as ApiWalletWithVersionInfo;
}

describe('buildActionDocuments', () => {
  it('offers every action of the home screen', () => {
    expect(getIds(buildActionDocuments(lang, ACTIONS_AVAILABLE))).toEqual([
      'fund',
      'send',
      'swap',
      'earn',
      'buyWithCard',
    ]);
  });

  it('offers no actions for a view-only wallet', () => {
    expect(buildActionDocuments(lang, { ...ACTIONS_AVAILABLE, isViewMode: true })).toEqual([]);
  });

  it('drops the actions that the home screen hides', () => {
    const documents = buildActionDocuments(lang, {
      isViewMode: false,
      isSwapDisabled: true,
      isStakingDisabled: true,
      canBuyWithCard: false,
    });

    expect(getIds(documents)).toEqual(['fund', 'send']);
  });

  it('finds an action by its title, alias and keyword', () => {
    const documents = buildActionDocuments(lang, ACTIONS_AVAILABLE);

    expect(findIds(documents, 'Fund')[0]).toBe('fund');
    expect(findIds(documents, 'receive')[0]).toBe('fund');
    expect(findIds(documents, 'deposit')[0]).toBe('fund');
    expect(findIds(documents, 'swap')[0]).toBe('swap');
    expect(findIds(documents, 'trade')[0]).toBe('swap');
    expect(findIds(documents, 'stake')[0]).toBe('earn');
  });
});

describe('buildSettingDocuments', () => {
  it('offers only the settings that are always in Settings by default', () => {
    expect(getSettingStates({})).toEqual(ALWAYS_AVAILABLE_SETTINGS);
  });

  it('offers Security to a wallet with a password that is not view-only', () => {
    expect(getSettingStates({ account: MNEMONIC_ACCOUNT, hasPassword: true })).toContain(SettingsState.Security);
    expect(getSettingStates({ account: VIEW_ACCOUNT, hasPassword: true })).not.toContain(SettingsState.Security);
    expect(getSettingStates({ account: MNEMONIC_ACCOUNT })).not.toContain(SettingsState.Security);
  });

  it('offers Subwallets to a multichain wallet with secret words', () => {
    expect(getSettingStates({ account: MULTICHAIN_ACCOUNT, isMultichain: true }))
      .toContain(SettingsState.WalletVariants);
    expect(getSettingStates({ account: MNEMONIC_ACCOUNT })).not.toContain(SettingsState.WalletVariants);
  });

  it('offers Wallet Versions only when another version has assets', () => {
    expect(getSettingStates({ account: MNEMONIC_ACCOUNT, walletVersions: [makeVersion('v4R2', 'tx')] }))
      .toContain(SettingsState.WalletVersions);
    expect(getSettingStates({ account: MNEMONIC_ACCOUNT, walletVersions: [makeVersion('W5')] }))
      .toContain(SettingsState.WalletVersions);
    expect(getSettingStates({ account: MNEMONIC_ACCOUNT, walletVersions: [makeVersion('v4R2')] }))
      .not.toContain(SettingsState.WalletVersions);
  });

  it('offers Wallet Versions to a saved view wallet but not to a temporary one or a Ledger wallet', () => {
    const walletVersions = [makeVersion('v4R2', 'tx')];

    expect(getSettingStates({ account: VIEW_ACCOUNT, walletVersions })).toContain(SettingsState.WalletVersions);
    expect(getSettingStates({ account: TEMPORARY_VIEW_ACCOUNT, walletVersions }))
      .not.toContain(SettingsState.WalletVersions);
    expect(getSettingStates({ account: HARDWARE_ACCOUNT, walletVersions }))
      .not.toContain(SettingsState.WalletVersions);
  });

  it('offers Hidden NFTs when there are hidden NFTs', () => {
    expect(getSettingStates({ hasHiddenNfts: true })).toContain(SettingsState.HiddenNfts);
  });

  it('offers Connected Apps only where the app connects to dapps', () => {
    expect(getSettingStates({ account: MNEMONIC_ACCOUNT, hasConnectedApps: true })).not.toContain(SettingsState.Dapps);
  });

  it('finds a setting by its alias and keyword', () => {
    const documents = buildSettingDocuments(lang, SETTINGS_BASE);

    expect(findIds(documents, 'theme')[0]).toBe('appearance');
    expect(findIds(documents, 'dark mode')[0]).toBe('appearance');
    expect(findIds(documents, 'sounds')[0]).toBe('notifications');
  });
});

describe('getHasHiddenNfts', () => {
  it('counts the NFTs hidden by the user, by the indexer and as unverified', () => {
    const plainNft = makeSearchNft({ address: 'EQ-plain' });
    const unverifiedNft = makeSearchNft({ address: 'EQ-unverified', isUnverified: true });

    expect(getHasHiddenNfts({ [plainNft.address]: plainNft })).toBe(false);
    expect(getHasHiddenNfts({ [plainNft.address]: plainNft }, [plainNft.address])).toBe(true);
    expect(getHasHiddenNfts({ [unverifiedNft.address]: unverifiedNft }, undefined, true)).toBe(true);
    expect(getHasHiddenNfts({ [unverifiedNft.address]: unverifiedNft }, undefined, false)).toBe(false);
  });
});

describe('buildWalletDocuments', () => {
  const ADDRESS = 'UQBnLc7bHRVzrZ0bmwNSqBp4uwhdqgzNAmBLFxM8FQ7GGn9X';
  const accounts: Array<[string, Account]> = [
    ['0-mainnet', { title: 'Main', type: 'mnemonic', byChain: { ton: { address: ADDRESS, domain: 'alice.ton' } } }],
    ['1-mainnet', { title: 'Savings', type: 'view', byChain: { tron: { address: 'TXYZ1234567890' } } }],
  ];
  const documents = buildWalletDocuments(accounts);

  it('finds a wallet by its name and by its domain in full or in part', () => {
    expect(findIds(documents, 'sav')).toEqual(['1-mainnet']);
    expect(findIds(documents, 'alice.ton')).toEqual(['0-mainnet']);
    expect(findIds(documents, 'ali')).toEqual(['0-mainnet']);
  });

  it('finds a wallet by a part of its address from 4 characters', () => {
    expect(findIds(documents, 'VzrZ')).toEqual(['0-mainnet']);
    expect(findIds(documents, 'Vzr')).toEqual([]);
    expect(findIds(documents, ADDRESS)).toEqual(['0-mainnet']);
  });
});

describe('buildSiteDocuments', () => {
  const CATALOG_URL = 'https://app.example.com';
  const catalogSites = [{ url: CATALOG_URL, name: 'Example App', isExternal: true } as ApiSite];

  it('titles a site from the catalog, or by its host', () => {
    const documents = buildSiteDocuments([CATALOG_URL, 'https://news.site.org/today'], {}, catalogSites);

    expect(documents.map(({ payload }) => payload)).toEqual([
      { kind: 'site', url: CATALOG_URL, title: 'Example App', isExternal: true, visitedAt: undefined },
      { kind: 'site', url: 'https://news.site.org/today', title: 'news.site.org', visitedAt: undefined },
    ]);
  });

  it('carries the date of the last visit', () => {
    const [document] = buildSiteDocuments([CATALOG_URL], { [CATALOG_URL]: 1000 }, catalogSites);

    expect(document.payload).toMatchObject({ visitedAt: 1000 });
  });

  it('finds a site by its title and its address', () => {
    const documents = buildSiteDocuments([CATALOG_URL, 'https://news.site.org/today'], {}, catalogSites);

    expect(findIds(documents, 'example')).toEqual([`${CATALOG_URL}/`]);
    expect(findIds(documents, 'today')).toEqual(['https://news.site.org/today']);
  });
});

describe('buildAppDocuments', () => {
  const catalogSites = [
    { url: 'https://app.ston.fi', name: 'STON.fi', description: 'DEX' } as ApiSite,
    { url: 'https://getgems.io', name: 'Getgems', description: 'NFT marketplace', isExternal: true } as ApiSite,
  ];
  const dapps = [
    { url: 'https://app.ston.fi', name: 'STON.fi', connectedAt: 1 } as StoredDappConnection,
    { url: 'https://dedust.io', name: 'DeDust', connectedAt: 2 } as StoredDappConnection,
  ];

  it('tells the connected apps of the catalog and adds the ones missing from it', () => {
    const documents = buildAppDocuments(catalogSites, dapps);

    expect(documents.map(({ id, payload }) => [id, payload.kind === 'app' && payload.isConnected])).toEqual([
      ['app.ston.fi', true],
      ['getgems.io', undefined],
      ['dedust.io', true],
    ]);
  });
});

describe('buildTokenDocuments', () => {
  const TOKEN = {
    tokenId: 'ton:EQ', name: 'Tesla', symbol: 'TSLA', chain: 'ton', amount: 0n, priceUsd: 1,
  } as UserToken;

  it('finds a token of both lists once, also by what only the swap one says of it', () => {
    const documents = buildTokenDocuments(lang, 'mainnet', { ton: { address: 'UQ' } }, [TOKEN], [
      { ...TOKEN, label: 'xStocks', keywords: ['motors'], isPopular: false } as UserSwapToken,
    ]);

    expect(getIds(documents)).toEqual(['ton:EQ']);
    expect(findIds(documents, 'xstocks')).toEqual(['ton:EQ']);
    expect(findIds(documents, 'motors')).toEqual(['ton:EQ']);
  });

  it('finds a token by the ticker of the swap list that the catalog has only as a keyword', () => {
    const documents = buildTokenDocuments(lang, 'mainnet', { ton: { address: 'UQ' } }, [
      { ...TOKEN, tokenId: 'ton:a', name: 'Alpha', symbol: 'OLD', keywords: ['NEWT'] },
      { ...TOKEN, tokenId: 'ton:b', name: 'Newt Farm', symbol: 'FARM' },
    ], [{ ...TOKEN, tokenId: 'ton:a', name: 'Alpha', symbol: 'NEWT', isPopular: false } as UserSwapToken]);

    expect(findIds(documents, 'newt')).toEqual(['ton:a', 'ton:b']);
  });

  it('takes the popularity and the price that only the swap list has, and the rest from the catalog', () => {
    const catalogToken = { ...TOKEN, amount: 5n, price: 1, totalValue: '5' };
    const unpricedToken = { ...catalogToken, tokenId: 'ton:unpriced', price: 0, priceUsd: 0, totalValue: '0' };
    const documents = buildTokenDocuments(lang, 'mainnet', { ton: { address: 'UQ' } }, [catalogToken, unpricedToken], [
      { ...catalogToken, name: 'Other', price: 3, priceUsd: 3, totalValue: '15', isPopular: true } as UserSwapToken,
      { ...unpricedToken, price: 3, priceUsd: 3, totalValue: '15', isPopular: false } as UserSwapToken,
    ]);

    expect(documents.map(({ payload }) => payload.kind === 'token' && payload.token)).toEqual([
      { ...catalogToken, isPopular: true },
      { ...unpricedToken, price: 3, priceUsd: 3, totalValue: '15' },
    ]);
  });

  it('leaves out the built-in tokens of the other network', () => {
    const tokens = [TON_USDT_MAINNET, TON_USDT_TESTNET, MYCOIN_MAINNET, MYCOIN_TESTNET] as unknown as UserToken[];
    const chains = { ton: { address: 'UQ' } };

    expect(getIds(buildTokenDocuments(lang, 'mainnet', chains, tokens)))
      .toEqual([TON_USDT_MAINNET.tokenId, MYCOIN_MAINNET.tokenId]);
    expect(getIds(buildTokenDocuments(lang, 'testnet', chains, tokens)))
      .toEqual([TON_USDT_TESTNET.tokenId, MYCOIN_TESTNET.tokenId]);
  });

  it.each(['mainnet', 'testnet'] as const)('keeps the stablecoins of every chain on the %s', (network) => {
    const chains = Object.fromEntries(getSupportedChains().map((chain) => [chain, { address: chain }]));
    const tokens = getSupportedChains().flatMap((chain) => {
      const { usdtTokenId, usdcTokenId } = getChainConfig(chain);

      return [usdtTokenId[network], usdcTokenId?.[network]]
        .filter(Boolean)
        .map((tokenId) => ({ ...TOKEN, tokenId, chain }));
    });

    expect(tokens.length).toBeGreaterThan(1);
    expect(getIds(buildTokenDocuments(lang, network, chains, tokens)).sort())
      .toEqual(tokens.map(({ tokenId }) => tokenId).sort());
  });

  it('leaves out the tokens of the chains the wallet lacks', () => {
    expect(buildTokenDocuments(lang, 'mainnet', { tron: { address: 'T' } }, [TOKEN])).toEqual([]);
  });
});

describe('buildFuturesMarketDocuments', () => {
  const BTC = makeSearchMarket('hyperliquid:hl:BTC', 'BTC', { displayName: 'Bitcoin', keywords: ['digital gold'] });
  const TSLA = makeSearchMarket('hyperliquid:xyz:TSLA', 'TSLA', { label: 'Stock' });
  const DELISTED = makeSearchMarket('hyperliquid:hl:OLD', 'OLD', { isDelisted: true });

  it('finds a market by its name, ticker, label and keyword', () => {
    const documents = buildFuturesMarketDocuments([BTC, TSLA]);

    expect(findIds(documents, 'bitcoin')).toEqual(['hyperliquid:hl:BTC']);
    expect(findIds(documents, 'btc')).toEqual(['hyperliquid:hl:BTC']);
    expect(findIds(documents, 'digital gold')).toEqual(['hyperliquid:hl:BTC']);
    expect(findIds(documents, 'stock')).toEqual(['hyperliquid:xyz:TSLA']);
  });

  it('leaves out a delisted market, unless the account holds a position in it', () => {
    expect(getIds(buildFuturesMarketDocuments([BTC, DELISTED]))).toEqual(['hyperliquid:hl:BTC']);

    const position = makePerpsPosition(DELISTED.id);
    expect(buildFuturesMarketDocuments([BTC, DELISTED], [position]).map(({ payload }) => payload)).toEqual([
      { kind: 'futuresMarket', asset: BTC, position: undefined },
      { kind: 'futuresMarket', asset: DELISTED, position },
    ]);
  });
});

function makePerpsPosition(assetId: string) {
  return { id: `position-${assetId}`, assetId } as ApiPerpsAccountPosition;
}
