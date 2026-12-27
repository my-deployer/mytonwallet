import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ElectronAction } from './types';

import { BASE_URL } from '../config';
import { createFakeWindow, createIpcCaller } from '../../tests/helpers/electronWindow';

type Profiles = typeof import('./walletProfiles');
type Storage = typeof import('./walletStorage');

const mockHandlers = new Map<string, (...args: any[]) => unknown>();
const mockSettings = new Map<string, unknown>();
const mockApp = { isPackaged: true, getPath: () => mockUserData };
const mockFlags = { isFirstRun: false };
const mockProcessDeeplink = jest.fn();
let mockUserData: string;
let mockWindow: ReturnType<typeof createFakeWindow>['window'];

jest.mock('electron', () => ({
  get app() {
    return mockApp;
  },
  ipcMain: { handle: (action: string, handler: (...args: any[]) => unknown) => mockHandlers.set(action, handler) },
}));
jest.mock('./ipcSecurity', () => ({ validateIpcSender: jest.fn() }));
jest.mock('./deeplink', () => ({ processDeeplink: () => mockProcessDeeplink() }));
jest.mock('./autoUpdates', () => ({ AUTO_UPDATE_SETTING_KEY: 'autoUpdate' }));
jest.mock('./utils', () => {
  const { pathToFileURL } = jest.requireActual('url');

  return {
    EMBEDDED_URL: pathToFileURL('/Applications/My Wallet.app/Contents/Resources/app/dist/index.html').href,
    get IS_FIRST_RUN() {
      return mockFlags.isFirstRun;
    },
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

const { EMBEDDED_URL } = jest.requireMock('./utils');
const HOSTED_URL = new URL(BASE_URL).href;
const DEVELOPMENT_URL = 'http://localhost:4321/';
const PAGE_READY_TIMEOUT = 30_000;
const HOSTED_CHECK_TIMEOUT = 10_000;

let fakeWindow: ReturnType<typeof createFakeWindow>;
let invoke: ReturnType<typeof createIpcCaller>;
let profiles: Profiles;
let storage: Storage;

async function startShell(isAutoUpdateEnabled?: boolean) {
  if (isAutoUpdateEnabled === undefined) mockSettings.delete('autoUpdate');
  else mockSettings.set('autoUpdate', isAutoUpdateEnabled);

  jest.resetModules();
  profiles = await import('./walletProfiles');
  storage = await import('./walletStorage');
  (await import('./walletStorageIpc')).setupWalletStorageHandlers();

  profiles.openInitialProfile();
  await jest.advanceTimersByTimeAsync(0);
}

async function openWalletPage() {
  const frame = fakeWindow.mainFrame;
  const opening = await invoke(ElectronAction.OPEN_WALLET_STORAGE, frame);
  await invoke(ElectronAction.CONFIRM_WALLET_STORAGE_READY, frame);
  fakeWindow.render();
  await jest.advanceTimersByTimeAsync(0);

  return opening;
}

async function renderOlderBundle() {
  fakeWindow.render();
  await jest.advanceTimersByTimeAsync(0);
}

function writeHostedMigrationRecord() {
  storage.openWalletStorage();
  storage.writeWalletStorage({ set: { local: { [profiles.getMigrationKey('hosted')]: '{"state":"done"}' } } });
}

function createWindow() {
  fakeWindow = createFakeWindow();
  mockWindow = fakeWindow.window;
  invoke = createIpcCaller(mockHandlers, fakeWindow.window.webContents);
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'] });
  mockUserData = fs.mkdtempSync(join(tmpdir(), 'mtw-wallet-profiles-'));
  mockApp.isPackaged = true;
  mockFlags.isFirstRun = false;
  mockProcessDeeplink.mockClear();
  createWindow();
});

afterEach(() => {
  storage.closeWalletStorage();
  jest.useRealTimers();
  fs.rmSync(mockUserData, { recursive: true, force: true });
});

describe('wallet profiles', () => {
  it.each([
    [true, HOSTED_URL],
    [false, EMBEDDED_URL],
  ])('opens the profile of the saved choice %s', async (isAutoUpdateEnabled, url) => {
    await startShell(isAutoUpdateEnabled);

    expect(fakeWindow.getLoadedUrls()).toEqual([url]);
  });

  it('opens the development page in an unpackaged app', async () => {
    mockApp.isPackaged = false;
    await startShell(true);

    expect(fakeWindow.getLoadedUrls()).toEqual([DEVELOPMENT_URL]);
  });

  it('gives a launch link to the page that opens the wallet, not to the page that leaves for the site', async () => {
    await startShell();
    await openWalletPage();
    expect(mockProcessDeeplink).not.toHaveBeenCalled();

    expect(await profiles.switchAutoUpdates(fakeWindow.mainFrame as any, true, true)).toBe(true);
    await jest.advanceTimersByTimeAsync(0);

    expect(fakeWindow.getLoadedUrls()).toEqual([EMBEDDED_URL, HOSTED_URL]);
    expect(mockProcessDeeplink).toHaveBeenCalledTimes(1);
  });

  it('opens a fresh install on the embedded page, which asks for the site', async () => {
    mockFlags.isFirstRun = true;
    await startShell();

    expect(fakeWindow.getLoadedUrls()).toEqual([EMBEDDED_URL]);
    expect(fakeWindow.window.webContents.session.fetch).not.toHaveBeenCalled();
    expect(await openWalletPage()).toEqual({ status: 'ready', isProfileSwitchDue: true });
  });

  it('has an install without a saved choice open its wallet on the embedded page and switch from there', async () => {
    await startShell();
    expect(fakeWindow.getLoadedUrls()).toEqual([EMBEDDED_URL]);

    expect(await openWalletPage()).toEqual({ status: 'ready', isProfileSwitchDue: true });
    expect(await profiles.switchAutoUpdates(fakeWindow.mainFrame as any, true)).toBe(true);
    await jest.advanceTimersByTimeAsync(0);
    await openWalletPage();

    expect(fakeWindow.getLoadedUrls()).toEqual([EMBEDDED_URL, HOSTED_URL]);
    expect(mockSettings.get('autoUpdate')).toBe(true);
  });

  it('saves the choice only once the page of the other profile has opened the wallet', async () => {
    await startShell(false);
    await openWalletPage();

    expect(await profiles.switchAutoUpdates(fakeWindow.mainFrame as any, true)).toBe(true);
    await jest.advanceTimersByTimeAsync(0);
    expect(fakeWindow.getLoadedUrls()).toEqual([EMBEDDED_URL, HOSTED_URL]);

    await invoke(ElectronAction.OPEN_WALLET_STORAGE, fakeWindow.mainFrame);
    expect(mockSettings.get('autoUpdate')).toBe(false);

    await invoke(ElectronAction.CONFIRM_WALLET_STORAGE_READY, fakeWindow.mainFrame);
    expect(mockSettings.get('autoUpdate')).toBe(true);
  });

  it('returns to the previous profile when the other page does not open the wallet in time', async () => {
    await startShell(false);
    await openWalletPage();
    void profiles.switchAutoUpdates(fakeWindow.mainFrame as any, true);
    await jest.advanceTimersByTimeAsync(PAGE_READY_TIMEOUT);

    expect(fakeWindow.getLoadedUrls()).toEqual([EMBEDDED_URL, HOSTED_URL, EMBEDDED_URL]);
    expect(await openWalletPage()).toEqual({ status: 'ready', hasSwitchFailed: true });
    expect(await invoke(ElectronAction.OPEN_WALLET_STORAGE, fakeWindow.mainFrame)).toEqual({ status: 'ready' });
    expect(mockSettings.get('autoUpdate')).toBe(false);
  });

  it('returns at once when the other page renders without opening the wallet', async () => {
    await startShell(true);
    await openWalletPage();
    void profiles.switchAutoUpdates(fakeWindow.mainFrame as any, false);
    await jest.advanceTimersByTimeAsync(0);

    await renderOlderBundle();

    expect(fakeWindow.getLoadedUrls()).toEqual([HOSTED_URL, EMBEDDED_URL, HOSTED_URL]);
    expect(mockSettings.get('autoUpdate')).toBe(true);
  });

  it('returns when the other page fails to load', async () => {
    await startShell(false);
    await openWalletPage();
    void profiles.switchAutoUpdates(fakeWindow.mainFrame as any, true);
    await jest.advanceTimersByTimeAsync(0);

    fakeWindow.failLoad();
    await jest.advanceTimersByTimeAsync(0);

    expect(fakeWindow.getLoadedUrls()).toEqual([EMBEDDED_URL, HOSTED_URL, EMBEDDED_URL]);
    expect(mockSettings.get('autoUpdate')).toBe(false);
  });

  it.each([
    ['refuses the connection', () => Promise.reject(new Error('net::ERR_CONNECTION_REFUSED'))],
    ['does not answer', () => new Promise<never>(() => undefined)],
    ['answers with a server error', () => Promise.resolve({ ok: false, status: 503 } as Response)],
  ])('keeps its page and asks for the site again at its next start when the hosted page %s', async (_, answer) => {
    await startShell();
    expect(await openWalletPage()).toEqual({ status: 'ready', isProfileSwitchDue: true });
    jest.mocked(fakeWindow.window.webContents.session.fetch).mockImplementationOnce(answer);

    const isSwitching = profiles.switchAutoUpdates(fakeWindow.mainFrame as any, true);
    await jest.advanceTimersByTimeAsync(HOSTED_CHECK_TIMEOUT);

    expect(await isSwitching).toBe(false);
    expect(fakeWindow.getLoadedUrls()).toEqual([EMBEDDED_URL]);
    expect(await invoke(ElectronAction.OPEN_WALLET_STORAGE, fakeWindow.mainFrame))
      .toEqual({ status: 'ready', isProfileSwitchDue: true });
    expect(mockSettings.has('autoUpdate')).toBe(false);
  });

  it('keeps the later choice when the hosted availability check finishes late', async () => {
    await startShell(false);
    await openWalletPage();

    const checking = profiles.switchAutoUpdates(fakeWindow.mainFrame as any, true);
    expect(await profiles.switchAutoUpdates(fakeWindow.mainFrame as any, false)).toBe(true);
    expect(await checking).toBe(false);
    await jest.advanceTimersByTimeAsync(0);

    expect(fakeWindow.getLoadedUrls()).toEqual([EMBEDDED_URL]);
    expect(mockSettings.get('autoUpdate')).toBe(false);
  });

  it('lets a page switch after a navigation of its own that never left it', async () => {
    await startShell(false);
    await openWalletPage();

    fakeWindow.startNavigation();

    expect(await profiles.switchAutoUpdates(fakeWindow.mainFrame as any, true)).toBe(true);
  });

  it('refuses a switch from a page that does not work with the file, and a second switch at a time', async () => {
    await startShell(false);
    await invoke(ElectronAction.OPEN_WALLET_STORAGE, fakeWindow.mainFrame);

    expect(await profiles.switchAutoUpdates(fakeWindow.mainFrame as any, true)).toBe(false);

    await invoke(ElectronAction.CONFIRM_WALLET_STORAGE_READY, fakeWindow.mainFrame);
    const embeddedPage = { ...fakeWindow.mainFrame };
    const switches = [
      profiles.switchAutoUpdates(fakeWindow.mainFrame as any, true),
      profiles.switchAutoUpdates(fakeWindow.mainFrame as any, true),
      profiles.switchAutoUpdates(embeddedPage as any, true),
    ];
    expect(await Promise.all(switches)).toEqual([true, false, false]);
    await jest.advanceTimersByTimeAsync(0);

    expect(fakeWindow.getLoadedUrls()).toEqual([EMBEDDED_URL, HOSTED_URL]);
  });

  it('opens the embedded page for this launch when an older hosted bundle meets a profile it has moved', async () => {
    await startShell(true);
    writeHostedMigrationRecord();
    storage.closeWalletStorage();
    createWindow();
    await startShell(true);

    await renderOlderBundle();

    expect(fakeWindow.getLoadedUrls()).toEqual([HOSTED_URL, EMBEDDED_URL]);
    expect(mockSettings.get('autoUpdate')).toBe(true);
  });

  it('opens the embedded page for an older hosted bundle that renders late', async () => {
    await startShell(true);
    writeHostedMigrationRecord();
    storage.closeWalletStorage();
    createWindow();
    await startShell(true);

    await jest.advanceTimersByTimeAsync(2 * PAGE_READY_TIMEOUT);
    await renderOlderBundle();

    expect(fakeWindow.getLoadedUrls()).toEqual([HOSTED_URL, EMBEDDED_URL]);
  });

  it('opens the embedded page for an older hosted bundle when the wallet folder cannot be reached', async () => {
    await startShell(true);
    writeHostedMigrationRecord();
    storage.closeWalletStorage();
    createWindow();
    await startShell(true);
    const access = jest.spyOn(fs, 'lstatSync').mockImplementation(() => {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    });

    try {
      await renderOlderBundle();
    } finally {
      access.mockRestore();
    }

    expect(fakeWindow.getLoadedUrls()).toEqual([HOSTED_URL, EMBEDDED_URL]);
  });

  it('opens the embedded page for an older hosted bundle when a quit cut the file recovery short', async () => {
    await startShell(true);
    writeHostedMigrationRecord();
    storage.closeWalletStorage();
    fs.renameSync(join(mockUserData, 'Wallet'), join(mockUserData, 'Wallet salvage'));
    createWindow();
    await startShell(true);

    await renderOlderBundle();

    expect(fakeWindow.getLoadedUrls()).toEqual([HOSTED_URL, EMBEDDED_URL]);
  });

  it('leaves an older hosted bundle on its browser storage when its profile has not moved', async () => {
    await startShell(true);

    await renderOlderBundle();

    expect(fakeWindow.getLoadedUrls()).toEqual([HOSTED_URL]);
    expect(fs.existsSync(join(mockUserData, 'Wallet'))).toBe(false);
  });

  it('keeps the hosted page that opened the file, even with a moved profile', async () => {
    await startShell(true);
    writeHostedMigrationRecord();

    await openWalletPage();

    expect(fakeWindow.getLoadedUrls()).toEqual([HOSTED_URL]);
  });

  it('reports a failed manual switch even if no choice has been saved yet', async () => {
    await startShell();
    await openWalletPage();
    await profiles.switchAutoUpdates(fakeWindow.mainFrame as any, true);
    await jest.advanceTimersByTimeAsync(PAGE_READY_TIMEOUT);

    expect(await openWalletPage()).toEqual({ status: 'ready', hasSwitchFailed: true });
    expect(mockSettings.has('autoUpdate')).toBe(false);
  });

  it('stays silent and does not retry a failed automatic switch', async () => {
    await startShell();
    await openWalletPage();
    void profiles.switchAutoUpdates(fakeWindow.mainFrame as any, true, true);
    await jest.advanceTimersByTimeAsync(PAGE_READY_TIMEOUT);

    expect(fakeWindow.getLoadedUrls()).toEqual([EMBEDDED_URL, HOSTED_URL, EMBEDDED_URL]);
    expect(await openWalletPage()).toEqual({ status: 'ready' });
    expect(mockSettings.has('autoUpdate')).toBe(false);
  });
});
