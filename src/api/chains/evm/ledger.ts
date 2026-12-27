/*
 * This file must be imported dynamically via import().
 * This is needed to reduce the app size when Ledger is not used.
 *
 * The Ethereum app signs for every EVM chain. Ledger wallets of EVM chains are the addresses of Ledger Live's
 * accounts, `m/44'/60'/<index>'/0/0`.
 *
 * The protocol of the app: https://github.com/LedgerHQ/app-ethereum/blob/develop/doc/ethapp.adoc
 */

import type { Transaction } from 'ethers';
import {
  computeAddress,
  encodeRlp,
  getBytes,
  hashMessage,
  recoverAddress,
  Signature,
  SigningKey,
  toBeArray,
  TypedDataEncoder,
} from 'ethers';

import type { ApiDerivation, ApiEVMWallet } from '../../types';
import type { Eip712TypedDataFields } from './sign';
import { ApiHardwareError } from '../../types';

import { handleLedgerAppError, isLedgerAppOpen, ledgerTransport, serializeLedgerPath } from '../../common/ledger';

const CLA = 0xe0;
const INS_GET_ADDRESS = 0x02;
const INS_SIGN_TRANSACTION = 0x04;
const INS_GET_APP_CONFIGURATION = 0x06;
const INS_SIGN_PERSONAL_MESSAGE = 0x08;
const INS_SIGN_EIP712 = 0x0c;
const P1_SILENT = 0x00;
const P1_DISPLAY = 0x01;
const P1_FIRST_CHUNK = 0x00;
const P1_NEXT_CHUNK = 0x80;
const P2_NONE = 0x00;
/** The device takes the hashes of the domain and of the message: the form of EIP-712 that every model signs */
const P2_EIP712_HASHES = 0x00;

const PATH_TEMPLATE = `m/44'/60'/{index}'/0/0`;
const APP_NAMES = ['Ethereum'];
/** The app answers it to data that it can't show while blind signing is off */
const SW_BLIND_SIGNING_DISABLED = 0x6a80;
/** The length of the chunks that Ledger's own client sends, which leaves room for the end of a legacy transaction */
const CHUNK_LENGTH = 150;

export async function getLedgerEvmWallets(indices: number[]): Promise<ApiEVMWallet[] | { error: ApiHardwareError }> {
  try {
    const wallets: ApiEVMWallet[] = [];

    // The device answers one command at a time, so the commands go one by one
    for (const index of indices) {
      const derivation = { path: PATH_TEMPLATE, index };
      const { address, publicKey } = await getDeviceKey(getPath(derivation));
      wallets.push({ address, publicKey, index, derivation });
    }

    return wallets;
  } catch (err) {
    return handleLedgerAppError(err);
  }
}

export async function verifyLedgerEvmAddress(wallet: ApiEVMWallet): Promise<string | { error: ApiHardwareError }> {
  try {
    const path = getWalletPath(wallet);

    if (!isSameAddress((await getDeviceKey(path)).address, wallet.address)) {
      return { error: ApiHardwareError.WrongDevice };
    }

    return (await getDeviceKey(path, true)).address;
  } catch (err) {
    return handleLedgerAppError(err);
  }
}

export function isLedgerEvmAppOpen() {
  return isLedgerAppOpen(APP_NAMES, () => ledgerTransport.send(CLA, INS_GET_APP_CONFIGURATION, 0x00, 0x00));
}

/** Shows the transaction on the device and adds the device's signature to it */
export async function signEvmTransactionWithLedger(
  wallet: ApiEVMWallet,
  tx: Transaction,
): Promise<Transaction | { error: ApiHardwareError }> {
  const signature = await signOnDevice(
    wallet,
    INS_SIGN_TRANSACTION,
    P2_NONE,
    (path) => splitTransaction(path, tx),
    tx.unsignedHash,
  );
  if ('error' in signature) return signature;

  tx.signature = signature;
  return tx;
}

/** Signs the message as `personal_sign` does (EIP-191), and returns the serialized signature */
export async function signEvmMessageWithLedger(
  wallet: ApiEVMWallet,
  message: Uint8Array,
): Promise<string | { error: ApiHardwareError }> {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(message.length);

  const signature = await signOnDevice(
    wallet,
    INS_SIGN_PERSONAL_MESSAGE,
    P2_NONE,
    (path) => splitIntoChunks(Buffer.concat([serializeLedgerPath(path), length, Buffer.from(message)])),
    hashMessage(message),
  );

  return 'error' in signature ? signature : signature.serialized;
}

