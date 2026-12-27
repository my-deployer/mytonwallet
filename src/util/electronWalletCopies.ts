import type { ElectronApi, OtherProfileSnapshot, OtherProfileStorage, WalletStorageArea } from '../electron/types';
import type { StoredWallet, WalletCopy } from './storedWallet';

import { GLOBAL_STATE_CACHE_KEY, TOKEN_MIGRATION_JOURNAL_KEY } from '../config';
import { getWalletSaveErrorMessage } from '../global/helpers/errors';
import { actualStateVersion } from '../api/common/stateVersion';
import { LOCAL_RECORD_KEYS } from '../enclave/storage/localRecords';
import {
  checkCanRebuildLocalAccounts, checkCanReconcileUiCache, checkCanTakeUiCache, PENDING_REPAIR_KEY, REFUSED_REPAIR_KEY,
  UI_CACHE_HANDOFF_KEY,
} from './electronUiCache';
import {
  checkIsOwnCopyLeft, checkIsSaved, clearOwnWalletCopy, getOutcomeKey, importOwnWalletCopy, readOwnWalletCopy,
  writeWalletImport,
} from './electronWalletMigration';
import { getWalletStorageApi, readWalletStorage, writeWalletStorage } from './electronWalletStorage';
import { logDebugError } from './logs';
import { withTimeout } from './schedulers';
import {
  checkContainsCopy, checkContainsDurableRecords, checkHasCompleteWallet, checkHasWallet, checkIsCopyReadable,
  checkIsPaymentKey, checkIsWalletJournalKey, getSecretFingerprints, getSecretKeys, mergeLayerZeroSwaps, readRecord,
  selectRepairRecords, WALLET_SDK_KEY_LIST,
} from './storedWallet';
import { decodeText, decodeValues, encodeValues, withSwapJournalLock } from './walletStorageValues';
import withCacheAsync from './withCacheAsync';

type OtherProfileApi = Pick<ElectronApi, 'readOtherProfileStorage' | 'clearOtherProfileWalletCopy'>;

type CopyOutcome = 'none' | 'cleared' | 'kept';

type SavedWallet = { source: 'own' } | { source: 'other'; snapshot: OtherProfileSnapshot };

const UNREADABLE = { status: 'unreadable' } as const;
const EXIT_CLEAN_UP_TIMEOUT = 5_000;

let otherProfileRead: Promise<OtherProfileStorage> | undefined;
let savedWallet: SavedWallet | undefined;
let isOtherProfileAvoided = false;
let cleanupController = new AbortController();

// The shell may soon load the other profile in this window. Then a hidden window must not read or clear that profile:
// the new page starts to use the same storage, and the outcome would describe a copy that is changing. So this page
// reads nothing in the other profile in this session.
export function avoidOtherProfile() {
  isOtherProfileAvoided = true;
}

export async function repairWalletFromCopy(sdk: Record<string, unknown>) {
  if (!Object.keys(readRecord(sdk.accounts)).length) return undefined;

  const enclave = await readWalletStorage('enclave');
  const file = { sdk, enclave };
  if (Object.keys(enclave).length || checkHasCompleteWallet(file)) return undefined;

  const records = await findRepairRecords(file);
  if (!records) return undefined;

  const fingerprints = await getSecretFingerprints(records.enclave);
  const changes = {
    enclave: encodeValues(records.enclave),
    local: encodeValues({ ...records.local, [PENDING_REPAIR_KEY]: fingerprints, [REFUSED_REPAIR_KEY]: undefined }),
  };

  try {
    await getWalletStorageApi()!.writeWalletStorage({ set: changes });
  } catch (err) {
    logDebugError('Electron: could not repair the wallet from a profile copy', err);
    return getWalletSaveErrorMessage(err);
  }

  if (!await checkIsSavedInFile('enclave', changes.enclave) || !await checkIsSavedInFile('local', changes.local)) {
    throw new Error('The file does not read back the repaired wallet');
  }

  return undefined;
}

