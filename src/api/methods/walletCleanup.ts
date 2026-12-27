import type { ApiAccountAny, ApiNetwork } from '../types';

import { parseAccountId } from '../../util/account';
import { mapValues, omit } from '../../util/iteratees';
import { logDebugError } from '../../util/logs';
import { getApiAddon } from '../addons';
import chains from '../chains';
import { fetchStoredAccounts } from '../common/accounts';
import { clearLongOperations, removeLongOperations } from '../common/longOperations';
import { removeNftSyncSnapshots } from '../common/nftSync';
import { removeOperations } from '../common/operations';
import { createStorageTaskQueue } from '../common/storageTaskQueue';
import { tokenRepository } from '../db';
import { getEnvironment } from '../environment';
import { storage } from '../storages';
import { resetAgentV2 } from './agentV2Lifecycle';
import { removeAccountDapps, removeAllDapps, removeNetworkDapps } from './dapps';
import { removeAllPollingAccounts, removeNetworkPollingAccounts, removePollingAccount } from './polling';

export type WalletCleanup =
  | { scope: 'account'; accountId: string; account?: ApiAccountAny }
  | { scope: 'network'; network: ApiNetwork; accountIds: string[] }
  | { scope: 'all'; accountIds: string[] };

const PENDING_CLEANUP_LIST_KEY = 'pendingWalletCleanups';
const cleanupQueue = createStorageTaskQueue();

/**
 * The record of the cleanup and the removal of the accounts go in one step of `cleanupQueue`. A cleanup run between
 * these two writes would find the accounts of the record still stored. It would take the record as stale and drop it.
 *
 * The record stays after a failed cleanup and after a quit. So the cleanup runs again on the next start and before
 * a new account takes a free ID.
 */
export function removeWalletAccounts(cleanup: WalletCleanup, remove: () => Promise<unknown>) {
  return cleanupQueue.run(async () => {
    await storage.setItem(PENDING_CLEANUP_LIST_KEY, [...await readPendingCleanups(), omitCredentials(cleanup)]);
    await remove();
  });
}

/**
 * A cleanup whose accounts are still stored belongs to a removal that was not committed. Such a cleanup is dropped,
 * and the records of its accounts stay. A new account takes a removed ID only after this call. So a cleanup never
 * removes the records of a newer wallet, and a newer wallet never gets the dApp permissions of a removed one.
 */
export function runPendingWalletCleanups() {
  return cleanupQueue.run(async () => {
    const [failure, ...otherFailures] = await runCleanups();
    for (const { err } of otherFailures) {
      logDebugError('runPendingWalletCleanups', err);
    }

    if (failure) throw failure.err;
  });
}

export async function getPendingCleanupAccountIds() {
  const pending = await readPendingCleanups();
  return pending.flatMap(getCleanupAccountIds);
}

export async function checkHasPendingWideCleanup(network: ApiNetwork) {
  const pending = await readPendingCleanups();
  return pending.some((cleanup) => (
    cleanup.scope === 'all' || (cleanup.scope === 'network' && cleanup.network === network)
  ));
}

async function runCleanups() {
  const pending = await readPendingCleanups();
  if (!pending.length) return [];

  const accounts = await fetchStoredAccounts();
  const failures: { cleanup: WalletCleanup; err: unknown }[] = [];

  for (const [index, cleanup] of pending.entries()) {
    if (!checkIsCleanupStale(cleanup, accounts)) {
      try {
        await runCleanup(cleanup, accounts);
      } catch (err) {
        failures.push({ cleanup, err });
      }
    }

    const remaining = [...failures.map((failure) => failure.cleanup), ...pending.slice(index + 1)];
    if (remaining.length) await storage.setItem(PENDING_CLEANUP_LIST_KEY, remaining);
    else await storage.removeItem(PENDING_CLEANUP_LIST_KEY);
  }

  return failures;
}

async function readPendingCleanups(): Promise<WalletCleanup[]> {
  const pending: unknown = await storage.getItem(PENDING_CLEANUP_LIST_KEY);
  return Array.isArray(pending) ? pending : [];
}

function omitCredentials(cleanup: WalletCleanup): WalletCleanup {
  if (cleanup.scope !== 'account' || !cleanup.account) return cleanup;

  const { mnemonicEncrypted: _legacySecret, ...account } = cleanup.account as ApiAccountAny & {
    mnemonicEncrypted?: string;
  };
  const byChain = mapValues(account.byChain, (wallet) => (
    wallet && 'authToken' in wallet ? omit(wallet, ['authToken']) : wallet
  ));

  return { ...cleanup, account: { ...account, byChain } };
}

function checkIsCleanupStale(cleanup: WalletCleanup, accounts: Record<string, ApiAccountAny>) {
  return getCleanupAccountIds(cleanup).some((accountId) => Object.hasOwn(accounts, accountId));
}

function getCleanupAccountIds(cleanup: WalletCleanup) {
  return cleanup.scope === 'account' ? [cleanup.accountId] : cleanup.accountIds;
}

async function runCleanup(cleanup: WalletCleanup, accounts: Record<string, ApiAccountAny>) {
  const { isDappSupported } = getEnvironment();

  if (cleanup.scope === 'all') {
    await Promise.all([
      (async () => {
        await removeAllPollingAccounts();
        await removeNftSyncSnapshots();
      })(),
      isDappSupported && removeAllDapps(),
      removeAddonStorage(),
      storage.removeItem('operations'),
      clearLongOperations(),
      tokenRepository.clear(),
      process.env.NO_EXTRA_FEATURES !== '1' ? resetAgentV2() : undefined,
    ]);
    await clearDnsCaches();
    return;
  }

  if (cleanup.scope === 'network') {
    const { network } = cleanup;
    await Promise.all([
      (async () => {
        await removeNetworkPollingAccounts(network);
        await removeNftSyncSnapshots(undefined, network);
      })(),
      isDappSupported && removeNetworkDapps(network),
      removeAddonStorage(network),
      removeOperations((operation) => parseAccountId(operation.accountId).network === network),
      removeLongOperations((operation) => parseAccountId(operation.accountId).network === network),
    ]);
    await clearDnsCaches();
    return;
  }

  const { accountId, account } = cleanup;
  await Promise.all([
    (async () => {
      await removePollingAccount(accountId);
      await removeNftSyncSnapshots(accountId);
    })(),
    isDappSupported && removeAccountDapps(accountId),
    removeOperations((operation) => operation.accountId === accountId),
    removeLongOperations((operation) => operation.accountId === accountId),
  ]);

  try {
    const { network } = parseAccountId(accountId);
    if (!Object.keys(accounts).some((id) => parseAccountId(id).network === network)) {
      await clearDnsCaches();
    }
  } catch (err) {
    logDebugError('removeAccount: check remaining accounts', err);
  }

  if (account) {
    await getApiAddon()?.onAccountRemoved?.(account, Object.values(accounts));
  }
}

function removeAddonStorage(network?: ApiNetwork) {
  const addon = getApiAddon();
  if (!addon?.storageKeys || (network && addon.storageNetwork && addon.storageNetwork !== network)) return undefined;
  return Promise.all(addon.storageKeys.map((key) => storage.removeItem(key)));
}

async function clearDnsCaches() {
  for (const chain of Object.values(chains)) {
    try {
      if (chain.dns) await chain.dns.clearCache();
    } catch (err) {
      logDebugError('clearDnsCaches', err);
    }
  }
}
