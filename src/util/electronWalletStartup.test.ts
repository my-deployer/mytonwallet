import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { GLOBAL_STATE_CACHE_KEY, TOKEN_MIGRATION_JOURNAL_KEY } from '../config';
import { createFakeWindow, createPageStorageApi } from '../../tests/helpers/electronWindow';
import { createFakeIndexedDb } from '../../tests/helpers/fakeIndexedDb';
import { actualStateVersion } from '../api/common/stateVersion';
import { encodeValues } from './walletStorageValues';

type Startup = typeof import('./electronWalletStartup');
type ShellStorage = typeof import('../electron/walletStorage');

const mockHandlers = new Map<string, (...args: any[]) => unknown>();
const mockApp = { isPackaged: true, getPath: () => mockUserData };
let mockUserData: string;
let mockWindow: ReturnType<typeof createFakeWindow>['window'];

jest.mock('electron', () => ({
  get app() {
    return mockApp;
  },
  ipcMain: { handle: (action: string, handler: (...args: any[]) => unknown) => mockHandlers.set(action, handler) },
}));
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

const EMBEDDED_URL = 'file:///Applications/My%20Wallet.app/Contents/Resources/app/dist/index.html';
const SDK_DB = 'keyval-store';
const ENCLAVE_DB = 'enclave';
const ACCOUNTS = { '0-mainnet': { type: 'view', byChain: { ton: { address: 'view-address', index: 0 } } } };
const CIPHERTEXT = '000000000000000000000000:c2VhbGVk';
const BROWSER_WALLET = {
  [SDK_DB]: { keyval: { accounts: ACCOUNTS, currentAccountId: '0-mainnet', stateVersion: 23, clientId: 'own-client' } },
  [ENCLAVE_DB]: {
    enclave: { 'encryptedMasterKey:auth-passcode': CIPHERTEXT, 'encryptedSecret#1-mainnet': CIPHERTEXT },
  },
};
const FILE_WALLET = {
  accounts: JSON.stringify({ '5-mainnet': { type: 'view', byChain: { ton: { address: 'file-address', index: 0 } } } }),
  stateVersion: '23',
};

let startup: Startup;
let shellStorage: ShellStorage;
let idb: ReturnType<typeof createFakeIndexedDb>;
let page: ReturnType<typeof createPageStorageApi>;

async function launch(browser: Parameters<typeof createFakeIndexedDb>[0] = {}) {
  idb = createFakeIndexedDb(browser);
  Object.defineProperty(window, 'indexedDB', { value: idb.indexedDB, configurable: true });

  jest.resetModules();
  shellStorage = await import('../electron/walletStorage');
  (await import('../electron/walletStorageIpc')).setupWalletStorageHandlers();
  startup = await import('./electronWalletStartup');
}

function startPage() {
  return startup.startElectronWalletStorage();
}

function writeFile(changes: Parameters<ShellStorage['writeWalletStorage']>[0]) {
  shellStorage.openWalletStorage();
  shellStorage.writeWalletStorage(changes);
}

function readFile(area: 'sdk' | 'enclave' | 'local', keys?: string[]) {
  shellStorage.openWalletStorage();
  return shellStorage.readWalletStorage(area, keys);
}

function readMigrationRecord() {
  const { 'migration:embedded': record } = readFile('local', ['migration:embedded']);
  return record ? JSON.parse(record) : undefined;
}

function buildCache(title: string) {
  return JSON.stringify({
    stateVersion: 68,
    accounts: { byId: { '5-mainnet': { type: 'view', title, byChain: { ton: { address: 'file-address' } } } } },
  });
}

async function getIsActive() {
  return (await import('./electronWalletStorage')).getIsWalletStorageActive();
}

beforeEach(() => {
  mockUserData = fs.mkdtempSync(join(tmpdir(), 'mtw-wallet-startup-'));
  const fakeWindow = createFakeWindow();
  fakeWindow.mainFrame.url = EMBEDDED_URL;
  mockWindow = fakeWindow.window;
  page = createPageStorageApi(mockHandlers, fakeWindow.window.webContents, fakeWindow.mainFrame);
  window.electron = { ...page, restoreStorage: jest.fn(() => Promise.resolve()) };
  localStorage.clear();
});

afterEach(() => {
  shellStorage.closeWalletStorage();
  window.electron = undefined;
  fs.rmSync(mockUserData, { recursive: true, force: true });
});

