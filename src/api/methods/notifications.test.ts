import type { Storage } from '../storages/types';
import type { ApiNewsNotificationsMode } from '../types';
import type { MethodArgs } from './types';
import { ApiCommonError } from '../types';

import Deferred from '../../util/Deferred';
import { logDebugError } from '../../util/logs';
import { fetchStoredAccounts } from '../common/accounts';
import { callBackendPost } from '../common/backend';
import { ApiServerError } from '../errors';
import { withStorage } from '../storages';
import {
  enrollNewsExperiment, setNewsNotifications, subscribeNotifications, unsubscribeNotifications,
} from './notifications';

jest.mock('../common/accounts', () => ({ fetchStoredAccounts: jest.fn() }));
jest.mock('../common/backend', () => ({ callBackendPost: jest.fn() }));
jest.mock('../../util/logs', () => ({ logDebugError: jest.fn() }));

const PROPS: MethodArgs<'setNewsNotifications'>[0] = {
  mode: 'digest',
  userToken: 'device-push-token',
  platform: 'ios',
  langCode: 'ru',
  digestHour: 9,
  digestMinute: 45,
  timeZone: 'Europe/Moscow',
};
const EXPECTED_REQUESTS = {
  off: [
    ['/notifications/news-digest/unsubscribe', { userToken: 'device-push-token' }, { shouldRetry: true }],
    ['/notifications/news/unsubscribe', { userToken: 'device-push-token' }, { shouldRetry: true }],
  ],
  digest: [
    ['/notifications/news-digest/subscribe', {
      userToken: 'device-push-token', platform: 'ios', hour: 9, minute: 45, timezone: 'Europe/Moscow', langCode: 'ru',
    }, { shouldRetry: true }],
    ['/notifications/news/unsubscribe', { userToken: 'device-push-token' }, { shouldRetry: true }],
  ],
  news: [
    ['/notifications/news/subscribe', {
      userToken: 'device-push-token', platform: 'ios', langCode: 'ru',
    }, { shouldRetry: true }],
    ['/notifications/news-digest/unsubscribe', { userToken: 'device-push-token' }, { shouldRetry: true }],
  ],
};

describe('setNewsNotifications', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(callBackendPost).mockReset().mockResolvedValue({ ok: true });
  });

  it.each<ApiNewsNotificationsMode>(['off', 'digest', 'news'])(
    'sets %s with sequential requests and the exact backend bodies',
    async (mode) => {
      const firstRequest = new Deferred<{ ok: true }>();
      jest.mocked(callBackendPost).mockReturnValueOnce(firstRequest.promise);

      const result = setNewsNotifications({ ...PROPS, mode });
      await Promise.resolve();
      expect(callBackendPost).toHaveBeenCalledTimes(1);

      firstRequest.resolve({ ok: true });
      await expect(result).resolves.toEqual({ ok: true });
      expect(jest.mocked(callBackendPost).mock.calls).toEqual(EXPECTED_REQUESTS[mode]);
    },
  );

  it.each<ApiNewsNotificationsMode>(['digest', 'news'])(
    'returns a failed %s subscription without unsubscribing',
    async (mode) => {
      const error = new ApiServerError('Subscription failed', 503);
      jest.mocked(callBackendPost).mockRejectedValueOnce(error);

      await expect(setNewsNotifications({ ...PROPS, mode })).resolves.toEqual({ error: ApiCommonError.ServerError });

      expect(jest.mocked(callBackendPost).mock.calls).toEqual([EXPECTED_REQUESTS[mode][0]]);
      expect(logDebugError).toHaveBeenCalledWith('setNewsNotifications', error);
    },
  );

  it('returns an unsubscribe failure after a successful subscription', async () => {
    const error = new ApiServerError('Unsubscription failed', 503);
    jest.mocked(callBackendPost).mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(error);

    await expect(setNewsNotifications(PROPS)).resolves.toEqual({ error: ApiCommonError.ServerError });

    expect(jest.mocked(callBackendPost).mock.calls).toEqual(EXPECTED_REQUESTS.digest);
    expect(logDebugError).toHaveBeenCalledWith('setNewsNotifications', error);
  });
});

