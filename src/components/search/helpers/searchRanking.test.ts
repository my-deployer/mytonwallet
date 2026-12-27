/** The scenarios of `docs/features/home/search-ranking.md`, by their keys */
import type { StoredDappConnection } from '../../../api/dappProtocols/storage';
import type { ApiPerpsAccountPosition } from '../../../api/types';
import type { Account, GlobalState, SearchOrigin, UserSwapToken, UserToken } from '../../../global/types';

import { SOLANA, TON_USDT_MAINNET, TONCOIN, TRC20_USDT_MAINNET } from '../../../config';
import { INITIAL_STATE } from '../../../global/initialState';
import { addSearchSelection } from '../../../global/reducers';
import { getChainConfig } from '../../../util/chain';
import { DAY, HOUR } from '../../../util/dateFormat';
import {
  buildSearchTokens,
  getBestMatch,
  getBestMatchName,
  getSectionKeys,
  getSectionNames,
  getSectionResults,
  makeSearchChat,
  makeSearchMarket,
  makeSearchNft,
  makeSearchSite,
  makeSearchToken as makeToken,
  SEARCH_NOW as NOW,
  searchLang as lang,
  searchSections as search,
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

const NATIVE_TON = makeToken(TONCOIN.tokenId, { name: 'Toncoin', symbol: 'TON' });
const NATIVE_ETH = makeToken('ethereum:native', { name: 'Ethereum', symbol: 'ETH', chain: 'ethereum' });
const BTC_MARKET = makeSearchMarket('hyperliquid:hl:BTC', 'BTC', { displayName: 'Bitcoin' });
const BTC_TOKEN = makeToken('bitcoin:native', { name: 'Bitcoin', symbol: 'BTC', chain: 'bitcoin' });
const WRAPPED_BTC = makeToken('ethereum:wbtc', { name: 'Wrapped BTC', symbol: 'WBTC', chain: 'ethereum' });
const SETTINGS = buildSettingDocuments(lang, {
  isViewMode: false, isMultichain: false, hasPassword: false, hasConnectedApps: false, hasHiddenNfts: false,
});
const ACTIONS = buildActionDocuments(lang, { isViewMode: false, isStakingDisabled: false, canBuyWithCard: true });

const HELD: Partial<UserSwapToken> = { amount: 1n, totalValue: '1' };

function makeAccount(title: string, type: Account['type'] = 'mnemonic', domain?: string): Account {
  return { title, type, byChain: { ton: { address: `UQ-${title}`, domain } } };
}

describe('home.search.identity', () => {
  it('connected-catalogue-app: one connected app of a catalogue entry and a connection', () => {
    const documents = buildAppDocuments(
      [makeSearchSite('https://example.org/', 'Example')],
      [{ url: 'https://www.example.org', name: 'Example' } as StoredDappConnection],
    );

    expect(documents.map(({ id, payload }) => [id, payload])).toEqual([
      ['example.org', expect.objectContaining({ url: 'https://example.org/', isConnected: true })],
    ]);
  });

  it('distinct-bots: a result for each Telegram bot, and one for each spelling of its name', () => {
    const documents = buildAppDocuments([
      makeSearchSite('https://t.me/Alpha_Bot', 'Bot Alpha'),
      makeSearchSite('https://telegram.me/alpha_bot/app', 'Bot Alpha'),
      makeSearchSite('https://t.me/beta_bot', 'Bot Beta'),
    ]);

    const sections = search(documents, 'bot');
    expect([getBestMatchName(sections), ...getSectionNames(sections, 'apps')]).toEqual(['Bot Alpha', 'Bot Beta']);
    expect(documents.map(({ id }) => id)).toEqual(['t.me/alpha_bot', 't.me/beta_bot']);
  });

  it('opens the first connected link by its text without a catalogue one, and finds the app by all its names', () => {
    const documents = buildAppDocuments(undefined, [
      { url: 'https://www.dex.example/b', name: 'Exchange' },
      { url: 'https://dex.example/a', name: 'Dex' },
    ] as StoredDappConnection[]);

    expect(documents).toHaveLength(1);
    expect(getBestMatch(search(documents, 'exchange'))).toMatchObject({ kind: 'app', url: 'https://dex.example/a' });
  });

  it('identifies a page by its full link, with the scheme, the host, the port and an empty path normalised', () => {
    const documents = buildSiteDocuments([
      'https://example.org', 'HTTPS://Example.org:443/', 'https://example.org/Path?Q=1#Top', 'https://example.org/path',
    ]);

    expect(documents.map(({ id }) => id)).toEqual([
      'https://example.org/', 'https://example.org/Path?Q=1#Top', 'https://example.org/path',
    ]);
  });
});

describe('home.search.matching', () => {
  it('cyrillic-name: `тон` finds the native coin named Toncoin', () => {
    expect(getBestMatchName(search(buildSearchTokens(NATIVE_TON), 'тон'))).toBe(NATIVE_TON.tokenId);
  });

  it.each(['щука', 'shchuka'])('equal-spellings: the larger balance wins for `%s`', (query) => {
    const cyrillic = makeToken('ton:cyrillic', { name: 'Щука', symbol: 'A', amount: 1n, totalValue: '5' });
    const latin = makeToken('ton:latin', { name: 'Shchuka', symbol: 'B', amount: 1n, totalValue: '7' });

    expect(getBestMatchName(search(buildSearchTokens(cyrillic, latin), query))).toBe('ton:latin');
    expect(getBestMatchName(search(buildSearchTokens({ ...cyrillic, totalValue: '9' }, latin), query)))
      .toBe('ton:cyrillic');
  });

  it('tether-ticker: `usdt` finds a token by the ticker `USD₮` alone', () => {
    expect(getBestMatchName(search(buildSearchTokens(makeToken('ton:x', { name: 'Dollar', symbol: 'USD₮' })), 'usdt')))
      .toBe('ton:x');
  });

  it('single-edit and transposed-letters: `bitcon` finds Bitcoin, and `bitocin` does not', () => {
    const documents = buildSearchTokens(makeToken('bitcoin:native', { symbol: 'BTC', name: 'Bitcoin' }));

    expect(getBestMatchName(search(documents, 'bitcon'))).toBe('bitcoin:native');
    expect(getSectionKeys(search(documents, 'bitocin'))).toEqual(['askAgent', 'searchWeb']);
  });

  it.each(['frag', 'фраг'])('lists a catalogue app that is not connected for `%s`', (query) => {
    const documents = buildAppDocuments([makeSearchSite('https://fragment.com', 'Fragment')]);

    expect(getBestMatchName(search(documents, query))).toBe('Fragment');
  });

  it('finds a saved wallet by the words of its domain and by a fragment of its address from 4 characters', () => {
    const documents = buildWalletDocuments([
      ['0-mainnet', { ...makeAccount('Main'), byChain: { ton: { address: 'UQBnLc7bHRVz', domain: 'alice.ton' } } }],
    ]);

    expect(getBestMatchName(search(documents, 'ali'))).toBe('Main');
    expect(getBestMatchName(search(documents, 'nLc7'))).toBe('Main');
    expect(getBestMatchName(search(documents, 'nLc'))).toBeUndefined();
  });
});

describe('home.search.query-words', () => {
  it('one-word: `курс грам` lists Gram by its second word', () => {
    const sections = search(buildSearchTokens(makeToken('ton:gram', { name: 'Gram', symbol: 'GRM' })), 'курс грам');

    expect(getBestMatch(sections)?.kind).toBe('askAgent');
    expect(getSectionNames(sections, 'tokens')).toEqual(['ton:gram']);
  });

  it('question-words: `what is toncoin` lists the coin that only one word matches', () => {
    expect(getSectionNames(search(buildSearchTokens(NATIVE_TON), 'what is toncoin'), 'tokens'))
      .toEqual([NATIVE_TON.tokenId]);
  });

  it('admits nothing by a stop word alone in a query of several words', () => {
    const documents = buildSearchTokens(makeToken('ton:is', { name: 'This Is Coin', symbol: 'TIC' }));

    expect(getSectionKeys(search(documents, 'what is gram'))).toEqual(['bestMatch', 'searchWeb']);
    expect(getBestMatchName(search(documents, 'is'))).toBe('ton:is');
  });
});

describe('home.search.long-query', () => {
  const NAME = 'MyLongTermInvestmentWallet';

  it.each(['mnemonic', 'view'] as const)('saved-wallet-name-prefix: 24 characters of a %s wallet name', (type) => {
    const documents = [
      ...buildWalletDocuments([['0-mainnet', makeAccount(NAME, type)]]),
      ...buildSearchTokens(makeToken('ton:long', { name: NAME })),
      ...buildAppDocuments([makeSearchSite('https://a.example', NAME)]),
    ];
    const sections = search(documents, NAME.slice(0, 24));

    expect(getBestMatchName(sections)).toBe(NAME);
    expect(getSectionKeys(sections)).toEqual(['bestMatch', 'askAgent', 'searchWeb']);
  });

  it('shows neither an interior fragment of a wallet name nor the results of the other searches', () => {
    const [chat] = buildChatDocuments(lang, [makeSearchChat('1', NAME)]);
    const documents = [...buildWalletDocuments([['0-mainnet', makeAccount(`Our${NAME}`)]]), chat];

    expect(getSectionKeys(search(documents, NAME, { chats: [chat.payload] }))).toEqual(['askAgent', 'searchWeb']);
  });
});

describe('home.search.token-order', () => {
  const USDC_ETHEREUM = getChainConfig('ethereum').usdcTokenId!.mainnet!;

  it('stablecoin-lookalike: trusted USDT variants in the chain order before a held look-alike', () => {
    const documents = buildSearchTokens(
      makeToken('ton:lookalike', { symbol: 'USDT', priceUsd: 0, ...HELD }),
      makeToken(TRC20_USDT_MAINNET.tokenId, { symbol: 'USDT', chain: 'tron' }),
      makeToken(TON_USDT_MAINNET.tokenId, { symbol: 'USDT' }),
    );
    const sections = search(documents, 'usdt');

    expect([getBestMatchName(sections), ...getSectionNames(sections, 'tokens')])
      .toEqual([TON_USDT_MAINNET.tokenId, TRC20_USDT_MAINNET.tokenId, 'ton:lookalike']);
  });

  it('stablecoin-lookalike: `us` puts trusted USDT and USDC before equally matching tokens', () => {
    const documents = buildSearchTokens(
      makeToken('ton:usual', { name: 'Usual', symbol: 'USUAL', isPopular: true }),
      makeToken(TON_USDT_MAINNET.tokenId, { name: 'Tether USD', symbol: 'USDT' }),
      makeToken(USDC_ETHEREUM, { name: 'USD Coin', symbol: 'USDC', chain: 'ethereum' }),
    );
    const sections = search(documents, 'us');

    expect([getBestMatchName(sections), ...getSectionNames(sections, 'tokens')])
      .toEqual([USDC_ETHEREUM, TON_USDT_MAINNET.tokenId, 'ton:usual']);
  });

  it('native-lookalike: `ton` and `eth` put the native coins above held look-alikes', () => {
    const documents = buildSearchTokens(
      makeToken('ethereum:fake-ton', { name: 'Toncoin', symbol: 'TON', chain: 'ethereum', ...HELD }),
      NATIVE_TON,
      makeToken('ton:fake-eth', { name: 'Ethereum', symbol: 'ETH', ...HELD }),
      NATIVE_ETH,
    );

    expect(getBestMatchName(search(documents, 'ton'))).toBe(NATIVE_TON.tokenId);
    expect(getBestMatchName(search(documents, 'eth'))).toBe(NATIVE_ETH.tokenId);
  });

  it('native-chain-order: `eth` follows the display order of the chains, even with ETH on Arbitrum alone', () => {
    const findEth = (arbitrumOverrides?: Partial<UserSwapToken>) => {
      const sections = search(buildSearchTokens(
        ...['arbitrum', 'optimism', 'base'].map((chain) => makeToken(`${chain}:native`, {
          name: 'Ethereum', symbol: 'ETH', chain, ...(chain === 'arbitrum' && arbitrumOverrides),
        })),
        NATIVE_ETH,
      ), 'eth');

      return [getBestMatchName(sections), ...getSectionNames(sections, 'tokens')];
    };

    expect(findEth()).toEqual([NATIVE_ETH.tokenId, 'base:native', 'arbitrum:native', 'optimism:native']);
    // Held tokens lead the section
    expect(findEth(HELD)).toEqual([NATIVE_ETH.tokenId, 'arbitrum:native', 'base:native', 'optimism:native']);
  });

  it('chain-name: the name of a network finds its coin before the stablecoins labelled with it', () => {
    const usdcSolana = getChainConfig('solana').usdcTokenId!.mainnet!;
    const documents = buildSearchTokens(
      makeToken(usdcSolana, {
        name: 'USD Coin', symbol: 'USDC', label: 'Solana', chain: 'solana', isPopular: true, ...HELD,
      }),
      makeToken(TON_USDT_MAINNET.tokenId, {
        name: 'Tether USD', symbol: 'USD₮', label: 'TON', isPopular: true, ...HELD,
      }),
      makeToken(SOLANA.tokenId, { name: 'Solana', symbol: 'SOL', chain: 'solana' }),
      makeToken(TONCOIN.tokenId, { name: 'Gram', symbol: 'GRAM' }),
      makeToken('arbitrum:native', { name: 'Ethereum', symbol: 'ETH', chain: 'arbitrum' }),
      makeToken('arbitrum:arb', { name: 'Arbitrum', symbol: 'ARB', chain: 'arbitrum', ...HELD }),
    );

    expect(getBestMatchName(search(documents, 'solana'))).toBe(SOLANA.tokenId);
    expect(getBestMatchName(search(documents, 'ton'))).toBe(TONCOIN.tokenId);
    expect(getBestMatchName(search(documents, 'arbitrum'))).toBe('arbitrum:native');
    expect(getBestMatchName(search(documents, 'usd'))).toBe(usdcSolana);
    expect(getBestMatchName(search(documents, 'usdt ton'))).toBe(TON_USDT_MAINNET.tokenId);
  });

  it('native-lookalike: `Base` orders the coin labelled Base, an exact name, a prefix and a substring', () => {
    const sections = search(buildSearchTokens(
      makeToken('robinhood:coin', { name: 'Coinbase', symbol: 'COIN', chain: 'robinhood' }),
      makeToken('ethereum:based', { name: 'Based one', symbol: 'BASED1', chain: 'ethereum' }),
      makeToken('ethereum:exact', { name: 'Base', symbol: 'BS', chain: 'ethereum' }),
      makeToken('base:native', { name: 'Ethereum', symbol: 'ETH', chain: 'base', label: 'Base' }),
    ), 'Base');

    expect([getBestMatchName(sections), ...getSectionNames(sections, 'tokens')])
      .toEqual(['base:native', 'ethereum:exact', 'ethereum:based', 'robinhood:coin']);
  });
});

describe('home.search.origin-section', () => {
  const APPE_APP = buildAppDocuments([makeSearchSite('https://appe.example', 'Appetite')]);

  it('explore-tie: the app is the best match from Explore, and the setting from Home', () => {
    expect(getBestMatchName(search([...SETTINGS, ...APPE_APP], 'appe', { origin: 'apps' }))).toBe('Appetite');
    expect(getBestMatchName(search([...SETTINGS, ...APPE_APP], 'appe'))).toBe('appearance');
  });

  it('stronger-match: an exact name beats the app of Explore that only starts with it', () => {
    const documents = [
      ...SETTINGS, ...buildAppDocuments([makeSearchSite('https://guide.example', 'Appearance Guide')]),
    ];

    expect(getBestMatchName(search(documents, 'Appearance', { origin: 'apps' }))).toBe('appearance');
  });

  it('origin-group-first: the BTC market from Futures goes above Wrapped BTC', () => {
    const documents = [...buildSearchTokens(BTC_TOKEN, WRAPPED_BTC), ...buildFuturesMarketDocuments([BTC_MARKET])];
    const sections = search(documents, 'btc', { origin: 'futures' });

    expect(getBestMatchName(sections)).toBe(BTC_TOKEN.tokenId);
    expect(getSectionKeys(sections)).toEqual(['bestMatch', 'futures', 'tokens', 'askAgent', 'searchWeb']);
    expect(getSectionKeys(search(documents, 'btc')))
      .toEqual(['bestMatch', 'tokens', 'futures', 'askAgent', 'searchWeb']);
  });

  it('leaves the order alone once the best match empties the section of the origin', () => {
    const documents = [...buildSearchTokens(makeToken('ton:appe', { name: 'Appecoin' })), ...SETTINGS, ...APPE_APP];

    expect(getSectionKeys(search(documents, 'appe', { origin: 'apps' })))
      .toEqual(['bestMatch', 'tokens', 'settings', 'askAgent', 'searchWeb']);
  });
});

describe('home.search.result-order', () => {
  it('orders equally matching results by their type', () => {
    const nft = makeSearchNft({ name: 'Zeta', collectionName: 'Zeta', collectionAddress: 'EQ-zeta' });
    const position = { id: 'position', assetId: 'hyperliquid:hl:ZH' } as ApiPerpsAccountPosition;
    const sources = [
      ['connected app', buildAppDocuments(undefined, [
        { url: 'https://connected.example', name: 'Zeta' } as StoredDappConnection,
      ])],
      ['held token', buildSearchTokens(makeToken('ton:held', { name: 'Zeta', ...HELD }))],
      ['tracked token', buildSearchTokens(makeToken('ton:tracked', { name: 'Zeta' }))],
      ['collectible', buildCollectibleDocuments({ [nft.address]: nft }).slice(0, 1)],
      ['collection', buildCollectibleDocuments({ [nft.address]: nft }).slice(1)],
      ['own wallet', buildWalletDocuments([['0-mainnet', makeAccount('Zeta')]])],
      ['view wallet', buildWalletDocuments([['1-mainnet', makeAccount('Zeta', 'view')]])],
      ['chat', buildChatDocuments(lang, [makeSearchChat('1', 'Zeta')])],
      ['recently opened token', buildSearchTokens(makeToken('ton:recent', { name: 'Zeta' }))],
      ['popular token', buildSearchTokens(makeToken('ton:popular', { name: 'Zeta', isPopular: true }))],
      ['catalogue app', buildAppDocuments([makeSearchSite('https://catalogue.example', 'Zeta')])],
      ['visited site', buildSiteDocuments(['https://site.example'], undefined, [
        makeSearchSite('https://site.example', 'Zeta'),
      ])],
      ['recent search', buildRecentSearchDocuments([{ query: 'Zeta', date: NOW }])],
      ['other token', buildSearchTokens(makeToken('ton:other', { name: 'Zeta' }))],
      ['market with a position', buildFuturesMarketDocuments(
        [makeSearchMarket('hyperliquid:hl:ZH', 'ZH', { displayName: 'Zeta' })], [position],
      )],
      ['market', buildFuturesMarketDocuments([makeSearchMarket('hyperliquid:hl:Z', 'Z', { displayName: 'Zeta' })])],
      ['held token without a price', buildSearchTokens(
        makeToken('ton:zeta-copy', { name: 'Zeta', amount: 1n, priceUsd: 0 }),
      )],
      ['token without a price', buildSearchTokens(makeToken('ton:unpriced', { name: 'Zeta', priceUsd: 0 }))],
    ] as const;
    const context = { trackedTokenIds: ['ton:tracked'], selections: { 'token:ton:recent': [NOW - DAY] } };

    const order: string[] = [];
    let remaining = [...sources].reverse();
    while (remaining.length) {
      const bestMatch = getBestMatch(search(remaining.flatMap(([, documents]) => documents), 'zeta', context));
      const source = remaining.find(([, documents]) => documents.some(({ payload }) => payload === bestMatch))!;
      order.push(source[0]);
      remaining = remaining.filter((item) => item !== source);
    }

    expect(order).toEqual(sources.map(([name]) => name));
  });

  it('setting-prefix: Appearance outranks a catalogue app and a popular token for `appe`', () => {
    const documents = [
      ...buildAppDocuments([makeSearchSite('https://appe.example', 'Appetite')]),
      ...buildSearchTokens(makeToken('ton:appe', { name: 'Appecoin', isPopular: true })),
      ...SETTINGS,
    ];

    expect(getBestMatchName(search(documents, 'appe'))).toBe('appearance');
  });

  it('personal-before-setting: a connected app or a held token outranks a setting', () => {
    const connectedApp = buildAppDocuments(undefined, [
      { url: 'https://appe.example', name: 'Appetite' } as StoredDappConnection,
    ]);
    const heldToken = buildSearchTokens(makeToken('ton:appe', { name: 'Appecoin', ...HELD }));

    expect(getBestMatchName(search([...SETTINGS, ...connectedApp], 'appe'))).toBe('Appetite');
    expect(getBestMatchName(search([...SETTINGS, ...heldToken], 'appe'))).toBe('ton:appe');
  });

  it('unpriced-copy: a popular token precedes a token held without a price', () => {
    const documents = buildSearchTokens(
      makeToken('ton:copy', { name: 'Alpha', ...HELD, priceUsd: 0 }),
      makeToken('ton:popular', { name: 'Alpha', isPopular: true }),
    );

    expect(getBestMatchName(search(documents, 'alpha'))).toBe('ton:popular');
  });

  it.each<[string, Partial<UserSwapToken>, string[]]>([
    ['popular', { isPopular: true }, []],
    ['added by the user', {}, ['ton:own']],
  ])('takes a %s token for held even without a price', (_, overrides, trackedTokenIds) => {
    const documents = buildSearchTokens(
      makeToken('ton:added', { name: 'Alpha' }),
      makeToken('ton:own', { name: 'Alpha', amount: 1n, priceUsd: 0, ...overrides }),
    );
    const context = { trackedTokenIds: ['ton:added', ...trackedTokenIds] };

    expect(getBestMatchName(search(documents, 'alpha', context))).toBe('ton:own');
  });

  it('recent-chat-priority: a matching chat outranks actions, settings and popular tokens', () => {
    const documents = [
      ...ACTIONS,
      ...SETTINGS,
      ...buildSearchTokens(makeToken('ton:send', { name: 'Send', isPopular: true })),
      ...buildChatDocuments(lang, [makeSearchChat('1', 'Send')]),
    ];

    expect(getBestMatch(search(documents, 'send'))?.kind).toBe('chat');
  });

  it('recent-token-priority: a token opened from the search precedes a popular one', () => {
    const documents = buildSearchTokens(
      makeToken('ton:popular', { name: 'Alpha', isPopular: true }), makeToken('ton:opened', { name: 'Alpha' }),
    );

    expect(getBestMatchName(search(documents, 'alpha'))).toBe('ton:popular');
    expect(getBestMatchName(search(documents, 'alpha', { selections: { 'token:ton:opened': [NOW - DAY] } })))
      .toBe('ton:opened');
  });

  it('selection-history: more selections first, then the later one', () => {
    const documents = buildSearchTokens(...['c', 'b', 'a'].map((id) => makeToken(`ton:${id}`, { name: 'Alpha' })));
    const sections = search(documents, 'alpha', {
      selections: {
        'token:ton:a': [NOW - 3 * DAY, NOW - HOUR],
        'token:ton:b': [NOW - 3 * DAY, NOW - DAY],
        'token:ton:c': [NOW - HOUR / 2],
      },
    });

    expect([getBestMatchName(sections), ...getSectionNames(sections, 'tokens')]).toEqual(['ton:a', 'ton:b', 'ton:c']);
  });

  it('selection-expiry: exactly 30 days after its last selection a token loses to a popular one', () => {
    const documents = buildSearchTokens(
      makeToken('ton:a', { name: 'Alpha' }), makeToken('ton:popular', { name: 'Alpha', isPopular: true }),
    );

    expect(getBestMatchName(search(documents, 'alpha', { selections: { 'token:ton:a': [NOW - 30 * DAY + 1] } })))
      .toBe('ton:a');
    expect(getBestMatchName(search(documents, 'alpha', { selections: { 'token:ton:a': [NOW - 30 * DAY] } })))
      .toBe('ton:popular');
  });

  it('selection-limit: 100 later selections of other results push a token out of the history', () => {
    const documents = buildSearchTokens(
      makeToken('ton:a', { name: 'Alpha' }), makeToken('ton:b', { name: 'Alpha', isPopular: true }),
    );
    let global: GlobalState = {
      ...INITIAL_STATE,
      currentAccountId: '0-mainnet',
      accounts: { byId: { '0-mainnet': makeAccount('Main') } },
      byAccountId: { '0-mainnet': {} },
    };
    const getBestToken = () => getBestMatchName(search(documents, 'alpha', {
      selections: global.byAccountId['0-mainnet'].searchSelections,
    }));

    global = addSearchSelection(global, 'token:ton:a', NOW - DAY);
    for (let i = 0; i < 99; i++) global = addSearchSelection(global, `token:ton:other-${i}`, NOW - HOUR + i);
    expect(getBestToken()).toBe('ton:a');

    global = addSearchSelection(global, 'token:ton:other-99', NOW - 1);
    expect(getBestToken()).toBe('ton:b');
  });

  it('compares the balance, then the trust, then the id', () => {
    const documents = buildSearchTokens(
      makeToken('ton:unknown', { name: 'Alpha', priceUsd: 0 }),
      makeToken('ton:b-priced', { name: 'Alpha', priceUsd: 1 }),
      makeToken('ton:a-priced', { name: 'Alpha', priceUsd: 1 }),
      makeToken('ton:poor', { name: 'Alpha', amount: 1n, totalValue: '1' }),
      makeToken('ton:rich', { name: 'Alpha', amount: 1n, totalValue: '20' }),
    );
    const sections = search(documents, 'alpha');

    expect([getBestMatchName(sections), ...getSectionNames(sections, 'tokens')])
      .toEqual(['ton:rich', 'ton:poor', 'ton:a-priced', 'ton:b-priced', 'ton:unknown']);
  });
});

describe('home.search.catalogue', () => {
  it('exact-amat: the exact ticker beats an Apple listing with a weaker match', () => {
    const documents = buildSearchTokens(
      makeToken('ton:aapl', { name: 'Apple', symbol: 'AAPL', label: 'AMAT Holders', isPopular: true }),
      makeToken('solana:amat', { name: 'Applied Materials', symbol: 'AMAT', chain: 'solana' }),
    );

    expect(getBestMatchName(search(documents, 'AMAT'))).toBe('solana:amat');
  });

  it('gives each issuer and the futures market of an asset a row of their own', () => {
    const sections = search([
      ...buildSearchTokens(
        makeToken('ethereum:gold-a', { name: 'Gold', symbol: 'GOLD', label: 'Robinhood', chain: 'ethereum' }),
        makeToken('solana:gold-b', { name: 'Gold', symbol: 'GOLD', label: 'xStocks', chain: 'solana' }),
      ),
      ...buildFuturesMarketDocuments([makeSearchMarket('hyperliquid:xyz:GOLD', 'GOLD', { displayName: 'Gold' })]),
    ], 'gold');

    expect([getBestMatchName(sections), ...getSectionNames(sections, 'tokens')])
      .toEqual(['ethereum:gold-a', 'solana:gold-b']);
    expect(getSectionNames(sections, 'futures')).toEqual(['hyperliquid:xyz:GOLD']);
  });
});

describe('home.search.sections', () => {
  it('best-match-multiword: `Ask Agent` when no result covers every word by a word or its beginning', () => {
    const documents = buildSearchTokens(makeToken('ton:usd-coin', { name: 'USD Coin', symbol: 'USDC' }));

    expect(getBestMatchName(search(documents, 'usd co'))).toBe('ton:usd-coin');
    expect(getBestMatch(search(documents, 'usd oin'))?.kind).toBe('askAgent');
    expect(getBestMatch(search(documents, 'usd coim'))?.kind).toBe('askAgent');
  });

  it('rank-before-limit: a token that covers both words beats nine popular ones that cover one', () => {
    const popularTokens = Array.from({ length: 9 }, (_, index) => (
      makeToken(`ton:popular-${index}`, { name: 'Alpha', isPopular: true })
    ));
    const sections = search(buildSearchTokens(
      ...popularTokens, makeToken('ton:both', { name: 'Zed', symbol: 'ALPHABET', keywords: ['betamax'] }),
    ), 'alph beta');

    expect(getBestMatchName(sections)).toBe('ton:both');
    expect(getSectionResults(sections, 'tokens')).toHaveLength(9);
  });

  it.each<SearchOrigin | undefined>([undefined, 'futures'])(
    'token-before-futures: the BTC token beats the market from %s, and Wrapped BTC does not', (origin) => {
      const market = buildFuturesMarketDocuments([BTC_MARKET]);

      expect(getBestMatchName(search([...market, ...buildSearchTokens(BTC_TOKEN, WRAPPED_BTC)], 'btc', { origin })))
        .toBe(BTC_TOKEN.tokenId);

      const sections = search([...market, ...buildSearchTokens(WRAPPED_BTC)], 'btc', { origin });
      expect(getBestMatchName(sections)).toBe(BTC_MARKET.id);
      expect(getSectionNames(sections, 'tokens')).toEqual([WRAPPED_BTC.tokenId]);
    },
  );

  it('unpriced-before-futures: the BTC market beats a BTC token held without a price, also from the tokens', () => {
    const documents = [
      ...buildFuturesMarketDocuments([BTC_MARKET]),
      ...buildSearchTokens(makeToken('ton:fake-btc', { name: 'Bitcoin', symbol: 'BTC', ...HELD, priceUsd: 0 })),
    ];
    const chats = buildChatDocuments(lang, [makeSearchChat('1', 'Old')]).map(({ payload }) => payload);
    const homeSections = search(documents, 'btc', { chats });
    const tokenSections = search(documents, 'btc', { chats, origin: 'tokens' });

    expect(getBestMatchName(homeSections)).toBe(BTC_MARKET.id);
    expect(getSectionKeys(homeSections).slice(0, 3)).toEqual(['bestMatch', 'chats', 'tokens']);
    expect(getBestMatchName(tokenSections)).toBe(BTC_MARKET.id);
    expect(getSectionKeys(tokenSections).slice(0, 3)).toEqual(['bestMatch', 'tokens', 'chats']);
  });

  it.each([
    ['ticker', 'ubtc', ['Alpha', 'OLD'], ['Alpha', 'UBTC']],
    ['ticker, which the catalog has as its name', 'ubtc', ['UBTC', 'OLD'], ['UBTC', 'UBTC']],
    ['name', 'unit bitcoin', ['Alpha', 'OLD'], ['Unit Bitcoin', 'OLD']],
    ['name, which the catalog has as its ticker', 'unit bitcoin', ['Alpha', 'Unit Bitcoin'], ['Unit Bitcoin', 'OLD']],
  ])('token-before-futures: a token qualifies by its %s in the swap list', (_, query, catalogRecord, swapRecord) => {
    const [catalogToken, swapToken] = [catalogRecord, swapRecord]
      .map(([name, symbol]) => makeToken('ton:unit', { name, symbol }));
    const market = makeSearchMarket('hyperliquid:hl:UBTC', 'UBTC', { displayName: 'Unit Bitcoin' });
    const documents = [
      ...buildFuturesMarketDocuments([market]),
      ...buildTokenDocuments(
        lang, 'mainnet', { ton: { address: 'UQ' } }, [catalogToken as unknown as UserToken], [swapToken],
      ),
    ];

    expect(getBestMatchName(search(documents, query, { origin: 'futures' }))).toBe('ton:unit');
  });

  it('token-before-futures: a token with the full name of the market qualifies in any spelling', () => {
    const token = makeToken('ton:btc', { name: 'Биткойн', symbol: 'XBT' });
    const market = makeSearchMarket('hyperliquid:hl:BTC', 'BTC', { displayName: 'Bitkoyn', keywords: ['xbt'] });
    const documents = [...buildFuturesMarketDocuments([market]), ...buildSearchTokens(token)];

    expect(getBestMatchName(search(documents, 'bitkoyn', { origin: 'futures' }))).toBe('ton:btc');
  });

  it('held-tokens-first: a held USDT0 leads the remaining USDT after the trusted best match', () => {
    const tethers = Array.from({ length: 10 }, (_, index) => makeToken(`ton:tether-${index}`, { symbol: 'USDT' }));
    const sections = search(buildSearchTokens(
      ...tethers,
      makeToken(TON_USDT_MAINNET.tokenId, { symbol: 'USDT' }),
      makeToken('arbitrum:usdt0', { name: 'USDT0', symbol: 'USDT0', chain: 'arbitrum', priceUsd: 1, ...HELD }),
      makeToken('ton:airdrop', { name: 'USDT0', symbol: 'USDT0', ...HELD, priceUsd: 0 }),
    ), 'usdt');

    expect(getBestMatchName(sections)).toBe(TON_USDT_MAINNET.tokenId);
    expect(getSectionNames(sections, 'tokens')).toEqual([
      'arbitrum:usdt0', ...tethers.slice(0, 8).map(({ tokenId }) => tokenId),
    ]);
  });

  it('keeps the order of the sections', () => {
    const nft = makeSearchNft({ name: 'Swap' });
    const [chat] = buildChatDocuments(lang, [makeSearchChat('1', 'Old', 'swap')]);
    const sections = search([
      ...buildSearchTokens(makeToken('ton:a', { name: 'Swap', ...HELD }), makeToken('ton:b', { name: 'Swap' })),
      ...buildCollectibleDocuments({ [nft.address]: nft }),
      ...buildAppDocuments([makeSearchSite('https://a.example', 'Swap')]),
      ...buildFuturesMarketDocuments([makeSearchMarket('hyperliquid:hl:S', 'SWAP')]),
      ...buildWalletDocuments([['0-mainnet', makeAccount('Swap')]]),
      ...ACTIONS,
      ...buildSiteDocuments(['https://swap.example']),
      ...buildRecentSearchDocuments([{ query: 'swap', date: NOW }]),
      chat,
    ], 'swap', { chats: [chat.payload] });

    expect(getSectionKeys(sections)).toEqual([
      'bestMatch', 'chats', 'tokens', 'collectibles', 'apps', 'futures', 'wallets', 'actions', 'recentSearches',
      'sites', 'askAgent', 'searchWeb',
    ]);
  });
});

describe('home.search.no-results', () => {
  it.each([
    'foo-bar', '!!!', 'zzqxjwv',
  ])('agent-and-google, no-single-word-best: `%s` has only the two actions', (query) => {
    expect(search(buildSearchTokens(NATIVE_TON), ` ${query} `)).toEqual([
      { key: 'askAgent', results: [{ kind: 'askAgent', query }] },
      { key: 'searchWeb', results: [{ kind: 'searchWeb', query }] },
    ]);
  });

  it('uses the single-word rule for `foo-bar`, so a match of one of its words is the best match', () => {
    const documents = buildSearchTokens(makeToken('ton:bar', { name: 'Bar' }));

    expect(getBestMatchName(search(documents, 'foo-bar'))).toBe('ton:bar');
  });
});

it('keeps the preference for a native coin out of the other chains', () => {
  expect(getBestMatchName(search(buildSearchTokens(
    makeToken(SOLANA.tokenId, { name: 'Solana', symbol: 'SOL', chain: 'solana' }),
    makeToken('ton:sol', { name: 'Solana', symbol: 'SOL', ...HELD }),
  ), 'sol'))).toBe(SOLANA.tokenId);
});
