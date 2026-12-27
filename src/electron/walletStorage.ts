import { app } from 'electron';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type {
  ClearableWalletStorageArea, WalletStorageArea, WalletStorageChanges, WalletStorageFailure,
} from './types';
import { WALLET_SDK_KEYS, WALLET_STORAGE_AREAS, WALLET_STORAGE_FAILURE_MESSAGES } from './types';

import { logDebugError } from '../util/logs';
import { getErrorCode } from './storageDiagnostics';
import { IS_MAC_OS } from './utils';

type WalletStorageOpenResult =
  | { status: 'ready'; damagedCopyPaths: string[] }
  | { status: Exclude<WalletStorageFailure, 'damaged'> };

type ItemRow = { area: string; key: string; value: string; hash: string };

const STORAGE_DIRECTORY = 'Wallet';
const STORAGE_DIRECTORY_MODE = 0o700;
const SALVAGE_DIRECTORY = 'Wallet salvage';
const DAMAGED_DIRECTORY_PREFIX = 'Wallet damaged ';
const DAMAGED_DIRECTORY_PATTERN = /^Wallet damaged \d+$/;
const STORAGE_FILENAME = 'wallet.sqlite';
const STORAGE_FORMAT = 1;
const BUSY_TIMEOUT_MS = 250;
const JOURNAL_SIZE_LIMIT = 1024 * 1024;
const READ_ONLY_CONNECTION_ATTEMPTS = 3;
const ROW_SCAN_ORDERS = ['ASC', 'DESC'] as const;
const MAX_ROW_PROBES = 100_000;

const SQLITE_READONLY = 8;
const SQLITE_CORRUPT = 11;
const SQLITE_FULL = 13;
const SQLITE_NOTADB = 26;
const SQLITE_PRIMARY_CODE_COUNT = 256;

const AREAS = new Set<string>(WALLET_STORAGE_AREAS);

class WalletStorageError extends Error {
  constructor(readonly reason: WalletStorageFailure, cause?: unknown) {
    super(WALLET_STORAGE_FAILURE_MESSAGES[reason], { cause });
  }
}

let connection: DatabaseSync | undefined;

export function openWalletStorage(): WalletStorageOpenResult {
  const status = openWalletStorageConnection();
  return status === 'ready' ? { status, damagedCopyPaths: listDamagedCopies() } : { status };
}

export function openWalletStorageConnection(): WalletStorageOpenResult['status'] {
  try {
    ensureConnection(true);
  } catch (err) {
    logStorageError('Electron: the wallet storage did not open', err);

    const isUpdateRequired = err instanceof WalletStorageError && err.reason === 'updateRequired';

    return isUpdateRequired ? 'updateRequired' : 'unavailable';
  }

  return 'ready';
}

export function checkHasWalletStorage() {
  return checkExists(join(getStorageDirectory(), STORAGE_FILENAME))
    || checkExists(join(app.getPath('userData'), SALVAGE_DIRECTORY, STORAGE_FILENAME));
}

export function readWalletStorage(area: WalletStorageArea, keys?: string[]): Record<string, string> {
  const database = ensureConnection(false);

  let rows: ItemRow[];
  try {
    rows = keys
      ? database
        .prepare('SELECT key, value, hash FROM items WHERE area = ? AND key IN (SELECT value FROM json_each(?))')
        .all(area, JSON.stringify(keys)) as ItemRow[]
      : database.prepare('SELECT key, value, hash FROM items WHERE area = ?').all(area) as ItemRow[];
  } catch (err) {
    throw handleConnectionError(err);
  }

  const values: Record<string, string> = Object.create(null); // eslint-disable-line no-null/no-null
  for (const { key, value, hash } of rows) {
    if (hashText(value) !== hash) throw dropDamagedConnection(new Error('Hash mismatch'));
    values[key] = value;
  }

  return values;
}

