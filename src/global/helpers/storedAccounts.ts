import type { ApiChain } from '../../api/types';
import type { Account, AccountType, GlobalState } from '../types';

import { parseAccountId } from '../../util/account';
import { getIndexedDbLossEvidence, recordAccountListLoss } from '../../util/indexedDbLoss';
import isEmptyObject from '../../util/isEmptyObject';
import { omit, pickTruthy } from '../../util/iteratees';
import { logDebugError } from '../../util/logs';
import { withTimeout } from '../../util/schedulers';
import { callApi } from '../../api';
import { enclave } from '../../enclave';
import { getGlobal, setGlobal } from '../index';
import {
  createAccount, omitAccounts, updateAccount, updateAccountState, updateCurrentAccountId, updateSettings,
} from '../reducers';
import { selectAccount, selectHasAuth, selectOrderedAccountsMemoized } from '../selectors';

// An Enclave that does not answer must not hold the start of the app
const ENCLAVE_WAIT_MS = 3000;

interface StoredWallet {
  type: AccountType;
  byChain: Account['byChain'];
}

/**
 * The UI cache is saved later than the SDK storage. An app closed right after a removal starts with an account that the
 * SDK no longer has, or that shares its ID with an account added since. The SDK signs with the keys of its own account,
 * so the UI follows the SDK.
 *
 * An account can also be missing because the storage was lost. The cache is then the only trace of it, so it stays when
 * the SDK has none of the cached accounts, when a loss was recorded, or when the Enclave still keeps its secret.
 *
 * Returns whether another account has become the current one.
 */
export async function reconcileStoredAccounts(secretSettlement: Promise<void>) {
  const cachedById = getPermanentAccounts(getGlobal());
  const cachedIds = Object.keys(cachedById);
  if (!cachedIds.length) return false;

  const stored = await callApi('fetchStoredAccountIds');
  if (!stored) return false;

  const missingIds = cachedIds.filter((id) => !stored.accountIds.includes(id));
  if (missingIds.length) {
    logDebugError('reconcileStoredAccounts: accounts are missing from the SDK storage', missingIds);
  }
  if (missingIds.length === cachedIds.length) {
    recordAccountListLoss();
    return false;
  }

  const [removedIds, walletById] = await Promise.all([
    getIndexedDbLossEvidence() ? [] : filterRemovedIds(missingIds, cachedById, secretSettlement),
    fetchStoredWallets(cachedIds.filter((id) => !missingIds.includes(id)), stored.withoutSecretIds),
  ]);
  const lockedOutIds = await filterIdsWithoutSecret(Object.keys(walletById).filter((id) => (
    walletById[id].type === 'mnemonic' && checkIsOtherWallet(cachedById[id], walletById[id])
  )));

  const global = getGlobal();
  const currentById = getPermanentAccounts(global);
  // An account changed during the requests is newer than their answers
  const unchangedIds = cachedIds.filter((id) => currentById[id] && !checkIsOutdated(currentById[id], cachedById[id]));
  const staleIds = removedIds.filter((id) => unchangedIds.includes(id));
  const presentIds = unchangedIds.filter((id) => walletById[id]);
  const reusedIds = presentIds.filter((id) => checkIsOtherWallet(currentById[id], walletById[id]));
  const outdatedIds = presentIds.filter((id) => (
    !reusedIds.includes(id) && checkIsOutdated(currentById[id], walletById[id])
  ));
  if (!staleIds.length && !reusedIds.length && !outdatedIds.length) return false;

  logDebugError('reconcileStoredAccounts: follow the SDK storage', { staleIds, reusedIds, outdatedIds });

  let nextGlobal = omitAccounts(global, [...staleIds, ...reusedIds]);
  for (const id of reusedIds) {
    nextGlobal = addStoredWallet(nextGlobal, id, walletById[id], lockedOutIds.includes(id));
  }
  for (const id of outdatedIds) {
    const { type, byChain } = currentById[id];
    const outdatedChains = getOutdatedChains(byChain, walletById[id].byChain);
    nextGlobal = updateAccount(nextGlobal, id, {
      type: checkHasSameSigner(type, walletById[id].type) ? type : walletById[id].type,
      byChain: { ...omit(byChain, outdatedChains), ...pickTruthy(walletById[id].byChain, outdatedChains) },
    });
  }
  if (global.currentAccountId) nextGlobal = restoreCurrentAccount(nextGlobal, global.currentAccountId);
  setGlobal(nextGlobal);

  return nextGlobal.currentAccountId !== global.currentAccountId;
}

