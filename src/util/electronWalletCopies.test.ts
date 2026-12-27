import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FakeBrowserStorage } from '../../tests/helpers/electronWindow';
import type { StorageKey } from '../enclave/types';

import { BASE_URL, GLOBAL_STATE_CACHE_KEY } from '../config';
import { STATE_VERSION } from '../global/initialState';
import { TON_MNEMONIC_VECTORS } from '../../tests/fixtures/tonMnemonic';
import { createFakeReaderWindows, createFakeWindow, createPageStorageApi } from '../../tests/helpers/electronWindow';
import { createMemoryStorage } from '../../tests/helpers/enclaveStorage';
import { createFakeIndexedDb } from '../../tests/helpers/fakeIndexedDb';
import { waitForCondition } from '../../tests/util/async';
import addonKeys from '../addons/walletStorageKeys';

type ShellStorage = typeof import('../electron/walletStorage');
type Databases = Parameters<typeof createFakeIndexedDb>[0];

const mockHandlers = new Map<string, (...args: any[]) => unknown>();
const mockApp = { isPackaged: true, getPath: () => mockUserData };
let mockUserData: string;
let mockWindow: ReturnType<typeof createFakeWindow>['window'];
let mockReaders: ReturnType<typeof createFakeReaderWindows>;

jest.mock('electron', () => ({
  get app() {
    return mockApp;
  },
  get BrowserWindow() {
    return mockReaders.BrowserWindow;
  },
  ipcMain: { handle: (action: string, handler: (...args: any[]) => unknown) => mockHandlers.set(action, handler) },
}));
jest.mock('../../public/storageEngineGuard.js?raw', () => (
  jest.requireActual('fs').readFileSync(`${process.cwd()}/public/storageEngineGuard.js`, 'utf8')
));
jest.mock('../electron/ipcSecurity', () => ({ validateIpcSender: jest.fn() }));
jest.mock('../electron/autoUpdates', () => ({ AUTO_UPDATE_SETTING_KEY: 'autoUpdate' }));
jest.mock('../electron/utils', () => ({
  EMBEDDED_URL: 'file:///Applications/My%20Wallet.app/Contents/Resources/app/dist/index.html',
  IS_FIRST_RUN: false,
  IS_MAC_OS: false,
  IS_PREVIEW: false,
  get mainWindow() {
    return mockWindow;
  },
  store: { get: () => false, set: () => undefined },
}));
jest.mock('../api', () => ({
  callApiWithThrow: (name: string, ...args: unknown[]) => {
    const { withStorage } = jest.requireActual('../api/storages');
    const storage = jest.requireActual('../api/storages/electron').default;

    return withStorage(storage, () => jest.requireActual('../api/methods/auth')[name](...args));
  },
}));
jest.mock('./windowProvider/connector', () => ({
  callWindow: async (name: string, ...args: any[]) => {
    if (name === 'exportSecrets') {
      const [idsJson, token] = args;
      return JSON.stringify(await jest.requireActual('../enclave/enclave').exportSecrets(JSON.parse(idsJson), token));
    }

    return jest.requireActual('./windowProvider/methods')[name](...args);
  },
}));

jest.setTimeout(20_000);

const EMBEDDED_URL = 'file:///Applications/My%20Wallet.app/Contents/Resources/app/dist/index.html';
const HOSTED_ORIGIN = new URL(BASE_URL).origin;
const SDK_DB = 'keyval-store';
const ENCLAVE_DB = 'enclave';
const TON = { address: 'ton-address', publicKey: 'ton-key', index: 0 };
const ACCOUNTS = { '0-mainnet': { type: 'bip39', byChain: { ton: TON } } };
const OTHER_TON = { address: 'other-address', publicKey: 'other-key', index: 0 };
const OTHER_ACCOUNT = { type: 'bip39', byChain: { ton: OTHER_TON } };
const CIPHERTEXT = '000000000000000000000000:c2VhbGVk';
const UNLOCK = {
  'encryptedMasterKey:auth-passcode': CIPHERTEXT,
  'PasscodeAuth:salt': 'salt',
  'PasscodeAuth:verifierSalt': 'verifier-salt',
  'PasscodeAuth:verifier': 'verifier',
};
const ENCLAVE = { ...UNLOCK, 'encryptedSecret#0-mainnet': CIPHERTEXT };
const SDK = { accounts: ACCOUNTS, currentAccountId: '0-mainnet', stateVersion: 23 };
const TWO_ACCOUNT_SDK = { ...SDK, accounts: { ...ACCOUNTS, '1-mainnet': OTHER_ACCOUNT } };
const RECORDS = {
  ...Object.fromEntries(addonKeys.map((key) => [key, { owner: { quoteId: 'quote', state: 'submitted' } }])),
  longOperations: { operation: { id: 'operation', secretHash: 'hash' } },
};
const RECORDS_SDK = { ...SDK, ...RECORDS };
const PAYMENT_KEY = 'providerPayment:mainnet:0xabc';
const RECEIPT_KEY = 'perpsDepositReceipts:mainnet:0xabc';
const PAYMENTS: Record<string, unknown> = {
  [PAYMENT_KEY]: { origin: 'eth', proof: { txId: 'pending', nonce: 1 } },
  [RECEIPT_KEY]: [{ txId: 'sent', timestamp: 1, deposit: { swapId: 'swap' } }],
};
const STUCK_PROFILE = { [SDK_DB]: { keyval: SDK } };
const WALLET_PROFILE = { [SDK_DB]: { keyval: SDK }, [ENCLAVE_DB]: { enclave: ENCLAVE } };
const LEGACY_ACCOUNTS = { '0-mainnet': { ...ACCOUNTS['0-mainnet'], mnemonicEncrypted: 'legacy-ciphertext' } };
const LEGACY_SDK = { accounts: LEGACY_ACCOUNTS, currentAccountId: '0-mainnet', stateVersion: 21 };
const LEGACY_PROFILE = { [SDK_DB]: { keyval: LEGACY_SDK } };
const SWAP_INTENT = { owner: '0x1234' };
const EARLY_SWAP = { intent: SWAP_INTENT, transactions: [] };
const SIGNED_SWAP = { intent: SWAP_INTENT, transactions: [{ kind: 'bridge', hash: 'signed' }] };
const PROFILE_SWAPS = {
  first: SIGNED_SWAP,
  second: { ...SIGNED_SWAP, intent: { owner: '0x5678' } },
  third: SIGNED_SWAP,
};
const FAILURES = '1:1700000000000';
const OTHER_ENCLAVE = {
  ...UNLOCK, 'encryptedMasterKey:auth-passcode': 'wrapped by another passcode', 'encryptedSecret#0-mainnet': 'another',
};
const TWO_ACCOUNT_ENCLAVE = { ...OTHER_ENCLAVE, 'encryptedSecret#1-mainnet': CIPHERTEXT };
const TWO_ACCOUNT_PROFILE = { [SDK_DB]: { keyval: TWO_ACCOUNT_SDK }, [ENCLAVE_DB]: { enclave: TWO_ACCOUNT_ENCLAVE } };
const OUTCOME_KEY = `otherProfileCopy:${window.location.origin}`;
const DISK_FULL = new Error('Error invoking remote method \'write-wallet-storage\': Error: database or disk is full');

let shellStorage: ShellStorage;
let idb: ReturnType<typeof createFakeIndexedDb>;
let page: ReturnType<typeof createPageStorageApi>;
let other: FakeBrowserStorage;

const REPAIR_PASSCODE = '123456';
const TEST_PHRASE = [...Array(11).fill('test'), 'junk'].join(' ');

async function encryptSecrets(secrets: Record<string, string>) {
  const records = new Map<StorageKey, string>();
  const enclave = await import('../enclave/enclave');
  await enclave.setupStorage(createMemoryStorage(records));

  await enclave.setupAuth('passcode', REPAIR_PASSCODE);
  for (const [id, secret] of Object.entries(secrets)) {
    const { token } = await enclave.authorizeOrThrow('passcode', false, REPAIR_PASSCODE);
    await enclave.importSecret(id, secret, token);
  }

  return Object.fromEntries(records);
}

async function launch(browser: Databases = {}) {
  shellStorage?.closeWalletStorage();
  idb = createFakeIndexedDb(browser);
  Object.defineProperty(window, 'indexedDB', { value: idb.indexedDB, configurable: true });

  jest.resetModules();
  shellStorage = await import('../electron/walletStorage');
  (await import('../electron/walletStorageIpc')).setupWalletStorageHandlers();
}

async function startPage() {
  return (await import('./electronWalletStartup')).startElectronWalletStorage();
}

async function getCopies() {
  return import('./electronWalletCopies');
}

async function getSdkStorage() {
  return (await import('../api/storages/electron')).default;
}

function useOlderShell() {
  window.electron = {
    ...page,
    readWalletForCleanup: undefined,
    beginOwnWalletCleanup: undefined,
    endOwnWalletCleanup: undefined,
    readOtherProfileStorage: undefined,
    clearOtherProfileWalletCopy: undefined,
  };
}

function fillOther(databases: Databases, local: Record<string, string> = {}) {
  other = { idb: createFakeIndexedDb(databases), localStorage: new Map(Object.entries(local)) };
}

function writeFile(changes: Parameters<ShellStorage['writeWalletStorage']>[0]) {
  shellStorage.openWalletStorage();
  shellStorage.writeWalletStorage(changes);
}

function readFile(area: 'sdk' | 'enclave' | 'local', keys?: string[]) {
  shellStorage.openWalletStorage();
  return shellStorage.readWalletStorage(area, keys);
}

function readOutcome() {
  const { [OUTCOME_KEY]: record } = readFile('local', [OUTCOME_KEY]);
  return record ? JSON.parse(record).outcome : undefined;
}

function encodeValues(values: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]));
}

function buildCache(title: string, authTypes: string[] = ['passcode']) {
  return JSON.stringify({
    stateVersion: 68,
    currentAccountId: '0-mainnet',
    accounts: { byId: { '0-mainnet': { type: 'mnemonic', title, byChain: { ton: { address: TON.address } } } } },
    byAccountId: { '0-mainnet': {} },
    authTypes,
  });
}

