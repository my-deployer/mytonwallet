import type { WebFrameMain } from 'electron';
import { BrowserWindow } from 'electron';

import type { OtherProfileSnapshot, OtherProfileStorage } from './types';
import type { WalletProfile } from './walletProfiles';

import {
  GLOBAL_STATE_CACHE_KEY, IDB_ENGINE_BLOCKED_ATTRIBUTE, IDB_ENGINE_CHECKED_ATTRIBUTE, IDB_ENGINE_MARKED_ATTRIBUTE,
  INDEXED_DB_NAME, INDEXED_DB_STORE_NAME, TOKEN_MIGRATION_JOURNAL_KEY, WALLET_STORAGE_MARK_KEY,
} from '../config';
import { checkIsRecord } from '../util/checkIsRecord';
import { logDebugError } from '../util/logs';
import { withTimeout } from '../util/schedulers';
import storageEngineGuardScript from '../../public/storageEngineGuard.js?raw';
import {
  INDEXED_DB_NAME as ENCLAVE_INDEXED_DB_NAME, INDEXED_DB_STORE_NAME as ENCLAVE_INDEXED_DB_STORE_NAME,
} from '../enclave/config';
import { LOCAL_RECORD_KEYS } from '../enclave/storage/localRecords';
import { flushStorageToDisk } from './storageUtils';
import { mainWindow } from './utils';
import {
  checkIsProfileSwitching, getFrameProfile, getOtherProfile, getProfileOrigin, getProfileUrl, profileStorageQueue,
} from './walletProfiles';
import { hashText } from './walletStorage';

type StoredRecords = Omit<OtherProfileSnapshot, 'origin'>;

const READ_TIMEOUT = 15_000;
const DATA_DOCUMENT_URL = 'data:text/html,<!DOCTYPE html>';
// The Enclave store comes first. If the clearing stops between the two stores, accounts stay without secrets, and a
// later start removes them. In the other order, secrets would stay without accounts, and nothing would remove them.
const STORES = [[ENCLAVE_INDEXED_DB_NAME, ENCLAVE_INDEXED_DB_STORE_NAME], [INDEXED_DB_NAME, INDEXED_DB_STORE_NAME]];
const LOCAL_KEYS = [...LOCAL_RECORD_KEYS, GLOBAL_STATE_CACHE_KEY, TOKEN_MIGRATION_JOURNAL_KEY];
const OTHER_KEY_TYPE = 'a key of another type';

const EMPTY = { status: 'empty' } as const;
const UNREADABLE = { status: 'unreadable' } as const;

// The storage engine guard of the page must run before anything opens IndexedDB. An older engine erases the storage
// of a newer one.
const ENGINE_CHECK_SCRIPT = `${storageEngineGuardScript}
;(() => {
  const root = document.documentElement;
  if (root.hasAttribute(${JSON.stringify(IDB_ENGINE_BLOCKED_ATTRIBUTE)})) return 'newerEngine';
  if (!root.hasAttribute(${JSON.stringify(IDB_ENGINE_CHECKED_ATTRIBUTE)})) return 'notChecked';
  return root.hasAttribute(${JSON.stringify(IDB_ENGINE_MARKED_ATTRIBUTE)}) ? 'marked' : 'passed';
})()`;

const OPEN_DATABASE_FUNCTION = `function openDatabase(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    let isMissing = false;
    request.onupgradeneeded = () => {
      isMissing = true;
      request.transaction.abort();
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => (isMissing ? resolve(undefined) : reject(request.error));
  });
}`;

