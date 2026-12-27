import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createFakeWindow, createPageStorageApi } from '../../tests/helpers/electronWindow';
import { createFakeIndexedDb } from '../../tests/helpers/fakeIndexedDb';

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

jest.mock('./windowProvider/connector', () => ({
  callWindow: (name: string, ...args: unknown[]) => Promise.resolve()
    .then(() => (jest.requireActual('./windowProvider/methods'))[name](...args)),
}));

const EMBEDDED_URL = 'file:///Applications/My%20Wallet.app/Contents/Resources/app/dist/index.html';
const WC_DB = 'WALLET_CONNECT_V2_INDEXED_DB';
const WC_STORE = 'keyvaluestorage';
const SDK_DB = 'keyval-store';
const RECORD_KEY = 'walletConnectStorage:http://localhost';
const IMPORT_KEY = 'walletConnectImport';
const WC_DATABASE = {
  'wc@2:core:0.3:keychain': '{"client_ed25519_seed":"5e6d","topic-1":"a1b2"}',
  'wc@2:client:0.3:session': '[{"topic":"topic-1","expiry":1800000000}]',
  WALLETCONNECT_CLIENT_ID: 'did:key:z6Mk',
};
const WC_AREA = {
  'wc@2:core:0.3:keychain': '{"client_ed25519_seed":"5e6d","topic-1":"a1b2"}',
  'wc@2:client:0.3:session': '[{"topic":"topic-1","expiry":1800000000}]',
  WALLETCONNECT_CLIENT_ID: '"did:key:z6Mk"',
};
const CLIENT_SEED = '0101010101010101010101010101010101010101010101010101010101010101';
const CLIENT_ID = 'did:key:z6Mkon3Necd6NkkyfoGoHxid2znGc59LU3K7mubaRcFbLfLX';
const FILE_WALLET = {
  accounts: JSON.stringify({ '5-mainnet': { type: 'view', byChain: { ton: { address: 'file-address', index: 0 } } } }),
  stateVersion: '23',
};
const FILE_CONFIG = { type: 'electron' };
const FILE_CONFIG_WITH_WALLET_CONNECT = { type: 'electron', isWalletConnectIncluded: true };

let startup: Startup;
let shellStorage: ShellStorage;
let idb: ReturnType<typeof createFakeIndexedDb>;
let page: ReturnType<typeof createPageStorageApi>;

async function launch(browser: Parameters<typeof createFakeIndexedDb>[0] = {}) {
  idb = createFakeIndexedDb(browser);
  await restart();
}

async function restart() {
  Object.defineProperty(window, 'indexedDB', { value: idb.indexedDB, configurable: true });
  shellStorage?.closeWalletStorage();
  page.readWalletStorage.mockClear();
  page.writeWalletStorage.mockClear();

  jest.resetModules();
  shellStorage = await import('../electron/walletStorage');
  (await import('../electron/walletStorageIpc')).setupWalletStorageHandlers();
  startup = await import('./electronWalletStartup');
}

function startPage() {
  return startup.startElectronWalletStorage();
}

async function startPageAndWait() {
  jest.useFakeTimers();
  try {
    const starting = startPage();
    await jest.advanceTimersByTimeAsync(10_000);
    return await starting;
  } finally {
    jest.useRealTimers();
  }
}

function writeFile(changes: Parameters<ShellStorage['writeWalletStorage']>[0]) {
  shellStorage.openWalletStorage();
  shellStorage.writeWalletStorage(changes);
}

function readFile(area: 'sdk' | 'walletConnect' | 'local', keys?: string[]) {
  shellStorage.openWalletStorage();
  return shellStorage.readWalletStorage(area, keys);
}

function readRecord() {
  const { [RECORD_KEY]: record } = readFile('local', [RECORD_KEY]);
  return record ? JSON.parse(record) : undefined;
}

async function getStorageConfig() {
  return (await import('./electronWalletStorage')).getApiStorageConfig();
}

function listWrites() {
  return page.writeWalletStorage.mock.calls.map(([changes]) => changes as { set?: Record<string, AnyLiteral> });
}

