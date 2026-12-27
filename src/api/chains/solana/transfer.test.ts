import type { Blockhash } from '@solana/kit';
import {
  getAddressDecoder,
  getBase58Encoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from '@solana/kit';
import nacl from 'tweetnacl';

import { ApiTransactionDraftError } from '../../types';

import { SOLANA_GASLESS_PAYER_ADDRESS } from '../../../config';
import { getSolanaClient } from './util/client';
import { mockWebLocks } from '../../../../tests/helpers/webLocks';
import { fetchStoredChainAccount, fetchStoredWallet } from '../../common/accounts';
import { callBackendPost } from '../../common/backend';
import { hasPendingProviderPayment } from '../../common/providerPayment';
import { getTokenByAddress } from '../../common/tokens';
import { storage } from '../../storages';
import { fetchPrivateKeyString } from './auth';
import { ATA_RENT_LAMPORTS, SOLANA_PROGRAM_IDS } from './constants';
import { emulateTransaction } from './emulation';
import { checkTransactionDraft, submitGasfullTransfer } from './transfer';
import { getTokenBalance, getWalletBalance } from './wallet';

jest.mock('../../storages', () => ({ storage: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() } }));
jest.mock('./util/client', () => ({ getSolanaClient: jest.fn() }));
jest.mock('../../common/accounts', () => ({ fetchStoredChainAccount: jest.fn(), fetchStoredWallet: jest.fn() }));
jest.mock('../../common/backend', () => ({
  ...jest.requireActual('../../common/backend'), callBackendPost: jest.fn(),
}));
jest.mock('../../common/tokens', () => ({
  ...jest.requireActual('../../common/tokens'), getTokenByAddress: jest.fn(),
}));
jest.mock('./emulation', () => ({ ...jest.requireActual('./emulation'), emulateTransaction: jest.fn() }));
jest.mock('./auth', () => ({ ...jest.requireActual('./auth'), fetchPrivateKeyString: jest.fn() }));
jest.mock('./wallet', () => ({ getWalletBalance: jest.fn(), getTokenBalance: jest.fn() }));
jest.mock('../../../util/logs', () => ({ logDebugError: jest.fn() }));

const ACCOUNT_ID = '0-mainnet';
const SEED = new Uint8Array(32).fill(7);
const PRIVATE_KEY = Buffer.from(SEED).toString('hex');
const WALLET = getAddressDecoder().decode(nacl.sign.keyPair.fromSeed(SEED).publicKey);
const RECIPIENT = getAddressDecoder().decode(new Uint8Array(32).fill(2));
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const DIESEL_FEE = 200_000n;
const SIGNATURE_FEE = 5_000n;
const ATA_PROGRAM = SOLANA_PROGRAM_IDS.ata[0];
const TOKEN_PROGRAM = SOLANA_PROGRAM_IDS.token[0];

const sendTransaction = jest.fn((_transaction: string) => ({ send: () => Promise.resolve('signature') }));

// Solana derives token account addresses with Web Crypto, which it allows only in a secure context
Object.defineProperty(window, 'isSecureContext', { value: true });

beforeEach(() => {
  jest.clearAllMocks();
  (getSolanaClient as jest.Mock).mockReturnValue({
    getLatestBlockhash: () => ({
      send: () => Promise.resolve({
        value: { blockhash: RECIPIENT as string as Blockhash, lastValidBlockHeight: 1n },
      }),
    }),
    sendTransaction,
    getMultipleAccounts: () => ({ send: () => Promise.resolve({ value: [] }) }),
  });
  (fetchStoredChainAccount as jest.Mock).mockResolvedValue({
    type: 'mnemonic',
    byChain: { solana: { address: WALLET } },
  });
  (fetchPrivateKeyString as jest.Mock).mockResolvedValue(PRIVATE_KEY);
  (getWalletBalance as jest.Mock).mockResolvedValue(1_000_000_000n);
});

