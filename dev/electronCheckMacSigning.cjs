// Checks a signed macOS app for what notarization does not: restricted entitlements its embedded profile does
// not cover, for which macOS kills it at launch, and an App ID or keychain access group that is not its own.
// Usage: node dev/electronCheckMacSigning.cjs <path to .app>...

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MIN_PROFILE_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

function run(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function readString(plist, key) {
  return plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1];
}

function readArray(plist, key, type) {
  const array = plist.match(new RegExp(`<key>${key}</key>\\s*<array>([\\s\\S]*?)</array>`))?.[1] ?? '';

  return [...array.matchAll(new RegExp(`<${type}>([^<]*)</${type}>`, 'g'))].map(([, value]) => value.replace(/\s/g, ''));
}

function readSigningCertificate(appPath) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-signing-'));
  try {
    run('codesign', ['-d', `--extract-certificates=${path.join(dir, 'cert')}`, appPath]);
    const leafPath = path.join(dir, 'cert0');

    return fs.existsSync(leafPath) ? fs.readFileSync(leafPath).toString('base64') : undefined;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function checkApp(appPath) {
  const problems = [];
  const profilePath = path.join(appPath, 'Contents/embedded.provisionprofile');
  if (!fs.existsSync(profilePath)) {
    return ['no embedded.provisionprofile'];
  }

  const profile = run('security', ['cms', '-D', '-i', profilePath]);
  const entitlements = run('codesign', ['-d', '--entitlements', '-', '--xml', appPath]);

  if (!readArray(profile, 'DeveloperCertificates', 'data').includes(readSigningCertificate(appPath))) {
    problems.push('the profile does not list the signing certificate');
  }

  const appIdentifier = readString(entitlements, 'com.apple.application-identifier');
  if (!appIdentifier || appIdentifier !== readString(profile, 'com.apple.application-identifier')) {
    problems.push(`application identifier ${appIdentifier} is not the one the profile is issued to`);
  }
  // An app signed for another app's identifier is handed that app's keychain items
  const bundleId = run('/usr/libexec/PlistBuddy', [
    '-c', 'Print :CFBundleIdentifier', path.join(appPath, 'Contents/Info.plist'),
  ]).trim();
  const ownIdentifier = `${readString(entitlements, 'com.apple.developer.team-identifier')}.${bundleId}`;
  if (appIdentifier !== ownIdentifier) {
    problems.push(`application identifier ${appIdentifier} is not ${ownIdentifier}, the app's own`);
  }

  const allowedGroups = readArray(profile, 'keychain-access-groups', 'string');
  readArray(entitlements, 'keychain-access-groups', 'string').forEach((group) => {
    const isAllowed = allowedGroups.some((allowed) => (
      allowed.endsWith('*') ? group.startsWith(allowed.slice(0, -1)) : group === allowed
    ));
    if (!isAllowed) problems.push(`keychain access group ${group} is not allowed by the profile`);
    if (group !== ownIdentifier) problems.push(`keychain access group ${group} is not ${ownIdentifier}, the app's own`);
  });

  const expiresAt = Date.parse(profile.match(/<key>ExpirationDate<\/key>\s*<date>([^<]*)<\/date>/)?.[1]);
  if (!(expiresAt - Date.now() > MIN_PROFILE_LIFETIME_MS)) {
    problems.push('the profile expires within 30 days');
  }

  const modulePath = path.join(appPath, 'Contents/Resources/keychain.node');
  try {
    run('codesign', ['--verify', '--strict', modulePath]);
  } catch (err) {
    problems.push(`the keychain module is missing or unsigned: ${err.stderr || err.message}`);
  }

  return problems;
}

const appPaths = process.argv.slice(2);
if (!appPaths.length) {
  console.error('Usage: node dev/electronCheckMacSigning.cjs <path to .app>...');
  process.exit(2);
}

let hasProblems = false;
appPaths.forEach((appPath) => {
  const problems = checkApp(appPath);
  if (problems.length) {
    hasProblems = true;
    problems.forEach((problem) => console.error(`::error::${appPath}: ${problem}`));
  } else {
    console.log(`${appPath}: signed for its own App ID, which the profile allows and lists the certificate for`);
  }
});

process.exit(hasProblems ? 1 : 0);
