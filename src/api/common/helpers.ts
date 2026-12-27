import type { StoredDappsState } from '../dappProtocols/storage';
import type { ApiDbSseConnection } from '../db';
import type { StorageKey } from '../storages/types';
import type {
  ApiActivity,
  ApiLocalTransactionParams,
  ApiTonWallet,
  ApiTransactionActivity,
  OnApiUpdate,
} from '../types';

import { IS_AIR_APP, IS_EXTENSION, IS_GRAMWALLET, MAIN_ACCOUNT_ID } from '../../config';
import { parseAccountId } from '../../util/account';
import { buildLocalTxId } from '../../util/activities';
import { areDeepEqual } from '../../util/areDeepEqual';
import { logDebugError } from '../../util/logs';
import { getEnvironment } from '../environment';
import * as migrations from '../migrations';
import { runStorageMigration } from '../migrations/runStorageMigration';
import { storage } from '../storages';
import airStorage from '../storages/airStorage';
import idbStorage from '../storages/idb';
import {
  checkHasScamLink,
  checkHasTelegramBotMention,
  getKnownAddresses,
  getScamMarkers,
} from './addresses';
import { purgeCoreTwins } from './coreTwins';
import { actualStateVersion, LAST_STATE_VERSION_WITHOUT_SECRETS } from './stateVersion';
import { hexToBytes } from './utils';

export function buildLocalTransaction(
  params: ApiLocalTransactionParams,
  normalizedAddress: string,
  subId: number,
): ApiTransactionActivity {
  const id = buildLocalTxId(params.id, subId);

  return updateActivityMetadata({
    // Local transactions are trusted pending
    status: 'pendingTrusted',
    kind: 'transaction',
    timestamp: Date.now(),
    isIncoming: false,
    normalizedAddress,
    ...params,
    amount: -params.amount,
    id,
  });
}

export function updateActivityMetadata<T extends ApiActivity>(activity: T): T {
  if (activity.kind !== 'transaction') {
    return activity;
  }

  const {
    normalizedAddress, comment, isIncoming, type, nft, status, isScam,
  } = activity;
  let { metadata = {} } = activity;
  const knownAddresses = getKnownAddresses();
  const hasScamMarkers = comment ? getScamMarkers().some((sm) => sm.test(comment)) : false;
  const isBounced = type === 'bounced';
  const isNft = Boolean(nft);
  const shouldCheckComment = !hasScamMarkers && comment && (isIncoming || isBounced)
    && (isNft || comment.toLowerCase().includes('claim') || isBounced || status === 'failed');
  const hasScamInComment = shouldCheckComment
    ? (checkHasScamLink(comment) || checkHasTelegramBotMention(comment))
    : false;

  if (normalizedAddress in knownAddresses) {
    metadata = { ...metadata, ...knownAddresses[normalizedAddress] };
  }

  if (hasScamMarkers || hasScamInComment || isScam) {
    metadata.isScam = true;
  }

  return { ...activity, metadata };
}

let currentOnUpdate: OnApiUpdate | undefined;

/**
 * The one writer of the storage version. Classic keeps a copy in its cache to decide on the password at start without
 * waiting for the SDK, so every write is reported; the native apps read the storage itself
 */
export async function setStateVersion(version: number) {
  await storage.setItem('stateVersion', version);
  currentOnUpdate?.({ type: 'updateStateVersion', stateVersion: version });
}

export function connectUpdater(onUpdate: OnApiUpdate) {
  currentOnUpdate = onUpdate;
}

export function disconnectUpdater() {
  currentOnUpdate = undefined;
}

export function isUpdaterAlive(onUpdate: OnApiUpdate) {
  return currentOnUpdate === onUpdate;
}

