import type { AuthSetup, SimpleStorage } from '../types';

import { hexFromArrayBuffer } from '../../util/casting';
import { logDebugError } from '../../util/logs';
import { randomBase64 } from '../../util/random';
import { EnclaveError } from '../errors';
import { deriveBitsFromPasscode, LEGACY_PBKDF2_ITERATIONS, PBKDF2_ITERATIONS } from './deriveKey';
import { checkWithPasscodeLimit } from './passcodeLimit';

import BaseAuth from './BaseAuth';

const SALT_BYTES = 16;
const STORAGE_KEY_SALT = 'PasscodeAuth:salt';
const STORAGE_KEY_VERIFIER_SALT = 'PasscodeAuth:verifierSalt';
const STORAGE_KEY_VERIFIER = 'PasscodeAuth:verifier';
const STORAGE_KEY_OPENS_MASTER_KEY = 'PasscodeAuth:opensMasterKey';
const VERIFIER_ITERATIONS_SEPARATOR = ':';
const VERIFIER_PATTERN = /^[0-9a-f]{64}$/;
const SUPPORTED_ITERATIONS = [LEGACY_PBKDF2_ITERATIONS, PBKDF2_ITERATIONS];
// A count has to be readable for a whole release before any build writes it: a build rolled back
// past the one that wrote it answers the right passcode with `wrong_passcode`
const SETUP_ITERATIONS = LEGACY_PBKDF2_ITERATIONS;

export default class PasscodeAuth extends BaseAuth {
  readonly type = 'passcode';
  readonly storageKeys = [
    STORAGE_KEY_SALT, STORAGE_KEY_VERIFIER_SALT, STORAGE_KEY_VERIFIER, STORAGE_KEY_OPENS_MASTER_KEY,
  ] as const;

  #fingerprints = new WeakMap<CryptoKey, string>();

  // Builds that wrote the records and the master key wrapped under the passcode apart may have left, cut short,
  // records that check a passcode the wrap does not answer to
  static async opensMasterKey(storage: SimpleStorage) {
    const fingerprint = await readFingerprint(storage);

    return Boolean(fingerprint) && await storage.getItem(STORAGE_KEY_OPENS_MASTER_KEY) === fingerprint;
  }

  /** For the caller that has just opened the master key with `kek`, the key of a session */
  async recordOpensMasterKey(kek: CryptoKey) {
    const fingerprint = this.#fingerprints.get(kek);

    try {
      if (!fingerprint || await readFingerprint(this.storage) !== fingerprint) return;

      if (await this.storage.getItem(STORAGE_KEY_OPENS_MASTER_KEY) !== fingerprint) {
        await this.storage.setItem(STORAGE_KEY_OPENS_MASTER_KEY, fingerprint);
      }
    } catch (err) {
      logDebugError('PasscodeAuth', 'Cannot record that the passcode opens the master key', err);
    }
  }

  async setup(passcode: string): Promise<AuthSetup> {
    const salt = randomBase64(SALT_BYTES);
    const verifierSalt = randomBase64(SALT_BYTES);
    const verifier = await generateVerifier(passcode, verifierSalt, SETUP_ITERATIONS);
    const storedVerifier = formatStoredVerifier(SETUP_ITERATIONS, verifier);
    const fingerprint = await fingerprintRecords([salt, verifierSalt, storedVerifier]);

    const session = await this.setupSession([passcode, salt, SETUP_ITERATIONS]);
    this.#keepFingerprint(session.token, fingerprint);

    return {
      session,
      // The master key wrapped under this passcode is stored in the same write, so the proof holds from the start
      entries: [
        [STORAGE_KEY_SALT, salt],
        [STORAGE_KEY_VERIFIER_SALT, verifierSalt],
        [STORAGE_KEY_VERIFIER, storedVerifier],
        [STORAGE_KEY_OPENS_MASTER_KEY, fingerprint],
      ],
    };
  }

  async authorize(isLong: boolean, passcode: string, usageCount?: number) {
    const [salt, verifierSalt, storedVerifier] = await Promise.all([
      this.storage.getItem(STORAGE_KEY_SALT),
      this.storage.getItem(STORAGE_KEY_VERIFIER_SALT),
      this.storage.getItem(STORAGE_KEY_VERIFIER),
    ]);
    if (!salt || !verifierSalt || !storedVerifier) {
      throw new EnclaveError('auth_not_configured', 'PasscodeAuth: Missing salt or verifier');
    }

    const expected = parseStoredVerifier(storedVerifier);
    const isRight = await checkWithPasscodeLimit(async () => (
      await generateVerifier(passcode, verifierSalt, expected.iterations) === expected.verifier || undefined
    ));
    if (!isRight) throw new EnclaveError('wrong_passcode', 'PasscodeAuth: Invalid passcode');

    const fingerprint = await fingerprintRecords([salt, verifierSalt, storedVerifier]);
    const session = await this.setupSession([passcode, salt, expected.iterations], isLong, usageCount);
    this.#keepFingerprint(session.token, fingerprint);

    return session;
  }

  #keepFingerprint(token: string, fingerprint: string) {
    const key = this.peekKey(token);
    if (key) this.#fingerprints.set(key, fingerprint);
  }
}

// Every setup draws both salts afresh, so a fingerprint matches only the records of one setup, written in full
async function readFingerprint(storage: SimpleStorage) {
  const records = await Promise.all([
    storage.getItem(STORAGE_KEY_SALT),
    storage.getItem(STORAGE_KEY_VERIFIER_SALT),
    storage.getItem(STORAGE_KEY_VERIFIER),
  ]);
  if (!records.every(Boolean)) return undefined;

  return fingerprintRecords(records as string[]);
}

async function fingerprintRecords(records: string[]) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(records.join(' ')));

  return hexFromArrayBuffer(digest);
}

// The verifier is derived with PBKDF2, so every offline passcode guess costs a full derivation.
// Its salt must stay distinct from the session-key salt: with the same salt, the stored verifier
// would equal the KEK bits, letting anyone with storage access decrypt the master key directly.
async function generateVerifier(passcode: string, verifierSalt: string, iterations: number): Promise<string> {
  const verifierAb = await deriveBitsFromPasscode(passcode, verifierSalt, iterations);

  return hexFromArrayBuffer(verifierAb);
}

// The count lives in the verifier's own record, so a write cut short cannot pair one setup's count
// with another setup's verifier. A record that names no count was derived with the legacy one.
function formatStoredVerifier(iterations: number, verifier: string) {
  return iterations === LEGACY_PBKDF2_ITERATIONS
    ? verifier
    : `${iterations}${VERIFIER_ITERATIONS_SEPARATOR}${verifier}`;
}

function parseStoredVerifier(storedVerifier: string) {
  const separatorIndex = storedVerifier.indexOf(VERIFIER_ITERATIONS_SEPARATOR);
  if (separatorIndex === -1) {
    return { iterations: LEGACY_PBKDF2_ITERATIONS, verifier: storedVerifier };
  }

  const recorded = storedVerifier.slice(0, separatorIndex);
  const iterations = SUPPORTED_ITERATIONS.find((supported) => String(supported) === recorded);
  if (!iterations) {
    throw new EnclaveError('auth_not_configured', 'PasscodeAuth: Unsupported iteration count');
  }

  const verifier = storedVerifier.slice(separatorIndex + 1);
  if (!VERIFIER_PATTERN.test(verifier)) {
    throw new EnclaveError('auth_not_configured', 'PasscodeAuth: Malformed verifier');
  }

  return { iterations, verifier };
}
