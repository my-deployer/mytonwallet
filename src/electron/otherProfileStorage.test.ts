import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FakeBrowserStorage } from '../../tests/helpers/electronWindow';
import type { OtherProfileStorage, WalletStorageChanges } from './types';
import { ElectronAction } from './types';

import { BASE_URL } from '../config';
import { createFakeReaderWindows, createFakeWindow, createIpcCaller } from '../../tests/helpers/electronWindow';
import { createFakeIndexedDb } from '../../tests/helpers/fakeIndexedDb';
import addonWalletStorageKeys from '../addons/walletStorageKeys';
import { EMBEDDED_URL } from './utils';
import { openInitialProfile, switchAutoUpdates } from './walletProfiles';
import { closeWalletStorage } from './walletStorage';
import { setupWalletStorageHandlers } from './walletStorageIpc';

const mockHandlers = new Map<string, (...args: any[]) => unknown>();
const mockSettings = new Map<string, unknown>();
const mockApp = { isPackaged: true, getPath: () => mockUserData };
const mockEnvironment = { isPreview: false };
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
jest.mock('./ipcSecurity', () => ({ validateIpcSender: jest.fn() }));
jest.mock('./autoUpdates', () => ({ AUTO_UPDATE_SETTING_KEY: 'autoUpdate' }));
jest.mock('./utils', () => {
  const { pathToFileURL } = jest.requireActual('url');

  return {
    EMBEDDED_URL: pathToFileURL('/Applications/My Wallet.app/Contents/Resources/app/dist/index.html').href,
    IS_FIRST_RUN: false,
    IS_MAC_OS: false,
    get IS_PREVIEW() {
      return mockEnvironment.isPreview;
    },
    get mainWindow() {
      return mockWindow;
    },
    store: {
      get: (key: string) => mockSettings.get(key),
      set: (key: string, value: unknown) => mockSettings.set(key, value),
    },
  };
});

const HOSTED_URL = new URL(BASE_URL).href;
const HOSTED_ORIGIN = new URL(BASE_URL).origin;
const SDK_DB = 'keyval-store';
const ENCLAVE_DB = 'enclave';
const ACCOUNTS = { '0-mainnet': { type: 'bip39', byChain: { ton: { address: 'ton-address', index: 0 } } } };
const CIPHERTEXT = '000000000000000000000000:c2VhbGVk';
const CACHE = '{"stateVersion":68,"accounts":{"byId":{}}}';
// A clearing runs far fewer timers before it removes the records, and one that never does must not loop for good
const MAX_CLEARING_TIMERS = 100;

let fakeWindow: ReturnType<typeof createFakeWindow>;
let invoke: ReturnType<typeof createIpcCaller>;
let profiles: Map<string, FakeBrowserStorage>;

beforeAll(() => {
  setupWalletStorageHandlers();
});

beforeEach(() => {
  mockUserData = fs.mkdtempSync(join(tmpdir(), 'mtw-other-profile-'));
  mockApp.isPackaged = true;
  mockEnvironment.isPreview = false;
  mockSettings.set('autoUpdate', false);
  profiles = new Map();
  mockReaders = createFakeReaderWindows((origin) => getProfile(origin));
  fakeWindow = createFakeWindow();
  mockWindow = fakeWindow.window;
  invoke = createIpcCaller(mockHandlers, fakeWindow.window.webContents);
  openInitialProfile();
});

afterEach(() => {
  jest.useRealTimers();
  closeWalletStorage();
  fs.rmSync(mockUserData, { recursive: true, force: true });
});

function getProfile(origin: string) {
  if (!profiles.has(origin)) profiles.set(origin, { idb: createFakeIndexedDb(), localStorage: new Map() });
  return profiles.get(origin)!;
}

function fillProfile(origin: string, databases: Parameters<typeof createFakeIndexedDb>[0], local = {}) {
  profiles.set(origin, { idb: createFakeIndexedDb(databases), localStorage: new Map(Object.entries(local)) });
  return profiles.get(origin)!;
}

function fillWallet(origin: string) {
  return fillProfile(origin, {
    [SDK_DB]: { keyval: { accounts: ACCOUNTS, stateVersion: 23 } },
    [ENCLAVE_DB]: {
      enclave: { 'encryptedMasterKey:auth-passcode': CIPHERTEXT, 'encryptedSecret#0-mainnet': CIPHERTEXT },
    },
  }, {
    'enclave:passcodeFailures': '1:1700000000000',
    'mytonwallet-global-state': CACHE,
    other: 'unrelated',
  });
}

