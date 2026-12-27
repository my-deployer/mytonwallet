import type { Storage, StorageKey } from './types';

import { decodeValues, encodeValues, withSwapJournalLock } from '../../util/walletStorageValues';
import { callWindow } from '../../util/windowProvider/connector';
import withCacheAsync from '../../util/withCacheAsync';

const AREA = 'sdk';

const prepareSwaps = withCacheAsync(() => callWindow('walletStoragePrepareSwaps'), 'always');

async function read(keys?: string[]) {
  if (!keys || keys.includes('layerzeroSwaps')) await prepareSwaps();

  return callWindow('walletStorageRead', AREA, keys);
}

const storage: Storage = {
  async getItem(key: StorageKey) {
    const { [key]: text } = await read([key]);
    return text === undefined ? undefined : JSON.parse(text);
  },
  setItem: (key: StorageKey, value: any) => callWindow('walletStorageWrite', AREA, encodeValues({ [key]: value })),
  async mutateItem(key, mutate) {
    async function update() {
      const next = mutate(await storage.getItem(key));
      await storage.setItem(key, next);
      return next;
    }

    if (key !== 'layerzeroSwaps') return update();

    // The page checks the profile copies under the same lock.
    await prepareSwaps();
    return withSwapJournalLock(update);
  },
  // eslint-disable-next-line no-null/no-null
  removeItem: (key: StorageKey) => callWindow('walletStorageWrite', AREA, { [key]: null }),
  clear: () => callWindow('walletStorageWrite', AREA, {}, true),
  getAll: async () => decodeValues(await read()),
  getMany: async (keys: string[]) => decodeValues(await read(keys)),
  setMany: (items: AnyLiteral) => callWindow('walletStorageWrite', AREA, encodeValues(items)),
};

export default storage;
