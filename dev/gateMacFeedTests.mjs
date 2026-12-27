import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  pickMinimumMacos, readMinimumMacos, setFeedMinimumSystemVersion, toDarwinVersion,
} from './gateMacFeed.mjs';

const SCRIPT = fileURLToPath(new URL('./gateMacFeed.mjs', import.meta.url));
const WORKFLOW = fs.readFileSync(new URL('../.github/workflows/package-and-publish.yml', import.meta.url), 'utf8');
const REMOVE_STEP = 'Take the ungated mac feed out of the draft release';
const GATE_STEP = "Keep Macs below the bundle's minimum macOS off this build";
const CHECK_STEP = 'Check that the mac feed is gated';
const GATED_FEED_CHECK = "grep -Eq '^minimumSystemVersion: [0-9]+\\.0\\.0$'";

const FEED = [
  'version: 26.11.12',
  'files:',
  '  - url: MyWallet-x64.zip',
  '    sha512: abc==',
  '    size: 1',
  'path: MyWallet-x64.zip',
  'sha512: abc==',
  "releaseDate: '2026-11-26T00:00:00.000Z'",
  '',
].join('\n');

function buildPlist(minimumMacos) {
  return [
    '<plist version="1.0">',
    '  <dict>',
    '    <key>LSEnvironment</key>',
    '    <dict/>',
    '    <key>LSMinimumSystemVersion</key>',
    `    <string>${minimumMacos}</string>`,
    '  </dict>',
    '</plist>',
    '',
  ].join('\n');
}

function runGate(minimums, scriptPath = () => SCRIPT) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-mac-feed-'));
  const feedPath = path.join(dir, 'latest-mac.yml');
  const plistPaths = minimums.map((minimum, index) => {
    const plistPath = path.join(dir, `Info ${index}.plist`);
    fs.writeFileSync(plistPath, buildPlist(minimum));
    return plistPath;
  });
  fs.writeFileSync(feedPath, FEED);

  const { status } = spawnSync(process.execPath, [scriptPath(dir), feedPath, ...plistPaths], { encoding: 'utf8' });
  const feed = fs.readFileSync(feedPath, 'utf8');
  fs.rmSync(dir, { recursive: true });

  return { status, feed };
}

test('a macOS minimum becomes the Darwin version electron-updater compares with', () => {
  const darwinByMacos = {
    11: '20.0.0', 12: '21.0.0', 13: '22.0.0', 14: '23.0.0', 15: '24.0.0', 26: '25.0.0',
  };

  for (const [macos, darwin] of Object.entries(darwinByMacos)) {
    assert.equal(toDarwinVersion(`${macos}.0`), darwin);
  }

  assert.equal(toDarwinVersion('14'), '23.0.0');
  assert.equal(toDarwinVersion('15.0.0'), '24.0.0');
});

test('a minimum this table cannot name stops the build', () => {
  for (const version of ['13.3', '10.15', '99.0', '', 'latest']) {
    assert.throws(() => toDarwinVersion(version), /No Darwin version is known/);
  }
});

test('bundles that disagree on the minimum stop the build', () => {
  assert.equal(pickMinimumMacos(['13.0', '13.0']), '13.0');
  assert.throws(() => pickMinimumMacos(['13.0', '12.0']), /agree on one minimum/);
  assert.throws(() => pickMinimumMacos([]), /agree on one minimum/);
});

test('the minimum is read from the key of the bundle and nothing near it', () => {
  assert.equal(readMinimumMacos(buildPlist('13.0')), '13.0');
  assert.throws(() => readMinimumMacos(buildPlist('13.0').replace('LSMinimumSystemVersion', 'LSMinimum')), /states no/);
  assert.throws(() => readMinimumMacos('bplist00'), /states no/);
});

test('the gate is a top-level key and the rest of the feed stays byte for byte', () => {
  const gated = setFeedMinimumSystemVersion(FEED, '22.0.0');

  assert.equal(gated, `${FEED}minimumSystemVersion: 22.0.0\n`);
});

