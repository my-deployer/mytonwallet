import type { OnApiUpdate } from '../types';

import { onFocusAwareDelay, setIsAppFocused } from '../../util/focusAwareDelay';
import { logDebugError } from '../../util/logs';
import { fetchBackendReferrer } from '../common/backend';
import { addHooks } from '../hooks';
import init, { destroy } from './init';
import { runPendingWalletCleanups } from './walletCleanup';
import { startWebFirstLaunchReporting, stopWebFirstLaunchReporting } from './webFunnel';
import * as methods from '.';

let mockUpdater: OnApiUpdate | undefined;
const mockSetItem = jest.fn();
const mockInitProtocolManager = jest.fn();
jest.mock('../../util/logs', () => ({ logDebugError: jest.fn() }));
jest.mock('../../util/windowProvider/connector', () => ({ initWindowConnector: jest.fn() }));
jest.mock('../common/backend', () => ({ fetchBackendReferrer: jest.fn() }));
jest.mock('../common/helpers', () => ({
  connectUpdater: (updater: OnApiUpdate) => { mockUpdater = updater; },
  disconnectUpdater: () => { mockUpdater = undefined; },
  isUpdaterAlive: (updater: OnApiUpdate) => mockUpdater === updater,
  tryMigrateStorage: jest.fn(),
}));
jest.mock('../common/other', () => ({ initClientId: jest.fn(), isWebFunnelClient: () => true }));
jest.mock('../dappProtocols', () => ({
  initProtocolManager: (...args: unknown[]) => mockInitProtocolManager(...args),
  getProtocolManager: () => ({ closeRemoteConnection: jest.fn(), resetupRemoteConnection: jest.fn() }),
}));
jest.mock('../environment', () => ({ setEnvironment: () => ({ isDappSupported: true, isAndroidApp: true }) }));
jest.mock('../hooks', () => ({ addHooks: jest.fn() }));
jest.mock('../storages', () => ({
  createStorage: () => ({ setItem: (...args: unknown[]) => mockSetItem(...args) }),
  configureStorage: jest.fn(),
  withStorage: (_storage: unknown, operation: NoneToVoidFunction) => operation(),
}));
jest.mock('./agentV2Lifecycle', () => ({ destroyAgentV2IfEnabled: jest.fn(), initAgentV2IfEnabled: jest.fn() }));
jest.mock('./attribution', () => ({ claimInstallAttribution: jest.fn() }));
jest.mock('./webFunnel', () => ({ startWebFirstLaunchReporting: jest.fn(), stopWebFirstLaunchReporting: jest.fn() }));
jest.mock('./extra', () => ({
  initMfa: jest.fn(), initStaking: jest.fn(), initSwap: jest.fn(), initPerps: jest.fn(), initPerpsTrading: jest.fn(),
}));
jest.mock('./polling', () => ({ destroyPolling: jest.fn() }));
jest.mock('./walletCleanup', () => ({ runPendingWalletCleanups: jest.fn().mockResolvedValue(undefined) }));
jest.mock('.', () => ({
  initAccounts: jest.fn(), initAuth: jest.fn(), initPolling: jest.fn(), initActivities: jest.fn(),
  initTransfer: jest.fn(), initTokens: jest.fn(), initNfts: jest.fn(), initDapps: jest.fn(),
}));

const previousExtraFlag = process.env.NO_EXTRA_FEATURES;
beforeEach(() => {
  process.env.NO_EXTRA_FEATURES = '1';
  mockUpdater = undefined;
  jest.clearAllMocks();
  jest.mocked(fetchBackendReferrer).mockReset();
  mockSetItem.mockReset().mockResolvedValue(undefined);
  mockInitProtocolManager.mockReset().mockResolvedValue(undefined);
});
afterAll(() => {
  if (previousExtraFlag === undefined) delete process.env.NO_EXTRA_FEATURES;
  else process.env.NO_EXTRA_FEATURES = previousExtraFlag;
});

