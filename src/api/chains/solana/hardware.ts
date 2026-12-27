import type { SignatureBytes, TransactionPartialSigner } from '@solana/kit';

import type { ApiAnyDisplayError, ApiNetwork, ApiSolanaWallet } from '../../types';

import { fetchStoredWallet } from '../../common/accounts';
import { getWalletBalance } from './wallet';

export async function getWalletsFromLedgerAndLoadBalance(
  network: ApiNetwork,
  accountIndices: number[],
): Promise<{ wallet: ApiSolanaWallet; balance: bigint }[] | { error: ApiAnyDisplayError }> {
  const { getLedgerSolanaWallets } = await importLedger();
  const wallets = await getLedgerSolanaWallets(accountIndices);
  if ('error' in wallets) return wallets;

  return Promise.all(wallets.map(async (wallet) => ({
    wallet,
    balance: await getWalletBalance(network, wallet.address),
  })));
}

export async function verifyLedgerWalletAddress(accountId: string): Promise<string | { error: ApiAnyDisplayError }> {
  const [wallet, { verifyLedgerSolanaAddress }] = await Promise.all([
    fetchStoredWallet(accountId, 'solana'),
    importLedger(),
  ]);

  return verifyLedgerSolanaAddress(wallet);
}

export async function getIsLedgerAppOpen(): Promise<boolean | { error: ApiAnyDisplayError }> {
  const { isLedgerSolanaAppOpen } = await importLedger();
  return isLedgerSolanaAppOpen();
}

/** Lets `sign` sign transactions of the wallet with the device, and returns what `sign` returns */
export async function signWithLedger<T>(
  wallet: ApiSolanaWallet,
  sign: (signer: TransactionPartialSigner) => Promise<T>,
): Promise<T | { error: ApiAnyDisplayError }> {
  const { signWithLedger: signWithDevice } = await importLedger();
  return signWithDevice(wallet, sign);
}

/** Shows the transactions on the device, one after another, and returns the signatures of their messages */
export async function signTransactionMessagesWithLedger(
  wallet: ApiSolanaWallet,
  messages: ArrayLike<number>[],
): Promise<SignatureBytes[] | { error: ApiAnyDisplayError }> {
  const { signLedgerSolanaTransactionMessages } = await importLedger();
  return signLedgerSolanaTransactionMessages(wallet, messages);
}

function importLedger() {
  if (process.env.NO_LEDGER === '1') throw new Error('Ledger is disabled');

  return import('./ledger');
}
