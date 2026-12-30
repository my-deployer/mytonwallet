import type { ApiChain, ApiNetwork } from '../api/types';

import { getChainConfig, getSupportedChains } from './chain';
import { isDomainOfService, isEnsDomainPrefix } from './dns';

export function isValidAddress(address: string, chain: ApiChain, allowPrefix?: boolean) {
  if (!address) {
    return false;
  }
  const config = getChainConfig(chain);
  return config[allowPrefix ? 'addressPrefixRegex' : 'addressRegex'].test(address);
}

/** Whether the text looks like a domain that resolves to an address of the chain */
export function isValidDomain(domain: string, chain: ApiChain) {
  const { domainService } = getChainConfig(chain);

  return domainService !== undefined && isDomainOfService(domain, domainService);
}

export function isValidAddressOrDomain(address: string, chain: ApiChain) {
  return isValidAddress(address, chain) || isValidDomain(address, chain);
}

/** Whether the text can become an address or a domain of the chain as the user types on */
export function canBecomeAddressOrDomain(text: string, chain: ApiChain) {
  // The start of a TON domain fits the format of TON addresses, so only ENS needs a check of its own
  return isValidAddress(text, chain, true)
    || (getChainConfig(chain).domainService === 'ens' && isEnsDomainPrefix(text));
}

export function normalizeTypedAddress(text: string, chain: ApiChain, network: ApiNetwork) {
  const { normalizeTypedAddress: normalize } = getChainConfig(chain);
  const address = normalize ? normalize(text, network) : text;

  return address !== undefined && isValidAddress(address, chain) ? address : undefined;
}

export function getChainFromAddress(
  address: string,
  availableChains: Partial<Record<ApiChain, unknown>>,
  allowDomain?: boolean,
  preferredChain?: ApiChain,
): ApiChain | undefined {
  const availableChainsArray = getSupportedChains().filter((chain) => chain in availableChains);

  const matchingChain = availableChainsArray.find((chain) => (
    allowDomain
      ? isValidAddressOrDomain(address, chain)
      : isValidAddress(address, chain)
  ));

  if (!matchingChain || !preferredChain || !(preferredChain in availableChains)) {
    return matchingChain;
  }

  return getPreferredChainForAddress(address, matchingChain, preferredChain);
}

export function getPreferredChainForAddress(
  address: string,
  matchingChain: ApiChain,
  preferredChain: ApiChain,
): ApiChain {
  return getAddressFormat(matchingChain) === getAddressFormat(preferredChain)
    && isValidAddressOrDomain(address, preferredChain)
    ? preferredChain
    : matchingChain;
}

function getAddressFormat(chain: ApiChain) {
  const { addressFormat, chainStandard } = getChainConfig(chain);

  return addressFormat ?? chainStandard ?? chain;
}

export function getImportChainByAddress(address: string, availableChains: Partial<Record<ApiChain, unknown>>) {
  const availableChainsSupportingImport = Object.fromEntries(
    (Object.keys(availableChains) as ApiChain[])
      .filter((chain) => getChainConfig(chain).canImportTokens)
      .map((chain) => [chain, undefined]),
  ) as Record<ApiChain, unknown>;

  return getChainFromAddress(address, availableChainsSupportingImport);
}

export function isTonsiteAddress(address: string) {
  address = address.trim().toLowerCase();

  return address.startsWith('tonsite://') || address.startsWith('ton://');
}
