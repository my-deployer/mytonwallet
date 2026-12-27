import '../../../../util/bigintPatch';

import { WalletKit } from '@reown/walletkit';
import { Core } from '@walletconnect/core';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { DappProtocolConfig } from '../../types';

import Deferred from '../../../../util/Deferred';
import { createFakeWindow, createPageStorageApi } from '../../../../../tests/helpers/electronWindow';
import { closeWalletStorage, openWalletStorage, readWalletStorage } from '../../../../electron/walletStorage';
import { setupWalletStorageHandlers } from '../../../../electron/walletStorageIpc';
import { createWalletConnectFileStorage } from './fileStorage';
import { createWalletConnectAdapter } from './index';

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
jest.mock('../../../../electron/ipcSecurity', () => ({ validateIpcSender: jest.fn() }));
jest.mock('../../../../electron/autoUpdates', () => ({ AUTO_UPDATE_SETTING_KEY: 'autoUpdate' }));
jest.mock('../../../../electron/utils', () => ({
  EMBEDDED_URL: 'file:///app/index.html',
  IS_MAC_OS: false,
  IS_PREVIEW: false,
  get mainWindow() {
    return mockWindow;
  },
  store: { get: () => false, set: () => undefined },
}));
jest.mock('@reown/walletkit', () => ({ WalletKit: { init: jest.fn() } }));
jest.mock('@walletconnect/core', () => ({ Core: jest.fn() }));
jest.mock('../../../../config', () => ({
  ...jest.requireActual('../../../../config'),
  WALLET_CONNECT_PROJECT_ID: 'test-project',
}));
jest.mock('../../../chains', () => ({ __esModule: true, default: {} }));
jest.mock('../../../chains/evm/util/client', () => ({}));
jest.mock('../../../common/accounts', () => ({}));
jest.mock('../../../common/dappPromises', () => ({}));
jest.mock('../../../common/helpers', () => ({}));
jest.mock('../../../hooks', () => ({}));
jest.mock('../../../methods/dapps', () => ({}));
jest.mock('./evmTransaction', () => ({}));
jest.mock('./payMapping', () => ({}));
jest.mock('../../../../util/windowProvider/connector', () => ({
  callWindow: (name: string, ...args: unknown[]) => Promise.resolve()
    .then(() => (jest.requireActual('../../../../util/windowProvider/methods'))[name](...args)),
}));

const KEYCHAIN_KEY = 'wc@2:core:0.3//keychain';
const KEYCHAIN = { client_ed25519_seed: '5e6d', 'topic-1': 'a1b2' };
const SESSIONS = [{ topic: 'topic-1', expiry: 1_800_000_000, peer: { metadata: { url: 'https://dapp.example' } } }];

let page: ReturnType<typeof createPageStorageApi>;

beforeAll(() => {
  setupWalletStorageHandlers();
});

beforeEach(() => {
  mockUserData = fs.mkdtempSync(join(tmpdir(), 'mtw-walletconnect-storage-'));
  const fakeWindow = createFakeWindow();
  fakeWindow.mainFrame.url = 'file:///app/index.html';
  mockWindow = fakeWindow.window;
  page = createPageStorageApi(mockHandlers, fakeWindow.window.webContents, fakeWindow.mainFrame);
  window.electron = page;
  openWalletStorage();
});

afterEach(() => {
  closeWalletStorage();
  window.electron = undefined;
  fs.rmSync(mockUserData, { recursive: true, force: true });
});

