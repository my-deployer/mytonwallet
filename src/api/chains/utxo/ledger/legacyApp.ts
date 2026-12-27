import { ledgerTransport } from '../../../common/ledger';
import { encodeVarint } from './merkle';

/*
 * The protocol of the Bitcoin app before version 2.1, which the apps of other UTXO chains, such as Litecoin, still
 * speak: https://github.com/LedgerHQ/app-bitcoin/blob/master/doc/btc.asc
 */

const CLA = 0xe0;
const INS_GET_WALLET_PUBLIC_KEY = 0x40;
const INS_GET_TRUSTED_INPUT = 0x42;
const INS_HASH_INPUT_START = 0x44;
const INS_HASH_SIGN = 0x48;
const INS_HASH_INPUT_FINALIZE_FULL = 0x4a;
const INS_GET_FIRMWARE_VERSION = 0xc4;

const P1_FIRST_BLOCK = 0x00;
const P1_NEXT_BLOCK = 0x80;
const P1_MORE_OUTPUTS = 0x00;
const P1_LAST_OUTPUTS = 0x80;
const P2_CONTINUE_TRANSACTION = 0x80;
const TRUSTED_INPUT_MARKER = 0x01;
/** The longest piece of a script that one command carries, as in Ledger's own client */
const MAX_SCRIPT_BLOCK = 50;

/** How the address of a public key is encoded */
export const ADDRESS_FORMATS = {
  legacy: 0x00,
  'wrapped-segwit': 0x01,
  segwit: 0x02,
  cashaddr: 0x03,
  taproot: 0x04,
} as const;

/** How the app hashes the transaction for a signature, which is the P2 of the first command of the transaction */
export const HASHING_MODES = {
  /** The original algorithm, which hashes the whole transaction for each input */
  legacy: 0x00,
  /** BIP 143 */
  segwit: 0x02,
  /** BIP 143 with the fork id of Bitcoin Cash */
  bitcoinCash: 0x03,
} as const;

export type HashingMode = typeof HASHING_MODES[keyof typeof HASHING_MODES];

/** A previous transaction, whose inputs have txids in the display order */
export type LegacyAppTransaction = {
  version: number;
  inputs: { txid: Uint8Array; index: number; script: Uint8Array; sequence: number }[];
  outputs: { amount: bigint; script: Uint8Array }[];
  lockTime: number;
};

/** An input of the transaction to sign */
export type LegacyAppInput = { trustedInput: Uint8Array; script: Uint8Array; sequence: number };

/** Returns the uncompressed public key of the path, the chain code and the address in the format */
export async function getWalletPublicKey(path: Buffer, format: number, shouldDisplay = false) {
  const p1 = shouldDisplay ? 0x01 : 0x00;
  const response = await ledgerTransport.send(CLA, INS_GET_WALLET_PUBLIC_KEY, p1, format, path);
  const publicKeyLength = response[0];
  const addressLength = response[1 + publicKeyLength];
  const addressStart = 2 + publicKeyLength;
  const chainCodeStart = addressStart + addressLength;

  return {
    publicKey: Uint8Array.from(response.subarray(1, 1 + publicKeyLength)),
    address: response.subarray(addressStart, chainCodeStart).toString('ascii'),
    chainCode: Uint8Array.from(response.subarray(chainCodeStart, chainCodeStart + 32)),
  };
}

export function getFirmwareVersion() {
  return ledgerTransport.send(CLA, INS_GET_FIRMWARE_VERSION, 0x00, 0x00);
}

/**
 * Passes the previous transaction through the device, which returns the output of the index with its amount, signed by
 * the device so that the signing can trust the amount
 */
export async function getTrustedInput(outputIndex: number, tx: LegacyAppTransaction) {
  const send = async (data: Uint8Array, isFirst = false) => {
    const response = await ledgerTransport.send(
      CLA,
      INS_GET_TRUSTED_INPUT,
      isFirst ? P1_FIRST_BLOCK : P1_NEXT_BLOCK,
      0x00,
      Buffer.from(data),
    );
    return Uint8Array.from(response.subarray(0, response.length - 2));
  };

  await send(concat(uint32BE(outputIndex), uint32LE(tx.version), encodeVarint(tx.inputs.length)), true);

  for (const { txid, index, script, sequence } of tx.inputs) {
    // The transaction stores a txid in the reverse of its display order
    await send(concat(Uint8Array.from(txid).reverse(), uint32LE(index), encodeVarint(script.length)));

    for (const block of splitScript(script, uint32LE(sequence))) {
      await send(block);
    }
  }

  await send(encodeVarint(tx.outputs.length));

  for (const { amount, script } of tx.outputs) {
    await send(concat(uint64LE(amount), encodeVarint(script.length), script));
  }

  return send(uint32LE(tx.lockTime));
}

