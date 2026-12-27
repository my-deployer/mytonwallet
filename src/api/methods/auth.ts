import type { ApiTonWalletVersion } from '../chains/ton/types';
import type { WalletOrigin } from '../common/walletEvents';
import type {
  ApiAccountAny,
  ApiAccountWithChain,
  ApiAccountWithMnemonic,
  ApiActivityTimestamps,
  ApiAnyDisplayError,
  ApiAuthImportViewAccountResult,
  ApiBalanceByTokenId,
  ApiBip39Account,
  ApiChain,
  ApiDerivation,
  ApiGroupedWalletVariant,
  ApiImportAddressByChain,
  ApiLedgerAccount,
  ApiLedgerAccountInfo,
  ApiLedgerWalletInfo,
  ApiNetwork,
  ApiNotificationRemovalContext,
  ApiTonWallet,
  ApiViewAccount,
  ApiWalletByChain,
  OnApiUpdate,
} from '../types';
import type { WalletCleanup } from './walletCleanup';
import { ApiCommonError, ApiTransactionError } from '../types';

import { IS_AIR_APP, IS_EXTENSION, IS_GRAMWALLET, IS_HEADLESS } from '../../config';
import { mergeAbortSignalsWithTimeout, raceWithAbortSignal } from '../../util/abortSignal';
import { parseAccountId } from '../../util/account';
import { getAccountChains } from '../../util/accountChains';
import { getChainConfig, getChainsByStandard, getOrderedAccountChains, getSupportedChains } from '../../util/chain';
import isMnemonicPrivateKey from '../../util/isMnemonicPrivateKey';
import { range } from '../../util/iteratees';
import { logDebug, logDebugError } from '../../util/logs';
import { pause } from '../../util/schedulers';
import { checkIsWalletFileFailure, getStorageSpaceFailure } from '../../util/storageSpace';
import { getChainByTokenId } from '../../util/tokens';
import chains from '../chains';
// The TON backend auth token is signed from the already-decrypted mnemonic during import; it is a backend
// concern rather than a chain capability, so it stays a direct import until it gets its own SDK group.
import * as ton from '../chains/ton';
import { isBackendAuthTokenValid } from '../chains/ton/backendAuth';
import { getIsTestnetSubwalletId, getTelegramWalletInfo } from '../chains/ton/wallet';
import {
  fetchMaybeStoredAccount,
  fetchStoredAccount,
  fetchStoredAccounts,
  fetchStoredChainAccount,
  getAccountIds,
  getCurrentAccountId,
  getNewAccountId,
  removeAccountValue,
  removeAllAccounts,
  removeNetworkAccountsValue,
  setAccountValue,
  updateStoredAccount,
  updateStoredWallet,
} from '../common/accounts';
import { releaseBackendRequests } from '../common/backendHold';
import { setStateVersion } from '../common/helpers';
import {
  generateBip39Mnemonic,
  getMnemonic,
  getMnemonics,
  mnemonicToBip39Seed,
  validateBip39Mnemonic,
} from '../common/mnemonic';
import { removeNftSyncSnapshots } from '../common/nftSync';
import { actualStateVersion, LAST_STATE_VERSION_WITHOUT_SECRETS } from '../common/stateVersion';
import { createStorageTaskQueue } from '../common/storageTaskQueue';
import { sendUpdateTokens } from '../common/tokens';
import { bytesToHex, hexToBytes } from '../common/utils';
import { reportWalletAdded } from '../common/walletEvents';
import { ApiServerError, handleServerError } from '../errors';
import { findMultichainUpgradeCandidates } from '../migrations/00023';
import { retireLegacyCoreMigration } from '../migrations/legacyCore';
import { runStorageMigration } from '../migrations/runStorageMigration';
import { storage } from '../storages';
import { getWalletAssetsViaDataSource } from '../transport';
import { activateAccount, deactivateAllAccounts } from './accounts';
import { prepareNotificationsUnsubscribe } from './notifications';
import {
  addPollingAccount,
  removeAllPollingAccounts,
  removePollingAccount,
  restartPollingAccount,
} from './polling';
import {
  checkHasPendingWideCleanup,
  getPendingCleanupAccountIds,
  removeWalletAccounts,
  runPendingWalletCleanups,
} from './walletCleanup';

let onUpdate: OnApiUpdate;
let resetNotificationsCompletion: Promise<unknown> | undefined;

/** Tokens of the found sub-wallets by public key: the seed that signs them is gone by the time the user adds one */
const foundWalletAuthTokens = new Map<string, string>();

/** HD index gap so extra UTXO address-format accounts do not share wallets on other chains. */
const ADDRESS_FORMAT_IMPORT_INDEX_OFFSET = 1000;

type WalletWithChain = ApiWalletByChain[ApiChain] & { chain: ApiChain };

function getWalletForReplacement<
  T extends ApiChain,
  TWallet extends ApiWalletByChain[T] | Omit<ApiWalletByChain[T], 'index'>,
>(chain: T, wallet: TWallet) {
  if (chain !== 'ton') return wallet;

  const { authToken: _authToken, ...walletWithoutAuthToken } = wallet as ApiTonWallet;
  return walletWithoutAuthToken as TWallet;
}

/**
 * Signs the backend auth token using the already decrypted mnemonic, so creating it costs
 * no extra Enclave export. A caller that holds the BIP-39 seed of the words passes it, so the
 * seed is not derived again. Returns `undefined` when the token does not match the wallet's
 * stored public key (e.g. the mnemonic holds a private key of another chain).
 */
async function buildTonBackendAuthToken(
  mnemonic: string[],
  account: ApiAccountWithMnemonic,
  bip39Seed?: Uint8Array,
) {
  const tonWallet = account.byChain.ton;
  if (!tonWallet?.publicKey || tonWallet.authToken) return undefined;

  // A `NO_TON` build has no TON wallets and leaves `chains/ton` out through `plugins/disabledImports.ts`, which
  // needs the flag read inline, as here
  if (process.env.NO_TON !== '1') {
    try {
      const keyPair = await ton.getKeyPairFromStoredMnemonic(mnemonic, account, undefined, bip39Seed);
      const authToken = ton.buildBackendAuthToken(keyPair.secretKey);
      const tokenPublicKey = tonWallet.version === 'telegram' ? bytesToHex(keyPair.publicKey) : tonWallet.publicKey;

      return isBackendAuthTokenValid(authToken, tokenPublicKey) ? authToken : undefined;
    } catch (err) {
      logDebugError('buildTonBackendAuthToken', err);
    }
  }

  return undefined;
}

/** The storage migration signs missing tokens once, so a wallet added later has to be stored with its own */
function withTonAuthToken<T extends ApiAccountWithMnemonic>(account: T, authToken: string | undefined): T {
  const tonWallet = account.byChain.ton;
  if (!authToken || !tonWallet?.publicKey || !isBackendAuthTokenValid(authToken, tonWallet.publicKey)) return account;

  return { ...account, byChain: { ...account.byChain, ton: { ...tonWallet, authToken } } };
}

export function initAuth(_onUpdate: OnApiUpdate) {
  onUpdate = _onUpdate;
}

/**
 * TON's 24-word scheme is the only native (non-BIP39) mnemonic the app supports, and the wallets derived
 * from it are stored as TON wallets.
 */
function findNativeMnemonic() {
  return chains.ton?.nativeMnemonic;
}

function resolveNativeMnemonic() {
  const nativeMnemonic = findNativeMnemonic();
  if (!nativeMnemonic) {
    throw new Error('Native mnemonic is not supported in this build');
  }

  return nativeMnemonic;
}

