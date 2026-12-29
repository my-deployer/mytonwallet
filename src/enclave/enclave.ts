import type { AuthType, EnclaveSession } from '../global/types';
import type { AnyAuth, AnyBiometricAuthClass, AuthRecords, AuthSetup, SimpleStorage, StorageKey } from './types';

import { IS_HEADLESS } from '../config';
import { MASTER_KEY_STORAGE_KEY_PREFIX, SECRET_STORAGE_KEY_PREFIX } from './config';
import { logDebugError } from '../util/logs';
import { randomBytes } from '../util/random';
import safeExec, { safeExecAsync } from '../util/safeExec';
import { createTaskQueue } from '../util/schedulers';
import { deriveKeyFromRandom } from './auth/deriveKey';
import { clearPasscodeFailures } from './auth/passcodeLimit';
import { decrypt, encrypt, fingerprintEncryptedSecret } from './aes';
import { EnclaveError } from './errors';

import PasscodeAuth from './auth/PasscodeAuth';

const AUTH_SETUP_LOCK_NAME = 'enclave:authSetup';

let isSettingUpAuth = false;

let storage: SimpleStorage;
let BiometricAuthClass: AnyBiometricAuthClass;
/**
 * At most one instance per auth type: a token carries only its type, so `resolveAuth` has nothing to
 * tell two same-type instances apart and would hand the caller's token to the wrong one, whose own
 * session does not know it. Keyed by type the second instance cannot exist, and since the registry is
 * never rebound, no writer can drop what another one registered while it was awaiting.
 */
const auths = new Map<AuthType, AnyAuth>();
const secretWrites = createTaskQueue(1);

let resolveBiometricAuthClass: NoneToVoidFunction | undefined;
const biometricAuthClassReady = new Promise<void>((resolve) => {
  resolveBiometricAuthClass = resolve;
});

export function setupStorage(_storage: SimpleStorage) {
  storage = _storage;
  // Auth instances are bound to the storage they were built against, so they cannot outlive it
  auths.clear();

  return Promise.resolve(); // Support async providers
}

export function setupBiometricAuthClass(_BiometricAuthClass: AnyBiometricAuthClass) {
  BiometricAuthClass = _BiometricAuthClass;
  resolveBiometricAuthClass?.();

  return Promise.resolve(); // Support async providers
}

export async function setAuths(authTypes?: AuthType[]) {
  // Already set up or nothing to set up
  if (auths.size || !authTypes?.length) return;

  if (authTypes.includes('biometric')) {
    await biometricAuthClassReady;
  }

  for (const authType of authTypes) {
    ensureAuth(authType);
  }
}

export function setupAuth(authType: 'passcode', passcode: string): Promise<EnclaveSession>;
export function setupAuth(
  authType: 'biometric', isLong?: boolean, usageCount?: number,
): Promise<EnclaveSession>;
export async function setupAuth(
  authType: AuthType, passcodeOrIsLong?: string | boolean, usageCount?: number,
) {
  return runAuthSetup(async () => {
    await assertNoMasterKey();

    const auth = initAuth(authType);
    const setup = auth.type === 'passcode'
      ? await auth.setup(passcodeOrIsLong as string)
      : await auth.setup(undefined, passcodeOrIsLong as boolean, usageCount);

    await storeAuth(auth, setup, randomBytes(32));

    // The storage held no master key, so whatever was registered before could not unlock anything
    auths.clear();
    auths.set(auth.type, auth);

    return setup.session;
  });
}

