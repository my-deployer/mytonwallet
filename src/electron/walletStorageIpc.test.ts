import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ElectronAction } from './types';

import { BASE_URL } from '../config';
import { createFakeWindow, createIpcCaller } from '../../tests/helpers/electronWindow';
import { EMBEDDED_URL } from './utils';
import { openInitialProfile } from './walletProfiles';
import { closeWalletStorage } from './walletStorage';
import { setupWalletStorageHandlers } from './walletStorageIpc';

const mockHandlers = new Map<string, (...args: any[]) => unknown>();
const mockSettings = new Map<string, unknown>();
const mockApp = { isPackaged: true, getPath: () => mockUserData };
let mockUserData: string;
let mockWindow: ReturnType<typeof createFakeWindow>['window'];

jest.mock('electron', () => ({
  get app() {
    return mockApp;
  },
  ipcMain: { handle: (action: string, handler: (...args: any[]) => unknown) => mockHandlers.set(action, handler) },
}));
jest.mock('./ipcSecurity', () => ({ validateIpcSender: jest.fn() }));
jest.mock('./autoUpdates', () => ({ AUTO_UPDATE_SETTING_KEY: 'autoUpdate' }));
jest.mock('./utils', () => {
  const { pathToFileURL } = jest.requireActual('url');

  return {
    EMBEDDED_URL: pathToFileURL('/Applications/My Wallet.app/Contents/Resources/app/dist/index.html').href,
    IS_FIRST_RUN: false,
    IS_MAC_OS: false,
    IS_PREVIEW: false,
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

let fakeWindow: ReturnType<typeof createFakeWindow>;
let invoke: ReturnType<typeof createIpcCaller>;

beforeAll(() => {
  setupWalletStorageHandlers();
});

beforeEach(() => {
  mockUserData = fs.mkdtempSync(join(tmpdir(), 'mtw-wallet-storage-ipc-'));
  mockApp.isPackaged = true;
  mockSettings.set('autoUpdate', false);
  fakeWindow = createFakeWindow();
  mockWindow = fakeWindow.window;
  invoke = createIpcCaller(mockHandlers, fakeWindow.window.webContents);
  openInitialProfile();
});

afterEach(() => {
  closeWalletStorage();
  fs.rmSync(mockUserData, { recursive: true, force: true });
});

function openPage(url: string) {
  void fakeWindow.window.loadURL(url);
  return fakeWindow.mainFrame;
}

describe('wallet storage IPC', () => {
  it('opens the file for the main frame of a wallet page and keeps what it writes', async () => {
    const frame = openPage(EMBEDDED_URL);

    expect(await invoke(ElectronAction.OPEN_WALLET_STORAGE, frame)).toEqual({ status: 'ready' });
    await invoke(ElectronAction.WRITE_WALLET_STORAGE, frame, { set: { sdk: { langCode: '"en"' } } });
    expect(await invoke(ElectronAction.READ_WALLET_STORAGE, frame, 'sdk')).toEqual({ langCode: '"en"' });
  });

  it('accepts the page after it has changed its hash or query', async () => {
    const frame = openPage(EMBEDDED_URL);
    frame.url = `${EMBEDDED_URL}?a=1#settings`;

    expect(await invoke(ElectronAction.READ_WALLET_STORAGE, frame, 'sdk')).toEqual({});
  });

  it('refuses a nested frame of the wallet page', async () => {
    openPage(EMBEDDED_URL);
    const nestedFrame = { url: EMBEDDED_URL, detached: false };

    await expect(invoke(ElectronAction.OPEN_WALLET_STORAGE, nestedFrame))
      .rejects.toThrow('Invalid wallet storage caller');
  });

  it('refuses a frame that has navigated since it called', async () => {
    openPage(EMBEDDED_URL);

    // eslint-disable-next-line no-null/no-null
    await expect(invoke(ElectronAction.OPEN_WALLET_STORAGE, null)).rejects.toThrow('Invalid wallet storage caller');
  });

  it('accepts a page of the hosted origin at another path', async () => {
    const frame = openPage(`${new URL(BASE_URL).origin}/app/v2/?a=1#home`);

    expect(await invoke(ElectronAction.READ_WALLET_STORAGE, frame, 'sdk')).toEqual({});
  });

  it.each([
    ['a page of another origin', 'https://mywallet.example/'],
    ['another local file', EMBEDDED_URL.replace('index.html', 'other.html')],
    ['the development page of a packaged app', 'http://localhost:4321/'],
  ])('refuses %s', async (_, url) => {
    const frame = openPage(url);

    await expect(invoke(ElectronAction.READ_WALLET_STORAGE, frame, 'sdk'))
      .rejects.toThrow('Invalid wallet storage caller');
  });

  it('accepts the development page of an unpackaged app only', async () => {
    mockApp.isPackaged = false;

    expect(await invoke(ElectronAction.READ_WALLET_STORAGE, openPage('http://localhost:4321/?r=1'), 'sdk')).toEqual({});
    await expect(invoke(ElectronAction.READ_WALLET_STORAGE, openPage(EMBEDDED_URL), 'sdk'))
      .rejects.toThrow('Invalid wallet storage caller');
  });

  it.each([
    ['an unknown area', { set: { settings: { theme: 'dark' } } }],
    ['an unknown field', { set: {}, replace: true }],
    ['a value that is not a string', { set: { sdk: { stateVersion: 23 } } }],
    ['a key that is too long', { set: { sdk: { ['k'.repeat(1025)]: '1' } } }],
    ['a value that is too long', { set: { local: { cache: 'v'.repeat(16 * 1024 * 1024 + 1) } } }],
    ['a clear of the records of both profiles', { clear: ['local'] }],
    ['a record of a profile written as a key', { set: { local: { 'migration:hosted': '{}' } } }],
    ['too many changes in one call', {
      set: { sdk: Object.fromEntries(Array.from({ length: 20_001 }, (_, i) => [i, '1'])) },
    }],
  ])('refuses %s', async (_, changes) => {
    const frame = openPage(EMBEDDED_URL);
    await invoke(ElectronAction.OPEN_WALLET_STORAGE, frame);

    await expect(invoke(ElectronAction.WRITE_WALLET_STORAGE, frame, changes)).rejects.toThrow();
    expect(await invoke(ElectronAction.READ_WALLET_STORAGE, frame, 'local')).toEqual({});
  });

  it('refuses to read an unknown area or keys that are not strings', async () => {
    const frame = openPage(EMBEDDED_URL);

    await expect(invoke(ElectronAction.READ_WALLET_STORAGE, frame, 'settings')).rejects.toThrow();
    await expect(invoke(ElectronAction.READ_WALLET_STORAGE, frame, 'sdk', [1])).rejects.toThrow();
  });

  it('files the migration record under the profile of the page that writes it', async () => {
    const embedded = openPage(EMBEDDED_URL);
    await invoke(ElectronAction.WRITE_WALLET_STORAGE, embedded, { migration: '{"state":"done"}' });
    expect(await invoke(ElectronAction.OPEN_WALLET_STORAGE, embedded)).toEqual({
      status: 'ready', migration: '{"state":"done"}',
    });

    const hosted = openPage(HOSTED_URL);
    expect(await invoke(ElectronAction.OPEN_WALLET_STORAGE, hosted)).toEqual({ status: 'ready' });
  });

  it('removes a damaged copy only when the page names one the shell set aside', async () => {
    fs.mkdirSync(join(mockUserData, 'Wallet damaged 1700000000000'));
    const frame = openPage(EMBEDDED_URL);

    const opening = await invoke(ElectronAction.OPEN_WALLET_STORAGE, frame) as { damagedCopyPaths: string[] };
    expect(opening.damagedCopyPaths).toEqual([join(mockUserData, 'Wallet damaged 1700000000000')]);

    await expect(invoke(ElectronAction.REMOVE_DAMAGED_WALLET_STORAGE, frame, [mockUserData])).rejects.toThrow();
    await invoke(ElectronAction.REMOVE_DAMAGED_WALLET_STORAGE, frame, opening.damagedCopyPaths);

    expect(await invoke(ElectronAction.OPEN_WALLET_STORAGE, frame)).toEqual({ status: 'ready' });
  });
});
