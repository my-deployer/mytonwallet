import { secp256k1 } from '@noble/curves/secp256k1';
import { computeAddress, concat, getBytes, hashMessage, keccak256, toUtf8String, Transaction } from 'ethers';

import type { FakeLedgerApp, FakeLedgerContext } from '../types';

import { ApduError, readPath, SW_INCORRECT_DATA, SW_INS_NOT_SUPPORTED, toHex } from '../apdu';

/* The protocol: https://github.com/LedgerHQ/app-ethereum/blob/develop/doc/ethapp.adoc */

const CLA = 0xe0;
const INS_GET_ADDRESS = 0x02;
const INS_SIGN_TRANSACTION = 0x04;
const INS_GET_APP_CONFIGURATION = 0x06;
const INS_SIGN_PERSONAL_MESSAGE = 0x08;
const INS_SIGN_EIP712 = 0x0c;
const P1_DISPLAY = 0x01;
const P1_NEXT_CHUNK = 0x80;
const P2_EIP712_HASHES = 0x00;
const VERSION = [1, 13, 0];
const CONFIGURATION_BLIND_SIGNING = 0x01;
/** The app answers it to data that it can't show while blind signing is off */
const SW_BLIND_SIGNING_DISABLED = 0x6a80;
const EIP712_PREFIX = '0x1901';

type PendingCommand = {
  ins: number;
  path: number[];
  payload: Buffer;
};

export function createEthereumApp(): FakeLedgerApp {
  let pending: PendingCommand | undefined;

  return {
    cla: CLA,
    version: VERSION.join('.'),
    async handle({ ins, p1, p2, data }, context) {
      switch (ins) {
        case INS_GET_APP_CONFIGURATION:
          return Buffer.from([context.isBlindSigningEnabled ? CONFIGURATION_BLIND_SIGNING : 0, ...VERSION]);

        case INS_GET_ADDRESS: {
          const { uncompressedPublicKey } = context.keys.getSecp256k1Key(readPath(data).path);
          const address = computeAddress(toHex(uncompressedPublicKey));

          if (p1 === P1_DISPLAY) {
            await context.confirm('address', { address });
          }

          const addressBuffer = Buffer.from(address.slice(2), 'ascii');
          return Buffer.concat([
            Buffer.from([uncompressedPublicKey.length]),
            uncompressedPublicKey,
            Buffer.from([addressBuffer.length]),
            addressBuffer,
          ]);
        }

        case INS_SIGN_EIP712: {
          if (p2 !== P2_EIP712_HASHES) throw new ApduError(SW_INS_NOT_SUPPORTED);
          if (!context.isBlindSigningEnabled) throw new ApduError(SW_BLIND_SIGNING_DISABLED);

          const { path, rest } = readPath(data);
          if (rest.length !== 64) throw new ApduError(SW_INCORRECT_DATA);

          await context.confirm('message', {
            domainHash: `0x${rest.subarray(0, 32).toString('hex')}`,
            messageHash: `0x${rest.subarray(32).toString('hex')}`,
          });
          return signDigest(context, path, keccak256(concat([EIP712_PREFIX, toHex(rest)])), 27);
        }

        case INS_SIGN_TRANSACTION:
        case INS_SIGN_PERSONAL_MESSAGE: {
          if (p1 === P1_NEXT_CHUNK) {
            if (pending?.ins !== ins) throw new ApduError(SW_INCORRECT_DATA);
            pending.payload = Buffer.concat([pending.payload, data]);
          } else {
            const { path, rest } = readPath(data);
            pending = { ins, path, payload: rest };
          }

          const command = pending;
          const isComplete = ins === INS_SIGN_TRANSACTION
            ? command.payload.length >= getTransactionLength(command.payload)
            : command.payload.length >= 4 && command.payload.length - 4 >= command.payload.readUInt32BE(0);
          if (!isComplete) return Buffer.alloc(0);

          pending = undefined;
          return ins === INS_SIGN_TRANSACTION
            ? signTransaction(context, command.path, command.payload)
            : signPersonalMessage(context, command.path, command.payload.subarray(4));
        }

        default:
          throw new ApduError(SW_INS_NOT_SUPPORTED);
      }
    },
  };
}

async function signTransaction(context: FakeLedgerContext, path: number[], unsignedTransaction: Buffer) {
  const transaction = Transaction.from(toHex(unsignedTransaction));

  // The wallet sends no metadata that would let the app show a contract call
  if (transaction.data !== '0x' && !context.isBlindSigningEnabled) {
    throw new ApduError(SW_BLIND_SIGNING_DISABLED);
  }

  await context.confirm('transaction', {
    to: transaction.to ?? '',
    amount: transaction.value.toString(),
    chainId: transaction.chainId.toString(),
    data: transaction.data,
  });

  // A legacy transaction carries the chain id in its `v`; a typed one carries the parity alone
  const vBase = transaction.type === 0 ? Number((transaction.chainId * 2n + 35n) & 0xffn) : 0;
  return signDigest(context, path, keccak256(toHex(unsignedTransaction)), vBase);
}

async function signPersonalMessage(context: FakeLedgerContext, path: number[], message: Buffer) {
  await context.confirm('message', { message: formatMessage(message) });
  return signDigest(context, path, hashMessage(getBytes(toHex(message))), 27);
}

function signDigest(context: FakeLedgerContext, path: number[], digest: string, vBase: number) {
  const { privateKey } = context.keys.getSecp256k1Key(path);
  const signature = secp256k1.sign(getBytes(digest), privateKey);

  return Buffer.concat([
    Buffer.from([(vBase + signature.recovery) & 0xff]),
    Buffer.from(signature.toCompactRawBytes()),
  ]);
}

/** The length of an unsigned transaction from its RLP header: a typed transaction starts with its type byte */
function getTransactionLength(transaction: Buffer) {
  const typeLength = transaction[0] <= 0x7f ? 1 : 0;
  const header = transaction[typeLength];

  if (header === undefined) return Infinity;
  if (header <= 0xf7) return typeLength + 1 + header - 0xc0;

  const lengthOfLength = header - 0xf7;
  const lengthBytes = transaction.subarray(typeLength + 1, typeLength + 1 + lengthOfLength);
  if (lengthBytes.length < lengthOfLength) return Infinity;

  return typeLength + 1 + lengthOfLength + Number(BigInt(`0x${lengthBytes.toString('hex')}`));
}

function formatMessage(message: Buffer) {
  try {
    return toUtf8String(toHex(message));
  } catch {
    return toHex(message);
  }
}