it('sends the Android channel, rotation and schedule, and keys the opt-out only on the digest endpoint', async () => {
  const key = 'a'.repeat(64);
  const android = { ...PROPS, platform: 'android' as const, installationKey: key, supportsNewsChannel: true };
  const { mode, ...installation } = android;
  const attempt = {
    isNewInstallation: true, hasExplicitChoice: false, permissionStatus: 'granted' as const,
    newsChannelEnabled: true, previousUserToken: 'old-token',
  };
  const result = { ok: true, enrolled: true, arm: 'B', mode };
  jest.mocked(callBackendPost).mockReset().mockResolvedValueOnce(result).mockResolvedValue({ ok: true });
  await expect(enrollNewsExperiment({ ...installation, ...attempt })).resolves.toEqual(result);
  await setNewsNotifications({ ...android, mode: 'off' });
  expect(jest.mocked(callBackendPost).mock.calls).toEqual([
    ['/notifications/news/experiment/enroll', {
      ...attempt, installationKey: key, userToken: 'device-push-token', platform: 'android',
      langCode: 'ru', supportsNewsChannel: true, hour: 9, minute: 45, timezone: 'Europe/Moscow',
    }, { shouldRetry: true }],
    ['/notifications/news-digest/unsubscribe', {
      userToken: 'device-push-token', installationKey: key, unsubscribeNews: true,
    }, { shouldRetry: true }],
  ]);
});

it('requires both the device choice and a receipt for each address on its network', () => withStorage({
  getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn(), clear: jest.fn(),
} satisfies Storage, async () => {
  jest.mocked(fetchStoredAccounts).mockResolvedValue({
    '0-mainnet': {
      type: 'view', byChain: { ton: { address: 'a', index: 0 }, bitcoin: { address: 'b', index: 0 } },
    },
    '1-mainnet': { type: 'view', byChain: { hyperliquid: { address: 'c', index: 0 } } },
  } as Awaited<ReturnType<typeof fetchStoredAccounts>>);
  const props: MethodArgs<'subscribeNotifications'>[0] = {
    userToken: 'device', platform: 'ios', langCode: 'en', replaceAll: true,
    accountIds: ['0-mainnet', '1-mainnet'], accountTitles: { '0-mainnet': 'Main', '1-mainnet': 'Trading' },
    preferencesByAccountId: {
      '0-mainnet': { stakingRewards: false }, '1-mainnet': { liquidationWarnings: false, liquidations: true },
    },
    isMarketingEnabled: false,
  };
  const legacy = { ok: true, addressKeys: { a: {}, b: {}, c: {} } };
  const addresses = [{ address: 'a', chain: 'ton' }, { address: 'b', chain: 'bitcoin' }];
  const trading = { address: 'c', chain: 'hyperliquid' };
  const accepted = { ...legacy, appliedAddresses: [...addresses, trading] };
  jest.mocked(callBackendPost).mockReset()
    .mockResolvedValueOnce(legacy)
    .mockResolvedValueOnce({
      ...legacy, isInstallationSaved: true, appliedAddresses: [...addresses, { address: 'c', chain: 'arbitrum' }],
    })
    .mockResolvedValueOnce(accepted)
    .mockResolvedValueOnce({ ...accepted, isInstallationSaved: true })
    .mockResolvedValueOnce({
      ...legacy, isInstallationSaved: true, appliedAddresses: addresses, rejectedAddresses: [trading],
    })
    .mockResolvedValueOnce({
      ok: true, addressKeys: {}, isInstallationSaved: false,
      appliedAddresses: [], rejectedAddresses: accepted.appliedAddresses,
    });
  await expect(subscribeNotifications(props)).resolves.toEqual({
    ok: true, accountIds: ['0-mainnet', '1-mainnet'], arePreferencesApplied: false,
  });
  expect(callBackendPost).toHaveBeenLastCalledWith('/notifications/subscribe', {
    userToken: 'device', platform: 'ios', langCode: 'en', replaceAll: true, isMarketingEnabled: false,
    addresses: expect.arrayContaining([
      { address: 'a', chain: 'ton', title: 'Main', preferences: { stakingRewards: false } },
      { address: 'b', chain: 'bitcoin', title: 'Main', preferences: { stakingRewards: false } },
      {
        address: 'c', chain: 'hyperliquid', title: 'Trading',
        preferences: { liquidationWarnings: false, liquidations: true },
      },
    ]),
  }, { shouldRetry: true });
  await expect(subscribeNotifications(props)).resolves.toEqual({
    ok: true, accountIds: ['0-mainnet'], arePreferencesApplied: false,
  });
  // A new wallet can be added before the server acknowledges an offline opt-out.
  await expect(subscribeNotifications(props)).resolves.toEqual({
    ok: true, accountIds: ['0-mainnet', '1-mainnet'], arePreferencesApplied: false,
  });
  await expect(subscribeNotifications(props)).resolves.toEqual({
    ok: true, accountIds: ['0-mainnet', '1-mainnet'], arePreferencesApplied: true,
  });
  await expect(subscribeNotifications(props)).resolves.toEqual({
    ok: true, accountIds: ['0-mainnet'], arePreferencesApplied: true,
  });
  await expect(subscribeNotifications({ ...props, isMarketingEnabled: true })).resolves.toEqual({
    ok: true, accountIds: [], arePreferencesApplied: false,
  });
  await expect(subscribeNotifications({ ...props, accountIds: ['missing'] }))
    .rejects.toThrow('Notification wallet unavailable');
  expect(callBackendPost).toHaveBeenCalledTimes(6);
}));