export function generateMnemonic(isBip39: boolean) {
  if (isBip39) return generateBip39Mnemonic();

  return resolveNativeMnemonic().generateMnemonic();
}

export async function checkAccountSecret(accountId: string, secret: string) {
  const account = await fetchStoredAccount(accountId);
  let seed: Uint8Array | undefined;

  try {
    if (account.type !== 'bip39' && account.type !== 'ton') return false;

    const { network } = parseAccountId(accountId);
    const words = secret.split(' ');
    const storedChains = Object.keys(account.byChain) as ApiChain[];
    if (!storedChains.length) return false;

    const isPrivateKey = isMnemonicPrivateKey(words);
    if (!isPrivateKey && account.type === 'bip39') seed = mnemonicToBip39Seed(words);

    for (const chain of storedChains) {
      const sdk = chains[chain];
      const wallet = account.byChain[chain];
      if (!sdk || !wallet?.address) return false;

      if (sdk.nativeMnemonic) {
        const isMatching = await sdk.nativeMnemonic.checkStoredWallet(network, account, words, seed);
        if (!isMatching) return isMatching;
        continue;
      }

      if (!seed && !isPrivateKey) return false;
      const derived = seed
        ? (await sdk.getWalletFromBip39Seed(network, seed, wallet.derivation, true))[0]
        : await sdk.getWalletFromPrivateKey(network, words[0]);
      if (!derived || sdk.normalizeAddress(derived.address, network) !== sdk.normalizeAddress(wallet.address, network)
        || (wallet.publicKey && !checkIsSamePublicKey(derived.publicKey, wallet.publicKey))) return false;
    }

    return true;
  } catch {
    return false;
  } finally {
    seed?.fill(0);
  }
}

function checkIsSamePublicKey(derived: string | undefined, stored: string) {
  return derived?.replace(/^0x/i, '') === stored.replace(/^0x/i, '');
}

export async function validateMnemonic(mnemonic: string[]) {
  if (ton.isTelegramRotationMnemonic(mnemonic)) {
    return true;
  }

  // Every build accepts a BIP39 phrase, even one that only ever mints TON-specific ones: a wallet has to stay
  // restorable in the app that created it, whichever way that app was built at the time.
  if (validateBip39Mnemonic(mnemonic)) {
    return true;
  }

  const nativeMnemonic = findNativeMnemonic();
  return nativeMnemonic ? nativeMnemonic.validateMnemonic(mnemonic) : false;
}

export async function importMnemonic(
  networks: ApiNetwork[],
  mnemonic: string[],
  shouldSkipDiscovery?: boolean,
) {
  const isBip39Mnemonic = validateBip39Mnemonic(mnemonic);
  const nativeMnemonic = findNativeMnemonic();
  const isTonMnemonic = nativeMnemonic ? await nativeMnemonic.validateMnemonic(mnemonic) : false;
  const isTelegramRotationMnemonic = ton.isTelegramRotationMnemonic(mnemonic);

  if (!isBip39Mnemonic && !isTonMnemonic && !isTelegramRotationMnemonic) {
    throw new Error('Invalid mnemonic');
  }

  // Every chain and network of the import shares one seed, wiped when the import ends
  const bip39Seed = isBip39Mnemonic ? mnemonicToBip39Seed(mnemonic) : undefined;

  try {
    // Phase 1: derive every network's wallets without touching storage. The TON history probe can throw on an
    // unreachable node, so deriving up front means such a failure aborts before anything is persisted; a partial
    // write would otherwise leave a ghost account that a retry duplicates.
    let derivationError: ApiAnyDisplayError | undefined;
    const derivedByNetwork: {
      network: ApiNetwork;
      sortedAccounts: (ApiAccountWithMnemonic & {
        id?: string;
        derivedFromIndex?: number;
        undiscoveredChains?: ApiChain[];
      })[];
    }[] = await Promise.all(networks.map(async (network) => {
      let accounts: (ApiAccountWithMnemonic & { derivedFromIndex?: number; undiscoveredChains?: ApiChain[] })[] = [];
      let tonWallet: ApiTonWallet & { lastTxId?: string } | undefined;
      let shouldForceTonMnemonic = false;

      if (isTelegramRotationMnemonic) {
        const telegramWallet = await ton.getWalletFromTelegramRotationMnemonic(network, mnemonic);
        if ('error' in telegramWallet) {
          const canFallBackToOrdinaryImport = (isBip39Mnemonic || isTonMnemonic)
            && telegramWallet.error === ApiTransactionError.TelegramWalletContractMismatch;

          if (!canFallBackToOrdinaryImport) {
            derivationError ??= telegramWallet.error;
            return { network, sortedAccounts: [] };
          }
        } else {
          return {
            network,
            sortedAccounts: [{
              type: 'bip39' as const,
              byChain: {
                ton: telegramWallet,
              },
            }],
          };
        }
      }

      if (!shouldSkipDiscovery && isBip39Mnemonic && isTonMnemonic) {
        // On-chain history is the only tiebreaker between the two derivations, and they yield different addresses.
        // An unreachable node must therefore abort the import (the caller turns it into a retriable error) rather
        // than read as "no history" and quietly hand the user a BIP39 address instead of their funded one.
        tonWallet = await nativeMnemonic!.getWalletFromMnemonic(network, mnemonic, false);
        if (tonWallet.lastTxId) {
          shouldForceTonMnemonic = true;
        }
      }

      if (bip39Seed && !shouldForceTonMnemonic) {
        accounts = await buildBip39Accounts(network, bip39Seed, shouldSkipDiscovery);
      } else {
        tonWallet ||= await nativeMnemonic!.getWalletFromMnemonic(network, mnemonic);
        accounts = [{
          type: 'ton',
          byChain: {
            ton: tonWallet,
          },
        }];
      }

      // We need to preserve accountId in account object for return
      const sortedAccounts: (ApiAccountWithMnemonic & {
        id?: string;
        derivedFromIndex?: number;
        undiscoveredChains?: ApiChain[];
      })[]
      = accounts.sort((a, b) => (a.derivedFromIndex ?? 0) - (b.derivedFromIndex ?? 0));

      return { network, sortedAccounts };
    }));

    if (derivationError) {
      return { error: derivationError };
    }

    // Phase 2: every network derived successfully, so the storage writes below cannot be interrupted part way
    // through by a probe failure on another network.
    const imported: {
      accountId: string;
      byChain: ReturnType<typeof getAccountChains>;
      undiscoveredChains?: ApiChain[];
    }[] = [];
    let firstPrimaryAccountId: string | undefined;

    for (const { network, sortedAccounts } of derivedByNetwork) {
      for (const account of sortedAccounts) {
        // Persist a copy stripped of the transient id and derivedFromIndex fields, and never touch it again, so a
        // storage backend that caches the value by reference cannot pick up a stray id from a later mutation.
        const accountToSave = { ...account };
        delete accountToSave.id;
        delete accountToSave.derivedFromIndex;
        delete accountToSave.undiscoveredChains;

        const authToken = await buildTonBackendAuthToken(mnemonic, accountToSave, bip39Seed);
        if (authToken) {
          accountToSave.byChain = {
            ...accountToSave.byChain,
            ton: { ...accountToSave.byChain.ton!, authToken },
          };
        }

        const accountId = await addAccount(network, accountToSave, shouldSkipDiscovery ? 'created' : 'imported');
        firstPrimaryAccountId ??= accountId;

        imported.push({
          accountId,
          byChain: getAccountChains(accountToSave),
          // Chains whose discovery failed got their default wallet, so the user may not see funds on another path
          ...(account.undiscoveredChains && { undiscoveredChains: account.undiscoveredChains }),
        });
      }
    }

    if (!firstPrimaryAccountId) {
      throw new Error('No primary account found');
    }

    return imported;
  } catch (err) {
    logDebugError('importMnemonic', err);

    // Only Classic gets a full disk error thrown, so it can ask the user to free up space.
    // It also gets a wallet file error thrown, so it can ask the user to restart the app.
    // Air and headless callers expect the returned `{ error }` only.
    if (!IS_AIR_APP && !IS_HEADLESS && (getStorageSpaceFailure(err) || checkIsWalletFileFailure(err))) throw err;

    // Provider exceptions can contain technical diagnostics that must not reach the import UI.
    return { error: err instanceof ApiServerError ? ApiCommonError.ServerError : ApiCommonError.Unexpected };
  } finally {
    bip39Seed?.fill(0);
  }
}

