import type { FallbackPollingOptions } from '../../../common/polling/fallbackPollingScheduler';
import type { DefaultActivitiesUpdate, WalletWatcher } from '../../../common/websocket/abstractWsClient';
import type { ApiActivity } from '../../../types';
import type { SocketFinality, Trace } from './types';

import { makeMockTransactionActivity } from '../../../../../tests/mocks';
import { fetchActions, fetchPendingActions } from './actions';
import { ActivityStream } from './activityStream';
import { getToncenterSocket } from './socket';
import { fetchTrace } from './traces';

jest.mock('./actions', () => ({ fetchActions: jest.fn(), fetchPendingActions: jest.fn() }));
jest.mock('./socket', () => ({ getToncenterSocket: jest.fn() }));
jest.mock('./traces', () => ({ fetchTrace: jest.fn() }));
// The real throttler coalesces socket updates over 250 ms; that delay has its own test and only adds noise here.
jest.mock('./throttleSocketActions', () => ({
  throttleToncenterSocketActions: (_delayMs: number, onUpdates: (updates: DefaultActivitiesUpdate[]) => void) => {
    return (update: DefaultActivitiesUpdate) => onUpdates([update]);
  },
}));

const ADDRESS = 'UQAcAoZUYbLuiFhSbnJUlIfHiuOsuiIYbeYFVSaYCfmjYUnw';
const TIMESTAMP = 1_700_000_000_000;
const TRACE_HASH = 'trace-hash-1';
const MIN_POLL_DELAY = 1000;
const FORCED_POLLING_PERIOD = 60_000;

const OPTIONS: FallbackPollingOptions = {
  pollOnStart: true,
  minPollDelay: MIN_POLL_DELAY,
  pollingStartDelay: 3000,
  pollingPeriod: 3000,
  forcedPollingPeriod: FORCED_POLLING_PERIOD,
};

type SocketCallbacks = Parameters<ReturnType<typeof getToncenterSocket>['watchWallets']>[1];

