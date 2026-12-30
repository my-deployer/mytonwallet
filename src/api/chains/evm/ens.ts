import {
  Contract, dnsEncode, ensNormalize, EnsResolver, getAddress, id, Interface, isError, namehash, ZeroAddress,
} from 'ethers';

import type { ApiNetwork, EVMChain } from '../../types';

import { raceWithAbortSignal } from '../../../util/abortSignal';
import withCacheAsync from '../../../util/withCacheAsync';
import { getEvmProvider } from './util/client';
import { EIP7702_DELEGATION_PREFIX, getEvmChainId } from './constants';

/** The names of every EVM chain are registered on Ethereum, so they are always read there */
const ENS_CHAIN: EVMChain = 'ethereum';

// ENSIP-11: the coin type of an EVM chain other than Ethereum is its chain id with the top bit set
const EVM_COIN_TYPE_FLAG = 0x8000_0000n;

const MAX_LABEL_BYTES = 255;

const UNIVERSAL_RESOLVER_ABI = [
  'function resolve(bytes name, bytes data) view returns (bytes result, address resolver)',
  'error ResolverNotFound(bytes name)',
  'error ResolverNotContract(bytes name, address resolver)',
  'error UnsupportedResolverProfile(bytes4 selector)',
  'error ResolverError(bytes errorData)',
];
// How the Universal Resolver says that the domain has no such record. Any other failure leaves the answer unknown.
const NO_RECORD_ERRORS = new Set(['ResolverNotFound', 'ResolverNotContract', 'UnsupportedResolverProfile']);
// How the resolver of a parent domain says that it has no such subdomain
const UNREACHABLE_NAME_SELECTOR = id('UnreachableName(bytes)').slice(0, 10);

// The methods of the resolver of a domain. The oldest resolvers have no `addr` with a coin type (ERC-2304).
const resolverInterface = new Interface([
  'function addr(bytes32 node) view returns (address)',
  'function addr(bytes32 node, uint256 coinType) view returns (bytes)',
  'function supportsInterface(bytes4 interfaceId) view returns (bool)',
]);
const COIN_TYPE_INTERFACE_ID = id('addr(bytes32,uint256)').slice(0, 10);

export interface EnsResolution {
  address: string;
  /** The domain in its normal form (ENSIP-15), the one to show */
  domain: string;
  /**
   * The chain whose record `address` is, when the domain has no address in the requested chain. The owner of the domain
   * may have no access to the address there.
   */
  recordChain?: EVMChain;
}

/**
 * Finds the address the domain has in the chain. Without one, takes the Ethereum address if a regular wallet uses it,
 * because the same key controls it in every EVM chain. The address of a contract is never carried to another chain:
 * the contract may not exist there, and the funds sent to it would be lost.
 *
 * Returns `undefined` when the domain is malformed or gives no such address. Throws when the answer could not be read.
 */
export async function resolveEnsDomain(
  network: ApiNetwork, chain: EVMChain, rawDomain: string, signal?: AbortSignal,
): Promise<EnsResolution | undefined> {
  const domain = normalizeEnsDomain(rawDomain);
  if (!domain) return undefined;

  return raceWithAbortSignal(async () => {
    const chainAddress = await fetchAddressRecord(network, domain, chain);
    if (chainAddress) return { address: chainAddress, domain };
    if (chain === ENS_CHAIN) return undefined;

    // Read only when it is needed, so a failure here does not hide the address that the domain has in the chain
    const ethereumAddress = await fetchAddressRecord(network, domain, ENS_CHAIN);
    if (!ethereumAddress) return undefined;

    return await isContract(network, ethereumAddress)
      ? undefined
      : { address: ethereumAddress, domain, recordChain: ENS_CHAIN };
  }, signal);
}

