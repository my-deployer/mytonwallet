import type { BrowserWindow } from 'electron';
import { deserialize, serialize } from 'node:v8';

import type { createFakeIndexedDb } from './fakeIndexedDb';
import { ElectronAction } from '../../src/electron/types';

const {
  OPEN_WALLET_STORAGE, READ_WALLET_STORAGE, READ_WALLET_FOR_CLEANUP, WRITE_WALLET_STORAGE, CONFIRM_WALLET_STORAGE_READY,
  BEGIN_OWN_WALLET_CLEANUP, END_OWN_WALLET_CLEANUP,
  REMOVE_DAMAGED_WALLET_STORAGE, READ_OTHER_PROFILE_STORAGE, CLEAR_OTHER_PROFILE_WALLET_COPY,
} = ElectronAction;

const READER_USER_AGENT = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/142.0.0.0 Electron/45.5.0';

type Listener = (...args: any[]) => void;
type IpcHandler = (event: unknown, ...args: any[]) => unknown;

export interface FakeFrame {
  url: string;
  detached: boolean;
}

export function createFakeWindow() {
  const listeners = new Map<string, Listener[]>();
  const mainFrame: FakeFrame = { url: 'about:blank', detached: false };
  let renderWaiters: ((isRendered: boolean) => void)[] = [];

  function emit(name: string, ...args: unknown[]) {
    listeners.get(name)?.forEach((listener) => listener(...args));
  }

  const webContents = {
    mainFrame,
    on(name: string, listener: Listener) {
      listeners.set(name, [...listeners.get(name) ?? [], listener]);
    },
    executeJavaScript: jest.fn(() => new Promise<boolean>((resolve) => {
      renderWaiters.push(resolve);
    })),
    session: {
      clearStorageData: jest.fn(() => Promise.resolve()),
      clearCodeCaches: jest.fn(() => Promise.resolve()),
      fetch: jest.fn(() => Promise.resolve({ ok: true })),
    },
    openDevTools: jest.fn(),
  };

  const window = {
    webContents,
    isDestroyed: () => false,
    loadURL: jest.fn((url: string) => {
      emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
      mainFrame.url = url;
      renderWaiters = [];
      emit('did-navigate', {}, url, 200, 'OK');
      emit('dom-ready');

      return Promise.resolve();
    }),
  };

  return {
    window: window as unknown as BrowserWindow,
    mainFrame,
    render() {
      renderWaiters.forEach((resolve) => resolve(true));
      renderWaiters = [];
    },
    startNavigation() {
      emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    },
    failLoad(errorCode = -106) {
      emit('did-fail-load', {}, errorCode, 'ERR_INTERNET_DISCONNECTED', mainFrame.url, true);
    },
    getLoadedUrls() {
      return window.loadURL.mock.calls.map(([url]) => url);
    },
  };
}

export function createIpcCaller(handlers: Map<string, IpcHandler>, webContents: unknown) {
  return function invoke(action: ElectronAction, frame: unknown, ...args: unknown[]): Promise<any> {
    const handler = handlers.get(action);
    if (!handler) throw new Error(`No handler for ${action}`);

    return Promise.resolve()
      .then(() => handler({ sender: webContents, senderFrame: frame }, ...cloneStructured(args)))
      .then((result) => (result === undefined ? undefined : cloneStructured(result)));
  };
}

function cloneStructured<T>(value: T): T {
  return deserialize(serialize(value));
}

