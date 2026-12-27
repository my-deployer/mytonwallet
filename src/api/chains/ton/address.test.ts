import { Address } from '@ton/core';

import { ApiCommonError } from '../../types';

jest.mock('../../common/backend', () => ({ callBackendGet: jest.fn() }));
jest.mock('../../../util/logs', () => ({ logDebugError: jest.fn(), logDebug: jest.fn() }));

const ADDRESS = new Address(0, Buffer.alloc(32, 7)).toString({ bounceable: false, urlSafe: true });
const KNOWN_ADDRESS_LIST = {
  knownAddresses: {
    [new Address(0, Buffer.alloc(32, 7)).toString({ bounceable: true, urlSafe: true })]: {
      name: 'Exchange', isMemoRequired: true, isScam: false,
    },
  },
  scamMarkers: [],
  trustedSites: [],
  trustedCollections: [],
  tonNftSuperCollections: [],
};

describe('TON recipient flags from the known-address list', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function loadModules() {
    const { callBackendGet } = await import('../../common/backend');
    const { tryUpdateKnownAddresses } = await import('../../common/addresses');
    const { checkToAddress } = await import('./transfer');

    return { callBackendGet: jest.mocked(callBackendGet), tryUpdateKnownAddresses, checkToAddress };
  }

  it('should stop waiting for a list that does not load and mark the scam and memo flags unknown', async () => {
    const { callBackendGet, tryUpdateKnownAddresses, checkToAddress } = await loadModules();
    callBackendGet.mockReturnValue(new Promise(() => undefined));
    void tryUpdateKnownAddresses();

    const resultPromise = checkToAddress('mainnet', ADDRESS);
    await jest.advanceTimersByTimeAsync(3000);
    const result = await resultPromise;

    expect(result).toMatchObject({ resolvedAddress: ADDRESS, isKnownAddressListMissing: true });
    expect(result).not.toHaveProperty('isMemoRequired', true);
  });

  it('should report a required memo when the list loads during the check', async () => {
    const { callBackendGet, tryUpdateKnownAddresses, checkToAddress } = await loadModules();
    callBackendGet.mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => resolve(KNOWN_ADDRESS_LIST), 1000);
    }));
    void tryUpdateKnownAddresses();

    const resultPromise = checkToAddress('mainnet', ADDRESS);
    await jest.advanceTimersByTimeAsync(1000);

    const result = await resultPromise;
    expect(result).toMatchObject({ isMemoRequired: true, addressName: 'Exchange' });
    expect(result).not.toHaveProperty('isKnownAddressListMissing', true);
  });

  it('should keep the entered recipient whatever fields its known-address record has', async () => {
    const { callBackendGet, tryUpdateKnownAddresses, checkToAddress } = await loadModules();
    const [[key, record]] = Object.entries(KNOWN_ADDRESS_LIST.knownAddresses);
    const other = new Address(0, Buffer.alloc(32, 8)).toString({ bounceable: false, urlSafe: true });
    callBackendGet.mockResolvedValueOnce({
      ...KNOWN_ADDRESS_LIST, knownAddresses: { [key]: { ...record, address: other, resolvedAddress: other } },
    });
    await tryUpdateKnownAddresses();

    expect(await checkToAddress('mainnet', ADDRESS)).toMatchObject({
      resolvedAddress: ADDRESS, addressName: 'Exchange', isMemoRequired: true,
    });
  });

  it('should stop waiting for the list when the check is aborted', async () => {
    const { checkToAddress } = await loadModules();
    const controller = new AbortController();

    const resultPromise = checkToAddress('mainnet', ADDRESS, controller.signal);
    controller.abort();

    await expect(resultPromise).rejects.toBe(controller.signal.reason);
  });

  it('should keep the flags unknown when the list request fails', async () => {
    const { callBackendGet, tryUpdateKnownAddresses, checkToAddress } = await loadModules();
    callBackendGet.mockRejectedValue(new Error('HTTP Error 502'));

    await tryUpdateKnownAddresses();

    expect(await checkToAddress('mainnet', ADDRESS)).toMatchObject({ isKnownAddressListMissing: true });
  });

  it('should report a required memo once the list loads, and keep it after a failed refresh', async () => {
    const { callBackendGet, tryUpdateKnownAddresses, checkToAddress } = await loadModules();
    callBackendGet.mockResolvedValueOnce(KNOWN_ADDRESS_LIST);
    await tryUpdateKnownAddresses();

    const loaded = await checkToAddress('mainnet', ADDRESS);
    expect(loaded).toMatchObject({ isMemoRequired: true, isScam: false });
    expect(loaded).not.toHaveProperty('isKnownAddressListMissing', true);

    callBackendGet.mockRejectedValueOnce(new Error('HTTP Error 502'));
    await tryUpdateKnownAddresses();

    expect(await checkToAddress('mainnet', ADDRESS)).toMatchObject({ isMemoRequired: true });
  });
});

describe('TON domain resolution', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.doMock('../../environment', () => ({
      getEnvironment: () => ({ apiHeaders: undefined, byNetwork: { mainnet: {}, testnet: {} } }),
    }));
  });

  async function resolveDomain(rpcResponse: () => Promise<unknown>) {
    const { TonClient } = await import('./util/TonClient');
    const { resolveAddress } = await import('./address');
    jest.spyOn(TonClient.prototype, 'callRpc').mockImplementation(rpcResponse);

    return resolveAddress('mainnet', 'wallet.ton');
  }

  it('should report a domain whose resolver exits with an error as unresolved', async () => {
    const result = await resolveDomain(() => Promise.resolve({ exit_code: 9, gas_used: 0, stack: [] }));

    expect(result).toEqual({ error: ApiCommonError.DomainNotResolved });
  });

  it('should not report a network error mentioning an exit code as an unresolved domain', async () => {
    const result = resolveDomain(() => Promise.reject(new Error('Response is missing exit_code')));

    await expect(result).rejects.toThrow('Response is missing exit_code');
  });
});
