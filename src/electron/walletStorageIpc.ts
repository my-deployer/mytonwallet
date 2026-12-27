import type { IpcMainInvokeEvent } from 'electron';
import { ipcMain } from 'electron';

import type {
  ClearableWalletStorageArea, WalletStorageArea, WalletStorageChanges, WalletStorageOpening,
} from './types';
import { ElectronAction, WALLET_SDK_KEYS, WALLET_STORAGE_AREAS } from './types';

import { checkIsRecord } from '../util/checkIsRecord';
import Deferred from '../util/Deferred';
import { unique } from '../util/iteratees';
import { createTaskQueue } from '../util/schedulers';
import { checkHasWallet, checkIsPaymentKey, DURABLE_SDK_KEYS, WALLET_SDK_KEY_LIST } from '../util/storedWallet';
import { decodeValues } from '../util/walletStorageValues';
import { validateIpcSender } from './ipcSecurity';
import { clearOtherProfileWalletCopy, readOtherProfileStorage } from './otherProfileStorage';
import {
  checkIsMigrationKey, confirmProfileReady, getFrameProfile, getMigrationKey, noteWalletStorageOpened,
  takeProfileNotices,
} from './walletProfiles';
import {
  openWalletStorage, readWalletStorage, removeDamagedWalletStorage, writeWalletStorage,
} from './walletStorage';

const OWN_CLEANUP_TIMEOUT = 15_000;
const MAX_KEY_LENGTH = 1024;
const MAX_VALUE_LENGTH = 16 * 1024 * 1024;
const MAX_MIGRATION_LENGTH = 64 * 1024;
const MAX_CALL_LENGTH = 64 * 1024 * 1024;
const MAX_CALL_ENTRIES = 20_000;
const MAX_DAMAGED_PATHS = 100;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

const AREAS = new Set<unknown>(WALLET_STORAGE_AREAS);
const CHANGE_FIELDS = new Set(['clear', 'set', 'migration']);

export function setupWalletStorageHandlers() {
  let walletVersion = 0;
  const writes = createTaskQueue();
  const clearingHolds = new Set<Promise<void>>();
  let nextCleanupId = 0;
  let ownCleanup: { id: number; release: NoneToVoidFunction } | undefined;

  function holdWrites() {
    const hold = new Deferred();
    clearingHolds.add(hold.promise);

    return () => {
      clearingHolds.delete(hold.promise);
      hold.resolve();
    };
  }

  ipcMain.handle(ElectronAction.OPEN_WALLET_STORAGE, (event): WalletStorageOpening => {
    const profile = getCallerProfile(event);
    noteWalletStorageOpened();

    const opening = openWalletStorage();
    if (opening.status !== 'ready') return opening;

    const migrationKey = getMigrationKey(profile);
    const { [migrationKey]: migration } = readWalletStorage('local', [migrationKey]);

    return {
      status: 'ready',
      ...(migration && { migration }),
      ...(opening.damagedCopyPaths.length && { damagedCopyPaths: opening.damagedCopyPaths }),
      ...takeProfileNotices(profile),
    };
  });

  ipcMain.handle(ElectronAction.READ_WALLET_STORAGE, (event, area: unknown, keys: unknown) => {
    getCallerProfile(event);

    if (!AREAS.has(area)) throw new Error('Invalid wallet storage area');
    if (keys !== undefined && !checkIsKeyList(keys)) throw new Error('Invalid wallet storage keys');

    return readWalletStorage(area as WalletStorageArea, keys);
  });

  ipcMain.handle(ElectronAction.READ_WALLET_FOR_CLEANUP, (event) => {
    getCallerProfile(event);

    return {
      sdk: readWalletStorage('sdk', [...WALLET_SDK_KEY_LIST, ...DURABLE_SDK_KEYS]),
      enclave: readWalletStorage('enclave'),
      revision: walletVersion,
    };
  });

  ipcMain.handle(ElectronAction.BEGIN_OWN_WALLET_CLEANUP, (event, revision: unknown) => {
    getCallerProfile(event);
    if (revision !== walletVersion || ownCleanup) return undefined;

    const id = ++nextCleanupId;
    const releaseWrites = holdWrites();

    // A quit or a navigation can prevent the page from releasing the hold.
    const timer = setTimeout(release, OWN_CLEANUP_TIMEOUT);
    ownCleanup = { id, release };

    function release() {
      clearTimeout(timer);
      ownCleanup = undefined;
      releaseWrites();
    }

    return { id, timeoutMs: OWN_CLEANUP_TIMEOUT };
  });

  ipcMain.handle(ElectronAction.END_OWN_WALLET_CLEANUP, (event, id: unknown) => {
    getCallerProfile(event);
    if (ownCleanup && id === ownCleanup.id) ownCleanup.release();
  });

  ipcMain.handle(ElectronAction.WRITE_WALLET_STORAGE, (event, changes: unknown) => {
    const profile = getCallerProfile(event);
    const update = parseChanges(changes, getMigrationKey(profile));

    return writes.run(async () => {
      // Both profiles can be clearing at once. Neither can release the other's hold.
      while (clearingHolds.size) await Promise.all(clearingHolds);

      if (update.clear?.includes('sdk') && update.clear.includes('enclave')) {
        const sdk = decodeValues(readWalletStorage('sdk', WALLET_SDK_KEY_LIST));
        const enclave = readWalletStorage('enclave');
        if (checkHasWallet(Object.keys(enclave), sdk)) throw new Error('The file holds a wallet');
      }

      writeWalletStorage(update);
      if (checkChangesWallet(update)) walletVersion++;
    });
  });

  ipcMain.handle(ElectronAction.CONFIRM_WALLET_STORAGE_READY, (event) => {
    confirmProfileReady(getCallerProfile(event));
  });

  ipcMain.handle(ElectronAction.REMOVE_DAMAGED_WALLET_STORAGE, (event, paths: unknown) => {
    getCallerProfile(event);

    if (!Array.isArray(paths) || paths.length > MAX_DAMAGED_PATHS || !paths.every((path) => typeof path === 'string')) {
      throw new Error('Invalid damaged wallet storage paths');
    }

    removeDamagedWalletStorage(paths);
  });

  ipcMain.handle(ElectronAction.READ_OTHER_PROFILE_STORAGE, (event) => {
    return readOtherProfileStorage(getCallerProfile(event));
  });

  ipcMain.handle(ElectronAction.CLEAR_OTHER_PROFILE_WALLET_COPY, (
    event, hash: unknown, revision: unknown, exitDeadline: unknown,
  ) => {
    const profile = getCallerProfile(event);

    if (typeof hash !== 'string' || !HASH_PATTERN.test(hash)) throw new Error('Invalid wallet copy hash');
    if (exitDeadline !== undefined && (typeof exitDeadline !== 'number' || !Number.isSafeInteger(exitDeadline))) {
      throw new Error('Invalid wallet cleanup deadline');
    }

    if (revision !== walletVersion) return false;

    return clearOtherProfileWalletCopy(profile, hash, () => revision === walletVersion, holdWrites, exitDeadline);
  });
}

