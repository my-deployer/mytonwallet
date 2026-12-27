import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FakeBrowserStorage } from '../../../../tests/helpers/electronWindow';
import type { GlobalState } from '../../types';

import { BASE_URL } from '../../../config';
import { pause } from '../../../util/schedulers';
import {
  createFakeReaderWindows, createFakeWindow, createPageStorageApi,
} from '../../../../tests/helpers/electronWindow';
import { createFakeIndexedDb } from '../../../../tests/helpers/fakeIndexedDb';

type ShellStorage = typeof import('../../../electron/walletStorage');
type Databases = Parameters<typeof createFakeIndexedDb>[0];
type ActionHandler = (global: GlobalState, actions: AnyLiteral, payload?: any) => unknown;

const mockHandlers = new Map<string, (...args: any[]) => unknown>();
const mockActionHandlers = new Map<string, ActionHandler>();
const mockApp = { isPackaged: true, getPath: () => mockUserData };
const mockSdk = jest.fn();
let mockUserData: string;
let mockWindow: ReturnType<typeof createFakeWindow>['window'];
let mockReaders: ReturnType<typeof createFakeReaderWindows>;
let mockGlobal: GlobalState;
let mockActions: AnyLiteral;

jest.mock('electron', () => ({
  get app() {
    return mockApp;
  },
  get BrowserWindow() {
    return mockReaders.BrowserWindow;
  },
  ipcMain: { handle: (action: string, handler: (...args: any[]) => unknown) => mockHandlers.set(action, handler) },
}));
jest.mock('../../../../public/storageEngineGuard.js?raw', () => (
  jest.requireActual('fs').readFileSync(`${process.cwd()}/public/storageEngineGuard.js`, 'utf8')
));
jest.mock('../../../electron/ipcSecurity', () => ({ validateIpcSender: jest.fn() }));
jest.mock('../../../electron/autoUpdates', () => ({ AUTO_UPDATE_SETTING_KEY: 'autoUpdate' }));
jest.mock('../../../electron/utils', () => ({
  EMBEDDED_URL: 'file:///Applications/My%20Wallet.app/Contents/Resources/app/dist/index.html',
  IS_FIRST_RUN: false,
  IS_MAC_OS: false,
  IS_PREVIEW: false,
  get mainWindow() {
    return mockWindow;
  },
  store: { get: () => false, set: () => undefined },
}));
jest.mock('../../index', () => ({
  ...jest.requireActual('../../index'),
  addActionHandler: (name: string, handler: ActionHandler) => mockActionHandlers.set(name, handler),
  getGlobal: () => mockGlobal,
  setGlobal: (global: GlobalState) => {
    mockGlobal = global;
  },
  getActions: () => mockActions,
}));
jest.mock('../../../api', () => ({
  callApi: jest.fn(),
  callApiWithThrow: (...args: unknown[]) => mockSdk(...args),
}));
jest.mock('../../../enclave', () => ({ enclave: { reset: jest.fn(() => Promise.resolve()) } }));
jest.mock('../../../util/notificationSound', () => ({ initializeSounds: jest.fn() }));

const EMBEDDED_URL = 'file:///Applications/My%20Wallet.app/Contents/Resources/app/dist/index.html';
const HOSTED_ORIGIN = new URL(BASE_URL).origin;
const SDK_DB = 'keyval-store';
const ENCLAVE_DB = 'enclave';
const TON = { address: 'ton-address', publicKey: 'ton-key', index: 0 };
const ACCOUNTS = { '0-mainnet': { type: 'bip39', byChain: { ton: TON } } };
const OTHER_TON = { address: 'other-address', publicKey: 'other-key', index: 0 };
const OTHER_ACCOUNT = { type: 'bip39', byChain: { ton: OTHER_TON } };
const CIPHERTEXT = '000000000000000000000000:c2VhbGVk';
const ENCLAVE = {
  'encryptedMasterKey:auth-passcode': CIPHERTEXT,
  'PasscodeAuth:salt': 'salt',
  'PasscodeAuth:verifierSalt': 'verifier-salt',
  'PasscodeAuth:verifier': 'verifier',
  'encryptedSecret#0-mainnet': CIPHERTEXT,
};
const SDK = { accounts: ACCOUNTS, currentAccountId: '0-mainnet', stateVersion: 23 };
const WALLET_PROFILE = { [SDK_DB]: { keyval: SDK }, [ENCLAVE_DB]: { enclave: ENCLAVE } };
const OTHER_WALLET_PROFILE = {
  [SDK_DB]: { keyval: { ...SDK, accounts: { '0-mainnet': OTHER_ACCOUNT } } },
  [ENCLAVE_DB]: { enclave: { ...ENCLAVE, 'encryptedSecret#0-mainnet': 'another' } },
};
const OUTCOME_KEY = `otherProfileCopy:${window.location.origin}`;
const EXIT_TIMEOUT = 5_000;
const DISK_FULL = new Error('Error invoking remote method \'write-wallet-storage\': Error: database or disk is full');