export async function tryMigrateStorage(onUpdate: OnApiUpdate, accountIds?: string[]) {
  try {
    await runStorageMigration(async () => {
      await migrateStorage(onUpdate, accountIds);
      await purgeCoreTwins(onUpdate);
    });

    // A storage with nothing to migrate writes no version, and the copy Classic keeps may be missing or behind
    const stateVersion = Number(await storage.getItem('stateVersion'));
    if (stateVersion) {
      onUpdate({ type: 'updateStateVersion', stateVersion });
    }
  } catch (err) {
    logDebugError('Migration error', err);
    onUpdate?.({
      type: 'showError',
      error: 'Migration error',
    });
    if (IS_EXTENSION && IS_GRAMWALLET) {
      throw err;
    }
  }
}

export async function migrateStorage(onUpdate: OnApiUpdate, accountIds?: string[]) {
  let version = Number(await storage.getItem('stateVersion', true));
  const hasLegacyCoreStorage = IS_EXTENSION && IS_GRAMWALLET
    && await migrations.legacyCore.hasLegacyCoreStorage();
  const hasConvertedLegacyCoreAccounts = hasLegacyCoreStorage
    && await storage.getItem('legacyCoreAccountsConverted') === true;
  const isVersionedLegacyCoreStorage = hasLegacyCoreStorage && !hasConvertedLegacyCoreAccounts
    && version > 0 && version <= actualStateVersion;
  if (isVersionedLegacyCoreStorage) {
    await migrations.legacyCore.classifyVersionedLegacyCoreStorage();
  }
  const shouldCheckLegacyCore = hasLegacyCoreStorage
    && !isVersionedLegacyCoreStorage
    && (hasConvertedLegacyCoreAccounts || !version || version === actualStateVersion);

  if (version === actualStateVersion && !shouldCheckLegacyCore) {
    return;
  }

  // Legacy TON storage-migration utilities. They are imported here rather than at the top because `chains/ton`
  // imports this module back. The flag is read inline so that a `NO_TON` build (which has no legacy TON
  // storage to migrate) drops the import.
  const ton = (process.env.NO_TON !== '1'
    ? await import('../chains/ton')
    : undefined) as typeof import('../chains/ton');
  const { toBase64Address } = (process.env.NO_TON !== '1'
    ? await import('../chains/ton/util/tonCore')
    : {}) as typeof import('../chains/ton/util/tonCore');

  if (shouldCheckLegacyCore) {
    await migrations.legacyCore.startLegacyCoreMigration(onUpdate);
    if (version === actualStateVersion) return;
    // The converted accounts may still need the migrations that take the secrets
    version ||= LAST_STATE_VERSION_WITHOUT_SECRETS;
  }

  if (IS_AIR_APP && !version) {
    if (await storage.getItem('accounts' as StorageKey, true)) {
      // Fix broken version
      version = 10;
    } else {
      // Prepare for migration to secure storage
      const idbVersion = await idbStorage.getItem('stateVersion');
      if (idbVersion) {
        version = Number(idbVersion);
      }
    }
  }

  // Migration to chrome.storage
  if (IS_EXTENSION && !version && !(await storage.getItem('addresses' as StorageKey))) {
    version = await idbStorage.getItem('stateVersion');

    if (version) {
      // Switching from IndexedDB to `chrome.storage.local`
      const idbData = await idbStorage.getAll!();
      await storage.setMany!(idbData);
    }
  }

  // A new storage has nothing to migrate but what needs the secrets, which finishes at once without accounts
  version ||= LAST_STATE_VERSION_WITHOUT_SECRETS;

  // First version (v1)
  if (!version) {
    // Support multi-accounts
    const mnemonicEncrypted = await storage.getItem('mnemonicEncrypted' as StorageKey);
    if (mnemonicEncrypted) {
      await storage.setItem(
        'mnemonicsEncrypted' as StorageKey,
        JSON.stringify({
          [MAIN_ACCOUNT_ID]: mnemonicEncrypted,
        }),
      );
      await storage.removeItem('mnemonicEncrypted' as StorageKey);
    }

    // Change accountId format ('0' -> '0-ton', '1-ton-mainnet' -> '1-ton')
    if (!mnemonicEncrypted) {
      for (const field of ['mnemonicsEncrypted', 'addresses', 'publicKeys'] as unknown as StorageKey[]) {
        const raw = await storage.getItem(field);
        if (!raw) continue;

        const oldItem = JSON.parse(raw);

        const newItem = Object.entries(oldItem).reduce((prevValue, [accountId, data]) => {
          const [id, chain = 'ton'] = accountId.split('-');
          const internalAccountId = [id, chain].join('-');
          prevValue[internalAccountId] = data;
          return prevValue;
        }, {} as any);

        await storage.setItem(field, JSON.stringify(newItem));
      }
    }

    version = 1;
    await setStateVersion(version);
  }

  if (version === 1) {
    const addresses = (await storage.getItem('addresses' as StorageKey)) as string | undefined;
    if (addresses && addresses.includes('-undefined')) {
      for (const field of ['mnemonicsEncrypted', 'addresses', 'publicKeys'] as unknown as StorageKey[]) {
        const newValue = ((await storage.getItem(field)) as string).replace('-undefined', '-ton');
        await storage.setItem(field, newValue);
      }
    }

    version = 2;
    await setStateVersion(version);
  }

  if (version >= 2 && version <= 4) {
    for (const key of ['addresses', 'mnemonicsEncrypted', 'publicKeys', 'dapps'] as StorageKey[]) {
      const rawData = await storage.getItem(key);
      if (typeof rawData === 'string') {
        await storage.setItem(key, JSON.parse(rawData));
      }
    }

    version = 5;
    await setStateVersion(version);
  }

  if (version === 5) {
    const dapps = await storage.getItem('dapps') as StoredDappsState;
    if (dapps) {
      for (const accountDapps of Object.values(dapps)) {
        for (const dapp of Object.values(accountDapps as Record<string, any>)) {
          dapp.connectedAt = 1;
        }
      }
      await storage.setItem('dapps', dapps);
    }

    version = 6;
    await setStateVersion(version);
  }

  if (version === 6) {
    for (const key of ['addresses', 'mnemonicsEncrypted', 'publicKeys', 'accounts', 'dapps'] as StorageKey[]) {
      let data = (await storage.getItem(key)) as AnyLiteral;
      if (!data) continue;

      data = Object.entries(data).reduce((byAccountId, [internalAccountId, accountData]) => {
        const parsed = parseAccountId(internalAccountId);
        const mainnetAccountId = buildOldAccountId({ ...parsed, network: 'mainnet' });
        const testnetAccountId = buildOldAccountId({ ...parsed, network: 'testnet' });
        return {
          ...byAccountId,
          [mainnetAccountId]: accountData,
          [testnetAccountId]: accountData,
        };
      }, {} as AnyLiteral);

      await storage.setItem(key, data);
    }

    version = 7;
    await setStateVersion(version);
  }

  if (version === 7) {
    const addresses = (await storage.getItem('addresses' as StorageKey)) as Record<string, string> | undefined;

    if (addresses) {
      const publicKeys = (await storage.getItem('publicKeys' as StorageKey)) as Record<string, string>;
      const accounts = ((await storage.getItem('accounts')) ?? {}) as Record<string, ApiTonWallet>;

      for (const [accountId, oldAddress] of Object.entries(addresses)) {
        const newAddress = toBase64Address(oldAddress, false);

        accounts[accountId] = {
          ...accounts[accountId],
          address: newAddress,
          publicKey: publicKeys[accountId],
        };

        onUpdate({
          type: 'updateAccount',
          accountId,
          chain: 'ton',
          address: newAddress,
        });
      }

      await storage.setItem('accounts', accounts);

      await storage.removeItem('addresses' as StorageKey);
      await storage.removeItem('publicKeys' as StorageKey);
    }

    version = 8;
    await setStateVersion(version);
  }

  if (version === 8) {
    if (getEnvironment().isSseSupported) {
      const dapps = await storage.getItem('dapps') as StoredDappsState;

      if (dapps) {
        const items: ApiDbSseConnection[] = [];

        for (const accountDapps of Object.values(dapps)) {
          for (const dapp of Object.values(accountDapps as Record<string, any>)) {
            if (dapp.sse?.appClientId) {
              items.push({ clientId: dapp.sse?.appClientId });
            }
          }
        }
      }
    }

    version = 9;
    await setStateVersion(version);
  }

  if (version === 9) {
    if (IS_AIR_APP) {
      const data = await idbStorage.getAll!();

      for (const [key, value] of Object.entries(data)) {
        await airStorage.setItem(key as StorageKey, value);
        const newValue = await airStorage.getItem(key as StorageKey, true);

        if (!areDeepEqual(value, newValue)) {
          throw new Error('Migration error!');
        }
      }
      await idbStorage.clear();
    }

    version = 10;
    await setStateVersion(version);
  }

  if (version === 10 || version === 11 || version === 12) {
    const accounts:
      | Record<
        string,
        {
          publicKey: string;
          address: string;
          version?: string;
        }
      >
      | undefined = await storage.getItem('accounts', true);

    if (accounts) {
      for (const account of Object.values(accounts)) {
        const { publicKey, address, version: walletVersion } = account;

        if (walletVersion || !publicKey) continue;

        const publicKeyBytes = hexToBytes(publicKey);
        const walletInfo = ton.pickWalletByAddress('mainnet', publicKeyBytes, address);

        account.version = walletInfo.version;
      }

      await storage.setItem('accounts', accounts);
    }

    version = 13;
    await setStateVersion(version);
  }

  if (version === 13) {
    const accounts:
      | Record<
        string,
        {
          publicKey: string;
          address: string;
          version?: string;
        }
      >
      | undefined = await storage.getItem('accounts', true);

    if (accounts) {
      for (const [accountId, account] of Object.entries(accounts)) {
        const { network } = parseAccountId(accountId);
        if (network === 'testnet') {
          account.address = toBase64Address(account.address, false, network);

          onUpdate({
            type: 'updateAccount',
            accountId,
            chain: 'ton',
            address: account.address,
          });
        }
      }

      version = 14;
      await storage.setItem('accounts', accounts);
    }
  }

  if (version === 14 || version === 15) {
    version = 16;
    await setStateVersion(version);
  }

  if (version === 16) {
    await migrations.migration16.start();

    version = 17;
    await setStateVersion(version);
  }

  if (version === 17) {
    await migrations.migration17.start();

    version = 18;
    await setStateVersion(version);
  }

  if (version === 18) {
    await migrations.migration18.start(accountIds);

    version = 19;
    await setStateVersion(version);
  }

  if (version === 19) {
    await migrations.migration19.start();

    version = 20;
    await setStateVersion(version);
  }

  if (version === 20) {
    await migrations.migration20.start();

    version = 21;
    await setStateVersion(version);
  }

  if (version === 21) {
    await migrations.migration21.start();

    version = 22;
    await setStateVersion(version);
  }

  if (version === 22) {
    await migrations.migration22.start();

    version = 23;
    await setStateVersion(version);
  }

  if (version === 23) {
    if (!await migrations.migration23.start()) {
      // The rest needs the secrets, see `migration23`. It waits for an ordinary unlock, and the backend requests do not wait for it
      await setStateVersion(version);
      return;
    }

    version = 24;
    await setStateVersion(version);
  }
  // Should update `STATE_VERSION_KEY` in `WSecureStorage.kt` whenever a new migration is added here
}

function buildOldAccountId(account: { id: number; network: string }) {
  const { id, network } = account;
  return `${id}-ton-${network}`;
}
