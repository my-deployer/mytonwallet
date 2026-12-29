import '../util/bigintPatch';

import type { ApiHistoryList, ApiNft, ApiPerpsOperation, ApiTransactionActivity } from '../api/types';
import type { GlobalState, YearRecapEntry } from './types';

import { CURRENCIES, GLOBAL_STATE_CACHE_KEY, TONCOIN } from '../config';
import { DAY, HOUR, MINUTE, SECOND } from '../util/dateFormat';
import { buildTokenId } from '../util/tokenId';
import * as tokenDatabase from '../api/db/dexie';
import {
  cacheExplorerCard, initCache, loadCache, loadExplorerCard, loadLegacyTokenAliasesFor, persistCache,
  prepareTokenIdMigration, resolveCachedTokenIdentifier,
} from './cache';
import { getActions, getGlobal, setGlobal } from './index';
import { INITIAL_STATE, STATE_VERSION } from './initialState';

const ACCOUNT_ID = '0-mainnet';
const CURRENT_TOKEN_ID = 'ton-current-token';
const UNUSED_TOKEN_ID = 'ton-unused-token';
const RECENT_TOKEN_ID = 'ton-recent-token';
const TOKEN_MIGRATION_JOURNAL_KEY = `${GLOBAL_STATE_CACHE_KEY}:token-id-migration`;
const ACCOUNT = { type: 'view', byChain: { ton: { address: 'EQwallet' } } };

