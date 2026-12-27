import './swap';

import type { ApiActivity } from '../../../api/types';
import type { GlobalState } from '../../types';

import { callApi } from '../../../api';
import { addActionHandler, getGlobal, setGlobal } from '../../index';
import { INITIAL_STATE } from '../../initialState';

jest.mock('../../index', () => ({
  addActionHandler: jest.fn(),
  getGlobal: jest.fn(),
  getPromiseActions: jest.fn(),
  setGlobal: jest.fn(),
}));

jest.mock('../../../api', () => ({
  callApi: jest.fn(),
  callApiWithThrow: jest.fn(),
}));

jest.mock('../../cache', () => ({ persistCache: jest.fn() }));

type Handler = (global: GlobalState, actions: AnyLiteral, payload?: AnyLiteral) => Promise<void>;

const ACCOUNT_ID = '0-mainnet';
const updatePendingSwaps = (addActionHandler as jest.Mock).mock.calls
  .find(([name]) => name === 'updatePendingSwaps')![1] as Handler;

let currentGlobal: GlobalState;

function transfer(status: 'pending' | 'completed'): ApiActivity {
  return {
    kind: 'transaction',
    id: `deposit-${status}`,
    timestamp: 1,
    amount: -5n,
    fee: 0n,
    tokenId: 'toncoin',
    fromAddress: 'UQ-from',
    toAddress: 'vault',
    normalizedAddress: 'vault',
    isIncoming: false,
    status: 'completed',
    type: 'perps_deposit',
    extra: { perpsDeposit: { swapId: `swap-${status}`, depositAddress: 'vault', status } },
  } as ApiActivity;
}

function setActivities(activities: ApiActivity[]) {
  currentGlobal = {
    ...INITIAL_STATE,
    currentAccountId: ACCOUNT_ID,
    accounts: {
      byId: {
        [ACCOUNT_ID]: {
          type: 'mnemonic', title: 'Wallet',
          byChain: { ton: { address: 'UQ-from' }, arbitrum: { address: '0xfutures' } },
        },
      },
    },
    byAccountId: {
      [ACCOUNT_ID]: {
        activities: {
          byId: Object.fromEntries(activities.map((activity) => [activity.id, activity])),
          idsMain: activities.map(({ id }) => id),
        },
      },
    },
  } as unknown as GlobalState;
}

beforeEach(() => {
  jest.mocked(callApi).mockReset();
  jest.mocked(getGlobal).mockImplementation(() => currentGlobal);
  jest.mocked(setGlobal).mockImplementation((global) => {
    currentGlobal = global;
  });
});

test('asks the SDK nothing for an account with a Futures wallet and nothing to follow', async () => {
  setActivities([transfer('completed')]);

  await updatePendingSwaps(currentGlobal, {});

  expect(callApi).not.toHaveBeenCalled();
});

test('follows a standalone Futures deposit until 1Click settles it', async () => {
  setActivities([transfer('completed'), transfer('pending')]);

  await updatePendingSwaps(currentGlobal, {});

  expect(callApi).toHaveBeenCalledWith(
    'fetchSwaps', ACCOUNT_ID, [], [transfer('completed'), transfer('pending')], { forceProviderRefresh: undefined },
  );
});
