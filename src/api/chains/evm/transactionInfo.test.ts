import type { ZerionTokenTransfer, ZerionTransaction } from './types';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import { fetchJson } from '../../../util/fetch';
import { getEvmProvider } from './util/client';
import { untrackableRegistry } from './util/untrackable';
import { ApiServerError } from '../../errors';
import { PIMLICO_SINGLETON_PAYMASTER_ADDRESS } from './smartAccount/constants';
import { fetchTransactionById } from './transactionInfo';

jest.mock('../../../util/fetch', () => ({
  ...jest.requireActual('../../../util/fetch'),
  fetchJson: jest.fn(),
}));

jest.mock('./util/client', () => ({
  getEvmProvider: jest.fn(),
}));

const fetchJsonMock = jest.mocked(fetchJson);
const getTransactionMock = jest.fn();

const WALLET = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const SENDER = '0x5819e5Ff34198F315322e1863Be6C3dC927cC5C3';
const STRANGER = '0x2891F8b941067F8B5a3F34545A30Cf71E3E23617';
const HASH = `0x${'ab'.repeat(32)}`;
const OTHER_HASH = `0x${'cd'.repeat(32)}`;

const RECEIVED = {
  kind: 'transaction',
  id: HASH,
  fromAddress: SENDER,
  toAddress: WALLET,
  amount: 1_500_000_000_000_000_000n,
  isIncoming: true,
};

