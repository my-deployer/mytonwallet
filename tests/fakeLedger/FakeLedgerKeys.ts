import { secp256k1 } from '@noble/curves/secp256k1';
import { HDKey } from '@scure/bip32';
import { deriveEd25519Path, keyPairFromSeed } from '@ton/crypto';
import { getBytes, Mnemonic } from 'ethers';

import { ApduError, SW_INCORRECT_DATA } from './apdu';

const HARDENED = 0x80000000;

/** The keys of one recovery phrase, derived as the Ledger apps derive them */
export default class FakeLedgerKeys {
  private readonly seed: Buffer;

  private readonly root: HDKey;

  constructor(phrase: string) {
    const seed = getBytes(Mnemonic.fromPhrase(phrase).computeSeed());
    this.seed = Buffer.from(seed);
    this.root = HDKey.fromMasterSeed(seed);
  }

  get masterFingerprint() {
    return this.root.fingerprint;
  }

  /** SLIP-0010, which takes hardened levels only */
  async getEd25519KeyPair(path: number[]) {
    if (path.some((level) => level < HARDENED)) {
      throw new ApduError(SW_INCORRECT_DATA);
    }

    return keyPairFromSeed(await deriveEd25519Path(this.seed, path.map((level) => level - HARDENED)));
  }

  /** BIP-32 */
  getSecp256k1Key(path: number[]) {
    const key = this.root.derive(formatPath(path));

    return {
      privateKey: key.privateKey!,
      uncompressedPublicKey: secp256k1.getPublicKey(key.privateKey!, false),
      extendedPublicKey: key.publicExtendedKey,
    };
  }
}

function formatPath(path: number[]) {
  return ['m', ...path.map((level) => (level >= HARDENED ? `${level - HARDENED}'` : String(level)))].join('/');
}
