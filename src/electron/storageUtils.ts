import type { WebContents } from 'electron';

import { pause } from '../util/schedulers';

// The delay is several times longer than the flushed write needed to reach the disk when the app was killed right
// after the call
const STORAGE_FLUSH_SETTLE_MS = 200;

// Puts the mark of the engine that is about to open IndexedDB on the disk: a crash before that write lands would
// let an older shell erase the storage. `flushStorageData()` only schedules it and tells nobody when it is done.
export async function flushStorageToDisk(contents: WebContents) {
  contents.session.flushStorageData();
  await pause(STORAGE_FLUSH_SETTLE_MS);
}
