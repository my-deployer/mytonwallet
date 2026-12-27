import type { WebFrameMain } from 'electron';
import { app } from 'electron';

import { BASE_URL } from '../config';
import { logDebugError } from '../util/logs';
import { createTaskQueue, withTimeout } from '../util/schedulers';
import { AUTO_UPDATE_SETTING_KEY } from './autoUpdates';
import { processDeeplink } from './deeplink';
import { EMBEDDED_URL, IS_PREVIEW, mainWindow, store } from './utils';
import { checkHasWalletStorage, openWalletStorageConnection, readWalletStorage } from './walletStorage';

export type WalletProfile = 'embedded' | 'hosted' | 'development';

const DEVELOPMENT_URL = 'http://localhost:4321/';
const DEVELOPMENT_ORIGIN = new URL(DEVELOPMENT_URL).origin;
const { href: HOSTED_URL, origin: BASE_URL_ORIGIN } = new URL(BASE_URL);
const EMBEDDED_ORIGIN = 'file://';
const PAGE_READY_TIMEOUT = 30_000;
const HOSTED_CHECK_TIMEOUT = 10_000;
const FOREIGN_CODE_CLEANUP_TIMEOUT = 2000;
const MIGRATION_KEY_PREFIX = 'migration:';
const ERR_ABORTED = -3;
const RENDER_SCRIPT = `new Promise((resolve) => {
  const root = document.documentElement;
  if (root.classList.contains('is-rendered')) { resolve(true); return; }
  const observer = new MutationObserver(() => {
    if (root.classList.contains('is-rendered')) { observer.disconnect(); resolve(true); }
  });
  observer.observe(root, { attributes: true, attributeFilter: ['class'] });
})`;

interface ProfileSwitch {
  source: WalletProfile;
  target: WalletProfile;
  isAutomatic: boolean;
  timeout: ReturnType<typeof setTimeout>;
}

export const profileStorageQueue = createTaskQueue();

let page = { hasOpenedStorage: false, isReady: false };
let profileSwitch: ProfileSwitch | undefined;
let hostedPageCheckCount = 0;
let switchFailedFor: WalletProfile | undefined;
let hasSwitchFailedInSession = false;
let navigationId = 0;
let loadId = 0;

export function openInitialProfile() {
  const contents = mainWindow.webContents;

  contents.on('did-navigate', () => {
    navigationId++;
    page = { hasOpenedStorage: false, isReady: false };
  });
  contents.on('did-fail-load', (event, errorCode, errorDescription, url, isMainFrame) => {
    if (isMainFrame && errorCode !== ERR_ABORTED) failSwitch();
  });
  contents.on('dom-ready', () => {
    if (!checkIsProfileSwitchDue(getFrameProfile(contents.mainFrame))) processDeeplink();
    void handlePageRender(navigationId);
  });

  void loadInitialProfile();
}

export function noteWalletStorageOpened() {
  page.hasOpenedStorage = true;
}

export function confirmProfileReady(profile: WalletProfile) {
  page.isReady = true;

  if (profileSwitch?.target !== profile) return;

  try {
    store.set(AUTO_UPDATE_SETTING_KEY, profile === 'hosted');
  } catch (err) {
    logDebugError('Electron: could not save the Auto-Updates choice', err);
    failSwitch();
    return;
  }

  clearTimeout(profileSwitch.timeout);
  profileSwitch = undefined;
}

export function takeProfileNotices(profile: WalletProfile) {
  const notices = {
    ...(switchFailedFor === profile && { hasSwitchFailed: true as const }),
    ...(checkIsProfileSwitchDue(profile) && { isProfileSwitchDue: true as const }),
  };

  if (switchFailedFor === profile) switchFailedFor = undefined;

  return notices;
}

export function getIsHostedProfile(frame: WebFrameMain | null) {
  return getFrameProfile(frame) === 'hosted';
}

export function getOtherProfile(profile: WalletProfile): WalletProfile | undefined {
  if (!app.isPackaged || IS_PREVIEW || profile === 'development') return undefined;

  return profile === 'embedded' ? 'hosted' : 'embedded';
}

export function getProfileOrigin(profile: WalletProfile) {
  return profile === 'development' ? DEVELOPMENT_ORIGIN : profile === 'embedded' ? EMBEDDED_ORIGIN : BASE_URL_ORIGIN;
}

export function checkIsProfileSwitching() {
  return Boolean(profileSwitch) || hostedPageCheckCount > 0;
}

export async function switchAutoUpdates(
  frame: WebFrameMain | null, isAutoUpdateEnabled: boolean, isAutomatic = false,
) {
  if (IS_PREVIEW) return false;

  if (!app.isPackaged) {
    store.set(AUTO_UPDATE_SETTING_KEY, isAutoUpdateEnabled);
    return true;
  }

  const source = getFrameProfile(frame);
  if (!checkCanSwitchFrom(frame, source)) return false;

  const target = isAutoUpdateEnabled ? 'hosted' : 'embedded';
  if (target === source) {
    loadId++;
    store.set(AUTO_UPDATE_SETTING_KEY, isAutoUpdateEnabled);
    return true;
  }

  const id = loadId;

  if (target === 'hosted') {
    hostedPageCheckCount++;
    const isReachable = await checkIsHostedPageReachable();
    hostedPageCheckCount--;

    if (!isReachable) return false;
  }

  return profileStorageQueue.run(() => {
    if (id !== loadId || !checkCanSwitchFrom(frame, source)) return false;

    startProfileSwitch(source, target, isAutomatic);
    return true;
  });
}