describe('moving the profile into the file', () => {
  it('moves the wallet into a file without one, then removes the browser copy', async () => {
    await launch(BROWSER_WALLET);
    localStorage.setItem('enclave:passcodeFailures', '2:1700000000000');
    writeFile({ set: { sdk: { langCode: '"de"', clientId: '"other-client"' } } });

    expect(await startPage()).toEqual({ notices: {} });

    expect(readFile('sdk')).toEqual({
      accounts: JSON.stringify(ACCOUNTS), currentAccountId: '"0-mainnet"', stateVersion: '23', clientId: '"own-client"',
    });
    expect(readFile('enclave')).toEqual({
      'encryptedMasterKey:auth-passcode': JSON.stringify(CIPHERTEXT),
      'encryptedSecret#1-mainnet': JSON.stringify(CIPHERTEXT),
    });
    expect(readFile('local', ['enclave:passcodeFailures']))
      .toEqual({ 'enclave:passcodeFailures': '"2:1700000000000"' });
    expect(readMigrationRecord()).toMatchObject({ state: 'done' });
    expect(idb.read(SDK_DB, 'keyval')).toEqual({});
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual({});
    expect(localStorage.getItem('enclave:passcodeFailures')).toBeNull();
    expect(page.confirmWalletStorageReady).toHaveBeenCalled();
    expect(await getIsActive()).toBe(true);
  });

  it('opens the moved wallet in the Enclave of the page', async () => {
    await launch(BROWSER_WALLET);
    await startPage();

    const enclave = await import('../enclave/enclave');
    expect(await enclave.hasProvisionedAuth()).toBe(true);
    expect(await enclave.getSecretFingerprint('1-mainnet')).toEqual(expect.any(String));
  });

  it('moves the keys of a profile without a wallet into a file that has none', async () => {
    await launch({ [SDK_DB]: { keyval: { clientId: 'own-client', langCode: 'en' } } });

    await startPage();

    expect(readFile('sdk')).toEqual({ clientId: '"own-client"', langCode: '"en"' });
    expect(readMigrationRecord()).toMatchObject({ state: 'done' });
  });

  it('leaves the keys of a profile without a wallet where the file has keys of its own', async () => {
    await launch({ [SDK_DB]: { keyval: { clientId: 'own-client' } } });
    writeFile({ set: { sdk: { clientId: '"other-client"' } } });

    await startPage();

    expect(readFile('sdk')).toEqual({ clientId: '"other-client"' });
    expect(readMigrationRecord()).toMatchObject({ state: 'done' });
    expect(idb.read(SDK_DB, 'keyval')).toEqual({ clientId: 'own-client' });
  });

  it('keeps the wallet of the file and leaves the copy in the profile for later', async () => {
    await launch(BROWSER_WALLET);
    writeFile({ set: { sdk: FILE_WALLET } });

    expect(await startPage()).toEqual({ notices: {} });

    expect(readFile('sdk')).toEqual(FILE_WALLET);
    expect(readFile('enclave')).toEqual({});
    expect(readMigrationRecord()).toMatchObject({ state: 'copyLeft' });
    expect(idb.read(SDK_DB, 'keyval')).toEqual(BROWSER_WALLET[SDK_DB].keyval);
    expect(await getIsActive()).toBe(true);
  });

  it.each([
    ['imports no copy that the profile kept', BROWSER_WALLET, undefined],
    ['does not go back to its emptied IndexedDB', {}, buildCache('Lost')],
  ])('%s when a damaged file lost the record of the move with the wallet', async (_, browser, cache) => {
    await launch(browser);
    localStorage.setItem('mtw-wallet-in-file', '1');
    if (cache) localStorage.setItem(GLOBAL_STATE_CACHE_KEY, cache);

    expect(await startPage()).toEqual({ notices: {} });

    expect(readFile('sdk')).toEqual({});
    expect(readMigrationRecord()).toEqual({ state: 'copyLeft' });
    expect(idb.read(SDK_DB, 'keyval')).toEqual(SDK_DB in browser ? browser[SDK_DB].keyval : {});
    expect(await getIsActive()).toBe(true);
  });

  it('marks a profile without a wallet as moved when the file has a wallet', async () => {
    await launch({ [SDK_DB]: { keyval: { clientId: 'own-client' } } });
    writeFile({ set: { enclave: { 'encryptedMasterKey:auth-passcode': JSON.stringify(CIPHERTEXT) } } });

    await startPage();

    expect(readMigrationRecord()).toMatchObject({ state: 'done' });
    expect(idb.read(SDK_DB, 'keyval')).toEqual({ clientId: 'own-client' });
  });

  it('removes the browser copy that a quit left after the import', async () => {
    await launch(BROWSER_WALLET);
    writeFile({
      set: {
        sdk: {
          accounts: JSON.stringify(ACCOUNTS),
          currentAccountId: '"0-mainnet"',
          stateVersion: '23',
          clientId: '"own-client"',
        },
        enclave: {
          'encryptedMasterKey:auth-passcode': JSON.stringify(CIPHERTEXT),
          'encryptedSecret#1-mainnet': JSON.stringify(CIPHERTEXT),
        },
        local: { 'migration:embedded': JSON.stringify({ state: 'imported' }) },
      },
    });

    await startPage();

    expect(idb.read(SDK_DB, 'keyval')).toEqual({});
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual({});
    expect(readMigrationRecord()).toMatchObject({ state: 'done' });
  });

  it('keeps the browser copy until the mark of the move is on the disk', async () => {
    await launch(BROWSER_WALLET);
    const flushStorage = jest.fn(() => Promise.reject(new Error('Flush failed')));
    window.electron = { ...window.electron, flushStorage };

    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });

    expect(localStorage.getItem('mtw-wallet-in-file')).toBe('1');
    expect(idb.read(SDK_DB, 'keyval')).toEqual(BROWSER_WALLET[SDK_DB].keyval);
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(BROWSER_WALLET[ENCLAVE_DB].enclave);
    expect(readMigrationRecord()).toEqual({ state: 'imported' });

    flushStorage.mockResolvedValue(undefined as never);
    expect(await startPage()).toEqual({ notices: {} });
    expect(idb.read(SDK_DB, 'keyval')).toEqual({});
    expect(readMigrationRecord()).toEqual({ state: 'done' });
  });

  it.each(['enclave', 'local'])('blocks startup when %s still fails verification on restart', async (area) => {
    await launch(BROWSER_WALLET);
    localStorage.setItem('enclave:passcodeFailures', '2:1700000000000');
    localStorage.setItem('enclave:pendingSecretRemovals', '[]');
    const read = page.readWalletStorage.getMockImplementation()!;
    const missing = area === 'local' ? 'enclave:pendingSecretRemovals' : 'encryptedSecret#1-mainnet';
    page.readWalletStorage.mockImplementation(async (requested, keys) => {
      const values = await read(requested, keys) as Record<string, string>;
      if (requested === area) delete values[missing];

      return values;
    });

    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });
    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });

    expect(readMigrationRecord()).toEqual({ state: 'imported' });
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(BROWSER_WALLET[ENCLAVE_DB].enclave);
    expect(localStorage.getItem('enclave:passcodeFailures')).toBe('2:1700000000000');
    expect(page.confirmWalletStorageReady).not.toHaveBeenCalled();

    page.readWalletStorage.mockImplementation(read);
    expect(await startPage()).toEqual({ notices: {} });
    expect(readMigrationRecord()).toEqual({ state: 'done' });
    expect(localStorage.getItem('enclave:passcodeFailures')).toBeNull();
  });

  describe('when the other profile used the file after an interrupted move', () => {
    const accounts = {
      ...ACCOUNTS,
      '1-mainnet': { type: 'mnemonic', byChain: { ton: { address: 'other-address' } } },
    };
    const wallet = { ...BROWSER_WALLET[SDK_DB].keyval, accounts };
    const sdk = { ...wallet, langCode: 'en' };
    const enclave = {
      ...BROWSER_WALLET[ENCLAVE_DB].enclave,
      'encryptedMasterKey:auth-biometric': CIPHERTEXT,
      'ElectronAuth:keychainAccount': 'biometric-account',
    };
    const failures = { 'enclave:passcodeFailures': '2:1700000000000' };

    it.each([
      ['selected another account', { ...sdk, currentAccountId: '1-mainnet' }, enclave, failures],
      ['removed a preference', wallet, enclave, failures],
      ['signed out', { stateVersion: 23, clientId: 'own-client' }, {}, {}],
      ['disabled biometrics', sdk, BROWSER_WALLET[ENCLAVE_DB].enclave, failures],
      ['recorded a failed attempt', sdk, enclave, { 'enclave:passcodeFailures': '3:1700000001000' }],
      ['changed the passcode', sdk, { ...enclave, 'encryptedMasterKey:auth-passcode': 'rewrapped' }, {}],
      ['unlocked the wallet', sdk, enclave, {}],
    ] as const)('opens the file and keeps the original after the user %s', async (_, nextSdk, nextEnclave, local) => {
      await launch({ [SDK_DB]: { keyval: sdk }, [ENCLAVE_DB]: { enclave } });
      localStorage.setItem('enclave:passcodeFailures', '2:1700000000000');
      const fileSdk = encodeValues(nextSdk);
      const fileEnclave = encodeValues(nextEnclave);
      const fileLocal = encodeValues(local);
      writeFile({
        set: {
          sdk: fileSdk,
          enclave: fileEnclave,
          local: { ...fileLocal, 'migration:embedded': JSON.stringify({ state: 'imported' }) },
        },
      });

      expect(await startPage()).toEqual({ notices: {} });
      expect(await getIsActive()).toBe(true);
      expect(readMigrationRecord()).toEqual({ state: 'copyLeft' });
      expect(await startPage()).toEqual({ notices: {} });
      expect(readFile('sdk')).toEqual(fileSdk);
      expect(readFile('enclave')).toEqual(fileEnclave);
      expect(readFile('local', ['enclave:passcodeFailures'])).toEqual(fileLocal);
      expect(idb.read(SDK_DB, 'keyval')).toEqual(sdk);
      expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(enclave);
      expect(localStorage.getItem('enclave:passcodeFailures')).toBe('2:1700000000000');
    });
  });

  it('keeps a browser copy that differs from the file after an interrupted move', async () => {
    await launch(BROWSER_WALLET);
    writeFile({
      set: { sdk: FILE_WALLET, local: { 'migration:embedded': JSON.stringify({ state: 'imported' }) } },
    });

    await startPage();

    expect(idb.read(SDK_DB, 'keyval')).toEqual(BROWSER_WALLET[SDK_DB].keyval);
    expect(readMigrationRecord()).toMatchObject({ state: 'copyLeft' });
    expect(await getIsActive()).toBe(true);
  });

  it('keeps the wallets of the UI cache when the profile has lost its IndexedDB', async () => {
    await launch({});
    const cache = buildCache('Lost');
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, cache);

    expect(await startPage()).toEqual({ notices: {} });

    expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBe(cache);
    expect(readMigrationRecord()).toBeUndefined();
    expect(await getIsActive()).toBe(false);
  });

  it('stays on the browser storage when its own storage fails to read and the file has no wallet', async () => {
    await launch(BROWSER_WALLET);
    idb.failOpen(ENCLAVE_DB);

    expect(await startPage()).toEqual({ notices: {} });

    expect(readMigrationRecord()).toBeUndefined();
    expect(readFile('sdk')).toEqual({});
    expect(page.confirmWalletStorageReady).not.toHaveBeenCalled();
    expect(await getIsActive()).toBe(false);
  });

  it('opens the wallet of the file when its own storage fails to read', async () => {
    await launch(BROWSER_WALLET);
    idb.failOpen(ENCLAVE_DB);
    writeFile({ set: { sdk: FILE_WALLET } });

    await startPage();

    expect(readMigrationRecord()).toEqual({ state: 'copyLeft' });
    expect(await getIsActive()).toBe(true);
  });

  it('does not open the wallet of the file while the record of the move cannot be saved', async () => {
    await launch(BROWSER_WALLET);
    writeFile({ set: { sdk: FILE_WALLET } });
    page.writeWalletStorage.mockRejectedValueOnce(new Error('WalletStorage: unavailable'));

    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });

    expect(page.confirmWalletStorageReady).not.toHaveBeenCalled();
    expect(await getIsActive()).toBe(false);
  });

  it('does not open the browser storage when the file fails to tell whether it holds a wallet', async () => {
    await launch(BROWSER_WALLET);
    const read = page.readWalletStorage.getMockImplementation()!;
    page.readWalletStorage.mockImplementation((area, keys) => (
      area === 'enclave' ? Promise.reject(new Error('WalletStorage: unavailable')) : read(area, keys)
    ));

    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });

    expect(idb.read(SDK_DB, 'keyval')).toEqual(BROWSER_WALLET[SDK_DB].keyval);
    expect(await getIsActive()).toBe(false);
  });

  it('stays on the browser storage when the disk fills up during the import', async () => {
    await launch(BROWSER_WALLET);
    page.writeWalletStorage.mockRejectedValueOnce(
      new Error('Error invoking remote method \'write-wallet-storage\': Error: database or disk is full'),
    );

    expect(await startPage()).toEqual({ notices: {} });

    expect(readFile('sdk')).toEqual({});
    expect(readMigrationRecord()).toBeUndefined();
    expect(idb.read(SDK_DB, 'keyval')).toEqual(BROWSER_WALLET[SDK_DB].keyval);
    expect(await getIsActive()).toBe(false);
  });

  it('stops the move when the account list holds a value JSON cannot carry', async () => {
    await launch({ [SDK_DB]: { keyval: { accounts: { '0-mainnet': { type: 'view', byChain: {}, index: 1n } } } } });

    expect(await startPage()).toEqual({ notices: {} });

    expect(readFile('sdk')).toEqual({});
    expect(readMigrationRecord()).toBeUndefined();
    expect(await getIsActive()).toBe(false);
  });

  it('moves a wallet whose account list was set to `undefined` as one without it', async () => {
    await launch({
      [SDK_DB]: { keyval: { ...BROWSER_WALLET[SDK_DB].keyval, accounts: undefined } },
      [ENCLAVE_DB]: BROWSER_WALLET[ENCLAVE_DB],
    });

    await startPage();

    expect(readFile('sdk', ['accounts', 'clientId'])).toEqual({ clientId: '"own-client"' });
    expect(readMigrationRecord()).toEqual({ state: 'done' });
    expect(idb.read(SDK_DB, 'keyval')).toEqual({});
  });

  it('leaves out a key of an older version whose value JSON cannot carry', async () => {
    const browser = {
      ...BROWSER_WALLET,
      [SDK_DB]: { keyval: { ...BROWSER_WALLET[SDK_DB].keyval, oldCache: new Date(0) } },
    };
    await launch(browser);

    await startPage();

    expect(readFile('sdk', ['oldCache', 'clientId'])).toEqual({ clientId: '"own-client"' });
    expect(readMigrationRecord()).toMatchObject({ state: 'done', skippedKeys: ['oldCache'] });
    expect(await getIsActive()).toBe(true);
  });

  it('keeps the browser copy and opens neither copy when the file does not read back the import', async () => {
    await launch(BROWSER_WALLET);
    const read = page.readWalletStorage.getMockImplementation()!;
    page.readWalletStorage.mockImplementation(async (area, keys) => {
      const values = await read(area, keys) as Record<string, string>;
      return area === 'enclave' && values['encryptedSecret#1-mainnet']
        ? { ...values, 'encryptedSecret#1-mainnet': '""' }
        : values;
    });

    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });
    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });

    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(BROWSER_WALLET[ENCLAVE_DB].enclave);
    expect(readMigrationRecord()).toMatchObject({ state: 'imported' });
  });
});

