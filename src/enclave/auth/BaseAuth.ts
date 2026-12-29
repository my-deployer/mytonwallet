import type { AuthType, EnclaveSession } from '../../global/types';
import type { AuthRecords, AuthSetup, SimpleStorage, StorageKey } from '../types';

import { hexFromByteArray } from '../../util/casting';
import { randomBytes } from '../../util/random';
import { EnclaveError } from '../errors';
import { deriveKeyFromPasscode, deriveKeyFromRandom } from './deriveKey';

const LONG_SESSION_DURATION = 5 * 60 * 1000; // 5 min
const REPLACED_SESSION_DURATION = 5 * 60 * 1000; // 5 min

interface SessionWithKey extends EnclaveSession {
  key: CryptoKey;
  encryptOnlyKey: CryptoKey;
  remainingUsages: number;
  /** Set once a newer session replaces this usage-counted one */
  replacedUntil?: number;
  timeout?: ReturnType<typeof setTimeout>;
}

type KeyMaterial = ArrayBuffer | [passcode: string, salt: string, iterations: number];

export default abstract class BaseAuth {
  readonly abstract type: AuthType;
  readonly abstract storageKeys: readonly StorageKey[];

  // An operation may wait for minutes before it signs, so authorizing another one must not end its session
  #sessions = new Map<string, SessionWithKey>();

  constructor(protected storage: SimpleStorage) {
  }

  /** `isBackedByPasscode`: a passcode auth unlocks the same master key and stays after this setup */
  abstract setup(
    passcode?: string, isLong?: boolean, usageCount?: number, isBackedByPasscode?: boolean,
  ): Promise<AuthSetup>;

  abstract authorize(
    isLong?: boolean, passcode?: string, usageCount?: number, isBackedByPasscode?: boolean,
  ): Promise<EnclaveSession>;

  /** `records`: what this auth held under its `storageKeys`, read before the removal that precedes this call */
  destroy(_records?: AuthRecords) {
    this.clearSessions();
    return Promise.resolve();
  }

  getKey(token: string, isEncryptOnly = false): CryptoKey {
    const session = this.#sessions.get(token);
    // `unknown_token` is left for a token that maps to no configured auth
    if (!session) {
      throw new EnclaveError('session_expired', 'Enclave: no active session for this token');
    }

    // Encrypt-only keys do not expire
    if (isEncryptOnly) {
      return session.encryptOnlyKey;
    }

    const endsAt = session.validUntil ?? session.replacedUntil;
    const isSpent = session.validUntil === undefined && session.remainingUsages <= 0;

    if (isSpent || (endsAt !== undefined && Date.now() >= endsAt)) {
      this.#endSession(session);
      throw new EnclaveError('session_expired', 'Enclave: the session has expired');
    }

    // This session has a usage counter, so spend one use, and clear the session if no reads are left
    if (session.validUntil === undefined) {
      session.remainingUsages -= 1;
      if (session.remainingUsages <= 0) {
        this.#endSession(session);
      }
    }

    return session.key;
  }

  /** Ends every session, including those that a newer one replaced */
  clearSessions() {
    this.#sessions.forEach((session) => this.#endSession(session));
  }

  /**
   * Hands back the reads an operation asked for and did not take. A flow has to name its budget
   * before it starts, so it names the largest it might need; a usage counter has no expiry of its
   * own, so whatever it overshot by would otherwise stay a live permission to read the private key
   * until some time after the next authorization. A session measured in time is left alone - it is
   * granted for a span rather than for a count, and giving it back early is what locking is for.
   */
  releaseSession(token: string) {
    const session = this.#sessions.get(token);
    if (!session || session.validUntil !== undefined) return;

    this.#endSession(session);
  }

  protected async setupSession(keyMaterial: KeyMaterial, isLong?: boolean, usageCount = 1) {
    const token = `${this.type}:${hexFromByteArray(randomBytes(16))}`;
    const validUntil = isLong ? Date.now() + LONG_SESSION_DURATION : undefined;
    const [key, encryptOnlyKey] = await Promise.all([
      this.#deriveKey(keyMaterial),
      this.#deriveKey(keyMaterial, ['encrypt']),
    ]);

    this.#limitReplacedSessions();

    const session: SessionWithKey = { token, validUntil, key, encryptOnlyKey, remainingUsages: usageCount };
    this.#sessions.set(token, session);

    if (validUntil !== undefined) this.#endSessionAt(session, validUntil);

    return { token, validUntil };
  }

  /** The key of a live session, without spending a use of it */
  protected peekKey(token: string) {
    return this.#sessions.get(token)?.key;
  }

  /** A session that nobody released would otherwise outlive the newer one, which has no reason to end it */
  #limitReplacedSessions() {
    this.#sessions.forEach((session) => {
      if (session.validUntil !== undefined || session.replacedUntil !== undefined) return;

      session.replacedUntil = Date.now() + REPLACED_SESSION_DURATION;
      this.#endSessionAt(session, session.replacedUntil);
    });
  }

  // The timer drops the key on time even if the session is never used again
  #endSessionAt(session: SessionWithKey, endsAt: number) {
    session.timeout = setTimeout(() => this.#endSession(session), endsAt - Date.now());
  }

  #deriveKey(keyMaterial: KeyMaterial, keyUsages?: KeyUsage[]) {
    if (Array.isArray(keyMaterial)) {
      const [passcode, salt, iterations] = keyMaterial;

      return deriveKeyFromPasscode(passcode, salt, iterations, keyUsages);
    } else {
      return deriveKeyFromRandom(keyMaterial, keyUsages);
    }
  }

  #endSession({ token, timeout }: SessionWithKey) {
    this.#sessions.delete(token);
    clearTimeout(timeout);
  }
}
