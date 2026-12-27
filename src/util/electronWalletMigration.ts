import type { WalletStorageApi } from './electronWalletStorage';
import type { WalletCopy } from './storedWallet';
import { WALLET_SDK_KEYS } from '../electron/types';

import {
  GLOBAL_STATE_CACHE_KEY, INDEXED_DB_NAME, INDEXED_DB_STORE_NAME, WALLET_STORAGE_MARK_KEY,
} from '../config';
import {
  INDEXED_DB_NAME as ENCLAVE_INDEXED_DB_NAME, INDEXED_DB_STORE_NAME as ENCLAVE_INDEXED_DB_STORE_NAME,
  MASTER_KEY_STORAGE_KEY_PREFIX, PASSCODE_FAILURE_STORAGE_KEY,
} from '../enclave/config';
import { LOCAL_RECORD_KEYS } from '../enclave/storage/localRecords';
import { raceWithAbortSignal } from './abortSignal';
import { areDeepEqual } from './areDeepEqual';
import { checkIsRecord } from './checkIsRecord';
import { pickTruthy } from './iteratees';
import { logDebugError } from './logs';
import {
  checkHasWallet, checkIsPaymentKey, checkIsWalletJournalKey, mergeLayerZeroSwaps, WALLET_SDK_KEY_LIST,
} from './storedWallet';
import { decodeText, decodeValues, withSwapJournalLock } from './walletStorageValues';

type MigrationOutcome = 'file' | 'browser' | 'unavailable';

interface WalletRecords {
  sdk: Record<string, string>;
  enclave: Record<string, string>;
  local: Record<string, string | null>;
}
type MigrationState = 'imported' | 'done' | 'copyLeft';

interface MigrationRecord {
  state: MigrationState;
  skippedKeys?: string[];
}

interface BrowserWallet {
  sdk: Map<IDBValidKey, unknown>;
  enclave: Map<IDBValidKey, unknown>;
}

export const REBUILD_WALLET_LIST_KEY = 'rebuildWalletList';

const DONE_RECORD: MigrationRecord = { state: 'done' };
const BIOMETRIC_KEY = `${MASTER_KEY_STORAGE_KEY_PREFIX}biometric`;
const PASSCODE_KEY = `${MASTER_KEY_STORAGE_KEY_PREFIX}passcode`;
const ELECTRON_AUTH_KEY_PREFIX = 'ElectronAuth:';

class WalletJournalError extends Error {}

let recordState: MigrationState | undefined;

export async function migrateProfileToWalletStorage(
  api: WalletStorageApi, recordText?: string,
): Promise<MigrationOutcome> {
  const record = recordText ? parseRecord(recordText) : undefined;
  recordState = record?.state;

  if (record) {
    markProfileMoved();
    if (record.state === 'imported') await resumeImport(api, await readBrowserWallet(), record);

    return 'file';
  }

  const [fileEnclave, fileSdk] = await Promise.all([
    api.readWalletStorage('enclave'),
    api.readWalletStorage('sdk', WALLET_SDK_KEY_LIST),
  ]);

  if (checkHasWallet(Object.keys(fileEnclave), decodeValues(fileSdk))) {
    const hasCopy = await readBrowserWallet().then(
      (browser) => checkHasJournals(browser) || checkHasBrowserWallet(browser),
      (err) => {
        logDebugError('Electron: the profile storage did not read next to the wallet of the file', err);
        return true;
      },
    );
    await writeRecord(api, hasCopy ? 'copyLeft' : 'done');
    markProfileMoved();

    return 'file';
  }

  if (localStorage.getItem(WALLET_STORAGE_MARK_KEY)) {
    await writeRecord(api, 'copyLeft');
    return 'file';
  }

  try {
    const browser = await readBrowserWallet();
    const hasBrowserWallet = checkHasBrowserWallet(browser);
    // A UI cache that lists wallets while no storage holds one means the profile has lost its IndexedDB. The cache is
    // all that is left of these wallets, and a move would clear it against the empty file.
    if (!hasBrowserWallet && checkHasCachedWallets()) return getFallbackStorage(api);

    if (hasBrowserWallet || (browser.sdk.size > 0 && !Object.keys(await api.readWalletStorage('sdk')).length)) {
      return await importBrowserWallet(api, browser);
    }

    await writeRecord(api, checkHasJournals(browser) ? 'copyLeft' : 'done');
  } catch (err) {
    logDebugError('Electron: the profile storage did not move into the file', err);
    return err instanceof WalletJournalError ? 'unavailable' : getFallbackStorage(api);
  }

  markProfileMoved();
  return 'file';
}