/** Signs the typed data as `eth_signTypedData_v4` does (EIP-712), and returns the serialized signature */
export async function signEvmTypedDataWithLedger(
  wallet: ApiEVMWallet,
  { domain, types, message }: Eip712TypedDataFields,
): Promise<string | { error: ApiHardwareError }> {
  const { EIP712Domain, ...typesForSigning } = types;
  const domainHash = getBytes(TypedDataEncoder.hashDomain(domain));
  const messageHash = getBytes(TypedDataEncoder.from(typesForSigning).hash(message));

  const signature = await signOnDevice(
    wallet,
    INS_SIGN_EIP712,
    P2_EIP712_HASHES,
    (path) => [Buffer.concat([serializeLedgerPath(path), Buffer.from(domainHash), Buffer.from(messageHash)])],
    TypedDataEncoder.hash(domain, typesForSigning, message),
  );

  return 'error' in signature ? signature : signature.serialized;
}

/**
 * Sends the chunks of a signing command after checking that the device holds the wallet, and returns the signature
 * of `digest` that the device makes
 */
async function signOnDevice(
  wallet: ApiEVMWallet,
  ins: number,
  p2: number,
  getChunks: (path: string) => Buffer[],
  digest: string,
): Promise<Signature | { error: ApiHardwareError }> {
  try {
    const path = getWalletPath(wallet);
    const { address } = await getDeviceKey(path);

    if (!isSameAddress(address, wallet.address)) {
      return { error: ApiHardwareError.WrongDevice };
    }

    let response = Buffer.alloc(0);

    for (const [i, chunk] of getChunks(path).entries()) {
      response = await ledgerTransport.send(CLA, ins, i === 0 ? P1_FIRST_CHUNK : P1_NEXT_CHUNK, p2, chunk);
    }

    return recoverSignature(digest, response, address);
  } catch (err) {
    return handleLedgerAppError(err, [SW_BLIND_SIGNING_DISABLED]);
  }
}

/** `hexlify` of ethers takes only a `Uint8Array` of its own realm, which a `Buffer` may not be */
function toHex(bytes: Buffer) {
  return `0x${bytes.toString('hex')}`;
}

function getPath({ path, index }: ApiDerivation) {
  return path.replace('{index}', String(index));
}

function getWalletPath(wallet: ApiEVMWallet) {
  return getPath(wallet.derivation ?? { path: PATH_TEMPLATE, index: wallet.index });
}

function isSameAddress(address1: string, address2: string) {
  return address1.toLowerCase() === address2.toLowerCase();
}

/** Returns the address and the compressed public key, the same as a recovery phrase wallet stores */
async function getDeviceKey(path: string, shouldDisplay = false) {
  const response = await ledgerTransport.send(
    CLA,
    INS_GET_ADDRESS,
    shouldDisplay ? P1_DISPLAY : P1_SILENT,
    0x00,
    serializeLedgerPath(path),
  );
  const publicKeyLength = response[0];
  const publicKey = toHex(response.subarray(1, 1 + publicKeyLength));

  return {
    address: computeAddress(publicKey),
    publicKey: SigningKey.computePublicKey(publicKey, true),
  };
}

/** The first chunk starts with the path; then the unsigned transaction follows */
function splitTransaction(path: string, tx: Transaction) {
  const pathBytes = serializeLedgerPath(path);
  const txBytes = Buffer.from(getBytes(tx.unsignedSerialized));
  const chainIdOffset = getLegacyChainIdOffset(tx, txBytes.length);
  const chunks: Buffer[] = [];

  for (let offset = 0; offset < txBytes.length;) {
    const prefix = offset === 0 ? pathBytes : Buffer.alloc(0);
    let length = Math.min(CHUNK_LENGTH - prefix.length, txBytes.length - offset);

    // The app reads the chain id of a legacy transaction only when the last chunk carries the whole of it
    if (chainIdOffset !== undefined && offset + length >= chainIdOffset) {
      length = txBytes.length - offset;
    }

    chunks.push(Buffer.concat([prefix, txBytes.subarray(offset, offset + length)]));
    offset += length;
  }

  return chunks;
}

function splitIntoChunks(payload: Buffer) {
  const chunks: Buffer[] = [];

  for (let offset = 0; offset < payload.length; offset += CHUNK_LENGTH) {
    chunks.push(payload.subarray(offset, offset + CHUNK_LENGTH));
  }

  return chunks;
}

/** Where the chain id starts in an unsigned legacy transaction, which ends with it and two empty values (EIP-155) */
function getLegacyChainIdOffset(tx: Transaction, txLength: number) {
  if (tx.type !== 0 || !tx.chainId) {
    return undefined;
  }

  // The values without the header of their list
  const tailLength = getBytes(encodeRlp([toBeArray(tx.chainId), '0x', '0x'])).length - 1;
  return txLength - tailLength;
}

/**
 * The first byte of the response holds the parity in forms that depend on the command, the transaction type and the
 * chain id, so the parity is the one that recovers the address
 */
function recoverSignature(digest: string, response: Buffer, address: string) {
  const r = toHex(response.subarray(1, 33));
  const s = toHex(response.subarray(33, 65));

  for (const yParity of [0, 1] as const) {
    const signature = Signature.from({ r, s, yParity });

    if (recoverAddress(digest, signature) === address) {
      return signature;
    }
  }

  throw new Error('The signature of the Ledger device recovers another address');
}