export function writeWalletStorage({ clear = [], set = {} }: Omit<WalletStorageChanges, 'migration'>) {
  const database = ensureConnection(false);
  let hasReplacedSecrets = false;

  try {
    database.exec('BEGIN IMMEDIATE');
  } catch (err) {
    throw handleConnectionError(err);
  }

  try {
    for (const area of clear) {
      hasReplacedSecrets ||= checkCanHoldSecret(area) && checkHasRows(database, area);
      database.prepare('DELETE FROM items WHERE area = ?').run(area);
    }

    for (const [area, entries] of Object.entries(set)) {
      for (const [key, value] of Object.entries(entries)) {
        hasReplacedSecrets ||= checkCanHoldSecret(area, key) && checkHasRow(database, area, key);

        if (value === null) { // eslint-disable-line no-null/no-null
          database.prepare('DELETE FROM items WHERE area = ? AND key = ?').run(area, key);
        } else {
          database.prepare(`INSERT INTO items (area, key, value, hash) VALUES (?, ?, ?, ?)
            ON CONFLICT (area, key) DO UPDATE SET value = excluded.value, hash = excluded.hash`)
            .run(area, key, value, hashText(value));
        }
      }
    }

    database.exec('COMMIT');
  } catch (err) {
    rollBack(database);
    throw handleConnectionError(err);
  }

  if (hasReplacedSecrets) clearLog(database);
}

export function removeDamagedWalletStorage(paths: string[]) {
  const damagedCopies = new Set(listDamagedCopies());
  if (!paths.every((path) => damagedCopies.has(path))) throw new Error('Unknown damaged wallet storage');

  for (const path of paths) {
    rmSync(path, { recursive: true, force: true });
  }
}

/**
 * Only opening the connection can salvage a damaged file. Reads and writes leave it in place so the file never
 * changes under a running page and the page sees the damaged copy when it starts.
 */
function ensureConnection(canSalvage: boolean) {
  if (connection) return connection;

  const userData = app.getPath('userData');
  const directory = getStorageDirectory();
  try {
    completeSalvage(userData, directory);
    connection = openDatabase(directory);
  } catch (err) {
    const failure = classifyOpenError(err);
    if (!canSalvage || failure.reason !== 'damaged') throw failure;

    logStorageError('Electron: the wallet storage is damaged', err);
    salvage(userData, directory);
    connection = openDatabase(directory);
  }

  return connection;
}

// A quit can stop `salvage` between its two renames. When the damaged folder is still in place, the salvage starts
// over. When it has moved, the salvaged file takes its place.
function completeSalvage(userData: string, directory: string) {
  const salvageDirectory = join(userData, SALVAGE_DIRECTORY);
  if (!checkExists(salvageDirectory)) return;

  if (checkExists(directory)) {
    rmSync(salvageDirectory, { recursive: true, force: true });
  } else {
    renameSync(salvageDirectory, directory);
  }
}

function salvage(userData: string, directory: string) {
  const salvageDirectory = join(userData, SALVAGE_DIRECTORY);
  rmSync(salvageDirectory, { recursive: true, force: true });

  const rows = readIntactRows(join(directory, STORAGE_FILENAME));
  const target = openDatabase(salvageDirectory);
  try {
    target.exec('BEGIN IMMEDIATE');
    const insert = target.prepare('INSERT OR REPLACE INTO items (area, key, value, hash) VALUES (?, ?, ?, ?)');
    for (const { area, key, value, hash } of rows) {
      insert.run(area, key, value, hash);
    }
    target.exec('COMMIT');
  } finally {
    target.close();
  }

  try {
    renameSync(directory, join(userData, `${DAMAGED_DIRECTORY_PREFIX}${Date.now()}`));
  } catch (err) {
    rmSync(salvageDirectory, { recursive: true, force: true });
    throw new WalletStorageError('unavailable', err);
  }

  renameSync(salvageDirectory, directory);
}