function readCache() {
  return JSON.parse(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)!);
}

beforeEach(() => {
  mockUserData = fs.mkdtempSync(join(tmpdir(), 'mtw-wallet-copies-'));
  const fakeWindow = createFakeWindow();
  fakeWindow.mainFrame.url = EMBEDDED_URL;
  mockWindow = fakeWindow.window;
  fillOther({});
  mockReaders = createFakeReaderWindows((origin) => {
    if (origin !== HOSTED_ORIGIN) throw new Error(`Unexpected profile ${origin}`);
    return other;
  });
  page = createPageStorageApi(mockHandlers, fakeWindow.window.webContents, fakeWindow.mainFrame);
  window.electron = { ...page, restoreStorage: jest.fn(() => Promise.resolve()) };
  localStorage.clear();
});

afterEach(() => {
  shellStorage.closeWalletStorage();
  window.electron = undefined;
  fs.rmSync(mockUserData, { recursive: true, force: true });
});

describe('a wallet stuck without its Enclave', () => {
  it('repairs from this profile even when an earlier start found nothing in the other one', async () => {
    await launch(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues(SDK), local: { [OUTCOME_KEY]: '{"outcome":"none"}' } } });
    localStorage.setItem('enclave:passcodeFailures', FAILURES);

    expect(await startPage()).toEqual({ notices: {} });

    expect(readFile('enclave')).toEqual(encodeValues(ENCLAVE));
    expect(readFile('local', ['enclave:passcodeFailures'])).toEqual({ 'enclave:passcodeFailures': `"${FAILURES}"` });
    await (await getCopies()).cleanUpWalletCopies();
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual({});
    expect(mockReaders.windows).toHaveLength(0);
  });

  it.each([
    ['releases the matching secret', '11'.repeat(32), {
      ethereum: { address: '0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A', index: 0 },
    }, true],
    ['refuses a different wallet under the same ID', '11'.repeat(32), {
      ethereum: { address: '0x1563915e194D8CfBA1943570603F7606A3115508', index: 0 },
    }, false],
    ['releases a TRON wallet whose stored public key has the 0x prefix of older versions', TEST_PHRASE, {
      tron: {
        address: 'TWer2Ygk5TEheHp3TPuYeqxmB6SsGZmaL6',
        // eslint-disable-next-line @stylistic/max-len
        publicKey: '0x040738c1aa72b07ff1a894198374a34c760913db0e6a5679d48477873b8f1fa865a5923ae7346c3c717579006f9f853adcb7bb5563022775591895253a0457f0df',
        index: 0,
      },
    }, true],
    ['refuses a TRON wallet with another public key', TEST_PHRASE, {
      tron: { address: 'TWer2Ygk5TEheHp3TPuYeqxmB6SsGZmaL6', publicKey: `0x04${'11'.repeat(64)}`, index: 0 },
    }, false],
  ] as const)('on the first unlock after a repair, %s', async (_, secret, byChain, matches) => {
    const id = '0-mainnet';
    const enclave = await encryptSecrets({ [id]: secret });

    const account = { type: 'bip39', byChain };
    const sdk = { ...SDK, accounts: { [id]: account } };
    const stale = JSON.parse(buildCache('Previous wallet'));
    stale.accounts.byId[id].isRecoveryRequired = true;
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(stale));

    await launch({ [SDK_DB]: { keyval: sdk }, [ENCLAVE_DB]: { enclave } });
    writeFile({ set: { sdk: encodeValues(sdk) } });
    expect(await startPage()).toEqual({ notices: {} });
    expect(readCache().accounts.byId[id].isRecoveryRequired).toBe(true);

    const { getGlobal, setGlobal } = await import('../global');
    setGlobal({ ...getGlobal(), accounts: readCache().accounts });
    const reopened = await import('../enclave/enclave');
    const { token } = await reopened.authorizeOrThrow('passcode', false, REPAIR_PASSCODE);
    expect(getGlobal().accounts!.byId[id].isRecoveryRequired).toBe(matches ? undefined : true);

    const exported = reopened.exportSecret(id, token);
    if (matches) {
      expect(await exported === secret).toBe(true);
      await expect(reopened.exportSecret(id, token)).rejects.toMatchObject({ code: 'session_expired' });
      expect(readCache().accounts.byId[id].isRecoveryRequired).toBeUndefined();
      expect(readFile('local', ['pendingWalletRepair'])).toEqual({});
    } else {
      await expect(exported.then(Boolean)).rejects.toMatchObject({ code: 'secret_missing' });
      expect(readCache().accounts.byId[id].isRecoveryRequired).toBe(true);
      expect(readFile('local', ['pendingWalletRepair'])).toHaveProperty('pendingWalletRepair');
    }
  });

  it('unlocks only accounts that match on every chain and retries an interrupted check', async () => {
    const wallet = {
      address: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      derivation: { path: `m/44'/60'/0'/0/{index}`, index: 1 },
      index: 0,
    };
    const otherWallet = { ...wallet, address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' };
    const accounts = {
      '0-mainnet': { type: 'bip39', byChain: { ethereum: wallet } },
      '1-mainnet': { type: 'bip39', byChain: { ethereum: wallet, polygon: otherWallet } },
    };
    const sdk = { ...SDK, accounts };
    const enclave = await encryptSecrets({ '0-mainnet': TEST_PHRASE, '1-mainnet': TEST_PHRASE });
    await launch({ [SDK_DB]: { keyval: sdk }, [ENCLAVE_DB]: { enclave } });
    writeFile({ set: { sdk: encodeValues(sdk) } });
    expect(await startPage()).toEqual({ notices: {} });

    const reopened = await import('../enclave/enclave');
    const read = page.readWalletStorage.getMockImplementation()!;
    page.readWalletStorage.mockImplementation((area, keys) => (
      area === 'enclave' && keys?.includes('encryptedSecret#1-mainnet')
        ? Promise.reject(new Error('Read interrupted'))
        : read(area, keys)
    ));

    const first = await reopened.authorizeOrThrow('passcode', false, REPAIR_PASSCODE);
    await expect(reopened.exportSecret('0-mainnet', first.token).then(Boolean)).rejects
      .toMatchObject({ code: 'secret_missing' });
    expect(readCache().accounts.byId['0-mainnet'].isRecoveryRequired).toBe(true);

    page.readWalletStorage.mockImplementation(read);
    window.electron!.writeWalletStorage = (changes) => (
      changes.set?.local && 'pendingWalletRepair' in changes.set.local
        ? Promise.reject(DISK_FULL)
        : page.writeWalletStorage(changes)
    );
    const verified = await reopened.authorizeOrThrow('passcode', false, REPAIR_PASSCODE);
    expect(await reopened.exportSecret('0-mainnet', verified.token).then(Boolean)).toBe(true);
    expect(readCache().accounts.byId['1-mainnet'].isRecoveryRequired).toBe(true);

    window.electron!.writeWalletStorage = page.writeWalletStorage;
    await launch();
    expect(await startPage()).toEqual({ notices: {} });
    expect(readCache().accounts.byId['0-mainnet'].isRecoveryRequired).toBe(true);

    const restarted = await import('../enclave/enclave');
    const { token } = await restarted.authorizeOrThrow('passcode', false, REPAIR_PASSCODE, 2);
    expect(await restarted.exportSecret('0-mainnet', token) === TEST_PHRASE).toBe(true);
    await expect(restarted.exportSecret('1-mainnet', token).then(Boolean)).rejects
      .toMatchObject({ code: 'secret_missing' });
    expect(readCache().accounts.byId['0-mainnet'].isRecoveryRequired).toBeUndefined();
    expect(readCache().accounts.byId['1-mainnet'].isRecoveryRequired).toBe(true);
    expect(Object.keys(JSON.parse(readFile('local').pendingWalletRepair))).toEqual(['encryptedSecret#1-mainnet']);
  });

  describe('and the storage migration that needs the secrets', () => {
    const ID = '0-mainnet';
    const ETHEREUM = {
      address: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      derivation: { path: `m/44'/60'/0'/0/{index}`, index: 1 },
      index: 0,
    };
    const FOREIGN_ETHEREUM = { ...ETHEREUM, address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' };

    async function startRepaired(wallet: typeof ETHEREUM, stateVersion: number) {
      const sdk = { ...SDK, stateVersion, accounts: { [ID]: { type: 'bip39', byChain: { ethereum: wallet } } } };
      const enclave = await encryptSecrets({ [ID]: TEST_PHRASE });
      const cache = JSON.parse(buildCache('Mine'));
      cache.settings = { isAppLockEnabled: false };
      localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(cache));

      await launch({ [SDK_DB]: { keyval: sdk }, [ENCLAVE_DB]: { enclave } });
      writeFile({ set: { sdk: encodeValues(sdk) } });
      expect(await startPage()).toEqual({ notices: {} });
    }

    async function restart() {
      const { isManualLockActive, ...cache } = readCache();
      localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(cache));
      await launch();
      expect(await startPage()).toEqual({ notices: {} });
    }

    async function unlock() {
      const enclave = await import('../enclave/enclave');
      const { token } = await enclave.authorizeOrThrow('passcode', false, REPAIR_PASSCODE);

      return token;
    }

    async function migrate(token: string) {
      const { callApiWithThrow } = await import('../api');
      (await import('../api/methods/auth')).initAuth(jest.fn());
      expect(await callApiWithThrow('runSecretMigrations', token)).toBeUndefined();
    }

    function readStoredChains() {
      return Object.keys(JSON.parse(readFile('sdk').accounts)[ID].byChain);
    }

    function interruptSecretReads() {
      const read = page.readWalletStorage.getMockImplementation()!;
      page.readWalletStorage.mockImplementation((area, keys) => (
        area === 'enclave' && keys?.includes(`encryptedSecret#${ID}`)
          ? Promise.reject(new Error('Read interrupted'))
          : read(area, keys)
      ));

      return () => page.readWalletStorage.mockImplementation(read);
    }

    it('adds no addresses of a secret that belongs to another wallet, and asks for the password once', async () => {
      await startRepaired(FOREIGN_ETHEREUM, 23);
      expect(readCache()).toMatchObject({ isManualLockActive: true, settings: { isAppLockEnabled: false } });

      await migrate(await unlock());

      expect(readStoredChains()).toEqual(['ethereum']);
      expect(readFile('sdk').stateVersion).toBe('24');

      await restart();

      expect(readCache().isManualLockActive).toBeUndefined();
      expect(readCache().accounts.byId[ID].isRecoveryRequired).toBe(true);
    });

    it('asks for the password again after an interrupted check, then adds the missing chains', async () => {
      await startRepaired(ETHEREUM, 23);
      const resumeReads = interruptSecretReads();
      await migrate(await unlock());
      expect(readStoredChains()).toEqual(['ethereum']);
      expect(readFile('sdk').stateVersion).toBe('24');

      resumeReads();
      await restart();
      expect(readCache().isManualLockActive).toBe(true);

      const token = await unlock();
      const { getGlobal } = await import('../global');
      expect(getGlobal().apiStateVersion).toBe(23);
      await migrate(token);

      expect(readStoredChains().length).toBeGreaterThan(1);
      expect(JSON.parse(readFile('sdk').accounts)[ID].byChain.ethereum).toEqual(ETHEREUM);
      expect(readFile('sdk').stateVersion).toBe('24');

      await restart();
      expect(readCache().isManualLockActive).toBeUndefined();
    });

    it('adds the missing chains to a wallet repaired after the migration had ended', async () => {
      await startRepaired(ETHEREUM, 24);

      const token = await unlock();
      expect(readFile('sdk').stateVersion).toBe('23');
      await migrate(token);

      expect(readStoredChains().length).toBeGreaterThan(1);
      expect(readFile('sdk').stateVersion).toBe('24');
    });
  });

  it('keeps the recovery warning until the local repair is checked at unlock', async () => {
    await launch(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues(SDK) } });
    fillOther({ ...WALLET_PROFILE, [ENCLAVE_DB]: { enclave: OTHER_ENCLAVE } });
    const cache = JSON.parse(buildCache('Mine', []));
    cache.accounts.byId['0-mainnet'].isRecoveryRequired = true;
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(cache));

    await startPage();

    expect(readFile('enclave')).toEqual(encodeValues(ENCLAVE));
    expect(readCache().accounts.byId['0-mainnet'].isRecoveryRequired).toBe(true);
    expect(mockReaders.windows).toHaveLength(0);
  });

  it.each([
    ['restores access to the repaired secret', false],
    ['keeps the warning for a replacement secret under the same ID', true],
  ] as const)('%s after a restart during verification', async (_, replace) => {
    const id = '0-mainnet';
    const { address, publicKey, mnemonic } = TON_MNEMONIC_VECTORS[0];
    const account = { type: 'ton', byChain: { ton: { address, publicKey, version: 'v4R2', index: 0 } } };
    const sdk = { ...SDK, accounts: { [id]: account } };
    const enclave = await encryptSecrets({ [id]: mnemonic });
    const profile = { [SDK_DB]: { keyval: sdk }, [ENCLAVE_DB]: { enclave } };
    await launch(profile);
    writeFile({ set: { sdk: encodeValues(sdk) } });

    const read = page.readWalletStorage.getMockImplementation()!;
    page.readWalletStorage.mockImplementation((area, keys) => (
      area === 'enclave' && keys?.includes('encryptedSecret#0-mainnet')
        ? Promise.reject(new Error('Read interrupted'))
        : read(area, keys)
    ));

    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });
    expect(readFile('enclave')).toEqual(encodeValues(enclave));

    page.readWalletStorage.mockImplementation(read);
    if (replace) writeFile({ set: { enclave: encodeValues({ 'encryptedSecret#0-mainnet': CIPHERTEXT }) } });
    await launch(profile);
    expect(await startPage()).toEqual({ notices: {} });
    expect(readCache().accounts.byId[id].isRecoveryRequired).toBe(true);

    const reopened = await import('../enclave/enclave');
    const { token } = await reopened.authorizeOrThrow('passcode', false, REPAIR_PASSCODE);
    expect(readCache().accounts.byId[id].isRecoveryRequired).toBe(replace ? true : undefined);
    if (replace) {
      await expect(reopened.exportSecret(id, token).then(Boolean)).rejects.toMatchObject({ code: 'secret_missing' });
    } else {
      expect(await reopened.exportSecret(id, token) === mnemonic).toBe(true);
      expect(readFile('local', ['pendingWalletRepair'])).toEqual({});
    }
  });

  it('retries the unreadable profile before committing to a partial repair', async () => {
    await launch(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues(TWO_ACCOUNT_SDK) } });
    fillOther(TWO_ACCOUNT_PROFILE, { 'mtw-idb-engine': '150' });

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();
    expect(readFile('enclave')).toEqual({});

    other.localStorage.delete('mtw-idb-engine');
    await launch(WALLET_PROFILE);
    await startPage();
    expect(readFile('enclave')).toEqual(encodeValues(TWO_ACCOUNT_ENCLAVE));
  });

  it.each([
    ['all keys', TWO_ACCOUNT_SDK.accounts],
    ['a strict superset of matching keys', {
      ...TWO_ACCOUNT_SDK.accounts,
      '2-mainnet': { type: 'bip39', byChain: { ton: { address: 'third-address' } } },
    }],
  ] as const)('chooses the other Enclave with %s over a partial copy here', async (_, accounts) => {
    await launch(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues({ ...SDK, accounts }) } });
    fillOther(TWO_ACCOUNT_PROFILE, { 'enclave:passcodeFailures': FAILURES });

    expect(await startPage()).toEqual({ notices: {} });
    await (await getCopies()).cleanUpWalletCopies();
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);

    await launch(WALLET_PROFILE);
    expect(await startPage()).toEqual({ notices: {} });
    expect(readFile('enclave')).toEqual(encodeValues(TWO_ACCOUNT_ENCLAVE));
    expect(readFile('local', ['enclave:passcodeFailures'])).toEqual({ 'enclave:passcodeFailures': `"${FAILURES}"` });
  });

  it('falls back to the other profile when the same ID here belongs to another wallet', async () => {
    const accounts = { '0-mainnet': OTHER_ACCOUNT };
    await launch({
      [SDK_DB]: { keyval: { ...SDK, accounts } },
      [ENCLAVE_DB]: { enclave: OTHER_ENCLAVE },
    });
    writeFile({ set: { sdk: encodeValues(SDK) } });
    fillOther(WALLET_PROFILE);

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(readFile('enclave')).toEqual(encodeValues(ENCLAVE));
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(OTHER_ENCLAVE);
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual({});
  });

  it('opens with the keys the other profile keeps, and the copy there is removed', async () => {
    await launch(STUCK_PROFILE);
    fillOther(WALLET_PROFILE, { 'enclave:passcodeFailures': FAILURES });
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, buildCache('Mine'));

    expect(await startPage()).toEqual({ notices: {} });

    expect(readFile('enclave')).toEqual(encodeValues(ENCLAVE));
    expect(readFile('local', ['enclave:passcodeFailures'])).toEqual({ 'enclave:passcodeFailures': `"${FAILURES}"` });
    expect(readCache().authTypes).toEqual(['passcode']);
    const enclave = await import('../enclave/enclave');
    expect(await enclave.isAuthProvisioned('passcode')).toBe(true);
    expect(await enclave.getSecretFingerprint('0-mainnet')).toEqual(expect.any(String));

    await (await getCopies()).cleanUpWalletCopies();

    expect(other.idb.read(SDK_DB, 'keyval')).toEqual({});
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual({});
    expect(readOutcome()).toBe('cleared');
    expect(mockReaders.windows).toHaveLength(2);
  });

  it('takes the keys of the matching accounts only, and keeps a copy that holds another wallet too', async () => {
    await launch(STUCK_PROFILE);
    const otherEnclave = { ...ENCLAVE, 'encryptedSecret#1-mainnet': CIPHERTEXT };
    fillOther({
      [SDK_DB]: { keyval: { ...SDK, accounts: { ...ACCOUNTS, '1-mainnet': OTHER_ACCOUNT } } },
      [ENCLAVE_DB]: { enclave: otherEnclave },
    });

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(readFile('enclave')).toEqual(encodeValues(ENCLAVE));
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(otherEnclave);
    expect(readOutcome()).toBe('kept');
  });

  it('writes nothing when no account of the copy matches, and keeps the copy', async () => {
    await launch(STUCK_PROFILE);
    fillOther({
      [SDK_DB]: { keyval: { ...SDK, accounts: { '0-mainnet': OTHER_ACCOUNT } } },
      [ENCLAVE_DB]: { enclave: ENCLAVE },
    });
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, buildCache('Mine'));

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(readFile('enclave')).toEqual({});
    expect(readCache().authTypes).toEqual([]);
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(readOutcome()).toBe('kept');
  });

  it('leaves a wallet with an Enclave record of its own as it is', async () => {
    await launch({ ...STUCK_PROFILE, [ENCLAVE_DB]: { enclave: UNLOCK } });
    fillOther(WALLET_PROFILE);

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(readFile('enclave')).toEqual(encodeValues(UNLOCK));
    expect(mockReaders.windows).toHaveLength(0);
  });

  it('repairs the wallet although an earlier start kept the copy', async () => {
    await launch(STUCK_PROFILE);
    writeFile({ set: { local: { [OUTCOME_KEY]: JSON.stringify({ outcome: 'kept' }) } } });
    fillOther(WALLET_PROFILE);

    await startPage();

    expect(readFile('enclave')).toEqual(encodeValues(ENCLAVE));
  });

  it.each(['own', 'other'])('leaves a later format in the %s profile out of repair', async (source) => {
    const newer = { [SDK_DB]: { keyval: { ...SDK, stateVersion: 99 } }, [ENCLAVE_DB]: { enclave: ENCLAVE } };
    await launch(source === 'own' ? newer : STUCK_PROFILE);
    if (source === 'own') {
      writeFile({ set: { sdk: encodeValues(SDK) } });
    } else {
      fillOther(newer);
    }

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(readFile('enclave')).toEqual({});
    const sourceDb = source === 'own' ? idb : other.idb;
    expect(sourceDb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    if (source === 'other') expect(readOutcome()).toBeUndefined();
  });
});