export function migrateAuth(
  currentToken: string,
  newAuthType: 'passcode',
  passcode: string,
  shouldReplace?: boolean,
): Promise<EnclaveSession | undefined>;
export function migrateAuth(
  currentToken: string,
  newAuthType: 'biometric',
  passcode?: undefined,
  shouldReplace?: boolean,
  usageCount?: number,
): Promise<EnclaveSession | undefined>;
export async function migrateAuth(
  currentToken: string,
  newAuthType: AuthType,
  passcode?: string,
  shouldReplace = false,
  /**
   * Secret reads the caller needs from the session it gets back, which is a brand new one. Biometric
   * only - a passcode setup derives its session from the passcode alone and counts no further reads.
   */
  usageCount?: number,
): Promise<EnclaveSession | undefined> {
  return runAuthSetup(async () => {
    const currentAuth = resolveAuth(currentToken);
    // Only the passcode may change itself: another session proves a different way in, and a replace would drop it
    if (newAuthType === 'passcode' && currentAuth.type !== 'passcode' && await isAuthProvisioned('passcode')) {
      throw new EnclaveError('wrong_auth', 'Enclave: only a passcode session changes the passcode');
    }

    const currentKek = currentAuth.getKey(currentToken);
    const masterKeyAb = await retrieveMasterKeyAb(currentAuth, currentKek);

    const newAuth = initAuth(newAuthType);
    const setup = newAuth.type === 'passcode'
      ? await newAuth.setup(passcode!)
      : await newAuth.setup(
        undefined,
        false,
        usageCount,
        !(shouldReplace && currentAuth.type === 'passcode') && await hasWorkingPasscode(),
      );
    const replacedAuth = shouldReplace && currentAuth.type !== newAuth.type ? currentAuth : undefined;
    const replacedRecords = replacedAuth && await readRecords(replacedAuth);

    await storeAuth(newAuth, setup, masterKeyAb, replacedAuth);

    auths.set(newAuth.type, newAuth);

    if (replacedAuth) {
      auths.delete(replacedAuth.type);
      await destroyRemovedAuth(replacedAuth, replacedRecords);
    } else if (shouldReplace) {
      currentAuth.clearSessions();
    }

    return setup.session;
  });
}

/**
 * `isSettingUpAuth` is raised before the first `await`. So a second setup or change fails before it reads the storage.
 * Two setups that run together would both find no master key and both write one. Two changes that run together would
 * both report success, but only the later write would stay.
 *
 * Tabs share the storage but not the flag, so a Web Lock guards the setup between tabs. The second tab fails at once
 * instead of waiting, because the first one can show a biometric prompt for a long time.
 */
async function runAuthSetup<T>(setup: () => Promise<T>) {
  if (isSettingUpAuth) throw buildSetupInProgressError();

  isSettingUpAuth = true;

  try {
    const locks = IS_HEADLESS ? undefined : navigator.locks;
    if (!locks) return await setup();

    return await locks.request(AUTH_SETUP_LOCK_NAME, { ifAvailable: true }, (lock) => {
      if (!lock) throw buildSetupInProgressError();

      return setup();
    });
  } finally {
    isSettingUpAuth = false;
  }
}

function buildSetupInProgressError() {
  return new EnclaveError('auth_setup_in_progress', 'Enclave: an auth setup is already in progress');
}

function initAuth(authType: AuthType) {
  const AuthClass = authType === 'passcode' ? PasscodeAuth : BiometricAuthClass;

  return new AuthClass(storage);
}

export function getTokenAuthType(token: string): AuthType {
  return token.split(':')[0] as AuthType;
}

function getAuths() {
  if (!auths.size) throw new EnclaveError('auth_not_configured', 'Enclave: no auth is configured');

  return auths;
}

function resolveAuth(token: string) {
  const authType = getTokenAuthType(token);
  // The auth type comes out of the token, so it stays out of a message that ends up in logs
  const auth = getAuths().get(authType);
  if (!auth) throw new EnclaveError('unknown_token', 'Enclave: the token matches no configured auth');

  return auth;
}

export function authorize(
  authType: 'passcode', isLong: boolean, passcode: string, usageCount?: number,
): Promise<EnclaveSession | undefined>;
export function authorize(
  authType: 'biometric', isLong?: boolean, passcode?: undefined, usageCount?: number,
): Promise<EnclaveSession | undefined>;
export async function authorize(
  authType: AuthType, isLong?: boolean, passcode?: string, usageCount?: number,
) {
  return safeExecAsync(() => authorizeOrThrow(authType, isLong, passcode, usageCount), { shouldIgnoreError: true });
}

/**
 * The same authorization, with the reason it failed left intact. `authorize` answers the setup flows,
 * which have just found the auth provisioned and read `undefined` as a refused passcode; the unlock
 * screens and the migration have to tell the user what happened, and a missing salt, an unreadable
 * store and a wrong verifier are not the same answer.
 */
