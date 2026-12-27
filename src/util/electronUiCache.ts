import { getGlobal, setGlobal } from '../global';

import type { ApiAccountAny, ApiActivity, ApiChain } from '../api/types';
import type { SimpleStorage } from '../enclave/types';
import type { Account, AccountType, AuthType } from '../global/types';

import { GLOBAL_STATE_CACHE_KEY, TOKEN_MIGRATION_JOURNAL_KEY } from '../config';
import { STATE_VERSION } from '../global/initialState';
import { updateAccount } from '../global/reducers/misc';
import { filterAccountsByNetwork } from '../global/selectors/accounts';
import { MASTER_KEY_STORAGE_KEY_PREFIX, SECRET_STORAGE_KEY_PREFIX } from '../enclave/config';
import { generateAccountTitle, parseAccountId } from './account';
import { getAccountChains, migrateAccountChains, migrateAccountTypes } from './accountChains';
import { getIsTxIdLocal, getPendingBalanceDeposit } from './activities';
import { areDeepEqual } from './areDeepEqual';
import { checkIsRecord } from './checkIsRecord';
import { writeWalletStorage } from './electronWalletStorage';
import { mapValues, omit, pick } from './iteratees';
import { logDebugError } from './logs';
import { checkHasWallet } from './storedWallet';

type Cache = Record<string, any>;

export const UI_CACHE_HANDOFF_KEY = 'uiCacheHandoff';
export const PENDING_REPAIR_KEY = 'pendingWalletRepair';
export const REFUSED_REPAIR_KEY = 'refusedWalletRepair';

const AUTH_TYPES: AuthType[] = ['passcode', 'biometric'];
const AGENT_RECORD_PREFIX = 'mytonwallet-agent-';
const NETWORK_CACHE_KEYS = ['tokenPriceHistory', 'tokenDetails'];
const NETWORK_ACCOUNT_CACHE_KEYS = ['balances', 'activities', 'stakingHistory'];
const FIRST_BY_CHAIN_SDK_VERSION = 20;
const FIRST_RECONCILABLE_SDK_VERSION = 22;

export function handOverUiCache() {
  return writeWalletStorage({
    set: {
      local: {
        [UI_CACHE_HANDOFF_KEY]: {
          origin: location.origin,
          cache: localStorage.getItem(GLOBAL_STATE_CACHE_KEY) ?? undefined,
          journal: localStorage.getItem(TOKEN_MIGRATION_JOURNAL_KEY) ?? undefined,
          agentRecords: Object.fromEntries(listAgentRecordKeys().map((key) => [key, localStorage.getItem(key)])),
        },
      },
    },
  });
}

export function checkCanTakeUiCache(cache: unknown): cache is string {
  return typeof cache === 'string' && readStateVersion(cache) <= STATE_VERSION;
}

export function checkCanReconcileUiCache(sdk: Record<string, unknown>) {
  return Number(sdk.stateVersion) >= FIRST_RECONCILABLE_SDK_VERSION || !checkHasWallet([], sdk);
}

export function checkCanRebuildLocalAccounts(sdk: Record<string, unknown>) {
  if (checkCanReconcileUiCache(sdk)) return true;

  const { accounts } = sdk;
  return Number(sdk.stateVersion) >= FIRST_BY_CHAIN_SDK_VERSION && checkIsRecord(accounts)
    && Object.keys(accounts).length > 0
    && Object.values(accounts).every((account) => checkIsRecord(account) && checkIsRecord(account.byChain));
}

export function takeUiCache(handoff: unknown) {
  if (!checkIsRecord(handoff) || handoff.origin === location.origin) return false;

  const { cache, journal, agentRecords } = handoff;
  if (!checkCanTakeUiCache(cache)) return true;

  try {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, cache);
  } catch (err) {
    logDebugError('Electron: the handed over UI cache did not fit, taking it without the network data', err);

    try {
      writeCache(omitNetworkData(JSON.parse(cache)));
    } catch (retryErr) {
      logDebugError('Electron: could not take the handed over UI cache', retryErr);
      return true;
    }
  }

  try {
    if (typeof journal === 'string') localStorage.setItem(TOKEN_MIGRATION_JOURNAL_KEY, journal);
    else localStorage.removeItem(TOKEN_MIGRATION_JOURNAL_KEY);
    if (checkIsRecord(agentRecords)) replaceAgentRecords(agentRecords);
  } catch (err) {
    logDebugError('Electron: could not take the handed over token journal and Agent records', err);
  }

  return false;
}