describe('versions of the shell, the bundle and the file', () => {
  it('keeps an older shell on the browser storage, without its copy over the wallet there', async () => {
    await launch(BROWSER_WALLET);
    const restoreStorage = jest.fn(() => Promise.resolve());
    window.electron = { restoreStorage };

    expect(await startPage()).toEqual({ notices: {} });

    expect(restoreStorage).not.toHaveBeenCalled();
    expect(idb.read(SDK_DB, 'keyval')).toEqual(BROWSER_WALLET[SDK_DB].keyval);
    expect(await getIsActive()).toBe(false);
  });

  it('lets an older shell restore its copy into an empty profile', async () => {
    await launch({});
    const restoreStorage = jest.fn(() => Promise.resolve());
    window.electron = { restoreStorage };

    expect(await startPage()).toEqual({ notices: {} });

    expect(restoreStorage).toHaveBeenCalledTimes(1);
  });

  it('asks for the update in an older shell once the profile has moved', async () => {
    await launch(BROWSER_WALLET);
    await startPage();
    shellStorage.closeWalletStorage();
    window.electron = { restoreStorage: jest.fn(() => Promise.resolve()) };
    await launch({});

    expect(await startPage()).toEqual({ screen: { reason: 'newerEngine' } });
  });

  it('retains the browser wallet until the older shell can see the move', async () => {
    await launch(BROWSER_WALLET);
    const { setItem } = Storage.prototype;
    const quota = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function save(this: Storage, key, value) {
      if (key === 'mtw-wallet-in-file') throw new DOMException('Full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });

    try {
      expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });
    } finally {
      quota.mockRestore();
    }

    expect(readMigrationRecord()).toEqual({ state: 'imported' });
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(BROWSER_WALLET[ENCLAVE_DB].enclave);
    expect(page.confirmWalletStorageReady).not.toHaveBeenCalled();

    expect(await startPage()).toEqual({ notices: {} });
    expect(localStorage.getItem('mtw-wallet-in-file')).toBe('1');
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual({});
    expect(readMigrationRecord()).toEqual({ state: 'done' });
  });

  it.each(['done', 'copyLeft'])('restores a lost marker after the profile was marked %s', async (state) => {
    await launch({});
    writeFile({ set: { sdk: FILE_WALLET, local: { 'migration:embedded': JSON.stringify({ state }) } } });

    expect(await startPage()).toEqual({ notices: {} });
    expect(localStorage.getItem('mtw-wallet-in-file')).toBe('1');
  });

  it('asks for the update when the file has a newer format', async () => {
    await launch(BROWSER_WALLET);
    fs.mkdirSync(join(mockUserData, 'Wallet'));
    const newerShell = new DatabaseSync(join(mockUserData, 'Wallet', 'wallet.sqlite'));
    newerShell.exec('PRAGMA user_version = 2');
    newerShell.close();

    expect(await startPage()).toEqual({ screen: { reason: 'newerEngine' } });
    expect(idb.read(SDK_DB, 'keyval')).toEqual(BROWSER_WALLET[SDK_DB].keyval);
  });

  it('asks for the update when the SDK data in the file is newer than the bundle', async () => {
    await launch({});
    writeFile({ set: { sdk: { ...FILE_WALLET, stateVersion: String(actualStateVersion + 1) } } });

    expect(await startPage()).toEqual({ screen: { reason: 'newerEngine' } });
    expect(page.confirmWalletStorageReady).not.toHaveBeenCalled();
  });

  it('shows the retry screen while the file is unavailable', async () => {
    await launch(BROWSER_WALLET);
    page.openWalletStorage.mockResolvedValueOnce({ status: 'unavailable' });

    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });
    expect(idb.read(SDK_DB, 'keyval')).toEqual(BROWSER_WALLET[SDK_DB].keyval);
  });

  it('shows the damaged copies until the user keeps them', async () => {
    await launch(BROWSER_WALLET);
    const damagedCopy = join(mockUserData, 'Wallet damaged 1700000000000');
    fs.mkdirSync(damagedCopy);

    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageDamaged', damagedCopyPaths: [damagedCopy] } });

    await startup.keepDamagedCopies([damagedCopy]);
    expect(await startPage()).toEqual({ notices: {} });
    expect(fs.existsSync(damagedCopy)).toBe(true);
  });

  it('switches an install without a saved choice to the site before the app starts', async () => {
    await launch(BROWSER_WALLET);
    page.openWalletStorage.mockResolvedValueOnce({ status: 'ready', isProfileSwitchDue: true });
    const setIsAutoUpdateEnabled = jest.fn(() => Promise.resolve(true));
    window.electron = { ...window.electron, setIsAutoUpdateEnabled };
    const showSwitching = jest.fn();

    expect(await startup.startElectronWalletStorage(showSwitching)).toEqual({ isSwitchingProfile: true });

    expect(setIsAutoUpdateEnabled).toHaveBeenCalledWith(true, true);
    expect(showSwitching.mock.invocationCallOrder[0]).toBeLessThan(setIsAutoUpdateEnabled.mock.invocationCallOrder[0]);
    expect(page.confirmWalletStorageReady).toHaveBeenCalled();
    expect(JSON.parse(readFile('local', ['uiCacheHandoff']).uiCacheHandoff))
      .toMatchObject({ cache: localStorage.getItem(GLOBAL_STATE_CACHE_KEY) });
    expect(readFile('sdk', ['accounts'])).toEqual({ accounts: JSON.stringify(ACCOUNTS) });
  });

  it('opens no wallet and shows that there is no connection when the shell does not take the switch', async () => {
    await launch(BROWSER_WALLET);
    page.openWalletStorage.mockResolvedValueOnce({ status: 'ready', isProfileSwitchDue: true });
    window.electron = { ...window.electron, setIsAutoUpdateEnabled: jest.fn(() => Promise.resolve(false)) };

    expect(await startPage()).toEqual({ screen: { reason: 'siteUnavailable' } });
  });

  it.each([
    ['missing', undefined],
    ['rejected', () => Promise.reject(new Error('Switch failed'))],
  ] as const)('starts on the current profile when the switch is %s', async (_, setIsAutoUpdateEnabled) => {
    await launch(BROWSER_WALLET);
    page.openWalletStorage.mockResolvedValueOnce({ status: 'ready', isProfileSwitchDue: true });
    window.electron = { ...window.electron, setIsAutoUpdateEnabled };

    expect(await startPage()).toEqual({ notices: {} });
    expect(await getIsActive()).toBe(true);
  });

  it('passes the notices of the shell on', async () => {
    await launch({});
    page.openWalletStorage.mockResolvedValueOnce({ status: 'ready', hasSwitchFailed: true });

    expect(await startPage()).toEqual({ notices: { hasSwitchFailed: true } });
  });
});

