import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as windowMethods from '../../util/windowProvider/methods';
import { createFakeWindow, createPageStorageApi } from '../../../tests/helpers/electronWindow';
import { closeWalletStorage, openWalletStorage, readWalletStorage } from '../../electron/walletStorage';
import { setupWalletStorageHandlers } from '../../electron/walletStorageIpc';
import { createStorage, mutateStorageItem } from './index';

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
jest.mock('../../electron/ipcSecurity', () => ({ validateIpcSender: jest.fn() }));
jest.mock('../../electron/autoUpdates', () => ({ AUTO_UPDATE_SETTING_KEY: 'autoUpdate' }));
jest.mock('../../electron/utils', () => ({
  EMBEDDED_URL: 'file:///app/index.html',
  IS_MAC_OS: false,
  IS_PREVIEW: false,
  get mainWindow() {
    return mockWindow;
  },
  store: { get: () => false, set: () => undefined },
}));
jest.mock('../../util/windowProvider/connector', () => ({
  callWindow: (name: string, ...args: unknown[]) => Promise.resolve()
    .then(() => (jest.requireActual('../../util/windowProvider/methods'))[name](...args)),
}));

const ACCOUNTS = { '0-mainnet': { type: 'view', byChain: { ton: { address: 'view-address', index: 0 } } } };

const storage = createStorage({ type: 'electron' });

beforeAll(() => {
  setupWalletStorageHandlers();
});

beforeEach(() => {
  mockUserData = fs.mkdtempSync(join(tmpdir(), 'mtw-sdk-storage-'));
  const fakeWindow = createFakeWindow();
  fakeWindow.mainFrame.url = 'file:///app/index.html';
  mockWindow = fakeWindow.window;
  window.electron = createPageStorageApi(mockHandlers, fakeWindow.window.webContents, fakeWindow.mainFrame);
  openWalletStorage();
});

afterEach(() => {
  closeWalletStorage();
  window.electron = undefined;
  fs.rmSync(mockUserData, { recursive: true, force: true });
});

describe('SDK storage in the file of the desktop shell', () => {
  it('keeps both LayerZero swaps when two updates start together', async () => {
    await Promise.all([
      mutateStorageItem(storage, 'layerzeroSwaps', (current) => ({ ...current, first: { hash: 'one' } })),
      mutateStorageItem(storage, 'layerzeroSwaps', (current) => ({ ...current, second: { hash: 'two' } })),
    ]);

    expect(await storage.getItem('layerzeroSwaps')).toEqual({ first: { hash: 'one' }, second: { hash: 'two' } });
  });

  it('keeps both versions of a migrated swap out of reach while the SDK updates other swaps', async () => {
    const conflict = { conflictingJournals: [{ transactions: [] }, { transactions: [{ hash: 'signed' }] }] };
    const other = { hash: 'other' };
    const added = { hash: 'new' };
    await storage.setItem('layerzeroSwaps', { first: conflict, second: other });

    expect(await storage.getItem('layerzeroSwaps')).toEqual({ second: other });
    await expect(mutateStorageItem(storage, 'layerzeroSwaps', (current) => ({ ...current, first: added })))
      .rejects.toThrow('conflict');

    await mutateStorageItem(storage, 'layerzeroSwaps', (current) => ({ ...current, third: added }));
    expect(await storage.getItem('layerzeroSwaps')).toEqual({ second: other, third: added });
    expect(JSON.parse(readWalletStorage('sdk').layerzeroSwaps)).toEqual({
      first: conflict, second: other, third: added,
    });
  });

  it('reads back what it writes', async () => {
    await storage.setItem('accounts', ACCOUNTS);
    await storage.setMany!({ currentAccountId: '0-mainnet', stateVersion: 23 });

    expect(await storage.getItem('accounts')).toEqual(ACCOUNTS);
    expect(await storage.getItem('clientId')).toBeUndefined();
    expect(await storage.getMany!(['currentAccountId', 'clientId'])).toEqual({ currentAccountId: '0-mainnet' });
    expect(await storage.getAll!()).toEqual({ accounts: ACCOUNTS, currentAccountId: '0-mainnet', stateVersion: 23 });
  });

  it('reads back a text that looks like a tagged bigint as the same text', async () => {
    const dapps = { 'https://dapp.example': { name: 'bigint:wallet', iconUrl: 'bigint:123' } };

    await storage.setItem('dapps', dapps);

    expect(await storage.getItem('dapps')).toEqual(dapps);
    expect(await storage.getAll!()).toEqual({ dapps });
  });

  it('removes a key, also when it is set to `undefined`', async () => {
    await storage.setMany!({ currentAccountId: '0-mainnet', stateVersion: 23 });

    await storage.removeItem('currentAccountId');
    await storage.setItem('stateVersion', undefined);

    expect(await storage.getAll!()).toEqual({});
  });

  it('clears its own area only', async () => {
    await window.electron!.writeWalletStorage!({ set: { enclave: { 'PasscodeAuth:salt': '"c2FsdA=="' } } });
    await storage.setItem('accounts', ACCOUNTS);

    await storage.clear();

    expect(readWalletStorage('sdk')).toEqual({});
    expect(readWalletStorage('enclave')).toEqual({ 'PasscodeAuth:salt': '"c2FsdA=="' });
  });

  it('keeps the Enclave and the records of the window out of reach of the worker', () => {
    expect(() => windowMethods.walletStorageRead('enclave' as 'sdk')).toThrow('Invalid wallet storage area');
    expect(() => windowMethods.walletStorageWrite('local' as 'sdk', { cache: '{}' }))
      .toThrow('Invalid wallet storage area');
  });
});
