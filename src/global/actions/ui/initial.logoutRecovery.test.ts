import './initial';

import type { ApiAccountAny, ApiUpdate } from '../../../api/types';
import type { SimpleStorage, StorageKey as EnclaveStorageKey, StorageValue } from '../../../enclave/types';
import type { GlobalState } from '../../types';

import { createMemoryStorage } from '../../../../tests/helpers/enclaveStorage';
import { fetchStoredAccount } from '../../../api/common/accounts';
import { tokenRepository } from '../../../api/db';
import * as accountMethods from '../../../api/methods/accounts';
import { resetAgentV2 } from '../../../api/methods/agentV2Lifecycle';
import * as authMethods from '../../../api/methods/auth';
import { runPendingWalletCleanups } from '../../../api/methods/walletCleanup';
import { storage } from '../../../api/storages';
import { PENDING_SECRET_REMOVAL_LIST_STORAGE_KEY } from '../../../enclave/config';
import { removeAccountSecrets, settleAccountSecretRemovals } from '../../helpers/accountSecrets';
import { addActionHandler, getGlobal, setGlobal } from '../../index';

let mockConnector: typeof import('../../../api/providers/worker/connector');
let mockEnclave: typeof import('../../../enclave/enclave');
let mockSecretRemoval: typeof import('../../../enclave/secretRemoval');
let mockUpdate: (update: ApiUpdate) => void;
const mockRequest = jest.fn();
const mockInit = jest.fn();
jest.mock('../../../config', () => ({
  ...jest.requireActual('../../../config'), IS_GRAMWALLET: true, IS_EXTENSION: true,
}));
jest.mock('../../../api', () => ({
  callApi: (...args: any[]) => (mockConnector.callApi as AnyFunction)(...args),
  callApiWithThrow: (...args: any[]) => (mockConnector.callApiWithThrow as AnyFunction)(...args),
}));
jest.mock('../../../enclave', () => ({
  get enclave() {
    return { ...mockEnclave, ...mockSecretRemoval };
  },
}));
jest.mock('../../../api/chains', () => ({ __esModule: true, default: {} }));
jest.mock('../../../api/chains/ton', () => ({}));
jest.mock('../../../api/common/mnemonic', () => ({}));
jest.mock('../../../api/common/nftSync', () => ({ removeNftSyncSnapshots: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../../api/common/tokens', () => ({ sendUpdateTokens: jest.fn() }));
jest.mock('../../../api/db', () => ({ tokenRepository: { clear: jest.fn() } }));
jest.mock('../../../api/environment', () => ({ getEnvironment: () => ({ isDappSupported: true }) }));
jest.mock('../../../api/hooks', () => ({ callHook: jest.fn() }));
jest.mock('../../../api/methods/agentV2Lifecycle', () => ({ resetAgentV2: jest.fn() }));
jest.mock('../../../api/methods/polling', () => ({
  addPollingAccount: jest.fn(), removePollingAccount: jest.fn(), removeAllPollingAccounts: jest.fn(),
  removeNetworkPollingAccounts: jest.fn(), setActivePollingAccount: jest.fn(),
}));
jest.mock('../../../api/storages', () => {
  const mockStorage = {
    getItem: jest.fn(), setItem: jest.fn(), mutateItem: jest.fn(), removeItem: jest.fn(), getMany: jest.fn(),
  };
  return {
    storage: mockStorage,
    getCurrentStorage: () => mockStorage,
    mutateStorageItem: (instance: typeof mockStorage, name: string, mutate: unknown) => (
      instance.mutateItem(name, mutate)
    ),
  };
});
jest.mock('../../../util/PostMessageConnector', () => ({
  createExtensionConnector: (_port: string, onUpdate: typeof mockUpdate) => {
    mockUpdate = onUpdate;
    return { init: mockInit, request: mockRequest };
  },
}));
jest.mock('../../../util/windowProvider', () => ({ createWindowProviderForExtension: jest.fn() }));
jest.mock('../../../util/logs', () => ({
  ...jest.requireActual('../../../util/logs'), logDebugError: jest.fn(), logDebugApi: jest.fn(),
}));
jest.mock('../../../util/agent/clearLegacyAgentStorage', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../../../util/notificationSound', () => ({ initializeSounds: jest.fn() }));
jest.mock('../../index', () => ({
  addActionHandler: jest.fn(), getGlobal: jest.fn(), setGlobal: jest.fn(), getActions: jest.fn(),
}));

const MAIN = '0-ton-mainnet';
const OTHER = '1-ton-mainnet';
const VIEW = '2-ton-mainnet';
const TEST = '0-ton-testnet';
const PASSCODE = '123456';
const SECRET = 'angry calm sad';
const IDS = [MAIN, OTHER, TEST] as const;
const METHODS = { ...accountMethods, ...authMethods, ping: () => undefined };
const addresses = { [MAIN]: 'EQmain', [OTHER]: 'EQother', [TEST]: 'kQtest' };
type Level = 'account' | 'network' | 'all';
type Handler = (global: GlobalState, actions: AnyLiteral, payload?: any) => unknown;
let values: Map<string, any>;
let secrets: Map<EnclaveStorageKey, StorageValue>;
let enclaveStorage: SimpleStorage;
let fault: string | undefined;
let didDropRequest: boolean;
let didDropResponse: boolean;
let actions: AnyLiteral;
const drain = () => new Promise((resolve) => setTimeout(resolve, 0));
const run = (name: string, payload?: any) => (
  jest.mocked(addActionHandler).mock.calls.find(([action]) => action === name)![1] as Handler
)(getGlobal(), actions, payload);

async function beforeWrite(operation: string) {
  if (operation === fault) {
    await drain();
    throw new Error(`Failed ${operation}`);
  }
}

function reopenEnclave() {
  jest.isolateModules(() => {
    mockEnclave = jest.requireActual('../../../enclave/enclave');
    mockSecretRemoval = jest.requireActual('../../../enclave/secretRemoval');
  });
  return mockEnclave.setupStorage(enclaveStorage);
}

function readSecretIds() {
  return [...secrets.keys()].filter((key) => key.startsWith('encryptedSecret#'))
    .map((key) => key.slice('encryptedSecret#'.length));
}

async function closeDuringSignOut(level: Level, failure: 'request' | 'response') {
  fault = failure;
  void run('signOut', { level, accountId: MAIN });
  for (let i = 0; i < 30 && !didDropRequest && !didDropResponse; i++) await drain();
  expect(failure === 'request' ? didDropRequest : didDropResponse).toBe(true);
  fault = undefined;
}

async function restartApp(readFault?: string) {
  await reopenEnclave();
  await mockSecretRemoval.removePendingSecrets();
  await reopenPopup();
  fault = readFault;
  await settleAccountSecretRemovals();
  fault = undefined;
}

function reopenPopup(isMigration = false) {
  jest.isolateModules(() => {
    mockConnector = jest.requireActual('../../../api/providers/worker/connector');
  });
  mockInit.mockImplementation(() => {
    if (isMigration) mockUpdate({ type: 'migrateLegacyCoreApplication', currentAccountId: MAIN, accounts: [] });
    return Promise.resolve();
  });
  mockConnector.initApi(jest.fn(), {}, () => {
    const global = getGlobal();
    const id = global.currentAccountId;
    const account = id && global.accounts?.byId[id];
    return {
      current: id && account ? {
        accountId: id, type: account.type, addressByChain: { ton: account.byChain.ton!.address },
      } : undefined,
      isLegacyCoreMigrationCompleted: true,
    };
  });
  return mockConnector.callApiWithThrow('ping');
}

const previousExtensionFlag = process.env.IS_EXTENSION;
const previousExtraFeaturesFlag = process.env.NO_EXTRA_FEATURES;
beforeAll(() => {
  process.env.IS_EXTENSION = '1';
  delete process.env.NO_EXTRA_FEATURES;
});
afterAll(() => {
  if (previousExtensionFlag === undefined) delete process.env.IS_EXTENSION;
  else process.env.IS_EXTENSION = previousExtensionFlag;
  if (previousExtraFeaturesFlag === undefined) delete process.env.NO_EXTRA_FEATURES;
  else process.env.NO_EXTRA_FEATURES = previousExtraFeaturesFlag;
});
beforeEach(async () => {
  fault = undefined;
  didDropRequest = false;
  didDropResponse = false;
  localStorage.clear();
  const accounts = Object.fromEntries(IDS.map((id) => [id, {
    type: 'ton', byChain: { ton: { address: addresses[id], index: 0 } },
  }])) as Record<string, ApiAccountAny>;
  values = new Map<string, any>([
    ['accounts', accounts], ['currentAccountId', MAIN], ['dapps', Object.fromEntries(IDS.map((id) => [id, {}]))],
  ]);
  jest.mocked(storage.getItem).mockImplementation((key) => (
    fault === `get:${key}` ? Promise.reject(new Error(`Failed get:${key}`)) : Promise.resolve(values.get(key))
  ));
  jest.mocked(storage.getMany!).mockImplementation((keys) => Promise.resolve(
    Object.fromEntries(keys.map((key) => [key, values.get(key)])),
  ));
  jest.mocked(storage.setItem).mockImplementation(async (key, value) => {
    await beforeWrite(`set:${key}`);
    values.set(key, value);
  });
  jest.mocked(storage.mutateItem!).mockImplementation(async (key, mutate) => {
    await beforeWrite(`mutate:${key}`);
    const value = mutate(values.get(key));
    values.set(key, value);
    return value;
  });
  jest.mocked(storage.removeItem).mockImplementation(async (key) => {
    await beforeWrite(`remove:${key}`);
    values.delete(key);
  });
  jest.mocked(tokenRepository.clear).mockImplementation(() => beforeWrite('tokens'));
  jest.mocked(resetAgentV2).mockImplementation(() => beforeWrite('agent'));
  secrets = new Map();
  enclaveStorage = createMemoryStorage(secrets);
  await reopenEnclave();
  await mockEnclave.setupAuth('passcode', PASSCODE);
  for (const id of IDS) {
    const session = await mockEnclave.authorize('passcode', false, PASSCODE);
    await mockEnclave.importSecret(id, SECRET, session!.token);
  }
  jest.mocked(setGlobal).mockImplementation((global) => jest.mocked(getGlobal).mockReturnValue(global));
  jest.mocked(getGlobal).mockReturnValue({
    auth: {}, currentAccountId: MAIN,
    accounts: { byId: Object.fromEntries(IDS.map((id) => [id, {
      type: 'mnemonic', byChain: { ton: { address: addresses[id] } },
    }])) },
    byAccountId: Object.fromEntries(IDS.map((id) => [id, {}])),
    settings: { isTestnet: false, byAccountId: Object.fromEntries(IDS.map((id) => [id, {}])) },
  } as unknown as GlobalState);
  actions = {
    showError: (payload: any) => run('showError', payload), showDialog: jest.fn(),
    closeSettings: jest.fn(),
    afterSignOut: jest.fn((payload: any) => run('afterSignOut', payload)), resetApiSettings: jest.fn(), init: jest.fn(),
    switchAccount: jest.fn(),
  };
  mockRequest.mockReset().mockImplementation(async ({ name, args }) => {
    if (fault === 'transport') throw new Error('The popup port is closed');

    const isRemoval = ['removeAccount', 'removeNetworkAccounts', 'resetAccounts'].includes(name);
    if (fault === 'request' && isRemoval) {
      didDropRequest = true;
      return new Promise(() => undefined);
    }

    const result = await (METHODS[name as keyof typeof METHODS] as AnyFunction)(...args);
    if (fault === 'response' && isRemoval) {
      didDropResponse = true;
      return new Promise(() => undefined);
    }
    return result;
  });
  await reopenPopup();
});

it.each<[Level, string]>([
  ['account', 'mutate:accounts'], ['network', 'mutate:accounts'], ['all', 'remove:accounts'],
])('keeps the account and its secret when the %s removal fails at %s', async (level, failedOperation) => {
  const beforeUi = getGlobal();
  const beforeSecrets = new Map(secrets);
  fault = failedOperation;

  await run('signOut', { level, accountId: MAIN });
  await drain();

  expect(actions.showDialog).toHaveBeenCalledTimes(1);
  expect(getGlobal()).toBe(beforeUi);
  expect(secrets).toEqual(beforeSecrets);
  expect(localStorage.getItem(PENDING_SECRET_REMOVAL_LIST_STORAGE_KEY)).toBeNull();
  await expect(fetchStoredAccount(MAIN)).resolves.toBeDefined();
});

it.each<[Level, string]>([
  ['account', 'mutate:dapps'], ['account', 'set:currentAccountId'],
  ['network', 'mutate:dapps'], ['network', 'remove:currentAccountId'],
  ['all', 'remove:dapps'], ['all', 'tokens'], ['all', 'agent'], ['all', 'remove:currentAccountId'],
])('completes the %s removal although %s fails after the accounts are removed', async (level, failedOperation) => {
  const beforeSecrets = new Map(secrets);
  const survivingIds = level === 'account' ? [OTHER, TEST] : level === 'network' ? [TEST] : [];
  fault = failedOperation;

  await run('signOut', { level, accountId: MAIN });
  await drain();

  expect(actions.showDialog).not.toHaveBeenCalled();
  expect(Object.keys(values.get('accounts') ?? {})).toEqual(survivingIds);
  expect(readSecretIds()).toEqual(survivingIds);
  expect(localStorage.getItem(PENDING_SECRET_REMOVAL_LIST_STORAGE_KEY)).toBeNull();
  for (const id of survivingIds) {
    expect(secrets.get(`encryptedSecret#${id}`)).toBe(beforeSecrets.get(`encryptedSecret#${id}`));
  }
  if (level === 'all') {
    expect(actions.init).toHaveBeenCalledTimes(1);
  } else {
    expect(Object.keys(getGlobal().accounts!.byId)).toEqual(survivingIds);
  }

  const isCleanupFault = !failedOperation.endsWith('currentAccountId');
  expect(values.has('pendingWalletCleanups')).toBe(isCleanupFault);
  fault = undefined;
  await runPendingWalletCleanups();
  expect(values.has('pendingWalletCleanups')).toBe(false);
});

it.each<Level>(['account', 'network'])(
  'drops the %s from the UI when its secret cannot be removed and removes the secret on the next start',
  async (level) => {
    const removeItem = enclaveStorage.removeItem;
    enclaveStorage.removeItem = () => Promise.reject(new Error('Enclave write failed'));
    const survivingIds = level === 'account' ? [OTHER, TEST] : [TEST];

    await run('signOut', { level, accountId: MAIN });

    expect(actions.showDialog).not.toHaveBeenCalled();
    expect(Object.keys(getGlobal().accounts!.byId)).toEqual(survivingIds);
    expect(readSecretIds()).toEqual(IDS);

    enclaveStorage.removeItem = removeItem;
    await reopenEnclave();
    await mockSecretRemoval.removePendingSecrets();
    expect(readSecretIds()).toEqual(survivingIds);
  },
);

it.each<Level>(['account', 'network'])('removes the %s when the Enclave cannot record its secrets', async (level) => {
  enclaveStorage.getItem = () => Promise.reject(new Error('Enclave read failed'));
  const survivingIds = level === 'account' ? [OTHER, TEST] : [TEST];

  await run('signOut', { level, accountId: MAIN });

  expect(actions.showDialog).not.toHaveBeenCalled();
  expect(Object.keys(values.get('accounts'))).toEqual(survivingIds);
  expect(Object.keys(getGlobal().accounts!.byId)).toEqual(survivingIds);
});

it.each<Level>(['account', 'network', 'all'])(
  'finishes secret removal on restart after the SDK commits a %s sign-out',
  async (level) => {
    await closeDuringSignOut(level, 'response');

    await restartApp();

    expect(readSecretIds()).toEqual(level === 'account' ? [OTHER, TEST] : level === 'network' ? [TEST] : []);
    expect(localStorage.getItem(PENDING_SECRET_REMOVAL_LIST_STORAGE_KEY)).toBeNull();
  },
);

it.each<Level>(['account', 'network', 'all'])(
  'keeps the secrets on restart when the app closes before the SDK commits a %s sign-out',
  async (level) => {
    const beforeSecrets = new Map(secrets);
    await closeDuringSignOut(level, 'request');

    await restartApp();

    expect(secrets).toEqual(beforeSecrets);
    expect(localStorage.getItem(PENDING_SECRET_REMOVAL_LIST_STORAGE_KEY)).toBeNull();
  },
);

it.each(['transport', 'get:accounts'])(
  'keeps the secret of a removed account until a start reads the SDK accounts after a %s failure',
  async (readFault) => {
    await closeDuringSignOut('account', 'response');

    await restartApp(readFault);
    expect(readSecretIds()).toEqual(IDS);

    await restartApp();
    expect(readSecretIds()).toEqual([OTHER, TEST]);
  },
);

it.each(['view', 'ledger'])('removes a secret left under a reused %s ID when the app closed during import', async (
  type,
) => {
  const account = { type, byChain: { ton: { address: 'EQotherWallet' } } };
  values.set('accounts', { ...values.get('accounts'), [OTHER]: account });

  await restartApp();

  expect(readSecretIds()).toEqual([MAIN, TEST]);
  expect(values.get('accounts')[OTHER]).toEqual(account);
});

it('retries a failed secret read for a view account and keeps a replacement mnemonic account', async () => {
  const view = { type: 'view', byChain: { ton: { address: 'EQview' } } };
  const accounts = values.get('accounts');
  values.set('accounts', { ...accounts, [OTHER]: view, [TEST]: view });
  const read = enclaveStorage.getItem;
  enclaveStorage.getItem = () => Promise.reject(new Error('Enclave read failed'));
  await removeAccountSecrets([OTHER, TEST]);
  expect(readSecretIds()).toEqual(IDS);

  enclaveStorage.getItem = read;
  values.set('accounts', { ...accounts, [OTHER]: view });
  const preserved = secrets.get(`encryptedSecret#${TEST}`);
  await restartApp();

  expect(readSecretIds()).toEqual([MAIN, TEST]);
  expect(secrets.get(`encryptedSecret#${TEST}`)).toBe(preserved);
});

it('signs out of a network with a view-only account and keeps the wallet of the other network', async () => {
  const testSecret = secrets.get(`encryptedSecret#${TEST}`);
  const global = getGlobal();
  const viewAccount = { type: 'view', byChain: { ton: { address: 'EQview' } } };
  values.set('accounts', { ...values.get('accounts'), [VIEW]: viewAccount });
  setGlobal({
    ...global,
    accounts: { byId: { ...global.accounts!.byId, [VIEW]: viewAccount } },
    byAccountId: { ...global.byAccountId, [VIEW]: {} },
    settings: { ...global.settings, byAccountId: { ...global.settings.byAccountId, [VIEW]: {} } },
  } as GlobalState);

  await run('signOut', { level: 'network' });

  expect(actions.showDialog).not.toHaveBeenCalled();
  expect(Object.keys(values.get('accounts'))).toEqual([TEST]);
  expect(Object.keys(getGlobal().accounts!.byId)).toEqual([TEST]);
  expect(getGlobal().currentAccountId).toBe(TEST);
  expect(readSecretIds()).toEqual([TEST]);
  expect(secrets.get(`encryptedSecret#${TEST}`)).toBe(testSecret);
});

it.each<Level>(['account', 'network', 'all'])('retries the %s removal whose answer is lost', async (level) => {
  const beforeUi = getGlobal();
  const beforeSecrets = new Map(secrets);
  fault = 'response';
  void run('signOut', { level, accountId: MAIN });
  for (let i = 0; i < 30 && !didDropResponse; i++) await drain();
  expect(didDropResponse).toBe(true);
  expect(getGlobal()).toBe(beforeUi);
  expect(secrets).toEqual(beforeSecrets);
  await expect(fetchStoredAccount(MAIN)).rejects.toThrow('doesn\'t exist');

  fault = undefined;
  await reopenEnclave();
  await reopenPopup();
  expect(values.get('currentAccountId')).toBeUndefined();
  expect(getGlobal()).toBe(beforeUi);
  expect(secrets).toEqual(beforeSecrets);
  const removedSession = await mockEnclave.authorize('passcode', false, PASSCODE);
  await expect(mockEnclave.exportSecret(MAIN, removedSession!.token)).resolves.toBe(SECRET);

  await run('signOut', { level, accountId: MAIN });
  const survivingIds = level === 'account' ? [OTHER, TEST] : level === 'network' ? [TEST] : [];
  expect(Object.keys(values.get('accounts') ?? {})).toEqual(survivingIds);
  if (level === 'all') {
    await drain();
    expect(secrets.size).toBe(0);
    expect(actions.init).toHaveBeenCalledTimes(1);
  } else {
    expect(Object.keys(getGlobal().accounts!.byId)).toEqual(survivingIds);
    expect(readSecretIds()).toEqual(survivingIds);
    await reopenEnclave();
    await reopenPopup();
    expect(values.get('currentAccountId')).toBe(survivingIds[0]);
    for (const id of survivingIds) {
      expect(secrets.get(`encryptedSecret#${id}`)).toEqual(beforeSecrets.get(`encryptedSecret#${id}`));
      const session = await mockEnclave.authorize('passcode', false, PASSCODE);
      await expect(mockEnclave.exportSecret(id, session!.token)).resolves.toBe(SECRET);
    }
  }
});

it.each([false, true])('can retry a failed Enclave reset with App Lock active = %s', async (isAppLockActive) => {
  const beforeUi = { ...getGlobal(), isAppLockActive };
  jest.mocked(getGlobal).mockReturnValue(beforeUi);

  const beforeSecrets = new Map(secrets);
  const clear = enclaveStorage.clear;
  enclaveStorage.clear = () => Promise.reject(new Error('Enclave write failed'));

  await run('signOut', { level: 'all' });
  await drain();

  expect(actions.showDialog).toHaveBeenCalledWith({ message: 'Unexpected', isInAppLock: isAppLockActive });
  expect(actions.afterSignOut).not.toHaveBeenCalled();
  expect(actions.init).not.toHaveBeenCalled();
  expect(getGlobal()).toBe(beforeUi);
  expect(secrets).toEqual(beforeSecrets);

  enclaveStorage.clear = clear;
  await run('signOut', { level: 'all' });

  expect(actions.showDialog).toHaveBeenCalledTimes(1);
  expect(values.has('accounts')).toBe(false);
  expect(secrets.size).toBe(0);
  expect(localStorage.getItem(PENDING_SECRET_REMOVAL_LIST_STORAGE_KEY)).toBeNull();
  expect(actions.afterSignOut).toHaveBeenCalledWith({ shouldReset: true });
  expect(actions.init).toHaveBeenCalledTimes(1);
});

it('keeps the migration barrier closed when a migrated SDK account is missing', async () => {
  values.set('accounts', {});
  const beforeSecrets = new Map(secrets);
  await expect(reopenPopup(true)).rejects.toThrow('account');
  await expect(mockConnector.callApiWithThrow('resetAccounts')).rejects.toThrow('account');
  expect(secrets).toEqual(beforeSecrets);
});

it('keeps API mutations blocked when ordinary recovery cannot deactivate the missing account', async () => {
  values.set('accounts', {});
  fault = 'remove:currentAccountId';
  const beforeSecrets = new Map(secrets);
  const beforeUi = getGlobal();
  mockRequest.mockClear();
  await expect(reopenPopup()).rejects.toThrow('Failed remove:currentAccountId');
  await expect(mockConnector.callApiWithThrow('resetAccounts')).rejects.toThrow('Failed remove:currentAccountId');
  expect(mockRequest.mock.calls.map(([request]) => request.name)).toEqual(['restoreAccountAfterInitialization']);
  expect(secrets).toEqual(beforeSecrets);
  expect(getGlobal()).toBe(beforeUi);
});

it('keeps API mutations blocked when a reused account ID belongs to another identity', async () => {
  values.set('accounts', { [MAIN]: { type: 'ton', byChain: { ton: { address: 'EQdifferent' } } } });
  const beforeSecrets = new Map(secrets);
  mockRequest.mockClear();
  await expect(reopenPopup()).rejects.toThrow('account');
  await expect(mockConnector.callApiWithThrow('resetAccounts')).rejects.toThrow('account');
  expect(mockRequest.mock.calls.map(([request]) => request.name)).toEqual(['restoreAccountAfterInitialization']);
  expect(secrets).toEqual(beforeSecrets);
});
