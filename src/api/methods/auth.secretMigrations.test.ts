import { connectUpdater, disconnectUpdater } from '../common/helpers';
import { storage } from '../storages';
import { runSecretMigrations } from './auth';

// Three pending migrations
jest.mock('../common/stateVersion', () => ({ LAST_STATE_VERSION_WITHOUT_SECRETS: 23, actualStateVersion: 26 }));
jest.mock('../storages', () => {
  const items = new Map();
  const storage = {
    getItem: jest.fn((key) => Promise.resolve(items.get(key))),
    setItem: jest.fn((key, value) => Promise.resolve(void items.set(key, value))),
  };
  return { storage, getCurrentStorage: () => storage };
});

async function runFrom(stateVersion: number) {
  await storage.setItem('accounts', {});
  await storage.setItem('stateVersion', stateVersion);
  const reportedVersions: number[] = [];
  connectUpdater((update) => {
    if (update.type === 'updateStateVersion') reportedVersions.push(update.stateVersion);
  });

  try {
    await runSecretMigrations('enclave-token');
  } finally {
    disconnectUpdater();
  }

  return { reportedVersions, stateVersion: await storage.getItem('stateVersion') };
}

// Any other reported version would lock the app again
it.each([23, 24, 25])('finishes all pending migrations from version %i in one step', async (version) => {
  await expect(runFrom(version)).resolves.toEqual({ reportedVersions: [26], stateVersion: 26 });
});

it.each([
  ['has not reached the migrations that need the secrets', 22],
  ['has finished them', 26],
])('leaves a storage that %s alone', async (_, version) => {
  await expect(runFrom(version)).resolves.toEqual({ reportedVersions: [], stateVersion: version });
});
