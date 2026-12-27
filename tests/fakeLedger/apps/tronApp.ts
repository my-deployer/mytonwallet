import { secp256k1 } from '@noble/curves/secp256k1';
import { concat, dataSlice, encodeBase58, getBytes, keccak256, sha256 } from 'ethers';

import type { FakeLedgerApp } from '../types';

import { ApduError, readPath, SW_INCORRECT_DATA, SW_INS_NOT_SUPPORTED, toHex } from '../apdu';

/* The protocol: https://github.com/LedgerHQ/app-tron/blob/develop/doc/apdu.md */

const CLA = 0xe0;
const INS_GET_ADDRESS = 0x02;
const INS_SIGN = 0x04;
const INS_GET_APP_CONFIGURATION = 0x06;
const P1_DISPLAY = 0x01;
const P1_SINGLE_CHUNK = 0x10;
const P1_FIRST_CHUNK = 0x00;
const P1_MIDDLE_CHUNK = 0x80;
const P1_LAST_CHUNK = 0x90;
const VERSION = [0, 5, 0];
const ADDRESS_PREFIX = 0x41;
const ADDRESS_LENGTH = 21;
const CONTRACT_TRANSFER = 1n;
const CONTRACT_TRIGGER_SMART_CONTRACT = 31n;
/** The selector of `transfer(address,uint256)` */
const TRC20_TRANSFER_SELECTOR = 'a9059cbb';
const TRC20_TRANSFER_LENGTH = 4 + 32 + 32;
const TYPE_URL_PREFIX = 'type.googleapis.com/protocol.';
const WIRE_VARINT = 0;
const WIRE_BYTES = 2;

/** The fields of the protobuf messages, by https://github.com/tronprotocol/protocol */
const RAW_DATA_FIELDS = {
  refBlockBytes: 1, refBlockHash: 4, expiration: 8, contract: 11, timestamp: 14, feeLimit: 18,
};
const CONTRACT_FIELDS = { type: 1, parameter: 2 };
const ANY_FIELDS = { typeUrl: 1, value: 2 };
const TRANSFER_FIELDS = { owner: 1, to: 2, amount: 3 };
const TRIGGER_FIELDS = { owner: 1, contract: 2, data: 4 };

export function createTronApp(): FakeLedgerApp {
  let pending: { path: number[]; transaction: Buffer } | undefined;

  return {
    cla: CLA,
    version: VERSION.join('.'),
    async handle({ ins, p1, data }, context) {
      switch (ins) {
        case INS_GET_APP_CONFIGURATION:
          return Buffer.from([0, ...VERSION]);

        case INS_GET_ADDRESS: {
          const { uncompressedPublicKey } = context.keys.getSecp256k1Key(readPath(data).path);
          const address = getAddress(uncompressedPublicKey);

          if (p1 === P1_DISPLAY) {
            await context.confirm('address', { address });
          }

          const addressBuffer = Buffer.from(address, 'ascii');
          return Buffer.concat([
            Buffer.from([uncompressedPublicKey.length]),
            uncompressedPublicKey,
            Buffer.from([addressBuffer.length]),
            addressBuffer,
          ]);
        }

        case INS_SIGN: {
          if (p1 === P1_SINGLE_CHUNK || p1 === P1_FIRST_CHUNK) {
            const { path, rest } = readPath(data);
            pending = { path, transaction: rest };
          } else if (pending && (p1 === P1_MIDDLE_CHUNK || p1 === P1_LAST_CHUNK)) {
            pending.transaction = Buffer.concat([pending.transaction, data]);
          } else {
            throw new ApduError(SW_INCORRECT_DATA);
          }

          if (p1 === P1_FIRST_CHUNK || p1 === P1_MIDDLE_CHUNK) return Buffer.alloc(0);

          const { path, transaction } = pending;
          pending = undefined;

          const { privateKey, uncompressedPublicKey } = context.keys.getSecp256k1Key(path);

          await context.confirm('transaction', describeRawData(transaction, getAddress(uncompressedPublicKey)));

          const signature = secp256k1.sign(getBytes(sha256(toHex(transaction))), privateKey);
          return Buffer.concat([Buffer.from(signature.toCompactRawBytes()), Buffer.from([signature.recovery])]);
        }

        default:
          throw new ApduError(SW_INS_NOT_SUPPORTED);
      }
    },
  };
}