describe('failures', () => {
  it('starts as before when the other profile cannot be read, and reads it at the next start', async () => {
    await launch(STUCK_PROFILE);
    fillOther(WALLET_PROFILE, { 'mtw-idb-engine': '150' });

    expect(await startPage()).toEqual({ notices: {} });
    await (await getCopies()).cleanUpWalletCopies();

    expect(readFile('enclave')).toEqual({});
    expect(readOutcome()).toBeUndefined();
    expect(mockReaders.windows).toHaveLength(1);

    other.localStorage.delete('mtw-idb-engine');
    await launch({});
    await startPage();

    expect(readFile('enclave')).toEqual(encodeValues(ENCLAVE));
  });

  it('takes nothing from a copy whose Enclave JSON cannot carry, and keeps it', async () => {
    await launch(STUCK_PROFILE);
    const otherEnclave = { ...ENCLAVE, 'PasscodeAuth:salt': new Uint8Array([1]) };
    fillOther({ [SDK_DB]: { keyval: SDK }, [ENCLAVE_DB]: { enclave: otherEnclave } });

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(readFile('enclave')).toEqual({});
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(otherEnclave);
    expect(readOutcome()).toBe('kept');
  });

  it('keeps the stuck wallet and names the full disk when the repair is not saved', async () => {
    await launch({});
    writeFile({
      set: {
        sdk: encodeValues(SDK),
        local: { 'migration:embedded': JSON.stringify({ state: 'done' }) },
      },
    });
    fillOther(WALLET_PROFILE);
    page.writeWalletStorage.mockRejectedValueOnce(DISK_FULL);

    expect(await startPage()).toEqual({ notices: { repairError: '$wallet_storage_full' } });
    await (await getCopies()).cleanUpWalletCopies();

    expect(readFile('enclave')).toEqual({});
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(readOutcome()).toBe('kept');
  });

  it('removes at the next start a copy that a quit left after the repair', async () => {
    await launch(STUCK_PROFILE);
    fillOther(WALLET_PROFILE);
    page.clearOtherProfileWalletCopy.mockRejectedValueOnce(new Error('The app quit'));

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(readOutcome()).toBeUndefined();

    await launch({});
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual({});
    expect(readOutcome()).toBe('cleared');
  });

  it('keeps a copy that changed after it was read, and reads it at the next start', async () => {
    await launch(WALLET_PROFILE);
    fillOther(WALLET_PROFILE);
    const clear = page.clearOtherProfileWalletCopy.getMockImplementation()!;
    page.clearOtherProfileWalletCopy.mockImplementationOnce((...args) => {
      other.idb.databases.get(ENCLAVE_DB)!.get('enclave')!.set('encryptedSecret#3-mainnet', CIPHERTEXT);
      return clear(...args);
    });

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(Object.keys(other.idb.read(ENCLAVE_DB, 'enclave'))).toContain('encryptedSecret#3-mainnet');
    expect(readOutcome()).toBeUndefined();

    await launch({});
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(mockReaders.windows.length).toBeGreaterThan(2);
  });
});

