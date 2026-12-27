import fs from 'fs';
import { load } from 'js-yaml';
import path from 'path';

import {
  checkPackedIdentity, getConfigPath, isProductionShell, NON_PRODUCTION_CONFIG, PRODUCTION_CONFIG, readConfig,
  readIdentity,
} from '../../dev/electronIdentity.cjs';

/*
 * `config.yml` mixes two kinds of keys: the user-visible name, which is meant to change, and the
 * bundle identity, which must survive every rebrand. They look alike, and renaming an identity key
 * fails silently — the build is green and only installed users are hurt. These tests pin the
 * identity keys so the difference is enforced rather than remembered.
 */

type ElectronBuilderConfig = {
  appId: string;
  artifactName: string;
  extraMetadata: { productName: string };
  afterPack?: string;
  electronFuses?: Record<string, boolean>;
  win: { signtoolOptions?: { publisherName?: string | string[] } };
  mac: { entitlements: string; provisioningProfile: string; extraResources: { from: string; to: string }[] };
};

const config = load(
  fs.readFileSync(path.resolve(__dirname, 'config.yml'), 'utf8'),
) as ElectronBuilderConfig;

describe('Electron bundle identity', () => {
  it('keeps the name that userData and the macOS keychain entry are keyed by', () => {
    // Electron reads `app.getName()` from the packaged package.json, which `extraMetadata` writes.
    // It resolves `~/Library/Application Support/<name>` (wallets live there) and the keychain entry
    // `<name> Safe Storage` (`secrets.ts`). Renaming it orphans both, with no migration path.
    expect(config.extraMetadata.productName).toBe('MyTonWallet');
  });

  it('keeps the appId', () => {
    // Codesign identity, the NSIS registry GUID that locates the existing install directory, and the
    // bundle Squirrel.Mac looks for inside an update. Changing it means a second, parallel install.
    expect(config.appId).toBe('io.mytonwallet.electron');
  });

  it('keeps the artifact filenames in sync with the release workflow', () => {
    // Renaming is safe for installed clients (feed and files ship together per release), but the
    // workflow finds electron-builder output by these names: ARTIFACT_NAME_BASE in
    // package-and-publish.yml and the get.mywallet.io download page must move together with this.
    // eslint-disable-next-line no-template-curly-in-string
    expect(config.artifactName).toBe('MyWallet-${arch}.${ext}');
  });
});

