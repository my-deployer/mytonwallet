import type { ApiAccountAny, ApiUpdate, OnApiUpdate } from '../types';

import { makeMockTransactionActivity } from '../../../tests/mocks';
import { receivedActivities, sentActivities } from '../common/activities/activityEvents';
import { destroyPolling, initPolling, setActivePollingAccount } from './polling';
import { createLocalTransactions, initTransfer } from './transfer';

const mockSetupActivePolling = jest.fn((_accountId: string, _account: ApiAccountAny, _onUpdate: OnApiUpdate) => (
  jest.fn()
));

jest.mock('../../config', () => ({
  ...jest.requireActual('../../config'), NO_EXTRA_FEATURES: true,
}));
jest.mock('../chains', () => ({
  __esModule: true,
  default: {
    ton: {
      setupActivePolling: (...args: Parameters<typeof mockSetupActivePolling>) => mockSetupActivePolling(...args),
      setupInactivePolling: jest.fn(() => jest.fn()),
      normalizeAddress: (address: string) => address,
    },
  },
}));
jest.mock('../common/addresses', () => ({
  ...jest.requireActual('../common/addresses'), tryUpdateKnownAddresses: jest.fn(),
}));
jest.mock('../common/backend', () => ({ callBackendGet: jest.fn(), callBackendPost: jest.fn() }));
jest.mock('../common/polling/utils', () => ({ pollingLoop: () => ({ poll: jest.fn(), stop: jest.fn() }) }));
jest.mock('../common/tokens', () => ({
  fetchNonBackendTokenDetails: jest.fn().mockResolvedValue([]), loadTokensCache: jest.fn(),
  pauseTokenUpdates: jest.fn(), resumeTokenUpdates: jest.fn(), sendUpdateTokens: jest.fn(),
  tokensPreload: { promise: Promise.resolve() }, updateTokens: jest.fn(), updateTokensFromBackend: jest.fn(),
}));
jest.mock('../storages', () => ({
  storage: {
    getItem: (key: string) => Promise.resolve(key === 'accounts' ? {
      '0-mainnet': { type: 'mnemonic', byChain: { ton: { address: 'EQwallet' } } },
    } : undefined),
  },
}));
jest.mock('../transport', () => ({
  ...jest.requireActual('../transport'), isBackendTransportEnabled: () => false, disconnectBackendTransport: jest.fn(),
}));
jest.mock('./preload', () => ({ resolveDataPreloadPromise: jest.fn() }));

const ACCOUNT_ID = '0-mainnet';
const ACTIVITY = makeMockTransactionActivity({ tokenId: 'ton:native', timestamp: 1 });
const onReceived = jest.fn();
const onSent = jest.fn();

receivedActivities.addCallback(onReceived);
sentActivities.addCallback(onSent);

beforeEach(async () => {
  jest.clearAllMocks();
  initPolling(jest.fn());
  initTransfer(jest.fn());
  await setActivePollingAccount(ACCOUNT_ID, {});
});

afterEach(() => destroyPolling());

it('tells of the transactions the app sends', () => {
  const activities = createLocalTransactions(ACCOUNT_ID, 'ton', [{
    id: 'hash', externalMsgHashNorm: 'hash', tokenId: 'ton:native', amount: 1n, fee: 1n,
    fromAddress: 'EQwallet', toAddress: 'EQrecipient',
  }]);

  expect(onSent.mock.calls).toEqual([[ACCOUNT_ID, activities]]);
  expect(onReceived).not.toHaveBeenCalled();
});

it.each<[string, ApiUpdate]>([
  ['live', { type: 'newActivities', accountId: ACCOUNT_ID, chain: 'ton', activities: [ACTIVITY] }],
  ['with the history of the chain', {
    type: 'initialActivities', accountId: ACCOUNT_ID, chain: 'ton', mainActivities: [ACTIVITY], byTokenId: {},
  }],
  ['with the history of the account', {
    type: 'initialAccountActivities', accountId: ACCOUNT_ID, activities: [ACTIVITY], hasMore: false,
  }],
  ['of an account that is not open', {
    type: 'newActivities', accountId: '1-mainnet', chain: 'ton', activities: [ACTIVITY],
  }],
])('tells of the activities a chain brings %s', (_, update) => {
  const [, , onUpdate] = mockSetupActivePolling.mock.calls[0];
  onUpdate(update);

  expect(onReceived.mock.calls).toEqual([['accountId' in update && update.accountId, [ACTIVITY]]]);
  expect(onSent).not.toHaveBeenCalled();
});
