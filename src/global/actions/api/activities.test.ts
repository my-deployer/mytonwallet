import './activities';

import type { ApiSwapActivity, ApiTransactionActivity } from '../../../api/types';
import type { GlobalState } from '../../types';

import { makeRouteHopRow, makeRouteRow, makeSwapRoute } from '../../../../tests/helpers/swapRouteFixtures';
import { callApi } from '../../../api';
import { addActionHandler, getGlobal, setGlobal } from '../../index';
import { INITIAL_STATE } from '../../initialState';
import { addInitialAccountActivities } from '../../reducers';

jest.mock('../../index', () => ({
  addActionHandler: jest.fn(),
  getActions: jest.fn(() => ({})),
  getGlobal: jest.fn(),
  setGlobal: jest.fn(),
}));

jest.mock('../../../api', () => ({
  callApi: jest.fn(),
}));

type ActionHandler = (global: GlobalState, actions: AnyLiteral, payload?: AnyLiteral) => Promise<void>;

const ID = 'swap-1';
const RETRY_DELAY = 5000;

const handler = (addActionHandler as jest.Mock).mock.calls
  .find(([name]) => name === 'fetchActivityDetails')![1] as ActionHandler;

const WAITING = {
  id: ID,
  kind: 'swap',
  from: 'solana:Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  to: 'ton:EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs',
  cex: { payinAddress: 'payin' },
  hashes: ['signature'],
  transactionIds: {},
  networkFee: '0.005',
  shouldLoadDetails: true,
} as unknown as ApiSwapActivity;

const READ = {
  ...WAITING,
  networkFee: '0.503762',
  extra: { isGasless: true },
  shouldLoadDetails: undefined,
} as ApiSwapActivity;

let global: GlobalState;

function makeGlobal(currentActivityId?: string) {
  return {
    currentAccountId: 'acc',
    auth: {},
    accounts: { byId: { acc: { title: 'Test', type: 'mnemonic', byChain: {} } } },
    byAccountId: { acc: { currentActivityId, activities: { byId: { [ID]: WAITING } } } },
  } as unknown as GlobalState;
}

function getStoredActivity() {
  return global.byAccountId.acc.activities!.byId[ID] as ApiSwapActivity;
}