export async function authorizeOrThrow(
  authType: AuthType, isLong?: boolean, passcode?: string, usageCount?: number,
) {
  const auth = await restoreAuth(authType);
  if (!auth) throw new EnclaveError('auth_not_configured', `Enclave: no ${authType} auth is configured`);

  const repair = storage.pendingRepair?.keys.size ? storage.pendingRepair : undefined;
  const reads = repair ? (usageCount ?? 1) + 1 : usageCount;
  const session = auth.type === 'passcode'
    ? await auth.authorize(isLong!, passcode!, reads)
    : await auth.authorize(isLong, undefined, reads, await hasWorkingPasscode());

  if (repair) {
    try {
      const masterKey = await retrieveMasterKey(auth, session.token);
      await secretWrites.run(() => repair.verify((value) => decrypt(value, masterKey)));
    } catch {
      logDebugError('Enclave: could not verify the repaired wallet');
    }
  }

  return session;
}

// Biometric key material that cannot leave this Mac is safe to keep only where a passcode still opens the master key
async function hasWorkingPasscode() {
  return await isAuthProvisioned('passcode') && PasscodeAuth.opensMasterKey(storage);
}

/**
 * Ends a usage-counted session that its operation is done with, so the reads it asked for and did
 * not take stop being available. A token that names no live session, or names one that expires by
 * time, is left alone, which is why an operation may call this without knowing which kind it holds.
 */
export function releaseSession(token: string) {
  return safeExec(() => resolveAuth(token).releaseSession(token), { shouldIgnoreError: true });
}

/** Whether an auth method can already unlock the master key, i.e. whether `setupAuth` has run for it. */
export async function isAuthProvisioned(authType: AuthType) {
  return Boolean(await storage.getItem(`${MASTER_KEY_STORAGE_KEY_PREFIX}${authType}`));
}

/**
 * Whether any auth method at all can unlock the master key. There is one master key per storage, not
 * one per auth type, so this - and not the presence of a given type - is what decides whether
 * `setupAuth` has anything to mint a new one over.
 */
export async function hasProvisionedAuth() {
  const keys = await storage.getAllKeys();

  return keys.some((key) => key.startsWith(MASTER_KEY_STORAGE_KEY_PREFIX));
}

/**
 * Whether anything is sealed under the master key. A configured auth with no secrets beneath it
 * protects nothing, which is what separates leftovers of an unfinished setup from a real wallet.
 */
export async function hasStoredSecrets() {
  const keys = await storage.getAllKeys();

  return keys.some((key) => key.startsWith(SECRET_STORAGE_KEY_PREFIX));
}

/**
 * The storage, not the registry, decides whether an auth can authorize. `setAuths` registers auths from
 * `authTypes`, which is UI state saved seconds after the storage changes. So it can register an auth whose
 * copy of the master key is gone: that auth gets no session and shows no prompt, and stays registered so
 * that removing it again still revokes what it keeps outside the storage. `authTypes` can also lack an auth
 * the storage holds - after an interrupted migration, or a lost cache. Then the instance is built and
 * registered here, which is what the later `resolveAuth` of the issued token looks up.
 */
async function restoreAuth(authType: AuthType) {
  if (!await isAuthProvisioned(authType)) return undefined;

  if (authType === 'biometric') {
    await biometricAuthClassReady;
  }

  return ensureAuth(authType);
}

/**
 * Registration happens here and nowhere else, in one synchronous step, so two callers that both got
 * past their awaits still end up sharing a single instance instead of minting a token each against a
 * session the other one cannot see.
 */
function ensureAuth(authType: AuthType) {
  const existing = auths.get(authType);
  if (existing) return existing;

  const auth = initAuth(authType);
  auths.set(authType, auth);

  return auth;
}

/**
 * TODO [Enclave step 2]
 *
 * Sign data without exposing the secret outside the Enclave.
 *
 * Currently, signing is done by exporting the mnemonic via `exportSecret()`, deriving the private key
 * in the chain SDK (TON/Tron/Solana), and signing there. This means the secret temporarily enters
 * the JS context (Worker/WebView), which is the main security limitation of the current architecture.
 *
 * This function should replace that flow: the Enclave derives the private key internally
 * and returns only the signature. The secret never leaves the Enclave boundary.
 *
 * Implementation requires:
 * - Chain-aware key derivation inside the Enclave (ed25519 for TON/Solana, secp256k1 for Tron)
 * - A way to specify the chain and derivation path per account
 * - Native implementation for Android/iOS to keep secrets in Keystore/Secure Enclave
 */