describe('ActivityStream history restoration', () => {
  let callbacks: SocketCallbacks | undefined;
  let updates: { finalized: ApiActivity[]; pending: readonly ApiActivity[] }[];

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    updates = [];
    callbacks = undefined;
    const watcher: WalletWatcher = { isConnected: false, destroy: jest.fn() };
    jest.mocked(getToncenterSocket).mockReturnValue({
      watchWallets: (_wallets: unknown, _callbacks: SocketCallbacks) => {
        callbacks = _callbacks;
        return watcher;
      },
    } as unknown as ReturnType<typeof getToncenterSocket>);
    jest.mocked(fetchPendingActions).mockResolvedValue([]);
    jest.mocked(fetchActions).mockResolvedValue([]);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function createStream() {
    const stream = new ActivityStream('mainnet', ADDRESS, TIMESTAMP, OPTIONS);
    stream.onUpdate((finalized, pending) => {
      updates.push({ finalized, pending });
    });
    return stream;
  }

  function emit(finality: SocketFinality, activities: ApiActivity[]) {
    callbacks!.onNewActivities!({ address: ADDRESS, messageHashNormalized: TRACE_HASH, finality, activities });
  }

  /** Sends a trace through the socket the way Toncenter does: a pending version, then the finalized one */
  async function playTrace() {
    const shared = { externalMsgHashNorm: TRACE_HASH, timestamp: TIMESTAMP + 1000 };
    const pending = makeMockTransactionActivity({ ...shared, id: `${TRACE_HASH}:100-0`, status: 'pending' });
    const finalized = makeMockTransactionActivity({ ...shared, id: 'trace-id-1:100-0', status: 'completed' });

    emit('pending', [pending]);
    emit('finalized', [finalized]);
    await jest.advanceTimersByTimeAsync(0);

    return finalized;
  }

  function expectTraceSettled(finalized: ApiActivity) {
    expect(updates[updates.length - 1].pending).toEqual([]);
    expect(updates.flatMap((update) => update.finalized)).toEqual([finalized]);
  }

  it('prunes a pending activity when the socket subscribes after the initial poll answers', async () => {
    const stream = createStream();
    await jest.advanceTimersByTimeAsync(0);
    expect(fetchPendingActions).toHaveBeenCalledTimes(1);

    callbacks!.onConnect!();
    await jest.advanceTimersByTimeAsync(2 * MIN_POLL_DELAY);

    expectTraceSettled(await playTrace());

    stream.destroy();
  });

  it('prunes a pending activity when the socket subscribes while the initial poll is in flight', async () => {
    // The in-flight poll answers with data from before the subscription, so it must not be taken for the catch-up one.
    let resolvePoll: (activities: ApiActivity[]) => void;
    jest.mocked(fetchPendingActions).mockReturnValueOnce(new Promise((resolve) => {
      resolvePoll = resolve;
    }));

    const stream = createStream();
    callbacks!.onConnect!();
    resolvePoll!([]);
    await jest.advanceTimersByTimeAsync(2 * MIN_POLL_DELAY);

    expect(fetchPendingActions).toHaveBeenCalledTimes(2);
    expectTraceSettled(await playTrace());

    stream.destroy();
  });

  describe('a search for the transaction of a message', () => {
    const sent = makeMockTransactionActivity({
      id: 'sent', timestamp: TIMESTAMP + 500, externalMsgHashNorm: 'sent', status: 'completed',
    });
    const mockTrace = (trace?: Partial<Trace>) => jest.mocked(fetchTrace).mockResolvedValueOnce(
      { trace } as Awaited<ReturnType<typeof fetchTrace>>,
    );
    let stream: ActivityStream;

    beforeEach(async () => {
      stream = createStream();
      callbacks!.onConnect!();
      await jest.advanceTimersByTimeAsync(2 * MIN_POLL_DELAY);
      emit('pending', [
        makeMockTransactionActivity({ id: 'pending', externalMsgHashNorm: 'sent', status: 'pending' }),
        makeMockTransactionActivity({ id: 'waiting', externalMsgHashNorm: 'waiting', status: 'pending' }),
      ]);
      await jest.advanceTimersByTimeAsync(MIN_POLL_DELAY);
      updates.length = 0;
      jest.mocked(fetchActions).mockClear();
      jest.mocked(fetchPendingActions).mockClear();
    });

    afterEach(() => stream.destroy());

    it('reports it by the history of the wallet, and leaves the rest as the socket told it', async () => {
      mockTrace({ trace_id: 'trace' });
      jest.mocked(fetchActions).mockResolvedValueOnce([sent]);

      expect(await stream.reportMissed(['sent'])).toBe(true);
      expect(fetchActions).toHaveBeenCalledWith(
        expect.objectContaining({ filter: { address: ADDRESS, traceId: 'trace' }, walletAddress: ADDRESS }),
      );
      expect(updates[0]).toEqual({ finalized: [sent], pending: [expect.objectContaining({ id: 'waiting' })] });
    });

    it('restores what else the socket has missed, from before the transaction', async () => {
      const incoming = makeMockTransactionActivity({ id: 'in', timestamp: TIMESTAMP + 200, status: 'completed' });
      mockTrace({ trace_id: 'trace' });
      jest.mocked(fetchActions).mockResolvedValueOnce([sent]).mockRejectedValueOnce(new Error('Busy'))
        .mockResolvedValueOnce([sent, incoming]);
      await stream.reportMissed(['sent']);
      await jest.advanceTimersByTimeAsync(2 * MIN_POLL_DELAY);

      expect(fetchActions).toHaveBeenCalledTimes(3);
      expect(fetchActions).toHaveBeenLastCalledWith(expect.objectContaining({ fromTimestamp: TIMESTAMP }));
      expect(updates.flatMap(({ finalized }) => finalized)).toContain(incoming);
    });

    it('discards a poll that was on its way, as it would move the resume point past what is missed', async () => {
      let answer: (activities: ApiActivity[]) => void;
      jest.mocked(fetchPendingActions).mockReturnValueOnce(new Promise((resolve) => {
        answer = resolve;
      }));
      await jest.advanceTimersByTimeAsync(2 * FORCED_POLLING_PERIOD);
      expect(fetchPendingActions).toHaveBeenCalledTimes(1);

      mockTrace({ trace_id: 'trace' });
      jest.mocked(fetchActions).mockResolvedValueOnce([sent]);
      await stream.reportMissed(['sent']);
      emit('finalized', [makeMockTransactionActivity({ timestamp: TIMESTAMP + 5000, status: 'completed' })]);
      answer!([]);
      await jest.advanceTimersByTimeAsync(2 * MIN_POLL_DELAY);

      expect(fetchPendingActions).toHaveBeenCalledTimes(2);
      expect(fetchActions).toHaveBeenLastCalledWith(expect.objectContaining({ fromTimestamp: TIMESTAMP }));
    });

    it('restores the history before the other messages are found', async () => {
      mockTrace({ trace_id: 'trace' });
      jest.mocked(fetchTrace).mockReturnValueOnce(new Promise(() => {}));
      jest.mocked(fetchActions).mockResolvedValueOnce([sent]);
      void stream.reportMissed(['sent', 'next']);
      await jest.advanceTimersByTimeAsync(0);
      emit('finalized', [makeMockTransactionActivity({ timestamp: TIMESTAMP + 5000, status: 'completed' })]);
      await jest.advanceTimersByTimeAsync(2 * MIN_POLL_DELAY);

      expect(fetchActions).toHaveBeenCalledTimes(2);
      expect(fetchActions).toHaveBeenLastCalledWith(expect.objectContaining({ fromTimestamp: TIMESTAMP }));
    });

    it('restores the history from where the first of the searches began', async () => {
      const answers: NoneToVoidFunction[] = [];
      jest.mocked(fetchTrace).mockImplementation(() => new Promise((resolve) => {
        answers.push(() => resolve({ trace: { trace_id: 'trace' } } as Awaited<ReturnType<typeof fetchTrace>>));
      }));
      jest.mocked(fetchActions)
        .mockResolvedValueOnce([sent])
        .mockResolvedValueOnce([{ ...sent, externalMsgHashNorm: 'next' }]);
      const searches = [stream.reportMissed(['sent'])];
      emit('finalized', [makeMockTransactionActivity({ timestamp: TIMESTAMP + 5000, status: 'completed' })]);
      searches.push(stream.reportMissed(['next']));
      answers.forEach((answer) => answer());
      expect(await Promise.all(searches)).toEqual([true, true]);
      await jest.advanceTimersByTimeAsync(2 * MIN_POLL_DELAY);

      const polls = jest.mocked(fetchActions).mock.calls.filter(([{ fromTimestamp }]) => fromTimestamp);
      expect(new Set(polls.map(([{ fromTimestamp }]) => fromTimestamp))).toEqual(new Set([TIMESTAMP]));
    });

    it('reports nothing of a transaction the socket tells of during the search', async () => {
      mockTrace({ trace_id: 'trace' });
      let answer: (activities: ApiActivity[]) => void;
      jest.mocked(fetchActions).mockReturnValueOnce(new Promise((resolve) => {
        answer = resolve;
      }));
      const search = stream.reportMissed(['sent']);
      emit('finalized', [sent]);
      await jest.advanceTimersByTimeAsync(MIN_POLL_DELAY);
      answer!([sent]);

      expect(await search).toBe(false);
      expect(updates.flatMap(({ finalized }) => finalized)).toEqual([sent]);
      expect(fetchPendingActions).not.toHaveBeenCalled();
    });

    it.each<[string, Partial<Trace> | undefined]>([
      ['is not there yet', undefined],
      ['is not over yet', { trace_id: 'trace', is_incomplete: true }],
    ])('reports nothing of a transaction that %s', async (_, trace) => {
      mockTrace(trace);
      expect(await stream.reportMissed(['sent'])).toBe(false);
      expect(fetchActions).not.toHaveBeenCalled();
      expect(updates).toEqual([]);
    });

    it('goes on to the next message after a failed request, and stops once the stream is destroyed', async () => {
      jest.mocked(fetchTrace).mockRejectedValueOnce(new Error('Busy'));
      mockTrace({ trace_id: 'trace' });
      jest.mocked(fetchActions).mockResolvedValue([sent]);
      expect(await stream.reportMissed(['failed', 'sent'])).toBe(true);

      updates.length = 0;
      mockTrace({ trace_id: 'trace' });
      jest.mocked(fetchActions).mockResolvedValue([{ ...sent, externalMsgHashNorm: 'next' }]);
      const search = stream.reportMissed(['next', 'last']);
      stream.destroy();
      expect(await search).toBe(false);
      expect(updates).toEqual([]);
      expect(fetchTrace).toHaveBeenLastCalledWith(expect.objectContaining({ msgHashNormalized: 'next' }));
    });
  });

  it('resumes the catch-up poll from before the subscription, not from later socket traffic', async () => {
    let resolvePoll: (activities: ApiActivity[]) => void;
    jest.mocked(fetchPendingActions).mockReturnValueOnce(new Promise((resolve) => {
      resolvePoll = resolve;
    }));

    const stream = createStream();
    callbacks!.onConnect!();
    resolvePoll!([]);
    await jest.advanceTimersByTimeAsync(0);

    // Socket traffic must not move the resume point while the gap is still open.
    emit('finalized', [makeMockTransactionActivity({
      id: 'trace-id-2:200-0', externalMsgHashNorm: 'trace-hash-2', status: 'completed', timestamp: TIMESTAMP + 5000,
    })]);
    await jest.advanceTimersByTimeAsync(2 * MIN_POLL_DELAY);

    const catchUpCall = jest.mocked(fetchActions).mock.calls[jest.mocked(fetchActions).mock.calls.length - 1][0];
    expect(catchUpCall.fromTimestamp).toBe(TIMESTAMP);

    stream.destroy();
  });

  it('keeps the resume point when the stale poll answers after the socket has stashed activities', async () => {
    let resolvePoll: (activities: ApiActivity[]) => void;
    jest.mocked(fetchPendingActions).mockReturnValueOnce(new Promise((resolve) => {
      resolvePoll = resolve;
    }));

    const stream = createStream();
    callbacks!.onConnect!();

    // Stashed while the pre-connect poll is still running, so that poll must not consume them on its way out.
    emit('finalized', [makeMockTransactionActivity({
      id: 'trace-id-2:200-0', externalMsgHashNorm: 'trace-hash-2', status: 'completed', timestamp: TIMESTAMP + 5000,
    })]);
    resolvePoll!([]);
    await jest.advanceTimersByTimeAsync(2 * MIN_POLL_DELAY);

    const catchUpCall = jest.mocked(fetchActions).mock.calls[jest.mocked(fetchActions).mock.calls.length - 1][0];
    expect(catchUpCall.fromTimestamp).toBe(TIMESTAMP);

    stream.destroy();
  });
});
