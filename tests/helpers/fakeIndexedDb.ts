type Store = Map<IDBValidKey, unknown>;
type Database = Map<string, Store>;

export function createFakeIndexedDb(initial: Record<string, Record<string, Record<string, unknown>>> = {}) {
  const databases = new Map<string, Database>(Object.entries(initial).map(([name, stores]) => [
    name,
    new Map(Object.entries(stores).map(([storeName, entries]) => [storeName, new Map(Object.entries(entries))])),
  ]));
  const failingDatabases = new Set<string>();
  const failingClears = new Set<string>();
  const failingDeletes = new Set<string>();
  const heldDatabases = new Set<string>();
  const blockedDeletes = new Map<string, NoneToVoidFunction[]>();
  let openDelay = 0;
  let clearDelay = 0;

  function open(name: string) {
    const request: AnyLiteral = {};

    setTimeout(() => {
      if (failingDatabases.has(name)) {
        request.error = new Error('UnknownError');
        request.onerror?.();
        return;
      }

      const database = databases.get(name) ?? new Map<string, Store>();
      request.result = {
        objectStoreNames: { contains: (storeName: string) => database.has(storeName) },
        transaction: (storeName: string, mode: IDBTransactionMode) => (
          createTransaction(name, database.get(storeName)!, mode)
        ),
        close: () => undefined,
      };

      if (!databases.has(name)) {
        let isAborted = false;
        request.transaction = {
          abort: () => {
            isAborted = true;
          },
        };
        request.onupgradeneeded?.();

        if (isAborted) {
          request.error = new Error('AbortError');
          request.onerror?.();
          return;
        }

        databases.set(name, database);
      }

      request.onsuccess?.();
    }, openDelay);

    return request;
  }

  function deleteDatabase(name: string) {
    const request: AnyLiteral = {};

    setTimeout(() => {
      if (failingDeletes.delete(name)) {
        request.error = new Error('UnknownError');
        request.onerror?.();
        return;
      }

      function complete() {
        databases.delete(name);
        request.onsuccess?.();
      }

      if (!heldDatabases.has(name)) {
        complete();
        return;
      }

      blockedDeletes.set(name, [...blockedDeletes.get(name) ?? [], complete]);
      request.onblocked?.();
    });

    return request;
  }

  function createTransaction(databaseName: string, store: Store, mode: IDBTransactionMode) {
    const transaction: AnyLiteral = {};
    const operations: NoneToVoidFunction[] = [];
    let clearRequest: AnyLiteral | undefined;
    let isAborted = false;
    transaction.abort = () => {
      isAborted = true;
    };

    function enqueue(run: () => unknown) {
      const request: AnyLiteral = {};
      operations.push(() => {
        request.result = run();
      });

      return request;
    }

    transaction.objectStore = () => ({
      transaction,
      getAllKeys: () => enqueue(() => [...store.keys()]),
      getAll: () => enqueue(() => [...store.values()]),
      clear: () => {
        clearRequest = {};
        return clearRequest;
      },
    });

    setTimeout(() => {
      clearRequest?.onsuccess?.();
      if (isAborted || (clearRequest && failingClears.delete(databaseName))) {
        transaction.error = new Error('AbortError');
        transaction.onabort?.();
        return;
      }

      operations.forEach((operation) => operation());
      if (clearRequest) store.clear();
      transaction.oncomplete?.();
    }, mode === 'readwrite' ? clearDelay : 0);

    return transaction;
  }

  function listDatabases() {
    return Promise.resolve([...databases.keys()].map((name) => ({ name, version: 1 })));
  }

  return {
    indexedDB: { open, deleteDatabase, databases: listDatabases } as unknown as IDBFactory,
    databases,
    delayOpen(ms: number) {
      openDelay = ms;
    },
    delayClear(ms: number) {
      clearDelay = ms;
    },
    failOpen(name: string) {
      failingDatabases.add(name);
    },
    failNextClear(name: string) {
      failingClears.add(name);
    },
    failNextDelete(name: string) {
      failingDeletes.add(name);
    },
    holdOpen(name: string) {
      heldDatabases.add(name);
    },
    release(name: string) {
      heldDatabases.delete(name);
      blockedDeletes.get(name)?.forEach((complete) => complete());
      blockedDeletes.delete(name);
    },
    read(name: string, storeName: string) {
      return Object.fromEntries(databases.get(name)?.get(storeName) ?? []);
    },
  };
}
