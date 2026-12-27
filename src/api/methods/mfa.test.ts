const mockResolveExtensionAddress = jest.fn();
const mockGetAddressInfo = jest.fn();
const mockRunMethod = jest.fn();
const mockIsBackendTransportEnabled = jest.fn(() => false);
const mockBackendResolveMfa = jest.fn();

jest.mock('../chains/ton/util/tonCore', () => ({
  getTonClient: () => ({
    getAddressInfo: (...args: unknown[]) => mockGetAddressInfo(...args),
    runMethodWithError: (...args: unknown[]) => mockRunMethod(...args),
  }),
}));
jest.mock('../transport/config', () => ({
  isBackendTransportEnabled: () => mockIsBackendTransportEnabled(),
}));
jest.mock('../transport/BackendTransportSdk', () => ({
  getBackendTransportSdk: () => ({ ton: { resolveMfaExtensionAddress: mockBackendResolveMfa } }),
}));

const mockFetchWalletExtensionState = jest.fn();
const mockFetchStoredChainAccount = jest.fn();
const mockUpdateStoredWallet = jest.fn();
const mockFetchRecovery = jest.fn();
const mockStartRecovery = jest.fn();
const mockCancelRecovery = jest.fn();

jest.mock('../chains', () => ({
  __esModule: true,
  default: { ton: { mfa: {
    resolveExtensionAddress: (...args: unknown[]) => mockResolveExtensionAddress(...args),
    fetchWalletExtensionState: (...args: unknown[]) => mockFetchWalletExtensionState(...args),
    fetchMfaRecoveryState: (...args: unknown[]) => mockFetchRecovery(...args),
    startOrFinishMfaRecovery: (...args: unknown[]) => mockStartRecovery(...args),
    cancelMfaRecovery: (...args: unknown[]) => mockCancelRecovery(...args),
  } } },
}));

jest.mock('../common/accounts', () => ({
  fetchStoredAccount: jest.fn(),
  fetchStoredAddress: jest.fn(() => Promise.resolve('0:' + 'a'.repeat(64))),
  fetchStoredChainAccount: (...args: unknown[]) => mockFetchStoredChainAccount(...args),
  setAccountValue: jest.fn(),
  updateStoredWallet: (...args: unknown[]) => mockUpdateStoredWallet(...args),
}));

jest.mock('../common/mfa', () => ({}));

jest.mock('./other', () => ({
  getBackendAuthToken: jest.fn(),
  getStoredBackendAuthToken: jest.fn(() => Promise.resolve(undefined)),
}));

import { Address, beginCell, Dictionary, TupleReader } from '@ton/core';
import { WalletContractV5R1 } from '@ton/ton/dist/wallets/WalletContractV5R1';

import type { ApiMfa } from '../types';

import fullMfaCode from '../chains/ton/contracts/mfaExtensionCode.fixture.json';
import { fetchWalletExtensionState, resolveMfaExtensionAddress } from '../chains/ton/contracts/util';
import {
  cancelMfaRecovery, fetchMfaRecoveryState, initMfa, refreshMfaState,
  refreshMfaStateAndNotify, startOrFinishMfaRecovery,
} from './mfa';

const ACCOUNT_ID = '4-mainnet';
const MFA_ADDRESS = '0:38976748c39aa4c7e2f5b5fb13680c4283554df6611caddc25081546d70397c0';