describe('copies of a wallet the file holds', () => {
  it('reads the other profile after the app renders', async () => {
    await launch(WALLET_PROFILE);
    fillOther(WALLET_PROFILE);

    await startPage();
    expect(mockReaders.windows).toHaveLength(0);

    (await import('./renderPromise')).resolveRender();
    await waitForCondition(() => !Object.keys(other.idb.read(ENCLAVE_DB, 'enclave')).length);
  });

  it('reads an empty other profile once', async () => {
    await launch(WALLET_PROFILE);

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(readOutcome()).toBe('none');
    expect(mockReaders.windows).toHaveLength(1);

    await launch({});
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(mockReaders.windows).toHaveLength(1);
  });

  it('keeps a copy with another wallet, and does not read it again at the next start', async () => {
    await launch(WALLET_PROFILE);
    const otherProfile = { [SDK_DB]: { keyval: { ...SDK, accounts: { '0-mainnet': OTHER_ACCOUNT } } } };
    fillOther(otherProfile);

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(other.idb.read(SDK_DB, 'keyval')).toEqual(otherProfile[SDK_DB].keyval);
    expect(readOutcome()).toBe('kept');

    await launch({});
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(mockReaders.windows).toHaveLength(1);
  });

  it('removes the copy this profile kept at its first start once the file holds it', async () => {
    await launch(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    localStorage.setItem('enclave:passcodeFailures', FAILURES);

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(idb.read(SDK_DB, 'keyval')).toEqual({});
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual({});
    expect(localStorage.getItem('enclave:passcodeFailures')).toBeNull();
    const { 'migration:embedded': record } = readFile('local', ['migration:embedded']);
    expect(JSON.parse(record)).toMatchObject({ state: 'done' });
  });

  it('keeps the copy of this profile that holds another wallet', async () => {
    const ownProfile = { [SDK_DB]: { keyval: { ...SDK, accounts: { '0-mainnet': OTHER_ACCOUNT } } } };
    await launch(ownProfile);
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(idb.read(SDK_DB, 'keyval')).toEqual(ownProfile[SDK_DB].keyval);
    const { 'migration:embedded': record } = readFile('local', ['migration:embedded']);
    expect(JSON.parse(record)).toMatchObject({ state: 'copyLeft' });
  });

  it.each(['other', 'local'] as const)(
    'keeps the copy of the %s profile with the only deposit and operation records, at the exit too',
    async (source) => {
      const copy = { ...WALLET_PROFILE, [SDK_DB]: { keyval: RECORDS_SDK } };
      await launch(source === 'local' ? copy : WALLET_PROFILE);
      if (source === 'other') fillOther(copy);
      writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });

      await startPage();
      const copies = await getCopies();
      await copies.cleanUpWalletCopies();

      const sourceDb = source === 'local' ? idb : other.idb;
      expect(sourceDb.read(SDK_DB, 'keyval')).toEqual(RECORDS_SDK);
      expect(sourceDb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);

      await copies.cleanUpWalletCopiesBeforeExit();

      expect(sourceDb.read(SDK_DB, 'keyval')).toEqual(RECORDS_SDK);
      expect(sourceDb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    },
  );

  it.each([true, false])('tracks operation records left without accounts when the file has a wallet: %s', async (
    hasWallet,
  ) => {
    await launch({ [SDK_DB]: { keyval: RECORDS } });
    writeFile({ set: { sdk: encodeValues(hasWallet ? SDK : { clientId: 'file' }) } });

    expect(await startPage()).toEqual({ notices: {} });
    await (await getCopies()).cleanUpWalletCopies();

    expect(JSON.parse(readFile('local', ['migration:embedded'])['migration:embedded'])).toMatchObject({
      state: 'copyLeft',
    });
    expect(idb.read(SDK_DB, 'keyval')).toEqual(RECORDS);
  });

  it.each(['local', 'other'])('imports all SDK keys from the %s wallet and keeps saved operations', async (source) => {
    const key = '__proto__';
    const copy = { ...WALLET_PROFILE, [SDK_DB]: { keyval: { ...RECORDS_SDK, [key]: 'saved' } } };
    const previous = { previous: { id: 'previous' } };
    const stored = {
      ...PAYMENTS,
      ...Object.fromEntries(addonKeys.map((key) => [key, previous])),
      longOperations: previous,
    };
    await launch(source === 'local' ? copy : {});
    if (source === 'other') fillOther(copy);
    writeFile({ set: { sdk: encodeValues(stored) } });

    expect(await startPage()).toEqual({ notices: {} });

    if (source === 'other') {
      const copies = await getCopies();
      expect(await copies.findSavedWallet()).toBe(true);
      const reportReloadError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      await copies.openSavedWallet();
      reportReloadError.mockRestore();
    }

    const sdk = readFile('sdk');
    expect(sdk[key]).toBe('"saved"');
    expect(readFile('sdk', Object.keys(PAYMENTS))).toEqual(encodeValues(PAYMENTS));
    for (const [key, records] of Object.entries(RECORDS)) {
      expect(JSON.parse(sdk[key])).toEqual({ ...previous, ...records });
    }
  });

  it.each(['local', 'other'])('keeps the %s wallet when an operation cannot move as JSON', async (source) => {
    const data = { ...SDK, longOperations: { operation: { amount: 1n } } };
    const copy = { ...WALLET_PROFILE, [SDK_DB]: { keyval: data } };
    await launch(source === 'local' ? copy : {});
    if (source === 'other') fillOther(copy);

    expect(await startPage()).toEqual({ notices: {} });
    if (source === 'other') expect(await (await getCopies()).findSavedWallet()).toBe(false);

    const profile = source === 'local' ? idb : other.idb;
    expect(profile.read(SDK_DB, 'keyval')).toEqual(data);
    expect(profile.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(readFile('sdk')).toEqual({});
  });

  it.each([...addonKeys, ...Object.keys(PAYMENTS)])('refuses to import conflicting payments in %s', async (key) => {
    const saved = { [key]: PAYMENTS[key] ?? { owner: { quoteId: 'quote', state: 'not_sent' } } };
    const incoming = { [key]: key === RECEIPT_KEY ? [] : { owner: { quoteId: 'quote', state: 'submitted' } } };
    await launch({ ...WALLET_PROFILE, [SDK_DB]: { keyval: { ...SDK, ...incoming } } });
    writeFile({ set: { sdk: encodeValues(saved) } });

    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });
    expect(readFile('sdk')).toEqual(encodeValues(saved));
    expect(readFile('enclave')).toEqual({});
    expect(idb.read(SDK_DB, 'keyval')).toEqual({ ...SDK, ...incoming });
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });

  it('keeps both versions of a conflicting operation after import and cleanup', async () => {
    const current = { operation: { id: 'operation', secretHash: 'different' } };
    await launch({ ...WALLET_PROFILE, [SDK_DB]: { keyval: RECORDS_SDK } });
    writeFile({ set: { sdk: encodeValues({ longOperations: current }) } });

    expect(await startPage()).toEqual({ notices: {} });
    await (await getCopies()).cleanUpWalletCopies();

    expect(JSON.parse(readFile('sdk').longOperations)).toEqual(current);
    expect(idb.read(SDK_DB, 'keyval').longOperations).toEqual(RECORDS.longOperations);
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });

  it('rechecks the other profile with only operations and removes it once all of them are in the file', async () => {
    await launch({});
    fillOther({ [SDK_DB]: { keyval: RECORDS } });
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(other.idb.read(SDK_DB, 'keyval')).toEqual(RECORDS);

    writeFile({ set: { sdk: encodeValues(RECORDS) } });
    await launch({});
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(other.idb.read(SDK_DB, 'keyval')).toEqual({});
    expect(readOutcome()).toBe('cleared');
  });

  it('checks individual payments and receipts before clearing the other profile', async () => {
    const source = { ...SDK, ...PAYMENTS };
    await launch({});
    fillOther({ ...WALLET_PROFILE, [SDK_DB]: { keyval: source } });
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    const copies = await getCopies();

    await copies.cleanUpWalletCopies();
    expect(other.idb.read(SDK_DB, 'keyval')).toEqual(source);

    await page.writeWalletStorage({ set: { sdk: encodeValues(PAYMENTS) } });
    await copies.cleanUpWalletCopiesBeforeExit();
    expect(other.idb.read(SDK_DB, 'keyval')).toEqual({});
  });

  it.each(Object.keys(PAYMENTS))('only clears a copy when the file still holds %s', async (key) => {
    const payment = { [key]: PAYMENTS[key] };
    const source = { ...SDK, ...payment };
    await launch({ ...WALLET_PROFILE, [SDK_DB]: { keyval: source } });
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    const copies = await getCopies();

    await copies.cleanUpWalletCopies();
    expect(idb.read(SDK_DB, 'keyval')).toEqual(source);

    await page.writeWalletStorage({ set: { sdk: encodeValues(payment) } });
    window.electron!.flushStorage = jest.fn().mockImplementationOnce(() => (
      page.writeWalletStorage({ set: { sdk: { [key]: null } } }) // eslint-disable-line no-null/no-null
    ));
    await copies.cleanUpWalletCopiesBeforeExit();
    expect(readFile('sdk', [key])).toEqual({});
    expect(idb.read(SDK_DB, 'keyval')).toEqual(source);

    await page.writeWalletStorage({ set: { sdk: encodeValues(payment) } });
    await copies.cleanUpWalletCopiesBeforeExit();
    expect(idb.read(SDK_DB, 'keyval')).toEqual({});
  });

  it('removes a copy whose deposit and operation records the file holds', async () => {
    await launch(WALLET_PROFILE);
    fillOther({ ...WALLET_PROFILE, [SDK_DB]: { keyval: RECORDS_SDK } });
    writeFile({ set: {
      sdk: encodeValues({ ...RECORDS_SDK, longOperations: { ...RECORDS.longOperations, later: { id: 'later' } } }),
      enclave: encodeValues(ENCLAVE),
    } });

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(other.idb.read(SDK_DB, 'keyval')).toEqual({});
    expect(readOutcome()).toBe('cleared');
  });
});

