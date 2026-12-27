import React, { useEffect, useRef, useState } from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { addActionHandler, getGlobal, setGlobal } from '../../global';

import type { AgentThreadListItemV2 } from '../../api/agentV2/protocol/types';
import type { ApiPerpsMarketAsset, ApiSite, ApiTokenWithPrice } from '../../api/types';
import type { Account, GlobalState } from '../../global/types';
import type { AgentV2StarterHintsView } from '../agentV2/useAgentSuggestions';

import { MAIN_ACCOUNT_ID, TON_USDT_MAINNET } from '../../config';
import { INITIAL_STATE } from '../../global/initialState';
import { addSearchSelection, clearSearchHistory } from '../../global/reducers';
import { cloneDeep } from '../../util/iteratees';
import { pause, waitFor } from '../../util/schedulers';
import { openSite, openWebSearch } from '../../util/sites';
import { buildPerpsMarketFixture } from '../../../tests/helpers/perpsMarket';
import { callApi } from '../../api';
import useAgentSuggestions from '../agentV2/useAgentSuggestions';

import SearchPanel from './SearchPanel';
import { SEARCH_TRANSITION_DURATION_MS } from './SearchPanelAsync';

jest.mock('../../api', () => ({ callApi: jest.fn(() => Promise.resolve(undefined)) }));
jest.mock('../../util/sites', () => ({ openSite: jest.fn(), openWebSearch: jest.fn() }));
// The same function on every render, as `useLang` returns while the language stays
jest.mock('../../hooks/useLang', () => {
  const lang = Object.assign((key: string) => key, { code: 'en' });
  return { __esModule: true, default: () => lang };
});
jest.mock('../agentV2/useAgentSuggestions', () => ({
  ...jest.requireActual('../agentV2/useAgentSuggestions'), __esModule: true, default: jest.fn(),
}));
// The panel fades in for longer than a test takes to show its lists and change them within that time
jest.mock('./SearchPanelAsync', () => ({ SEARCH_TRANSITION_DURATION_MS: 600 }));

// Teact renders a change on the next frame, and the search runs once the typing pauses for 40 ms
const RENDER_DELAY_MS = 50;
// The requests of a typed query start after up to 250 ms
const REQUEST_START_DELAY_MS = 300;
const POLL_MS = 10;
const POLL_COUNT = 30;
const SECRET_WORDS = 'abandon ability able about above absent absorb abstract absurd abuse access accident'.split(' ');
const LOOKALIKE_TOKEN_ID = 'ton-lookalike';
const ADDRESS = 'EQBynBO23ywHy_CgarY9NK9FTz0yDsG82PtcbSTQgGoXwiuA';
const SWAP_SUGGESTIONS: AgentV2StarterHintsView = {
  starterHints: { catalogVersion: 'agent-starter-hints-v2', items: [{ id: 'action.swap', group: 'action' }] },
  hints: [{ id: 'action.swap', langCode: 'en', title: 'Swap tokens', subtitle: '', prompt: 'Swap tokens' }],
};

const closeSearch = jest.fn();
const suspendSearch = jest.fn();
const showTokenActivity = jest.fn();
const openAgent = jest.fn();
const openSearch = jest.fn();
const openTemporaryViewAccount = jest.fn();
const handleLoadingChange = jest.fn();
const handleAutocompleteChange = jest.fn();
const handleSelectedResultIdChange = jest.fn();

addActionHandler('closeSearch', () => {
  closeSearch();
});
addActionHandler('suspendSearch', (global, actions, payload) => {
  suspendSearch(payload);
});
addActionHandler('showTokenActivity', (global, actions, payload) => {
  showTokenActivity(payload);
});
addActionHandler('switchToAgent', () => undefined);
addActionHandler('openTemporaryViewAccount', (global, actions, payload) => {
  openTemporaryViewAccount(payload);
});
addActionHandler('openSearch', (global, actions, payload) => {
  openSearch(payload);
});
addActionHandler('openAgent', (global, actions, payload) => {
  openAgent(payload);
});
addActionHandler('clearSearchHistory', clearSearchHistory);
addActionHandler('addSearchHistoryQuery', () => undefined);
addActionHandler('addSwapTokenInfo', () => undefined);
addActionHandler('addSearchSelection', (global, actions, { resultKey }) => (
  addSearchSelection(global, resultKey, Date.now())
));
addActionHandler('setSearchEmptySectionMode', (global, actions, { section, mode }) => ({
  ...global,
  settings: {
    ...global.settings,
    searchEmptySectionModes: { ...global.settings.searchEmptySectionModes, [section]: mode },
  },
}));

let input: HTMLInputElement | undefined;

