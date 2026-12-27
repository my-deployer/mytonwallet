import type { ApiNetwork } from '../../types';

const CASH_ADDRESS_REGEX = /^(?:([a-z]+):)?([qp][a-z0-9]{41})$/;

export function getCashAddrPrefix(network: ApiNetwork) {
  return network === 'mainnet' ? 'bitcoincash' : 'bchtest';
}

/** A wallet keeps its cash address in lower case and without the prefix. The prefix tells the network. */
export function normalizeBitcoinCashTypedAddress(text: string, network: ApiNetwork) {
  const [, prefix, payload] = text.toLowerCase().match(CASH_ADDRESS_REGEX) ?? [];
  if (!payload) return text;

  return !prefix || prefix === getCashAddrPrefix(network) ? payload : undefined;
}
