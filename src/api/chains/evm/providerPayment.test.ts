import { keccak256, Wallet } from 'ethers';

import { ApiTransactionError } from '../../types';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import { getEvmProvider } from './util/client';
import depositFixture from '../../../../tests/fixtures/perpsDeposit.json';
import { mockWebLocks } from '../../../../tests/helpers/webLocks';
import { getProviderPaymentRetryHash, hasPendingProviderPayment } from '../../common/providerPayment';
import { storage } from '../../storages';
import { estimateBatchUserOpFee, submitBatchUserOp } from './smartAccount/batch';
import { getEvmDelegationAddress } from './approvals';
import { submitCctpBalanceDeposit, submitEvmProviderPayment } from './providerPayment';

jest.mock('../../storages', () => ({ storage: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() } }));
jest.mock('./approvals', () => ({ getEvmDelegationAddress: jest.fn() }));
jest.mock('./smartAccount/batch', () => ({
  estimateBatchUserOpFee: jest.fn(),
  submitBatchUserOp: jest.fn(),
  validateEvmSwapCalls: jest.fn(),
}));
jest.mock('./util/client', () => ({ getEvmProvider: jest.fn() }));

const WALLET = depositFixture.permitData.values.from;
const ALCHEMY_DELEGATE = '0x77021100bD87b7008e5E1989d0Eb38555D0D0000';
let saved: unknown;
let restoreLocks: NoneToVoidFunction;

beforeAll(() => {
  restoreLocks = mockWebLocks();
});

afterAll(() => {
  restoreLocks();
});

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(getEvmProvider).mockReturnValue({
    getFeeData: () => Promise.resolve({ maxFeePerGas: 40_000_000n, gasPrice: 20_000_000n }),
    getBalance: () => Promise.resolve(10n ** 18n),
  } as never);
  jest.mocked(getEvmDelegationAddress).mockResolvedValue(ALCHEMY_DELEGATE);
  saved = undefined;
  jest.mocked(storage.getItem).mockImplementation(() => Promise.resolve(saved));
  jest.mocked(storage.setItem).mockImplementation((_key, value) => {
    saved = value;
    return Promise.resolve();
  });
  jest.mocked(storage.removeItem).mockImplementation(() => {
    saved = undefined;
    return Promise.resolve();
  });
});

test.each([
  { symbol: 'ETH', amount: '0.000012', needsGasless: false, maxCostLimit: 12_000_000_000_000n },
  { symbol: 'USDC', amount: '0.024', needsGasless: true, maxCostLimit: 24_000n },
])('a deposit with a reviewed $symbol limit keeps its permit after a timeout', async ({
  symbol, amount, needsGasless, maxCostLimit,
}) => {
  // The legacy preflight refuses this wallet. The reviewed deposit checks its selected fee in the submit instead.
  jest.mocked(estimateBatchUserOpFee).mockResolvedValue({ error: ApiTransactionError.InsufficientBalance });
  const deposit = { ...depositFixture, requiresPermitSignature: true as const };
  const signer = { network: 'mainnet' as const, address: WALLET, privateKey: `0x${'01'.padStart(64, '0')}` };
  const feeReview = { expiresAt: Date.now() + 60_000, networkFee: { symbol, amount } };
  const submit = () => submitCctpBalanceDeposit(signer, deposit, feeReview);
  const check = () => hasPendingProviderPayment('mainnet', WALLET);
  jest.mocked(submitBatchUserOp).mockImplementationOnce(async (...args) => {
    expect(args[5]).toMatchObject({
      maxCostLimit, needsGasless, gasToken: needsGasless ? ARBITRUM_USDC_MAINNET.tokenAddress : undefined,
    });
    await args[5]!.onSigned!(1n);
    const { nonce, validBefore } = deposit.permitData.values;
    expect(saved).toEqual({
      origin: 'arbitrum', proof: { txId: String(nonce), from: WALLET, validBefore: String(validBefore) },
    });
    return { error: ApiTransactionError.UnsuccesfulTransfer };
  });
  await expect(submit()).resolves.toEqual({ isPending: true });
  const call = jest.fn();
  const getBlock = jest.fn().mockResolvedValue({ timestamp: 1, number: 1 });
  jest.mocked(getEvmProvider).mockReturnValue({ call, getBlock } as never);
  call.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(`0x${'0'.repeat(64)}`);
  await expect(check()).resolves.toBe(true);
  await expect(submit()).resolves.toEqual({ error: 'EvmUserOperationPending' });
  expect(submitBatchUserOp).toHaveBeenCalledTimes(1);
  call.mockResolvedValue(`0x${'0'.repeat(63)}1`);
  await expect(check()).resolves.toBe(false);
  getBlock.mockResolvedValue({ number: 2, timestamp: Number(deposit.permitData.values.validBefore) });
  await expect(check()).resolves.toBe(false);
});

