import type { TransactionRequest } from 'ethers';
import { Transaction, VoidSigner } from 'ethers';

import type { ApiAnyDisplayError, ApiEVMWallet, ApiNetwork, EVMChain } from '../../types';
import type { Eip712TypedDataFields } from './sign';
import type { EvmProvider } from './util/client';

import { fetchStoredWallet } from '../../common/accounts';
import { getWalletBalance } from './wallet';

export async function getWalletsFromLedgerAndLoadBalance(
  chain: EVMChain,
  network: ApiNetwork,
  accountIndices: number[],
): Promise<{ wallet: ApiEVMWallet; balance: bigint }[] | { error: ApiAnyDisplayError }> {
  const { getLedgerEvmWallets } = await importLedger();
  const wallets = await getLedgerEvmWallets(accountIndices);
  if ('error' in wallets) return wallets;

  return Promise.all(wallets.map(async (wallet) => ({
    wallet,
    balance: await getWalletBalance(chain, network, wallet.address),
  })));
}

export async function verifyLedgerWalletAddress(
  chain: EVMChain,
  accountId: string,
): Promise<string | { error: ApiAnyDisplayError }> {
  const [wallet, { verifyLedgerEvmAddress }] = await Promise.all([
    fetchStoredWallet(accountId, chain),
    importLedger(),
  ]);

  return verifyLedgerEvmAddress(wallet);
}

export async function getIsLedgerAppOpen(): Promise<boolean | { error: ApiAnyDisplayError }> {
  const { isLedgerEvmAppOpen } = await importLedger();
  return isLedgerEvmAppOpen();
}

/** Fills in the fields that a signer fills in, and returns the transaction signed by the device, serialized */
export async function signTransactionWithLedger(
  wallet: ApiEVMWallet,
  provider: EvmProvider,
  request: TransactionRequest,
): Promise<string | { error: ApiAnyDisplayError }> {
  const [{ from: _from, ...populated }, { signEvmTransactionWithLedger }] = await Promise.all([
    new VoidSigner(wallet.address, provider).populateTransaction(request),
    importLedger(),
  ]);
  const signed = await signEvmTransactionWithLedger(wallet, Transaction.from(populated));
  if ('error' in signed) return signed;

  return signed.serialized;
}

/** Signs a transaction that has every field filled in, such as one from a dApp */
export async function signFilledTransactionWithLedger(
  wallet: ApiEVMWallet,
  tx: Transaction,
): Promise<Transaction | { error: ApiAnyDisplayError }> {
  const { signEvmTransactionWithLedger } = await importLedger();
  return signEvmTransactionWithLedger(wallet, tx);
}

export async function signMessageWithLedger(
  wallet: ApiEVMWallet,
  message: Uint8Array,
): Promise<string | { error: ApiAnyDisplayError }> {
  const { signEvmMessageWithLedger } = await importLedger();
  return signEvmMessageWithLedger(wallet, message);
}

export async function signTypedDataWithLedger(
  wallet: ApiEVMWallet,
  typedData: Eip712TypedDataFields,
): Promise<string | { error: ApiAnyDisplayError }> {
  const { signEvmTypedDataWithLedger } = await importLedger();
  return signEvmTypedDataWithLedger(wallet, typedData);
}

function importLedger() {
  if (process.env.NO_LEDGER === '1') throw new Error('Ledger is disabled');

  return import('./ledger');
}
