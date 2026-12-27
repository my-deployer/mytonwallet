import type { SimpleStorage, StorageKey, StorageValue } from '../../src/enclave/types';

export function createMemoryStorage(map = new Map<StorageKey, StorageValue>()): SimpleStorage {
  return {
    getItem: (name) => Promise.resolve(map.get(name)),
    setItem: (name, value) => {
      map.set(name, value);
      return Promise.resolve();
    },
    setItems: (entries) => {
      for (const [name, value] of entries) {
        if (value === undefined) map.delete(name);
        else map.set(name, value);
      }

      return Promise.resolve();
    },
    removeItem: (name) => {
      map.delete(name);
      return Promise.resolve();
    },
    clear: () => {
      map.clear();
      return Promise.resolve();
    },
    getAllKeys: () => Promise.resolve([...map.keys()]),
  };
}
