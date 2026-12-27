import type { AgentThreadListItemV2 } from '../../../api/agentV2/protocol/types';
import type { StoredDappConnection } from '../../../api/dappProtocols/storage';
import type { Account } from '../../../global/types';
import type { AgentV2StarterHintsView } from '../../agentV2/useAgentSuggestions';
import type { SearchResult, SearchSection } from '../types';
import type { SearchEmptyData } from './emptySections';

import {
  MYCOIN_MAINNET, SOLANA, TON_USDT_MAINNET, TONCOIN, TRC20_USDT_MAINNET, TRX,
} from '../../../config';
import {
  getSectionKeys,
  getSectionNames,
  makeSearchMarket,
  makeSearchSite,
  makeSearchToken,
  searchLang as lang,
} from '../../../../tests/helpers/search';
import { buildSearchEmptySections } from './emptySections';
import {
  buildAddonItemDocuments, buildAppDocuments, buildFuturesMarketDocuments, buildTokenDocuments,
} from './sources';

const TON_ACCOUNT_CHAINS: Account['byChain'] = { ton: { address: 'UQ-ton' } };
const TON_TRON_ACCOUNT_CHAINS: Account['byChain'] = { ton: { address: 'UQ-ton' }, tron: { address: 'T-tron' } };

const CATALOG_TOKENS = [
  makeSearchToken(TONCOIN.tokenId, { chain: 'ton' }),
  makeSearchToken(TRX.tokenId, { chain: 'tron' }),
  makeSearchToken(SOLANA.tokenId, { chain: 'solana' }),
  makeSearchToken(TON_USDT_MAINNET.tokenId, { chain: 'ton' }),
  makeSearchToken(TRC20_USDT_MAINNET.tokenId, { chain: 'tron' }),
  makeSearchToken(MYCOIN_MAINNET.tokenId, { chain: 'ton' }),
  makeSearchToken('ton-walmart', { chain: 'ton' }),
];

const MAP_SITE = makeSearchSite('https://tonmap.app', 'TON Map', { isFeatured: true });
const CARDS_SITE = makeSearchSite('https://cards.mywallet.io', 'My Wallet Cards NFT', { isFeatured: true });
const POKER_SITE = makeSearchSite('https://poker.app', 'Poker');

const SUGGESTIONS: AgentV2StarterHintsView = {
  starterHints: { catalogVersion: 'agent-starter-hints-v2', items: [{ id: 'wallet.total', group: 'wallet' }] },
  hints: [{ id: 'wallet.total', langCode: 'en', title: 'My total', subtitle: '', prompt: 'My total' }],
};
const NO_SUGGESTIONS: AgentV2StarterHintsView = {
  starterHints: { catalogVersion: 'agent-starter-hints-v2', items: [] },
  hints: [],
};

