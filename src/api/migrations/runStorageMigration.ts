import type { Storage } from '../storages/types';

import { getCurrentStorage } from '../storages';

const migrationPromises = new WeakMap<Storage, Promise<void>>();

export async function runStorageMigration<T>(operation: () => Promise<T>): Promise<T> {
  const storageInstance = getCurrentStorage();
  const previous = migrationPromises.get(storageInstance) ?? Promise.resolve();
  const operationPromise = previous.then(operation);
  const settledPromise = operationPromise.then(() => undefined, () => undefined);
  migrationPromises.set(storageInstance, settledPromise);

  try {
    return await operationPromise;
  } finally {
    if (migrationPromises.get(storageInstance) === settledPromise) {
      migrationPromises.delete(storageInstance);
    }
  }
}
