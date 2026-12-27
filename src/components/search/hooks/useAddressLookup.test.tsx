import React, { useMemo } from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { addActionHandler, getGlobal, setGlobal } from '../../../global';

import type { ApiAddressInfo, ApiChain, ApiNetwork, ApiToken } from '../../../api/types';
import type { Account } from '../../../global/types';

import { INITIAL_STATE } from '../../../global/initialState';
import { getEvmChains } from '../../../util/chain';
import Deferred from '../../../util/Deferred';
import { cloneDeep } from '../../../util/iteratees';
import { rafPromise } from '../../../util/schedulers';
import { callApi } from '../../../api';
import { parseAddressQuery } from '../helpers/addressLookup';
import useAddressLookup from './useAddressLookup';

jest.mock('../../../api', () => ({ callApi: jest.fn() }));

// Teact renders a state change on the next frame
const RENDER_DELAY_MS = 50;
const LOOKUP_DELAY_MS = 200;
const TIMEOUT_MS = 5000;

const ACCOUNT_ID = '0-mainnet';
const TON_ADDRESS = 'EQBynBO23ywHy_CgarY9NK9FTz0yDsG82PtcbSTQgGoXwiuA';
const TESTNET_ADDRESS = 'kQBynBO23ywHy_CgarY9NK9FTz0yDsG82PtcbSTQgGoXwpAK';
const OTHER_TON_ADDRESS = 'UQBeMaC8Hy__d9i8UfmKCPx_Liw_pfwUwBd3Qz-0mMQMOxRO';
const EVM_ADDRESS = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const DOMAIN = 'alice.ton';
const ACCOUNT_CHAINS: Account['byChain'] = { ton: { address: OTHER_TON_ADDRESS }, ethereum: { address: EVM_ADDRESS } };
const TOKEN = { tokenId: `ton:${TON_ADDRESS}`, name: 'Jetton', symbol: 'JET', decimals: 9, chain: 'ton' } as ApiToken;
const NOT_A_TOKEN = { error: 'NotATokenAddress' };
const SETTLED = { isPending: false, isTokenPending: false, failedTargets: [] };

const handleFetchedToken = jest.fn();
addActionHandler('addFetchedToken', (global, actions, { token }) => {
  handleFetchedToken(token.tokenId);
});

let lookup: ReturnType<typeof useAddressLookup>;

function Harness({ text, network = 'mainnet' }: { text: string; network?: ApiNetwork }) {
  const request = useMemo(() => parseAddressQuery(text, network), [text, network]);
  lookup = useAddressLookup(network, request, ACCOUNT_CHAINS);

  return undefined;
}

