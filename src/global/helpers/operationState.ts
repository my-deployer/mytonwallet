import type { ApiOperation, ApiOperationState } from '../../api/types';

import { SECOND } from '../../util/dateFormat';

/** How long an operation seen completing shows as completed among the cards */
export const OPERATION_RECENT_COMPLETION_MS = 3 * SECOND;

const FINISHED_STATES: readonly ApiOperationState[] = ['completed', 'failed', 'cancelled'];

export function isOperationFinished({ state }: ApiOperation) {
  return FINISHED_STATES.includes(state);
}

/** Operations that completed after the app saw them unfinished, which the cards show as completed for a moment */
export function getNewlyCompletedIds(previous: ApiOperation[], next: ApiOperation[]) {
  return next
    .filter(({ id, state }) => (
      state === 'completed' && previous.some((item) => item.id === id && !isOperationFinished(item))
    ))
    .map(({ id }) => id);
}

/** The toast, letting go of an operation, showed its end, so the cards leave it out from then on */
export function isEndShownByToast({ state }: ApiOperation) {
  return state === 'completed' || state === 'cancelled';
}

/** Running or waiting for the user to continue it. A state this version does not know counts as under way. */
export function isOperationUnderWay(operation: ApiOperation) {
  return !isOperationFinished(operation) && operation.state !== 'needsAttention';
}

/** Stopped short of its end; one that only looks stopped while its outcome is pending goes on */
export function isOperationStopped({ state, isOutcomePending }: ApiOperation) {
  return !isOutcomePending && (state === 'needsAttention' || state === 'failed');
}

/** Under way, or going on at the backend while it looks stopped until its outcome is known */
export function isOperationGoingOn(operation: ApiOperation) {
  return isOperationUnderWay(operation) || Boolean(operation.isOutcomePending);
}

/**
 * It stopped where what it did may have gone through, or looks stopped while the backend still follows it, so it reads
 * as under way, with where to look
 */
export function isOperationOutcomeUnknown({ error, isOutcomePending }: ApiOperation) {
  return Boolean(isOutcomePending || error?.code.endsWith('_uncertain'));
}

/** Its deposit went through, so a step after it is what stopped, not the transfer that started it */
export function isOperationDepositDone({ steps }: ApiOperation) {
  return steps.some(({ id, state }) => id === 'deposit' && state === 'done');
}

/** The app resumes it without an authorization once it reads the operations, and whenever it becomes active */
export function canContinueUnattended({ state }: ApiOperation) {
  return state === 'running' || state === 'waiting';
}