// Rows are read one by one without the index. A damaged page then loses only the rows that are on it.
function readIntactRows(filename: string): ItemRow[] {
  if (!checkExists(filename) || !lstatSync(filename).isFile()) return [];

  let source: DatabaseSync;
  try {
    source = new DatabaseSync(filename, { enableDoubleQuotedStringLiterals: false });
  } catch {
    return [];
  }

  const rows: ItemRow[] = [];
  try {
    const rowIds = new Set<number>();
    const scanEnds: (number | undefined)[] = [];
    for (const order of ROW_SCAN_ORDERS) {
      let lastRowId: number | undefined;
      try {
        const scan = source.prepare(`SELECT rowid FROM items NOT INDEXED ORDER BY rowid ${order}`);
        for (const { rowid } of scan.iterate()) {
          lastRowId = Number(rowid);
          rowIds.add(lastRowId);
        }
      } catch {
        // A scan stops at a damaged page, and the scan from the other end reads the rows behind it
      }

      scanEnds.push(lastRowId);
    }

    const [gapStart = 0, gapEnd = Infinity] = scanEnds;
    for (let rowId = gapStart + 1; rowId < Math.min(gapEnd, gapStart + MAX_ROW_PROBES); rowId++) {
      rowIds.add(rowId);
    }

    const select = source.prepare('SELECT area, key, value, hash FROM items NOT INDEXED WHERE rowid = ?');
    for (const rowId of rowIds) {
      try {
        const row = select.get(rowId) as ItemRow | undefined;
        if (row && AREAS.has(row.area) && typeof row.value === 'string' && hashText(row.value) === row.hash) {
          rows.push(row);
        }
      } catch {
        // A row that does not read is lost
      }
    }
  } catch {
    // A file that is not a database has no rows to save
  } finally {
    source.close();
  }

  return rows;
}

function openDatabase(directory: string) {
  const filename = join(directory, STORAGE_FILENAME);
  prepareDirectory(directory, filename);

  for (let attempt = 1; ; attempt++) {
    const database = connect(filename);

    try {
      prepareForWrites(database);
      // A log that a crash or a failed checkpoint left can still hold a removed secret
      clearLog(database);

      return database;
    } catch (err) {
      database.close();

      if (getSqliteCode(err) !== SQLITE_READONLY || attempt === READ_ONLY_CONNECTION_ATTEMPTS) {
        throw classifyOpenError(err);
      }
    }
  }
}

function prepareDirectory(directory: string, filename: string) {
  if (checkExists(directory)) {
    if (!lstatSync(directory).isDirectory()) throw new WalletStorageError('damaged', new Error('Not a directory'));
  } else {
    mkdirSync(directory, { recursive: true, mode: STORAGE_DIRECTORY_MODE });
  }

  if (checkExists(filename) && !lstatSync(filename).isFile()) {
    throw new WalletStorageError('damaged', new Error('Not a file'));
  }
}

function connect(filename: string) {
  let database: DatabaseSync;
  try {
    database = new DatabaseSync(filename, { enableDoubleQuotedStringLiterals: false });
  } catch (err) {
    throw classifyOpenError(err);
  }

  try {
    // This must run before the first read of the file. In this mode SQLite opens and reads the file when the disk has
    // no free space.
    database.exec('PRAGMA locking_mode = EXCLUSIVE');
    database.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);

    if (readFormat(database) > STORAGE_FORMAT) throw new WalletStorageError('updateRequired');

    const { journal_mode: journalMode } = database.prepare('PRAGMA journal_mode = WAL').get()!;
    if (journalMode !== 'wal') {
      throw new WalletStorageError('unavailable', new Error(`Journal mode ${String(journalMode)}`));
    }

    database.exec(
      `PRAGMA synchronous = FULL; PRAGMA secure_delete = ON; PRAGMA journal_size_limit = ${JOURNAL_SIZE_LIMIT}`,
    );
    if (IS_MAC_OS) database.exec('PRAGMA fullfsync = ON; PRAGMA checkpoint_fullfsync = ON');

    checkIntegrity(database);
  } catch (err) {
    database.close();
    throw classifyOpenError(err);
  }

  return database;
}

function checkIntegrity(database: DatabaseSync) {
  const [result, ...rest] = database.prepare('PRAGMA quick_check').all();
  if (rest.length || result.quick_check !== 'ok') throw new WalletStorageError('damaged', new Error('Quick check'));

  if (!checkHasTable(database)) return;

  for (const { value, hash } of database.prepare('SELECT value, hash FROM items').iterate() as Iterable<ItemRow>) {
    if (hashText(value) !== hash) throw new WalletStorageError('damaged', new Error('Hash mismatch'));
  }
}

