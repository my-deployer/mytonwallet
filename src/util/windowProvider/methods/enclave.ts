import { getIsSecretMigrationToken } from '../../../global/helpers/enclave';
import { enclave, legacyAuth } from '../../../enclave';

export const importSecret = enclave.importSecret;
export const exportSecret = enclave.exportSecret;

/**
 * The ids and the secrets travel as JSON: the Android bridge passes only strings, so the native apps
 * take and answer this method in the same form. Only the migration reads every account at once, so the SDK gets
 * the bulk read only with the token that the app has handed to a run.
 */
export async function exportSecrets(idsJson: string, token: string) {
  if (!getIsSecretMigrationToken(token)) throw new Error('No migration needs the secrets');

  return JSON.stringify(await enclave.exportSecrets(JSON.parse(idsJson) as string[], token));
}
export const resetEnclave = enclave.reset;

// Migration methods
export const migrateAuth = enclave.migrateAuth;
export const migrateFromLegacy = legacyAuth.migrateFromLegacy;
export const migrateFromLegacyBiometric = legacyAuth.migrateFromLegacyBiometric;
export const getPasswordFromLegacyBiometrics = legacyAuth.getPasswordFromLegacyBiometrics;
