import type { StoredDappConnection } from '../../../api/dappProtocols/storage';
import type { ApiPerpsAccountPosition, ApiWalletWithVersionInfo } from '../../../api/types';
import type { Account } from '../../../global/types';
import type { SearchResult } from '../types';

import { TON_USDT_MAINNET } from '../../../config';
import { SELF_UNIVERSAL_URLS } from '../../../util/deeplink/constants';
import {
  getBestMatch,
  getSectionKeys,
  getSectionResults,
  makeSearchChat,
  makeSearchMarket,
  makeSearchNft,
  makeSearchSite,
  makeSearchToken,
  searchLang as lang,
  searchSections,
} from '../../../../tests/helpers/search';
import {
  buildActionDocuments,
  buildAppDocuments,
  buildChatDocuments,
  buildCollectibleDocuments,
  buildFuturesMarketDocuments,
  buildRecentSearchDocuments,
  buildSettingDocuments,
  buildSiteDocuments,
  buildTokenDocuments,
  buildWalletDocuments,
} from './sources';

const ACCOUNT: Account = { title: 'My Wallet', type: 'mnemonic', byChain: { ton: { address: 'UQ-current' } } };
const DATE = 1_700_000_000_000;
const SECRET_PHRASE = 'abandon ability able about above absent absorb abstract absurd abuse access accident';

const MYWALLET_COIN = makeSearchToken('ton-mycoin', {
  name: 'My Wallet Coin',
  symbol: 'MY',
  amount: 842_000_000_000n,
  decimals: 9,
  price: 1.39,
  totalValue: '1170.38',
});
const CARD_NFT = makeSearchNft({
  address: 'EQ-card-999',
  name: 'My Wallet Card #999',
  collectionName: 'My Wallet Cards NFT',
  collectionAddress: 'EQ-cards',
});
const CARDS_APP = makeSearchSite('https://cards.mywallet.io', 'My Wallet Cards NFT', {
  description: 'Personalize your wallet interface',
});

// The data on the screen of the Figma state `Suggestions` (4019:51928), typed `wa`
const SUGGESTIONS_DOCUMENTS = [
  ...buildTokenDocuments(lang, 'mainnet', ACCOUNT.byChain, undefined, [
    MYWALLET_COIN,
    makeSearchToken('ton-walmart', { name: 'Walmart', symbol: 'WMTx', label: 'xStocks' }),
    makeSearchToken('ton-wct', { name: 'WalletConnect Token', symbol: 'WCT' }),
  ]),
  ...buildCollectibleDocuments({ [CARD_NFT.address]: CARD_NFT }),
  ...buildAppDocuments([
    makeSearchSite('https://poker.app', 'Poker', { description: 'Play poker with your wallet' }),
    CARDS_APP,
  ]),
  ...buildWalletDocuments([
    ['1-mainnet', { title: 'My Wallet 2', type: 'mnemonic', byChain: { ton: { address: 'UQ-2' } } }],
  ]),
  ...buildActionDocuments(lang, { isViewMode: false, isStakingDisabled: false, canBuyWithCard: true }),
  ...buildSettingDocuments(lang, {
    account: ACCOUNT,
    isViewMode: false,
    isMultichain: false,
    hasPassword: false,
    hasConnectedApps: false,
    hasHiddenNfts: false,
    walletVersions: [{ address: 'UQ-v4', balance: 0n, version: 'v4R2', lastTxId: 'tx' } as ApiWalletWithVersionInfo],
  }),
  ...buildRecentSearchDocuments([{ query: 'my wallet help center', date: DATE }]),
  ...buildSiteDocuments(['https://mywallet.io/air', 'https://help.mywallet.io/']),
];

// The data on the screen of the Figma state `Token Suggestion` (4019:52022), typed `my w`
const TOKEN_SUGGESTION_DOCUMENTS = [
  ...buildTokenDocuments(lang, 'mainnet', ACCOUNT.byChain, undefined, [MYWALLET_COIN]),
  ...buildCollectibleDocuments({ [CARD_NFT.address]: CARD_NFT }),
  ...buildAppDocuments([CARDS_APP]),
];