describe('WalletConnect storage in the file of the desktop shell', () => {
  it('reads back what WalletConnect writes, as JSON texts', async () => {
    const storage = createWalletConnectFileStorage();

    await storage.setItem(KEYCHAIN_KEY, KEYCHAIN);
    await storage.setItem('wc@2:client:0.3//session', SESSIONS);
    await storage.setItem('WALLETCONNECT_CLIENT_ID', 'did:key:z6Mk');
    await storage.setItem('text', '123');
    await storage.setItem('count', 7);

    expect(readWalletStorage('walletConnect')).toEqual({
      'wc@2:core:0.3:keychain': '{"client_ed25519_seed":"5e6d","topic-1":"a1b2"}',
      'wc@2:client:0.3:session':
        '[{"topic":"topic-1","expiry":1800000000,"peer":{"metadata":{"url":"https://dapp.example"}}}]',
      WALLETCONNECT_CLIENT_ID: '"did:key:z6Mk"',
      text: '"123"',
      count: '7',
    });

    const restarted = createWalletConnectFileStorage();
    expect(await restarted.getItem(KEYCHAIN_KEY)).toEqual(KEYCHAIN);
    expect(await restarted.getItem('wc@2:client:0.3//session')).toEqual(SESSIONS);
    expect(await restarted.getItem('WALLETCONNECT_CLIENT_ID')).toBe('did:key:z6Mk');
    expect(await restarted.getItem('text')).toBe('123');
    expect(await restarted.getItem('count')).toBe(7);
    expect(await restarted.getItem('wc@2:core:0.3//history')).toBeUndefined();
    expect((await restarted.getKeys()).sort()).toEqual([
      'WALLETCONNECT_CLIENT_ID', 'count', 'text', 'wc@2:client:0.3:session', 'wc@2:core:0.3:keychain',
    ]);
    expect(await restarted.getEntries()).toContainEqual(['wc@2:core:0.3:keychain', KEYCHAIN]);
  });

  it('writes a bigint as the default storage does with the patched `toJSON`', async () => {
    const storage = createWalletConnectFileStorage();

    await storage.setItem('request', { id: 1n });

    expect(readWalletStorage('walletConnect')).toEqual({ request: '{"id":"bigint:1"}' });
    expect(await createWalletConnectFileStorage().getItem('request')).toEqual({ id: 'bigint:1' });
  });

  it('finds a key of a moved database under the key WalletConnect asks for', async () => {
    await window.electron!.writeWalletStorage!({ set: { walletConnect: { 'wc@2:core:0.3:keychain': '{"a":"1"}' } } });
    const storage = createWalletConnectFileStorage();

    expect(await storage.getItem(KEYCHAIN_KEY)).toEqual({ a: '1' });

    await storage.removeItem(KEYCHAIN_KEY);

    expect(readWalletStorage('walletConnect')).toEqual({});
    expect(await storage.getKeys()).toEqual([]);
  });

  it('resolves a write once the file holds it', async () => {
    const storage = createWalletConnectFileStorage();
    await storage.getKeys();

    const writing = storage.setItem(KEYCHAIN_KEY, KEYCHAIN);
    expect(readWalletStorage('walletConnect')).toEqual({});
    await writing;

    expect(readWalletStorage('walletConnect')).toEqual({ 'wc@2:core:0.3:keychain': JSON.stringify(KEYCHAIN) });
  });

  it('removes a key, also when WalletConnect sets it to `undefined`', async () => {
    const storage = createWalletConnectFileStorage();
    await storage.setItem(KEYCHAIN_KEY, KEYCHAIN);
    await storage.setItem('WALLETCONNECT_CLIENT_ID', 'did:key:z6Mk');

    await storage.removeItem(KEYCHAIN_KEY);
    await storage.setItem('WALLETCONNECT_CLIENT_ID', undefined);

    expect(readWalletStorage('walletConnect')).toEqual({});
    expect(await createWalletConnectFileStorage().getItem(KEYCHAIN_KEY)).toBeUndefined();
  });

  it('does not write a text the file already holds, and waits for the same text in flight', async () => {
    await window.electron!.writeWalletStorage!({ set: { walletConnect: { 'wc@2:core:0.3:keychain': '{"a":"1"}' } } });
    page.writeWalletStorage.mockClear();
    const storage = createWalletConnectFileStorage();

    await storage.setItem(KEYCHAIN_KEY, { a: '1' });
    await storage.removeItem('wc@2:core:0.3//history');
    expect(page.writeWalletStorage).not.toHaveBeenCalled();

    const first = storage.setItem(KEYCHAIN_KEY, { a: '2' });
    const second = storage.setItem(KEYCHAIN_KEY, { a: '2' });
    await second;

    expect(readWalletStorage('walletConnect')).toEqual({ 'wc@2:core:0.3:keychain': '{"a":"2"}' });
    expect(page.writeWalletStorage).toHaveBeenCalledTimes(1);
    await first;
  });

  it('keeps the last change when a previous write of the same key is delayed', async () => {
    const storage = createWalletConnectFileStorage();
    const write = page.writeWalletStorage.getMockImplementation()!;
    const gate = new Deferred();
    page.writeWalletStorage.mockImplementationOnce(async (changes) => {
      await gate.promise;
      return write(changes);
    });

    const setting = storage.setItem(KEYCHAIN_KEY, KEYCHAIN);
    const removing = storage.removeItem(KEYCHAIN_KEY);
    await storage.setItem('another', 1);
    gate.resolve();
    await Promise.all([setting, removing]);

    expect(await storage.getItem(KEYCHAIN_KEY)).toBeUndefined();
    expect(await createWalletConnectFileStorage().getItem(KEYCHAIN_KEY)).toBeUndefined();
  });

  it('rejects a write when the disk is full, and sends the same text again later', async () => {
    const storage = createWalletConnectFileStorage();
    await storage.getKeys();
    const writeWalletStorage = page.writeWalletStorage.getMockImplementation()!;
    page.writeWalletStorage.mockImplementationOnce(() => Promise.reject(
      new Error('Error invoking remote method \'write-wallet-storage\': Error: database or disk is full'),
    ));

    const refused = storage.setItem(KEYCHAIN_KEY, KEYCHAIN);
    const waiting = storage.setItem(KEYCHAIN_KEY, KEYCHAIN);

    await expect(refused).rejects.toThrow('database or disk is full');
    await expect(waiting).rejects.toThrow('database or disk is full');
    expect(readWalletStorage('walletConnect')).toEqual({});
    expect(await storage.getItem(KEYCHAIN_KEY)).toBeUndefined();
    expect(await storage.getEntries()).toEqual([]);

    page.writeWalletStorage.mockImplementation(writeWalletStorage);
    await storage.setItem(KEYCHAIN_KEY, KEYCHAIN);

    expect(readWalletStorage('walletConnect')).toEqual({ 'wc@2:core:0.3:keychain': JSON.stringify(KEYCHAIN) });
  });

  it('rejects a write the shell refuses with an error that does not carry the value', async () => {
    const storage = createWalletConnectFileStorage();

    const error = await storage.setItem('k'.repeat(1025), KEYCHAIN).catch((err: Error) => err);

    expect((error as Error).message).toContain('Invalid wallet storage key');
    expect((error as Error).message).not.toContain('5e6d');
    expect(readWalletStorage('walletConnect')).toEqual({});
  });

  it('reads the area again after a read that failed', async () => {
    await window.electron!.writeWalletStorage!({ set: { walletConnect: { 'wc@2:core:0.3:keychain': '{"a":"1"}' } } });
    const readWalletStorageMock = page.readWalletStorage.getMockImplementation()!;
    page.readWalletStorage.mockImplementationOnce(() => Promise.reject(new Error('WalletStorage: unavailable')));
    const storage = createWalletConnectFileStorage();

    await expect(storage.getItem(KEYCHAIN_KEY)).rejects.toThrow('WalletStorage: unavailable');
    page.readWalletStorage.mockImplementation(readWalletStorageMock);

    expect(await storage.getItem(KEYCHAIN_KEY)).toEqual({ a: '1' });
  });
});