/**
 * Starts hashing a transaction, when `mode` is given, or continues hashing it for the next signature. Each input of
 * `inputs` comes with the script that the signature covers, or with an empty script.
 */
export async function startUntrustedHashTransactionInput(
  version: number,
  inputs: LegacyAppInput[],
  mode?: HashingMode,
) {
  const p2 = mode ?? P2_CONTINUE_TRANSACTION;
  const send = (data: Uint8Array, isFirst = false) => ledgerTransport.send(
    CLA,
    INS_HASH_INPUT_START,
    isFirst ? P1_FIRST_BLOCK : P1_NEXT_BLOCK,
    p2,
    Buffer.from(data),
  );

  await send(concat(uint32LE(version), encodeVarint(inputs.length)), true);

  for (const { trustedInput, script, sequence } of inputs) {
    await send(concat(
      Uint8Array.from([TRUSTED_INPUT_MARKER, trustedInput.length]),
      trustedInput,
      encodeVarint(script.length),
    ));

    for (const block of splitScript(script, uint32LE(sequence))) {
      await send(block);
    }
  }
}

/** Passes the serialized outputs, which the device shows for confirmation */
export async function hashOutputFull(outputs: LegacyAppTransaction['outputs']) {
  const data = concat(
    encodeVarint(outputs.length),
    ...outputs.map(({ amount, script }) => concat(uint64LE(amount), encodeVarint(script.length), script)),
  );

  for (let offset = 0; offset < data.length; offset += MAX_SCRIPT_BLOCK) {
    const block = data.subarray(offset, offset + MAX_SCRIPT_BLOCK);
    const isLast = offset + MAX_SCRIPT_BLOCK >= data.length;

    await ledgerTransport.send(
      CLA,
      INS_HASH_INPUT_FINALIZE_FULL,
      isLast ? P1_LAST_OUTPUTS : P1_MORE_OUTPUTS,
      0x00,
      Buffer.from(block),
    );
  }
}

/** Signs the hashed transaction for the input whose script was passed, and returns the DER signature with the hash type */
export async function hashSign(path: Buffer, lockTime: number, sigHashType: number) {
  // The empty user validation code, which the app no longer uses, comes after the path
  const data = Buffer.concat([path, Buffer.from([0x00]), Buffer.from(uint32BE(lockTime)), Buffer.from([sigHashType])]);
  const response = await ledgerTransport.send(CLA, INS_HASH_SIGN, 0x00, 0x00, data);
  const signature = Uint8Array.from(response.subarray(0, response.length - 2));

  // The app marks the parity of the signature in the first byte, which is the type of the DER sequence
  signature[0] = 0x30;
  const derLength = 2 + signature[1];

  return concat(signature.subarray(0, derLength), Uint8Array.from([sigHashType]));
}

/** Splits the script into blocks, the last of which ends with the sequence */
function splitScript(script: Uint8Array, sequence: Uint8Array) {
  const blocks: Uint8Array[] = [];

  for (let offset = 0; offset + MAX_SCRIPT_BLOCK < script.length; offset += MAX_SCRIPT_BLOCK) {
    blocks.push(script.subarray(offset, offset + MAX_SCRIPT_BLOCK));
  }

  const lastBlockStart = blocks.length * MAX_SCRIPT_BLOCK;
  blocks.push(concat(script.subarray(lastBlockStart), sequence));

  return blocks;
}

function concat(...arrays: Uint8Array[]) {
  return Uint8Array.from(Buffer.concat(arrays));
}

function uint32LE(value: number) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value);
  return Uint8Array.from(buffer);
}

function uint32BE(value: number) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return Uint8Array.from(buffer);
}

function uint64LE(value: bigint) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(value);
  return Uint8Array.from(buffer);
}
