import type { WalletStorageApi } from './electronWalletStorage';

import { checkIsSaved, readIndexedDbStore } from './electronWalletMigration';
import { logDebugError } from './logs';
import { encodeValues } from './walletStorageValues';

export type WalletConnectStorage = 'file' | 'browser';

type MoveState = 'imported' | 'moved' | 'done';

export const WALLET_CONNECT_IMPORT_KEY = 'walletConnectImport';

const DATABASE_NAME = 'WALLET_CONNECT_V2_INDEXED_DB';
const STORE_NAME = 'keyvaluestorage';
const AREA = 'walletConnect';
const RECORD_KEY_PREFIX = 'walletConnectStorage:';
const DELETE_TIMEOUT_MS = 3000;

export async function moveWalletConnectToWalletStorage(
  api: WalletStorageApi, local: Record<string, unknown>, isProfileSwitchDue?: boolean,
): Promise<WalletConnectStorage> {
  // Only the importing profile can verify or roll back the file before either client uses it
  const owner = local[WALLET_CONNECT_IMPORT_KEY];
  if (owner !== undefined && owner !== location.origin) return 'browser';

  const state = owner !== undefined ? 'imported' : readState(local[getWalletConnectRecordKey()]);
  if (state === 'done') return 'file';

  if (state === 'moved') {
    await dropDatabase(api, state);
    return 'file';
  }

  // The destination profile gets the first chance to move its sessions into an empty area
  if (!state && isProfileSwitchDue) return 'browser';

  try {
    const store = await readIndexedDbStore(DATABASE_NAME, STORE_NAME);
    const database = store ? encodeDatabase(store) : {};
    const keyCount = Object.keys(database).length;
    let isImported = state === 'imported';

    if (!state && keyCount && !Object.keys(await api.readWalletStorage(AREA)).length) {
      await writeImport(api, database);
      isImported = true;
    }

    if (isImported) {
      const saved = await api.readWalletStorage(AREA);
      // A quit can leave the database deleted. An empty store still reflects the user's last changes.
      if (store && (keyCount !== Object.keys(saved).length || !checkIsSaved(database, saved))) {
        await rollBack(api);
        return 'browser';
      }

      // A retry after a blocked deletion must not roll back a file the client has started using
      await writeRecord(api, 'moved');
    }

    await dropDatabase(api, isImported ? 'moved' : state);
  } catch (err) {
    logDebugError('Electron: the WalletConnect storage did not move into the file', err);
    return 'browser';
  }

  return 'file';
}

function writeImport(api: WalletStorageApi, database: Record<string, string>) {
  return api.writeWalletStorage({
    set: { [AREA]: database, local: { [WALLET_CONNECT_IMPORT_KEY]: JSON.stringify(location.origin) } },
  });
}

async function rollBack(api: WalletStorageApi) {
  logDebugError('Electron: the file does not read back the WalletConnect storage');

  try {
    const local = encodeValues({ [WALLET_CONNECT_IMPORT_KEY]: undefined, [getWalletConnectRecordKey()]: undefined });
    await api.writeWalletStorage({ clear: [AREA], set: { local } });
  } catch (err) {
    logDebugError('Electron: could not roll back the WalletConnect storage', err);
  }
}

async function dropDatabase(api: WalletStorageApi, state?: MoveState) {
  let nextState: MoveState = 'done';

  try {
    await deleteDatabase();
  } catch (err) {
    logDebugError('Electron: the WalletConnect database was not deleted', err);
    nextState = 'moved';
  }

  if (nextState === state) return;

  try {
    await writeRecord(api, nextState);
  } catch (err) {
    logDebugError('Electron: could not save the move of the WalletConnect storage', err);
  }
}

function writeRecord(api: WalletStorageApi, state: MoveState) {
  const local = encodeValues({ [WALLET_CONNECT_IMPORT_KEY]: undefined, [getWalletConnectRecordKey()]: { state } });
  return api.writeWalletStorage({ set: { local } });
}

export function getWalletConnectRecordKey() {
  return `${RECORD_KEY_PREFIX}${location.origin}`;
}

// A state that this bundle does not know comes from a later bundle, which has finished the move already
function readState(record: unknown): MoveState | undefined {
  if (record === undefined) return undefined;

  const { state } = (record ?? {}) as { state?: unknown };
  return state === 'imported' || state === 'moved' ? state : 'done';
}

// The default storage of WalletConnect keeps a JSON text, or a string value as the string itself. So a text that is not
// JSON is such a string, and it moves as its JSON text. A value that is not a text was not written by WalletConnect,
// so it stays out of the file.
function encodeDatabase(store: Map<IDBValidKey, unknown>) {
  const texts: Record<string, string> = Object.create(null); // eslint-disable-line no-null/no-null

  for (const [key, value] of store) {
    if (typeof key !== 'string' || typeof value !== 'string') {
      const name = typeof key === 'string' ? key : 'a key of another type';
      logDebugError('Electron: a WalletConnect record cannot move into the file', name);
      continue;
    }

    texts[key] = checkIsJson(value) ? value : JSON.stringify(value);
  }

  return texts;
}

function checkIsJson(text: string) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function deleteDatabase() {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DATABASE_NAME);
    const timeout = setTimeout(() => reject(new Error('The deletion is blocked')), DELETE_TIMEOUT_MS);

    request.onsuccess = () => {
      clearTimeout(timeout);
      resolve();
    };
    request.onerror = () => {
      clearTimeout(timeout);
      reject(request.error);
    };
  });
}