describe('buildSearchEmptySections', () => {
  describe('Tokens and Stocks', () => {
    it('lists MY, then the native coins and the stablecoins of the networks the account has', () => {
      expect(getTokenIds(build({ tokenDocuments: buildTokens(TON_ACCOUNT_CHAINS) }), 'tokens'))
        .toEqual([MYCOIN_MAINNET.tokenId, TONCOIN.tokenId, TON_USDT_MAINNET.tokenId]);

      expect(getTokenIds(build({ tokenDocuments: buildTokens(TON_TRON_ACCOUNT_CHAINS) }), 'tokens')).toEqual([
        MYCOIN_MAINNET.tokenId, TONCOIN.tokenId, TRX.tokenId, TON_USDT_MAINNET.tokenId, TRC20_USDT_MAINNET.tokenId,
      ]);
    });

    it('leaves MY and the mainnet stablecoins out on the testnet, as on Android', () => {
      const sections = build({ tokenDocuments: buildTokens(TON_ACCOUNT_CHAINS), network: 'testnet' });

      expect(getTokenIds(sections, 'tokens')).toEqual([TONCOIN.tokenId]);
    });

    it('shows Recent by default when it has tokens, and the chosen mode while it has them', () => {
      const tokenDocuments = buildTokens(TON_ACCOUNT_CHAINS);
      const recentTokenIds = ['ton-walmart', 'ton-unknown', TONCOIN.tokenId];

      const byDefault = getSection(build({ tokenDocuments, recentTokenIds }), 'tokens');
      expect(byDefault.emptyMode).toEqual({ section: 'tokens', mode: 'recent', modes: ['recent', 'suggested'] });
      expect(getResultTokenIds(byDefault)).toEqual(['ton-walmart', TONCOIN.tokenId]);

      const trending = getSection(
        build({ tokenDocuments, recentTokenIds, chosenModes: { tokens: 'suggested' } }),
        'tokens',
      );
      expect(trending.emptyMode?.mode).toBe('suggested');
      expect(getResultTokenIds(trending)[0]).toBe(MYCOIN_MAINNET.tokenId);
    });

    it('falls back to Trending without recent tokens and names it instead of offering a switch', () => {
      const section = getSection(build({
        tokenDocuments: buildTokens(TON_ACCOUNT_CHAINS),
        chosenModes: { tokens: 'recent' },
      }), 'tokens');

      expect(section.emptyMode).toEqual({ section: 'tokens', mode: 'suggested', modes: ['suggested'] });
    });

    it('leaves the section out when neither mode has tokens', () => {
      expect(getSectionKeys(build({ tokenDocuments: [] }))).toEqual(['chats']);
    });
  });

  describe('Apps', () => {
    it('lists each visited app once by its host, newest first, connected ones included', () => {
      const appDocuments = buildAppDocuments(
        [MAP_SITE, CARDS_SITE, POKER_SITE],
        [{ url: 'https://dex.example', name: 'Dex' } as StoredDappConnection],
      );
      const section = getSection(build({
        appDocuments,
        browserHistory: [
          'https://cards.mywallet.io/collection/1',
          'https://unknown.site/',
          'https://dex.example/swap',
          'https://cards.mywallet.io/',
          'https://poker.app/table',
        ],
      }), 'apps');

      expect(section.emptyMode?.mode).toBe('recent');
      expect(getAppNames(section)).toEqual(['My Wallet Cards NFT', 'Dex', 'Poker']);
    });

    it('tells Telegram mini apps apart by their bot and ignores `www.`', () => {
      const appDocuments = buildAppDocuments([
        makeSearchSite('https://t.me/wallet', 'Wallet'),
        makeSearchSite('https://t.me/notcoin_bot', 'Notcoin'),
        makeSearchSite('https://getgems.io', 'Getgems'),
      ]);
      const section = getSection(build({
        appDocuments,
        browserHistory: ['https://t.me/notcoin_bot/app', 'https://www.getgems.io/collection/1'],
      }), 'apps');

      expect(getAppNames(section)).toEqual(['Notcoin', 'Getgems']);
    });

    it('restores the chosen list while it has entries', () => {
      const data = {
        appDocuments: buildAppDocuments([MAP_SITE, POKER_SITE]),
        catalogSites: [MAP_SITE, POKER_SITE],
        browserHistory: ['https://poker.app/table'],
      };

      expect(getSection(build(data), 'apps').emptyMode?.mode).toBe('recent');
      expect(getAppNames(getSection(build({ ...data, chosenModes: { apps: 'suggested' } }), 'apps')))
        .toEqual(['TON Map']);
      expect(getSection(build({ ...data, browserHistory: [], chosenModes: { apps: 'recent' } }), 'apps').emptyMode)
        .toEqual({ section: 'apps', mode: 'suggested', modes: ['suggested'] });
    });

    it('offers the featured catalog sites as Trending', () => {
      const section = getSection(build({
        appDocuments: buildAppDocuments([MAP_SITE, CARDS_SITE, POKER_SITE]),
        catalogSites: [MAP_SITE, CARDS_SITE, POKER_SITE],
      }), 'apps');

      expect(section.emptyMode).toEqual({ section: 'apps', mode: 'suggested', modes: ['suggested'] });
      expect(getAppNames(section)).toEqual(['TON Map', 'My Wallet Cards NFT']);
    });
  });

  describe('Futures', () => {
    const futuresMarketDocuments = buildFuturesMarketDocuments([
      makeMarket('hyperliquid:hl:B', '100'),
      makeMarket('hyperliquid:hl:NONE'),
      makeMarket('hyperliquid:hl:ZERO', '0'),
      makeMarket('hyperliquid:hl:TOP', '2000.5'),
      makeMarket('hyperliquid:hl:A', '100'),
    ]);

    it('lists as Trending the markets with a volume, the largest first, and equal ones by their ids', () => {
      const sections = build({ futuresMarketDocuments });

      expect(getSection(sections, 'futures').emptyMode)
        .toEqual({ section: 'futures', mode: 'suggested', modes: ['suggested'] });
      expect(getSectionNames(sections, 'futures'))
        .toEqual(['hyperliquid:hl:TOP', 'hyperliquid:hl:A', 'hyperliquid:hl:B']);
    });

    it('opens on the markets opened before, the last one first, unless the user chose Trending', () => {
      const recentPerpsAssetIds = ['hyperliquid:hl:ZERO', 'hyperliquid:hl:GONE', 'hyperliquid:hl:TOP'];

      const byDefault = build({ futuresMarketDocuments, recentPerpsAssetIds });
      expect(getSection(byDefault, 'futures').emptyMode?.modes).toEqual(['recent', 'suggested']);
      expect(getSectionNames(byDefault, 'futures')).toEqual(['hyperliquid:hl:ZERO', 'hyperliquid:hl:TOP']);

      const chosen = build({ futuresMarketDocuments, recentPerpsAssetIds, chosenModes: { futures: 'suggested' } });
      expect(getSectionNames(chosen, 'futures')[0]).toBe('hyperliquid:hl:TOP');
    });
  });

  describe('the addon', () => {
    it('lists the first nine items of its home in their order, each once, under the name of the only list', () => {
      const titles = Array.from({ length: 11 }, (_, index) => `Market ${11 - index}`);
      const addonItemDocuments = buildAddonItemDocuments(
        [titles[0], ...titles].map((title) => ({ key: title, title, data: undefined })),
      );
      const sections = build({ addonItemDocuments });

      expect(getSection(sections, 'addon').emptyMode)
        .toEqual({ section: 'addon', mode: 'suggested', modes: ['suggested'] });
      expect(getSectionNames(sections, 'addon')).toEqual(titles.slice(0, 9));
    });

    it('goes right after Futures, or after Apps when Futures has nothing', () => {
      const data = {
        tokenDocuments: buildTokens(TON_ACCOUNT_CHAINS),
        appDocuments: buildAppDocuments([MAP_SITE]),
        catalogSites: [MAP_SITE],
        addonItemDocuments: buildAddonItemDocuments([{ key: 'fed', title: 'Fed', data: undefined }]),
      };
      const futuresMarketDocuments = buildFuturesMarketDocuments([makeMarket('hyperliquid:hl:BTC', '1')]);

      expect(getSectionKeys(build({ ...data, futuresMarketDocuments })))
        .toEqual(['chats', 'tokens', 'apps', 'futures', 'addon']);
      expect(getSectionKeys(build(data))).toEqual(['chats', 'tokens', 'apps', 'addon']);
    });
  });

  describe('Chats', () => {
    it('shows up to 9 recent chats or up to 6 suggestions, with a slot for support when configured', () => {
      const chats = Array.from({ length: 12 }, (_, index) => makeChat(`chat-${index}`));
      const suggestions: AgentV2StarterHintsView = {
        ...SUGGESTIONS,
        hints: Array.from({ length: 8 }, (_, index) => ({
          ...SUGGESTIONS.hints[0],
          id: `hint-${index}`,
        })),
      };

      const recent = getSection(build({ chats, suggestions }), 'chats');
      expect(recent.emptyMode).toEqual({ section: 'chats', mode: 'recent', modes: ['recent', 'suggested'] });
      expect(recent.results).toEqual(chats.slice(0, 9));
      expect(recent.suggestions).toBeUndefined();

      const suggested = getSection(
        build({ chats, suggestions, chosenModes: { chats: 'suggested' } }), 'chats',
      );
      expect(suggested.results).toEqual([]);
      expect(suggested.suggestions?.hints.map(({ id }) => id)).toEqual([
        'hint-0', 'hint-1', 'hint-2', 'hint-3', 'hint-4', 'hint-5',
      ]);
      expect(suggested.suggestions?.hasSupport).toBeFalsy();

      const withSupport = getSection(build({
        chats, suggestions, hasSupport: true, chosenModes: { chats: 'suggested' },
      }), 'chats');
      expect(withSupport.suggestions?.hasSupport).toBe(true);
      expect(withSupport.suggestions?.hints.map(({ id }) => id)).toEqual([
        'hint-0', 'hint-1', 'hint-2', 'hint-3', 'hint-4',
      ]);
    });

    it('opens on the suggestions without chats, while Recent keeps the row that starts a chat', () => {
      expect(getSection(build({ hasSupport: true }), 'chats').results).toEqual([{ kind: 'askAgent' }]);
      expect(getSection(build({ hasSupport: true, suggestions: { hints: [] } }), 'chats').suggestions)
        .toMatchObject({ hints: [], hasSupport: true });
      expect(getSection(build({ suggestions: SUGGESTIONS }), 'chats')).toMatchObject({
        results: [],
        suggestions: SUGGESTIONS,
        emptyMode: { mode: 'suggested', modes: ['recent', 'suggested'] },
      });

      expect(getSection(build({ suggestions: SUGGESTIONS, chosenModes: { chats: 'recent' } }), 'chats').results)
        .toEqual([{ kind: 'askAgent' }]);
    });

    it('names Recent without suggestions, and shows no mode with neither chats nor suggestions', () => {
      expect(getSection(build({ chats: [makeChat('chat')] }), 'chats').emptyMode?.modes).toEqual(['recent']);
      expect(getSection(build({ chats: [makeChat('chat')], suggestions: NO_SUGGESTIONS }), 'chats').emptyMode?.modes)
        .toEqual(['recent']);

      const empty = getSection(build({}), 'chats');
      expect(empty.results).toEqual([{ kind: 'askAgent' }]);
      expect(empty.emptyMode?.modes).toEqual([]);
    });
  });
});