async function buildBip39Accounts(
  network: ApiNetwork,
  seed: Uint8Array,
  shouldSkipDiscovery?: boolean,
): Promise<(ApiAccountWithMnemonic & { derivedFromIndex?: number; undiscoveredChains?: ApiChain[] })[]> {
  if (shouldSkipDiscovery) {
    return [{
      derivedFromIndex: 0,
      type: 'bip39',
      byChain: await getNewMnemonicWallets(network, seed),
    }];
  }

  const undiscoveredChains = new Set<ApiChain>();
  const walletGroupsByIndex = await findBip39WalletGroups(network, seed, undiscoveredChains);

  return walletGroupsByIndex.map(({ index, wallets }) => ({
    derivedFromIndex: index,
    ...(undiscoveredChains.size && { undiscoveredChains: [...undiscoveredChains] }),
    type: 'bip39' as const,
    byChain: Object.fromEntries(wallets.map((e) => [e.chain, e])),
  }));
}

async function deriveChainWallets(
  network: ApiNetwork,
  seed: Uint8Array,
  chain: ApiChain,
  derivation?: ApiDerivation,
  shouldSkipDiscovery?: boolean,
): Promise<WalletWithChain[]> {
  // TypeScript emits false notices, because it doesn't see relations between the key and value types in record
  // mapping. We lock the key type to one of the possible values to resolve the TS notices and have at least
  // some type checking.
  const typedChain = chain as 'ton';
  const wallets = await chains[typedChain].getWalletFromBip39Seed(
    network, seed, derivation, shouldSkipDiscovery,
  );

  return wallets.map((wallet) => ({ ...wallet, chain } as WalletWithChain));
}

async function deriveChainWallet(
  network: ApiNetwork,
  seed: Uint8Array,
  chain: ApiChain,
  derivation?: ApiDerivation,
): Promise<WalletWithChain | undefined> {
  const [wallet] = await discoverChainWallets(network, seed, chain, derivation);

  return wallet;
}

function buildDerivationAtIndex(chain: ApiChain, index: number, template?: ApiDerivation): ApiDerivation {
  const defaultDerivation = chains[chain as 'ton'].getDefaultDerivation();

  return {
    path: template?.path ?? defaultDerivation.path,
    index,
    label: template?.label ?? defaultDerivation.label,
  };
}

// Pauses before each repeat of a chain's failed discovery, doubling each time
const DISCOVERY_RETRY_PAUSES_MS = [1000, 2000];
// Covers the repeats too. `ethers` alone waits 5 minutes for a node that never answers
const DISCOVERY_TIMEOUT_MS = 60_000;

/**
 * Derives a chain's wallets for an import, repeating a failed discovery twice, and takes the chain's default wallet
 * with no discovery when it still fails or runs out of time. Discovery of every chain runs in one `Promise.all`, so
 * one chain's failing node, whatever its error, would otherwise fail the whole import. The cost is that this import
 * misses the chain's funds on a non-default path, which Classic warns about through `undiscoveredChains`.
 * A chain whose discovery decides which address holds the funds (`isImportDiscoveryRequired`, TON) aborts the import
 * instead on an error its own discovery throws. TON's discovery takes its default wallet itself on a backend failure
 * (`ApiServerError`), with no warning.
 */
async function discoverChainWallets(
  network: ApiNetwork,
  seed: Uint8Array,
  chain: ApiChain,
  derivation?: ApiDerivation,
  undiscoveredChains?: Set<ApiChain>,
): Promise<WalletWithChain[]> {
  if (getChainConfig(chain).isImportDiscoveryRequired) {
    return deriveChainWalletsWithRetries(network, seed, chain, derivation);
  }

  const { signal, cleanup } = mergeAbortSignalsWithTimeout(DISCOVERY_TIMEOUT_MS);
  try {
    return await raceWithAbortSignal(deriveChainWalletsWithRetries(network, seed, chain, derivation, signal), signal);
  } catch (err) {
    logDebugError(`discoverChainWallets:${chain}`, err);
    undiscoveredChains?.add(chain);
    return deriveChainWallets(network, seed, chain, derivation, true);
  } finally {
    cleanup();
  }
}

/** A node's failure is often brief, such as a lagging node's JSON-RPC error that no transport retry repeats */
async function deriveChainWalletsWithRetries(
  network: ApiNetwork,
  seed: Uint8Array,
  chain: ApiChain,
  derivation?: ApiDerivation,
  signal?: AbortSignal,
): Promise<WalletWithChain[]> {
  for (const pauseMs of DISCOVERY_RETRY_PAUSES_MS) {
    try {
      return await deriveChainWallets(network, seed, chain, derivation);
    } catch (err) {
      logDebugError(`deriveChainWalletsWithRetries:${chain}`, err);
      await pause(pauseMs);
      if (signal?.aborted) throw err;
    }
  }

  return deriveChainWallets(network, seed, chain, derivation);
}

async function findBip39WalletGroups(network: ApiNetwork, seed: Uint8Array, undiscoveredChains: Set<ApiChain>) {
  const chainKeys = Object.keys(chains) as (keyof typeof chains)[];
  const walletGroups = await Promise.all(chainKeys.map((chain) => (
    discoverChainWallets(network, seed, chain, undefined, undiscoveredChains)
  )));

  const walletsByDerivationIndex = new Map<number, WalletWithChain[]>();

  for (const e of walletGroups.flat()) {
    const idx = e.derivation?.index ?? 0;
    if (!walletsByDerivationIndex.has(idx)) {
      walletsByDerivationIndex.set(idx, []);
    }
    walletsByDerivationIndex.get(idx)!.push(e);
  }

  // For non-zero derivation indices, fill in chains that were missing (had no balance there)
  // using the derivation path from the chain's index-0 wallet.
  const allChainKeys = Object.keys(chains) as ApiChain[];
  const index0Group = walletsByDerivationIndex.get(0) ?? [];

  for (const [derivationIndex, groupWallets] of walletsByDerivationIndex) {
    if (derivationIndex === 0) continue;

    const foundChains = new Set(groupWallets.map((w) => w.chain));

    await Promise.all(allChainKeys.map(async (chain) => {
      if (foundChains.has(chain)) return;

      const chain0Wallet = index0Group.find((w) => w.chain === chain);
      const fillerWallet = chain0Wallet?.derivation?.path
        ? await deriveChainWallet(
          network,
          seed,
          chain,
          buildDerivationAtIndex(chain, derivationIndex, chain0Wallet.derivation),
        )
        : await deriveChainWallet(network, seed, chain);

      if (fillerWallet) {
        groupWallets.push(fillerWallet);
      }
    }));
  }

  const grouped = await Promise.all(
    [...walletsByDerivationIndex.entries()].map(async ([index, wallets]) => {
      const telegramWallet = wallets.find((wallet) => (
        wallet.chain === 'ton' && 'version' in wallet && wallet.version === 'telegram'
      ));
      if (telegramWallet) {
        return [{ index, wallets: [telegramWallet] }];
      }

      const splitGroups = await splitWalletGroupByDistinctAddresses(network, seed, wallets);

      return splitGroups.map((group) => ({ index, wallets: group }));
    }),
  );

  return grouped.flat();
}