async function getFallbackStorage(api: WalletStorageApi): Promise<MigrationOutcome> {
  try {
    const sdk = await api.readWalletStorage('sdk');
    return Object.keys(sdk).some(checkIsWalletJournalKey) ? 'unavailable' : 'browser';
  } catch (err) {
    logDebugError('Electron: the operation journals of the file could not be checked', err);
    return 'unavailable';
  }
}

export function checkIsOwnCopyLeft() {
  return recordState === 'copyLeft';
}

export async function readOwnWalletCopy(): Promise<WalletCopy> {
  const browser = await readBrowserWallet();
  const lostKeys: WalletCopy['lostKeys'] = { sdk: [], enclave: [] };
  const sdk = encodeStore(browser.sdk, (key) => lostKeys.sdk.push(key));
  const enclave = encodeStore(browser.enclave, (key) => lostKeys.enclave.push(key));
  const local = Object.fromEntries(LOCAL_RECORD_KEYS.map((key) => [key, localStorage.getItem(key) ?? undefined]));

  return { sdk: decodeValues(sdk), enclave: decodeValues(enclave), local, lostKeys };
}

export async function clearOwnWalletCopy(api: WalletStorageApi, revision: number, signal: AbortSignal) {
  const electron = window.electron;
  if (!electron?.beginOwnWalletCleanup || !electron.endOwnWalletCleanup) return;

  await electron.flushStorage?.();
  if (signal.aborted) return;

  // Start the monotonic timer before the request so time spent in IPC counts against the hold.
  const startedAt = performance.now();
  const hold = await electron.beginOwnWalletCleanup(revision);
  if (!hold) return;

  const canContinue = () => !signal.aborted && performance.now() - startedAt < hold.timeoutMs;
  try {
    await raceWithAbortSignal(() => clearBrowserWallet(canContinue, signal), signal);
  } finally {
    await electron.endOwnWalletCleanup(hold.id);
  }

  if (canContinue()) await writeRecord(api, 'done');
}

export async function importOwnWalletCopy(api: WalletStorageApi) {
  return importBrowserWallet(api, await readBrowserWallet());
}

function checkHasJournals(browser: BrowserWallet) {
  return [...browser.sdk.keys()].some((key) => typeof key === 'string' && checkIsWalletJournalKey(key));
}

function checkHasBrowserWallet(browser: BrowserWallet) {
  return checkHasWallet([...browser.enclave.keys()], convertToRecord(browser.sdk));
}

function checkHasCachedWallets() {
  try {
    const cache = JSON.parse(localStorage.getItem(GLOBAL_STATE_CACHE_KEY) ?? '{}');

    return Object.keys(cache?.accounts?.byId ?? {}).length > 0;
  } catch {
    return false;
  }
}

async function importBrowserWallet(api: WalletStorageApi, browser: BrowserWallet): Promise<MigrationOutcome> {
  const skippedKeys: string[] = [];
  const sdk = encodeStore(browser.sdk, (key) => {
    if (WALLET_SDK_KEYS.has(key) || checkIsWalletJournalKey(key)) throwLostValue(key);
    skippedKeys.push(key);
  });
  const enclave = encodeStore(browser.enclave, throwLostValue);
  const local = readLocalRecords();
  if (checkIsOwnCopyLeft()) local[REBUILD_WALLET_LIST_KEY] = JSON.stringify(true);

  const record: MigrationRecord = { state: 'imported', ...(skippedKeys.length && { skippedKeys }) };

  const imported = await writeWalletImport(api, sdk, enclave, local, JSON.stringify(record));
  recordState = record.state;

  try {
    markProfileMoved();
    await verifyAndClearImport(api, { ...imported, enclave }, record);
  } catch (err) {
    logDebugError('Electron: the imported wallet could not be verified or the move did not finish', err);
    return 'unavailable';
  }

  return 'file';
}

