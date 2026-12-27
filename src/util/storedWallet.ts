import type { AuthType } from '../global/types';
import { LEGACY_WALLET_SDK_KEYS, WALLET_SDK_KEYS } from '../electron/types';

import addonWalletStorageKeys from '../addons/walletStorageKeys';
import { fingerprintEncryptedSecret } from '../enclave/aes';
import {
  MASTER_KEY_STORAGE_KEY_PREFIX, PENDING_SECRET_REMOVAL_LIST_STORAGE_KEY, SECRET_STORAGE_KEY_PREFIX,
} from '../enclave/config';
import { LOCAL_RECORD_KEYS } from '../enclave/storage/localRecords';
import { areDeepEqual } from './areDeepEqual';
import { checkIsRecord } from './checkIsRecord';

export interface StoredWallet {
  sdk: Record<string, unknown>;
  enclave: Record<string, unknown>;
}

export interface WalletCopy extends StoredWallet {
  local: Record<string, unknown>;
  lostKeys: { sdk: string[]; enclave: string[] };
}

type AccountKind = 'view' | 'ledger' | 'mnemonic';

const LEGACY_CORE_KEYS = ['address', 'words', 'publicKey'];
export const WALLET_SDK_KEY_LIST = [...WALLET_SDK_KEYS];
// These records can only be recovered from a local copy.
export const DURABLE_SDK_KEYS = ['longOperations', ...addonWalletStorageKeys];
const UNLOCK_RECORDS: Record<AuthType, string[]> = {
  passcode: ['PasscodeAuth:salt', 'PasscodeAuth:verifierSalt', 'PasscodeAuth:verifier'],
  biometric: ['ElectronAuth:encryptedKeyMaterial'],
};

export function checkIsPaymentKey(key: string) {
  return key.startsWith('providerPayment:') || key.startsWith('perpsDepositReceipts:');
}

export function checkIsWalletJournalKey(key: string) {
  return key === 'layerzeroSwaps' || DURABLE_SDK_KEYS.includes(key) || checkIsPaymentKey(key);
}

export function checkHasWallet(enclaveKeys: unknown[], sdk: Record<string, unknown>) {
  const { accounts } = sdk;

  return enclaveKeys.length > 0
    || Boolean(accounts && typeof accounts === 'object' && Object.keys(accounts).length)
    || LEGACY_WALLET_SDK_KEYS.some((key) => sdk[key] !== undefined);
}

export function mergeLayerZeroSwaps(
  saved: unknown = {}, incoming: unknown = {}, mode: 'merge' | 'deferAdditions' | 'matchingOwners' = 'merge',
) {
  if (!checkIsRecord(saved) || !checkIsRecord(incoming)) throw new Error('Invalid LayerZero swap journal');

  const shouldDeferAdditions = mode !== 'merge';
  const swaps = shouldDeferAdditions ? { ...saved } : { ...incoming, ...saved };
  let shouldKeepCopy = false;
  let hasChanges = false;
  for (const [id, journal] of Object.entries(incoming)) {
    if (!Object.hasOwn(saved, id)) {
      if (shouldDeferAdditions) shouldKeepCopy = true;
      else hasChanges = true;
      continue;
    }

    const current = saved[id];
    if (areDeepEqual(current, journal)) continue;

    // Neither profile can prove which version already signed a transfer
    shouldKeepCopy = true;
    const versions = getJournalVersions(current);
    const owners = mode === 'matchingOwners' ? versions.map(getJournalOwner) : undefined;
    const count = versions.length;

    for (const incomingVersion of getJournalVersions(journal)) {
      if (owners) {
        const owner = getJournalOwner(incomingVersion);
        if (!owner || !owners.includes(owner)) continue;
      }

      if (!versions.some((version) => areDeepEqual(version, incomingVersion))) versions.push(incomingVersion);
    }

    if (versions.length === count) continue;

    swaps[id] = { conflictingJournals: versions };
    hasChanges = true;
  }

  return { swaps, shouldKeepCopy, hasChanges };
}

function getJournalVersions(journal: unknown): unknown[] {
  const { conflictingJournals } = readRecord(journal);
  return Array.isArray(conflictingJournals) ? conflictingJournals.flatMap(getJournalVersions) : [journal];
}

function getJournalOwner(journal: unknown) {
  const owner = readRecord(readRecord(journal).intent).owner;
  return checkIsFilled(owner) ? owner.toLowerCase() : undefined;
}

/**
 * The file contains the copy only when JSON lost no key of the copy, and the account list of the copy, if it has
 * one, is an object. Then a copy without accounts, legacy wallet keys and Enclave records is contained. Any other copy
 * is contained when all of these are true:
 * - The wallet of the file is complete.
 * - Each account of the copy matches the account with the same ID in the file, and that account has all its chains.
 * - The `mnemonicEncrypted` of each account of the copy, if it has one, is the same in the file.
 * - Each legacy wallet key of the copy has the same value in the file.
 * - Each secret of the copy belongs to an account of the copy, or the copy has a pending removal for its ID and
 *   ciphertext.
 * - Each secret of an account of the copy is in the file as the same ciphertext.
 * - Each other Enclave record of the copy is in the file with the same value.
 *
 * Matching addresses do not prove that a ciphertext in the file holds the same secret. An Auto-Updates switch of an
 * older version could put the accounts of one wallet next to the Enclave of another wallet. So the ciphertexts are
 * compared. A copy of the same wallet with other ciphertexts stays, because nothing shows that they match without the
 * password.
 */
