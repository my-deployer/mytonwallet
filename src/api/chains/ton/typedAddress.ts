import { Address } from '@ton/core/dist/address/Address';

import type { ApiNetwork } from '../../types';

import { base64UrlFromBase64 } from '../../../util/casting';

// Workchain 0 only: in `1:<64 hex digits>` the digits may be a private key
const RAW_ADDRESS_REGEX = /^0:[\da-f]{64}$/i;

/** A raw address and one in plain Base64 become URL-safe. An address of the testnet is none on the mainnet. */
export function normalizeTonTypedAddress(text: string, network: ApiNetwork) {
  const urlSafeText = base64UrlFromBase64(text);
  const isRaw = RAW_ADDRESS_REGEX.test(text);
  if (!isRaw && !Address.isFriendly(urlSafeText)) return text;

  try {
    if (isRaw) return Address.parseRaw(text).toString({ testOnly: network === 'testnet' });

    const { isTestOnly } = Address.parseFriendly(urlSafeText);

    return isTestOnly && network === 'mainnet' ? undefined : urlSafeText;
  } catch {
    // The checksum is wrong, and the SDK will tell so
    return text;
  }
}
