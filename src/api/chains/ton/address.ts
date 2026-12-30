import { Address } from '@ton/core';

import type { FetchDemand } from '../../../util/fetchDemand';
import type { ApiNetwork } from '../../types';
import { ApiCommonError } from '../../types';

import { raceWithAbortSignal, throwIfAborted } from '../../../util/abortSignal';
import { getDnsDomainZone, isTonChainDns } from '../../../util/dns';
import { dnsResolve } from './util/dns';
import { TonGetMethodError } from './util/TonClient';
import { getTonClient, toBase64Address } from './util/tonCore';
import { getIsKnownAddressListLoaded, getKnownAddressInfo, waitForKnownAddressList } from '../../common/addresses';
import { DnsCategory } from './constants';
import { fetchAddressBook } from './toncenter';

export async function resolveAddress(
  network: ApiNetwork,
  address: string,
  skipFormatSelection?: boolean,
  signal?: AbortSignal,
  demand?: FetchDemand,
): Promise<{
  address: string;
  name?: string;
  isMemoRequired?: boolean;
  isScam?: boolean;
  isKnownAddressListMissing?: boolean;
} | { error: ApiCommonError }> {
  const isDomain = isTonChainDns(address);
  let domain: string | undefined;

  if (isDomain) {
    const resolvedAddress = await resolveAddressByDomain(network, address, signal, demand);
    if (!resolvedAddress) {
      return { error: ApiCommonError.DomainNotResolved };
    }

    domain = address;
    address = resolvedAddress;

    if (!skipFormatSelection) {
      const addressBook = await fetchAddressBook(network, [address], signal, demand);
      address = addressBook[address].user_friendly;
    }
  }

  let normalizedAddress: string;
  try {
    normalizedAddress = normalizeAddress(address, network);
  } catch {
    return { error: ApiCommonError.InvalidAddress };
  }

  // A form may never recheck an unchanged recipient, so a flag missed before the list loads would stay missing
  await raceWithAbortSignal(waitForKnownAddressList, signal);
  const known = getKnownAddressInfo(normalizedAddress);
  // Read together with the lookup, so a list that arrives later cannot make the missing flags look checked
  const isKnownAddressListMissing = !getIsKnownAddressListLoaded() || undefined;

  if (known) {
    return {
      address,
      name: domain ?? known.name,
      isMemoRequired: known.isMemoRequired,
      isScam: known.isScam,
      isKnownAddressListMissing,
    };
  }

  return { address, name: domain, isKnownAddressListMissing };
}

export async function resolveAddressByDomain(
  network: ApiNetwork, domain: string, signal?: AbortSignal, demand?: FetchDemand,
) {
  try {
    const zoneMatch = getDnsDomainZone(domain);
    if (!zoneMatch) {
      return undefined;
    }

    const result = await raceWithAbortSignal(() => dnsResolve(
      getTonClient(network, demand),
      zoneMatch.zone.resolver,
      zoneMatch.base,
      DnsCategory.Wallet,
    ), signal);

    if (!(result instanceof Address)) {
      return undefined;
    }

    return toBase64Address(result, undefined, network);
  } catch (err) {
    throwIfAborted(signal);
    if (!(err instanceof TonGetMethodError)) {
      throw err;
    }
    return undefined;
  }
}

export function normalizeAddress(address: string, network?: ApiNetwork) {
  return toBase64Address(address, true, network);
}
