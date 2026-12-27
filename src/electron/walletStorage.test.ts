import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { getLogs } from '../util/logs';
import {
  closeWalletStorage, openWalletStorage, readWalletStorage, removeDamagedWalletStorage, writeWalletStorage,
} from './walletStorage';

type PlannedFailure = { pattern: RegExp; errcode: number; errstr: string; times: number };

const mockFailures: PlannedFailure[] = [];
const mockConnections: DatabaseSync[] = [];
let mockUserData: string;

jest.mock('electron', () => ({ app: { getPath: () => mockUserData } }));
jest.mock('./utils', () => ({ IS_MAC_OS: false }));
jest.mock('node:sqlite', () => {
  const actual = jest.requireActual('node:sqlite');

  function throwPlannedFailure(sql: string) {
    const failure = mockFailures.find(({ pattern, times }) => times > 0 && pattern.test(sql));
    if (!failure) return;

    failure.times--;
    throw Object.assign(new Error(failure.errstr), {
      code: 'ERR_SQLITE_ERROR', errcode: failure.errcode, errstr: failure.errstr,
    });
  }

  class DatabaseSync extends actual.DatabaseSync {
    constructor(...args: any[]) {
      throwPlannedFailure('open');
      super(...args);
      mockConnections.push(this as any);
    }

    exec(sql: string) {
      throwPlannedFailure(sql);
      return super.exec(sql);
    }

    prepare(sql: string) {
      throwPlannedFailure(sql);
      return super.prepare(sql);
    }
  }

  return { ...actual, DatabaseSync };
});

const DISK_FULL = { errcode: 13, errstr: 'database or disk is full' };
const SECRET = 'encrypted-secret-0123456789abcdef';
const PAGE_SIZE = 4096;

function planFailure(pattern: RegExp, { errcode, errstr }: { errcode: number; errstr: string }, times = 1) {
  mockFailures.push({ pattern, errcode, errstr, times });
}

function getFilename() {
  return join(mockUserData, 'Wallet', 'wallet.sqlite');
}

function restartShell() {
  closeWalletStorage();
  return openWalletStorage();
}

function writeWallet() {
  writeWalletStorage({
    set: {
      sdk: { accounts: '{"0-mainnet":{"type":"view"}}', stateVersion: '23' },
      enclave: { 'encryptedSecret#0-mainnet': `"${SECRET}"` },
      local: { 'enclave:passcodeFailures': '"2:1700000000000"' },
    },
  });
}

function replaceInFile(filename: string, from: string, to: string) {
  const bytes = fs.readFileSync(filename);
  const index = bytes.indexOf(from);
  if (index === -1) throw new Error(`${from} is not in the file`);

  bytes.write(to, index);
  fs.writeFileSync(filename, bytes);
}

beforeEach(() => {
  mockUserData = fs.mkdtempSync(join(tmpdir(), 'mtw-wallet-storage-'));
  mockFailures.length = 0;
  mockConnections.length = 0;
});

afterEach(() => {
  closeWalletStorage();
  jest.restoreAllMocks();
  fs.rmSync(mockUserData, { recursive: true, force: true });
});

