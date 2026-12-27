import type { Address, Blockhash, Instruction } from '@solana/kit';
import {
  AccountRole,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getAddressDecoder,
  getAddressEncoder,
  getBase58Encoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getU32Encoder,
  getU64Encoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import nacl from 'tweetnacl';

import { ApiTransactionDraftError } from '../../types';

import { SOLANA_GASLESS_PAYER_ADDRESS, SOLANA_USDC_MAINNET } from '../../../config';
import { getSolanaClient } from './util/client';
import { mockWebLocks } from '../../../../tests/helpers/webLocks';
import { fetchStoredChainAccount, fetchStoredWallet } from '../../common/accounts';
import { callBackendPost } from '../../common/backend';
import { hasPendingProviderPayment } from '../../common/providerPayment';
import { getTokenByAddress, getTokensCache } from '../../common/tokens';
import { storage } from '../../storages';
import { fetchPrivateKeyString } from './auth';
import { ATA_RENT_LAMPORTS, SOLANA_PROGRAM_IDS } from './constants';
import { emulateTransaction } from './emulation';
import { checkTransactionDraft, submitGasfullTransfer, submitGaslessTransfer } from './transfer';
import { getTokenBalance, getWalletBalance } from './wallet';

jest.mock('../../storages', () => ({ storage: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() } }));
jest.mock('./util/client', () => ({ getSolanaClient: jest.fn() }));
jest.mock('../../common/accounts', () => ({
  fetchMaybeLedgerWallet: jest.fn(), fetchStoredChainAccount: jest.fn(), fetchStoredWallet: jest.fn(),
}));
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