describe('the storage the adapter gives WalletConnect', () => {
  beforeAll(() => {
    if (typeof globalThis.indexedDB === 'undefined') {
      Object.defineProperty(globalThis, 'indexedDB', { value: {}, configurable: true });
    }
  });

  beforeEach(() => {
    jest.mocked(Core).mockClear();
    jest.mocked(WalletKit.init).mockResolvedValue(
      { on: jest.fn() } as unknown as Awaited<ReturnType<typeof WalletKit.init>>,
    );
  });

  it('keeps WalletConnect in the file when the page has moved it there', async () => {
    await window.electron!.writeWalletStorage!({ set: { walletConnect: { 'wc@2:core:0.3:keychain': '{"a":"1"}' } } });

    await createWalletConnectAdapter().init(buildConfig({ type: 'electron', isWalletConnectIncluded: true }));

    const [[options]] = jest.mocked(Core).mock.calls;
    expect(options?.projectId).toBe('test-project');
    expect(await options?.storage?.getItem(KEYCHAIN_KEY)).toEqual({ a: '1' });
  });

  it.each([
    ['the wallet is in the file but WalletConnect is not', { type: 'electron' as const }],
    ['the app has no file', undefined],
  ])('leaves WalletConnect on its default storage when %s', async (_, storage) => {
    await createWalletConnectAdapter().init(buildConfig(storage));

    expect(jest.mocked(Core).mock.calls).toEqual([[{ projectId: 'test-project' }]]);
  });
});

function buildConfig(storage?: DappProtocolConfig['env']['storage']) {
  return { onUpdate: jest.fn(), env: { storage } } as unknown as DappProtocolConfig;
}
