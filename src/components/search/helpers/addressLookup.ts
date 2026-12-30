import type { ApiAddressInfo, ApiChain, ApiNetwork } from '../../../api/types';
import type { Account } from '../../../global/types';
import type { SearchField } from '../../../util/search/searchEngine';
import type { SearchResult } from '../types';

import { getSupportedChains } from '../../../util/chain';
import { isValidDomain, normalizeTypedAddress } from '../../../util/isValidAddress';
import { getHasSecretPart } from '../../../util/secretPhrase';
import { getContractTokenId, getWalletId } from './resultIdentity';

type ExternalWallet = Extract<SearchResult, { kind: 'externalWallet' }>;
type TextByChain = Partial<Record<ApiChain, string>>;

/** A typed address or domain */
export interface AddressQuery {
  /** As typed */
  text: string;
  /** Absent for an address */
  domain?: string;
  /** What to look up on each chain. Empty for an address of the other network. */
  textByChain: TextByChain;
}

export type AddressInfoByChain = Partial<Record<ApiChain, ApiAddressInfo>>;

/** The wallets and the token contracts at the typed address */
export interface AddressMatch {
  /** Lets the search find them by the typed text */
  field: SearchField;
  walletIds: Set<string>;
  tokenIds: Set<string>;
}

export function parseAddressQuery(query: string, network: ApiNetwork): AddressQuery | undefined {
  const text = query.trim();
  const addressQuery = parseAddress(text, network) ?? parseDomain(text);

  // The typed text is checked, as an address in another spelling can hide a private key
  return addressQuery && !getHasSecretPart(text) ? addressQuery : undefined;
}

export function getIsDomain(text: string) {
  return parseDomain(text) !== undefined;
}

export function buildAddressMatch(
  { text, domain, textByChain }: AddressQuery,
  infoByChain: AddressInfoByChain,
  accountChains: Account['byChain'] = {},
): AddressMatch {
  const walletIds = new Set<string>();
  const tokenIds = new Set<string>();
  const typedAddresses = domain ? [] : Object.entries(textByChain) as [ApiChain, string][];

  for (const [chain, address] of [...typedAddresses, ...getResolvedAddresses(infoByChain)]) {
    walletIds.add(getWalletId(chain, address));

    const tokenId = chain in accountChains ? getContractTokenId(chain, address) : undefined;
    if (tokenId) tokenIds.add(tokenId);
  }

  return { field: { kind: domain ? 'domain' : 'address', value: text }, walletIds, tokenIds };
}

/** The wallets to view: the saved ones are left out, and the chains that share an address share a wallet */
export function buildExternalWallets(
  { domain }: AddressQuery, infoByChain: AddressInfoByChain, accounts: Array<[string, Account]>,
): ExternalWallet[] {
  const savedWalletIds = new Set(accounts.flatMap(([, account]) => getAccountWalletIds(account)));
  const walletsById = new Map<string, ExternalWallet>();

  for (const [chain, address, addressName] of getResolvedAddresses(infoByChain)) {
    const id = getWalletId(chain, address);
    if (savedWalletIds.has(id)) continue;

    const wallet = walletsById.get(id);
    if (wallet) {
      wallet.chains.push(chain);
      wallet.addressName ??= addressName;
    } else {
      walletsById.set(id, { kind: 'externalWallet', chains: [chain], address, addressName, domain });
    }
  }

  return [...walletsById.values()];
}

export function getAccountWalletIds({ byChain }: Account) {
  return (Object.keys(byChain) as ApiChain[]).map((chain) => getWalletId(chain, byChain[chain]!.address));
}

function parseAddress(text: string, network: ApiNetwork): AddressQuery | undefined {
  const textByChain = normalizeByChain(text, network);
  const isAddress = [textByChain, normalizeByChain(text, network === 'mainnet' ? 'testnet' : 'mainnet')]
    .some((addressByChain) => Object.keys(addressByChain).length);

  return isAddress ? { text, textByChain } : undefined;
}

function normalizeByChain(text: string, network: ApiNetwork): TextByChain {
  const textByChain: TextByChain = {};
  for (const chain of getSupportedChains()) {
    const address = normalizeTypedAddress(text, chain, network);
    if (address) textByChain[chain] = address;
  }

  return textByChain;
}

function parseDomain(text: string): AddressQuery | undefined {
  const domain = text.toLowerCase();
  // The chains of one naming service share its domains, so the first of them is enough to find the wallet
  const chain = getSupportedChains().find((supportedChain) => isValidDomain(domain, supportedChain));

  return chain && { text, domain, textByChain: { [chain]: domain } };
}

function getResolvedAddresses(infoByChain: AddressInfoByChain) {
  return getSupportedChains().flatMap((chain): [ApiChain, string, string | undefined][] => {
    const { resolvedAddress, addressName } = infoByChain[chain] ?? {};

    return resolvedAddress ? [[chain, resolvedAddress, addressName || undefined]] : [];
  });
}
