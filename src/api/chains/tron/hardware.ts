import type { ApiAnyDisplayError, ApiNetwork, ApiTronWallet } from '../../types';

import { fetchStoredWallet } from '../../common/accounts';
import { getWalletBalance } from './wallet';

export async function getWalletsFromLedgerAndLoadBalance(
  network: ApiNetwork,
  accountIndices: number[],
): Promise<{ wallet: ApiTronWallet; balance: bigint }[] | { error: ApiAnyDisplayError }> {
  const { getLedgerTronWallets } = await importLedger();
  const wallets = await getLedgerTronWallets(accountIndices);
  if ('error' in wallets) return wallets;

  return Promise.all(wallets.map(async (wallet) => ({
    wallet,
    balance: await getWalletBalance(network, wallet.address),
  })));
}

export async function verifyLedgerWalletAddress(accountId: string): Promise<string | { error: ApiAnyDisplayError }> {
  const [wallet, { verifyLedgerTronAddress }] = await Promise.all([
    fetchStoredWallet(accountId, 'tron'),
    importLedger(),
  ]);

  return verifyLedgerTronAddress(wallet);
}

export async function getIsLedgerAppOpen(): Promise<boolean | { error: ApiAnyDisplayError }> {
  const { isLedgerTronAppOpen } = await importLedger();
  return isLedgerTronAppOpen();
}

/** Returns the transaction with the device's signature */
export async function signTransactionWithLedger<T extends { raw_data_hex: string }>(
  wallet: ApiTronWallet,
  transaction: T,
): Promise<T & { signature: string[] } | { error: ApiAnyDisplayError }> {
  const { signTronTransactionWithLedger } = await importLedger();
  const signature = await signTronTransactionWithLedger(wallet, transaction.raw_data_hex);
  if (typeof signature !== 'string') return signature;

  return { ...transaction, signature: [signature] };
}

function importLedger() {
  if (process.env.NO_LEDGER === '1') throw new Error('Ledger is disabled');

  return import('./ledger');
}
