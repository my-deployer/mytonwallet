import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const require = createRequire(import.meta.url);
const { sign, REQUIRED_ENV } = require('./electronWinSign.cjs');
const { signDirectory, APP_EXECUTABLES } = require('./electronWinSignDir.cjs');
const { readConfig } = require('./electronIdentity.cjs');

const FULL_ENV = {
  WIN_SIGN: '1',
  JSIGN_JAR: '/tmp/jsign.jar',
  SM_HOST: 'https://clientauth.one.digicert.com',
  SM_API_KEY: 'api-key',
  SM_CLIENT_CERT_FILE: '/tmp/client.p12',
  SM_CLIENT_CERT_PASSWORD: 'p12-password',
  JSIGN_CERT_ID: '0f3c2a4e-cert-id',
};

function recordRuns() {
  const runs = [];
  return { runs, run: (cmd, args, options) => runs.push({ cmd, args, options }) };
}

const quiet = () => {};

describe('electron-builder Windows sign hook', () => {
  it('signs nothing when signing is off, so staging and local builds need no secrets', () => {
    const { runs, run } = recordRuns();
    sign({ path: 'My Wallet.exe' }, { env: {}, run, log: quiet });
    assert.equal(runs.length, 0);
  });

  for (const name of REQUIRED_ENV) {
    it(`refuses to build unsigned when signing is on and ${name} is missing`, () => {
      const { runs, run } = recordRuns();
      const env = { ...FULL_ENV, [name]: '' };
      assert.throws(() => sign({ path: 'My Wallet.exe' }, { env, run, log: quiet }), new RegExp(name));
      assert.equal(runs.length, 0);
    });
  }

  it('signs the given file with the KeyLocker key, an RFC 3161 timestamp and no older signature', () => {
    const { runs, run } = recordRuns();
    sign({ path: 'C:/out/elevate.exe' }, { env: FULL_ENV, run, log: quiet });

    assert.equal(runs.length, 1);
    const { cmd, args, options } = runs[0];
    const value = (flag) => args[args.indexOf(flag) + 1];
    assert.equal(cmd, 'java');
    assert.equal(value('-jar'), '/tmp/jsign.jar');
    assert.equal(value('--storetype'), 'DIGICERTONE');
    assert.equal(value('--keystore'), 'https://clientauth.one.digicert.com');
    assert.equal(value('--storepass'), 'env:JSIGN_STOREPASS');
    assert.equal(options.env.JSIGN_STOREPASS, 'api-key|/tmp/client.p12|p12-password');
    assert.equal(value('--alias'), '0f3c2a4e-cert-id');
    assert.equal(value('--tsmode'), 'RFC3161');
    assert.ok(args.includes('--replace'));
    assert.equal(args.at(-1), 'C:/out/elevate.exe');
  });

  it('passes the DigiCert host without the trailing slash jsign would double', () => {
    const { runs, run } = recordRuns();
    sign({ path: 'a.exe' }, { env: { ...FULL_ENV, SM_HOST: 'https://clientauth.one.digicert.com/' }, run, log: quiet });
    assert.equal(runs[0].args[runs[0].args.indexOf('--keystore') + 1], 'https://clientauth.one.digicert.com');
  });

  it('keeps the API key and password off the java command line', () => {
    const { runs, run } = recordRuns();
    sign({ path: 'My Wallet.exe' }, { env: FULL_ENV, run, log: quiet });
    const commandLine = runs[0].args.join(' ');
    assert.ok(!commandLine.includes('api-key'));
    assert.ok(!commandLine.includes('p12-password'));
  });

  it('keeps the API key and password out of the error electron-builder prints', () => {
    const run = () => {
      const error = new Error(`Command failed: java --storepass ${FULL_ENV.SM_API_KEY}|x|${FULL_ENV.SM_CLIENT_CERT_PASSWORD}`);
      error.status = 1;
      throw error;
    };
    assert.throws(
      () => sign({ path: 'My Wallet.exe' }, { env: FULL_ENV, run, log: quiet }),
      (error) => !error.message.includes('api-key') && !error.message.includes('p12-password'),
    );
  });
});