describe('refreshMfaStateAndNotify', () => {
  const onUpdate = jest.fn();
  let storedMfa: ApiMfa | undefined;

  beforeEach(() => {
    initMfa(onUpdate);
    mockResolveExtensionAddress.mockReset().mockResolvedValue(undefined);
    mockIsBackendTransportEnabled.mockReturnValue(false);
    mockFetchWalletExtensionState.mockResolvedValue({ hasUnknownExtension: false, isSignatureAllowed: true });
    storedMfa = undefined;
    mockFetchRecovery.mockResolvedValue({ phase: 'idle', blockedUntil: 0, isGasSufficient: true });
    mockFetchStoredChainAccount.mockImplementation(() => Promise.resolve({
      type: 'ton',
      byChain: { ton: { address: '0:' + 'a'.repeat(64), mfa: storedMfa } },
    }));
    mockUpdateStoredWallet.mockImplementation((_accountId, _chain, { mfa }: { mfa?: ApiMfa }) => {
      storedMfa = mfa;
      return Promise.resolve();
    });
  });

  afterEach(() => {
    onUpdate.mockReset();
    mockFetchWalletExtensionState.mockReset();
    mockFetchStoredChainAccount.mockReset();
    mockUpdateStoredWallet.mockReset();
  });

  it('reports MFA that the storage already has when nothing was reported yet', async () => {
    storedMfa = { address: MFA_ADDRESS };
    mockResolveExtensionAddress.mockResolvedValue(MFA_ADDRESS);
    mockFetchWalletExtensionState.mockResolvedValue({ hasUnknownExtension: false, isSignatureAllowed: false });

    const { mfa: reportedMfa } = await refreshMfaStateAndNotify(ACCOUNT_ID);

    expect(mockUpdateStoredWallet).not.toHaveBeenCalled();
    expect(onUpdate).toHaveBeenCalledWith({
      type: 'updateAccount',
      accountId: ACCOUNT_ID,
      chain: 'ton',
      mfa: { address: MFA_ADDRESS },
      mfaRecovery: { phase: 'idle', blockedUntil: 0, isGasSufficient: true },
    });
    expect(reportedMfa).toEqual({ address: MFA_ADDRESS });
  });

  it('does not report unchanged MFA again', async () => {
    storedMfa = { address: MFA_ADDRESS };
    mockResolveExtensionAddress.mockResolvedValue(MFA_ADDRESS);
    mockFetchWalletExtensionState.mockResolvedValue({ hasUnknownExtension: false, isSignatureAllowed: false });

    await refreshMfaStateAndNotify(ACCOUNT_ID, { address: MFA_ADDRESS });

    expect(onUpdate).toHaveBeenCalledWith({
      type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'ton',
      mfaRecovery: { phase: 'idle', blockedUntil: 0, isGasSufficient: true },
    });
  });

  it('restores unchanged recovery to a new caller reusing the same account ID', async () => {
    storedMfa = { address: MFA_ADDRESS };
    mockResolveExtensionAddress.mockResolvedValue(MFA_ADDRESS);
    const recovery = {
      phase: 'inProgress', extensionAddress: MFA_ADDRESS, blockedUntil: 1_800_000_000,
      isGasSufficient: true, isStartedHere: false,
    };
    mockFetchRecovery.mockResolvedValue(recovery);
    await refreshMfaStateAndNotify(ACCOUNT_ID, storedMfa);
    onUpdate.mockClear();

    // Re-import recreates the caller and account data without resetting the SDK recovery map
    storedMfa = { address: MFA_ADDRESS };
    await refreshMfaStateAndNotify(ACCOUNT_ID);

    expect(onUpdate).toHaveBeenCalledWith({
      type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'ton',
      mfa: storedMfa, mfaRecovery: recovery,
    });
  });

  it('reports extension changes once per session and always sends the first snapshot of a new session', async () => {
    const initial = { hasUnknownExtension: false, isSignatureAllowed: true };
    mockFetchWalletExtensionState.mockResolvedValue(initial);
    let reported = await refreshMfaStateAndNotify(ACCOUNT_ID);
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ extensionState: initial }));
    onUpdate.mockClear();

    reported = await refreshMfaStateAndNotify(ACCOUNT_ID, reported.mfa, reported.extensionState);
    expect(onUpdate).not.toHaveBeenCalled();

    for (const [hasUnknownExtension, isSignatureAllowed] of [[true, true], [true, false], [false, false]]) {
      const extensionState = { hasUnknownExtension, isSignatureAllowed };
      mockFetchWalletExtensionState.mockResolvedValue(extensionState);
      reported = await refreshMfaStateAndNotify(ACCOUNT_ID, reported.mfa, reported.extensionState);
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(onUpdate).toHaveBeenLastCalledWith({
        type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'ton', extensionState,
      });
      onUpdate.mockClear();
      reported = await refreshMfaStateAndNotify(ACCOUNT_ID, reported.mfa, reported.extensionState);
      expect(onUpdate).not.toHaveBeenCalled();
    }

    mockFetchWalletExtensionState.mockRejectedValueOnce(new Error('RPC unavailable'));
    const afterError = await refreshMfaStateAndNotify(ACCOUNT_ID, reported.mfa, reported.extensionState);
    expect(afterError.extensionState).toEqual(reported.extensionState);
    expect(onUpdate).not.toHaveBeenCalled();

    await refreshMfaStateAndNotify(ACCOUNT_ID);
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ extensionState: reported.extensionState }));
  });

  it.each([ACCOUNT_ID, '5-mainnet'])(
    'keeps MFA/recovery polling but leaves extensions to transport for account %s', async (accountId) => {
      mockIsBackendTransportEnabled.mockReturnValue(true);
      storedMfa = { address: MFA_ADDRESS };
      mockResolveExtensionAddress.mockResolvedValue(MFA_ADDRESS);
      const cachedExtensionState = { hasUnknownExtension: true, isSignatureAllowed: false };

      const reported = await refreshMfaStateAndNotify(accountId, undefined, cachedExtensionState);

      expect(mockFetchWalletExtensionState).not.toHaveBeenCalled();
      expect(reported.extensionState).toEqual(cachedExtensionState);
      expect(onUpdate.mock.calls).toEqual([[{
        type: 'updateAccount', accountId, chain: 'ton', mfa: storedMfa,
        mfaRecovery: { phase: 'idle', blockedUntil: 0, isGasSufficient: true },
      }]]);
    },
  );

  it('reports the removal of MFA it reported before', async () => {
    storedMfa = { address: MFA_ADDRESS };
    mockResolveExtensionAddress.mockResolvedValue(undefined);
    mockFetchWalletExtensionState.mockResolvedValue({ hasUnknownExtension: false, isSignatureAllowed: true });

    const { mfa: reportedMfa } = await refreshMfaStateAndNotify(ACCOUNT_ID, { address: MFA_ADDRESS });

    expect(storedMfa).toBeUndefined();
    expect(onUpdate).toHaveBeenCalledWith({
      type: 'updateAccount',
      accountId: ACCOUNT_ID,
      chain: 'ton',
      mfa: false,
      mfaRecovery: false,
    });
    expect(reportedMfa).toBe(false);
  });

  it('reports the removal of MFA that another flow stored after the absence was reported', async () => {
    storedMfa = { address: MFA_ADDRESS };
    mockResolveExtensionAddress.mockResolvedValue(undefined);
    mockFetchWalletExtensionState.mockResolvedValue({ hasUnknownExtension: false, isSignatureAllowed: true });

    const { mfa: reportedMfa } = await refreshMfaStateAndNotify(ACCOUNT_ID, false);

    expect(storedMfa).toBeUndefined();
    expect(onUpdate).toHaveBeenCalledWith({
      type: 'updateAccount',
      accountId: ACCOUNT_ID,
      chain: 'ton',
      mfa: false,
      mfaRecovery: false,
    });
    expect(reportedMfa).toBe(false);
  });

  it('does not report the absence of MFA it reported before', async () => {
    mockFetchWalletExtensionState.mockResolvedValue({ hasUnknownExtension: false, isSignatureAllowed: true });

    await refreshMfaStateAndNotify(ACCOUNT_ID, false);

    expect(onUpdate).toHaveBeenCalledWith({
      type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'ton', mfaRecovery: false,
    });
  });
  it('does not let an aborted poll overwrite a newer snapshot or stored MFA', async () => {
    const controller = new AbortController();
    let finishOldRead!: (value: unknown) => void;
    mockResolveExtensionAddress.mockImplementationOnce(() => new Promise((resolve) => {
      finishOldRead = resolve;
    }));
    const oldPoll = refreshMfaStateAndNotify(ACCOUNT_ID, false, undefined, controller.signal);
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    mockFetchWalletExtensionState.mockResolvedValue({ hasUnknownExtension: false, isSignatureAllowed: true });
    await refreshMfaStateAndNotify(ACCOUNT_ID, false);
    onUpdate.mockClear();
    mockUpdateStoredWallet.mockClear();
    finishOldRead(MFA_ADDRESS);
    await expect(oldPoll).rejects.toThrow();
    expect(onUpdate).not.toHaveBeenCalled();
    expect(mockUpdateStoredWallet).not.toHaveBeenCalled();
  });

  it.each(['429', 'frozen', 'uninitialized'])(
    'keeps MFA available to import and polling when another extension is %s', async (failure) => {
      const official = '0:' + '2'.repeat(64);
      const unread = '0:' + '1'.repeat(64);
      const dictionary = Dictionary.empty(Dictionary.Keys.BigUint(256), Dictionary.Values.BigInt(1));
      dictionary.set(BigInt('0x' + '1'.repeat(64)), -1n);
      dictionary.set(BigInt('0x' + '2'.repeat(64)), -1n);
      const data = beginCell().storeBit(false).storeUint(0, 32).storeUint(0, 32)
        .storeUint(0, 256).storeDict(dictionary).endCell().toBoc().toString('base64');
      const code = WalletContractV5R1.create({ publicKey: Buffer.alloc(32) }).init.code.toBoc().toString('base64');
      mockRunMethod.mockImplementation(() => Promise.resolve({
        exit_code: 0,
        stack: new TupleReader([{ type: 'cell', cell: beginCell().storeDictDirect(dictionary).endCell() }]),
      }));
      mockGetAddressInfo.mockImplementation((address: string) => {
        if (address === unread) {
          if (failure === '429') throw new Error('429');
          return { state: failure, code: '' };
        }
        if (address === official) return { state: 'active', code: fullMfaCode.code };
        return { state: 'active', code, data };
      });
      mockResolveExtensionAddress.mockImplementation((network, _address, signal) => (
        resolveMfaExtensionAddress(network, Address.parse('0:' + 'a'.repeat(64)), signal)
      ));
      mockFetchWalletExtensionState.mockImplementation(fetchWalletExtensionState);

      expect(await refreshMfaState(ACCOUNT_ID)).toEqual({ changed: true, mfa: { address: official } });
      onUpdate.mockClear();
      expect((await refreshMfaStateAndNotify(ACCOUNT_ID)).mfa).toEqual({ address: official });
      expect(onUpdate).toHaveBeenCalledWith({
        type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'ton', mfa: { address: official },
        mfaRecovery: { phase: 'idle', blockedUntil: 0, isGasSufficient: true },
      });
      if (failure === 'uninitialized') {
        expect(onUpdate).toHaveBeenCalledWith({
          type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'ton',
          extensionState: { hasUnknownExtension: true, isSignatureAllowed: false },
        });
      } else {
        expect(onUpdate.mock.calls.some(([update]) => update.extensionState !== undefined)).toBe(false);
      }
    },
  );

  it('confirms MFA removal for import and polling when only an undeployed extension remains', async () => {
    const undeployed = '0:' + '1'.repeat(64);
    const dictionary = Dictionary.empty(Dictionary.Keys.BigUint(256), Dictionary.Values.BigInt(1));
    dictionary.set(BigInt('0x' + '1'.repeat(64)), -1n);
    const data = beginCell().storeBit(true).storeUint(0, 32).storeUint(0, 32)
      .storeUint(0, 256).storeDict(dictionary).endCell().toBoc().toString('base64');
    const code = WalletContractV5R1.create({ publicKey: Buffer.alloc(32) }).init.code.toBoc().toString('base64');
    mockRunMethod.mockImplementation(() => Promise.resolve({
      exit_code: 0,
      stack: new TupleReader([{ type: 'cell', cell: beginCell().storeDictDirect(dictionary).endCell() }]),
    }));
    mockGetAddressInfo.mockImplementation((address: string) => (
      address === undeployed ? { state: 'uninitialized', code: '' } : { state: 'active', code, data }
    ));
    mockResolveExtensionAddress.mockImplementation((network, address, signal) => (
      resolveMfaExtensionAddress(network, Address.parse(address), signal)
    ));
    mockFetchWalletExtensionState.mockImplementation(fetchWalletExtensionState);
    storedMfa = { address: MFA_ADDRESS };
    expect(await refreshMfaState(ACCOUNT_ID)).toEqual({ changed: true, mfa: undefined });
    expect(storedMfa).toBeUndefined();

    storedMfa = { address: MFA_ADDRESS };
    expect((await refreshMfaStateAndNotify(ACCOUNT_ID, storedMfa)).mfa).toBe(false);
    expect(storedMfa).toBeUndefined();
    expect(onUpdate).toHaveBeenCalledWith({
      type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'ton', mfa: false, mfaRecovery: false,
    });
    expect(onUpdate).toHaveBeenCalledWith({
      type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'ton',
      extensionState: { hasUnknownExtension: true, isSignatureAllowed: true },
    });
  });

  it('preserves the backend transport for import and polling when direct extension RPC is unavailable', async () => {
    mockIsBackendTransportEnabled.mockReturnValue(true);
    mockBackendResolveMfa.mockResolvedValue(MFA_ADDRESS);
    mockResolveExtensionAddress.mockImplementation((network, _address, signal) => (
      resolveMfaExtensionAddress(network, Address.parse('0:' + 'a'.repeat(64)), signal)
    ));
    mockFetchWalletExtensionState.mockImplementation(fetchWalletExtensionState);
    mockGetAddressInfo.mockRejectedValue(new Error('Direct RPC unavailable'));
    expect(await refreshMfaState(ACCOUNT_ID)).toEqual({ changed: true, mfa: { address: MFA_ADDRESS } });
    expect((await refreshMfaStateAndNotify(ACCOUNT_ID)).mfa).toEqual({ address: MFA_ADDRESS });
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ mfa: { address: MFA_ADDRESS } }));
  });

  it('reports a verified warning without clearing cached MFA when resolution fails', async () => {
    storedMfa = { address: MFA_ADDRESS };
    mockResolveExtensionAddress.mockRejectedValue(new Error('MFA RPC unavailable'));
    mockFetchWalletExtensionState.mockResolvedValue({ hasUnknownExtension: true, isSignatureAllowed: false });
    expect((await refreshMfaStateAndNotify(ACCOUNT_ID, storedMfa)).mfa).toEqual(storedMfa);
    expect(storedMfa).toEqual({ address: MFA_ADDRESS });
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith({
      type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'ton',
      extensionState: { hasUnknownExtension: true, isSignatureAllowed: false },
    });
  });

  it('replaces risk and clears it after removal, without clearing another account or MFA on RPC failure', async () => {
    storedMfa = { address: MFA_ADDRESS };
    mockResolveExtensionAddress.mockResolvedValue(MFA_ADDRESS);
    for (const [hasUnknownExtension, isSignatureAllowed] of [[true, true], [true, false], [false, false]]) {
      const extensionState = { hasUnknownExtension, isSignatureAllowed };
      mockFetchWalletExtensionState.mockResolvedValue(extensionState);
      await refreshMfaStateAndNotify(ACCOUNT_ID, storedMfa);
      expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ accountId: ACCOUNT_ID, extensionState }));
      expect(storedMfa).toEqual({ address: MFA_ADDRESS });
    }
    onUpdate.mockClear();
    mockFetchWalletExtensionState.mockRejectedValue(new Error('RPC unavailable'));
    expect((await refreshMfaStateAndNotify(ACCOUNT_ID, storedMfa)).mfa).toEqual(storedMfa);
    expect(onUpdate).not.toHaveBeenCalled();
    expect(storedMfa).toEqual({ address: MFA_ADDRESS });
  });
});