test('gating a gated feed replaces the value', () => {
  const gated = setFeedMinimumSystemVersion(setFeedMinimumSystemVersion(FEED, '21.0.0'), '22.0.0');

  assert.equal(gated, `${FEED}minimumSystemVersion: 22.0.0\n`);
});

test('the script gates the feed file from the bundles it is given', () => {
  assert.deepEqual(runGate(['13.0', '13.0']), { status: 0, feed: `${FEED}minimumSystemVersion: 22.0.0\n` });
});

test('the script gates the feed when it is started through a symlink', () => {
  const result = runGate(['13.0'], (dir) => {
    const link = path.join(dir, 'gate.mjs');
    fs.symlinkSync(SCRIPT, link);
    return link;
  });

  assert.deepEqual(result, { status: 0, feed: `${FEED}minimumSystemVersion: 22.0.0\n` });
});

test('the script fails and leaves the feed alone when the bundles give no usable minimum', () => {
  for (const minimums of [['13.0', '12.0'], ['13.3'], []]) {
    const { status, feed } = runGate(minimums);

    assert.notEqual(status, 0);
    assert.equal(feed, FEED);
  }
});

function findStep(job, name) {
  const jobStart = WORKFLOW.indexOf(`\n  ${job}:\n`);
  const jobLength = WORKFLOW.slice(jobStart + 1).search(/\n {2}[\w-]+:\n/);
  const jobText = WORKFLOW.slice(jobStart, jobLength === -1 ? undefined : jobStart + 1 + jobLength);
  const start = jobText.indexOf(`\n      - name: ${name}\n`);
  const end = jobText.indexOf('\n      - ', start + 1);

  assert.ok(jobStart !== -1 && start !== -1, `the job ${job} has the step "${name}"`);

  return { text: jobText.slice(start, end === -1 ? undefined : end), position: jobStart + start };
}

function readStepScript(job, name) {
  const lines = findStep(job, name).text.split('\n');
  const body = [];

  for (const line of lines.slice(lines.indexOf('        run: |') + 1)) {
    if (line.trim() && !line.startsWith('          ')) break;
    body.push(line.slice(10));
  }

  assert.ok(body.some((line) => line.trim()), `the step "${name}" has a script`);

  return body.join('\n');
}

