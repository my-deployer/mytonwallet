import { sign } from '@ton/crypto';
import { encodeBase58 } from 'ethers';

import type { FakeLedgerApp, FakeLedgerContext } from '../types';

import { readSolanaMessageTransfer } from '../../scripts/solanaPass.mjs';
import { ApduError, readPath, SW_INCORRECT_DATA, SW_INS_NOT_SUPPORTED, toHex } from '../apdu';

/* The protocol: https://github.com/LedgerHQ/app-solana/blob/develop/doc/api.md */

const CLA = 0xe0;
const INS_GET_APP_CONFIGURATION = 0x04;
const INS_GET_PUBKEY = 0x05;
const INS_SIGN_MESSAGE = 0x06;
const P1_CONFIRM = 0x01;
/** The APDU continues a payload that previous APDUs have started */
const P2_EXTEND = 0x01;
/** More APDUs of the payload follow */
const P2_MORE = 0x02;
const VERSION = [1, 10, 0];
const SW_BLIND_SIGNING_DISABLED = 0x6808;

export function createSolanaApp(): FakeLedgerApp {
  let pendingPayload = Buffer.alloc(0);

  return {
    cla: CLA,
    version: VERSION.join('.'),
    async handle({ ins, p1, p2, data }, context) {
      switch (ins) {
        case INS_GET_APP_CONFIGURATION:
          return Buffer.from([context.isBlindSigningEnabled ? 1 : 0, 0, ...VERSION]);

        case INS_GET_PUBKEY: {
          const { publicKey } = await context.keys.getEd25519KeyPair(readPath(data).path);

          if (p1 === P1_CONFIRM) {
            await context.confirm('address', { address: encodeBase58(toHex(publicKey)) });
          }

          return publicKey;
        }

        case INS_SIGN_MESSAGE: {
          pendingPayload = p2 & P2_EXTEND ? Buffer.concat([pendingPayload, data]) : data;
          if (p2 & P2_MORE) return Buffer.alloc(0);

          const payload = pendingPayload;
          pendingPayload = Buffer.alloc(0);

          // One signer, then its path, then the message
          if (payload[0] !== 1) throw new ApduError(SW_INCORRECT_DATA);
          const { path, rest: message } = readPath(payload.subarray(1));

          const { publicKey, secretKey } = await context.keys.getEd25519KeyPair(path);

          await context.confirm('transaction', describeMessage(message, encodeBase58(toHex(publicKey)), context));

          return sign(message, secretKey);
        }

        default:
          throw new ApduError(SW_INS_NOT_SUPPORTED);
      }
    },
  };
}

/** As the real app, takes a token transfer that names no mint only with blind signing on */
function describeMessage(message: Buffer, address: string, context: FakeLedgerContext): Record<string, string> {
  const transfer = readSolanaMessageTransfer(new Uint8Array(message));
  const isOwnTransfer = transfer?.from === address;

  if (!context.isBlindSigningEnabled && (!isOwnTransfer || transfer.isPlain)) {
    throw new ApduError(SW_BLIND_SIGNING_DISABLED);
  }

  if (!isOwnTransfer) return { messageLength: String(message.length) };

  const { from, isPlain, ...details } = transfer;
  return details;
}
