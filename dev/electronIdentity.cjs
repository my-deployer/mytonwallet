// Keeps a desktop shell that opens DevTools away from the production identity, which keys the wallet
// profile: picks the electron-builder config by `ENV` and, as its `afterPack` hook, checks what was packed.

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const PRODUCTION_CONFIG = 'src/electron/config.yml';
const NON_PRODUCTION_CONFIG = 'src/electron/config.staging.yml';
const DEV_TOOLS_KEYS = ['devTools', 'showInspectElement'];

function getConfigPath(env) {
  if (!env) {
    throw new Error('ENV is not set, so the desktop build has no identity to be packaged under');
  }

  return env === 'production' ? PRODUCTION_CONFIG : NON_PRODUCTION_CONFIG;
}

// Follows `extends` the way electron-builder does: paths are relative to the project, a child key wins
function readConfig(configPath, rootDir = ROOT_DIR) {
  const { load } = require('js-yaml');
  const config = load(fs.readFileSync(path.resolve(rootDir, configPath), 'utf8'));
  if (!config.extends) {
    return config;
  }

  const parent = readConfig(config.extends, rootDir);
  return {
    ...parent,
    ...config,
    extraMetadata: { ...parent.extraMetadata, ...config.extraMetadata },
    mac: { ...parent.mac, ...config.mac },
  };
}

function readIdentity(configPath, rootDir = ROOT_DIR) {
  const config = readConfig(configPath, rootDir);
  const packageJson = JSON.parse(fs.readFileSync(path.resolve(rootDir, 'package.json'), 'utf8'));

  return {
    appId: config.appId,
    appName: config.extraMetadata.productName,
    packageName: config.extraMetadata.name ?? packageJson.name,
    productName: config.productName,
  };
}

// The minifier folds both options into literals. Anything else is unknown, and unknown is refused.
function isProductionShell(mainSource) {
  const states = DEV_TOOLS_KEYS.map((key) => {
    const values = [...mainSource.matchAll(new RegExp(`\\b${key}:(!0|!1|true|false)(?=[,}])`, 'g'))]
      .map((match) => match[1] === '!0' || match[1] === 'true');
    // `electron-context-menu` carries a computed `showInspectElement` default of its own, a window has no such excuse
    const isEveryUseRead = key !== 'devTools' || values.length === mainSource.split(`${key}:`).length - 1;
    if (!values.length || !isEveryUseRead || values.some((value) => value !== values[0])) {
      throw new Error(`Cannot tell from the packed shell whether \`${key}\` is on`);
    }

    return values[0];
  });
  if (states.some((state) => state !== states[0])) {
    throw new Error(`The packed shell disagrees with itself on ${DEV_TOOLS_KEYS.join(' and ')}`);
  }

  return !states[0];
}

function checkPackedIdentity(actual, mainSource, rootDir = ROOT_DIR) {
  const isProduction = isProductionShell(mainSource);
  const expected = readIdentity(isProduction ? PRODUCTION_CONFIG : NON_PRODUCTION_CONFIG, rootDir);
  if (Object.keys(expected).some((key) => actual[key] !== expected[key])) {
    throw new Error(
      `A shell with DevTools ${isProduction ? 'off' : 'on'} must be packaged as ${JSON.stringify(expected)}, `
      + `not as ${JSON.stringify(actual)}`,
    );
  }

  return expected;
}

// Runs before the fuses, the signature and any upload, once per platform and architecture
function afterPack({ appOutDir, packager }) {
  const { extractFile } = require('@electron/asar');
  const asarPath = path.join(packager.getResourcesDir(appOutDir), 'app.asar');
  const metadata = JSON.parse(extractFile(asarPath, 'package.json').toString());

  checkPackedIdentity({
    appId: packager.appInfo.id,
    appName: metadata.productName,
    packageName: metadata.name,
    productName: packager.appInfo.productName,
  }, extractFile(asarPath, 'dist/electron.js').toString());
}

if (require.main === module) {
  try {
    console.log(getConfigPath(process.env.ENV));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

module.exports = {
  afterPack,
  checkPackedIdentity,
  getConfigPath,
  isProductionShell,
  readConfig,
  readIdentity,
  PRODUCTION_CONFIG,
  NON_PRODUCTION_CONFIG,
};