// The page compares a copy with the accounts, the wallet keys from before the account list, the deposit and operation
// records and the Enclave records of the file, so a change of any of them makes the comparison stale
function checkChangesWallet({ clear = [], set = {} }: Omit<WalletStorageChanges, 'migration'>) {
  return clear.includes('sdk') || clear.includes('enclave')
    || Object.keys(set.enclave ?? {}).length > 0
    || Object.keys(set.sdk ?? {}).some((key) => (
      WALLET_SDK_KEYS.has(key) || DURABLE_SDK_KEYS.includes(key) || checkIsPaymentKey(key)
    ));
}

function getCallerProfile(event: IpcMainInvokeEvent) {
  validateIpcSender(event);

  const profile = getFrameProfile(event.senderFrame);
  if (!profile) throw new Error('Invalid wallet storage caller');

  return profile;
}

function checkIsKeyList(keys: unknown): keys is string[] {
  return Array.isArray(keys) && keys.length <= MAX_CALL_ENTRIES
    && keys.every((key) => typeof key === 'string' && key.length <= MAX_KEY_LENGTH);
}

function parseChanges(changes: unknown, migrationKey: string): Omit<WalletStorageChanges, 'migration'> {
  if (!checkIsRecord(changes) || !Object.keys(changes).every((field) => CHANGE_FIELDS.has(field))) {
    throw new Error('Invalid wallet storage changes');
  }

  const { clear = [], set = {}, migration } = changes;
  if (!Array.isArray(clear) || !clear.every((area) => AREAS.has(area) && area !== 'local')) {
    throw new Error('Invalid wallet storage areas to clear');
  }
  if (!checkIsRecord(set) || !Object.keys(set).every((area) => AREAS.has(area))) {
    throw new Error('Invalid wallet storage areas to set');
  }
  if (migration !== undefined && (typeof migration !== 'string' || migration.length > MAX_MIGRATION_LENGTH)) {
    throw new Error('Invalid wallet storage migration');
  }

  let callLength = 0;
  let entryCount = 0;
  const parsedSet = Object.fromEntries(Object.entries(set).map(([area, entries]) => {
    if (!checkIsRecord(entries)) throw new Error('Invalid wallet storage entries');

    return [area, Object.fromEntries(Object.entries(entries).map(([key, value]) => {
      if (key.length > MAX_KEY_LENGTH || (area === 'local' && checkIsMigrationKey(key))) {
        throw new Error('Invalid wallet storage key');
      }
      // eslint-disable-next-line no-null/no-null
      if (value !== null && (typeof value !== 'string' || value.length > MAX_VALUE_LENGTH)) {
        throw new Error('Invalid wallet storage value');
      }

      callLength += key.length + (value?.length ?? 0);
      entryCount++;

      return [key, value];
    }))];
  })) as NonNullable<WalletStorageChanges['set']>;

  if (callLength > MAX_CALL_LENGTH || entryCount > MAX_CALL_ENTRIES) {
    throw new Error('Wallet storage changes are too large');
  }

  if (migration !== undefined) {
    parsedSet.local = { ...parsedSet.local, [migrationKey]: migration };
  }

  return { clear: unique(clear as ClearableWalletStorageArea[]), set: parsedSet };
}
