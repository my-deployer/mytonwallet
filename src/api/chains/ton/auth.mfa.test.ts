const mockGetWalletInfos = jest.fn();
const mockRunMethod = jest.fn();
const mockBackendResolve = jest.fn();

jest.mock('./toncenter', () => ({ getWalletInfos: (...args: unknown[]) => mockGetWalletInfos(...args) }));
jest.mock('../../transport/BackendTransportSdk', () => ({
  getBackendTransportSdk: () => ({ ton: { resolveMfaExtensionAddress: mockBackendResolve } }),
}));

import * as tonCore from './util/tonCore';
import { setIsBackendTransportEnabled } from '../../transport/config';
import { getWalletFromPrivateKey } from './auth';

// Synthetic key only: no network, storage or signing request is made.
const PRIVATE_KEY = '11'.repeat(32);

describe('W5 import with unavailable MFA discovery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(tonCore, 'getTonClient').mockReturnValue({
      runMethodWithError: mockRunMethod,
      getAddressInfo: () => Promise.resolve({ state: 'uninitialized', code: '' }),
    } as unknown as ReturnType<typeof tonCore.getTonClient>);
    mockGetWalletInfos.mockImplementation((_network, addresses: string[]) => Promise.resolve(Object.fromEntries(
      addresses.map((address) => [address, {
        address, balance: 1n, isInitialized: true, seqno: 1, lastTxId: 'confirmed-transaction',
      }]),
    )));
    mockRunMethod.mockRejectedValue(new Error('Local RPC unavailable'));
    mockBackendResolve.mockRejectedValue(new Error('Transport RPC unavailable'));
  });

  afterEach(() => {
    setIsBackendTransportEnabled(false);
    jest.restoreAllMocks();
  });

  it.each([false, true])('imports the discovered W5 wallet without MFA when transport=%s', async (useTransport) => {
    setIsBackendTransportEnabled(useTransport);

    const wallet = await getWalletFromPrivateKey('mainnet', PRIVATE_KEY);

    expect(wallet).toMatchObject({ version: 'W5', isInitialized: true, lastTxId: 'confirmed-transaction' });
    expect(wallet.mfa).toBeUndefined();
    expect(useTransport ? mockBackendResolve : mockRunMethod).toHaveBeenCalled();
  });
});