describe('fetchTransactionById on EVM', () => {
  beforeEach(() => {
    untrackableRegistry.reset();
    fetchJsonMock.mockReset();
    getTransactionMock.mockReset().mockResolvedValue({ from: SENDER });
    jest.mocked(getEvmProvider).mockReturnValue({ getTransaction: getTransactionMock } as never);
  });

  it('opens a received transfer from the side of the wallet', async () => {
    serveWallets({ [WALLET]: [makeTransfer('in')], [SENDER]: [makeTransfer('out')] });

    // Push payloads carry the address in lower case
    const activities = await fetchById(WALLET.toLowerCase());

    expect(activities).toEqual([expect.objectContaining(RECEIVED)]);
    expect(activities[0]).not.toHaveProperty('type');
  });

  it('opens a received transfer that Zerion does not show to its sender', async () => {
    serveWallets({ [WALLET]: [makeTransfer('in')], [SENDER]: [] });

    await expect(fetchById(WALLET)).resolves.toEqual([expect.objectContaining(RECEIVED)]);
  });

  it('opens a gasless transfer of the wallet that a bundler sent', async () => {
    serveWallets({ [WALLET]: [makeGaslessSend()], [SENDER]: [] });

    await expect(fetchById(WALLET, HASH, 'arbitrum')).resolves.toEqual([expect.objectContaining({
      fromAddress: WALLET,
      toAddress: STRANGER,
      amount: -1_000_000n,
      isIncoming: false,
      fee: 10_388n,
      extra: { isGasless: true },
    })]);
  });

  it('picks the requested transaction whatever else the search finds', async () => {
    serveWallets({ [WALLET]: [makeTransfer('in', OTHER_HASH), makeTransfer('in')], [SENDER]: [] });

    await expect(fetchById(WALLET, `0x${'AB'.repeat(32)}`)).resolves.toEqual([expect.objectContaining(RECEIVED)]);
  });

  it('finds nothing when the search only finds another transaction', async () => {
    serveWallets({ [WALLET]: [makeTransfer('in', OTHER_HASH)] });
    // eslint-disable-next-line no-null/no-null
    getTransactionMock.mockResolvedValue(null);

    await expect(fetchById(WALLET)).resolves.toEqual([]);
  });

  it('does not show the side of the sender when the wallet request fails', async () => {
    serveWallets({ [WALLET]: new ApiServerError('unavailable', 503), [SENDER]: [makeTransfer('out')] });

    await expect(fetchById(WALLET)).resolves.toEqual([]);
  });

  it('reads the transaction from its sender when the wallet is unknown', async () => {
    serveWallets({ [SENDER]: [makeTransfer('out')] });

    await expect(fetchById('')).resolves.toEqual([expect.objectContaining({
      fromAddress: SENDER,
      toAddress: WALLET,
      amount: -1_500_000_000_000_000_000n,
      isIncoming: false,
    })]);
    expect(fetchJsonMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['takes no part in it', []],
    ['is not tracked by Zerion', new ApiServerError('untrackable wallet address', 400)],
  ])('still opens a transaction when the wallet %s', async (_name, answer) => {
    serveWallets({ [STRANGER]: answer, [SENDER]: [makeTransfer('out')] });

    await expect(fetchById(STRANGER)).resolves.toEqual([
      expect.objectContaining({ id: HASH, type: 'callContract', amount: 0n }),
    ]);
  });
});

function fetchById(walletAddress: string, txId = HASH, chain: 'ethereum' | 'arbitrum' = 'ethereum') {
  return fetchTransactionById(chain, { network: 'mainnet', walletAddress, txId });
}

/** Answers a wallet history request as Zerion does: with the rows that address sees, or with a refusal */
function serveWallets(answers: Record<string, ZerionTransaction[] | Error>) {
  fetchJsonMock.mockImplementation((url) => {
    const address = Object.keys(answers).find((item) => String(url).includes(`/wallets/${item}/transactions/`));
    const answer = address ? answers[address] : [];

    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve({ links: { self: '' }, data: answer });
  });
}

function makeTransfer(direction: 'in' | 'out', hash = HASH): ZerionTransaction {
  return makeTransaction({
    hash,
    operation_type: direction === 'in' ? 'receive' : 'send',
    transfers: [{
      direction,
      sender: SENDER.toLowerCase(),
      recipient: WALLET.toLowerCase(),
      act_id: '0',
      quantity: { int: '1500000000000000000', decimals: 18, float: 1.5, numeric: '1.5' },
      price: 0,
      value: 0,
      fungible_info: makeFungibleInfo('ethereum', undefined, 18),
    }],
  });
}

function makeGaslessSend(): ZerionTransaction {
  const usdc = makeFungibleInfo('arbitrum', ARBITRUM_USDC_MAINNET.tokenAddress.toLowerCase(), 6);
  const feeRecipient = '0x4337ff05c84b9a80ea0a78dbe7b8e102f66d4c08';

  function makeSend(actId: string, recipient: string, amount: string): ZerionTokenTransfer {
    return {
      direction: 'out',
      sender: WALLET.toLowerCase(),
      recipient,
      act_id: actId,
      quantity: { int: amount, decimals: 6, float: 0, numeric: '0' },
      price: 0,
      value: 0,
      fungible_info: usdc,
    };
  }

  return makeTransaction({
    operation_type: 'execute',
    transfers: [makeSend('1', STRANGER.toLowerCase(), '1000000'), makeSend('2', feeRecipient, '10388')],
    acts: [
      { id: '1', type: 'send', sent_from: WALLET.toLowerCase() },
      { id: '2', type: 'send', sent_from: PIMLICO_SINGLETON_PAYMASTER_ADDRESS.toLowerCase() },
    ],
    paymaster: PIMLICO_SINGLETON_PAYMASTER_ADDRESS.toLowerCase(),
  }, 'arbitrum');
}

function makeFungibleInfo(chainId: string, address: string | undefined, decimals: number) {
  return {
    id: 'token-id',
    name: 'Token',
    symbol: 'TKN',
    // eslint-disable-next-line no-null/no-null
    icon: null,
    flags: { verified: true },
    // eslint-disable-next-line no-null/no-null
    implementations: [{ chain_id: chainId, address: address ?? null, decimals }],
  };
}

function makeTransaction(
  attributes: Partial<ZerionTransaction['attributes']>,
  chainId = 'ethereum',
): ZerionTransaction {
  return {
    type: 'transactions',
    id: 'row-id',
    attributes: {
      address: WALLET,
      operation_type: 'receive',
      hash: HASH,
      mined_at_block: 1,
      mined_at: '2026-12-25T00:00:00Z',
      sent_from: SENDER.toLowerCase(),
      sent_to: WALLET.toLowerCase(),
      status: 'confirmed',
      nonce: 1,
      fee: { quantity: { int: '21000', decimals: 18, float: 0, numeric: '0' }, price: 0, value: 0 },
      transfers: [],
      approvals: [],
      flags: { is_trash: false },
      acts: [],
      ...attributes,
    },
    relationships: { chain: { links: { related: '' }, data: { type: 'chains', id: chainId } } },
  };
}