describe('buildSearchSections', () => {
  it('lays out the Figma `wa` state after the best match, with Ask Agent next to Search in Google as on iOS', () => {
    const sections = searchSections(SUGGESTIONS_DOCUMENTS, 'wa');

    expect(getSectionKeys(sections)).toEqual([
      'bestMatch',
      'tokens',
      'collectibles',
      'apps',
      'wallets',
      'actions',
      'recentSearches',
      'sites',
      'askAgent',
      'searchWeb',
    ]);
    expect(getBestMatch(sections)).toMatchObject({ kind: 'setting', entry: { id: 'wallet-versions' } });
    expect(getSectionResults(sections, 'actions')).toEqual([
      expect.objectContaining({ kind: 'action', entry: expect.objectContaining({ id: 'swap' }) }),
    ]);
  });

  it('lays out the Figma `my w` state with the held token as the best match', () => {
    const sections = searchSections(TOKEN_SUGGESTION_DOCUMENTS, 'my w');

    expect(getSectionKeys(sections)).toEqual(['bestMatch', 'collectibles', 'apps', 'askAgent', 'searchWeb']);
    expect(sections[0].results).toEqual([{ kind: 'token', token: MYWALLET_COIN }]);
    expect(getSectionResults(sections, 'collectibles').map(({ kind }) => kind)).toEqual(['nft', 'collection']);
  });

  it('makes trusted USDT the best match over a held look-alike, which no other result lifts above it', () => {
    const lookalike = makeSearchToken('ton-lookalike', { symbol: 'USDT', amount: 1_000_000n, totalValue: '1' });
    const trusted = makeSearchToken(TON_USDT_MAINNET.tokenId, { symbol: 'USDT' });
    // The generic order puts the collectible between them: below the held token and above the token without a balance
    const nft = makeSearchNft({ name: 'USDT' });
    const sections = searchSections([
      ...buildTokenDocuments(lang, 'mainnet', ACCOUNT.byChain, undefined, [lookalike, trusted]),
      ...buildCollectibleDocuments({ [nft.address]: nft }),
    ], 'usdt');

    expect(sections[0].results).toEqual([{ kind: 'token', token: trusted }]);
    expect(getSectionResults(sections, 'tokens')).toEqual([{ kind: 'token', token: lookalike }]);
  });

  it('makes the trusted USD₮ the best match of `usdt` over a held look-alike', () => {
    const lookalike = makeSearchToken('ton-lookalike', { symbol: 'USDT', amount: 1_000_000n, totalValue: '1' });
    const trusted = makeSearchToken(TON_USDT_MAINNET.tokenId, { symbol: TON_USDT_MAINNET.symbol });
    const documents = buildTokenDocuments(lang, 'mainnet', ACCOUNT.byChain, undefined, [lookalike, trusted]);

    expect(getBestMatch(searchSections(documents, 'usdt'))).toEqual({ kind: 'token', token: trusted });
  });

  it('leads Tokens and Stocks with a held token with a price that matches `usdt` as a word, as USDT0 does', () => {
    const tetherTokens = Array.from({ length: 10 }, (_, index) => makeSearchToken(`ton-tether-${index}`, {
      name: 'Tether USD',
      symbol: 'USDT',
      priceUsd: 1,
    }));
    const heldUsdtZero = makeSearchToken('ton-usdt0', {
      name: 'USDT0', symbol: 'USDT0', amount: 581_670_000n, decimals: 6, priceUsd: 1, totalValue: '581.5',
    });
    const sections = searchSections(
      buildTokenDocuments(lang, 'mainnet', ACCOUNT.byChain, undefined, [...tetherTokens, heldUsdtZero]),
      'usdt',
    );

    expect(sections[0].results).toEqual([{ kind: 'token', token: tetherTokens[0] }]);
    expect(getSectionResults(sections, 'tokens')[0]).toEqual({ kind: 'token', token: heldUsdtZero });
  });

  it('keeps a held token without a price behind the tokens that match the query more exactly', () => {
    const tetherToken = makeSearchToken('ton-tether', { name: 'Tether USD', symbol: 'USDT', priceUsd: 1 });
    const otherTetherToken = makeSearchToken('ton-tether-other', { name: 'Tether USD', symbol: 'USDT', priceUsd: 1 });
    const airdrop = makeSearchToken('ton-usdt0', {
      name: 'USDT0', symbol: 'USDT0', amount: 1_000_000n, decimals: 6, priceUsd: 0,
    });
    const sections = searchSections(
      buildTokenDocuments(lang, 'mainnet', ACCOUNT.byChain, undefined, [tetherToken, otherTetherToken, airdrop]),
      'usdt',
    );

    expect(getSectionResults(sections, 'tokens').at(-1)).toEqual({ kind: 'token', token: airdrop });
  });

  it('keeps a held token that matches only some words of the query behind the tokens that match them all', () => {
    const heldTether = makeSearchToken('ton-tether', {
      name: 'Tether USD', symbol: 'USDT', amount: 1_000_000n, decimals: 6, priceUsd: 1, totalValue: '1',
    });
    const usdCoins = Array.from({ length: 3 }, (_, index) => makeSearchToken(`ton-usd-coin-${index}`, {
      name: 'USD Coin',
      symbol: 'USDC',
      priceUsd: 1,
    }));
    const sections = searchSections(
      buildTokenDocuments(lang, 'mainnet', ACCOUNT.byChain, undefined, [heldTether, ...usdCoins]),
      'usd coin',
    );

    expect(sections[0].results).toEqual([{ kind: 'token', token: usdCoins[0] }]);
    expect(getSectionResults(sections, 'tokens').at(-1)).toEqual({ kind: 'token', token: heldTether });
  });

  it('keeps only Ask Agent and Search in Google for the Figma `tondfjnhdjsf` state', () => {
    const sections = searchSections(SUGGESTIONS_DOCUMENTS, 'tondfjnhdjsf');

    expect(sections).toEqual([
      { key: 'askAgent', results: [{ kind: 'askAgent', query: 'tondfjnhdjsf' }] },
      { key: 'searchWeb', results: [{ kind: 'searchWeb', query: 'tondfjnhdjsf' }] },
    ]);
  });

  it('makes Ask Agent the best match of a multiword query that no result covers', () => {
    const sections = searchSections(SUGGESTIONS_DOCUMENTS, 'Send 10 USDT to mom');

    expect(sections[0]).toEqual({ key: 'bestMatch', results: [{ kind: 'askAgent', query: 'Send 10 USDT to mom' }] });
    expect(getSectionKeys(sections)).not.toContain('askAgent');
    expect(getSectionKeys(sections)).toContain('actions');
    expect(getSectionKeys(sections).at(-1)).toBe('searchWeb');
  });

  it('makes Ask Agent the best match of a multiword query without hits', () => {
    expect(getSectionKeys(searchSections([], 'what is new'))).toEqual(['bestMatch', 'searchWeb']);
  });

  it.each([
    ['a secret phrase', SECRET_PHRASE],
    ['its first 6 words', SECRET_PHRASE.split(' ').slice(0, 6).join(' ')],
  ])('offers neither Ask Agent nor Search in Google for %s', (_, query) => {
    const results = searchSections(SUGGESTIONS_DOCUMENTS, query).flatMap((section) => section.results);

    expect(results).not.toContainEqual(expect.objectContaining({ kind: 'askAgent' }));
    expect(results).not.toContainEqual(expect.objectContaining({ kind: 'searchWeb' }));
  });

  it('removes the best match from its section and limits a section to 9 results', () => {
    const urls = Array.from({ length: 12 }, (_, index) => `https://site${index}.com`);
    const sections = searchSections(buildSiteDocuments(urls), 'site');
    const bestMatch = sections[0].results[0];
    const siteResults = getSectionResults(sections, 'sites');

    expect(bestMatch).toMatchObject({ kind: 'site', url: 'https://site0.com' });
    expect(siteResults).toHaveLength(9);
    expect(siteResults).not.toContain(bestMatch);
  });

  it('keeps Recent Searches when the best match is a site', () => {
    const sections = searchSections([
      ...buildSiteDocuments(['https://example.com']),
      ...buildRecentSearchDocuments([{ query: 'example query', date: DATE }, { query: 'example two', date: DATE }]),
    ], 'exam');

    expect(getBestMatch(sections)).toMatchObject({ kind: 'site', url: 'https://example.com' });
    expect(getSectionKeys(sections)).toEqual(['bestMatch', 'recentSearches', 'askAgent', 'searchWeb']);
  });

  it('shows nothing for an empty query', () => {
    expect(searchSections(SUGGESTIONS_DOCUMENTS, '  ')).toEqual([]);
  });

  it('shows the chats the Agent found first, in its order, and makes the chat named by the query a best match', () => {
    const chatDocuments = buildChatDocuments(lang, [
      makeSearchChat('brief', 'Market Brief'),
      makeSearchChat('review', 'Portfolio Review'),
    ]);
    const chats = chatDocuments.map(({ payload }) => payload);
    const documents = [...TOKEN_SUGGESTION_DOCUMENTS, ...chatDocuments];

    const reviewSections = searchSections(documents, 'portfolio review', { chats });
    expect(reviewSections[0]).toEqual({ key: 'bestMatch', results: [chats[1]] });
    expect(getSectionResults(reviewSections, 'chats')).toEqual([chats[0]]);

    const tokenSections = searchSections(documents, 'my w', { chats });
    expect(getSectionKeys(tokenSections).slice(0, 3)).toEqual(['bestMatch', 'chats', 'collectibles']);
    expect(getSectionResults(tokenSections, 'chats')).toEqual(chats);
  });
});

