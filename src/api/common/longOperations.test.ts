import { createHash } from 'node:crypto';

import type { ApiOperation, ApiOperationView, ApiUpdate } from '../types';
import type { LongOperationBase, LongOperationEntry, LongOperationStepOutcome } from './longOperations';

import { fetchWithTimeout } from '../../util/fetch';
import { setIsAppFocused } from '../../util/focusAwareDelay';
import {
  destroyOperations, initOperations, operationsDismiss, operationsGetAll, operationsResume, operationsWake,
  operationsWakeReport, setOperationWakeTarget,
} from '../methods/operations';
import { getCurrentStorage } from '../storages';
import { isBackendTransportEnabled } from '../transport';
import {
  clearLongOperations, registerOperationKind, removeLongOperations, reportLongOperationStepFailed, startLongOperation,
  submitLongOperationStep, updateLongOperationLocal,
} from './longOperations';

jest.mock('../../util/fetch', () => ({ fetchWithTimeout: jest.fn() }));
jest.mock('./backend', () => ({ getBackendHeaders: () => ({}) }));

type OperationsListener = (views: ApiOperationView[]) => void;

const mockSdk = {
  watchOperations: jest.fn<void, [string, { id: string; secret: string }[], OperationsListener]>(),
  isWatchingOperations: jest.fn(() => false),
};
jest.mock('../transport', () => ({
  isBackendTransportEnabled: jest.fn(() => false),
  getBackendTransportSdk: () => mockSdk,
}));

let stored: Record<string, any>;
const mockStorage = {
  getItem: jest.fn((key: string) => Promise.resolve(stored[key])),
  setItem: jest.fn((key: string, value: unknown) => {
    stored[key] = value;
    return Promise.resolve();
  }),
  removeItem: jest.fn((key: string) => {
    delete stored[key];
    return Promise.resolve();
  }),
};
jest.mock('../storages', () => ({ ...jest.requireActual('../storages'), getCurrentStorage: () => mockStorage }));

const ACCOUNT_ID = '0-mainnet';
const NOW = 1793700000000;
const KIND = 'testTransfer';

type TestOperation = LongOperationBase & { kind: typeof KIND; note: string };

const takeStep = jest.fn<Promise<LongOperationStepOutcome>, [string, LongOperationEntry, string?]>();
/** The steps taken as the last of their tries */
const lastTries: string[] = [];
/** The signal each step was taken with */
const signals: AbortSignal[] = [];

registerOperationKind<ApiOperation, { note: string; pendingReport?: string; unsignedStep?: string }>({
  kind: KIND as ApiOperation['kind'],
  steps: [
    { id: 'send', actor: 'client' },
    { id: 'arrival', actor: 'backend' },
    { id: 'confirm', actor: 'client', isSigned: true, shouldWake: true },
    { id: 'settlement', actor: 'backend' },
  ],
  buildOperation: (base, entry) => ({ ...base, kind: KIND, note: entry.local.note }) as unknown as ApiOperation,
  // The step whose outcome the kind keeps with the operation until the backend takes its report
  hasPendingReport: (step, entry) => entry.local.pendingReport === step,
  // The step the kind took and could not sign, which waits for an authorization
  isAwaitingSignature: (step, entry) => entry.local.unsignedStep === step,
  takeStep: (step, entry, { enclaveToken, isLastTry, signal }) => {
    if (isLastTry) lastTries.push(step);
    signals.push(signal);
    return takeStep(step, entry, enclaveToken);
  },
});

/** The backend as the wire contract describes it: operations by id, each with the hash of its secret */
let backendViews: Map<string, ApiOperationView>;
let secretHashes: Map<string, string>;
let cancelStatus: number;
// The backend answers every request 404 while it turns operations off
let isOperationsOff: boolean;
const updates: ApiUpdate[] = [];

function respond(status: number, body: unknown) {
  return Promise.resolve({ status, json: () => Promise.resolve(body) } as Response);
}

function hashSecret(secret: string) {
  return createHash('sha256').update(secret.toLowerCase()).digest('hex');
}

function isAuthorized(id: string, secret: string) {
  return secretHashes.has(id) && secretHashes.get(id) === hashSecret(secret);
}

jest.mocked(fetchWithTimeout).mockImplementation((url, init) => {
  const path = new URL(String(url)).pathname;
  const body = JSON.parse(init!.body as string);
  if (isOperationsOff) return respond(404, { error: 'NOT_FOUND' });
  switch (path) {
    case '/operations/read':
      return respond(200, { operations: body.items
        .filter(({ id, secret }: { id: string; secret: string }) => isAuthorized(id, secret))
        .map(({ id }: { id: string }) => backendViews.get(id)) });
    case '/operations/report':
      return isAuthorized(body.id, body.secret) ? respond(200, { ok: true }) : respond(404, { error: 'NOT_FOUND' });
    case '/operations/step':
      if (!isAuthorized(body.id, body.secret)) return respond(404, { error: 'NOT_FOUND' });
      return respond(200, { operation: backendViews.get(body.id) });
    case '/operations/cancel': {
      if (!isAuthorized(body.id, body.secret)) return respond(404, { error: 'NOT_FOUND' });
      if (cancelStatus === 409) {
        return respond(409, { error: 'NOT_CANCELLABLE', operation: backendViews.get(body.id) });
      }
      const cancelled = { ...backendViews.get(body.id)!, state: 'cancelled' as const, updatedAt: Date.now() };
      backendViews.set(body.id, cancelled);
      return respond(200, { operation: cancelled });
    }
    default:
      return respond(404, { error: 'NOT_FOUND' });
  }
});

function buildView(
  id: string, steps: Record<string, string>, state: ApiOperationView['state'] = 'running',
): ApiOperationView {
  return {
    id, kind: KIND, state, createdAt: NOW, updatedAt: Date.now(), data: {},
    steps: Object.entries(steps).map(([stepId, stepState]) => ({
      id: stepId, actor: stepId === 'send' || stepId === 'confirm' ? 'client' : 'backend', state: stepState,
    })) as ApiOperationView['steps'],
  };
}

const STEPS_AFTER_SEND = { send: 'submitted', arrival: 'running', confirm: 'pending', settlement: 'pending' };
const STEPS_AT_CONFIRM = { send: 'done', arrival: 'done', confirm: 'ready', settlement: 'pending' };