async function findRepairRecords(file: StoredWallet) {
  const own = await readOwnCopyIfLeft();
  const records = own && !checkIsLaterFormat(own) ? selectRepairRecords(file, own) : undefined;
  if (records && checkHasCompleteWallet({ sdk: file.sdk, enclave: records.enclave })) return records;

  const api = getOtherProfileApi();
  if (!api || checkIsFinalOutcome(await readOutcome())) return records;

  const storage = await readOtherProfile(api);
  if (storage.status === 'empty') {
    await writeOutcome('none');
    return records;
  }

  // Any write makes the Enclave nonempty and prevents a retry on the next launch.
  const copy = storage.status === 'found' ? decodeCopy(storage.snapshot) : undefined;
  if (!copy || checkIsLaterFormat(copy) || !checkIsCopyReadable(copy)) return undefined;

  const other = selectRepairRecords(file, copy);
  if (!other) return records;
  if (!records || checkHasCompleteWallet({ sdk: file.sdk, enclave: other.enclave })) return other;

  const ownKeys = getSecretKeys(records.enclave);
  const hasMoreKeys = getSecretKeys(other.enclave).length > ownKeys.length
    && ownKeys.every((key) => Object.hasOwn(other.enclave, key));

  return hasMoreKeys ? other : records;
}

export const cleanUpWalletCopies = withCacheAsync(() => cleanUp(false), 'truthy');

export async function cleanUpWalletCopiesBeforeExit() {
  cancelCleanup();
  await withTimeout(cleanUp(true), EXIT_CLEAN_UP_TIMEOUT, false);
  cancelCleanup();
}

export async function findSavedWallet() {
  savedWallet = undefined;

  if (!getWalletStorageApi()) return false;

  const { signal } = cleanupController;
  const file = await readFileWallet();
  if (checkHasWallet(Object.keys(file.enclave), file.sdk)) return false;

  const own = await readOwnCopyIfLeft();
  if (own && checkCanOpenCopy(own) && checkCanRebuildLocalAccounts(own.sdk)) {
    savedWallet = { source: 'own' };
    return true;
  }

  const api = getOtherProfileApi();
  if (!api) return false;

  const outcome = await readOutcome();
  if (checkIsFinalOutcome(outcome)) return false;

  const storage = await readOtherProfile(api);
  const copy = await settleOtherCopy(api, storage, signal);
  if (!copy || storage.status !== 'found' || !checkCanOpenCopy(copy) || !checkCanHandOverCache(copy)) return false;

  savedWallet = { source: 'other', snapshot: storage.snapshot };
  return true;
}

export async function openSavedWallet() {
  const api = getWalletStorageApi()!;

  if (savedWallet?.source === 'own') {
    if (await importOwnWalletCopy(api) !== 'file') throw new Error('Could not verify the imported wallet');
  } else if (savedWallet?.source === 'other') {
    await importOtherCopy(savedWallet.snapshot);
  } else {
    return;
  }

  window.location.reload();
}

async function importOtherCopy({ origin, sdk, enclave, local }: OtherProfileSnapshot) {
  const records = Object.fromEntries(LOCAL_RECORD_KEYS.map((key) => [key, local[key] ?? null])); // eslint-disable-line no-null/no-null
  const handoff = JSON.stringify({
    origin,
    cache: decodeText(local[GLOBAL_STATE_CACHE_KEY]),
    journal: decodeText(local[TOKEN_MIGRATION_JOURNAL_KEY]),
  });
  const localChanges = { ...records, [UI_CACHE_HANDOFF_KEY]: handoff };

  const imported = await writeWalletImport(getWalletStorageApi()!, sdk, enclave, localChanges);

  const isSaved = (await Promise.all([
    checkIsSavedInFile('sdk', imported.sdk),
    checkIsSavedInFile('enclave', enclave),
    checkIsSavedInFile('local', imported.local),
  ])).every(Boolean);
  if (!isSaved) throw new Error('Could not verify the imported wallet');
}

function cancelCleanup() {
  cleanupController.abort();
  cleanupController = new AbortController();
}

async function cleanUp(isBeforeExit: boolean) {
  const { signal } = cleanupController;

  const results = await Promise.allSettled([
    cleanUpOwnCopy(signal, isBeforeExit),
    cleanUpOtherCopy(signal, isBeforeExit ? Date.now() + EXIT_CLEAN_UP_TIMEOUT : undefined),
  ]);

  for (const result of results) {
    if (result.status === 'rejected') logDebugError('Electron: could not clean up a wallet copy', result.reason);
  }

  return results.every((result) => result.status === 'fulfilled') && !signal.aborted;
}

