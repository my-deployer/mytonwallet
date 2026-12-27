import { STAKED_MYCOIN_TOKEN_ID, STAKED_TON_TOKEN_ID, TONCOIN } from '../../../config';
import { resolveTokenWalletAddress } from './util/tonCore';
import { makeMockTransactionActivity } from '../../../../tests/mocks';
import { getTokenById, tokensPreload } from '../../common/tokens';
import { fetchActivitySlice } from './activities';
import { fetchActions } from './toncenter';

const WALLET_ADDRESS = 'UQB-anbTtZhmf-KztXAQVWyrlUBC04Ah60ao_ar9rthihczy';
const JETTON_WALLET_ADDRESS = 'EQAREREREREREREREREREREREREREREREREREREREREREeYT';

jest.mock('../../common/accounts', () => ({
  ...jest.requireActual('../../common/accounts'),
  fetchStoredWallet: jest.fn(() => Promise.resolve({ address: WALLET_ADDRESS })),
}));

jest.mock('./toncenter', () => ({
  ...jest.requireActual('./toncenter'),
  fetchActions: jest.fn(),
}));

jest.mock('./util/tonCore', () => ({
  ...jest.requireActual('./util/tonCore'),
  fetchTokenWalletAddress: jest.fn(),
  resolveTokenWalletAddress: jest.fn(),
}));

const mockFetchActions = jest.mocked(fetchActions);
const mockResolveTokenWalletAddress = jest.mocked(resolveTokenWalletAddress);

describe('fetchActivitySlice of a jetton the token cache lacks', () => {
  beforeAll(() => {
    // The stored tokens have loaded, and the backend catalog has not listed the staked jettons
    tokensPreload.resolve();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockResolveTokenWalletAddress.mockResolvedValue(JETTON_WALLET_ADDRESS);
  });

  it.each([
    ['staked TON', STAKED_TON_TOKEN_ID, 'EQCqC6EhRJ_tpWngKxL6dV0k6DSnRUrs9GSVkLbfdCqsj6TE'],
    ['staked MY', STAKED_MYCOIN_TOKEN_ID, 'EQCbZVsfwQY_1eW8W6Uv60eWwoFYGOXXkkphdBFIk5Uizy7l'],
  ])('loads the %s history from its jetton wallet', async (_, tokenId, jettonAddress) => {
    expect(getTokenById(tokenId)).toBeUndefined();
    const stakedActivity = makeMockTransactionActivity({ tokenId, timestamp: 1_765_000_000_000 });
    const toncoinActivity = makeMockTransactionActivity({ tokenId: TONCOIN.tokenId, timestamp: 1_764_000_000_000 });
    mockFetchActions.mockResolvedValue([stakedActivity, toncoinActivity]);

    const activities = await fetchActivitySlice({ accountId: '0-mainnet', tokenId, limit: 100 });

    expect(activities).toEqual([stakedActivity]);
    expect(mockResolveTokenWalletAddress).toHaveBeenCalledWith('mainnet', WALLET_ADDRESS, jettonAddress);
    expect(mockFetchActions).toHaveBeenCalledWith(expect.objectContaining({
      network: 'mainnet',
      filter: { address: JETTON_WALLET_ADDRESS },
      walletAddress: WALLET_ADDRESS,
      limit: 100,
    }));
  });

  it('rejects a token id that does not name a jetton the way token ids do, without asking Toncenter', async () => {
    await expect(fetchActivitySlice({
      accountId: '0-mainnet',
      tokenId: `ton:0:${'ab'.repeat(32)}`,
    })).rejects.toThrow();

    expect(mockResolveTokenWalletAddress).not.toHaveBeenCalled();
    expect(mockFetchActions).not.toHaveBeenCalled();
  });
});