// Runs a step's script the way Actions does, with `curl` and `gh` replaced by stand-ins that log each
// call and answer from files, so the draft release is whatever the test says it is
function runStep(job, name, {
  apks = [], draftAssets = [], failing = [], minimums = ['13.0', '13.0'], publishedFeed, publishRepo = 'acme/wallet',
  tagName = 'v26.11.12',
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-step-'));
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'calls.log');
  const localFeed = path.join(dir, 'dist-electron', 'latest-mac.yml');

  fs.mkdirSync(bin);
  fs.symlinkSync(path.dirname(SCRIPT), path.join(dir, 'dev'));
  minimums.forEach((minimum, index) => {
    const contents = path.join(dir, 'dist-electron', index ? `mac-${index}` : 'mac', 'My Wallet.app', 'Contents');
    fs.mkdirSync(contents, { recursive: true });
    fs.writeFileSync(path.join(contents, 'Info.plist'), buildPlist(minimum));
  });
  fs.mkdirSync(path.dirname(localFeed), { recursive: true });
  fs.writeFileSync(localFeed, FEED);
  fs.writeFileSync(log, '');
  fs.writeFileSync(path.join(dir, 'assets.json'), JSON.stringify(draftAssets));
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ tag_name: tagName, assets: draftAssets }));
  if (publishedFeed !== undefined) fs.writeFileSync(path.join(dir, 'published.yml'), publishedFeed);
  if (apks.length) fs.mkdirSync(path.join(dir, 'android-release'));
  apks.forEach((apk) => fs.writeFileSync(path.join(dir, 'android-release', apk), apk));

  fs.writeFileSync(path.join(bin, 'curl'), [
    '#!/bin/bash',
    'fails() { [[ ",$STUB_FAILING," == *",$1,"* ]]; }',
    'out=""; data=""; prev=""; url=""; strict=""',
    'for arg in "$@"; do',
    '  [[ $prev == -o ]] && out=$arg; [[ $arg == @* ]] && data=${arg#@}; [[ $arg == https://* ]] && url=$arg',
    '  [[ $arg == --fail* || $arg =~ ^-[a-zA-Z]*f[a-zA-Z]*$ ]] && strict=1; prev=$arg',
    'done',
    // Only a fail flag turns a refusal into an exit code: without one curl prints the answer and exits with 0
    'refuse() { fails "$1" || return 0; [[ $strict ]] && exit 22; echo \'{"message": "Server Error"}\'; exit 0; }',
    'case "$*" in',
    '  *"-X DELETE"*) echo "DELETE ${!#}" >> "$STUB_DIR/calls.log"; refuse delete ;;',
    '  *"-X POST"*) echo "POST ${!#}" >> "$STUB_DIR/calls.log"; refuse post; cp "$data" "$STUB_DIR/uploaded.yml" ;;',
    '  *"-X PATCH"*) echo "PATCH $url" >> "$STUB_DIR/calls.log"; refuse patch ;;',
    '  *"/assets?per_page=100"*) echo "LIST" >> "$STUB_DIR/calls.log"; refuse list; cat "$STUB_DIR/assets.json" ;;',
    '  *"application/octet-stream"*) echo "GET ${@: -3:1}" >> "$STUB_DIR/calls.log"; cp "$STUB_DIR/published.yml" "$out" ;;',
    'esac',
    'exit 0',
    '',
  ].join('\n'), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'gh'), [
    '#!/bin/bash',
    '[[ "$1 $2" == "api repos/$PUBLISH_REPO/releases/$RELEASE_ID" ]] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }',
    'jq -r "${!#}" < "$STUB_DIR/release.json"',
    '',
  ].join('\n'), { mode: 0o755 });

  const script = readStepScript(job, name).replace(/\$\{\{ env\.(\w+) \}\}/g, (_, key) => WORKFLOW.match(new RegExp(`\\n  ${key}: (.+)\\n`))[1]);
  const { status, stdout, stderr } = spawnSync('bash', ['-e', '-c', script], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${path.dirname(process.execPath)}:${process.env.PATH}`,
      PUBLISH_REPO: publishRepo,
      GH_TOKEN: 'token',
      RELEASE_ID: '1',
      ANDROID_VARIANTS: JSON.stringify(apks),
      STUB_DIR: dir,
      STUB_FAILING: failing.join(','),
    },
  });
  const uploadedPath = path.join(dir, 'uploaded.yml');
  const result = {
    status,
    output: stdout + stderr,
    calls: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((call) => call.replace(/https:\/\/\S+\/releases\//, '')),
    uploaded: fs.existsSync(uploadedPath) ? fs.readFileSync(uploadedPath, 'utf8') : undefined,
    localFeed: fs.readFileSync(localFeed, 'utf8'),
  };
  fs.rmSync(dir, { recursive: true });

  return result;
}

const MAC_FEED_ASSET = { id: 7, name: 'latest-mac.yml' };
const OTHER_ASSETS = [{ id: 8, name: 'MyWallet-x64.exe' }, { id: 9, name: 'latest.yml' }];
const GATED_FEED = `${FEED}minimumSystemVersion: 22.0.0\n`;

test('the ungated mac feed leaves the draft before a later step can fail', () => {
  const { text, position } = findStep('electron-release', REMOVE_STEP);

  assert.ok(position > findStep('electron-release', 'Package and publish').position, 'it runs after the build');
  assert.ok(position < findStep('electron-release', GATE_STEP).position, 'the gate, which can fail, comes later');
  assert.match(
    text,
    /\n {8}if: always\(\) && env\.PUBLISH_REPO != '' && steps\.draft\.outputs\.release-id != ''\n/,
    'a build that failed after uploading the feed loses it too, and only an existing draft has one',
  );

  const removed = runStep('electron-release', REMOVE_STEP, { draftAssets: [...OTHER_ASSETS, MAC_FEED_ASSET] });
  assert.equal(removed.status, 0, removed.output);
  assert.deepEqual(removed.calls, ['LIST', 'DELETE assets/7']);
});

test('removing the ungated feed only warns when it fails', () => {
  const cases = [
    { draftAssets: [MAC_FEED_ASSET], failing: ['list'], calls: ['LIST'], isWarned: true },
    { draftAssets: [MAC_FEED_ASSET], failing: ['delete'], calls: ['LIST', 'DELETE assets/7'], isWarned: true },
    { draftAssets: OTHER_ASSETS, failing: [], calls: ['LIST'], isWarned: false },
  ];

  for (const { calls, isWarned, ...draft } of cases) {
    const result = runStep('electron-release', REMOVE_STEP, draft);

    assert.equal(result.status, 0, result.output);
    assert.deepEqual(result.calls, calls);
    assert.equal(result.output.includes('::warning::'), isWarned, result.output);
  }
});

test('the gate uploads the gated feed into a draft that has no mac feed', () => {
  const result = runStep('electron-release', GATE_STEP, { draftAssets: OTHER_ASSETS });

  assert.equal(result.status, 0, result.output);
  assert.deepEqual(result.calls, ['LIST', 'POST 1/assets?name=latest-mac.yml']);
  assert.equal(result.uploaded, GATED_FEED);
});

test('the gate replaces a mac feed that is still in the draft', () => {
  const result = runStep('electron-release', GATE_STEP, { draftAssets: [MAC_FEED_ASSET, ...OTHER_ASSETS] });

  assert.equal(result.status, 0, result.output);
  assert.deepEqual(result.calls, ['LIST', 'DELETE assets/7', 'POST 1/assets?name=latest-mac.yml']);
  assert.equal(result.uploaded, GATED_FEED);
});

test('a gate that fails leaves the draft without a mac feed', () => {
  const cases = [
    { minimums: ['13.0', '12.0'], calls: ['LIST', 'DELETE assets/7'] },
    { minimums: ['13.3'], calls: ['LIST', 'DELETE assets/7'] },
    { failing: ['list'], calls: ['LIST'] },
    { failing: ['delete'], calls: ['LIST', 'DELETE assets/7'] },
  ];

  for (const { calls, ...broken } of cases) {
    const result = runStep('electron-release', GATE_STEP, { draftAssets: [MAC_FEED_ASSET], ...broken });

    assert.notEqual(result.status, 0);
    assert.deepEqual(result.calls, calls);
    assert.equal(result.uploaded, undefined);
  }
});

test('the staging build gates the feed file and calls no release API', () => {
  const result = runStep('electron-release', GATE_STEP, { publishRepo: '' });

  assert.equal(result.status, 0, result.output);
  assert.deepEqual(result.calls, []);
  assert.equal(result.localFeed, GATED_FEED);
});

test('the gate runs on every channel, checks its own output and feeds the beta publish', () => {
  const { text, position } = findStep('electron-release', GATE_STEP);

  assert.ok(!/\n {8}if:/.test(text), 'no channel skips the step');
  assert.ok(text.indexOf('node dev/gateMacFeed.mjs') < text.indexOf(`${GATED_FEED_CHECK} dist-electron/latest-mac.yml`));
  assert.ok(text.indexOf(GATED_FEED_CHECK) < text.indexOf('--data-binary "@dist-electron/latest-mac.yml"'));
  assert.ok(position > findStep('electron-release', REMOVE_STEP).position, 'the gated feed replaces the ungated one');
  assert.ok(position < findStep('electron-release', 'Upload mac feed for beta publish').position, 'the beta feed is the gated one');
});

test('a release is published and verified only with a gated mac feed', () => {
  const published = [
    { publishedFeed: GATED_FEED, isAccepted: true },
    { publishedFeed: FEED, isAccepted: false },
    { publishedFeed: `${FEED}minimumSystemVersion: 13.0\n`, isAccepted: false },
    { publishedFeed: `${FEED}minimumSystemVersion: 22\n`, isAccepted: false },
    { publishedFeed: GATED_FEED, draftAssets: OTHER_ASSETS, isAccepted: false },
  ];

  for (const job of ['publish-release', 'verify-release']) {
    for (const { isAccepted, ...release } of published) {
      const result = runStep(job, CHECK_STEP, { draftAssets: [MAC_FEED_ASSET, ...OTHER_ASSETS], ...release });

      assert.equal(result.status === 0, isAccepted, `${job}: ${JSON.stringify(release)} ${result.output}`);
    }
  }

  assert.ok(
    findStep('publish-release', CHECK_STEP).position < findStep('publish-release', 'Publish release').position,
    'the check stands before the release leaves draft',
  );
});

const APK_STEP = 'Check that the release carries every direct APK';
const LEGACY_APK = 'MyTonWallet.apk';
const RELEASE_JOBS = ['publish-release', 'verify-release'];
// The APK the Update button of each Android build opens, by the resource file that holds its link
const APP_APKS = {
  '../mobile/android/app/src/mywallet/res/values/strings.xml': 'MyWallet.apk',
  '../mobile/android/app/src/gramwallet/res/values/strings.xml': 'GramWallet.apk',
  '../mobile/android/air/SubModules/WalletBaseContext/src/main/res/values/schemes.xml': 'MyWallet.apk',
};
const RELEASE_APKS = [...new Set(Object.values(APP_APKS)), LEGACY_APK];

function buildApkAssets(names, state = 'uploaded') {
  return names.map((name, index) => ({ id: 20 + index, name, state }));
}

function readJobHeader(job) {
  const start = WORKFLOW.indexOf(`\n  ${job}:\n`);

  return WORKFLOW.slice(start, WORKFLOW.indexOf('\n    steps:\n', start));
}

test('each Android build opens its own APK in the latest release and links to no other release', () => {
  for (const [source, apk] of Object.entries(APP_APKS)) {
    const xml = fs.readFileSync(new URL(source, import.meta.url), 'utf8');
    const [, link] = xml.match(/name="app_direct_apk_url"[^>]*>([^<]*)</) ?? [];

    assert.equal(link, `https://github.com/mytonwallet-org/mytonwallet/releases/latest/download/${apk}`, source);
    assert.equal(xml.split('/releases/').length, 2, `${source} links to one release`);
  }
});

