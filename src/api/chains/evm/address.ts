import { getAddress, isAddress } from 'ethers';

import type { ApiNetwork, EVMChain } from '../../types';
import { ApiCommonError } from '../../types';

import { isEnsDomain } from '../../../util/dns';
import { getKnownAddressInfo } from '../../common/addresses';
import { resolveEnsDomain } from './ens';

export async function resolveAddress(
  network: ApiNetwork, chain: EVMChain, addressOrDomain: string, signal?: AbortSignal,
): Promise<{
  address: string;
  name?: string;
  /** See `domainAddressChain` of `ApiCheckTransactionDraftResult` */
  domainAddressChain?: EVMChain;
} | { error: ApiCommonError }> {
  if (isValidAddress(addressOrDomain)) {
    return { address: addressOrDomain, name: getKnownAddressInfo(addressOrDomain)?.name };
  }

  if (!isEnsDomain(addressOrDomain)) {
    return { error: ApiCommonError.InvalidAddress };
  }

  const resolution = await resolveEnsDomain(network, chain, addressOrDomain, signal);
  if (!resolution) {
    return { error: ApiCommonError.DomainNotResolved };
  }

  return {
    address: resolution.address,
    name: resolution.domain,
    domainAddressChain: resolution.recordChain,
  };
}

export function normalizeAddress(address: string, network?: ApiNetwork) {
  if (!isAddress(address)) {
    return address;
  }
  return getAddress(address);
}

export function isValidAddress(address: string): boolean {
  return isAddress(address);
}