describe('checkTransactionDraft with no SOL', () => {
  beforeEach(() => {
    jest.mocked(fetchStoredWallet).mockResolvedValue({ address: WALLET, index: 0 });
    jest.mocked(getWalletBalance).mockResolvedValue(0n);
    jest.mocked(getTokenBalance).mockResolvedValue(50_000_000n);
    jest.mocked(getTokenByAddress).mockReturnValue({ isGaslessEnabled: true } as never);
    jest.mocked(emulateTransaction).mockResolvedValue({ err: 'InvalidAccountForFee' } as never);
    jest.mocked(callBackendPost).mockResolvedValue({
      fee_in_token: Number(DIESEL_FEE),
      transaction_with_payment_instruction: 'quoted-transaction',
    });
  });

  it.each([0n, 1_000_000n])('quotes a gasless USDT transfer of %s base units', async (amount) => {
    const draft = await checkTransactionDraft({
      accountId: ACCOUNT_ID, toAddress: RECIPIENT, tokenAddress: USDT, amount, allowGasless: true,
    });

    expect(draft.error).toBeUndefined();
    expect(draft.explainedFee).toMatchObject({
      isGasless: true,
      fullFee: { terms: { token: DIESEL_FEE, native: 0n }, nativeSum: 0n },
    });
    expect(draft.diesel).toMatchObject({ status: 'available', transaction: 'quoted-transaction' });
    expect(callBackendPost).toHaveBeenCalledWith('/diesel/solana/estimate', {
      transaction: expect.any(String), fee_token: USDT, source_wallet: WALLET,
      signer_key: SOLANA_GASLESS_PAYER_ADDRESS,
    }, { signal: undefined });

    const { transaction } = jest.mocked(callBackendPost).mock.calls[0][1];
    const { messageBytes } = getTransactionDecoder().decode(getBase64Encoder().encode(transaction));
    const { staticAccounts, instructions } = getCompiledTransactionMessageDecoder().decode(messageBytes);
    expect(staticAccounts[0]).toBe(SOLANA_GASLESS_PAYER_ADDRESS);
    const createAta = instructions.find(({ programAddressIndex }) => (
      staticAccounts[programAddressIndex] === ATA_PROGRAM
    ))!;
    expect(staticAccounts[createAta.accountIndices![0]]).toBe(SOLANA_GASLESS_PAYER_ADDRESS);
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it.each(['disabled', 'unavailable'])('reports insufficient balance when gasless is %s', async (status) => {
    jest.mocked(callBackendPost).mockRejectedValue(new Error('Relayer unavailable'));

    const draft = await checkTransactionDraft({
      accountId: ACCOUNT_ID, toAddress: RECIPIENT, tokenAddress: USDT, amount: 1_000_000n,
      allowGasless: status !== 'disabled',
    });

    expect(draft.error).toBe(ApiTransactionDraftError.InsufficientBalance);
    expect(draft.explainedFee?.isGasless).toBeFalsy();
    expect(callBackendPost).toHaveBeenCalledTimes(status === 'disabled' ? 0 : 1);
    expect(sendTransaction).not.toHaveBeenCalled();
  });
});

describe('submitGasfullTransfer', () => {
  it('should leave out creating the recipient\'s token account when `maxFee` does not cover its rent', async () => {
    await sendUsdc(SIGNATURE_FEE * 125n / 100n);

    expect(getSentPrograms()).toEqual([TOKEN_PROGRAM]);
  });

  it('blocks a second SOL payment until finality or expiry after a lost reply', async () => {
    const restoreLocks = mockWebLocks();
    try {
      let saved: unknown;
      jest.mocked(storage.getItem).mockImplementation(() => Promise.resolve(saved));
      jest.mocked(storage.setItem).mockImplementation((_key, value) => {
        saved = value;
        return Promise.resolve();
      });
      const client = getSolanaClient('mainnet');
      const height = jest.fn().mockResolvedValue(1n);
      const statuses = jest.fn().mockResolvedValue({ value: [undefined] });
      jest.mocked(getSolanaClient).mockReturnValue({
        ...client, getBlockHeight: () => ({ send: height }), getSignatureStatuses: () => ({ send: statuses }),
      } as never);
      sendTransaction.mockImplementationOnce(() => ({ send: () => {
        expect(saved).toMatchObject({ origin: 'solana', proof: { lastValidBlockHeight: '1' } });
        return Promise.reject(new Error('lost response'));
      } }));
      const deposit = { address: '0x1111111111111111111111111111111111111111', expiresAt: Date.now() + 60_000 };
      const submit = () => submitGasfullTransfer({
        accountId: ACCOUNT_ID, enclaveToken: 'token', toAddress: RECIPIENT, amount: 100_000n,
        providerPayment: deposit,
      });
      const first = await submit();
      expect(first).toMatchObject({ isPending: true, txId: expect.any(String) });
      expect(saved).toMatchObject({ proof: { txId: 'txId' in first && first.txId } });
      await expect(submit()).resolves.toEqual({ error: 'EvmUserOperationPending' });
      expect(sendTransaction).toHaveBeenCalledTimes(1);
      const check = () => hasPendingProviderPayment('mainnet', deposit.address);
      statuses.mockResolvedValueOnce({ value: [{ confirmationStatus: 'finalized' }] });
      await expect(check()).resolves.toBe(false);
      height.mockResolvedValue(2n);
      await expect(check()).resolves.toBe(false);
    } finally {
      restoreLocks();
    }
  });

  it.each([
    ['covers its rent', (SIGNATURE_FEE + ATA_RENT_LAMPORTS) * 125n / 100n],
    ['is not given', undefined],
  ])('should create the recipient\'s missing token account when `maxFee` %s', async (_case, maxFee) => {
    await sendUsdc(maxFee);

    expect(getSentPrograms()).toEqual([ATA_PROGRAM, TOKEN_PROGRAM]);
  });
});

async function sendUsdc(maxFee: bigint | undefined) {
  const result = await submitGasfullTransfer({
    accountId: ACCOUNT_ID,
    enclaveToken: 'token',
    toAddress: RECIPIENT,
    amount: 1_000_000n,
    tokenAddress: USDC,
    fee: maxFee,
    maxFee,
  });

  expect(result).toEqual({ txId: 'signature', msgHashForCexSwap: 'signature' });
}

function getSentPrograms() {
  const { messageBytes } = getTransactionDecoder().decode(getBase58Encoder().encode(sendTransaction.mock.calls[0][0]));
  const { instructions, staticAccounts } = getCompiledTransactionMessageDecoder().decode(messageBytes);

  return instructions.map(({ programAddressIndex }) => staticAccounts[programAddressIndex]);
}