async function splitWalletGroupByDistinctAddresses(
  network: ApiNetwork,
  seed: Uint8Array,
  wallets: WalletWithChain[],
): Promise<WalletWithChain[][]> {
  const byChain = new Map<ApiChain, WalletWithChain[]>();

  for (const wallet of wallets) {
    const list = byChain.get(wallet.chain) ?? [];
    if (!list.some((item) => item.address === wallet.address)) {
      list.push(wallet);
    }
    byChain.set(wallet.chain, list);
  }

  const primary = [...byChain.values()].map((list) => {
    if (!getChainConfig(list[0].chain).doesImportAddressFormatsSeparately) {
      return list[list.length - 1];
    }

    const defaultPath = getChainConfig(list[0].chain).defaultDerivationPath;
    return list.find((wallet) => wallet.derivation?.path === defaultPath) ?? list[0];
  });

  const extras = [...byChain.values()].flatMap((list) => {
    if (!getChainConfig(list[0].chain).doesImportAddressFormatsSeparately) {
      return [];
    }

    const primaryWallet = primary.find((wallet) => wallet.chain === list[0].chain)!;
    return list.filter((wallet) => wallet.address !== primaryWallet.address);
  });

  if (!extras.length) {
    return [primary];
  }

  const extraGroups = await Promise.all(extras.map(async (extra, extraIndex) => {
    const offsetIndex = (extra.derivation?.index ?? 0)
      + ADDRESS_FORMAT_IMPORT_INDEX_OFFSET * (extraIndex + 1);

    return Promise.all(primary.map(async (wallet) => {
      if (wallet.chain === extra.chain) {
        return extra;
      }

      const derivedWallet = await deriveChainWallet(
        network,
        seed,
        wallet.chain,
        buildDerivationAtIndex(wallet.chain, offsetIndex, wallet.derivation),
      );

      return derivedWallet ?? wallet;
    }));
  }));

  return [primary, ...extraGroups];
}

async function getNewMnemonicWallets(network: ApiNetwork, seed: Uint8Array) {
  const byChain: ApiBip39Account['byChain'] = {};

  await Promise.all((Object.keys(chains) as ApiChain[]).map(async (_chain) => {
    // TypeScript emits false notices, because it doesn't see relations between the key and value types in record
    // mapping. We lock the key type to one of the possible values to resolve the TS notices and have at least
    // some type checking.
    const chain = _chain as 'ton';
    const derivation = chains[chain].getDefaultDerivation();

    const [wallet] = await chains[chain].getWalletFromBip39Seed(
      network, seed, derivation, true,
    );

    if (wallet) {
      (byChain as Record<ApiChain, ApiWalletByChain[ApiChain]>)[chain] = wallet;
    }
  }));

  return byChain;
}

export async function importPrivateKey(
  chain: ApiChain,
  networks: ApiNetwork[],
  privateKey: string,
) {
  return Promise.all(networks.map(async (network) => {
    const wallet = await chains[chain].getWalletFromPrivateKey(network, privateKey);
    const newAccount: ApiBip39Account = {
      type: 'bip39',
      byChain: { [chain]: wallet },
    };
    const account = withTonAuthToken(newAccount, await buildTonBackendAuthToken([privateKey], newAccount));
    const accountId = await addAccount(network, account, 'private_key');

    return {
      accountId,
      byChain: getAccountChains(account),
    };
  }));
}

export async function importLedgerAccount(network: ApiNetwork, accountInfo: ApiLedgerAccountInfo) {
  const { byChain, driver, deviceId, deviceName } = accountInfo;

  const account: ApiLedgerAccount = {
    type: 'ledger',
    byChain: Object.fromEntries(Object.entries(byChain).flatMap(([chain, wallet]) => (
      getChainsOfWallet(chain as ApiChain).map((walletChain) => [walletChain, wallet])
    ))),
    driver,
    deviceId,
    deviceName,
  };

  const accountId = await addAccount(network, account, 'hardware');

  return { accountId, byChain: getAccountChains(account) };
}

export async function getLedgerWallets(
  chain: ApiChain,
  network: ApiNetwork,
  startWalletIndex: number,
  count: number,
): Promise<ApiLedgerWalletInfo[] | { error: ApiAnyDisplayError }> {
  if (process.env.NO_LEDGER === '1') throw new Error('Ledger is disabled');

  const { getLedgerDeviceInfo } = await import('../common/ledger');
  const { driver, deviceId, deviceName } = await getLedgerDeviceInfo();

  const walletInfos = await chains[chain].getWalletsFromLedgerAndLoadBalance(
    network,
    range(startWalletIndex, startWalletIndex + count),
  );
  if ('error' in walletInfos) return walletInfos;

  return walletInfos.map((walletInfo) => ({
    ...walletInfo,
    driver,
    deviceId,
    deviceName,
  }));
}

/**
 * Adds the wallet of the chain that the user has picked from `getLedgerWallets` to a Ledger account that lacks the
 * chain. Ledger apps share no identity the wallet can read, so the device can't be proven to be the one the account
 * was imported from: the signing checks the wallet against the device instead.
 */
export async function addLedgerAccountChain<T extends ApiChain>(
  accountId: string,
  chain: T,
  wallet: ApiWalletByChain[T],
): Promise<{ address: string }> {
  if (process.env.NO_LEDGER === '1') throw new Error('Ledger is disabled');

  const account = await fetchStoredAccount(accountId);

  if (account.type !== 'ledger' || !getChainConfig(chain).isLedgerSupported) {
    throw new Error(`${chain} can't be added to account ${accountId}`);
  }

  const existingWallet = account.byChain[chain];
  if (existingWallet) return { address: existingWallet.address };

  const newChains = getChainsOfWallet(chain).filter((walletChain) => !account.byChain[walletChain]);
  const updated: ApiLedgerAccount = {
    ...account,
    byChain: { ...account.byChain, ...Object.fromEntries(newChains.map((newChain) => [newChain, wallet])) },
  };
  await updateStoredAccount<ApiLedgerAccount>(accountId, { byChain: updated.byChain });
  await restartPollingAccount(accountId, updated);

  for (const newChain of newChains) {
    onUpdate({
      type: 'updateAccount',
      accountId,
      chain: newChain,
      address: wallet.address,
      derivation: wallet.derivation,
      ledgerIndex: wallet.index,
    });
  }

  return { address: wallet.address };
}

/** A Ledger wallet of a chain with a standard, such as an EVM chain, is the wallet of every chain of the standard */
function getChainsOfWallet(chain: ApiChain) {
  const { chainStandard } = getChainConfig(chain);
  return chainStandard ? getChainsByStandard(chainStandard) : [chain];
}

