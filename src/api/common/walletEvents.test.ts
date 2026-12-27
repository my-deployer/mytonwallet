import type { ApiAccountAny } from '../types';

import { fetchWithTimeout } from '../../util/fetch';
import { reportSent, reportWalletAdded } from './walletEvents';

jest.unmock('./walletEvents');
jest.mock('../../util/fetch', () => ({ ...jest.requireActual('../../util/fetch'), fetchWithTimeout: jest.fn() }));
jest.mock('./backend', () => ({ getBackendHeaders: () => ({ 'X-App-ClientID': 'c1' }) }));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const account = { type: 'bip39', byChain: { solana: { address: 'So1' }, ton: { address: 'UQton' } } } as ApiAccountAny;

function answer(isAccepted: boolean) {
  return { ok: true, status: 200, json: () => Promise.resolve({ isAccepted }) } as Response;
}

function sentBodies() {
  return jest.mocked(fetchWithTimeout).mock.calls.map(([, init]) => JSON.parse(init!.body as string));
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.mocked(fetchWithTimeout).mockReset().mockResolvedValue(answer(true));
});

afterEach(() => {
  jest.useRealTimers();
});

it('reports an added wallet by its TON address and how it came to the app', async () => {
  reportWalletAdded('mainnet', account, 'created');
  await jest.advanceTimersByTimeAsync(0);

  expect(jest.mocked(fetchWithTimeout).mock.calls[0][0]).toMatch(/\/analytics\/wallet-events$/);
  const [{ eventId, at, ...event }] = sentBodies();
  expect(event).toEqual({ eventType: 'wallet_added', chain: 'ton', address: 'UQton', origin: 'created' });
  expect(eventId).toMatch(UUID);
  expect(at).toBe(Date.now());

  reportWalletAdded('mainnet', { type: 'ledger', byChain: { tron: { address: 'T1' } } } as ApiAccountAny, 'hardware');
  await jest.advanceTimersByTimeAsync(0);
  expect(sentBodies()[1]).toMatchObject({ chain: 'tron', address: 'T1', origin: 'hardware' });
});

it('reports a broadcast with its token and hash, and nothing else about it', async () => {
  reportSent('stake_sent', '0-ton-mainnet', 'ton', 'UQton', 'toncoin', 'hash1');
  await jest.advanceTimersByTimeAsync(0);

  const [{ eventId, at, ...event }] = sentBodies();
  expect(event).toEqual({
    eventType: 'stake_sent', chain: 'ton', address: 'UQton', token: 'toncoin', txHash: 'hash1',
  });
  expect(eventId).toMatch(UUID);
});

it('stays silent on testnet and for a broadcast that returned no hash', async () => {
  reportWalletAdded('testnet', account, 'imported');
  reportSent('transfer_sent', '0-ton-testnet', 'ton', 'UQton', 'toncoin', 'hash1');
  reportSent('transfer_sent', '0-ton-mainnet', 'ton', 'UQton', 'toncoin', undefined);
  reportWalletAdded('mainnet', { type: 'ledger', byChain: {} } as ApiAccountAny, 'hardware');
  await jest.advanceTimersByTimeAsync(60 * 60000);

  expect(fetchWithTimeout).not.toHaveBeenCalled();
});

it('sends the same event again until the backend accepts it, and drops one it refuses', async () => {
  jest.mocked(fetchWithTimeout)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ ok: false, status: 503 } as Response)
    .mockResolvedValueOnce(answer(false))
    .mockResolvedValueOnce(answer(true));
  reportSent('transfer_sent', '0-ton-mainnet', 'ton', 'UQton', 'toncoin', 'hash1');
  await jest.advanceTimersByTimeAsync(60 * 60000);

  expect(fetchWithTimeout).toHaveBeenCalledTimes(4);
  expect(new Set(sentBodies().map(({ eventId }) => eventId)).size).toBe(1);

  jest.mocked(fetchWithTimeout).mockClear().mockResolvedValue({ ok: false, status: 400 } as Response);
  reportSent('unstake_sent', '0-ton-mainnet', 'ton', 'UQton', 'toncoin', 'hash2');
  await jest.advanceTimersByTimeAsync(60 * 60000);
  expect(fetchWithTimeout).toHaveBeenCalledTimes(1);
});

it('never reports an address the user only looks at, whichever way it was added', async () => {
  reportWalletAdded('mainnet', { type: 'view', byChain: { ton: { address: 'UQview' } } } as ApiAccountAny, 'subwallet');
  await jest.advanceTimersByTimeAsync(0);

  expect(fetchWithTimeout).not.toHaveBeenCalled();
});

it('names a wallet without TON by the same chain whatever order its addresses were derived in', async () => {
  const byChain = { tron: { address: 'T1' }, solana: { address: 'So1' } };
  const reversed = { solana: byChain.solana, tron: byChain.tron };
  reportWalletAdded('mainnet', { type: 'bip39', byChain } as ApiAccountAny, 'created');
  reportWalletAdded('mainnet', { type: 'bip39', byChain: reversed } as ApiAccountAny, 'imported');
  await jest.advanceTimersByTimeAsync(0);

  const [first, second] = sentBodies();
  expect(first.address).toBe(second.address);
});

it('sends the event again after the backend timed the request out or throttled it', async () => {
  jest.mocked(fetchWithTimeout)
    .mockResolvedValueOnce({ ok: false, status: 408 } as Response)
    .mockResolvedValueOnce({ ok: false, status: 429 } as Response)
    .mockResolvedValueOnce(answer(true));
  reportSent('transfer_sent', '0-ton-mainnet', 'ton', 'UQton', 'toncoin', 'hash1');
  await jest.advanceTimersByTimeAsync(60 * 60000);

  expect(fetchWithTimeout).toHaveBeenCalledTimes(3);
});

it('drops an event a sleeping device kept past the time the backend would date it right', async () => {
  jest.mocked(fetchWithTimeout).mockResolvedValue(answer(false));
  reportSent('transfer_sent', '0-ton-mainnet', 'ton', 'UQton', 'toncoin', 'hash1');
  await jest.advanceTimersByTimeAsync(0);
  jest.setSystemTime(Date.now() + 24 * 60 * 60000);
  await jest.advanceTimersByTimeAsync(60 * 60000);

  expect(fetchWithTimeout).toHaveBeenCalledTimes(1);
});

it('tries again when the answer never finishes arriving', async () => {
  jest.mocked(fetchWithTimeout)
    .mockResolvedValueOnce({ ok: true, status: 200, json: () => new Promise(() => {}) } as Response)
    .mockResolvedValueOnce(answer(true));
  reportSent('transfer_sent', '0-ton-mainnet', 'ton', 'UQton', 'toncoin', 'hash1');
  await jest.advanceTimersByTimeAsync(60000);

  expect(fetchWithTimeout).toHaveBeenCalledTimes(2);
});

it('gives up after its last attempt', async () => {
  jest.mocked(fetchWithTimeout).mockResolvedValue(answer(false));
  reportSent('transfer_sent', '0-ton-mainnet', 'ton', 'UQton', 'toncoin', 'hash1');
  await jest.advanceTimersByTimeAsync(60 * 60000);

  expect(fetchWithTimeout).toHaveBeenCalledTimes(4);
});