export function confirmRepairedAccounts(ids: string[]) {
  const json = localStorage.getItem(GLOBAL_STATE_CACHE_KEY);
  const cache = json && JSON.parse(json);
  let global = getGlobal();

  for (const id of ids) {
    const cached = cache?.accounts?.byId?.[id];
    if (cached) delete cached.isRecoveryRequired;

    if (global.accounts?.byId[id]?.isRecoveryRequired) {
      global = updateAccount(global, id, { isRecoveryRequired: undefined });
    }
  }

  if (cache) writeCache(cache);
  setGlobal(global);
}

export function reconcileUiCache(
  storedAccounts: unknown, storedCurrentAccountId: unknown, enclaveKeys: string[], isCacheBehind = false,
  repair?: Pick<NonNullable<SimpleStorage['pendingRepair']>, 'keys' | 'refusedKeys'>,
) {
  const accounts = selectWalletAccounts(storedAccounts);
  const authTypes = AUTH_TYPES.filter((type) => enclaveKeys.includes(`${MASTER_KEY_STORAGE_KEY_PREFIX}${type}`));
  const currentAccountId = typeof storedCurrentAccountId === 'string' ? storedCurrentAccountId : undefined;
  const idsWithoutSecret = Object.keys(accounts).filter((id) => checkIsMissingSecret(id, accounts[id], enclaveKeys));

  const pendingIds = Object.keys(accounts).filter((id) => (
    getAccountType(accounts[id]) === 'mnemonic' && repair?.keys.has(`${SECRET_STORAGE_KEY_PREFIX}${id}`)
  ));
  const shouldLock = pendingIds.some((id) => !repair!.refusedKeys.has(`${SECRET_STORAGE_KEY_PREFIX}${id}`));
  const json = localStorage.getItem(GLOBAL_STATE_CACHE_KEY);
  if (!json) {
    const listedAccounts = omit(accounts, idsWithoutSecret);
    if (Object.keys(listedAccounts).length) {
      const cache = buildCache(listedAccounts, currentAccountId, authTypes);
      for (const id of pendingIds) {
        if (cache.accounts.byId[id]) cache.accounts.byId[id].isRecoveryRequired = true;
      }
      writeCache(cache);
    }
    return true;
  }

  let cache: unknown;
  try {
    cache = JSON.parse(json);
  } catch {
    return false;
  }

  if (!checkIsRecord(cache)) return false;

  const reconciled = reconcileCache(
    cache, accounts, idsWithoutSecret, currentAccountId, authTypes, isCacheBehind, pendingIds, shouldLock,
  );
  if (!reconciled) return true;

  try {
    writeCache(reconciled);
  } catch (err) {
    logDebugError('Electron: the reconciled UI cache did not fit, saving it without the network data', err);
    writeCache(omitNetworkData(reconciled));
  }

  return true;
}