// eslint-disable-next-line @typescript-eslint/require-await
export async function sign(id: string, data: Buffer, token: string) {
  // const secret = await retrieveSecret(id, token);
  throw new Error('Enclave: sign() is not yet implemented');
}

/**
 * The records of `auth`, its wrapped master key and the removal of `replacedAuth` go in one `setItems` call.
 * If this write fails, the storage stays as it was, but a Telegram setup has already replaced the token in Telegram.
 */
async function storeAuth(
  auth: AnyAuth, { session, entries }: AuthSetup, masterKeyAb: ArrayBuffer, replacedAuth?: AnyAuth,
) {
  try {
    const encryptedMasterKey = await encrypt(masterKeyAb, auth.getKey(session.token, true));
    await storage.setItems([
      ...entries,
      [buildMasterKeyStorageKeyPrefix(auth), encryptedMasterKey],
      ...(replacedAuth ? buildRemovalEntries(replacedAuth) : []),
    ]);
  } catch (err) {
    auth.clearSessions();
    throw err;
  }

  if (auth.type === 'passcode') {
    await clearPasscodeFailures();
  }
}

async function retrieveMasterKey(auth: AnyAuth, token: string) {
  const kek = auth.getKey(token);
  const masterKeyAb = await retrieveMasterKeyAb(auth, kek);

  return deriveKeyFromRandom(masterKeyAb);
}

async function retrieveMasterKeyAb(auth: AnyAuth, kek: CryptoKey) {
  const encryptedMasterKey = await storage.getItem(buildMasterKeyStorageKeyPrefix(auth));
  if (!encryptedMasterKey) {
    throw new EnclaveError('master_key_missing', `Enclave: no master key for the ${auth.type} auth`);
  }

  const masterKeyAb = await decrypt(encryptedMasterKey, kek, true);
  if (auth.type === 'passcode') await auth.recordOpensMasterKey(kek);

  return masterKeyAb;
}

function buildMasterKeyStorageKeyPrefix(auth: AnyAuth) {
  return `${MASTER_KEY_STORAGE_KEY_PREFIX}${auth.type}` as const;
}

function buildSecretStorageKey(id: string) {
  return `${SECRET_STORAGE_KEY_PREFIX}${id}` as const;
}

/**
 * A master key is minted from fresh randomness, so setting up an auth over a storage that already
 * holds one leaves every secret sealed under a key nothing can reproduce. Adding a second auth method
 * to a configured Enclave is `migrateAuth`; getting here means the caller mistook one for the other.
 */
async function assertNoMasterKey() {
  if (await hasProvisionedAuth()) {
    throw new EnclaveError('auth_already_configured', 'Enclave: auth is already configured');
  }
}

export async function importSecret(id: string, secret: string, token: string) {
  const auth = resolveAuth(token);
  const masterKey = await retrieveMasterKey(auth, token);
  const encryptedSecret = await encrypt(secret, masterKey);

  await storeEncryptedSecret(id, encryptedSecret);
}

export async function exportSecret(id: string, token: string) {
  const secret = await retrieveSecret(id, token);

  return secret;
}

/**
 * Reads several secrets for one use of the session: the master key is opened once and every secret is
 * decrypted with it. A storage migration reads every account it upgrades this way, so the authorization
 * that hands it a token needs no budget sized to the accounts. An id with no secret stored, or with one
 * that does not decrypt or waits for the check after a repair, is left out of the result rather than failing the others.
 */
export async function exportSecrets(ids: string[], token: string) {
  const auth = resolveAuth(token);
  const masterKey = await retrieveMasterKey(auth, token);
  const secrets: Record<string, string> = {};

  for (const id of ids) {
    const encryptedSecret = await readAvailableSecret(id);
    if (!encryptedSecret) continue;

    try {
      secrets[id] = await decrypt(encryptedSecret, masterKey);
    } catch (err) {
      logDebugError('exportSecrets: damaged secret', id, err);
    }
  }

  return secrets;
}

