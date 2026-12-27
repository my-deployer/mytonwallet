import type { WalletStorageOpening } from '../electron/types';
import { WALLET_SDK_KEYS } from '../electron/types';

import { WALLET_STORAGE_MARK_KEY } from '../config';
import { actualStateVersion } from '../api/common/stateVersion';
import { setupEnclaveStorage } from '../enclave/providers/direct/provider';
import createElectronEnclaveStorage from '../enclave/storage/electron';
import idbEnclaveStorage from '../enclave/storage/idb';
import { keepLocalRecordsInFile, LOCAL_RECORD_KEYS } from '../enclave/storage/localRecords';
import { switchAutoUpdates } from './electronProfileSwitch';
import {
  checkCanRebuildLocalAccounts, checkCanReconcileUiCache, PENDING_REPAIR_KEY, reconcileUiCache, REFUSED_REPAIR_KEY,
  takeUiCache, UI_CACHE_HANDOFF_KEY,
} from './electronUiCache';
import {
  getWalletConnectRecordKey, moveWalletConnectToWalletStorage, WALLET_CONNECT_IMPORT_KEY,
} from './electronWalletConnectMigration';
import { avoidOtherProfile, cleanUpWalletCopies, repairWalletFromCopy } from './electronWalletCopies';
import { migrateProfileToWalletStorage, REBUILD_WALLET_LIST_KEY } from './electronWalletMigration';
import {
  getWalletStorageApi, markWalletStorageActive, readWalletStorage, writeWalletStorage,
} from './electronWalletStorage';
import { probeIndexedDb } from './indexedDbLoss';
import { pick } from './iteratees';
import { logDebugError } from './logs';
import { waitRender } from './renderPromise';
import { readRecord } from './storedWallet';

type ElectronStorageScreen =
  | { reason: 'newerEngine' }
  | { reason: 'walletStorageUnavailable' }
  | { reason: 'siteUnavailable' }
  | { reason: 'walletStorageDamaged'; damagedCopyPaths: string[] };

export type ElectronStorageNotices = Pick<Extract<WalletStorageOpening, { status: 'ready' }>, 'hasSwitchFailed'> & {
  repairError?: string;
};

type ElectronStorageStart =
  | { screen: ElectronStorageScreen }
  | { isSwitchingProfile: true }
  | { notices: ElectronStorageNotices };

const KEPT_DAMAGED_COPY_LIST_KEY = 'keptDamagedCopies';
const UPDATE_SCREEN = { screen: { reason: 'newerEngine' } } as const;
const UNAVAILABLE_SCREEN = { screen: { reason: 'walletStorageUnavailable' } } as const;
const SITE_UNAVAILABLE_SCREEN = { screen: { reason: 'siteUnavailable' } } as const;
const START_WITHOUT_NOTICES = { notices: {} } as const;
const SDK_KEYS_TO_OPEN = ['stateVersion', 'currentAccountId', ...WALLET_SDK_KEYS];
const LOCAL_KEYS_TO_OPEN = [
  ...LOCAL_RECORD_KEYS, UI_CACHE_HANDOFF_KEY, PENDING_REPAIR_KEY, REFUSED_REPAIR_KEY, REBUILD_WALLET_LIST_KEY,
];
const LOCAL_RECORD_KEY_LIST = [...LOCAL_RECORD_KEYS];