it('keeps an empty selection pending until the server confirms the device choice', () => withStorage({
  getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn(), clear: jest.fn(),
} satisfies Storage, async () => {
  const props: MethodArgs<'subscribeNotifications'>[0] = {
    userToken: 'device', platform: 'android', langCode: 'en', replaceAll: true,
    accountIds: [], accountTitles: {}, isMarketingEnabled: false, permissionStatus: 'denied',
  };
  const response = { ok: true, addressKeys: {}, appliedAddresses: [], rejectedAddresses: [] };
  jest.mocked(callBackendPost).mockReset()
    .mockResolvedValueOnce(response)
    .mockResolvedValueOnce({ ...response, isInstallationSaved: true });

  await expect(subscribeNotifications(props)).resolves.toMatchObject({ arePreferencesApplied: false });
  await expect(subscribeNotifications(props)).resolves.toMatchObject({ arePreferencesApplied: true });
  expect(callBackendPost).toHaveBeenLastCalledWith('/notifications/subscribe', {
    userToken: 'device', platform: 'android', langCode: 'en', replaceAll: true,
    addresses: [], isMarketingEnabled: false, permissionStatus: 'denied',
  }, { shouldRetry: true });
}));

it('resolves account IDs to supported addresses in the SDK for subscription and removal', () => withStorage({
  getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn(), clear: jest.fn(),
} satisfies Storage, async () => {
  const futuresAddress = '0xAbCd000000000000000000000000000000000000';
  const hyperEvmAddress = '0x1234000000000000000000000000000000000000';
  jest.mocked(fetchStoredAccounts).mockResolvedValue({
    '0-mainnet': {
      type: 'view', byChain: {
        ton: { address: 'ton-main', index: 0 }, bitcoin: { address: 'bc1-main', index: 0 },
        solana: { address: 'SoLaNaMain', index: 0 },
      },
    },
    '1-testnet': {
      type: 'view', byChain: {
        ton: { address: 'ton-test', index: 0 }, bitcoin: { address: 'tb1-test', index: 0 },
        solana: { address: 'SoLaNaTest', index: 0 },
      },
    },
    '2-mainnet': { type: 'view', byChain: { arc: { address: '0xunsupported', index: 0 } } },
    '3-mainnet': {
      type: 'bip39', byChain: {
        arbitrum: { address: futuresAddress, index: 0 },
        hyperliquid: { address: hyperEvmAddress, index: 0 },
      },
    },
    '3-testnet': { type: 'view', byChain: { arbitrum: { address: futuresAddress, index: 0 } } },
  } as Awaited<ReturnType<typeof fetchStoredAccounts>>);
  jest.mocked(callBackendPost).mockReset().mockResolvedValue({
    ok: true, addressKeys: { 'bc1-main': { key: 'btc' }, 'ton-test': { key: 'ton' }, [futuresAddress]: { key: 'evm' } },
  });
  const accountIds = ['0-mainnet', '1-testnet', '2-mainnet', '3-mainnet', '3-testnet', 'missing'];
  await expect(subscribeNotifications({
    userToken: 'token', platform: 'ios', langCode: 'ru', accountIds,
    accountTitles: { '0-mainnet': 'Main', '1-testnet': 'Test' },
  })).resolves.toEqual({ ok: true, accountIds: ['0-mainnet', '1-testnet', '3-mainnet'] });
  expect(callBackendPost).toHaveBeenLastCalledWith('/notifications/subscribe', {
    userToken: 'token', platform: 'ios', langCode: 'ru',
    addresses: expect.arrayContaining([
      { chain: 'ton', address: 'ton-main', title: 'Main' },
      { chain: 'bitcoin', address: 'bc1-main', title: 'Main' },
      { chain: 'solana', address: 'SoLaNaMain', title: 'Main' },
      { chain: 'ton', address: 'ton-test', title: 'Test' },
      { chain: 'arbitrum', address: futuresAddress, title: '' },
      { chain: 'hyperliquid', address: hyperEvmAddress, title: '' },
      { chain: 'hyperliquid', address: futuresAddress, title: '' },
    ]),
  }, { shouldRetry: true });
  expect(jest.mocked(callBackendPost).mock.calls[0][1]?.addresses).toHaveLength(7);
  await unsubscribeNotifications({ userToken: 'token', accountIds });
  expect(callBackendPost).toHaveBeenLastCalledWith('/notifications/unsubscribe', {
    userToken: 'token', addresses: expect.arrayContaining([
      { chain: 'ton', address: 'ton-main', title: '' },
      { chain: 'bitcoin', address: 'bc1-main', title: '' },
      { chain: 'solana', address: 'SoLaNaMain', title: '' },
      { chain: 'ton', address: 'ton-test', title: '' },
      { chain: 'arbitrum', address: futuresAddress, title: '' },
      { chain: 'hyperliquid', address: hyperEvmAddress, title: '' },
      { chain: 'hyperliquid', address: futuresAddress, title: '' },
    ]),
  }, { shouldRetry: true });
  expect(jest.mocked(callBackendPost).mock.calls[1][1]?.addresses).toHaveLength(7);
}));