/** Starts an operation the way a kind does: its start request creates it on the backend */
async function start(enclaveToken?: string, steps: Record<string, string> = STEPS_AFTER_SEND) {
  let started!: { id: string; secretHash: string; wake?: unknown };
  await startLongOperation({ kind: KIND, accountId: ACCOUNT_ID, local: { note: 'Lunch' }, enclaveToken },
    (operation) => {
      started = operation;
      secretHashes.set(operation.id, operation.secretHash);
      backendViews.set(operation.id, buildView(operation.id, steps));
      return Promise.resolve();
    });
  return started;
}

/** The backend moves an operation on, which the next read or push carries */
function moveOn(id: string, steps: Record<string, string>, state: ApiOperationView['state'] = 'running') {
  jest.setSystemTime(Date.now() + 1);
  backendViews.set(id, buildView(id, steps, state));
}

function getRequests(path: string) {
  return jest.mocked(fetchWithTimeout).mock.calls
    .filter(([url]) => new URL(String(url)).pathname === path)
    .map(([, init]) => JSON.parse(init!.body as string));
}

function getReports(id: string) {
  return getRequests('/operations/report').filter((body) => body.id === id).map(({ event }) => event);
}

function getLastReported(id: string) {
  return updates.flatMap((update) => (update.type === 'updateOperations' ? update.operations : []))
    .filter((operation) => operation.id === id).at(-1) as TestOperation | undefined;
}

/** Lets every request in flight answer and the work after it run, short of the next read of the follower */
async function flush() {
  for (let i = 0; i < 5; i++) await jest.advanceTimersByTimeAsync(1);
}

/** One REST read of the follower, at its focused interval */
async function readOnce() {
  await jest.advanceTimersByTimeAsync(3000);
}

/** One REST read of the follower at the same interval while the app is not in front, where one more timer starts it */
async function readOnceNotFocused() {
  await readOnce();
  await flush();
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['queueMicrotask'] });
  jest.clearAllMocks();
  stored = {};
  updates.length = 0;
  lastTries.length = 0;
  signals.length = 0;
  backendViews = new Map();
  secretHashes = new Map();
  cancelStatus = 200;
  isOperationsOff = false;
  setIsAppFocused(true);
  setOperationWakeTarget(undefined);
  jest.mocked(isBackendTransportEnabled).mockReturnValue(false);
  mockSdk.isWatchingOperations.mockReturnValue(false);
  takeStep.mockResolvedValue(undefined);
  initOperations((update) => updates.push(update));
});

afterEach(() => {
  destroyOperations();
  jest.useRealTimers();
});

describe('view mapping', () => {
  it('shows a signed step that is ready without an authorization as waiting for it, and steps under way as running',
    async () => {
      const { id } = await start(undefined, STEPS_AT_CONFIRM);
      await readOnce();

      const [operation] = await operationsGetAll(ACCOUNT_ID) as unknown as TestOperation[];
      expect(operation).toEqual({
        id, kind: KIND, accountId: ACCOUNT_ID, state: 'needsAuthorization', note: 'Lunch',
        createdAt: NOW, updatedAt: expect.any(Number),
        steps: [{ id: 'send', state: 'done' }, { id: 'arrival', state: 'done' }, { id: 'confirm', state: 'running' },
          { id: 'settlement', state: 'pending' }],
        wake: { step: 'confirm' },
      });
      expect(takeStep).not.toHaveBeenCalled();
    });

  it('shows a new operation as running from its first step before the backend answers', async () => {
    let shown: ApiOperation[] | undefined;
    await startLongOperation({ kind: KIND, accountId: ACCOUNT_ID, local: { note: 'Lunch' } }, async () => {
      shown = await operationsGetAll(ACCOUNT_ID);
    });

    expect(shown).toEqual([expect.objectContaining({ state: 'running',
      steps: [{ id: 'send', state: 'running' }, { id: 'arrival', state: 'pending' },
        { id: 'confirm', state: 'pending' }, { id: 'settlement', state: 'pending' }] })]);
  });

  it('shows a step the app took as under way while the backend checks it, and as done once the operation ended',
    async () => {
      const { id } = await start();
      await readOnce();
      expect(getLastReported(id)?.steps[0]).toEqual({ id: 'send', state: 'running' });

      moveOn(id, { ...STEPS_AFTER_SEND, arrival: 'failed' }, 'cancelled');
      await readOnce();
      expect(getLastReported(id)?.steps.slice(0, 2)).toEqual([{ id: 'send', state: 'done' },
        { id: 'arrival', state: 'failed' }]);
    });

  it('carries the error of an operation that stopped, and never its secret', async () => {
    const { id } = await start('authorization', STEPS_AT_CONFIRM);
    backendViews.set(id, { ...buildView(id, { ...STEPS_AT_CONFIRM, confirm: 'failed' }, 'needsAttention'),
      error: { code: 'price_moved', message: 'The price moved.' } });
    await readOnce();

    expect(getLastReported(id)).toMatchObject({ state: 'needsAttention',
      error: { code: 'price_moved', message: 'The price moved.' } });
    // The backend stopped it, so how it ended is known
    expect(getLastReported(id)).not.toHaveProperty('isOutcomePending');
    const secret = getRequests('/operations/read')[0].items[0].secret;
    expect(secret).toMatch(/^[\da-f]{64}$/);
    expect(JSON.stringify(updates)).not.toContain(secret);
  });
});

describe('warning', () => {
  const STEPS_SETTLING = { send: 'done', arrival: 'done', confirm: 'submitted', settlement: 'running' };
  const WARNING = { code: 'buy_uncertain', message: 'No fill was found yet.' };

  it('shows a running operation with a warning as stopped by it, keeps following it, and shows it completed later',
    async () => {
      const { id } = await start('authorization', STEPS_SETTLING);
      backendViews.set(id, { ...buildView(id, STEPS_SETTLING), warning: WARNING });
      await readOnce();
      expect(getLastReported(id)).toMatchObject({ state: 'needsAttention', error: WARNING, isOutcomePending: true });

      moveOn(id, { send: 'done', arrival: 'done', confirm: 'done', settlement: 'done' }, 'completed');
      await readOnce();
      expect(getLastReported(id)).toMatchObject({ state: 'completed' });
      expect(getLastReported(id)).not.toHaveProperty('error');
      expect(getLastReported(id)).not.toHaveProperty('isOutcomePending');
    });

  it('hides an operation with a warning on dismiss, which the backend still follows, until the backend ends it',
    async () => {
      const { id } = await start(undefined, STEPS_SETTLING);
      backendViews.set(id, { ...buildView(id, STEPS_SETTLING), warning: WARNING });
      await readOnce();
      await operationsDismiss(id);

      expect(getRequests('/operations/cancel')).toEqual([]);
      expect(await operationsGetAll(ACCOUNT_ID)).toEqual([]);

      moveOn(id, { send: 'done', arrival: 'done', confirm: 'done', settlement: 'done' }, 'completed');
      await readOnce();
      expect(await operationsGetAll(ACCOUNT_ID)).toEqual([expect.objectContaining({ id, state: 'completed' })]);

      await operationsDismiss(id);
      expect(await operationsGetAll(ACCOUNT_ID)).toEqual([]);
      expect(stored.longOperations).toEqual({});
    });
});

