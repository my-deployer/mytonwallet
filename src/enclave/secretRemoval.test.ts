import type { SimpleStorage, StorageKey, StorageValue } from './types';

import Deferred from '../util/Deferred';
import { pause } from '../util/schedulers';
import { createMemoryStorage } from '../../tests/helpers/enclaveStorage';

jest.mock('../util/logs', () => ({ logDebugError: jest.fn() }));

const PASSCODE = '123456';
const KEPT_ID = '0-mainnet';
const REMOVED_ID = '1-mainnet';
const KEPT_KEY = `encryptedSecret#${KEPT_ID}` as const;
const REMOVED_KEY = `encryptedSecret#${REMOVED_ID}` as const;

afterEach(() => localStorage.clear());

async function startApp(storage: SimpleStorage) {
  jest.resetModules();
  const enclave = await import('./enclave');
  const secretRemoval = await import('./secretRemoval');
  await enclave.setupStorage(storage);

  return { enclave, secretRemoval };
}

function failRemovals(storage: SimpleStorage): SimpleStorage {
  return { ...storage, removeItem: () => Promise.reject(new Error('IndexedDB failed')) };
}

async function failRemoval(secrets: Map<StorageKey, StorageValue>, id: string) {
  const { secretRemoval } = await startApp(failRemovals(createMemoryStorage(secrets)));
  await secretRemoval.prepareSecretRemovals([id], 'sign-out');
  await expect(secretRemoval.removeSecret(id, 'sign-out')).rejects.toThrow('IndexedDB failed');
}

it('removes a secret on the next start after its removal failed', async () => {
  const secrets = new Map<StorageKey, StorageValue>([[KEPT_KEY, 'kept'], [REMOVED_KEY, 'removed']]);
  await failRemoval(secrets, REMOVED_ID);

  const { secretRemoval } = await startApp(createMemoryStorage(secrets));
  await secretRemoval.removePendingSecrets();

  expect(Object.fromEntries(secrets)).toEqual({ [KEPT_KEY]: 'kept' });
});

it('keeps a secret that a new account imports under the ID of a failed removal', async () => {
  const secrets = new Map<StorageKey, StorageValue>([[REMOVED_KEY, 'removed']]);
  await failRemoval(secrets, REMOVED_ID);

  const { enclave, secretRemoval } = await startApp(createMemoryStorage(secrets));
  const { token } = await enclave.setupAuth('passcode', PASSCODE);
  await enclave.importSecret(REMOVED_ID, 'new words', token);
  await secretRemoval.removePendingSecrets();

  const session = await enclave.authorizeOrThrow('passcode', false, PASSCODE);
  await expect(enclave.exportSecret(REMOVED_ID, session.token)).resolves.toBe('new words');
});

it('removes nothing for an account that holds no secret', async () => {
  const secrets = new Map<StorageKey, StorageValue>([[KEPT_KEY, 'kept']]);
  const { secretRemoval } = await startApp(failRemovals(createMemoryStorage(secrets)));

  await secretRemoval.prepareSecretRemovals([REMOVED_ID], 'sign-out');
  await expect(secretRemoval.removeSecret(REMOVED_ID, 'sign-out')).resolves.toBeUndefined();

  expect(Object.fromEntries(secrets)).toEqual({ [KEPT_KEY]: 'kept' });
});

it('does not remove a replacement secret saved after the SDK freed an ID', async () => {
  const secrets = new Map<StorageKey, StorageValue>([[REMOVED_KEY, 'old']]);
  const { enclave, secretRemoval } = await startApp(createMemoryStorage(secrets));
  const { token } = await enclave.setupAuth('passcode', PASSCODE);
  await secretRemoval.prepareSecretRemovals([REMOVED_ID], 'sign-out');
  await enclave.importSecret(REMOVED_ID, 'replacement words', token);

  await secretRemoval.removeSecret(REMOVED_ID, 'sign-out');
  await secretRemoval.removePendingSecrets();

  const session = await enclave.authorizeOrThrow('passcode', false, PASSCODE);
  await expect(enclave.exportSecret(REMOVED_ID, session.token)).resolves.toBe('replacement words');
});

it('does not delete a replacement copy when the previous SDK removal finishes late', async () => {
  const secrets = new Map<StorageKey, StorageValue>([[KEPT_KEY, 'shared'], [REMOVED_KEY, 'shared']]);
  const { secretRemoval } = await startApp(createMemoryStorage(secrets));
  await secretRemoval.prepareSecretRemovals([REMOVED_ID], 'sign-out');
  await secretRemoval.duplicateSecret(KEPT_ID, REMOVED_ID);

  await secretRemoval.removeSecret(REMOVED_ID, 'sign-out');
  await secretRemoval.removePendingSecrets();

  expect(secrets.get(REMOVED_KEY)).toBe('shared');
});

