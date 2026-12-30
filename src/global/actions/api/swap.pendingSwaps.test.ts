import './swap';

import type { ApiActivity } from '../../../api/types';
import type { GlobalState } from '../../types';

import { makeRouteHopRow, makeRouteRow, makeSwapRoute } from '../../../../tests/helpers/swapRouteFixtures';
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
const fetchSwapRouteHops = (addActionHandler as jest.Mock).mock.calls
  .find(([name]) => name === 'fetchSwapRouteHops')![1] as Handler;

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

describe('a swap route', () => {
  const getActivities = () => currentGlobal.byAccountId[ACCOUNT_ID].activities!;
  const answerWith = (upsert: ApiActivity[], replacedIds: Record<string, string> = {}) => {
    jest.mocked(callApi).mockResolvedValue({
      patch: { accountId: ACCOUNT_ID, upsert, removeIds: Object.keys(replacedIds), replacedIds },
    } as never);
  };

  it('goes on from its local row to the one of the backend, also in the open details', async () => {
    const local = makeRouteRow({ id: '101::local', route: makeSwapRoute({ revision: 0 }) });
    setActivities([local]);
    currentGlobal.byAccountId[ACCOUNT_ID].currentActivityId = local.id;
    answerWith([makeRouteRow()], { [local.id]: '101::backend-swap' });

    await updatePendingSwaps(currentGlobal, {});

    expect(getActivities().idsMain).toEqual(['101::backend-swap']);
    expect(currentGlobal.byAccountId[ACCOUNT_ID].currentActivityId).toBe('101::backend-swap');
  });

  it('reads the swaps of the hops the store does not hold, for the details of the route, and lists none', async () => {
    setActivities([makeRouteRow()]);
    answerWith([makeRouteHopRow()]);

    await fetchSwapRouteHops(currentGlobal, {}, { id: '101::backend-swap' });
    await fetchSwapRouteHops(currentGlobal, {}, { id: '101::backend-swap' });

    // The third hop has no swap yet, and the second one is asked for once
    expect(callApi).toHaveBeenCalledTimes(1);
    expect(callApi).toHaveBeenCalledWith(
      'fetchSwaps', ACCOUNT_ID, [{ id: '102', chain: 'ton' }], [makeRouteRow()], { forceProviderRefresh: undefined },
    );
    expect(getActivities().byId['102::backend-swap']).toMatchObject({ shouldHide: true });
    expect(getActivities().idsMain).toEqual(['101::backend-swap']);
  });

  it('is read by every address of a wallet that has no TON one, as its history is', async () => {
    setActivities([makeRouteRow()]);
    currentGlobal.accounts!.byId[ACCOUNT_ID].byChain = { solana: { address: 'So1ana' } } as never;
    answerWith([]);

    await updatePendingSwaps(currentGlobal, {});

    // No chain is named, so the SDK asks by each address the wallet has
    expect(jest.mocked(callApi).mock.calls[0][2]).toEqual([{ id: '101' }, { id: '102' }]);
  });

  it('reads the swap it stopped at as soon as a poll tells of the stop, as nothing follows it after', async () => {
    const [firstHop, secondHop, thirdHop] = makeSwapRoute().hops;
    const hops = [firstHop, { ...secondHop, state: 'ready' as const, swapId: undefined }, thirdHop];
    setActivities([makeRouteRow({ route: makeSwapRoute({ hops }) })]);
    // The second swap was made and failed between two polls
    const stopped = makeRouteRow({ route: makeSwapRoute({ revision: 7, state: 'stopped' }) });
    const failedHop = makeRouteHopRow({ status: 'failed', routeSwapId: undefined, shouldHide: undefined });
    const answer = (upsert: ApiActivity[]) => (
      { patch: { accountId: ACCOUNT_ID, upsert, removeIds: [], replacedIds: {} } } as never
    );
    jest.mocked(callApi).mockResolvedValueOnce(answer([stopped])).mockResolvedValueOnce(answer([failedHop]));

    await updatePendingSwaps(currentGlobal, {});
    await updatePendingSwaps(currentGlobal, {});

    expect(jest.mocked(callApi).mock.calls.map(([, , items]) => items)).toEqual([
      [{ id: '101', chain: 'ton' }], [{ id: '102', chain: 'ton' }],
    ]);
    expect(getActivities().idsMain).toEqual([failedHop.id, stopped.id]);
  });

  it('reads the swap it stopped at, which the store may never have seen, and lists it', async () => {
    const row = makeRouteRow({ route: makeSwapRoute({ state: 'stopped' }) });
    const failedHop = makeRouteHopRow({ status: 'failed', routeSwapId: undefined, shouldHide: undefined });
    setActivities([row]);
    answerWith([failedHop]);

    await fetchSwapRouteHops(currentGlobal, {}, { id: row.id });

    expect(getActivities().idsMain).toEqual([failedHop.id, row.id]);
  });
});