beforeEach(() => {
  mockUserData = fs.mkdtempSync(join(tmpdir(), 'mtw-walletconnect-move-'));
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

describe('moving the WalletConnect storage into the file', () => {
  it('moves the database of the profile into an empty area in one transaction, then deletes the database', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    writeFile({ set: { sdk: FILE_WALLET } });

    expect(await startPage()).toEqual({ notices: {} });

    expect(readFile('walletConnect')).toEqual(WC_AREA);
    expect(readFile('local', [IMPORT_KEY])).toEqual({});
    expect(listWrites()).toContainEqual({
      set: { walletConnect: WC_AREA, local: { [IMPORT_KEY]: JSON.stringify(location.origin) } },
    });
    expect(readRecord()).toMatchObject({ state: 'done' });
    expect(idb.databases.has(WC_DB)).toBe(false);
    expect(readFile('local', ['migration:embedded'])).toEqual({
      'migration:embedded': expect.stringContaining('"state":"done"'),
    });
    expect(await getStorageConfig()).toEqual(FILE_CONFIG_WITH_WALLET_CONNECT);
  });

  it('preserves every string key and leaves out a record whose value is not a text', async () => {
    const key = '__proto__';
    await launch({ [WC_DB]: { [WC_STORE]: { ...WC_DATABASE, [key]: 'entry', stray: 5 } } });
    writeFile({ set: { sdk: FILE_WALLET } });

    await startPage();

    expect(readFile('walletConnect')).toEqual({ ...WC_AREA, [key]: '"entry"' });
    expect(await getStorageConfig()).toEqual(FILE_CONFIG_WITH_WALLET_CONNECT);
  });

  it('deletes the database of a profile that finds the area taken, and keeps the area', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    writeFile({ set: { sdk: FILE_WALLET, walletConnect: { 'wc@2:core:0.3:keychain': '{"other":"1"}' } } });

    await startPage();

    expect(readFile('walletConnect')).toEqual({ 'wc@2:core:0.3:keychain': '{"other":"1"}' });
    expect(idb.databases.has(WC_DB)).toBe(false);
    expect(readRecord()).toMatchObject({ state: 'done' });
    expect(await getStorageConfig()).toEqual(FILE_CONFIG_WITH_WALLET_CONNECT);
  });

  it('records the move without creating a database that is not there', async () => {
    await launch({});
    writeFile({ set: { sdk: FILE_WALLET } });

    await startPage();

    expect(idb.databases.has(WC_DB)).toBe(false);
    expect(readFile('walletConnect')).toEqual({});
    expect(readRecord()).toMatchObject({ state: 'done' });
    expect(await getStorageConfig()).toEqual(FILE_CONFIG_WITH_WALLET_CONNECT);
  });

  it('stays on IndexedDB and changes nothing when the database does not read', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    writeFile({ set: { sdk: FILE_WALLET } });
    idb.failOpen(WC_DB);

    expect(await startPage()).toEqual({ notices: {} });

    expect(readFile('walletConnect')).toEqual({});
    expect(readRecord()).toBeUndefined();
    expect(idb.read(WC_DB, WC_STORE)).toEqual(WC_DATABASE);
    expect(await getStorageConfig()).toEqual(FILE_CONFIG);
  });

  it('stays on IndexedDB and deletes nothing when the disk fills up during the move', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    writeFile({ set: { sdk: FILE_WALLET } });
    const write = page.writeWalletStorage.getMockImplementation()!;
    const diskFull = new Error(
      'Error invoking remote method \'write-wallet-storage\': Error: database or disk is full',
    );
    page.writeWalletStorage.mockImplementation((changes: any) => (
      changes.set?.walletConnect ? Promise.reject(diskFull) : write(changes)
    ));

    expect(await startPage()).toEqual({ notices: {} });

    expect(readFile('walletConnect')).toEqual({});
    expect(readRecord()).toBeUndefined();
    expect(idb.read(WC_DB, WC_STORE)).toEqual(WC_DATABASE);
    expect(await getStorageConfig()).toEqual(FILE_CONFIG);
  });

  it('rolls back a move that does not read back, and stays on IndexedDB', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    writeFile({ set: { sdk: FILE_WALLET } });
    const read = page.readWalletStorage.getMockImplementation()!;
    page.readWalletStorage.mockImplementation(async (area: string, keys?: string[]) => {
      const texts = await read(area, keys);
      return area === 'walletConnect' && texts.WALLETCONNECT_CLIENT_ID
        ? { ...texts, WALLETCONNECT_CLIENT_ID: '"did:key:other"' }
        : texts;
    });

    expect(await startPage()).toEqual({ notices: {} });

    expect(readFile('walletConnect')).toEqual({});
    expect(readRecord()).toBeUndefined();
    expect(idb.read(WC_DB, WC_STORE)).toEqual(WC_DATABASE);
    expect(await getStorageConfig()).toEqual(FILE_CONFIG);
  });

  it('keeps both clients separate while the other profile still has to verify its import', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    const otherClient = { 'wc@2:core:0.3:keychain': '{"other":"1"}' };
    const pending = { [IMPORT_KEY]: JSON.stringify('file://') };
    writeFile({ set: { sdk: FILE_WALLET, walletConnect: otherClient, local: pending } });

    expect(await startPage()).toEqual({ notices: {} });

    expect(idb.read(WC_DB, WC_STORE)).toEqual(WC_DATABASE);
    expect(await getStorageConfig()).toEqual(FILE_CONFIG);
    expect(readFile('walletConnect')).toEqual(otherClient);
    expect(readFile('local', [IMPORT_KEY, RECORD_KEY])).toEqual(pending);
  });

  it.each([true, false])('keeps sessions removed before verification with a remaining ID: %s', async (hasId) => {
    const browser = hasId ? { WALLETCONNECT_CLIENT_ID: WC_DATABASE.WALLETCONNECT_CLIENT_ID } : {};
    await launch({ [WC_DB]: { [WC_STORE]: browser } });
    writeFile({
      set: { sdk: FILE_WALLET, walletConnect: WC_AREA, local: { [IMPORT_KEY]: JSON.stringify(location.origin) } },
    });
    page.openWalletStorage.mockResolvedValueOnce({ status: 'ready', isProfileSwitchDue: true });

    expect(await startPage()).toEqual({ notices: {} });

    expect(readFile('walletConnect')).toEqual({});
    expect(readFile('local', [IMPORT_KEY, RECORD_KEY])).toEqual({});
    expect(idb.databases.has(WC_DB)).toBe(true);
    expect(idb.read(WC_DB, WC_STORE)).toEqual(browser);
    expect(await getStorageConfig()).toEqual(FILE_CONFIG);
  });

  it('finishes at the next start a move that a quit cut short, without moving the database again', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    writeFile({
      set: { sdk: FILE_WALLET, walletConnect: WC_AREA, local: { [RECORD_KEY]: '{"state":"imported","at":1}' } },
    });

    await startPage();

    expect(readFile('walletConnect')).toEqual(WC_AREA);
    expect(listWrites().filter(({ set }) => set?.walletConnect)).toEqual([]);
    expect(idb.databases.has(WC_DB)).toBe(false);
    expect(readRecord()).toMatchObject({ state: 'done' });
    expect(await getStorageConfig()).toEqual(FILE_CONFIG_WITH_WALLET_CONNECT);
  });

  it('finishes a move whose database a quit left deleted', async () => {
    await launch({});
    writeFile({
      set: { sdk: FILE_WALLET, walletConnect: WC_AREA, local: { [RECORD_KEY]: '{"state":"imported","at":1}' } },
    });

    await startPage();

    expect(readFile('walletConnect')).toEqual(WC_AREA);
    expect(readRecord()).toMatchObject({ state: 'done' });
    expect(await getStorageConfig()).toEqual(FILE_CONFIG_WITH_WALLET_CONNECT);
  });

  it('rolls back an unconfirmed move that differs from the database, and stays on IndexedDB', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    writeFile({
      set: {
        sdk: FILE_WALLET,
        walletConnect: { ...WC_AREA, 'wc@2:core:0.3:keychain': '{"other":"1"}' },
        local: { [RECORD_KEY]: '{"state":"imported","at":1}' },
      },
    });

    await startPage();

    expect(readFile('walletConnect')).toEqual({});
    expect(readRecord()).toBeUndefined();
    expect(idb.read(WC_DB, WC_STORE)).toEqual(WC_DATABASE);
    expect(await getStorageConfig()).toEqual(FILE_CONFIG);
  });

  it('keeps WalletConnect on the file while a replaced page holds the database, and finishes later', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    writeFile({ set: { sdk: FILE_WALLET } });
    idb.holdOpen(WC_DB);

    expect(await startPageAndWait()).toEqual({ notices: {} });

    expect(await getStorageConfig()).toEqual(FILE_CONFIG_WITH_WALLET_CONNECT);
    expect(readFile('walletConnect')).toEqual(WC_AREA);
    expect(readRecord()).toMatchObject({ state: 'moved' });

    idb.release(WC_DB);
    await new Promise((resolve) => setTimeout(resolve));
    expect(idb.databases.has(WC_DB)).toBe(false);

    await restart();
    await startPage();

    expect(readFile('walletConnect')).toEqual(WC_AREA);
    expect(readRecord()).toMatchObject({ state: 'done' });
    expect(await getStorageConfig()).toEqual(FILE_CONFIG_WITH_WALLET_CONNECT);
  });

  it('deletes a database that outlived the move without comparing the area changed since', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    writeFile({ set: { sdk: FILE_WALLET } });
    idb.failNextDelete(WC_DB);

    await startPage();

    expect(readRecord()).toMatchObject({ state: 'moved' });
    expect(idb.read(WC_DB, WC_STORE)).toEqual(WC_DATABASE);
    expect(await getStorageConfig()).toEqual(FILE_CONFIG_WITH_WALLET_CONNECT);

    writeFile({ set: { walletConnect: { 'wc@2:core:0.3:keychain': '{"changed":"1"}' } } });
    await restart();
    await startPage();

    expect(readFile('walletConnect')).toEqual({ ...WC_AREA, 'wc@2:core:0.3:keychain': '{"changed":"1"}' });
    expect(idb.databases.has(WC_DB)).toBe(false);
    expect(readRecord()).toMatchObject({ state: 'done' });
    expect(await getStorageConfig()).toEqual(FILE_CONFIG_WITH_WALLET_CONNECT);
  });

  it('keeps WalletConnect on the file when the area is taken and the database is not deleted', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    writeFile({ set: { sdk: FILE_WALLET, walletConnect: { 'wc@2:core:0.3:keychain': '{"other":"1"}' } } });
    idb.failNextDelete(WC_DB);

    await startPage();

    expect(readRecord()).toMatchObject({ state: 'moved' });
    expect(idb.read(WC_DB, WC_STORE)).toEqual(WC_DATABASE);
    expect(await getStorageConfig()).toEqual(FILE_CONFIG_WITH_WALLET_CONNECT);
  });

  it.each([
    { isTaken: true, start: { isSwitchingProfile: true } },
    { isTaken: false, start: { screen: { reason: 'siteUnavailable' } } },
  ])('takes no area on a page that is about to switch to the hosted profile (switch taken: $isTaken)', async ({
    isTaken, start,
  }) => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    writeFile({ set: { sdk: FILE_WALLET } });
    const open = page.openWalletStorage.getMockImplementation()!;
    page.openWalletStorage.mockImplementationOnce(async () => ({ ...await open(), isProfileSwitchDue: true }));
    window.electron = { ...window.electron, setIsAutoUpdateEnabled: jest.fn(() => Promise.resolve(isTaken)) };

    expect(await startPage()).toEqual(start);

    expect(readFile('walletConnect')).toEqual({});
    expect(readRecord()).toBeUndefined();
    expect(idb.read(WC_DB, WC_STORE)).toEqual(WC_DATABASE);
    expect(await getStorageConfig()).toEqual(FILE_CONFIG);
  });

  it('keeps the moved client when the automatic switch fails and this page starts the app', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    writeFile({ set: { sdk: FILE_WALLET } });
    await startPage();
    await restart();

    page.openWalletStorage.mockResolvedValueOnce({ status: 'ready', isProfileSwitchDue: true });
    window.electron = { ...window.electron, setIsAutoUpdateEnabled: () => Promise.reject(new Error('Switch failed')) };

    expect(await startPage()).toEqual({ notices: {} });
    expect(await getStorageConfig()).toEqual(FILE_CONFIG_WITH_WALLET_CONNECT);
    expect(readFile('walletConnect')).toEqual(WC_AREA);
  });

  it('reads the record with the start, and touches neither the area nor the database after the move', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: { 'wc@2:core:0.3:keychain': '{"later":"1"}' } } });
    writeFile({
      set: {
        sdk: FILE_WALLET,
        walletConnect: WC_AREA,
        local: { [RECORD_KEY]: '{"state":"done","at":1}', 'migration:embedded': '{"state":"done","at":1}' },
      },
    });

    await startPage();

    const reads = page.readWalletStorage.mock.calls;
    expect(reads.filter(([area]) => area === 'walletConnect')).toEqual([]);
    expect(reads.filter(([, keys]) => keys?.includes(RECORD_KEY))).toEqual([
      ['local', ['keptDamagedCopies', RECORD_KEY, IMPORT_KEY]],
    ]);
    expect(page.writeWalletStorage).not.toHaveBeenCalled();
    expect(idb.read(WC_DB, WC_STORE)).toEqual({ 'wc@2:core:0.3:keychain': '{"later":"1"}' });
    expect(await getStorageConfig()).toEqual(FILE_CONFIG_WITH_WALLET_CONNECT);
  });

  it('takes a record of a later bundle as a finished move', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    writeFile({ set: { sdk: FILE_WALLET, local: { [RECORD_KEY]: '{"state":"merged","at":1}' } } });

    await startPage();

    expect(readFile('walletConnect')).toEqual({});
    expect(idb.read(WC_DB, WC_STORE)).toEqual(WC_DATABASE);
    expect(await getStorageConfig()).toEqual(FILE_CONFIG_WITH_WALLET_CONNECT);
  });

  it('leaves WalletConnect on IndexedDB when the wallet stays in the browser storage', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    idb.failOpen(SDK_DB);

    expect(await startPage()).toEqual({ notices: {} });

    expect(readFile('walletConnect')).toEqual({});
    expect(idb.read(WC_DB, WC_STORE)).toEqual(WC_DATABASE);
    expect(await getStorageConfig()).toBeUndefined();
  });

  it('leaves WalletConnect on IndexedDB in an older shell', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: WC_DATABASE } });
    window.electron = { restoreStorage: jest.fn(() => Promise.resolve()) };

    expect(await startPage()).toEqual({ notices: {} });

    expect(idb.read(WC_DB, WC_STORE)).toEqual(WC_DATABASE);
    expect(await getStorageConfig()).toBeUndefined();
  });

  it('gives WalletConnect the client of the moved database', async () => {
    await launch({ [WC_DB]: { [WC_STORE]: { 'wc@2:core:0.3:keychain': `{"client_ed25519_seed":"${CLIENT_SEED}"}` } } });
    writeFile({ set: { sdk: FILE_WALLET } });
    await startPage();
    const { Core } = await import('@walletconnect/core');
    const { createWalletConnectFileStorage } = await import('../api/dappProtocols/adapters/walletConnect/fileStorage');
    process.env.DISABLE_GLOBAL_CORE = 'true';

    try {
      const core = new Core({ projectId: 'test-project', storage: createWalletConnectFileStorage() });
      await core.crypto.init();

      expect(await core.crypto.getClientId()).toBe(CLIENT_ID);
    } finally {
      delete process.env.DISABLE_GLOBAL_CORE;
    }
  });
});
