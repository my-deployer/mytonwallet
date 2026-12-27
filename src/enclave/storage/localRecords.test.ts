import type { SimpleStorage, StorageKey, StorageValue } from '../types';

import Deferred from '../../util/Deferred';
import { createMemoryStorage } from '../../../tests/helpers/enclaveStorage';

jest.mock('../../util/logs', () => ({ logDebugError: jest.fn() }));

type Records = Record<string, string>;

const NOW = 1_700_000_000_000;
const COOLDOWN = { code: 'passcode_cooldown' };
const REMOVED_KEY = 'encryptedSecret#1-mainnet' as const;

async function startApp(records: Records, save: (key: string, value?: string) => Promise<void>) {
  jest.resetModules();
  const localRecords = await import('./localRecords');
  localRecords.keepLocalRecordsInFile(records, save);

  return {
    passcodeLimit: await import('../auth/passcodeLimit'),
    secretRemoval: await import('../secretRemoval'),
    enclave: await import('../enclave'),
  };
}

function createFile(records: Records = {}) {
  return {
    records,
    save: jest.fn((key: string, value?: string) => {
      if (value === undefined) delete records[key];
      else records[key] = value;

      return Promise.resolve();
    }),
  };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
  localStorage.clear();
});

describe('Enclave records in the file of the desktop shell', () => {
  it('saves a passcode attempt in the file before the check starts', async () => {
    const saved = new Deferred();
    const save = jest.fn(() => saved.promise);
    const { passcodeLimit } = await startApp({}, save);
    const check = jest.fn(() => Promise.resolve(undefined));

    const checking = passcodeLimit.checkWithPasscodeLimit(check);
    await jest.advanceTimersByTimeAsync(0);

    expect(save).toHaveBeenCalledWith('enclave:passcodeFailures', `1:${NOW}`);
    expect(check).not.toHaveBeenCalled();

    saved.resolve();
    await expect(checking).resolves.toBeUndefined();
    expect(check).toHaveBeenCalled();
  });

  it('keeps the count of wrong passcodes across starts', async () => {
    const file = createFile();
    const wrong = jest.fn(() => Promise.resolve(undefined));
    let { passcodeLimit } = await startApp(file.records, file.save);
    for (let i = 0; i < 4; i++) {
      await passcodeLimit.checkWithPasscodeLimit(wrong);
    }

    ({ passcodeLimit } = await startApp(file.records, file.save));

    await expect(passcodeLimit.checkWithPasscodeLimit(wrong)).rejects.toMatchObject(COOLDOWN);
    expect(localStorage.length).toBe(0);
  });

  it('keeps counting in the session when the file refuses the attempt', async () => {
    const { passcodeLimit } = await startApp({}, () => Promise.reject(new Error('database or disk is full')));
    const wrong = jest.fn(() => Promise.resolve(undefined));
    for (let i = 0; i < 4; i++) {
      await passcodeLimit.checkWithPasscodeLimit(wrong);
    }

    await expect(passcodeLimit.checkWithPasscodeLimit(wrong)).rejects.toMatchObject(COOLDOWN);
    expect(wrong).toHaveBeenCalledTimes(5);
  });

  it('keeps a failed removal when another request cancels while its journal write is pending', async () => {
    const file = createFile();
    const secrets = new Map<StorageKey, StorageValue>([[REMOVED_KEY, 'removed']]);
    const { enclave, secretRemoval } = await startApp(file.records, file.save);
    await enclave.setupStorage(createMemoryStorage(secrets));
    const started = new Deferred();
    const firstWrite = new Deferred();
    file.save.mockImplementationOnce(() => {
      started.resolve();
      return firstWrite.promise;
    });

    const preparing = secretRemoval.prepareSecretRemovals(['1-mainnet'], 'first');
    await started.promise;
    const cancelling = secretRemoval.cancelSecretRemovals('second');
    firstWrite.reject(new Error('File busy'));
    await Promise.all([preparing, cancelling]);

    await secretRemoval.removeSecret('1-mainnet', 'first');
    expect(secrets.has(REMOVED_KEY)).toBe(false);
  });

  it('keeps a copied secret after retrying a failed cancellation and restarting', async () => {
    const file = createFile();
    const secrets = new Map<StorageKey, StorageValue>([
      ['encryptedSecret#0-mainnet', 'shared'], [REMOVED_KEY, 'shared'],
    ]);
    const storage = createMemoryStorage(secrets);
    let app = await startApp(file.records, file.save);
    await app.enclave.setupStorage({
      ...storage,
      removeItem: jest.fn(storage.removeItem).mockRejectedValueOnce(new Error('File busy')),
    });
    await app.secretRemoval.prepareSecretRemovals(['1-mainnet'], 'sign-out');
    await expect(app.secretRemoval.removeSecret('1-mainnet', 'sign-out')).rejects.toThrow('File busy');

    file.save.mockRejectedValueOnce(new Error('File busy'));
    await expect(app.secretRemoval.duplicateSecret('0-mainnet', '1-mainnet')).rejects.toThrow('File busy');
    await app.secretRemoval.duplicateSecret('0-mainnet', '1-mainnet');

    app = await startApp(file.records, file.save);
    await app.enclave.setupStorage(createMemoryStorage(secrets));
    await app.secretRemoval.removePendingSecrets();

    expect(secrets.get(REMOVED_KEY)).toBe('shared');
  });

  it('removes on the next start a secret whose removal failed', async () => {
    const file = createFile();
    const secrets = new Map<StorageKey, StorageValue>([[REMOVED_KEY, 'removed']]);
    const failingStorage: SimpleStorage = {
      ...createMemoryStorage(secrets),
      removeItem: () => Promise.reject(new Error('database or disk is full')),
    };
    let app = await startApp(file.records, file.save);
    await app.enclave.setupStorage(failingStorage);
    await app.secretRemoval.prepareSecretRemovals(['1-mainnet'], 'sign-out');
    await expect(app.secretRemoval.removeSecret('1-mainnet', 'sign-out')).rejects.toThrow('database or disk is full');

    app = await startApp(file.records, file.save);
    await app.enclave.setupStorage(createMemoryStorage(secrets));
    await app.secretRemoval.removePendingSecrets();

    expect(secrets.has(REMOVED_KEY)).toBe(false);
    expect(file.records).toEqual({});
  });
});
