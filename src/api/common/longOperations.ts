import type { TransportOperationItem } from '../transport/types';
import type {
  ApiOperation, ApiOperationState, ApiOperationStepState, ApiOperationView, ApiOperationViewState,
  ApiOperationViewStepState, ApiOperationWakeResult, ApiOperationWakeTarget,
} from '../types';

import { BRILLIANT_API_BASE_URL } from '../../config';
import { parseAccountId } from '../../util/account';
import { areDeepEqual } from '../../util/areDeepEqual';
import { DAY } from '../../util/dateFormat';
import { fetchWithTimeout } from '../../util/fetch';
import { logDebugError } from '../../util/logs';
import { generateUuidV7, randomBytes } from '../../util/random';
import { pause } from '../../util/schedulers';
import { MINUTE, SEC } from '../constants';
import { getCurrentStorage, mutateStorageItem } from '../storages';
import { getBackendTransportSdk, isBackendTransportEnabled } from '../transport';
import { pollingLoop } from './polling/utils';
import { getBackendHeaders } from './backend';
import { getBackendHold } from './backendHold';
import { createStorageTaskQueue } from './storageTaskQueue';
import { bytesToHex, sha256 } from './utils';

/** A step of a kind, as the backend declares it */
export interface LongOperationStep {
  id: string;
  actor: 'client' | 'backend';
  /** A client step that signs, so the SDK takes it only with an authorization it holds */
  isSigned?: boolean;
  /** The backend wakes the app that started the operation when this client step stalls */
  shouldWake?: boolean;
}

/** An operation as the SDK keeps it, less the secret, which never leaves the core */
export interface LongOperationEntry<Local extends AnyLiteral = AnyLiteral> {
  id: string;
  kind: string;
  accountId: string;
  createdAt: number;
  updatedAt: number;
  /** What the kind keeps that the backend does not send */
  local: Local;
  /** The view the backend sent last; absent until the backend first answers about the operation */
  view?: ApiOperationView;
}

/** The fields of every operation the backend follows, as clients show them */
export interface LongOperationBase {
  id: string;
  accountId: string;
  state: ApiOperationState;
  steps: { id: string; state: ApiOperationStepState }[];
  createdAt: number;
  updatedAt: number;
  error?: { code: string; message: string };
  isOutcomePending?: true;
  wake?: { step: string };
}

/**
 * A kind of operation the backend follows, as the app knows it. Registering one is all a new kind needs: the core
 * stores, follows and shows its operations, and calls `takeStep` when a client step is ready.
 */
export interface LongOperationKind<T extends ApiOperation = ApiOperation, Local extends AnyLiteral = AnyLiteral> {
  kind: T['kind'];
  /** In order, as the backend declares them */
  steps: readonly LongOperationStep[];
  /** The operation as clients show it: `base` with the kind's fields, from the view's `data` and the kind's `local` */
  buildOperation: (base: LongOperationBase, entry: LongOperationEntry<Local>) => T;
  /**
   * Takes a ready client step and reports what came of it through `submitLongOperationStep` or
   * `reportLongOperationStepFailed`. The core runs one step of an operation at a time, and takes a step again only
   * once the backend sends a newer view, the user hands in a fresh authorization, or the step answered `retry`. A
   * signed step gets the authorization, and answers `needsAuthorization` when the authorization no longer signs.
   * `retry` is for a failure that may pass, which leaves the step ready: the core tries again a few times, waiting
   * longer each time, and then leaves a signed step to the user. `isLastTry` marks the try after which it does. A step
   * checks `signal` before it signs.
   */
  takeStep: (
    step: string, entry: LongOperationEntry<Local>, attempt: LongOperationStepAttempt,
  ) => Promise<LongOperationStepOutcome>;
  /**
   * Whether the kind still has to tell the backend what came of client step `step`, ready or already submitted, as how
   * a step it took through a route of its own failed. A report needs no signature, so the core takes such a step
   * without an authorization, also once the app starts again, and after the last try keeps trying at the longest wait
   * until the backend takes the report or the operation ends.
   */
  hasPendingReport?: (step: string, entry: LongOperationEntry<Local>) => boolean;
  /**
   * Whether client step `step`, which the backend shows as submitted, still waits to be signed: the kind took it and
   * signed nothing, as when the authorization stopped signing just before. The core shows the operation as awaiting an
   * authorization meanwhile, and takes the step again once it holds one.
   */
  isAwaitingSignature?: (step: string, entry: LongOperationEntry<Local>) => boolean;
  /** One dismissed while a warning keeps it from being cancelled signs nothing more, as one that was cancelled */
  isEndedByDismissal?: true;
}

export interface LongOperationStepAttempt {
  /** The authorization of a signed step */
  enclaveToken?: string;
  isLastTry: boolean;
  /**
   * Aborts when the SDK is torn down or the operation is removed with its wallet. The step then signs nothing more, the
   * core sends nothing more about it, and what it answers is ignored.
   */
  signal: AbortSignal;
}

export type LongOperationStepOutcome = void | 'needsAuthorization' | 'retry';

/** What the request that starts an operation sends of it */
export interface LongOperationStart {
  id: string;
  secretHash: string;
  /** Where the backend wakes the app, when the kind has a step that wakes and the app set its push token */
  wake?: ApiOperationWakeTarget;
}

interface LongOperationRecord extends LongOperationEntry {
  /** The hex of 32 random bytes that authorizes every request about the operation */
  secret: string;
  /** The fingerprint each step was taken with through `submitLongOperationStep` */
  fingerprints?: Record<string, string>;
  /** The user put it away while the backend still followed it, so it is left out of the lists until it ends */
  isHidden?: true;
  /** The user dismissed it while the backend answered nothing about it, so its cancel is asked again */
  isCancelRequested?: true;
}

type LongOperationEvent =
  | { type: 'stepFailed'; step: string; code: string; message: string; fingerprint?: string }
  | { type: 'stepAbandoned'; step: string; fingerprint: string }
  | { type: 'awake' | 'unable' | 'deprioritized' };

type Records = Record<string, LongOperationRecord>;

interface LongOperationRun {
  controller: AbortController;
  /** Settles once the run and what follows its end are over */
  ended: Promise<void>;
  /** The generation of the core it started in, which a teardown moves on */
  generation: number;
}