describe('loadCache', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    // A journal that reached a prototype would leak into every later test
    delete (Object.prototype as Record<string, unknown>).polluted;
  });

  function cacheGlobal(partial: Record<string, unknown>) {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify({
      stateVersion: STATE_VERSION,
      ...partial,
    }));
  }

  it.each([
    ['the published card', 'EQwallet', 'EQcard'],
    ['a different owner', 'EQother', undefined],
    ['an older local selection', undefined, undefined],
  ])('restores a view wallet with %s', (_, publicCardOwner, expected) => {
    const cardBackgroundNft = { address: 'EQcard', ownerAddress: 'EQwallet' } as ApiNft;
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { ...ACCOUNT, type: 'view' } } },
      byAccountId: { [ACCOUNT_ID]: {} },
      settings: {
        ...INITIAL_STATE.settings,
        byAccountId: { [ACCOUNT_ID]: { cardBackgroundNft, publicCardOwner } },
      },
    });
    persistCache();
    const restored = loadCache(INITIAL_STATE).settings.byAccountId[ACCOUNT_ID];
    expect(restored.cardBackgroundNft?.address).toBe(expected);
  });

  it('keeps only the current public explorer card for the matching address in this tab', () => {
    const card = { address: 'EQcard', ownerAddress: 'EQwallet', metadata: { mtwCardId: 12 } } as ApiNft;
    cacheExplorerCard(card);
    expect(loadExplorerCard('EQwallet')).toEqual(card);
    expect(loadExplorerCard('EQother')).toBeUndefined();
    cacheExplorerCard();
    expect(loadExplorerCard('EQwallet')).toBeUndefined();
  });

  it('runs the original single-account migrations before converting token identities', () => {
    cacheGlobal({
      stateVersion: 1,
      addresses: { byAccountId: { '0-ton-mainnet': 'EQlegacy' } },
      currentTransfer: { tokenSlug: 'toncoin' },
      balances: { byAccountId: { '0-ton-mainnet': { bySlug: { toncoin: '123' } } } },
      currentTokenSlug: 'toncoin',
      currentTokenPeriod: '1D',
      tokenInfo: { bySlug: { toncoin: { slug: 'toncoin', chain: 'ton', symbol: 'TON' } } },
      settings: { langCode: 'en' },
    });
    const loaded = loadCache(INITIAL_STATE);
    expect(loaded.stateVersion).toBe(STATE_VERSION);
    expect(loaded.byAccountId['0-ton-mainnet'].currentTokenId).toBe('ton:native');
    expect(loaded.byAccountId['0-ton-mainnet'].balances?.byTokenId).toEqual({ 'ton:native': 123n });
    expect(loaded.accounts!.byId['0-ton-mainnet'].byChain.ton?.address).toBe('EQlegacy');
    expect(loaded.tokenInfo.byTokenId['ton:native']).toMatchObject({ tokenId: 'ton:native', chain: 'ton' });
  });

  it('loads a version 67 cache with full token metadata into the canonical model', () => {
    const address = '0x00000000efe302beaa2b3e6e1b18d08d69a9012a';
    const baseId = buildTokenId('base', address);
    const ethereumId = buildTokenId('ethereum', address);
    cacheGlobal({
      stateVersion: 67,
      tokenInfo: { bySlug: {
        'base-0x00000000': { slug: 'base-0x00000000', chain: 'base', tokenAddress: address, symbol: 'T', name: 'T' },
        'ethereum-0x00000000': {
          slug: 'ethereum-0x00000000', chain: 'ethereum', tokenAddress: address, symbol: 'T', name: 'T',
        },
      } },
      settings: { ...INITIAL_STATE.settings, byAccountId: { [ACCOUNT_ID]: {
        pinnedSlugs: ['toncoin', 'base-0x00000000', 'ethereum-0x00000000'],
      } } },
      byAccountId: { [ACCOUNT_ID]: {
        balances: { bySlug: { toncoin: 1n, 'base-0x00000000': 2n, 'ethereum-0x00000000': 3n } },
        activities: { byId: { tx: { kind: 'transaction', slug: 'base-0x00000000' } },
          idsBySlug: { 'base-0x00000000': ['tx'] } },
        recentTokenSlugs: ['ethereum-0x00000000', 'toncoin'],
      } },
    });
    const loaded = loadCache(INITIAL_STATE);
    expect(loaded.stateVersion).toBe(STATE_VERSION);
    expect(loaded.byAccountId[ACCOUNT_ID].balances?.byTokenId).toEqual({
      'ton:native': 1n, [baseId]: 2n, [ethereumId]: 3n,
    });
    expect(loaded.settings.byAccountId[ACCOUNT_ID].pinnedItemIds).toEqual(['ton:native', baseId, ethereumId]);
    expect(loaded.byAccountId[ACCOUNT_ID].activities?.idsByTokenId).toEqual({ [baseId]: ['tx'] });
    expect(loaded.byAccountId[ACCOUNT_ID].activities?.byId.tx).toMatchObject({ tokenId: baseId });
    expect(loaded.byAccountId[ACCOUNT_ID].recentTokenIds).toEqual([ethereumId, 'ton:native']);
    expect(loaded.tokenInfo.byTokenId[baseId]).toMatchObject({ tokenId: baseId, chain: 'base' });
  });

  it('recovers preferences when persisted ownership becomes available on a later launch', async () => {
    const id = buildTokenId('base', '0x00000000efe302beaa2b3e6e1b18d08d69a9012a');
    const aliases = jest.spyOn(tokenDatabase, 'loadLegacyTokenAliases').mockResolvedValue({});
    await prepareTokenIdMigration();
    cacheGlobal({ stateVersion: 67, byAccountId: { [ACCOUNT_ID]: {} },
      settings: { ...INITIAL_STATE.settings, byAccountId: {
        [ACCOUNT_ID]: { importedSlugs: ['base-0x00000000'] },
      } } });
    const first = loadCache(INITIAL_STATE);
    expect(first.settings.byAccountId[ACCOUNT_ID].importedTokenIds).toEqual([]);
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(first));
    aliases.mockResolvedValue({ 'base-0x00000000': id });
    await prepareTokenIdMigration();
    const recovered = loadCache(INITIAL_STATE);
    expect(recovered.settings.byAccountId[ACCOUNT_ID].importedTokenIds).toEqual([id]);
    aliases.mockResolvedValue({});
    await prepareTokenIdMigration();
  });

  it('restores a deferred balance as a bigint on a later launch', async () => {
    const id = buildTokenId('base', '0x00000000efe302beaa2b3e6e1b18d08d69a9012a');
    const aliases = jest.spyOn(tokenDatabase, 'loadLegacyTokenAliases').mockResolvedValue({});
    await prepareTokenIdMigration();
    cacheGlobal({ stateVersion: 67, settings: INITIAL_STATE.settings, byAccountId: { [ACCOUNT_ID]: {
      balances: { bySlug: { toncoin: 1n, 'base-0x00000000': 2n } },
    } } });
    const first = loadCache(INITIAL_STATE);
    expect(first.byAccountId[ACCOUNT_ID].balances?.byTokenId).toEqual({ 'ton:native': 1n });
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(first));
    aliases.mockResolvedValue({ 'base-0x00000000': id });
    await prepareTokenIdMigration();
    const recovered = loadCache(INITIAL_STATE);
    expect(recovered.byAccountId[ACCOUNT_ID].balances?.byTokenId).toEqual({ 'ton:native': 1n, [id]: 2n });
    aliases.mockResolvedValue({});
    await prepareTokenIdMigration();
  });

  it('starts without the aliases of legacy token IDs once the cache has migrated them', async () => {
    const aliases = jest.spyOn(tokenDatabase, 'loadLegacyTokenAliases').mockResolvedValue({});
    cacheGlobal({ settings: INITIAL_STATE.settings });

    await prepareTokenIdMigration();

    expect(aliases).not.toHaveBeenCalled();
  });

  it('migrates a version 67 cache with the aliases of legacy token IDs', async () => {
    const id = buildTokenId('base', '0x00000000efe302beaa2b3e6e1b18d08d69a9012a');
    jest.spyOn(tokenDatabase, 'loadLegacyTokenAliases').mockResolvedValue({ 'base-0x00000000': id });
    cacheGlobal({ stateVersion: 67, settings: INITIAL_STATE.settings, byAccountId: { [ACCOUNT_ID]: {
      balances: { bySlug: { toncoin: 1n, 'base-0x00000000': 2n } },
    } } });

    await prepareTokenIdMigration();

    const loaded = loadCache(INITIAL_STATE);
    expect(loaded.byAccountId[ACCOUNT_ID].balances?.byTokenId).toEqual({ 'ton:native': 1n, [id]: 2n });
    localStorage.clear();
    await prepareTokenIdMigration();
  });

  it.each([
    ['no value', {}],
    ['a value that is no token', { value: 42 }],
    ['a record with no value', { isRecord: true }],
    ['a path outside the state', { path: ['__proto__', 'polluted'], value: 'toncoin' }],
  ])('restores nothing from a journal entry with %s and retires it', async (_, entry) => {
    jest.spyOn(tokenDatabase, 'loadLegacyTokenAliases').mockResolvedValue({});
    const settings = { ...INITIAL_STATE.settings, byAccountId: { [ACCOUNT_ID]: { pinnedItemIds: ['ton:native'] } } };
    cacheGlobal({ settings });
    localStorage.setItem(TOKEN_MIGRATION_JOURNAL_KEY, JSON.stringify([
      { path: ['settings', 'byAccountId', ACCOUNT_ID, 'pinnedItemIds', '0'], ...entry },
    ]));
    await prepareTokenIdMigration();

    expect(loadCache(INITIAL_STATE).settings.byAccountId[ACCOUNT_ID].pinnedItemIds).toEqual(['ton:native']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(localStorage.getItem(TOKEN_MIGRATION_JOURNAL_KEY)).toBeNull();
  });

  it.each(['{', 'null', '[1]'])('opens the wallet and forgets a journal of deferred references of %s', (journal) => {
    cacheGlobal({ settings: INITIAL_STATE.settings, accounts: { byId: { [ACCOUNT_ID]: ACCOUNT } } });
    localStorage.setItem(TOKEN_MIGRATION_JOURNAL_KEY, journal);

    expect(loadCache(INITIAL_STATE).accounts?.byId).toEqual({ [ACCOUNT_ID]: ACCOUNT });
    expect(localStorage.getItem(TOKEN_MIGRATION_JOURNAL_KEY)).toBeNull();
  });

  it('opens the wallet and keeps saving the cache when the journal cannot be saved', () => {
    cacheGlobal({
      stateVersion: 67,
      settings: INITIAL_STATE.settings,
      accounts: { byId: { [ACCOUNT_ID]: ACCOUNT } },
      currentAccountId: ACCOUNT_ID,
      // A token that the migration cannot identify without the database, so its balance goes to the journal
      byAccountId: { [ACCOUNT_ID]: { balances: { bySlug: { toncoin: 1n, 'base-0x00000000': 2n } } } },
    });
    // A journal of an earlier launch that the refused write would leave behind
    localStorage.setItem(TOKEN_MIGRATION_JOURNAL_KEY, JSON.stringify([{ path: ['settings', 'stale'], value: 'x' }]));
    const { setItem } = Storage.prototype;
    // A browser refuses a write past the origin's storage quota
    function save(this: Storage, key: string, value: string) {
      if (key === TOKEN_MIGRATION_JOURNAL_KEY) throw new DOMException('Full', 'QuotaExceededError');
      setItem.call(this, key, value);
    }
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(save);

    const loaded = loadCache(INITIAL_STATE);
    expect(loaded.accounts?.byId).toEqual({ [ACCOUNT_ID]: ACCOUNT });
    expect(loaded.byAccountId[ACCOUNT_ID].balances?.byTokenId).toEqual({ 'ton:native': 1n });
    expect(localStorage.getItem(TOKEN_MIGRATION_JOURNAL_KEY)).toBeNull();
    setGlobal(loaded);
    expect(persistCache()).toBe(true);
    expect(loadCache(INITIAL_STATE)).toMatchObject({ stateVersion: STATE_VERSION, accounts: loaded.accounts });
  });

  it('resolves a legacy token ID to the token of its database alias, not one with its address prefix', async () => {
    const ownerId = buildTokenId('base', '0x00000000efe302beaa2b3e6e1b18d08d69a9012a');
    const lookalikeAddress = '0x0000000011111111111111111111111111111111';
    const lookalikeId = buildTokenId('base', lookalikeAddress);
    await prepareTokenIdMigration();
    jest.spyOn(tokenDatabase, 'loadLegacyTokenAliases').mockResolvedValue({ 'base-0x00000000': ownerId });
    const global = {
      ...INITIAL_STATE,
      tokenInfo: { byTokenId: {
        [lookalikeId]: { tokenId: lookalikeId, chain: 'base', tokenAddress: lookalikeAddress },
      } },
    } as unknown as GlobalState;

    const aliases = await loadLegacyTokenAliasesFor(['base-0x00000000']);

    expect(resolveCachedTokenIdentifier('base-0x00000000', global, aliases)).toBe(ownerId);
  });

  it('keeps existing EVM NFT hide/show choices when provider keys become lowercase', () => {
    const legacyAddress = '0x000000000000888741B254d37e1b27128AfEAaBC/'
      + '5261405894391250505533265397778618870761357154713600';
    const tonAddress = 'EQ-caseSensitiveAddress';
    cacheGlobal({
      stateVersion: 65,
      byAccountId: {
        [ACCOUNT_ID]: {
          blacklistedNftAddresses: [legacyAddress, tonAddress],
          whitelistedNftAddresses: [legacyAddress],
          activities: { byId: { transfer: { kind: 'transaction', nft: { address: legacyAddress } } } },
        },
        'another-account': { whitelistedNftAddresses: [tonAddress] },
      },
    });

    const cached = loadCache(INITIAL_STATE);
    const state = cached.byAccountId[ACCOUNT_ID];
    expect(state.blacklistedNftAddresses).toEqual([legacyAddress.toLowerCase(), tonAddress]);
    expect(state.whitelistedNftAddresses).toEqual([legacyAddress.toLowerCase()]);
    expect((state.activities?.byId.transfer as ApiTransactionActivity).nft?.address).toBe(legacyAddress.toLowerCase());
    expect(cached.byAccountId['another-account'].whitelistedNftAddresses).toEqual([tonAddress]);
  });

  it('accepts account caches from before Perps operation persistence', () => {
    cacheGlobal({ byAccountId: { [ACCOUNT_ID]: { savedAddresses: [] } } });
    expect(loadCache(INITIAL_STATE).byAccountId[ACCOUNT_ID].perpsOperations).toBeUndefined();
  });

  it('accepts caches from before the search kept its recent items', () => {
    cacheGlobal({ byAccountId: { [ACCOUNT_ID]: { browserHistory: ['https://example.com'] } } });

    const cached = loadCache(INITIAL_STATE);
    expect(cached.byAccountId[ACCOUNT_ID]).toEqual({ browserHistory: ['https://example.com'] });
    expect(cached.settings.searchEmptySectionModes).toBeUndefined();
  });

  it('replaces a cached rate that Big cannot parse', () => {
    cacheGlobal({ currencyRates: { ...INITIAL_STATE.currencyRates, TON: 'Infinity' } });

    expect(loadCache(INITIAL_STATE).currencyRates.TON).toBe(CURRENCIES.TON.fallbackRate);
  });

  it('keeps a cached rate that is usable', () => {
    cacheGlobal({ currencyRates: { ...INITIAL_STATE.currencyRates, TON: '0.734524104' } });

    expect(loadCache(INITIAL_STATE).currencyRates.TON).toBe('0.734524104');
  });

  it('restores every currency when the cache holds none', () => {
    cacheGlobal({ currencyRates: {} });

    expect(loadCache(INITIAL_STATE).currencyRates).toEqual(INITIAL_STATE.currencyRates);
  });

  it('restores only fresh price history, apart from the history of this session', () => {
    const freshHistory = buildPriceHistory(HOUR);
    cacheGlobal({
      tokenPriceHistory: {
        byTokenId: {
          [TONCOIN.tokenId]: { '1Y': freshHistory, '1D': buildPriceHistory(DAY) },
          [UNUSED_TOKEN_ID]: { '1Y': [] },
        },
      },
    });

    expect(loadCache(INITIAL_STATE).tokenPriceHistory).toEqual({
      byTokenId: {},
      restoredByTokenId: { [TONCOIN.tokenId]: { '1Y': freshHistory } },
    });
  });
});