describe('buildSearchSections with Futures markets', () => {
  const BTC_MARKET = makeSearchMarket('hyperliquid:hl:BTC', 'BTC', { displayName: 'Bitcoin' });
  const ETH_MARKET = makeSearchMarket('hyperliquid:hl:ETH', 'ETH', { displayName: 'Ethereum' });

  it('lists a market after Apps and before Wallets', () => {
    const sections = searchSections([
      ...buildFuturesMarketDocuments([BTC_MARKET]),
      ...buildTokenDocuments(lang, 'mainnet', ACCOUNT.byChain, undefined, [
        makeSearchToken('ton-btc', { symbol: 'BTC' }),
      ]),
      ...buildAppDocuments([makeSearchSite('https://btc.app', 'BTC App')]),
      ...buildWalletDocuments([
        ['1-mainnet', { title: 'My BTC', type: 'mnemonic', byChain: { ton: { address: 'UQ' } } }],
      ]),
    ], 'btc');

    expect(getSectionKeys(sections)).toEqual(['bestMatch', 'apps', 'futures', 'wallets', 'askAgent', 'searchWeb']);
    expect(getSectionResults(sections, 'futures')).toEqual([{ kind: 'futuresMarket', asset: BTC_MARKET }]);
  });

  it('ranks a market with a position above an equally relevant one without', () => {
    const position = { id: 'position', assetId: ETH_MARKET.id } as ApiPerpsAccountPosition;
    const markets = [BTC_MARKET, ETH_MARKET].map((asset) => ({ ...asset, keywords: ['crypto'] }));
    const sections = searchSections(buildFuturesMarketDocuments(markets, [position]), 'crypto');

    expect(sections[0].results).toEqual([{ kind: 'futuresMarket', asset: markets[1], position }]);
    expect(getSectionResults(sections, 'futures')).toEqual([{ kind: 'futuresMarket', asset: markets[0] }]);
  });
});