function Harness({ query }: { query: string }) {
  const inputRef = useRef<HTMLInputElement>();

  return (
    <div>
      <input ref={inputRef} />
      <SearchPanel
        query={query}
        inputRef={inputRef}
        resultsId="results"
        onLoadingChange={handleLoadingChange}
        onAutocompleteChange={handleAutocompleteChange}
        onSelectedResultIdChange={handleSelectedResultIdChange}
      />
    </div>
  );
}

describe('SearchPanel', () => {
  const originalScrollTo = Element.prototype.scrollTo;
  let root: HTMLDivElement;

  async function render(query: string) {
    TeactDOM.render(<Harness query={query} />, root);
    await pause(RENDER_DELAY_MS);
    input = root.querySelector('input')!;
  }

  function getRowTitles() {
    return [...root.querySelectorAll('[role="option"]')].map((row) => row.textContent);
  }

  async function expectRow(title: string) {
    const getIsShown = () => getRowTitles().some((rowTitle) => rowTitle?.includes(title));
    expect(await waitFor(getIsShown, POLL_MS, POLL_COUNT)).toBe(true);
  }

  function getSelectedRows() {
    return [...root.querySelectorAll('[role="option"][aria-selected="true"]')];
  }

  async function press(key: string) {
    input!.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
    await pause(RENDER_DELAY_MS);
  }

  // The effect reports the selected id on a later frame than the one that highlights the row
  async function expectSelectedResultId(id: string) {
    await waitFor(() => handleSelectedResultIdChange.mock.lastCall?.[0] === id, POLL_MS, POLL_COUNT);
    expect(handleSelectedResultIdChange).toHaveBeenLastCalledWith(id);
  }

  function getButtons(label: string) {
    return [...root.querySelectorAll('button')].filter((button) => button.textContent === label);
  }

  function getButton(label: string) {
    return getButtons(label)[0];
  }

  function setLookalikePrice(priceUsd: number) {
    const global = getGlobal();
    const lookalike = global.tokenInfo.byTokenId[LOOKALIKE_TOKEN_ID];
    setGlobal({
      ...global,
      tokenInfo: { byTokenId: { ...global.tokenInfo.byTokenId, [LOOKALIKE_TOKEN_ID]: { ...lookalike, priceUsd } } },
    });
  }

  function setSearchHistory(queries: string[]) {
    const global = getGlobal();
    const searchHistory = queries.map((query, index) => ({ query, date: queries.length - index }));
    setGlobal({
      ...global,
      byAccountId: { [MAIN_ACCOUNT_ID]: { ...global.byAccountId[MAIN_ACCOUNT_ID], searchHistory } },
    });
  }

  // The empty query with one recent token, so Tokens and Stocks shows its Recent list with the switch to Trending
  async function renderWithRecentToken() {
    const global = getGlobal();
    setGlobal({
      ...global,
      byAccountId: {
        [MAIN_ACCOUNT_ID]: { ...global.byAccountId[MAIN_ACCOUNT_ID], recentTokenIds: [LOOKALIKE_TOKEN_ID] },
      },
    });
    await render('');
    await expectRow('Copy');
  }

  // The panel scrolls to the top for each query, and jsdom has no scrolling of an element
  beforeAll(() => {
    Element.prototype.scrollTo = jest.fn();
  });

  afterAll(() => {
    Element.prototype.scrollTo = originalScrollTo;
  });

  beforeEach(() => {
    root = document.createElement('div');
    document.body.appendChild(root);
    jest.mocked(useAgentSuggestions).mockReturnValue(undefined);
    jest.mocked(callApi).mockImplementation(() => Promise.resolve(undefined));

    const global = cloneDeep(INITIAL_STATE);
    // A token that copies the name and the symbol of the trusted USDT, and the only one the wallet holds
    const lookalike: ApiTokenWithPrice = {
      ...TON_USDT_MAINNET, tokenId: LOOKALIKE_TOKEN_ID, name: 'Tether USD Copy', tokenAddress: 'EQ-lookalike',
      priceUsd: 0, percentChange24h: 0,
    };
    setGlobal({
      ...global,
      currentAccountId: MAIN_ACCOUNT_ID,
      accounts: {
        byId: { [MAIN_ACCOUNT_ID]: { title: 'Wallet', type: 'mnemonic', byChain: { ton: { address: 'UQ-wallet' } } } },
      },
      byAccountId: { [MAIN_ACCOUNT_ID]: { balances: { byTokenId: { [LOOKALIKE_TOKEN_ID]: 1_000_000n } } } },
      tokenInfo: { byTokenId: { ...global.tokenInfo.byTokenId, [LOOKALIKE_TOKEN_ID]: lookalike } },
    });
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await pause(RENDER_DELAY_MS);
    root.remove();
    jest.clearAllMocks();
  });

  it('shows the Agent\'s suggestions with the switch to the Recent chats for the empty query', async () => {
    jest.mocked(useAgentSuggestions).mockReturnValue(SWAP_SUGGESTIONS);
    await render('');

    expect(await waitFor(() => Boolean(root.querySelector('[role="group"]')), POLL_MS, POLL_COUNT)).toBe(true);
    expect(root.querySelector('[role="group"]')!.textContent).toBe('$universal_search_recent·Suggest');
    expect([...root.querySelectorAll('button')].map((button) => button.textContent)).toContain('Swap tokens');
  });

  it.each([
    [['settings'], true],
    [['agentChatMenu'], false],
  ] as const)('offers Contact Support only while the config lists Settings: %j', async (entryPoints, isOffered) => {
    jest.mocked(useAgentSuggestions).mockReturnValue(SWAP_SUGGESTIONS);
    jest.mocked(callApi).mockImplementation(((name: string) => Promise.resolve(
      name === 'getAgentV2SupportHandoffStatus' ? 'available' : undefined,
    )) as typeof callApi);
    const global = getGlobal();
    setGlobal({ ...global, restrictions: { ...global.restrictions, agentSupportEntryPoints: [...entryPoints] } });
    await render('');

    expect(await waitFor(() => Boolean(getButton('Swap tokens')), POLL_MS, POLL_COUNT)).toBe(true);
    // The availability the offer waits for has come
    await pause(RENDER_DELAY_MS);
    expect(Boolean(getButton('$agent_support_contact'))).toBe(isOffered);
  });

  it('makes the trusted USDT the best match over a held token that copies its name', async () => {
    await render('tether');

    expect(await waitFor(() => getRowTitles().length > 1, POLL_MS, POLL_COUNT)).toBe(true);
    expect(getRowTitles()[0]).toContain('Tether USD');
    expect(getRowTitles()[0]).not.toContain('Copy');
  });

  it('tells why a query with a secret gets no rows that send it, and a plain query gets no such note', async () => {
    await render(SECRET_WORDS.slice(0, 6).join(' '));
    const isNoteShown = () => Boolean(root.textContent?.includes('$search_request_blocked_by_security_policy'));
    expect(await waitFor(isNoteShown, POLL_MS, POLL_COUNT)).toBe(true);

    await render('tether');
    await expectRow('Tether USD');
    expect(root.textContent).not.toContain('$search_request_blocked_by_security_policy');
  });

  it.each(['1:', '-1:', '12:', ''])('never gives a private key after `%s` to the SDK', async (prefix) => {
    const privateKey = 'a1'.repeat(32);
    await render(`${prefix}${privateKey}`);
    expect(await waitFor(
      () => root.textContent!.includes('$search_request_blocked_by_security_policy'), POLL_MS, POLL_COUNT,
    )).toBe(true);
    await pause(REQUEST_START_DELAY_MS);

    expect(JSON.stringify(jest.mocked(callApi).mock.calls)).not.toContain(privateKey);
    const calledMethods = jest.mocked(callApi).mock.calls.map(([method]) => method);
    expect(calledMethods).not.toContain('getAddressInfo');
    expect(calledMethods).not.toContain('fetchToken');
  });

  it('opens nothing on Enter for a link made of a part of a secret phrase', async () => {
    await render(`${SECRET_WORDS.slice(0, 6).join('.')}.com`);
    await pause(RENDER_DELAY_MS);

    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    await pause(RENDER_DELAY_MS);

    expect(openSite).not.toHaveBeenCalled();
    expect(openWebSearch).not.toHaveBeenCalled();
    expect(closeSearch).not.toHaveBeenCalled();
    expect(suspendSearch).not.toHaveBeenCalled();
  });

  it('does nothing on Enter for a query with a secret, even with a row chosen', async () => {
    const global = getGlobal();
    const account = global.accounts!.byId[MAIN_ACCOUNT_ID];
    setGlobal({
      ...global, accounts: { byId: { [MAIN_ACCOUNT_ID]: { ...account, title: SECRET_WORDS.join(' ') } } },
    });
    await render(SECRET_WORDS.join(' '));
    expect(await waitFor(() => getRowTitles().length > 0, POLL_MS, POLL_COUNT)).toBe(true);

    await press('Enter');
    await press('ArrowDown');
    expect(getSelectedRows()).toHaveLength(1);
    await press('Enter');

    expect(closeSearch).not.toHaveBeenCalled();
    expect(suspendSearch).not.toHaveBeenCalled();
    expect(openWebSearch).not.toHaveBeenCalled();
  });

  it('keeps the search open on Enter until the results of the typed query are ready', async () => {
    await render('tether');
    expect(await waitFor(() => getRowTitles().length > 1, POLL_MS, POLL_COUNT)).toBe(true);

    TeactDOM.render(<Harness query="zzqxjwv" />, root);
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    expect(openWebSearch).not.toHaveBeenCalled();
    expect(showTokenActivity).not.toHaveBeenCalled();

    expect(await waitFor(() => getRowTitles().includes('zzqxjwv'), POLL_MS, POLL_COUNT)).toBe(true);
    // The results do not replay the early key press
    expect(openWebSearch).not.toHaveBeenCalled();

    await press('Enter');
    expect(openWebSearch).toHaveBeenCalledWith('zzqxjwv');
  });

  it.each(['foo-bar', ' !!! '])('searches the web on Enter for `%s`, which finds nothing', async (query) => {
    await render(query);
    expect(await waitFor(() => getRowTitles().includes(query.trim()), POLL_MS, POLL_COUNT)).toBe(true);
    await press('Enter');

    expect(openWebSearch).toHaveBeenCalledWith(query.trim());
  });

  it('opens nothing on Enter while an address is looked up, and never replays the key press', async () => {
    const answers = mockLookups();
    await render(ADDRESS);
    expect(await waitFor(() => Boolean(answers.token), 2 * POLL_MS, 2 * POLL_COUNT)).toBe(true);
    answers.wallet!({ resolvedAddress: ADDRESS });
    expect(await waitFor(() => getRowTitles().length > 2, POLL_MS, POLL_COUNT)).toBe(true);

    await press('Enter');
    await press('ArrowDown');
    await press('Enter');
    expect(openTemporaryViewAccount).not.toHaveBeenCalled();

    answers.token!({ error: 'NotATokenAddress' });
    await pause(2 * RENDER_DELAY_MS);
    expect(openTemporaryViewAccount).not.toHaveBeenCalled();

    TeactDOM.render(undefined, root);
    answers.token = undefined;
    await render(ADDRESS);
    expect(await waitFor(() => Boolean(answers.token), 2 * POLL_MS, 2 * POLL_COUNT)).toBe(true);
    answers.wallet!({ resolvedAddress: ADDRESS });
    answers.token!({ error: 'NotATokenAddress' });
    const getHasBestMatch = () => (
      root.querySelector('[role="option"]')?.getAttribute('data-kind') === 'externalWallet'
    );
    expect(await waitFor(getHasBestMatch, POLL_MS, POLL_COUNT)).toBe(true);
    await press('Enter');
    expect(openTemporaryViewAccount).toHaveBeenCalledWith({ addressByChain: { ton: ADDRESS } });
  });

  it('opens nothing on Enter for an address of the testnet on the mainnet, and offers no Retry', async () => {
    const address = 'kQBynBO23ywHy_CgarY9NK9FTz0yDsG82PtcbSTQgGoXwpAK';
    const global = getGlobal();
    const savedAccount: Account = { title: 'Saved', type: 'view', byChain: { ton: { address: ADDRESS } } };
    setGlobal({ ...global, accounts: { byId: { ...global.accounts!.byId, '1-mainnet': savedAccount } } });
    await render(address);
    expect(await waitFor(() => getRowTitles().length === 2, POLL_MS, 2 * POLL_COUNT)).toBe(true);
    await pause(REQUEST_START_DELAY_MS);
    expect(getRowTitles()).toHaveLength(2);

    await press('Enter');
    expect(openWebSearch).not.toHaveBeenCalled();
    expect(openTemporaryViewAccount).not.toHaveBeenCalled();
    expect(closeSearch).not.toHaveBeenCalled();

    root.querySelector<HTMLElement>('[role="option"][data-kind="searchWeb"]')!.click();
    expect(openWebSearch).toHaveBeenCalledWith(address);
  });

  it('keeps the search open on Enter after a failed lookup, and repeats the failed check from its row', async () => {
    const answers = mockLookups();
    await render('alice.ton');
    expect(await waitFor(() => Boolean(answers.wallet), 2 * POLL_MS, 2 * POLL_COUNT)).toBe(true);
    answers.wallet!({ error: 'DomainNotResolved' });
    expect(await waitFor(() => getRowTitles().includes('Failed to LoadRetry'), POLL_MS, POLL_COUNT)).toBe(true);

    await press('Enter');
    expect(openWebSearch).not.toHaveBeenCalled();
    expect(openSite).not.toHaveBeenCalled();
    expect(openAgent).not.toHaveBeenCalled();
    expect(closeSearch).not.toHaveBeenCalled();

    answers.wallet = undefined;
    [...root.querySelectorAll<HTMLElement>('[role="option"]')]
      .find(({ textContent }) => textContent === 'Failed to LoadRetry')!.click();
    expect(await waitFor(() => Boolean(answers.wallet), 2 * POLL_MS, 2 * POLL_COUNT)).toBe(true);
    expect(await waitFor(() => !getRowTitles().includes('Failed to LoadRetry'), POLL_MS, POLL_COUNT)).toBe(true);
    expect(answers.token).toBeUndefined();
    expect(getGlobal().byAccountId[MAIN_ACCOUNT_ID].searchSelections).toBeUndefined();
  });

  describe('with two equal tokens', () => {
    beforeEach(() => {
      setZetaPrice(1);
    });

    function setZetaPrice(priceUsd: number) {
      setGlobal({
        ...getGlobal(),
        tokenInfo: {
          byTokenId: Object.fromEntries(['ton:a', 'ton:b'].map((tokenId) => [tokenId, {
            ...TON_USDT_MAINNET, tokenId, name: `Zeta ${tokenId}`, symbol: 'ZETA', tokenAddress: tokenId, priceUsd,
            percentChange24h: 0,
          }])),
        },
      });
    }

    function getZetaRows() {
      return getRowTitles().filter((title) => title?.includes('Zeta')).map((title) => (
        title!.includes('ton:a') ? 'a' : 'b'
      ));
    }

    async function openZeta(tokenId: string, expectedRows: string[]) {
      await render('zeta');
      expect(await waitFor(() => getZetaRows().length === 2, POLL_MS, POLL_COUNT)).toBe(true);
      expect(getZetaRows()).toEqual(expectedRows);

      [...root.querySelectorAll<HTMLElement>('[role="option"]')].find((row) => row.textContent!.includes(tokenId))!
        .click();
      await pause(2 * RENDER_DELAY_MS);
      expect(getGlobal().byAccountId[MAIN_ACCOUNT_ID].searchSelections)
        .toHaveProperty([`token:${tokenId}`], [expect.any(Number)]);
    }

    async function resume() {
      const { query, rankingSnapshot } = suspendSearch.mock.lastCall![0];
      TeactDOM.render(undefined, root);
      await pause(RENDER_DELAY_MS);
      setGlobal({ ...getGlobal(), search: { isOpen: true, query, rankingSnapshot, isResumed: true } });
      await render(query);
      expect(await waitFor(() => getZetaRows().length === 2, POLL_MS, POLL_COUNT)).toBe(true);
    }

    it('keeps the order of the rows as an opened result is remembered, and applies it to the next query', async () => {
      await openZeta('ton:b', ['a', 'b']);

      setZetaPrice(2);
      expect(await waitFor(() => root.textContent!.includes('$2'), POLL_MS, POLL_COUNT)).toBe(true);
      expect(getZetaRows()).toEqual(['a', 'b']);

      await render('zet');
      expect(await waitFor(() => getZetaRows()[0] === 'b', POLL_MS, POLL_COUNT)).toBe(true);
    });

    it('keeps the rows in order on a return to the search, and applies the opened result to a new query', async () => {
      await openZeta('ton:b', ['a', 'b']);
      await resume();
      expect(getZetaRows()).toEqual(['a', 'b']);

      await render('');
      await pause(2 * RENDER_DELAY_MS);
      await render('zeta');
      expect(await waitFor(() => getZetaRows()[0] === 'b', POLL_MS, POLL_COUNT)).toBe(true);
    });

    it('keeps the rows in order on a return when the opened result pushes out the oldest one', async () => {
      const now = Date.now();
      const searchSelections = {
        'token:ton:b': [now - 1000],
        ...Object.fromEntries(Array.from({ length: 99 }, (_, index) => [`token:other-${index}`, [now - 500]])),
      };
      const global = getGlobal();
      setGlobal({
        ...global,
        byAccountId: { [MAIN_ACCOUNT_ID]: { ...global.byAccountId[MAIN_ACCOUNT_ID], searchSelections } },
      });

      await openZeta('ton:a', ['b', 'a']);
      expect(getGlobal().byAccountId[MAIN_ACCOUNT_ID].searchSelections).not.toHaveProperty(['token:ton:b']);

      await resume();
      expect(getZetaRows()).toEqual(['b', 'a']);
    });
  });

  it('puts the section of the screen under the search first, also while the closed search fades out', async () => {
    const getHeaders = () => [...root.querySelector('[role="listbox"]')!.children]
      .map(({ textContent }) => textContent!);
    const getAppsIndex = () => getHeaders().findIndex((text) => text.includes('Apps'));
    const getTokensIndex = () => getHeaders().findIndex((text) => text.includes('Tokens and Stocks'));
    const site = { name: 'Tether App', description: '', icon: '', isExternal: false } as ApiSite;
    setGlobal({
      ...getGlobal(),
      exploreData: {
        categories: [],
        sites: [{ ...site, url: 'https://a.example' }, { ...site, url: 'https://b.example' }],
      } as unknown as GlobalState['exploreData'],
      search: { isOpen: true, origin: 'apps' },
    });

    await render('tether');
    expect(await waitFor(() => getAppsIndex() > 0, POLL_MS, POLL_COUNT)).toBe(true);
    expect(getAppsIndex()).toBeLessThan(getTokensIndex());

    setGlobal({ ...getGlobal(), search: undefined });
    await pause(2 * RENDER_DELAY_MS);
    expect(getAppsIndex()).toBeLessThan(getTokensIndex());
  });

  it('asks the Agent for chats by an ordinary query alone, and shows a placeholder until it answers', async () => {
    const queries: string[] = [];
    let answer: (response: unknown) => void = () => undefined;
    jest.mocked(callApi).mockImplementation(((name: string, params?: { query?: string }) => {
      if (name === 'getAgentV2Consent') return Promise.resolve(true);
      if (name !== 'listAgentV2Threads' || !params?.query) return Promise.resolve(undefined);

      queries.push(params.query);
      return new Promise((resolve) => {
        answer = resolve;
      });
    }) as unknown as typeof callApi);
    await render('');

    for (const query of ['!!!', 'https://example.com', ADDRESS]) {
      await render(query);
      await pause(REQUEST_START_DELAY_MS);
    }

    expect(queries).toEqual([]);

    await render('zzqxjwv');
    expect(await waitFor(() => queries.length === 1, 2 * POLL_MS, 2 * POLL_COUNT)).toBe(true);
    expect(root.textContent).toContain('Chats');

    answer({ ok: false });
    expect(await waitFor(() => !root.textContent!.includes('Chats'), POLL_MS, POLL_COUNT)).toBe(true);
    expect(getRowTitles()).toEqual(['zzqxjwv', 'zzqxjwv']);
  });

  it('leaves the results of the earlier query as they are until the ones of the typed query are ready', async () => {
    jest.mocked(callApi).mockImplementation(((name: string, params?: { query?: string }) => Promise.resolve(
      name === 'getAgentV2Consent' ? true : name === 'listAgentV2Threads' && params?.query ? { ok: false } : undefined,
    )) as unknown as typeof callApi);
    await render('');
    await render('tether');
    expect(await waitFor(() => root.textContent!.includes('Chats'), POLL_MS, POLL_COUNT)).toBe(true);
    expect(await waitFor(() => !root.textContent!.includes('Chats'), 2 * POLL_MS, 2 * POLL_COUNT)).toBe(true);

    const seenTexts: string[] = [];
    const observer = new MutationObserver(() => {
      if (!getRowTitles().includes('tethe')) seenTexts.push(root.textContent!);
    });
    observer.observe(root, { childList: true, subtree: true });
    await render('tethe');
    expect(await waitFor(() => getRowTitles().includes('tethe'), POLL_MS, POLL_COUNT)).toBe(true);
    observer.disconnect();

    expect(seenTexts.filter((text) => text.includes('Chats'))).toEqual([]);
  });

  it.each([
    ['the best match', 0],
    ['Recent Searches', 1],
  ])('clears every recent search from the header of %s when both list them', async (_, buttonIndex) => {
    setSearchHistory(['staking rewards', 'staking apy']);
    await render('staking');
    expect(await waitFor(() => getButtons('Clear All').length === 2, POLL_MS, POLL_COUNT)).toBe(true);

    getButtons('Clear All')[buttonIndex].click();

    expect(await waitFor(() => !getButton('Clear All'), POLL_MS, POLL_COUNT)).toBe(true);
    expect(getRowTitles().join()).not.toMatch(/staking (rewards|apy)/);
    expect(getGlobal().byAccountId[MAIN_ACCOUNT_ID].searchHistory).toBeUndefined();
  });

  it('clears the only recent search from the header of the best match that it takes', async () => {
    setSearchHistory(['zzqxjwv price']);
    await render('zzqxjwv');
    await expectRow('zzqxjwv price');
    expect(getRowTitles()[0]).toContain('zzqxjwv price');
    expect(root.textContent).not.toContain('Recent Searches');
    expect(getButton('Clear All')).toBeDefined();

    getButton('Clear All').click();

    expect(await waitFor(() => !getButton('Clear All'), POLL_MS, POLL_COUNT)).toBe(true);
    expect(getRowTitles().join()).not.toContain('zzqxjwv price');
    expect(getGlobal().byAccountId[MAIN_ACCOUNT_ID].searchHistory).toBeUndefined();
  });

  it('does not offer to clear the recent searches in the header of another best match', async () => {
    setSearchHistory(['zzqxjwv price']);
    await render('tether');
    await expectRow('Tether USD');

    expect(getRowTitles()[0]).toContain('Tether USD');
    expect(getButton('Clear All')).toBeUndefined();
  });

  it('leaves the Enter that confirms a word of an input method to it', async () => {
    await render('example.com');
    expect(await waitFor(() => getRowTitles().length > 0, POLL_MS, POLL_COUNT)).toBe(true);

    // Safari sends it after `compositionend`, with `isComposing` already false
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, cancelable: true }));
    await pause(RENDER_DELAY_MS);
    expect(openSite).not.toHaveBeenCalled();

    await press('Enter');
    expect(openSite).toHaveBeenCalled();
  });

  it('drops the selection once its row leaves the list, so Enter opens nothing', async () => {
    const answerChatList = mockChatLists([makeChat('1', 3), makeChat('2', 2), makeChat('3', 1)]);
    const handleError = jest.fn();
    window.addEventListener('error', handleError);

    await render('');
    expect(await waitFor(() => getRowTitles()[2] === 'Chat 3', POLL_MS, POLL_COUNT)).toBe(true);
    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowDown');
    expect(getSelectedRows().map((row) => row.textContent)).toEqual(['Chat 3']);

    await answerChatList([makeChat('4', 4)]);
    expect(await waitFor(() => getRowTitles()[0] === 'Chat 4', POLL_MS, POLL_COUNT)).toBe(true);
    await pause(RENDER_DELAY_MS);
    expect(getSelectedRows()).toEqual([]);

    await press('Enter');
    window.removeEventListener('error', handleError);
    expect(handleError).not.toHaveBeenCalled();
    expect(openAgent).not.toHaveBeenCalled();
    expect(suspendSearch).not.toHaveBeenCalled();
    expect(closeSearch).not.toHaveBeenCalled();
  });

  it('keeps the selection on its row when the list is reordered', async () => {
    const answerChatList = mockChatLists([makeChat('1', 3), makeChat('2', 2), makeChat('3', 1)]);

    await render('');
    expect(await waitFor(() => getRowTitles()[2] === 'Chat 3', POLL_MS, POLL_COUNT)).toBe(true);
    await press('ArrowDown');
    await press('ArrowDown');
    expect(getSelectedRows().map((row) => row.textContent)).toEqual(['Chat 2']);

    await answerChatList([makeChat('1', 3), makeChat('2', 4), makeChat('3', 1)]);
    expect(await waitFor(() => getRowTitles()[0] === 'Chat 2', POLL_MS, POLL_COUNT)).toBe(true);
    await pause(RENDER_DELAY_MS);
    expect(getSelectedRows().map((row) => row.textContent)).toEqual(['Chat 2']);

    // The arrows go on from the new place of the row
    await press('ArrowDown');
    expect(getSelectedRows().map((row) => row.textContent)).toEqual(['Chat 1']);

    await press('Enter');
    expect(openAgent).toHaveBeenCalledWith({ threadId: '1' });
  });

  it('keeps the selection on its row through a price update', async () => {
    // A held token with a price leads its section, so the update of the price leaves the row in its place
    setLookalikePrice(1);
    await render('tether');
    await expectRow('Copy');

    const lookalikeIndex = getRowTitles().findIndex((title) => title?.includes('Copy'));
    for (let i = 0; i <= lookalikeIndex; i++) {
      await press('ArrowDown');
    }
    const selectedTitle = getSelectedRows()[0].textContent;
    expect(selectedTitle).toContain('Copy');

    setLookalikePrice(2);
    // The row shows the new value of the balance
    expect(await waitFor(() => getRowTitles()[lookalikeIndex] !== selectedTitle, POLL_MS, POLL_COUNT)).toBe(true);
    await pause(RENDER_DELAY_MS);
    expect(getSelectedRows().map((row) => row.textContent)).toEqual([getRowTitles()[lookalikeIndex]]);

    await press('Enter');
    expect(showTokenActivity).toHaveBeenCalledWith({ tokenId: LOOKALIKE_TOKEN_ID });
  });

  it('counts only the rows of the list a section switches to while the old one fades out', async () => {
    await renderWithRecentToken();
    await pause(SEARCH_TRANSITION_DURATION_MS);

    getButton('Trending').click();
    expect(await waitFor(() => Boolean(root.querySelector('.Transition_slide-from')), POLL_MS, POLL_COUNT)).toBe(true);
    await pause(RENDER_DELAY_MS);

    await press('ArrowUp');
    expect(root.querySelector('.Transition_slide-from')).not.toBeNull();
    const rows = [...root.querySelectorAll('[role="option"]:not(.Transition_slide-from *)')];
    expect(getSelectedRows()).toEqual([rows.at(-1)]);
    await expectSelectedResultId(rows.at(-1)!.id);

    // Trending ends with the stablecoins
    await press('Enter');
    expect(rows.at(-1)!.textContent).toContain(TON_USDT_MAINNET.name);
    expect(showTokenActivity).toHaveBeenCalledWith({ tokenId: TON_USDT_MAINNET.tokenId });
  });

  it.each([
    ['shows at once the suggestions that arrive while the panel fades in', 50, false],
    ['plays out the switch to the suggestions that arrive after the panel has appeared', 900, true],
  ])('%s', async (_, arrivalMs, isAnimated) => {
    jest.mocked(useAgentSuggestions).mockImplementation(() => {
      const [suggestions, setSuggestions] = useState<AgentV2StarterHintsView>();
      useEffect(() => {
        const timeout = setTimeout(() => setSuggestions(SWAP_SUGGESTIONS), arrivalMs);
        return () => clearTimeout(timeout);
      }, []);
      return suggestions;
    });
    await render('');

    const hasSuggestions = () => Boolean(getButton('Swap tokens'));
    expect(await waitFor(hasSuggestions, 4 * POLL_MS, 2 * POLL_COUNT)).toBe(true);

    expect(Boolean(root.querySelector('.Transition_slide-from'))).toBe(isAnimated);
  });

  it.each([
    ['finds a Futures market for an account that can read Futures', true, true],
    ['hides cached Futures markets when the flag is missing', true, false],
    ['finds no Futures market for an account without an Arbitrum address', false, true],
  ] as const)('%s', async (_, hasArbitrum, isFuturesEnabled) => {
    const bitcoin = {
      id: 'hyperliquid:hl:BTC', symbol: 'BTC', displayName: 'Bitcoin', chain: 'hyperliquid', context: { markPx: '1' },
    } as ApiPerpsMarketAsset;
    const global = getGlobal();
    const account = global.accounts!.byId[MAIN_ACCOUNT_ID];
    setGlobal({
      ...global,
      accounts: {
        byId: {
          [MAIN_ACCOUNT_ID]: {
            ...account, byChain: { ...account.byChain, ...(hasArbitrum && { arbitrum: { address: '0x1' } }) },
          },
        },
      },
      isFuturesEnabled,
      perps: { ...global.perps, market: buildPerpsMarketFixture([bitcoin]) },
    });

    await render('bitcoin');
    // `Ask Agent` shows the query once the sections of the query are ready
    expect(await waitFor(() => getRowTitles().includes('bitcoin'), POLL_MS, POLL_COUNT)).toBe(true);
    expect(getRowTitles().some((title) => title?.includes('Bitcoin'))).toBe(hasArbitrum && isFuturesEnabled);
  });

  it('gives each row an id and reports the one the arrows select', async () => {
    await render('tether');
    expect(await waitFor(() => getRowTitles().length > 1, POLL_MS, POLL_COUNT)).toBe(true);
    expect(root.querySelector('[role="listbox"]')!.id).toBe('results');

    await press('ArrowDown');
    await press('ArrowDown');
    await expectSelectedResultId('results-1');
    expect(getSelectedRows().map((row) => row.id)).toEqual(['results-1']);
  });
});

