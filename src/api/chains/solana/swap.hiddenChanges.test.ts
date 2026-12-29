import type { Address, Blockhash, Instruction } from '@solana/kit';
import {
  AccountRole,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getAddressDecoder,
  getAddressEncoder,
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

import type { ApiSwapActivity } from '../../types';

import { SOLANA, SOLANA_USDC_MAINNET } from '../../../config';
import { fetchJson } from '../../../util/fetch';
import { fetchStoredWallet } from '../../common/accounts';
import { fetchPrivateKeyString } from './auth';
import { SOLANA_PROGRAM_IDS, WSOL_MINT } from './constants';
import { submitOnchainSwapTransfer } from './swap';

jest.mock('../../../util/fetch', () => ({ fetchJson: jest.fn() }));
jest.mock('./util/metadata', () => ({ updateTokensMetadataByAddress: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../common/accounts', () => ({ fetchStoredWallet: jest.fn() }));
jest.mock('../../common/swap', () => ({ patchSwapItem: jest.fn() }));
jest.mock('../../hooks', () => ({ callHook: jest.fn() }));
jest.mock('./transfer', () => ({ estimateTransactionFee: jest.fn() }));
jest.mock('./auth', () => ({ ...jest.requireActual('./auth'), fetchPrivateKeyString: jest.fn() }));

const SEED = new Uint8Array(32).fill(41);
const USER = getAddressDecoder().decode(nacl.sign.keyPair.fromSeed(SEED).publicKey);
const STRANGER = makeAddress(2);
const POOL = makeAddress(3);
const USER_USDC_ACCOUNT = makeAddress(4);
const POOL_USDC_ACCOUNT = makeAddress(5);
const USER_WRAPPED_SOL_ACCOUNT = makeAddress(6);
const USER_OTHER_ACCOUNT = makeAddress(7);
const USER_STAKE_ACCOUNT = makeAddress(8);
const LOOKUP_TABLE = makeAddress(11);
const BLOCKHASH = makeAddress(9) as string as Blockhash;

const TOKEN_PROGRAM = SOLANA_PROGRAM_IDS.token[0];
const SYSTEM_PROGRAM = SOLANA_PROGRAM_IDS.system[0];
const STAKE_PROGRAM = SOLANA_PROGRAM_IDS.stake[0];
const ATA_PROGRAM = SOLANA_PROGRAM_IDS.ata[0];
const JUPITER_PROGRAM = SOLANA_PROGRAM_IDS.swap[0];
/** The runtime takes an account that a transaction calls as a program only read-only */
const PROGRAMS = new Set<string>([TOKEN_PROGRAM, SYSTEM_PROGRAM, STAKE_PROGRAM, ATA_PROGRAM, JUPITER_PROGRAM]);
const USDC = SOLANA_USDC_MAINNET.tokenAddress as Address;
const USDC_ID = SOLANA_USDC_MAINNET.tokenId;

const wrapSol = [
  instruction(ATA_PROGRAM, [
    USER, USER_WRAPPED_SOL_ACCOUNT, USER, WSOL_MINT, SYSTEM_PROGRAM, TOKEN_PROGRAM,
  ], [1]),
  instruction(SYSTEM_PROGRAM, [USER, USER_WRAPPED_SOL_ACCOUNT], [
    ...getU32Encoder().encode(2), ...getU64Encoder().encode(1_000_000_000n),
  ]),
  instruction(TOKEN_PROGRAM, [USER_WRAPPED_SOL_ACCOUNT], [17]),
];
const openUsdcAccount = instruction(ATA_PROGRAM, [
  USER, USER_USDC_ACCOUNT, USER, USDC, SYSTEM_PROGRAM, TOKEN_PROGRAM,
], [1]);
const route = instruction(JUPITER_PROGRAM, [
  USER, USER_WRAPPED_SOL_ACCOUNT, USER_USDC_ACCOUNT, POOL, POOL_USDC_ACCOUNT, TOKEN_PROGRAM,
], [229, 23, 203, 151, 122, 227, 173, 42]);
const unwrapSol = closeAccount(USER_WRAPPED_SOL_ACCOUNT, USER);
const approve = instruction(TOKEN_PROGRAM, [USER_OTHER_ACCOUNT, STRANGER, USER], [
  4, ...getU64Encoder().encode(1_000_000n),
]);

const revoke = instruction(TOKEN_PROGRAM, [USER_OTHER_ACCOUNT, USER], [5]);

const swapSolToUsdc = [...wrapSol, openUsdcAccount, route, unwrapSol];

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(fetchStoredWallet).mockImplementation((_accountId, chain) => Promise.resolve({
    address: chain === 'ton' ? 'UQ-ton-history-owner' : USER, index: 0,
  }) as never);
  jest.mocked(fetchPrivateKeyString).mockResolvedValue(Buffer.from(SEED).toString('hex'));
});

it('sends a swap of SOL that wraps it, opens the bought token\'s account and closes the wrapped SOL', async () => {
  const transaction = buildTransaction(swapSolToUsdc);
  mockSolToUsdc(transaction);

  await expectSwapSent(transaction, { from: SOLANA.tokenId, fromAmount: '1', to: USDC_ID, toAmount: '100' });
});

it('sends a swap to SOL that gets back the rent of the sold token\'s account', async () => {
  const transaction = buildTransaction([
    wrapSol[0], route, unwrapSol, closeAccount(USER_USDC_ACCOUNT, USER),
  ]);
  // The user gets 1 SOL and 0.00203928 SOL of rent, and pays 0.000005 SOL of the network fee
  mockRpc(transaction, {
    userLamports: [3_000_000_000, 4_002_034_280],
    usdcBefore: { [USER_USDC_ACCOUNT]: '100000000', [POOL_USDC_ACCOUNT]: '0' },
    usdcAfter: { [POOL_USDC_ACCOUNT]: '100000000' },
  });

  await expectSwapSent(transaction, { from: USDC_ID, fromAmount: '100', to: SOLANA.tokenId, toAmount: '1' });
});

it('sends a swap whose approval is revoked before it ends', async () => {
  const transaction = buildTransaction([...swapSolToUsdc, approve, revoke]);
  mockSolToUsdc(transaction, { delegateAfter: undefined });

  await expectSwapSent(transaction, { from: SOLANA.tokenId, fromAmount: '1', to: USDC_ID, toAmount: '100' });
});

describe('with the approved account in a lookup table', () => {
  const loadedAddresses = { writable: [USER_OTHER_ACCOUNT], readonly: [] };

  it('sends a swap whose approval is revoked before it ends', async () => {
    const transaction = buildTransaction([...swapSolToUsdc, approve, revoke], loadedAddresses.writable);
    mockSolToUsdc(transaction, { delegateAfter: undefined, loadedAddresses });

    await expectSwapSent(transaction, { from: SOLANA.tokenId, fromAmount: '1', to: USDC_ID, toAmount: '100' });
  });

  it('refuses a swap that leaves a delegate', async () => {
    const transaction = buildTransaction([...swapSolToUsdc, approve], loadedAddresses.writable);
    mockSolToUsdc(transaction, { loadedAddresses });

    await expectSwapRefused(transaction);
  });

  it('refuses a swap when the simulation does not name the loaded accounts', async () => {
    const transaction = buildTransaction([...swapSolToUsdc, approve, revoke], loadedAddresses.writable);
    mockSolToUsdc(transaction, { delegateAfter: undefined });

    await expectSwapRefused(transaction);
  });
});

it.each([
  ['leaves a delegate on a token account', approve],
  ['leaves a delegate on a token account through a batch', instruction(
    TOKEN_PROGRAM, [USER_OTHER_ACCOUNT, STRANGER, USER], [255, 3, approve.data!.length, ...approve.data!],
  )],
  ['gives a token account to another owner', instruction(TOKEN_PROGRAM, [USER_OTHER_ACCOUNT, USER], [
    6, 2, 1, ...getAddressEncoder().encode(STRANGER),
  ])],
  ['gives the right to close a token account', instruction(TOKEN_PROGRAM, [USER_OTHER_ACCOUNT, USER], [
    6, 3, 1, ...getAddressEncoder().encode(STRANGER),
  ])],
  ['closes a token account to another address', closeAccount(USER_OTHER_ACCOUNT, STRANGER)],
  ['assigns the wallet to another program', instruction(SYSTEM_PROGRAM, [USER], [
    ...getU32Encoder().encode(1), ...getAddressEncoder().encode(STRANGER),
  ])],
  ['gives a stake account to another authority', instruction(STAKE_PROGRAM, [
    USER_STAKE_ACCOUNT, makeAddress(10), USER,
  ], [...getU32Encoder().encode(1), ...getAddressEncoder().encode(STRANGER), ...getU32Encoder().encode(1)])],
])('refuses a swap that %s', async (_case, extra) => {
  const transaction = buildTransaction([...swapSolToUsdc, extra]);
  mockSolToUsdc(transaction);

  await expectSwapRefused(transaction);
});

it.each<[string, string, string, object]>([
  ['leaves a delegate on a token account', TOKEN_PROGRAM, 'approve', {
    source: USER_OTHER_ACCOUNT, delegate: STRANGER, owner: USER, amount: '1000000',
  }],
  ['gives a token account to another owner', TOKEN_PROGRAM, 'setAuthority', {
    account: USER_OTHER_ACCOUNT, authority: USER, authorityType: 'accountOwner', newAuthority: STRANGER,
  }],
  ['assigns the wallet to another program', SYSTEM_PROGRAM, 'assign', { account: USER, owner: STRANGER }],
])('refuses a swap whose route %s', async (_case, programId, type, info) => {
  const transaction = buildTransaction(swapSolToUsdc);
  mockSolToUsdc(transaction, { routeCalls: [{ parsed: { type, info }, programId, stackHeight: 2 }] });

  await expectSwapRefused(transaction);
});

function makeAddress(seed: number) {
  return getAddressDecoder().decode(new Uint8Array(32).fill(seed));
}

function instruction(programAddress: string, accounts: string[], data: number[]): Instruction {
  return {
    programAddress: programAddress as Address,
    accounts: accounts.map((address) => ({
      address: address as Address,
      role: address === USER ? AccountRole.WRITABLE_SIGNER
        : PROGRAMS.has(address) ? AccountRole.READONLY : AccountRole.WRITABLE,
    })),
    data: new Uint8Array(data),
  };
}

function closeAccount(account: Address, refundTo: Address) {
  return instruction(TOKEN_PROGRAM, [account, refundTo, USER], [9]);
}

function buildTransaction(instructions: Instruction[], lookupTableAccounts: Address[] = []) {
  return getBase64EncodedWireTransaction(compileTransaction(pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(USER, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: BLOCKHASH, lastValidBlockHeight: 1n }, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
    (m) => compressTransactionMessageUsingAddressLookupTables(m, { [LOOKUP_TABLE]: lookupTableAccounts }),
  )));
}

/** The user pays 1 SOL, 0.00203928 SOL of rent for the USDC account and 0.000005 SOL of the network fee */
function mockSolToUsdc(transaction: string, options: {
  delegateAfter?: Address;
  routeCalls?: object[];
  loadedAddresses?: object;
} = {}) {
  mockRpc(transaction, {
    userLamports: [3_000_000_000, 1_997_955_720],
    usdcBefore: { [POOL_USDC_ACCOUNT]: '100000000' },
    usdcAfter: { [USER_USDC_ACCOUNT]: '100000000', [POOL_USDC_ACCOUNT]: '0' },
    delegateAfter: STRANGER,
    ...options,
  });
}

function mockRpc(transaction: string, {
  userLamports, usdcBefore, usdcAfter, delegateAfter, routeCalls = [], loadedAddresses,
}: {
  userLamports: [before: number, after: number];
  usdcBefore: Record<string, string>;
  usdcAfter: Record<string, string>;
  delegateAfter?: Address;
  routeCalls?: object[];
  loadedAddresses?: object;
}) {
  const { messageBytes } = getTransactionDecoder().decode(getBase64Encoder().encode(transaction));
  const { staticAccounts, instructions } = getCompiledTransactionMessageDecoder().decode(messageBytes);
  const getTokenBalances = (balances: Record<string, string>) => Object.entries(balances).map(([account, amount]) => ({
    accountIndex: staticAccounts.indexOf(account as Address),
    mint: USDC,
    owner: account === USER_USDC_ACCOUNT ? USER : POOL,
    uiTokenAmount: { amount },
  }));
  const simulation = {
    // eslint-disable-next-line no-null/no-null
    err: null,
    fee: 5000,
    loadedAddresses,
    preBalances: staticAccounts.map((account) => (account === USER ? userLamports[0] : 0)),
    postBalances: staticAccounts.map((account) => (account === USER ? userLamports[1] : 0)),
    preTokenBalances: getTokenBalances(usdcBefore),
    postTokenBalances: getTokenBalances(usdcAfter),
    innerInstructions: [{
      index: 0,
      instructions: [
        { parsed: { type: 'createAccount', info: {
          source: USER, newAccount: USER_WRAPPED_SOL_ACCOUNT, lamports: 2_039_280, space: 165, owner: TOKEN_PROGRAM,
        } }, programId: SYSTEM_PROGRAM, stackHeight: 2 },
        { parsed: { type: 'initializeAccount3', info: {
          account: USER_WRAPPED_SOL_ACCOUNT, mint: WSOL_MINT, owner: USER,
        } }, programId: TOKEN_PROGRAM, stackHeight: 2 },
      ],
    }, {
      index: instructions.findIndex(({ programAddressIndex }) => (
        staticAccounts[programAddressIndex] === JUPITER_PROGRAM
      )),
      instructions: routeCalls,
    }],
  };

  jest.mocked(fetchJson).mockImplementation((_url, _data, init) => {
    const { method, params } = JSON.parse(init!.body as string);
    if (method !== 'simulateTransaction') throw new Error(`Unexpected RPC method: ${method}`);

    const accounts = params[1].accounts?.addresses.map(() => ({
      data: { parsed: { type: 'account', info: delegateAfter ? { delegate: delegateAfter } : {} } },
    }));
    return Promise.resolve({ result: { value: { ...simulation, accounts } } });
  });
}

type ExpectedSwap = Pick<ApiSwapActivity, 'from' | 'fromAmount' | 'to' | 'toAmount'>;

function submitSwap(transaction: string, expected: ExpectedSwap, executeSwap: jest.Mock) {
  const localSwap = {
    ...expected, id: 'local:swap-id', kind: 'swap', timestamp: 1, fromAddress: 'UQ-ton-history-owner',
    networkFee: '0.000005', swapFee: '0', status: 'pending', hashes: [], transactionIds: {},
  } as unknown as ApiSwapActivity;

  return submitOnchainSwapTransfer({
    accountId: '0-mainnet',
    enclaveToken: 'enclave-token',
    transaction,
    historyItem: localSwap,
    authToken: 'auth-token',
    localSwap,
    swapId: 'swap-id',
    executeSwap,
  }, jest.fn());
}

async function expectSwapSent(transaction: string, expected: ExpectedSwap) {
  const executeSwap = jest.fn().mockResolvedValue({ success: true, signature: 'solana-signature' });

  await expect(submitSwap(transaction, expected, executeSwap))
    .resolves.toEqual({ activityId: 'local:swap-id', submittedHashes: ['solana-signature'] });

  expect(executeSwap).toHaveBeenCalledTimes(1);
}

async function expectSwapRefused(transaction: string) {
  const executeSwap = jest.fn();

  await expect(submitSwap(transaction, {
    from: SOLANA.tokenId, fromAmount: '1', to: USDC_ID, toAmount: '100',
  }, executeSwap)).rejects.toThrow('Swap transaction must not change control of the wallet accounts');

  expect(executeSwap).not.toHaveBeenCalled();
}