it('removes the original secret in this session even when localStorage is full', async () => {
  const secrets = new Map<StorageKey, StorageValue>([[REMOVED_KEY, 'old']]);
  const { secretRemoval } = await startApp(createMemoryStorage(secrets));
  const full = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Storage full', 'QuotaExceededError');
  });

  try {
    await secretRemoval.prepareSecretRemovals([REMOVED_ID], 'sign-out');
    await secretRemoval.removeSecret(REMOVED_ID, 'sign-out');
  } finally {
    full.mockRestore();
  }

  expect(secrets.has(REMOVED_KEY)).toBe(false);
});

it('ignores a late SDK response when another removal already owns the same ID', async () => {
  const secrets = new Map<StorageKey, StorageValue>([[REMOVED_KEY, 'old']]);
  const { secretRemoval } = await startApp(createMemoryStorage(secrets));
  await secretRemoval.prepareSecretRemovals([REMOVED_ID], 'first');
  secrets.set(REMOVED_KEY, 'replacement');
  await secretRemoval.prepareSecretRemovals([REMOVED_ID], 'second');

  await secretRemoval.removeSecret(REMOVED_ID, 'first');
  expect(secrets.get(REMOVED_KEY)).toBe('replacement');

  await secretRemoval.removeSecret(REMOVED_ID, 'second');
  expect(secrets.has(REMOVED_KEY)).toBe(false);
});

it('keeps a copy that a duplicate saves under the account ID of a failed removal', async () => {
  const secrets = new Map<StorageKey, StorageValue>([[KEPT_KEY, 'shared'], [REMOVED_KEY, 'shared']]);
  await failRemoval(secrets, REMOVED_ID);

  const { secretRemoval } = await startApp(createMemoryStorage(secrets));
  await secretRemoval.duplicateSecret(KEPT_ID, REMOVED_ID);
  await secretRemoval.removePendingSecrets();

  expect(secrets.get(REMOVED_KEY)).toBe('shared');
});

it.each(['getItem', 'removeItem'] as const)('rejects a copy when the removal journal cannot %s', async (method) => {
  const secrets = new Map<StorageKey, StorageValue>([[KEPT_KEY, 'shared'], [REMOVED_KEY, 'shared']]);
  await failRemoval(secrets, REMOVED_ID);
  const { secretRemoval } = await startApp(createMemoryStorage(secrets));
  const unavailable = jest.spyOn(Storage.prototype, method).mockImplementation(() => {
    throw new Error('Journal unavailable');
  });

  try {
    await expect(secretRemoval.duplicateSecret(KEPT_ID, REMOVED_ID)).rejects.toThrow('Journal unavailable');
  } finally {
    unavailable.mockRestore();
  }

  await secretRemoval.removePendingSecrets();
  expect(Object.fromEntries(secrets)).toEqual({ [KEPT_KEY]: 'shared' });
});

it('removes a secret on the next start after a copy to its account ID fails', async () => {
  const secrets = new Map<StorageKey, StorageValue>([[REMOVED_KEY, 'removed']]);
  await failRemoval(secrets, REMOVED_ID);

  const { secretRemoval } = await startApp(createMemoryStorage(secrets));
  await expect(secretRemoval.duplicateSecret(KEPT_ID, REMOVED_ID)).rejects.toThrow(`no secret for ${KEPT_ID}`);
  await secretRemoval.removePendingSecrets();

  expect(secrets.has(REMOVED_KEY)).toBe(false);
});

it('keeps a secret that is saved under the account ID while a pending removal checks the stored one', async () => {
  const secrets = new Map<StorageKey, StorageValue>([[KEPT_KEY, 'new'], [REMOVED_KEY, 'removed']]);
  await failRemoval(secrets, REMOVED_ID);
  const storage = createMemoryStorage(secrets);
  const readStarted = new Deferred();
  const releaseRead = new Deferred();
  const { enclave, secretRemoval } = await startApp({
    ...storage,
    getItem: async (name) => {
      const value = await storage.getItem(name);
      if (name === REMOVED_KEY) {
        readStarted.resolve();
        await releaseRead.promise;
      }
      return value;
    },
  });
  const retry = secretRemoval.removePendingSecrets();
  await readStarted.promise;
  const save = enclave.duplicateSecret(KEPT_ID, REMOVED_ID);
  await pause(0);
  releaseRead.resolve();
  await Promise.all([retry, save]);

  expect(secrets.get(REMOVED_KEY)).toBe('new');
});