export function getOutcomeKey() {
  return `otherProfileCopy:${location.origin}`;
}

// A file without accounts can still hold operation records from before the exit.
export function writeWalletImport(
  api: WalletStorageApi,
  sdk: Record<string, string>,
  enclave: Record<string, string>,
  local: Record<string, string | null>,
  migration?: string,
) {
  return withSwapJournalLock(async () => {
    let canUseBrowser = false;
    try {
      const file = await api.readWalletStorage('sdk');
      if (checkIsOwnCopyLeft() && !window.electron?.readWalletForCleanup) {
        // Older shells do not check for a new wallet before replacing the file contents.
        const keys = Object.keys(await api.readWalletStorage('enclave'));
        if (checkHasWallet(keys, decodeValues(pickTruthy(file, WALLET_SDK_KEY_LIST)))) {
          throw new Error('The file holds a wallet');
        }
      }

      const saved = Object.fromEntries(Object.entries(file).filter(([key]) => checkIsWalletJournalKey(key)));
      const { swaps, shouldKeepCopy: hasSwapConflict } = mergeLayerZeroSwaps(
        decodeText(saved.layerzeroSwaps), decodeText(sdk.layerzeroSwaps),
      );
      canUseBrowser = !Object.keys(saved).length;
      let shouldKeepCopy = hasSwapConflict;
      const imported = { ...saved, ...sdk };
      if (saved.layerzeroSwaps !== undefined) imported.layerzeroSwaps = JSON.stringify(swaps);

      for (const [key, text] of Object.entries(saved)) {
        if (key === 'layerzeroSwaps' || sdk[key] === undefined || text === sdk[key]) continue;

        const current = decodeText(text);
        const incoming = decodeText(sdk[key]);
        if (checkIsPaymentKey(key)) {
          if (!areDeepEqual(current, incoming)) throw new Error('Conflicting payment records');
          continue;
        }

        if (!checkIsRecord(current) || !checkIsRecord(incoming)) throw new Error('Invalid operation records');

        const hasConflict = Object.entries(incoming).some(([id, value]) => (
          Object.hasOwn(current, id) && !areDeepEqual(current[id], value)
        ));
        if (hasConflict && key !== 'longOperations') throw new Error('Conflicting deposit records');

        shouldKeepCopy ||= hasConflict;
        imported[key] = JSON.stringify({ ...incoming, ...current });
      }

      // A comparison with the previous wallet no longer applies.
      const records = { ...local, [getOutcomeKey()]: null }; // eslint-disable-line no-null/no-null
      await api.writeWalletStorage({
        clear: ['sdk', 'enclave'],
        set: { sdk: imported, enclave, local: records },
        migration,
      });

      return { sdk: imported, local: records, shouldKeepCopy };
    } catch (err) {
      if (canUseBrowser) throw err;

      throw new WalletJournalError(String(err), { cause: err });
    }
  });
}

async function resumeImport(api: WalletStorageApi, browser: BrowserWallet, record: MigrationRecord) {
  const sdk = encodeStore(browser.sdk, (key) => {
    if (!record.skippedKeys?.includes(key)) throwLostValue(key);
  });
  const enclave = encodeStore(browser.enclave, throwLostValue);

  await verifyAndClearImport(api, { sdk, enclave, local: readLocalRecords() }, record, true);
}

