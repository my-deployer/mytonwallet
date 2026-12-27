import type {
  ApiChain, ApiNetwork, ApiPerpsDepositReceipt, ApiProviderPaymentProof,
  ApiSubmitGasfullTransferOptions, ApiSubmitGasfullTransferResult,
} from '../types';
import { EvmSmartAccountError } from '../types';

import { DAY } from '../../util/dateFormat';
import { logDebugError } from '../../util/logs';
import { storage } from '../storages';

/**
 * A signed payment to a provider's deposit address whose broadcast has no known outcome,
 * and the on-chain condition that makes it unusable a second time. Only public identifiers are stored.
 */
export type RecordedPayment = { origin: ApiChain; proof: ApiProviderPaymentProof; retryKey?: string };

type Payment = NonNullable<ApiSubmitGasfullTransferOptions['providerPayment']>;
type BroadcastResult = ApiSubmitGasfullTransferResult | { error: string };

export function getProviderPaymentKey(network: ApiNetwork, address: string) {
  if (!globalThis.navigator?.locks) throw new Error('PerpsUnavailable');
  return `providerPayment:${network}:${address.toLowerCase()}` as const;
}

function getDepositReceiptsKey(network: ApiNetwork, address: string) {
  return `perpsDepositReceipts:${network}:${address.toLowerCase()}` as const;
}

/** Runs `run` while no other provider payment of the wallet is being sent. If one is, answers `UserOperationPending` */
export function withProviderPaymentLock<T>(
  network: ApiNetwork, address: string, run: () => Promise<T>,
): Promise<T | { error: string }> {
  return navigator.locks.request(getProviderPaymentKey(network, address), { ifAvailable: true }, (lock) => (
    lock ? run() : { error: EvmSmartAccountError.UserOperationPending }
  ));
}

export function readRecordedPayment(network: ApiNetwork, address: string): Promise<RecordedPayment | undefined> {
  return storage.getItem(getProviderPaymentKey(network, address), true);
}

/** An unreadable chain state counts as pending, so a second payment never starts on a guess */
export async function hasPendingProviderPayment(network: ApiNetwork, address: string) {
  const recorded = await readRecordedPayment(network, address);
  if (!recorded) return false;

  try {
    const { default: chains } = await import('../chains');
    return await chains[recorded.origin].isProviderPaymentPending(network, recorded.proof);
  } catch (err) {
    logDebugError('hasPendingProviderPayment', err);
    return true;
  }
}

/** A review that starts while an earlier EVM payment is unresolved can only replace that payment */
export async function getProviderPaymentRetryHash(network: ApiNetwork, address: string) {
  const recorded = await readRecordedPayment(network, address);
  if (!recorded || !('nonce' in recorded.proof)) return undefined;
  return await hasPendingProviderPayment(network, address) ? recorded.proof.txId : undefined;
}

/**
 * A signed standalone deposit whose history row the SDK may not have given yet: the app closed before listing it,
 * or its two-factor request was approved while nothing followed it.
 */
export type StoredReceipt = ApiPerpsDepositReceipt & {
  txId: string;
  timestamp: number;
  mfaRequestHash?: string;
};

async function readDepositReceipts(network: ApiNetwork, address: string): Promise<StoredReceipt[]> {
  return await storage.getItem(getDepositReceiptsKey(network, address), true) ?? [];
}

/**
 * Offers every receipt to `list`, which answers `true` once it gave the history row, `false` while the row cannot be
 * given yet, and `undefined` for a receipt of another account. A listed receipt and one older than a day are dropped.
 * Returns how many receipts still wait. A payment being sent holds the lock, so its receipt waits for the next call.
 */
export async function listDepositReceipts(
  network: ApiNetwork, address: string, list: (receipt: StoredReceipt) => Promise<boolean | undefined>,
) {
  const stored = await readDepositReceipts(network, address);
  if (!stored.length) return 0;
  const waiting = await withProviderPaymentLock(network, address, async () => {
    const receipts = await readDepositReceipts(network, address);
    const now = Date.now();
    const keep: StoredReceipt[] = [];
    let count = 0;
    for (const receipt of receipts) {
      if (now - receipt.timestamp >= DAY) continue;
      const isListed = await list(receipt).catch((err: unknown) => {
        logDebugError('listDepositReceipts', err);
        return false;
      });
      if (isListed) continue;
      keep.push(receipt);
      if (isListed === false) count++;
    }
    if (keep.length !== receipts.length) await writeDepositReceipts(network, address, keep);
    return count;
  });
  return typeof waiting === 'number' ? waiting : stored.length;
}