describe('recovery ownership in SDK storage', () => {
  const running = { phase: 'inProgress', blockedUntil: 1_800_000_000, isGasSufficient: true };
  beforeEach(() => {
    initMfa(jest.fn());
    mockUpdateStoredWallet.mockReset().mockResolvedValue(undefined);
    mockFetchStoredChainAccount.mockResolvedValue({ type: 'ton', byChain: { ton: { address: 'wallet' } } });
  });

  it('stores the deadline of a confirmed local start and returns it to every UI', async () => {
    mockStartRecovery.mockResolvedValue(running);
    expect(await startOrFinishMfaRecovery(ACCOUNT_ID, 'token')).toEqual({ ...running, isStartedHere: true });
    expect(mockUpdateStoredWallet).toHaveBeenCalledWith(ACCOUNT_ID, 'ton', {
      mfaRecoveryStartedHereUntil: running.blockedUntil,
    });
  });

  it('does not claim an unconfirmed start as initiated here', async () => {
    mockStartRecovery.mockResolvedValue({ error: 'MfaRecoveryNotConfirmed' });
    await startOrFinishMfaRecovery(ACCOUNT_ID, 'token');
    expect(mockUpdateStoredWallet).not.toHaveBeenCalled();
  });

  it('retires the local marker when the recovery is stopped', async () => {
    mockCancelRecovery.mockResolvedValue({ ...running, phase: 'cooldown' });
    expect(await cancelMfaRecovery(ACCOUNT_ID, 'token')).toEqual({
      ...running, phase: 'cooldown', isStartedHere: false,
    });
    expect(mockUpdateStoredWallet).toHaveBeenCalledWith(ACCOUNT_ID, 'ton', { mfaRecoveryStartedHereUntil: undefined });
  });

  it.each(['ledger', 'view'])('does not expose recovery state for %s', async (type) => {
    mockFetchStoredChainAccount.mockResolvedValue({ type, byChain: { ton: { address: 'wallet' } } });
    mockFetchRecovery.mockClear();
    expect(await fetchMfaRecoveryState(ACCOUNT_ID)).toBeUndefined();
    expect(mockFetchRecovery).not.toHaveBeenCalled();
  });
});