export async function checkContainsCopy(file: StoredWallet, copy: WalletCopy) {
  if (copy.lostKeys.sdk.length || copy.lostKeys.enclave.length) return false;
  if (copy.sdk.accounts !== undefined && !checkIsRecord(copy.sdk.accounts)) return false;

  const copyAccounts = readRecord(copy.sdk.accounts);
  const legacyKeys = LEGACY_WALLET_SDK_KEYS.filter((key) => copy.sdk[key] !== undefined);
  const enclaveKeys = Object.keys(copy.enclave);
  const secretKeys = enclaveKeys.filter((key) => key.startsWith(SECRET_STORAGE_KEY_PREFIX));

  if (!Object.keys(copyAccounts).length && !legacyKeys.length && !enclaveKeys.length) return true;
  if (!checkHasCompleteWallet(file)) return false;

  const fileAccounts = readRecord(file.sdk.accounts);
  const removals = readPendingRemovals(copy.local[PENDING_SECRET_REMOVAL_LIST_STORAGE_KEY]);
  const accountSecretKeys = secretKeys
    .filter((key) => Object.hasOwn(copyAccounts, key.slice(SECRET_STORAGE_KEY_PREFIX.length)));
  const unwrapKeys = enclaveKeys.filter((key) => !key.startsWith(SECRET_STORAGE_KEY_PREFIX));

  const areAccountsInFile = Object.entries(copyAccounts).every(([id, value]) => {
    const account = readRecord(value);
    const fileAccount = readRecord(fileAccounts[id]);

    return Object.hasOwn(fileAccounts, id) && checkContainsAccount(fileAccount, account)
      && (account.mnemonicEncrypted === undefined
        || areDeepEqual(account.mnemonicEncrypted, fileAccount.mnemonicEncrypted));
  });

  const removedSecretChecks = await Promise.all(secretKeys
    .filter((key) => !accountSecretKeys.includes(key))
    .map((key) => checkIsRemovalPending(removals, key, copy.enclave[key])));

  return areAccountsInFile
    && legacyKeys.every((key) => areDeepEqual(file.sdk[key], copy.sdk[key]))
    && removedSecretChecks.every(Boolean)
    && [...accountSecretKeys, ...unwrapKeys].every((key) => (
      Object.hasOwn(file.enclave, key) && areDeepEqual(copy.enclave[key], file.enclave[key])
    ));
}

/**
 * The file holds these records of the copy when it has each of their entries with the same value. The check stands
 * apart from `checkContainsCopy`, because a copy that fails only this check still holds the wallet of the file: it
 * stays in its profile, but not as a copy with another wallet.
 */
export function checkContainsDurableRecords(file: StoredWallet, copy: WalletCopy) {
  return Object.entries(copy.sdk).every(([key, records]) => {
    if (checkIsPaymentKey(key)) return areDeepEqual(records, file.sdk[key]);
    if (!DURABLE_SDK_KEYS.includes(key) || records === undefined) return true;

    const saved = readRecord(file.sdk[key]);

    return checkIsRecord(records) && Object.entries(records).every(([id, record]) => (
      Object.hasOwn(saved, id) && areDeepEqual(saved[id], record)
    ));
  });
}

export function selectRepairRecords(file: StoredWallet, copy: WalletCopy) {
  if (!checkIsCopyReadable(copy) || !checkHasUnlockMethod(copy.enclave)) return undefined;

  const fileAccounts = readRecord(file.sdk.accounts);
  const copyAccounts = readRecord(copy.sdk.accounts);
  const secretKeys = new Set(Object.keys(fileAccounts)
    .filter((id) => (
      checkIsFilled(copy.enclave[`${SECRET_STORAGE_KEY_PREFIX}${id}`])
      && checkMatchesAccount(readRecord(fileAccounts[id]), readRecord(copyAccounts[id]))
    ))
    .map((id) => `${SECRET_STORAGE_KEY_PREFIX}${id}`));
  if (!secretKeys.size) return undefined;

  return {
    enclave: Object.fromEntries(Object.entries(copy.enclave)
      .filter(([key]) => !key.startsWith(SECRET_STORAGE_KEY_PREFIX) || secretKeys.has(key))),
    local: Object.fromEntries(LOCAL_RECORD_KEYS.map((key) => [key, copy.local[key]])),
  };
}

export function getSecretKeys(enclave: Record<string, unknown>) {
  return Object.keys(enclave).filter((key) => key.startsWith(SECRET_STORAGE_KEY_PREFIX));
}

