import { IS_AIR_APP, IS_EXPLORER } from '../config';
import { logDebug, logDebugError } from './logs';
import { IS_WEB } from './windowEnvironment';

// Only the web keeps a wallet where the browser can evict it: the extension stores it in `chrome.storage.local`,
// Explorer holds no wallet, and in the Electron shell the request changes nothing
const CAN_BE_EVICTED = IS_WEB && !IS_AIR_APP && !IS_EXPLORER;

export async function requestPersistentStorage() {
  if (!CAN_BE_EVICTED || !navigator.storage?.persist) return;

  try {
    if (await navigator.storage.persisted()) return;

    const isPersisted = await navigator.storage.persist();
    if (!isPersisted) logDebug('Storage: the browser did not make the wallet storage persistent');
  } catch (err) {
    logDebugError('Storage: could not ask for persistent storage', err);
  }
}
