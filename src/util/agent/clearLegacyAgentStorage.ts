import { createStore, delMany } from 'idb-keyval';

import { INDEXED_DB_NAME, INDEXED_DB_STORE_NAME } from '../../config';
import { getIsWalletStorageActive, writeWalletStorage } from '../electronWalletStorage';

const LEGACY_AGENT_STORAGE_KEYS = ['agentMessages', 'agentConversationId'];
const store = createStore(INDEXED_DB_NAME, INDEXED_DB_STORE_NAME);

export default function clearLegacyAgentStorage(): Promise<void> {
  if (getIsWalletStorageActive()) {
    return writeWalletStorage({
      set: { sdk: Object.fromEntries(LEGACY_AGENT_STORAGE_KEYS.map((key) => [key, undefined])) },
    });
  }

  return delMany(LEGACY_AGENT_STORAGE_KEYS, store);
}
