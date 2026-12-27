import type { Address as SolanaAddress, Instruction } from '@solana/kit';
import {
  appendTransactionMessageInstructions, compileTransaction, createNoopSigner, createTransactionMessage, pipe,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import type { Cell } from '@ton/core';
import { Address, beginCell, SendMode } from '@ton/core';
import { signVerify } from '@ton/crypto';
import { WalletContractV4 } from '@ton/ton';
import { mnemonicToSeedSync } from 'bip39';
import { getBytes, HDNodeWallet, sha256, Signature, SigningKey, Transaction, verifyMessage } from 'ethers';
import http from 'node:http';
import { TronWeb } from 'tronweb';
import nacl from 'tweetnacl';

import { ApiHardwareError } from '../../src/api/types';

import {
  getLedgerEvmWallets,
  isLedgerEvmAppOpen,
  signEvmMessageWithLedger,
  signEvmTransactionWithLedger,
  signEvmTypedDataWithLedger,
} from '../../src/api/chains/evm/ledger';
import { getWalletFromBip39Seed as getSolanaWalletsFromSeed } from '../../src/api/chains/solana/auth';
import { getLedgerSolanaWallets, signLedgerSolanaTransactionMessages } from '../../src/api/chains/solana/ledger';
import { getLedgerTonWallet } from '../../src/api/chains/ton/ledger';
import { tonPayloadToLedgerPayload } from '../../src/api/chains/ton/ledger/transactions';
import { getLedgerAccountPathByIndex, tonTransport } from '../../src/api/chains/ton/ledger/utils';
import { buildTokenTransferBody } from '../../src/api/chains/ton/util';
import { buildLiquidStakingDepositBody } from '../../src/api/chains/ton/util/tonCore';
import { getLedgerTronWallets, signTronTransactionWithLedger } from '../../src/api/chains/tron/ledger';
import { getLedgerUtxoWallets } from '../../src/api/chains/utxo/ledger';
import { getAddMemoInstruction } from '../../src/lib/solana-program/memo';
import { getTransferSolInstruction } from '../../src/lib/solana-program/system';
import {
  getCreateAssociatedTokenIdempotentInstructionAsync, getTransferInstruction,
} from '../../src/lib/solana-program/token';
import { getTransferCheckedInstruction } from '../../src/lib/solana-program/token2022';
import { startFakeLedgerServer } from './server';

import FakeLedgerDevice from './FakeLedgerDevice';

jest.mock('../../src/util/logs');

// The SDK reaches the device through the window (the native bridge in the apps), here through the fake device
jest.mock('../../src/util/windowProvider/connector', () => ({
  callWindow: async (method: string, apdu?: string) => {
    if (method === 'getLedgerDeviceModel') return { id: 'nanoX', productName: 'Ledger Nano X' };
    if (method !== 'exchangeWithLedger') throw new Error(`Unexpected window method ${method}`);
    return (await mockDevice.exchange(Buffer.from(apdu!, 'base64'))).toString('base64');
  },
}));

// The BIP-39 test phrase, whose addresses the BIPs and wallet libraries list as test vectors
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const EVM_PATH = 'm/44\'/60\'/0\'/0/0';
const EVM_ADDRESS = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const TRON_ADDRESS = 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH';
const RECIPIENT = '0x000000000000000000000000000000000000dEaD';
const TON_RECIPIENT = Address.parse('UQCae11h9N5znylEPRjmuLYGvIwnxkcCw4zVW4BJjVASi5eL');
const TON_APP_VERSION = '2.8.1';
const SOLANA_ADDRESS = 'GjJyeC1r2RgkuoCWMyPYkCWSGSGLcz266EaAkLA27AhL' as SolanaAddress;
const SOLANA_RECIPIENT = '6uNmWh4xDP2iPCeQpvYmMMmx5Xjpi9zJsvcKyftLy8ri' as SolanaAddress;
const SOLANA_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' as SolanaAddress;
const SOLANA_TOKEN_ACCOUNT = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM' as SolanaAddress;
const SOLANA_RECIPIENT_TOKEN_ACCOUNT = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' as SolanaAddress;
const SOLANA_BLOCKHASH = { blockhash: '4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM', lastValidBlockHeight: 0n };
const TRON_RECIPIENT = 'TF8hMCjEPB8jM5ZvAW6z5CgUg8m8D2bDyG';
const TRON_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const TRON_BLOCK = {
  ref_block_bytes: 'c0de',
  ref_block_hash: '0123456789abcdef',
  expiration: 1_900_000_060_000,
  timestamp: 1_900_000_000_000,
};
// The recipient as the TON app takes an address: its workchain, then its hash
const TON_RECIPIENT_HINT = `00${TON_RECIPIENT.hash.toString('hex')}`;
// The recipient, the response address, and no payloads around the zero forward amount
const TON_JETTON_HINT_END = `${TON_RECIPIENT_HINT}${TON_RECIPIENT_HINT}000000`;
const TON_CONTRACT = Address.parse('EQCvRJmHugpniJbjvramaVGCyYARXGN4VPrLlps_kSDvnZ2f');
// The TON app's "show the address" command for the path m/44'
const TON_SHOW_ADDRESS_APDU = 'e005010005018000002c';

const mockDevice = new FakeLedgerDevice(PHRASE);

beforeEach(() => {
  mockDevice.reset();
});

describe('Ethereum app', () => {
  beforeEach(() => {
    mockDevice.update({ app: 'Ethereum' });
  });

  it('gives the address of Ledger Live\'s first account', async () => {
    expect(await getLedgerEvmWallets([0])).toEqual([expect.objectContaining({ address: EVM_ADDRESS, index: 0 })]);
  });

  it.each([
    ['an EIP-1559 transaction on Base', { type: 2, chainId: 8453, maxFeePerGas: 2n, maxPriorityFeePerGas: 1n }],
    ['a legacy transaction with a chain id above one byte', { type: 0, chainId: 137, gasPrice: 30_000_000_000n }],
  ])('signs %s as the recovery phrase signs it', async (_, fields) => {
    const wallet = await getEvmWallet();
    const transaction = Transaction.from({ ...fields, to: RECIPIENT, value: 10n ** 15n, nonce: 7, gasLimit: 21000n });

    const signed = await signEvmTransactionWithLedger(wallet, transaction.clone());

    expect(signed).toBeInstanceOf(Transaction);
    expect((signed as Transaction).serialized).toBe(await getSoftwareEvmWallet().signTransaction(transaction));
    expect(mockDevice.confirmations).toEqual([expect.objectContaining({
      app: 'Ethereum', kind: 'transaction', isApproved: true, details: expect.objectContaining({ to: RECIPIENT }),
    })]);
  });

  it('signs a message longer than one APDU', async () => {
    const wallet = await getEvmWallet();
    const message = new TextEncoder().encode('Sign in to the dApp. '.repeat(20));

    const signature = await signEvmMessageWithLedger(wallet, message);

    expect(verifyMessage(message, signature as string)).toBe(EVM_ADDRESS);
  });

  it('signs typed data only with blind signing on', async () => {
    const wallet = await getEvmWallet();
    const typedData = {
      domain: { name: 'Permit', chainId: 1, verifyingContract: RECIPIENT },
      types: { Permit: [{ name: 'value', type: 'uint256' }] },
      message: { value: 1n },
    };

    expect(await signEvmTypedDataWithLedger(wallet, typedData))
      .toEqual({ error: ApiHardwareError.BlindSigningNotEnabled });

    mockDevice.update({ isBlindSigningEnabled: true });

    expect(await signEvmTypedDataWithLedger(wallet, typedData))
      .toBe(await getSoftwareEvmWallet().signTypedData(typedData.domain, typedData.types, typedData.message));
  });

  it('refuses a contract call while blind signing is off', async () => {
    const wallet = await getEvmWallet();
    const transaction = Transaction.from({
      type: 2, chainId: 1, to: RECIPIENT, data: '0xa9059cbb', nonce: 0, gasLimit: 60000n, maxFeePerGas: 2n,
    });

    expect(await signEvmTransactionWithLedger(wallet, transaction))
      .toEqual({ error: ApiHardwareError.BlindSigningNotEnabled });
  });

  it('reports a transaction the person rejects', async () => {
    const wallet = await getEvmWallet();
    mockDevice.update({ answer: 'reject' });

    const result = await signEvmTransactionWithLedger(wallet, Transaction.from({
      type: 2, chainId: 1, to: RECIPIENT, value: 1n, nonce: 0, gasLimit: 21000n, maxFeePerGas: 2n,
    }));

    expect(result).toEqual({ error: ApiHardwareError.RejectedByUser });
    expect(mockDevice.confirmations).toEqual([expect.objectContaining({ isApproved: false })]);
  });

  it('refuses to sign for a wallet of another device', async () => {
    const wallet = await getEvmWallet();
    mockDevice.update({ isOtherDevice: true });

    expect(await signEvmMessageWithLedger(wallet, new Uint8Array([1])))
      .toEqual({ error: ApiHardwareError.WrongDevice });
    expect(mockDevice.confirmations).toEqual([]);
  });

  it('holds a request until the person answers it', async () => {
    const wallet = await getEvmWallet();
    mockDevice.update({ answer: 'wait' });

    let signature: unknown;
    const signing = signEvmMessageWithLedger(wallet, new Uint8Array([1])).then((result) => {
      signature = result;
    });
    // Each APDU of the request goes through a few promises; this lets all of them run
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(signature).toBeUndefined();
    expect(mockDevice.pending).toEqual({ app: 'Ethereum', kind: 'message', details: expect.any(Object) });

    mockDevice.update({ answer: 'approve' });
    await signing;

    expect(verifyMessage(new Uint8Array([1]), signature as string)).toBe(EVM_ADDRESS);
    expect(mockDevice.pending).toBeUndefined();
  });

  it.each([
    ['reset', () => mockDevice.reset()],
    ['disconnected', () => mockDevice.update({ isConnected: false })],
  ])('drops a request it holds when it is %s, without approving it', async (_, end) => {
    const wallet = await getEvmWallet();
    mockDevice.update({ answer: 'wait' });

    const signing = signEvmMessageWithLedger(wallet, new Uint8Array([1])).catch(() => undefined);
    await waitForPending(mockDevice);
    end();

    expect(await signing).not.toEqual(expect.any(String));
    expect(mockDevice.pending).toBeUndefined();
    expect(mockDevice.confirmations).toEqual([]);
  });

  it('tells which app is open on an unlocked device', async () => {
    expect(await isLedgerEvmAppOpen()).toBe(true);

    mockDevice.update({ isLocked: true });
    expect(await isLedgerEvmAppOpen()).toBe(false);

    mockDevice.update({ isLocked: false, app: 'TON' });
    expect(await isLedgerEvmAppOpen()).toBe(false);

    mockDevice.update({ app: 'Dashboard' });
    expect(await isLedgerEvmAppOpen()).toBe(false);
  });
});

describe('TON app', () => {
  it('gives the wallet v4 of the public key and signs a transfer with a comment', async () => {
    const wallet = unwrap(await getLedgerTonWallet('mainnet', 0));
    const publicKey = Buffer.from(wallet.publicKey!, 'hex');

    expect(Address.parse(wallet.address).equals(WalletContractV4.create({ workchain: 0, publicKey }).address))
      .toBe(true);

    // The client checks that the device signed the hash of the message it builds itself
    const signed = await tonTransport.signTransaction(getLedgerAccountPathByIndex(0, false), {
      to: TON_RECIPIENT,
      amount: 10n ** 8n,
      sendMode: SendMode.PAY_GAS_SEPARATELY,
      seqno: 3,
      timeout: 1_900_000_000,
      bounce: false,
      payload: { type: 'comment', text: 'Hello' },
    });
    const slice = signed.beginParse();
    const signature = slice.loadBuffer(64);
    const transfer = beginCell().storeSlice(slice).endCell();

    expect(signVerify(transfer.hash(), signature, publicKey)).toBe(true);
    expect(mockDevice.confirmations).toEqual([{
      app: 'TON',
      kind: 'transaction',
      details: { to: TON_RECIPIENT.toString({ bounceable: false }), amount: '100000000', comment: 'Hello' },
      isApproved: true,
    }]);
  });

  it('shows the new owner of an NFT and signs its transfer', async () => {
    const wallet = unwrap(await getLedgerTonWallet('mainnet', 0));

    const signed = await tonTransport.signTransaction(getLedgerAccountPathByIndex(0, false), {
      to: TON_CONTRACT,
      amount: 10n ** 8n,
      sendMode: SendMode.PAY_GAS_SEPARATELY,
      seqno: 3,
      timeout: 1_900_000_000,
      bounce: true,
      /* eslint-disable no-null/no-null -- the client tells the fields that are absent by `null` */
      payload: {
        type: 'nft-transfer',
        queryId: null,
        newOwner: TON_RECIPIENT,
        responseDestination: Address.parse(wallet.address),
        customPayload: null,
        forwardAmount: 1n,
        forwardPayload: null,
      },
      /* eslint-enable no-null/no-null */
    });
    const slice = signed.beginParse();
    const signature = slice.loadBuffer(64);
    const transfer = beginCell().storeSlice(slice).endCell();

    expect(signVerify(transfer.hash(), signature, Buffer.from(wallet.publicKey!, 'hex'))).toBe(true);
    expect(mockDevice.confirmations).toEqual([{
      app: 'TON',
      kind: 'transaction',
      details: {
        to: TON_CONTRACT.toString(), amount: '100000000', newOwner: TON_RECIPIENT.toString({ bounceable: false }),
      },
      isApproved: true,
    }]);
  });

  it('refuses an NFT transfer with a payload it doesn\'t show', async () => {
    const wallet = unwrap(await getLedgerTonWallet('mainnet', 0));
    const longText = beginCell().storeUint(0, 32).storeStringTail('a'.repeat(100)).endCell();

    await expect(tonTransport.signTransaction(getLedgerAccountPathByIndex(0, false), {
      to: TON_RECIPIENT,
      amount: 10n ** 8n,
      sendMode: SendMode.PAY_GAS_SEPARATELY,
      seqno: 3,
      timeout: 1_900_000_000,
      bounce: true,
      payload: {
        type: 'nft-transfer',
        // eslint-disable-next-line no-null/no-null -- the client tells the fields that are absent by `null`
        queryId: null,
        newOwner: TON_RECIPIENT,
        responseDestination: Address.parse(wallet.address),
        customPayload: longText,
        forwardAmount: 1n,
        forwardPayload: longText,
      },
    })).rejects.toMatchObject({ statusCode: 0x6a80 });
    expect(mockDevice.confirmations).toEqual([]);
  });

  it('signs a payload it can\'t show only with blind signing on', async () => {
    const transaction = {
      to: TON_RECIPIENT,
      amount: 1n,
      sendMode: SendMode.PAY_GAS_SEPARATELY,
      seqno: 0,
      timeout: 1_900_000_000,
      bounce: true,
      payload: { type: 'unsafe' as const, message: beginCell().storeUint(0xdeadbeef, 32).endCell() },
    };

    await expect(tonTransport.signTransaction(getLedgerAccountPathByIndex(0, false), transaction))
      .rejects.toMatchObject({ statusCode: 0xbd00 });

    mockDevice.update({ isBlindSigningEnabled: true });

    await expect(tonTransport.signTransaction(getLedgerAccountPathByIndex(0, false), transaction))
      .resolves.toBeDefined();
  });

  it('shows the recipient, amount and known symbol of a jetton transfer the SDK builds', async () => {
    const wallet = unwrap(await getLedgerTonWallet('mainnet', 0));
    const body = buildTokenTransferBody({
      tokenAmount: 2_500_000n,
      toAddress: TON_RECIPIENT.toString(),
      responseAddress: wallet.address,
      forwardAmount: 1n,
      queryId: 0n,
    });

    await signTonPayload(body, { jettonId: 0, workchain: 0 });
    await signTonPayload(body);

    const details = {
      to: TON_CONTRACT.toString(),
      amount: '100000000',
      jettonAmount: '2500000',
      recipient: TON_RECIPIENT.toString({ bounceable: false }),
    };
    expect(mockDevice.confirmations).toEqual([
      { app: 'TON', kind: 'transaction', details: { ...details, jetton: 'USDT' }, isApproved: true },
      { app: 'TON', kind: 'transaction', details, isApproved: true },
    ]);
  });

  it('refuses a jetton transfer with a payload it doesn\'t show', async () => {
    mockDevice.update({ isBlindSigningEnabled: true });
    const body = buildTokenTransferBody({
      tokenAmount: 1n,
      toAddress: TON_RECIPIENT.toString(),
      responseAddress: TON_RECIPIENT.toString(),
      forwardAmount: 1n,
      forwardPayload: beginCell().storeUint(0, 32).storeStringTail('Hello').endCell(),
      queryId: 0n,
    });

    await expect(signTonPayload(body)).rejects.toMatchObject({ statusCode: 0x6a80 });
    expect(mockDevice.confirmations).toEqual([]);
  });

  it('shows a liquid staking deposit the SDK builds', async () => {
    await signTonPayload(buildLiquidStakingDepositBody());

    expect(mockDevice.confirmations).toEqual([{
      app: 'TON',
      kind: 'transaction',
      details: { to: TON_CONTRACT.toString(), amount: '100000000', operation: 'stake' },
      isApproved: true,
    }]);
  });

  it.each([
    // The other hints name an app id that the deposit lacks, and an amount of 2 jetton units instead of 1
    ['stake', '07', buildLiquidStakingDepositBody(), '0000', '00010000000000000001'],
    ['jetton', '01', buildTokenTransferBody({
      tokenAmount: 1n, toAddress: TON_RECIPIENT.toString(), responseAddress: TON_RECIPIENT.toString(), queryId: 0n,
    }), `000101${TON_JETTON_HINT_END}`, `000102${TON_JETTON_HINT_END}`],
  ])('refuses a %s hint that doesn\'t match the payload', async (_, type, payload, hint, otherHint) => {
    expect(await exchangeTonTransaction(type, payload, hint)).toBe('9000');
    mockDevice.reset();

    expect(await exchangeTonTransaction(type, payload, otherHint)).toBe('6a80');
    expect(mockDevice.confirmations).toEqual([]);
  });

  it.each([
    ['stake', '07', buildLiquidStakingDepositBody(), '0000'],
    ['jetton', '01', buildTokenTransferBody({
      tokenAmount: 1n, toAddress: TON_RECIPIENT.toString(), responseAddress: TON_RECIPIENT.toString(), queryId: 0n,
    }), `000101${TON_JETTON_HINT_END}`],
  ])('refuses a %s hint that is cut short or has extra bytes', async (_, type, payload, hint) => {
    expect(await exchangeTonTransaction(type, payload, hint.slice(0, -2))).toBe('6a80');
    expect(await exchangeTonTransaction(type, payload, `${hint}00`)).toBe('6a80');
    expect(mockDevice.confirmations).toEqual([]);
  });

  it('refuses a hint it doesn\'t know even with blind signing on', async () => {
    mockDevice.update({ isBlindSigningEnabled: true });
    const burnBody = beginCell()
      .storeUint(0x595f07bc, 32)
      .storeUint(0, 64)
      .storeCoins(1n)
      .storeAddress(TON_RECIPIENT)
      .storeBit(false)
      .endCell();

    await expect(signTonPayload(burnBody)).rejects.toMatchObject({ statusCode: 0x6a80 });
    expect(mockDevice.confirmations).toEqual([]);
  });
});

describe('Solana app', () => {
  beforeEach(() => {
    mockDevice.update({ app: 'Solana' });
  });

  it('gives the wallet the recovery phrase has at Ledger Live\'s path and signs with its key', async () => {
    const [wallet] = unwrap(await getLedgerSolanaWallets([1]));
    const [phraseWallet] = await getSolanaWalletsFromSeed(
      'mainnet', mnemonicToSeedSync(PHRASE), { path: 'm/44\'/501\'/{index}\'', index: 1 }, true,
    );
    // Longer than one APDU
    const message = new Uint8Array(400).fill(7);
    mockDevice.update({ isBlindSigningEnabled: true });

    const [signature] = unwrap(await signLedgerSolanaTransactionMessages(wallet, [message]));

    expect(wallet.address).toBe(phraseWallet.address);
    expect(nacl.sign.detached.verify(message, Uint8Array.from(signature), getBytes(`0x${wallet.publicKey}`)))
      .toBe(true);
    expect(mockDevice.confirmations).toEqual([expect.objectContaining({ details: { messageLength: '400' } })]);
  });

  it('shows the recipient and amount of a SOL transfer with a memo', async () => {
    const [wallet] = unwrap(await getLedgerSolanaWallets([0]));

    for (const version of [0, 'legacy'] as const) {
      const message = buildSolanaMessage([
        getAddMemoInstruction({ memo: 'Hello' }),
        getTransferSolInstruction({
          source: createNoopSigner(SOLANA_ADDRESS), destination: SOLANA_RECIPIENT, amount: 25n,
        }),
      ], version);
      unwrap(await signLedgerSolanaTransactionMessages(wallet, [message]));
    }

    const confirmation = {
      app: 'Solana',
      kind: 'transaction',
      details: { to: SOLANA_RECIPIENT, amount: '25', memo: 'Hello' },
      isApproved: true,
    };
    expect(mockDevice.confirmations).toEqual([confirmation, confirmation]);
  });

  it('shows the wallet, mint and amount of a checked token transfer', async () => {
    const [wallet] = unwrap(await getLedgerSolanaWallets([0]));
    const message = buildSolanaMessage([await buildTokenAccountCreation(), getTransferCheckedInstruction({
      source: SOLANA_TOKEN_ACCOUNT,
      mint: SOLANA_MINT,
      destination: SOLANA_RECIPIENT_TOKEN_ACCOUNT,
      authority: createNoopSigner(SOLANA_ADDRESS),
      amount: 7_000_000n,
      decimals: 6,
    })]);

    unwrap(await signLedgerSolanaTransactionMessages(wallet, [message]));

    expect(mockDevice.confirmations.map(({ details }) => details)).toEqual([
      { to: SOLANA_RECIPIENT, amount: '7000000', mint: SOLANA_MINT },
    ]);
  });

  it('takes a plain token transfer, as the SDK builds for most tokens, only with blind signing on', async () => {
    const [wallet] = unwrap(await getLedgerSolanaWallets([0]));
    const message = buildSolanaMessage([await buildTokenAccountCreation(), getTransferInstruction({
      source: SOLANA_TOKEN_ACCOUNT,
      destination: SOLANA_RECIPIENT_TOKEN_ACCOUNT,
      authority: createNoopSigner(SOLANA_ADDRESS),
      amount: 7_000_000n,
    })]);

    expect(await signLedgerSolanaTransactionMessages(wallet, [message]))
      .toEqual({ error: ApiHardwareError.BlindSigningNotEnabled });
    expect(mockDevice.confirmations).toEqual([]);

    mockDevice.update({ isBlindSigningEnabled: true });
    unwrap(await signLedgerSolanaTransactionMessages(wallet, [message]));

    expect(mockDevice.confirmations.map(({ details }) => details)).toEqual([
      { to: SOLANA_RECIPIENT, amount: '7000000', mint: SOLANA_MINT },
    ]);
  });

  it('refuses what it can\'t show, and a transfer of another wallet, while blind signing is off', async () => {
    const [wallet, otherWallet] = unwrap(await getLedgerSolanaWallets([0, 1]));
    const source = createNoopSigner(SOLANA_ADDRESS);
    const transfer = getTransferSolInstruction({ source, destination: SOLANA_RECIPIENT, amount: 25n });

    const results = [
      await signLedgerSolanaTransactionMessages(wallet, [new Uint8Array(400).fill(7)]),
      await signLedgerSolanaTransactionMessages(wallet, [buildSolanaMessage([transfer, transfer])]),
      await signLedgerSolanaTransactionMessages(otherWallet, [buildSolanaMessage([transfer])]),
    ];

    expect(results).toEqual(new Array(3).fill({ error: ApiHardwareError.BlindSigningNotEnabled }));
    expect(mockDevice.confirmations).toEqual([]);
  });
});

describe('Tron app', () => {
  beforeEach(() => {
    mockDevice.update({ app: 'Tron' });
  });

  it('gives the address of Ledger Live\'s first account and signs a TRX transfer it shows', async () => {
    const [wallet] = unwrap(await getLedgerTronWallets([0]));
    const rawData = await buildTrxTransfer(TRON_ADDRESS);

    const signature = unwrap(await signTronTransactionWithLedger(wallet, rawData));

    expect(wallet.address).toBe(TRON_ADDRESS);
    expect(recoverTronSigner(rawData, signature)).toBe(`0x${wallet.publicKey}`);
    expect(mockDevice.confirmations).toEqual([{
      app: 'Tron', kind: 'transaction', details: { to: TRON_RECIPIENT, amount: '1500000' }, isApproved: true,
    }]);
  });

  it('shows the token, recipient and amount of a TRC-20 transfer', async () => {
    const [wallet] = unwrap(await getLedgerTronWallets([0]));
    const rawData = await buildTrc20Call('transfer(address,uint256)');

    const signature = unwrap(await signTronTransactionWithLedger(wallet, rawData));

    expect(recoverTronSigner(rawData, signature)).toBe(`0x${wallet.publicKey}`);
    expect(mockDevice.confirmations.map(({ details }) => details)).toEqual([
      { contract: TRON_USDT, to: TRON_RECIPIENT, amount: '3000000' },
    ]);
  });

  it('signs a transaction split into several APDUs', async () => {
    const [wallet] = unwrap(await getLedgerTronWallets([0]));
    const rawData = await buildTrxTransfer(TRON_ADDRESS);
    const payload = Buffer.from(`058000002c800000c3800000000000000000000000${rawData}`, 'hex');

    let response = Buffer.alloc(0);
    for (const [p1, start, end] of [[0x00, 0, 60], [0x80, 60, 90], [0x90, 90, payload.length]]) {
      const chunk = payload.subarray(start, end);
      response = await mockDevice.exchange(Buffer.concat([Buffer.from([0xe0, 0x04, p1, 0, chunk.length]), chunk]));
    }

    expect(recoverTronSigner(rawData, response.subarray(0, 65).toString('hex'))).toBe(`0x${wallet.publicKey}`);
  });

  it('refuses another call, another owner, a memo and bytes that aren\'t a transaction', async () => {
    const [wallet] = unwrap(await getLedgerTronWallets([0]));
    // A string field with the number 10
    const memo = '520548656c6c6f';
    const trxTransfer = await buildTrxTransfer(TRON_ADDRESS);
    const trc20Transfer = await buildTrc20Call('transfer(address,uint256)');
    const rawDataList = [
      await buildTrc20Call('approve(address,uint256)'),
      await buildTrxTransfer(TRON_USDT),
      memo + trxTransfer,
      'ab'.repeat(300),
      // The type URL of another contract, of the same length
      replaceHex(trxTransfer, toHexText('TransferContract'), toHexText('TransferContracT')),
      // A recipient with a byte before its 20 bytes
      replaceHex(trc20Transfer, `a9059cbb${'00'.repeat(12)}`, `a9059cbb${'00'.repeat(11)}01`),
    ];

    for (const rawData of rawDataList) {
      await expect(signTronTransactionWithLedger(wallet, rawData)).rejects.toMatchObject({ statusCode: 0x6a80 });
    }
    expect(mockDevice.confirmations).toEqual([]);
  });
});

describe('Bitcoin app', () => {
  beforeEach(() => {
    mockDevice.update({ app: 'Bitcoin' });
  });

  it('gives the first address of each address type as in the BIP test vectors', async () => {
    const wallets = await getLedgerUtxoWallets('bitcoin', 'mainnet', [0]);

    expect(wallets).toEqual(expect.arrayContaining([
      expect.objectContaining({ address: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr' }),
      expect.objectContaining({ address: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu' }),
      expect.objectContaining({ address: '37VucYSaXLCAsxYyAPfbSi9eh4iEcbShgf' }),
      expect.objectContaining({ address: '1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA' }),
    ]));
  });
});

describe('server', () => {
  let server: Awaited<ReturnType<typeof startFakeLedgerServer>>;

  beforeAll(async () => {
    server = await startFakeLedgerServer({ port: 0, device: new FakeLedgerDevice(PHRASE) });
  });

  afterAll(() => server.close());

  it('answers an APDU as Speculos does, and nothing while the device is disconnected', async () => {
    expect(await request(server.port, 'POST', '/apdu', { data: 'e003000000' }))
      .toEqual({ status: 200, body: { data: '0208019000' } });

    await request(server.port, 'PUT', '/device', { isConnected: false });

    expect(await request(server.port, 'POST', '/apdu', { data: 'e003000000' }))
      .toMatchObject({ status: 503 });
  });

  it('refuses a field it doesn\'t know and a value a field doesn\'t take', async () => {
    expect(await request(server.port, 'PUT', '/device', { isAsleep: true })).toMatchObject({ status: 400 });
    expect(await request(server.port, 'PUT', '/device', { app: 'Cardano' })).toMatchObject({ status: 400 });
    expect(await request(server.port, 'PUT', '/device', { answer: 'later' })).toMatchObject({ status: 400 });
  });

  it('resets the device', async () => {
    await request(server.port, 'PUT', '/device', { app: 'Dashboard', isLocked: true });

    expect(await request(server.port, 'DELETE', '/device')).toMatchObject({
      status: 200, body: { app: 'TON', isLocked: false, isConnected: true },
    });
  });

  it('answers the request the device holds, and drops it when the app closes the connection', async () => {
    await request(server.port, 'PUT', '/device', { answer: 'wait' });
    expect(await request(server.port, 'GET', '/pending?timeout=10')).toEqual({ status: 200, body: {} });

    const apdu = http.request({ host: '127.0.0.1', port: server.port, method: 'POST', path: '/apdu' });
    apdu.on('error', () => undefined);
    apdu.end(JSON.stringify({ data: TON_SHOW_ADDRESS_APDU }));

    expect(await request(server.port, 'GET', '/pending?timeout=5000')).toEqual({
      status: 200, body: { pending: { app: 'TON', kind: 'address', details: { address: expect.any(String) } } },
    });

    apdu.destroy();
    await waitFor(() => !server.device.pending);

    expect(server.device.confirmations).toEqual([]);
  });

  it('refuses a body that isn\'t JSON', async () => {
    expect(await request(server.port, 'POST', '/apdu', '{')).toMatchObject({ status: 400 });
  });
});

function waitForPending(device: FakeLedgerDevice) {
  return waitFor(() => Boolean(device.pending));
}

async function waitFor(isDone: () => boolean) {
  for (let i = 0; i < 100 && !isDone(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  if (!isDone()) throw new Error('Timed out');
}

async function getEvmWallet() {
  return unwrap(await getLedgerEvmWallets([0]))[0];
}

function unwrap<T>(result: T | { error: ApiHardwareError }): T {
  if (result && typeof result === 'object' && 'error' in result) throw new Error(result.error);
  return result;
}

function signTonPayload(body: Cell, knownJetton?: { jettonId: number; workchain: number }) {
  const payload = tonPayloadToLedgerPayload(body, TON_APP_VERSION)!;

  return tonTransport.signTransaction(getLedgerAccountPathByIndex(0, false), {
    to: TON_CONTRACT,
    amount: 10n ** 8n,
    sendMode: SendMode.PAY_GAS_SEPARATELY,
    seqno: 3,
    timeout: 1_900_000_000,
    bounce: true,
    payload: payload.type === 'jetton-transfer' && knownJetton ? { ...payload, knownJetton } : payload,
  });
}

/** Sends the TON app a transaction with a hint that its client would not build, and returns the status word */
async function exchangeTonTransaction(hintType: string, payload: Cell, hint: string) {
  const path = '8000002c8000025f80000000800000008000000080000000';
  const depth = payload.depth().toString(16).padStart(4, '0');
  const pkg = Buffer.from([
    // Tag, seqno, timeout, amount, recipient, bounce, send mode and no state init
    '00', '00000003', '713fb300', '0101', TON_RECIPIENT_HINT, '01', '03', '00',
    '01', depth, payload.hash().toString('hex'), '01', hintType.padStart(8, '0'),
    (hint.length / 2).toString(16).padStart(4, '0'), hint,
  ].join(''), 'hex');

  await mockDevice.exchange(Buffer.from(`e00600031906${path}`, 'hex'));
  const response = await mockDevice.exchange(Buffer.concat([Buffer.from([0xe0, 0x06, 0, 0, pkg.length]), pkg]));
  return response.subarray(-2).toString('hex');
}

function buildTokenAccountCreation() {
  return getCreateAssociatedTokenIdempotentInstructionAsync({
    payer: createNoopSigner(SOLANA_ADDRESS),
    ata: SOLANA_RECIPIENT_TOKEN_ACCOUNT,
    mint: SOLANA_MINT,
    owner: SOLANA_RECIPIENT,
  });
}

function buildSolanaMessage(instructions: Instruction[], version: 0 | 'legacy' = 0) {
  return compileTransaction(pipe(
    createTransactionMessage({ version }),
    (message) => setTransactionMessageFeePayer(SOLANA_ADDRESS, message),
    (message) => setTransactionMessageLifetimeUsingBlockhash(
      SOLANA_BLOCKHASH as Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0], message,
    ),
    (message) => appendTransactionMessageInstructions(instructions, message),
  )).messageBytes;
}

/** Returns the raw data in hex, built without a node */
async function buildTrxTransfer(owner: string) {
  const { transactionBuilder } = new TronWeb({ fullHost: 'http://127.0.0.1' });
  const transaction = await transactionBuilder.sendTrx(TRON_RECIPIENT, 1_500_000, owner, { blockHeader: TRON_BLOCK });
  return transaction.raw_data_hex;
}

async function buildTrc20Call(selector: string) {
  const { transactionBuilder } = new TronWeb({ fullHost: 'http://127.0.0.1' });
  const { transaction } = await transactionBuilder.triggerSmartContract(
    TRON_USDT,
    selector,
    { feeLimit: 30_000_000, txLocal: true, blockHeader: TRON_BLOCK },
    [{ type: 'address', value: TRON_RECIPIENT }, { type: 'uint256', value: 3_000_000 }],
    TRON_ADDRESS,
  );
  return transaction.raw_data_hex;
}

function toHexText(text: string) {
  return Buffer.from(text).toString('hex');
}

function replaceHex(hex: string, from: string, to: string) {
  expect(hex).toContain(from);
  return hex.replace(from, to);
}

function getSoftwareEvmWallet() {
  return HDNodeWallet.fromPhrase(PHRASE, undefined, EVM_PATH);
}

function recoverTronSigner(rawDataHex: string, signatureHex: string) {
  const signature = Buffer.from(signatureHex, 'hex');

  return SigningKey.recoverPublicKey(
    sha256(`0x${rawDataHex}`),
    Signature.from({
      r: `0x${signature.subarray(0, 32).toString('hex')}`,
      s: `0x${signature.subarray(32, 64).toString('hex')}`,
      yParity: signature[64] as 0 | 1,
    }),
  );
}

function request(port: number, method: string, path: string, body?: unknown) {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path }, (res) => {
      let text = '';
      res.on('data', (chunk) => {
        text += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body === undefined || typeof body === 'string' ? body : JSON.stringify(body));
  });
}