describe('wallet storage', () => {
  it('keeps the areas it writes after the shell restarts', () => {
    expect(openWalletStorage()).toEqual({ status: 'ready', damagedCopyPaths: [] });
    writeWallet();

    expect(restartShell()).toEqual({ status: 'ready', damagedCopyPaths: [] });
    expect(readWalletStorage('sdk')).toEqual({ accounts: '{"0-mainnet":{"type":"view"}}', stateVersion: '23' });
    expect(readWalletStorage('sdk', ['stateVersion', 'clientId'])).toEqual({ stateVersion: '23' });
    expect(readWalletStorage('enclave')).toEqual({ 'encryptedSecret#0-mainnet': `"${SECRET}"` });
    expect(readWalletStorage('walletConnect')).toEqual({});
  });

  it('clears, removes and sets in one write', () => {
    openWalletStorage();
    writeWallet();

    writeWalletStorage({
      clear: ['enclave'],
      // eslint-disable-next-line no-null/no-null
      set: { sdk: { accounts: null, langCode: '"en"' }, enclave: { 'PasscodeAuth:salt': '"c2FsdA=="' } },
    });

    expect(readWalletStorage('sdk')).toEqual({ stateVersion: '23', langCode: '"en"' });
    expect(readWalletStorage('enclave')).toEqual({ 'PasscodeAuth:salt': '"c2FsdA=="' });
  });

  it('keeps the file as it was when the disk fills up during a write, and writes once there is space', () => {
    openWalletStorage();
    writeWallet();
    planFailure(/^COMMIT$/, DISK_FULL);

    expect(() => writeWalletStorage({ clear: ['sdk'], set: { local: { cache: '{}' } } }))
      .toThrow('database or disk is full');
    expect(readWalletStorage('sdk')).toEqual({ accounts: '{"0-mainnet":{"type":"view"}}', stateVersion: '23' });
    expect(readWalletStorage('local', ['cache'])).toEqual({});

    writeWalletStorage({ set: { local: { cache: '{}' } } });
    expect(restartShell()).toMatchObject({ status: 'ready' });
    expect(readWalletStorage('local', ['cache'])).toEqual({ cache: '{}' });
  });

  it('reports a file it cannot read on a full disk as unavailable, not damaged', () => {
    openWalletStorage();
    writeWallet();
    closeWalletStorage();
    planFailure(/^PRAGMA user_version$/, { errcode: 1546, errstr: 'disk I/O error' });

    expect(openWalletStorage()).toEqual({ status: 'unavailable' });
    expect(fs.readdirSync(mockUserData)).toEqual(['Wallet']);

    expect(openWalletStorage()).toEqual({ status: 'ready', damagedCopyPaths: [] });
    expect(readWalletStorage('enclave')).toEqual({ 'encryptedSecret#0-mainnet': `"${SECRET}"` });
  });

  it('reports an inaccessible folder on reads and writes after the connection closes', () => {
    writeWallet();
    closeWalletStorage();

    const accessDenied = jest.spyOn(fs, 'lstatSync').mockImplementation(() => {
      throw Object.assign(new Error('Access denied'), { code: 'EACCES' });
    });

    try {
      expect(() => readWalletStorage('sdk')).toThrow('WalletStorage: unavailable');
      expect(() => writeWallet()).toThrow('WalletStorage: unavailable');
    } finally {
      accessDenied.mockRestore();
    }
  });

  it('reports a file that another process holds as unavailable until it lets go', () => {
    openWalletStorage();
    writeWallet();
    closeWalletStorage();

    const otherProcess = new DatabaseSync(getFilename());
    otherProcess.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN IMMEDIATE');

    expect(openWalletStorage()).toEqual({ status: 'unavailable' });

    otherProcess.exec('ROLLBACK');
    otherProcess.close();

    expect(openWalletStorage()).toEqual({ status: 'ready', damagedCopyPaths: [] });
    expect(readWalletStorage('sdk', ['stateVersion'])).toEqual({ stateVersion: '23' });
  });

  it('logs why the file did not open, for the exported logs', () => {
    openWalletStorage();
    writeWallet();
    closeWalletStorage();
    const otherProcess = new DatabaseSync(getFilename());
    otherProcess.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN IMMEDIATE');

    openWalletStorage();
    otherProcess.exec('ROLLBACK');
    otherProcess.close();

    const entry = [...getLogs()].reverse()
      .find(({ message }) => message === 'Electron: the wallet storage did not open');
    expect(entry?.args.join()).toMatch(/WalletStorage: unavailable.*database is locked/);
  });

  it('logs a write that the disk refused, without the values it carried', () => {
    openWalletStorage();
    planFailure(/^COMMIT$/, DISK_FULL);

    expect(() => writeWallet()).toThrow('database or disk is full');

    const entry = [...getLogs()].reverse()
      .find(({ message }) => message === 'Electron: a read or a write of the wallet storage failed');
    expect(entry?.args.join()).toContain('database or disk is full');
    expect(JSON.stringify(getLogs())).not.toContain(SECRET);
  });

  it('opens a new connection when the first one turns out read-only', () => {
    openWalletStorage();
    writeWallet();
    closeWalletStorage();
    planFailure(/^BEGIN IMMEDIATE$/, { errcode: 8, errstr: 'attempt to write a readonly database' }, 2);

    expect(openWalletStorage()).toEqual({ status: 'ready', damagedCopyPaths: [] });
    writeWalletStorage({ set: { sdk: { langCode: '"en"' } } });
    expect(readWalletStorage('sdk', ['langCode'])).toEqual({ langCode: '"en"' });
  });

  it('gives up on a connection that stays read-only', () => {
    openWalletStorage();
    closeWalletStorage();
    planFailure(/^BEGIN IMMEDIATE$/, { errcode: 8, errstr: 'attempt to write a readonly database' }, 3);

    expect(openWalletStorage()).toEqual({ status: 'unavailable' });
  });

  it('leaves a file of a newer format untouched', () => {
    fs.mkdirSync(join(mockUserData, 'Wallet'));
    const newerShell = new DatabaseSync(getFilename());
    newerShell.exec('PRAGMA user_version = 2; CREATE TABLE future (value TEXT)');
    newerShell.close();
    const bytes = fs.readFileSync(getFilename());

    expect(openWalletStorage()).toEqual({ status: 'updateRequired' });
    expect(fs.readFileSync(getFilename())).toEqual(bytes);
  });

  it('moves a file that is not a database aside and opens a new one', () => {
    fs.mkdirSync(join(mockUserData, 'Wallet'));
    fs.writeFileSync(getFilename(), 'not a database, but long enough to have a header '.repeat(10));

    const opening = openWalletStorage();

    expect(opening).toEqual({ status: 'ready', damagedCopyPaths: [expect.stringMatching(/Wallet damaged \d+$/)] });
    const [damagedCopy] = (opening as { damagedCopyPaths: string[] }).damagedCopyPaths;
    expect(fs.readFileSync(join(damagedCopy, 'wallet.sqlite'), 'utf8')).toMatch(/^not a database/);
    expect(readWalletStorage('sdk')).toEqual({});
    writeWalletStorage({ set: { sdk: { langCode: '"en"' } } });
  });

  it('saves the rows of a damaged file that still match their hashes', () => {
    openWalletStorage();
    writeWallet();
    writeWalletStorage({ set: { enclave: { 'encryptedSecret#1-mainnet': '"second-ciphertext"' } } });
    closeWalletStorage();
    replaceInFile(getFilename(), 'second-ciphertext', 'secand-ciphertext');

    const opening = openWalletStorage();

    expect(opening).toEqual({ status: 'ready', damagedCopyPaths: [expect.stringMatching(/Wallet damaged \d+$/)] });
    expect(readWalletStorage('enclave')).toEqual({ 'encryptedSecret#0-mainnet': `"${SECRET}"` });
    expect(readWalletStorage('sdk')).toEqual({ accounts: '{"0-mainnet":{"type":"view"}}', stateVersion: '23' });
    expect(restartShell()).toEqual(opening);
  });

  it('saves the rows around and between damaged pages', () => {
    const keys = Array.from({ length: 60 }, (_, index) => `key-${index}`);
    openWalletStorage();
    writeWalletStorage({ set: { sdk: Object.fromEntries(keys.map((key) => [key, `"${key}-${'x'.repeat(500)}"`])) } });
    closeWalletStorage();
    const bytes = fs.readFileSync(getFilename());
    for (const key of ['key-20', 'key-40']) {
      const damagedPageStart = Math.floor(bytes.indexOf(`"${key}-`) / PAGE_SIZE) * PAGE_SIZE;
      bytes.fill(0xff, damagedPageStart, damagedPageStart + 16);
    }
    fs.writeFileSync(getFilename(), bytes);

    expect(openWalletStorage()).toMatchObject({ damagedCopyPaths: [expect.stringMatching(/Wallet damaged \d+$/)] });

    const saved = Object.keys(readWalletStorage('sdk'));
    expect(saved).toEqual(expect.arrayContaining(['key-0', 'key-30', 'key-59']));
    expect(saved).not.toContain('key-20');
    expect(saved).not.toContain('key-40');
  });

  it('fails a read that finds damage during the session, and salvages the file at the next opening only', () => {
    openWalletStorage();
    writeWallet();
    mockConnections.at(-1)!.exec('UPDATE items SET value = \'"tampered"\' WHERE area = \'enclave\'');

    expect(() => readWalletStorage('enclave')).toThrow('WalletStorage: damaged');
    expect(() => readWalletStorage('sdk')).toThrow('WalletStorage: damaged');
    expect(fs.readdirSync(mockUserData)).toEqual(['Wallet']);

    expect(openWalletStorage()).toEqual({
      status: 'ready', damagedCopyPaths: [expect.stringMatching(/Wallet damaged \d+$/)],
    });
    expect(readWalletStorage('enclave')).toEqual({});
    expect(readWalletStorage('sdk')).toEqual({ accounts: '{"0-mainnet":{"type":"view"}}', stateVersion: '23' });
  });

  it('moves aside a file whose pages are damaged', () => {
    openWalletStorage();
    writeWallet();
    closeWalletStorage();
    const bytes = fs.readFileSync(getFilename());
    bytes.fill(0xff, PAGE_SIZE, PAGE_SIZE + 16);
    fs.writeFileSync(getFilename(), bytes);

    expect(openWalletStorage()).toMatchObject({ damagedCopyPaths: [expect.stringMatching(/Wallet damaged \d+$/)] });
    writeWalletStorage({ set: { sdk: { langCode: '"en"' } } });
  });

  it('keeps a damaged file in place while its folder cannot be moved, and moves it on a later try', () => {
    fs.mkdirSync(join(mockUserData, 'Wallet'));
    fs.writeFileSync(getFilename(), 'not a database');
    const rename = fs.renameSync;
    jest.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    });

    expect(openWalletStorage()).toEqual({ status: 'unavailable' });
    expect(fs.readdirSync(mockUserData)).toEqual(['Wallet']);
    expect(fs.readFileSync(getFilename(), 'utf8')).toBe('not a database');

    jest.mocked(fs.renameSync).mockImplementation(rename);
    expect(openWalletStorage()).toMatchObject({ damagedCopyPaths: [expect.stringMatching(/Wallet damaged \d+$/)] });
  });

  it('completes a salvage that a quit cut short between its renames', () => {
    openWalletStorage();
    writeWallet();
    closeWalletStorage();
    fs.renameSync(join(mockUserData, 'Wallet'), join(mockUserData, 'Wallet salvage'));
    fs.mkdirSync(join(mockUserData, 'Wallet damaged 1700000000000'));

    expect(openWalletStorage()).toEqual({
      status: 'ready', damagedCopyPaths: [join(mockUserData, 'Wallet damaged 1700000000000')],
    });
    expect(readWalletStorage('sdk', ['stateVersion'])).toEqual({ stateVersion: '23' });
  });

  it('removes a removed secret from the log and the file', () => {
    openWalletStorage();
    writeWallet();
    // eslint-disable-next-line no-null/no-null
    writeWalletStorage({ set: { enclave: { 'encryptedSecret#0-mainnet': null } } });

    const files = fs.readdirSync(join(mockUserData, 'Wallet'));
    for (const name of files) {
      expect(fs.readFileSync(join(mockUserData, 'Wallet', name)).includes(SECRET)).toBe(false);
    }
  });

  it('removes the ciphertext of a wallet from before the Enclave from the log and the file', () => {
    openWalletStorage();
    writeWalletStorage({ set: { sdk: { accounts: `{"0-mainnet":{"mnemonicEncrypted":"${SECRET}"}}` } } });
    writeWalletStorage({ set: { sdk: { accounts: '{}' } } });

    const files = fs.readdirSync(join(mockUserData, 'Wallet'));
    for (const name of files) {
      expect(fs.readFileSync(join(mockUserData, 'Wallet', name)).includes(SECRET)).toBe(false);
    }
  });

  it('removes a removed secret from a log that a crash left, at the next opening', () => {
    const logFilename = `${getFilename()}-wal`;
    openWalletStorage();
    writeWallet();
    planFailure(/wal_checkpoint/, { errcode: 10, errstr: 'disk I/O error' });
    // eslint-disable-next-line no-null/no-null
    writeWalletStorage({ set: { enclave: { 'encryptedSecret#0-mainnet': null } } });
    const file = fs.readFileSync(getFilename());
    const log = fs.readFileSync(logFilename);
    expect(log.includes(SECRET)).toBe(true);
    closeWalletStorage();
    fs.writeFileSync(getFilename(), file);
    fs.writeFileSync(logFilename, log);

    expect(openWalletStorage()).toEqual({ status: 'ready', damagedCopyPaths: [] });

    expect(fs.readFileSync(logFilename).includes(SECRET)).toBe(false);
    expect(fs.readFileSync(getFilename()).includes(SECRET)).toBe(false);
    expect(readWalletStorage('enclave')).toEqual({});
  });

  it('removes only the damaged copies it set aside, on request', () => {
    const damagedCopy = join(mockUserData, 'Wallet damaged 1700000000000');
    fs.mkdirSync(damagedCopy);
    fs.writeFileSync(join(mockUserData, 'Wallet damaged notes'), '');
    openWalletStorage();

    expect(() => removeDamagedWalletStorage([join(mockUserData, 'Wallet')])).toThrow('Unknown damaged wallet storage');
    expect(() => removeDamagedWalletStorage([join(mockUserData, 'Wallet damaged notes')])).toThrow();

    removeDamagedWalletStorage([damagedCopy]);

    expect(fs.existsSync(damagedCopy)).toBe(false);
    expect(restartShell()).toEqual({ status: 'ready', damagedCopyPaths: [] });
  });
});
