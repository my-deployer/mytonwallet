import type { ApiActivity, ApiSwapActivity, ApiTransactionActivity } from '../types';

import { makeRouteHopRow, makeRouteRow, ROUTE_STARTED_AT } from '../../../tests/helpers/swapRouteFixtures';
import { reconcileActivityUpdate } from '../methods/activityUpdates';
import { setIsBackendTransportEnabled } from '../transport/config';
import { fetchActivitySliceViaDataSource } from '../transport/dispatch';
import { applyActivitiesPush, applyActivitySidecars } from '../transport/sidecar';
import { fetchStoredAccount } from './accounts';
import { callBackendPost } from './backend';
import { swapReplaceActivities } from './swap';

jest.mock('../../config', () => ({ ...jest.requireActual('../../config'), IS_AIR_APP: true }));
jest.mock('./accounts', () => ({ ...jest.requireActual('./accounts'), fetchStoredAccount: jest.fn() }));
jest.mock('./backend', () => ({ ...jest.requireActual('./backend'), callBackendPost: jest.fn() }));
jest.mock('./cache', () => ({
  ...jest.requireActual('./cache'),
  getBackendConfigCache: () => Promise.resolve({ swapVersion: 2 }),
}));

const mockFetchActivitySlice = jest.fn();
jest.mock('../transport/BackendTransportSdk', () => ({
  getBackendTransportSdk: () => ({ fetchActivitySlice: mockFetchActivitySlice }),
}));

const ACCOUNT_ID = '0-mainnet';
const HOUR = 60 * 60 * 1000;

/** What the app is given of a swap row, a row that says nothing of a route left out */
const summarize = (activities: AnyLiteral[]) => activities.map(({ id, shouldHide, route, routeSwapId }) => [
  id, Boolean(shouldHide), route, routeSwapId,
]);
const getIds = (activities: readonly ApiActivity[]) => activities.map(({ id }) => id);

function makeTransfer(id: string, timestamp: number, fields: Partial<ApiTransactionActivity> = {}) {
  return {
    id, timestamp, kind: 'transaction', status: 'completed', tokenId: 'ton:native', amount: 1n, fee: 0n,
    isIncoming: true, fromAddress: 'EQsender', toAddress: 'EQwallet', normalizedAddress: 'EQsender', ...fields,
  } satisfies ApiTransactionActivity;
}

const HOPS_AS_SEPARATE_SWAPS = [
  ['102::backend-swap', false, undefined, undefined], ['101::backend-swap', false, undefined, undefined],
];