export async function startElectronWalletStorage(showSwitching?: NoneToVoidFunction): Promise<ElectronStorageStart> {
  const api = getWalletStorageApi();
  if (!api) {
    if (localStorage.getItem(WALLET_STORAGE_MARK_KEY)) return UPDATE_SCREEN;

    await probeIndexedDb(window.electron!.restoreStorage);
    return START_WITHOUT_NOTICES;
  }

  let opening: WalletStorageOpening;
  try {
    opening = await api.openWalletStorage();
  } catch (err) {
    logDebugError('Electron: the wallet storage did not open', err);
    return UNAVAILABLE_SCREEN;
  }

  if (opening.status === 'updateRequired') return UPDATE_SCREEN;
  if (opening.status === 'unavailable') return UNAVAILABLE_SCREEN;

  try {
    const local = await readWalletStorage('local', [
      KEPT_DAMAGED_COPY_LIST_KEY, getWalletConnectRecordKey(), WALLET_CONNECT_IMPORT_KEY,
    ]);
    const keptCopies = local[KEPT_DAMAGED_COPY_LIST_KEY];
    const damagedCopyPaths = (opening.damagedCopyPaths ?? [])
      .filter((path) => !(Array.isArray(keptCopies) && keptCopies.includes(path)));
    if (damagedCopyPaths.length) return { screen: { reason: 'walletStorageDamaged', damagedCopyPaths } };

    const outcome = await migrateProfileToWalletStorage(api, opening.migration);
    if (outcome === 'unavailable') return UNAVAILABLE_SCREEN;

    if (outcome === 'browser') {
      await probeIndexedDb();
      await setupEnclaveStorage(idbEnclaveStorage);
      return START_WITHOUT_NOTICES;
    }

    const sdk = await readWalletStorage('sdk', SDK_KEYS_TO_OPEN);
    if (Number(sdk.stateVersion) > actualStateVersion) return UPDATE_SCREEN;

    if (opening.isProfileSwitchDue) avoidOtherProfile();

    const repairError = opening.isProfileSwitchDue ? undefined : await repairWalletFromCopy(sdk);
    const walletConnectStorage = await moveWalletConnectToWalletStorage(api, local, opening.isProfileSwitchDue);
    await openWalletFromFile(sdk, walletConnectStorage === 'file');
    await api.confirmWalletStorageReady();

    if (opening.isProfileSwitchDue) {
      showSwitching?.();

      const isSwitching = await switchAutoUpdates(true, true);
      if (isSwitching) return { isSwitchingProfile: true };
      if (isSwitching === false) return SITE_UNAVAILABLE_SCREEN;
    }

    void waitRender().then(cleanUpWalletCopies);

    return { notices: { ...pick(opening, ['hasSwitchFailed']), ...(repairError && { repairError }) } };
  } catch (err) {
    logDebugError('Electron: the wallet did not open from the file', err);
    return UNAVAILABLE_SCREEN;
  }
}

export async function keepDamagedCopies(paths: string[]) {
  const { [KEPT_DAMAGED_COPY_LIST_KEY]: keptCopies } = await readWalletStorage('local', [KEPT_DAMAGED_COPY_LIST_KEY]);

  await writeWalletStorage({
    set: { local: { [KEPT_DAMAGED_COPY_LIST_KEY]: [...(Array.isArray(keptCopies) ? keptCopies : []), ...paths] } },
  });
}

async function openWalletFromFile(sdk: Record<string, any>, isWalletConnectIncluded: boolean) {
  const local = await readWalletStorage('local', LOCAL_KEYS_TO_OPEN);
  keepLocalRecordsInFile(pick(local, LOCAL_RECORD_KEY_LIST), (key, value) => (
    writeWalletStorage({ set: { local: { [key]: value } } })
  ));

  const handoff = local[UI_CACHE_HANDOFF_KEY];
  const isCacheBehind = handoff !== undefined && takeUiCache(handoff);
  const shouldRebuild = local[REBUILD_WALLET_LIST_KEY] === true;
  const isReconcilable = shouldRebuild && handoff === undefined
    ? checkCanRebuildLocalAccounts(sdk)
    : checkCanReconcileUiCache(sdk);
  if (isCacheBehind && !isReconcilable) {
    throw new Error('The cache of the other profile was not taken, and the SDK data is too old to compare with it');
  }

  const storage = createElectronEnclaveStorage(readRecord(local[PENDING_REPAIR_KEY]), local[REFUSED_REPAIR_KEY]);
  await setupEnclaveStorage(storage);

  const completed: Record<string, undefined> = {};
  if (handoff !== undefined) completed[UI_CACHE_HANDOFF_KEY] = undefined;

  if (isReconcilable) {
    const enclave = await readWalletStorage('enclave');
    const isReconciled = reconcileUiCache(
      sdk.accounts, sdk.currentAccountId, Object.keys(enclave),
      isCacheBehind || shouldRebuild, storage.pendingRepair,
    );
    if (shouldRebuild && isReconciled) completed[REBUILD_WALLET_LIST_KEY] = undefined;
  }

  // A restart must replay the hand-over until the cache reaches disk
  if (Object.keys(completed).length) {
    await window.electron?.flushStorage?.();
    await writeWalletStorage({ set: { local: completed } });
  }

  markWalletStorageActive(isWalletConnectIncluded);
}