describe('steps', () => {
  it('takes a ready signed step once with the authorization the start handed in, however often the view comes',
    async () => {
      const { id } = await start('authorization');
      moveOn(id, STEPS_AT_CONFIRM);
      takeStep.mockImplementation(() => new Promise(() => undefined));
      await readOnce();
      await readOnce();
      jest.mocked(isBackendTransportEnabled).mockReturnValue(true);
      await readOnce();
      moveOn(id, STEPS_AT_CONFIRM);
      mockSdk.watchOperations.mock.calls[0][2]([backendViews.get(id)!]);
      await flush();

      expect(takeStep).toHaveBeenCalledTimes(1);
      expect(takeStep).toHaveBeenCalledWith('confirm', expect.objectContaining({ id, local: { note: 'Lunch' } }),
        'authorization');
      expect(getLastReported(id)?.state).toBe('running');
    });

  it('takes a step that does not sign without an authorization', async () => {
    const { id } = await start(undefined, { send: 'ready', arrival: 'pending' });
    await readOnce();

    expect(takeStep).toHaveBeenCalledWith('send', expect.objectContaining({ id }), undefined);
  });

  it('takes the step again only at a newer view', async () => {
    const { id } = await start('authorization', STEPS_AT_CONFIRM);
    takeStep.mockImplementation(async (step) => {
      await reportLongOperationStepFailed(id, step, 'price_moved', 'The price moved.');
    });
    await readOnce();
    await readOnce();
    expect(takeStep).toHaveBeenCalledTimes(1);
    expect(getReports(id)).toEqual([
      { type: 'stepFailed', step: 'confirm', code: 'price_moved', message: 'The price moved.' },
    ]);

    moveOn(id, STEPS_AT_CONFIRM);
    await readOnce();
    expect(takeStep).toHaveBeenCalledTimes(2);
  });

  it('takes a step that became ready while the step before it was being taken, once that one ends', async () => {
    const { id } = await start('authorization', { ...STEPS_AFTER_SEND, send: 'ready', arrival: 'pending' });
    let endSend!: () => void;
    takeStep.mockImplementationOnce(() => new Promise((resolve) => {
      endSend = () => resolve(undefined);
    }));
    await readOnce();
    moveOn(id, STEPS_AT_CONFIRM);
    await readOnce();
    expect(takeStep.mock.calls.map(([step]) => step)).toEqual(['send']);

    endSend();
    await flush();

    expect(takeStep.mock.calls.map(([step]) => step)).toEqual(['send', 'confirm']);
    expect(takeStep).toHaveBeenLastCalledWith('confirm', expect.objectContaining({ id }), 'authorization');
  });

  it('takes a step again only at a view that came after it was taken, not at one that came while it was', async () => {
    const { id } = await start('authorization', STEPS_AT_CONFIRM);
    let endConfirm!: () => void;
    takeStep.mockImplementationOnce(() => new Promise((resolve) => {
      endConfirm = () => resolve(undefined);
    }));
    await readOnce();
    moveOn(id, STEPS_AT_CONFIRM);
    await readOnce();
    endConfirm();
    await flush();
    expect(takeStep).toHaveBeenCalledTimes(1);

    moveOn(id, STEPS_AT_CONFIRM);
    await readOnce();
    expect(takeStep).toHaveBeenCalledTimes(2);
  });

  it('takes a step once though the app asks to continue the operation while the run that took it ends', async () => {
    const { id } = await start('authorization', STEPS_AT_CONFIRM);
    let endStep!: () => void;
    takeStep.mockImplementationOnce(() => new Promise((resolve) => {
      endStep = () => resolve(undefined);
    }));
    await readOnce();
    let releaseRead!: () => void;
    const read = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const getItem = mockStorage.getItem.getMockImplementation()!;
    mockStorage.getItem.mockImplementationOnce(async (key: string) => {
      await read;
      return getItem(key);
    });
    endStep();
    await flush();
    try {
      // The end of the run reads the operation while the app asks to continue it
      await operationsResume(id);
      await flush();
      expect(takeStep).toHaveBeenCalledTimes(1);
    } finally {
      releaseRead();
      await flush();
    }
    expect(takeStep).toHaveBeenCalledTimes(1);
  });

  it('asks for a fresh authorization when the one held no longer signs, and takes the step with the next one',
    async () => {
      const { id } = await start('expired', STEPS_AT_CONFIRM);
      takeStep.mockResolvedValueOnce('needsAuthorization');
      await readOnce();
      await readOnce();
      expect(getLastReported(id)?.state).toBe('needsAuthorization');
      expect(takeStep).toHaveBeenCalledTimes(1);

      const resumed = await operationsResume(id, 'fresh');

      expect(resumed.state).toBe('running');
      expect(takeStep).toHaveBeenLastCalledWith('confirm', expect.objectContaining({ id }), 'fresh');
    });

  it('tells the backend once that a step that wakes the app has no authorization to go on with', async () => {
    const { id } = await start(undefined, STEPS_AT_CONFIRM);
    await readOnce();
    moveOn(id, STEPS_AT_CONFIRM);
    await readOnce();

    expect(getReports(id)).toEqual([{ type: 'unable' }]);
  });

  it('takes a step that may succeed later again after a growing wait, and leaves it to the user after the last try',
    async () => {
      const { id } = await start('authorization', STEPS_AT_CONFIRM);
      takeStep.mockResolvedValue('retry');
      await flush();
      expect(takeStep).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(5000);
      expect(takeStep).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(15000 + 30000 + 60000);
      expect(lastTries).toEqual([]);
      await jest.advanceTimersByTimeAsync(120000);
      expect(takeStep).toHaveBeenCalledTimes(6);
      expect(lastTries).toEqual(['confirm']);
      expect(takeStep.mock.calls.every(([, , enclaveToken]) => enclaveToken === 'authorization')).toBe(true);

      await jest.advanceTimersByTimeAsync(10 * 60000);
      expect(takeStep).toHaveBeenCalledTimes(6);
      expect(getLastReported(id)?.state).toBe('needsAuthorization');
    });

  it('takes a step it took through a route of its kind again once it answered retry, as to report how it failed',
    async () => {
      const { id } = await start('authorization', STEPS_AT_CONFIRM);
      // The kind's own route took the step, which the backend shows as submitted from then on
      takeStep.mockImplementationOnce(async () => {
        moveOn(id, { send: 'done', arrival: 'done', confirm: 'submitted', settlement: 'running' });
        await readOnce();
        return 'retry';
      });
      await flush();
      expect(takeStep).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(5000);
      expect(takeStep).toHaveBeenCalledTimes(2);
      expect(takeStep).toHaveBeenLastCalledWith('confirm', expect.anything(), 'authorization');

      await jest.advanceTimersByTimeAsync(10 * 60000);
      expect(takeStep).toHaveBeenCalledTimes(2);
    });

  it('takes a step it still has a report for again at the longest wait after the last try, without an authorization, '
    + 'until the report goes', async () => {
    const { id } = await start('authorization', STEPS_AT_CONFIRM);
    let calls = 0;
    takeStep.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        // The kind's route took the step, which failed, and its report did not go
        moveOn(id, { send: 'done', arrival: 'done', confirm: 'submitted', settlement: 'running' });
        await updateLongOperationLocal(id, (local) => ({ ...local, pendingReport: 'confirm' }));
        await readOnce();
      }
      if (calls < 9) return 'retry';
      await updateLongOperationLocal(id, ({ pendingReport: _, ...local }) => local);
      return undefined;
    });
    await flush();
    await jest.advanceTimersByTimeAsync(5000 + 15000 + 30000 + 60000 + 120000);
    expect(takeStep).toHaveBeenCalledTimes(6);

    await jest.advanceTimersByTimeAsync(3 * 120000);
    expect(takeStep).toHaveBeenCalledTimes(9);
    expect(takeStep.mock.calls.slice(6).every(([step, , enclaveToken]) => (
      step === 'confirm' && enclaveToken === undefined
    ))).toBe(true);

    await jest.advanceTimersByTimeAsync(10 * 60000);
    expect(takeStep).toHaveBeenCalledTimes(9);
  });

  it('asks for an authorization for a step the kind took and could not sign, and takes it again with one', async () => {
    const { id } = await start(undefined,
      { send: 'done', arrival: 'done', confirm: 'submitted', settlement: 'pending' });
    await readOnce();
    expect(getLastReported(id)?.state).toBe('running');
    expect(takeStep).not.toHaveBeenCalled();

    await updateLongOperationLocal(id, (local) => ({ ...local, unsignedStep: 'confirm' }));
    await flush();
    expect(getLastReported(id)?.state).toBe('needsAuthorization');
    expect(takeStep).not.toHaveBeenCalled();

    await operationsResume(id, 'authorization');
    await flush();
    expect(takeStep).toHaveBeenCalledWith('confirm', expect.anything(), 'authorization');
  });

  it('takes a step it still has a report for once it starts again, without asking for an authorization', async () => {
    const { id } = await start(undefined, STEPS_AT_CONFIRM);
    await readOnce();
    expect(getLastReported(id)?.state).toBe('needsAuthorization');
    expect(getReports(id)).toEqual([{ type: 'unable' }]);

    // What the step is to report needs no signature
    await updateLongOperationLocal(id, (local) => ({ ...local, pendingReport: 'confirm' }));
    await flush();
    expect(getLastReported(id)?.state).toBe('running');

    // As after a restart, which forgets what the SDK held in memory
    destroyOperations();
    initOperations((update) => updates.push(update));
    takeStep.mockImplementation(() => new Promise(() => undefined));
    await readOnce();

    expect(takeStep).toHaveBeenCalledTimes(1);
    expect(takeStep).toHaveBeenCalledWith('confirm', expect.anything(), undefined);
    expect(getReports(id)).toEqual([{ type: 'unable' }]);
  });

  it('fails a step it took with the fingerprint it took the step with', async () => {
    const { id } = await start(undefined, { send: 'ready', arrival: 'pending' });
    await submitLongOperationStep(id, 'send', 'transaction-hash', { chain: 'ton' });
    await reportLongOperationStepFailed(id, 'send', 'not_sent', 'The transfer bounced.');
    await reportLongOperationStepFailed(id, 'confirm', 'price_moved', 'The price moved.', `0x${'ab'.repeat(32)}`);

    expect(getRequests('/operations/step')).toEqual([{ id, secret: expect.any(String), step: 'send',
      fingerprint: 'transaction-hash', data: { chain: 'ton' } }]);
    expect(getReports(id)).toEqual([
      { type: 'stepFailed', step: 'send', code: 'not_sent', message: 'The transfer bounced.',
        fingerprint: 'transaction-hash' },
      { type: 'stepFailed', step: 'confirm', code: 'price_moved', message: 'The price moved.',
        fingerprint: `0x${'ab'.repeat(32)}` },
    ]);
  });

  it.each([
    ['removed with its account', () => removeLongOperations(({ accountId }) => accountId === ACCOUNT_ID)],
    ['removed with every account', () => clearLongOperations()],
  ])('forgets the authorization of an operation %s', async (_, remove) => {
    const { id } = await start('authorization');
    const kept = JSON.parse(JSON.stringify(stored.longOperations));
    await remove();
    expect(await operationsGetAll(ACCOUNT_ID)).toEqual([]);

    // The same record back in storage holds nothing the removal left in memory
    await getCurrentStorage().setItem('longOperations', kept);
    moveOn(id, STEPS_AT_CONFIRM);
    await readOnce();

    expect(takeStep).not.toHaveBeenCalled();
    expect(getLastReported(id)?.state).toBe('needsAuthorization');
  });

  it('forgets the authorization once the operation has no client step left', async () => {
    const { id } = await start('authorization');
    moveOn(id, { send: 'done', arrival: 'done', confirm: 'submitted', settlement: 'running' });
    await readOnce();
    moveOn(id, STEPS_AT_CONFIRM);
    await readOnce();

    expect(takeStep).not.toHaveBeenCalled();
    expect(getLastReported(id)?.state).toBe('needsAuthorization');
  });
});