test('a release is published and verified only when it carries every direct APK', () => {
  for (const job of RELEASE_JOBS) {
    const complete = runStep(job, APK_STEP, { draftAssets: [...OTHER_ASSETS, ...buildApkAssets(RELEASE_APKS)] });
    const empty = runStep(job, APK_STEP, { draftAssets: OTHER_ASSETS });

    assert.equal(complete.status, 0, `${job}: ${complete.output}`);
    assert.notEqual(empty.status, 0, `${job}: ${empty.output}`);
    assert.ok(RELEASE_APKS.every((name) => empty.output.includes(name)), empty.output);

    for (const missing of RELEASE_APKS) {
      const rest = buildApkAssets(RELEASE_APKS.filter((name) => name !== missing));
      const releases = [rest, [...rest, ...buildApkAssets([missing], 'starter')]];

      for (const apks of releases) {
        const result = runStep(job, APK_STEP, { draftAssets: [...OTHER_ASSETS, ...apks] });

        assert.notEqual(result.status, 0, `${job}, ${missing}: ${result.output}`);
        assert.ok(result.output.includes(`has no ${missing}.`), result.output);
      }
    }
  }

  const { position } = findStep('publish-release', APK_STEP);

  assert.ok(position > findStep('publish-release', 'Replace Android assets').position, 'it reads what the upload left');
  assert.ok(position < findStep('publish-release', 'Publish release').position, 'it stands before the release leaves draft');
});