function startProfileSwitch(source: WalletProfile, target: WalletProfile, isAutomatic: boolean) {
  profileSwitch = { source, target, isAutomatic, timeout: setTimeout(failSwitch, PAGE_READY_TIMEOUT) };
  void loadProfile(target);
}

function checkIsProfileSwitchDue(profile?: WalletProfile) {
  return profile === 'embedded' && app.isPackaged && !IS_PREVIEW && !hasSwitchFailedInSession
    && typeof store.get(AUTO_UPDATE_SETTING_KEY) !== 'boolean';
}

function checkCanSwitchFrom(frame: WebFrameMain | null, source?: WalletProfile): source is WalletProfile {
  return Boolean(source) && getFrameProfile(frame) === source && page.isReady && !profileSwitch;
}

function checkIsHostedPageReachable() {
  const request = mainWindow.webContents.session.fetch(HOSTED_URL, { method: 'HEAD', cache: 'no-store' })
    .then((response) => response.ok, (err: unknown) => {
      logDebugError('Electron: the hosted page did not answer', err);
      return false;
    });

  return withTimeout(request, HOSTED_CHECK_TIMEOUT, false);
}

async function loadInitialProfile() {
  if (!app.isPackaged) return loadProfile('development');
  if (IS_PREVIEW) return loadProfile('embedded');

  const isAutoUpdateEnabled = store.get(AUTO_UPDATE_SETTING_KEY);
  return loadProfile(isAutoUpdateEnabled === true ? 'hosted' : 'embedded');
}

// The wait has no timeout, because an older bundle that renders late still has to be replaced. The script ends when
// its document goes away.
async function handlePageRender(id: number) {
  const isRendered = await (mainWindow.webContents.executeJavaScript(RENDER_SCRIPT) as Promise<boolean>)
    .catch(() => false);
  if (!isRendered || id !== navigationId || page.isReady) return;

  const profile = getFrameProfile(mainWindow.webContents.mainFrame);

  if (profileSwitch) {
    if (profile === profileSwitch.target) failSwitch();
    return;
  }

  if (profile === 'hosted' && !page.hasOpenedStorage && checkMayHostedProfileBeMigrated()) {
    void loadProfile('embedded');
  }
}

function failSwitch() {
  if (!profileSwitch) return;

  const { source, timeout, isAutomatic } = profileSwitch;
  clearTimeout(timeout);
  profileSwitch = undefined;
  switchFailedFor = isAutomatic ? undefined : source;
  hasSwitchFailedInSession = true;

  void loadProfile(source);
}

function checkMayHostedProfileBeMigrated() {
  const key = getMigrationKey('hosted');
  try {
    if (!checkHasWalletStorage()) return false;
    if (openWalletStorageConnection() !== 'ready') return true;

    return Boolean(readWalletStorage('local', [key])[key]);
  } catch {
    return true;
  }
}

export function getMigrationKey(profile: WalletProfile) {
  return `${MIGRATION_KEY_PREFIX}${profile}`;
}

export function checkIsMigrationKey(key: string) {
  return key.startsWith(MIGRATION_KEY_PREFIX);
}

export function getFrameProfile(frame: WebFrameMain | null): WalletProfile | undefined {
  if (!frame || frame.detached || frame !== mainWindow.webContents.mainFrame) return undefined;

  let url: URL;
  try {
    url = new URL(frame.url);
  } catch {
    return undefined;
  }

  if (!app.isPackaged) return url.origin === DEVELOPMENT_ORIGIN ? 'development' : undefined;
  if (url.origin === BASE_URL_ORIGIN) return 'hosted';

  url.hash = '';
  url.search = '';

  return url.href === EMBEDDED_URL ? 'embedded' : undefined;
}

async function loadProfile(profile: WalletProfile) {
  const window = mainWindow;
  const id = ++loadId;

  if (profile === 'hosted') await clearForeignCode(window.webContents.session);

  if (id !== loadId || window.isDestroyed()) return;

  window.loadURL(getProfileUrl(profile)).catch(() => undefined);

  if (profile === 'development') window.webContents.openDevTools();
}

// A program that can write to `userData` can plant a service worker or a code cache entry that runs in the site
// origin. The app has no service worker of its own, so the cleanup removes them all. `storages` must list only service
// workers: without it, the call also deletes the IndexedDB and `localStorage` of the site. The timeout lets the window
// open when the cleanup fails or hangs, so a broken profile cannot lock the user out.
function clearForeignCode(session: Electron.Session) {
  return withTimeout<unknown>(
    Promise.all([
      session.clearStorageData({ origin: BASE_URL_ORIGIN, storages: ['serviceworkers'] }),
      session.clearCodeCaches({}),
    ]),
    FOREIGN_CODE_CLEANUP_TIMEOUT,
    undefined,
  );
}

export function getProfileUrl(profile: WalletProfile) {
  return profile === 'development' ? DEVELOPMENT_URL : profile === 'embedded' ? EMBEDDED_URL : HOSTED_URL;
}
