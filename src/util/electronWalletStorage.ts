import type { ElectronStorageConfig } from '../api/storages/types';
import type { ElectronApi, WalletStorageArea, WalletStorageChanges } from '../electron/types';

import { decodeValues, encodeValues } from './walletStorageValues';

export type WalletStorageApi = Pick<
  ElectronApi,
  'openWalletStorage' | 'readWalletStorage' | 'writeWalletStorage' | 'confirmWalletStorageReady'
  | 'removeDamagedWalletStorage'
>;

interface WalletStorageUpdate {
  clear?: WalletStorageChanges['clear'];
  set?: Partial<Record<WalletStorageArea, Record<string, unknown>>>;
}

let storageConfig: ElectronStorageConfig | undefined;

export function getIsWalletStorageActive() {
  return Boolean(storageConfig);
}

export function getApiStorageConfig() {
  return storageConfig;
}

export function markWalletStorageActive(isWalletConnectIncluded: boolean) {
  storageConfig = { type: 'electron', ...(isWalletConnectIncluded && { isWalletConnectIncluded: true }) };
}

export async function readWalletStorage(area: WalletStorageArea, keys?: string[]) {
  return decodeValues(await getWalletStorageApi()!.readWalletStorage(area, keys));
}

export function writeWalletStorage({ clear, set }: WalletStorageUpdate) {
  return getWalletStorageApi()!.writeWalletStorage({
    clear,
    set: set && Object.fromEntries(Object.entries(set).map(([area, values]) => [area, encodeValues(values)])),
  });
}

export function getWalletStorageApi(): WalletStorageApi | undefined {
  const api = window.electron;

  return api?.openWalletStorage && api.readWalletStorage && api.writeWalletStorage
    && api.confirmWalletStorageReady && api.removeDamagedWalletStorage
    ? api as WalletStorageApi
    : undefined;
}
