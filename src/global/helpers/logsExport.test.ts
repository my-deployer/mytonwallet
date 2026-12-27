import { IDB_ENGINE_STORAGE_KEY } from '../../config';
import { getGlobal, setGlobal } from '../index';
import { exportLogs } from './logsExport';

const EVIDENCE = { at: '2026-10-10T08:00:00.000Z', keyvalStore: 'absent', enclave: 'absent' };
const DISK_STORAGE = {
  indexedDb: [{
    name: 'file__0.indexeddb.leveldb',
    fileCount: 1,
    bytes: 16,
    files: [{ name: 'CURRENT', bytes: 16, modifiedAt: '2026-09-22T19:55:00.000Z' }],
  }],
  indexedDbDirCount: 1,
  localStorageError: 'ENOENT',
};
const WALLET_CONTEXT = {
  currentAccountId: '0-mainnet',
  accountsById: {
    '0-mainnet': {
      type: 'mnemonic',
      byChain: {
        ton: {
          address: 'ton-wallet',
          domain: 'wallet.ton',
          mfa: {
            address: 'mfa-extension',
            user: { id: '123', name: 'Alice', username: 'alice', avatarUrl: 'https://example.org/avatar' },
          },
        },
        tron: { address: 'tron-wallet' },
      },
    },
    '1-mainnet': { type: 'view', byChain: { ton: { address: 'watched-wallet' } } },
  },
} as const;
const mockSaved: string[] = [];
const mockCallApi = jest.fn(() => Promise.resolve([]));

jest.mock('../../api', () => ({
  callApi: () => mockCallApi(),
}));
jest.mock('../../util/indexedDbLoss', () => ({
  getIndexedDbLossEvidence: () => EVIDENCE,
}));
jest.mock('../../util/share', () => ({
  shareFile: (_name: string, content: string) => {
    mockSaved.push(content);
    return Promise.resolve();
  },
}));
jest.mock('../../util/clipboard', () => ({
  copyTextToClipboard: (content: string) => {
    mockSaved.push(content);
    return Promise.resolve();
  },
}));