// This script must carry values by the same rule as `encodeStore` in `electronWalletMigration.ts`. A value that the
// script drops must have its key in `lostKeys`. Otherwise the page can decide that the file holds the copy, remove the
// copy, and lose the value.
const READ_SCRIPT = `(async () => {
  ${OPEN_DATABASE_FUNCTION}

  function checkIsJsonExact(value) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value !== 'object') return false;

    const prototype = Object.getPrototypeOf(value);
    if (Array.isArray(value)) {
      return prototype === Array.prototype
        && Array.from({ length: value.length }, (_, index) => index in value && checkIsJsonExact(value[index]))
          .every(Boolean);
    }

    return (prototype === Object.prototype || prototype === null)
      && Object.values(value).every((item) => item === undefined || checkIsJsonExact(item));
  }

  function encodeExactly(value) {
    try {
      return checkIsJsonExact(value) ? JSON.stringify(value) : undefined;
    } catch (err) {
      return undefined;
    }
  }

  async function readStore([databaseName, storeName]) {
    const texts = Object.create(null);
    const lostKeys = [];
    const database = await openDatabase(databaseName);
    if (!database) return { texts, lostKeys };

    if (!database.objectStoreNames.contains(storeName)) {
      database.close();
      return { texts, lostKeys };
    }

    const store = database.transaction(storeName, 'readonly').objectStore(storeName);
    const keys = store.getAllKeys();
    const values = store.getAll();
    await new Promise((resolve, reject) => {
      store.transaction.oncomplete = resolve;
      store.transaction.onabort = () => reject(store.transaction.error);
    }).finally(() => database.close());

    keys.result.forEach((key, index) => {
      const value = values.result[index];
      if (value === undefined) return;

      const text = typeof key === 'string' ? encodeExactly(value) : undefined;
      if (text === undefined) lostKeys.push(typeof key === 'string' ? key : ${JSON.stringify(OTHER_KEY_TYPE)});
      else texts[key] = text;
    });

    return { texts, lostKeys };
  }

  const [enclave, sdk] = await Promise.all(${JSON.stringify(STORES)}.map(readStore));
  const local = {};

  for (const key of ${JSON.stringify(LOCAL_KEYS)}) {
    const value = localStorage.getItem(key);
    if (value !== null) local[key] = JSON.stringify(value);
  }

  return { sdk: sdk.texts, enclave: enclave.texts, local, lostKeys: { sdk: sdk.lostKeys, enclave: enclave.lostKeys } };
})()`;

const CLEAR_SCRIPT = `(async (deadline) => {
  ${OPEN_DATABASE_FUNCTION}

  async function clearStore([databaseName, storeName]) {
    const database = await openDatabase(databaseName);
    if (!database) return;

    if (Date.now() >= deadline || !database.objectStoreNames.contains(storeName)) {
      database.close();
      return;
    }

    const transaction = database.transaction(storeName, 'readwrite', { durability: 'strict' });
    const request = transaction.objectStore(storeName).clear();
    request.onsuccess = () => {
      if (Date.now() >= deadline) transaction.abort();
    };
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    }).finally(() => database.close());
  }

  for (const store of ${JSON.stringify(STORES)}) {
    await clearStore(store);
    if (Date.now() >= deadline) return false;
  }

  for (const key of ${JSON.stringify(LOCAL_RECORD_KEYS)}) {
    localStorage.removeItem(key);
  }

  return true;
})`;

const MARK_SCRIPT = `localStorage.setItem(${JSON.stringify(WALLET_STORAGE_MARK_KEY)}, '1')`;

export const readOtherProfileStorage = profileStorageQueue.wrap(async (
  profile: WalletProfile,
): Promise<OtherProfileStorage> => {
  const other = getOtherProfile(profile);
  if (!other) return EMPTY;

  if (checkIsProfileSwitching()) return UNREADABLE;

  const records = await runInProfile(other, readRecords).catch((err) => {
    logDebugError('Electron: could not read the other profile', err);
    return undefined;
  });
  if (!records) return UNREADABLE;

  if (!checkHasRecords(records)) return EMPTY;

  return { status: 'found', snapshot: { origin: getProfileOrigin(other), ...records }, hash: hashRecords(records) };
});

/**
 * `holdWrites` makes the writes of the wallet into the file wait until the function it returns is called. The hold
 * starts before the last `canClear` check and ends with the clearing, so the file cannot change between the two. It
 * also ends when the reader runs out of time, so the writes never wait longer than `READ_TIMEOUT`.
 */
export const clearOtherProfileWalletCopy = profileStorageQueue.wrap(async (
  profile: WalletProfile, hash: string, canClear: () => boolean, holdWrites: () => NoneToVoidFunction,
  exitDeadline?: number,
) => {
  const other = getOtherProfile(profile);
  if (!other || checkIsProfileSwitching() || !canClear()) return false;

  // Closing a reader does not cancel an IndexedDB request that is already in flight.
  const deadline = Math.min(exitDeadline ?? Infinity, Date.now() + READ_TIMEOUT);
  if (deadline <= Date.now()) return false;

  let isOver = false;
  let releaseWrites: NoneToVoidFunction | undefined;

  try {
    return await runInProfile(other, async (frame, reader) => {
      const records = await readRecords(frame);
      if (hashRecords(records) !== hash || checkIsProfileOpen(other) || !canClear()) return false;

      // The mark has to be on the disk before the copy goes, or a crash leaves an older shell an empty profile to open
      await frame.executeJavaScript(MARK_SCRIPT);
      await flushStorageToDisk(reader.webContents);

      // A reader that ran out of time must not start a hold that nothing ends
      if (isOver || Date.now() >= deadline) return false;
      releaseWrites = holdWrites();

      if (!canClear()) return false;

      const cleared: unknown = await frame.executeJavaScript(`${CLEAR_SCRIPT}(${deadline})`);
      if (cleared !== true || isOver) return false;

      await flushStorageToDisk(reader.webContents);

      return true;
    }, deadline);
  } finally {
    isOver = true;
    releaseWrites?.();
  }
});