describe('persistCache', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    localStorage.clear();
  });

  it('restores a standalone deposit for status polling before the source transfer confirms', () => {
    const id = 'payment:0:local';
    const payment = {
      source: 'nearIntents' as const, swapId: 'payment', depositAddress: 'vault', depositMemo: 'memo',
      status: 'pending' as const,
    };
    const transfer: ApiTransactionActivity = {
      id, kind: 'transaction', type: 'perps_deposit', status: 'pendingTrusted', timestamp: 1, isIncoming: false,
      tokenId: TONCOIN.tokenId, amount: -10n, fromAddress: 'sender', toAddress: 'vault', normalizedAddress: 'vault',
      fee: 1n,
      extra: { perpsDeposit: payment },
    };
    setGlobal({
      ...INITIAL_STATE, currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: {} } } },
      byAccountId: { [ACCOUNT_ID]: { activities: { byId: { [id]: transfer }, idsMain: [id] } } },
    });

    persistCache();
    const restored = loadCache(INITIAL_STATE).byAccountId[ACCOUNT_ID].activities!;
    expect(restored.localActivityIds).toEqual([id]);
    expect(restored.byId[id].extra?.perpsDeposit).toEqual(payment);
  });

  it('forgets the features the backend turned on, and keeps the other restrictions', () => {
    setGlobal({
      ...INITIAL_STATE, currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: {} } } },
      restrictions: { ...INITIAL_STATE.restrictions, countryCode: 'DE', enabledFeatures: ['mobileStoreLinks'] },
    });

    persistCache();
    const { restrictions } = loadCache(INITIAL_STATE);
    expect(restrictions.countryCode).toBe('DE');
    expect(restrictions.enabledFeatures).toBeUndefined();
  });

  it('restores pending Perps operations and exact reduction amounts after relaunch', () => {
    const operation: ApiPerpsOperation = {
      id: 'reduce-1', accountId: ACCOUNT_ID, assetId: 'hyperliquid:hl:BTC', kind: 'reduce',
      state: 'partial', stage: 'withdrawal', createdAt: 1, orderId: 123,
      withdrawalRequestedAmount: '5.123456',
    };
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: {} } } },
      byAccountId: { [ACCOUNT_ID]: { perpsOperations: { [operation.id]: operation } } },
    });

    persistCache();

    expect(loadCache(INITIAL_STATE).byAccountId[ACCOUNT_ID].perpsOperations).toEqual({
      [operation.id]: operation,
    });
  });

  it.each([
    ['restores the year recap after a relaunch in its season', new Date(2027, 0, 31), true],
    ['drops the year recap once its season is over', new Date(2027, 1, 1), false],
  ])('%s', (_, date, isRestored) => {
    jest.useFakeTimers({ now: date });
    const yearRecap: YearRecapEntry = {
      recap: {
        year: 2026, swapCount: 1, topSwapTokenIds: ['ton:native'], sentCount: 2, receivedCount: 3, favoriteChain: 'ton',
        boughtStarCount: 50, giftCount: 1, stakingProfit: '12.43', peakBalance: { timestamp: 1, value: 2 },
        balanceHistory: [[1, 2]], isPartial: true,
      },
      baseCurrency: 'USD',
      addressByChain: { ton: 'EQwallet' },
    };
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: {} } } },
      byAccountId: { [ACCOUNT_ID]: { yearRecap } },
    });

    persistCache();
    const restored = loadCache(INITIAL_STATE).byAccountId[ACCOUNT_ID].yearRecap;
    jest.useRealTimers();

    expect(restored).toEqual(isRestored ? { ...yearRecap, isFromLastLaunch: true } : undefined);
    expect(getGlobal().byAccountId[ACCOUNT_ID].yearRecap).toEqual(yearRecap);
  });

  it.each([undefined, { dislike: true }])('keeps agent and support reaction toasts after relaunch (%j)', (
    shownSupport,
  ) => {
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: {} } } },
      settings: {
        ...INITIAL_STATE.settings,
        shownAgentFeedbackToasts: { like: true },
        shownAgentSupportFeedbackToasts: shownSupport,
      },
    });

    persistCache();

    const { settings } = loadCache(INITIAL_STATE);
    expect(settings.shownAgentFeedbackToasts).toEqual({ like: true });
    expect(settings.shownAgentSupportFeedbackToasts).toEqual(shownSupport);
  });

  it('stores the Futures snapshot and trade evidence, but not the history of the session', () => {
    const snapshot = {
      positions: [], totalEquity: '0', totalPnl: '0', timestamp: 1, unavailableDexs: [],
    };
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: {} } } },
      byAccountId: {
        [ACCOUNT_ID]: {
          perps: {
            snapshot,
            hasActivityHistory: true,
            isSnapshotLoadFailed: true,
            history: { fills: [], fetchedAt: 1 },
            marketDetailById: {},
          },
        },
      },
    });

    persistCache();

    expect(loadCache(INITIAL_STATE).byAccountId[ACCOUNT_ID].perps).toEqual({ snapshot, hasActivityHistory: true });
  });

  it('stores that the account has never traded', () => {
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: {} } } },
      byAccountId: { [ACCOUNT_ID]: { perps: { hasActivityHistory: false } } },
    });

    persistCache();

    expect(loadCache(INITIAL_STATE).byAccountId[ACCOUNT_ID].perps).toEqual({ hasActivityHistory: false });
  });

  it('keeps the recent items of the search after relaunch, while the search itself closes', () => {
    const accountState = {
      browserHistory: ['https://example.com'],
      browserHistoryDatesByUrl: { 'https://example.com': 1 },
      recentTokenIds: [RECENT_TOKEN_ID],
      recentPerpsAssetIds: ['hyperliquid:hl:BTC'],
      searchHistory: [{ query: 'wallet', date: 2 }],
      searchSelections: { [`token:${RECENT_TOKEN_ID}`]: [1, 2] },
    };
    // The account neither holds the recent token nor has traded it
    const recentToken = { ...TONCOIN, tokenId: RECENT_TOKEN_ID, percentChange24h: 0 };
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: {} } } },
      byAccountId: { [ACCOUNT_ID]: accountState },
      tokenInfo: { byTokenId: { [RECENT_TOKEN_ID]: recentToken } },
      settings: { ...INITIAL_STATE.settings, searchEmptySectionModes: { tokens: 'suggested' } },
      search: { isOpen: true, query: 'wallet' },
    });

    persistCache();

    const cached = loadCache(INITIAL_STATE);
    expect(cached.byAccountId[ACCOUNT_ID]).toMatchObject(accountState);
    expect(cached.tokenInfo.byTokenId[RECENT_TOKEN_ID]).toEqual(recentToken);
    expect(cached.settings.searchEmptySectionModes).toEqual({ tokens: 'suggested' });
    expect(cached.search).toBeUndefined();
  });

  it.each([
    ['resumes a card minting after relaunch', 23 * HOUR, 1_700_000_000_000, ['earlier-refund-hash']],
    ['forgets a card minting that has waited 24 hours', DAY, undefined, undefined],
  ])('%s', (_, waited, restoredSubmittedAt, restoredPriorResultIds) => {
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: {} } } },
      byAccountId: {
        [ACCOUNT_ID]: { cardMintSubmittedAt: 1_700_000_000_000, cardMintPriorResultIds: ['earlier-refund-hash'] },
      },
    });
    jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000 + waited);

    persistCache();

    const restored = loadCache(INITIAL_STATE).byAccountId[ACCOUNT_ID];
    expect(restored.cardMintSubmittedAt).toBe(restoredSubmittedAt);
    expect(restored.cardMintPriorResultIds).toEqual(restoredPriorResultIds);
  });

  it('stores price history of the selected period, preferring the history of this session', () => {
    const sessionHistory = buildPriceHistory(MINUTE);
    const restoredHistory = buildPriceHistory(HOUR);
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: {} } } },
      byAccountId: { [ACCOUNT_ID]: { currentTokenId: CURRENT_TOKEN_ID, currentTokenPeriod: '1Y' } },
      tokenPriceHistory: {
        byTokenId: {
          [TONCOIN.tokenId]: { '1Y': sessionHistory, '1D': sessionHistory },
        },
        restoredByTokenId: {
          [TONCOIN.tokenId]: { '1Y': restoredHistory },
          [CURRENT_TOKEN_ID]: { '1Y': restoredHistory },
          [UNUSED_TOKEN_ID]: { '1Y': restoredHistory },
        },
      },
    });

    persistCache();

    const cached = JSON.parse(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)!) as GlobalState;
    expect(cached.tokenPriceHistory).toEqual({
      byTokenId: {
        [TONCOIN.tokenId]: { '1Y': sessionHistory },
        [CURRENT_TOKEN_ID]: { '1Y': restoredHistory },
      },
      restoredByTokenId: {},
    });
  });
});