describe('buildSearchSections for a link', () => {
  const STON_APP = makeSearchSite('https://app.ston.fi', 'STON.fi', { description: 'Swap on STON.fi' });
  const LINK_DOCUMENTS = [
    ...buildTokenDocuments(lang, 'mainnet', ACCOUNT.byChain, undefined, [
      makeSearchToken('ton-ston', { name: 'STON', symbol: 'STON' }),
    ]),
    ...buildAppDocuments([STON_APP]),
    ...buildSiteDocuments(['https://app.ston.fi/swap', 'https://fragment.com/numbers']),
    ...buildRecentSearchDocuments([{ query: 'app.ston.fi', date: DATE }]),
  ];
  const SELF_HOST = SELF_UNIVERSAL_URLS[0].replace('https://', '');

  it('keeps only the app that opens the typed address and makes it the best match', () => {
    const sections = searchSections(LINK_DOCUMENTS, 'app.ston.fi');

    expect(getSectionKeys(sections)).toEqual(['bestMatch', 'askAgent', 'searchWeb']);
    expect(getBestMatch(sections)).toMatchObject({ kind: 'app', url: 'https://app.ston.fi/' });
  });

  it('makes Open Website the best match when no app or site opens the same page', () => {
    const query = 'https://fragment.com';

    expect(searchSections(LINK_DOCUMENTS, query)).toEqual([
      { key: 'bestMatch', results: [{ kind: 'openWebsite', url: 'https://fragment.com/', title: query }] },
      { key: 'askAgent', results: [{ kind: 'askAgent', query }] },
      { key: 'searchWeb', results: [{ kind: 'searchWeb', query }] },
    ]);
  });

  it('offers no row that sends a link made of a part of a secret phrase', () => {
    const words = SECRET_PHRASE.split(' ').slice(0, 6);

    expect(searchSections(LINK_DOCUMENTS, `${words.join('.')}.com`)).toEqual([]);
    expect(searchSections(LINK_DOCUMENTS, `${SECRET_PHRASE.replaceAll(' ', '.')}.com`)).toEqual([]);
    expect(searchSections(LINK_DOCUMENTS, `example.com/?q=${words.join('%2C')}`)).toEqual([]);
  });

  it('opens a link of an explorer to a transaction, whose hash looks like a private key', () => {
    const query = `https://etherscan.io/tx/0x${'a1'.repeat(32)}`;

    expect(searchSections(LINK_DOCUMENTS, query)[0]).toEqual({
      key: 'bestMatch', results: [{ kind: 'openWebsite', url: query, title: query }],
    });
  });

  it('makes Open in App the best match of a deeplink of the app and drops the other results and Google', () => {
    const deeplink = `${SELF_HOST}/receive`;

    expect(searchSections(LINK_DOCUMENTS, deeplink)).toEqual([
      { key: 'bestMatch', results: [{ kind: 'openInApp', url: `${SELF_UNIVERSAL_URLS[0]}/receive` }] },
      { key: 'askAgent', results: [{ kind: 'askAgent', query: deeplink }] },
    ]);
  });

  it('opens an app with several links at the one typed, and only at a page that one of them names', () => {
    const documents = buildAppDocuments(
      [makeSearchSite('https://example.org/', 'Example')],
      [{ url: 'https://www.example.org', name: 'Example' } as StoredDappConnection],
    );

    expect(getBestMatch(searchSections(documents, 'www.example.org')))
      .toMatchObject({ kind: 'app', url: 'https://www.example.org/' });
    expect(getBestMatch(searchSections(documents, 'example.org/about'))?.kind).toBe('openWebsite');
  });

  it('puts an app before a visited site of the same page, however long the link is', () => {
    const url = 'https://a-long-host.example/catalogue';
    const documents = [...buildSiteDocuments([url]), ...buildAppDocuments([makeSearchSite(url, 'Example')])];
    const sections = searchSections(documents, url);

    expect(getBestMatch(sections)?.kind).toBe('app');
    expect(getSectionResults(sections, 'sites')).toHaveLength(1);
  });

  it('shows neither the chats nor the items that other searches found', () => {
    const chats: SearchResult[] = [{ kind: 'chat', item: makeSearchChat('1', 'Fragment') }];

    expect(getSectionKeys(searchSections(LINK_DOCUMENTS, 'https://fragment.com', { chats })))
      .toEqual(['bestMatch', 'askAgent', 'searchWeb']);
  });
});
