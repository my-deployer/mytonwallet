import '../../../util/bigintPatch';

import { Address, beginCell } from '@ton/core';

import type { ApiTokenWithPrice } from '../../types';
import { ApiCommonError } from '../../types';

jest.mock('../../environment', () => ({
  getEnvironment: () => ({ apiHeaders: undefined, byNetwork: { mainnet: {}, testnet: {} } }),
}));
jest.mock('../../common/backend', () => ({ callBackendGet: jest.fn() }));
jest.mock('../../common/accounts', () => ({ fetchStoredChainAccount: jest.fn() }));
jest.mock('../../db', () => ({ tokenRepository: { bulkPut: jest.fn().mockResolvedValue(undefined) } }));
jest.mock('./util/signer', () => ({ ...jest.requireActual('./util/signer'), getSigner: jest.fn() }));

const ACCOUNT_ID = '0-mainnet';
const NETWORK = 'mainnet';
const SENDER = new Address(0, Buffer.alloc(32, 1)).toString();
const RECIPIENT = new Address(0, Buffer.alloc(32, 2)).toString();
const TOKEN_WALLET = new Address(0, Buffer.alloc(32, 3));
const MINTER = new Address(0, Buffer.alloc(32, 4));
const TOKEN_ADDRESS = MINTER.toString({ bounceable: true, urlSafe: true });
const TOKEN: ApiTokenWithPrice = {
  tokenId: `ton:${TOKEN_ADDRESS}`,
  tokenAddress: TOKEN_ADDRESS,
  chain: 'ton',
  name: 'Test jetton',
  symbol: 'TEST',
  decimals: 9,
  priceUsd: 1,
  percentChange24h: 0,
};
const TON_BALANCE = 5_000_000_000n;
const SEQNO = 5;
const KNOWN_ADDRESS_LIST = {
  knownAddresses: {}, scamMarkers: [], trustedSites: [], trustedCollections: [], tonNftSuperCollections: [],
};

type ProviderAnswer = { status: number; body: unknown } | 'hang';

function toCell(address: Address) {
  return ['cell', { bytes: beginCell().storeAddress(address).endCell().toBoc().toString('base64') }];
}

/** Names a provider request the way the tests expect to see it: the v2 method or get method, or the v3 path */
function describeRequest(input: string, init?: RequestInit) {
  const url = new URL(input);
  if (url.pathname.endsWith('/jsonRPC')) {
    const { method, params } = JSON.parse(init!.body as string);
    return method === 'runGetMethod' ? `v2 ${params.method}` : `v2 ${method}`;
  }

  return url.pathname.replace(/^\/api/, '');
}