describe('cancellation', () => {
  /** Has the next step taken wait until the returned function ends it */
  function holdNextStep() {
    let end!: () => void;
    takeStep.mockImplementationOnce(() => new Promise((resolve) => {
      end = () => resolve(undefined);
    }));
    return () => end();
  }

  /** Has the next write of the given kind wait until the returned function lets it go on */
  function holdNextWrite(method: 'setItem' | 'removeItem') {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const write = mockStorage[method] as jest.Mock;
    const original = write.getMockImplementation()!;
    write.mockImplementationOnce(async (...args: unknown[]) => {
      await held;
      return original(...args);
    });
    return release;
  }

  /** Runs `action` as the next write of the operations begins, before that write lands */
  function onNextWrite(action: () => void) {
    const write = mockStorage.setItem as jest.Mock;
    const original = write.getMockImplementation()!;
    write.mockImplementationOnce((...args: unknown[]) => {
      action();
      return original(...args);
    });
  }

  it('hands the start the storage error that refused its record as it is, starts nothing, and lets the next start go',
    async () => {
      const refusal = new Error('The storage is full.');
      (mockStorage.setItem as jest.Mock).mockRejectedValueOnce(refusal);
      const send = jest.fn(() => Promise.resolve());
      await expect(startLongOperation(
        { kind: KIND, accountId: ACCOUNT_ID, local: { note: 'Lunch' }, enclaveToken: 'authorization' }, send,
      )).rejects.toBe(refusal);

      expect(send).not.toHaveBeenCalled();
      expect(stored.longOperations ?? {}).toEqual({});
      const { id } = await start('authorization');
      expect(stored.longOperations[id]).toMatchObject({ id });
    });

  const removeAccount = () => removeLongOperations(({ accountId }) => accountId === ACCOUNT_ID);
  const tearDown = () => destroyOperations();

  it.each([
    ['its wallet is removed as it starts', 'atOnce', removeAccount],
    ['the SDK is torn down as it starts', 'atOnce', tearDown],
    ['its wallet is removed while its record is written', 'whileWritten', removeAccount],
    ['the SDK is torn down while its record is written', 'whileWritten', tearDown],
  ] as const)('starts nothing and keeps no record when %s', async (_, when, act) => {
    const send = jest.fn(() => Promise.resolve());
    let acted: unknown;
    if (when === 'whileWritten') {
      onNextWrite(() => {
        acted = act();
      });
    }
    const starting = startLongOperation(
      { kind: KIND, accountId: ACCOUNT_ID, local: { note: 'Lunch' }, enclaveToken: 'authorization' }, send,
    );
    if (when === 'atOnce') acted = act();
    const outcome = await starting.then(() => 'started', () => 'refused');
    await acted;
    await flush();

    expect(outcome).toBe('refused');
    expect(send).not.toHaveBeenCalled();
    expect(stored.longOperations ?? {}).toEqual({});
  });

  it.each([
    ['its wallet', removeAccount],
    ['every wallet', () => clearLongOperations()],
  ])('refuses a start for %s until the runs a removal cancelled have ended', async (_, remove) => {
    const endStep = holdNextStep();
    await start('authorization', STEPS_AT_CONFIRM);
    await readOnce();
    expect(takeStep).toHaveBeenCalledTimes(1);

    let isRemoved = false;
    const removal = remove().then(() => {
      isRemoved = true;
    });
    await flush();
    expect(stored.longOperations ?? {}).toEqual({});
    expect(isRemoved).toBe(false);
    const send = jest.fn(() => Promise.resolve());
    await expect(startLongOperation({ kind: KIND, accountId: ACCOUNT_ID, local: { note: 'Lunch' } }, send))
      .rejects.toThrow('cancelled');
    expect(send).not.toHaveBeenCalled();

    endStep();
    await removal;
    expect(stored.longOperations ?? {}).toEqual({});
    await start();
    expect(Object.keys(stored.longOperations)).toHaveLength(1);
  });

  it.each([
    ['its wallet', removeAccount, 'setItem'],
    ['every wallet', () => clearLongOperations(), 'removeItem'],
  ] as const)('keeps %s closed until the cancelled runs ended though the storage refused to drop the records',
    async (_, remove, write) => {
      const endStep = holdNextStep();
      const { id } = await start('authorization', STEPS_AT_CONFIRM);
      await readOnce();
      expect(takeStep).toHaveBeenCalledTimes(1);

      const refusal = new Error('The storage is full.');
      (mockStorage[write] as jest.Mock).mockRejectedValueOnce(refusal);
      let outcome: unknown;
      void remove().then(() => 'removed', (err: unknown) => err).then((value) => {
        outcome = value;
      });
      await flush();
      expect(outcome).toBeUndefined();
      const send = jest.fn(() => Promise.resolve());
      await expect(startLongOperation({ kind: KIND, accountId: ACCOUNT_ID, local: { note: 'Lunch' } }, send))
        .rejects.toThrow('cancelled');

      // The cancelled run ends while the wallet is still closed, so its operation is not taken again
      endStep();
      await flush();
      expect(outcome).toBe(refusal);
      expect(takeStep).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
      expect(stored.longOperations[id]).toBeDefined();
    });

  it('lets the next core take a step whose run a teardown cancelled while it hung, and the old run ends unseen',
    async () => {
      const endOldStep = holdNextStep();
      const { id } = await start('authorization', STEPS_AT_CONFIRM);
      await readOnce();
      expect(takeStep).toHaveBeenCalledTimes(1);

      destroyOperations();
      initOperations((update) => updates.push(update));
      takeStep.mockImplementation(() => new Promise(() => undefined));
      await operationsResume(id, 'fresh');
      await flush();
      expect(takeStep).toHaveBeenCalledTimes(2);
      expect(takeStep).toHaveBeenLastCalledWith('confirm', expect.anything(), 'fresh');

      // The old run ends only now, and leaves the operation to the run of the next core
      endOldStep();
      await flush();
      moveOn(id, STEPS_AT_CONFIRM);
      await readOnce();
      expect(takeStep).toHaveBeenCalledTimes(2);
    });

  it('cancels the step under way and forgets the authorization when the SDK is torn down, as a restart does',
    async () => {
      const { id } = await start('authorization', STEPS_AT_CONFIRM);
      const endStep = holdNextStep();
      await readOnce();
      destroyOperations();
      initOperations((update) => updates.push(update));

      expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
      // The cancelled step sends nothing more about the operation
      await expect(submitLongOperationStep(id, 'confirm', 'order-hash')).rejects.toThrow('cancelled');
      expect(await reportLongOperationStepFailed(id, 'confirm', 'price_moved', 'The price moved.')).toBe('failed');
      endStep();
      await flush();
      moveOn(id, STEPS_AT_CONFIRM);
      await readOnce();

      expect(takeStep).toHaveBeenCalledTimes(1);
      expect(getRequests('/operations/step')).toEqual([]);
      expect(getReports(id)).toEqual([{ type: 'unable' }]);
      expect(getLastReported(id)?.state).toBe('needsAuthorization');
    });

  it('takes a step that does not sign again once the SDK that cancelled it starts again', async () => {
    const { id } = await start(undefined, { send: 'ready', arrival: 'pending' });
    const endStep = holdNextStep();
    await readOnce();
    destroyOperations();
    initOperations((update) => updates.push(update));
    endStep();
    await flush();

    expect(takeStep.mock.calls.map(([step]) => step)).toEqual(['send', 'send']);
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, false]);
    expect(takeStep).toHaveBeenLastCalledWith('send', expect.objectContaining({ id }), undefined);
  });

  it.each([
    ['its account is removed', 'setItem', () => removeLongOperations(({ accountId }) => accountId === ACCOUNT_ID)],
    ['every account is removed', 'removeItem', () => clearLongOperations()],
  ] as const)('cancels the step under way before the records go when %s, and takes no step until they are gone',
    async (_, write, remove) => {
      await start('authorization', STEPS_AT_CONFIRM);
      let resumeStep!: () => void;
      const checks: boolean[] = [];
      takeStep.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          resumeStep = resolve;
        });
        checks.push(signals[0].aborted);
      });
      await readOnce();
      const releaseWrite = holdNextWrite(write);
      const removal = remove();
      try {
        await flush();
        // The step checks while the records are still being removed
        resumeStep();
        await flush();

        expect(checks).toEqual([true]);
        expect(takeStep).toHaveBeenCalledTimes(1);
      } finally {
        releaseWrite();
        await removal;
      }
      expect(await operationsGetAll(ACCOUNT_ID)).toEqual([]);
      expect(takeStep).toHaveBeenCalledTimes(1);
    });

  it.each([
    ['its account is removed', () => removeLongOperations(({ accountId }) => accountId === ACCOUNT_ID)],
    ['every account is removed', () => clearLongOperations()],
  ])('cancels the step under way when %s, and ends the removal only once the step has ended', async (_, remove) => {
    await start('authorization', STEPS_AT_CONFIRM);
    const endStep = holdNextStep();
    await readOnce();
    let isRemoved = false;
    const removal = remove().then(() => {
      isRemoved = true;
    });
    await flush();

    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
    expect(isRemoved).toBe(false);
    endStep();
    await removal;
    expect(await operationsGetAll(ACCOUNT_ID)).toEqual([]);
    await readOnce();
    expect(takeStep).toHaveBeenCalledTimes(1);
  });
});