function deferred() {
  let resolve!: NoneToVoidFunction;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('rejects an old init delayed before migration without replacing the newer polling updater', async () => {
  const held = deferred();
  mockSetItem.mockReturnValueOnce(held.promise);
  const oldResult = init(jest.fn(), { langCode: 'en' }).catch((error: Error) => error);
  expect(methods.initPolling).not.toHaveBeenCalled();
  destroy();
  const currentUpdater = jest.fn();
  await init(currentUpdater, { langCode: 'ru' });

  held.resolve();
  expect(await oldResult).toBeInstanceOf(Error);
  expect(methods.initPolling).toHaveBeenCalledTimes(1);
  expect(methods.initPolling).toHaveBeenCalledWith(currentUpdater);
  expect(mockUpdater).toBe(currentUpdater);
  expect(startWebFirstLaunchReporting).toHaveBeenCalledTimes(1);
  expect(stopWebFirstLaunchReporting).toHaveBeenCalledTimes(1);
});

it('rejects an old protocol init without replacing the newer dApp updater or hooks', async () => {
  const entered = deferred();
  const held = deferred();
  mockInitProtocolManager.mockImplementationOnce(() => {
    entered.resolve();
    return held.promise;
  });
  const oldResult = init(jest.fn(), {}).catch((error: Error) => error);
  await entered.promise;
  destroy();
  const currentUpdater = jest.fn();
  await init(currentUpdater, {});

  held.resolve();
  expect(await oldResult).toBeInstanceOf(Error);
  expect(methods.initDapps).toHaveBeenCalledTimes(1);
  expect(methods.initDapps).toHaveBeenCalledWith(currentUpdater);
  expect(addHooks).toHaveBeenCalledTimes(1);
  expect(mockUpdater).toBe(currentUpdater);
  expect(startWebFirstLaunchReporting).toHaveBeenCalledTimes(1);
  expect(stopWebFirstLaunchReporting).toHaveBeenCalledTimes(1);
});

it('completes the current init and installs its polling, dApp updater and hooks', async () => {
  const updater = jest.fn();
  await expect(init(updater, { langCode: 'en' })).resolves.toBeUndefined();
  expect(methods.initPolling).toHaveBeenCalledWith(updater);
  expect(methods.initDapps).toHaveBeenCalledWith(updater);
  expect(addHooks).toHaveBeenCalledTimes(1);
  expect(startWebFirstLaunchReporting).toHaveBeenCalledTimes(1);
});

it.each([
  { wasFocused: false, isAppFocused: true, expectedDelay: 1000 },
  { wasFocused: true, isAppFocused: false, expectedDelay: 5000 },
  { wasFocused: false, isAppFocused: undefined, expectedDelay: 5000 },
])('starts with focus $isAppFocused after a window left it $wasFocused', async (
  { wasFocused, isAppFocused, expectedDelay },
) => {
  await init(jest.fn(), {});
  setIsAppFocused(wasFocused);
  destroy();
  await init(jest.fn(), { isAppFocused });

  jest.useFakeTimers();
  const onDelay = jest.fn();
  onFocusAwareDelay(1000, 5000, onDelay);
  jest.advanceTimersByTime(expectedDelay - 1);
  const earlyCallCount = onDelay.mock.calls.length;
  jest.advanceTimersByTime(1);
  jest.useRealTimers();
  setIsAppFocused(true);
  expect(earlyCallCount).toBe(0);
  expect(onDelay).toHaveBeenCalledTimes(1);
});

it('handles a referrer request failing after initialization without interrupting the wallet', async () => {
  let rejectRequest!: (error: Error) => void;
  jest.mocked(fetchBackendReferrer).mockReturnValueOnce(new Promise((_, reject) => {
    rejectRequest = reject;
  }));
  const updater = jest.fn();
  await expect(init(updater, {})).resolves.toBeUndefined();

  const error = new Error('GET /referrer/get | attempts=3 | Load failed');
  rejectRequest(error);
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

  expect(logDebugError).toHaveBeenCalledWith('saveReferrer', error);
  expect(mockSetItem).not.toHaveBeenCalledWith('referrer', expect.anything());
  expect(mockUpdater).toBe(updater);
  expect(methods.initPolling).toHaveBeenCalledWith(updater);
});

it('preserves an explicitly supplied referrer without a backend request', async () => {
  await init(jest.fn(), { referrer: 'test-campaign' });
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

  expect(fetchBackendReferrer).not.toHaveBeenCalled();
  expect(mockSetItem).toHaveBeenCalledWith('referrer', 'test-campaign');
});

it('runs the recorded wallet cleanups once started and keeps the wallet running when they fail', async () => {
  const error = new Error('IndexedDB write failed');
  jest.mocked(runPendingWalletCleanups).mockRejectedValueOnce(error);
  const updater = jest.fn();

  await expect(init(updater, {})).resolves.toBeUndefined();
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

  expect(runPendingWalletCleanups).toHaveBeenCalledTimes(1);
  expect(logDebugError).toHaveBeenCalledWith('runPendingWalletCleanups', error);
  expect(mockUpdater).toBe(updater);
});