export async function getSecretFingerprints(enclave: Record<string, unknown>) {
  const keys = getSecretKeys(enclave);
  const entries = await Promise.all(keys.map(async (key) => {
    const secret = enclave[key];
    return [key, checkIsFilled(secret) ? await fingerprintEncryptedSecret(secret) : undefined] as const;
  }));

  return Object.fromEntries(entries);
}

export function checkHasCompleteWallet({ sdk, enclave }: StoredWallet) {
  const accounts = Object.entries(readRecord(sdk.accounts));
  if (!accounts.length) return LEGACY_CORE_KEYS.every((key) => checkIsFilled(sdk[key]));

  const hasUnlockMethod = checkHasUnlockMethod(enclave);
  const legacyMnemonics = readRecord(sdk.mnemonicsEncrypted);

  return accounts.every(([id, value]) => {
    const account = readRecord(value);

    return readChainValues(account, 'address').size > 0 && (getAccountKind(account) !== 'mnemonic'
      || checkIsFilled(account.mnemonicEncrypted)
      || checkIsFilled(legacyMnemonics[id])
      || (hasUnlockMethod && checkIsFilled(enclave[`${SECRET_STORAGE_KEY_PREFIX}${id}`])));
  });
}

export function checkIsCopyReadable({ lostKeys }: WalletCopy) {
  return !lostKeys.enclave.length && !lostKeys.sdk.some((key) => WALLET_SDK_KEYS.has(key));
}

function checkContainsAccount(fileAccount: Record<string, unknown>, copyAccount: Record<string, unknown>) {
  const fileAddresses = readChainValues(fileAccount, 'address');

  return checkMatchesAccount(fileAccount, copyAccount)
    && [...readChainValues(copyAccount, 'address').keys()].every((chain) => fileAddresses.has(chain));
}

function checkMatchesAccount(fileAccount: Record<string, unknown>, copyAccount: Record<string, unknown>) {
  if (getAccountKind(fileAccount) !== getAccountKind(copyAccount)) return false;

  const fileAddresses = readChainValues(fileAccount, 'address');
  const copyAddresses = readChainValues(copyAccount, 'address');
  const commonChains = [...copyAddresses.keys()].filter((chain) => fileAddresses.has(chain));
  const filePublicKeys = readChainValues(fileAccount, 'publicKey');
  const copyPublicKeys = readChainValues(copyAccount, 'publicKey');

  return commonChains.length > 0 && commonChains.every((chain) => (
    fileAddresses.get(chain) === copyAddresses.get(chain)
    && (!filePublicKeys.has(chain) || !copyPublicKeys.has(chain)
      || filePublicKeys.get(chain) === copyPublicKeys.get(chain))
  ));
}

function checkHasUnlockMethod(enclave: Record<string, unknown>) {
  return Object.keys(enclave).some((key) => {
    if (!key.startsWith(MASTER_KEY_STORAGE_KEY_PREFIX) || !checkIsFilled(enclave[key])) return false;

    const records = UNLOCK_RECORDS[key.slice(MASTER_KEY_STORAGE_KEY_PREFIX.length) as AuthType] ?? [];

    return records.every((record) => checkIsFilled(enclave[record]));
  });
}

function getAccountKind(account: Record<string, unknown>): AccountKind {
  if (account.type === 'view') return 'view';

  return account.ledger || account.type === 'ledger' || account.type === 'hardware' ? 'ledger' : 'mnemonic';
}

// Reads the three formats of a stored account: wallets by chain in `byChain`, wallets by chain in the fields of the
// account itself, and one TON wallet with `address` and `publicKey` at the top level of the account
function readChainValues(account: Record<string, unknown>, field: 'address' | 'publicKey') {
  const values = new Map<string, string>();
  const wallets = checkIsRecord(account.byChain) ? account.byChain : account;

  for (const [chain, wallet] of Object.entries(wallets)) {
    const value = readRecord(wallet)[field];
    if (checkIsFilled(value)) values.set(chain, value);
  }

  if (checkIsFilled(account[field]) && !values.has('ton')) values.set('ton', account[field]);

  return values;
}

function readPendingRemovals(journal: unknown) {
  try {
    const removals: unknown = typeof journal === 'string' ? JSON.parse(journal) : [];

    return Array.isArray(removals) ? removals.map(readRecord) : [];
  } catch {
    return [];
  }
}

async function checkIsRemovalPending(removals: Record<string, unknown>[], key: string, encryptedSecret: unknown) {
  if (!checkIsFilled(encryptedSecret)) return false;

  const id = key.slice(SECRET_STORAGE_KEY_PREFIX.length);
  const fingerprint = await fingerprintEncryptedSecret(encryptedSecret);

  return removals.some((removal) => removal.id === id && removal.fingerprint === fingerprint);
}

function checkIsFilled(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function readRecord(value: unknown): Record<string, unknown> {
  return checkIsRecord(value) ? value : {};
}
