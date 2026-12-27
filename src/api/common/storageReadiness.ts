import { storage } from '../storages';
import { actualStateVersion, LAST_STATE_VERSION_WITHOUT_SECRETS } from './stateVersion';

const LEGACY_CREDENTIAL_KEYS = ['address', 'words', 'publicKey'] as const;
const READINESS_KEYS = [
  'stateVersion',
  ...LEGACY_CREDENTIAL_KEYS,
  'legacyCoreAccountsConverted',
  'legacyCoreMigrationCompleted',
];

export async function isStorageMigrationReady() {
  try {
    const values = await storage.getMany!(READINESS_KEYS);
    // The migrations that need the secrets wait for the password and leave the storage readable meanwhile
    const version = Number(values.stateVersion);
    if (!(version >= LAST_STATE_VERSION_WITHOUT_SECRETS && version <= actualStateVersion)) return false;

    const hasLegacyCredentials = LEGACY_CREDENTIAL_KEYS.some((key) => values[key] !== undefined);
    const hasPendingLegacyHandoff = hasLegacyCredentials || values.legacyCoreAccountsConverted === true;
    return !hasPendingLegacyHandoff || values.legacyCoreMigrationCompleted === true;
  } catch {
    return false;
  }
}