export async function duplicateSecret(fromId: string, toId: string) {
  const encryptedSecret = await loadEncryptedSecret(fromId);

  await storeEncryptedSecret(toId, encryptedSecret);
}

export async function getSecretFingerprint(id: string) {
  const encryptedSecret = await storage.getItem(buildSecretStorageKey(id));
  return encryptedSecret ? fingerprintEncryptedSecret(encryptedSecret) : undefined;
}

/**
 * `secretWrites` runs the check and the removal in one step, and every save of a secret waits for this step.
 * So the removal never takes a secret that was saved after the check.
 */
export function removeSecretIfStored(id: string, fingerprint: string) {
  return secretWrites.run(async () => {
    const storageKey = buildSecretStorageKey(id);
    const encryptedSecret = await storage.getItem(storageKey);
    if (encryptedSecret && await fingerprintEncryptedSecret(encryptedSecret) === fingerprint) {
      await storage.removeItem(storageKey);
    }
  });
}

// Taking a way in away changes how the wallet is protected, so it needs a live session like reading a secret
export async function removeAuth(authType: AuthType, token: string) {
  // The session must prove a way in that stays, or a user who forgot it would remove the one they still have
  if (getTokenAuthType(token) === authType) {
    throw new EnclaveError('wrong_auth', 'Enclave: an auth is removed only with a session of another auth');
  }

  const remainingAuth = resolveAuth(token);
  // A passcode change that an older build cut short left a passcode that checks out but no longer opens the master key
  await retrieveMasterKeyAb(remainingAuth, remainingAuth.getKey(token));

  const auth = auths.get(authType);
  if (!auth) return;

  const records = await readRecords(auth);
  await storage.setItems(buildRemovalEntries(auth));
  auths.delete(authType);

  await destroyRemovedAuth(auth, records);
}

// What an auth keeps outside the storage is found through its records, which are gone by the time it is destroyed
async function readRecords(auth: AnyAuth): Promise<AuthRecords> {
  const values = await Promise.all(auth.storageKeys.map((key) => storage.getItem(key)));

  return Object.fromEntries(auth.storageKeys.map((key, i) => [key, values[i]]));
}

function buildRemovalEntries(auth: AnyAuth): [StorageKey, undefined][] {
  return [buildMasterKeyStorageKeyPrefix(auth), ...auth.storageKeys].map((key) => [key, undefined]);
}

/**
 * What a removed auth keeps outside the storage cannot unlock anything without its records in the storage.
 * So a failed revoke is only logged, and the removal stays.
 */
async function destroyRemovedAuth(auth: AnyAuth, records: AuthRecords | undefined) {
  try {
    await auth.destroy(records);
  } catch (err) {
    logDebugError('Enclave: revoke a removed auth', err);
  }
}

/**
 * Resets the entire enclave, destroying all auth methods and secrets.
 * If the storage cannot be cleared, every auth stays as it was.
 */
export async function reset() {
  const removed = await Promise.all([...auths.values()].map(async (auth) => [auth, await readRecords(auth)] as const));
  await secretWrites.run(() => storage.clear());

  // Telegram may never answer its prompt. The app must be able to clear its cache as soon as the keys are gone.
  for (const [auth, records] of removed) {
    void destroyRemovedAuth(auth, records);
  }

  auths.clear();
}

async function retrieveSecret(id: string, token: string) {
  const auth = resolveAuth(token);
  const [encryptedSecret, masterKey] = await Promise.all([loadEncryptedSecret(id), retrieveMasterKey(auth, token)]);

  return decrypt(encryptedSecret, masterKey);
}

function storeEncryptedSecret(id: string, encryptedSecret: string) {
  return secretWrites.run(() => storage.setItem(buildSecretStorageKey(id), encryptedSecret));
}

async function loadEncryptedSecret(id: string) {
  const encryptedSecret = await readAvailableSecret(id);
  if (!encryptedSecret) throw new EnclaveError('secret_missing', `Enclave: no secret for ${id}`);

  return encryptedSecret;
}

async function readAvailableSecret(id: string) {
  const key = buildSecretStorageKey(id);
  return storage.pendingRepair?.keys.has(key) ? undefined : storage.getItem(key);
}
