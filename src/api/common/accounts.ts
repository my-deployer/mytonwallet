import type { StorageKey } from '../storages/types';
import type {
  ApiAccountAny,
  ApiAccountWithChain,
  ApiAccountWithMnemonic,
  ApiChain,
  ApiNetwork,
  ApiWalletByChain,
} from '../types';

import { buildAccountId, parseAccountId } from '../../util/account';
import { findChainConfig } from '../../util/chain';
import { storage } from '../storages';
import { createStorageTaskQueue } from './storageTaskQueue';

const MIN_ACCOUNT_NUMBER = 0;

// Serializes all read-modify-write operations on the same `StorageKey` to prevent
// concurrent writes from restoring deleted accounts (e.g. polling races with removal)
const storageWriteQueues = new Map<StorageKey, ReturnType<typeof createStorageTaskQueue>>();

export let loginResolve: AnyFunction;
const loginPromise = new Promise<void>((resolve) => {
  loginResolve = resolve;
});

function getWriteQueue(key: StorageKey) {
  let queue = storageWriteQueues.get(key);
  if (!queue) {
    queue = createStorageTaskQueue();
    storageWriteQueues.set(key, queue);
  }
  return queue;
}

export async function getAccountIds(): Promise<string[]> {
  return Object.keys(await storage.getItem('accounts') || {});
}

export async function getAccountWithMnemonic() {
  const byId = await fetchStoredAccounts();

  return Object.entries(byId)
    .find(([, { type }]) => type !== 'ledger' && type !== 'view') as [string, ApiAccountWithMnemonic] | undefined;
}

export async function getNewAccountId(network: ApiNetwork, reservedAccountIds: string[]) {
  const ids = [...await getAccountIds(), ...reservedAccountIds].map((accountId) => parseAccountId(accountId).id);
  const id = ids.length === 0 ? MIN_ACCOUNT_NUMBER : Math.max(...ids) + 1;
  return buildAccountId({ id, network });
}

export async function fetchStoredAddress(accountId: string, chain: ApiChain): Promise<string> {
  return (await fetchStoredChainAccount(accountId, chain)).byChain[chain].address;
}

export async function fetchStoredWallet<T extends ApiChain>(accountId: string, chain: T) {
  return (await fetchStoredChainAccount(accountId, chain)).byChain[chain] as ApiWalletByChain[T];
}

export function fetchMaybeStoredAccount<T extends ApiAccountAny>(accountId: string): Promise<T | undefined> {
  return getAccountValue(accountId, 'accounts');
}

export async function fetchStoredAccount<T extends ApiAccountAny>(accountId: string): Promise<T> {
  const account = await fetchMaybeStoredAccount<T>(accountId);
  if (account) return account;
  throw new Error(`Account ${accountId} doesn't exist`);
}

/** The wallet of the chain when the account is a Ledger one, whose device signs instead of a stored key */
export async function fetchMaybeLedgerWallet<T extends ApiChain>(accountId: string, chain: T) {
  const account = await fetchMaybeStoredAccount(accountId);
  return account?.type === 'ledger' ? account.byChain[chain] as ApiWalletByChain[T] | undefined : undefined;
}

export async function fetchStoredChainAccount<T extends ApiChain>(accountId: string, chain: T) {
  const account = await fetchStoredAccount(accountId);
  if (account.byChain[chain]) return account as ApiAccountWithChain<T>;
  throw new Error(`${chain} wallet missing in account ${accountId}`);
}

export async function getAccountIdByAddress<T extends ApiChain>(address: string, chain: T) {
  const accounts = await fetchStoredAccounts();
  const found = Object.entries(accounts).find((e) => e[1].byChain[chain]?.address === address && e[1].type !== 'view');
  if (!found) {
    throw new Error(`${chain} account missing by address ${address}`);
  }
  return found[0];
}

export async function fetchStoredAccounts(): Promise<Record<string, ApiAccountAny>> {
  return (await storage.getItem('accounts')) ?? {};
}

export function updateStoredAccount<T extends ApiAccountAny>(accountId: string, partial: Partial<T>) {
  return mutateStoredAccount(accountId, (account) => ({ ...account, ...partial }));
}

export function updateStoredWallet<T extends ApiChain>(
  accountId: string,
  chain: T,
  partial: Partial<ApiWalletByChain[T]>,
) {
  return mutateStoredAccount(accountId, (account) => {
    if (!account.byChain[chain]) throw new Error(`${chain} wallet missing in account ${accountId}`);

    return {
      ...account,
      byChain: {
        ...account.byChain,
        [chain]: { ...account.byChain[chain], ...partial },
      },
    };
  });
}

/**
 * The read and the write of the account go in one step of the `accounts` write queue. So an update never brings back
 * a removed account.
 */
function mutateStoredAccount(accountId: string, mutate: (account: ApiAccountAny) => ApiAccountAny) {
  return getWriteQueue('accounts').run(async () => {
    await storage.mutateItem!('accounts', (accounts: Record<string, ApiAccountAny> | undefined) => {
      const account = accounts?.[accountId];
      if (!account) throw new Error(`Account ${accountId} doesn't exist`);

      return { ...accounts, [accountId]: mutate(account) };
    });
  });
}

export async function getAccountValue(accountId: string, key: StorageKey) {
  return (await storage.getItem(key))?.[accountId];
}

export function removeAllAccounts() {
  return getWriteQueue('accounts').run(() => storage.removeItem('accounts'));
}

export async function removeAccountValue(accountId: string, key: StorageKey) {
  return getWriteQueue(key).run(async () => {
    await storage.mutateItem!(key, (data) => {
      if (!data) return data;

      const { [accountId]: _removed, ...restData } = data;
      return restData;
    });
  });
}

export async function setAccountValue(accountId: string, key: StorageKey, value: any) {
  return getWriteQueue(key).run(async () => {
    await storage.mutateItem!(key, (data) => ({ ...data, [accountId]: value }));
  });
}

export async function removeNetworkAccountsValue(network: string, key: StorageKey) {
  return getWriteQueue(key).run(async () => {
    await storage.mutateItem!(key, (data) => {
      if (!data) return data;

      const nextData = { ...data };

      for (const accountId of Object.keys(nextData)) {
        if (parseAccountId(accountId).network === network) {
          delete nextData[accountId];
        }
      }

      return nextData;
    });
  });
}

export async function getCurrentNetwork() {
  const accountId = await getCurrentAccountId();
  if (!accountId) return undefined;
  return parseAccountId(accountId).network;
}

export async function getCurrentAccountIdOrFail() {
  const accountId = await getCurrentAccountId();
  if (!accountId) {
    throw new Error('The user is not authorized in the wallet');
  }
  return accountId;
}

export function getCurrentAccountId(): Promise<string | undefined> {
  return storage.getItem('currentAccountId');
}

export function waitLogin() {
  return loginPromise;
}

export function doesAccountHaveChain<T extends ApiChain>(
  account: ApiAccountAny,
  chain: T,
): account is ApiAccountWithChain<T> {
  return !!account.byChain[chain];
}

// The chains of one standard share a wallet, and an account created before a chain was added to the app
// has no entry for that chain
export function getAccountChainWallet<T extends ApiChain>(
  account: ApiAccountAny,
  chain: T,
): ApiWalletByChain[T] | undefined {
  const standardChain = findChainConfig(chain)?.chainStandard;

  return (account.byChain[chain] ?? (standardChain && account.byChain[standardChain])) as
    ApiWalletByChain[T] | undefined;
}
