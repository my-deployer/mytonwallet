import type { AuthRecords, AuthSetup } from '../types';

import { base64FromBuffer, bufferFromBase64, hexFromByteArray } from '../../util/casting';
import { logDebugError } from '../../util/logs';
import { randomBytes } from '../../util/random';
import { EnclaveError } from '../errors';

import BaseAuth from './BaseAuth';

const KEY_MATERIAL_BYTES = 32;
const KEYCHAIN_ACCOUNT_BYTES = 16;
const LEGACY_STORAGE_KEY = 'ElectronAuth:encryptedKeyMaterial';
const KEYCHAIN_ACCOUNT_STORAGE_KEY = 'ElectronAuth:keychainAccount';

type ElectronApi = NonNullable<typeof window.electron>;
type KeychainApi = Required<Pick<
  ElectronApi, 'getIsKeychainSupported' | 'keychainStore' | 'keychainRead' | 'keychainRemove'
>>;

// The keychain item never leaves this Mac, so it is used only where a passcode moves the wallet to a new one;
// elsewhere the key material stays a `safeStorage` blob that the shell decrypts after its own Touch ID prompt
export default class ElectronAuth extends BaseAuth {
  readonly type = 'biometric';
  readonly storageKeys = [LEGACY_STORAGE_KEY, KEYCHAIN_ACCOUNT_STORAGE_KEY] as const;

  #moveQueue = Promise.resolve();

  /**
   * Touch ID hardware is deliberately not required: `authorize` reads the key material back through a
   * prompt that asks for user presence - biometry where it exists, the macOS account password elsewhere.
   * What setup has to prove is that the prompt can be answered at all, and the only oracle for that is
   * the prompt itself: a Mac with no login password fails presence evaluation even though storing
   * succeeds, which would strand the account behind an `authorize` that can never succeed. So where
   * Touch ID cannot vouch for the prompt, setup reads the freshly stored key material once, before its
   * handle is returned - turning a permanent stranding into an immediate, retryable refusal. Where Touch ID
   * answers the prompt no probe runs: the OS requires a login password before enrolling biometry, so
   * the fallback is guaranteed.
   */
  async setup(
    _passcode?: string, isLong?: boolean, usageCount?: number, isBackedByPasscode?: boolean,
  ): Promise<AuthSetup> {
    const { electron } = window;
    const keyMaterial = Buffer.from(randomBytes(KEY_MATERIAL_BYTES));
    const keyMaterialBase64 = base64FromBuffer(keyMaterial);
    const keychain = isBackedByPasscode ? await getKeychain(electron) : undefined;

    // An item of an earlier setup is left in the keychain: it opens the master key until this setup is stored,
    // and nothing after that
    const entries: AuthSetup['entries'] = keychain
      ? [
        [KEYCHAIN_ACCOUNT_STORAGE_KEY, await storeInKeychain(keychain, keyMaterialBase64, electron)],
        [LEGACY_STORAGE_KEY, undefined],
      ]
      : [
        [LEGACY_STORAGE_KEY, await encryptForSafeStorage(electron, keyMaterialBase64)],
        [KEYCHAIN_ACCOUNT_STORAGE_KEY, undefined],
      ];

    return { session: await this.setupSession(keyMaterial, isLong, usageCount), entries };
  }

  async authorize(isLong?: boolean, _passcode?: string, usageCount?: number, isBackedByPasscode?: boolean) {
    const { keyMaterialBase64, encryptedKeyMaterial } = await this.#readKeyMaterial();

    if (encryptedKeyMaterial && isBackedByPasscode) {
      // Unlocks move one at a time, so a second one never stores over the item the first has just stored
      this.#moveQueue = this.#moveQueue.then(() => this.#moveToKeychain(encryptedKeyMaterial, keyMaterialBase64));
      await this.#moveQueue;
    }

    return this.setupSession(bufferFromBase64(keyMaterialBase64), isLong, usageCount);
  }

  async destroy(records?: AuthRecords) {
    await super.destroy();

    const account = records?.[KEYCHAIN_ACCOUNT_STORAGE_KEY];
    if (account) {
      await removeKeychainItem(account);
    }
  }

  // The key material moves as is, so the master key wrapped with it opens at every step of the move, and the
  // prompt that has just read it proved that presence can be confirmed on this Mac. A failed move changes nothing.
  async #moveToKeychain(encryptedKeyMaterial: string, keyMaterialBase64: string) {
    try {
      // A blob that an earlier unlock has moved, or that was replaced since this one read it, stays as it is
      if (await this.storage.getItem(LEGACY_STORAGE_KEY) !== encryptedKeyMaterial) return;

      const keychain = await getKeychain(window.electron);
      if (!keychain) return;

      // The account is kept before the item is stored, so a move cut short anywhere is redone under the same one
      const account = await this.storage.getItem(KEYCHAIN_ACCOUNT_STORAGE_KEY)
        ?? hexFromByteArray(randomBytes(KEYCHAIN_ACCOUNT_BYTES));
      await this.storage.setItem(KEYCHAIN_ACCOUNT_STORAGE_KEY, account);
      await keychain.keychainStore(account, keyMaterialBase64);
    } catch (err) {
      logDebugError('ElectronAuth', 'Cannot move the key material into the keychain', err);
      return;
    }

