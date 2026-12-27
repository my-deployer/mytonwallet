// Signs the app executable of a prepackaged win-unpacked directory, the step electron-builder skips
// with --prepackaged. Usage: ENV=<build env> node electronWinSignDir.cjs <win-unpacked dir>

const fs = require('fs');
const path = require('path');
const { sign } = require('./electronWinSign.cjs');
const { getConfigPath, NON_PRODUCTION_CONFIG, PRODUCTION_CONFIG } = require('./electronIdentity.cjs');

// `<productName>.exe` of each electron-builder config, so a build is signed only under the name of its own identity
const APP_EXECUTABLES = {
  [PRODUCTION_CONFIG]: 'My Wallet.exe',
  [NON_PRODUCTION_CONFIG]: 'My Wallet Beta.exe',
};

function signDirectory(dir, options) {
  const appExecutable = APP_EXECUTABLES[getConfigPath((options?.env ?? process.env).ENV)];
  const executables = fs.readdirSync(dir, { recursive: true }).filter((name) => name.toLowerCase().endsWith('.exe'));
  // The directory comes from a job that runs every app dependency, so any other executable in it is a
  // file someone wants signed with our key
  const unexpected = executables.filter((name) => name !== appExecutable);
  if (unexpected.length) throw new Error(`${dir} carries unexpected executables: ${unexpected.join(', ')}`);
  if (!executables.length) throw new Error(`${dir} carries no ${appExecutable}`);
  sign({ path: path.join(dir, appExecutable) }, options);
}

if (require.main === module) {
  signDirectory(path.resolve(process.argv[2]));
}

module.exports = { signDirectory, APP_EXECUTABLES };
