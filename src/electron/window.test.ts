import type { Log } from '../util/logs';
import { ElectronAction } from './types';

import { logDebugError } from '../util/logs';
import { setupElectronActionHandlers } from './window';

const PAGE_URL = 'file:///Applications/My%20Wallet.app/Contents/Resources/app/dist/index.html';

const mockHandlers = new Map<string, (...args: any[]) => unknown>();
const mockWindow = { webContents: { getURL: () => PAGE_URL } };
let mockHome = '/Users/john';

jest.mock('electron', () => ({
  app: { isPackaged: true, getPath: (name: string) => (name === 'home' ? mockHome : '/test-profile') },
  ipcMain: { handle: (action: string, handler: (...args: any[]) => unknown) => mockHandlers.set(action, handler) },
  BrowserWindow: jest.fn(),
  systemPreferences: {},
}));
jest.mock('electron-window-state', () => jest.fn());
jest.mock('./autoUpdates', () => ({ AUTO_UPDATE_SETTING_KEY: 'autoUpdate', setupAutoUpdates: jest.fn() }));
jest.mock('./deeplink', () => ({ processDeeplink: jest.fn() }));
jest.mock('./navigationGuards', () => ({}));
jest.mock('./storageDiagnostics', () => ({ collectDiskStorageSnapshot: jest.fn() }));
jest.mock('./storageUtils', () => ({ flushStorageToDisk: jest.fn() }));
jest.mock('./tray', () => ({ __esModule: true, default: { isEnabled: false } }));
jest.mock('./updateChannel', () => ({ shouldStartUpdater: () => false }));
jest.mock('./walletProfiles', () => ({}));
jest.mock('./walletStorage', () => ({ closeWalletStorage: jest.fn() }));
jest.mock('./utils', () => ({
  IS_MAC_OS: true,
  checkIsWebContentsUrlAllowed: (url: string) => url === PAGE_URL,
  get mainWindow() {
    return mockWindow;
  },
}));

function invoke(action: ElectronAction, sender: unknown = mockWindow.webContents) {
  return mockHandlers.get(action)!({ sender });
}

function findShellLog(message: string) {
  return (invoke(ElectronAction.GET_SHELL_LOGS) as Log[]).find((log) => log.message === message);
}

beforeAll(() => {
  setupElectronActionHandlers();
});

describe('the shell logs', () => {
  it('exports shell logs without the Windows home folder', () => {
    mockHome = 'C:\\Users\\John';
    logDebugError('Electron: synthetic failure', new Error('EPERM C:\\Users\\John\\AppData\\wallet.sqlite'));

    const entry = findShellLog('Electron: synthetic failure');

    expect(entry?.args.join()).toContain('EPERM ~\\\\AppData');
    expect(entry?.args.join()).not.toContain('John');
  });

  it('exports shell logs without the home folder in a file URL', () => {
    mockHome = 'C:\\Users\\Jöhn';
    logDebugError('Electron: synthetic page failure', new Error(
      'ERR_FILE_NOT_FOUND (-6) loading \'file:///C:/Users/J%C3%B6hn/AppData/Local/index.html\'',
    ));

    const entry = findShellLog('Electron: synthetic page failure');

    expect(entry?.args.join()).toContain('file:///~/AppData');
    expect(entry?.args.join()).not.toContain('J%C3%B6hn');
  });

  it('exports shell logs without the macOS home folder in the message', () => {
    mockHome = '/Users/john';
    logDebugError('Electron: could not remove /Users/john/Library/Application Support/My Wallet/Wallet damaged 1');

    const logs = invoke(ElectronAction.GET_SHELL_LOGS) as Log[];

    expect(logs.map(({ message }) => message))
      .toContain('Electron: could not remove ~/Library/Application Support/My Wallet/Wallet damaged 1');
  });

  it('refuses the shell logs to a sender other than the main window', () => {
    expect(() => invoke(ElectronAction.GET_SHELL_LOGS, { getURL: () => PAGE_URL }))
      .toThrow('Blocked Electron IPC sender');
  });
});