    await this.#removeLegacyBlob();
  }

  // A blob left behind is read again on the next unlock, which finishes the move
  async #removeLegacyBlob() {
    try {
      await this.storage.removeItem(LEGACY_STORAGE_KEY);
    } catch (err) {
      logDebugError('ElectronAuth', 'Cannot remove the safeStorage key material', err);
    }
  }

  async #readKeyMaterial() {
    const { electron } = window;
    // A blob next to an item is left by a move cut short, with the same key, or written by a bundle that knows no
    // keychain, with a newer one, so the blob is what the master key opens
    const encryptedKeyMaterial = await this.storage.getItem(LEGACY_STORAGE_KEY);
    const account = encryptedKeyMaterial ? undefined : await this.storage.getItem(KEYCHAIN_ACCOUNT_STORAGE_KEY);

    if (account) {
      // A shell without the keychain module, e.g. after a downgrade, cannot reach the item; the passcode can
      if (!electron?.keychainRead) {
        throw new Error('ElectronAuth: the keychain is not supported');
      }

      const { status, data } = await electron.keychainRead(account);
      if (status === 'missing') {
        throw new EnclaveError('auth_not_configured', 'ElectronAuth: the keychain item is missing');
      }
      if (status !== 'ok' || !data) {
        throw new Error(`ElectronAuth: user presence was not confirmed (${status})`);
      }

      return { keyMaterialBase64: data };
    }

    if (!encryptedKeyMaterial) {
      throw new EnclaveError('auth_not_configured', 'ElectronAuth: no key material is stored');
    }

    if (!electron?.decryptPassword) {
      throw new Error('ElectronAuth: encryption is not supported');
    }

    // The prompt reports refusal and plain cancellation alike as an absent value rather than a throw
    const keyMaterialBase64 = await electron.decryptPassword(encryptedKeyMaterial);
    if (!keyMaterialBase64) {
      throw new Error('ElectronAuth: user presence was not confirmed');
    }

    return { keyMaterialBase64, encryptedKeyMaterial };
  }
}

// The bundle runs in shells built before the keychain module, which lack these methods
async function getKeychain(electron: ElectronApi | undefined): Promise<KeychainApi | undefined> {
  if (
    !electron?.getIsKeychainSupported || !electron.keychainStore || !electron.keychainRead || !electron.keychainRemove
    || !await electron.getIsKeychainSupported()
  ) {
    return undefined;
  }

  return electron as KeychainApi;
}

async function removeKeychainItem(account: string) {
  try {
    await window.electron?.keychainRemove?.(account);
  } catch (err) {
    logDebugError('ElectronAuth', 'Cannot remove the keychain item', err);
  }
}

async function storeInKeychain(keychain: KeychainApi, keyMaterialBase64: string, electron: ElectronApi | undefined) {
  const account = hexFromByteArray(randomBytes(KEYCHAIN_ACCOUNT_BYTES));
  await keychain.keychainStore(account, keyMaterialBase64);

  if (!await electron?.getIsTouchIdSupported?.()) {
    const probed = await keychain.keychainRead(account);
    if (probed.data !== keyMaterialBase64) {
      await removeKeychainItem(account);
      logDebugError('ElectronAuth', 'User presence is not available', probed.status);
      // The i18n key, since the settings path shows this message as is
      throw new Error('Biometric setup failed.');
    }
  }

  return account;
}

async function encryptForSafeStorage(electron: ElectronApi | undefined, keyMaterialBase64: string) {
  if (
    !electron?.encryptPassword || !electron.decryptPassword
    || await electron.getIsEncryptionSupported?.() === false
  ) {
    throw new Error('ElectronAuth: encryption is not supported');
  }

  const encryptedKeyMaterial = await electron.encryptPassword(keyMaterialBase64);

  if (!await electron.getIsTouchIdSupported?.()) {
    const probed = await electron.decryptPassword(encryptedKeyMaterial);
    if (probed !== keyMaterialBase64) {
      logDebugError('ElectronAuth', 'User presence is not available');
      // The i18n key, since the settings path shows this message as is
      throw new Error('Biometric setup failed.');
    }
  }

  return encryptedKeyMaterial;
}