async function verifyAndClearImport(
  api: WalletStorageApi,
  original: WalletRecords & { shouldKeepCopy?: boolean },
  record: MigrationRecord,
  isResuming = false,
) {
  const { sdk, enclave, local } = original;
  const [savedSdk, savedEnclave, savedLocal] = await Promise.all([
    api.readWalletStorage('sdk', Object.keys(sdk)),
    api.readWalletStorage('enclave', isResuming ? undefined : Object.keys(enclave)),
    api.readWalletStorage('local', Object.keys(local)),
  ]);

  if (!checkIsSaved(sdk, savedSdk) || !checkIsSaved(enclave, savedEnclave) || !checkIsSaved(local, savedLocal)) {
    if (!isResuming || !checkCanResumeWithFile(original, { sdk: savedSdk, enclave: savedEnclave, local: savedLocal })) {
      throw new Error('The file does not read back what the import saved');
    }

    await writeRecord(api, 'copyLeft');
    return;
  }

  if (original.shouldKeepCopy || record.skippedKeys?.some(checkIsWalletJournalKey)) {
    await writeRecord(api, 'copyLeft');
    return;
  }

  // Flush the mark before removing the originals so an older shell cannot open an empty profile after a crash.
  await window.electron?.flushStorage?.();
  await clearBrowserWallet();
  await writeRecord(api, 'done', record.skippedKeys);
}

// Another profile can use the shared file before this profile resumes. Only an exact match permits cleanup.
function checkCanResumeWithFile(original: WalletRecords, saved: WalletRecords) {
  const { sdk, enclave, local } = original;
  if (sdk.accounts && sdk.accounts !== saved.sdk.accounts) {
    return Boolean(saved.sdk.accounts) || !Object.keys(saved.enclave).length;
  }

  const hasDisabledBiometrics = enclave[BIOMETRIC_KEY] && !saved.enclave[BIOMETRIC_KEY]
    && saved.enclave[PASSCODE_KEY];

  return Object.keys(sdk).every((key) => !WALLET_SDK_KEYS.has(key) || Object.hasOwn(saved.sdk, key))
    && Object.keys(local).every((key) => Object.hasOwn(saved.local, key) || key === PASSCODE_FAILURE_STORAGE_KEY)
    && Object.keys(enclave).every((key) => {
      if (!saved.enclave[key]) {
        return hasDisabledBiometrics && (key === BIOMETRIC_KEY || key.startsWith(ELECTRON_AUTH_KEY_PREFIX));
      }

      const value: unknown = JSON.parse(saved.enclave[key]);
      return typeof value === 'string' && value.length > 0;
    });
}

// The Enclave store is cleared first. If the clearing stops between the two stores, accounts stay without secrets, and
// a later start removes them. In the other order, secrets would stay without accounts, and nothing would remove them.
async function clearBrowserWallet(canClear?: () => boolean, signal?: AbortSignal) {
  await clearIndexedDbStore(ENCLAVE_INDEXED_DB_NAME, ENCLAVE_INDEXED_DB_STORE_NAME, canClear, signal);
  await clearIndexedDbStore(INDEXED_DB_NAME, INDEXED_DB_STORE_NAME, canClear, signal);
  if (canClear && !canClear()) return;

  for (const key of LOCAL_RECORD_KEYS) {
    localStorage.removeItem(key);
  }
}

async function writeRecord(api: WalletStorageApi, state: MigrationState, skippedKeys?: string[]) {
  const record: MigrationRecord = { state, ...(skippedKeys && { skippedKeys }) };

  await api.writeWalletStorage({ migration: JSON.stringify(record) });
  recordState = state;
}

function markProfileMoved() {
  if (!localStorage.getItem(WALLET_STORAGE_MARK_KEY)) localStorage.setItem(WALLET_STORAGE_MARK_KEY, '1');
}

// A state that this bundle does not know comes from a later bundle, which has moved the profile already
function parseRecord(text: string): MigrationRecord {
  try {
    const record = JSON.parse(text);
    return record?.state === 'imported' || record?.state === 'copyLeft' ? record : DONE_RECORD;
  } catch {
    return DONE_RECORD;
  }
}

async function readBrowserWallet(): Promise<BrowserWallet> {
  const [sdk = new Map(), enclave = new Map()] = await Promise.all([
    readIndexedDbStore(INDEXED_DB_NAME, INDEXED_DB_STORE_NAME),
    readIndexedDbStore(ENCLAVE_INDEXED_DB_NAME, ENCLAVE_INDEXED_DB_STORE_NAME),
  ]);

  return { sdk, enclave };
}