// `accountIdMutex` runs imports and removals one at a time. A new account takes the ID after the largest stored one,
// so Ledger accounts imported together get different IDs. An import can take a removed ID only after the removal is
// complete.
const accountIdMutex = createStorageTaskQueue();

async function addAccount(
  network: ApiNetwork, account: ApiAccountAny, origin?: WalletOrigin, reservedAccountIds: string[] = [],
) {
  const accountId = await accountIdMutex.run(async () => {
    try {
      await runPendingWalletCleanups();
    } catch (err) {
      // A failed cleanup of all wallets or of this network stops the import, because its retry would remove the data
      // of the new wallet. A failed cleanup of single accounts only keeps their IDs unused.
      if (await checkHasPendingWideCleanup(network)) throw err;
      logDebugError('addAccount: pending cleanups', err);
    }

    const accountId = await getNewAccountId(network, [
      ...await getPendingCleanupAccountIds(), ...reservedAccountIds,
    ]);
    await setAccountValue(accountId, 'accounts', account);
    return accountId;
  });

  addPollingAccount(accountId, account);
  if (origin) reportWalletAdded(network, account, origin);

  return accountId;
}

export async function removeNetworkAccounts(network: ApiNetwork, notifications?: ApiNotificationRemovalContext) {
  if (IS_EXTENSION && IS_GRAMWALLET) await retireLegacyCoreMigration(`0-ton-${network}`);
  const currentAccountId = await getCurrentAccountId();
  const shouldDeactivate = currentAccountId && parseAccountId(currentAccountId).network === network;

  await Promise.all([
    shouldDeactivate ? settleBesideRemoval(deactivateAllAccounts()) : undefined,
    removeStoredAccounts(async () => ({
      scope: 'network',
      network,
      accountIds: (await getAccountIds()).filter((accountId) => parseAccountId(accountId).network === network),
    }), () => removeNetworkAccountsValue(network, 'accounts'), notifications),
  ]);

  await cleanRemovedWallets();
}

export async function resetAccounts(notifications?: ApiNotificationRemovalContext) {
  if (IS_EXTENSION && IS_GRAMWALLET) await retireLegacyCoreMigration();

  const [, { notificationsCompletion }] = await Promise.all([
    settleBesideRemoval(deactivateAllAccounts()),
    removeStoredAccounts(async () => ({
      scope: 'all', accountIds: await getAccountIds(),
    }), removeAllAccounts, notifications),
  ]);

  resetNotificationsCompletion = notificationsCompletion;
  foundWalletAuthTokens.clear();
  // No account is left to migrate, and a new one must not wait for the backend behind a hold made for the old ones,
  // even when the finish fails. The failure must not reject: the caller would keep the removed wallets' secrets.
  try {
    await runStorageMigration(finishSecretMigrations);
  } catch (err) {
    logDebugError('resetAccounts: finish migration', err);
  } finally {
    releaseBackendRequests();
    await cleanRemovedWallets();
  }
}

/** Keeps a bridge call alive when iOS replaces its SDK page after the local reset */
export async function waitForResetNotifications() {
  await resetNotificationsCompletion;
}

export async function removeAccount(
  accountId: string,
  nextAccountId: string | undefined | null,
  newestActivityTimestamps?: ApiActivityTimestamps,
  onlySwitchIfActive = false,
  notifications?: ApiNotificationRemovalContext,
) {
  if (IS_EXTENSION && IS_GRAMWALLET) await retireLegacyCoreMigration(accountId);

  await removeStoredAccounts(async () => ({
    scope: 'account', accountId, account: await fetchMaybeStoredAccount(accountId),
  }), () => removeAccountValue(accountId, 'accounts'), notifications);
  await cleanRemovedWallets();

  if (typeof nextAccountId === 'string') {
    // Closing a preview can finish after another wallet has already taken over polling.
    const expectedCurrentAccountId = onlySwitchIfActive ? accountId : undefined;
    await settleBesideRemoval(
      activateAccount(nextAccountId, newestActivityTimestamps, undefined, expectedCurrentAccountId),
    );
  }
}

function removeStoredAccounts(
  buildCleanup: () => Promise<WalletCleanup>, remove: () => Promise<unknown>,
  notifications?: ApiNotificationRemovalContext,
) {
  return accountIdMutex.run(async () => {
    const cleanup = await buildCleanup();
    const unsubscribe = notifications?.userToken ? await prepareNotificationsUnsubscribe(
      cleanup.scope === 'account' ? [cleanup.accountId] : cleanup.accountIds,
      notifications.userToken, notifications.temporaryAccountIds,
    ) : undefined;
    await removeWalletAccounts(cleanup, remove);
    return { notificationsCompletion: unsubscribe?.() };
  });
}

async function cleanRemovedWallets() {
  try {
    await runPendingWalletCleanups();
  } catch (err) {
    logDebugError('cleanRemovedWallets', err);
  }
}

async function settleBesideRemoval(step: Promise<void>) {
  try {
    await step;
  } catch (err) {
    logDebugError('removeAccounts: switch the current account', err);
  }
}

let secretMigrationRun: Promise<unknown> | undefined;

/** Runs all pending migrations that need the password, see `docs/technical/secret-migrations.md` */
export function runSecretMigrations(enclaveToken: string) {
  const run = executeSecretMigrations(enclaveToken);
  secretMigrationRun = run.catch(() => undefined);
  return run;
}

async function executeSecretMigrations(enclaveToken: string) {
  try {
    const result = await runMultichainUpgrade(enclaveToken);
    if ('error' in result) return result;

    if (!result.hasFailedChains) {
      await runStorageMigration(finishSecretMigrations).catch((err) => {
        logDebugError('runSecretMigrations: finish migration', err);
      });
    }

    return undefined;
  } finally {
    releaseBackendRequests();
  }
}

/**
 * Lets the backend requests go when the app has no way to ask for a password, so no unlock will ever run the
 * migrations: no auth method yet, or a host without a lock screen. The migration stays pending for a later unlock.
 */
export function skipSecretMigrations() {
  releaseBackendRequests();
}

// Finishes even if some accounts could not be upgraded, or the app would ask for the password at every start.
// Writes only the last version, because the app locks again on any earlier one.
async function finishSecretMigrations() {
  const version = Number(await storage.getItem('stateVersion'));
  if (!(version >= LAST_STATE_VERSION_WITHOUT_SECRETS && version < actualStateVersion)) return;

  await setStateVersion(actualStateVersion);
}