test('APKs under a tag the apps do not ask for count as missing', () => {
  for (const job of RELEASE_JOBS) {
    const result = runStep(job, APK_STEP, { draftAssets: buildApkAssets(RELEASE_APKS), tagName: '26.11.12' });

    assert.notEqual(result.status, 0, `${job}: ${result.output}`);
    assert.ok(result.output.includes('is tagged 26.11.12,'), result.output);
  }
});

test('no path into the release verification skips the APK check', () => {
  const header = readJobHeader('verify-release');

  assert.ok(
    header.includes("\n    if: ${{ !cancelled() && needs.electron-publish-windows.result == 'success' }}\n"),
    'a manual run, which skips the publication, is verified too',
  );
  assert.ok(!header.includes('continue-on-error'));

  for (const job of RELEASE_JOBS) {
    const { text } = findStep(job, APK_STEP);

    assert.ok(!/\n {8}(if|continue-on-error):/.test(text), `${job}: the step always runs and can fail the job`);
    assert.match(
      readJobHeader(job),
      /\n {6}RELEASE_ID: \$\{\{ needs\.electron-release\.outputs\.release-id \}\}(\n|$)/,
      `${job}: it reads the release this run filled`,
    );
  }
});

const REPLACE_STEP = 'Replace Android assets';
const PUBLISH_STEP = 'Publish release';
const APK_FILES = ['GramWallet.apk', 'MyWallet.apk'];

