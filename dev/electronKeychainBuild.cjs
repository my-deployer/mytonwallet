// Builds the Touch ID keychain module for both Mac architectures. It is a Node-API module, so the
// headers of the Node running this script fit every Electron that ships a Node with the same API version.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT_DIR, 'src/electron/native/keychain.m');
const OUTPUT = path.join(ROOT_DIR, 'dist-electron-native/keychain.node');
const NODE_HEADERS_DIR = path.resolve(path.dirname(process.execPath), '../include/node');
// Every Node since 16 implements Node-API 8
const NAPI_VERSION = '8';
const MIN_MACOS_VERSION = '12.0';

if (process.platform !== 'darwin') {
  console.log('Skipping the keychain module: it is built on macOS only');
  process.exit(0);
}

if (!fs.existsSync(path.join(NODE_HEADERS_DIR, 'node_api.h'))) {
  console.error(`No Node-API headers in ${NODE_HEADERS_DIR}`);
  process.exit(1);
}

fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });

execFileSync('xcrun', [
  'clang',
  '-bundle',
  '-undefined', 'dynamic_lookup',
  '-fobjc-arc',
  '-O2',
  '-Wall',
  '-Werror',
  '-arch', 'arm64',
  '-arch', 'x86_64',
  `-mmacosx-version-min=${MIN_MACOS_VERSION}`,
  `-DNAPI_VERSION=${NAPI_VERSION}`,
  '-I', NODE_HEADERS_DIR,
  '-framework', 'Foundation',
  '-framework', 'Security',
  '-framework', 'LocalAuthentication',
  '-o', OUTPUT,
  SOURCE,
], { stdio: 'inherit' });

console.log(`Built ${path.relative(ROOT_DIR, OUTPUT)}`);