describe('a file that changes while its copy is compared', () => {
  const accounts = { '0-mainnet': OTHER_ACCOUNT };

  it.each<[string, Record<string, Record<string, unknown>>]>([
    ['the account list', { sdk: { accounts } }],
    ['an Enclave record', { enclave: { 'encryptedMasterKey:auth-passcode': 'wrapped again' } }],
    ...addonKeys.map((key): [string, { sdk: Record<string, unknown> }] => [key, { sdk: { [key]: {} } }]),
    ['an operation record', { sdk: { longOperations: {} } }],
  ])('keeps the copy when %s of the file changes while the other profile is read', async (_, changes) => {
    await launch({});
    fillOther({ ...WALLET_PROFILE, [SDK_DB]: { keyval: RECORDS_SDK } });
    writeFile({ set: { sdk: encodeValues(RECORDS_SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    const read = page.readOtherProfileStorage.getMockImplementation()!;
    page.readOtherProfileStorage.mockImplementationOnce(async () => {
      const storage = await read();
      await page.writeWalletStorage({
        set: Object.fromEntries(Object.entries(changes).map(([area, values]) => [area, encodeValues(values)])),
      });

      return storage;
    });

    await (await getCopies()).cleanUpWalletCopies();

    expect(other.idb.read(SDK_DB, 'keyval')).toEqual(RECORDS_SDK);
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });

  it('keeps this copy when a wallet write overtakes the flush before clearing', async () => {
    await launch(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    window.electron!.flushStorage = () => page.writeWalletStorage({ set: { sdk: encodeValues({ accounts }) } });

    await (await getCopies()).cleanUpWalletCopies();

    expect(await (await getSdkStorage()).getItem('accounts')).toEqual(accounts);
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(idb.read(SDK_DB, 'keyval')).toEqual(SDK);
  });

  it('makes a wallet write wait for both stores of this profile to clear', async () => {
    await launch(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    const begin = page.beginOwnWalletCleanup.getMockImplementation()!;
    let storesAtWrite: Promise<unknown> | undefined;
    page.beginOwnWalletCleanup.mockImplementationOnce(async (revision) => {
      const hold = await begin(revision);
      storesAtWrite = page.writeWalletStorage({ set: { sdk: encodeValues({ accounts }) } }).then(() => (
        [idb.read(ENCLAVE_DB, 'enclave'), idb.read(SDK_DB, 'keyval')]
      ));

      return hold;
    });

    await (await getCopies()).cleanUpWalletCopies();

    expect(await storesAtWrite).toEqual([{}, {}]);
    expect(await (await getSdkStorage()).getItem('accounts')).toEqual(accounts);
  });

  it('lets writes resume and keeps this copy when the page outlives its write hold', async () => {
    await launch(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    const copies = await getCopies();
    const begin = page.beginOwnWalletCleanup.getMockImplementation()!;
    page.beginOwnWalletCleanup.mockImplementationOnce(async (revision) => {
      const hold = await begin(revision);
      await new Promise((resolve) => setTimeout(resolve, 20_000));
      return hold;
    });

    jest.useFakeTimers();
    try {
      const cleanup = copies.cleanUpWalletCopies();
      await jest.advanceTimersByTimeAsync(16_000);
      jest.setSystemTime(0);
      await page.writeWalletStorage({ set: { sdk: encodeValues({ accounts }) } });
      await jest.advanceTimersByTimeAsync(5_000);
      await cleanup;
    } finally {
      jest.useRealTimers();
    }

    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(idb.read(SDK_DB, 'keyval')).toEqual(SDK);
  });

  it('keeps the other copy when the file changes between comparison and the clear request', async () => {
    await launch(WALLET_PROFILE);
    fillOther(WALLET_PROFILE);
    await startPage();
    const clear = page.clearOtherProfileWalletCopy.getMockImplementation()!;
    page.clearOtherProfileWalletCopy.mockImplementationOnce(async (...args) => {
      await page.writeWalletStorage({ set: { sdk: encodeValues({ accounts }) } });
      return clear(...args);
    });

    await (await getCopies()).cleanUpWalletCopies();

    expect(await (await getSdkStorage()).getItem('accounts')).toEqual(accounts);
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(other.idb.read(SDK_DB, 'keyval')).toEqual(SDK);
    expect(readOutcome()).toBeUndefined();
  });

  it('keeps the copy when the accounts of the file change while the cleanup waits for the swap journal', async () => {
    const sdk = { ...SDK, layerzeroSwaps: { first: SIGNED_SWAP } };
    await launch({});
    fillOther({ ...WALLET_PROFILE, [SDK_DB]: { keyval: sdk } });
    writeFile({ set: { sdk: encodeValues(sdk), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    const { withSwapJournalLock } = await import('./walletStorageValues');
    const read = page.readOtherProfileStorage.getMockImplementation()!;
    const reading = read();
    page.readOtherProfileStorage.mockImplementationOnce(() => reading);
    const journalUpdate = withSwapJournalLock(async () => {
      await reading;
      await new Promise((resolve) => setTimeout(resolve, 50));
      await page.writeWalletStorage({ set: { sdk: encodeValues({ accounts }) } });
    });

    await (await getCopies()).cleanUpWalletCopies();
    await journalUpdate;

    expect(other.idb.read(SDK_DB, 'keyval')).toEqual(sdk);
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });
});

describe('LayerZero swaps in a wallet copy', () => {
  const saved = { first: { hash: 'file' } };
  const incoming = { second: { hash: 'copy' } };
  const profile = { ...WALLET_PROFILE, [SDK_DB]: { keyval: { ...SDK, layerzeroSwaps: incoming } } };

  it('preserves the swaps of the file when moving this profile and clears the verified copy', async () => {
    await launch(profile);
    writeFile({ set: { sdk: encodeValues({ layerzeroSwaps: saved }) } });

    expect(await startPage()).toEqual({ notices: {} });

    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({ ...saved, ...incoming });
    expect(idb.read(SDK_DB, 'keyval')).toEqual({});
  });

  it('preserves the swaps of the file when opening the other profile and clears only a duplicate', async () => {
    await launch({});
    fillOther(profile);
    writeFile({ set: { sdk: encodeValues({ layerzeroSwaps: saved }) } });
    await startPage();
    const copies = await getCopies();
    const reportReloadError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await copies.findSavedWallet()).toBe(true);
    await copies.openSavedWallet();
    reportReloadError.mockRestore();

    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({ ...saved, ...incoming });
    await launch({});
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();
    expect(other.idb.read(SDK_DB, 'keyval')).toEqual({});
  });

  it.each(['unreadable', 'malformed', 'invalid'])('blocks migration when the file journal is %s', async (failure) => {
    await launch(profile);
    const journal = failure === 'malformed' ? '{' : failure === 'invalid' ? '[]' : JSON.stringify(saved);
    writeFile({ set: { sdk: { layerzeroSwaps: journal } } });
    if (failure === 'unreadable') {
      const read = page.readWalletStorage.getMockImplementation()!;
      page.readWalletStorage.mockImplementation((area, keys) => (
        area === 'sdk' && (!keys || keys.includes('layerzeroSwaps'))
          ? Promise.reject(new Error('Read failed'))
          : read(area, keys)
      ));
    }

    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });
    expect(readFile('sdk')).toEqual({ layerzeroSwaps: journal });
    expect(idb.read(SDK_DB, 'keyval').layerzeroSwaps).toEqual(incoming);
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });

  it('does not open a stale browser journal when an operation cannot move as JSON', async () => {
    const sdk = { ...SDK, layerzeroSwaps: { first: EARLY_SWAP }, longOperations: { operation: { amount: 1n } } };
    await launch({ ...WALLET_PROFILE, [SDK_DB]: { keyval: sdk } });
    writeFile({ set: { sdk: encodeValues({ layerzeroSwaps: { first: SIGNED_SWAP } }) } });

    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });
    expect(idb.read(SDK_DB, 'keyval')).toEqual(sdk);
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({ first: SIGNED_SWAP });
  });

  it('does not open a stale browser journal when saving the conflict fails', async () => {
    await launch({ ...WALLET_PROFILE, [SDK_DB]: { keyval: { ...SDK, layerzeroSwaps: { first: EARLY_SWAP } } } });
    writeFile({ set: { sdk: encodeValues({ layerzeroSwaps: { first: SIGNED_SWAP } }) } });
    page.writeWalletStorage.mockRejectedValueOnce(DISK_FULL);

    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });
    expect(idb.read(SDK_DB, 'keyval').layerzeroSwaps).toEqual({ first: EARLY_SWAP });
    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({ first: SIGNED_SWAP });
  });

  it('blocks a swap that appears in the file after the other profile was kept', async () => {
    await launch(WALLET_PROFILE);
    const sdk = { ...TWO_ACCOUNT_SDK, layerzeroSwaps: { first: SIGNED_SWAP } };
    fillOther({ ...TWO_ACCOUNT_PROFILE, [SDK_DB]: { keyval: sdk } });
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();
    expect(readOutcome()).toBe('kept');

    await (await getSdkStorage()).setItem('layerzeroSwaps', { first: EARLY_SWAP });
    await launch({});
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(await (await getSdkStorage()).getItem('layerzeroSwaps')).toEqual({});
    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({
      first: { conflictingJournals: [EARLY_SWAP, SIGNED_SWAP] },
    });
    expect(other.idb.read(SDK_DB, 'keyval')).toEqual(sdk);
  });

  it('compares both journals once a local wallet opens, even if the previous wallet kept the other copy', async () => {
    const own = { ...SDK, layerzeroSwaps: { first: EARLY_SWAP } };
    const remote = { ...SDK, layerzeroSwaps: { first: SIGNED_SWAP } };
    await launch({ ...WALLET_PROFILE, [SDK_DB]: { keyval: own } });
    fillOther({ ...WALLET_PROFILE, [SDK_DB]: { keyval: remote } });
    writeFile({ set: {
      sdk: encodeValues({ ...SDK, accounts: { '0-mainnet': OTHER_ACCOUNT } }),
      enclave: encodeValues(OTHER_ENCLAVE),
    } });
    await startPage();
    const copies = await getCopies();
    await copies.cleanUpWalletCopies();
    expect(readOutcome()).toBe('kept');

    await copies.cleanUpWalletCopiesBeforeExit();
    writeFile({ clear: ['sdk', 'enclave'] });
    expect(await copies.findSavedWallet()).toBe(true);
    const reportReloadError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await copies.openSavedWallet();
    reportReloadError.mockRestore();

    await launch({});
    expect(await startPage()).toEqual({ notices: {} });
    await (await getCopies()).cleanUpWalletCopies();
    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({
      first: { conflictingJournals: [EARLY_SWAP, SIGNED_SWAP] },
    });
    expect(other.idb.read(SDK_DB, 'keyval')).toEqual(remote);
  });

  it('checks both profiles before the first SDK read of a signed swap without delaying launch', async () => {
    await launch({ ...WALLET_PROFILE, [SDK_DB]: { keyval: { ...SDK, layerzeroSwaps: { first: SIGNED_SWAP } } } });
    fillOther({ [SDK_DB]: { keyval: { layerzeroSwaps: { first: EARLY_SWAP } } } }, { 'mtw-idb-engine': '150' });

    expect(await startPage()).toEqual({ notices: {} });
    expect(mockReaders.windows).toHaveLength(0);
    expect(await (await getSdkStorage()).getItem('layerzeroSwaps')).toEqual({ first: SIGNED_SWAP });

    other.localStorage.delete('mtw-idb-engine');
    await launch({});
    expect(await startPage()).toEqual({ notices: {} });

    const storage = await getSdkStorage();
    expect(await storage.getItem('layerzeroSwaps')).toEqual({});
    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({
      first: { conflictingJournals: [SIGNED_SWAP, EARLY_SWAP] },
    });
  });

  it.each(['open', 'clear'])('keeps the file journal readable if this profile fails to %s', async (step) => {
    await launch(WALLET_PROFILE);
    writeFile({ set: {
      sdk: encodeValues({ ...SDK, layerzeroSwaps: { first: SIGNED_SWAP } }),
      enclave: encodeValues(ENCLAVE),
    } });
    if (step === 'open') idb.failOpen(SDK_DB);
    else idb.failNextClear(ENCLAVE_DB);

    expect(await startPage()).toEqual({ notices: {} });
    expect(await (await getSdkStorage()).getItem('layerzeroSwaps')).toEqual({ first: SIGNED_SWAP });
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });

  it('does not expose a signed swap if the file cannot save its conflict', async () => {
    await launch({ ...WALLET_PROFILE, [SDK_DB]: { keyval: { ...SDK, layerzeroSwaps: { first: SIGNED_SWAP } } } });
    fillOther({ [SDK_DB]: { keyval: { layerzeroSwaps: { first: EARLY_SWAP } } } });
    await startPage();
    page.writeWalletStorage.mockRejectedValueOnce(DISK_FULL);

    const storage = await getSdkStorage();
    await expect(storage.getItem('layerzeroSwaps')).rejects.toThrow();
    expect(other.idb.read(SDK_DB, 'keyval').layerzeroSwaps).toEqual({ first: EARLY_SWAP });

    expect(await storage.getItem('layerzeroSwaps')).toEqual({});
    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({
      first: { conflictingJournals: [SIGNED_SWAP, EARLY_SWAP] },
    });
  });

  it('keeps both versions of a conflicting swap after import and exit', async () => {
    const conflicting = { ...incoming, first: { hash: 'different' } };
    await launch({ ...profile, [SDK_DB]: { keyval: { ...SDK, layerzeroSwaps: conflicting } } });
    writeFile({ set: { sdk: encodeValues({ layerzeroSwaps: saved }) } });

    expect(await startPage()).toEqual({ notices: {} });
    await (await getCopies()).cleanUpWalletCopiesBeforeExit();

    expect(readFile('enclave')).toEqual(encodeValues(ENCLAVE));
    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({
      first: { conflictingJournals: [saved.first, conflicting.first] },
      ...incoming,
    });
    expect(idb.read(SDK_DB, 'keyval').layerzeroSwaps).toEqual(conflicting);
  });

  it.each([
    ['other', 'only a journal', {}],
    ['other', 'an extra wallet', TWO_ACCOUNT_SDK],
    ['local', 'only a journal', {}],
    ['local', 'an extra wallet', TWO_ACCOUNT_SDK],
  ] as const)('blocks a matching swap when the %s profile holds %s', async (source, _, sdk) => {
    const copy = { [SDK_DB]: { keyval: { ...sdk, layerzeroSwaps: PROFILE_SWAPS } } };
    await launch(source === 'local' ? copy : WALLET_PROFILE);
    if (source === 'other') fillOther(copy);

    writeFile({ set: {
      sdk: encodeValues({ ...SDK, layerzeroSwaps: { first: EARLY_SWAP, second: EARLY_SWAP } }),
      enclave: encodeValues(ENCLAVE),
    } });

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({
      first: { conflictingJournals: [EARLY_SWAP, SIGNED_SWAP] },
      second: EARLY_SWAP,
    });

    const sourceDb = source === 'local' ? idb : other.idb;
    expect(sourceDb.read(SDK_DB, 'keyval').layerzeroSwaps).toEqual(PROFILE_SWAPS);
  });

  it('detects a conflict with the local journal when neither store holds a wallet', async () => {
    await launch({ [SDK_DB]: { keyval: { layerzeroSwaps: { first: SIGNED_SWAP } } } });
    writeFile({ set: { sdk: encodeValues({ clientId: 'file', layerzeroSwaps: { first: EARLY_SWAP } }) } });

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(readFile('sdk')).toEqual(encodeValues({
      clientId: 'file',
      layerzeroSwaps: { first: { conflictingJournals: [EARLY_SWAP, SIGNED_SWAP] } },
    }));
    expect(idb.read(SDK_DB, 'keyval').layerzeroSwaps).toEqual({ first: SIGNED_SWAP });
  });

  it.each(['readable', 'unreadable'])('rechecks a %s journal when a matching swap appears', async (state) => {
    await launch(WALLET_PROFILE);
    const first = state === 'readable' ? SIGNED_SWAP : { ...SIGNED_SWAP, gasSpent: 1n };
    fillOther({ [SDK_DB]: { keyval: { layerzeroSwaps: { first } } } });
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();
    expect(readFile('sdk').layerzeroSwaps).toBeUndefined();

    await launch();
    fillOther({ [SDK_DB]: { keyval: { layerzeroSwaps: { first: SIGNED_SWAP } } } });
    writeFile({ set: { sdk: encodeValues({ layerzeroSwaps: { first: EARLY_SWAP } }) } });
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({
      first: { conflictingJournals: [EARLY_SWAP, SIGNED_SWAP] },
    });
  });

  it('merges matching versions when either profile already holds a conflict', async () => {
    const conflict = { conflictingJournals: [EARLY_SWAP, SIGNED_SWAP] };
    const pending = { intent: SWAP_INTENT, batch: {} };
    const swaps = { first: pending, second: conflict, third: PROFILE_SWAPS.second };
    const copy = { first: conflict, second: pending, third: conflict };
    await launch(WALLET_PROFILE);
    fillOther({ [SDK_DB]: { keyval: { layerzeroSwaps: copy } } });
    writeFile({ set: {
      sdk: encodeValues({ ...SDK, layerzeroSwaps: swaps }),
      enclave: encodeValues(ENCLAVE),
    } });

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({
      first: { conflictingJournals: [pending, EARLY_SWAP, SIGNED_SWAP] },
      second: { conflictingJournals: [EARLY_SWAP, SIGNED_SWAP, pending] },
      third: PROFILE_SWAPS.second,
    });
    expect(other.idb.read(SDK_DB, 'keyval').layerzeroSwaps).toEqual(copy);
  });

  it('blocks only the conflicting swap at cleanup and adds missing swaps at exit', async () => {
    const conflicting = { ...incoming, first: { hash: 'other' } };
    await launch(WALLET_PROFILE);
    fillOther({ ...profile, [SDK_DB]: { keyval: { ...SDK, layerzeroSwaps: conflicting } } });
    writeFile({ set: { sdk: encodeValues({ ...SDK, layerzeroSwaps: saved }), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    const copies = await getCopies();
    await copies.cleanUpWalletCopies();

    const first = { conflictingJournals: [saved.first, conflicting.first] };
    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({ first });

    await copies.cleanUpWalletCopiesBeforeExit();
    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({ first, ...incoming });
    expect(other.idb.read(SDK_DB, 'keyval').layerzeroSwaps).toEqual(conflicting);
  });

  it('makes an SDK update of the journal wait until the compared copy is cleared', async () => {
    await launch(WALLET_PROFILE);
    fillOther({ ...WALLET_PROFILE, [SDK_DB]: { keyval: { ...SDK, layerzeroSwaps: saved } } });
    writeFile({ set: { sdk: encodeValues({ ...SDK, layerzeroSwaps: saved }), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    const sdkStorage = await getSdkStorage();
    const clear = page.clearOtherProfileWalletCopy.getMockImplementation()!;
    let update: Promise<unknown> | undefined;
    let journalAfterClearing: string | undefined;
    page.clearOtherProfileWalletCopy.mockImplementationOnce(async (...args) => {
      update = sdkStorage.mutateItem!('layerzeroSwaps', (swaps) => ({ ...swaps, ...incoming }));
      const isCleared = await clear(...args);
      journalAfterClearing = readFile('sdk').layerzeroSwaps;

      return isCleared;
    });

    await (await getCopies()).cleanUpWalletCopies();
    await update;

    expect(other.idb.read(SDK_DB, 'keyval')).toEqual({});
    expect(JSON.parse(journalAfterClearing!)).toEqual(saved);
    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({ ...saved, ...incoming });
  });

  it('keeps the other profile when the exit cannot read back the saved swaps', async () => {
    await launch(WALLET_PROFILE);
    fillOther(profile);
    await startPage();
    page.writeWalletStorage.mockResolvedValueOnce(undefined);

    await (await getCopies()).cleanUpWalletCopiesBeforeExit();

    expect(readFile('sdk').layerzeroSwaps).toBeUndefined();
    expect(other.idb.read(SDK_DB, 'keyval').layerzeroSwaps).toEqual(incoming);
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });
});

describe('a copy whose ciphertexts the file does not hold', () => {
  it('keeps the copy when the file has the accounts next to the Enclave of another wallet', async () => {
    await launch({ [SDK_DB]: { keyval: SDK }, [ENCLAVE_DB]: { enclave: OTHER_ENCLAVE } });
    fillOther(WALLET_PROFILE);

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(readFile('enclave')).toEqual(encodeValues(OTHER_ENCLAVE));
    expect(other.idb.read(SDK_DB, 'keyval')).toEqual(SDK);
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(readOutcome()).toBe('kept');
  });
});

describe('the copy of this profile across starts', () => {
  const ownProfile = {
    [SDK_DB]: { keyval: { ...SDK, accounts: { '0-mainnet': OTHER_ACCOUNT } } },
    [ENCLAVE_DB]: { enclave: OTHER_ENCLAVE },
  };

  async function startWithCopyLeft() {
    await launch(ownProfile);
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();
    const { 'migration:embedded': record } = readFile('local', ['migration:embedded']);
    expect(JSON.parse(record)).toMatchObject({ state: 'copyLeft' });
  }

  it('removes the copy at a later start, once the file holds it', async () => {
    await startWithCopyLeft();
    writeFile({
      clear: ['sdk', 'enclave'],
      set: { sdk: encodeValues(ownProfile[SDK_DB].keyval), enclave: encodeValues(OTHER_ENCLAVE) },
    });

    await launch(ownProfile);
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(idb.read(SDK_DB, 'keyval')).toEqual({});
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual({});
    const { 'migration:embedded': record } = readFile('local', ['migration:embedded']);
    expect(JSON.parse(record)).toMatchObject({ state: 'done' });
  });

  it('offers the copy at a later start, once the user has signed out of the file, and opens it', async () => {
    await startWithCopyLeft();
    writeFile({ clear: ['sdk', 'enclave'] });
    const readerCount = mockReaders.windows.length;

    await launch(ownProfile);
    await startPage();
    const copies = await getCopies();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await copies.findSavedWallet()).toBe(true);
    await copies.openSavedWallet();

    expect(readFile('sdk', ['accounts'])).toEqual({ accounts: JSON.stringify({ '0-mainnet': OTHER_ACCOUNT }) });
    expect(readFile('enclave')).toEqual(encodeValues(OTHER_ENCLAVE));
    expect(mockReaders.windows).toHaveLength(readerCount);
  });
});

describe('a clearing cut short', () => {
  it.each([ENCLAVE_DB, SDK_DB])(
    'leaves a copy of the other profile that the next start removes, when the clearing of %s fails',
    async (failingDatabase) => {
      await launch(WALLET_PROFILE);
      fillOther(WALLET_PROFILE);
      other.idb.failNextClear(failingDatabase);

      await startPage();
      await (await getCopies()).cleanUpWalletCopies();

      expect(other.idb.read(SDK_DB, 'keyval')).toEqual(SDK);
      expect(readOutcome()).toBeUndefined();

      await launch({});
      await startPage();
      await (await getCopies()).cleanUpWalletCopies();

      expect(other.idb.read(SDK_DB, 'keyval')).toEqual({});
      expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual({});
      expect(readOutcome()).toBe('cleared');
    },
  );

  it.each([ENCLAVE_DB, SDK_DB])(
    'leaves a copy of this profile that the next start removes, when the clearing of %s fails',
    async (failingDatabase) => {
      await launch(WALLET_PROFILE);
      writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
      idb.failNextClear(failingDatabase);

      await startPage();
      await (await getCopies()).cleanUpWalletCopies();

      expect(idb.read(SDK_DB, 'keyval')).toEqual(SDK);

      await launch({
        [SDK_DB]: { keyval: idb.read(SDK_DB, 'keyval') },
        [ENCLAVE_DB]: { enclave: idb.read(ENCLAVE_DB, 'enclave') },
      });
      await startPage();
      await (await getCopies()).cleanUpWalletCopies();

      expect(idb.read(SDK_DB, 'keyval')).toEqual({});
      expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual({});
      const { 'migration:embedded': record } = readFile('local', ['migration:embedded']);
      expect(JSON.parse(record)).toMatchObject({ state: 'done' });
    },
  );
});

describe('a page the shell is about to leave', () => {
  function makeSwitchDue(answerSwitch: () => Promise<boolean>) {
    const open = page.openWalletStorage.getMockImplementation()!;
    page.openWalletStorage.mockImplementationOnce(async () => ({ ...await open(), isProfileSwitchDue: true }));
    window.electron = { ...window.electron, setIsAutoUpdateEnabled: jest.fn(answerSwitch) };
  }

  it.each<[string, Record<string, Record<string, string>>]>([
    ['repairing a wallet whose Enclave the file lacks', { sdk: encodeValues(SDK) }],
    ['removing the copies the file holds', { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) }],
  ])('switches without reading the other profile or %s', async (_, file) => {
    await launch(WALLET_PROFILE);
    writeFile({ set: file });
    fillOther(WALLET_PROFILE);
    makeSwitchDue(() => Promise.resolve(true));

    expect(await startPage()).toEqual({ isSwitchingProfile: true });
    (await import('./renderPromise')).resolveRender();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(readFile('enclave')).toEqual(file.enclave ?? {});
    expect(mockReaders.windows).toHaveLength(0);
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });

  it('reads nothing in the other profile when the site does not respond', async () => {
    await launch(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues(SDK) } });
    fillOther(WALLET_PROFILE);
    makeSwitchDue(() => Promise.resolve(false));

    expect(await startPage()).toEqual({ screen: { reason: 'siteUnavailable' } });
    (await import('./renderPromise')).resolveRender();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(readFile('enclave')).toEqual({});
    expect(mockReaders.windows).toHaveLength(0);
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });

  it.each<[string, Databases]>([
    ['cleans up', WALLET_PROFILE],
    ['looks for saved wallets', {}],
  ])('reads nothing in the other profile when the shell cannot be asked to switch and it %s', async (_, ownProfile) => {
    await launch(ownProfile);
    fillOther(WALLET_PROFILE);
    makeSwitchDue(() => Promise.reject(new Error('The shell does not switch')));

    expect(await startPage()).toEqual({ notices: {} });
    const copies = await getCopies();
    await copies.cleanUpWalletCopies();

    expect(await copies.findSavedWallet()).toBe(false);
    expect(mockReaders.windows).toHaveLength(0);
    expect(readOutcome()).toBeUndefined();
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });
});

describe('saved wallets on the sign-in screen', () => {
  it('opens the complete wallet of the other profile with its names, then removes the copy', async () => {
    await launch({});
    fillOther(WALLET_PROFILE, {
      'enclave:passcodeFailures': FAILURES,
      [GLOBAL_STATE_CACHE_KEY]: buildCache('Saved Wallet'),
    });
    await startPage();
    const copies = await getCopies();
    const reportReloadError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await copies.findSavedWallet()).toBe(true);
    await copies.openSavedWallet();

    expect(reportReloadError.mock.calls.some(([err]) => String(err).includes('navigation'))).toBe(true);
    expect(readFile('sdk')).toEqual(encodeValues(SDK));
    expect(readFile('enclave')).toEqual(encodeValues(ENCLAVE));
    reportReloadError.mockRestore();

    await launch({});
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(readCache().accounts.byId['0-mainnet'].title).toBe('Saved Wallet');
    expect(readFile('local', ['enclave:passcodeFailures'])).toEqual({ 'enclave:passcodeFailures': `"${FAILURES}"` });
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual({});
    expect(readOutcome()).toBe('cleared');
  });

  it('opens a saved local wallet from before the Enclave with an empty wallet list', async () => {
    await launch(LEGACY_PROFILE);
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    writeFile({ clear: ['sdk', 'enclave'] });
    const emptyCache = { stateVersion: STATE_VERSION, accounts: { byId: {} } };
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(emptyCache));
    const copies = await getCopies();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await copies.findSavedWallet()).toBe(true);
    await copies.openSavedWallet();

    await launch({});
    expect(await startPage()).toEqual({ notices: {} });
    expect(readCache()).toMatchObject({
      currentAccountId: '0-mainnet',
      accounts: { byId: { '0-mainnet': { byChain: { ton: { address: TON.address } } } } },
      isManualLockActive: true,
    });
    expect(readFile('sdk', ['accounts'])).toEqual(encodeValues({ accounts: LEGACY_ACCOUNTS }));
  });

  it('restores a saved local view account only on explicit import', async () => {
    const view = { type: 'view', byChain: { ton: { address: TON.address, index: 0 } } };
    const sdk = { ...SDK, accounts: { '0-mainnet': view } };
    await launch({ [SDK_DB]: { keyval: sdk } });
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    writeFile({ clear: ['sdk', 'enclave'] });
    const empty = JSON.stringify({ stateVersion: STATE_VERSION, accounts: { byId: {} } });
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, empty);
    const copies = await getCopies();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await copies.findSavedWallet()).toBe(true);
    await copies.openSavedWallet();

    await launch({});
    expect(await startPage()).toEqual({ notices: {} });
    expect(readCache()).toMatchObject({
      currentAccountId: '0-mainnet',
      accounts: { byId: { '0-mainnet': { type: 'view', byChain: { ton: { address: TON.address } } } } },
    });

    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, empty);
    await launch({});
    await startPage();
    expect(readCache().accounts.byId).toEqual({});
  });

  it('keeps a local copy from before byChain when its wallet list cannot be rebuilt', async () => {
    const account = { type: 'bip39', ton: TON, mnemonicEncrypted: 'legacy-ciphertext' };
    const sdk = { stateVersion: 18, accounts: { '0-mainnet': account } };
    await launch({ [SDK_DB]: { keyval: sdk } });
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    writeFile({ clear: ['sdk', 'enclave'] });
    localStorage.removeItem(GLOBAL_STATE_CACHE_KEY);

    expect(await (await getCopies()).findSavedWallet()).toBe(false);
    expect(idb.read(SDK_DB, 'keyval')).toEqual(sdk);
  });

  it.each(['current', 'older'])('opens the local copy first in the %s shell', async (shell) => {
    if (shell === 'older') useOlderShell();

    const ownProfile = {
      [SDK_DB]: { keyval: { ...SDK, accounts: { '0-mainnet': OTHER_ACCOUNT } } },
      [ENCLAVE_DB]: { enclave: ENCLAVE },
    };
    await launch(ownProfile);
    fillOther(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    writeFile({ clear: ['sdk', 'enclave'] });
    const copies = await getCopies();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await copies.findSavedWallet()).toBe(true);
    await copies.openSavedWallet();

    expect(readFile('sdk', ['accounts'])).toEqual({ accounts: JSON.stringify({ '0-mainnet': OTHER_ACCOUNT }) });
    expect(idb.read(SDK_DB, 'keyval')).toEqual({});
    expect(mockReaders.windows).toHaveLength(0);
  });

  it('offers the copy of the other profile when the copy of this profile does not read', async () => {
    await launch(WALLET_PROFILE);
    fillOther(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    writeFile({ clear: ['sdk', 'enclave'] });
    idb.failOpen(SDK_DB);

    expect(await (await getCopies()).findSavedWallet()).toBe(true);
  });

  it.each<[string, NoneToVoidFunction]>([
    ['the file holds a wallet', () => writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } })],
    ['the other profile is empty', () => fillOther({})],
    ['the copy lacks its Enclave', () => fillOther(STUCK_PROFILE)],
    ['the copy is of a later format', () => fillOther({
      ...WALLET_PROFILE, [SDK_DB]: { keyval: { ...SDK, stateVersion: 99 } },
    })],
    ['the other profile does not read', () => mockReaders.reportOrigin('https://mywallet.example')],
  ])('offers nothing when %s', async (_, prepare) => {
    await launch({});
    fillOther(WALLET_PROFILE);
    prepare();
    await startPage();

    expect(await (await getCopies()).findSavedWallet()).toBe(false);
  });

  it.each<[string, Record<string, string>]>([
    ['has no UI cache', {}],
    ['has a UI cache that does not parse', { [GLOBAL_STATE_CACHE_KEY]: '{"stateVersion":' }],
    ['has a UI cache of a later version', {
      [GLOBAL_STATE_CACHE_KEY]: JSON.stringify({ stateVersion: STATE_VERSION + 1 }),
    }],
  ])('offers nothing when a copy with SDK data from before the Enclave %s', async (_, local) => {
    await launch({});
    fillOther(LEGACY_PROFILE, local);
    await startPage();

    expect(await (await getCopies()).findSavedWallet()).toBe(false);
  });

  it('opens a copy with SDK data from before the Enclave together with its UI cache', async () => {
    await launch({});
    fillOther(LEGACY_PROFILE, { [GLOBAL_STATE_CACHE_KEY]: buildCache('Saved Wallet', []) });
    await startPage();
    const copies = await getCopies();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await copies.findSavedWallet()).toBe(true);
    await copies.openSavedWallet();

    await launch({});
    expect(await startPage()).toEqual({ notices: {} });
    expect(readCache().accounts.byId['0-mainnet'].title).toBe('Saved Wallet');
  });

  it('leaves the other profile as it is when it keeps only a UI cache', async () => {
    await launch({});
    fillOther({}, { [GLOBAL_STATE_CACHE_KEY]: buildCache('Lost Wallet') });
    await startPage();

    expect(await (await getCopies()).findSavedWallet()).toBe(false);
    expect(other.localStorage.get('mtw-wallet-in-file')).toBeUndefined();
  });

  it('reads an empty other profile once, and a kept copy again', async () => {
    await launch({});
    await startPage();
    expect(await (await getCopies()).findSavedWallet()).toBe(false);
    expect(readOutcome()).toBe('none');

    await launch({});
    await startPage();
    expect(await (await getCopies()).findSavedWallet()).toBe(false);
    expect(mockReaders.windows).toHaveLength(1);

    writeFile({ set: { local: { [OUTCOME_KEY]: JSON.stringify({ outcome: 'kept' }) } } });
    fillOther(WALLET_PROFILE);
    await launch({});
    await startPage();
    expect(await (await getCopies()).findSavedWallet()).toBe(true);
  });

  it('rechecks the file before opening a local copy in an older shell', async () => {
    useOlderShell();
    await launch(WALLET_PROFILE);
    localStorage.setItem('mtw-wallet-in-file', '1');
    await startPage();
    const copies = await getCopies();
    expect(await copies.findSavedWallet()).toBe(true);

    const created = encodeValues({ accounts: { '0-mainnet': OTHER_ACCOUNT } });
    writeFile({ set: { sdk: created } });
    page.writeWalletStorage.mockClear();

    await expect(copies.openSavedWallet()).rejects.toThrow();
    expect(page.writeWalletStorage).not.toHaveBeenCalled();
    expect(readFile('sdk', ['accounts'])).toEqual(created);
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });

  it('keeps a wallet created while the saved wallet is opening', async () => {
    await launch({});
    fillOther(WALLET_PROFILE);
    await startPage();
    const copies = await getCopies();
    expect(await copies.findSavedWallet()).toBe(true);

    const write = page.writeWalletStorage.getMockImplementation()!;
    const created = encodeValues({ accounts: { '0-mainnet': OTHER_ACCOUNT } });
    page.writeWalletStorage.mockImplementationOnce((changes) => {
      writeFile({ set: { sdk: created } });
      return write(changes);
    });

    await expect(copies.openSavedWallet()).rejects.toThrow('The file holds a wallet');
    expect(readFile('sdk', ['accounts'])).toEqual(created);
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });

  it.each(['own', 'other'])('rejects an unverified import from the %s profile', async (source) => {
    await launch(source === 'own' ? WALLET_PROFILE : {});
    if (source === 'own') {
      writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    } else {
      fillOther(WALLET_PROFILE);
    }
    await startPage();
    writeFile({ clear: ['sdk', 'enclave'] });
    const copies = await getCopies();
    expect(await copies.findSavedWallet()).toBe(true);
    page.writeWalletStorage.mockResolvedValueOnce(undefined);

    await expect(copies.openSavedWallet()).rejects.toThrow();
    const sourceDb = source === 'own' ? idb : other.idb;
    expect(sourceDb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(sourceDb.read(SDK_DB, 'keyval')).toEqual(SDK);
  });

  it('keeps the copy and the file as they were when the disk is full', async () => {
    await launch({});
    fillOther(WALLET_PROFILE);
    await startPage();
    const copies = await getCopies();
    expect(await copies.findSavedWallet()).toBe(true);
    page.writeWalletStorage.mockRejectedValueOnce(DISK_FULL);

    await expect(copies.openSavedWallet()).rejects.toThrow('database or disk is full');

    expect(readFile('sdk', ['accounts'])).toEqual({});
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });
});