// In an existing file this only takes the write lock and writes nothing. A read-only connection fails here, and a full
// disk does not.
function prepareForWrites(database: DatabaseSync) {
  database.exec('BEGIN IMMEDIATE');

  if (readFormat(database)) {
    database.exec('ROLLBACK');
    return;
  }

  try {
    database.exec(`CREATE TABLE IF NOT EXISTS items (
      area TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      hash TEXT NOT NULL,
      PRIMARY KEY (area, key)
    ) STRICT`);
    database.exec(`PRAGMA user_version = ${STORAGE_FORMAT}`);
    database.exec('COMMIT');
  } catch (err) {
    rollBack(database);
    throw err;
  }
}

function listDamagedCopies() {
  const userData = app.getPath('userData');

  try {
    return readdirSync(userData)
      .filter((name) => DAMAGED_DIRECTORY_PATTERN.test(name))
      .map((name) => join(userData, name))
      .filter((path) => lstatSync(path).isDirectory())
      .sort();
  } catch (err) {
    logDebugError('Electron: could not list the damaged wallet storage', err);
    return [];
  }
}

function clearLog(database: DatabaseSync) {
  try {
    const result = database.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()!;
    if (result.busy) logDebugError('Electron: the wallet storage log is busy');
  } catch (err) {
    logDebugError('Electron: could not clear the wallet storage log', err);
  }
}

function rollBack(database: DatabaseSync) {
  try {
    database.exec('ROLLBACK');
  } catch {
    // SQLite has already rolled the transaction back after some failures, such as a full disk
  }
}

function readFormat(database: DatabaseSync) {
  return Number(database.prepare('PRAGMA user_version').get()!.user_version);
}

function checkHasTable(database: DatabaseSync) {
  return Boolean(database.prepare('SELECT 1 FROM sqlite_schema WHERE type = \'table\' AND name = \'items\'').get());
}

function checkCanHoldSecret(area: string, key?: string) {
  return area === 'enclave' || (area === 'sdk' && (key === undefined || WALLET_SDK_KEYS.has(key)));
}

function checkHasRows(database: DatabaseSync, area: ClearableWalletStorageArea) {
  return Boolean(database.prepare('SELECT 1 FROM items WHERE area = ? LIMIT 1').get(area));
}

function checkHasRow(database: DatabaseSync, area: string, key: string) {
  return Boolean(database.prepare('SELECT 1 FROM items WHERE area = ? AND key = ?').get(area, key));
}

// A full disk keeps the error text of SQLite, because the page looks for it to show the low disk space message
function handleConnectionError(err: unknown) {
  const code = getSqliteCode(err);
  if (code === SQLITE_CORRUPT || code === SQLITE_NOTADB) return dropDamagedConnection(err);

  logDebugError('Electron: a read or a write of the wallet storage failed', err);
  if (code === SQLITE_FULL) return err;

  if (code === SQLITE_READONLY) closeWalletStorage();

  return new WalletStorageError('unavailable', err);
}

function dropDamagedConnection(cause: unknown) {
  logDebugError('Electron: the wallet storage turned out damaged', cause);
  closeWalletStorage();

  return new WalletStorageError('damaged', cause);
}

export function closeWalletStorage() {
  connection?.close();
  connection = undefined;
}

// Only an error that shows damage gives `damaged`, because a damaged file is moved aside. Any other error, such as a
// full disk or a file that another process holds, gives `unavailable`.
function classifyOpenError(err: unknown) {
  if (err instanceof WalletStorageError) return err;

  const code = getSqliteCode(err);

  return code === SQLITE_CORRUPT || code === SQLITE_NOTADB
    ? new WalletStorageError('damaged', err)
    : new WalletStorageError('unavailable', err);
}

function getSqliteCode(err: unknown) {
  return err && typeof err === 'object' && 'errcode' in err && typeof err.errcode === 'number'
    ? err.errcode % SQLITE_PRIMARY_CODE_COUNT
    : undefined;
}

function checkExists(path: string) {
  try {
    lstatSync(path);
    return true;
  } catch (err) {
    const code = getErrorCode(err);
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw err;
  }
}

export function hashText(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

function getStorageDirectory() {
  return join(app.getPath('userData'), STORAGE_DIRECTORY);
}

function logStorageError(message: string, err: unknown) {
  logDebugError(message, err, ...(err instanceof Error && err.cause !== undefined ? [err.cause] : []));
}