describe('the UI cache at start', () => {
  const AGENT_THREADS_KEY = 'mytonwallet-agent-thread-read-state';
  const AGENT_NEWS_KEY = 'mytonwallet-agent-mypulse-read-through';
  const AGENT_DIGESTS_KEY = 'mytonwallet-agent-mypulse-digests-read-through';
  const CACHE_WITHOUT_WALLETS = JSON.stringify({ stateVersion: 68, accounts: { byId: {} } });

  function writeHandoff(origin: string, cache: string, agentRecords?: Record<string, string>) {
    writeFile({
      set: { sdk: FILE_WALLET, local: { uiCacheHandoff: JSON.stringify({ origin, cache, agentRecords }) } },
    });
  }

  it('takes the cache that the other profile handed over and leaves none in the file', async () => {
    await launch({});
    const cache = buildCache('Mine');
    writeHandoff('file://', cache);

    await startPage();

    expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBe(cache);
    expect(readFile('local', ['uiCacheHandoff'])).toEqual({});
  });

  it('keeps the hand-over in the file until the cache it took is on the disk', async () => {
    await launch({});
    window.electron = { ...window.electron, flushStorage: jest.fn(() => Promise.reject(new Error('Flush failed'))) };
    writeHandoff('file://', buildCache('Mine'));

    expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });
    expect(readFile('local', ['uiCacheHandoff'])).not.toEqual({});
  });

  it('hands the Agent records over with the cache', async () => {
    await launch({});
    const cache = buildCache('Mine');
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, cache);
    localStorage.setItem(AGENT_THREADS_KEY, '{"thread-1":5}');
    localStorage.setItem(AGENT_NEWS_KEY, '2026-12-01T10:00:00Z');
    localStorage.setItem('mtw-idb-engine', '142');

    await (await import('./electronUiCache')).handOverUiCache();

    expect(JSON.parse(readFile('local', ['uiCacheHandoff']).uiCacheHandoff)).toEqual({
      origin: window.location.origin,
      cache,
      agentRecords: { [AGENT_THREADS_KEY]: '{"thread-1":5}', [AGENT_NEWS_KEY]: '2026-12-01T10:00:00Z' },
    });
  });

  it('takes the Agent records that the other profile handed over in place of its own', async () => {
    await launch({});
    localStorage.setItem(AGENT_THREADS_KEY, '{"thread-1":1}');
    localStorage.setItem(AGENT_DIGESTS_KEY, '2026-11-01T10:00:00Z');
    writeHandoff('file://', buildCache('Mine'), {
      [AGENT_THREADS_KEY]: '{"thread-1":5}', [AGENT_NEWS_KEY]: '2026-12-01T10:00:00Z',
    });

    await startPage();

    expect(localStorage.getItem(AGENT_THREADS_KEY)).toBe('{"thread-1":5}');
    expect(localStorage.getItem(AGENT_NEWS_KEY)).toBe('2026-12-01T10:00:00Z');
    expect(localStorage.getItem(AGENT_DIGESTS_KEY)).toBeNull();
  });

  it('keeps its own Agent records when it handed them over for a switch that did not happen', async () => {
    await launch({});
    localStorage.setItem(AGENT_THREADS_KEY, '{"thread-1":7}');
    writeHandoff(window.location.origin, buildCache('Own'), { [AGENT_THREADS_KEY]: '{"thread-1":5}' });

    await startPage();

    expect(localStorage.getItem(AGENT_THREADS_KEY)).toBe('{"thread-1":7}');
  });

  it('only removes a cache that this profile handed over for a switch that did not happen', async () => {
    await launch({});
    const ownCache = buildCache('Renamed after the switch was refused');
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, ownCache);
    writeHandoff(window.location.origin, buildCache('Own'));

    await startPage();

    expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBe(ownCache);
    expect(readFile('local', ['uiCacheHandoff'])).toEqual({});
  });

  it.each([
    ['accounts from before `byChain`', {
      stateVersion: '18',
      accounts: JSON.stringify({ '5-mainnet': { type: 'view', ton: { address: 'file-address' } } }),
    }],
    ['accounts of SDK version 21 with `byChain`', {
      stateVersion: '21',
      accounts: JSON.stringify({
        '6-mainnet': { type: 'ton', byChain: { ton: { address: 'legacy-address' } }, mnemonicEncrypted: 'ciphertext' },
      }),
    }],
    ['a wallet from before the account list', {
      addresses: JSON.stringify({ '5-mainnet': 'file-address' }),
      mnemonicsEncrypted: JSON.stringify({ '5-mainnet': 'ciphertext' }),
    }],
  ])('leaves the cache as it is for %s, until the SDK has migrated them', async (_, sdk) => {
    await launch({});
    const cache = buildCache('Mine');
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, cache);
    writeFile({ set: { sdk } });

    await startPage();

    expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBe(cache);
  });

  it('opens the wallet and network of SDK version 22 without changing the Solana migration input', async () => {
    await launch({});
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, buildCache('Gone'));
    const sdk = {
      stateVersion: '22',
      currentAccountId: '"1-testnet"',
      accounts: JSON.stringify({
        '1-testnet': {
          type: 'bip39', byChain: { solana: { address: 'file-solana', index: 0 } }, mnemonicEncrypted: 'ciphertext',
        },
      }),
    };
    writeFile({ set: { sdk } });

    expect(await startPage()).toEqual({ notices: {} });

    const cache = JSON.parse(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)!);
    expect(cache.currentAccountId).toBe('1-testnet');
    expect(cache.settings.isTestnet).toBe(true);
    expect(cache.accounts.byId).toEqual({
      '1-testnet': expect.objectContaining({ byChain: { solana: { address: 'file-solana' } } }),
    });
    expect(readFile('sdk')).toEqual(sdk);
  });

  it('lists no new wallet under the ID of a secret that a sign-out left to remove', async () => {
    await launch({});
    const cache = buildCache('Mine');
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, cache);
    const fingerprint = createHash('sha256').update(CIPHERTEXT).digest('hex');
    writeFile({
      set: {
        sdk: {
          ...FILE_WALLET,
          accounts: JSON.stringify({
            ...JSON.parse(FILE_WALLET.accounts),
            '0-mainnet': { type: 'bip39', byChain: { ton: { address: 'new-address', index: 0 } } },
          }),
        },
        enclave: { 'encryptedSecret#0-mainnet': JSON.stringify(CIPHERTEXT) },
        local: { 'enclave:pendingSecretRemovals': JSON.stringify(JSON.stringify([{ id: '0-mainnet', fingerprint }])) },
      },
    });

    expect(await startPage()).toEqual({ notices: {} });

    expect(readFile('enclave')).toEqual({});
    expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBe(cache);
  });

  it('drops the wallets of the cache when the file holds none, such as one salvaged empty', async () => {
    await launch({});
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, buildCache('Gone'));
    writeFile({ set: { local: { 'migration:embedded': JSON.stringify({ state: 'done' }) } } });

    await startPage();

    expect(JSON.parse(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)!).accounts).toEqual({ byId: {} });
  });

  it('does not open a stale wallet list when the reconciled cache cannot be saved', async () => {
    await launch({});
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, buildCache('Gone'));
    writeFile({ set: { local: { 'migration:embedded': JSON.stringify({ state: 'done' }) } } });
    const { setItem } = Storage.prototype;
    const quota = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function save(this: Storage, key, value) {
      if (key === GLOBAL_STATE_CACHE_KEY) throw new DOMException('Full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });

    try {
      expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });
    } finally {
      quota.mockRestore();
    }

    expect(page.confirmWalletStorageReady).not.toHaveBeenCalled();
    expect(await getIsActive()).toBe(false);
  });

  it('opens the wallet at every start when the reconciled cache fits only without the network data', async () => {
    await launch({});
    const byId = {
      '5-mainnet': { type: 'view', title: 'Mine', byChain: { ton: { address: 'file-address' } } },
      '10-mainnet': { type: 'view', title: 'Second', byChain: { ton: { address: 'second-address' } } },
    };
    const accountState = { savedAddresses: [{ name: 'Friend', address: 'friend-address', chain: 'ton' }] };
    const deposit = {
      id: 'deposit:local',
      kind: 'transaction',
      extra: { perpsDeposit: { status: 'pending', swapId: 'swap-1', depositAddress: 'deposit-address' } },
    };
    const cache = {
      stateVersion: 68,
      currentAccountId: '5-mainnet',
      accounts: { byId },
      byAccountId: {
        '5-mainnet': {
          ...accountState,
          activities: {
            byId: { 'deposit:local': deposit, sent: { id: 'sent', kind: 'transaction' } },
            idsMain: ['deposit:local', 'sent'],
            localActivityIds: ['deposit:local'],
          },
          balances: { bySlug: { toncoin: '1' } },
          stakingHistory: [{ timestamp: 1, profit: '1' }],
        },
      },
      tokenInfo: { byTokenId: { toncoin: { symbol: 'TON' } } },
      tokenPriceHistory: { byTokenId: { toncoin: { '1D': [[1, 2]] } } },
      tokenDetails: { byTokenId: { toncoin: { description: 'Toncoin' } } },
    };
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(cache));
    writeFile({
      set: {
        sdk: {
          ...FILE_WALLET,
          accounts: JSON.stringify({
            ...JSON.parse(FILE_WALLET.accounts),
            '10-mainnet': { type: 'view', byChain: { ton: { address: 'second-address', index: 0 } } },
          }),
          currentAccountId: '"10-mainnet"',
        },
      },
    });
    const { setItem } = Storage.prototype;
    const quota = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function save(this: Storage, key, value) {
      if (key === GLOBAL_STATE_CACHE_KEY && value.length > (this.getItem(key)?.length ?? 0)) {
        throw new DOMException('Full', 'QuotaExceededError');
      }

      setItem.call(this, key, value);
    });

    try {
      expect(await startPage()).toEqual({ notices: {} });
      expect(await startPage()).toEqual({ notices: {} });
    } finally {
      quota.mockRestore();
    }

    expect(JSON.parse(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)!)).toEqual({
      stateVersion: 68,
      currentAccountId: '10-mainnet',
      accounts: { byId },
      byAccountId: {
        '5-mainnet': {
          ...accountState,
          activities: { byId: { 'deposit:local': deposit }, localActivityIds: ['deposit:local'] },
        },
      },
      tokenInfo: cache.tokenInfo,
    });
  });

  it('leaves out a handed over cache of a later bundle', async () => {
    await launch({});
    const ownCache = buildCache('Own');
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, ownCache);
    writeHandoff('file://', '{"stateVersion":999}');

    await startPage();

    expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBe(ownCache);
    expect(readFile('local', ['uiCacheHandoff'])).toEqual({});
  });

  it.each([
    ['of a later bundle', '{"stateVersion":999}'],
    ['without a readable version', '{"stateVer'],
  ])('adds a view wallet of the file to its own cache when it leaves out a cache %s', async (_, cache) => {
    await launch({});
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, CACHE_WITHOUT_WALLETS);
    writeHandoff('file://', cache);

    await startPage();

    expect(JSON.parse(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)!).accounts).toEqual({
      byId: { '5-mainnet': { title: 'My Wallet', type: 'view', byChain: { ton: { address: 'file-address' } } } },
    });
  });

  it('adds a view wallet of the file to its own cache when the handed over cache does not fit', async () => {
    await launch({});
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, CACHE_WITHOUT_WALLETS);
    const handedCache = buildCache('Mine');
    writeHandoff('file://', handedCache);
    const { setItem } = Storage.prototype;
    const quota = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function save(this: Storage, key, value) {
      if (value === handedCache) throw new DOMException('Full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });

    await startPage();
    quota.mockRestore();

    expect(JSON.parse(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)!).accounts).toEqual({
      byId: { '5-mainnet': { title: 'My Wallet', type: 'view', byChain: { ton: { address: 'file-address' } } } },
    });
  });

  it('sends the switch back when it cannot take the cache for SDK data too old to compare', async () => {
    await launch({});
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, buildCache('Own'));
    const handedCache = buildCache('Mine');
    const sdk = {
      stateVersion: '18',
      accounts: JSON.stringify({ '0-mainnet': { type: 'ton', byChain: {}, mnemonicEncrypted: 'ciphertext' } }),
    };
    writeFile({ set: { sdk, local: { uiCacheHandoff: JSON.stringify({ origin: 'file://', cache: handedCache }) } } });
    const { setItem } = Storage.prototype;
    const quota = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function save(this: Storage, key, value) {
      if (value === handedCache) throw new DOMException('Full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });

    try {
      expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });
    } finally {
      quota.mockRestore();
    }

    expect(page.confirmWalletStorageReady).not.toHaveBeenCalled();
    expect(readFile('local', ['uiCacheHandoff'])).not.toEqual({});
    expect(readFile('sdk')).toEqual(sdk);
  });

  it('takes the handed over cache without the network data when only that fits', async () => {
    await launch({});
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, buildCache('Own'));
    const handedCache = JSON.stringify({
      ...JSON.parse(buildCache('Mine')),
      tokenPriceHistory: { byTokenId: { toncoin: { '1D': [[1, 2]] } } },
    });
    const sdk = {
      stateVersion: '18',
      accounts: JSON.stringify({ '0-mainnet': { type: 'ton', byChain: {}, mnemonicEncrypted: 'ciphertext' } }),
    };
    writeFile({ set: { sdk, local: { uiCacheHandoff: JSON.stringify({ origin: 'file://', cache: handedCache }) } } });
    const { setItem } = Storage.prototype;
    const quota = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function save(this: Storage, key, value) {
      if (value === handedCache) throw new DOMException('Full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });

    try {
      expect(await startPage()).toEqual({ notices: {} });
    } finally {
      quota.mockRestore();
    }

    expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBe(buildCache('Mine'));
    expect(readFile('local', ['uiCacheHandoff'])).toEqual({});
  });

  it('adds a view wallet of the file at the next start when no cache could be saved', async () => {
    await launch({});
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, CACHE_WITHOUT_WALLETS);
    writeHandoff('file://', buildCache('Mine'));
    const { setItem } = Storage.prototype;
    const quota = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function save(this: Storage, key, value) {
      if (key === GLOBAL_STATE_CACHE_KEY) throw new DOMException('Full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });

    try {
      expect(await startPage()).toEqual({ screen: { reason: 'walletStorageUnavailable' } });
    } finally {
      quota.mockRestore();
    }

    expect(await startPage()).toEqual({ notices: {} });

    expect(JSON.parse(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)!).accounts.byId).toHaveProperty('5-mainnet');
    expect(readFile('local', ['uiCacheHandoff'])).toEqual({});
  });

  it.each([
    ['the token ID migration journal', TOKEN_MIGRATION_JOURNAL_KEY],
    ['the Agent records', AGENT_THREADS_KEY],
  ])('keeps a view wallet of the file out of the cache it took when it cannot save %s', async (_, failingKey) => {
    await launch({});
    writeFile({
      set: {
        sdk: FILE_WALLET,
        local: {
          uiCacheHandoff: JSON.stringify({
            origin: 'file://',
            cache: CACHE_WITHOUT_WALLETS,
            journal: '[]',
            agentRecords: { [AGENT_THREADS_KEY]: '{"thread-1":5}' },
          }),
        },
      },
    });
    const { setItem } = Storage.prototype;
    const quota = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function save(this: Storage, key, value) {
      if (key === failingKey) throw new DOMException('Full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });

    const start = await startPage();
    quota.mockRestore();

    expect(start).toEqual({ notices: {} });
    expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBe(CACHE_WITHOUT_WALLETS);
  });

  it.each([
    ['its own hand-over', JSON.stringify({ origin: window.location.origin, cache: buildCache('Own') })],
    ['a hand-over that is not a record', '"damaged"'],
  ])('keeps a view wallet of the file out of its own cache after %s', async (_, handoff) => {
    await launch({});
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, CACHE_WITHOUT_WALLETS);
    writeFile({ set: { sdk: FILE_WALLET, local: { uiCacheHandoff: handoff } } });

    await startPage();

    expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBe(CACHE_WITHOUT_WALLETS);
  });

  it('builds anew a view wallet under a reused ID when it leaves out a cache of a later bundle', async () => {
    await launch({});
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify({
      stateVersion: 68,
      accounts: { byId: { '5-mainnet': { type: 'view', title: 'Old', byChain: { ton: { address: 'old-address' } } } } },
      byAccountId: { '5-mainnet': { currentTokenSlug: 'usdt' } },
    }));
    writeHandoff('file://', '{"stateVersion":999}');

    await startPage();

    expect(JSON.parse(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)!)).toEqual({
      stateVersion: 68,
      currentAccountId: '5-mainnet',
      accounts: {
        byId: { '5-mainnet': { title: 'My Wallet', type: 'view', byChain: { ton: { address: 'file-address' } } } },
      },
      byAccountId: { '5-mainnet': {} },
    });
  });
});
