import type { FakeLedgerApp } from '../types';

import { ApduError, readPath, SW_INS_NOT_SUPPORTED } from '../apdu';

/*
 * The protocol: https://github.com/LedgerHQ/app-bitcoin-new/blob/master/doc/bitcoin.md. The fake answers the commands
 * that list the wallets. It doesn't show addresses or sign: those commands ask the client for the wallet policy and
 * the transaction piece by piece.
 */

const CLA = 0xe1;
const INS_GET_EXTENDED_PUBKEY = 0x00;
const INS_GET_MASTER_FINGERPRINT = 0x05;
const VERSION = '2.4.1';

export function createBitcoinApp(): FakeLedgerApp {
  return {
    cla: CLA,
    version: VERSION,
    handle({ ins, data }, context) {
      switch (ins) {
        case INS_GET_MASTER_FINGERPRINT: {
          const fingerprint = Buffer.alloc(4);
          fingerprint.writeUInt32BE(context.keys.masterFingerprint);
          return Promise.resolve(fingerprint);
        }

        case INS_GET_EXTENDED_PUBKEY: {
          // The first byte asks to show the key on the device, which the wallet never does
          const { path } = readPath(data.subarray(1));
          return Promise.resolve(Buffer.from(context.keys.getSecp256k1Key(path).extendedPublicKey, 'ascii'));
        }

        default:
          throw new ApduError(SW_INS_NOT_SUPPORTED);
      }
    },
  };
}