function reconcileCache(
  cache: Cache,
  fileAccounts: Record<string, ApiAccountAny>,
  idsWithoutSecret: string[],
  currentAccountId: string | undefined,
  authTypes: AuthType[],
  isCacheBehind: boolean,
  pendingIds: string[],
  shouldLock: boolean,
): Cache | undefined {
  const byId: Record<string, Account> = checkIsRecord(cache.accounts?.byId) ? cache.accounts.byId : {};
  if (cache.stateVersion <= 36) migrateAccountTypes(byId);
  if (cache.stateVersion <= 45) migrateAccountChains(byId);

  const unlistedViewIds = Object.keys(fileAccounts).filter((id) => (
    fileAccounts[id].type === 'view' && !checkMatchesAccount(byId[id], fileAccounts[id])
  ));
  const newIdsWithoutSecret = idsWithoutSecret.filter((id) => !checkIsSameWallet(byId[id], fileAccounts[id]));
  const accounts: Record<string, ApiAccountAny> = omit(
    fileAccounts, isCacheBehind ? newIdsWithoutSecret : [...newIdsWithoutSecret, ...unlistedViewIds],
  );
  const removedIds = Object.keys(byId).filter((id) => (
    !Object.hasOwn(fileAccounts, id) || unlistedViewIds.includes(id) || !checkIsSameWallet(byId[id], fileAccounts[id])
  ));
  const changedIds = Object.keys(accounts).filter((id) => {
    const cached = byId[id];
    if (!checkMatchesAccount(cached, accounts[id])) return true;

    return Object.entries(getAccountChains(accounts[id])).some(([chain, wallet]) => (
      !areDeepEqual(cached.byChain[chain as ApiChain]?.mfa, wallet.mfa)
    ));
  });
  const changedSecretIds = Object.keys(accounts).filter((id) => (
    (pendingIds.includes(id) || idsWithoutSecret.includes(id))
    && (!byId[id]?.isRecoveryRequired || removedIds.includes(id))
  ));
  const cachedAuthTypes: AuthType[] = Array.isArray(cache.authTypes) ? cache.authTypes : [];
  const isAuthChanged = cachedAuthTypes.length !== authTypes.length
    || !authTypes.every((type) => cachedAuthTypes.includes(type));
  const hasNewSelection = currentAccountId !== undefined && currentAccountId !== cache.currentAccountId
    && Object.hasOwn(accounts, currentAccountId);

  const isLockChanged = shouldLock && !cache.isManualLockActive;

  if (!removedIds.length && !changedIds.length && !changedSecretIds.length && !isAuthChanged && !hasNewSelection
    && !isLockChanged) {
    return undefined;
  }

  const keptById: Record<string, Account> = omit(byId, removedIds);
  const nextById = { ...keptById };
  for (const id of changedIds) {
    nextById[id] = buildAccount(id, accounts[id], keptById[id], nextById);
  }

  for (const id of changedSecretIds) {
    nextById[id] = { ...nextById[id], isRecoveryRequired: true };
  }

  const next: Cache = { ...cache, accounts: { ...cache.accounts, byId: nextById } };

  if (removedIds.length || changedIds.length) {
    const addedIds = changedIds.filter((id) => !keptById[id]);
    next.byAccountId = {
      ...omit(cache.byAccountId ?? {}, removedIds),
      ...Object.fromEntries(addedIds.map((id) => [id, buildAccountState(accounts[id])])),
    };
  }

  if (removedIds.length && checkIsRecord(cache.settings)) {
    const settings: Cache = cache.settings;
    next.settings = {
      ...settings,
      ...(settings.byAccountId && { byAccountId: omit(settings.byAccountId, removedIds) }),
      ...(Array.isArray(settings.orderedAccountIds) && {
        orderedAccountIds: settings.orderedAccountIds.filter((id: string) => !removedIds.includes(id)),
      }),
    };
  }

  if (removedIds.length && checkIsRecord(cache.portfolio?.pnlChangeByAccountId)) {
    next.portfolio = {
      ...cache.portfolio,
      pnlChangeByAccountId: omit(cache.portfolio.pnlChangeByAccountId, removedIds),
    };
  }

  const hadPassword = cachedAuthTypes.length > 0 || Object.values(keptById).some(({ type }) => type === 'mnemonic');
  if (!hadPassword && checkNeedsLock(authTypes, accounts) && Object.keys(nextById).length) {
    next.isManualLockActive = true;
    next.settings = { ...next.settings, isAppLockEnabled: true };
  }

  if (isLockChanged) next.isManualLockActive = true;

  if (hasNewSelection || !Object.hasOwn(nextById, cache.currentAccountId)) {
    next.currentAccountId = selectCurrentAccountId(nextById, currentAccountId);

    if (next.currentAccountId) {
      const isTestnet = parseAccountId(next.currentAccountId).network === 'testnet';
      if (isTestnet !== Boolean(next.settings?.isTestnet)) next.settings = { ...next.settings, isTestnet };
    }
  }

  if (isAuthChanged) {
    next.authTypes = [...cachedAuthTypes.filter((type) => authTypes.includes(type)),
      ...authTypes.filter((type) => !cachedAuthTypes.includes(type))];
  }

  return next;
}

function buildCache(
  accounts: Record<string, ApiAccountAny>, currentAccountId: string | undefined, authTypes: AuthType[],
) {
  const byId: Record<string, Account> = {};
  for (const [id, account] of Object.entries(accounts)) {
    byId[id] = buildAccount(id, account, undefined, byId);
  }

  const selectedId = selectCurrentAccountId(byId, currentAccountId);
  const isLocked = checkNeedsLock(authTypes, accounts);

  return {
    stateVersion: STATE_VERSION,
    currentAccountId: selectedId,
    accounts: { byId },
    byAccountId: Object.fromEntries(Object.keys(byId).map((id) => [id, buildAccountState(accounts[id])])),
    authTypes,
    isManualLockActive: isLocked,
    settings: {
      isAppLockEnabled: isLocked,
      isTestnet: parseAccountId(selectedId).network === 'testnet',
    },
  };
}

