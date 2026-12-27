import * as idb from 'idb-keyval';

import type { Storage, StorageKey } from './types';

import { INDEXED_DB_NAME, INDEXED_DB_STORE_NAME } from '../../config';
import { fromKeyValueArrays } from '../../util/iteratees';

export const store = idb.createStore(INDEXED_DB_NAME, INDEXED_DB_STORE_NAME);

export default {
  getItem: (name: StorageKey) => idb.get(name, store),
  setItem: (name: StorageKey, value: any) => idb.set(name, value, store),
  removeItem: (name: StorageKey) => idb.del(name, store),
  clear: () => idb.clear(store),
  getAll: async () => {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
    const keys = (await idb.keys(store)) as string[];
    const values = await idb.getMany(keys, store);
    return fromKeyValueArrays(keys, values);
  },
  getMany: async (keys) => {
    const values = await idb.getMany(keys, store);
    return fromKeyValueArrays(keys, values);
  },
  setMany: (items) => {
    return idb.setMany(Object.entries(items), store);
  },
  mutateItem: (name: StorageKey, mutate: (currentValue: any) => any) => mutateInTransaction(name, mutate),
} as Storage;

/**
 * Reads and writes the item in one readwrite transaction, which IndexedDB runs alone on the store, so the write of
 * another tab never comes between the read and the write. `mutate` runs synchronously within the transaction, and
 * `undefined` removes the item. A `mutate` that throws aborts the transaction and writes nothing.
 */
function mutateInTransaction(name: StorageKey, mutate: (currentValue: any) => any): Promise<any> {
  return store('readwrite', (objectStore) => {
    let nextValue: unknown;
    let mutateError: unknown;
    const request = objectStore.get(name);
    request.onsuccess = () => {
      try {
        nextValue = mutate(request.result);
      } catch (err) {
        mutateError = err;
        objectStore.transaction.abort();
        return;
      }
      if (nextValue !== undefined) objectStore.put(nextValue, name);
      else objectStore.delete(name);
    };
    return idb.promisifyRequest(objectStore.transaction).then(() => nextValue, (err: unknown) => {
      throw mutateError ?? err;
    });
  });
}
