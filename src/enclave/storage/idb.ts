import * as idb from 'idb-keyval';

import type { SimpleStorage, StorageKey } from '../types';

import { INDEXED_DB_NAME, INDEXED_DB_STORE_NAME } from '../config';

// TODO `idb` → `LocalStorage`
const storage = idb.createStore(INDEXED_DB_NAME, INDEXED_DB_STORE_NAME);

export default {
  getItem: (name: StorageKey) => idb.get(name, storage),
  setItem: (name: StorageKey, value: any) => idb.set(name, value, storage),
  setItems: (entries) => storage('readwrite', (objectStore) => {
    for (const [name, value] of entries) {
      if (value === undefined) objectStore.delete(name);
      else objectStore.put(value, name);
    }

    return idb.promisifyRequest(objectStore.transaction);
  }),
  removeItem: (name: StorageKey) => idb.del(name, storage),
  clear: () => idb.clear(storage),
  getAllKeys: () => idb.keys(storage),
} as SimpleStorage;
