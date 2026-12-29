import type { ApiAccountWithChain } from '../../types';

import { WalletPolling } from '../../common/polling/walletPolling';
import { setupActivePolling } from './polling';
import { fetchTronSigners, getTrc20Balance, getWalletBalance } from './wallet';

jest.mock('../../common/accounts', () => ({
  fetchStoredWallet: jest.fn(() => Promise.resolve({ address: 'TTronWallet' })),
}));
jest.mock('../../common/polling/walletPolling', () => ({
  WalletPolling: jest.fn(() => ({ destroy: jest.fn() })),
}));
jest.mock('../../common/swap', () => ({
  swapReplaceActivities: jest.fn((_, activities) => Promise.resolve(activities)),
}));
jest.mock('./activities', () => ({
  getTokenActivitySlice: jest.fn(() => Promise.resolve({ activities: [], hasMore: false })),
  mergeActivities: jest.fn(() => []),
}));
jest.mock('./wallet', () => ({
  fetchTronSigners: jest.fn(),
  getTrc20Balance: jest.fn(),
  getWalletBalance: jest.fn(),
}));

const ACCOUNT_ID = '0-mainnet';
const ACCOUNT = {
  type: 'mnemonic',
  byChain: { tron: { address: 'TTronWallet' } },
} as unknown as ApiAccountWithChain<'tron'>;
const ALONE = { isMultisig: false, canOthersSpend: false };
const MULTISIG = { isMultisig: true, canOthersSpend: false };

describe('TRON polling', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    jest.mocked(getWalletBalance).mockResolvedValue(1n);
    jest.mocked(getTrc20Balance).mockResolvedValue(0n);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('tells when another key gets and loses the power to spend, and nothing between', async () => {
    jest.mocked(fetchTronSigners)
      .mockResolvedValueOnce(ALONE)
      .mockResolvedValueOnce({ isMultisig: false, canOthersSpend: true })
      .mockResolvedValueOnce({ isMultisig: false, canOthersSpend: true })
      .mockResolvedValueOnce(ALONE);
    const { getAccountUpdates, stop, tick } = startPolling();

    await tick(true);
    await tick(true);
    await tick(true);
    await tick(true);

    expect(getAccountUpdates()).toEqual([
      { type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'tron', isMultisig: false, canOthersSpend: false },
      { type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'tron', isMultisig: false, canOthersSpend: true },
      { type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'tron', isMultisig: false, canOthersSpend: false },
    ]);
    stop();
  });

  it('reads again 15 seconds after a failure who can sign for the wallet', async () => {
    jest.mocked(fetchTronSigners).mockRejectedValueOnce(new Error('429')).mockResolvedValue(MULTISIG);
    const { getAccountUpdates, stop, tick } = startPolling();

    await tick(false);
    await tick(false);
    await jest.advanceTimersByTimeAsync(14_999);
    expect(fetchTronSigners).toHaveBeenCalledTimes(1);
    expect(getAccountUpdates()).toEqual([]);

    await jest.advanceTimersByTimeAsync(1);
    expect(getAccountUpdates()).toEqual([
      { type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'tron', isMultisig: true, canOthersSpend: false },
    ]);

    await jest.advanceTimersByTimeAsync(60_000);
    expect(fetchTronSigners).toHaveBeenCalledTimes(2);
    stop();
  });

  it('keeps the newer result when an older retry finishes after it', async () => {
    let finishRetry!: (signers: typeof ALONE) => void;
    jest.mocked(fetchTronSigners)
      .mockRejectedValueOnce(new Error('429'))
      .mockReturnValueOnce(new Promise((resolve) => {
        finishRetry = resolve;
      }))
      .mockResolvedValueOnce(MULTISIG);
    const { getAccountUpdates, stop, tick } = startPolling();

    await tick(false);
    await jest.advanceTimersByTimeAsync(15_000);
    await tick(true);
    finishRetry(ALONE);
    await jest.advanceTimersByTimeAsync(0);

    expect(fetchTronSigners).toHaveBeenCalledTimes(3);
    expect(getAccountUpdates()).toEqual([
      { type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'tron', isMultisig: true, canOthersSpend: false },
    ]);
    stop();
  });

  it('does not read again after the polling stops', async () => {
    let failRead!: (err: Error) => void;
    jest.mocked(fetchTronSigners)
      .mockRejectedValueOnce(new Error('429'))
      .mockReturnValueOnce(new Promise((_, reject) => {
        failRead = reject;
      }));
    const { stop, tick } = startPolling();

    await tick(false);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(fetchTronSigners).toHaveBeenCalledTimes(2);

    stop();
    failRead(new Error('429'));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(fetchTronSigners).toHaveBeenCalledTimes(2);
  });
});

function startPolling() {
  const onUpdate = jest.fn();
  const stop = setupActivePolling(ACCOUNT_ID, ACCOUNT, onUpdate, jest.fn(), {});
  const { onUpdate: tick } = jest.mocked(WalletPolling).mock.calls[0][0];

  return {
    stop,
    tick,
    getAccountUpdates: () => onUpdate.mock.calls.map(([update]) => update)
      .filter(({ type }) => type === 'updateAccount'),
  };
}