describe('fetchActivityDetails', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    (callApi as jest.Mock).mockReset();
    (getGlobal as jest.Mock).mockImplementation(() => global);
    (setGlobal as jest.Mock).mockImplementation((newGlobal: GlobalState) => {
      global = newGlobal;
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('asks again while the open activity still waits for its details', async () => {
    global = makeGlobal(ID);
    (callApi as jest.Mock).mockResolvedValueOnce(WAITING).mockResolvedValueOnce(READ);

    const loading = handler(global, {}, { id: ID });
    await jest.advanceTimersByTimeAsync(RETRY_DELAY);
    await loading;

    expect(callApi).toHaveBeenCalledTimes(2);
    expect(getStoredActivity()).toMatchObject({ networkFee: '0.503762', extra: { isGasless: true } });
    expect(getStoredActivity().shouldLoadDetails).toBeUndefined();
  });

  it('stops asking once the activity is closed', async () => {
    global = makeGlobal(ID);
    (callApi as jest.Mock).mockResolvedValue(WAITING);

    const loading = handler(global, {}, { id: ID });
    await jest.advanceTimersByTimeAsync(0);
    global = makeGlobal();
    await jest.advanceTimersByTimeAsync(RETRY_DELAY);
    await loading;

    expect(callApi).toHaveBeenCalledTimes(1);
  });

  it('gives up after a bounded number of attempts', async () => {
    global = makeGlobal(ID);
    (callApi as jest.Mock).mockResolvedValue(WAITING);

    const loading = handler(global, {}, { id: ID });
    await jest.advanceTimersByTimeAsync(RETRY_DELAY * 20);
    await loading;

    expect(callApi).toHaveBeenCalledTimes(6);
    expect(getStoredActivity().shouldLoadDetails).toBe(true);
  });

  it('does not start a second loading of the same activity', async () => {
    global = makeGlobal(ID);
    (callApi as jest.Mock).mockResolvedValue(WAITING);

    const first = handler(global, {}, { id: ID });
    const second = handler(global, {}, { id: ID });
    await jest.advanceTimersByTimeAsync(0);
    global = makeGlobal();
    await jest.advanceTimersByTimeAsync(RETRY_DELAY);
    await Promise.all([first, second]);

    expect(callApi).toHaveBeenCalledTimes(1);
  });
});

describe('fetchActivityDetails of a swap of a route', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    (callApi as jest.Mock).mockReset();
    (getGlobal as jest.Mock).mockImplementation(() => global);
    (setGlobal as jest.Mock).mockImplementation((newGlobal: GlobalState) => {
      global = newGlobal;
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function hold(currentActivityId: string, ...swaps: ApiSwapActivity[]) {
    global = makeGlobal(currentActivityId);
    global.byAccountId.acc.activities = { byId: Object.fromEntries(swaps.map((swap) => [swap.id, swap])) };
  }

  const getStored = (id: string) => global.byAccountId.acc.activities!.byId[id] as ApiSwapActivity;

  // The details of a route that stops under the user stay at the hop
  it.each(['running', 'stopped'] as const)('asks again for a hop while its %s route is open', async (state) => {
    const hop = makeRouteHopRow({ cex: undefined, shouldLoadDetails: true });
    hold('101::backend-swap', makeRouteRow({ route: makeSwapRoute({ state }) }), hop);
    (callApi as jest.Mock).mockResolvedValueOnce(hop)
      .mockResolvedValueOnce({ ...hop, networkFee: '0.07', shouldLoadDetails: undefined });

    const loading = handler(global, {}, { id: hop.id });
    await jest.advanceTimersByTimeAsync(RETRY_DELAY);
    await loading;

    expect(getStored(hop.id)).toMatchObject({ networkFee: '0.07', shouldHide: true });
  });

  describe('that moves on while they are read', () => {
    const row = makeRouteRow({ status: 'pendingTrusted', shouldLoadDetails: true });
    const hop = makeRouteHopRow({ cex: undefined, shouldLoadDetails: true });
    const settled = {
      status: 'completed' as const,
      toAmount: '20.2',
      extra: { reconciliation: {
        sourceActionIds: [row.id, 'leg'], hiddenSourceActionIds: ['leg'], reason: 'ton-aggregated-swap' as const,
      } },
    };

    /** Asks for the details of both swaps, and has the store move on to `next` before they come */
    async function loadDetails(...next: ApiSwapActivity[]) {
      hold(row.id, row, hop);
      // The answer comes seconds later from the worker, a copy of the row that was sent
      (callApi as jest.Mock).mockImplementation((_method: string, _accountId: string, activity: ApiSwapActivity) => (
        new Promise((resolve) => {
          const answer = { ...JSON.parse(JSON.stringify(activity)), networkFee: '0.07', shouldLoadDetails: undefined };
          setTimeout(() => resolve(answer), 1000);
        })
      ));

      const loading = Promise.all([handler(global, {}, { id: row.id }), handler(global, {}, { id: hop.id })]);
      await jest.advanceTimersByTimeAsync(0);
      hold(row.id, ...next);
      await jest.advanceTimersByTimeAsync(1000);
      await loading;
    }

    it('writes nothing back of what was known of the route when they were asked for', async () => {
      const stopped = makeSwapRoute({ revision: 6, state: 'stopped' });
      await loadDetails(
        { ...row, ...settled, route: stopped }, { ...hop, routeSwapId: undefined, shouldHide: undefined },
      );

      expect(getStored(row.id)).toMatchObject({ ...settled, networkFee: '0.07', route: stopped });
      expect(getStored(hop.id).networkFee).toBe('0.07');
      expect(getStored(hop.id).routeSwapId).toBeUndefined();
      expect(getStored(hop.id).shouldHide).toBeUndefined();
    });

    it('gives the loaded fee to a swap that settled meanwhile, its route as it was', async () => {
      await loadDetails({ ...row, ...settled }, hop);

      expect(getStored(row.id)).toMatchObject({ ...settled, networkFee: '0.07', route: { revision: 5 } });
      expect(getStored(row.id).shouldLoadDetails).toBeUndefined();
    });
  });
});

describe('fetchPastActivities', () => {
  const PAGE_SIZE = 50;

  const fetchPastActivities = (addActionHandler as jest.Mock).mock.calls
    .find(([name]) => name === 'fetchPastActivities')![1] as ActionHandler;

  function makeTransfer(id: string, timestamp: number): ApiTransactionActivity {
    return {
      kind: 'transaction', id, timestamp, amount: 1n, fee: 0n, fromAddress: 'sender', toAddress: 'wallet',
      normalizedAddress: 'sender', tokenId: 'ton:native', isIncoming: true, status: 'completed',
    };
  }

  function makeGlobalWithHistory(activities: ApiTransactionActivity[]) {
    return {
      ...INITIAL_STATE,
      currentAccountId: 'acc',
      accounts: { byId: { acc: { title: 'Test', type: 'mnemonic', byChain: { ton: { address: 'EQ-wallet' } } } } },
      byAccountId: {
        acc: {
          activities: {
            byId: Object.fromEntries(activities.map((activity) => [activity.id, activity])),
            idsMain: activities.map(({ id }) => id),
          },
        },
      },
    } as unknown as GlobalState;
  }

  beforeEach(() => {
    jest.useFakeTimers();
    (callApi as jest.Mock).mockReset();
    (getGlobal as jest.Mock).mockImplementation(() => global);
    (setGlobal as jest.Mock).mockImplementation((newGlobal: GlobalState) => {
      global = newGlobal;
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('reads on from the history a snapshot left, when it dropped the history the page was asked below', async () => {
    global = makeGlobalWithHistory([makeTransfer('old-500', 500), makeTransfer('old-480', 480)]);
    let resolvePage!: (page: { activities: ApiTransactionActivity[]; hasMore: boolean }) => void;
    (callApi as jest.Mock)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolvePage = resolve;
      }))
      .mockResolvedValueOnce({ activities: [makeTransfer('new-970', 970)], hasMore: false });

    void fetchPastActivities(global, {}, { accountId: 'acc' });
    await jest.advanceTimersByTimeAsync(0);
    // More came while the app was away than the snapshot holds, so it shares nothing with the held history
    global = addInitialAccountActivities(
      global,
      'acc',
      [makeTransfer('new-1000', 1000), makeTransfer('new-980', 980)],
      true,
    );
    resolvePage({ activities: [makeTransfer('old-470', 470)], hasMore: false });
    await jest.advanceTimersByTimeAsync(0);

    expect(callApi).toHaveBeenNthCalledWith(1, 'fetchPastActivities', 'acc', PAGE_SIZE, undefined, 480);
    expect(callApi).toHaveBeenNthCalledWith(2, 'fetchPastActivities', 'acc', PAGE_SIZE, undefined, 980);
    expect(global.byAccountId.acc.activities!.idsMain).toEqual(['new-1000', 'new-980', 'new-970']);
  });
});