describe('exportLogs', () => {
  const original = getGlobal();

  beforeEach(() => {
    mockSaved.length = 0;
    setGlobal({
      ...original, currentAccountId: WALLET_CONTEXT.currentAccountId, accounts: { byId: WALLET_CONTEXT.accountsById },
    });
  });

  afterEach(() => {
    setGlobal(original);
    jest.useRealTimers();
  });

  it('exports addresses, domains and linked Telegram MFA details for every account', async () => {
    await exportLogs(WALLET_CONTEXT);

    expect(JSON.parse(mockSaved[0]).accountsInfo).toEqual({
      '0-mainnet': {
        type: 'mnemonic',
        addressByChain: { ton: 'ton-wallet', tron: 'tron-wallet' },
        domainByChain: { ton: 'wallet.ton' },
        mfaByChain: {
          ton: { address: 'mfa-extension', telegramUserId: '123', telegramName: 'Alice', telegramUsername: 'alice' },
        },
      },
      '1-mainnet': {
        type: 'view', addressByChain: { ton: 'watched-wallet' }, domainByChain: {}, mfaByChain: {},
      },
    });
  });

  it.each([
    ['the app locks', { isAppLockActive: true }],
    ['the active wallet changes', { currentAccountId: '1-mainnet' }],
    ['a temporary wallet opens', { currentTemporaryViewAccountId: '1-mainnet' }],
    ['another wallet is removed', { accounts: { byId: { '0-mainnet': WALLET_CONTEXT.accountsById['0-mainnet'] } } }],
  ] as const)('discards an account export when %s while collecting logs', async (_, change) => {
    const pending = exportLogs(WALLET_CONTEXT);
    setGlobal({ ...getGlobal(), ...change });
    await pending;
    expect(mockSaved).toHaveLength(0);

    await exportLogs({});
    expect(mockSaved).toHaveLength(1);
    expect(JSON.parse(mockSaved[0])).not.toHaveProperty('accountsInfo');
  });

  it('carries the storage loss evidence whatever the log buffer still holds', async () => {
    await exportLogs({});

    expect(mockSaved).toHaveLength(1);
    const exported = JSON.parse(mockSaved[0]);
    expect(exported).toMatchObject({ storageLossEvidence: EVIDENCE, logs: [] });
    expect(exported).not.toHaveProperty('apiLogsTimedOut');
  });

  it('carries the newest engine that opened the storage', async () => {
    localStorage.setItem(IDB_ENGINE_STORAGE_KEY, '156');

    await exportLogs({});
    localStorage.removeItem(IDB_ENGINE_STORAGE_KEY);

    expect(JSON.parse(mockSaved[0])).toMatchObject({ newestStorageEngine: '156' });
  });

  it('exports without the worker logs when the worker never answers', async () => {
    jest.useFakeTimers();
    mockCallApi.mockReturnValueOnce(new Promise(() => {}));

    const exportPromise = exportLogs({});
    await jest.runAllTimersAsync();
    await exportPromise;

    expect(mockSaved).toHaveLength(1);
    expect(JSON.parse(mockSaved[0])).toMatchObject({ storageLossEvidence: EVIDENCE, apiLogsTimedOut: true });
  });

  describe('in the desktop shell', () => {
    afterEach(() => {
      delete window.electron;
    });

    it('carries the storage folders the shell reads from the disk', async () => {
      window.electron = { getDiskStorageSnapshot: () => Promise.resolve(DISK_STORAGE) };

      await exportLogs({});

      expect(JSON.parse(mockSaved[0])).toMatchObject({ diskStorage: DISK_STORAGE });
    });

    it('carries the log of the shell next to the logs of the page', async () => {
      const shellLog = {
        message: 'Electron: the wallet storage did not open', args: ['"SQLITE_BUSY"'], time: 1, level: 'debugError',
      };
      window.electron = { getShellLogs: () => Promise.resolve([shellLog, { message: 'without time' }] as never) };

      await exportLogs({});

      expect(JSON.parse(mockSaved[0]).logs).toEqual([
        { ...shellLog, time: new Date(1).toISOString(), context: 'shell' },
      ]);
    });

    it('exports without the folders inside a shell that cannot read them yet', async () => {
      window.electron = {};

      await exportLogs({});

      expect(JSON.parse(mockSaved[0])).not.toHaveProperty('diskStorage');
    });

    it('says the shell failed to read the folders', async () => {
      window.electron = { getDiskStorageSnapshot: () => Promise.reject(new Error('Blocked Electron IPC sender')) };

      await exportLogs({});

      expect(JSON.parse(mockSaved[0]).diskStorage).toEqual({ error: 'Error: Blocked Electron IPC sender' });
    });

    it('takes the folders from a shell that answers at once', async () => {
      window.electron = { getDiskStorageSnapshot: (() => DISK_STORAGE) as never };

      await exportLogs({});

      expect(JSON.parse(mockSaved[0])).toMatchObject({ diskStorage: DISK_STORAGE });
    });

    it('exports when the shell answers with what JSON cannot hold', async () => {
      window.electron = { getDiskStorageSnapshot: (() => Promise.resolve({ indexedDb: BigInt(1) })) as never };

      await exportLogs({});

      expect(JSON.parse(mockSaved[0]).diskStorage.error).toMatch(/BigInt/);
    });

    it('exports when the call into the shell throws', async () => {
      window.electron = {
        getDiskStorageSnapshot: () => {
          throw new Error('Object has been destroyed');
        },
      };

      await exportLogs({});

      expect(JSON.parse(mockSaved[0])).toMatchObject({
        diskStorage: { error: 'Error: Object has been destroyed' },
        logs: [],
      });
    });

    it('exports when the shell never answers', async () => {
      jest.useFakeTimers();
      window.electron = { getDiskStorageSnapshot: () => new Promise(() => {}) };

      const exportPromise = exportLogs({});
      await jest.runAllTimersAsync();
      await exportPromise;

      expect(JSON.parse(mockSaved[0])).toMatchObject({ diskStorage: { error: 'timeout' }, logs: [] });
      expect(JSON.parse(mockSaved[0])).not.toHaveProperty('apiLogsTimedOut');
    });
  });
});