async function runMultichainUpgrade(enclaveToken: string) {
  const supportedChains = getSupportedChains();

  const accountsToUpgrade = findMultichainUpgradeCandidates(await fetchStoredAccounts());
  if (!accountsToUpgrade.length) {
    return { hasFailedChains: false };
  }

  logDebug('Upgrade multichain accounts', accountsToUpgrade.map((e) => e[0]));

  const mnemonics = await getMnemonics(accountsToUpgrade.map(([accountId]) => accountId), enclaveToken);
  if (!mnemonics) {
    return { error: ApiCommonError.InvalidPassword };
  }

  let hasFailedChains = false;

  for (const [accountId, account] of accountsToUpgrade) {
    const mnemonic = mnemonics[accountId];
    if (!mnemonic) continue;

    const isBip39Wallet = !isMnemonicPrivateKey(mnemonic)
      && account.type === 'bip39'
      && account.byChain.ton?.version !== 'telegram';
    const chainsToAdd = isBip39Wallet
      ? supportedChains.filter(
        (chain) => getChainConfig(chain).isSubwalletsSupported && !account.byChain?.[chain]?.derivation,
      )
      : [];
    // The auth token and the chains to add share one seed, wiped once the account is upgraded
    const seed = chainsToAdd.length ? mnemonicToBip39Seed(mnemonic) : undefined;

    try {
      // The mnemonic is already decrypted here, so creating the missing auth token costs no extra Enclave export
      const backfilledAuthToken = await buildTonBackendAuthToken(mnemonic, account, seed);
      if (backfilledAuthToken) {
        await updateStoredWallet(accountId, 'ton', { authToken: backfilledAuthToken });
      }

      if (!seed) {
        continue;
      }

      const { network } = parseAccountId(accountId);

      const derived = await Promise.all(chainsToAdd.map(async (chain) => {
        try {
          const [wallet] = await (chains[chain].getWalletFromBip39Seed as any)(network, seed, undefined, true);
          return wallet ? { chain, wallet } : undefined;
        } catch (err) {
          logDebugError('runSecretMigrations: chain failed', { accountId, chain }, err);
          hasFailedChains = true;
          return undefined;
        }
      }));

      const addedWallets = derived.filter(Boolean);
      if (!addedWallets.length) {
        continue;
      }

      // Re-read before writing so changes made meanwhile (e.g. in another tab) are not lost
      const fresh = await fetchStoredAccount<ApiBip39Account>(accountId);
      const mergedByChain = { ...(fresh.byChain ?? {}) };
      const persistedWallets = addedWallets.filter(({ chain }) => !mergedByChain[chain]?.derivation);
      for (const { chain, wallet } of persistedWallets) {
        (mergedByChain as Record<ApiChain, ApiWalletByChain[ApiChain]>)[chain] = wallet;
      }

      await updateStoredAccount<ApiBip39Account>(accountId, { byChain: mergedByChain });

      for (const { chain, wallet } of persistedWallets) {
        onUpdate({
          type: 'updateAccount',
          accountId,
          chain,
          address: wallet.address,
          derivation: wallet.derivation,
          version: wallet.version,
        });
      }
    } finally {
      seed?.fill(0);
    }
  }

  return { hasFailedChains };
}

export async function importViewAccount(
  network: ApiNetwork,
  addressByChain: ApiImportAddressByChain,
  isTemporary?: true,
  shouldSkipActivation = false,
  reservedAccountIds?: string[],
): Promise<{ error: ApiAnyDisplayError } | { error: string; chain: ApiChain } | ApiAuthImportViewAccountResult> {
  try {
    const account: ApiViewAccount = {
      type: 'view',
      byChain: {},
    };
    let title: string | undefined;
    const errors: { error: string; chain: ApiChain }[] = [];

    await Promise.all(Object.entries(addressByChain).map(async ([_chain, address]) => {
      // TypeScript emits false notices, because it doesn't see relations between the key and value types in record
      // mapping. We lock the key type to one of the possible values to resolve the TS notices and have at least
      // some type checking.
      const chain = _chain as 'ton';
      const wallet = await chains[chain].getWalletFromAddress(network, address);
      if ('error' in wallet) {
        errors.push({ ...wallet, chain });
        return;
      }

      account.byChain[chain] = wallet.wallet;
      if (wallet.title) title = wallet.title;
    }));

    // Import of all submitted addresses failed
    if (errors.length && errors.length === Object.keys(addressByChain).length) return errors[0];

    if (errors.length) {
      // An error occurred while importing some of the addresses.
      // We are transferring it to the logs.
      for (const error of errors) {
        logDebugError('Import view address: ', error);
      }
    }

    // An address the user only looks at is not theirs to report
    const accountId = await addAccount(network, account, undefined, reservedAccountIds);
    if (!shouldSkipActivation) void activateAccount(accountId);

    return {
      accountId,
      title,
      byChain: getAccountChains(account),
      ...(isTemporary && { isTemporary: true }),
    };
  } catch (err) {
    return handleServerError(err);
  }
}

export async function importNewWalletVersion(
  accountId: string,
  version: ApiTonWalletVersion,
  isTestnetSubwalletId?: boolean,
): Promise<{
  isNew: true;
  accountId: string;
  byChain: ReturnType<typeof getAccountChains>;
} | {
  isNew: false;
  accountId: string;
} | {
  error: ApiAnyDisplayError;
}> {
  const { network } = parseAccountId(accountId);
  const account = await fetchStoredChainAccount(accountId, 'ton');
  if (account.byChain.ton.version === 'telegram') {
    return { error: ApiCommonError.UnsupportedVersion };
  }

  // Wallet versions are a TON concept, and the derived wallet is stored back as the account's TON wallet
  const getOtherVersionWallet = chains.ton?.getOtherVersionWallet;
  if (!getOtherVersionWallet) {
    throw new Error('Wallet versions are not supported in this build');
  }

  const resolvedIsTestnetSubwalletId = isTestnetSubwalletId ?? getIsTestnetSubwalletId(network, version);
  const newAccount: ApiAccountWithChain<'ton'> = {
    ...account,
    byChain: {
      ton: getOtherVersionWallet(network, account.byChain.ton, version, resolvedIsTestnetSubwalletId),
    },
  };

  if (version === 'telegram') {
    const { address, publicKey } = newAccount.byChain.ton;
    if (!publicKey) {
      return { error: ApiTransactionError.TelegramWalletPublicKeyMismatch };
    }

    const telegramInfo = await getTelegramWalletInfo(
      network,
      address,
      hexToBytes(publicKey),
      resolvedIsTestnetSubwalletId,
    );
    if (!telegramInfo.isTelegramWallet) {
      return { error: ApiTransactionError.TelegramWalletContractMismatch };
    }
    if (telegramInfo.isPublicKeyMismatch) {
      return { error: ApiTransactionError.TelegramWalletPublicKeyMismatch };
    }
  }

  const accounts = await fetchStoredAccounts();
  const existingAccount = Object.entries(accounts).find(([, account]) => {
    return account.byChain.ton?.address === newAccount.byChain.ton.address && account.type === newAccount.type;
  });

  if (existingAccount) {
    return {
      isNew: false,
      accountId: existingAccount[0],
    };
  }

  // Every version of a wallet has the same key, so the token of the current one fits
  const accountToSave = newAccount.type === 'ledger' || newAccount.type === 'view'
    ? newAccount
    : withTonAuthToken(newAccount, account.byChain.ton.authToken);
  const newAccountId = await addAccount(network, accountToSave, 'subwallet');

  return {
    isNew: true,
    accountId: newAccountId,
    byChain: getAccountChains(accountToSave),
  };
}

const SETTINGS_SUBWALLET_PAGE_SIZE = 4;

function isGroupedVariantSameAsCurrentAccount(
  account: ApiBip39Account,
  byChain: ApiGroupedWalletVariant['byChain'],
) {
  for (const chain of Object.keys(byChain) as ApiChain[]) {
    const entry = byChain[chain];
    if (!entry) return false;
    if (account.byChain[chain]?.address !== entry.wallet.address) {
      return false;
    }
  }
  return true;
}

async function maybeMigrateSolanaDerivation(
  accountId: string,
  account: ApiBip39Account,
  pageGroups: ApiGroupedWalletVariant[],
) {
  const solanaAccount = account.byChain.solana;
  if (!solanaAccount?.address || solanaAccount.derivation) return;

  for (const group of pageGroups) {
    const sol = group.byChain.solana;
    if (!sol?.hasDerivation || sol.wallet.address !== solanaAccount.address) continue;
    const { path, index, label } = sol.wallet.derivation ?? {};
    if (path === undefined || typeof index !== 'number') continue;

    await updateStoredWallet(accountId, 'solana', {
      derivation: { path, index, ...(label !== undefined && { label }) },
    });

    break;
  }
}