function readLocalRecords() {
  const records: Record<string, string> = {};
  for (const key of LOCAL_RECORD_KEYS) {
    const value = localStorage.getItem(key);
    if (value !== null) records[key] = JSON.stringify(value); // eslint-disable-line no-null/no-null
  }

  return records;
}

function encodeStore(store: Map<IDBValidKey, unknown>, onLost: (key: string) => void) {
  const texts: Record<string, string> = Object.create(null); // eslint-disable-line no-null/no-null
  for (const [key, value] of store) {
    if (value === undefined) continue;

    const text = typeof key === 'string' ? encodeExactly(value) : undefined;
    if (text === undefined) onLost(typeof key === 'string' ? key : 'a key of another type');
    else texts[key as string] = text;
  }

  return texts;
}

function encodeExactly(value: unknown) {
  try {
    return checkIsJsonExact(value) ? JSON.stringify(value) : undefined;
  } catch {
    return undefined;
  }
}

// A `bigint` must fail this check. Its patched `toJSON` turns it into a string, so `JSON.stringify` alone does not
// show the loss.
function checkIsJsonExact(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true; // eslint-disable-line no-null/no-null
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object') return false;

  const prototype = Object.getPrototypeOf(value);
  if (Array.isArray(value)) {
    return prototype === Array.prototype
      && Array.from({ length: value.length }, (_, index) => index in value && checkIsJsonExact(value[index]))
        .every(Boolean);
  }

  // eslint-disable-next-line no-null/no-null
  return (prototype === Object.prototype || prototype === null)
    && Object.values(value).every((item) => item === undefined || checkIsJsonExact(item));
}

export function checkIsSaved(texts: Record<string, string | null>, saved: Record<string, string>) {
  return Object.entries(texts).every(([key, text]) => (
    // eslint-disable-next-line no-null/no-null
    text === null ? !Object.hasOwn(saved, key) : saved[key] === text
  ));
}

function throwLostValue(key: string): never {
  throw new Error(`The value of ${key} cannot move into the file`);
}

function convertToRecord(store: Map<IDBValidKey, unknown>) {
  return Object.fromEntries([...store].filter(([key]) => typeof key === 'string'));
}

export async function readIndexedDbStore(databaseName: string, storeName: string) {
  const database = await openExistingDatabase(databaseName);
  if (!database) return undefined;

  return new Promise<Map<IDBValidKey, unknown>>((resolve, reject) => {
    if (!database.objectStoreNames.contains(storeName)) {
      database.close();
      resolve(new Map());
      return;
    }

    const store = database.transaction(storeName, 'readonly').objectStore(storeName);
    const keyListRequest = store.getAllKeys();
    const valueListRequest = store.getAll();

    store.transaction.oncomplete = () => {
      database.close();
      resolve(new Map(keyListRequest.result.map((key, index) => [key, valueListRequest.result[index]])));
    };
    store.transaction.onabort = () => {
      database.close();
      reject(store.transaction.error);
    };
  });
}

async function clearIndexedDbStore(
  databaseName: string, storeName: string, canClear?: () => boolean, signal?: AbortSignal,
) {
  const database = await openExistingDatabase(databaseName);
  if (!database) return;

  await new Promise<void>((resolve, reject) => {
    if (!database.objectStoreNames.contains(storeName) || (canClear && !canClear())) {
      database.close();
      resolve();
      return;
    }

    const store = database.transaction(storeName, 'readwrite').objectStore(storeName);
    const request = store.clear();
    const abort = () => store.transaction.abort();
    signal?.addEventListener('abort', abort, { once: true });
    request.onsuccess = () => {
      signal?.removeEventListener('abort', abort);
      if (canClear && !canClear()) abort();
    };

    store.transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    store.transaction.onabort = () => {
      signal?.removeEventListener('abort', abort);
      database.close();
      reject(store.transaction.error);
    };
  });
}

function openExistingDatabase(name: string) {
  return new Promise<IDBDatabase | undefined>((resolve, reject) => {
    const request = indexedDB.open(name);
    let isMissing = false;

    request.onupgradeneeded = () => {
      isMissing = true;
      request.transaction!.abort();
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      if (isMissing) resolve(undefined);
      else reject(request.error);
    };
  });
}
