import type { Address, Base58EncodedBytes, Transaction } from '@solana/kit';
import {
  address,
  getBase58Decoder,
  getBase58Encoder,
  getBase64Decoder,
  getBase64Encoder,
  getTransactionDecoder,
  getTransactionEncoder,
} from '@solana/kit';
import nacl from 'tweetnacl';

import type { DappProtocolType, UnifiedSignDataPayload } from '../../dappProtocols';
import type { ApiAnyDisplayError, ApiNetwork, ApiSignedTransfer, ApiSolanaWallet } from '../../types';
import { ApiCommonError } from '../../types';

import { parseAccountId } from '../../../util/account';
import { fetchMaybeLedgerWallet } from '../../common/accounts';
import { fetchPrivateKeyString, getSignerFromPrivateKey } from './auth';
import { signTransactionMessagesWithLedger } from './hardware';
import { getSignDataRefusal } from './signData';

export async function signPayload(
  accountId: string,
  payloadToSign: UnifiedSignDataPayload,
  enclaveToken?: string,
): Promise<{ result: string } | { error: ApiAnyDisplayError }> {
  // The Solana app signs only transactions and off-chain messages, whose header a dApp doesn't expect in the signature
  if (await fetchMaybeLedgerWallet(accountId, 'solana')) return { error: ApiCommonError.Unexpected };

  if (enclaveToken === undefined) return { error: ApiCommonError.InvalidPassword };

  if (payloadToSign.type !== 'binary' || getSignDataRefusal(payloadToSign)) {
    return { error: ApiCommonError.Unexpected };
  }

  const { network } = parseAccountId(accountId);

  const privateKey = await fetchPrivateKeyString(accountId, enclaveToken);
  if (!privateKey) return { error: ApiCommonError.InvalidPassword };

  const signer = getSignerFromPrivateKey(network, privateKey);

  const messageBytes = new Uint8Array(getBase58Encoder().encode(payloadToSign.bytes));

  const signature = nacl.sign.detached(messageBytes, signer.secretKey);

  const isValid = nacl.sign.detached.verify(messageBytes, signature, signer.publicKeyBytes);

  if (!isValid) {
    return { error: ApiCommonError.InvalidPassword };
  }

  return { result: getBase58Decoder().decode(signature) };
}

export function partiallySignTransaction(
  network: ApiNetwork,
  privateKey: string,
  transaction: string,
): { signedBytes: Uint8Array; signatureBytes: Uint8Array } {
  const decodedTransaction = decodeTransaction(transaction);

  const signer = getSignerFromPrivateKey(network, privateKey);

  const signatureBytes = nacl.sign.detached(new Uint8Array(decodedTransaction.messageBytes), signer.secretKey);

  return { signedBytes: encodeWithSignature(decodedTransaction, signer.address, signatureBytes), signatureBytes };
}

export async function signTransfers(
  accountId: string,
  transactions: string[],
  enclaveToken?: string,
  isLegacyOutput?: boolean,
): Promise<ApiSignedTransfer<DappProtocolType.WalletConnect>[] | { error: ApiAnyDisplayError }> {
  const ledgerWallet = await fetchMaybeLedgerWallet(accountId, 'solana');
  if (ledgerWallet) return signTransfersWithLedger(ledgerWallet, transactions, isLegacyOutput);

  if (enclaveToken === undefined) return { error: ApiCommonError.InvalidPassword };

  const { network } = parseAccountId(accountId);

  const privateKey = await fetchPrivateKeyString(accountId, enclaveToken);
  if (!privateKey) return { error: ApiCommonError.InvalidPassword };

  return transactions.flatMap((transaction) =>
    signTransferWithPrivateKey(network, privateKey, transaction, isLegacyOutput),
  );
}

export function signTransfer(accountId: string, transaction: string, enclaveToken?: string, isLegacyOutput?: boolean) {
  return signTransfers(accountId, [transaction], enclaveToken, isLegacyOutput);
}

function signTransferWithPrivateKey(
  network: ApiNetwork,
  privateKey: string,
  transaction: string,
  isLegacyOutput?: boolean,
): ApiSignedTransfer<DappProtocolType.WalletConnect>[] {
  const { signedBytes, signatureBytes } = partiallySignTransaction(network, privateKey, transaction);
  return serializeSignedTransfer(signedBytes, signatureBytes, isLegacyOutput);
}

/** Shows every transaction on the device, one after another, and adds the device's signatures to them */
async function signTransfersWithLedger(
  wallet: ApiSolanaWallet,
  transactions: string[],
  isLegacyOutput?: boolean,
): Promise<ApiSignedTransfer<DappProtocolType.WalletConnect>[] | { error: ApiAnyDisplayError }> {
  const decodedTransactions = transactions.map(decodeTransaction);
  const signatures = await signTransactionMessagesWithLedger(
    wallet,
    decodedTransactions.map(({ messageBytes }) => messageBytes),
  );
  if ('error' in signatures) return signatures;

  return decodedTransactions.flatMap((decodedTransaction, i) => {
    const signedBytes = encodeWithSignature(decodedTransaction, address(wallet.address), signatures[i]);
    return serializeSignedTransfer(signedBytes, signatures[i], isLegacyOutput);
  });
}

function decodeTransaction(transaction: string) {
  return getTransactionDecoder().decode(getBase64Encoder().encode(transaction));
}

function encodeWithSignature(transaction: Transaction, signerAddress: Address, signatureBytes: Uint8Array) {
  const signedTransaction = Object.freeze({
    ...transaction,
    signatures: Object.freeze({
      ...transaction.signatures,
      [signerAddress]: signatureBytes,
    }),
  });

  return new Uint8Array(getTransactionEncoder().encode(signedTransaction));
}

function serializeSignedTransfer(
  signedBytes: Uint8Array,
  signatureBytes: Uint8Array,
  isLegacyOutput?: boolean,
): ApiSignedTransfer<DappProtocolType.WalletConnect>[] {
  const outputDecoder = isLegacyOutput ? getBase58Decoder() : getBase64Decoder();

  const serializedTransaction = outputDecoder.decode(signedBytes) as Base58EncodedBytes;
  const serializedSignature = outputDecoder.decode(signatureBytes);

  return [{
    chain: 'solana',
    payload: {
      signature: serializedSignature,
      signedTx: serializedTransaction,
    },
  }];
}