function buildAccount(
  id: string, account: ApiAccountAny, cached: Account | undefined, accounts: Record<string, Account>,
): Account {
  const type = getAccountType(account);
  const byChain = Object.fromEntries(Object.entries(getAccountChains(account)).map(([chain, accountChain]) => {
    const cachedChain = cached?.type === type ? cached.byChain[chain as ApiChain] : undefined;

    return [chain, cachedChain ? { ...cachedChain, mfa: accountChain.mfa } : accountChain];
  }));

  if (cached?.type === type) return { ...cached, byChain };

  const { network } = parseAccountId(id);
  const networkAccounts = filterAccountsByNetwork(network, accounts)!;

  return {
    title: generateAccountTitle({ accounts: networkAccounts, accountType: type, network }),
    type,
    byChain,
  };
}

function buildAccountState(account: ApiAccountAny) {
  return getAccountType(account) === 'mnemonic' ? { isBackupRequired: true } : {};
}

function checkIsSameWallet(cached: Account, account: ApiAccountAny) {
  if (!cached?.byChain || cached.type !== getAccountType(account)) return false;

  const shared = (Object.keys(cached.byChain) as ApiChain[]).filter((chain) => account.byChain[chain]);
  return shared.length > 0 && shared.every((chain) => (
    cached.byChain[chain]?.address === account.byChain[chain]!.address
  ));
}

function checkMatchesAccount(cached: Account | undefined, account: ApiAccountAny) {
  if (!checkIsRecord(cached) || !checkIsRecord(cached.byChain) || cached.type !== getAccountType(account)) return false;

  const chains = Object.keys(account.byChain);

  return chains.length === Object.keys(cached.byChain).length && chains.every((chain) => (
    cached.byChain[chain as ApiChain]?.address === account.byChain[chain as ApiChain]!.address
  ));
}

function checkNeedsLock(authTypes: AuthType[], accounts: Record<string, ApiAccountAny>) {
  return authTypes.length > 0 || Object.values(accounts).some((account) => 'mnemonicEncrypted' in account);
}

function checkIsMissingSecret(id: string, account: ApiAccountAny, enclaveKeys: string[]) {
  return getAccountType(account) === 'mnemonic'
    && !enclaveKeys.includes(`${SECRET_STORAGE_KEY_PREFIX}${id}`)
    && !('mnemonicEncrypted' in account);
}

function getAccountType(account: ApiAccountAny): AccountType {
  return account.type === 'ledger' ? 'hardware' : account.type === 'view' ? 'view' : 'mnemonic';
}

function selectWalletAccounts(storedAccounts: unknown): Record<string, ApiAccountAny> {
  if (!checkIsRecord(storedAccounts)) return {};

  return Object.fromEntries(Object.entries(storedAccounts).filter(([, account]) => (
    checkIsRecord(account) && checkIsRecord(account.byChain)
  ))) as Record<string, ApiAccountAny>;
}

function selectCurrentAccountId(byId: Record<string, Account>, currentAccountId?: string) {
  return currentAccountId && Object.hasOwn(byId, currentAccountId) ? currentAccountId : Object.keys(byId)[0];
}

function replaceAgentRecords(records: Record<string, unknown>) {
  for (const key of listAgentRecordKeys()) {
    if (typeof records[key] !== 'string') localStorage.removeItem(key);
  }

  for (const [key, value] of Object.entries(records)) {
    if (key.startsWith(AGENT_RECORD_PREFIX) && typeof value === 'string') localStorage.setItem(key, value);
  }
}

function listAgentRecordKeys() {
  return Object.keys(localStorage).filter((key) => key.startsWith(AGENT_RECORD_PREFIX));
}

function readStateVersion(json: string) {
  try {
    return Number(JSON.parse(json).stateVersion);
  } catch {
    return Number.NaN;
  }
}

function writeCache(cache: Cache) {
  localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(cache));
}

function omitNetworkData(cache: Cache): Cache {
  const { byAccountId } = cache;

  return {
    ...omit(cache, NETWORK_CACHE_KEYS),
    ...(checkIsRecord(byAccountId) && { byAccountId: mapValues(byAccountId, omitAccountNetworkData) }),
  };
}

function omitAccountNetworkData(state: unknown) {
  if (!checkIsRecord(state)) return state;

  const byId: Record<string, ApiActivity> = checkIsRecord(state.activities) && checkIsRecord(state.activities.byId)
    ? state.activities.byId as Record<string, ApiActivity>
    : {};
  const waitingIds = Object.keys(byId).filter((id) => getPendingBalanceDeposit(byId[id]));

  return {
    ...omit(state, NETWORK_ACCOUNT_CACHE_KEYS),
    ...(waitingIds.length > 0 && {
      activities: { byId: pick(byId, waitingIds), localActivityIds: waitingIds.filter(getIsTxIdLocal) },
    }),
  };
}