/** The step a run takes, and the `updatedAt` of the view it takes it at */
interface LongOperationAttempt {
  step: string;
  updatedAt: number;
}

const SECRET_SIZE = 32;
const START_CANCELLED_MESSAGE = 'The operation was cancelled.';
// A hidden app reads rarely, and at once when it is shown again
const READ_INTERVAL = { focused: 3 * SEC, notFocused: MINUTE };
// An operation that goes on without the user is read this often in a hidden app too, which the system keeps running to
// tell how far the operation went, as Android does with a notification
const UNDER_WAY_READ_INTERVAL = 3 * SEC;
const REQUEST_TIMEOUT = 15 * SEC;
const READ_BATCH_SIZE = 50;
const REPORT_ATTEMPTS = 3;
const REPORT_RETRY_DELAY = 2 * SEC;
// The backend keeps one line of this many characters
const MAX_MESSAGE_LENGTH = 300;
// An operation the reads the backend answers still leave out by then was never created, as its start request failed
const UNKNOWN_RETENTION = 10 * MINUTE;
// The backend serves an ended operation for a day
const ENDED_RETENTION = DAY;
const ENDED_STATES: readonly ApiOperationViewState[] = ['completed', 'failed', 'cancelled'];
const VIEW_STATES: readonly ApiOperationViewState[] = [...ENDED_STATES, 'running', 'needsAttention'];
const VIEW_STEP_STATES: readonly ApiOperationViewStepState[] = [
  'pending', 'ready', 'submitted', 'running', 'done', 'failed',
];
// The waits before each try again of a step that answered `retry`
const RETRY_DELAYS = [5 * SEC, 15 * SEC, 30 * SEC, MINUTE, 2 * MINUTE];
// How often a cancel the backend has not answered is asked again
const CANCEL_RETRY_INTERVAL = MINUTE;

const kinds = new Map<string, LongOperationKind>();
// Each write reads the stored operations first, so writes run one at a time and none drops another's change
const writeQueue = createStorageTaskQueue();
// Held in memory only: a teardown forgets them, as a restart does, and a signed step then waits for a fresh one
const authorizations = new Map<string, string>();
// A run holds its operation until it ends, even once cancelled, so no other run of the operation starts meanwhile
const runs = new Map<string, LongOperationRun>();
// The operations a removal picked, of which no step is taken until the removal ends
const removingIds = new Set<string>();
// Which wallets the removals under way remove, so no operation of theirs starts meanwhile
const removals = new Set<(operation: { accountId: string }) => boolean>();
// The starts that have not recorded their operation yet; a removal of their wallet or a teardown cancels them
const pendingStarts = new Set<{ accountId: string; controller: AbortController }>();
// The `updatedAt` of the view each operation last took a step at, so a step is taken once per view
const attemptedViews = new Map<string, number>();
const reportedUnableSteps = new Set<string>();
// The tries again of a step that answered `retry`: how many were made, the timer of the next one, and the step
const retries = new Map<string, { count: number; timer?: ReturnType<typeof setTimeout>; step: string }>();
// The ids each account's transport watch names
const watchedIds = new Map<string, string>();
// When the cancel each dismissed operation still owes was last asked again
const cancelTries = new Map<string, number>();

// Moves on with each teardown, fencing the runs it cancelled off from the core that follows
let generation = 0;
// The runs a teardown cancelled that have not ended, by operation
const staleRuns = new Map<string, Set<LongOperationRun>>();

let onChange: ((accountId: string) => void) | undefined;
let wakeTarget: ApiOperationWakeTarget | undefined;
let following: ReturnType<typeof pollingLoop> | undefined;
// Whether the follower's last pass left to REST reads an operation that goes on without the user
let hasOperationUnderWay = false;

export function registerOperationKind<T extends ApiOperation, Local extends AnyLiteral>(
  kind: LongOperationKind<T, Local>,
) {
  kinds.set(kind.kind, kind as unknown as LongOperationKind);
}

/**
 * Starts following the operations of every account: over the transport while it watches them, and over REST
 * otherwise. `onAccountChange` hears that the operations of an account changed.
 */
export function initLongOperations(onAccountChange: (accountId: string) => void) {
  onChange = onAccountChange;
  destroyLongOperations();
  following = pollingLoop({
    period: () => (hasOperationUnderWay ? UNDER_WAY_READ_INTERVAL : READ_INTERVAL),
    poll: followOperations,
  });
}

/**
 * Stops following, cancels the runs under way and forgets what the SDK holds in memory, as a restart does. The app sets
 * the wake target again once the SDK is ready.
 */
export function destroyLongOperations() {
  following?.stop();
  following = undefined;
  hasOperationUnderWay = false;
  wakeTarget = undefined;
  watchedIds.clear();
  generation += 1;
  // A run that may never end, as one awaiting a call of the native side, must not hold its operation from the next core
  for (const [id, run] of runs) {
    run.controller.abort();
    staleRuns.set(id, new Set([...staleRuns.get(id) ?? [], run]));
  }
  runs.clear();
  for (const { controller } of pendingStarts) controller.abort();
  for (const id of retries.keys()) clearRetry(id);
  authorizations.clear();
  attemptedViews.clear();
  reportedUnableSteps.clear();
  cancelTries.clear();
}

/**
 * Sets the push token where the backend wakes the app for the operations that start from now on, or clears it. It is
 * held in memory only.
 */
export function setOperationWakeTarget(target?: ApiOperationWakeTarget) {
  wakeTarget = target && { token: target.token, platform: target.platform };
}

export async function getAccountLongOperations(accountId: string): Promise<ApiOperation[]> {
  return (await readRecords())
    .filter((record) => record.accountId === accountId && !(record.isHidden && isOpen(record)))
    .map(buildOperation);
}

export async function readLongOperation(id: string) {
  const record = await readRecord(id);
  return record && buildOperation(record);
}

/** What the kind keeps of an operation, or nothing once the operation is no longer recorded */
export async function readLongOperationLocal(id: string): Promise<AnyLiteral | undefined> {
  return (await readRecord(id))?.local;
}

