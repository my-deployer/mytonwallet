import { AbiCoder, dnsEncode, FetchRequest, getAddress, Interface, namehash, Network } from 'ethers';

import type { ApiNetwork, EVMChain } from '../../types';
import { ApiCommonError } from '../../types';

import { resolveAddress } from './address';

const { EvmRpcProvider } = jest.requireActual<typeof import('./util/client')>('./util/client');
const mockProviders: Partial<Record<ApiNetwork, InstanceType<typeof EvmRpcProvider>>> = {};

jest.mock('./util/client', () => ({
  getEvmProvider: (network: ApiNetwork, chain: EVMChain) => {
    if (chain !== 'ethereum') throw new Error(`ENS must not be read in ${chain}`);
    return mockProviders[network];
  },
}));

const UNIVERSAL_RESOLVER = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe';
const WALLET = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const BASE_WALLET = '0x2211d1D0020DAEA8039E46Cf1367962070d77DA9';
const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;

// ENSIP-11: 60 is Ethereum, and Base is 0x80000000 | 8453
const ETHEREUM_COIN_TYPE = '60';
const BASE_COIN_TYPE = '2147492101';

// The answers of the mainnet resolver, taken on 2026-12-23
const RESOLVER_NOT_FOUND = `0x77209fe8${AbiCoder.defaultAbiCoder().encode(['bytes'], ['0x01']).slice(2)}`;
const UNREACHABLE_NAME = '0x5fe9a5df';
const GATEWAY_FAILURE = '0x01800152';
const REVERT_WITH_REASON = `0x08c379a0${AbiCoder.defaultAbiCoder().encode(['string'], ['Signature expired']).slice(2)}`;
const ENS_GATEWAY = 'https://ccip-v3.ens.xyz';
const LOOKUP_CALLBACK = '0x12345678';
const DELEGATED_WALLET_CODE = `0xef0100${'63'.repeat(20)}`;

const resolverAbi = new Interface([
  'function resolve(bytes name, bytes data) view returns (bytes result, address resolver)',
  'function addr(bytes32 node) view returns (address)',
  'function addr(bytes32 node, uint256 coinType) view returns (bytes)',
  'function supportsInterface(bytes4 interfaceId) view returns (bool)',
]);
// The interface of the addresses of other chains (ERC-2304)
const MULTICOIN_INTERFACE = '0xf1cb7e06';

type RpcAnswer = { result: string } | { error: { code: number; message: string; data?: string } };

/** Serves the ENS contracts at the JSON-RPC boundary, so ethers encodes the requests and reads the answers itself */
class FakeEnsProvider extends EvmRpcProvider {
  /** The answers by domain and coin type. A domain that is not here has no resolver. */
  records: Record<string, Record<string, RpcAnswer>> = {};
  /** The domains whose resolver keeps the Ethereum address only */
  oldResolverDomains = new Set<string>();
  codes: Record<string, string> = {};
  requestCount = 0;

  constructor(chainId: number) {
    super('http://localhost', Network.from(chainId), { staticNetwork: true, cacheTimeout: -1 });
  }

  _send(payload: any): Promise<any[]> {
    return Promise.resolve([payload].flat().map(({ id, method, params }) => {
      this.requestCount += 1;
      return { id, ...this.#answer(method, params) };
    }));
  }

  #answer(method: string, params: any[]): RpcAnswer {
    if (method === 'eth_getCode') return { result: this.codes[getAddress(params[0])] ?? '0x' };
    if (method !== 'eth_call') throw new Error(`Unexpected ${method}`);

    expect(getAddress(params[0].to)).toBe(UNIVERSAL_RESOLVER);
    if (params[0].data.startsWith(LOOKUP_CALLBACK)) {
      const [answer] = AbiCoder.defaultAbiCoder().decode(['bytes', 'bytes'], `0x${params[0].data.slice(10)}`);
      return record(answer);
    }

    const call = resolverAbi.parseTransaction({ data: params[0].data })!;

    const query = resolverAbi.parseTransaction({ data: call.args[1] })!;
    const domain = Object.keys(this.records).find((name) => dnsEncode(name) === call.args[0]);
    if (!domain) return revert(RESOLVER_NOT_FOUND);

    const isOldResolver = this.oldResolverDomains.has(domain);
    if (query.signature === 'supportsInterface(bytes4)') {
      expect(query.args[0]).toBe(MULTICOIN_INTERFACE);
      return resolved(resolverAbi.encodeFunctionResult('supportsInterface', [!isOldResolver]));
    }

    expect(query.args[0]).toBe(namehash(domain));
    // An old resolver knows only this method, so the Ethereum address must be read by it
    if (query.signature === 'addr(bytes32)') {
      return this.records[domain][ETHEREUM_COIN_TYPE] ?? ethereumRecord(ZERO_ADDRESS);
    }
    if (isOldResolver) return resolverError('0x');

    expect(String(query.args[1])).not.toBe(ETHEREUM_COIN_TYPE);
    return this.records[domain][String(query.args[1])] ?? record('0x');
  }
}