describe('a swap route in iOS and Android, which do not know one', () => {
  const hop = makeRouteHopRow();
  const route = makeRouteRow();

  it('is given as the separate swaps of its hops by the transport', () => {
    const { activities } = applyActivitySidecars({ activities: [hop, route], hasMore: false });

    expect(summarize(activities)).toEqual(HOPS_AS_SEPARATE_SWAPS);
  });

  it('leaves hidden what is hidden for another reason', () => {
    const reconciliation = {
      sourceActionIds: [], hiddenSourceActionIds: [], reason: 'ton-partial-failure-deaggregated' as const,
    };
    const { activities } = applyActivitySidecars({
      activities: [{ ...hop, isReplaced: true }, { ...hop, extra: { reconciliation } }],
      hasMore: false,
    });

    expect(activities.map(({ shouldHide }) => shouldHide)).toEqual([true, true]);
  });

  describe('has its first swap in the pages of the transport', () => {
    // The last hop was signed hours after the first one, and the page starts between them
    const lateHop = { ...hop, timestamp: ROUTE_STARTED_AT + 5 * HOUR };
    const newest = makeTransfer('newest', ROUTE_STARTED_AT + 6 * HOUR);
    const oldest = makeTransfer('oldest', ROUTE_STARTED_AT + 4 * HOUR);

    beforeEach(() => setIsBackendTransportEnabled(true));

    afterEach(() => setIsBackendTransportEnabled(false));

    it('not with a later one from before the page, as the next page is asked for from the last row', () => {
      const olderRoute = makeRouteRow({ id: '51::backend-swap', timestamp: ROUTE_STARTED_AT - HOUR });

      const page = applyActivitySidecars({ activities: [newest, lateHop, oldest, route, olderRoute], hasMore: true });

      expect(getIds(page.activities)).toEqual(['newest', '102::backend-swap', 'oldest']);
    });

    it('on a page that holds nothing but such swaps, where no later one brought any of them', () => {
      const olderRoute = makeRouteRow({ id: '51::backend-swap', timestamp: ROUTE_STARTED_AT - HOUR });

      const page = applyActivitySidecars({ activities: [route, olderRoute], hasMore: true });

      expect(getIds(page.activities)).toEqual(['101::backend-swap', '51::backend-swap']);
    });

    it('on the last page, after which no other brings it', () => {
      const page = applyActivitySidecars({ activities: [newest, lateHop, oldest, route], hasMore: false });

      expect(getIds(page.activities)).toEqual(['newest', '102::backend-swap', 'oldest', '101::backend-swap']);
    });

    it('where its own time or its own action on the chain puts it', () => {
      const inPage = { ...route, timestamp: oldest.timestamp };
      const withAction = makeRouteRow({
        id: '51::backend-swap',
        extra: { reconciliation: {
          operationId: 'swap:51', sourceActionIds: ['51::backend-swap', 'newest'], hiddenSourceActionIds: ['newest'],
          reason: 'ton-aggregated-swap',
        } },
      });

      const page = applyActivitySidecars({ activities: [newest, oldest, inPage, withAction], hasMore: true });

      expect(getIds(page.activities)).toEqual(['newest', 'oldest', '101::backend-swap', '51::backend-swap']);
    });

    it('on no page it would leave empty before the history ends, which the apps take for the end', async () => {
      const older = makeTransfer('older', ROUTE_STARTED_AT - HOUR);
      mockFetchActivitySlice.mockReset();
      // The route is under way and has not reached PUMP, whose page it is on all the same
      mockFetchActivitySlice
        .mockResolvedValueOnce({ activities: [route], hasMore: true })
        .mockResolvedValueOnce({ activities: [older], hasMore: false });

      const page = await fetchActivitySliceViaDataSource(
        { accountId: ACCOUNT_ID, tokenId: 'solana:pump' }, ['ton'], jest.fn(),
      );

      expect(mockFetchActivitySlice.mock.calls.map(([{ toTimestamp }]) => toTimestamp)).toEqual([
        undefined, ROUTE_STARTED_AT,
      ]);
      expect(page).toMatchObject({ activities: [{ id: 'older' }], hasMore: false });
    });

    it('of the two tokens it swaps alone', async () => {
      const lastHop = makeRouteHopRow({ id: '103::backend-swap', from: 'solana:native', to: 'solana:pump' });
      const readPage = async (tokenId: string, ...activities: ApiActivity[]) => {
        mockFetchActivitySlice.mockResolvedValue({ activities, hasMore: false });
        const page = await fetchActivitySliceViaDataSource({ accountId: ACCOUNT_ID, tokenId }, ['ton'], jest.fn());
        return getIds(page.activities);
      };

      expect(await readPage('solana:pump', lastHop, route)).toEqual(['103::backend-swap']);
      expect(await readPage('solana:native', lastHop, hop, route)).toEqual(['103::backend-swap', '102::backend-swap']);
      expect(await readPage('ton:native', hop, route)).toEqual(['102::backend-swap', '101::backend-swap']);
    });
  });

  describe('has a first swap that nothing but the route tells to have been sent', () => {
    const unsent = makeRouteRow({ status: 'expired', hashes: [] });
    const action = makeTransfer('trace', ROUTE_STARTED_AT);

    it('and is given none, neither while the swap waits for its hash nor once it expired', async () => {
      for (const status of ['pendingTrusted', 'expired'] as const) {
        const row = { ...unsent, status };
        const onUpdate = jest.fn();
        await applyActivitiesPush(
          { type: 'newActivities', accountId: ACCOUNT_ID, activities: [action, row] }, onUpdate, () => false,
        );

        expect(getIds(applyActivitySidecars({ activities: [action, row], hasMore: false }).activities))
          .toEqual(['trace']);
        expect(getIds(onUpdate.mock.calls[0][0].activities)).toEqual(['trace']);
      }
    });

    it('unless the swap failed or has a hash', () => {
      const failed = { ...unsent, status: 'failed' as const };
      const sent = { ...unsent, id: '51::backend-swap', msgHash: 'hop-1-hash' };

      expect(getIds(applyActivitySidecars({ activities: [failed, sent], hasMore: false }).activities))
        .toEqual(['101::backend-swap', '51::backend-swap']);
    });
  });

  describe('without the transport', () => {
    const toItem = ({ id, kind, shouldHide, ...row }: ApiSwapActivity) => ({ ...row, id: id.split(':')[0] });
    const readPage = (tokenId: string) => swapReplaceActivities(ACCOUNT_ID, [
      { ...route, id: 'newest', route: undefined, hashes: [], timestamp: hop.timestamp },
      { ...route, id: 'oldest', route: undefined, hashes: [] },
    ], tokenId);
    const answerExchanges = (...rows: ApiSwapActivity[]) => {
      jest.mocked(callBackendPost).mockReset().mockImplementation((path) => (
        Promise.resolve(path === '/swap/history/EQ-history' ? [] : rows.map(toItem)) as never
      ));
    };
    const getSwapIds = (activities: readonly ApiActivity[]) => (
      getIds(activities).filter((id) => id.endsWith('backend-swap'))
    );

    beforeEach(() => {
      jest.mocked(fetchStoredAccount).mockResolvedValue({
        byChain: { ton: { address: 'EQ-history' }, solana: { address: 'solana-wallet' } },
      } as never);
      answerExchanges(hop, route);
    });

    it('is given as the separate swaps of its hops as well', async () => {
      const page = await readPage('ton:native');

      expect(summarize(page.filter(({ id }) => id.endsWith('backend-swap')))).toEqual(HOPS_AS_SEPARATE_SWAPS);
    });

    it('has its first swap on the pages of the two tokens that one swaps alone', async () => {
      expect(getSwapIds(await readPage('solana:native'))).toEqual(['102::backend-swap']);
    });

    it('has no first swap that expired with nothing but the route to tell that it was sent', async () => {
      const unsent = makeRouteRow({ status: 'expired', hashes: [] });

      answerExchanges(hop, unsent);
      expect(getSwapIds(await readPage('ton:native'))).toEqual(['102::backend-swap']);

      // The swap that waits for its hash is in the history like any other
      answerExchanges(hop, { ...unsent, status: 'pending' });
      expect(getSwapIds(await readPage('ton:native'))).toEqual(HOPS_AS_SEPARATE_SWAPS.map(([id]) => id));
    });

    it('has a swap looked up by the hash of its transaction come alone', async () => {
      const pending = makeTransfer('hop-2-hash', hop.timestamp, { isIncoming: false, status: 'pending' });

      const { patch } = await reconcileActivityUpdate(ACCOUNT_ID, [], [], [pending]);

      expect(getSwapIds(patch.upsert)).toEqual(['102::backend-swap']);
    });

    it('is not asked for where the other swaps of the chain are not', async () => {
      await readPage('solana:pump');

      const paths = jest.mocked(callBackendPost).mock.calls.map(([path]) => path);
      expect(paths).not.toContain('/swap/history/EQ-history');
    });
  });
});
