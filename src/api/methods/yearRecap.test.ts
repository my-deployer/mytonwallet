import type { ApiYearRecapAnswer } from '../types';

import { fetchStoredAccount } from '../common/accounts';
import { callBackendPost } from '../common/backend';
import { ApiServerError } from '../errors';
import { fetchYearRecap } from './yearRecap';

jest.mock('../common/backend', () => ({ callBackendPost: jest.fn() }));
jest.mock('../common/accounts', () => ({
  ...jest.requireActual('../common/accounts'),
  fetchStoredAccount: jest.fn(),
}));

const ACCOUNT_ID = '0-mainnet';
const WALLETS = {
  ton: { address: 'UQwallet', authToken: 'signature', publicKey: 'abcd' },
  ethereum: { address: '0xWallet' },
  base: { address: '0xWallet' },
  solana: { address: 'SolWallet' },
};
const RECAP = {
  year: 2026, swapCount: 4, topSwapTokenIds: ['ton:native'], sentCount: 20, receivedCount: 73, boughtStarCount: 0,
  giftCount: 1, favoriteChain: 'base', topShares: { swapCount: 0.05 },
};

function storeAccount(byChain: Record<string, object>) {
  jest.mocked(fetchStoredAccount).mockResolvedValue({ type: 'bip39', byChain } as any);
}

beforeEach(() => {
  storeAccount(WALLETS);
  jest.mocked(callBackendPost).mockReset();
});

describe('fetchYearRecap', () => {
  test('asks the backend with every address of the account and the token of its TON wallet', async () => {
    const answer: ApiYearRecapAnswer = { status: 'ready', recap: RECAP as any };
    jest.mocked(callBackendPost).mockResolvedValue(answer);

    await expect(fetchYearRecap(ACCOUNT_ID, 2026)).resolves.toEqual(answer);
    expect(callBackendPost).toHaveBeenCalledTimes(1);
    expect(callBackendPost).toHaveBeenCalledWith('/year-recap/2026', {
      byChain: {
        ton: { address: 'UQwallet' },
        ethereum: { address: '0xWallet' },
        base: { address: '0xWallet' },
        solana: { address: 'SolWallet' },
      },
      // This is the web build, which no push reaches: only the native apps ask to be told
      shouldNotify: false,
      isOpenedByTap: true,
    }, { authToken: 'signature:abcd' });
  });

  test('passes on that the recap is still being counted', async () => {
    jest.mocked(callBackendPost).mockResolvedValue({ status: 'pending', retryAfterMs: 30_000 });

    await expect(fetchYearRecap(ACCOUNT_ID, 2026)).resolves.toEqual({ status: 'pending', retryAfterMs: 30_000 });
  });

  test('has no recap for an account with no token of a TON wallet, and asks nothing', async () => {
    storeAccount({ ton: { address: 'UQledger', publicKey: 'abcd' }, solana: { address: 'SolWallet' } });
    await expect(fetchYearRecap(ACCOUNT_ID, 2026)).resolves.toEqual({ status: 'disabled' });

    storeAccount({ solana: { address: 'SolWallet' } });
    await expect(fetchYearRecap(ACCOUNT_ID, 2026)).resolves.toEqual({ status: 'disabled' });

    expect(callBackendPost).not.toHaveBeenCalled();
  });

  test('has no recap for a testnet account, and asks nothing', async () => {
    await expect(fetchYearRecap('0-testnet', 2026)).resolves.toEqual({ status: 'disabled' });

    expect(fetchStoredAccount).not.toHaveBeenCalledWith('0-testnet');
    expect(callBackendPost).not.toHaveBeenCalled();
  });

  test('fails when the backend does', async () => {
    jest.mocked(callBackendPost).mockRejectedValue(new Error('offline'));

    await expect(fetchYearRecap(ACCOUNT_ID, 2026)).rejects.toThrow('offline');
  });

  test('has no recap when the backend refuses the request for what it asks', async () => {
    jest.mocked(callBackendPost).mockRejectedValue(new ApiServerError('No recap for this year', 404));
    await expect(fetchYearRecap(ACCOUNT_ID, 2025)).resolves.toEqual({ status: 'disabled' });

    jest.mocked(callBackendPost).mockRejectedValue(new ApiServerError('Too many addresses', 400));
    await expect(fetchYearRecap(ACCOUNT_ID, 2026)).resolves.toEqual({ status: 'disabled' });
  });

  test('fails when the backend refuses for a reason that passes, so that it is asked again', async () => {
    for (const statusCode of [401, 429, 500, 503]) {
      jest.mocked(callBackendPost).mockRejectedValue(new ApiServerError('Refused', statusCode));

      await expect(fetchYearRecap(ACCOUNT_ID, 2026)).rejects.toThrow('Refused');
    }
  });
});