export async function getWalletVariants(
  accountId: string,
  page: number,
  mnemonic: string[],
): Promise<ApiGroupedWalletVariant[] | { error: ApiAnyDisplayError }> {
  if (!mnemonic?.length) {
    return { error: ApiCommonError.Unexpected };
  }

  const account = await fetchStoredAccount<ApiBip39Account>(accountId);

  if (account.type !== 'bip39') {
    return { error: ApiCommonError.Unexpected };
  }

  const { network } = parseAccountId(accountId);

  const offset = page * SETTINGS_SUBWALLET_PAGE_SIZE;
  const pageGroups: ApiGroupedWalletVariant[] = [];

  const knownChains = getSupportedChains();
  const seed = mnemonicToBip39Seed(mnemonic);

  try {
    await Promise.all(Array.from({ length: SETTINGS_SUBWALLET_PAGE_SIZE }, async (_, i) => {
      const index = offset + i;
      const byChain: ApiGroupedWalletVariant['byChain'] = {};
      let anyPositive = false;

      await Promise.all(knownChains.map(async (chain) => {
        const parentWallet = account.byChain[chain];

        if (!parentWallet) return;

        const config = getChainConfig(chain);

        if (config.chainStandard && config.chainStandard !== chain) {
          return;
        }

        let pathTemplate = parentWallet.derivation?.path;

        if (!pathTemplate) {
          pathTemplate = getChainConfig(chain).defaultDerivationPath;
        }

        if (!pathTemplate) {
          return { error: ApiCommonError.Unexpected };
        }

        const derivation: ApiDerivation = {
          path: pathTemplate,
          index,
          label: parentWallet.derivation?.label,
        };

        const wallets = await chains[chain].getWalletFromBip39Seed(network, seed, derivation);
        const wallet = wallets[0];

        if (!wallet) {
          return { error: ApiCommonError.Unexpected };
        }

        const { index: _walletIndex, ...walletRest } = wallet;

        if (chain === 'ton') {
          const foundAccount: ApiBip39Account = { type: 'bip39', byChain: { ton: wallet as ApiTonWallet } };
          const authToken = await buildTonBackendAuthToken(mnemonic, foundAccount, seed);
          if (authToken) foundWalletAuthTokens.set((wallet as ApiTonWallet).publicKey!, authToken);
        }

        if (config.chainStandard) {
          const crosschainAssets = await chains[chain]
            .crosschain!.fetchCrosschainAccountAssets(network, walletRest.address, () => {});

          if (Object.values(crosschainAssets).some((balance) => balance > 0n)) {
            anyPositive = true;
          }

          const crosschainAssetsByChain = new Map<ApiChain, ApiBalanceByTokenId>();

          for (const [tokenId, balance] of Object.entries(crosschainAssets)) {
            const assetChain = getChainByTokenId(tokenId);

            if (!knownChains.includes(assetChain)) {
              continue;
            }

            crosschainAssetsByChain.set(assetChain, {
              ...crosschainAssetsByChain.get(assetChain),
              [tokenId]: balance,
            });
          }

          const chainsByStandard = getChainsByStandard(config.chainStandard);

          for (const chainOfStandard of chainsByStandard) {
            byChain[chainOfStandard] = {
              wallet: walletRest as Omit<ApiWalletByChain[typeof chainOfStandard], 'index'>,
              balancesByTokenId: crosschainAssetsByChain.get(chainOfStandard) ?? {},
              hasDerivation: true,
            };
          }
        } else {
          const balancesByTokenId = await getWalletAssetsViaDataSource(
            network,
            chain,
            walletRest.address,
            () => {},
          );

          if (Object.values(balancesByTokenId).some((balance) => balance > 0n)) anyPositive = true;

          byChain[chain] = {
            wallet: walletRest as Omit<ApiWalletByChain[typeof chain], 'index'>,
            balancesByTokenId,
            hasDerivation: true,
          };
        }
      }));

      if (!anyPositive || isGroupedVariantSameAsCurrentAccount(account, byChain)) {
        return;
      }

      pageGroups.push({
        index,
        byChain,
      });
    }));
  } finally {
    seed.fill(0);
  }

  pageGroups.sort((a, b) => a.index - b.index);

  if (onUpdate) {
    sendUpdateTokens(onUpdate);
  }

  if (page === 0) {
    await maybeMigrateSolanaDerivation(accountId, account, pageGroups);
  }

  return pageGroups;
}

function getNextSubWalletIndex(
  account: ApiBip39Account,
  siblings: ApiAccountAny[],
  chainKeys: ApiChain[],
) {
  const parentIndices = chainKeys
    .map((chain) => account.byChain[chain]?.derivation?.index)
    .filter((index): index is number => typeof index === 'number');

  let nextIndex = (parentIndices.length ? Math.max(...parentIndices) : -1) + 1;

  while (siblings.some((sibling) => {
    if (sibling.type !== 'bip39') return false;

    return chainKeys.some((chain) => {
      const parentPath = account.byChain[chain]?.derivation?.path;
      const siblingDerivation = sibling.byChain[chain]?.derivation;

      return Boolean(
        parentPath
        && siblingDerivation?.path === parentPath
        && siblingDerivation.index === nextIndex,
      );
    });
  })) {
    nextIndex += 1;
  }

  return nextIndex;
}

