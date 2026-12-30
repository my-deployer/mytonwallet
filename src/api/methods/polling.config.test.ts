import type {
  ApiAccountAny, ApiBalanceByTokenId, ApiChain, ApiForeignStakingProvider, ApiSwapActivity,
  ApiUpdateAccountBanners, ApiUpdateAccountConfig, ApiUpdateConfig, OnApiUpdate,
} from '../types';

import { MYWALLET_CARDS_COLLECTION, TONCOIN, TONSTAKERS_JETTON, TRC20_USDT_MAINNET } from '../../config';
import * as chainUtils from '../../util/chain';
import Deferred from '../../util/Deferred';
import { setIsAppFocused } from '../../util/focusAwareDelay';
import { logDebugError } from '../../util/logs';
import { buildTokenId } from '../../util/tokenId';
import * as windowProvider from '../../util/windowProvider/connector';
import {
  applyPendingBalances, capturePendingTransferBalances, clearPendingBalances, registerPendingTransfer,
} from '../common/pendingBalances';
import { MINUTE } from '../constants';
import { setEnvironment } from '../environment';

const mockSubmitTransfer = jest.fn().mockResolvedValue({ error: 'chain-reached' });
const mockCallBackendGet = jest.fn();
const mockCallBackendPost = jest.fn();
const mockFetchActivitySlice = jest.fn();
const mockFetchNft = jest.fn();
const mockForeign = jest.fn();
const mockStakingCommon = jest.fn();
const mockAccount = jest.fn();
const mockAccounts = jest.fn();
const mockRefreshMfaStateAndNotify = jest.fn();
const mockSetPerpsAssetsUpdater = jest.fn();
const mockLoadPerpsAssetsCache = jest.fn();
const mockRefreshPerpsAssets = jest.fn();
const mockOnUpdate = jest.fn<void, Parameters<OnApiUpdate>>();
const mockSetupActivePolling = jest.fn(
  (_accountId: string, _account: ApiAccountAny, _onUpdate: OnApiUpdate) => jest.fn(),
);
const mockSetupInactivePolling = jest.fn(
  (_accountId: string, _account: ApiAccountAny, _onUpdate: OnApiUpdate) => jest.fn(),
);
let mockNoExtraFeatures = true;
let mockUseRealPollingLoop = false;
let mockIsAirApp = false;
const mockStopAddonPolling = jest.fn();
const mockSetupAddonPolling = jest.fn(() => ({ stop: mockStopAddonPolling }));

jest.mock('idb-keyval', () => ({ ...jest.requireActual('idb-keyval'), set: jest.fn() }));

jest.mock('../../config', () => ({
  ...jest.requireActual('../../config'),
  get IS_AIR_APP() { return mockIsAirApp; },
  get NO_EXTRA_FEATURES() { return mockNoExtraFeatures; },
}));

jest.mock('../../util/logs', () => ({
  ...jest.requireActual('../../util/logs'), logDebugError: jest.fn(),
}));

jest.mock('../chains/ton/toncenter/nfts', () => ({
  fetchNftByAddress: (...args: unknown[]) => mockFetchNft(...args),
}));

jest.mock('../chains', () => ({
  __esModule: true,
  default: {
    ton: {
      createCardSync: jest.requireActual('../chains/ton/cardSync').createCardSync,
      submitGasfullTransfer: mockSubmitTransfer,
      submitGaslessTransfer: mockSubmitTransfer,
      setupActivePolling: mockSetupActivePolling,
      setupInactivePolling: mockSetupInactivePolling,
    },
    ethereum: {
      setupActivePolling: mockSetupActivePolling,
      setupInactivePolling: mockSetupInactivePolling,
    },
    arbitrum: {
      setupActivePolling: mockSetupActivePolling,
      setupInactivePolling: mockSetupInactivePolling,
    },
  },
}));

jest.mock('./optional', () => ({
  requireAgentV2Lifecycle: () => ({
    reconcileAgentV2ProtocolVersion: jest.fn().mockResolvedValue(undefined),
    resolveAgentV2ProtocolVersionForRouting: (version?: string) => version,
  }),
  requireMfaMethods: () => ({
    refreshMfaStateAndNotify: (...args: unknown[]) => mockRefreshMfaStateAndNotify(...args),
  }),
  requireStakingMethods: () => ({
    fetchStakingForeign: (...args: unknown[]) => mockForeign(...args),
    tryUpdateStakingCommonData: jest.fn().mockResolvedValue(undefined),
  }),
  requireSwapMethods: () => ({ swapGetAssetsText: jest.fn().mockResolvedValue('[]') }),
  requirePerpsAssets: () => ({
    setPerpsAssetsUpdater: (...args: unknown[]) => mockSetPerpsAssetsUpdater(...args),
    loadPerpsAssetsCache: (...args: unknown[]) => mockLoadPerpsAssetsCache(...args),
    refreshPerpsAssets: (...args: unknown[]) => mockRefreshPerpsAssets(...args),
  }),
  requirePerpsPositions: () => ({ setupPerpsPositionsPolling: () => undefined }),
}));

jest.mock('../addons', () => ({
  getApiAddon: () => ({
    methods: {},
    isEnabled: (config: { enabledFeatures?: string[] }) => config.enabledFeatures?.includes('extra') ?? false,
    setupAccountPolling: mockSetupAddonPolling,
    getConfigFields: (isEnabled: boolean) => ({ isExtraEnabled: isEnabled }),
  }),
}));

jest.mock('../common/accounts', () => ({
  fetchStoredAddress: () => Promise.resolve('wallet-address'),
  fetchStoredAccount: (...args: unknown[]) => mockAccount(...args),
  fetchStoredChainAccount: (...args: unknown[]) => mockAccount(...args),
  fetchMaybeStoredAccount: (...args: unknown[]) => mockAccount(...args),
  fetchStoredAccounts: () => mockAccounts(),
  doesAccountHaveChain: (account: ApiAccountAny, chain: keyof ApiAccountAny['byChain']) => (
    Boolean(account.byChain[chain])
  ),
}));

jest.mock('../common/addresses', () => ({
  tryUpdateKnownAddresses: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../common/backend', () => ({
  addBackendHeadersToSocketUrl: jest.fn(),
  callBackendGet: (...args: unknown[]) => mockCallBackendGet(...args),
  callBackendPost: (...args: unknown[]) => mockCallBackendPost(...args),
}));

jest.mock('../transport/BackendTransportSdk', () => ({
  getBackendTransportSdk: () => ({ fetchActivitySlice: mockFetchActivitySlice }),
}));

jest.mock('../common/cache', () => ({
  ...jest.requireActual('../common/cache'),
  getBackendConfigCacheSync: jest.fn().mockReturnValue({}),
  getStakingCommonCacheSync: jest.fn(),
  getStakingCommonCache: (...args: unknown[]) => mockStakingCommon(...args),
}));

jest.mock('../common/polling/utils', () => ({
  pollingLoop: (options: { poll: () => Promise<void> }) => (mockUseRealPollingLoop
    ? jest.requireActual('../common/polling/utils').pollingLoop(options)
    : { poll: options.poll, stop: jest.fn() }),
}));

