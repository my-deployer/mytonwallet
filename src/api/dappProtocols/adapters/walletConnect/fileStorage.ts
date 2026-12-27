import type { CoreTypes } from '@walletconnect/types';

import { callWindow } from '../../../../util/windowProvider/connector';

type KeyValueStorage = NonNullable<CoreTypes.Options['storage']>;

interface PendingWrite {
  text?: string;
  written: Promise<void>;
}

const AREA = 'walletConnect';

export function createWalletConnectFileStorage(): KeyValueStorage {
  const pending = new Map<string, PendingWrite>();
  let entriesPromise: Promise<Map<string, string>> | undefined;

  function loadEntries() {
    entriesPromise ??= callWindow('walletStorageRead', AREA).then(
      (texts) => new Map(Object.entries(texts)),
      (err: unknown) => {
        entriesPromise = undefined;
        throw err;
      },
    );

    return entriesPromise;
  }

  async function writeText(key: string, text: string | undefined) {
    const entries = await loadEntries();
    const normalizedKey = normalizeKey(key);
    const last = pending.get(normalizedKey);
    if ((last ? last.text : entries.get(normalizedKey)) === text) return last?.written;

    async function write() {
      // eslint-disable-next-line no-null/no-null
      await callWindow('walletStorageWrite', AREA, { [normalizedKey]: text ?? null });

      if (text === undefined) entries.delete(normalizedKey);
      else entries.set(normalizedKey, text);
    }

    const written = last ? last.written.then(write, write) : write();
    pending.set(normalizedKey, { text, written });

    try {
      await written;
    } finally {
      if (pending.get(normalizedKey)?.written === written) pending.delete(normalizedKey);
    }
  }

  return {
    async getKeys() {
      return [...(await loadEntries()).keys()];
    },
    async getEntries() {
      return [...await loadEntries()].map(([key, text]) => [key, JSON.parse(text)]);
    },
    async getItem(key: string) {
      const text = (await loadEntries()).get(normalizeKey(key));
      return text === undefined ? undefined : JSON.parse(text);
    },
    async setItem(key: string, value: unknown) {
      await writeText(key, JSON.stringify(value));
    },
    async removeItem(key: string) {
      await writeText(key, undefined);
    },
  };
}

// This must stay the key rule of `unstorage`, which the default storage of WalletConnect uses. Then the keys moved from
// that storage into the file are the keys that WalletConnect asks for.
function normalizeKey(key: string) {
  return key.split('?')[0].replace(/[/\\]/g, ':').replace(/:+/g, ':').replace(/^:|:$/g, '');
}