describe('dismiss', () => {
  it('cancels an unfinished operation on the backend', async () => {
    const { id } = await start(undefined, STEPS_AT_CONFIRM);
    await readOnce();
    await operationsDismiss(id);
    await flush();

    expect(getRequests('/operations/cancel')).toEqual([{ id, secret: expect.stringMatching(/^[\da-f]{64}$/) }]);
    expect(getLastReported(id)?.state).toBe('cancelled');
  });

  it('refuses when the backend can no longer cancel, and when a step is being taken', async () => {
    const { id } = await start('authorization', STEPS_AT_CONFIRM);
    takeStep.mockImplementation(() => new Promise(() => undefined));
    await readOnce();
    await expect(operationsDismiss(id)).rejects.toThrow('Wait until this step finishes.');

    const other = await start(undefined, STEPS_AT_CONFIRM);
    cancelStatus = 409;
    await expect(operationsDismiss(other.id)).rejects.toThrow('can no longer be cancelled');
  });

  it('forgets an unfinished operation the backend answers it no longer has, once a read confirms it', async () => {
    const { id } = await start(undefined, STEPS_AT_CONFIRM);
    await readOnce();
    secretHashes.delete(id);
    await operationsDismiss(id);

    expect(getRequests('/operations/cancel')).toHaveLength(1);
    expect(getRequests('/operations/read').at(-1)).toEqual({ items: [{ id, secret: expect.any(String) }] });
    expect(stored.longOperations).toEqual({});
  });

  it.each([
    ['answers every request 404', () => {
      isOperationsOff = true;
    }],
    ['cannot be reached to confirm it', () => {
      const answer = jest.mocked(fetchWithTimeout).getMockImplementation()!;
      jest.mocked(fetchWithTimeout).mockImplementation((url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/operations/cancel') return respond(404, { error: 'NOT_FOUND' });
        if (path === '/operations/read') return Promise.reject(new TypeError('Failed to fetch'));
        return answer(url, init);
      });
    }],
  ])('only puts away an unfinished operation while the backend %s, and cancels it once operations are back',
    async (_, goDown) => {
      const answer = jest.mocked(fetchWithTimeout).getMockImplementation()!;
      try {
        const { id } = await start('authorization', STEPS_AFTER_SEND);
        await readOnce();
        goDown();
        await operationsDismiss(id);
        await flush();

        expect(await operationsGetAll(ACCOUNT_ID)).toEqual([]);
        expect(stored.longOperations[id]).toMatchObject({ secret: expect.stringMatching(/^[\da-f]{64}$/) });
        expect(backendViews.get(id)?.state).toBe('running');

        isOperationsOff = false;
        jest.mocked(fetchWithTimeout).mockImplementation(answer);
        await jest.advanceTimersByTimeAsync(60000);
        expect(backendViews.get(id)?.state).toBe('cancelled');
        expect(stored.longOperations[id].view.state).toBe('cancelled');
        expect(getLastReported(id)?.state).toBe('cancelled');
      } finally {
        jest.mocked(fetchWithTimeout).mockImplementation(answer);
      }
    });

  it('forgets an operation that stopped without asking the backend', async () => {
    const { id } = await start(undefined, STEPS_AT_CONFIRM);
    moveOn(id, { ...STEPS_AT_CONFIRM, confirm: 'failed' }, 'needsAttention');
    await readOnce();
    await operationsDismiss(id);

    expect(getRequests('/operations/cancel')).toEqual([]);
    expect(await operationsGetAll(ACCOUNT_ID)).toEqual([]);
  });
});

