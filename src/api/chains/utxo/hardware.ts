import type { Transaction } from '@scure/btc-signer';

import type { ApiAnyDisplayError, ApiNetwork, ApiUTXOWallet, UTXOChain } from '../../types';
import type { UtxoTransaction } from './types';

import { parseAccountId } from '../../../util/account';
import { getChainConfig } from '../../../util/chain';
import { fetchJson } from '../../../util/fetch';
import { fetchStoredWallet } from '../../common/accounts';
import { hexToBytes } from '../../common/utils';
import { UTXO_RPC_URLS } from './constants';
import { getWalletBalance } from './wallet';

/**
 * Returns the wallets of every address type for each index. The user imports each of them as a separate account, like
 * the funded address types on a recovery phrase import.
 */
export async function getWalletsFromLedgerAndLoadBalance(
  chain: UTXOChain,
  network: ApiNetwork,
  accountIndices: number[],
): Promise<{ wallet: ApiUTXOWallet; balance: bigint }[] | { error: ApiAnyDisplayError }> {
  const { getLedgerUtxoWallets } = await importLedger(chain);
  const wallets = await getLedgerUtxoWallets(chain, network, accountIndices);
  if ('error' in wallets) return wallets;

  return Promise.all(wallets.map(async (wallet) => ({
    wallet,
    balance: await getWalletBalance(chain, network, wallet.address),
  })));
}

export async function verifyLedgerWalletAddress(
  chain: UTXOChain,
  accountId: string,
): Promise<string | { error: ApiAnyDisplayError }> {
  const { network } = parseAccountId(accountId);
  const [wallet, { verifyLedgerUtxoAddress }] = await Promise.all([
    fetchStoredWallet(accountId, chain),
    importLedger(chain),
  ]);

  return verifyLedgerUtxoAddress(chain, network, wallet);
}

export async function getIsLedgerAppOpen(chain: UTXOChain): Promise<boolean | { error: ApiAnyDisplayError }> {
  const { isLedgerUtxoAppOpen } = await importLedger(chain);
  return isLedgerUtxoAppOpen(chain);
}

/** Adds the device's signatures to the transaction and finalizes it */
export async function signTransactionWithLedger(
  chain: UTXOChain,
  network: ApiNetwork,
  wallet: ApiUTXOWallet,
  tx: Transaction,
): Promise<{ error: ApiAnyDisplayError } | undefined> {
  const { signUtxoTransactionWithLedger } = await importLedger(chain);
  const result = await signUtxoTransactionWithLedger(
    chain,
    network,
    wallet,
    tx,
    (txid) => fetchRawTransaction(chain, network, txid),
  );
  if (result) return result;

  tx.finalize();
  return undefined;
}

async function fetchRawTransaction(chain: UTXOChain, network: ApiNetwork, txid: string) {
  const { hex } = await fetchJson<UtxoTransaction>(`${UTXO_RPC_URLS[network](chain)}/api/v2/tx/${txid}`);
  if (!hex) throw new Error(`The node has returned transaction ${txid} without its data`);

  return hexToBytes(hex);
}

function importLedger(chain: UTXOChain) {
  if (process.env.NO_LEDGER === '1') throw new Error('Ledger is disabled');
  if (!getChainConfig(chain).isLedgerSupported) throw new Error(`Ledger is not supported in ${chain}`);

  return import('./ledger');
}