let shellStorage: ShellStorage;
let idb: ReturnType<typeof createFakeIndexedDb>;
let page: ReturnType<typeof createPageStorageApi>;
let other: FakeBrowserStorage;
let copiesAtReset: { own: Record<string, unknown>; other: Record<string, unknown> } | undefined;

async function launch(browser: Databases = {}) {
  shellStorage?.closeWalletStorage();
  idb = createFakeIndexedDb(browser);
  Object.defineProperty(window, 'indexedDB', { value: idb.indexedDB, configurable: true });

  jest.resetModules();
  shellStorage = await import('../../../electron/walletStorage');
  (await import('../../../electron/walletStorageIpc')).setupWalletStorageHandlers();
}

async function startPage() {
  return (await import('../../../util/electronWalletStartup')).startElectronWalletStorage();
}

async function getCopies() {
  return import('../../../util/electronWalletCopies');
}

async function exitAllWallets() {
  await import('./initial');
  mockGlobal = {
    currentAccountId: '0-mainnet',
    accounts: {
      byId: { '0-mainnet': { title: 'Mine', type: 'mnemonic', byChain: { ton: { address: TON.address } } } },
    },
    byAccountId: { '0-mainnet': {} },
    settings: { isTestnet: false, byAccountId: {} },
  } as unknown as GlobalState;

  await mockActionHandlers.get('signOut')!(mockGlobal, mockActions, { level: 'network' });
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

function delayIndexedDb(ms: number) {
  const { indexedDB } = idb;

  function open(name: string) {
    const request: AnyLiteral = {};
    setTimeout(() => {
      const opening = indexedDB.open(name) as unknown as AnyLiteral;
      opening.onupgradeneeded = () => {
        Object.assign(request, { result: opening.result, transaction: opening.transaction });
        request.onupgradeneeded?.();
      };
      opening.onsuccess = () => {
        request.result = opening.result;
        request.onsuccess?.();
      };
      opening.onerror = () => {
        request.error = opening.error;
        request.onerror?.();
      };
    }, ms);

    return request;
  }

  Object.defineProperty(window, 'indexedDB', { value: { open }, configurable: true });
}

function expectFileEmptied() {
  expect(mockActions.afterSignOut).toHaveBeenCalledWith({ shouldReset: true });
  expect(readFile('sdk', ['accounts'])).toEqual({});
  expect(readFile('enclave')).toEqual({});
}

beforeEach(() => {
  mockUserData = fs.mkdtempSync(join(tmpdir(), 'mtw-wallet-exit-'));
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
  copiesAtReset = undefined;
  mockActions = {
    showError: jest.fn(), afterSignOut: jest.fn(), init: jest.fn(), deleteAllNotificationAccounts: jest.fn(),
  };
  mockSdk.mockReset().mockImplementation(async (name: string) => {
    if (name !== 'resetAccounts') throw new Error(`Unexpected SDK call ${name}`);

    copiesAtReset = { own: idb.read(ENCLAVE_DB, 'enclave'), other: other.idb.read(ENCLAVE_DB, 'enclave') };
    await page.writeWalletStorage({ set: { sdk: { accounts: null } }, clear: ['enclave'] }); // eslint-disable-line no-null/no-null
  });
});

afterEach(() => {
  jest.useRealTimers();
  shellStorage.closeWalletStorage();
  window.electron = undefined;
  fs.rmSync(mockUserData, { recursive: true, force: true });
});

describe('copies of the wallet at the exit from all wallets', () => {
  it('records a conflict with the kept copy after a failed exit saved the swap of this profile', async () => {
    const intent = { owner: '0x1234' };
    const early = { intent, transactions: [] };
    const signed = { intent, transactions: [{ kind: 'bridge', hash: 'signed' }] };
    const own = { ...WALLET_PROFILE, [SDK_DB]: { keyval: { ...SDK, layerzeroSwaps: { first: early } } } };
    const otherSdk = {
      ...SDK, accounts: { ...ACCOUNTS, '1-mainnet': OTHER_ACCOUNT }, layerzeroSwaps: { first: signed },
    };
    await launch(own);
    fillOther({
      [SDK_DB]: { keyval: otherSdk },
      [ENCLAVE_DB]: { enclave: { ...ENCLAVE, 'encryptedSecret#1-mainnet': CIPHERTEXT } },
    });
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();
    expect(readOutcome()).toBe('kept');

    await launch(own);
    await startPage();
    mockActions.showDialog = jest.fn();
    mockSdk.mockRejectedValueOnce(DISK_FULL);
    await exitAllWallets();
    expect(mockSdk).toHaveBeenCalledWith('resetAccounts');
    expect(readFile('sdk', ['accounts'])).toEqual(encodeValues({ accounts: ACCOUNTS }));
    expect(idb.read(SDK_DB, 'keyval')).toEqual({});

    await launch({});
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({ first: { conflictingJournals: [early, signed] } });
  });

  it('keeps unique LayerZero swaps in both copies until the exit saves them in the file', async () => {
    const own = { first: { hash: 'own' } };
    const otherSwaps = { second: { hash: 'other' } };
    const saved = { third: { hash: 'file' } };
    await launch({ ...WALLET_PROFILE, [SDK_DB]: { keyval: { ...SDK, layerzeroSwaps: own } } });
    fillOther({ ...WALLET_PROFILE, [SDK_DB]: { keyval: { ...SDK, layerzeroSwaps: otherSwaps } } });
    writeFile({ set: { sdk: encodeValues({ ...SDK, layerzeroSwaps: saved }), enclave: encodeValues(ENCLAVE) } });

    await startPage();
    await (await getCopies()).cleanUpWalletCopies();

    expect(idb.read(SDK_DB, 'keyval').layerzeroSwaps).toEqual(own);
    expect(other.idb.read(SDK_DB, 'keyval').layerzeroSwaps).toEqual(otherSwaps);
    expect(readFile('sdk', ['layerzeroSwaps'])).toEqual(encodeValues({ layerzeroSwaps: saved }));

    await exitAllWallets();

    expectFileEmptied();
    expect(copiesAtReset).toEqual({ own: {}, other: {} });
    expect(JSON.parse(readFile('sdk').layerzeroSwaps)).toEqual({ ...own, ...otherSwaps, ...saved });
  });

  it('removes the copies the cleanup has not reached before the file is emptied', async () => {
    await launch(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    fillOther(WALLET_PROFILE);
    await startPage();

    await exitAllWallets();

    expect(copiesAtReset).toEqual({ own: {}, other: {} });
    expect(other.idb.read(SDK_DB, 'keyval')).toEqual({});
    expect(idb.read(SDK_DB, 'keyval')).toEqual({});
    expect(readOutcome()).toBe('cleared');
    expectFileEmptied();
    expect(await (await getCopies()).findSavedWallet()).toBe(false);
  });

  it('does not offer the copy it removed when the disk does not take what became of it', async () => {
    await launch(WALLET_PROFILE);
    fillOther(WALLET_PROFILE);
    await startPage();
    page.writeWalletStorage.mockRejectedValueOnce(DISK_FULL);

    await exitAllWallets();

    expect(copiesAtReset?.other).toEqual({});
    expect(readOutcome()).toBeUndefined();
    expectFileEmptied();
    expect(await (await getCopies()).findSavedWallet()).toBe(false);
  });

  it('reads the other profile again when its read in this launch failed', async () => {
    await launch(WALLET_PROFILE);
    fillOther(WALLET_PROFILE, { 'mtw-idb-engine': '150' });
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);

    other.localStorage.delete('mtw-idb-engine');
    await exitAllWallets();

    expect(copiesAtReset?.other).toEqual({});
    expect(readOutcome()).toBe('cleared');
    expect(await (await getCopies()).findSavedWallet()).toBe(false);
  });

  it('keeps a copy with another wallet without reading it, and offers it after the exit', async () => {
    await launch(WALLET_PROFILE);
    fillOther(OTHER_WALLET_PROFILE);
    await startPage();
    await (await getCopies()).cleanUpWalletCopies();
    expect(readOutcome()).toBe('kept');

    await launch({});
    await startPage();
    await exitAllWallets();

    expect(mockReaders.windows).toHaveLength(1);
    expect(other.idb.read(SDK_DB, 'keyval')).toEqual(OTHER_WALLET_PROFILE[SDK_DB].keyval);
    expectFileEmptied();
    expect(await (await getCopies()).findSavedWallet()).toBe(true);
  });

  it('reads nothing in the other profile on a page the shell is about to leave', async () => {
    await launch(WALLET_PROFILE);
    fillOther(WALLET_PROFILE);
    const open = page.openWalletStorage.getMockImplementation()!;
    page.openWalletStorage.mockImplementationOnce(async () => ({ ...await open(), isProfileSwitchDue: true }));
    await startPage();

    await exitAllWallets();

    expect(mockReaders.windows).toHaveLength(0);
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expectFileEmptied();
  });
});

describe('an other profile that does not answer at the exit', () => {
  it('lets the exit go on after the limit, and leaves the copy', async () => {
    await launch(WALLET_PROFILE);
    fillOther(WALLET_PROFILE);
    await startPage();
    jest.useFakeTimers();
    mockReaders.hang();

    const exit = exitAllWallets();
    await jest.advanceTimersByTimeAsync(EXIT_TIMEOUT);
    await exit;

    expectFileEmptied();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });

  it('removes nothing in the other profile with a read that answers after the exit went on', async () => {
    await launch(WALLET_PROFILE);
    fillOther(WALLET_PROFILE);
    await startPage();
    jest.useFakeTimers();
    const read = page.readOtherProfileStorage.getMockImplementation()!;
    page.readOtherProfileStorage.mockImplementationOnce(async () => {
      await pause(EXIT_TIMEOUT + 1_000);
      return read();
    });

    const exit = exitAllWallets();
    await jest.advanceTimersByTimeAsync(EXIT_TIMEOUT);
    await exit;
    await jest.advanceTimersByTimeAsync(2_000);

    expectFileEmptied();
    expect(page.clearOtherProfileWalletCopy).not.toHaveBeenCalled();
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });

  it('keeps the other copy when IndexedDB opens for clearing after the exit deadline', async () => {
    await launch(WALLET_PROFILE);
    fillOther(WALLET_PROFILE, { 'mtw-idb-engine': '142' });
    await startPage();
    jest.useFakeTimers();

    const exit = exitAllWallets();
    await jest.advanceTimersByTimeAsync(40);
    expect(other.localStorage.get('mtw-wallet-in-file')).toBe('1');
    other.idb.delayOpen(EXIT_TIMEOUT + 1_000);

    await jest.advanceTimersByTimeAsync(20_000);
    await exit;

    expectFileEmptied();
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(other.idb.read(SDK_DB, 'keyval')).toEqual(SDK);
  });

  it('aborts both pending clear transactions when the exit deadline passes', async () => {
    await launch(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    fillOther(WALLET_PROFILE);
    await startPage();
    jest.useFakeTimers();
    idb.delayClear(EXIT_TIMEOUT + 1_000);
    other.idb.delayClear(EXIT_TIMEOUT + 1_000);

    const exit = exitAllWallets();
    await jest.advanceTimersByTimeAsync(EXIT_TIMEOUT);
    expectFileEmptied();
    await exit;

    await jest.advanceTimersByTimeAsync(20_000);
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(idb.read(SDK_DB, 'keyval')).toEqual(SDK);
  });

  it('keeps both copies when flushing their marks crosses the exit timeout', async () => {
    await launch(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    fillOther(WALLET_PROFILE, { 'mtw-idb-engine': '142' });
    await startPage();
    jest.useFakeTimers();
    window.electron!.flushStorage = () => pause(EXIT_TIMEOUT + 1_000);
    const read = page.readOtherProfileStorage.getMockImplementation()!;
    page.readOtherProfileStorage.mockImplementationOnce(async () => {
      const storage = await read();
      await pause(EXIT_TIMEOUT - 100);
      return storage;
    });

    const exit = exitAllWallets();
    await jest.advanceTimersByTimeAsync(EXIT_TIMEOUT);
    await exit;
    expectFileEmptied();
    expect(other.localStorage.get('mtw-wallet-in-file')).toBe('1');

    await jest.advanceTimersByTimeAsync(2_000);
    expect(other.idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
    expect(readOutcome()).toBeUndefined();
  });

  it('removes nothing in this profile when its storage answers after the exit went on', async () => {
    await launch(WALLET_PROFILE);
    writeFile({ set: { sdk: encodeValues(SDK), enclave: encodeValues(ENCLAVE) } });
    await startPage();
    jest.useFakeTimers();
    delayIndexedDb(EXIT_TIMEOUT + 1_000);

    const exit = exitAllWallets();
    await jest.advanceTimersByTimeAsync(EXIT_TIMEOUT);
    await exit;
    await jest.advanceTimersByTimeAsync(30_000);

    expectFileEmptied();
    expect(idb.read(SDK_DB, 'keyval')).toEqual(SDK);
    expect(idb.read(ENCLAVE_DB, 'enclave')).toEqual(ENCLAVE);
  });
});