jest.mock('../common/tokens', () => ({
  getTokenById: jest.fn((tokenId: string) => ({ chain: 'ton', tokenAddress: tokenId })),
  buildTokenId: (...args: unknown[]) => jest.requireActual('../common/tokens').buildTokenId(...args),
  fetchNonBackendTokenDetails: jest.fn().mockResolvedValue([]),
  loadTokensCache: jest.fn().mockResolvedValue(undefined),
  pauseTokenUpdates: jest.fn(),
  resumeTokenUpdates: jest.fn(),
  sendUpdateTokens: jest.fn(),
  tokensPreload: { promise: Promise.resolve() },
  updateTokens: jest.fn(),
  updateTokensFromBackend: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../storages', () => ({
  storage: {
    getItem: jest.fn().mockResolvedValue(undefined),
    setItem: jest.fn().mockResolvedValue(undefined),
    removeItem: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock('./preload', () => ({
  resolveDataPreloadPromise: jest.fn(),
}));

// Loading the module takes longer than the time limit of a test on a busy runner
beforeAll(async () => {
  await import('./polling');
}, 30_000);

describe('Perps catalogue polling', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockNoExtraFeatures = false;
    mockUseRealPollingLoop = true;
    mockAccounts.mockReset().mockResolvedValue({});
    mockCallBackendGet.mockReset().mockResolvedValue({});
    mockSetPerpsAssetsUpdater.mockClear();
    mockLoadPerpsAssetsCache.mockReset().mockResolvedValue(undefined);
    mockRefreshPerpsAssets.mockReset().mockResolvedValue({ assetsByChain: {} });
  });

  afterEach(async () => {
    const { destroyPolling } = await import('./polling');
    await destroyPolling();
    mockNoExtraFeatures = true;
    mockUseRealPollingLoop = false;
    setEnvironment({});
    mockCallBackendGet.mockReset();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('restores the catalogue and refreshes it every minute in the iOS app', async () => {
    setEnvironment({ isIosApp: true });
    mockCallBackendGet.mockResolvedValue({ enabledFeatures: ['futures'] });
    const { initPolling } = await import('./polling');
    initPolling(mockOnUpdate);

    await jest.advanceTimersByTimeAsync(0);
    expect(mockLoadPerpsAssetsCache).toHaveBeenCalledTimes(1);
    expect(mockRefreshPerpsAssets).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(mockRefreshPerpsAssets).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a string', 'mobileStoreLinksDisabled', undefined],
    ['a list with other values', ['ledgerChains', 1, {}], ['ledgerChains']],
  ])('hands the clients only feature names when the backend sends %s', async (_, enabledFeatures, expected) => {
    mockCallBackendGet.mockResolvedValue({ enabledFeatures });
    const { initPolling, tryUpdateConfig } = await import('./polling');
    initPolling(mockOnUpdate);
    await tryUpdateConfig();

    expect(mockOnUpdate.mock.lastCall?.[0]).toMatchObject({ type: 'updateConfig', enabledFeatures: expected });
  });

  it.each([
    ['missing', {}],
    ['empty', { enabledFeatures: [] }],
  ] as const)('stops iOS catalogue reads when the feature list becomes %s', async (_, withdrawnConfig) => {
    setEnvironment({ isIosApp: true });
    const { initPolling, tryUpdateConfig } = await import('./polling');
    initPolling(mockOnUpdate);
    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(mockRefreshPerpsAssets).not.toHaveBeenCalled();
    expect(mockOnUpdate).toHaveBeenCalledWith(expect.objectContaining({
      type: 'updateConfig', isFuturesEnabled: false,
    }));

    mockCallBackendGet.mockResolvedValue({ enabledFeatures: ['futures'] });
    await tryUpdateConfig();
    expect(mockOnUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'updateConfig', enabledFeatures: ['futures'],
    }));
    await jest.advanceTimersByTimeAsync(0);
    expect(mockRefreshPerpsAssets).toHaveBeenCalledTimes(1);

    await tryUpdateConfig();
    await jest.advanceTimersByTimeAsync(0);
    expect(mockLoadPerpsAssetsCache).toHaveBeenCalledTimes(1);
    expect(mockRefreshPerpsAssets).toHaveBeenCalledTimes(1);

    mockCallBackendGet.mockResolvedValue(withdrawnConfig);
    await tryUpdateConfig();
    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(mockRefreshPerpsAssets).toHaveBeenCalledTimes(1);
  });

  it('does not read the catalogue on other clients but still publishes what they load', async () => {
    const { initPolling } = await import('./polling');
    initPolling(mockOnUpdate);

    await jest.advanceTimersByTimeAsync(2 * MINUTE);
    expect(mockSetPerpsAssetsUpdater).toHaveBeenCalledTimes(1);
    expect(mockLoadPerpsAssetsCache).not.toHaveBeenCalled();
    expect(mockRefreshPerpsAssets).not.toHaveBeenCalled();
  });
});

describe('addon availability', () => {
  const account: ApiAccountAny = { type: 'bip39', byChain: { ethereum: { address: '0xwallet', index: 0 } } };

  beforeEach(() => {
    jest.useFakeTimers();
    mockNoExtraFeatures = false;
    mockOnUpdate.mockClear();
    mockAccount.mockReset().mockResolvedValue(account);
    mockAccounts.mockReset().mockResolvedValue({ '0-mainnet': account });
    mockCallBackendGet.mockReset().mockResolvedValue({});
    mockSetupAddonPolling.mockClear();
    mockStopAddonPolling.mockClear();
  });

  afterEach(async () => {
    const { destroyPolling } = await import('./polling');
    await destroyPolling();
    mockNoExtraFeatures = true;
    mockCallBackendGet.mockReset();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('polls an addon only while the backend config enables it', async () => {
    const { initPolling, setActivePollingAccount, tryUpdateConfig } = await import('./polling');
    initPolling(mockOnUpdate);
    await setActivePollingAccount('0-mainnet', {});
    await jest.advanceTimersByTimeAsync(0);
    expect(mockSetupAddonPolling).not.toHaveBeenCalled();
    expect(mockOnUpdate).toHaveBeenCalledWith(expect.objectContaining({
      type: 'updateConfig', isAddonEnabled: false, isExtraEnabled: false,
    }));

    mockCallBackendGet.mockResolvedValue({ enabledFeatures: ['futures', 'extra'] });
    await tryUpdateConfig();
    expect(mockSetupAddonPolling).toHaveBeenCalledTimes(1);
    expect(mockOnUpdate).toHaveBeenCalledWith(expect.objectContaining({
      type: 'updateConfig', isAddonEnabled: true, isExtraEnabled: true,
    }));

    // An identical config leaves the running reads alone
    await tryUpdateConfig();
    expect(mockSetupAddonPolling).toHaveBeenCalledTimes(1);
    expect(mockStopAddonPolling).not.toHaveBeenCalled();

    mockCallBackendGet.mockResolvedValue({ enabledFeatures: ['futures'] });
    await tryUpdateConfig();
    expect(mockStopAddonPolling).toHaveBeenCalledTimes(1);
    expect(mockSetupAddonPolling).toHaveBeenCalledTimes(1);
  });
});

describe('backend config polling', () => {
  beforeEach(() => {
    mockNoExtraFeatures = true;
    mockAccounts.mockReset().mockResolvedValue({});
    mockRefreshMfaStateAndNotify.mockReset().mockResolvedValue({ mfa: false });
    mockForeign.mockReset().mockResolvedValue([]);
    mockCallBackendPost.mockReset().mockResolvedValue({ cardsInfo: {} });
    mockStakingCommon.mockReset().mockResolvedValue({ liquid: { apy: 5 } });
    mockCallBackendGet.mockImplementation((path: string) => {
      if (path === '/utils/get-config') {
        return Promise.resolve({
          agentProtocolVersion: 'v2',
          isAgentSupportEnabled: true,
          country: 'DE',
          isLimited: false,
          isUpdateRequired: false,
          now: Date.now(),
        });
      }

      if (path === '/currency-rates') {
        return Promise.resolve({ rates: {} });
      }

      if (path === '/staking/foreign') return Promise.resolve([]);

      return Promise.resolve({});
    });
  });

  afterEach(() => {
    mockCallBackendGet.mockReset();
  });

  it('applies slow config responses until a newer response has actually arrived', async () => {
    const { destroyPolling, initPolling, tryUpdateConfig } = await import('./polling');
    const updates: boolean[] = [];
    initPolling((update) => {
      if (update.type === 'updateConfig') updates.push(update.isLimited);
    });
    await tryUpdateConfig();
    updates.length = 0;

    const requests = Array.from({ length: 3 }, () => new Deferred<{ isLimited: boolean }>());
    requests.forEach((request) => mockCallBackendGet.mockReturnValueOnce(request.promise));
    const polls = requests.map(() => tryUpdateConfig());
    requests[0].resolve({ isLimited: true });
    await polls[0];
    requests[2].resolve({ isLimited: false });
    await polls[2];
    requests[1].resolve({ isLimited: true });
    await polls[1];

    await destroyPolling();
    expect(updates).toEqual([true, false]);
  });

  it('retries a failed Air mode write before the next offline start', async () => {
    const { storage } = await import('../storages');
    const { getAirDictationMode } = await import('../common/other');
    const { destroyPolling, initPolling, tryUpdateConfig } = await import('./polling');
    const bridge = jest.spyOn(windowProvider, 'callWindow').mockResolvedValue(undefined);
    const { APP_ENV, BRILLIANT_API_BASE_URL } = await import('../../config');
    const flagKey = `tinyAsrEnabled:${APP_ENV}:${encodeURIComponent(BRILLIANT_API_BASE_URL)}`;
    const saved = new Map<string, unknown>([[flagKey, false]]);
    mockIsAirApp = true;
    jest.mocked(storage.getItem).mockImplementation((key) => Promise.resolve(saved.get(key)));
    jest.mocked(storage.setItem).mockRejectedValueOnce(new Error('Write failed'))
      .mockImplementation((key, value) => {
        saved.set(key, value);
        return Promise.resolve();
      });
    jest.mocked(storage.removeItem).mockImplementation((key) => {
      saved.delete(key);
      return Promise.resolve();
    });
    try {
      initPolling(jest.fn());
      await tryUpdateConfig();
      mockCallBackendGet.mockResolvedValueOnce({ isTinyAsrEnabled: true });
      await tryUpdateConfig();
      expect(saved.has(flagKey)).toBe(false);
      mockCallBackendGet.mockResolvedValueOnce({ isTinyAsrEnabled: true });
      await tryUpdateConfig();
      await destroyPolling();
      expect(await getAirDictationMode()).toBe(true);
    } finally {
      mockIsAirApp = false;
      await destroyPolling();
      jest.mocked(storage.getItem).mockReset().mockResolvedValue(undefined);
      jest.mocked(storage.setItem).mockReset().mockResolvedValue(undefined);
      jest.mocked(storage.removeItem).mockReset().mockResolvedValue(undefined);
      bridge.mockRestore();
    }
  });

  it('prepares the app language on enable and stops background retries when the flag disappears', async () => {
    const { storage } = await import('../storages');
    const { destroyPolling, initPolling, tryUpdateConfig } = await import('./polling');
    const bridge = jest.spyOn(windowProvider, 'callWindow').mockResolvedValue(undefined);
    const getItem = jest.mocked(storage.getItem);
    try {
      initPolling(jest.fn());
      await tryUpdateConfig();
      expect(bridge).not.toHaveBeenCalledWith('prepareLocalDictation', expect.anything());
      getItem.mockResolvedValueOnce('ru');
      mockCallBackendGet.mockResolvedValueOnce({ isTinyAsrEnabled: true });
      await tryUpdateConfig();
      expect(bridge).toHaveBeenCalledWith('prepareLocalDictation', 'ru');
      await tryUpdateConfig();
      expect(bridge).toHaveBeenLastCalledWith('prepareLocalDictation', undefined);
    } finally {
      await destroyPolling();
      bridge.mockRestore();
    }
  });

  it('forwards the agent settings from the backend config update', async () => {
    const { destroyPolling, initPolling } = await import('./polling');
    const updatePromise = new Promise<ApiUpdateConfig>((resolve) => {
      initPolling((update) => {
        if (update.type === 'updateConfig') resolve(update);
      });
    });

    await expect(updatePromise).resolves.toMatchObject({
      type: 'updateConfig',
      agentProtocolVersion: 'v2',
      isAgentSupportEnabled: true,
    });

    await destroyPolling();
  });

  it.each([
    ['the listed entry points it knows', { agentSupportEntryPoints: ['settings', 'futureEntryPoint', 'agentChatMenu'] },
      ['settings', 'agentChatMenu']],
    ['none for an empty list, whatever the older flag says',
      { agentSupportEntryPoints: [], isAgentSupportEnabled: true }, []],
    ['all of them for the older flag alone', { isAgentSupportEnabled: true },
      ['settings', 'agentChatMenu', 'agentStarterHint', 'agentChatListHint', 'agentChatListHeadset']],
    ['none without either', {}, []],
  ] as const)('opens in-app support at %s', async (_, supportConfig, agentSupportEntryPoints) => {
    mockCallBackendGet.mockImplementation((path: string) => {
      if (path === '/utils/get-config') {
        return Promise.resolve({ ...supportConfig, isLimited: false, isUpdateRequired: false, now: Date.now() });
      }
      if (path === '/currency-rates') return Promise.resolve({ rates: {} });
      return Promise.resolve({});
    });
    const { destroyPolling, initPolling } = await import('./polling');
    const updatePromise = new Promise<ApiUpdateConfig>((resolve) => {
      initPolling((update) => {
        if (update.type === 'updateConfig') resolve(update);
      });
    });

    expect((await updatePromise).agentSupportEntryPoints).toEqual(agentSupportEntryPoints);

    await destroyPolling();
  });

  it('forwards the swap and on-ramp limit from the backend config update', async () => {
    mockCallBackendGet.mockImplementation((path: string) => {
      if (path === '/utils/get-config') {
        return Promise.resolve({
          country: 'DE',
          isLimited: true,
          isSwapAndOnRampLimited: false,
          isUpdateRequired: false,
          now: Date.now(),
        });
      }

      if (path === '/currency-rates') return Promise.resolve({ rates: {} });
      return Promise.resolve({});
    });
    const { destroyPolling, initPolling } = await import('./polling');
    const updatePromise = new Promise<ApiUpdateConfig>((resolve) => {
      initPolling((update) => {
        if (update.type === 'updateConfig') resolve(update);
      });
    });

    await expect(updatePromise).resolves.toMatchObject({ isLimited: true, isSwapAndOnRampLimited: false });

    await destroyPolling();
  });

  it('forwards the list of restricted features', async () => {
    mockCallBackendGet.mockImplementation((path: string) => {
      if (path === '/utils/get-config') {
        return Promise.resolve({
          country: 'DE',
          isLimited: false,
          isUpdateRequired: false,
          now: Date.now(),
          restrictedFeatures: ['dexSwap', 'offRamp'],
        });
      }

      if (path === '/currency-rates') return Promise.resolve({ rates: {} });
      return Promise.resolve({});
    });
    const { destroyPolling, initPolling } = await import('./polling');
    const updatePromise = new Promise<ApiUpdateConfig>((resolve) => {
      initPolling((update) => {
        if (update.type === 'updateConfig') resolve(update);
      });
    });

    await expect(updatePromise).resolves.toMatchObject({ restrictedFeatures: ['dexSwap', 'offRamp'] });

    await destroyPolling();
  });

  it('forwards what Futures allows in the region and its footnote', async () => {
    mockCallBackendGet.mockImplementation((path: string) => {
      if (path === '/utils/get-config') {
        return Promise.resolve({
          country: 'US',
          isLimited: false,
          isUpdateRequired: false,
          now: Date.now(),
          perpsRegionAccess: 'close_only',
          futuresFootnote: { en: 'Trading involves risk' },
        });
      }

      if (path === '/currency-rates') return Promise.resolve({ rates: {} });
      return Promise.resolve({});
    });
    const { destroyPolling, initPolling } = await import('./polling');
    const updatePromise = new Promise<ApiUpdateConfig>((resolve) => {
      initPolling((update) => {
        if (update.type === 'updateConfig') resolve(update);
      });
    });

    await expect(updatePromise).resolves.toMatchObject({
      perpsRegionAccess: 'close_only',
      futuresFootnote: { en: 'Trading involves risk' },
    });

    await destroyPolling();
  });

  it('leaves the list absent when the backend sends none', async () => {
    mockCallBackendGet.mockImplementation((path: string) => {
      if (path === '/utils/get-config') {
        return Promise.resolve({ country: 'DE', isLimited: false, isUpdateRequired: false, now: Date.now() });
      }

      if (path === '/currency-rates') return Promise.resolve({ rates: {} });
      return Promise.resolve({});
    });
    const { destroyPolling, initPolling } = await import('./polling');
    const updatePromise = new Promise<ApiUpdateConfig>((resolve) => {
      initPolling((update) => {
        if (update.type === 'updateConfig') resolve(update);
      });
    });

    expect((await updatePromise).restrictedFeatures).toBeUndefined();

    await destroyPolling();
  });

  it('does not forward an unsupported agent protocol version', async () => {
    mockCallBackendGet.mockImplementation((path: string) => {
      if (path === '/utils/get-config') {
        return Promise.resolve({
          agentProtocolVersion: 'v3',
          country: 'DE',
          isLimited: false,
          isUpdateRequired: false,
          now: Date.now(),
        });
      }

      if (path === '/currency-rates') return Promise.resolve({ rates: {} });
      return Promise.resolve({});
    });
    const { destroyPolling, initPolling } = await import('./polling');
    const updatePromise = new Promise<ApiUpdateConfig>((resolve) => {
      initPolling((update) => {
        if (update.type === 'updateConfig') resolve(update);
      });
    });

    await expect(updatePromise).resolves.toMatchObject({
      type: 'updateConfig',
      agentProtocolVersion: undefined,
      isAgentSupportEnabled: undefined,
    });

    await destroyPolling();
  });

  it('delivers SDK Home and Staking banners in one account-banners update', async () => {
    const provider: ApiForeignStakingProvider = {
      name: 'tonstakers', amount: 500000000000n, amountNative: 12345678900000n, apy: 3,
      provider: 'ts',
      unstake: { builder: 'ts', tokenAddress: TONSTAKERS_JETTON, ownerAddress: 'wallet-address' },
    };
    mockForeign.mockResolvedValue([{ chain: 'ton', providers: [
      provider, { ...provider, name: 'equal', apy: 5 }, { ...provider, name: 'higher', apy: 6 },
      { ...provider, name: 'empty', amount: 0n },
      { ...provider, name: 'future', provider: 'future' },
    ] }]);
    const { config, banners } = await pollAccount('0-mainnet');
    expect(config).toEqual({ cardsInfo: {} });
    expect(banners.stakingBanners[0]).toMatchObject({
      id: 'foreign-staking:ton:tonstakers',
      kind: 'foreignStaking',
      foreignStaking: {
        chain: 'ton',
        providerName: 'tonstakers',
        amount: '12\u202F345.67',
        symbol: TONCOIN.symbol,
        apy: 3,
        stakingApy: 5,
      },
      infoBanner: {
        title: '🔒 %amount% %symbol% staked elsewhere',
        textValues: { '%amount%': '12\u202F345.67', '%symbol%': TONCOIN.symbol },
        description: 'Unlock your %symbol% to access higher-yield staking.',
        actionButton: { title: 'Unstake', onClickAction: 'unstakeForeign', chain: 'ton', providerName: 'tonstakers' },
      },
      linkedBannerId: 'foreign-staking:ton',
    });
    expect(banners.homeBanners).toEqual([{
      id: 'foreign-staking:ton',
      kind: 'infoBanner',
      infoBanner: {
        title: '💎 Higher-yield staking available',
        textValues: { '%symbol%': TONCOIN.symbol },
        description: 'Tap to restake your %symbol% with higher returns.',
        actionButton: { title: 'Restake Now', onClickAction: 'openEarn' },
      },
    }]);
  });

  it.each([false, true])('keeps server banners across staking updates (foreign first: %s)', async (foreignFirst) => {
    const serverBanner = {
      id: 'server-banner', kind: 'infoBanner',
      infoBanner: {
        title: 'Server offer', description: 'Earn rewards',
        actionButton: { title: 'Earn', onClickAction: 'openEarn' },
      },
    };
    const serverPromotion = {
      id: 'server-card', kind: 'cardOverlay', cardOverlay: { onClickAction: 'openMintCardModal' },
    };
    const nextServerPromotion = { ...serverPromotion, id: 'next-server-card' };
    mockCallBackendPost.mockResolvedValue({
      cardsInfo: {}, activePromotion: serverPromotion, infoBanners: [serverBanner],
    });
    mockForeign.mockResolvedValue([{ chain: 'ton', providers: [{
      name: 'tonstakers', amount: 500000000000n, amountNative: 12345678900000n, apy: 3,
      provider: 'ts', unstake: { builder: 'ts', tokenAddress: TONSTAKERS_JETTON, ownerAddress: 'wallet-address' },
    }] }]);
    const { config, banners, updates } = await pollAccount('0-mainnet', 'mnemonic', async (poll) => {
      mockCallBackendPost.mockResolvedValue({
        cardsInfo: {}, activePromotion: nextServerPromotion, infoBanners: [serverBanner],
      });
      await poll.config();
      mockForeign.mockResolvedValue([]);
      await poll.foreign();
    }, foreignFirst);

    expect(config).toEqual({ cardsInfo: {}, activePromotion: nextServerPromotion });
    expect(updates.at(-2)).toMatchObject({
      stakingBanners: [expect.objectContaining({ id: 'foreign-staking:ton:tonstakers' })],
    });
    expect(updates.at(-2)?.homeBanners.map(({ id }) => id)).toEqual(['foreign-staking:ton', 'server-banner']);
    expect(banners).toEqual({
      type: 'updateAccountBanners', accountId: '0-mainnet', homeBanners: [serverBanner], stakingBanners: [],
    });
  });

  it('clears staking banners when no foreign stake remains', async () => {
    mockForeign.mockResolvedValue([]);
    const { config, banners } = await pollAccount('0-mainnet');
    expect(config).toEqual({ cardsInfo: {} });
    expect(banners.homeBanners).toEqual([]);
    expect(banners.stakingBanners).toEqual([]);
  });

  describe('office home banners', () => {
    function buildBanner(id: string, onClickAction: string, url?: string) {
      return {
        id: `office-${id}`, kind: 'infoBanner',
        infoBanner: {
          title: 'Title', description: 'Description',
          actionButton: { title: 'Go', onClickAction, ...(url && { url }) },
        },
      };
    }

    const mint = buildBanner('mint', 'openMintCardModal');
    const store = buildBanner('update', 'openAppStore');
    const browser = buildBanner('news', 'openInAppBrowser', 'https://news.en.mywallet.io/posts?q=2#top');
    const explorer = buildBanner('tx', 'openInAppBrowser', 'https://testnet.tonviewer.com/tx');

    it('keeps allowed actions in order, drops unavailable mint and clears on explicit empty list', async () => {
      const infoBanners = [browser, mint, store, explorer];
      mockCallBackendPost.mockResolvedValue({ cardsInfo: { gold: { all: 10, notMinted: 1, price: 1 } }, infoBanners });
      const { updates } = await pollAccount('0-mainnet', 'mnemonic', async (poll) => {
        mockCallBackendPost.mockResolvedValue({ cardsInfo: {}, infoBanners });
        await poll.config();
        mockCallBackendPost.mockResolvedValue({ infoBanners: [] });
        await poll.config();
      });

      expect(updates.map(({ homeBanners }) => homeBanners)).toEqual([
        [browser, mint, explorer], [browser, explorer], [],
      ]);
    });

    it('allows the countdown, then drops mint when the last tier sells out', async () => {
      const gold = { all: 10, notMinted: 0, price: 1 };
      mockCallBackendPost.mockResolvedValue({
        cardsInfo: { gold: { ...gold, startsAt: '2030-01-01T12:00:00Z' } }, infoBanners: [mint],
      });
      const { updates } = await pollAccount('0-mainnet', 'mnemonic', async (poll) => {
        mockCallBackendPost.mockResolvedValue({ cardsInfo: { gold }, infoBanners: [mint] });
        await poll.config();
      });

      expect(updates.map(({ homeBanners }) => homeBanners)).toEqual([[mint], []]);
    });

    it('accepts store only on Air and rejects supplied store URLs', async () => {
      mockIsAirApp = true;
      setEnvironment({ isIosApp: true });
      try {
        mockCallBackendPost.mockResolvedValue({ infoBanners: [
          store, buildBanner('custom', 'openAppStore', 'https://tonviewer.com'),
        ] });
        expect((await pollAccount('0-mainnet')).banners.homeBanners).toEqual([store]);
      } finally {
        mockIsAirApp = false;
        setEnvironment({});
      }
    });

    it('discards unexpected actions, untrusted targets and non-plain copy', async () => {
      const invalidUrls = [
        'http://tonviewer.com', 'https://tonviewer.com.invalid', 'https://test.tonscan.org',
        'https://mywallet.io', 'https://-a.mywallet.io', 'https://a..mywallet.io',
        'https://b.mywallet.io:443', 'https://a@tonviewer.com', 'https://tonviewer.com/path\\a',
        'https://tonviewer.com/hi there', 'https://tonviewer.com/я', 'https://tonviewer.com/' + 'a'.repeat(1024),
      ];
      mockCallBackendPost.mockResolvedValue({ infoBanners: [
        ...invalidUrls.map((url, index) => buildBanner(String(index), 'openInAppBrowser', url)),
        buildBanner('missing', 'openInAppBrowser'), buildBanner('unknown', 'openPayment'),
        { ...browser, id: 'invalid-prefix' },
        { ...browser, infoBanner: { ...browser.infoBanner, title: 'Hello %name%' } },
        { ...browser, infoBanner: { ...browser.infoBanner, description: '[link](https://example.org)' } },
        explorer,
      ] });
      expect((await pollAccount('0-mainnet')).banners.homeBanners).toEqual([explorer]);
    });
  });

  /* eslint-disable no-null/no-null */
  it('keeps only supported server banners alongside foreign staking banners', async () => {
    const serverBanner = {
      id: 'server-banner', kind: 'infoBanner',
      infoBanner: {
        title: 'Server offer', description: 'Earn rewards',
        actionButton: { title: 'Earn', onClickAction: 'openEarn' },
      },
    };
    mockCallBackendPost.mockResolvedValue({ cardsInfo: {}, infoBanners: [
      serverBanner,
      { ...serverBanner, id: 'unknown-kind', kind: 'futureBanner' },
      { ...serverBanner, id: 'unknown-action', infoBanner: {
        ...serverBanner.infoBanner, actionButton: { title: 'Swap', onClickAction: 'openSwap' },
      } },
      { ...serverBanner, id: 'server-unstake', infoBanner: {
        ...serverBanner.infoBanner,
        actionButton: { title: 'Unstake', onClickAction: 'unstakeForeign', chain: 'ton', providerName: 'tonstakers' },
      } },
      null,
      { ...serverBanner, id: 'missing-info', infoBanner: null },
      { ...serverBanner, id: 'invalid-title', infoBanner: { ...serverBanner.infoBanner, title: 1 } },
      { ...serverBanner, id: 'invalid-description', infoBanner: { ...serverBanner.infoBanner, description: 1 } },
      { ...serverBanner, id: 'missing-action', infoBanner: { ...serverBanner.infoBanner, actionButton: null } },
      { ...serverBanner, id: 'invalid-action-title', infoBanner: {
        ...serverBanner.infoBanner, actionButton: { title: 1, onClickAction: 'openEarn' },
      } },
    ] });
    mockForeign.mockResolvedValue([{ chain: 'ton', providers: [{
      name: 'tonstakers', amount: 500000000000n, amountNative: 12345678900000n, apy: 3,
      provider: 'ts', unstake: { builder: 'ts', tokenAddress: TONSTAKERS_JETTON, ownerAddress: 'wallet-address' },
    }] }]);

    const { banners } = await pollAccount('0-mainnet');

    expect(banners.homeBanners).toEqual([
      expect.objectContaining({ id: 'foreign-staking:ton' }), serverBanner,
    ]);
    expect(banners.stakingBanners).toEqual([
      expect.objectContaining({ id: 'foreign-staking:ton:tonstakers' }),
    ]);
  });

  it.each([null, undefined, {}, 'invalid'])('treats non-array server banners (%p) as empty', async (infoBanners) => {
    const serverBanner = {
      id: 'server-banner', kind: 'infoBanner',
      infoBanner: {
        title: 'Server offer', description: 'Earn rewards',
        actionButton: { title: 'Earn', onClickAction: 'openEarn' },
      },
    };
    mockCallBackendPost.mockResolvedValue({ cardsInfo: {}, infoBanners: [serverBanner] });

    const { banners, updates } = await pollAccount('0-mainnet', 'mnemonic', async (poll) => {
      mockCallBackendPost.mockResolvedValue({ cardsInfo: {}, infoBanners });
      await poll.config();
    });

    expect(updates[0].homeBanners).toEqual([serverBanner]);
    expect(banners.homeBanners).toEqual([]);
  });
  /* eslint-enable no-null/no-null */

  it('clears cached foreign banners when the first balance after reactivation is zero', async () => {
    mockForeign.mockResolvedValue([{ chain: 'ton', providers: [{
      name: 'tonstakers', amount: 500000000000n, amountNative: 12345678900000n, apy: 3,
      provider: 'ts', unstake: { builder: 'ts', tokenAddress: TONSTAKERS_JETTON, ownerAddress: 'wallet-address' },
    }] }]);
    const serverBanner = {
      id: 'server-banner', kind: 'infoBanner',
      infoBanner: {
        title: 'Offer', description: 'Details', actionButton: { title: 'Earn', onClickAction: 'openEarn' },
      },
    };
    const { updates } = await pollAccount('0-mainnet', 'mnemonic', async (poll) => {
      const { setActivePollingAccount } = await import('./polling');
      await setActivePollingAccount('1-mainnet', {});
      await poll.config();
      await setActivePollingAccount('0-mainnet', {});
      mockCallBackendPost.mockResolvedValue({ infoBanners: [serverBanner] });
      await poll.config();
      const requestCount = mockForeign.mock.calls.length;
      mockSetupActivePolling.mock.lastCall![2]({
        type: 'updateBalances', accountId: '0-mainnet', chain: 'ton', balances: {},
      });
      expect(mockForeign).toHaveBeenCalledTimes(requestCount);
      await setActivePollingAccount('1-mainnet', {});
      await setActivePollingAccount('0-mainnet', {});
      await poll.config();
      mockSetupActivePolling.mock.lastCall![2]({
        type: 'updateBalances', accountId: '0-mainnet', chain: 'ton', balances: {},
      });
    });
    expect(updates.at(-3)).toMatchObject({
      accountId: '0-mainnet',
      stakingBanners: [expect.objectContaining({ id: 'foreign-staking:ton:tonstakers' })],
    });
    expect(updates.at(-3)?.homeBanners.map(({ id }) => id)).toEqual(['foreign-staking:ton', 'server-banner']);
    expect(updates.at(-2)).toMatchObject({ homeBanners: [serverBanner], stakingBanners: [] });
    expect(updates.at(-1)).toMatchObject({ homeBanners: [serverBanner], stakingBanners: [] });
  });

  it('reports banners only after both sources answer', async () => {
    mockForeign.mockResolvedValue([{ chain: 'ton', providers: [{
      name: 'tonstakers', amount: 500000000000n, amountNative: 12345678900000n, apy: 3,
      provider: 'ts', unstake: { builder: 'ts', tokenAddress: TONSTAKERS_JETTON, ownerAddress: 'wallet-address' },
    }] }]);
    mockCallBackendPost.mockResolvedValue({ infoBanners: [{
      id: 'server-banner', kind: 'infoBanner',
      infoBanner: {
        title: 'Offer', description: 'Details', actionButton: { title: 'Earn', onClickAction: 'openEarn' },
      },
    }] });

    const { updates } = await pollAccount('0-mainnet');

    expect(updates.map(({ homeBanners }) => homeBanners.map(({ id }) => id))).toEqual([
      ['foreign-staking:ton', 'server-banner'],
    ]);
  });

  it('reports no banners while the foreign staking request fails', async () => {
    mockForeign.mockRejectedValue(new Error('Network error'));
    mockCallBackendPost.mockResolvedValue({ infoBanners: [{
      id: 'server-banner', kind: 'infoBanner',
      infoBanner: {
        title: 'Offer', description: 'Details', actionButton: { title: 'Earn', onClickAction: 'openEarn' },
      },
    }] });

    const { updates } = await pollAccount('0-mainnet');

    expect(updates).toEqual([]);
  });

  it('reports no banners while the account config request fails', async () => {
    mockForeign.mockResolvedValue([{ chain: 'ton', providers: [{
      name: 'tonstakers', amount: 500000000000n, amountNative: 12345678900000n, apy: 3,
      provider: 'ts', unstake: { builder: 'ts', tokenAddress: TONSTAKERS_JETTON, ownerAddress: 'wallet-address' },
    }] }]);
    mockCallBackendPost.mockRejectedValue(new Error('Network error'));

    const { updates } = await pollAccount('0-mainnet');

    expect(updates).toEqual([]);
  });

  it.each([
    ['0-testnet', 'mnemonic'], ['0-mainnet', 'view'],
  ] as const)('does not fetch foreign staking for %s %s accounts', async (accountId, type) => {
    const { banners } = await pollAccount(accountId, type);
    expect(banners.stakingBanners).toEqual([]);
    expect(mockForeign).not.toHaveBeenCalled();
  });

  describe('pending balance delivery', () => {
    beforeEach(async () => {
      jest.useFakeTimers();
      mockOnUpdate.mockClear();
      mockSetupActivePolling.mockClear();
      mockSetupInactivePolling.mockClear();
      const account: ApiAccountAny = {
        type: 'bip39',
        byChain: {
          ethereum: { address: '0xwallet', index: 0 },
          arbitrum: { address: '0xwallet', index: 0 },
        },
      };
      const accounts = { '0-mainnet': account, '1-mainnet': account };
      mockAccount.mockResolvedValue(account);
      mockAccounts.mockResolvedValue(accounts);
      const { initPolling, setActivePollingAccount } = await import('./polling');
      initPolling(mockOnUpdate);
      await setActivePollingAccount('0-mainnet', {});
      await jest.advanceTimersByTimeAsync(0);
    });

    afterEach(async () => {
      const { destroyPolling } = await import('./polling');
      await destroyPolling();
      clearPendingBalances('0-mainnet');
      clearPendingBalances('1-mainnet');
      clearPendingBalances('0-testnet');
      jest.clearAllTimers();
      jest.useRealTimers();
    });

    it.each([
      { kind: 'active', accountId: '0-mainnet' },
      { kind: 'inactive', accountId: '1-mainnet' },
    ])('applies debits to cross-chain balances from $kind polling', ({ kind, accountId }) => {
      const setup = kind === 'active' ? mockSetupActivePolling : mockSetupInactivePolling;
      // The first chain poller is Ethereum; it may report Arbitrum assets from a cross-chain fetch.
      const emit = setup.mock.calls.find(([id]) => id === accountId)![2];
      const tokenId = chainUtils.getChainConfig('arbitrum').nativeToken.tokenId;
      const stale = { type: 'updateBalances', accountId, chain: 'arbitrum', balances: { [tokenId]: 1000n } } as const;
      emit(stale);
      const balancesBeforeTransfer = capturePendingTransferBalances(accountId, 'arbitrum', tokenId);
      registerPendingTransfer(
        accountId, 'arbitrum', { tokenId, amount: 200n, fee: 10n }, balancesBeforeTransfer, mockOnUpdate,
      );
      mockOnUpdate.mockClear();

      emit(stale);
      expect(mockOnUpdate).toHaveBeenLastCalledWith({ ...stale, balances: { [tokenId]: 790n } });
      expect(stale.balances).toEqual({ [tokenId]: 1000n });

      emit({ ...stale, balances: { [tokenId]: 900n } });
      expect(mockOnUpdate).toHaveBeenLastCalledWith({ ...stale, balances: { [tokenId]: 900n } });
    });

    it('preserves pending balances while an account switches to inactive polling and back', async () => {
      const accountId = '0-mainnet';
      const tokenId = chainUtils.getChainConfig('ethereum').nativeToken.tokenId;
      const stale = { type: 'updateBalances', accountId, chain: 'ethereum', balances: { [tokenId]: 1000n } } as const;
      const emitActive = mockSetupActivePolling.mock.calls.find(([id]) => id === accountId)![2];
      emitActive(stale);
      const balancesBeforeTransfer = capturePendingTransferBalances(accountId, 'ethereum', tokenId);
      registerPendingTransfer(
        accountId, 'ethereum', { tokenId, amount: 200n, fee: 10n }, balancesBeforeTransfer, mockOnUpdate,
      );
      const { setActivePollingAccount } = await import('./polling');
      mockSetupInactivePolling.mockClear();
      await setActivePollingAccount('1-mainnet', {});
      mockOnUpdate.mockClear();
      const emitInactive = mockSetupInactivePolling.mock.calls.find(([id]) => id === accountId)![2];
      emitInactive(stale);
      expect(mockOnUpdate).toHaveBeenLastCalledWith({ ...stale, balances: { [tokenId]: 790n } });

      mockSetupActivePolling.mockClear();
      await setActivePollingAccount(accountId, {});
      mockOnUpdate.mockClear();
      const emitReactivated = mockSetupActivePolling.mock.calls.find(([id]) => id === accountId)![2];
      emitReactivated(stale);
      expect(mockOnUpdate).toHaveBeenLastCalledWith({ ...stale, balances: { [tokenId]: 790n } });
    });

    it.each(['account', 'network', 'all'] as const)('clears pending balances during %s removal', async (scope) => {
      const accountId = '1-mainnet';
      const tokenId = chainUtils.getChainConfig('ethereum').nativeToken.tokenId;
      const emit = mockSetupInactivePolling.mock.calls.find(([id]) => id === accountId)![2];
      emit({ type: 'updateBalances', accountId, chain: 'ethereum', balances: { [tokenId]: 1000n } });
      const balancesBeforeTransfer = capturePendingTransferBalances(accountId, 'ethereum', tokenId);
      registerPendingTransfer(
        accountId, 'ethereum', { tokenId, amount: 200n, fee: 10n }, balancesBeforeTransfer, mockOnUpdate,
      );
      const otherNetworkUpdate = {
        type: 'updateBalances', accountId: '0-testnet', chain: 'ethereum', balances: { [tokenId]: 1000n },
      } as const;
      applyPendingBalances(otherNetworkUpdate);
      const otherNetworkBalances = capturePendingTransferBalances('0-testnet', 'ethereum', tokenId);
      const {
        removePollingAccount, removeNetworkPollingAccounts, removeAllPollingAccounts,
      } = await import('./polling');
      if (scope === 'account') await removePollingAccount(accountId);
      else if (scope === 'network') await removeNetworkPollingAccounts('mainnet');
      else await removeAllPollingAccounts();
      mockOnUpdate.mockClear();

      await jest.advanceTimersByTimeAsync(15 * MINUTE);
      registerPendingTransfer(
        accountId, 'ethereum', { tokenId, amount: 200n, fee: 10n }, balancesBeforeTransfer, mockOnUpdate,
      );
      expect(mockOnUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'updateBalances' }));

      registerPendingTransfer(
        '0-testnet', 'ethereum', { tokenId, amount: 200n, fee: 10n }, otherNetworkBalances, mockOnUpdate,
      );
      if (scope === 'all') {
        expect(mockOnUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'updateBalances' }));
      } else {
        expect(mockOnUpdate).toHaveBeenLastCalledWith({ ...otherNetworkUpdate, balances: { [tokenId]: 790n } });
      }
    });
  });

  describe('idle account polling', () => {
    beforeEach(async () => {
      jest.useFakeTimers();
      setIsAppFocused(true);
      mockUseRealPollingLoop = true;
      mockAccount.mockResolvedValue({ type: 'ton', byChain: { ton: { address: 'wallet-address' } } });
      mockOnUpdate.mockClear();
      const { initPolling } = await import('./polling');
      initPolling(mockOnUpdate);
      mockNoExtraFeatures = false;
    });

    afterEach(async () => {
      const { destroyPolling } = await import('./polling');
      await destroyPolling();
      mockUseRealPollingLoop = false;
      jest.clearAllTimers();
      setIsAppFocused(true);
      jest.useRealTimers();
    });

    describe('wallet card sync', () => {
      const ownerAddress = 'UQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAZAm';
      const nftAddress = 'EQACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAsoi';
      const other = 'EQADAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA8id';
      const id = '0-mainnet';
      const wallet = { address: ownerAddress, publicKey: 'key', authToken: 'credential' };
      const nft = {
        chain: 'ton', address: nftAddress, ownerAddress, index: 4, collectionAddress: MYWALLET_CARDS_COLLECTION,
        metadata: {}, isOnSale: false,
      };
      // eslint-disable-next-line no-null/no-null
      const initial = { ownerAddress, status: 'none', revision: 0, nftAddress: null };
      const active = {
        ownerAddress, status: 'active', revision: 1, nftAddress, cardId: 5, evidenceVersion: '5',
        validUntil: new Date(Date.now() + 120_000).toISOString(),
      };
      const otherActive = { ...active, nftAddress: other, cardId: 9 };
      const path = `/wallets/ton/${ownerAddress}/card`;
      const writes = () => mockCallBackendPost.mock.calls.filter(([url]) => url === path);
      const updates = () => mockOnUpdate.mock.calls.map(([update]) => update)
        .filter((update) => update.type === 'updateWalletCard');

      async function start(equippedCard?: unknown, accountId = id, type = 'ton') {
        mockAccount.mockResolvedValue({ type, byChain: { ton: wallet } });
        mockFetchNft.mockReset().mockImplementation((network, address) => Promise.resolve(
          address === other ? { ...nft, address, index: 8 } : nft,
        ));
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard });
        const api = await import('./polling');
        await api.setActivePollingAccount(accountId, {});
        await jest.advanceTimersByTimeAsync(0);
        return api;
      }

      const effects = [
        { type: 'swapFeeDiscount', percent: 15 }, { type: 'extraAgentQuota', units: 50 }, { type: 'nightShift' },
      ];

      describe('swap round trips', () => {
        const soldAt = 1_800_000_000_000;
        const returnedAt = soldAt + 86_400_000;
        const token = 'ton:native';
        const via = `ton:${other}`;
        const outbound: ApiSwapActivity = {
          kind: 'swap', id: '1::backend-swap', timestamp: soldAt, status: 'completed',
          fromAddress: ownerAddress, from: token, fromAmount: '1', to: via, toAmount: '42.00',
          transactionIds: {}, hashes: [], networkFee: '0.1', swapFee: '0',
        };
        const returning: ApiSwapActivity = {
          ...outbound, id: '2::backend-swap', timestamp: returnedAt,
          from: via, fromAmount: '42', to: token, toAmount: '0.97',
        };

        async function openHistory() {
          const api = await start({ ...active, effects: [{ type: 'swapRoundTrip' }] });
          const { fetchCardSwapRoundTrips } = await import('./swap');
          const transport = await import('../transport');
          transport.setIsBackendTransportEnabled(true);
          return { api, fetchCardSwapRoundTrips, history: mockFetchActivitySlice.mockReset() };
        }

        afterEach(async () => {
          const transport = await import('../transport');
          transport.setIsBackendTransportEnabled(false);
        });

        it('pairs full reversals through 24 hours once and preserves tiny gains', async () => {
          const { fetchCardSwapRoundTrips, history } = await openHistory();
          history.mockResolvedValue({
            activities: [
              { ...outbound, timestamp: returnedAt + 1, id: '3::backend-swap', fromAmount: '0.970' },
              returning, outbound,
            ],
            hasMore: false,
          });
          expect(await fetchCardSwapRoundTrips(id)).toEqual([{
            outboundActivityId: '1::backend-swap', returnActivityId: '2::backend-swap',
            startedAt: soldAt, returnedAt, tokenId: token, viaTokenId: via,
            spentAmount: '1', viaAmount: '42.00', returnedAmount: '0.97', costAmount: '0.03',
          }]);
          history.mockResolvedValue({
            activities: [{ ...returning, toAmount: '1.000000000000000001' }, outbound], hasMore: false,
          });
          expect(await fetchCardSwapRoundTrips(id)).toMatchObject([{ costAmount: '-0.000000000000000001' }]);
        });

        it('pairs a cross-chain return only when both payouts go to this account', async () => {
          const { fetchCardSwapRoundTrips, history } = await openHistory();
          const address = '0x0000000000000000000000000000000000000001';
          mockAccount.mockResolvedValue({ type: 'bip39', byChain: { ton: wallet, ethereum: { address } } });
          const cex = { payinAddress: 'provider', payoutAddress: ownerAddress, status: 'finished' as const };
          const sale = {
            ...outbound, from: 'ethereum:native', fromAddress: address, cex: { ...cex, transactionId: 'sale' },
          };
          const buy = {
            ...returning, to: 'ethereum:native', cex: { ...cex, transactionId: 'buy', payoutAddress: address },
          };
          history.mockResolvedValue({ activities: [buy, sale], hasMore: false });
          expect(await fetchCardSwapRoundTrips(id)).toMatchObject([{ tokenId: 'ethereum:native', costAmount: '0.03' }]);
          history.mockResolvedValue({
            activities: [{ ...buy, cex: { ...buy.cex, payoutAddress: 'outside' } }, sale], hasMore: false,
          });
          expect(await fetchCardSwapRoundTrips(id)).toEqual([]);
        });

        it('rejects ambiguous amounts, times, settlements and wallets', async () => {
          const { fetchCardSwapRoundTrips, history } = await openHistory();
          const invalid: Partial<ApiSwapActivity>[] = [
            { timestamp: soldAt }, { timestamp: returnedAt + 1 }, { id: outbound.id }, { fromAmount: '41.99' },
            { toAmount: 'bad' }, { status: 'pending' }, { isCanceled: true }, { shouldHide: true },
            { fromAddress: other }, { to: 'ethereum:native' }, { perpsDeposit: { activityId: '1' } },
            { layerzero: { quoteId: '3', status: 'FAILED' } },
            { route: { operationId: '1', revision: 1, state: 'completed', toAmount: '1', hops: [] } },
            { lifi: { outcome: 'partial', quotedTo: token, quotedToAmount: '1' } },
            { cex: { status: 'finished', payinAddress: 'provider', payoutAddress: other, transactionId: '3' } },
          ];
          for (const patch of invalid) {
            history.mockResolvedValue({ activities: [{ ...returning, ...patch }, outbound], hasMore: false });
            expect(await fetchCardSwapRoundTrips(id)).toEqual([]);
          }
        });

        it('checks the active account before reading history and discards a late receipt on clear', async () => {
          const { api, fetchCardSwapRoundTrips, history } = await openHistory();
          expect(await fetchCardSwapRoundTrips('1-mainnet')).toEqual([]);
          expect(history).not.toHaveBeenCalled();
          const requested = new Deferred();
          const pending = new Deferred<{ activities: ApiSwapActivity[]; hasMore: boolean }>();
          history.mockImplementationOnce(() => {
            requested.resolve();
            return pending.promise;
          });
          const result = fetchCardSwapRoundTrips(id);
          await requested.promise;
          mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...initial, revision: 2 } });
          await api.changeWalletCard(id, { action: 'clear', ownerAddress });
          pending.resolve({ activities: [returning, outbound], hasMore: false });
          expect(await result).toEqual([]);
          expect(await fetchCardSwapRoundTrips(id)).toEqual([]);
          expect(history).toHaveBeenCalledTimes(1);
        });
      });

      it('receives an assignment without reinstalling and clears it on a newer ownership warning', async () => {
        const api = await start(active);
        expect(updates().at(-1)).toMatchObject({ status: 'active', effects: [] });
        const assigned = { ...active, effects };
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: assigned });
        api.pollAccountConfig();
        await jest.advanceTimersByTimeAsync(0);
        expect(updates().at(-1)).toMatchObject({ status: 'active', effects });
        expect(api.getWalletCardEffects(id)).toEqual(effects);
        expect(api.getWalletCardEffects('1-mainnet')).toEqual([]);
        api.getWalletCardEffects(id).pop();
        expect(api.getWalletCardEffects(id)).toEqual(effects);
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: {
          ...assigned, status: 'unverified', evidenceVersion: '6',
        } });
        api.pollAccountConfig();
        await jest.advanceTimersByTimeAsync(0);
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: assigned });
        api.pollAccountConfig();
        await jest.advanceTimersByTimeAsync(0);
        expect(updates().at(-1)).toMatchObject({ status: 'unverified', effects: [] });
        expect(api.getWalletCardEffects(id)).toEqual([]);
      });

      it('loses the previous assignment on clear and on stopping account polling', async () => {
        const api = await start({ ...active, effects });
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...initial, revision: 2, effects } });
        expect(await api.changeWalletCard(id, { action: 'clear', ownerAddress })).toBe(true);
        expect(updates().at(-1)).toMatchObject({ status: 'none', effects: [] });
        expect(api.getWalletCardEffects(id)).toEqual([]);

        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...active, revision: 3, effects } });
        expect(await api.changeWalletCard(id, { action: 'install', ownerAddress, nftAddress })).toBe(true);
        expect(api.getWalletCardEffects(id)).toEqual(effects);
        await api.setActivePollingAccount(undefined, {});
        expect(api.getWalletCardEffects(id)).toEqual([]);
      });

      it.each([
        [{ type: 'unknown' }], [{ type: 'swapFeeDiscount', percent: 25 }],
        [{ type: 'extraAgentQuota', units: -1 }], [{ type: 'nightShift', extra: true }],
        [{ type: 'nightShift' }], [{ type: 'constructor' }],
      ])('drops the entire set on an invalid assignment containing %j', async (entry) => {
        await start({ ...active, effects: [{ type: 'nightShift' }, entry] });
        expect(updates().at(-1)).toMatchObject({ status: 'active', nft, effects: [] });
      });

      it('suspends expired evidence even if later config responses omit the card', async () => {
        const api = await start({ ...active, effects, validUntil: new Date(Date.now() + 60_000).toISOString() });
        await jest.advanceTimersByTimeAsync(59_999);
        expect(updates().at(-1)).toMatchObject({ status: 'active', effects });
        expect(api.getWalletCardEffects(id)).toEqual(effects);
        await jest.advanceTimersByTimeAsync(1);
        expect(updates().at(-1)).toMatchObject({ status: 'unverified', nft: undefined, effects: [] });
        expect(api.getWalletCardEffects(id)).toEqual([]);
      });

      it('keeps the effects while only its own NFT lookup fails', async () => {
        const assigned = { ...active, effects };
        const api = await start(assigned);
        async function refresh(equippedCard: AnyLiteral) {
          mockCallBackendPost.mockResolvedValueOnce({ equippedCard });
          api.pollAccountConfig();
          await jest.advanceTimersByTimeAsync(0);
        }

        let failLookup: NoneToVoidFunction | undefined;
        mockFetchNft.mockReturnValueOnce(new Promise((resolve, reject) => {
          failLookup = () => reject(new Error('429'));
        }));
        await refresh(assigned);
        expect(api.getWalletCardEffects(id)).toEqual(effects);
        failLookup!();
        await jest.advanceTimersByTimeAsync(0);
        expect(updates().at(-1)).toMatchObject({ status: 'unverified', nft: undefined, effects });
        expect(api.getWalletCardEffects(id)).toEqual(effects);

        mockFetchNft.mockResolvedValueOnce({ ...nft, ownerAddress: 'buyer' });
        await refresh(assigned);
        expect(updates().at(-1)).toMatchObject({ status: 'unverified', effects: [] });
        mockFetchNft.mockRejectedValueOnce(new Error('429'));
        await refresh(assigned);
        expect(updates().at(-1)).toMatchObject({ status: 'unverified', effects: [] });
        expect(api.getWalletCardEffects(id)).toEqual([]);
      });

      it('gives a new choice no effects until its NFT is found', async () => {
        const api = await start({ ...active, effects });
        mockFetchNft.mockRejectedValueOnce(new Error('429'));
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...otherActive, revision: 2, effects } });
        expect(await api.changeWalletCard(id, { action: 'install', ownerAddress, nftAddress: other })).toBe(true);
        expect(updates().at(-1)).toMatchObject({ status: 'unverified', revision: 2, effects: [] });
        expect(api.getWalletCardEffects(id)).toEqual([]);
      });

      it.each([true, false])('keeps the effects on for an hour while the server confirms them, focused: %s', async (
        isFocused,
      ) => {
        const startedAt = Date.now();
        // The server checks the owner every 2 minutes, and each check holds for 5
        const respond = () => {
          const checks = Math.floor((Date.now() - startedAt) / 120_000);
          return { equippedCard: {
            ...active, effects, evidenceVersion: String(5 + checks),
            validUntil: new Date(startedAt + checks * 120_000 + 300_000).toISOString(),
          } };
        };
        const api = await start(respond().equippedCard);
        mockCallBackendPost.mockImplementation(() => Promise.resolve(respond()));
        setIsAppFocused(isFocused);
        for (let second = 0; second < 3600; second += 10) {
          await jest.advanceTimersByTimeAsync(10_000);
          expect(api.getWalletCardEffects(id)).toEqual(effects);
        }
        expect(updates().every((update) => update.effects.length)).toBe(true);
      });

      it('does not poll in a loop when the device clock is a month behind', async () => {
        const farAhead = { ...active, effects, validUntil: new Date(Date.now() + 30 * 86_400_000).toISOString() };
        await start(farAhead);
        mockCallBackendPost.mockResolvedValue({ equippedCard: farAhead });
        const requests = mockCallBackendPost.mock.calls.length;
        await jest.advanceTimersByTimeAsync(60_000);
        expect(mockCallBackendPost).toHaveBeenCalledTimes(requests);
        expect(updates()).toEqual([expect.objectContaining({ status: 'active', effects })]);
      });

      it('counts explicit visits across refreshes and ends the shift at six local time', async () => {
        const first = new Date(2026, 10, 4, 5, 50).getTime();
        const morning = new Date(2026, 10, 4, 6).getTime();
        jest.setSystemTime(first);
        const card = {
          ...active, effects: [{ type: 'anxietyIndex' }, { type: 'nightShift' }],
          validUntil: new Date(morning + 2 * 60 * MINUTE).toISOString(),
        };
        const api = await start(card);
        expect(api.recordWalletCardHomeVisit(id)).toEqual({});
        expect(api.recordWalletCardHomeVisit('1-mainnet')).toEqual({});
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...card, evidenceVersion: '6' } });
        api.pollAccountConfig();
        await jest.advanceTimersByTimeAsync(0);
        jest.setSystemTime(first + MINUTE);
        expect(api.recordWalletCardHomeVisit(id)).toEqual({});
        jest.setSystemTime(first + 2 * MINUTE);
        expect(api.recordWalletCardHomeVisit(id)).toEqual({
          nightShift: { visitCount: 3, openedAt: first + 2 * MINUTE, expiresAt: morning },
        });
        jest.setSystemTime(first + 3 * MINUTE);
        expect(api.recordWalletCardHomeVisit(id).anxietyIndex).toBeUndefined();
        jest.setSystemTime(first + 4 * MINUTE);
        expect(api.recordWalletCardHomeVisit(id)).toEqual({
          anxietyIndex: { visitCount: 5, previousVisitAt: first + 3 * MINUTE, expiresAt: first + 60 * MINUTE },
          nightShift: { visitCount: 5, openedAt: first + 4 * MINUTE, expiresAt: morning },
        });
        jest.setSystemTime(morning);
        expect(api.recordWalletCardHomeVisit(id)).toEqual({
          anxietyIndex: { visitCount: 6, previousVisitAt: first + 4 * MINUTE, expiresAt: first + 60 * MINUTE },
        });
        jest.setSystemTime(first + 62 * MINUTE);
        expect(api.recordWalletCardHomeVisit(id)).toEqual({});
      });

      it('keeps visits through a failed lookup but forgets them across an expired ownership check', async () => {
        jest.setSystemTime(new Date(2026, 9, 2, 1));
        const card = {
          ...active, effects: [{ type: 'nightShift' }], validUntil: new Date(Date.now() + 120_000).toISOString(),
        };
        const api = await start(card);
        const visit = () => api.recordWalletCardHomeVisit(id);
        visit();
        visit();
        mockFetchNft.mockRejectedValueOnce(new Error('429'));
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...card, evidenceVersion: '6' } });
        api.pollAccountConfig();
        await jest.advanceTimersByTimeAsync(0);
        expect(visit().nightShift?.visitCount).toBe(3);

        jest.setSystemTime(Date.now() + 120_000);
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: {
          ...card, evidenceVersion: '7', validUntil: new Date(Date.now() + 120_000).toISOString(),
        } });
        api.pollAccountConfig();
        await jest.advanceTimersByTimeAsync(0);
        expect(visit()).toEqual({});
        visit();
        expect(visit().nightShift?.visitCount).toBe(3);
      });

      it('forgets visits on evidence loss, changing the NFT or leaving the active account', async () => {
        jest.setSystemTime(new Date(2026, 9, 2, 1));
        const card = {
          ...active, effects: [{ type: 'nightShift' }], validUntil: new Date(Date.now() + 120_000).toISOString(),
        };
        const api = await start(card);
        const visit = () => api.recordWalletCardHomeVisit(id);
        async function refresh(equippedCard: unknown) {
          mockCallBackendPost.mockResolvedValueOnce({ equippedCard });
          api.pollAccountConfig();
          await jest.advanceTimersByTimeAsync(0);
        }
        visit();
        visit();
        await refresh({ ...card, status: 'unverified', evidenceVersion: '6' });
        expect(visit()).toEqual({});
        await refresh({ ...card, evidenceVersion: '7' });
        expect(visit()).toEqual({});
        visit();
        const replacement = { ...card, ...otherActive, revision: 2, validUntil: card.validUntil };
        await refresh(replacement);
        expect(visit()).toEqual({});
        visit();
        expect(visit().nightShift?.visitCount).toBe(3);
        await api.setActivePollingAccount(undefined, {});
        expect(visit()).toEqual({});
        await start(replacement);
        expect(visit()).toEqual({});
      });

      it('checks expiry on reads while background timers are suspended', async () => {
        const api = await start({ ...active, effects, validUntil: new Date(Date.now() + 60_000).toISOString() });
        expect(api.getWalletCardEffects(id)).toEqual(effects);
        jest.setSystemTime(Date.now() + 60_000);
        expect(api.getWalletCardEffects(id)).toEqual([]);
      });

      it('refuses to rank a truncated week or a loss outside the market catalogue', async () => {
        await start({ ...active, effects: [{ type: 'worstTrade' }] });
        const { perpsGetWorstTrade } = await import('./perpsTrading');
        const market = { id: 'hyperliquid:hl:BTC', name: 'BTC', dex: '', wireAssetIndex: 0, index: 0 };
        const address = '0xUser';
        mockAccount.mockResolvedValue({ type: 'ton', byChain: { ton: wallet, arbitrum: { address } } });
        mockCallBackendGet.mockResolvedValue({ assetsByChain: { hyperliquid: [market] } });
        const { refreshPerpsAssets } = await import('../common/perpsAssets');
        await refreshPerpsAssets();
        const time = Date.now() - 10;
        const close = {
          coin: 'BTC', sz: '1', side: 'A', time, startPosition: '1', dir: 'Close Long', fee: '0',
          px: '90', closedPnl: '-10', oid: 1, tid: 1,
        };
        // One large order reaches the venue's raw fill limit, well under the grouped activity limit.
        const saturated = Array.from({ length: 2000 }, (_, i) => ({
          ...close, startPosition: String(2000 - i), tid: i + 1, time: time - 2000 + i,
        }));
        const venue = await import('../common/hyperliquidInfo');
        const info = jest.spyOn(venue, 'postHyperliquidInfo').mockResolvedValue([]);
        try {
          info.mockResolvedValueOnce(saturated);
          await expect(perpsGetWorstTrade(id)).rejects.toThrow('PerpsIncompleteData');
          info.mockResolvedValueOnce([close, { ...close, coin: 'OLD', oid: 2, tid: 2, closedPnl: '-100' }]);
          await expect(perpsGetWorstTrade(id)).rejects.toThrow('PerpsIncompleteData');
        } finally {
          info.mockRestore();
        }
      });

      it.each([false, true])('ranks exact realized amounts with history transport enabled: %s', async (enabled) => {
        await start({ ...active, effects: [{ type: 'worstTrade' }] });
        const { perpsGetWorstTrade } = await import('./perpsTrading');
        const { setIsBackendTransportEnabled } = await import('../transport');
        const market = { id: 'hyperliquid:hl:BTC', name: 'BTC', dex: '', wireAssetIndex: 0, index: 0 };
        mockAccount.mockResolvedValue({ type: 'ton', byChain: { ton: wallet, arbitrum: { address: '0xUser' } } });
        mockCallBackendGet.mockResolvedValue({ assetsByChain: { hyperliquid: [market] } });
        const { refreshPerpsAssets } = await import('../common/perpsAssets');
        await refreshPerpsAssets();
        const venue = await import('../common/hyperliquidInfo');
        const info = jest.spyOn(venue, 'postHyperliquidInfo').mockResolvedValue([]);
        const time = Date.now() - 10;
        const close = {
          coin: 'BTC', sz: '1', side: 'A', time, startPosition: '1', dir: 'Close Long', fee: '0',
          px: '90', closedPnl: '-0.0000001', oid: 1, tid: 1,
        };
        setIsBackendTransportEnabled(enabled);
        try {
          info.mockResolvedValueOnce([close, { ...close, dir: 'Sell', coin: '@107', closedPnl: '-100' }]);
          expect(await perpsGetWorstTrade(id)).toMatchObject({ realizedPnl: '-0.0000001' });
          // Two fills on one order lose more than the newer close by just 0.000000000000001.
          const first = { ...close, startPosition: '2', closedPnl: '-1', time: time - 2 };
          info.mockResolvedValueOnce([
            first, { ...close, tid: 2, closedPnl: '-0.000000000000002', time: time - 1 },
            { ...close, oid: 2, tid: 3, closedPnl: '-1.000000000000001' },
          ]);
          expect(await perpsGetWorstTrade(id)).toMatchObject({
            activityId: 'oid:1', realizedPnl: '-1.000000000000002',
          });
          for (const closedPnl of [undefined, 'bad', '1.0x']) {
            info.mockResolvedValueOnce([{ ...first, closedPnl }, { ...close, tid: 2 }]);
            await expect(perpsGetWorstTrade(id)).rejects.toThrow('PerpsIncompleteData');
          }
          info.mockResolvedValueOnce([{ ...close, startPosition: undefined }]);
          await expect(perpsGetWorstTrade(id)).rejects.toThrow('PerpsIncompleteData');
        } finally {
          setIsBackendTransportEnabled(false);
          info.mockRestore();
        }
      });

      it('reads the Perps pair for the selected account and loses both effects on clear', async () => {
        const api = await start({ ...active, effects: [{ type: 'liquidationSimulator' }, { type: 'worstTrade' }] });
        const { perpsGetCardLiquidations, perpsGetWorstTrade } = await import('./perpsTrading');
        const market = {
          id: 'hyperliquid:hl:BTC', name: 'BTC', dex: '', wireAssetIndex: 0, index: 0,
          maxLeverage: 10, context: { markPx: '95' },
        };
        mockAccount.mockResolvedValue({ type: 'ton', byChain: { ton: wallet, arbitrum: { address: '0xUser' } } });
        const eth = { ...market, id: 'hyperliquid:hl:ETH', name: 'ETH', wireAssetIndex: 1, index: 1 };
        mockCallBackendGet.mockResolvedValue({ assetsByChain: { hyperliquid: [market, eth] } });
        const { refreshPerpsAssets } = await import('../common/perpsAssets');
        await refreshPerpsAssets();
        const venue = await import('../common/hyperliquidInfo');
        const socket = await import('../common/hyperliquidSocket');
        const stream = jest.spyOn(socket, 'readSocketInfo').mockResolvedValue(undefined);
        const now = Date.now();
        // The display lists order 12 before order 11 in the same block. Both losses count towards the BTC close.
        const close = {
          coin: 'BTC', sz: '1', side: 'A', time: now - 100, startPosition: '1', dir: 'Close Long', fee: '0',
        };
        const fills = [
          { ...close, startPosition: '2', px: '92', closedPnl: '-4', oid: 11, tid: 101 },
          { ...close, px: '95', closedPnl: '-1', oid: 12, tid: 102 },
          { ...close, coin: 'ETH', px: '85', closedPnl: '-3', oid: 13, tid: 103 },
        ];
        const info = jest.spyOn(venue, 'postHyperliquidInfo').mockImplementation((request) => (
          Promise.resolve(request.type === 'userFillsByTime' ? fills : [])
        ));
        try {
          expect(await perpsGetCardLiquidations('1-mainnet', market.id, 'long')).toEqual([]);
          expect(await perpsGetWorstTrade('1-mainnet')).toBeUndefined();
          expect(info).not.toHaveBeenCalled();
          expect(await perpsGetCardLiquidations(id, market.id, 'long')).toEqual([
            { leverage: 5, liquidationPrice: '80' }, { leverage: 10, liquidationPrice: '90' },
          ]);
          expect(await perpsGetWorstTrade(id)).toMatchObject({
            activityId: 'oid:12', assetId: market.id, coin: 'BTC', side: 'long', realizedPnl: '-5', time: now - 100,
          });
          // Two separate BTC positions open and close within one block. Their losses are 6 and 21.
          const open = {
            ...close, dir: 'Open Long', side: 'B', startPosition: '0', sz: '2', px: '100', closedPnl: '0',
          };
          const block = [
            { ...open, oid: 20, tid: 200 },
            { ...close, startPosition: '2', px: '95', closedPnl: '-5', oid: 21, tid: 201 },
            { ...close, px: '99', closedPnl: '-1', oid: 22, tid: 202 },
            { ...open, oid: 23, tid: 203 },
            { ...close, startPosition: '2', px: '80', closedPnl: '-20', oid: 24, tid: 204 },
            { ...close, px: '99', closedPnl: '-1', oid: 25, tid: 205 },
            { ...close, coin: 'ETH', px: '76', closedPnl: '-24', oid: 26, tid: 206 },
          ];
          info.mockImplementation((request) => Promise.resolve(request.type === 'userFillsByTime' ? block : []));
          expect(await perpsGetWorstTrade(id)).toMatchObject({ coin: 'ETH', realizedPnl: '-24' });

          // A week spanning several display pages still needs only one read of the fills.
          const week = Array.from({ length: 101 }, (_, index) => ({
            ...close, px: '90', closedPnl: index ? '-1' : '-10',
            oid: index + 1, tid: index + 1, time: now - 500 + index,
          }));
          info.mockClear();
          info.mockImplementation((request) => Promise.resolve(request.type === 'userFillsByTime' ? week : []));
          expect(await perpsGetWorstTrade(id)).toMatchObject({ activityId: 'oid:1', realizedPnl: '-10' });
          expect(info.mock.calls.map(([request]) => request.type)).toEqual(['userFillsByTime']);
          info.mockImplementationOnce(() => Promise.resolve(Array.from({ length: 1001 }, (_, index) => ({
            ...week[0], oid: index + 1, tid: index + 1, time: now - 2000 + index,
          }))));
          await expect(perpsGetWorstTrade(id)).rejects.toThrow('PerpsIncompleteData');

          const delayed = new Deferred<typeof fills>();
          const requested = new Deferred();
          info.mockImplementationOnce(() => {
            requested.resolve();
            return delayed.promise;
          });
          const pending = perpsGetWorstTrade(id);
          await requested.promise;
          mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...initial, revision: 2 } });
          await api.changeWalletCard(id, { action: 'clear', ownerAddress });
          delayed.resolve(fills);
          expect(await pending).toBeUndefined();
          expect(await perpsGetCardLiquidations(id, market.id, 'long')).toEqual([]);
          expect(await perpsGetWorstTrade(id)).toBeUndefined();
        } finally {
          info.mockRestore();
          stream.mockRestore();
        }
      });

      it('shares the activity socket across owner and public profiles and ignores retired watches', async () => {
        const key = 'x'.repeat(43);
        const original = global.WebSocket;
        const sockets: TestSocket[] = [];
        class TestSocket {
          onopen!: NoneToVoidFunction;
          onmessage!: (event: { data: string }) => void;
          onclose!: (event: { code: number }) => void;
          sent: { addresses: unknown[]; cardWatch?: { id: number; key: string } }[] = [];
          close = jest.fn();

          constructor() {
            sockets.push(this);
          }

          send(raw: string) {
            this.sent.push(JSON.parse(raw));
          }

          signal(watchId: number) {
            this.onmessage({ data: JSON.stringify({ type: 'cardChanged', id: watchId }) });
          }
        }
        global.WebSocket = TestSocket as unknown as typeof WebSocket;
        const { getBackendSocket } = await import('../common/backendSocket');
        const activity = getBackendSocket('mainnet').watchWallets([{
          address: 'another-wallet', chain: 'tron', events: ['activity'],
        }]);
        try {
          const api = await start({ ...initial, watchKey: key });
          await jest.advanceTimersByTimeAsync(1100);
          expect(sockets).toHaveLength(1);
          const [socket] = sockets;
          socket.onopen();
          const watch = socket.sent[0].cardWatch!;
          expect(socket.sent[0]).toEqual({
            id: expect.any(Number), type: 'subscribe', cardWatch: { id: expect.any(Number), key },
            addresses: [{ address: 'another-wallet', chain: 'tron', events: ['activity'] }],
          });
          expect(mockCallBackendPost).toHaveBeenCalledWith('/account-config', expect.objectContaining({
            supportsCardSync: true, supportsCardWatch: true,
          }), { authToken: 'credential:key' });

          mockCallBackendPost.mockClear().mockResolvedValue({ equippedCard: { ...active, watchKey: key } });
          socket.signal(watch.id + 1);
          await jest.advanceTimersByTimeAsync(1200);
          expect(mockCallBackendPost).not.toHaveBeenCalled();
          socket.signal(watch.id);
          await jest.advanceTimersByTimeAsync(1200);
          expect(mockCallBackendPost).toHaveBeenCalledTimes(1);
          expect(updates().at(-1)).toMatchObject({ status: 'active', revision: 1, nft });

          socket.onclose({ code: 1006 });
          await jest.advanceTimersByTimeAsync(3000);
          const reconnected = sockets.at(-1)!;
          reconnected.onopen();
          expect(reconnected.sent[0].cardWatch).toEqual(watch);

          const lookup = new Deferred<typeof nft>();
          const secondCard = { ...otherActive, revision: 2 };
          mockFetchNft.mockReturnValueOnce(lookup.promise);
          mockCallBackendPost.mockClear().mockResolvedValue({ equippedCard: { ...secondCard, watchKey: key } });
          const editing = api.changeWalletCard(id, { action: 'install', ownerAddress, nftAddress: other });
          await jest.advanceTimersByTimeAsync(0);
          expect(writes()).toHaveLength(1);
          reconnected.signal(watch.id);
          reconnected.signal(watch.id);
          await jest.advanceTimersByTimeAsync(1200);
          expect(mockCallBackendPost).toHaveBeenCalledTimes(1);
          lookup.resolve({ ...nft, address: other, index: 8 });
          expect(await editing).toBe(true);
          await jest.advanceTimersByTimeAsync(1200);
          expect(mockCallBackendPost).toHaveBeenCalledTimes(2);
          expect(updates().at(-1)).toMatchObject({ revision: 2, nft: { address: other } });

          await api.setActivePollingAccount(undefined, {});
          await jest.advanceTimersByTimeAsync(1200);
          expect(reconnected.sent.at(-1)?.cardWatch).toBeUndefined();
          mockCallBackendPost.mockClear();
          reconnected.signal(watch.id);
          await jest.advanceTimersByTimeAsync(1200);
          expect(mockCallBackendPost).not.toHaveBeenCalled();

          const publicKey = 'p'.repeat(43);
          const profile = `/profiles/ton/${ownerAddress}`;
          const attributes = [{ trait_type: 'Card Type', value: 'Gold' }];
          let published = false;
          mockCallBackendGet.mockImplementation((url) => Promise.resolve(url === profile ? {
            watchKey: publicKey,
            // eslint-disable-next-line no-null/no-null
            card: published ? { nftAddress, cardId: 5, attributes } : null,
          } : {}));
          await start(undefined, id, 'view');
          await jest.advanceTimersByTimeAsync(1200);
          const publicWatch = reconnected.sent.at(-1)!.cardWatch!;
          expect(publicWatch.key).toBe(publicKey);
          expect(updates().at(-1)).toMatchObject({ status: 'none' });

          setIsAppFocused(false);
          published = true;
          reconnected.signal(publicWatch.id);
          await jest.advanceTimersByTimeAsync(1200);
          expect(updates().at(-1)).toMatchObject({
            status: 'active', revision: 0, effects: [],
            nft: { address: nftAddress, ownerAddress, metadata: { mtwCardId: 5, mtwCardType: 'gold' } },
          });
          expect(mockFetchNft).not.toHaveBeenCalled();
          await api.setActivePollingAccount(undefined, {});
          await jest.advanceTimersByTimeAsync(1200);
          expect(reconnected.sent.at(-1)?.cardWatch).toBeUndefined();
          expect(updates().at(-1)).toMatchObject({ status: 'active' });
        } finally {
          activity.destroy();
          await jest.advanceTimersByTimeAsync(1200);
          global.WebSocket = original;
        }
      });

      it('keeps a successful edit when an earlier refresh confirms it during the NFT lookup', async () => {
        const api = await start(initial);
        const refresh = new Deferred<{ equippedCard: typeof active }>();
        mockCallBackendPost.mockClear().mockReturnValueOnce(refresh.promise)
          .mockResolvedValue({ equippedCard: active });
        api.pollAccountConfig();
        await jest.advanceTimersByTimeAsync(0);
        expect(mockCallBackendPost).toHaveBeenCalledTimes(1);

        const lookup = new Deferred<typeof nft>();
        mockFetchNft.mockReturnValueOnce(lookup.promise);
        const editing = api.changeWalletCard(id, { action: 'install', ownerAddress, nftAddress });
        await jest.advanceTimersByTimeAsync(0);
        expect(writes()).toHaveLength(1);
        expect(mockFetchNft).toHaveBeenCalledTimes(1);
        refresh.resolve({ equippedCard: { ...active, status: 'unverified', evidenceVersion: '6' } });
        await jest.advanceTimersByTimeAsync(0);
        lookup.resolve(nft);
        expect(await editing).toBe(true);
        expect(mockCallBackendPost).toHaveBeenCalledTimes(2);
        expect(updates().at(-1)).toMatchObject({ status: 'unverified', revision: 1, nft: undefined });
      });

      it('imports a cosmetic card into a new profile', async () => {
        const api = await start(initial);
        expect(mockCallBackendPost).toHaveBeenCalledWith('/account-config', expect.objectContaining({
          supportsCardSync: true, byChain: { ton: { address: ownerAddress } },
        }), { authToken: 'credential:key' });
        expect(updates()).toEqual([expect.objectContaining({ status: 'none', revision: 0 })]);
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: active });
        expect(await api.changeWalletCard(id, { action: 'adopt', ownerAddress, nftAddress })).toBe(true);
        expect(writes()).toEqual([[path, { expectedRevision: 0, nftAddress }, {
          method: 'PUT', authToken: 'credential:key',
        }]]);
        expect(updates().at(-1)).toMatchObject({ status: 'active', nft });
      });

      it('accepts a competing install, ignores stale evidence and never seeds a cleared profile', async () => {
        const api = await start(initial);
        mockCallBackendPost.mockRejectedValueOnce(new Error('409')).mockResolvedValueOnce({ equippedCard: active });
        const adopt = { action: 'adopt', ownerAddress, nftAddress: other } as const;
        const result = api.changeWalletCard(id, adopt);
        await jest.advanceTimersByTimeAsync(0);
        expect(await result).toBe(false);
        expect(updates().at(-1)).toMatchObject({ status: 'active', nft });
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: {
          ...active, status: 'unverified', evidenceVersion: '10',
        } });
        api.pollAccountConfig();
        await jest.advanceTimersByTimeAsync(0);
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: active });
        api.pollAccountConfig();
        await jest.advanceTimersByTimeAsync(0);
        expect(updates().at(-1)).toMatchObject({ status: 'unverified', nft: undefined });
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...initial, revision: 2 } });
        expect(await api.changeWalletCard(id, { action: 'clear', ownerAddress })).toBe(true);
        expect(updates().at(-1)).toMatchObject({ status: 'none', revision: 2 });
        expect(await api.changeWalletCard(id, adopt)).toBe(false);
        expect(writes()).toHaveLength(2);
      });

      describe('trade replay cards', () => {
        const stop = 1736010000000;
        const market = { id: 'hyperliquid:hl:BTC', name: 'BTC', dex: '', wireAssetIndex: 0, index: 0 };
        const close = {
          coin: 'BTC', px: '95', sz: '1', side: 'A', time: stop + 10, startPosition: '1',
          dir: 'Close Long', closedPnl: '-5', oid: 11, tid: 101, fee: '0.02',
        };
        const open = {
          ...close, px: '100', side: 'B', time: stop - 2 * MINUTE, startPosition: '0',
          dir: 'Open Long', closedPnl: '0', oid: 10, tid: 100,
        };
        function candle(t: number) {
          return { t, T: t + 59_999, s: 'BTC', i: '1m', o: '94', h: '96', l: '92', c: '95.000000000000001' };
        }

        async function setupReplay(readCandles: () => Promise<unknown>, now = stop + 270_000) {
          jest.setSystemTime(now);
          const api = await start({
            ...active, effects: [{ type: 'tradeReplay' }], validUntil: new Date(now + 120_000).toISOString(),
          });
          const { perpsGetTradeReplay } = await import('./perpsTrading');
          mockAccount.mockResolvedValue({ type: 'ton', byChain: { ton: wallet, arbitrum: { address: '0xUser' } } });
          mockCallBackendGet.mockResolvedValue({ assetsByChain: { hyperliquid: [market] } });
          const venue = await import('../common/hyperliquidInfo');
          const socket = await import('../common/hyperliquidSocket');
          jest.spyOn(socket, 'readSocketInfo').mockResolvedValue(undefined);
          const info = jest.spyOn(venue, 'postHyperliquidInfo').mockImplementation(async (request) => {
            if (request.type === 'candleSnapshot') return readCandles();
            return request.type === 'userFills' ? [close, open] : [];
          });
          return { api, info, replay: perpsGetTradeReplay };
        }

        afterEach(() => {
          jest.restoreAllMocks();
        });

        it('stops at the fill and reveals the exit candle only after it has closed', async () => {
          const { replay, info } = await setupReplay(() => Promise.resolve([
            candle(stop + 4 * MINUTE), candle(stop + MINUTE), candle(stop - MINUTE),
            { ...candle(stop), h: '120', c: '119' }, candle(stop - 2 * MINUTE),
          ]));
          expect(await replay('1-mainnet', 'oid:11')).toBeUndefined();
          expect(info).not.toHaveBeenCalled();
          expect(await replay(id, 'unknown')).toBeUndefined();
          expect(info.mock.calls.some(([request]) => request.type === 'candleSnapshot')).toBe(false);
          const result = await replay(id, 'oid:11');
          expect(result?.fill).toMatchObject({
            activityId: 'oid:11', px: '95', time: stop + 10, positionOpenedAt: stop - 2 * MINUTE, eventKind: 'closed',
          });
          expect(result?.intervalMs).toBe(60_000);
          expect(result?.before).toEqual([
            { time: 1736009880000, open: '94', high: '96', low: '92', close: '95.000000000000001' },
            { time: 1736009940000, open: '94', high: '96', low: '92', close: '95.000000000000001' },
          ]);
          expect(result?.reveal).toEqual([
            { time: stop, open: '94', high: '120', low: '92', close: '119' },
            { time: 1736010060000, open: '94', high: '96', low: '92', close: '95.000000000000001' },
          ]);
          expect(info.mock.calls.at(-1)?.[0]).toEqual({
            type: 'candleSnapshot',
            req: { coin: 'BTC', interval: '1m', startTime: 1736009160000, endTime: 1736010239999 },
          });
        });

        it('can rewind to a buy on a history page and never exposes a live candle', async () => {
          const { replay } = await setupReplay(() => Promise.resolve([
            candle(stop - 3 * MINUTE), candle(stop - 2 * MINUTE),
          ]), stop - 2 * MINUTE + 2000);
          const result = await replay(id, 'oid:10', '1736010000010:oid%3A11');
          expect(result?.fill.eventKind).toBe('opened');
          expect(result?.before).toHaveLength(1);
          expect(result?.reveal).toEqual([]);
        });

        it('selects a longer interval for older trades and rejects a different market', async () => {
          const { replay, info } = await setupReplay(() => Promise.resolve([
            { ...candle(stop - 300_000), T: stop - 1, i: '5m', s: 'ETH' },
          ]), stop + 7 * 86_400_000);
          await expect(replay(id, 'oid:11')).rejects.toThrow('PerpsIncompleteData');
          expect(info.mock.calls.at(-1)?.[0]).toMatchObject({ req: { interval: '5m', coin: 'BTC' } });
        });

        it('drops the replay when the card is cleared during a candle request', async () => {
          const requested = new Deferred();
          const response = new Deferred<unknown>();
          const { api, replay } = await setupReplay(() => {
            requested.resolve();
            return response.promise;
          });
          const pending = replay(id, 'oid:11');
          await requested.promise;
          mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...initial, revision: 2 } });
          await api.changeWalletCard(id, { action: 'clear', ownerAddress });
          response.resolve([candle(stop - MINUTE)]);
          expect(await pending).toBeUndefined();
        });
      });

      it('keeps a remote reset and refuses a write after the stored address changes', async () => {
        const api = await start({ ...initial, revision: 4 });
        expect(await api.changeWalletCard(id, { action: 'adopt', ownerAddress, nftAddress })).toBe(false);
        mockAccount.mockResolvedValue({ type: 'ton', byChain: { ton: { ...wallet, address: 'another' } } });
        expect(await api.changeWalletCard(id, { action: 'install', ownerAddress, nftAddress })).toBe(false);
        expect(writes()).toHaveLength(0);
      });

      it('uses the owner chosen in Customize Wallet even when another account is active', async () => {
        const api = await start(undefined);
        const selected = '1-mainnet';
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...initial, revision: 3 } })
          .mockResolvedValueOnce({ equippedCard: { ...active, revision: 4 } });
        expect(await api.changeWalletCard(selected, { action: 'install', ownerAddress, nftAddress })).toBe(true);
        expect(writes()[0][1]).toEqual({ expectedRevision: 3, nftAddress });
        expect(updates().at(-1)).toMatchObject({ accountId: selected, status: 'active', nft });
      });

      it('ignores a mismatched profile and never applies an NFT owned by another address', async () => {
        const api = await start({ ...active, ownerAddress: 'unrelated' });
        expect(updates()).toEqual([]);
        mockFetchNft.mockResolvedValueOnce({ ...nft, ownerAddress: 'buyer' });
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: active });
        api.pollAccountConfig();
        await jest.advanceTimersByTimeAsync(0);
        expect(updates().at(-1)).toMatchObject({ status: 'unverified', nft: undefined });
        expect(writes()).toHaveLength(0);
      });

      it('compares uncached market tokens with 14 changes at the start of the 30-day window', async () => {
        await start({ ...active, effects: [{ type: 'assetCorrelations' }] });
        const { fetchCardAssetCorrelations } = await import('./market');
        const { getTokenById } = await import('../common/tokens');
        const today = Math.floor(Date.now() / 86_400_000);
        const points = Array.from({ length: 15 }, (_, i) => [(today - 31 + i) * 86400, i % 2 ? 110 : 100]);
        mockCallBackendGet.mockResolvedValue({ points });
        const asset = 'ton:EQB4IwqWZPUczntdry8vSN2tsJKt-9F7iIb7gEFREYYOB563';
        jest.mocked(getTokenById).mockReturnValueOnce(undefined).mockReturnValueOnce(undefined);
        expect(await fetchCardAssetCorrelations(id, asset, ['ton:native'])).toEqual([
          { tokenId: 'ton:native', correlation: 1, sampleCount: 14 },
        ]);
        const params = { base: 'USD', period: '3M', withSegments: true };
        expect(mockCallBackendGet).toHaveBeenCalledWith(
          '/prices/chart/ton%3AEQB4IwqWZPUczntdry8vSN2tsJKt-9F7iIb7gEFREYYOB563', params,
        );
        expect(mockCallBackendGet).toHaveBeenCalledWith('/prices/chart/ton%3AGRAM', params);
      });

      it('compares only distinct charts for an active correlation card and drops late results', async () => {
        const api = await start({ ...active, effects: [{ type: 'assetCorrelations' }] });
        const { fetchCardAssetCorrelations } = await import('./market');
        const today = Math.floor(Date.now() / 86_400_000);
        const points = Array.from({ length: 16 }, (_, i) => [(today - 16 + i) * 86400, i % 2 ? 110 : 100]);
        const requests: string[] = [];
        mockCallBackendGet.mockImplementation((url: string) => {
          requests.push(url);
          if (url.endsWith('unavailable')) return Promise.reject(new Error('offline'));
          return Promise.resolve({ points });
        });
        const candidates = ['base', 'peer', 'peer', 'unavailable'];
        expect(await fetchCardAssetCorrelations('1-mainnet', 'base', candidates)).toEqual([]);
        expect(requests).toEqual([]);
        expect(await fetchCardAssetCorrelations(id, 'base', candidates)).toEqual([
          { tokenId: 'peer', correlation: 1, sampleCount: 15 },
        ]);
        expect(requests).toEqual([
          '/prices/chart/ton%3Abase', '/prices/chart/ton%3Apeer', '/prices/chart/ton%3Aunavailable',
        ]);

        const pending = new Deferred<{ points: number[][] }>();
        const requested = new Deferred();
        mockCallBackendGet.mockResolvedValueOnce({ points }).mockImplementationOnce(() => {
          requested.resolve();
          return pending.promise;
        });
        const result = fetchCardAssetCorrelations(id, 'base', ['peer']);
        await requested.promise;
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...initial, revision: 2 } });
        await api.changeWalletCard(id, { action: 'clear', ownerAddress });
        pending.resolve({ points });
        expect(await result).toEqual([]);
      });

      it('keeps a confirmed card while the server is unreachable', async () => {
        await start({ ...active, validUntil: new Date(Date.now() + 60_000).toISOString() });
        mockCallBackendPost.mockRejectedValue(new Error('offline'));
        await jest.advanceTimersByTimeAsync(30 * 60_000);
        expect(updates()).toEqual([expect.objectContaining({ status: 'active', nft })]);
      });

      it.each([[id, 'the active account'], ['1-mainnet', 'another account']])(
        'reports only the last of several quick choices for %s, %s', async (accountId) => {
          const api = await start(accountId === id ? active : undefined);
          const reported = updates().length;
          let stored: AnyLiteral = active;
          mockCallBackendPost.mockImplementation((url: string, body: AnyLiteral) => {
            if (url === path) {
              const card = body.nftAddress === other ? otherActive : active;
              stored = { ...(body.nftAddress ? card : initial), revision: body.expectedRevision + 1 };
            }
            return Promise.resolve({ equippedCard: stored });
          });

          expect(await Promise.all([
            api.changeWalletCard(accountId, { action: 'install', ownerAddress, nftAddress: other }),
            api.changeWalletCard(accountId, { action: 'clear', ownerAddress }),
            api.changeWalletCard(accountId, { action: 'install', ownerAddress, nftAddress: other }),
          ])).toEqual([true, true, true]);
          expect(writes()).toHaveLength(3);
          expect(updates().slice(reported)).toEqual([
            expect.objectContaining({ accountId, revision: 4, nft: expect.objectContaining({ address: other }) }),
          ]);
        },
      );

      it('keeps installing a minted card that the issuer has not listed yet', async () => {
        const api = await start(active);
        const { ApiServerError } = await import('../errors');
        let isListed = false;
        mockCallBackendPost.mockImplementation((url: string) => {
          if (url !== path) return Promise.resolve({ equippedCard: active });
          return isListed
            ? Promise.resolve({ equippedCard: { ...otherActive, revision: 2 } })
            : Promise.reject(new ApiServerError('Unknown card', 403));
        });

        const result = api.changeWalletCard(id, { action: 'install', ownerAddress, nftAddress: other });
        await jest.advanceTimersByTimeAsync(6_000);
        expect(updates()).toHaveLength(1);
        // Opening Customize Wallet while the issuer catches up must not supersede the mint.
        const refresh = api.changeWalletCard(id, { action: 'refresh', ownerAddress });
        const receipt = api.changeWalletCard(id, { action: 'receive', ownerAddress, nftAddress });
        isListed = true;
        await jest.advanceTimersByTimeAsync(5_000);
        expect(await result).toBe(true);
        expect(await refresh).toBe(true);
        expect(await receipt).toBe(false);
        expect(updates().slice(1)).toEqual([
          expect.objectContaining({ revision: 2, nft: expect.objectContaining({ address: other }) }),
        ]);
      });

      it('gives up a rejected card once the user makes another choice', async () => {
        const api = await start(active);
        const { ApiServerError } = await import('../errors');
        mockCallBackendPost.mockImplementation((url: string, body: AnyLiteral) => {
          if (url !== path) return Promise.resolve({ equippedCard: active });
          return body.nftAddress
            ? Promise.reject(new ApiServerError('Unknown card', 403))
            : Promise.resolve({ equippedCard: { ...initial, revision: 2 } });
        });

        const rejected = api.changeWalletCard(id, { action: 'install', ownerAddress, nftAddress: other });
        await jest.advanceTimersByTimeAsync(1_000);
        const reset = api.changeWalletCard(id, { action: 'clear', ownerAddress });
        await jest.advanceTimersByTimeAsync(1_000);
        expect(await Promise.all([rejected, reset])).toEqual([false, true]);
        expect(updates().slice(1)).toEqual([expect.objectContaining({ status: 'none', revision: 2 })]);
      });

      it.each([[id, 'the active account'], ['1-mainnet', 'another account']])(
        'saves a reset at once instead of a card that waits for its issuer, for %s, %s', async (accountId) => {
          const api = await start(accountId === id ? active : undefined);
          const { ApiServerError } = await import('../errors');
          let isListed = false;
          mockCallBackendPost.mockImplementation((url: string, body: AnyLiteral) => {
            if (url !== path) return Promise.resolve({ equippedCard: active });
            if (!body.nftAddress) return Promise.resolve({ equippedCard: { ...initial, revision: 2 } });
            return isListed
              ? Promise.resolve({ equippedCard: { ...otherActive, revision: 2 } })
              : Promise.reject(new ApiServerError('Unknown card', 403));
          });

          const rejected = api.changeWalletCard(accountId, { action: 'install', ownerAddress, nftAddress: other });
          // In the longest pause between the attempts
          await jest.advanceTimersByTimeAsync(18_000);
          isListed = true;
          const attempts = writes().length;
          const reset = api.changeWalletCard(accountId, { action: 'clear', ownerAddress });
          await jest.advanceTimersByTimeAsync(0);
          expect(await Promise.all([rejected, reset])).toEqual([false, true]);
          expect(writes().slice(attempts).map(([, body]) => body)).toEqual([
            // eslint-disable-next-line no-null/no-null
            { expectedRevision: 1, nftAddress: null },
          ]);
          expect(updates().at(-1)).toMatchObject({ accountId, status: 'none', revision: 2 });
        },
      );

      it('keeps the order of the edits when their account becomes active', async () => {
        const api = await start(undefined);
        const selected = '1-mainnet';
        let stored: AnyLiteral = active;
        let finishFirstWrite: NoneToVoidFunction | undefined;
        mockCallBackendPost.mockImplementation(async (url: string, body: AnyLiteral) => {
          if (url !== path) return { equippedCard: stored };
          if (body.expectedRevision !== stored.revision) throw new Error('409');
          if (!finishFirstWrite) {
            await new Promise<void>((resolve) => {
              finishFirstWrite = resolve;
            });
          }
          stored = { ...(body.nftAddress ? otherActive : initial), revision: stored.revision + 1 };
          return { equippedCard: stored };
        });

        const install = api.changeWalletCard(selected, { action: 'install', ownerAddress, nftAddress: other });
        await jest.advanceTimersByTimeAsync(0);
        await api.setActivePollingAccount(selected, {});
        await jest.advanceTimersByTimeAsync(0);
        const reset = api.changeWalletCard(selected, { action: 'clear', ownerAddress });
        await jest.advanceTimersByTimeAsync(0);
        // The first poll of the account answered with the card from before both edits
        expect(updates()).toEqual([]);

        finishFirstWrite!();
        await jest.advanceTimersByTimeAsync(0);
        expect(await Promise.all([install, reset])).toEqual([true, true]);
        expect(stored).toMatchObject({ status: 'none', revision: 3 });
        expect(updates()).toEqual([expect.objectContaining({ accountId: selected, status: 'none', revision: 3 })]);
      });

      it('shows only the choice of another device after it replaced two quick edits', async () => {
        const api = await start(active);
        const remote = { ...active, revision: 3 };
        let showRemoteNft: NoneToVoidFunction | undefined;
        mockFetchNft.mockImplementation((network, address) => (address === other
          ? Promise.resolve({ ...nft, address, index: 8 })
          : new Promise((resolve) => {
            showRemoteNft = () => resolve(nft);
          })));
        mockCallBackendPost.mockImplementation((url: string, body: AnyLiteral) => {
          if (url !== path) return Promise.resolve({ equippedCard: remote });
          return body.nftAddress
            ? Promise.resolve({ equippedCard: { ...otherActive, revision: 2 } })
            : Promise.reject(new Error('409'));
        });

        const edits = Promise.all([
          api.changeWalletCard(id, { action: 'install', ownerAddress, nftAddress: other }),
          api.changeWalletCard(id, { action: 'clear', ownerAddress }),
        ]);
        await jest.advanceTimersByTimeAsync(0);
        expect(await edits).toEqual([true, false]);
        expect(updates().slice(1)).toEqual([]);

        showRemoteNft!();
        await jest.advanceTimersByTimeAsync(0);
        expect(updates().slice(1)).toEqual([expect.objectContaining({ status: 'active', revision: 3, nft })]);
      });

      it('saves an edit made before the first config response when the user opens another account', async () => {
        const api = await start(undefined, '0-testnet');
        mockCallBackendPost.mockReturnValueOnce(new Promise(() => {}));
        await api.setActivePollingAccount(id, {});
        await jest.advanceTimersByTimeAsync(0);
        const reset = api.changeWalletCard(id, { action: 'clear', ownerAddress });
        await jest.advanceTimersByTimeAsync(0);
        mockCallBackendPost.mockImplementation((url: string) => Promise.resolve({
          equippedCard: url === path ? { ...initial, revision: 2 } : active,
        }));
        await api.setActivePollingAccount('0-testnet', {});
        await jest.advanceTimersByTimeAsync(0);

        expect(await reset).toBe(true);
        // eslint-disable-next-line no-null/no-null
        expect(writes().map(([, body]) => body)).toEqual([{ expectedRevision: 1, nftAddress: null }]);
        expect(updates().at(-1)).toMatchObject({ accountId: id, status: 'none', revision: 2 });
      });

      it('keeps the newest choice on the screen while its account is still read from the storage', async () => {
        const api = await start(active);
        let finishReset: NoneToVoidFunction | undefined;
        mockCallBackendPost.mockImplementation((url: string, body: AnyLiteral) => {
          if (body.nftAddress) return Promise.resolve({ equippedCard: { ...otherActive, revision: 3 } });
          return new Promise((resolve) => {
            finishReset = () => resolve({ equippedCard: { ...initial, revision: 2 } });
          });
        });
        const reset = api.changeWalletCard(id, { action: 'clear', ownerAddress });
        await jest.advanceTimersByTimeAsync(0);

        let finishLookup: NoneToVoidFunction | undefined;
        mockAccount.mockReturnValueOnce(new Promise((resolve) => {
          finishLookup = () => resolve({ type: 'ton', byChain: { ton: wallet } });
        }));
        const install = api.changeWalletCard(id, { action: 'install', ownerAddress, nftAddress: other });
        finishReset!();
        await jest.advanceTimersByTimeAsync(0);
        expect(await reset).toBe(true);
        expect(updates().slice(1)).toEqual([]);

        finishLookup!();
        await jest.advanceTimersByTimeAsync(0);
        expect(await install).toBe(true);
        expect(updates().slice(1)).toEqual([
          expect.objectContaining({ revision: 3, nft: expect.objectContaining({ address: other }) }),
        ]);
      });

      it('stops retrying a rejected card while the account of a newer edit is still read', async () => {
        const api = await start(active);
        const { ApiServerError } = await import('../errors');
        mockCallBackendPost.mockImplementation((url: string) => (url === path
          ? Promise.reject(new ApiServerError('Unknown card', 403))
          : Promise.resolve({ equippedCard: active })));
        const rejected = api.changeWalletCard(id, { action: 'install', ownerAddress, nftAddress: other });
        await jest.advanceTimersByTimeAsync(1_000);
        const attempts = writes().length;
        expect(attempts).toBeGreaterThan(0);

        let finishLookup: NoneToVoidFunction | undefined;
        mockAccount.mockReturnValueOnce(new Promise((resolve) => {
          finishLookup = () => resolve(undefined);
        }));
        const reset = api.changeWalletCard(id, { action: 'clear', ownerAddress });
        await jest.advanceTimersByTimeAsync(60_000);
        expect(await rejected).toBe(false);
        expect(writes()).toHaveLength(attempts);
        finishLookup!();
        expect(await reset).toBe(false);
      });

      it('keeps installing a minted card after the user opens another account', async () => {
        const api = await start(active);
        const { ApiServerError } = await import('../errors');
        let isListed = false;
        mockCallBackendPost.mockImplementation((url: string) => {
          if (url !== path) return Promise.resolve({ equippedCard: active });
          return isListed
            ? Promise.resolve({ equippedCard: { ...otherActive, revision: 2 } })
            : Promise.reject(new ApiServerError('Unknown card', 403));
        });

        const result = api.changeWalletCard(id, { action: 'install', ownerAddress, nftAddress: other });
        await jest.advanceTimersByTimeAsync(1_000);
        await api.setActivePollingAccount('0-testnet', {});
        isListed = true;
        await jest.advanceTimersByTimeAsync(2_000);
        expect(await result).toBe(true);
        expect(updates().at(-1)).toMatchObject({ accountId: id, revision: 2, status: 'active' });
      });

      it('does not bring back a card that left the wallet before the server noticed', async () => {
        const api = await start({ ...active, effects });
        expect(api.getWalletCardEffects(id)).toEqual(effects);
        mockFetchNft.mockResolvedValue({ ...nft, ownerAddress: 'buyer' });
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...active, effects } });
        api.pollAccountConfig();
        await jest.advanceTimersByTimeAsync(0);
        expect(updates().at(-1)).toMatchObject({ status: 'unverified', revision: 1, nft: undefined, effects: [] });
        expect(api.getWalletCardEffects(id)).toEqual([]);
      });

      it('shows only a verified public card for a view wallet and drops it when the owner hides it', async () => {
        const profile = `/profiles/ton/${ownerAddress}`;
        let published = true;
        let offline = false;
        mockCallBackendGet.mockImplementation((url) => {
          if (url !== profile) return Promise.resolve({});
          if (offline) return Promise.reject(new Error('offline'));
          // eslint-disable-next-line no-null/no-null
          return Promise.resolve({ card: published ? { nftAddress, cardId: 5 } : null });
        });
        const api = await start({ ...active, effects }, id, 'view');
        expect(mockCallBackendGet).toHaveBeenCalledWith(profile);
        expect(mockCallBackendPost).toHaveBeenCalledWith('/account-config', expect.anything());
        expect(updates().at(-1)).toMatchObject({ status: 'active', nft, effects: [] });
        expect(api.getWalletCardEffects(id)).toEqual([]);
        expect(await api.changeWalletCard(id, { action: 'install', ownerAddress, nftAddress })).toBe(false);
        expect(writes()).toEqual([]);
        offline = true;
        await jest.advanceTimersByTimeAsync(30_000);
        expect(updates().at(-1)).toMatchObject({ status: 'active', nft });
        offline = false;
        published = false;
        await jest.advanceTimersByTimeAsync(30_000);
        expect(updates().at(-1)).toMatchObject({ status: 'none', nft: undefined });
      });

      it('keeps the cached publication while the legacy metadata lookup is incomplete', async () => {
        const reply = new Deferred<unknown>();
        mockCallBackendGet.mockImplementation((url: string) => (
          url.startsWith('/profiles/') ? reply.promise : Promise.resolve({})
        ));
        await start(undefined, id, 'view');
        mockFetchNft.mockResolvedValueOnce(undefined)
          .mockResolvedValueOnce({ ...nft, ownerAddress: undefined })
          .mockResolvedValueOnce({ ...nft, collectionAddress: undefined });
        reply.resolve({ card: { nftAddress, cardId: 5 } });
        await jest.advanceTimersByTimeAsync(60_000);
        expect(mockFetchNft).toHaveBeenCalledTimes(3);
        expect(updates()).toEqual([]);
        await jest.advanceTimersByTimeAsync(30_000);
        expect(updates().at(-1)).toMatchObject({ status: 'active', nft });
      });

      it('restores a public card if the first update arrived before view wallet registration', async () => {
        mockCallBackendGet.mockImplementation((url: string) => Promise.resolve(
          url === `/profiles/ton/${ownerAddress}` ? { card: { nftAddress, cardId: 5 } } : {},
        ));
        await start(undefined, id, 'view');
        expect(updates().at(-1)).toMatchObject({ status: 'active', nft });

        // The app discards updates until it can match the account and its owner address.
        mockOnUpdate.mockClear();
        await jest.advanceTimersByTimeAsync(30_000);
        expect(updates().at(-1)).toMatchObject({ status: 'active', nft, effects: [] });
        expect(mockFetchNft).toHaveBeenCalledTimes(1);

        const attributes = [{ trait_type: 'Card Type', value: 'Silver' }];
        mockCallBackendGet.mockImplementation((url: string) => Promise.resolve(
          url === `/profiles/ton/${ownerAddress}` ? { card: { nftAddress, cardId: 5, attributes } } : {},
        ));
        await jest.advanceTimersByTimeAsync(30_000);
        expect(updates().at(-1)?.nft?.metadata).toMatchObject({ mtwCardId: 5, mtwCardType: 'silver' });
      });

      it('rejects a public index mismatch and ignores late replies after changing accounts', async () => {
        const response = new Deferred<unknown>();
        mockCallBackendGet.mockImplementation((url: string) => Promise.resolve(
          url.startsWith('/profiles/') ? { card: { nftAddress, cardId: 9 } } : {},
        ));
        const api = await start(undefined, id, 'view');
        expect(updates().at(-1)).toMatchObject({ status: 'none' });
        mockCallBackendGet.mockImplementation((url: string) => (
          url.startsWith('/profiles/') ? response.promise : Promise.resolve({})
        ));
        await jest.advanceTimersByTimeAsync(30_000);
        await api.setActivePollingAccount('0-testnet', {});
        response.resolve({ card: { nftAddress, cardId: 5 } });
        await jest.advanceTimersByTimeAsync(0);
        expect(updates().some(({ nft }) => nft)).toBe(false);
      });

      it('changes visibility only for the selected NFT and keeps the background when hidden', async () => {
        const api = await start({ ...active, isPublic: true });
        expect(updates().at(-1)).toMatchObject({ nft, isPublic: true });
        const hide = { action: 'visibility', ownerAddress, nftAddress, isPublic: false } as const;
        expect(await api.changeWalletCard(id, { ...hide, nftAddress: other })).toBe(false);
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...active, revision: 2, isPublic: false } });
        expect(await api.changeWalletCard(id, hide)).toBe(true);
        expect(writes().map(([, body]) => body)).toEqual([{ expectedRevision: 1, isPublic: false }]);
        expect(updates().at(-1)).toMatchObject({ status: 'active', nft, isPublic: false });
      });

      it('fills a slot cleared on another device before the change notification arrives', async () => {
        const api = await start(active);
        mockCallBackendPost.mockImplementation((url: string) => Promise.resolve({
          equippedCard: url === path ? { ...otherActive, revision: 3 } : { ...initial, revision: 2 },
        }));
        const saved = api.changeWalletCard(id, { action: 'receive', ownerAddress, nftAddress: other });
        await jest.advanceTimersByTimeAsync(0);
        expect(await saved).toBe(true);
        expect(writes().map(([, body]) => body)).toEqual([{ expectedRevision: 2, nftAddress: other }]);
        expect(updates().at(-1)).toMatchObject({ status: 'active', revision: 3, nft: { address: other } });
      });

      it('does not replace a newer remote choice when a receipt sees a stale empty slot', async () => {
        const api = await start(initial);
        mockCallBackendPost.mockResolvedValue({ equippedCard: active });
        const saved = api.changeWalletCard(id, { action: 'receive', ownerAddress, nftAddress: other });
        await jest.advanceTimersByTimeAsync(0);
        expect(await saved).toBe(false);
        expect(writes()).toEqual([]);
        expect(updates().at(-1)).toMatchObject({ revision: 1, nft });
      });

      it('saves an opt-out before the next receipt without hiding a concurrent selection', async () => {
        const api = await start({ ...initial, isPublic: true });
        const hide = { action: 'visibility', ownerAddress, isPublic: false } as const;
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...initial, revision: 1, isPublic: false } });
        expect(await api.changeWalletCard(id, hide)).toBe(true);
        expect(updates().at(-1)).toMatchObject({ status: 'none', isPublic: false });
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...initial, revision: 1, isPublic: false } });
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...active, revision: 2, isPublic: false } });
        expect(await api.changeWalletCard(id, { action: 'receive', ownerAddress, nftAddress })).toBe(true);
        expect(await api.changeWalletCard(id, { ...hide, isPublic: true })).toBe(false);
        expect(writes().map(([, body]) => body)).toEqual([
          { expectedRevision: 0, isPublic: false }, { expectedRevision: 1, nftAddress },
        ]);
        expect(updates().at(-1)).toMatchObject({ status: 'active', nft, isPublic: false });
      });

      it('distinguishes an inventory rescan from a new receipt after clearing, and a mint replaces it', async () => {
        const api = await start({ ...initial, revision: 2, isPublic: false });
        const receive = { action: 'receive', ownerAddress, nftAddress } as const;
        expect(await api.changeWalletCard(id, { ...receive, action: 'adopt' })).toBe(false);
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...initial, revision: 2, isPublic: false } });
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...active, revision: 3, isPublic: false } });
        expect(await api.changeWalletCard(id, receive)).toBe(true);
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...active, revision: 3, isPublic: false } });
        const secondReceipt = api.changeWalletCard(id, { ...receive, nftAddress: other });
        await jest.advanceTimersByTimeAsync(1);
        expect(await secondReceipt).toBe(false);
        mockCallBackendPost.mockResolvedValueOnce({ equippedCard: { ...otherActive, revision: 4, isPublic: false } });
        expect(await api.changeWalletCard(id, { ...receive, action: 'install', nftAddress: other })).toBe(true);
        expect(writes().map(([, body]) => body)).toEqual([
          { expectedRevision: 2, nftAddress }, { expectedRevision: 3, nftAddress: other },
        ]);
        expect(updates().at(-1)).toMatchObject({ nft: { address: other }, isPublic: false });
      });

      it('does not watch or change a testnet card', async () => {
        const accountId = '0-testnet';
        const type = 'ton';
        const api = await start(active, accountId, type);
        expect(api.getWalletCardEffects(accountId)).toEqual([]);
        expect(mockCallBackendPost).toHaveBeenCalledWith('/account-config', expect.anything());
        expect(await api.changeWalletCard(accountId, { action: 'clear', ownerAddress })).toBe(false);
        expect(updates()).toEqual([]);
        expect(writes()).toEqual([]);
      });
    });

    it('reports the current display settings on each scheduled poll', async () => {
      const { setActivePollingAccount } = await import('./polling');
      const { setBaseCurrency, setLangCode } = await import('./other');
      setEnvironment({ langCode: 'zh-Hant', baseCurrency: 'EUR' });
      try {
        await setActivePollingAccount('0-mainnet', {});
        await jest.advanceTimersByTimeAsync(0);
        expect(mockCallBackendPost).toHaveBeenLastCalledWith('/account-config', expect.objectContaining({
          langCode: 'zh-Hant', baseCurrency: 'EUR',
        }));

        setBaseCurrency('TON');
        await setLangCode('it');
        await jest.advanceTimersByTimeAsync(5 * MINUTE);
        expect(mockCallBackendPost).toHaveBeenCalledTimes(2);
        expect(mockCallBackendPost).toHaveBeenLastCalledWith('/account-config', expect.objectContaining({
          langCode: 'it', baseCurrency: 'TON',
        }));
      } finally {
        setEnvironment({});
      }
    });

    it('sends account config the type and chain addresses and none of the stored secrets', async () => {
      mockAccount.mockResolvedValue({
        type: 'bip39',
        mnemonicEncrypted: 'legacy-ciphertext',
        byChain: {
          ton: { address: 'UQ-ton', publicKey: 'pk', authToken: 'bearer' },
          ethereum: { address: '0xeth' },
        },
      });
      const { setActivePollingAccount } = await import('./polling');
      await setActivePollingAccount('0-mainnet', {});
      await jest.advanceTimersByTimeAsync(0);

      const [, body] = mockCallBackendPost.mock.calls.find(([path]) => path === '/account-config')!;
      const { langCode, baseCurrency, ...rest } = body;
      expect(Object.keys(body).sort()).toEqual([
        'baseCurrency', 'byChain', 'langCode', 'supportsGramCardMint', 'supportsHomeBanners', 'type',
      ]);
      expect(rest).toStrictEqual({
        supportsGramCardMint: true,
        supportsHomeBanners: true,
        type: 'bip39',
        byChain: { ton: { address: 'UQ-ton' }, ethereum: { address: '0xeth' } },
      });
    });

    it.each([
      { isFocused: true, period: 5 * MINUTE },
      { isFocused: false, period: 10 * MINUTE },
    ])('polls account config every $period ms with focus=$isFocused and stops on destroy', async ({
      isFocused, period,
    }) => {
      setIsAppFocused(isFocused);
      const { destroyPolling, setActivePollingAccount } = await import('./polling');
      await setActivePollingAccount('0-mainnet', {});
      await jest.advanceTimersByTimeAsync(0);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(period - 1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(period);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(3);

      await setActivePollingAccount('1-mainnet', {});
      await jest.advanceTimersByTimeAsync(0);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(4);
      await jest.advanceTimersByTimeAsync(period);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(5);

      await destroyPolling();
      await jest.advanceTimersByTimeAsync(2 * period);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(5);
    });

    it('polls a focused app at the interval the account config sets, and at its own pace without it', async () => {
      mockCallBackendPost.mockResolvedValue({ accountConfigPollIntervalMs: MINUTE });
      const { setActivePollingAccount } = await import('./polling');
      await setActivePollingAccount('0-mainnet', {});
      await jest.advanceTimersByTimeAsync(0);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(MINUTE - 1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(1);
      mockCallBackendPost.mockResolvedValue({});
      await jest.advanceTimersByTimeAsync(1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(2);

      await jest.advanceTimersByTimeAsync(5 * MINUTE - 1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(3);
    });

    it('switches from idle polling to the 30-second mint cadence and keeps it through a failed poll', async () => {
      const { pollAccountConfig, setActivePollingAccount } = await import('./polling');
      mockCallBackendPost.mockResolvedValueOnce({});
      await setActivePollingAccount('0-mainnet', {});
      await jest.advanceTimersByTimeAsync(1);
      const countdown = {
        cardsInfo: { gold: { all: 10, notMinted: 0, price: 2, startsAt: '2027-01-15T08:00:00Z' } },
        accountConfigPollIntervalMs: 30_000,
      };
      mockCallBackendPost.mockResolvedValueOnce(countdown);
      pollAccountConfig();
      await jest.advanceTimersByTimeAsync(1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(2);
      mockCallBackendPost.mockRejectedValueOnce(new Error('Offline'));
      await jest.advanceTimersByTimeAsync(29_998);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(2);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(3);

      const gold = { all: 10, notMinted: 1, price: 2, paymentTokenId: 'ton:native' };
      mockCallBackendPost.mockResolvedValue({ ...countdown, cardsInfo: { gold } });
      await jest.advanceTimersByTimeAsync(30_000);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(4);
      expect(mockOnUpdate).toHaveBeenCalledWith({
        type: 'updateAccountConfig', accountId: '0-mainnet', accountConfig: { cardsInfo: { gold } },
      });

      setIsAppFocused(false);
      await jest.advanceTimersByTimeAsync(10_000);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(4);
      setIsAppFocused(true);
      await jest.advanceTimersByTimeAsync(1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(5);
    });

    it('keeps an unfocused app at 10 minutes whatever interval the account config sets', async () => {
      setIsAppFocused(false);
      mockCallBackendPost.mockResolvedValue({ accountConfigPollIntervalMs: MINUTE });
      const { setActivePollingAccount } = await import('./polling');
      await setActivePollingAccount('0-mainnet', {});
      await jest.advanceTimersByTimeAsync(0);

      await jest.advanceTimersByTimeAsync(10 * MINUTE - 1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(2);
    });

    it.each([
      { value: 14_999 },
      { value: 5 * MINUTE + 1 },
      { value: 60_000.5 },
      { value: '60000' },
      { value: NaN },
    ])('polls every 5 minutes when the account config sets the interval to $value', async ({ value }) => {
      mockCallBackendPost.mockResolvedValue({ accountConfigPollIntervalMs: value });
      const { setActivePollingAccount } = await import('./polling');
      await setActivePollingAccount('0-mainnet', {});
      await jest.advanceTimersByTimeAsync(0);

      await jest.advanceTimersByTimeAsync(5 * MINUTE - 1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(2);
    });

    it('returns to its own pace after a failed poll', async () => {
      mockCallBackendPost.mockResolvedValue({ accountConfigPollIntervalMs: MINUTE });
      const { setActivePollingAccount } = await import('./polling');
      await setActivePollingAccount('0-mainnet', {});
      await jest.advanceTimersByTimeAsync(0);

      mockCallBackendPost.mockRejectedValue(new Error('Offline'));
      await jest.advanceTimersByTimeAsync(MINUTE);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(2);

      await jest.advanceTimersByTimeAsync(5 * MINUTE - 1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(3);
    });

    it('leaves the interval out of the account config update', async () => {
      mockCallBackendPost.mockResolvedValue({ isMfaEnabled: true, accountConfigPollIntervalMs: MINUTE });
      const { setActivePollingAccount } = await import('./polling');
      await setActivePollingAccount('0-mainnet', {});
      await jest.advanceTimersByTimeAsync(0);

      expect(mockOnUpdate).toHaveBeenCalledWith({
        type: 'updateAccountConfig',
        accountId: '0-mainnet',
        accountConfig: { isMfaEnabled: true },
      });
    });

    describe('card mint waves', () => {
      const tier = {
        all: 100, notMinted: 2, price: 19.99, tokenAddress: 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs',
      };
      const wave = {
        cardsInfo: { gold: tier },
        accountConfigPollIntervalMs: 15_000,
        cardMintWave: { current: 1, total: 3, mintId: 7, remaining: 2 },
      };
      const payment = {
        accountId: '0-mainnet',
        mintCardType: 'gold',
        toAddress: 'EQBpst3ZWJ9Dqq5gE2YH-yPsFK_BqMOmgi7Z_qK6v7WbrPWv',
        tokenAddress: tier.tokenAddress,
        amount: 19_990_000n,
        payload: { type: 'comment', text: 'Mint card' },
      } as const;

      beforeEach(async () => {
        mockSubmitTransfer.mockClear();
        mockCallBackendPost.mockResolvedValue(wave);
        const { setActivePollingAccount } = await import('./polling');
        await setActivePollingAccount('0-mainnet', {});
        await jest.advanceTimersByTimeAsync(1);
      });

      it('keeps polling through a temporary zero, an offline poll and a short background stay', async () => {
        mockCallBackendPost.mockResolvedValueOnce({
          ...wave, cardsInfo: { gold: { ...tier, notMinted: 0 } }, cardMintWave: { ...wave.cardMintWave, remaining: 0 },
        });
        await jest.advanceTimersByTimeAsync(15_000);
        expect(mockOnUpdate).toHaveBeenCalledWith({
          type: 'updateAccountConfig', accountId: '0-mainnet',
          accountConfig: expect.objectContaining({
            cardsInfo: { gold: { ...tier, notMinted: 0, isAwaitingWave: true } },
          }),
        });

        mockCallBackendPost.mockRejectedValueOnce(new Error('Offline'));
        await jest.advanceTimersByTimeAsync(30_000);
        expect(mockCallBackendPost).toHaveBeenCalledTimes(4);

        setIsAppFocused(false);
        mockCallBackendPost.mockResolvedValue({
          ...wave, cardsInfo: { gold: { ...tier, notMinted: 0 } },
          cardMintWave: { ...wave.cardMintWave, current: 3, remaining: 0 },
          accountConfigPollIntervalMs: undefined,
        });
        setIsAppFocused(true);
        await jest.advanceTimersByTimeAsync(1);
        expect(mockCallBackendPost).toHaveBeenCalledTimes(5);
        expect(mockOnUpdate).toHaveBeenCalledWith({
          type: 'updateAccountConfig', accountId: '0-mainnet',
          accountConfig: expect.objectContaining({ cardsInfo: { gold: { ...tier, notMinted: 0 } } }),
        });
      });

      it('submits a USD₮ gasless mint only while the backend still allows it', async () => {
        const { submitTransfer } = await import('./transfer');
        const gasless = { ...payment, isGasless: true, dieselAmount: 30_000n, noFeeCheck: true };
        mockCallBackendPost.mockResolvedValue({ ...wave, isMintGaslessEnabled: false });
        await expect(submitTransfer('ton', gasless)).resolves.toEqual({ error: 'MintCardQuoteExpired' });
        expect(mockSubmitTransfer).not.toHaveBeenCalled();
        mockCallBackendPost.mockResolvedValue({ ...wave, isMintGaslessEnabled: true });
        const submission = submitTransfer('ton', gasless);
        await jest.advanceTimersByTimeAsync(1);
        await expect(submission).resolves.toEqual({ error: 'chain-reached' });
        expect(mockSubmitTransfer).toHaveBeenCalledWith(expect.objectContaining({
          tokenAddress: tier.tokenAddress, amount: payment.amount, dieselAmount: 30_000n,
        }));
      });

      it.each([
        ['repriced', { ...tier, price: 29.99 }],
        ['sold out', { ...tier, notMinted: 0 }],
        ['switched token', { ...tier, tokenAddress: 'unknown' }],
        ['missing', undefined],
      ])('does not sign a %s tier even while another tier matches the amount', async (_, gold) => {
        const { submitTransfer } = await import('./transfer');
        mockCallBackendPost.mockResolvedValue({ ...wave, cardsInfo: { gold, silver: tier } });
        await expect(submitTransfer('ton', payment)).resolves.toEqual({ error: 'MintCardQuoteExpired' });
        expect(mockSubmitTransfer).not.toHaveBeenCalled();
      });

      it('requires a successful refresh for the paying account', async () => {
        const { submitTransfer } = await import('./transfer');
        mockCallBackendPost.mockRejectedValueOnce(new Error('Offline'));
        await expect(submitTransfer('ton', payment)).resolves.toEqual({ error: 'MintCardQuoteExpired' });
        await expect(submitTransfer('ton', { ...payment, accountId: '1-mainnet' }))
          .resolves.toEqual({ error: 'MintCardQuoteExpired' });
        expect(mockSubmitTransfer).not.toHaveBeenCalled();
      });

      it('rejects a late successful check after an account switch', async () => {
        const { setActivePollingAccount } = await import('./polling');
        const { submitTransfer } = await import('./transfer');
        const response = new Deferred<typeof wave>();
        mockCallBackendPost.mockReturnValueOnce(response.promise);
        const submission = submitTransfer('ton', payment);
        await jest.advanceTimersByTimeAsync(1);

        await setActivePollingAccount('1-mainnet', {});
        response.resolve(wave);
        await jest.advanceTimersByTimeAsync(1);
        await expect(submission).resolves.toEqual({ error: 'MintCardQuoteExpired' });
        expect(mockSubmitTransfer).not.toHaveBeenCalled();
      });

      it('coalesces repeated mint screen refreshes while a request is in flight', async () => {
        const { pollAccountConfig } = await import('./polling');
        const pending = new Deferred<typeof wave>();
        mockCallBackendPost.mockReturnValueOnce(pending.promise);
        pollAccountConfig();
        await jest.advanceTimersByTimeAsync(3000);
        pollAccountConfig();
        await jest.advanceTimersByTimeAsync(3000);
        pollAccountConfig();
        await jest.advanceTimersByTimeAsync(3000);
        expect(mockCallBackendPost).toHaveBeenCalledTimes(2);

        pending.resolve(wave);
        await jest.advanceTimersByTimeAsync(10);
        expect(mockCallBackendPost).toHaveBeenCalledTimes(3);
      });

      it('checks again after a poll that began before confirmation', async () => {
        const { pollAccountConfig } = await import('./polling');
        const { submitTransfer } = await import('./transfer');
        const oldResponse = new Deferred<typeof wave>();
        mockCallBackendPost.mockReturnValueOnce(oldResponse.promise);
        pollAccountConfig();
        await jest.advanceTimersByTimeAsync(1);
        const submission = submitTransfer('ton', payment);
        await jest.advanceTimersByTimeAsync(1);

        mockCallBackendPost.mockResolvedValue({ ...wave, cardsInfo: { gold: { ...tier, price: 29.99 } } });
        oldResponse.resolve(wave);
        await jest.advanceTimersByTimeAsync(10);
        await expect(submission).resolves.toEqual({ error: 'MintCardQuoteExpired' });
        expect(mockSubmitTransfer).not.toHaveBeenCalled();
      });

      const gramTier = { all: 100, notMinted: 2, price: 1.234567891, paymentTokenId: 'ton:native' };
      const gramPayment = {
        accountId: payment.accountId,
        mintCardType: payment.mintCardType,
        toAddress: payment.toAddress,
        amount: 1_234_567_891n,
        payload: payment.payload,
      };

      it('disables GRAM offers on testnet and rejects one even if the backend returns it', async () => {
        const { setActivePollingAccount } = await import('./polling');
        const { submitTransfer } = await import('./transfer');
        mockCallBackendPost.mockResolvedValue({ ...wave, cardsInfo: { gold: gramTier } });
        await setActivePollingAccount('0-testnet', {});
        await jest.advanceTimersByTimeAsync(1);
        await expect(submitTransfer('ton', { ...gramPayment, accountId: '0-testnet' }))
          .resolves.toEqual({ error: 'MintCardQuoteExpired' });
        expect(mockSubmitTransfer).not.toHaveBeenCalled();
        expect(mockCallBackendPost).toHaveBeenLastCalledWith('/account-config', expect.objectContaining({
          supportsGramCardMint: false,
        }));
      });

      it('keeps paying testnet USD₮ by its testnet master', async () => {
        const { setActivePollingAccount } = await import('./polling');
        const { submitTransfer } = await import('./transfer');
        const gold = { ...tier, tokenAddress: 'EQD0GKBM8ZbryVk2aESmzfU6b9b_8era_IkvBSELujFZPnc4' };
        mockCallBackendPost.mockResolvedValue({ ...wave, cardsInfo: { gold } });
        await setActivePollingAccount('0-testnet', {});
        await jest.advanceTimersByTimeAsync(1);
        const tokenAddress = 'kQD0GKBM8ZbryVk2aESmzfU6b9b_8era_IkvBSELujFZPsyy';
        await expect(submitTransfer('ton', { ...payment, accountId: '0-testnet', tokenAddress }))
          .resolves.toEqual({ error: 'chain-reached' });
        expect(mockSubmitTransfer).toHaveBeenCalledWith(expect.objectContaining({ tokenAddress, amount: 19_990_000n }));
      });

      it('sends a fresh GRAM quote exactly, even if the balance drops to the price', async () => {
        const { submitTransfer } = await import('./transfer');
        mockCallBackendPost.mockResolvedValue({ ...wave, cardsInfo: { gold: gramTier } });
        await expect(submitTransfer('ton', gramPayment)).resolves.toEqual({ error: 'chain-reached' });
        expect(mockCallBackendPost).toHaveBeenCalledTimes(2);
        expect(mockSubmitTransfer.mock.calls[0][0]).toStrictEqual({
          accountId: '0-mainnet', toAddress: payment.toAddress, amount: 1_234_567_891n,
          payload: payment.payload, isAmountExact: true,
        });
      });

      it.each([
        { amount: 1_234_567_890n },
        { tokenAddress: tier.tokenAddress },
        { tokenAddress: 'native' },
        { tokenAddress: '' },
        { toAddress: 'elsewhere' },
        { payload: { ...payment.payload, text: 'other' } },
        { payload: { ...payment.payload, shouldEncrypt: true } },
        { isGasless: true },
        { noFeeCheck: true },
        { fee: 0n },
        { stateInit: 'extra' },
      ])('refuses changed GRAM payment details %# before signing', async (changes) => {
        const { submitTransfer } = await import('./transfer');
        mockCallBackendPost.mockResolvedValue({ ...wave, cardsInfo: { gold: gramTier } });
        await expect(submitTransfer('ton', { ...gramPayment, ...changes }))
          .resolves.toEqual({ error: 'MintCardQuoteExpired' });
        expect(mockSubmitTransfer).not.toHaveBeenCalled();
      });

      it('refuses another native chain', async () => {
        const { submitTransfer } = await import('./transfer');
        mockCallBackendPost.mockResolvedValueOnce({ ...wave, cardsInfo: { gold: gramTier } });
        await expect(submitTransfer('ethereum', gramPayment)).resolves.toEqual({ error: 'MintCardQuoteExpired' });
        expect(mockSubmitTransfer).not.toHaveBeenCalled();
      });

      it('refuses a switch to USD₮ with the same base amount', async () => {
        const { submitTransfer } = await import('./transfer');
        await expect(submitTransfer('ton', { ...gramPayment, amount: 19_990_000n }))
          .resolves.toEqual({ error: 'MintCardQuoteExpired' });
        expect(mockSubmitTransfer).not.toHaveBeenCalled();
      });

      it('sends an unchanged confirmed amount after a fresh check', async () => {
        const { submitTransfer } = await import('./transfer');
        await expect(submitTransfer('ton', payment)).resolves.toEqual({ error: 'chain-reached' });
        expect(mockCallBackendPost).toHaveBeenCalledTimes(2);
        expect(mockSubmitTransfer).toHaveBeenCalledWith(expect.objectContaining({ amount: 19_990_000n }));
      });
    });

    describe('at a mint start', () => {
      const MINT_START = Date.parse('2027-01-15T08:00:00Z');
      const SOLD_OUT_TIER = { all: 100, notMinted: 0, price: 5, startsAt: '2027-01-15T08:00:00Z' };
      const CLOSED_CONFIG = { cardsInfo: { silver: SOLD_OUT_TIER, gold: { ...SOLD_OUT_TIER, notMinted: 3 } } };
      const OPEN_CONFIG = { cardsInfo: { silver: { ...SOLD_OUT_TIER, notMinted: 100 } } };
      let random: jest.SpyInstance;

      beforeEach(() => {
        jest.setSystemTime(MINT_START);
        // A random draw of 0.5 waits half the window, and keeps each retry delay at its base value
        random = jest.spyOn(Math, 'random').mockReturnValue(0.5);
      });

      afterEach(async () => {
        // Lets the polls a test leaves running see the polling stop and end, before the timers are cleared
        const { destroyPolling } = await import('./polling');
        await destroyPolling();
        await jest.advanceTimersByTimeAsync(2 * MINUTE);
        random.mockRestore();
      });

      function countAccountConfigPolls() {
        return mockCallBackendPost.mock.calls.filter(([path]) => path === '/account-config').length;
      }

      async function activateAccount(accountConfig: object = CLOSED_CONFIG) {
        mockCallBackendPost.mockResolvedValue(accountConfig);
        const { setActivePollingAccount } = await import('./polling');
        await setActivePollingAccount('0-mainnet', {});
        await jest.advanceTimersByTimeAsync(0);
        expect(countAccountConfigPolls()).toBe(1);
      }

      /** Advances to just before `ms` from now, checks no poll came yet, then advances to it */
      async function expectPollAfter(ms: number, polls: number) {
        await jest.advanceTimersByTimeAsync(ms - 1);
        expect(countAccountConfigPolls()).toBe(polls - 1);
        await jest.advanceTimersByTimeAsync(1);
        expect(countAccountConfigPolls()).toBe(polls);
      }

      it('polls once after a random part of 15 seconds and stops when the sale is open', async () => {
        await activateAccount();
        mockCallBackendPost.mockResolvedValue(OPEN_CONFIG);
        const { pollAccountConfigAtMintStart } = await import('./polling');

        const polled = pollAccountConfigAtMintStart();
        await expectPollAfter(7500, 2);
        await polled;
        expect(mockCallBackendPost).toHaveBeenLastCalledWith('/account-config', expect.anything());

        // Less than the five-minute scheduled poll
        await jest.advanceTimersByTimeAsync(4 * MINUTE);
        expect(countAccountConfigPolls()).toBe(2);
      });

      it('takes the window from the account config and keeps it from the apps', async () => {
        await activateAccount({ ...OPEN_CONFIG, mintStartPollJitterMs: 4000 });
        expect(mockOnUpdate).toHaveBeenCalledWith({
          type: 'updateAccountConfig', accountId: '0-mainnet', accountConfig: OPEN_CONFIG,
        });
        const { pollAccountConfigAtMintStart } = await import('./polling');

        void pollAccountConfigAtMintStart();
        await expectPollAfter(2000, 2);
      });

      it('keeps the window of the next account from a response that comes after the account changed', async () => {
        await activateAccount({ ...OPEN_CONFIG, mintStartPollJitterMs: 4000 });
        const previousRequest = new Deferred<object>();
        mockCallBackendPost.mockReturnValueOnce(previousRequest.promise);
        const { pollAccountConfig, pollAccountConfigAtMintStart, setActivePollingAccount } = await import('./polling');
        pollAccountConfig();
        await jest.advanceTimersByTimeAsync(0);
        expect(countAccountConfigPolls()).toBe(2);

        mockCallBackendPost.mockResolvedValue({ ...OPEN_CONFIG, mintStartPollJitterMs: 6000 });
        await setActivePollingAccount('1-mainnet', {});
        await jest.advanceTimersByTimeAsync(0);
        expect(countAccountConfigPolls()).toBe(3);
        previousRequest.resolve({ ...OPEN_CONFIG, mintStartPollJitterMs: 0 });
        await jest.advanceTimersByTimeAsync(0);

        void pollAccountConfigAtMintStart();
        await expectPollAfter(3000, 4);
      });

      it('takes 15 seconds for the next account until its account config comes', async () => {
        await activateAccount({ ...OPEN_CONFIG, mintStartPollJitterMs: 4000 });
        mockCallBackendPost.mockRejectedValueOnce(new Error('Offline')).mockResolvedValue(OPEN_CONFIG);
        const { pollAccountConfigAtMintStart, setActivePollingAccount } = await import('./polling');
        await setActivePollingAccount('1-mainnet', {});
        await jest.advanceTimersByTimeAsync(0);
        expect(countAccountConfigPolls()).toBe(2);

        void pollAccountConfigAtMintStart();
        await expectPollAfter(7500, 3);
      });

      it.each([
        { value: undefined },
        { value: -1 },
        { value: 60_001 },
        { value: 1.5 },
        { value: '4000' },
        { value: Infinity },
      ])('falls back to 15 seconds when the account config sets $value', async ({ value }) => {
        await activateAccount({ ...OPEN_CONFIG, mintStartPollJitterMs: 4000 });
        mockCallBackendPost.mockResolvedValue({ ...OPEN_CONFIG, mintStartPollJitterMs: value });
        const { pollAccountConfig, pollAccountConfigAtMintStart } = await import('./polling');
        pollAccountConfig();
        await jest.advanceTimersByTimeAsync(0);
        expect(countAccountConfigPolls()).toBe(2);

        void pollAccountConfigAtMintStart();
        await expectPollAfter(7500, 3);
      });

      it('polls again after a failed request with a growing delay', async () => {
        await activateAccount();
        const error = new Error('Offline');
        mockCallBackendPost
          .mockRejectedValueOnce(error)
          .mockRejectedValueOnce(error)
          .mockRejectedValueOnce(error)
          .mockResolvedValue(OPEN_CONFIG);
        const { pollAccountConfigAtMintStart } = await import('./polling');

        const polled = pollAccountConfigAtMintStart();
        await expectPollAfter(7500, 2);
        await expectPollAfter(9500, 3);
        await expectPollAfter(11_500, 4);
        await expectPollAfter(15_500, 5);
        await polled;

        await jest.advanceTimersByTimeAsync(4 * MINUTE);
        expect(countAccountConfigPolls()).toBe(5);
      });

      it('spreads a retry delay over half to one and a half of its base value plus a part of the window', async () => {
        await activateAccount();
        // The jitter, then for each retry the factor of its base delay and the part of the window
        random.mockReturnValueOnce(0.5).mockReturnValueOnce(0).mockReturnValueOnce(0.2)
          .mockReturnValueOnce(0.99)
          .mockReturnValueOnce(0);
        const { pollAccountConfigAtMintStart } = await import('./polling');

        void pollAccountConfigAtMintStart();
        await expectPollAfter(7500, 2);
        // 2 s × 0.5 + 15 s × 0.2
        await expectPollAfter(4000, 3);
        // 4 s × 1.49 + 15 s × 0
        await expectPollAfter(5960, 4);
      });

      it('polls again while a tier still counts down at zero, and stops once it is open', async () => {
        await activateAccount();
        const { pollAccountConfigAtMintStart } = await import('./polling');

        const polled = pollAccountConfigAtMintStart();
        await expectPollAfter(7500, 2);
        await expectPollAfter(9500, 3);
        mockCallBackendPost.mockResolvedValue(OPEN_CONFIG);
        await expectPollAfter(11_500, 4);
        await polled;

        await jest.advanceTimersByTimeAsync(4 * MINUTE);
        expect(countAccountConfigPolls()).toBe(4);
      });

      it('stops when the next start of a sold-out tier is still ahead', async () => {
        await activateAccount();
        mockCallBackendPost.mockResolvedValue({
          cardsInfo: { silver: { ...SOLD_OUT_TIER, startsAt: '2027-01-22T08:00:00Z' } },
        });
        const { pollAccountConfigAtMintStart } = await import('./polling');

        void pollAccountConfigAtMintStart();
        await expectPollAfter(7500, 2);
        await jest.advanceTimersByTimeAsync(4 * MINUTE);
        expect(countAccountConfigPolls()).toBe(2);
      });

      it('gives up after six polls and leaves the rest to the scheduled poll', async () => {
        await activateAccount();
        const { pollAccountConfigAtMintStart } = await import('./polling');

        const polled = pollAccountConfigAtMintStart();
        await expectPollAfter(7500, 2);
        await expectPollAfter(9500, 3);
        await expectPollAfter(11_500, 4);
        await expectPollAfter(15_500, 5);
        await expectPollAfter(23_500, 6);
        await expectPollAfter(39_500, 7);
        await polled;

        // A seventh poll would come after 71.5 seconds, the scheduled one five minutes after the last poll
        await jest.advanceTimersByTimeAsync(5 * MINUTE - 1);
        expect(countAccountConfigPolls()).toBe(7);
        await jest.advanceTimersByTimeAsync(1);
        expect(countAccountConfigPolls()).toBe(8);
      });

      it('runs one set of polls at a time and starts anew after it ends', async () => {
        await activateAccount();
        const { pollAccountConfigAtMintStart } = await import('./polling');

        const polled = pollAccountConfigAtMintStart();
        await jest.advanceTimersByTimeAsync(1000);
        expect(pollAccountConfigAtMintStart()).toBe(polled);
        await expectPollAfter(6500, 2);
        mockCallBackendPost.mockResolvedValue(OPEN_CONFIG);
        expect(pollAccountConfigAtMintStart()).toBe(polled);
        await expectPollAfter(9500, 3);
        await polled;
        await jest.advanceTimersByTimeAsync(4 * MINUTE);
        expect(countAccountConfigPolls()).toBe(3);

        void pollAccountConfigAtMintStart();
        await expectPollAfter(7500, 4);
      });

      it('stops when the active account changes', async () => {
        await activateAccount();
        const { pollAccountConfigAtMintStart, setActivePollingAccount } = await import('./polling');

        const polled = pollAccountConfigAtMintStart();
        await expectPollAfter(7500, 2);
        await setActivePollingAccount('1-mainnet', {});
        await jest.advanceTimersByTimeAsync(0);
        expect(countAccountConfigPolls()).toBe(3);

        await jest.advanceTimersByTimeAsync(4 * MINUTE);
        await polled;
        expect(countAccountConfigPolls()).toBe(3);
      });

      it('ends when the active account changes while its request is in flight', async () => {
        await activateAccount();
        const { pollAccountConfigAtMintStart, setActivePollingAccount } = await import('./polling');
        mockCallBackendPost.mockReturnValueOnce(new Promise(() => undefined));

        let isDone = false;
        void pollAccountConfigAtMintStart().then(() => {
          isDone = true;
        });
        await expectPollAfter(7500, 2);
        await setActivePollingAccount('1-mainnet', {});
        await jest.advanceTimersByTimeAsync(0);

        expect(isDone).toBe(true);
      });

      it('starts anew for the next account while the polls for the previous one wait', async () => {
        await activateAccount();
        const { pollAccountConfigAtMintStart, setActivePollingAccount } = await import('./polling');

        const previous = pollAccountConfigAtMintStart();
        let isPreviousDone = false;
        void previous.then(() => {
          isPreviousDone = true;
        });
        await jest.advanceTimersByTimeAsync(1000);
        await setActivePollingAccount('1-mainnet', {});
        await jest.advanceTimersByTimeAsync(0);
        expect(countAccountConfigPolls()).toBe(2);

        mockCallBackendPost.mockResolvedValue(OPEN_CONFIG);
        const next = pollAccountConfigAtMintStart();
        expect(next).not.toBe(previous);
        // The polls for the previous account ended with its polling, without waiting out their delay
        expect(isPreviousDone).toBe(true);
        await expectPollAfter(7500, 3);
        await next;
      });

      it('takes the result of a poll that starts after it, not of the one in flight', async () => {
        await activateAccount();
        const request = new Deferred<object>();
        mockCallBackendPost.mockReturnValueOnce(request.promise);
        random.mockReturnValue(0);
        const { pollAccountConfig, pollAccountConfigAtMintStart } = await import('./polling');
        pollAccountConfig();
        await jest.advanceTimersByTimeAsync(0);
        expect(countAccountConfigPolls()).toBe(2);

        const polled = pollAccountConfigAtMintStart();
        await jest.advanceTimersByTimeAsync(0);
        mockCallBackendPost.mockResolvedValue(OPEN_CONFIG);
        request.resolve(CLOSED_CONFIG);
        await jest.advanceTimersByTimeAsync(0);
        expect(countAccountConfigPolls()).toBe(3);
        await polled;

        await jest.advanceTimersByTimeAsync(4 * MINUTE);
        expect(countAccountConfigPolls()).toBe(3);
      });

      it.each([
        // eslint-disable-next-line no-null/no-null -- a JSON response can hold it
        { cardsInfo: { silver: null, gold: SOLD_OUT_TIER } },
        { cardsInfo: { silver: 'sold out', gold: SOLD_OUT_TIER } },
      ])('skips a tier that is not an object and still sees the others', async ({ cardsInfo }) => {
        await activateAccount();
        mockCallBackendPost.mockResolvedValue({ cardsInfo });
        const { pollAccountConfigAtMintStart } = await import('./polling');

        const polled = pollAccountConfigAtMintStart();
        await expectPollAfter(7500, 2);
        mockCallBackendPost.mockResolvedValue(OPEN_CONFIG);
        await expectPollAfter(9500, 3);
        await polled;
      });

      it('ends when the account config holds no tiers object', async () => {
        await activateAccount();
        // eslint-disable-next-line no-null/no-null -- a JSON response can hold it
        mockCallBackendPost.mockResolvedValue({ cardsInfo: null });
        const { pollAccountConfigAtMintStart } = await import('./polling');

        const polled = pollAccountConfigAtMintStart();
        await expectPollAfter(7500, 2);
        await polled;
        await jest.advanceTimersByTimeAsync(4 * MINUTE);
        expect(countAccountConfigPolls()).toBe(2);
      });

      it('ends when the polling stops before the poll it waits for starts', async () => {
        const request = new Deferred<object>();
        mockCallBackendPost.mockReturnValueOnce(request.promise);
        await activateAccount();
        random.mockReturnValue(0);
        const { destroyPolling, pollAccountConfigAtMintStart } = await import('./polling');

        // The poll waits for the one in flight, which ends after the polling has stopped
        const polled = pollAccountConfigAtMintStart();
        await jest.advanceTimersByTimeAsync(0);
        await destroyPolling();
        request.resolve(CLOSED_CONFIG);

        await jest.advanceTimersByTimeAsync(10 * MINUTE);
        await polled;
        expect(countAccountConfigPolls()).toBe(1);
      });
    });

    it.each(['omission', 'wrong owner', 'invalid list', 'expired', 'offline', 'deactivation'] as const)(
      'withdraws test card returns on %s without dropping mint data', async (reason) => {
        const { setActivePollingAccount } = await import('./polling');
        const ownerAddress = 'UQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAZAm';
        const nftAddresses = ['EQACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAsoi'];
        const testCardReturns = { ownerAddress, nftAddresses, expiresAt: Date.now() + 10 * MINUTE };
        mockAccount.mockResolvedValue({ type: 'ton', byChain: { ton: { address: ownerAddress } } });
        mockCallBackendPost.mockResolvedValueOnce({ cardsInfo: {}, testCardReturns });
        await setActivePollingAccount('0-mainnet', {});
        await jest.advanceTimersByTimeAsync(0);
        expect(mockOnUpdate).toHaveBeenCalledWith({
          type: 'updateAccountConfig', accountId: '0-mainnet', accountConfig: { cardsInfo: {}, testCardReturns },
        });
        mockOnUpdate.mockClear();

        if (reason === 'deactivation') {
          await setActivePollingAccount(undefined, {});
        } else if (reason === 'offline') {
          mockCallBackendPost.mockRejectedValueOnce(new Error('Offline'));
        } else if (reason !== 'omission') {
          const invalid = {
            'wrong owner': { ownerAddress: 'other' },
            'invalid list': { nftAddresses: [nftAddresses[0], 10] },
            expired: { expiresAt: Date.now() + 5 * MINUTE },
          }[reason];
          mockCallBackendPost.mockResolvedValueOnce({
            cardsInfo: {}, testCardReturns: { ...testCardReturns, ...invalid },
          });
        }
        await jest.advanceTimersByTimeAsync(5 * MINUTE);
        expect(mockOnUpdate).toHaveBeenCalledWith({
          type: 'updateAccountConfig', accountId: '0-mainnet', accountConfig: { cardsInfo: {} },
        });
      },
    );

    it('keeps account config on failure and recovers at the next five-minute poll', async () => {
      const { setActivePollingAccount } = await import('./polling');
      await setActivePollingAccount('0-mainnet', {});
      await jest.advanceTimersByTimeAsync(0);
      expect(mockOnUpdate).toHaveBeenCalledWith({
        type: 'updateAccountConfig', accountId: '0-mainnet', accountConfig: { cardsInfo: {} },
      });
      mockOnUpdate.mockClear();
      const error = new Error('Offline');
      mockCallBackendPost.mockRejectedValueOnce(error);

      await jest.advanceTimersByTimeAsync(5 * MINUTE);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(2);
      expect(logDebugError).toHaveBeenCalledWith('setupBackendAccountPolling', error);
      expect(mockOnUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'updateAccountConfig' }));
      expect(mockOnUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'updateAccountBanners' }));

      mockCallBackendPost.mockResolvedValue({ cardsInfo: {}, isMfaEnabled: true });
      await jest.advanceTimersByTimeAsync(5 * MINUTE - 1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(3);
      expect(mockOnUpdate).toHaveBeenCalledWith({
        type: 'updateAccountConfig', accountId: '0-mainnet', accountConfig: { cardsInfo: {}, isMfaEnabled: true },
      });
    });

    it.each([
      { type: 'view', isActive: true },
      { type: 'view', isActive: false },
      { type: 'ton', isActive: true },
      { type: 'ton', isActive: false },
    ] as const)('polls MFA only for signing accounts: type=$type active=$isActive', async ({ type, isActive }) => {
      const accounts: Record<string, ApiAccountAny> = {
        '0-mainnet': { type, byChain: { ton: { address: 'wallet-address', index: 0 } } },
        '1-mainnet': { type: 'view', byChain: { ton: { address: 'other-wallet-address', index: 0 } } },
      };
      mockAccount.mockImplementation((accountId: string) => Promise.resolve(accounts[accountId]));
      mockAccounts.mockResolvedValue(accounts);
      const extensionState = { hasUnknownExtension: true, isSignatureAllowed: false };
      mockRefreshMfaStateAndNotify.mockResolvedValue({ mfa: false, extensionState });
      const { destroyPolling, setActivePollingAccount } = await import('./polling');
      await setActivePollingAccount(isActive ? '0-mainnet' : '1-mainnet', {});
      await jest.advanceTimersByTimeAsync(0);
      const isSigning = type !== 'view';
      expect(mockRefreshMfaStateAndNotify).toHaveBeenCalledTimes(isSigning ? 1 : 0);

      await jest.advanceTimersByTimeAsync(MINUTE - 1);
      expect(mockRefreshMfaStateAndNotify).toHaveBeenCalledTimes(isSigning ? 1 : 0);
      const error = new Error('Offline');
      if (isSigning) mockRefreshMfaStateAndNotify.mockRejectedValueOnce(error);
      await jest.advanceTimersByTimeAsync(1);
      expect(mockRefreshMfaStateAndNotify).toHaveBeenCalledTimes(isSigning ? 2 : 0);
      if (isSigning) {
        expect(logDebugError).toHaveBeenCalledWith('setupMfaPolling', error);
        expect(mockRefreshMfaStateAndNotify).toHaveBeenNthCalledWith(
          1, '0-mainnet', undefined, undefined, expect.any(AbortSignal),
        );
        expect(mockRefreshMfaStateAndNotify).toHaveBeenNthCalledWith(
          2, '0-mainnet', false, extensionState, expect.any(AbortSignal),
        );
      }
      await jest.advanceTimersByTimeAsync(MINUTE);
      expect(mockRefreshMfaStateAndNotify).toHaveBeenCalledTimes(isSigning ? 3 : 0);

      await setActivePollingAccount(isActive ? '1-mainnet' : '0-mainnet', {});
      await jest.advanceTimersByTimeAsync(0);
      expect(mockRefreshMfaStateAndNotify).toHaveBeenCalledTimes(isSigning ? 4 : 0);
      if (isSigning) {
        expect(mockRefreshMfaStateAndNotify).toHaveBeenNthCalledWith(
          4, '0-mainnet', undefined, undefined, expect.any(AbortSignal),
        );
      }
      await jest.advanceTimersByTimeAsync(MINUTE);
      expect(mockRefreshMfaStateAndNotify).toHaveBeenCalledTimes(isSigning ? 5 : 0);
      expect(mockRefreshMfaStateAndNotify.mock.calls.every(([accountId]) => accountId === '0-mainnet')).toBe(true);

      await destroyPolling();
      await jest.advanceTimersByTimeAsync(10 * MINUTE);
      expect(mockRefreshMfaStateAndNotify).toHaveBeenCalledTimes(isSigning ? 5 : 0);
    });
  });

  describe('foreign staking balance refresh', () => {
    beforeEach(async () => {
      jest.useFakeTimers();
      setIsAppFocused(true);
      mockUseRealPollingLoop = true;
      mockAccount.mockResolvedValue({ type: 'mnemonic', byChain: { ton: { address: 'wallet-address' } } });
      mockForeign.mockImplementation(jest.requireActual('./staking').fetchStakingForeign);
      mockOnUpdate.mockClear();
      const { initPolling } = await import('./polling');
      initPolling(mockOnUpdate);
      mockNoExtraFeatures = false;
    });

    afterEach(async () => {
      const { destroyPolling } = await import('./polling');
      await destroyPolling();
      mockUseRealPollingLoop = false;
      jest.clearAllTimers();
      jest.restoreAllMocks();
      setIsAppFocused(true);
      jest.useRealTimers();
    });

    it('skips unknown and zero balances for initial, periodic and explicit polls', async () => {
      await activate();
      expect(chainUtils.getChainConfig('ton').foreignStakingTokenAddresses).toEqual([TONSTAKERS_JETTON]);
      const tokenId = buildTokenId('ton', TONSTAKERS_JETTON);
      const { pollForeignStakingPromotion } = await import('./polling');
      expectForeignPolls(0);

      pollForeignStakingPromotion();
      await jest.advanceTimersByTimeAsync(30 * MINUTE);
      expectForeignPolls(0);

      emitBalances({ [tokenId]: 0n });
      pollForeignStakingPromotion();
      await jest.advanceTimersByTimeAsync(30 * MINUTE);
      expectForeignPolls(0);

      emitBalances({ [tokenId]: 1n });
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(1);
    });

    it('fetches on the first positive balance and non-zero changes, then clears locally at zero', async () => {
      await activate();
      const tokenId = buildTokenId('ton', TONSTAKERS_JETTON);
      const position = [{ chain: 'ton', providers: [{
        name: 'tonstakers', amount: '1', amountNative: '1', apy: 3,
        provider: 'ts', unstake: { builder: 'ts', tokenAddress: TONSTAKERS_JETTON, ownerAddress: 'wallet-address' },
      }] }];
      mockCallBackendGet.mockResolvedValueOnce(position);
      emitBalances({ [tokenId]: 1n });
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(1);
      expect(mockOnUpdate).toHaveBeenCalledWith(expect.objectContaining({
        type: 'updateAccountBanners', stakingBanners: [expect.objectContaining({ kind: 'foreignStaking' })],
      }));

      emitBalances({ [tokenId]: 1n });
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(1);

      const pending = new Deferred<typeof position>();
      mockCallBackendGet.mockReturnValueOnce(pending.promise);
      emitBalances({ [tokenId]: 2n });
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(2);

      mockOnUpdate.mockClear();
      emitBalances({});
      expect(mockOnUpdate).toHaveBeenCalledWith(expect.objectContaining({
        type: 'updateAccountBanners', homeBanners: [], stakingBanners: [],
      }));
      pending.resolve(position);
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(2);
      expect(mockOnUpdate.mock.calls.filter(([update]) => update.type === 'updateAccountBanners')).toHaveLength(1);
    });

    it('ignores unchanged amounts, unrelated tokens and other accounts', async () => {
      await activate();
      const tokenId = buildTokenId('ton', TONSTAKERS_JETTON);
      emitBalances({ [tokenId]: 10n });
      emitBalances({ [tokenId]: 10n, [TONCOIN.tokenId]: 1n, 'ton-other': 100n });
      emitBalances({ [tokenId]: 20n }, '1-mainnet');
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(1);

      emitBalances({ [tokenId]: 10n });
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(1);
    });

    it('ignores chains without declared foreign staking tokens', async () => {
      await activate();
      expect(chainUtils.getChainConfig('tron').foreignStakingTokenAddresses).toBeUndefined();
      emitBalances({ [TRC20_USDT_MAINNET.tokenId]: 1n }, '0-mainnet', 'tron');
      emitBalances({ [TRC20_USDT_MAINNET.tokenId]: 2n }, '0-mainnet', 'tron');
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(0);
    });

    it('keeps foreign staking banners while any declared chain balance is positive', async () => {
      await activate();
      const getChainConfig = chainUtils.getChainConfig;
      const tronConfig = {
        ...getChainConfig('tron'),
        foreignStakingTokenAddresses: [TRC20_USDT_MAINNET.tokenAddress],
      };
      jest.spyOn(chainUtils, 'getChainConfig').mockImplementation((chain) => (
        chain === 'tron' ? tronConfig : getChainConfig(chain)
      ));
      const tonTokenId = buildTokenId('ton', TONSTAKERS_JETTON);
      const tronTokenId = buildTokenId('tron', TRC20_USDT_MAINNET.tokenAddress);
      const position = [{ chain: 'ton', providers: [{
        name: 'tonstakers', amount: '1', amountNative: '1', apy: 3,
        provider: 'ts', unstake: { builder: 'ts', tokenAddress: TONSTAKERS_JETTON, ownerAddress: 'wallet-address' },
      }] }];
      const callBackendGet = mockCallBackendGet.getMockImplementation()!;
      mockCallBackendGet.mockImplementation((path: string, ...args: unknown[]) => (
        path === '/staking/foreign' ? Promise.resolve(position) : callBackendGet(path, ...args)
      ));

      emitBalances({ [tonTokenId]: 1n });
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(1);
      expect(mockOnUpdate).toHaveBeenCalledWith(expect.objectContaining({
        type: 'updateAccountBanners', stakingBanners: [expect.objectContaining({ kind: 'foreignStaking' })],
      }));

      emitBalances({ [tronTokenId]: 2n }, '0-mainnet', 'tron');
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(2);

      emitBalances({ [tronTokenId]: 3n }, '0-mainnet', 'tron');
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(3);

      emitBalances({ [tonTokenId]: 1n });
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(3);

      mockOnUpdate.mockClear();
      const pending = new Deferred<typeof position>();
      mockCallBackendGet.mockReturnValueOnce(pending.promise);
      emitBalances({ [tronTokenId]: 0n }, '0-mainnet', 'tron');
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(4);

      pending.resolve(position);
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(4);
      expect(mockOnUpdate).not.toHaveBeenCalledWith(expect.objectContaining({
        type: 'updateAccountBanners', stakingBanners: [],
      }));
    });

    it('resets the observation on account switches and ignores the previous account', async () => {
      await activate();
      const tokenId = buildTokenId('ton', TONSTAKERS_JETTON);
      emitBalances({ [tokenId]: 1n });
      await jest.advanceTimersByTimeAsync(1);

      await activate('1-mainnet');
      emitBalances({ [tokenId]: 2n }, '1-mainnet');
      emitBalances({ [tokenId]: 3n });
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(2);

      emitBalances({ [tokenId]: 3n }, '1-mainnet');
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(3);

      await activate();
      emitBalances({ [tokenId]: 10n });
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(4);
    });

    it('removes the balance trigger when polling stops', async () => {
      await activate();
      const tokenId = buildTokenId('ton', TONSTAKERS_JETTON);
      emitBalances({ [tokenId]: 1n });
      await jest.advanceTimersByTimeAsync(1);
      const { destroyPolling } = await import('./polling');
      await destroyPolling();

      emitBalances({ [tokenId]: 2n });
      await jest.advanceTimersByTimeAsync(30 * MINUTE);
      expectForeignPolls(1);
    });

    it('coalesces changes during an in-flight request into one serial follow-up poll', async () => {
      await activate();
      const tokenId = buildTokenId('ton', TONSTAKERS_JETTON);
      emitBalances({ [tokenId]: 1n });
      await jest.advanceTimersByTimeAsync(1);

      const pending = new Deferred<[]>();
      mockCallBackendGet.mockReturnValueOnce(pending.promise);
      emitBalances({ [tokenId]: 2n });
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(2);

      emitBalances({ [tokenId]: 3n });
      emitBalances({ [tokenId]: 4n });
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(2);

      pending.resolve([]);
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(3);
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(3);
    });

    it.each([
      ['0-testnet', 'mnemonic', false], ['0-mainnet', 'view', false], ['0-mainnet', 'mnemonic', true],
    ] as const)('ignores balances for %s %s (no extra features: %s)', async (accountId, type, noExtraFeatures) => {
      mockNoExtraFeatures = noExtraFeatures;
      mockAccount.mockResolvedValue({ type, byChain: { ton: { address: 'wallet-address' } } });
      await activate(accountId);
      const tokenId = buildTokenId('ton', TONSTAKERS_JETTON);
      emitBalances({ [tokenId]: 1n }, accountId);
      emitBalances({ [tokenId]: 2n }, accountId);
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(0);
    });

    it.each([true, false])('uses a 15/30-minute foreign staking interval (focused: %s)', async (isFocused) => {
      await activate();
      const tokenId = buildTokenId('ton', TONSTAKERS_JETTON);
      emitBalances({ [tokenId]: 1n });
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(1);
      setIsAppFocused(isFocused);

      await jest.advanceTimersByTimeAsync(MINUTE - 1);
      expect(mockCallBackendPost).toHaveBeenCalledTimes(1);
      expectForeignPolls(1);

      await jest.advanceTimersByTimeAsync(14 * MINUTE - 1);
      expectForeignPolls(1);
      await jest.advanceTimersByTimeAsync(1);
      expectForeignPolls(isFocused ? 2 : 1);
      await jest.advanceTimersByTimeAsync(15 * MINUTE);
      expectForeignPolls(isFocused ? 3 : 2);
    });

    async function activate(accountId = '0-mainnet') {
      const { setActivePollingAccount } = await import('./polling');
      await setActivePollingAccount(accountId, {});
      await jest.advanceTimersByTimeAsync(0);
    }

    function emitBalances(balances: ApiBalanceByTokenId, accountId = '0-mainnet', chain: ApiChain = 'ton') {
      mockSetupActivePolling.mock.lastCall![2]({ type: 'updateBalances', accountId, chain, balances });
    }

    function expectForeignPolls(count: number) {
      expect(mockCallBackendGet.mock.calls.filter(([path]) => path === '/staking/foreign')).toHaveLength(count);
    }
  });
});

async function pollAccount(
  accountId: string,
  type = 'mnemonic',
  exercise?: (poll: { config: () => Promise<unknown>; foreign: () => Promise<unknown> }) => Promise<void>,
  foreignFirst = false,
) {
  mockAccount.mockResolvedValue({ type, byChain: { ton: { address: 'wallet-address' } } });
  const {
    initPolling, destroyPolling, setActivePollingAccount, pollAccountConfig, pollForeignStakingPromotion,
  } = await import('./polling');
  let ready!: VoidFunction;
  const initialized = new Promise<void>((resolve) => {
    ready = resolve;
  });
  let config: ApiUpdateAccountConfig['accountConfig'] | undefined;
  const updates: ApiUpdateAccountBanners[] = [];
  initPolling((update) => {
    if (update.type === 'updateConfig') ready();
    if (update.type === 'updateAccountConfig') config = update.accountConfig;
    if (update.type === 'updateAccountBanners') updates.push(update);
  });
  await initialized;
  mockNoExtraFeatures = false;
  try {
    await setActivePollingAccount(accountId, {});
    const poll = {
      config: () => Promise.resolve(pollAccountConfig()),
      foreign: () => {
        mockSetupActivePolling.mock.lastCall![2]({
          type: 'updateBalances', accountId, chain: 'ton',
          balances: { [buildTokenId('ton', TONSTAKERS_JETTON)]: 1n },
        });
        return Promise.resolve(pollForeignStakingPromotion());
      },
    };
    if (foreignFirst) {
      await poll.foreign();
      await poll.config();
    } else {
      await poll.config();
      await poll.foreign();
    }
    await exercise?.(poll);
    return {
      config,
      banners: updates.at(-1)!,
      updates,
    };
  } finally {
    mockNoExtraFeatures = true;
    await destroyPolling();
  }
}
