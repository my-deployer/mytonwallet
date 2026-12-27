import type { Storage } from '../storages/types';

jest.mock('../../config', () => ({
  ...jest.requireActual('../../config'),
  IS_AIR_APP: false,
  IS_EXTENSION: false,
}));

import { getBackendHold, releaseBackendRequests } from '../common/backendHold';
import { connectUpdater, disconnectUpdater, migrateStorage, tryMigrateStorage } from '../common/helpers';
import { setEnvironment } from '../environment';
import { withStorage } from '../storages';

function clone<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

function createMemoryStorage(seed: Record<string, unknown>) {
  const values = new Map<string, unknown>(Object.entries(clone(seed)));
  const storage: Storage = {
    getItem: (name) => Promise.resolve(clone(values.get(name))),
    setItem: (name, value) => Promise.resolve().then(() => {
      values.set(name, clone(value));
    }),
    removeItem: (name) => Promise.resolve().then(() => {
      values.delete(name);
    }),
    clear: () => Promise.resolve().then(() => values.clear()),
  };
  return { storage, values };
}

const viewAccount = { type: 'view', byChain: { ton: { address: 'view-address', index: 0 } } };
const bip39Account = {
  type: 'bip39',
  mnemonicEncrypted: 'cipher',
  byChain: {
    ton: { address: 'ton-address', publicKey: '11'.repeat(32), authToken: 'not-a-signature', index: 0, version: 'W5' },
  },
};

beforeEach(() => {
  setEnvironment({});
  releaseBackendRequests();
});

it('waits for the password while an account needs its secret, without holding the backend requests', async () => {
  const { storage, values } = createMemoryStorage({ stateVersion: 23, accounts: { '0-mainnet': bip39Account } });

  await withStorage(storage, () => migrateStorage(jest.fn()));

  expect(values.get('stateVersion')).toBe(23);
  expect(getBackendHold()).toBeUndefined();
});

it.each(['bip39', 'ton'])('clears an invalid auth token of a %s account, to sign it again', async (type) => {
  const { storage, values } = createMemoryStorage({
    stateVersion: 23, accounts: { '0-mainnet': { ...bip39Account, type } },
  });

  await withStorage(storage, () => migrateStorage(jest.fn()));

  expect((values.get('accounts') as AnyLiteral)['0-mainnet'].byChain.ton.authToken).toBeUndefined();
});

it('keeps the auth token of a Telegram wallet, which its stored key cannot verify', async () => {
  const telegramAccount = {
    ...bip39Account,
    byChain: { ton: { ...bip39Account.byChain.ton, version: 'telegram' } },
  };
  const { storage, values } = createMemoryStorage({ stateVersion: 23, accounts: { '0-mainnet': telegramAccount } });

  await withStorage(storage, () => migrateStorage(jest.fn()));

  expect((values.get('accounts') as AnyLiteral)['0-mainnet'].byChain.ton.authToken).toBe('not-a-signature');
});

it('finishes without the password when no account needs its secret', async () => {
  const { storage, values } = createMemoryStorage({ stateVersion: 23, accounts: { '0-mainnet': viewAccount } });

  await withStorage(storage, () => migrateStorage(jest.fn()));

  expect(values.get('stateVersion')).toBe(24);
  expect(getBackendHold()).toBeUndefined();
});

it('finishes a new storage at once', async () => {
  const { storage, values } = createMemoryStorage({});

  await withStorage(storage, () => migrateStorage(jest.fn()));

  expect(values.get('stateVersion')).toBe(24);
  expect(getBackendHold()).toBeUndefined();
});

it('reports every version it writes, for Classic to keep in its cache', async () => {
  const onUpdate = jest.fn();
  const { storage } = createMemoryStorage({ stateVersion: 22, accounts: { '0-mainnet': viewAccount } });

  connectUpdater(onUpdate);
  try {
    await withStorage(storage, () => migrateStorage(onUpdate));
  } finally {
    disconnectUpdater();
  }

  expect(onUpdate.mock.calls.map(([update]) => update)).toEqual([
    { type: 'updateStateVersion', stateVersion: 23 },
    { type: 'updateStateVersion', stateVersion: 24 },
  ]);
});

it('reports a version it does not write, so a missing copy in the cache catches up', async () => {
  const onUpdate = jest.fn();
  const { storage } = createMemoryStorage({ stateVersion: 24, accounts: { '0-mainnet': viewAccount } });

  await withStorage(storage, () => tryMigrateStorage(onUpdate));

  expect(onUpdate).toHaveBeenCalledWith({ type: 'updateStateVersion', stateVersion: 24 });
});