describe('wake', () => {
  it('sends the push token with a start only once the app set one', async () => {
    expect((await start()).wake).toBeUndefined();
    setOperationWakeTarget({ token: 'push-token', platform: 'ios' });
    const started = await start();

    expect(started.wake).toEqual({ token: 'push-token', platform: 'ios' });
    expect(started.secretHash).toMatch(/^[\da-f]{64}$/);
  });

  it('forgets the push token when the SDK is torn down, until the app sets it again', async () => {
    setOperationWakeTarget({ token: 'push-token', platform: 'ios' });
    destroyOperations();
    initOperations((update) => updates.push(update));
    expect((await start()).wake).toBeUndefined();

    setOperationWakeTarget({ token: 'fresh-token', platform: 'ios' });
    expect((await start()).wake).toEqual({ token: 'fresh-token', platform: 'ios' });
  });

  it('takes the ready step a push woke the app for, and tells the backend it is awake', async () => {
    const { id } = await start('authorization');
    takeStep.mockImplementation(() => new Promise(() => undefined));
    moveOn(id, STEPS_AT_CONFIRM);

    expect(await operationsWake(id)).toEqual({ isRunning: true, hasAuthorization: true });
    await flush();
    expect(takeStep).toHaveBeenCalledWith('confirm', expect.objectContaining({ id }), 'authorization');
    expect(getReports(id)).toEqual([{ type: 'awake' }]);
  });

  it.each([
    ['the read fails and the view it has shows no step ready', STEPS_AFTER_SEND, async (id: string) => {
      await readOnce();
      moveOn(id, STEPS_AT_CONFIRM);
      jest.mocked(fetchWithTimeout).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    }],
    ['the step waits to be tried again', STEPS_AT_CONFIRM, async () => {
      takeStep.mockResolvedValueOnce('retry');
      await readOnce();
    }],
  ])('tells the backend nothing of a wake it takes no step for while it holds the authorization, when %s',
    async (_, steps, prepare) => {
      const { id } = await start('authorization', steps);
      await prepare(id);
      const reports = getReports(id).length;

      expect(await operationsWake(id)).toEqual({ isRunning: false, hasAuthorization: true });
      await flush();

      expect(getReports(id)).toHaveLength(reports);
    });

  it.each([
    ['takes the step when the read ends within the wake\'s deadline', 10000, true],
    ['takes no step and tells the backend nothing when the read ends past the deadline', 30000, false],
  ])('%s', async (_, readMs, isTaken) => {
    const answer = jest.mocked(fetchWithTimeout).getMockImplementation()!;
    try {
      setIsAppFocused(false);
      const { id } = await start('authorization');
      takeStep.mockImplementation(() => new Promise(() => undefined));
      await readOnce();
      moveOn(id, STEPS_AT_CONFIRM);
      // The read the wake makes answers late, as over a slow network in the background
      jest.mocked(fetchWithTimeout).mockImplementation(async (url, init) => {
        if (new URL(String(url)).pathname === '/operations/read') {
          await new Promise((resolve) => {
            setTimeout(resolve, readMs);
          });
        }
        return answer(url, init);
      });
      const waking = operationsWake(id, Date.now() + 25000);
      await jest.advanceTimersByTimeAsync(readMs + 1000);

      expect(await waking).toEqual({ isRunning: isTaken, hasAuthorization: true });
      expect(takeStep).toHaveBeenCalledTimes(isTaken ? 1 : 0);
      expect(getReports(id)).toEqual(isTaken ? [{ type: 'awake' }] : []);
    } finally {
      jest.mocked(fetchWithTimeout).mockImplementation(answer);
    }
  });

  it.each([
    ['answers that the authorization no longer signs', (settle: (outcome: 'needsAuthorization') => void) => {
      settle('needsAuthorization');
    }],
    ['fails unexpectedly', (_: unknown, fail: (err: Error) => void) => {
      fail(new Error('The enclave is unavailable.'));
    }],
  ])('tells the backend it is unable once the step a push woke the app for %s, after it said it was awake',
    async (_, answer) => {
      const { id } = await start('authorization');
      moveOn(id, STEPS_AT_CONFIRM);
      // The step answers once the wake has told the backend it is awake, as when the enclave refuses the token
      takeStep.mockImplementationOnce(() => new Promise<LongOperationStepOutcome>((resolve, reject) => {
        setTimeout(() => answer(resolve, reject), 1000);
      }));

      expect(await operationsWake(id)).toEqual({ isRunning: true, hasAuthorization: true });
      await flush();
      expect(getReports(id)).toEqual([{ type: 'awake' }]);

      // The run's end takes the operation again, which finds the step ready with no authorization left
      await jest.advanceTimersByTimeAsync(1000);
      expect(getReports(id)).toEqual([{ type: 'awake' }, { type: 'unable' }]);
      expect(getLastReported(id)?.state).toBe('needsAuthorization');
    });

  it('tells the backend it is unable without an authorization', async () => {
    const { id } = await start();
    moveOn(id, STEPS_AT_CONFIRM);

    expect(await operationsWake(id)).toEqual({ isRunning: false, hasAuthorization: false });
    await flush();
    expect(takeStep).not.toHaveBeenCalled();
    expect(getReports(id)).toContainEqual({ type: 'unable' });
  });

  it('reports a push the system deprioritized, and one the app skipped', async () => {
    const { id } = await start();
    await operationsWakeReport(id, 'deprioritized');
    await operationsWakeReport(id, 'unable');

    expect(getReports(id)).toEqual([{ type: 'deprioritized' }, { type: 'unable' }]);
  });

  it('resolves a wake report it cannot send, as when a locked device keeps the storage closed', async () => {
    const { id } = await start();
    mockStorage.getItem.mockRejectedValueOnce(new Error('Protected data is unavailable'));

    await expect(operationsWakeReport(id, 'unable')).resolves.toBeUndefined();
  });
});