function makeChat(id: string, day: number) {
  return { thread: { id, title: `Chat ${id}`, lastActivityAt: `2026-11-0${day}T10:00:00Z` } } as AgentThreadListItemV2;
}

function mockLookups() {
  const answers: Partial<Record<'wallet' | 'token', (answer: unknown) => void>> = {};
  jest.mocked(callApi).mockImplementation(((name: string) => {
    if (name !== 'getAddressInfo' && name !== 'fetchToken') return Promise.resolve(undefined);

    return new Promise<unknown>((resolve) => {
      answers[name === 'fetchToken' ? 'token' : 'wallet'] = resolve;
    });
  }) as unknown as typeof callApi);

  return answers;
}

// The stored chats come at once. The fresh list comes once the request for it is made and the returned function
// answers it.
function mockChatLists(storedChats: AgentThreadListItemV2[]) {
  let answerList: (threads: AgentThreadListItemV2[]) => void = () => undefined;
  jest.mocked(callApi).mockImplementation(((name: string) => (name === 'getAgentV2CachedThreads'
    ? Promise.resolve(storedChats)
    : new Promise<unknown>((resolve) => {
      answerList = (threads) => resolve({ ok: true, value: { protocolVersion: 4, threads } });
    }))) as unknown as typeof callApi);

  return async (threads: AgentThreadListItemV2[]) => {
    const isListRequested = () => jest.mocked(callApi).mock.calls.some(([name]) => name === 'listAgentV2Threads');
    expect(await waitFor(isListRequested, POLL_MS, 2 * POLL_COUNT)).toBe(true);
    answerList(threads);
  };
}