describe('useAddressLookup', () => {
  let root: HTMLDivElement;
  let getAddressInfo: jest.Mock;
  let fetchToken: jest.Mock;

  async function render(text: string, network?: ApiNetwork) {
    TeactDOM.render(<Harness text={text} network={network} />, root);
    await jest.advanceTimersByTimeAsync(RENDER_DELAY_MS);
  }

  async function renderAndStart(text: string, network?: ApiNetwork) {
    await render(text, network);
    await jest.advanceTimersByTimeAsync(LOOKUP_DELAY_MS + RENDER_DELAY_MS);
  }

  // Let the frame scheduled by app initialization finish before the first case switches to fake timers
  beforeAll(() => rafPromise());

  beforeEach(() => {
    jest.useFakeTimers();
    root = document.createElement('div');
    document.body.append(root);
    setGlobal({ ...cloneDeep(INITIAL_STATE), currentAccountId: ACCOUNT_ID });
    handleFetchedToken.mockReset();
    getAddressInfo = jest.fn((_chain: ApiChain, _network: string, text: string) => (
      Promise.resolve({ resolvedAddress: text })
    ));
    fetchToken = jest.fn(() => Promise.resolve(NOT_A_TOKEN));
    jest.mocked(callApi).mockReset().mockImplementation(((name: string, ...args: unknown[]) => (
      name === 'getAddressInfo' ? getAddressInfo(...args) : fetchToken(...args)
    )) as typeof callApi);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(RENDER_DELAY_MS);
    root.remove();
    jest.useRealTimers();
  });

  it('looks the address up as a wallet and as a token once it stays the same for 200 ms', async () => {
    await render(TON_ADDRESS);
    expect(lookup.requests).toEqual({ ...SETTLED, isPending: true });

    await jest.advanceTimersByTimeAsync(LOOKUP_DELAY_MS - 2 * RENDER_DELAY_MS);
    expect(callApi).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(2 * RENDER_DELAY_MS);
    expect(getAddressInfo.mock.calls).toEqual([['ton', 'mainnet', TON_ADDRESS]]);
    expect(fetchToken.mock.calls).toEqual([[ACCOUNT_ID, 'ton', TON_ADDRESS]]);
    expect(lookup.requests).toEqual(SETTLED);
    expect(lookup.infoByChain).toEqual({ ton: { resolvedAddress: TON_ADDRESS } });
    expect(handleFetchedToken).not.toHaveBeenCalled();
  });

  it('puts a found token into the catalog, and asks for no token that the catalog has', async () => {
    fetchToken.mockResolvedValue(TOKEN);
    await renderAndStart(TON_ADDRESS);
    expect(handleFetchedToken.mock.calls).toEqual([[TOKEN.tokenId]]);

    setGlobal({
      ...getGlobal(), tokenInfo: { byTokenId: { [TOKEN.tokenId]: { ...TOKEN, priceUsd: 0, percentChange24h: 0 } } },
    });
    fetchToken.mockClear();
    await renderAndStart('');
    await renderAndStart(TON_ADDRESS);
    expect(fetchToken).not.toHaveBeenCalled();
    expect(lookup.requests).toEqual(SETTLED);
  });

  it('resolves a domain first and then checks its address for a token, without a gap in between', async () => {
    const info = new Deferred<ApiAddressInfo>();
    const token = new Deferred<ApiToken>();
    getAddressInfo.mockReturnValue(info.promise);
    fetchToken.mockReturnValue(token.promise);

    await renderAndStart(DOMAIN);
    expect(fetchToken).not.toHaveBeenCalled();

    info.resolve({ resolvedAddress: TON_ADDRESS });
    await jest.advanceTimersByTimeAsync(RENDER_DELAY_MS);
    expect(lookup.requests).toEqual({ ...SETTLED, isPending: true, isTokenPending: true });
    expect(fetchToken.mock.calls).toEqual([[ACCOUNT_ID, 'ton', TON_ADDRESS]]);

    token.resolve(TOKEN);
    await jest.advanceTimersByTimeAsync(RENDER_DELAY_MS);
    expect(lookup.requests).toEqual(SETTLED);
  });

  it('checks every network that accepts the address and repeats only the failed ones', async () => {
    getAddressInfo.mockImplementation((chain: ApiChain, _network: string, resolvedAddress: string) => Promise.resolve(
      chain === 'base' ? undefined : { resolvedAddress },
    ));
    await renderAndStart(EVM_ADDRESS);

    const chains = getAddressInfo.mock.calls.map(([chain]) => chain);
    expect(chains).toEqual(getEvmChains());
    expect(fetchToken).not.toHaveBeenCalled();
    expect(lookup.requests).toEqual({ ...SETTLED, failedTargets: ['wallet'] });
    expect(Object.keys(lookup.infoByChain).sort()).toEqual(chains.filter((chain) => chain !== 'base').sort());

    getAddressInfo.mockClear();
    getAddressInfo.mockResolvedValue({ resolvedAddress: EVM_ADDRESS });
    lookup.retry('wallet');
    await jest.advanceTimersByTimeAsync(RENDER_DELAY_MS);
    expect(getAddressInfo.mock.calls).toEqual([['base', 'mainnet', EVM_ADDRESS]]);
    expect(lookup.requests).toEqual(SETTLED);
    expect(Object.keys(lookup.infoByChain).sort()).toEqual([...chains].sort());
  });

  it.each([
    ['a domain that does not resolve', { error: 'DomainNotResolved' }, ['wallet']],
    ['a failed request', undefined, ['wallet']],
    ['an address the network rejects', { error: 'InvalidAddress' }, []],
    ['an address in a wrong format', { error: 'InvalidAddressFormat', resolvedAddress: TON_ADDRESS }, []],
    ['another error that comes with an address', { error: 'ServerError', resolvedAddress: TON_ADDRESS }, ['wallet']],
  ])('tells what to repeat after %s, which confirms no address', async (_, info, failedTargets) => {
    getAddressInfo.mockResolvedValue(info);
    await renderAndStart(DOMAIN);

    expect(lookup.requests).toEqual({ ...SETTLED, failedTargets });
    expect(lookup.infoByChain).toEqual({});
    expect(fetchToken).not.toHaveBeenCalled();
  });

  it('checks an address of the testnet there alone, and has nothing to repeat on the mainnet', async () => {
    await renderAndStart(TESTNET_ADDRESS);
    expect(callApi).not.toHaveBeenCalled();
    expect(lookup.requests).toEqual(SETTLED);

    await renderAndStart(TESTNET_ADDRESS, 'testnet');
    expect(getAddressInfo.mock.calls).toEqual([['ton', 'testnet', TESTNET_ADDRESS]]);
    expect(lookup.infoByChain).toEqual({ ton: { resolvedAddress: TESTNET_ADDRESS } });
  });

  it('ends each check 5 seconds after its start and ignores its late answer', async () => {
    const token = new Deferred<ApiToken>();
    fetchToken.mockReturnValueOnce(token.promise);

    await render(TON_ADDRESS);
    await jest.advanceTimersByTimeAsync(LOOKUP_DELAY_MS + TIMEOUT_MS - 2 * RENDER_DELAY_MS);
    expect(lookup.requests).toEqual({ ...SETTLED, isPending: true, isTokenPending: true });

    await jest.advanceTimersByTimeAsync(3 * RENDER_DELAY_MS);
    expect(lookup.requests).toEqual({ ...SETTLED, failedTargets: ['token'] });

    token.resolve(TOKEN);
    await jest.advanceTimersByTimeAsync(RENDER_DELAY_MS);
    expect(lookup.requests).toEqual({ ...SETTLED, failedTargets: ['token'] });
    expect(handleFetchedToken).not.toHaveBeenCalled();

    lookup.retry('token');
    await jest.advanceTimersByTimeAsync(RENDER_DELAY_MS);
    expect(getAddressInfo).toHaveBeenCalledTimes(1);
    expect(lookup.requests).toEqual(SETTLED);
  });

  it('drops the answers to an earlier text, even once the same text is typed again', async () => {
    const info = new Deferred<ApiAddressInfo>();
    const token = new Deferred<ApiToken>();
    getAddressInfo.mockReturnValueOnce(info.promise);
    fetchToken.mockReturnValueOnce(token.promise);

    await renderAndStart(TON_ADDRESS);
    await render(OTHER_TON_ADDRESS);
    await render(TON_ADDRESS);

    info.resolve({ resolvedAddress: TON_ADDRESS });
    token.resolve(TOKEN);
    await jest.advanceTimersByTimeAsync(RENDER_DELAY_MS);
    expect(lookup.requests).toEqual({ ...SETTLED, isPending: true });
    expect(lookup.infoByChain).toEqual({});
    expect(handleFetchedToken).not.toHaveBeenCalled();
  });

  it('sends no request for an empty text', async () => {
    await renderAndStart('');

    expect(lookup.requests).toBeUndefined();
    expect(callApi).not.toHaveBeenCalled();
  });
});