describe('submitGaslessTransfer', () => {
  const RELAYER = SOLANA_GASLESS_PAYER_ADDRESS as Address;
  const STRANGER = makeAddress(3);
  const STRANGER_USDC_ACCOUNT = makeAddress(4);
  const RELAYER_USDC_ACCOUNT = makeAddress(5);
  const WALLET_OTHER_ACCOUNT = makeAddress(6);
  const LOOKUP_TABLE = makeAddress(8);
  const PYUSD = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo' as Address;
  const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' as Address;
  const SYSTEM_PROGRAM = '11111111111111111111111111111111' as Address;
  const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr' as Address;
  const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111' as Address;
  /** The runtime takes an account that a transaction calls as a program only read-only */
  const PROGRAMS = new Set<string>([
    TOKEN_PROGRAM, TOKEN_2022_PROGRAM, SYSTEM_PROGRAM, MEMO_PROGRAM, COMPUTE_BUDGET_PROGRAM, ATA_PROGRAM,
  ]);
  // The associated token accounts of the wallet and the recipient, derived outside the wallet's code
  const WALLET_USDC_ACCOUNT = '7woc3ajaGMMXczFYjxon4aQoHH3j126fMUR9c58eHRsK' as Address;
  const RECIPIENT_USDC_ACCOUNT = '8Ae4vjYTZ5Z8mq2GJMUXpU2LDKMsqDaA7Tg7sZ85Gz9T' as Address;
  const WALLET_PYUSD_ACCOUNT = 'BiFmZc7zT2gJQkx8WMJEBURYRFngqo7sHZu6m4zrhhYv' as Address;
  const RECIPIENT_PYUSD_ACCOUNT = 'F5Ut6AbZuf3rEYFtuUBLRnhE6Tjq4vG4En9qrFvyFrHa' as Address;

  const openRecipientAccount = openTokenAccount();
  const transfer = transferToken(WALLET_USDC_ACCOUNT, RECIPIENT_USDC_ACCOUNT, 1_000_000n);
  const payment = transferToken(WALLET_USDC_ACCOUNT, RELAYER_USDC_ACCOUNT, 200_000n);
  const memo = instruction(MEMO_PROGRAM, [], [...Buffer.from('order 15')]);

  beforeEach(() => {
    jest.mocked(fetchStoredWallet).mockResolvedValue({ address: WALLET, index: 0 });
    jest.mocked(callBackendPost).mockResolvedValue({ signature: 'relayed-signature' });
  });

  it.each([
    ['opens the recipient\'s token account', [openRecipientAccount, transfer, payment]],
    ['pays to a recipient whose token account exists', [transfer, payment]],
    ['costs less than shown', [
      transfer, transferToken(WALLET_USDC_ACCOUNT, RELAYER_USDC_ACCOUNT, 199_999n),
    ]],
    ['is free', [openRecipientAccount, transfer]],
    ['sets its compute budget', [
      instruction(COMPUTE_BUDGET_PROGRAM, [], [2, ...getU32Encoder().encode(100_000)]),
      instruction(COMPUTE_BUDGET_PROGRAM, [], [3, ...getU64Encoder().encode(5_000n)]),
      openRecipientAccount, transfer, payment,
    ]],
  ])('sends a relayed transfer that %s', async (_case, instructions) => {
    const transaction = buildRelayedTransaction(instructions);

    await expect(submitUsdc(transaction)).resolves.toMatchObject({ txId: 'relayed-signature' });

    expectRelayed(transaction);
  });

  it('sends a relayed transfer with the comment of the user', async () => {
    const transaction = buildRelayedTransaction([memo, openRecipientAccount, transfer, payment]);

    await expect(submitUsdc(transaction, 'order 15')).resolves.toMatchObject({ txId: 'relayed-signature' });

    expectRelayed(transaction);
  });

  it('sends a relayed transfer of a Token-2022 token', async () => {
    const tokens = getTokensCache().byTokenId;
    const tokenId = `solana:${PYUSD}`;
    tokens[tokenId] = {
      ...SOLANA_USDC_MAINNET, tokenId, tokenAddress: PYUSD, type: 'token_2022', priceUsd: 1, percentChange24h: 0,
    };

    try {
      const transaction = buildRelayedTransaction([
        openTokenAccount({
          account: RECIPIENT_PYUSD_ACCOUNT, mint: PYUSD, tokenProgram: TOKEN_2022_PROGRAM,
        }),
        instruction(TOKEN_2022_PROGRAM, [WALLET_PYUSD_ACCOUNT, PYUSD, RECIPIENT_PYUSD_ACCOUNT, WALLET], [
          12, ...getU64Encoder().encode(1_000_000n), 6,
        ]),
        transferToken(WALLET_PYUSD_ACCOUNT, RELAYER_USDC_ACCOUNT, 200_000n, TOKEN_2022_PROGRAM),
      ]);

      await expect(submitUsdc(transaction, undefined, PYUSD)).resolves.toMatchObject({ txId: 'relayed-signature' });

      expectRelayed(transaction);
    } finally {
      delete tokens[tokenId];
    }
  });

  it.each<[string, Instruction[]]>([
    ['pays another recipient', [
      openRecipientAccount, transferToken(WALLET_USDC_ACCOUNT, STRANGER_USDC_ACCOUNT, 1_000_000n), payment,
    ]],
    ['sends more than confirmed', [
      openRecipientAccount, transferToken(WALLET_USDC_ACCOUNT, RECIPIENT_USDC_ACCOUNT, 1_000_001n), payment,
    ]],
    ['leaves the transfer out', [openRecipientAccount, payment]],
    ['takes a payment above the shown fee', [
      transfer, transferToken(WALLET_USDC_ACCOUNT, RELAYER_USDC_ACCOUNT, 200_001n),
    ]],
    ['takes the payment twice', [transfer, payment, payment]],
    ['takes the payment from another token account', [
      transfer, transferToken(WALLET_OTHER_ACCOUNT, RELAYER_USDC_ACCOUNT, 200_000n),
    ]],
    ['takes the payment under another token program', [
      transfer, transferToken(WALLET_USDC_ACCOUNT, RELAYER_USDC_ACCOUNT, 200_000n, TOKEN_2022_PROGRAM),
    ]],
    ['approves a delegate', [
      transfer, instruction(TOKEN_PROGRAM, [WALLET_USDC_ACCOUNT, STRANGER, WALLET], [
        4, ...getU64Encoder().encode(200_000n),
      ]),
    ]],
    ['changes the owner of the token account', [
      transfer, payment, instruction(TOKEN_PROGRAM, [WALLET_USDC_ACCOUNT, WALLET], [
        6, 2, 1, ...getAddressEncoder().encode(STRANGER),
      ]),
    ]],
    ['sends SOL', [
      transfer, payment, instruction(SYSTEM_PROGRAM, [WALLET, STRANGER], [
        ...getU32Encoder().encode(2), ...getU64Encoder().encode(1_000n),
      ]),
    ]],
    ['opens the token account of another owner', [openTokenAccount({ owner: STRANGER }), transfer, payment]],
    ['opens the token account at the user\'s expense', [openTokenAccount({ payer: WALLET }), transfer, payment]],
    ['calls an unknown program', [transfer, payment, instruction(makeAddress(9), [WALLET], [1])]],
    ['adds a comment', [memo, transfer, payment]],
  ])('refuses a relayed transaction that %s', async (_case, instructions) => {
    await expect(submitUsdc(buildRelayedTransaction(instructions)))
      .resolves.toEqual({ error: 'UnsuccesfulTransfer' });

    expect(callBackendPost).not.toHaveBeenCalled();
  });

  it.each([
    ['drops the comment', [transfer, payment]],
    ['replaces the comment', [instruction(MEMO_PROGRAM, [], [...Buffer.from('order 16')]), transfer, payment]],
  ])('refuses a relayed transaction that %s', async (_case, instructions) => {
    await expect(submitUsdc(buildRelayedTransaction(instructions), 'order 15'))
      .resolves.toEqual({ error: 'UnsuccesfulTransfer' });

    expect(callBackendPost).not.toHaveBeenCalled();
  });

  it.each([
    ['takes its network fee from the user', buildRelayedTransaction([transfer, payment], { feePayer: WALLET })],
    ['hides an account in a lookup table', buildRelayedTransaction([transfer, payment], { isPayeeHidden: true })],
  ])('refuses a relayed transaction that %s', async (_case, transaction) => {
    await expect(submitUsdc(transaction)).resolves.toEqual({ error: 'UnsuccesfulTransfer' });

    expect(callBackendPost).not.toHaveBeenCalled();
  });

  function makeAddress(seed: number) {
    return getAddressDecoder().decode(new Uint8Array(32).fill(seed));
  }

  function instruction(programAddress: string, accounts: Address[], data: number[]): Instruction {
    return {
      programAddress: programAddress as Address,
      accounts: accounts.map((address) => ({
        address,
        role: address === WALLET || address === RELAYER ? AccountRole.WRITABLE_SIGNER
          : PROGRAMS.has(address) ? AccountRole.READONLY : AccountRole.WRITABLE,
      })),
      data: new Uint8Array(data),
    };
  }

  function transferToken(source: Address, destination: Address, amount: bigint, tokenProgram = TOKEN_PROGRAM) {
    return instruction(tokenProgram, [source, destination, WALLET], [3, ...getU64Encoder().encode(amount)]);
  }

  function openTokenAccount({
    payer = RELAYER, account = RECIPIENT_USDC_ACCOUNT, owner = RECIPIENT, mint = USDC as Address,
    tokenProgram = TOKEN_PROGRAM as Address,
  } = {}) {
    return instruction(ATA_PROGRAM, [payer, account, owner, mint, SYSTEM_PROGRAM, tokenProgram], [1]);
  }

  function buildRelayedTransaction(
    instructions: Instruction[],
    { feePayer = RELAYER, isPayeeHidden = false } = {},
  ) {
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(feePayer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash({
        blockhash: RECIPIENT as string as Blockhash, lastValidBlockHeight: 1n,
      }, m),
      (m) => appendTransactionMessageInstructions(instructions, m),
    );

    return getBase64EncodedWireTransaction(compileTransaction(isPayeeHidden
      ? compressTransactionMessageUsingAddressLookupTables(message, { [LOOKUP_TABLE]: [RELAYER_USDC_ACCOUNT] })
      : message));
  }

  function submitUsdc(gaslessTransaction: string, comment?: string, tokenAddress = USDC) {
    return submitGaslessTransfer({
      accountId: ACCOUNT_ID,
      enclaveToken: 'token',
      toAddress: RECIPIENT,
      amount: 1_000_000n,
      tokenAddress,
      dieselAmount: 200_000n,
      gaslessTransaction,
      payload: comment === undefined ? undefined : { type: 'comment', text: comment },
    });
  }

  function expectRelayed(transaction: string) {
    expect(callBackendPost).toHaveBeenCalledTimes(1);
    const [path, { transaction: relayed }] = jest.mocked(callBackendPost).mock.calls[0];
    expect(path).toBe('/diesel/solana/signAndSend');

    const { messageBytes, signatures } = getTransactionDecoder().decode(getBase64Encoder().encode(relayed));
    expect([...messageBytes]).toEqual([
      ...getTransactionDecoder().decode(getBase64Encoder().encode(transaction)).messageBytes,
    ]);
    expect(signatures[WALLET]).toBeTruthy();
  }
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