/**
 * Records a new operation, then runs `start`, which sends the request that creates it on the backend with what it is
 * given. The record comes first, so the app keeps the secret whatever becomes of the request. `enclaveToken` is held
 * for the signed steps that follow. No step is taken while `start` runs, and `signal` cancels it as it cancels a step.
 * It refuses once the SDK is torn down or while the wallet is removed, and either one coming before `start` runs leaves
 * nothing to start and no record.
 */
export async function startLongOperation<T>(
  { kind, accountId, local, enclaveToken }: {
    kind: string; accountId: string; local: AnyLiteral; enclaveToken?: string;
  },
  start: (operation: LongOperationStart, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const definition = kinds.get(kind);
  if (!definition) throw new Error(`Operations of kind ${kind} are not supported.`);
  if (!following || isBeingRemoved(accountId)) throw new Error(START_CANCELLED_MESSAGE);
  // Until the record is written, a removal of the wallet or a teardown cancels the start here
  const pending = { accountId, controller: new AbortController() };
  pendingStarts.add(pending);
  const { signal } = pending.controller;
  // What the step that records the operation set up. Nothing is read from it unless the step resolved, so a write the
  // storage refused reaches the caller as it is.
  let started: { run: ReturnType<typeof openRun>; operation: LongOperationStart };
  try {
    const secret = bytesToHex(randomBytes(SECRET_SIZE));
    const secretHash = await hashSecret(secret);
    const now = Date.now();
    const record: LongOperationRecord = { id: generateUuidV7(), kind, accountId, secret, createdAt: now,
      updatedAt: now, local };
    // The record and the run that holds it come in one step of the write queue, with nothing awaited between them: a
    // removal before it leaves nothing to start, and one after it finds the run and cancels it
    started = await writeQueue.run(async () => {
      if (signal.aborted) throw new Error(START_CANCELLED_MESSAGE);
      await writeRecords((all) => ({ ...all, [record.id]: record }));
      if (signal.aborted) {
        // A teardown while the record was written leaves nothing behind, as a removal would
        await writeRecords(({ [record.id]: _, ...rest }) => rest);
        throw new Error(START_CANCELLED_MESSAGE);
      }
      const run = openRun(record, pending.controller);
      if (enclaveToken) authorizations.set(record.id, enclaveToken);
      const isWaking = definition.steps.some(({ shouldWake }) => shouldWake);
      const wake = isWaking && wakeTarget ? { ...wakeTarget } : undefined;
      return { run, operation: { id: record.id, secretHash, ...(wake && { wake }) } };
    });
  } finally {
    pendingStarts.delete(pending);
  }
  const { run, operation } = started;
  return run.hold(() => {
    // A removal or a teardown may come right after the step that recorded the operation
    if (signal.aborted) return Promise.reject(new Error(START_CANCELLED_MESSAGE));
    return start(operation, signal);
  });
}

/**
 * Changes what the kind keeps of an operation in one transaction of the record, given the backend's view the record
 * holds then, so a change that depends on the operation's state cannot miss a view written by another tab meanwhile
 */
export async function updateLongOperationLocal(
  id: string, update: (local: AnyLiteral, view: ApiOperationView | undefined) => AnyLiteral,
) {
  let accountId: string | undefined;
  await mutateRecords((all) => {
    const record = all[id];
    if (!record) return all;
    accountId = record.accountId;
    return { ...all, [id]: { ...record, local: update(record.local, record.view), updatedAt: Date.now() } };
  });
  if (accountId) notifyChange(accountId);
}

/** Forgets an operation the backend does not know, such as one whose start request failed */
export async function forgetLongOperation(id: string) {
  const record = await readRecord(id);
  if (!record) return;
  await removeRecords((item) => item.id === id);
  notifyChange(record.accountId);
}

/**
 * Forgets an operation the backend answered it does not know, once a read confirms that. A read the backend answers
 * leaves out an operation it does not have, while one it refuses as a whole, as while it turns operations off, tells
 * nothing, and the operation stays. True when the operation is gone.
 */
export async function forgetUnknownLongOperation(id: string) {
  const record = await readRecord(id);
  if (!record) return true;
  const { status, body } = await postOperations('/operations/read', { items: [{ id, secret: record.secret }] });
  if (status === 404) return false;
  assertStatus(status);
  const views: unknown[] = Array.isArray(body?.operations) ? body.operations : [];
  if (views.some((view) => isOperationView(view) && view.id === id)) {
    await applyViews(views);
    return false;
  }
  await forgetLongOperation(id);
  return true;
}

/**
 * Forgets the operations of removed wallets. Their runs are cancelled in the step that picks them, before the records
 * leave storage, so no run passes a check once the removal began, and their starts that have not recorded an operation
 * yet are cancelled at once. It resolves once those runs have ended, so none of them signs with the authorization of a
 * removed wallet afterwards.
 */
export async function removeLongOperations(shouldRemove: (operation: { accountId: string }) => boolean) {
  let ids: string[] = [];
  let ended: Promise<unknown> | undefined;
  beginRemoval(shouldRemove);
  try {
    await removeRecords(shouldRemove, (picked) => {
      ids = picked;
      ended = cancelRuns(picked);
    });
  } finally {
    // The wallets stay closed to new starts and steps until the cancelled runs ended, so none records what the removal
    // missed or signs for a wallet that goes, also when the storage refused to drop the records
    await ended;
    ids.forEach((id) => removingIds.delete(id));
    removals.delete(shouldRemove);
  }
}

/** Forgets every operation, as when every account is removed, as `removeLongOperations` forgets some */
export async function clearLongOperations() {
  let ids: string[] = [];
  let ended: Promise<unknown> | undefined;
  const removesAll = () => true;
  beginRemoval(removesAll);
  try {
    await writeQueue.run(async () => {
      const storage = getCurrentStorage();
      ids = Object.keys((await storage.getItem('longOperations') as Records | undefined) ?? {});
      ended = cancelRuns(ids);
      await storage.removeItem('longOperations');
    });
    ids.forEach(forgetInMemory);
  } finally {
    // No start or step goes until the cancelled runs ended, also when the storage refused to drop the records
    await ended;
    ids.forEach((id) => removingIds.delete(id));
    removals.delete(removesAll);
  }
}

/** Keeps operations of the wallets a removal takes from starting until it ends, and cancels those starting now */
function beginRemoval(shouldRemove: (operation: { accountId: string }) => boolean) {
  removals.add(shouldRemove);
  for (const { accountId, controller } of pendingStarts) {
    if (shouldRemove({ accountId })) controller.abort();
  }
}

function isBeingRemoved(accountId: string) {
  return [...removals].some((shouldRemove) => shouldRemove({ accountId }));
}

/**
 * Tells the backend the app took a client step through the generic route, and applies the view it answers. `taken`
 * means another attempt with another fingerprint won, or the step was not ready, and the view says what follows. It
 * throws without a request once the run of the operation was cancelled.
 */
export async function submitLongOperationStep(
  id: string, step: string, fingerprint: string, data?: AnyLiteral,
): Promise<'accepted' | 'taken' | 'unknown'> {
  const record = await readRecord(id);
  if (!record) return 'unknown';
  if (isRunCancelled(id)) throw new Error('The step was cancelled.');
  const { status, body } = await postOperations('/operations/step',
    { id, secret: record.secret, step, fingerprint, ...(data && { data }) });
  if (status === 200) {
    await mutateRecords((all) => (all[id]
      ? { ...all, [id]: { ...all[id], fingerprints: { ...all[id].fingerprints, [step]: fingerprint } } } : all));
  }
  if (body?.operation) await applyViews([body.operation]);
  if (status === 404) return 'unknown';
  if (status === 409) return 'taken';
  assertStatus(status);
  return 'accepted';
}

/**
 * Tells the backend the app could not take a `ready` or `submitted` step; the kind on the backend decides the state
 * that follows. A `submitted` step fails only with the fingerprint it was taken with: `fingerprint`, or the one
 * `submitLongOperationStep` sent. `unknown` means the backend never created the operation, and `failed` that nothing
 * was reported, as when the run of the operation was cancelled.
 */
export async function reportLongOperationStepFailed(
  id: string, step: string, code: string, message: string, fingerprint?: string,
) {
  const sent = fingerprint ?? (await readRecord(id))?.fingerprints?.[step];
  return reportEvent(id, {
    type: 'stepFailed', step, code, message: message.replace(/\s+/g, ' ').slice(0, MAX_MESSAGE_LENGTH),
    ...(sent !== undefined && { fingerprint: sent }),
  });
}

/**
 * Tells the backend the app gave up the attempt it took a `submitted` step with, `fingerprint`, before it signed
 * anything, and keeps it from ever being signed: the kind on the backend may then let a new attempt take the step over.
 * `unknown` and `failed` mean what they do for `reportLongOperationStepFailed`.
 */
export function reportLongOperationStepAbandoned(id: string, step: string, fingerprint: string) {
  return reportEvent(id, { type: 'stepAbandoned', step, fingerprint });
}

/**
 * Reads an operation over REST and applies its view. False when the backend does not follow it, as when its start
 * request left the operation out or while it turns operations off.
 */
export async function confirmLongOperation(id: string) {
  const record = await readRecord(id);
  if (!record) return false;
  await refreshOperations([record]);
  return Boolean((await readRecord(id))?.view);
}

/**
 * Continues an operation from the step that is ready and returns at once; progress arrives through
 * `updateOperations`. `enclaveToken` authorizes a signed step. Undefined for an operation the backend does not follow.
 */
export async function resumeLongOperation(id: string, enclaveToken?: string): Promise<ApiOperation | undefined> {
  const record = await readRecord(id);
  if (!record) return undefined;
  if (enclaveToken && isOpen(record)) {
    authorizations.set(id, enclaveToken);
    attemptedViews.delete(id);
    clearRetry(id);
    forgetReportedUnable(id);
  }
  dispatch(record);
  notifyChange(record.accountId);
  void refreshOperations([record]).catch((err: unknown) => logDebugError('resumeLongOperation', err));
  return buildOperation(record);
}

/**
 * Cancels an unfinished operation on the backend, or forgets one that stopped or ended. A step being taken can't be
 * cancelled. One shown as stopped by a warning, which the backend no longer lets be cancelled but still follows, is only
 * hidden until it ends, as what it did may still go through and its secret still reads how. One the backend answers it
 * does not have is forgotten once a read confirms that; while the backend answers nothing, as while it turns operations
 * off, the operation is put away the same way and its cancel is asked again until the backend answers. False for an
 * operation the backend does not follow.
 */
export async function dismissLongOperation(id: string): Promise<boolean> {
  const record = await readRecord(id);
  if (!record) return false;
  if (runs.has(id)) throw new Error('Wait until this step finishes.');
  if (isOpen(record) && record.view?.warning) {
    if (kinds.get(record.kind)!.isEndedByDismissal) forgetAuthorization(id);
    await hideRecord(record);
    return true;
  }
  if (isOpen(record)) {
    const outcome = await requestCancel(record);
    if (outcome === 'refused') throw new Error('This operation can no longer be cancelled.');
    // A dismissed operation signs nothing more, also while its cancel waits for an answer
    forgetAuthorization(id);
    if (outcome === 'unanswered') await hideRecord(record, true);
    return true;
  }
  await forgetLongOperation(id);
  return true;
}

/**
 * Asks the backend to cancel the operation and applies the view it answers. The whole route answers 404 while the
 * backend turns operations off, so an operation is taken as gone, and forgotten, only once a read confirms that.
 */
async function requestCancel(record: LongOperationRecord): Promise<'cancelled' | 'refused' | 'gone' | 'unanswered'> {
  const { id, secret } = record;
  const { status, body } = await postOperations('/operations/cancel', { id, secret });
  if (body?.operation) await applyViews([body.operation]);
  if (status === 409) return 'refused';
  if (status !== 404) {
    assertStatus(status);
    return 'cancelled';
  }
  const isGone = await forgetUnknownLongOperation(id).catch((err: unknown) => {
    logDebugError('requestCancel', err);
    return false;
  });
  return isGone ? 'gone' : 'unanswered';
}

/** Leaves the operation out of the lists until it ends, still followed, and with `isCancelRequested` still to cancel */
async function hideRecord({ id, accountId }: LongOperationRecord, isCancelRequested?: boolean) {
  await mutateRecords((all) => (all[id]
    ? { ...all, [id]: { ...all[id], isHidden: true, ...(isCancelRequested && { isCancelRequested }) } }
    : all));
  notifyChange(accountId);
}

/**
 * Asks again for the cancels the backend did not answer, at most once a `CANCEL_RETRY_INTERVAL` each. One it refuses is
 * no longer asked, and its operation stays put away until it ends.
 */
async function retryCancels() {
  const now = Date.now();
  const due = (await readRecords()).filter((record) => (
    record.isCancelRequested && isOpen(record) && !runs.has(record.id)
    && now - (cancelTries.get(record.id) ?? 0) >= CANCEL_RETRY_INTERVAL
  ));
  for (const record of due) {
    cancelTries.set(record.id, now);
    try {
      const outcome = await requestCancel(record);
      if (outcome === 'cancelled' || outcome === 'refused') {
        cancelTries.delete(record.id);
        await mutateRecords((all) => {
          if (!all[record.id]) return all;
          const { isCancelRequested: _, ...rest } = all[record.id];
          return { ...all, [record.id]: rest };
        });
      }
    } catch (err) {
      logDebugError('retryCancels', err);
    }
  }
}

/**
 * Reads an operation a push woke the app for and takes its ready step if the SDK can. The backend hears `awake` only
 * once the step is being taken with an authorization, which holds back its call to the user, and `unable` when the SDK
 * holds no authorization. Otherwise its own wait decides, as when the view the app could read shows no step ready.
 * `deadlineAt`, in epoch milliseconds, ends the window the app was woken for: past it the user may already see the
 * backend's call, so no step starts and the backend hears nothing. A step that started before it goes on.
 */
export async function wakeLongOperation(id: string, deadlineAt?: number): Promise<ApiOperationWakeResult> {
  // An app that sends no deadline, as one released before it, wakes as it did
  const isLate = () => typeof deadlineAt === 'number' && Number.isFinite(deadlineAt) && Date.now() >= deadlineAt;
  const record = await readRecord(id);
  if (!record) return { isRunning: false, hasAuthorization: false };
  try {
    await refreshOperations([record], () => !isLate());
  } catch (err) {
    logDebugError('wakeLongOperation', err);
  }
  const latest = await readRecord(id) ?? record;
  if (isLate()) return { isRunning: false, hasAuthorization: authorizations.has(id) };
  dispatch(latest);
  const result = { isRunning: runs.has(id), hasAuthorization: authorizations.has(id) };
  if (latest.view?.state === 'running') {
    if (!result.hasAuthorization) void reportEvent(id, { type: 'unable' });
    else if (result.isRunning) void reportEvent(id, { type: 'awake' });
  }
  return result;
}

/**
 * Tells the backend what became of a push that should have woken the app: delivered with less priority than it was sent
 * with, or skipped by the app. It is best effort: a locked device may keep the operation's secret out of reach.
 */
export async function reportLongOperationWake(id: string, event: 'deprioritized' | 'unable') {
  try {
    await reportEvent(id, { type: event });
  } catch (err) {
    logDebugError('reportLongOperationWake', err);
  }
}

async function followOperations() {
  const isTransportEnabled = isBackendTransportEnabled();
  // The transport sends nothing about an operation the backend does not know, which only REST tells
  const isUnwatched = (record: LongOperationRecord) => isOpen(record) && (
    !record.view || !isTransportEnabled || !getTransportSdk(record.accountId).isWatchingOperations(record.accountId)
  );
  try {
    const unwatched = (await readRecords()).filter(isUnwatched);
    if (unwatched.length) await refreshOperations(unwatched);
    const records = await readRecords();
    // A view that does not change takes no step, so a report still to go, as after a restart, is taken from here
    records.filter((record) => findReportingStep(record)).forEach(dispatch);
    hasOperationUnderWay = records.some((record) => isUnwatched(record) && isUnderWay(record));
  } catch (err) {
    logDebugError('followOperations', err);
  }
  try {
    await retryCancels();
  } catch (err) {
    logDebugError('followOperations', err);
  }
  if (!isTransportEnabled) return;

  try {
    // A watch follows only the operations the backend knew when it came, so one joins the watch once REST read it
    syncWatches((await readRecords()).filter((record) => record.view && isOpen(record)));
  } catch (err) {
    logDebugError('followOperations', err);
  }
}

/** Has each account's transport watch name the account's open operations */
function syncWatches(openRecords: LongOperationRecord[]) {
  const itemsByAccount = new Map<string, TransportOperationItem[]>();
  for (const { id, secret, accountId } of openRecords) {
    itemsByAccount.set(accountId, [...itemsByAccount.get(accountId) ?? [], { id, secret }]);
  }
  for (const accountId of new Set([...watchedIds.keys(), ...itemsByAccount.keys()])) {
    const items = itemsByAccount.get(accountId) ?? [];
    const ids = items.map(({ id }) => id).sort().join();
    if ((watchedIds.get(accountId) ?? '') === ids) continue;
    if (ids) watchedIds.set(accountId, ids);
    else watchedIds.delete(accountId);
    getTransportSdk(accountId).watchOperations(accountId, items, (views) => {
      void applyViews(views).catch((err: unknown) => logDebugError('applyViews', err));
    });
  }
}

/**
 * Reads operations over REST, and forgets those a read the backend answers leaves out once they are old enough to have
 * been created. A read it refuses as a whole, as while it turns operations off, tells nothing about any operation, so
 * none goes then, and the next read comes at the usual interval, as after any read that failed. `canDispatch` says
 * whether the views read may still start steps.
 */
async function refreshOperations(records: LongOperationRecord[], canDispatch?: () => boolean) {
  for (let i = 0; i < records.length; i += READ_BATCH_SIZE) {
    const batch = records.slice(i, i + READ_BATCH_SIZE);
    const { status, body } = await postOperations('/operations/read',
      { items: batch.map(({ id, secret }) => ({ id, secret })) });
    if (status === 404) return;
    assertStatus(status);
    const views: unknown[] = Array.isArray(body?.operations) ? body.operations : [];
    await applyViews(views, canDispatch);
    const readIds = new Set(views.filter(isOperationView).map(({ id }) => id));
    const now = Date.now();
    const unknown = batch.filter(({ id, view, createdAt }) => (
      !view && !readIds.has(id) && !runs.has(id) && now - createdAt >= UNKNOWN_RETENTION
    ));
    if (unknown.length) {
      const unknownIds = new Set(unknown.map(({ id }) => id));
      await removeRecords((record) => unknownIds.has(record.id));
      for (const accountId of new Set(unknown.map((record) => record.accountId))) notifyChange(accountId);
    }
  }
}

/**
 * Applies the views the backend sent, from REST or the transport, and has each operation take the step it can, unless
 * `canDispatch` says no step starts now
 */
async function applyViews(views: unknown[], canDispatch?: () => boolean) {
  const valid = views.filter(isOperationView);
  if (!valid.length) return;
  const changed: LongOperationRecord[] = [];
  await mutateRecords((all) => {
    const next = { ...all };
    for (const view of valid) {
      const record = next[view.id];
      if (!record || record.kind !== view.kind) continue;
      const previous = record.view;
      if (previous && (view.updatedAt < previous.updatedAt || areDeepEqual(view, previous))) continue;
      next[view.id] = { ...record, view, updatedAt: Date.now() };
      changed.push(next[view.id]);
    }
    return next;
  });
  for (const accountId of new Set(changed.map((record) => record.accountId))) notifyChange(accountId);
  if (canDispatch?.() !== false) changed.forEach(dispatch);
  // An operation that ended leaves the transport watch
  if (changed.some((record) => !isOpen(record))) following?.poll();
}

/**
 * Takes the ready client step of an operation, or the one a try again is due for, unless a step of it is being taken or
 * was taken at this view. A signed step without an authorization waits for the user, and the backend learns that a
 * ready step that wakes the app can't go on.
 */
function dispatch(record: LongOperationRecord) {
  const { id, view } = record;
  const definition = kinds.get(record.kind);
  if (!definition || !view || runs.has(id) || removingIds.has(id)) return;
  const step = findDueStep(record);
  if (view.state !== 'running' || (!hasClientStepLeft(view) && !step)) {
    clearRetry(id);
    forgetAuthorization(id);
    return;
  }
  if (!step) return;
  const declared = definition.steps.find((item) => item.id === step.id);
  const enclaveToken = declared?.isSigned ? authorizations.get(id) : undefined;
  if (declared?.isSigned && !enclaveToken && !isReportPending(record, step.id)) {
    if (declared.shouldWake && step.state === 'ready') reportUnable(id, step.id);
    return;
  }
  if (attemptedViews.get(id) === view.updatedAt) return;
  const isLastTry = (retries.get(id)?.count ?? 0) >= RETRY_DELAYS.length;
  void holdRun(record, (signal) => (
    definition.takeStep(step.id, toEntry(record), { enclaveToken, isLastTry, signal }).then(async (outcome) => {
      if (signal.aborted) return;
      if (outcome === 'retry') {
        // The step may have kept what it is to report with the operation only now
        const latest = await readRecord(id).catch(() => undefined);
        scheduleRetry(id, step.id, Boolean(latest && isReportPending(latest, step.id)));
        return;
      }
      clearRetry(id);
      if (outcome === 'needsAuthorization') forgetAuthorization(id);
    }, (err: unknown) => {
      if (signal.aborted) return;
      // A step that failed unexpectedly is taken again only with a fresh authorization
      logDebugError('takeStep', record.kind, step.id, err);
      clearRetry(id);
      forgetAuthorization(id);
    })
  ), { step: step.id, updatedAt: view.updatedAt });
}

/**
 * Takes the step again after a wait that grows with each try, and leaves it to the user after the last one. A step the
 * kind still has a report for is taken again at the longest wait from then on, until the backend takes the report or
 * the operation ends.
 */
function scheduleRetry(id: string, step: string, isReporting: boolean) {
  const count = retries.get(id)?.count ?? 0;
  clearRetry(id);
  if (count >= RETRY_DELAYS.length) {
    forgetAuthorization(id);
    if (!isReporting) return;
  }
  const timer = setTimeout(() => {
    attemptedViews.delete(id);
    readRecord(id).then((record) => {
      if (record) dispatch(record);
    }, (err: unknown) => logDebugError('scheduleRetry', err));
  }, RETRY_DELAYS[Math.min(count, RETRY_DELAYS.length - 1)]);
  retries.set(id, { count: count + 1, timer, step });
}

function clearRetry(id: string) {
  clearTimeout(retries.get(id)?.timer);
  retries.delete(id);
}

/**
 * Keeps other steps of the operation from being taken while `take` runs, then takes the step that is ready after it.
 * `attempt` names the step the run takes and the view it takes it at.
 */
async function holdRun(
  record: LongOperationRecord, take: (signal: AbortSignal) => Promise<void>, attempt: LongOperationAttempt,
) {
  const controller = new AbortController();
  await openRun(record, controller, attempt).hold(() => take(controller.signal));
}

/**
 * Registers a run of the operation at once, so a removal or a teardown finds and cancels it from now on. `hold` takes
 * what the run does, and the run holds the operation until that ends.
 */
function openRun(record: LongOperationRecord, controller: AbortController, attempt?: LongOperationAttempt) {
  const { id, accountId } = record;
  let settle!: () => void;
  const ended = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const run: LongOperationRun = { controller, ended, generation };
  runs.set(id, run);
  notifyChange(accountId);
  return {
    async hold<T>(take: () => Promise<T>): Promise<T> {
      try {
        return await take();
      } finally {
        await releaseRun(id, accountId, run, attempt).finally(settle);
      }
    },
  };
}

async function releaseRun(id: string, accountId: string, run: LongOperationRun, attempt?: LongOperationAttempt) {
  const { signal } = run.controller;
  // A run a teardown cancelled leaves the core that follows alone: its runs, its views and its tries again. That core
  // takes what the run left as it would at any view, unless a run of its own holds the operation.
  if (run.generation !== generation) {
    const stale = staleRuns.get(id);
    stale?.delete(run);
    if (!stale?.size) staleRuns.delete(id);
    if (!following) return;
    const latest = await readRecord(id).catch(() => undefined);
    if (latest) dispatch(latest);
    return;
  }
  if (signal.aborted && !following) {
    if (runs.get(id) === run) runs.delete(id);
    return;
  }
  // The run holds its operation until its step is marked as taken, so nothing takes the step again meanwhile
  let latest: LongOperationRecord | undefined;
  let isRead = false;
  try {
    latest = await readRecord(id);
    isRead = true;
  } catch (err) {
    logDebugError('releaseRun', err);
  }
  if (attempt && !signal.aborted && (latest || !isRead)) {
    // A view that came while the step was taken does not tell what came of it, so the step waits for a later view.
    // Another step that became ready meanwhile is taken at once.
    const isSameStepDue = latest && findDueStep(latest)?.id === attempt.step;
    attemptedViews.set(id, isSameStepDue ? latest!.view!.updatedAt : attempt.updatedAt);
  }
  if (runs.get(id) === run) runs.delete(id);
  notifyChange(accountId);
  if (latest) dispatch(latest);
  // The backend's view follows what the run did, and the operation may join the transport watch
  following?.poll();
}

function reportUnable(id: string, step: string) {
  const key = `${id}:${step}`;
  if (reportedUnableSteps.has(key)) return;
  reportedUnableSteps.add(key);
  void reportEvent(id, { type: 'unable' });
}

function forgetReportedUnable(id: string) {
  for (const key of reportedUnableSteps) {
    if (key.startsWith(`${id}:`)) reportedUnableSteps.delete(key);
  }
}

function forgetAuthorization(id: string) {
  authorizations.delete(id);
}

/** What the SDK holds in memory about an operation it no longer keeps, but for a run under way, which ends by itself */
function forgetInMemory(id: string) {
  forgetAuthorization(id);
  cancelTries.delete(id);
  attemptedViews.delete(id);
  clearRetry(id);
  forgetReportedUnable(id);
}

/**
 * Cancels the runs of the operations a removal picked, which then sign and send nothing more, and keeps their steps from
 * being taken until the removal ends. Resolves once the runs have ended.
 */
function cancelRuns(ids: string[]) {
  ids.forEach((id) => removingIds.add(id));
  return Promise.all(ids.flatMap((id) => {
    const run = runs.get(id);
    if (!run) return [];
    run.controller.abort();
    return [run.ended];
  }));
}

/**
 * Whether the run asking to report or submit about the operation was cancelled. A kind asks only from a run, so with no
 * run of the core under way only one a teardown cancelled can be asking, which sends nothing more; a run of the core
 * that follows is never held back by it, whether or not that one ever ends.
 */
function isRunCancelled(id: string) {
  const current = runs.get(id);
  return current ? current.controller.signal.aborted : staleRuns.has(id);
}

/** Sends an event about an operation; repeating one changes nothing on the backend, so a failed send is retried */
async function reportEvent(id: string, event: LongOperationEvent): Promise<'reported' | 'unknown' | 'failed'> {
  const record = await readRecord(id);
  if (!record) return 'unknown';
  for (let attempt = 1; ; attempt++) {
    // What a cancelled run took is reported no more
    if ((event.type === 'stepFailed' || event.type === 'stepAbandoned') && isRunCancelled(id)) return 'failed';
    try {
      const { status } = await postOperations('/operations/report', { id, secret: record.secret, event });
      if (status === 404) return 'unknown';
      assertStatus(status);
      return 'reported';
    } catch (err) {
      if (attempt >= REPORT_ATTEMPTS) {
        logDebugError('reportEvent', event.type, err);
        return 'failed';
      }
    }
    await pause(REPORT_RETRY_DELAY * attempt);
  }
}

/** A failed request rejects; an answer with a body that is not JSON has none */
async function postOperations(path: string, data: AnyLiteral): Promise<{ status: number; body?: AnyLiteral }> {
  await getBackendHold();
  const response = await fetchWithTimeout(`${BRILLIANT_API_BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getBackendHeaders() },
    body: JSON.stringify(data),
  }, REQUEST_TIMEOUT);
  const body: unknown = await response.json().catch(() => undefined);
  return { status: response.status, body: body && typeof body === 'object' ? body as AnyLiteral : undefined };
}

function assertStatus(status: number) {
  if (status < 200 || status >= 300) throw new Error(`The backend answered HTTP ${status}.`);
}

function buildOperation(record: LongOperationRecord): ApiOperation {
  const definition = kinds.get(record.kind)!;
  const { id, accountId, createdAt, updatedAt, view } = record;
  const wakeStep = definition.steps.find(({ shouldWake }) => shouldWake);
  // A warning marks a step whose outcome is late and uncertain, shown as stopped until the operation ends
  const error = view?.warning ?? view?.error;
  const base: LongOperationBase = {
    id,
    accountId,
    state: getShownState(record, definition),
    steps: view
      ? view.steps.map((step) => ({ id: step.id, state: toStepState(step.state, view.state) }))
      : definition.steps.map((step, index) => ({ id: step.id, state: index === 0 ? 'running' : 'pending' })),
    createdAt,
    updatedAt,
    ...(error && { error: { code: error.code, message: error.message } }),
    ...(view?.warning && view.state === 'running' && { isOutcomePending: true as const }),
    ...(wakeStep && { wake: { step: wakeStep.id } }),
  };
  return definition.buildOperation(base, toEntry(record));
}

/** The state clients show, which a warning or a wait for the user's authorization sets apart from the backend's */
function getShownState(record: LongOperationRecord, definition: LongOperationKind): ApiOperationState {
  const { view } = record;
  if (!view) return 'running';
  if (view.warning) return 'needsAttention';
  return isAwaitingAuthorization(record, definition) ? 'needsAuthorization' : view.state;
}

/** Whether the operation goes on without the user: shown as running, and not put away */
function isUnderWay(record: LongOperationRecord) {
  return !record.isHidden && getShownState(record, kinds.get(record.kind)!) === 'running';
}

function toEntry({ secret, ...entry }: LongOperationRecord): LongOperationEntry {
  return entry;
}

/**
 * A step the app can take, and one the backend checks after the app took it, are under way as clients see them. Once
 * the operation stopped, the backend checks nothing more, and a step the app took is done as far as the app goes
 */
function toStepState(state: ApiOperationViewStepState, operationState: ApiOperationViewState): ApiOperationStepState {
  if (state === 'submitted') return operationState === 'running' ? 'running' : 'done';
  return state === 'ready' ? 'running' : state;
}

function isAwaitingAuthorization(record: LongOperationRecord, definition: LongOperationKind) {
  const { id, view } = record;
  const step = view?.state === 'running' ? findReadyStep(view) ?? findUnsignedStep(record) : undefined;
  return Boolean(step && definition.steps.find((item) => item.id === step.id)?.isSigned
    && !authorizations.has(id) && !runs.has(id) && !isReportPending(record, step.id));
}

function findReadyStep(view: ApiOperationView) {
  return view.steps.find(({ actor, state }) => actor === 'client' && state === 'ready');
}

/**
 * The step a try again is due for that is no longer ready: one the app took through a route of its kind, which the
 * backend shows as submitted from then on, while what came of it is still to be reported
 */
/**
 * The client step to take: the ready one, the one a try again is due for, one the kind still has a report for, or one
 * it took and still has to sign
 */
function findDueStep(record: LongOperationRecord) {
  const { id, view } = record;
  return view && (findReadyStep(view) ?? findRetriedStep(id, view) ?? findReportingStep(record)
    ?? findUnsignedStep(record));
}

/** A submitted client step of a running operation that the kind took and still has to sign */
function findUnsignedStep(record: LongOperationRecord) {
  const { view } = record;
  const isAwaitingSignature = kinds.get(record.kind)?.isAwaitingSignature;
  if (view?.state !== 'running' || !isAwaitingSignature) return undefined;
  return view.steps.find(({ id, actor, state }) => (
    actor === 'client' && state === 'submitted' && isAwaitingSignature(id, toEntry(record))
  ));
}

/** A ready or submitted client step of a running operation that the kind still has to tell the backend about */
function findReportingStep(record: LongOperationRecord) {
  const { view } = record;
  if (view?.state !== 'running') return undefined;
  return view.steps.find(({ id, actor, state }) => (
    actor === 'client' && (state === 'ready' || state === 'submitted') && isReportPending(record, id)
  ));
}

function isReportPending(record: LongOperationRecord, step: string) {
  return Boolean(kinds.get(record.kind)?.hasPendingReport?.(step, toEntry(record)));
}

function findRetriedStep(id: string, view: ApiOperationView) {
  const step = retries.get(id)?.step;
  return view.steps.find((item) => item.id === step && item.actor === 'client' && item.state === 'submitted');
}

function hasClientStepLeft(view: ApiOperationView) {
  return view.steps.some(({ actor, state }) => actor === 'client' && (state === 'pending' || state === 'ready'));
}

/** Not stopped or ended, as far as the app knows */
function isOpen({ view }: LongOperationRecord) {
  return !view || view.state === 'running';
}

function getTransportSdk(accountId: string) {
  return getBackendTransportSdk(parseAccountId(accountId).network);
}

function notifyChange(accountId: string) {
  try {
    onChange?.(accountId);
  } catch (err) {
    logDebugError('notifyChange', err);
  }
}

async function hashSecret(secret: string) {
  return bytesToHex(new Uint8Array(await sha256(new TextEncoder().encode(secret))));
}

async function readRecord(id: string): Promise<LongOperationRecord | undefined> {
  return (await readRecords()).find((record) => record.id === id);
}

/** The operations of the kinds this build has, newest first; a record of another kind stays stored untouched */
async function readRecords(): Promise<LongOperationRecord[]> {
  const all: Records = (await getCurrentStorage().getItem('longOperations')) ?? {};
  const now = Date.now();
  return Object.values(all)
    .filter((record) => kinds.has(record.kind) && !isExpired(record, now))
    .sort((a, b) => b.createdAt - a.createdAt);
}

function mutateRecords(mutate: (all: Records) => Records) {
  return writeQueue.run(() => writeRecords(mutate));
}

/** Writes the records outside the write queue, for a step of it that writes them */
function writeRecords(mutate: (all: Records) => Records) {
  return mutateStorageItem(getCurrentStorage(), 'longOperations', (all: Records = {}) => {
    const now = Date.now();
    return Object.fromEntries(Object.entries(mutate(all)).filter(([, record]) => !isExpired(record, now)));
  });
}

/** `onPick` runs in the step that picks the records to remove, before they leave storage */
async function removeRecords(
  shouldRemove: (record: LongOperationRecord) => boolean, onPick?: (ids: string[]) => void,
) {
  let removedIds: string[] = [];
  await mutateRecords((all) => {
    removedIds = Object.keys(all).filter((id) => shouldRemove(all[id]));
    onPick?.(removedIds);
    return Object.fromEntries(Object.entries(all).filter(([id]) => !removedIds.includes(id)));
  });
  removedIds.forEach(forgetInMemory);
}

function isExpired({ view, updatedAt }: LongOperationRecord, now: number) {
  return Boolean(view && ENDED_STATES.includes(view.state) && now - updatedAt >= ENDED_RETENTION);
}

function isOperationView(value: unknown): value is ApiOperationView {
  if (!value || typeof value !== 'object') return false;
  const view = value as AnyLiteral;
  return typeof view.id === 'string' && typeof view.kind === 'string' && VIEW_STATES.includes(view.state)
    && Array.isArray(view.steps) && view.steps.every(isViewStep)
    && Number.isFinite(view.createdAt) && Number.isFinite(view.updatedAt)
    && (view.error === undefined || isViewProblem(view.error))
    && (view.warning === undefined || isViewProblem(view.warning))
    && Boolean(view.data) && typeof view.data === 'object';
}

function isViewProblem(value: unknown) {
  return Boolean(value) && typeof value === 'object'
    && typeof (value as AnyLiteral).code === 'string' && typeof (value as AnyLiteral).message === 'string';
}

function isViewStep(value: unknown) {
  if (!value || typeof value !== 'object') return false;
  const step = value as AnyLiteral;
  return typeof step.id === 'string' && (step.actor === 'client' || step.actor === 'backend')
    && VIEW_STEP_STATES.includes(step.state);
}
