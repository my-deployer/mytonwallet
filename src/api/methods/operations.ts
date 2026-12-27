import type { ApiOperation, ApiOperationWakeResult, ApiOperationWakeTarget, OnApiUpdate } from '../types';

import { logDebugError } from '../../util/logs';
import {
  destroyLongOperations, dismissLongOperation, initLongOperations, registerOperationKind, reportLongOperationWake,
  resumeLongOperation, setOperationWakeTarget as setLongOperationWakeTarget, wakeLongOperation,
} from '../common/longOperations';
import {
  emitOperations, forgetOperationAuthorization, forgetPerpsOrderRecord, getAccountOperations, getUnattendedOperations,
  isOperationFinished, readFuturesRouteOrderRecords, readOperation, removeOperations, saveOperation,
  setOperationsUpdater,
} from '../common/operations';
import { pollingLoop } from '../common/polling/utils';
import { MINUTE, SEC } from '../constants';
import { futuresRouteOrderKind, getFuturesRouteOrderAttemptState } from './futuresRouteOrders';
import { isPerpsOrderSigning, releaseDismissedPerpsOrder, resumePerpsOrder } from './perpsTrading';
import { swapRouteKind } from './swapRoutes';

// A hidden app checks rarely, and at once when it is shown again
const UNATTENDED_INTERVAL = { focused: 15 * SEC, notFocused: 5 * MINUTE };

let unattendedPolling: ReturnType<typeof pollingLoop> | undefined;

/**
 * Starts following the recorded operations of every account. From then on the SDK itself continues an operation that
 * waits or that an earlier session left running, and takes the step of an operation the backend follows once the
 * backend says it is ready, whichever screen the client shows and whether or not it asks.
 */
export function initOperations(onUpdate: OnApiUpdate) {
  // Registered here rather than as the module loads, which an import cycle can run before the core is ready
  registerOperationKind(swapRouteKind);
  registerOperationKind(futuresRouteOrderKind);
  setOperationsUpdater(onUpdate);
  destroyOperations();
  unattendedPolling = pollingLoop({ period: UNATTENDED_INTERVAL, poll: continueUnattendedOperations });
  initLongOperations((accountId) => {
    emitOperations(accountId).catch((err: unknown) => logDebugError('initOperations', err));
  });
}

export function destroyOperations() {
  unattendedPolling?.stop();
  unattendedPolling = undefined;
  destroyLongOperations();
}

/** A run under way takes a resume as it is, so asking again each time is harmless */
async function continueUnattendedOperations() {
  try {
    const operations = await getUnattendedOperations();
    await Promise.all(operations.map(({ id }) => operationsResume(id)));
  } catch (err) {
    logDebugError('continueUnattendedOperations', err);
  }
}

/** The account's recorded operations, newest first, including those finished within the last day */
export function operationsGetAll(accountId: string): Promise<ApiOperation[]> {
  return getAccountOperations(accountId);
}

/**
 * Continues an operation from the step that stopped and returns at once; progress arrives through
 * `updateOperations`. A step that signs needs `enclaveToken`, and without it the operation stops in
 * `needsAuthorization`. An operation that needs attention or has finished is returned unchanged.
 */
export async function operationsResume(id: string, enclaveToken?: string): Promise<ApiOperation> {
  const followed = await resumeLongOperation(id, enclaveToken);
  if (followed) return followed;
  const operation = await readOperation(id);
  if (operation?.kind !== 'perpsOrder') throw new Error('The operation is no longer recorded.');
  if (isOperationFinished(operation) || operation.state === 'needsAttention') return operation;

  // The order of a Futures route order keeps its record from before it signs, so a restart may leave a record that
  // signed nothing. There is no order to follow by it: the operation goes on at the backend, and builds the order again
  const { route } = operation.order;
  const attempt = route && await getFuturesRouteOrderAttemptState(route.operationId, operation.id);
  if (attempt === 'pending') return operation;
  if (attempt === 'unsigned') return forgetPerpsOrderRecord(operation);

  return resumePerpsOrder(operation, enclaveToken);
}

/**
 * Sets the push token of the app, where the backend wakes it when a step of an operation the app started stalls, or
 * clears it. Operations started from then on register it; it is held in memory only, so the app sets it on every start.
 */
export function setOperationWakeTarget(target?: ApiOperationWakeTarget) {
  setLongOperationWakeTarget(target);
}

/**
 * Handles the push that woke the app for an operation: reads it, takes its ready step if the SDK holds what that takes,
 * and tells the backend that it does, or that it can't for want of an authorization. Without that, the backend asks
 * the user to open the app. `deadlineAt`, in epoch milliseconds, is when the app's wake window ends: past it no step
 * starts, as the user may already see the backend's call.
 */
export function operationsWake(id: string, deadlineAt?: number): Promise<ApiOperationWakeResult> {
  return wakeLongOperation(id, deadlineAt);
}

/**
 * Tells the backend what became of the push that should have woken the app for an operation, so the backend asks the
 * user at once: `deprioritized` when the system delivered it with less priority than it was sent with (the backend then
 * asks at once for a while after), `unable` when the app skipped the wake, as when it has to lock. It never rejects.
 */
export function operationsWakeReport(id: string, event: 'deprioritized' | 'unable'): Promise<void> {
  return reportLongOperationWake(id, event);
}

/**
 * Stops an unfinished operation, or forgets a finished one. A step that is signing cannot be stopped. Funds an
 * operation has already moved stay where they are, such as a deposit in the venue balance.
 */
export async function operationsDismiss(id: string) {
  // A Futures route order is its order's record once the order was built, and the backend's operation before that
  const orders = await readFuturesRouteOrderRecords(id);
  if (orders.some(isPerpsOrderSigning)) throw new Error('Wait until this step finishes.');
  const isFollowed = await dismissLongOperation(id);
  for (const order of orders) await dismissRecorded(order);
  if (isFollowed || orders.length) return;

  const operation = await readOperation(id);
  if (!operation) return;
  if (operation.kind === 'perpsOrder' && isPerpsOrderSigning(operation)) {
    throw new Error('Wait until this step finishes.');
  }
  await dismissRecorded(operation);
}

/** Stops an unfinished operation the SDK runs, whose record then stays as cancelled, or forgets a finished one */
async function dismissRecorded(operation: ApiOperation) {
  forgetOperationAuthorization(operation.id);
  if (!isOperationFinished(operation)) {
    const cancelled = await saveOperation({ ...operation, state: 'cancelled' });
    if (cancelled.kind === 'perpsOrder') releaseDismissedPerpsOrder(cancelled);
    return;
  }
  await removeOperations((item) => item.id === operation.id);
  await emitOperations(operation.accountId);
}
