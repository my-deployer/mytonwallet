import * as bip39 from 'bip39';

import { logDebugError } from '../../util/logs';
import { callWindow } from '../../util/windowProvider/connector';

export function generateBip39Mnemonic() {
  return bip39.generateMnemonic(128).split(' ');
}

export function validateBip39Mnemonic(mnemonic: string[]) {
  return bip39.validateMnemonic(mnemonic.join(' '));
}

/**
 * Derives the BIP-39 seed that every chain derives its keys from. It costs 2048 rounds of PBKDF2, so an operation
 * derives it once and passes it to every chain. The seed is as secret as the words: never log, persist or keep it
 * beyond the operation. Wiping it with `fill(0)` when the operation ends shortens how long these bytes stay in
 * memory, but not the words or the copies the chains derive from it.
 */
export function mnemonicToBip39Seed(mnemonic: string[]): Uint8Array {
  return bip39.mnemonicToSeedSync(mnemonic.join(' '));
}

/**
 * TODO [Enclave step 2]
 *
 * The secret leaves the Enclave here and temporarily lives in the JS context. This is a known
 * limitation of the current architecture, not an oversight: signing is planned to move inside
 * the Enclave (see `sign` in `src/enclave/enclave.ts`), and this export will be removed.
 */
/**
 * The mnemonics of several accounts for one use of the token. An account with no secret stored is left out;
 * `undefined` means the token itself was refused.
 */
export async function getMnemonics(
  accountIds: string[], enclaveToken: string,
): Promise<Record<string, string[]> | undefined> {
  try {
    const secrets = JSON.parse(
      await callWindow('exportSecrets', JSON.stringify(accountIds), enclaveToken),
    ) as Record<string, string>;

    return Object.fromEntries(Object.entries(secrets).map(([accountId, secret]) => [accountId, secret.split(' ')]));
  } catch (err) {
    logDebugError('getMnemonics', err);
    return undefined;
  }
}

export async function getMnemonic(accountId: string, enclaveToken: string): Promise<string[] | undefined> {
  try {
    const mnemonicString = await callWindow('exportSecret', accountId, enclaveToken);

    return mnemonicString.split(' ');
  } catch (err) {
    logDebugError('getMnemonic', err);
    return undefined;
  }
}