describe('signing a prepackaged win-unpacked directory', () => {
  function makeAppDir(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-unpacked-'));
    for (const file of files) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), '');
    }
    return dir;
  }

  const PRODUCTION_ENV = { ...FULL_ENV, ENV: 'production' };
  const STAGING_ENV = { ...FULL_ENV, ENV: 'staging' };

  it('signs the app executable', () => {
    const dir = makeAppDir(['My Wallet.exe', 'ffmpeg.dll', 'resources/app.asar']);
    const { runs, run } = recordRuns();
    signDirectory(dir, { env: PRODUCTION_ENV, run, log: quiet });
    assert.deepEqual(runs.map(({ args }) => path.relative(dir, args.at(-1))), ['My Wallet.exe']);
  });

  it('signs the executable of a build that is not a production release under its own name', () => {
    const dir = makeAppDir(['My Wallet Beta.exe', 'ffmpeg.dll', 'resources/app.asar']);
    const { runs, run } = recordRuns();
    signDirectory(dir, { env: STAGING_ENV, run, log: quiet });
    assert.deepEqual(runs.map(({ args }) => path.relative(dir, args.at(-1))), ['My Wallet Beta.exe']);
  });

  it('refuses an executable named after the other identity', () => {
    for (const [env, name] of [[PRODUCTION_ENV, 'My Wallet Beta.exe'], [STAGING_ENV, 'My Wallet.exe']]) {
      const { runs, run } = recordRuns();
      assert.throws(() => signDirectory(makeAppDir([name]), { env, run, log: quiet }), /unexpected executables/, name);
      assert.equal(runs.length, 0, name);
    }
  });

  it('refuses to sign when the build environment is not named', () => {
    const dir = makeAppDir(['My Wallet.exe']);
    const { runs, run } = recordRuns();
    assert.throws(() => signDirectory(dir, { env: FULL_ENV, run, log: quiet }), /ENV is not set/);
    assert.equal(runs.length, 0);
  });

  it('names each executable after the `productName` of its electron-builder config', () => {
    const expected = Object.keys(APP_EXECUTABLES).map((config) => [config, `${readConfig(config).productName}.exe`]);
    assert.deepEqual(APP_EXECUTABLES, Object.fromEntries(expected));
    assert.equal(new Set(Object.values(APP_EXECUTABLES)).size, 2);
  });

  it('refuses to sign when the directory carries any other executable', () => {
    for (const extra of ['resources/elevate.exe', 'resources/app.asar.unpacked/bin/helper.exe', 'Update.EXE']) {
      const dir = makeAppDir(['My Wallet.exe', extra]);
      const { runs, run } = recordRuns();
      const options = { env: PRODUCTION_ENV, run, log: quiet };
      assert.throws(() => signDirectory(dir, options), /unexpected executables/, extra);
      assert.equal(runs.length, 0, extra);
    }
  });

  it('refuses a directory without the app executable instead of signing nothing', () => {
    const dir = makeAppDir(['resources/app.asar']);
    const { runs, run } = recordRuns();
    assert.throws(() => signDirectory(dir, { env: PRODUCTION_ENV, run, log: quiet }), /My Wallet\.exe/);
    assert.equal(runs.length, 0);
  });
});

describe('the Windows signing job packages', () => {
  it('are the versions the app pins, so signing builds and checks as the app does', () => {
    const root = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url)));
    const own = JSON.parse(fs.readFileSync(new URL('./electron-win-package/package.json', import.meta.url)));
    for (const name of ['electron-builder', 'electron-updater']) {
      assert.equal(own.devDependencies[name], root.devDependencies[name], name);
    }
  });
});