describe('Electron identity of non-production builds', () => {
  const production = readIdentity(PRODUCTION_CONFIG);
  const nonProduction = readIdentity(NON_PRODUCTION_CONFIG);
  // What the minifier leaves of `devTools: !IS_PRODUCTION` and `showInspectElement: !IS_PRODUCTION`
  const PRODUCTION_SHELL = 'x({showInspectElement:Ye}),W({devTools:!1}),m({showInspectElement:!1})';
  const STAGING_SHELL = PRODUCTION_SHELL.replaceAll(':!1', ':!0');

  it('shares no profile, keychain entry, bundle id or install location with production', () => {
    // A non-production build opens DevTools. Under a production name it would open the production
    // profile, and macOS would hand it the production keychain entry without asking.
    const normalize = (value: string) => value.trim().toLowerCase();
    const namesOf = ({ appName, packageName, productName }: typeof production) => (
      [appName, packageName, productName].map(normalize)
    );

    expect(Object.values(nonProduction).filter((value) => typeof value !== 'string' || !value.trim())).toEqual([]);
    expect(normalize(nonProduction.appId)).not.toBe(normalize(production.appId));
    // Every name becomes a directory somewhere: `userData`, the install folder, the data the Windows
    // uninstaller clears. Windows and the default macOS volume ignore case, so `mytonwallet` is `MyTonWallet`.
    expect(namesOf(nonProduction).filter((name) => namesOf(production).includes(name))).toEqual([]);
  });

  it('inherits everything else from the production config, the fuses and the pack check included', () => {
    const { extends: parent, appId, productName, extraMetadata, mac, ...own } = load(
      fs.readFileSync(path.resolve(__dirname, '../../', NON_PRODUCTION_CONFIG), 'utf8'),
    ) as Record<string, unknown>;

    expect(parent).toBe(`./${PRODUCTION_CONFIG}`);
    expect(Object.keys(extraMetadata as object).sort()).toEqual(['name', 'productName']);
    expect(Object.keys(mac as object).sort()).toEqual(['entitlements', 'provisioningProfile']);
    expect(own).toEqual({});
    expect(readConfig(NON_PRODUCTION_CONFIG).electronFuses).toEqual(config.electronFuses);
    expect(readConfig(NON_PRODUCTION_CONFIG).afterPack).toBe('./dev/electronIdentity.cjs');
    expect(config.afterPack).toBe('./dev/electronIdentity.cjs');
  });

  it('gives the production identity to `ENV=production` alone', () => {
    expect(getConfigPath('production')).toBe(PRODUCTION_CONFIG);
    for (const env of ['staging', 'development', 'test', 'Production', 'production ']) {
      expect(getConfigPath(env)).toBe(NON_PRODUCTION_CONFIG);
    }
    expect(() => getConfigPath(undefined)).toThrow('ENV is not set');
    expect(() => getConfigPath('')).toThrow('ENV is not set');
  });

  it('lets no packaging command name its config itself', () => {
    // A command that names `config.yml` packs a shell with DevTools under the production identity
    const read = (file: string) => fs.readFileSync(path.resolve(__dirname, '../../', file), 'utf8');
    const scripts = Object.values(JSON.parse(read('package.json')).scripts as Record<string, string>);
    const steps = read('.github/workflows/package-and-publish.yml').replace(/\\\n\s*/g, ' ').split('\n');
    const lines = [...scripts, ...steps];

    const commands = lines.filter((line) => /electron-builder\S* build\b/.test(line));
    expect(commands).toHaveLength(4);
    expect(commands.filter((command) => !command.includes('--config "$CONFIG"'))).toEqual([]);

    const choices = lines.filter((line) => /(^|[\s;&])CONFIG=/.test(line));
    expect(choices).toHaveLength(3);
    expect(choices.filter((line) => !line.includes('CONFIG=$(node dev/electronIdentity.cjs)'))).toEqual([]);
  });

  it('refuses to pack a shell that opens DevTools under the production identity, and the reverse', () => {
    expect(checkPackedIdentity(production, PRODUCTION_SHELL)).toEqual(production);
    expect(checkPackedIdentity(nonProduction, STAGING_SHELL)).toEqual(nonProduction);
    expect(() => checkPackedIdentity(production, STAGING_SHELL)).toThrow('DevTools on');
    // A release under the staging identity would leave every installed wallet without its profile
    expect(() => checkPackedIdentity(nonProduction, PRODUCTION_SHELL)).toThrow('DevTools off');

    for (const key of Object.keys(production) as (keyof typeof production)[]) {
      expect(() => checkPackedIdentity({ ...nonProduction, [key]: production[key] }, STAGING_SHELL)).toThrow(key);
    }
  });

  it('refuses a shell whose DevTools state it cannot read', () => {
    expect(isProductionShell(PRODUCTION_SHELL)).toBe(true);
    expect(isProductionShell(STAGING_SHELL)).toBe(false);
    expect(isProductionShell('{devTools:false},{showInspectElement:false}')).toBe(true);
    expect(isProductionShell('{devTools:true},{showInspectElement:true}')).toBe(false);

    expect(() => isProductionShell('')).toThrow('Cannot tell');
    expect(() => isProductionShell('{devTools:e},{showInspectElement:Ye}')).toThrow('Cannot tell');
    expect(() => isProductionShell('{devTools:!e},{showInspectElement:!1}')).toThrow('`devTools`');
    expect(() => isProductionShell('{devTools:!1},{showInspectElement:Ye}')).toThrow('`showInspectElement`');
    expect(() => isProductionShell('{devTools:!1},{devTools:!0},{showInspectElement:!1}')).toThrow('`devTools`');
    expect(() => isProductionShell('{devTools:!1},{showInspectElement:!0}')).toThrow('disagrees');
    expect(() => isProductionShell('{devTools:!1e3},{showInspectElement:!1}')).toThrow('`devTools`');
    // A literal that only opens an expression decides nothing
    expect(() => isProductionShell('{devTools:!1||e},{showInspectElement:!1}')).toThrow('`devTools`');
    expect(() => isProductionShell('{devTools:!1},{showInspectElement:!1||e}')).toThrow('`showInspectElement`');
    // A second window whose option is computed at run time
    expect(() => isProductionShell(`${PRODUCTION_SHELL},new W({devTools:e.isDebug})`)).toThrow('`devTools`');
  });
});

