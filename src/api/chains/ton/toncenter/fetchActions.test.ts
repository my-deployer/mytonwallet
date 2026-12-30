import { fetchActions } from './actions';
import { callToncenterV3 } from './other';

jest.mock('./other', () => ({ ...jest.requireActual('./other'), callToncenterV3: jest.fn() }));
jest.mock('../../../common/addresses', () => ({
  ...jest.requireActual('../../../common/addresses'),
  getNftSuperCollectionsByCollectionAddress: jest.fn(() => Promise.resolve({})),
}));

it.each([
  [{ address: 'wallet', traceId: 'trace' }, { account: 'wallet', trace_id: 'trace' }],
  [{ address: 'wallet' }, { account: 'wallet', trace_id: undefined }],
  [{ actionId: 'action' }, { action_id: 'action', trace_id: undefined }],
])('asks Toncenter for the actions of %j', async (filter, expectedRequest) => {
  jest.mocked(callToncenterV3).mockResolvedValue({ actions: [], address_book: {} });
  await fetchActions({ network: 'mainnet', filter, walletAddress: 'wallet', limit: 10 });

  expect(callToncenterV3).toHaveBeenLastCalledWith(
    'mainnet', '/actions', expect.objectContaining(expectedRequest), undefined,
  );
});