function build(data: Partial<SearchEmptyData>) {
  return buildSearchEmptySections({
    tokenDocuments: [],
    appDocuments: [],
    futuresMarketDocuments: [],
    addonItemDocuments: [],
    network: 'mainnet',
    chats: [],
    ...data,
  });
}

function buildTokens(accountChains: Account['byChain']) {
  return buildTokenDocuments(lang, 'mainnet', accountChains, undefined, CATALOG_TOKENS);
}

function getSection(sections: SearchSection[], key: SearchSection['key']) {
  return sections.find((section) => section.key === key)!;
}

function getTokenIds(sections: SearchSection[], key: SearchSection['key']) {
  return getResultTokenIds(getSection(sections, key));
}

function getResultTokenIds({ results }: SearchSection) {
  return results.map((result) => (result.kind === 'token' ? result.token.tokenId : undefined));
}

function getAppNames({ results }: SearchSection) {
  return results.map((result) => (result.kind === 'app' ? result.name : undefined));
}

function makeMarket(id: string, dayNtlVlm?: string) {
  return makeSearchMarket(id, id, { context: { markPx: '1', dayNtlVlm } });
}

function makeChat(id: string): SearchResult {
  return { kind: 'chat', item: { thread: { id } } as AgentThreadListItemV2 };
}