function resolved(value: string): RpcAnswer {
  return { result: resolverAbi.encodeFunctionResult('resolve', [value, UNIVERSAL_RESOLVER]) };
}

function ethereumRecord(address: string) {
  return resolved(resolverAbi.encodeFunctionResult('addr(bytes32)', [address]));
}

/** The record of a chain other than Ethereum */
function record(address: string) {
  return resolved(resolverAbi.encodeFunctionResult('addr(bytes32,uint256)', [address]));
}

function emptyRecord() {
  return resolved('0x');
}

function revert(data: string): RpcAnswer {
  return { error: { code: 3, message: 'execution reverted', data } };
}

function resolverError(data: string) {
  return revert(`0x95c0c752${AbiCoder.defaultAbiCoder().encode(['bytes'], [data]).slice(2)}`);
}

/** Asks to read the record at one of the URLs and to bring the answer back (EIP-3668) */
function offchainLookup(urls: string[]) {
  return revert(new Interface([
    'error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callback, bytes extraData)',
  ]).encodeErrorResult('OffchainLookup', [UNIVERSAL_RESOLVER, urls, '0xabcd', LOOKUP_CALLBACK, '0x']));
}

const originalFetch = global.fetch;
const originalGetUrl = new FetchRequest('https://rpc.invalid').getUrlFunc;
const fetchMock = jest.fn();
/** Ethers sends its own requests past `fetch` */
const ethersRequestMock = jest.fn();
let mainnet: FakeEnsProvider;

beforeEach(() => {
  mainnet = new FakeEnsProvider(1);
  mockProviders.mainnet = mainnet;
  // The app calls its Ethereum testnet by the chain id 5, where ENS does not exist
  mockProviders.testnet = new FakeEnsProvider(5);
  fetchMock.mockReset().mockResolvedValue({
    ok: true, status: 200, json: () => Promise.resolve({ data: BASE_WALLET }),
  });
  global.fetch = fetchMock;
  ethersRequestMock.mockReset().mockRejectedValue(new Error('No network'));
  FetchRequest.registerGetUrl(ethersRequestMock);
});

afterAll(() => {
  global.fetch = originalFetch;
  FetchRequest.registerGetUrl(originalGetUrl);
});