describe('Electron fuses', () => {
  it('keeps the packaged binary from running code handed to it from outside', () => {
    // A build is green without them, and nothing in the app itself fails when one flips back
    expect(config.electronFuses).toMatchObject({
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
    });
  });
});

describe('Windows update signature check', () => {
  it('names the publisher installed clients require on every update', () => {
    // Without `publisherName` NsisUpdater skips the Authenticode check and trusts latest.yml alone.
    // The DN must match the DigiCert certificate, or installed clients reject every later update.
    expect(config.win.signtoolOptions?.publisherName).toEqual([
      'CN=ANYWAY LABS - FZCO, O=ANYWAY LABS - FZCO, L=Dubai, C=AE',
    ]);
  });
});

// The non-production app is checked the same way: named after its own `appId`, its access group is not
// the one that holds the production Touch ID item.
describe.each([PRODUCTION_CONFIG, NON_PRODUCTION_CONFIG])('macOS Touch ID keychain access of %s', (configPath) => {
  const ROOT_DIR = path.resolve(__dirname, '../..');
  const TEAM_ID = 'Y54Z4K69Z9';
  const MIN_PROFILE_LIFETIME_MS = 180 * 24 * 60 * 60 * 1000;
  const config = readConfig(configPath) as ElectronBuilderConfig;

  // The profile is a signed CMS message whose payload is a plain XML plist
  const profile = fs.readFileSync(path.resolve(ROOT_DIR, config.mac.provisioningProfile), 'latin1');
  const profilePlist = profile.slice(profile.indexOf('<?xml'), profile.indexOf('</plist>'));
  const entitlements = fs.readFileSync(path.resolve(ROOT_DIR, config.mac.entitlements), 'utf8');

  function readString(plist: string, key: string) {
    return plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1];
  }

  function readArray(plist: string, key: string) {
    const array = plist.match(new RegExp(`<key>${key}</key>\\s*<array>([\\s\\S]*?)</array>`))?.[1] ?? '';

    return [...array.matchAll(/<string>([^<]*)<\/string>/g)].map(([, value]) => value);
  }

  it('signs the app for the App ID the embedded profile is issued to', () => {
    // A mismatch passes signing and notarization; macOS then refuses to launch the app
    const appIdentifier = `${TEAM_ID}.${config.appId}`;

    expect(readString(profilePlist, 'com.apple.application-identifier')).toBe(appIdentifier);
    expect(readString(entitlements, 'com.apple.application-identifier')).toBe(appIdentifier);
    expect(readString(entitlements, 'com.apple.developer.team-identifier')).toBe(TEAM_ID);
  });

  it('asks only for keychain access groups the profile allows', () => {
    const allowedGroups = readArray(profilePlist, 'keychain-access-groups');
    const groups = readArray(entitlements, 'keychain-access-groups');

    expect(groups).toEqual([`${TEAM_ID}.${config.appId}`]);
    groups.forEach((group) => {
      expect(allowedGroups.some((allowed) => (
        allowed.endsWith('*') ? group.startsWith(allowed.slice(0, -1)) : group === allowed
      ))).toBe(true);
    });
  });

  it('embeds a profile that outlives the next releases', () => {
    // An expired profile stops every installed copy from launching, not only new builds
    const expiresAt = profilePlist.match(/<key>ExpirationDate<\/key>\s*<date>([^<]*)<\/date>/)?.[1];

    expect(Date.parse(expiresAt!) - Date.now()).toBeGreaterThan(MIN_PROFILE_LIFETIME_MS);
  });

  it('ships the keychain module where the main process loads it', () => {
    expect(config.mac.extraResources).toContainEqual({
      from: 'dist-electron-native/keychain.node',
      to: 'keychain.node',
    });
  });
});