export async function createSubWallet(accountId: string, enclaveToken: string) {
  let seed: Uint8Array | undefined;

  try {
    // The same password can start a migration, and a wallet copied from a parent it has not upgraded would miss chains
    await secretMigrationRun;
    const account = await fetchStoredAccount<ApiBip39Account>(accountId);

    if (account.type !== 'bip39') {
      return { error: ApiCommonError.Unexpected };
    }

    const mnemonic = await getMnemonic(accountId, enclaveToken);

    if (!mnemonic) {
      return { error: ApiCommonError.InvalidPassword };
    }

    if (isMnemonicPrivateKey(mnemonic)) {
      return { error: ApiCommonError.Unexpected };
    }

    const { network } = parseAccountId(accountId);
    const stored = await fetchStoredAccounts();

    const siblings = Object.entries(stored).filter(([id, acc]) => {
      if (acc.type !== 'bip39') return false;

      return parseAccountId(id).network === network;
    }).map(([, acc]) => acc);

    const chainKeys = getOrderedAccountChains(account.byChain);
    const hasParentDerivation = chainKeys.some((c) => account.byChain[c]?.derivation);

    if (!hasParentDerivation) {
      return { error: ApiCommonError.Unexpected };
    }

    const newIndex = getNextSubWalletIndex(account, siblings, chainKeys);
    const newByChain: ApiBip39Account['byChain'] = {};
    seed = mnemonicToBip39Seed(mnemonic);

    for (const chain of chainKeys) {
      const parentWallet = account.byChain[chain]!;

      let pathTemplate = parentWallet.derivation?.path;
      if (!pathTemplate) {
        pathTemplate = getChainConfig(chain).defaultDerivationPath;
      }

      const derivation: ApiDerivation | undefined = pathTemplate
        ? {
          path: pathTemplate,
          index: newIndex,
          label: parentWallet.derivation?.label,
        }
        : undefined;

      const wallets = await chains[chain].getWalletFromBip39Seed(network, seed, derivation);
      const wallet = wallets[0];

      if (!wallet) {
        return { error: ApiCommonError.Unexpected };
      }

      (newByChain as Record<ApiChain, ApiWalletByChain[ApiChain]>)[chain] = {
        ...getWalletForReplacement(chain, parentWallet),
        ...getWalletForReplacement(chain, wallet),
        index: parentWallet.index,
      } as ApiWalletByChain[typeof chain];
    }

    const duplicateEntry = Object.entries(stored).find(([id, acc]) => {
      if (id === accountId || acc.type === 'view') return false;
      if (parseAccountId(id).network !== network) return false;

      const sameAddresses = chainKeys.every((c) => acc.byChain[c]?.address === newByChain[c]?.address);

      const hasDerivationIndexToMatch = chainKeys.some(
        (c) => typeof newByChain[c]?.derivation?.index === 'number',
      );

      const sameDerivationIndex = hasDerivationIndexToMatch && chainKeys.every((c) => {
        const nextIdx = newByChain[c]?.derivation?.index;

        if (typeof nextIdx !== 'number') return true;

        return acc.byChain[c]?.derivation?.index === nextIdx;
      });

      return sameAddresses || sameDerivationIndex;
    });

    if (duplicateEntry) {
      logDebugError('Duplicate account found (createSubWallet)', duplicateEntry);

      void activateAccount(duplicateEntry[0]);

      return { isNew: false as const, accountId: duplicateEntry[0] };
    }

    const newAccountData: ApiBip39Account = {
      type: 'bip39',
      byChain: newByChain,
    };

    const authToken = await buildTonBackendAuthToken(mnemonic, newAccountData, seed);
    if (authToken) {
      newAccountData.byChain = {
        ...newAccountData.byChain,
        ton: { ...newAccountData.byChain.ton!, authToken },
      };
    }

    const newAccountId = await addAccount(network, newAccountData, 'subwallet');

    for (const chain of chainKeys) {
      const w = newByChain[chain]!;

      onUpdate({
        type: 'updateAccount',
        accountId: newAccountId,
        chain,
        address: w.address,
        ...(w.derivation && { derivation: w.derivation }),
      });
    }

    void activateAccount(newAccountId, undefined, true);

    return {
      isNew: true as const,
      accountId: newAccountId,
      byChain: getAccountChains(newAccountData),
    };
  } catch (err) {
    return handleServerError(err);
  } finally {
    seed?.fill(0);
  }
}

export async function addSubWallet(
  accountId: string,
  partialByChain: Partial<Record<ApiChain, Omit<ApiWalletByChain[ApiChain], 'index'>>>,
  options?: { suppressActivation?: boolean },
) {
  const account = await fetchStoredAccount<ApiBip39Account>(accountId);

  if (account.type !== 'bip39') {
    return { error: ApiCommonError.Unexpected };
  }

  const { network } = parseAccountId(accountId);
  const accounts = await fetchStoredAccounts();
  const chainKeys = Object.keys(partialByChain) as ApiChain[];

  if (!chainKeys.length) {
    return { error: ApiCommonError.Unexpected };
  }

  const duplicate = Object.entries(accounts).find(([id, acc]) => {
    if (id === accountId || acc.type === 'view') return false;
    if (parseAccountId(id).network !== network) return false;

    return chainKeys.every((c) => acc.byChain[c]?.address === partialByChain[c]?.address);
  });

  if (duplicate) {
    logDebugError('Duplicate account found', duplicate);

    if (!options?.suppressActivation) {
      void activateAccount(duplicate[0]);
    }

    return { isNew: false as const, accountId: duplicate[0] };
  }

  const newByChain: ApiBip39Account['byChain'] = { ...account.byChain };

  for (const chain of chainKeys) {
    const parentWallet = account.byChain[chain]!;
    const newWallet = partialByChain[chain]!;

    (newByChain as Record<ApiChain, ApiWalletByChain[ApiChain]>)[chain] = {
      ...getWalletForReplacement(chain, parentWallet),
      ...getWalletForReplacement(chain, newWallet),
      index: parentWallet.index,
      publicKey: newWallet.publicKey || parentWallet.publicKey,
    } as ApiWalletByChain[typeof chain]; // merged chain wallet shapes differ per chain
  }

  const newAccountData = withTonAuthToken<ApiBip39Account>(
    { type: 'bip39', byChain: newByChain },
    foundWalletAuthTokens.get(newByChain.ton?.publicKey ?? ''),
  );

  const newAccountId = await addAccount(network, newAccountData, 'subwallet');

  for (const chain of chainKeys) {
    const w = newByChain[chain]!;

    onUpdate({
      type: 'updateAccount',
      accountId: newAccountId,
      chain,
      address: w.address,
      ...(w.derivation && { derivation: w.derivation }),
    });
  }

  if (!options?.suppressActivation) {
    void activateAccount(newAccountId, undefined, true);
  }

  return {
    isNew: true as const,
    accountId: newAccountId,
    byChain: getAccountChains(newAccountData),
  };
}

type AddSubWalletOkResult = Extract<Awaited<ReturnType<typeof addSubWallet>>, { accountId: string }>;

function isSubWalletAddError(
  result: Awaited<ReturnType<typeof addSubWallet>>,
): result is { error: ApiCommonError } {
  return Boolean(result && typeof result === 'object' && 'error' in result && !('isNew' in result));
}

export async function addAllFoundSubwallets(
  accountId: string,
  foundWallets: (Partial<Record<ApiChain, Omit<ApiWalletByChain[ApiChain], 'index'>>>)[],
): Promise<{ error: ApiCommonError | ApiAnyDisplayError } | { results: AddSubWalletOkResult[] }> {
  try {
    const walletsToAdd = foundWallets.filter((w) => Object.keys(w).length > 0);

    if (!walletsToAdd.length) {
      return { error: ApiCommonError.Unexpected };
    }

    const results: AddSubWalletOkResult[] = [];

    for (let i = 0; i < walletsToAdd.length; i++) {
      const suppressActivation = i !== walletsToAdd.length - 1;

      const result = await addSubWallet(accountId, walletsToAdd[i], { suppressActivation });

      if (isSubWalletAddError(result)) {
        return result;
      }

      results.push(result);
    }

    return { results };
  } catch (err) {
    return handleServerError(err);
  }
}

/** In explorer mode, we don't need to store all data, only current account, so we clear the storage  */
export async function clearStorageForExplorerMode() {
  const currentAccountId = await storage.getItem('currentAccountId');
  const accounts = await storage.getItem('accounts') as Record<string, ApiAccountAny> | undefined;
  for (const chain of Object.values(chains)) {
    if (chain.dns) await chain.dns.clearCache();
  }
  await storage.clear();

  if (currentAccountId && accounts?.[currentAccountId]) {
    await storage.setItem('accounts', { [currentAccountId]: accounts[currentAccountId] });
    await Promise.all(Object.keys(accounts)
      .filter((accountId) => accountId !== currentAccountId)
      .map(async (accountId) => {
        await removePollingAccount(accountId);
        await removeExplorerNftSyncSnapshots(accountId);
      }));
  } else {
    await removeAllPollingAccounts();
    await removeExplorerNftSyncSnapshots();
  }
}

async function removeExplorerNftSyncSnapshots(accountId?: string) {
  try {
    await removeNftSyncSnapshots(accountId);
  } catch (err) {
    logDebugError('clearStorageForExplorerMode', err);
  }
}