/** Drops what the UI still keeps under the IDs that the SDK has just given to new accounts */
export function omitReusedAccounts(global: GlobalState, accountIds: string[]) {
  const { currentAccountId } = global;
  global = omitAccounts(global, accountIds);

  return currentAccountId ? restoreCurrentAccount(global, currentAccountId) : global;
}

function getPermanentAccounts(global: GlobalState): Record<string, Account> {
  const { accounts, currentTemporaryViewAccountId } = global;
  const byId = accounts?.byId ?? {};

  return currentTemporaryViewAccountId ? omit(byId, [currentTemporaryViewAccountId]) : byId;
}

async function filterRemovedIds(
  ids: string[], accountsById: Record<string, Account>, secretSettlement: Promise<void>,
) {
  const mnemonicIds = ids.filter((id) => accountsById[id].type === 'mnemonic');
  if (!mnemonicIds.length) return ids;

  // A removal that was cut short still has its secret until then
  await withTimeout(secretSettlement, ENCLAVE_WAIT_MS, undefined);
  const removedMnemonicIds = await filterIdsWithoutSecret(mnemonicIds);

  return ids.filter((id) => !mnemonicIds.includes(id) || removedMnemonicIds.includes(id));
}

async function filterIdsWithoutSecret(ids: string[]) {
  const hasSecret = await Promise.all(ids.map(checkHasSecret));
  return ids.filter((_, index) => hasSecret[index] === false);
}

async function fetchStoredWallets(ids: string[], withoutSecretIds: string[]) {
  const entries = await Promise.all(ids.map(async (id) => {
    const summary = await callApi('fetchStoredAccountSummary', id);
    if (!summary || isEmptyObject(summary.byChain)) return undefined;

    const { byChain } = summary;
    const type: AccountType = !withoutSecretIds.includes(id) ? 'mnemonic'
      : Object.values(byChain).some(({ ledgerIndex }) => ledgerIndex !== undefined) ? 'hardware' : 'view';

    return [id, { type, byChain }] as const;
  }));

  return Object.fromEntries(entries.filter(Boolean)) as Record<string, StoredWallet>;
}

/** Returns `undefined` when the Enclave cannot tell */
function checkHasSecret(accountId: string) {
  const check = enclave.getSecretFingerprint(accountId).then(Boolean).catch((err) => {
    logDebugError('checkHasSecret', err);
    return undefined;
  });

  return withTimeout(check, ENCLAVE_WAIT_MS, undefined);
}

/** One wallet can change its address in a chain, so only a wallet that shares no address at all is another one */
function checkIsOtherWallet(cached: Account, stored: StoredWallet) {
  const chainCount = Object.keys(cached.byChain).length;
  return chainCount > 0 && getOutdatedChains(cached.byChain, stored.byChain).length === chainCount;
}

function checkIsOutdated(cached: Account, stored: StoredWallet) {
  return !checkHasSameSigner(cached.type, stored.type)
    || getOutdatedChains(cached.byChain, stored.byChain).length > 0;
}

/** The SDK does not tell an old Ledger account from a view one reliably, but it always knows a mnemonic one */
function checkHasSameSigner(first: AccountType, second: AccountType) {
  return (first === 'mnemonic') === (second === 'mnemonic');
}

function getOutdatedChains(cached: Account['byChain'], stored: Account['byChain']) {
  return (Object.keys(cached) as ApiChain[]).filter((chain) => cached[chain]!.address !== stored[chain]?.address);
}

function addStoredWallet(
  global: GlobalState, accountId: string, { type, byChain }: StoredWallet, isWithoutSecret: boolean,
) {
  // Accounts from before the Enclave keep their secret in the SDK storage
  const isRecoveryRequired = isWithoutSecret && selectHasAuth(global);

  global = createAccount({
    global,
    accountId,
    type,
    byChain,
    partial: isRecoveryRequired ? { isRecoveryRequired } : undefined,
    network: parseAccountId(accountId).network,
  });

  return type === 'mnemonic' ? updateAccountState(global, accountId, { isBackupRequired: true }) : global;
}

function restoreCurrentAccount(global: GlobalState, prevAccountId: string) {
  if (global.currentAccountId) return global;
  if (selectAccount(global, prevAccountId)) return updateCurrentAccountId(global, prevAccountId);

  const { network } = parseAccountId(prevAccountId);
  const accountIds = selectOrderedAccountsMemoized(global.settings.orderedAccountIds, getPermanentAccounts(global))
    .map(([id]) => id);
  const nextAccountId = accountIds.find((id) => parseAccountId(id).network === network) ?? accountIds[0];
  if (!nextAccountId) return global;

  return updateSettings(updateCurrentAccountId(global, nextAccountId), {
    isTestnet: parseAccountId(nextAccountId).network === 'testnet',
  });
}
