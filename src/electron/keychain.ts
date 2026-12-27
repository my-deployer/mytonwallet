import { app } from 'electron';
import path from 'path';

import type { KeychainReadResult } from './types';

import { IS_MAC_OS } from './utils';

interface NativeKeychain {
  isAvailable: () => boolean;
  store: (account: string, data: Buffer) => void;
  read: (account: string, reason: string) => Promise<{ status: KeychainReadResult['status']; data?: Buffer }>;
  remove: (account: string) => void;
}

let nativeKeychain: NativeKeychain | undefined;
let isLoaded = false;

// Runs in this process, so the item falls under the access group of the app's own entitlements.
// Unpackaged runs, other platforms and builds without those entitlements stay on `safeStorage`.
export function getKeychain() {
  if (!isLoaded) {
    isLoaded = true;
    nativeKeychain = loadNativeKeychain();
  }

  // Asked on every call, since the keychain may be out of reach for a while and come back without a restart
  return nativeKeychain?.isAvailable() ? nativeKeychain : undefined;
}

function loadNativeKeychain() {
  if (!IS_MAC_OS || !app.isPackaged) return undefined;

  try {
    const nativeModule = { exports: {} as NativeKeychain };
    process.dlopen(nativeModule, path.join(process.resourcesPath, 'keychain.node'));

    return nativeModule.exports;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Keychain module is not available', err);
    return undefined;
  }
}