test('a lost EVM broadcast can only be replaced at its original nonce after it disappears from the node', async () => {
  const signer = new Wallet(`0x${'01'.padStart(64, '0')}`);
  const tx = { to: WALLET, value: 1n, chainId: 1n, nonce: 7, gasLimit: 21000n, gasPrice: 1n };
  const populate = jest.spyOn(signer, 'populateTransaction').mockImplementation(({ value, nonce }) => (
    Promise.resolve({ ...tx, value: value ?? tx.value, nonce: nonce ?? tx.nonce })
  ));
  const hash = keccak256(await signer.signTransaction(tx));
  const broadcastTransaction = jest.fn().mockImplementation(() => {
    expect(saved).toEqual({ origin: 'ethereum', proof: { txId: hash, from: signer.address, nonce: 7 } });
    return Promise.reject(new Error('connection lost'));
  });
  const getTransactionCount = jest.fn().mockResolvedValue(7);
  const getTransaction = jest.fn().mockResolvedValue({ hash });
  const getTransactionReceipt = jest.fn().mockResolvedValue(undefined);
  jest.mocked(getEvmProvider).mockReturnValue({
    broadcastTransaction, getTransactionReceipt, getTransactionCount, getTransaction,
  } as never);
  const submit = (retryHash?: string) => submitEvmProviderPayment(
    'ethereum', 'mainnet', signer, { ...tx, value: retryHash ? 2n : 1n, nonce: undefined },
    { address: WALLET, expiresAt: Date.now() + 60_000, retryHash },
  );
  broadcastTransaction.mockRejectedValueOnce(Object.assign(new Error('insufficient funds'), {
    code: 'INSUFFICIENT_FUNDS',
  }));
  await expect(submit()).resolves.toEqual({ error: ApiTransactionError.InsufficientBalance });
  await expect(hasPendingProviderPayment('mainnet', WALLET)).resolves.toBe(false);
  await expect(submit()).resolves.toMatchObject({ isPending: true, txId: hash });
  await expect(submit()).resolves.toEqual({ error: 'EvmUserOperationPending' });
  expect(broadcastTransaction).toHaveBeenCalledTimes(2);
  const retryHash = await getProviderPaymentRetryHash('mainnet', WALLET);
  expect(retryHash).toBe(hash);
  await expect(submit(retryHash)).resolves.toEqual({ error: 'EvmUserOperationPending' });
  getTransaction.mockResolvedValue(undefined);
  const original = saved;
  broadcastTransaction.mockRejectedValueOnce(Object.assign(new Error('replacement underpriced'), {
    code: 'REPLACEMENT_UNDERPRICED',
  }));
  await expect(submit(retryHash)).resolves.toEqual({ error: ApiTransactionError.UnsuccesfulTransfer });
  expect(populate).toHaveBeenLastCalledWith({ ...tx, value: 2n });
  expect(saved).toEqual(original);
  const replacementHash = keccak256(await signer.signTransaction({ ...tx, value: 2n }));
  broadcastTransaction.mockResolvedValueOnce({ hash: replacementHash });
  await expect(submit(retryHash)).resolves.toMatchObject({ txId: replacementHash });
  expect(populate).toHaveBeenLastCalledWith({ ...tx, value: 2n });
  await expect(hasPendingProviderPayment('mainnet', WALLET)).resolves.toBe(false);
  await expect(submit(retryHash)).resolves.toEqual({ error: 'PerpsReviewChanged' });
  // The sent replacement is in the history, so the next payment is a new one at a fresh nonce
  populate.mockClear();
  broadcastTransaction.mockResolvedValueOnce({ hash });
  await expect(submit()).resolves.toMatchObject({ txId: hash });
  expect(populate).toHaveBeenLastCalledWith({ ...tx, nonce: undefined });
  expect(getTransactionCount).toHaveBeenCalledWith(signer.address, 'latest');
});