function buildPriceHistory(age: number): ApiHistoryList {
  const lastTimestamp = Math.round((Date.now() - age) / SECOND);

  return [[lastTimestamp - DAY / SECOND, 1], [lastTimestamp, 2]];
}

describe('caching of a changed account list', () => {
  const ADDED_ID = '1-mainnet';
  const account = { type: 'mnemonic', byChain: { ton: { address: 'EQwallet' } } } as const;

  function setAccounts(accountIds: string[]) {
    setGlobal({
      ...getGlobal(),
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: Object.fromEntries(accountIds.map((id) => [id, account])) },
    });
  }

  // The type of an action hides the promise that settles with its handlers
  const dispatch = (name: 'afterSignIn' | 'afterSignOut' | 'cancelCaching') => (
    getActions()[name]() as unknown as Promise<void>
  );
  const readCachedIds = () => Object.keys(JSON.parse(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)!).accounts.byId);

  beforeAll(initCache);

  beforeEach(async () => {
    jest.useFakeTimers();
    setGlobal(INITIAL_STATE);
    setAccounts([ACCOUNT_ID]);
    await dispatch('afterSignIn');
    // Uses up the immediate call of the throttled update
    setAccounts([ACCOUNT_ID]);
    jest.advanceTimersByTime(100);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await dispatch('cancelCaching');
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    localStorage.clear();
  });

  it('saves an added and a removed account at once', async () => {
    setAccounts([ACCOUNT_ID, ADDED_ID]);
    jest.advanceTimersByTime(100);
    expect(readCachedIds()).toEqual([ACCOUNT_ID]);

    await dispatch('afterSignIn');
    expect(readCachedIds()).toEqual([ACCOUNT_ID, ADDED_ID]);

    setAccounts([ACCOUNT_ID]);
    await dispatch('afterSignOut');
    expect(readCachedIds()).toEqual([ACCOUNT_ID]);
  });

  it('writes nothing once caching is cancelled', async () => {
    await dispatch('cancelCaching');
    localStorage.clear();

    await dispatch('afterSignOut');

    expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBeNull();
  });

  it('goes on when the storage is full', async () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });

    await expect(dispatch('afterSignOut')).resolves.toBeUndefined();
    await expect(dispatch('afterSignIn')).resolves.toBeUndefined();
  });
});