function getAddress(uncompressedPublicKey: Uint8Array) {
  const hash = getBytes(keccak256(toHex(uncompressedPublicKey.subarray(1))));

  return encodeAddress(concat([toHex(Uint8Array.of(ADDRESS_PREFIX)), toHex(hash.subarray(12))]));
}

function encodeAddress(payload: string) {
  return encodeBase58(concat([payload, dataSlice(sha256(sha256(payload)), 0, 4)]));
}

/** Reads the one contract of a transaction, and refuses what the fake doesn't show or another account sends */
function describeRawData(rawData: Buffer, address: string): Record<string, string> {
  const { contract } = readMessage(rawData, RAW_DATA_FIELDS);
  const { type, parameter } = readMessage(readBytes(contract), CONTRACT_FIELDS);
  const any = readMessage(readBytes(parameter), ANY_FIELDS);
  const typeUrl = readBytes(any.typeUrl).toString();
  const value = readBytes(any.value);

  if (type === CONTRACT_TRANSFER && typeUrl === `${TYPE_URL_PREFIX}TransferContract`) {
    const { owner, to, amount } = readMessage(value, TRANSFER_FIELDS);

    if (readAddress(owner) !== address || typeof amount !== 'bigint') throw new ApduError(SW_INCORRECT_DATA);
    return { to: readAddress(to), amount: amount.toString() };
  }

  if (type === CONTRACT_TRIGGER_SMART_CONTRACT && typeUrl === `${TYPE_URL_PREFIX}TriggerSmartContract`) {
    const { owner, contract: token, data } = readMessage(value, TRIGGER_FIELDS);
    const call = readBytes(data);
    const isTransfer = call.length === TRC20_TRANSFER_LENGTH
      && call.subarray(0, 4).toString('hex') === TRC20_TRANSFER_SELECTOR
      && call.subarray(4, 16).every((byte) => byte === 0);

    if (readAddress(owner) !== address || !isTransfer) throw new ApduError(SW_INCORRECT_DATA);
    return {
      contract: readAddress(token),
      to: readAddress(Buffer.concat([Buffer.from([ADDRESS_PREFIX]), call.subarray(16, 36)])),
      amount: BigInt(toHex(call.subarray(36))).toString(),
    };
  }

  throw new ApduError(SW_INCORRECT_DATA);
}

function readAddress(value: bigint | Buffer | undefined) {
  const payload = readBytes(value);

  if (payload.length !== ADDRESS_LENGTH || payload[0] !== ADDRESS_PREFIX) throw new ApduError(SW_INCORRECT_DATA);
  return encodeAddress(toHex(payload));
}

function readBytes(value: bigint | Buffer | undefined) {
  if (!Buffer.isBuffer(value)) throw new ApduError(SW_INCORRECT_DATA);
  return value;
}

/** Reads a protobuf message, and refuses one that repeats a field or has a field the fake doesn't know */
function readMessage<T extends string>(message: Buffer, fields: Record<T, number>) {
  const names = new Map(Object.entries<number>(fields).map(([name, number]) => [number, name as T]));
  const values: Partial<Record<T, bigint | Buffer>> = {};
  let offset = 0;

  const readVarint = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const byte = message[offset++];
      if (byte === undefined || shift > 63n) throw new ApduError(SW_INCORRECT_DATA);
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
  };

  while (offset < message.length) {
    const tag = Number(readVarint());
    const name = names.get(tag >> 3);
    if (!name || name in values) throw new ApduError(SW_INCORRECT_DATA);

    if ((tag & 7) === WIRE_VARINT) {
      values[name] = readVarint();
    } else if ((tag & 7) === WIRE_BYTES) {
      const end = Number(readVarint()) + offset;
      if (end > message.length) throw new ApduError(SW_INCORRECT_DATA);
      values[name] = message.subarray(offset, end);
      offset = end;
    } else {
      throw new ApduError(SW_INCORRECT_DATA);
    }
  }

  return values;
}