// A chain import and a Send form ask for the same record several times at once
const fetchAddressRecord = withCacheAsync(async (network: ApiNetwork, domain: string, chain: EVMChain) => {
  const universalResolver = await getUniversalResolver(network);
  if (!universalResolver) return undefined;

  const address = chain === ENS_CHAIN
    ? await askResolver(universalResolver, domain, 'addr(bytes32)', [namehash(domain)])
    : await fetchCoinTypeRecord(universalResolver, domain, getCoinType(network, chain));
  if (!address || address === '0x') return undefined;

  const checksumAddress = getAddress(address);

  return checksumAddress === ZeroAddress ? undefined : checksumAddress;
}, 'never');

async function getUniversalResolver(network: ApiNetwork) {
  const provider = getEvmProvider(network, ENS_CHAIN);
  const address = await EnsResolver.getUniversalResolverAddress(provider);

  return address ? new Contract(address, UNIVERSAL_RESOLVER_ABI, provider) : undefined;
}

async function fetchCoinTypeRecord(universalResolver: Contract, domain: string, coinType?: bigint) {
  if (coinType === undefined) return undefined;

  try {
    return await askResolver(universalResolver, domain, 'addr(bytes32,uint256)', [namehash(domain), coinType]);
  } catch (err) {
    // A resolver without this method fails with no reason. A real failure can look the same, so the resolver has to say
    // that it lacks the method.
    const hasNoReason = getResolverErrorData(err) === '0x';
    if (hasNoReason && await askResolver(
      universalResolver, domain, 'supportsInterface', [COIN_TYPE_INTERFACE_ID],
    ) === false) return undefined;

    throw err;
  }
}

/** Calls the resolver of the domain. Returns `undefined` without such a record, and throws when that is unknown. */
async function askResolver(universalResolver: Contract, domain: string, method: string, args: unknown[]) {
  try {
    const { result } = await universalResolver.resolve(
      dnsEncode(domain, MAX_LABEL_BYTES),
      resolverInterface.encodeFunctionData(method, args),
      { enableCcipRead: true },
    );

    // A resolver outside Ethereum may answer with nothing instead of an error
    return result === '0x' ? undefined : resolverInterface.decodeFunctionResult(method, result)[0];
  } catch (err) {
    if (getIsNoRecordError(err)) return undefined;
    throw err;
  }
}

function getIsNoRecordError(err: unknown) {
  if (!isError(err, 'CALL_EXCEPTION') || !err.revert) return false;

  // The resolver of the domain can also fail for another reason, such as an unavailable gateway or a refused signature
  return NO_RECORD_ERRORS.has(err.revert.name)
    || Boolean(getResolverErrorData(err)?.startsWith(UNREACHABLE_NAME_SELECTOR));
}

/** The error of the resolver of the domain, which the Universal Resolver passes on */
function getResolverErrorData(err: unknown) {
  if (!isError(err, 'CALL_EXCEPTION') || err.revert?.name !== 'ResolverError') return undefined;

  return String(err.revert.args[0]);
}

async function isContract(network: ApiNetwork, address: string) {
  const code = await getEvmProvider(network, ENS_CHAIN).getCode(address);

  return code !== '0x' && !code.toLowerCase().startsWith(EIP7702_DELEGATION_PREFIX);
}

function getCoinType(network: ApiNetwork, chain: EVMChain) {
  const chainId = getEvmChainId(network, chain);

  return chainId === undefined ? undefined : EVM_COIN_TYPE_FLAG | BigInt(chainId);
}

/** Whether the domain is in the form ENS has for it (ENSIP-15), so that no other domain passes for it */
export function isNormalizedEnsDomain(domain: string) {
  return normalizeEnsDomain(domain) === domain;
}

/** Rejects names with characters that ENS forbids, including most of the look-alike ones */
function normalizeEnsDomain(domain: string) {
  try {
    const normalized = ensNormalize(domain);
    dnsEncode(normalized, MAX_LABEL_BYTES);
    return normalized;
  } catch {
    return undefined;
  }
}