describe('resolveAddress', () => {
  it('returns a plain address as it is, without a request', async () => {
    expect(await resolveAddress('mainnet', 'base', WALLET)).toEqual({ address: WALLET });
    expect(mainnet.requestCount).toBe(0);
  });

  it.each(['vitalik', 'vitalik.ton', '0x1234', ''])('rejects %j as an invalid address', async (text) => {
    expect(await resolveAddress('mainnet', 'ethereum', text)).toEqual({ error: ApiCommonError.InvalidAddress });
  });

  it('resolves a domain and names the recipient by its normal form', async () => {
    mainnet.records['vitalik.eth'] = { [ETHEREUM_COIN_TYPE]: ethereumRecord(WALLET) };

    expect(await resolveAddress('mainnet', 'ethereum', 'Vitalik.ETH')).toEqual({
      address: WALLET, name: 'vitalik.eth',
    });
  });

  it('prefers the address that the domain has in the chain of the transfer', async () => {
    mainnet.records['jesse.eth'] = {
      [ETHEREUM_COIN_TYPE]: ethereumRecord(WALLET),
      [BASE_COIN_TYPE]: record(BASE_WALLET),
    };

    expect(await resolveAddress('mainnet', 'base', 'jesse.eth')).toEqual({
      address: BASE_WALLET, name: 'jesse.eth',
    });
  });

  it('reads a record stored outside Ethereum through the gateway of ENS, without redirects', async () => {
    mainnet.records['jesse.base.eth'] = { [BASE_COIN_TYPE]: offchainLookup([ENS_GATEWAY]) };

    expect(await resolveAddress('mainnet', 'base', 'jesse.base.eth')).toEqual({
      address: BASE_WALLET, name: 'jesse.base.eth',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${ENS_GATEWAY}/`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(JSON.parse(init.body)).toEqual({ data: '0xabcd', sender: UNIVERSAL_RESOLVER.toLowerCase() });
  });

  it.each([
    'http://localhost:8080/{data}', 'https://other.example', `${ENS_GATEWAY}.other.example`, 'http://ccip-v3.ens.xyz',
  ])('sends no request to %s that the answer of the node names', async (url) => {
    mainnet.records['jesse.base.eth'] = {
      [ETHEREUM_COIN_TYPE]: ethereumRecord(WALLET), [BASE_COIN_TYPE]: offchainLookup([url]),
    };

    await expect(resolveAddress('mainnet', 'base', 'jesse.base.eth')).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ethersRequestMock).not.toHaveBeenCalled();
  });

  it('needs no Ethereum address when the domain has one in the chain', async () => {
    mainnet.records['jesse.eth'] = {
      [ETHEREUM_COIN_TYPE]: resolverError(GATEWAY_FAILURE),
      [BASE_COIN_TYPE]: record(BASE_WALLET),
    };

    expect(await resolveAddress('mainnet', 'base', 'jesse.eth')).toEqual({
      address: BASE_WALLET, name: 'jesse.eth',
    });
  });

  it.each([
    ['a wallet', '0x'],
    ['a wallet that delegates to a contract', DELEGATED_WALLET_CODE],
  ])('takes the Ethereum address of %s when the domain has none in the chain, and says so', async (_, code) => {
    mainnet.records['vitalik.eth'] = { [ETHEREUM_COIN_TYPE]: ethereumRecord(WALLET) };
    mainnet.codes[WALLET] = code;

    expect(await resolveAddress('mainnet', 'base', 'vitalik.eth')).toEqual({
      address: WALLET, name: 'vitalik.eth', domainAddressChain: 'ethereum',
    });
  });

  it('does not take the Ethereum address of a contract for another chain', async () => {
    mainnet.records['uniswap.eth'] = { [ETHEREUM_COIN_TYPE]: ethereumRecord(WALLET) };
    mainnet.codes[WALLET] = '0x6080604052';

    expect(await resolveAddress('mainnet', 'base', 'uniswap.eth')).toEqual({ error: ApiCommonError.DomainNotResolved });
    expect(await resolveAddress('mainnet', 'ethereum', 'uniswap.eth')).toEqual({
      address: WALLET, name: 'uniswap.eth',
    });
  });

  it('finds the Ethereum address of a domain whose resolver is older than the addresses of other chains', async () => {
    mainnet.records['card.eth'] = { [ETHEREUM_COIN_TYPE]: ethereumRecord(WALLET) };
    mainnet.oldResolverDomains.add('card.eth');

    expect(await resolveAddress('mainnet', 'ethereum', 'card.eth')).toEqual({ address: WALLET, name: 'card.eth' });
    expect(await resolveAddress('mainnet', 'base', 'card.eth')).toEqual({
      address: WALLET, name: 'card.eth', domainAddressChain: 'ethereum',
    });
  });

  it.each<[string, RpcAnswer, RpcAnswer]>([
    ['the zero address', ethereumRecord(ZERO_ADDRESS), record(ZERO_ADDRESS)],
    ['an empty address', ethereumRecord(ZERO_ADDRESS), record('0x')],
    ['an empty answer', emptyRecord(), emptyRecord()],
    ['unreachable', resolverError(UNREACHABLE_NAME), resolverError(UNREACHABLE_NAME)],
  ])('does not resolve a domain whose records are %s', async (_, ethereumAnswer, baseAnswer) => {
    mainnet.records['nobody.uni.eth'] = { [ETHEREUM_COIN_TYPE]: ethereumAnswer, [BASE_COIN_TYPE]: baseAnswer };

    const expected = { error: ApiCommonError.DomainNotResolved };
    expect(await resolveAddress('mainnet', 'ethereum', 'nobody.uni.eth')).toEqual(expected);
    expect(await resolveAddress('mainnet', 'base', 'nobody.uni.eth')).toEqual(expected);
  });

  it('does not resolve a domain that nobody owns', async () => {
    expect(await resolveAddress('mainnet', 'base', 'no-such-name.eth')).toEqual({
      error: ApiCommonError.DomainNotResolved,
    });
  });

  it('does not request a domain with a look-alike letter', async () => {
    // The first "a" is Cyrillic
    expect(await resolveAddress('mainnet', 'ethereum', 'vitаlik.eth')).toEqual({
      error: ApiCommonError.DomainNotResolved,
    });
    expect(mainnet.requestCount).toBe(0);
  });

  it('does not resolve domains on the testnet', async () => {
    expect(await resolveAddress('testnet', 'ethereum', 'vitalik.eth')).toEqual({
      error: ApiCommonError.DomainNotResolved,
    });
  });

  it.each<[string, RpcAnswer]>([
    ['the gateway of the resolver fails', resolverError(GATEWAY_FAILURE)],
    ['the resolver fails for a reason of its own', resolverError(REVERT_WITH_REASON)],
    ['the resolver fails without a reason', resolverError('0x')],
    ['the node fails', { error: { code: -32000, message: 'header not found' } }],
  ])('throws instead of taking the Ethereum address when %s', async (_, answer) => {
    mainnet.records['vitalik.eth'] = { [ETHEREUM_COIN_TYPE]: ethereumRecord(WALLET), [BASE_COIN_TYPE]: answer };

    await expect(resolveAddress('mainnet', 'base', 'vitalik.eth')).rejects.toThrow();
  });
});