async function cleanUpOwnCopy(signal: AbortSignal, isBeforeExit: boolean) {
  const copy = await readOwnCopyIfLeft();
  if (!copy || checkIsLaterFormat(copy)) return;

  await compareCopy(copy, signal, isBeforeExit, (revision) => (
    clearOwnWalletCopy(getWalletStorageApi()!, revision, signal)
  ));
}

async function cleanUpOtherCopy(signal: AbortSignal, exitDeadline?: number) {
  const api = getOtherProfileApi();
  if (!api) return;

  if (exitDeadline !== undefined && (await otherProfileRead)?.status === 'unreadable') otherProfileRead = undefined;

  const isRead = Boolean(otherProfileRead);
  const outcome = await readOutcome();
  if (checkIsFinalOutcome(outcome) || (outcome === 'kept' && !isRead)) return;

  const file = await readFileWallet();
  if (!isRead && !checkHasCompleteWallet(file)) return;

  await settleOtherCopy(api, await readOtherProfile(api), signal, exitDeadline);
}

async function settleOtherCopy(
  api: OtherProfileApi, storage: OtherProfileStorage, signal: AbortSignal, exitDeadline?: number,
) {
  if (signal.aborted) return undefined;

  if (storage.status === 'empty') {
    await writeOutcome('none');
    return undefined;
  }

  if (storage.status !== 'found') return undefined;

  const copy = decodeCopy(storage.snapshot);
  if (!copy || checkIsLaterFormat(copy)) return undefined;

  const isBeforeExit = exitDeadline !== undefined;
  const hasJournals = Object.keys(copy.sdk).some(checkIsWalletJournalKey)
    || copy.lostKeys.sdk.some(checkIsWalletJournalKey);
  let isCleared = false;
  const { hasWallet, isContained } = await compareCopy(copy, signal, isBeforeExit, async (revision, hasCopyWallet) => {
    if (!hasCopyWallet && !hasJournals) return;
    if (!await api.clearOtherProfileWalletCopy(storage.hash, revision, exitDeadline)) return;

    isCleared = true;
    otherProfileRead = undefined;
  });
  if (signal.aborted) return undefined;

  const hasSwapJournal = copy.sdk.layerzeroSwaps !== undefined || copy.lostKeys.sdk.includes('layerzeroSwaps');
  if (!hasWallet && !hasJournals && checkIsCopyReadable(copy)) {
    await writeOutcome('none');
    return undefined;
  }

  if (isContained) {
    if (isCleared) await writeOutcome('cleared');

    return undefined;
  }

  await writeOutcome('kept', hasSwapJournal);

  return copy;
}

// Compares the copy with the file and calls `clear` for a copy the file holds. The file is read here, once the copy
// is read and the lock is taken, because both can take seconds and the file can change in that time. A copy with a
// swap journal is cleared under the lock of the comparison, so the SDK cannot change the journal of the file between
// the two. `clear` must not take this lock.
function compareCopy(
  copy: WalletCopy, signal: AbortSignal, isBeforeExit: boolean,
  clear: (revision: number, hasWallet: boolean) => Promise<void>,
) {
  const hasWallet = checkHasWallet(Object.keys(copy.enclave), copy.sdk);
  const incoming = copy.sdk.layerzeroSwaps;

  async function compare() {
    const file = await readFileWallet();
    const { revision } = file;
    const isContained = await checkContainsCopy(file, copy);

    // Read only the payment keys of this copy. The revision covers changes since the first read.
    const paymentKeys = Object.keys(copy.sdk).filter(checkIsPaymentKey);
    if (revision !== undefined && isContained && paymentKeys.length) {
      Object.assign(file.sdk, await readWalletStorage('sdk', paymentKeys));
    }

    // An exit can fail after this cleanup and leave the wallet in the file, so these records keep the copy then too
    const canClear = revision !== undefined && isContained && checkContainsDurableRecords(file, copy);
    if (incoming !== undefined) {
      const saved = await readWalletStorage('sdk', ['layerzeroSwaps']);
      const mode = !hasWallet || !isContained ? 'matchingOwners' : isBeforeExit ? 'merge' : 'deferAdditions';
      const { swaps, shouldKeepCopy, hasChanges } = mergeLayerZeroSwaps(saved.layerzeroSwaps, incoming, mode);
      if (signal.aborted) return { hasWallet, isContained };

      if (hasChanges) {
        const sdk = { layerzeroSwaps: JSON.stringify(swaps) };
        await getWalletStorageApi()!.writeWalletStorage({ set: { sdk } });
        if (!await checkIsSavedInFile('sdk', sdk)) throw new Error('The saved swap journal did not read back');
      }

      if (shouldKeepCopy) return { hasWallet, isContained };
    }

    if (canClear && !signal.aborted) {
      await clear(revision, hasWallet).catch((err) => logDebugError('Electron: could not clear a wallet copy', err));
    }

    return { hasWallet, isContained };
  }

  return incoming === undefined ? compare() : withSwapJournalLock(compare);
}