export function createPageStorageApi(handlers: Map<string, IpcHandler>, webContents: unknown, frame: unknown) {
  const invoke = createIpcCaller(handlers, webContents);

  return {
    openWalletStorage: jest.fn(() => invoke(OPEN_WALLET_STORAGE, frame)),
    readWalletStorage: jest.fn((area: string, keys?: string[]) => invoke(READ_WALLET_STORAGE, frame, area, keys)),
    readWalletForCleanup: jest.fn(() => invoke(READ_WALLET_FOR_CLEANUP, frame)),
    beginOwnWalletCleanup: jest.fn((revision: number) => invoke(BEGIN_OWN_WALLET_CLEANUP, frame, revision)),
    endOwnWalletCleanup: jest.fn((id: number) => invoke(END_OWN_WALLET_CLEANUP, frame, id)),
    writeWalletStorage: jest.fn((changes: unknown) => invoke(WRITE_WALLET_STORAGE, frame, changes)),
    confirmWalletStorageReady: jest.fn(() => invoke(CONFIRM_WALLET_STORAGE_READY, frame)),
    removeDamagedWalletStorage: jest.fn((paths: string[]) => invoke(REMOVE_DAMAGED_WALLET_STORAGE, frame, paths)),
    readOtherProfileStorage: jest.fn(() => invoke(READ_OTHER_PROFILE_STORAGE, frame)),
    clearOtherProfileWalletCopy: jest.fn((hash: string, revision: number, exitDeadline?: number) => (
      invoke(CLEAR_OTHER_PROFILE_WALLET_COPY, frame, hash, revision, exitDeadline)
    )),
  };
}

export interface FakeBrowserStorage {
  idb: ReturnType<typeof createFakeIndexedDb>;
  localStorage: Map<string, string>;
}

export function createFakeReaderWindows(getStorage: (origin: string) => FakeBrowserStorage) {
  const windows: FakeWindow[] = [];
  let isHanging = false;
  let reportedOrigin: string | undefined;

  class FakeWindow {
    isDestroyed = false;

    readonly listeners = new Map<string, Listener>();

    readonly frame = {
      url: 'about:blank', origin: '', detached: false, executeJavaScript: jest.fn(this.run.bind(this)),
    };

    readonly webContents = {
      mainFrame: this.frame,
      session: { flushStorageData: jest.fn() },
      setWindowOpenHandler: jest.fn(),
      on: (name: string, listener: Listener) => {
        this.listeners.set(name, listener);
      },
    };

    readonly loadURL = jest.fn((url: string, options?: { baseURLForDataURL?: string }) => {
      const base = new URL(options?.baseURLForDataURL ?? url);
      this.frame.url = url;
      this.frame.origin = reportedOrigin ?? (base.protocol === 'file:' ? 'file://' : base.origin);
      this.root = new Set();

      return Promise.resolve();
    });

    readonly destroy = jest.fn(() => {
      this.isDestroyed = true;
    });

    private root = new Set<string>();

    constructor(readonly options: Electron.BrowserWindowConstructorOptions) {
      windows.push(this);
    }

    private run(script: string) {
      if (this.isDestroyed) return Promise.reject(new Error('Destroyed'));
      if (isHanging && !script.includes('guardStorageEngine')) return new Promise(() => undefined);

      const { idb, localStorage } = getStorage(this.frame.origin);
      const root = this.root;
      const page = {
        window: {},
        document: {
          documentElement: {
            setAttribute: (name: string) => root.add(name),
            hasAttribute: (name: string) => root.has(name),
          },
        },
        navigator: { userAgent: READER_USER_AGENT },
        localStorage: {
          getItem: (key: string) => localStorage.get(key) ?? null, // eslint-disable-line no-null/no-null
          setItem: (key: string, value: string) => localStorage.set(key, String(value)),
          removeItem: (key: string) => localStorage.delete(key),
        },
      };

      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      const evaluate = new Function(
        'window', 'document', 'navigator', 'localStorage', 'indexedDB', 'script', 'return eval(script)',
      );

      try {
        return Promise.resolve(evaluate(
          page.window, page.document, page.navigator, page.localStorage, idb.indexedDB, script,
        ));
      } catch (err) {
        return Promise.reject(err);
      }
    }
  }

  return {
    BrowserWindow: FakeWindow,
    windows,
    hang() {
      isHanging = true;
    },
    reportOrigin(origin: string) {
      reportedOrigin = origin;
    },
  };
}