/** The wallet lock serializes receipt edits with signing and with settlement */
async function saveDepositReceipt(
  network: ApiNetwork, address: string, swapId: string, receipt?: StoredReceipt,
) {
  const receipts = await readDepositReceipts(network, address);
  const keep = receipts.filter((item) => item.deposit.swapId !== swapId);
  if (receipt) keep.push(receipt);
  await writeDepositReceipts(network, address, keep);
}

function writeDepositReceipts(network: ApiNetwork, address: string, receipts: StoredReceipt[]) {
  const key = getDepositReceiptsKey(network, address);
  return receipts.length ? storage.setItem(key, receipts) : storage.removeItem(key);
}

/**
 * Broadcasts a signed transfer. A provider payment is recorded first, before the first network call that can move
 * funds; `getRecord` is read only then.
 */
export async function broadcastProviderPayment(
  network: ApiNetwork, deposit: Payment | undefined,
  getRecord: () => RecordedPayment, broadcast: () => Promise<BroadcastResult>,
): Promise<BroadcastResult> {
  if (!deposit) return broadcast();

  const record = getRecord();
  const { address } = deposit;
  return withProviderPaymentLock(network, address, async () => {
    let previous: RecordedPayment | undefined;
    if (await hasPendingProviderPayment(network, address)) {
      previous = await readRecordedPayment(network, address);
      // The chain can accept at most one transaction spending this same outpoint or wallet sequence
      if (!record.retryKey || previous?.origin !== record.origin || previous.retryKey !== record.retryKey) {
        return { error: EvmSmartAccountError.UserOperationPending };
      }
    }
    return sendProviderPayment(network, deposit, record, previous, broadcast);
  });
}

/**
 * Runs under the wallet lock. Saves the replay guard, then broadcasts. A refused payment puts back `previous`,
 * the unresolved payment this one replaces, and an unknown outcome keeps the guard.
 */
export async function sendProviderPayment(
  network: ApiNetwork, deposit: Payment, record: RecordedPayment, previous: RecordedPayment | undefined,
  broadcast: () => Promise<BroadcastResult>,
): Promise<BroadcastResult> {
  const { address, expiresAt } = deposit;
  const key = getProviderPaymentKey(network, address);
  const txId = record.proof.txId;
  if (Date.now() >= expiresAt) throw new Error('PerpsQuoteExpired');
  await storage.setItem(key, record);
  const release = () => (previous ? storage.setItem(key, previous) : storage.removeItem(key));

  const receipt = deposit.receipt && { ...deposit.receipt, txId, timestamp: Date.now() };
  try {
    if (receipt) await saveDepositReceipt(network, address, receipt.deposit.swapId, receipt);
  } catch (err) {
    await release();
    throw err;
  }
  if (Date.now() >= expiresAt) {
    await release();
    if (receipt) await saveDepositReceipt(network, address, receipt.deposit.swapId);
    throw new Error('PerpsQuoteExpired');
  }
  let result;
  try {
    result = await broadcast();
  } catch {
    return { isPending: true, txId, msgHashForCexSwap: txId };
  }
  if ('error' in result) {
    await release();
    if (receipt) await saveDepositReceipt(network, address, receipt.deposit.swapId);
    return result;
  }
  // A sent payment is in the history, so another one is the user's choice and not a blind retry.
  // If the cleanup fails, the next payment waits for this one on chain.
  try {
    await storage.removeItem(key);
  } catch (err) {
    logDebugError('sendProviderPayment', err);
  }
  if (receipt && result.mfaRequestHash) {
    await saveDepositReceipt(network, address, receipt.deposit.swapId, {
      ...receipt, mfaRequestHash: result.mfaRequestHash,
    }).catch((err: unknown) => logDebugError('saveDepositMfaRequest', err));
  }
  return result;
}