async function runInProfile<T>(
  profile: WalletProfile, run: (frame: WebFrameMain, reader: BrowserWindow) => Promise<T>,
  deadline = Date.now() + READ_TIMEOUT,
) {
  const reader = createReader();

  try {
    const work = openProfileFrame(reader, profile).then((frame) => run(frame, reader)).then(
      (value) => ({ value }),
      (err: unknown) => ({ err }),
    );
    const remaining = Math.max(0, deadline - Date.now());
    const result = await withTimeout<{ value: T } | { err: unknown } | undefined>(work, remaining, undefined);
    if (!result) throw new Error('The profile storage did not answer in time');
    if ('err' in result) throw result.err;

    return result.value;
  } finally {
    reader.destroy();
  }
}

function createReader() {
  const reader = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, session: mainWindow.webContents.session, spellcheck: false },
  });

  reader.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  reader.webContents.on('will-navigate', (event) => event.preventDefault());

  return reader;
}

// With `baseURLForDataURL`, the empty `data:` document gets the origin of the profile and can open its storage. No code
// of either bundle runs in the document, only the scripts of this module.
async function openProfileFrame(reader: BrowserWindow, profile: WalletProfile) {
  await reader.loadURL(DATA_DOCUMENT_URL, { baseURLForDataURL: getProfileUrl(profile) });

  const frame = reader.webContents.mainFrame;
  if (frame.detached || !frame.url.startsWith('data:') || frame.origin !== getProfileOrigin(profile)) {
    throw new Error('Unexpected origin of the profile storage');
  }

  const engineCheck: unknown = await frame.executeJavaScript(ENGINE_CHECK_SCRIPT);
  if (engineCheck !== 'passed' && engineCheck !== 'marked') {
    throw new Error(`The storage engine check answered ${String(engineCheck)}`);
  }

  if (engineCheck === 'marked') await flushStorageToDisk(reader.webContents);

  return frame;
}

async function readRecords(frame: WebFrameMain): Promise<StoredRecords> {
  const result: unknown = await frame.executeJavaScript(READ_SCRIPT);

  if (!checkIsRecord(result) || !checkIsTextRecord(result.sdk) || !checkIsTextRecord(result.enclave)
    || !checkIsTextRecord(result.local) || !checkIsRecord(result.lostKeys)
    || !checkIsTextList(result.lostKeys.sdk) || !checkIsTextList(result.lostKeys.enclave)) {
    throw new Error('Unexpected records of the profile storage');
  }

  return {
    sdk: result.sdk,
    enclave: result.enclave,
    local: result.local,
    lostKeys: { sdk: result.lostKeys.sdk, enclave: result.lostKeys.enclave },
  };
}

function checkIsProfileOpen(profile: WalletProfile) {
  return checkIsProfileSwitching() || getFrameProfile(mainWindow.webContents.mainFrame) === profile;
}

function checkHasRecords({ sdk, enclave, local, lostKeys }: StoredRecords) {
  return [sdk, enclave, local].some((texts) => Object.keys(texts).length > 0)
    || lostKeys.sdk.length > 0 || lostKeys.enclave.length > 0;
}

function hashRecords({ sdk, enclave, local, lostKeys }: StoredRecords) {
  const canonical = JSON.stringify([
    sortEntries(sdk), sortEntries(enclave), sortEntries(local), [...lostKeys.sdk].sort(), [...lostKeys.enclave].sort(),
  ]);

  return hashText(canonical);
}

function sortEntries(texts: Record<string, string>) {
  return Object.entries(texts).sort(([key1], [key2]) => (key1 < key2 ? -1 : key1 > key2 ? 1 : 0));
}

function checkIsTextRecord(value: unknown): value is Record<string, string> {
  return checkIsRecord(value) && Object.values(value).every((text) => typeof text === 'string');
}

function checkIsTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((text) => typeof text === 'string');
}
