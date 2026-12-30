import type { SolanaParsedEvent } from './types';

import { fetchJson } from '../../../util/fetch';
import { fetchTransactionById } from './transactionInfo';

jest.mock('../../../util/fetch', () => ({
  ...jest.requireActual('../../../util/fetch'),
  fetchJson: jest.fn(),
}));
jest.mock('../../db', () => ({ tokenRepository: { bulkPut: jest.fn() } }));
jest.mock('../../environment', () => ({
  getEnvironment: () => ({ apiHeaders: {} }),
}));

const fetchJsonMock = jest.mocked(fetchJson);

const SIGNATURE = '361A9zqLCccnU5BSumtgqTwbwt9f5LHYMckGQwkVwkGZRfqXBPiKydYJ3v47EJz8vZQcKoVPTbSRuMVMae5CzEVB';
const WALLET = 'A748r1SoLWaLLet1111111111111111111111111111';
const SENDER = '2hqq9aPayin111111111111111111111111111111111';
const OTHER_RECIPIENT = 'BkVfRKReLayer1111111111111111111111111111111';
const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const WSOL_MINT = 'So11111111111111111111111111111111111111112';
const NFT = 'F9Lw3ki3hJ7PF9HQXsBzoY8GyE6sPoEZZdXJBsTTD2rk';
const NFT_PROGRAM = 'CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d';
// The base58 form of the instruction bytes: 14, `TransferV1`, and 0, no compression proof
const NFT_TRANSFER_DATA = '24o';

const MAINNET_WALLET = { network: 'mainnet', walletAddress: WALLET } as const;

describe('fetchTransactionById', () => {
  beforeEach(() => {
    fetchJsonMock.mockReset();
  });

  it('shows the wallet its own incoming SOL in a transaction that the sender paid for', async () => {
    serveTransaction({
      nativeTransfers: [
        { fromUserAccount: SENDER, toUserAccount: OTHER_RECIPIENT, amount: 2_000_000 },
        { fromUserAccount: SENDER, toUserAccount: WALLET, amount: 1_500_000_000 },
      ],
    });

    const activities = await fetchTransactionById({ ...MAINNET_WALLET, txHash: SIGNATURE });

    expect(activities).toMatchObject([{
      id: SIGNATURE,
      kind: 'transaction',
      isIncoming: true,
      amount: 1_500_000_000n,
      tokenId: 'solana:native',
      fromAddress: SENDER,
      toAddress: WALLET,
      fee: 5000n,
      timestamp: 1_793_708_030_000,
      status: 'completed',
    }]);
    expect(fetchJsonMock.mock.calls[0][2]?.body).toBe(`{"transactions":["${SIGNATURE}"]}`);
  });

  it('shows an incoming token rather than the rent paid for its account', async () => {
    serveTransaction({
      nativeTransfers: [{ fromUserAccount: SENDER, toUserAccount: WALLET, amount: 2_039_280 }],
      tokenTransfers: [buildTokenTransfer(SENDER, WALLET, USDT_MINT, 25_000_000, 6)],
    });

    const activities = await fetchTransactionById({ ...MAINNET_WALLET, txId: SIGNATURE });

    expect(activities).toMatchObject([{
      kind: 'transaction',
      isIncoming: true,
      amount: 25_000_000n,
      tokenId: `solana:${USDT_MINT}`,
      fromAddress: SENDER,
      toAddress: WALLET,
    }]);
    expect(fetchJsonMock.mock.calls[0][2]?.body).toBe(`{"transactions":["${SIGNATURE}"]}`);
  });

  it('shows a burn of the wallet\'s tokens as a burn with no recipient', async () => {
    serveTransaction({
      tokenTransfers: [{
        ...buildTokenTransfer(WALLET, SENDER, USDT_MINT, 1_000_000_000, 6),
        toUserAccount: null, // eslint-disable-line no-null/no-null
        toTokenAccount: null, // eslint-disable-line no-null/no-null
      }],
    });

    const activities = await fetchTransactionById({ ...MAINNET_WALLET, txHash: SIGNATURE });

    expect(activities).toMatchObject([{
      kind: 'transaction',
      type: 'burn',
      isIncoming: false,
      amount: -1_000_000_000n,
      tokenId: `solana:${USDT_MINT}`,
      fromAddress: WALLET,
      toAddress: '',
    }]);
  });

  it('shows a swap with the amounts that left and reached the wallet', async () => {
    serveTransaction({
      feePayer: WALLET,
      tokenTransfers: [
        buildTokenTransfer(WALLET, SENDER, USDT_MINT, 10_000_000, 6),
        buildTokenTransfer(WALLET, OTHER_RECIPIENT, USDT_MINT, 50_000, 6),
        buildTokenTransfer(SENDER, WALLET, WSOL_MINT, 64_900_000, 9),
      ],
      summary: {
        type: 'swap',
        parsedData: {
          input_mint: USDT_MINT, output_mint: WSOL_MINT, in_amount: '10000000', actual_out_amount: '65000000',
        },
      },
    });

    const activities = await fetchTransactionById({ ...MAINNET_WALLET, txHash: SIGNATURE });

    expect(activities).toMatchObject([{
      kind: 'swap',
      from: `solana:${USDT_MINT}`,
      fromAmount: '10.05',
      to: 'solana:native',
      toAmount: '0.0649',
      status: 'completed',
    }]);
  });

  it('shows an incoming NFT with its name', async () => {
    serveTransaction({
      instructions: [{
        instructionIndex: 0,
        innerInstructionIndex: null, // eslint-disable-line no-null/no-null
        programId: NFT_PROGRAM,
        rawAccounts: [NFT, NFT_PROGRAM, SENDER, NFT_PROGRAM, WALLET, NFT_PROGRAM, NFT_PROGRAM],
        rawData: NFT_TRANSFER_DATA,
      }],
    }, {
      id: NFT,
      interface: 'MplCoreAsset',
      content: { files: [], metadata: { name: 'Snowman #7', description: '', symbol: '' } },
      compression: { compressed: false },
      grouping: [],
      ownership: { owner: WALLET, delegated: false },
    });

    const activities = await fetchTransactionById({ ...MAINNET_WALLET, txHash: SIGNATURE });

    expect(activities).toMatchObject([{
      kind: 'transaction',
      isIncoming: true,
      amount: 0n,
      fromAddress: SENDER,
      toAddress: WALLET,
      nft: { address: NFT, name: 'Snowman #7' },
    }]);
  });
});

function serveTransaction(parsed: Partial<NonNullable<SolanaParsedEvent['parsed']>>, asset?: AnyLiteral) {
  const event: SolanaParsedEvent = {
    signature: SIGNATURE,
    parserStatus: 'OK',
    parsed: {
      blockTime: 1_793_708_030,
      fee: 5000,
      feePayer: SENDER,
      transactionStatus: 'OK',
      nativeTransfers: [],
      tokenTransfers: [],
      summary: null, // eslint-disable-line no-null/no-null
      instructions: [],
      ...parsed,
    },
  };

  fetchJsonMock.mockImplementation((url) => (
    Promise.resolve(String(url).includes('/v1/parsed-events/transactions') ? [event] : { result: asset ? [asset] : [] })
  ));
}

function buildTokenTransfer(from: string, to: string, mint: string, rawTokenAmount: number, decimals: number) {
  return {
    fromUserAccount: from,
    toUserAccount: to,
    fromTokenAccount: `${from}-${mint}`,
    toTokenAccount: `${to}-${mint}`,
    rawTokenAmount,
    decimals,
    mint,
    tokenStandard: 'Fungible',
  };
}