async function readOwnCopyIfLeft() {
  if (!checkIsOwnCopyLeft()) return undefined;

  return readOwnWalletCopy().catch((err) => {
    logDebugError('Electron: could not read the wallet copy of the profile', err);
    return undefined;
  });
}

function readOtherProfile(api: OtherProfileApi) {
  otherProfileRead ??= api.readOtherProfileStorage().catch((err) => {
    logDebugError('Electron: could not read the other profile', err);
    return UNREADABLE;
  });

  return otherProfileRead;
}

async function readFileWallet() {
  const snapshot = await window.electron?.readWalletForCleanup?.();
  if (snapshot) {
    return { sdk: decodeValues(snapshot.sdk), enclave: decodeValues(snapshot.enclave), revision: snapshot.revision };
  }

  // Older shells can still compare and import wallets, but cannot safely clear a copy.
  const [sdk, enclave] = await Promise.all([
    readWalletStorage('sdk', WALLET_SDK_KEY_LIST),
    readWalletStorage('enclave'),
  ]);

  return { sdk, enclave, revision: undefined };
}

async function readOutcome(): Promise<CopyOutcome | undefined> {
  const key = getOutcomeKey();
  const { [key]: record } = await readWalletStorage('local', [key]);

  // A swap with the same ID can appear in the file later. Older records do not say whether the copy has a journal.
  const { outcome, hasSwapJournal } = readRecord(record);
  if (outcome === 'kept' && hasSwapJournal !== false) return undefined;

  return outcome as CopyOutcome | undefined;
}

function checkIsFinalOutcome(outcome?: CopyOutcome) {
  return outcome === 'none' || outcome === 'cleared';
}

async function writeOutcome(outcome: CopyOutcome, hasSwapJournal?: boolean) {
  try {
    await writeWalletStorage({ set: { local: { [getOutcomeKey()]: { outcome, hasSwapJournal } } } });
  } catch (err) {
    logDebugError('Electron: could not save what became of the copy in the other profile', err);
  }
}

function getOtherProfileApi(): OtherProfileApi | undefined {
  if (isOtherProfileAvoided || !getWalletStorageApi()) return undefined;

  const api = window.electron!;
  return api.readOtherProfileStorage && api.clearOtherProfileWalletCopy ? api as OtherProfileApi : undefined;
}

function checkCanOpenCopy(copy: WalletCopy) {
  return !checkIsLaterFormat(copy) && checkIsCopyReadable(copy)
    && !copy.lostKeys.sdk.some(checkIsWalletJournalKey) && checkHasCompleteWallet(copy);
}

function checkCanHandOverCache({ sdk, local }: WalletCopy) {
  return checkCanReconcileUiCache(sdk) || checkCanTakeUiCache(local[GLOBAL_STATE_CACHE_KEY]);
}

function checkIsLaterFormat(copy: WalletCopy) {
  return Number(copy.sdk.stateVersion) > actualStateVersion;
}

function decodeCopy({ sdk, enclave, local, lostKeys }: OtherProfileSnapshot): WalletCopy | undefined {
  try {
    return { sdk: decodeValues(sdk), enclave: decodeValues(enclave), local: decodeValues(local), lostKeys };
  } catch (err) {
    logDebugError('Electron: the records of the other profile do not read', err);
    return undefined;
  }
}

async function checkIsSavedInFile(area: WalletStorageArea, texts: Record<string, string | null>) {
  return checkIsSaved(texts, await getWalletStorageApi()!.readWalletStorage(area, Object.keys(texts)));
}
