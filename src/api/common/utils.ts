import { Address } from '@ton/core/dist/address/Address';

import { STAKING_POOLS } from '../../config';

export function sha256(bytes: Uint8Array) {
  return crypto.subtle.digest('SHA-256', bytes);
}

/** `bytes` is an array of 0-255 integers */
export function bytesToHex(bytes: ArrayLike<number>) {
  return Buffer.from(bytes).toString('hex');
}

export function hexToBytes(hex: string) {
  return Uint8Array.from(Buffer.from(hex, 'hex'));
}

export function bytesToBase64(bytes: Uint8Array) {
  return Buffer.from(bytes).toString('base64');
}

export function base64ToBytes(base64: string) {
  return Uint8Array.from(Buffer.from(base64, 'base64'));
}

export function base64ToString(base64: string) {
  return Buffer.from(base64, 'base64').toString('utf-8');
}

/** Compares endings, because `STAKING_POOLS` may hold the last characters of an address instead of the whole one */
export function isKnownStakingPool(address: string) {
  let normalizedAddress: string;
  try {
    normalizedAddress = Address.parse(address).toString({ urlSafe: true, bounceable: true, testOnly: false });
  } catch {
    return false;
  }

  return STAKING_POOLS.some((poolPart) => normalizedAddress.endsWith(poolPart));
}