it('applies the same preferences to a separate futures address and HyperEVM wallet', () => withStorage({
  getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn(), clear: jest.fn(),
} satisfies Storage, async () => {
  const deposit = '0xAbCd000000000000000000000000000000000000';
  const trading = '0x1234000000000000000000000000000000000000';
  jest.mocked(fetchStoredAccounts).mockResolvedValue({
    '0-mainnet': { type: 'view', byChain: {
      arbitrum: { address: deposit, index: 0 }, hyperliquid: { address: trading, index: 0 },
    } },
  } as Awaited<ReturnType<typeof fetchStoredAccounts>>);
  jest.mocked(callBackendPost).mockReset().mockResolvedValue({
    ok: true, addressKeys: {}, appliedAddresses: [
      { chain: 'arbitrum', address: deposit },
      { chain: 'hyperliquid', address: deposit },
      { chain: 'hyperliquid', address: trading },
    ],
  });
  const preferences = { liquidationWarnings: false, liquidations: false };
  await expect(subscribeNotifications({
    userToken: 'device', platform: 'android', langCode: 'en', accountIds: ['0-mainnet'],
    accountTitles: { '0-mainnet': 'Trading' }, preferencesByAccountId: { '0-mainnet': preferences }, replaceAll: true,
  })).resolves.toEqual({ ok: true, accountIds: ['0-mainnet'], arePreferencesApplied: true });
  expect(callBackendPost).toHaveBeenCalledWith('/notifications/subscribe', expect.objectContaining({
    addresses: expect.arrayContaining([
      { chain: 'hyperliquid', address: deposit, title: 'Trading', preferences },
      { chain: 'hyperliquid', address: trading, title: 'Trading', preferences },
    ]),
  }), { shouldRetry: true });
}));

it('subscribes and disables one shared HyperEVM and perps row with the account title', () => withStorage({
  getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn(), clear: jest.fn(),
} satisfies Storage, async () => {
  const address = `0x${'a'.repeat(40)}`;
  const wallet = { address, index: 0 };
  jest.mocked(fetchStoredAccounts).mockResolvedValue({
    '0-mainnet': { type: 'view', byChain: {
      ethereum: wallet, base: wallet, bnb: wallet, polygon: wallet, arbitrum: wallet, optimism: wallet,
      monad: wallet, avalanche: wallet, hyperliquid: wallet, arc: wallet, robinhood: wallet,
    } },
    '1-testnet': { type: 'view', byChain: { ethereum: wallet, hyperliquid: wallet } },
  });
  jest.mocked(callBackendPost).mockReset().mockResolvedValue({ ok: true, addressKeys: { [address]: { key: 'key' } } });
  const accountIds = ['0-mainnet', '0-mainnet', '1-testnet'];
  await expect(subscribeNotifications({
    userToken: 'device', platform: 'ios', langCode: 'en', accountIds, accountTitles: { '0-mainnet': 'Main wallet' },
  }))
    .resolves.toEqual({ ok: true, accountIds: ['0-mainnet'] });
  await unsubscribeNotifications({ userToken: 'device', accountIds });
  const expectedChains = [
    'arbitrum', 'avalanche', 'base', 'bnb', 'ethereum', 'hyperliquid', 'monad', 'optimism', 'polygon',
  ];
  for (const [index, [, props]] of jest.mocked(callBackendPost).mock.calls.entries()) {
    const addresses = (props as { addresses: { chain: string; address: string; title: string }[] }).addresses;
    expect(addresses.map(({ chain }) => chain).sort()).toEqual(expectedChains);
    expect(addresses.every((item) => item.address === address)).toBe(true);
    expect(addresses.filter((item) => item.chain === 'hyperliquid')).toEqual([
      { chain: 'hyperliquid', address, title: index === 0 ? 'Main wallet' : '' },
    ]);
  }
}));