function openPage(url: string) {
  void fakeWindow.window.loadURL(url);
  return fakeWindow.mainFrame;
}

function readOtherProfile(frame: unknown): Promise<OtherProfileStorage> {
  return invoke(ElectronAction.READ_OTHER_PROFILE_STORAGE, frame);
}

async function clearOtherProfile(frame: unknown, hash: unknown): Promise<boolean> {
  const { revision } = await invoke(ElectronAction.READ_WALLET_FOR_CLEANUP, frame);
  return invoke(ElectronAction.CLEAR_OTHER_PROFILE_WALLET_COPY, frame, hash, revision);
}

async function readHash(frame: unknown) {
  const storage = await readOtherProfile(frame);
  if (storage.status !== 'found') throw new Error(`The other profile is ${storage.status}`);

  return storage.hash;
}

describe('reading the other profile', () => {
  it('reads the hosted profile for the embedded page as JSON texts', async () => {
    fillWallet(HOSTED_ORIGIN);

    expect(await readOtherProfile(openPage(EMBEDDED_URL))).toEqual({
      status: 'found',
      snapshot: {
        origin: HOSTED_ORIGIN,
        sdk: { accounts: JSON.stringify(ACCOUNTS), stateVersion: '23' },
        enclave: {
          'encryptedMasterKey:auth-passcode': JSON.stringify(CIPHERTEXT),
          'encryptedSecret#0-mainnet': JSON.stringify(CIPHERTEXT),
        },
        local: {
          'enclave:passcodeFailures': '"1:1700000000000"',
          'mytonwallet-global-state': JSON.stringify(CACHE),
        },
        lostKeys: { sdk: [], enclave: [] },
      },
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(mockReaders.windows[0].loadURL).toHaveBeenCalledWith(
      'data:text/html,<!DOCTYPE html>', { baseURLForDataURL: HOSTED_URL },
    );
  });

  it('reads the embedded profile for the hosted page', async () => {
    fillWallet('file://');

    const storage = await readOtherProfile(openPage(HOSTED_URL));

    expect(storage).toMatchObject({ status: 'found', snapshot: { origin: 'file://' } });
    expect(mockReaders.windows[0].loadURL).toHaveBeenCalledWith(
      'data:text/html,<!DOCTYPE html>', { baseURLForDataURL: EMBEDDED_URL },
    );
  });

  it('reads in a hidden sandboxed window of the main session that can neither navigate nor open windows', async () => {
    fillWallet(HOSTED_ORIGIN);

    await readOtherProfile(openPage(EMBEDDED_URL));

    const [reader] = mockReaders.windows;
    expect(reader.options).toEqual({
      show: false,
      webPreferences: { sandbox: true, session: fakeWindow.window.webContents.session, spellcheck: false },
    });
    expect(reader.webContents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' });
    const navigation = { preventDefault: jest.fn() };
    reader.listeners.get('will-navigate')!(navigation, 'https://mywallet.example/');
    expect(navigation.preventDefault).toHaveBeenCalled();
    expect(reader.isDestroyed).toBe(true);
  });

  it('marks the engine of the other profile on the disk before it opens IndexedDB', async () => {
    const profile = fillWallet(HOSTED_ORIGIN);

    await readOtherProfile(openPage(EMBEDDED_URL));

    expect(profile.localStorage.get('mtw-idb-engine')).toBe('142');
    expect(mockReaders.windows[0].webContents.session.flushStorageData).toHaveBeenCalled();
  });

  it('answers that a profile without records is empty, and creates no database there', async () => {
    const profile = getProfile(HOSTED_ORIGIN);

    expect(await readOtherProfile(openPage(EMBEDDED_URL))).toEqual({ status: 'empty' });
    expect(profile.idb.databases.size).toBe(0);
  });

  it.each([
    ['an unpackaged app', () => {
      mockApp.isPackaged = false;
      return 'http://localhost:4321/';
    }],
    ['a preview', () => {
      mockEnvironment.isPreview = true;
      return EMBEDDED_URL;
    }],
  ])('has nothing to read in %s', async (_, prepare) => {
    fillWallet(HOSTED_ORIGIN);
    fillWallet('file://');
    const url = prepare();

    expect(await readOtherProfile(openPage(url))).toEqual({ status: 'empty' });
    expect(mockReaders.windows).toHaveLength(0);
  });

  it('names the keys whose values JSON cannot carry', async () => {
    const sdk = new Map<IDBValidKey, unknown>([
      ['accounts', { '0-mainnet': { type: 'view', byChain: {}, index: 1n } }],
      ['created', new Date(0)],
      ['sparse', Array(2)],
      ['balance', Number.NaN],
      [1, 'number key'],
      ['removed', undefined],
      ['langCode', 'en'],
    ]);
    const profile = fillProfile(HOSTED_ORIGIN, { [ENCLAVE_DB]: { enclave: { 'encryptedSecret#0-mainnet': 1n } } });
    profile.idb.databases.set(SDK_DB, new Map([['keyval', sdk]]));

    const storage = await readOtherProfile(openPage(EMBEDDED_URL));

    expect(storage).toMatchObject({
      status: 'found',
      snapshot: {
        sdk: { langCode: '"en"' },
        enclave: {},
        lostKeys: {
          sdk: ['accounts', 'created', 'sparse', 'balance', 'a key of another type'],
          enclave: ['encryptedSecret#0-mainnet'],
        },
      },
    });
  });

  it('reads nothing from a profile that a newer engine has used', async () => {
    const profile = fillWallet(HOSTED_ORIGIN);
    profile.localStorage.set('mtw-idb-engine', '150');

    expect(await readOtherProfile(openPage(EMBEDDED_URL))).toEqual({ status: 'unreadable' });
    expect(mockReaders.windows[0].frame.executeJavaScript).toHaveBeenCalledTimes(1);
    expect(mockReaders.windows[0].isDestroyed).toBe(true);
  });

  it('reads nothing from a document of another origin', async () => {
    fillWallet(HOSTED_ORIGIN);
    mockReaders.reportOrigin('https://mywallet.example');

    expect(await readOtherProfile(openPage(EMBEDDED_URL))).toEqual({ status: 'unreadable' });
    expect(mockReaders.windows[0].frame.executeJavaScript).not.toHaveBeenCalled();
  });

  it('gives up on a reader that does not answer, and destroys it', async () => {
    fillWallet(HOSTED_ORIGIN);
    jest.useFakeTimers();
    mockReaders.hang();

    const storage = readOtherProfile(openPage(EMBEDDED_URL));
    await jest.advanceTimersByTimeAsync(15_000);

    expect(await storage).toEqual({ status: 'unreadable' });
    expect(mockReaders.windows[0].isDestroyed).toBe(true);
  });

  it('reads nothing while the shell switches the profile', async () => {
    fillWallet('file://');
    const embedded = openPage(EMBEDDED_URL);
    await invoke(ElectronAction.CONFIRM_WALLET_STORAGE_READY, embedded);
    expect(await switchAutoUpdates(embedded as any, true)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve));

    expect(await readOtherProfile(fakeWindow.mainFrame)).toEqual({ status: 'unreadable' });
    expect(mockReaders.windows).toHaveLength(0);

    await invoke(ElectronAction.CONFIRM_WALLET_STORAGE_READY, fakeWindow.mainFrame);
  });

  it('reads nothing while the shell checks the site before it switches', async () => {
    fillWallet(HOSTED_ORIGIN);
    const embedded = openPage(EMBEDDED_URL);
    await invoke(ElectronAction.CONFIRM_WALLET_STORAGE_READY, embedded);
    let answer: NoneToVoidFunction = () => undefined;
    jest.mocked(fakeWindow.window.webContents.session.fetch).mockImplementationOnce(() => new Promise((resolve) => {
      answer = () => resolve({ ok: true } as Response);
    }));
    const isSwitching = switchAutoUpdates(embedded as any, true);

    expect(await readOtherProfile(embedded)).toEqual({ status: 'unreadable' });
    expect(mockReaders.windows).toHaveLength(0);

    answer();
    expect(await isSwitching).toBe(true);
    await new Promise((resolve) => setTimeout(resolve));
    await invoke(ElectronAction.CONFIRM_WALLET_STORAGE_READY, fakeWindow.mainFrame);
  });

  it('refuses a caller that is not a wallet page', async () => {
    await expect(readOtherProfile(openPage('https://mywallet.example/')))
      .rejects.toThrow('Invalid wallet storage caller');
  });
});

describe('clearing the copy of the other profile', () => {
  it('clears the copy that still gives the hash, and keeps the UI cache', async () => {
    const profile = fillWallet(HOSTED_ORIGIN);
    const frame = openPage(EMBEDDED_URL);

    expect(await clearOtherProfile(frame, await readHash(frame))).toBe(true);

    expect(profile.idb.read(SDK_DB, 'keyval')).toEqual({});
    expect(profile.idb.read(ENCLAVE_DB, 'enclave')).toEqual({});
    expect(Object.fromEntries(profile.localStorage)).toEqual({
      'mytonwallet-global-state': CACHE,
      other: 'unrelated',
      'mtw-idb-engine': '142',
      'mtw-wallet-in-file': '1',
    });
    expect(mockReaders.windows[1].webContents.session.flushStorageData).toHaveBeenCalled();
  });

  it('waits for the other profile to finish clearing before opening it', async () => {
    const profile = fillWallet('file://');
    const frame = openPage(HOSTED_URL);
    await invoke(ElectronAction.CONFIRM_WALLET_STORAGE_READY, frame);
    const hash = await readHash(frame);

    jest.useFakeTimers();
    const clearing = clearOtherProfile(frame, hash);
    await jest.advanceTimersByTimeAsync(40);
    expect(profile.localStorage.get('mtw-wallet-in-file')).toBe('1');
    const switching = switchAutoUpdates(frame as any, false);
    await jest.advanceTimersByTimeAsync(100);
    expect(frame.url).toBe(HOSTED_URL);

    await jest.advanceTimersByTimeAsync(500);
    expect(await clearing).toBe(true);
    expect(await switching).toBe(true);
    expect(profile.idb.read(SDK_DB, 'keyval')).toEqual({});
    expect(profile.idb.read(ENCLAVE_DB, 'enclave')).toEqual({});
    expect(frame.url).toBe(EMBEDDED_URL);
    await invoke(ElectronAction.CONFIRM_WALLET_STORAGE_READY, fakeWindow.mainFrame);
  });

  it('puts the mark on the disk before it clears the copy', async () => {
    fillWallet(HOSTED_ORIGIN);
    const frame = openPage(EMBEDDED_URL);

    expect(await clearOtherProfile(frame, await readHash(frame))).toBe(true);

    const { frame: readerFrame, webContents } = mockReaders.windows[1];
    const { calls, invocationCallOrder } = readerFrame.executeJavaScript.mock;
    const findOrder = (part: string) => invocationCallOrder[calls.findIndex(([script]) => script.includes(part))];
    const markOrder = findOrder('"mtw-wallet-in-file", \'1\'');
    const clearOrder = findOrder('.clear()');
    const flushOrders = webContents.session.flushStorageData.mock.invocationCallOrder;

    expect(flushOrders.some((order) => order > markOrder && order < clearOrder)).toBe(true);
  });

  it.each(['encryptedSecret#1-mainnet', '__proto__'])('keeps a copy when %s was added after the read', async (key) => {
    const profile = fillWallet(HOSTED_ORIGIN);
    const frame = openPage(EMBEDDED_URL);
    const hash = await readHash(frame);
    profile.idb.databases.get(ENCLAVE_DB)!.get('enclave')!.set(key, CIPHERTEXT);

    expect(await clearOtherProfile(frame, hash)).toBe(false);

    expect(Object.keys(profile.idb.read(ENCLAVE_DB, 'enclave'))).toHaveLength(3);
    expect(profile.localStorage.get('enclave:passcodeFailures')).toBe('1:1700000000000');
  });

  it.each<[string, WalletStorageChanges]>([
    ['an Enclave record', { set: { enclave: { 'encryptedMasterKey:auth-passcode': '"wrapped again"' } } }],
    ['a wallet key from before the account list', { set: { sdk: { mnemonicsEncrypted: '{}' } } }],
    ...addonWalletStorageKeys.map((key): [string, WalletStorageChanges] => [key, { set: { sdk: { [key]: '{}' } } }]),
    ['an operation record', { set: { sdk: { longOperations: '{}' } } }],
  ])('keeps the copy when %s of the file changes during the clearing', async (_, changes) => {
    const profile = fillWallet(HOSTED_ORIGIN);
    const frame = openPage(EMBEDDED_URL);
    const hash = await readHash(frame);

    jest.useFakeTimers();
    const clearing = clearOtherProfile(frame, hash);
    await jest.advanceTimersByTimeAsync(40);
    expect(profile.localStorage.get('mtw-wallet-in-file')).toBe('1');
    await invoke(ElectronAction.WRITE_WALLET_STORAGE, frame, changes);
    await jest.advanceTimersByTimeAsync(1000);

    expect(await clearing).toBe(false);
    expect(Object.keys(profile.idb.read(ENCLAVE_DB, 'enclave'))).toHaveLength(2);
  });

  it('keeps wallet writes in order until both profiles finish clearing', async () => {
    const profile = fillWallet(HOSTED_ORIGIN);
    const frame = openPage(EMBEDDED_URL);
    const hash = await readHash(frame);
    const { revision } = await invoke(ElectronAction.READ_WALLET_FOR_CLEANUP, frame);

    jest.useFakeTimers();
    const { id } = await invoke(ElectronAction.BEGIN_OWN_WALLET_CLEANUP, frame, revision);
    const first = invoke(ElectronAction.WRITE_WALLET_STORAGE, frame, {
      set: { sdk: { accounts: JSON.stringify(ACCOUNTS) } },
    });

    const clearing = clearOtherProfile(frame, hash);
    const checkIsClearing = () => mockReaders.windows[1]?.frame.executeJavaScript.mock.calls
      .some(([script]) => script.includes('.clear()'));
    for (let step = 0; step < MAX_CLEARING_TIMERS && !checkIsClearing(); step++) {
      await jest.advanceTimersToNextTimerAsync();
    }
    expect(checkIsClearing()).toBe(true);
    expect(Object.keys(profile.idb.read(ENCLAVE_DB, 'enclave'))).toHaveLength(2);

    const second = invoke(ElectronAction.WRITE_WALLET_STORAGE, frame, { set: { sdk: { accounts: '{}' } } });
    await invoke(ElectronAction.END_OWN_WALLET_CLEANUP, frame, id);
    expect(await invoke(ElectronAction.READ_WALLET_STORAGE, frame, 'sdk')).toEqual({});

    await jest.advanceTimersByTimeAsync(1000);
    expect(await clearing).toBe(true);
    await Promise.all([first, second]);
    expect(await invoke(ElectronAction.READ_WALLET_STORAGE, frame, 'sdk')).toEqual({ accounts: '{}' });
  });

  it('leaves the copy when IndexedDB opens for clearing after the storage reader timed out', async () => {
    const profile = fillWallet(HOSTED_ORIGIN);
    const frame = openPage(EMBEDDED_URL);
    const hash = await readHash(frame);

    jest.useFakeTimers();
    const clearing = clearOtherProfile(frame, hash).catch((err: unknown) => err);
    await jest.advanceTimersByTimeAsync(40);
    expect(profile.localStorage.get('mtw-wallet-in-file')).toBe('1');
    profile.idb.delayOpen(16_000);

    await jest.advanceTimersByTimeAsync(15_000);
    expect(await clearing).toBeInstanceOf(Error);
    await invoke(ElectronAction.WRITE_WALLET_STORAGE, frame, { set: { sdk: { accounts: '{}' } } });
    await jest.advanceTimersByTimeAsync(35_000);

    expect(Object.keys(profile.idb.read(ENCLAVE_DB, 'enclave'))).toHaveLength(2);
    expect(profile.idb.read(SDK_DB, 'keyval').accounts).toEqual(ACCOUNTS);
    expect(profile.localStorage.get('enclave:passcodeFailures')).toBe('1:1700000000000');
  });

  it('lets wallet writes through again when the clearing does not answer in time', async () => {
    const profile = fillWallet(HOSTED_ORIGIN);
    const frame = openPage(EMBEDDED_URL);
    const hash = await readHash(frame);

    jest.useFakeTimers();
    const clearing = clearOtherProfile(frame, hash).catch((err: unknown) => err);
    await jest.advanceTimersByTimeAsync(40);
    expect(profile.localStorage.get('mtw-wallet-in-file')).toBe('1');
    mockReaders.hang();
    await jest.advanceTimersByTimeAsync(15_000);
    expect(await clearing).toBeInstanceOf(Error);

    await invoke(ElectronAction.WRITE_WALLET_STORAGE, frame, { set: { sdk: { accounts: '{}' } } });
    expect(await invoke(ElectronAction.READ_WALLET_STORAGE, frame, 'sdk')).toEqual({ accounts: '{}' });
  });

  it('gives the same hash for the same records', async () => {
    fillWallet(HOSTED_ORIGIN);
    const frame = openPage(EMBEDDED_URL);

    expect(await readHash(frame)).toBe(await readHash(frame));
  });

  it('refuses a hash that is not a SHA-256', async () => {
    fillWallet(HOSTED_ORIGIN);

    await expect(clearOtherProfile(openPage(EMBEDDED_URL), 'all')).rejects.toThrow('Invalid wallet copy hash');
    expect(mockReaders.windows).toHaveLength(0);
  });
});