describe('a TON transfer the user waits for', () => {
  let requests: string[];
  let answer: (name: string, url: URL) => ProviderAnswer;
  let hasBroadcast: boolean;

  /** The answers of a healthy provider: every address is an active wallet, and every jetton wallet holds 1 unit */
  function answerAsHealthyProvider(name: string, url: URL): ProviderAnswer {
    switch (name) {
      case 'v2 getAddressInformation':
        return ok({
          result: {
            balance: '0', state: 'active', code: '', data: '', last_transaction_id: { lt: '1', hash: '' },
          },
        });
      case 'v2 get_wallet_address':
        return ok({ result: { exit_code: 0, gas_used: 0, stack: [toCell(TOKEN_WALLET)] } });
      case 'v2 get_wallet_data':
        return ok({
          result: {
            exit_code: 0,
            gas_used: 0,
            stack: [
              ['num', '0x1'],
              toCell(Address.parse(SENDER)),
              toCell(MINTER),
              ['cell', { bytes: beginCell().endCell().toBoc().toString('base64') }],
            ],
          },
        });
      case 'v2 estimateFee':
        return ok({
          result: {
            source_fees: {
              in_fwd_fee: 1000, storage_fee: 1000, gas_fee: 1000, fwd_fee: 1000,
            },
          },
        });
      case 'v2 sendBocReturnHashNoError':
        hasBroadcast = true;
        return ok({ result: { hash: 'hash' } });
      case '/v3/walletStates': {
        const addresses = url.searchParams.get('address')!.split(',');
        const rawAddresses = addresses.map((address) => Address.parse(address).toRawString());
        return ok({
          wallets: rawAddresses.map((address) => ({
            address,
            balance: TON_BALANCE.toString(),
            status: 'active',
            // The wallet takes the transfer at once, so the wait for it ends at its first read
            seqno: hasBroadcast ? SEQNO + 1 : SEQNO,
          })),
          address_book: Object.fromEntries(rawAddresses.map((address, index) => [
            address, { user_friendly: addresses[index] },
          ])),
        });
      }
      default:
        // An emulation that cannot be read makes the draft estimate its fee through `estimateFee`
        return ok({});
    }
  }

  function ok(body: unknown): ProviderAnswer {
    return { status: 200, body };
  }

  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
    requests = [];
    hasBroadcast = false;
    answer = answerAsHealthyProvider;

    global.fetch = jest.fn((input: string, init?: RequestInit) => {
      const name = describeRequest(input, init);
      requests.push(name);
      const result = answer(name, new URL(input));
      if (result === 'hang') {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        });
      }

      return Promise.resolve({
        ok: result.status < 400,
        status: result.status,
        headers: { get: () => undefined },
        json: () => Promise.resolve(result.body),
      } as unknown as Response);
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /** A fresh copy of the SDK modules: their breaker, request queue and caches start empty in every test */
  async function loadSdk() {
    const { callBackendGet } = await import('../../common/backend');
    const { fetchStoredChainAccount } = await import('../../common/accounts');
    const { getSigner } = await import('./util/signer');
    const { tryUpdateKnownAddresses } = await import('../../common/addresses');
    const { tokensPreload, updateTokens } = await import('../../common/tokens');
    const { callToncenterV3 } = await import('./toncenter/other');
    const { CircuitOpenError } = await import('../../../util/circuitBreaker');
    const transfer = await import('./transfer');
    // The SDK checks a cell against its own copy of the library, which is a new one after the module reset
    const { beginCell: beginSdkCell } = await import('@ton/core');

    jest.mocked(callBackendGet).mockResolvedValue(KNOWN_ADDRESS_LIST);
    jest.mocked(fetchStoredChainAccount).mockResolvedValue({
      type: 'ton',
      byChain: { ton: { address: SENDER, version: 'v4R2', publicKey: '00'.repeat(32), index: 0 } },
    });
    jest.mocked(getSigner).mockReturnValue({
      isMock: true,
      signTransactions: jest.fn().mockResolvedValue([beginSdkCell().endCell()]),
    } as unknown as ReturnType<typeof getSigner>);
    await tryUpdateKnownAddresses();
    tokensPreload.resolve();
    await updateTokens([TOKEN]);

    return { ...transfer, callToncenterV3, CircuitOpenError };
  }

  /** Runs `task` to its end while the provider answers at once and the clock moves */
  async function settle<T>(task: Promise<T>, duration = 2000) {
    void task.catch(() => {});
    await jest.advanceTimersByTimeAsync(duration);
    return task;
  }

  /** Opens the breaker of the provider the way failing background requests do, and shows that it refuses them */
  async function openBreaker(sdk: Awaited<ReturnType<typeof loadSdk>>) {
    const healthyAnswer = answer;
    answer = () => ({ status: 403, body: { error: 'Forbidden' } });
    for (let i = 0; i < 5; i++) {
      await settle(sdk.callToncenterV3(NETWORK, '/background').catch(() => undefined), 200);
    }
    answer = healthyAnswer;
    requests = [];

    await expect(settle(sdk.callToncenterV3(NETWORK, '/background'), 200))
      .rejects.toBeInstanceOf(sdk.CircuitOpenError);
    expect(requests).toEqual([]);
  }

  /** Queues background requests that take the next slots of the provider queue, a slot every 100 ms */
  function queueBackground(sdk: Awaited<ReturnType<typeof loadSdk>>, count: number) {
    return Array.from({ length: count }, (_, index) => sdk.callToncenterV3(NETWORK, `/background-${index}`));
  }

  describe('while background requests wait in the provider queue', () => {
    it('sends every request of a TON draft ahead of them', async () => {
      const sdk = await loadSdk();
      const background = queueBackground(sdk, 4);

      const draft = await settle(sdk.checkTransactionDraft({
        accountId: ACCOUNT_ID, toAddress: RECIPIENT, amount: 1_000_000_000n,
      }));
      await Promise.all(background);

      expect(draft).not.toHaveProperty('error');
      expect(requests).toEqual([
        '/v3/background-0',
        'v2 getAddressInformation',
        '/v3/walletStates',
        '/emulate/v1/emulateTrace',
        'v2 estimateFee',
        '/v3/background-1',
        '/v3/background-2',
        '/v3/background-3',
      ]);
    });

    it('sends every request of a jetton draft ahead of them', async () => {
      const sdk = await loadSdk();
      const background = queueBackground(sdk, 4);

      const draft = await settle(sdk.checkTransactionDraft({
        accountId: ACCOUNT_ID, toAddress: RECIPIENT, amount: 1n, tokenAddress: TOKEN_ADDRESS,
      }));
      await Promise.all(background);

      expect(draft).not.toHaveProperty('error');
      expect(requests).toEqual([
        '/v3/background-0',
        // The recipient and the sender
        'v2 getAddressInformation',
        '/v3/walletStates',
        // The jetton wallet of the sender: its address, state, minter and code
        'v2 get_wallet_address',
        '/v3/walletStates',
        'v2 get_wallet_data',
        'v2 getAddressInformation',
        // Its balance
        'v2 getAddressInformation',
        'v2 get_wallet_data',
        '/emulate/v1/emulateTrace',
        'v2 estimateFee',
        '/v3/background-1',
        '/v3/background-2',
        '/v3/background-3',
      ]);
    });

    it('sends every request of a transfer, the broadcast included, ahead of them', async () => {
      const sdk = await loadSdk();
      const background = queueBackground(sdk, 4);

      const result = await settle(sdk.submitGasfullTransfer({
        accountId: ACCOUNT_ID, toAddress: RECIPIENT, amount: 1_000_000_000n, fee: 1_000_000n, enclaveToken: 'token',
      }));
      await Promise.all(background);

      expect(result).toMatchObject({ txId: expect.any(String) });
      expect(requests.slice(0, 4)).toEqual([
        '/v3/background-0',
        '/v3/walletStates',
        'v2 sendBocReturnHashNoError',
        '/v3/background-1',
      ]);
    });
  });

  describe('while the breaker of the provider refuses background requests', () => {
    it('checks a draft against the provider', async () => {
      const sdk = await loadSdk();
      await openBreaker(sdk);

      const draft = await settle(sdk.checkTransactionDraft({
        accountId: ACCOUNT_ID, toAddress: RECIPIENT, amount: 1_000_000_000n,
      }));

      expect(draft).not.toHaveProperty('error');
      expect(draft.explainedFee).toBeDefined();
      expect(requests[0]).toBe('v2 getAddressInformation');
    });

    it('broadcasts a transfer whose first request is the broadcast', async () => {
      const sdk = await loadSdk();
      // The draft leaves the state of the wallet for the transfer that follows it within seconds
      await settle(sdk.checkTransactionDraft({
        accountId: ACCOUNT_ID, toAddress: RECIPIENT, amount: 1_000_000_000n,
      }), 1000);
      await openBreaker(sdk);

      const result = await settle(sdk.submitGasfullTransfer({
        accountId: ACCOUNT_ID, toAddress: RECIPIENT, amount: 1_000_000_000n, fee: 1_000_000n, enclaveToken: 'token',
      }));

      expect(result).toMatchObject({ txId: expect.any(String) });
      expect(requests[0]).toBe('v2 sendBocReturnHashNoError');
    });
  });

  describe('while the provider does not answer', () => {
    it('answers a draft with a server error once its deadline passes, and not before', async () => {
      answer = () => 'hang';
      const sdk = await loadSdk();
      const onDraft = jest.fn();

      void sdk.checkTransactionDraft({
        accountId: ACCOUNT_ID, toAddress: RECIPIENT, amount: 1_000_000_000n,
      }).then(onDraft);
      await jest.advanceTimersByTimeAsync(19_900);

      // The first try has timed out and the second one waits for its answer
      expect(requests).toEqual(['v2 getAddressInformation', 'v2 getAddressInformation']);
      expect(onDraft).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(200);

      expect(onDraft).toHaveBeenCalledWith({ error: ApiCommonError.ServerError });
    });
  });
});
