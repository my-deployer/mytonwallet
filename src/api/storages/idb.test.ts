import { promisifyRequest } from 'idb-keyval';

import idbStorage from './idb';

type Listener = (() => void) | undefined;

/** A store of one transaction at a time, as IndexedDB runs readwrite transactions on one store */
const mockItems = new Map<string, unknown>();
let mockAborted = false;

function mockCreateTransaction() {
  const transaction = {
    oncomplete: undefined as Listener,
    onabort: undefined as Listener,
    abort: () => {
      mockAborted = true;
      queueMicrotask(() => transaction.onabort?.());
    },
  };
  return transaction;
}

jest.mock('idb-keyval', () => ({
  createStore: () => (_mode: string, callback: (store: unknown) => unknown) => {
    const transaction = mockCreateTransaction();
    const writes = new Map<string, unknown>();
    const objectStore = {
      transaction,
      get: (name: string) => {
        const request = { result: undefined as unknown, onsuccess: undefined as Listener };
        queueMicrotask(() => {
          request.result = mockItems.get(name);
          request.onsuccess?.();
          if (mockAborted) return;
          // The transaction commits once no request is pending
          for (const [key, value] of writes) {
            if (value === undefined) mockItems.delete(key);
            else mockItems.set(key, value);
          }
          transaction.oncomplete?.();
        });
        return request;
      },
      put: (value: unknown, name: string) => writes.set(name, value),
      delete: (name: string) => writes.set(name, undefined),
    };
    return Promise.resolve(callback(objectStore));
  },
  promisifyRequest: jest.fn((transaction: ReturnType<typeof mockCreateTransaction>) => (
    new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve(undefined);
      transaction.onabort = () => reject(new Error('aborted'));
    })
  )),
}));

beforeEach(() => {
  mockItems.clear();
  mockAborted = false;
});

describe('the IndexedDB storage', () => {
  it('reads and writes an item in one transaction, and removes it for undefined', async () => {
    mockItems.set('longOperations', { a: 1 });

    await expect(idbStorage.mutateItem!('longOperations', (all) => ({ ...all, b: 2 })))
      .resolves.toEqual({ a: 1, b: 2 });
    expect(mockItems.get('longOperations')).toEqual({ a: 1, b: 2 });
    expect(promisifyRequest).toHaveBeenCalledTimes(1);

    await idbStorage.mutateItem!('longOperations', () => undefined);
    expect(mockItems.has('longOperations')).toBe(false);
  });

  it('writes nothing and rejects with the error of a mutation that throws', async () => {
    mockItems.set('longOperations', { a: 1 });

    await expect(idbStorage.mutateItem!('longOperations', () => {
      throw new Error('Refused');
    })).rejects.toThrow('Refused');
    expect(mockItems.get('longOperations')).toEqual({ a: 1 });
  });
});