describe('following', () => {
  it('reads an operation that waits for the user over REST every 3 seconds while the app is in front and every minute'
    + ' while it is not', async () => {
    const { id } = await start();
    moveOn(id, STEPS_AT_CONFIRM);
    await readOnce();
    expect(getLastReported(id)!.state).toBe('needsAuthorization');
    const reads = getRequests('/operations/read').length;
    await readOnce();
    expect(getRequests('/operations/read')).toHaveLength(reads + 1);

    setIsAppFocused(false);
    await jest.advanceTimersByTimeAsync(30000);
    expect(getRequests('/operations/read')).toHaveLength(reads + 1);
    await jest.advanceTimersByTimeAsync(30000);
    expect(getRequests('/operations/read')).toHaveLength(reads + 2);
  });

  it('reads an operation that goes on without the user every 3 seconds while the app is not in front too, and tells'
    + ' its end', async () => {
    const { id } = await start();
    await readOnce();
    setIsAppFocused(false);
    const reads = getRequests('/operations/read').length;
    await readOnceNotFocused();
    expect(getRequests('/operations/read')).toHaveLength(reads + 1);

    moveOn(id, { send: 'done', arrival: 'done', confirm: 'done', settlement: 'done' }, 'completed');
    await readOnceNotFocused();
    expect(getLastReported(id)!.state).toBe('completed');
  });

  it('goes back to reading every minute while the app is not in front once the operation waits for the user',
    async () => {
      const { id } = await start();
      await readOnce();
      setIsAppFocused(false);
      moveOn(id, STEPS_AT_CONFIRM);
      await readOnceNotFocused();
      expect(getLastReported(id)!.state).toBe('needsAuthorization');

      const reads = getRequests('/operations/read').length;
      await jest.advanceTimersByTimeAsync(30000);
      expect(getRequests('/operations/read')).toHaveLength(reads);
      await jest.advanceTimersByTimeAsync(30000);
      expect(getRequests('/operations/read')).toHaveLength(reads + 1);
    });

  it('watches open operations over the transport instead, and applies what it pushes', async () => {
    jest.mocked(isBackendTransportEnabled).mockReturnValue(true);
    const { id } = await start();
    await readOnce();
    expect(mockSdk.watchOperations).toHaveBeenCalledWith(ACCOUNT_ID,
      [{ id, secret: expect.stringMatching(/^[\da-f]{64}$/) }], expect.any(Function));

    mockSdk.isWatchingOperations.mockReturnValue(true);
    const reads = getRequests('/operations/read').length;
    moveOn(id, { send: 'done', arrival: 'done', confirm: 'ready', settlement: 'pending' });
    mockSdk.watchOperations.mock.calls[0][2]([backendViews.get(id)!]);
    await readOnce();
    await readOnce();

    expect(getRequests('/operations/read')).toHaveLength(reads);
    expect(getLastReported(id)?.state).toBe('needsAuthorization');

    moveOn(id, { send: 'done', arrival: 'done', confirm: 'done', settlement: 'done' }, 'completed');
    mockSdk.watchOperations.mock.calls[0][2]([backendViews.get(id)!]);
    await flush();
    expect(mockSdk.watchOperations).toHaveBeenLastCalledWith(ACCOUNT_ID, [], expect.any(Function));
  });

  it('watches an operation only once the backend answered about it, since a watch skips one it does not know yet',
    async () => {
      jest.mocked(isBackendTransportEnabled).mockReturnValue(true);
      let createOnBackend!: () => void;
      let id!: string;
      const starting = startLongOperation({ kind: KIND, accountId: ACCOUNT_ID, local: { note: 'Lunch' } },
        (operation) => new Promise<void>((resolve) => {
          id = operation.id;
          createOnBackend = () => {
            secretHashes.set(operation.id, operation.secretHash);
            backendViews.set(operation.id, buildView(operation.id, STEPS_AFTER_SEND));
            resolve();
          };
        }));
      await readOnce();
      expect(getRequests('/operations/read')).toHaveLength(1);
      expect(mockSdk.watchOperations).not.toHaveBeenCalled();

      createOnBackend();
      await starting;
      await flush();
      expect(mockSdk.watchOperations).toHaveBeenCalledWith(ACCOUNT_ID,
        [{ id, secret: expect.stringMatching(/^[\da-f]{64}$/) }], expect.any(Function));
    });

  it('keeps a newer view over an older one that comes late', async () => {
    jest.mocked(isBackendTransportEnabled).mockReturnValue(true);
    const { id } = await start();
    await readOnce();
    const older = buildView(id, STEPS_AT_CONFIRM);
    moveOn(id, { send: 'done', arrival: 'done', confirm: 'done', settlement: 'done' }, 'completed');
    const push = mockSdk.watchOperations.mock.calls[0][2];
    push([backendViews.get(id)!]);
    await flush();
    push([older]);
    await flush();

    expect(getLastReported(id)?.state).toBe('completed');
  });

  it('forgets an operation the backend never created', async () => {
    await startLongOperation({ kind: KIND, accountId: ACCOUNT_ID, local: { note: 'Lunch' } },
      () => Promise.reject(new Error('The start request failed'))).catch(() => undefined);
    await readOnce();
    expect(await operationsGetAll(ACCOUNT_ID)).toHaveLength(1);

    await jest.advanceTimersByTimeAsync(10 * 60000);
    expect(await operationsGetAll(ACCOUNT_ID)).toEqual([]);
  });

  it('keeps an operation it has no view of while the backend turns operations off, and reads it once they are back',
    async () => {
      let id!: string;
      await startLongOperation({ kind: KIND, accountId: ACCOUNT_ID, local: { note: 'Lunch' } }, (operation) => {
        id = operation.id;
        secretHashes.set(operation.id, operation.secretHash);
        backendViews.set(operation.id, buildView(operation.id, STEPS_AFTER_SEND));
        isOperationsOff = true;
        return Promise.resolve();
      });
      await jest.advanceTimersByTimeAsync(10 * 60000);
      expect(getRequests('/operations/read').length).toBeGreaterThan(0);
      expect(await operationsGetAll(ACCOUNT_ID)).toEqual([expect.objectContaining({ id })]);

      isOperationsOff = false;
      await readOnce();
      expect(stored.longOperations[id].view).toEqual(backendViews.get(id));
    });
});