test('an APK the release API refuses to take stops the publication', () => {
  const earlier = buildApkAssets(['MyWallet.apk', 'GramWallet.apk', LEGACY_APK]).map((asset, index) => ({ ...asset, id: 21 + index }));

  const replaced = runStep('publish-release', REPLACE_STEP, { apks: APK_FILES, draftAssets: earlier });
  assert.equal(replaced.status, 0, replaced.output);
  assert.deepEqual(replaced.calls, [
    'LIST', 'DELETE assets/22', 'POST 1/assets?name=GramWallet.apk',
    'LIST', 'DELETE assets/21', 'POST 1/assets?name=MyWallet.apk',
    'LIST', 'DELETE assets/23', `POST 1/assets?name=${LEGACY_APK}`,
  ]);

  for (const failing of ['list', 'delete', 'post']) {
    const refused = runStep('publish-release', REPLACE_STEP, { apks: APK_FILES, draftAssets: earlier, failing: [failing] });

    assert.notEqual(refused.status, 0, `a refused ${failing} fails the step`);
    assert.ok(!refused.output.includes('Uploaded'), `a refused ${failing} is not reported as an upload`);
    assert.ok(failing === 'post' || !refused.calls.some((call) => call.startsWith('POST')), 'nothing is uploaded beside an APK that stayed');
  }
});

test('a release the API refuses to publish fails the run', () => {
  const published = runStep('publish-release', PUBLISH_STEP);
  assert.equal(published.status, 0, published.output);
  assert.deepEqual(published.calls, ['PATCH 1']);

  assert.notEqual(runStep('publish-release', PUBLISH_STEP, { failing: ['patch'] }).status, 0);
});

test('no call that changes a release passes over a refusal', () => {
  const changes = WORKFLOW.replace(/\\\n\s*/g, ' ').match(/curl [^\n|]*-X (POST|DELETE|PATCH|PUT) [^\n|]*/g);

  assert.ok(changes?.length, 'the workflow changes releases with curl');
  for (const change of changes) {
    assert.match(change, / -[a-zA-Z]*f[a-zA-Z]* | --fail/, change);
  }
});
